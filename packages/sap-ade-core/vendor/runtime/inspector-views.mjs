import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { abapFileName } from '../abap/abap-names.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { localSources, saveDiffFile, sourceText } from '../git/diff.mjs'
import { boundedReadResult } from '../sap/sap-read-results.mjs'
import { sameRoute } from '../sap/sap-route.mjs'
import { readSap, withSapOperations } from '../sap/sap.mjs'
import { repositoryTarget, validMethodName } from '../views/repository.mjs'
import { requireViewName, staleView } from '../views/view-documents.mjs'
import {
  classifyTable, defaultTableFields, isResponseTooLarge, readClassOverview,
  readTableData, readTableDefinition, readUnit, readWhereUsed, sapObjectName, sapTableName, viewMaxRows, viewWhere
} from './repository-reads.mjs'


function fmErrorCode(error) {
  return typeof error?.details?.code === 'string' ? error.details.code
    : typeof error?.code === 'string' ? error.code
      : typeof error?.sapCode === 'string' ? error.sapCode : 'ERROR'
}

export async function readFmDiagnostics(session, name, signal) {
  const functionName = sapObjectName(name, 'функционального модуля')
  if (!/^[ZY][A-Z0-9_]{0,29}$/.test(functionName)) {
    throw new Error('Черновик SE37 доступен только для функциональных модулей заказчика.')
  }
  const target = { type: 'FUNCTION', name: functionName }
  const active = await session.call('sap_read_source', { ...target, state: 'ACTIVE' })
  let inactive = null
  if (active?.function?.inactive === true) {
    inactive = await session.call('sap_read_source', { ...target, state: 'INACTIVE' }).catch((error) => {
      signal?.throwIfAborted()
      return { unavailable: true, code: fmErrorCode(error), message: error instanceof Error ? error.message : 'Операция SAP не выполнена.' }
    })
  }
  let lock = null
  try {
    lock = boundedReadResult(await session.call('sap_object_status', target), ['locks', 'occupancy'])
  } catch (error) {
    signal?.throwIfAborted()
    lock = { unavailable: true, code: fmErrorCode(error), message: error instanceof Error ? error.message : 'Операция SAP не выполнена.' }
  }
  let buffer
  try {
    const value = await session.call('sap_read_editor_buffer', { name: functionName })
    buffer = { status: 'ok', ...boundedReadResult(value, ['lines']) }
  } catch (error) {
    signal?.throwIfAborted()
    buffer = { status: 'unavailable', code: fmErrorCode(error), message: error instanceof Error ? error.message : 'Операция SAP не выполнена.' }
  }
  const activeLines = Array.isArray(active?.lines) ? active.lines : []
  return {
    name: functionName,
    active: {
      state: 'ACTIVE', inactive: active?.function?.inactive === true, etag: active?.etag ?? null,
      lineCount: activeLines.length, lines: activeLines.slice(0, 120)
    },
    inactive: inactive ? {
      unavailable: inactive.unavailable === true, code: inactive.code, message: inactive.message,
      state: 'INACTIVE', etag: inactive.etag ?? null,
      lineCount: Array.isArray(inactive.lines) ? inactive.lines.length : 0,
      lines: Array.isArray(inactive.lines) ? inactive.lines.slice(0, 120) : []
    } : null,
    lock,
    buffer
  }
}

