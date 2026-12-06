import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import { abapFileName } from '../abap/abap-names.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import {
  compareSources, localSources, saveDiffFile, saveDiffSnapshot, sourceTarget, sourceText
} from '../git/diff.mjs'
import { digest } from '../git/local-changes.mjs'
import { readSap } from '../sap/sap.mjs'
import { boundedReadResult } from '../sap/sap-read-results.mjs'
import { readObjectDetails } from '../views/object-details.mjs'
import { repositoryTarget } from '../views/repository.mjs'

const objectNamePattern = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$<>=]+$/i
const tableNamePattern = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/i
const fieldNamePattern = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+$/i
const controlCharacters = /[\u0000-\u0008\u000a-\u001f\u007f]/

export function sapObjectName(value, label, maximum = 40) {
  if (typeof value !== 'string' || !value || value.length > maximum || !objectNamePattern.test(value)) {
    throw new Error(`Укажите корректное имя ${label} длиной до ${maximum} символов.`)
  }
  return value.toUpperCase()
}

export function sapTableName(value) {
  if (typeof value !== 'string' || !value || value.length > 30 || !tableNamePattern.test(value)) {
    throw new Error('Укажите корректное имя таблицы SAP длиной до 30 символов.')
  }
  return value.toUpperCase()
}

const csvFieldsPattern = /^ *(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+ *(?:, *(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+ *)*$/i

export function sapFields(value) {
  if (value === undefined) return undefined
  if (typeof value === 'string' && (value.length > 3100 || !csvFieldsPattern.test(value))) {
    throw new Error('Укажите список полей таблицы SAP длиной до 3100 символов.')
  }
  const list = typeof value === 'string' ? value.split(',').map((field) => field.trim()) : value
  if (!Array.isArray(list) || list.length < 1 || list.length > 100) {
    throw new Error('Выберите до 100 полей таблицы SAP.')
  }
  return list.map((field) => {
    if (typeof field !== 'string' || !field || field.length > 30 || !fieldNamePattern.test(field)) {
      throw new Error('Имя поля таблицы SAP может содержать буквы, цифры и подчёркивание.')
    }
    return field.toUpperCase()
  })
}

export { controlCharacters }

export function createRepositoryReads({
  ports, config = DEFAULT_CORE_CONFIG, handle, ctx, repository, history, reviews, checkout, localCache
}) {
  const storage = ports.storage
  const requireBoundFocus = ctx.requireBoundFocus
  const requireSapFocus = ctx.requireSapFocus

  async function objectFiles({ workspaceId, object }, signal, requireProfile = true) {
    const context = await ctx.active(workspaceId, requireProfile)
    const target = sourceTarget(object ?? {})
    if (!target) throw new Error('Для этого типа SAP-объекта сравнение исходников пока недоступно.')
    const files = await localSources(context.workspace.path, target, signal)
    if (!files.files.size) throw new Error('Локальный исходник не найден. Сначала выгрузите объект в worktree.')
    return { context, target, files }
  }

  async function compareObjectSources(input, signal, diffOptions) {
    const { context, target, files } = await objectFiles(input, signal)
    const args = target.type === 'FUNCTION' ? { ...target, state: 'ACTIVE' } : target
    const source = await readSap(context.executable, context.profile, 'sap_read_source', args, signal, context.timeoutMs)
    const diff = await compareSources(files, target, source, signal, diffOptions, config)
    return { context, target, diff }
  }

  handle('sap.repository.children', repository.children)
  handle('sap.repository.search', repository.search)
  handle('sap.repository.source', repository.source)
  handle('sap.repository.openSource', async ({ workspaceId, object }, signal) => {
    const context = await ctx.active(workspaceId)
    const target = repositoryTarget(object)
    if (!target) throw new Error('Для этого вида объекта просмотр исходника недоступен.')
    const args = target.type === 'FUNCTION' ? { ...target, state: 'ACTIVE' } : target
    const reply = await readSap(context.executable, context.profile, 'sap_read_source', args, signal, context.timeoutMs)
    if (!Array.isArray(reply?.lines) || !reply.lines.every((line) => typeof line === 'string') ||
        (reply.type != null && reply.type !== target.type) || (reply.name != null && reply.name !== target.name) ||
        (reply.function?.state != null && reply.function.state !== 'ACTIVE')) {
      throw new Error('SAP вернул неожиданный исходник.')
    }
    await requireBoundFocus(context, signal)
    const filename = `${abapFileName(target.name)}-${context.profile.system}-${context.profile.client}-${randomUUID()}.abap`
    const path = await saveDiffFile(context.workspace.path, filename, sourceText(reply.lines), signal, config)
    const snapshot = await open(join(context.workspace.path, path), constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      await snapshot.chmod(0o400)
    } finally {
      await snapshot.close()
    }
    await requireBoundFocus(context, signal)
    await ports.editor.openLocalFile(workspaceId, path, { readonly: true })
    return { path }
  }, true)
  handle('sap.repository.checkout', async ({ workspaceId, object }, signal) => {
    const target = repositoryTarget(object)
    if (!target) throw new Error('Выгрузка исходника этого типа объекта пока недоступна.')
    const context = await ctx.active(workspaceId)
    try {
      return await checkout.checkoutObject(context, workspaceId, null, null, target, signal, false)
    } finally {
      localCache?.invalidate(workspaceId, context.workspace.path)
    }
  }, true)

  // Daily ABAP reads exposed to the panel. Each handler rechecks worktree focus
  // and the bound SAP route after the adapter read.
  handle('sap.unit.run', async ({ workspaceId, type, name, runMode }, signal) => {
    const kind = String(type ?? '').toUpperCase()
    if (!['CLASS', 'REPORT', 'PROGRAM', 'FUGR', 'FUNCTION_GROUP'].includes(kind)) {
      throw new Error('Выберите класс, отчёт, программу или группу функций для ABAP Unit.')
    }
    if (runMode != null && (typeof runMode !== 'string' || !/^[A-Za-z]$/.test(runMode))) {
      throw new Error('Режим ABAP Unit состоит из одной латинской буквы.')
    }
    const context = await ctx.active(workspaceId)
    const result = await readSap(context.executable, context.profile, 'sap_run_unit_tests', {
      type: kind, name: sapObjectName(name, 'объекта ABAP Unit'), ...(runMode ? { runMode: runMode.toUpperCase() } : {})
    }, signal, context.timeoutMs)
    await requireBoundFocus(context, signal)
    return boundedReadResult(result, ['details'])
  })
  handle('sap.table.data', async ({ workspaceId, name, fields, where, maxRows }, signal) => {
    const table = sapTableName(name)
    const selected = sapFields(fields)
    if (where !== undefined && (typeof where !== 'string' || !where || where.length > 2048 || controlCharacters.test(where))) {
      throw new Error('Укажите корректное условие WHERE таблицы SAP длиной до 2048 символов.')
    }
    if (maxRows !== undefined && (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 500)) {
      throw new Error('Выберите от 1 до 500 строк таблицы SAP.')
    }
    const context = await ctx.active(workspaceId)
    const [definition, data] = await Promise.all([
      readSap(context.executable, context.profile, 'sap_table_definition', { name: table }, signal, context.timeoutMs),
      readSap(context.executable, context.profile, 'sap_table_data', {
        table, ...(selected ? { fields: selected } : {}), ...(where ? { where } : {}), ...(maxRows ? { maxRows } : {})
      }, signal, context.timeoutMs)
    ])
    await requireBoundFocus(context, signal)
    return boundedReadResult({ definition, data })
  })
  handle('sap.whereUsed', async ({ workspaceId, name, maxResults, contextLines }, signal) => {
    const object = sapObjectName(name, 'объекта SAP')
    if (maxResults !== undefined && (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 500)) {
      throw new Error('Выберите от 1 до 500 связей объекта SAP.')
    }
    if (contextLines !== undefined && (!Number.isSafeInteger(contextLines) || contextLines < 1 || contextLines > 20)) {
      throw new Error('Выберите от 1 до 20 строк контекста.')
    }
    const context = await ctx.active(workspaceId)
    const result = await readSap(context.executable, context.profile, 'sap_where_used', {
      name: object, ...(maxResults ? { maxResults } : {}), ...(contextLines ? { contextLines } : {})
    }, signal, context.timeoutMs)
    await requireBoundFocus(context, signal)
    return boundedReadResult(result, ['hits'])
  })
  handle('sap.sourceSearch', async ({ workspaceId, query, packages, regex, maxResults }, signal) => {
    if (typeof query !== 'string' || !query.trim() || query.length > 512 || query.includes('\0')) {
      throw new Error('Укажите строку поиска по исходникам SAP длиной до 512 символов.')
    }
    if (!Array.isArray(packages) || packages.length < 1 || packages.length > 10 ||
        packages.some((name) => typeof name !== 'string' || !name || name.length > 30 || !tableNamePattern.test(name))) {
      throw new Error('Выберите от одного до десяти пакетов SAP.')
    }
    if (regex !== undefined && typeof regex !== 'boolean') throw new Error('Признак регулярного выражения должен быть логическим.')
    if (maxResults !== undefined && (!Number.isSafeInteger(maxResults) || maxResults < 1 || maxResults > 500)) {
      throw new Error('Выберите от 1 до 500 совпадений.')
    }
    const context = await ctx.active(workspaceId)
    const result = await readSap(context.executable, context.profile, 'sap_source_search', {
      query, packages: packages.map((name) => name.toUpperCase()), regex: regex === true,
      ...(maxResults ? { maxResults } : {})
    }, signal, context.timeoutMs)
    await requireBoundFocus(context, signal)
    const bounded = boundedReadResult(result, ['matches', 'skippedObjects'])
    if (Array.isArray(bounded.matches)) {
      bounded.matches = bounded.matches.map((match) => Number.isSafeInteger(match?.line)
        ? { ...match, lineNumber: match.line + 1 } : match)
    }
    return bounded
  })
  handle('sap.classOverview', async ({ workspaceId, name }, signal) => {
    if (typeof name !== 'string' || !name || name.length > 30 || !tableNamePattern.test(name)) {
      throw new Error('Укажите корректное имя класса или интерфейса длиной до 30 символов.')
    }
    const context = await ctx.active(workspaceId)
    const result = await readSap(context.executable, context.profile, 'sap_class_overview',
      { name: name.toUpperCase() }, signal, context.timeoutMs)
    await requireBoundFocus(context, signal)
    return boundedReadResult(result, ['methods', 'attributes', 'events', 'types', 'interfaces', 'aliases', 'parameters'])
  })
  handle('sap.editorBuffer', async ({ workspaceId, name }, signal) => {
    if (typeof name !== 'string' || !/^[ZY][A-Z0-9_]{0,29}$/i.test(name)) {
      throw new Error('Укажите функциональный модуль заказчика длиной до 30 символов.')
    }
    const context = await ctx.active(workspaceId)
    const result = await readSap(context.executable, context.profile, 'sap_read_editor_buffer',
      { name: name.toUpperCase() }, signal, context.timeoutMs)
    await requireBoundFocus(context, signal)
    return boundedReadResult(result, ['lines'])
  })

  async function openLocal(input, signal) {
    const { files } = await objectFiles(input, signal, false)
    const entries = [...files.files.values()].filter((file) => file.actual)
    if (!entries.length) throw new Error('Все локальные файлы объекта удалены из worktree.')
    const source = entries.find(({ path }) => /\.(clas|prog|intf)\.abap$/i.test(path)) ?? entries[0]
    await requireSapFocus(input.workspaceId)
    await ports.editor.openLocalFile(input.workspaceId, source.path)
    return { path: source.path }
  }
  handle('sap.history.list', history.list)
  handle('sap.history.export', history.exportVersion, true)
  handle('sap.history.compare', history.compare, true)
  handle('sap.openLocal', openLocal)
  handle('sap.objectDetails', async ({ workspaceId, object, language }, signal) => {
    const context = await ctx.active(workspaceId)
    const messageClass = typeof object?.type === 'string' && object.type.toUpperCase() === 'MSAG'
    const key = 'sap-msag-language'
    const preference = messageClass && language == null ? await storage.get(key) : null
    const selected = language ?? (preference?.schemaVersion === 1 && /^[A-Z0-9]$/.test(preference.language)
      ? preference.language : 'R')
    const details = await readObjectDetails(context, object, selected, signal)
    signal?.throwIfAborted()
    await requireBoundFocus(context, signal)
    if (messageClass && typeof language === 'string' && /^[A-Z0-9]$/.test(language.toUpperCase())) {
      await storage.set(key, { schemaVersion: 1, language: language.toUpperCase() })
        .catch(() => ports.events.log('Не удалось сохранить язык сообщений SAP.'))
    }
    return details
  })
  handle('sap.compare', async (input, signal) => (await compareObjectSources(input, signal)).diff)
  async function openObjectDiff(input, signal) {
    const { context, target, diff } = await compareObjectSources(input, signal, { patchLimit: Infinity, includeContext: true })
    const path = diff.localSource?.path
    const reviewDigest = digest([target, diff.etag, diff.patch, diff.fileChanges, diff.localSource])
    const opened = await reviews.open(context, { kind: 'object', object: target, path }, reviewDigest, (identity) =>
      saveDiffSnapshot(context.workspace.path, target, context.profile, diff, signal, identity, config), signal)
    return { path: opened.path }
  }
  handle('sap.openDiff', openObjectDiff, true)

  return { objectFiles, compareObjectSources, openObjectDiff, openLocal }
}

export function isResponseTooLarge(error) {
  return [error?.code, error?.sapCode, error?.details?.code].includes('RESPONSE_TOO_LARGE') ||
    /RESPONSE_TOO_LARGE/.test(String(error?.message ?? ''))
}

export function isKindMismatch(error) {
  return [error?.code, error?.sapCode, error?.details?.code].includes('INVALID_DDIC_KIND') ||
    /INVALID_DDIC_KIND|transparent table|INTTAB/i.test(String(error?.message ?? ''))
}

export function viewWhere(where) {
  if (where === undefined || where === '') return undefined
  if (typeof where !== 'string' || where.length > 2048 || controlCharacters.test(where)) {
    throw new Error('Укажите корректное условие WHERE таблицы SAP длиной до 2048 символов.')
  }
  return where
}

export function viewMaxRows(maxRows) {
  if (maxRows === undefined) return undefined
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || maxRows > 500) {
    throw new Error('Выберите от 1 до 500 строк таблицы SAP.')
  }
  return maxRows
}

export async function readTableDefinition(session, table) {
  const definition = await session.call('sap_table_definition', { name: table })
  if (typeof definition?.name !== 'string' || !Array.isArray(definition.fields)) {
    throw new Error('SAP вернул определение таблицы в неизвестном формате.')
  }
  return definition
}

const absentCodes = ['HTTP_404', 'GATEWAY_404', 'NOT_FOUND', 'OBJECT_NOT_EXISTING', 'TABLE_NOT_AVAILABLE']

function isNotFound(error) {
  return absentCodes.some((code) => [error?.code, error?.sapCode, error?.details?.code].includes(code))
}

export async function classifyTable(session, table, signal) {
  // The Go core reports INVALID_DDIC_KIND for an INTTAB probed as TABL, while
  // a view is simply absent from the TABL and STRUCTURE endpoints. Probe all
  // three kinds and preserve failures that mean more than "wrong kind".
  const continueProbe = (error) => {
    signal?.throwIfAborted()
    return isKindMismatch(error) || isNotFound(error)
  }
  try {
    await session.call('sap_read_ddic', { type: 'TABL', name: table })
    return 'table'
  } catch (error) {
    if (!continueProbe(error)) throw error
  }
  try {
    await session.call('sap_read_ddic', { type: 'STRUCTURE', name: table })
    return 'structure'
  } catch (error) {
    if (!continueProbe(error)) throw error
  }
  try {
    await session.call('sap_read_ddic', { type: 'VIEW', name: table })
    return 'view'
  } catch (error) {
    signal?.throwIfAborted()
    if (!continueProbe(error)) throw error
    throw new Error('Не удалось определить вид объекта SAP: таблица, структура или ракурс.')
  }
}

export function defaultTableFields(definition) {
  const fields = definition.fields.filter((field) => typeof field?.fieldname === 'string' && field.fieldname)
  const key = fields.filter((field) => field.keyflag === 'X')
  const other = fields.filter((field) => field.keyflag !== 'X')
  const selected = [...key, ...other.slice(0, 4)].slice(0, 8).map((field) => field.fieldname.toUpperCase())
  return selected.length ? selected : undefined
}

export async function readTableData(session, name, { fields, where, maxRows }) {
  const selected = sapFields(fields)
  const data = await session.call('sap_table_data', {
    table: name, ...(selected ? { fields: selected } : {}), ...(where ? { where } : {}), ...(maxRows ? { maxRows } : {})
  })
  if (!Array.isArray(data?.fields) || !Array.isArray(data.rows)) {
    throw new Error('SAP вернул данные таблицы в неизвестном формате.')
  }
  return data
}

export async function readClassOverview(session, name) {
  return session.call('sap_class_overview', { name })
}

export async function readWhereUsed(session, name, { maxResults, contextLines }) {
  return session.call('sap_where_used', {
    name, ...(maxResults ? { maxResults } : {}), ...(contextLines ? { contextLines } : {})
  })
}

const unitTypes = new Set(['CLASS', 'REPORT', 'PROGRAM', 'FUGR', 'FUNCTION_GROUP'])

function unitKind(type) {
  const value = String(type ?? 'CLASS').toUpperCase()
  if (value === 'CLAS' || value === 'INTF') return 'CLASS'
  if (value === 'PROG') return 'REPORT'
  return value
}

export async function readUnit(session, type, name, runMode) {
  const kind = unitKind(type)
  if (!unitTypes.has(kind)) throw new Error('Выберите класс, отчёт, программу или группу функций для ABAP Unit.')
  if (runMode != null && (typeof runMode !== 'string' || !/^[A-Za-z]$/.test(runMode))) {
    throw new Error('Режим ABAP Unit состоит из одной латинской буквы.')
  }
  const result = await session.call('sap_run_unit_tests', {
    type: kind, name: sapObjectName(name, 'объекта ABAP Unit'), ...(runMode ? { runMode: runMode.toUpperCase() } : {})
  })
  return boundedReadResult(result, ['details'])
}
