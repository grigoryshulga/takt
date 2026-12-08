import { sourceTarget } from '../git/diff.mjs'
import { readSap } from '../sap/sap.mjs'
import { sameRoute } from '../sap/sap-route.mjs'

const expandableTypes = new Set(['DEVC', 'FUGR'])
const packageName = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/
const maxPreviewBytes = 48 * 1024
const ddicTypes = ['TABL', 'VIEW', 'DTEL', 'DOMA', 'TTYP', 'ENQU', 'SHLP']
const methodName = /^(?:(?:\/[A-Za-z0-9_]+\/)?[A-Za-z_][A-Za-z0-9_]{0,29}~)?[A-Za-z_][A-Za-z0-9_]{0,29}$/

export function validMethodName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 61 && methodName.test(value)
}

export function repositoryTarget(object) {
  return sourceTarget({ type: object?.type === 'PROG' ? 'REPORT' : object?.type, name: object?.name })
}

export function sourceReadRequest(object, method) {
  const target = repositoryTarget(object)
  if (!target) throw new Error('Для этого вида объекта просмотр исходника недоступен.')
  if (method != null) {
    if (!validMethodName(method)) {
      throw new Error('Укажите корректное имя метода SAP длиной до 61 символа.')
    }
    if (target.type !== 'CLASS') {
      throw new Error('Просмотр исходника метода доступен только для классов SAP.')
    }
  }
  const normalizedMethod = method != null ? method.toUpperCase() : null
  const args = {
    ...target,
    ...(normalizedMethod ? { method: normalizedMethod } : {}),
    ...(target.type === 'FUNCTION' ? { state: 'ACTIVE' } : {})
  }
  return {
    target,
    method: normalizedMethod,
    args,
    expectedType: normalizedMethod ? 'METHOD' : target.type,
    expectedName: normalizedMethod ? `${target.name}.${normalizedMethod}` : target.name
  }
}

export function assertSourceReply(reply, { expectedType, expectedName }) {
  if (!Array.isArray(reply?.lines) || !reply.lines.every((line) => typeof line === 'string') ||
      (reply.type != null && reply.type !== expectedType) ||
      (reply.name != null && reply.name !== expectedName) ||
      (reply.function?.state != null && reply.function.state !== 'ACTIVE')) {
    throw new Error('SAP вернул неожиданный исходник.')
  }
}

function catalog(reply) {
  if (!Array.isArray(reply?.objects) || typeof reply.limitReached !== 'boolean' || reply.objects.length > 1000) {
    throw new Error('SAP вернул каталог объектов в неизвестном формате.')
  }
  const entries = new Map()
  for (const row of reply.objects) {
    if (typeof row?.name !== 'string' || typeof row.type !== 'string' || typeof row.devclass !== 'string' ||
        (row.description !== undefined && typeof row.description !== 'string')) {
      throw new Error('SAP вернул запись каталога в неизвестном формате.')
    }
    const type = row.type.trim().toUpperCase()
    const name = row.name.trim()
    if (!name || !type) continue
    const item = { name, type, packageName: row.devclass.trim(), description: (row.description ?? '').trim() }
    entries.set(JSON.stringify([type, name]), item)
  }
  return { entries: [...entries.values()], limitReached: reply.limitReached }
}

export function combineDdicPages(pages, limit = 200) {
  const merged = new Map()
  let limitReached = false
  for (const page of pages) {
    limitReached = limitReached || page.limitReached === true
    for (const entry of page.entries) merged.set(JSON.stringify([entry.type, entry.name]), entry)
  }
  const items = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
  return { items: items.slice(0, limit), limitReached: limitReached || items.length > limit }
}

export function createRepositoryReader({ loadContext, requireFocus, readSapTool = readSap }) {
  async function readBound(context, tool, args, signal) {
    const { executable, profile, timeoutMs } = context
    return readSapTool(executable, profile, tool, args, signal, timeoutMs)
  }

  async function read(workspaceId, tool, args, signal) {
    const context = await loadContext(workspaceId)
    const reply = await readBound(context, tool, args, signal)
    signal?.throwIfAborted()
    await requireFocus(workspaceId)
    return reply
  }

  async function children({ workspaceId, parent }, signal) {
    let args = {}
    if (parent != null) {
      const { type, name } = parent
      if (!expandableTypes.has(type) || typeof name !== 'string' || name.length > 30 || !packageName.test(name)) {
        throw new Error('Выберите пакет или функциональную группу SAP.')
      }
      args = { type, name }
    }
    const page = catalog(await read(workspaceId, 'sap_repository_children', args, signal))
    page.entries.sort((a, b) => Number(expandableTypes.has(b.type)) - Number(expandableTypes.has(a.type)) ||
      a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
    return page
  }

  async function search({ workspaceId, query, type, typeGroup }, signal) {
    const mask = typeof query === 'string' ? query.trim() : ''
    if (!mask || mask.length > 60 || /[\p{Cc}]/u.test(mask) ||
        (type != null && (typeof type !== 'string' || !/^[A-Z0-9]{4}$/.test(type))) ||
        (typeGroup != null && typeGroup !== 'DDIC')) {
      throw new Error('Введите имя или маску объекта SAP длиной до 60 символов.')
    }
    if (typeGroup === 'DDIC') {
      if (type != null) throw new Error('Выберите один тип объекта или группу DDIC.')
      // Query each DDIC type before combining, so a broad mask cannot push
      // dictionary hits past one shared page and produce a false negative.
      // One bound context serves all seven reads; a mid-search rebind must
      // never merge pages from two SAP routes.
      const context = await loadContext(workspaceId)
      const pages = []
      for (const ddicType of ddicTypes) {
        pages.push(catalog(await readBound(context, 'sap_search_objects', {
          query: mask, type: ddicType, limit: 200
        }, signal)))
      }
      const merged = combineDdicPages(pages)
      signal?.throwIfAborted()
      await requireFocus(workspaceId)
      const current = await loadContext(workspaceId)
      if (current.workspace?.id !== context.workspace?.id || !sameRoute(current.profile, context.profile)) {
        throw new Error('Привязка SAP изменилась во время поиска. Повторите поиск.')
      }
      return merged
    }
    return catalog(await read(workspaceId, 'sap_search_objects', { query: mask, ...(type ? { type } : {}), limit: 100 }, signal))
  }

  async function source({ workspaceId, object, method }, signal) {
    const request = sourceReadRequest(object, method)
    const reply = await read(workspaceId, 'sap_read_source', request.args, signal)
    assertSourceReply(reply, request)
    let bytes = 0
    let included = 0
    for (const line of reply.lines) {
      bytes += Buffer.byteLength(line) + 1
      if (bytes > maxPreviewBytes) break
      included += 1
    }
    return { code: reply.lines.slice(0, included).join('\n'), truncated: included < reply.lines.length }
  }

  return { children, search, source }
}