export function createInspectorViews({
  ports, config = DEFAULT_CORE_CONFIG, handle, guards, ctx, views, operations, openOperationDiff
}) {
  const { repositoryPanel, editorGuard } = guards
  const requireBoundFocus = ctx.requireBoundFocus

  async function viewContext(viewId, editorId) {
    const entry = views.requireEditor(viewId, editorId)
    const context = await ctx.active(entry.workspaceId)
    const currentRoot = await realpath(context.workspace.path)
    if (currentRoot !== entry.workspacePath || context.saved.profile.id !== entry.profileId ||
        !sameRoute(context.saved.profile, entry.route)) throw staleView()
    return { entry, context }
  }

  async function finishViewRead(context, signal) {
    await requireBoundFocus(context, signal)
  }

  const viewPanelDocument = (context, extra) => ({
    system: context.profile.system, client: context.profile.client, profileLabel: context.profile.label, ...extra
  })

  // The redactor must belong to the adapter session that performed the reads.
  // A fresh credential read here could rotate to another pair or fail silently.
  function withViewSession(context, signal, action) {
    return withSapOperations(context, signal, async (session) => {
      if (typeof session.redactText !== 'function') {
        throw new Error('Не удалось защитить реквизиты представления SAP. Повторите действие.')
      }
      return action(session)
    }, null)
  }

  handle('sap.view.openTable', async ({ workspaceId, name, mode, where, fields, maxRows }, signal, caller) => {
    repositoryPanel(caller)
    const table = sapTableName(name)
    if (mode != null && !['data', 'struct'].includes(mode)) throw new Error('Выберите данные или структуру таблицы SAP.')
    const filter = viewWhere(where)
    const limit = viewMaxRows(maxRows)
    const context = await ctx.active(workspaceId)
    const result = await withViewSession(context, signal, async (session) => {
      const definition = await readTableDefinition(session, table)
      const kind = mode === 'struct' ? 'structure' : await classifyTable(session, table, signal)
      let data
      let tooLarge = false
      if (kind !== 'structure') {
        try {
          data = await readTableData(session, table, {
            fields: fields === undefined ? defaultTableFields(definition) : fields, where: filter, maxRows: limit ?? 100
          })
        } catch (error) {
          signal?.throwIfAborted()
          if (!isResponseTooLarge(error)) throw error
          tooLarge = true
        }
      }
      return {
        tooLarge, kind,
        redactText: session.redactText,
        document: viewPanelDocument(context, {
          kind, tableName: table,
          description: typeof definition.description === 'string' ? definition.description : '',
          mode: kind === 'structure' ? 'struct' : 'data',
          definition, ...(data ? { data } : {}), ...(tooLarge ? { tooLarge: true } : {}),
          where: filter ?? '', maxRows: limit ?? 100
        })
      }
    })
    await finishViewRead(context, signal)
    const stored = await views.store({
      context, redactText: result.redactText, editorId: 'sap-table', name: table,
      objectType: result.kind === 'structure' ? 'STRU' : result.kind === 'view' ? 'VIEW' : 'TABL',
      viewKind: result.kind, field: 'table', document: result.document, signal
    })
    return { ...stored, ...(result.tooLarge ? { tooLarge: true } : {}) }
  }, true)
  handle('sap.view.openInspector', async ({ workspaceId, kind, name, objectType, runMode }, signal, caller) => {
    repositoryPanel(caller)
    if (!['class', 'whereUsed', 'unit', 'fm'].includes(kind)) throw new Error('Выберите представление инспектора SAP.')
    const target = sapObjectName(name, 'объекта SAP')
    const context = await ctx.active(workspaceId)
    const result = await withViewSession(context, signal, async (session) => {
      let initial
      let type = objectType ? String(objectType).toUpperCase() : undefined
      if (kind === 'class') {
        initial = await readClassOverview(session, target)
        type = initial?.objectType ?? 'CLAS'
      } else if (kind === 'whereUsed') {
        initial = await readWhereUsed(session, target, {})
      } else if (kind === 'unit') {
        initial = await readUnit(session, type ?? 'CLASS', target, runMode ?? 'A')
      } else {
        type = 'FUNCTION'
        initial = await readFmDiagnostics(session, target, signal)
      }
      const field = { class: 'overview', whereUsed: 'whereUsed', unit: 'unit', fm: 'fm' }[kind]
      return {
        type: type ?? 'CLAS',
        redactText: session.redactText,
        document: viewPanelDocument(context, {
          kind, objectName: target, objectType: type ?? 'CLAS', runMode: runMode ?? 'A', [field]: initial
        })
      }
    })
    await finishViewRead(context, signal)
    return views.store({
      context, redactText: result.redactText, editorId: 'sap-inspect', name: target,
      objectType: result.type, viewKind: kind, field: 'objectName', document: result.document, signal
    })
  }, true)
  handle('sap.view.queryTable', async ({ viewId, fields, where, maxRows }, signal, caller) => {
    editorGuard(caller, 'sap-table')
    const { entry, context } = await viewContext(viewId, 'sap-table')
    const filter = viewWhere(where)
    const limit = viewMaxRows(maxRows)
    const table = entry.objectName
    const result = await withViewSession(context, signal, async (session) => {
      const definition = entry.document.definition ?? await readTableDefinition(session, table)
      try {
        return { definition, data: await readTableData(session, table, { fields, where: filter, maxRows: limit ?? 100 }) }
      } catch (error) {
        signal?.throwIfAborted()
        if (!isResponseTooLarge(error)) throw error
        return { definition, tooLarge: true }
      }
    })
    await finishViewRead(context, signal)
    return result
  })
  handle('sap.view.classOverview', async ({ viewId, name }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context } = await viewContext(viewId, 'sap-inspect')
    const target = sapObjectName(name, 'класса или интерфейса', 30)
    const overview = await withViewSession(context, signal, (session) => readClassOverview(session, target))
    await finishViewRead(context, signal)
    return boundedReadResult(overview, ['methods', 'attributes', 'events', 'types', 'interfaces', 'aliases', 'parameters'])
  })
  handle('sap.view.whereUsed', async ({ viewId, name, maxResults, contextLines }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context } = await viewContext(viewId, 'sap-inspect')
    if (maxResults !== undefined && (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 500)) {
      throw new Error('Выберите от 1 до 500 связей объекта SAP.')
    }
    if (contextLines !== undefined && (!Number.isSafeInteger(contextLines) || contextLines < 1 || contextLines > 20)) {
      throw new Error('Выберите от 1 до 20 строк контекста.')
    }
    const result = await withViewSession(context, signal, (session) => readWhereUsed(
      session, sapObjectName(name, 'объекта SAP'), { maxResults, contextLines }))
    await finishViewRead(context, signal)
    return boundedReadResult(result, ['hits'])
  })
  handle('sap.view.unitRun', async ({ viewId, type, name, runMode }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context } = await viewContext(viewId, 'sap-inspect')
    const result = await withViewSession(context, signal, (session) => readUnit(session, type, name, runMode))
    await finishViewRead(context, signal)
    return result
  })
  handle('sap.view.fmDiagnostics', async ({ viewId, name }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context } = await viewContext(viewId, 'sap-inspect')
    const result = await withViewSession(context, signal, (session) => readFmDiagnostics(session, name, signal))
    await finishViewRead(context, signal)
    return result
  })
  handle('sap.view.prepareRevert', async ({ viewId, name, expectedEtag }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context, entry } = await viewContext(viewId, 'sap-inspect')
    // The plan must come from the registered SE37 snapshot, never from
    // arbitrary target and ETag values supplied by the editor frame.
    const target = requireViewName(name)
    const document = entry.document
    const storedEtag = document?.fm?.inactive?.etag
    if (entry.viewKind !== 'fm' || document?.kind !== 'fm' || document?.objectType !== 'FUNCTION' ||
        entry.objectName !== target || document?.objectName !== target ||
        typeof storedEtag !== 'string' || !/^"[a-f0-9]{64}"$/.test(storedEtag) ||
        typeof expectedEtag !== 'string' || expectedEtag !== storedEtag) {
      throw staleView()
    }
    await requireBoundFocus(context, signal)
    const plan = await operations.prepare(context,
      { name: 'sap_revert_source', args: { type: 'FUNCTION', name: target, expectedEtag: storedEtag } }, signal,
      undefined, () => requireBoundFocus(context, signal))
    await requireBoundFocus(context, signal)
    const review = await openOperationDiff({ workspaceId: entry.workspaceId, id: plan.id }, signal)
    return { plan, review }
  }, true)
  handle('sap.view.prepareDeleteEditorBuffer', async ({ viewId, name, expectedEtag }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context, entry } = await viewContext(viewId, 'sap-inspect')
    const target = requireViewName(name)
    const document = entry.document
    const buffer = document?.fm?.buffer
    const storedEtag = buffer?.etag
    if (entry.viewKind !== 'fm' || document?.kind !== 'fm' || document?.objectType !== 'FUNCTION' ||
        entry.objectName !== target || document?.objectName !== target || buffer?.exists !== true ||
        buffer?.deleted === true || typeof storedEtag !== 'string' || !/^"[a-f0-9]{64}"$/.test(storedEtag) ||
        typeof expectedEtag !== 'string' || expectedEtag !== storedEtag) {
      throw staleView()
    }
    await requireBoundFocus(context, signal)
    const plan = await operations.prepare(context,
      { name: 'sap_delete_editor_buffer', args: { name: target, expectedEtag: storedEtag } }, signal,
      undefined, () => requireBoundFocus(context, signal))
    await requireBoundFocus(context, signal)
    const review = await openOperationDiff({ workspaceId: entry.workspaceId, id: plan.id }, signal)
    return { plan, review }
  }, true)
  handle('sap.view.openSource', async ({ viewId, object, method }, signal, caller) => {
    editorGuard(caller, 'sap-inspect')
    const { context, entry } = await viewContext(viewId, 'sap-inspect')
    if (method != null && !validMethodName(method)) {
      throw new Error('Укажите корректное имя метода SAP длиной до 61 символа.')
    }
    const target = repositoryTarget(object)
    if (!target) throw new Error('Для этого вида объекта просмотр исходника недоступен.')
    if (!method) {
      const local = await localSources(context.workspace.path, target, signal).catch(() => null)
      signal?.throwIfAborted()
      const files = [...(local?.files.values() ?? [])].filter(({ actual }) => actual)
      const file = files.find(({ path }) => /\.(clas|prog|intf)\.abap$/i.test(path)) ?? files[0]
      if (file) {
        await finishViewRead(context, signal)
        const opened = await ports.editor.openLocalFile(entry.workspaceId, file.path, { readonly: true })
        if (opened?.opened !== true) throw new Error(`Не удалось открыть локальный исходник в ${config.hostName}.`)
        return { path: file.path, local: true }
      }
    }
    const args = { ...target, ...(method ? { method } : {}), ...(target.type === 'FUNCTION' ? { state: 'ACTIVE' } : {}) }
    const reply = await readSap(context.executable, context.profile, 'sap_read_source', args, signal, context.timeoutMs)
    if (!Array.isArray(reply?.lines) || !reply.lines.every((line) => typeof line === 'string') ||
        (reply.type != null && reply.type !== target.type) || (reply.name != null && reply.name !== target.name) ||
        (reply.function?.state != null && reply.function.state !== 'ACTIVE')) {
      throw new Error('SAP вернул неожиданный исходник.')
    }
    await finishViewRead(context, signal)
    const filename = `${abapFileName(target.name)}-${context.profile.system}-${context.profile.client}-${randomUUID()}.abap`
    const path = await saveDiffFile(context.workspace.path, filename, sourceText(reply.lines), signal, config)
    const snapshot = await open(join(context.workspace.path, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      await snapshot.chmod(0o400)
    } finally {
      await snapshot.close()
    }
    await finishViewRead(context, signal)
    const opened = await ports.editor.openLocalFile(entry.workspaceId, path, { readonly: true })
    if (opened?.opened !== true) throw new Error(`Не удалось открыть исходник SAP в ${config.hostName}.`)
    return { path, local: false, readonly: true }
  }, true)

  return { viewContext, withViewSession, readTableDefinition, classifyTable, readFmDiagnostics }
}
