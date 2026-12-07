import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { classParts, compareSnapshots, sourceTarget, sourceText } from '../git/diff.mjs'
import { diffSuffix, writeDiffDocument } from '../ui-models/diff-document.mjs'
import { readSap } from '../sap/sap.mjs'
import { snapshotDirectory, writeSnapshotFile } from '../git/snapshots.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

// Existing Orca worktrees keep their byte-identical marker so a previously
// confirmed history directory is never rejected after the migration.
const markerText = (config) => config.historyDirectory === '.orca-sap-history'
  ? '# Исторические снимки SAP Worktrees\n*\n'
  : '# Исторические снимки SAP ADE\n*\n'
const pageSize = 20
const timestamp = /^\d{14}$/
const suffixes = { CLASS: 'clas', INTERFACE: 'intf', REPORT: 'prog', INCLUDE: 'prog', FUNCTION: 'func' }

function historyTarget(object) {
  const target = sourceTarget({ type: object?.type === 'PROG' ? 'REPORT' : object?.type, name: object?.name })
  if (!target || target.name.length > 40) throw new Error('Для этого вида объекта история SAP недоступна.')
  return target
}

function prefix(target) {
  return `${target.name.toLowerCase().replaceAll('/', '#')}.${suffixes[target.type]}`
}

function filesOf(target, source) {
  const lines = (value) => Array.isArray(value) && value.every((line) => typeof line === 'string')
  if (!lines(source?.lines) || !source.lines.length || (source.name != null && source.name !== target.name) ||
      (source.type != null && source.type !== target.type)) throw new Error('SAP вернул неожиданный исходник.')
  const base = prefix(target)
  const files = new Map([[`${base}.abap`, sourceText(source.lines)]])
  if (target.type === 'CLASS') {
    for (const [key, suffix] of Object.entries(classParts)) {
      const part = source.locals?.[key]
      if (part == null) continue
      if (!lines(part)) throw new Error('SAP вернул некорректную часть версии класса.')
      if (part.length) files.set(`${base}.${suffix}.abap`, sourceText(part))
    }
  }
  return files
}

async function read(context, tool, args, signal) {
  try {
    return await readSap(context.executable, context.profile, tool, args, signal, context.timeoutMs)
  } catch (error) {
    if (error.sapCode === 'HTTP_404' && tool === 'sap_list_object_history') {
      throw new Error('В целевом шлюзе SAP недоступен список версий объекта.')
    }
    if (error.sapCode === 'HTTP_404' && tool === 'sap_read_history_source') {
      throw new Error('SAP не вернул исходник для выбранной версии. Обновите историю объекта.')
    }
    throw error
  }
}

function checkMoment(at) {
  if (typeof at !== 'string' || !timestamp.test(at)) throw new Error('Выберите версию из истории SAP.')
}

async function requireSameExport(destination, files, signal) {
  const exists = await lstat(destination).catch((error) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!exists) return false
  if (!exists.isDirectory()) throw new Error('Путь для версии SAP занят другим файлом.')
  for (const [filename, text] of files) {
    const path = join(destination, filename)
    const file = await lstat(path).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!file?.isFile() || await readFile(path, { encoding: 'utf8', signal }) !== text) {
      throw new Error('Версия уже сохранена, и её локальные файлы отличаются. Переместите снимок, чтобы выгрузить его заново.')
    }
  }
  return true
}

async function exportFiles(storage, folder, files, signal, config) {
  const paths = [...files.keys()].map((filename) => `${config.historyDirectory}/${folder}/${filename}`)
  for (const path of paths) await storage.requireIgnored(path)
  const destination = join(storage.directory, folder)
  if (await requireSameExport(destination, files, signal)) return paths
  const stage = await mkdtemp(join(storage.directory, '.sap-version-'))
  try {
    for (const [name, text] of files) await writeFile(join(stage, name), text, { flag: 'wx', mode: 0o600, signal })
    signal?.throwIfAborted()
    try {
      await rename(stage, destination)
    } catch (error) {
      if (!(await requireSameExport(destination, files, signal))) throw error
    }
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
  return paths
}

export function createObjectHistory({ loadContext, requireFocus, openEditor, config = DEFAULT_CORE_CONFIG }) {
  async function guard(workspaceId, signal) {
    signal?.throwIfAborted()
    await requireFocus(workspaceId)
    signal?.throwIfAborted()
  }

  async function openSnapshot(workspaceId, path, signal) {
    await guard(workspaceId, signal)
    try {
      await openEditor(workspaceId, path)
    } catch {
      signal?.throwIfAborted()
      throw new Error(`Снимок сохранён в ${path}. ${config.hostName} не удалось открыть файл.`)
    }
  }

  async function list({ workspaceId, object, offset = 0 }, signal) {
    const target = historyTarget(object)
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 2_147_483_647) throw new Error('Недопустимая страница истории SAP.')
    const context = await loadContext(workspaceId)
    const result = await read(context, 'sap_list_object_history', { ...target, offset, limit: pageSize }, signal)
    await guard(workspaceId, signal)
    if (result?.type !== target.type || result.name !== target.name || !Number.isSafeInteger(result.total) || result.total < 0 ||
        !Array.isArray(result.moments) || result.moments.length > pageSize) throw new Error('SAP вернул историю в неизвестном формате.')
    const moments = result.moments.map(({ at, trkorr, text, author, parts, wholeObject }) => {
      checkMoment(at)
      return { at, trkorr, text, author, parts, wholeObject }
    })
    return { offset, pageSize, total: result.total, moments }
  }

  async function readVersion(context, target, at, signal) {
    const source = await read(context, 'sap_read_history_source', { ...target, at }, signal)
    if (source?.name !== target.name || source.type !== target.type || source.etag !== '') {
      throw new Error('SAP вернул неожиданный исторический снимок.')
    }
    return filesOf(target, source)
  }

  async function exportVersion({ workspaceId, object, at }, signal) {
    checkMoment(at)
    const target = historyTarget(object)
    const context = await loadContext(workspaceId)
    const files = await readVersion(context, target, at, signal)
    await guard(workspaceId, signal)
    const storage = await snapshotDirectory(context.workspace.path, config.historyDirectory, markerText(config), signal)
    const paths = await exportFiles(storage, `${at}-${prefix(target)}-${target.type.toLowerCase()}`, files, signal, config)
    await openSnapshot(workspaceId, paths[0], signal)
    return { path: paths[0], paths }
  }

  async function compare({ workspaceId, object, at, toAt, openInEditor = true }, signal) {
    checkMoment(at)
    if (toAt != null && toAt !== 'ACTIVE') checkMoment(toAt)
    const comparingToVersion = typeof toAt === 'string' && toAt !== 'ACTIVE'
    const target = historyTarget(object)
    const context = await loadContext(workspaceId)
    let historic
    let rightFiles
    if (comparingToVersion) {
      ;[historic, rightFiles] = await Promise.all([
        readVersion(context, target, at, signal),
        readVersion(context, target, toAt, signal)
      ])
    } else {
      const activeArgs = target.type === 'FUNCTION' ? { ...target, state: 'ACTIVE' } : target
      const [left, active] = await Promise.all([
        readVersion(context, target, at, signal),
        read(context, 'sap_read_source', activeArgs, signal)
      ])
      if (target.type === 'FUNCTION' && active?.function?.state != null && active.function.state !== 'ACTIVE') {
        throw new Error('SAP вернул черновик вместо активной версии функционального модуля.')
      }
      historic = left
      rightFiles = filesOf(target, active)
    }
    const { patch, fileChanges } = await compareSnapshots(historic, rightFiles, signal, config)
    const sources = fileChanges.filter(({ status }) => status === 'modified')
      .map(({ path }) => [path, historic.get(path), rightFiles.get(path)])
    await guard(workspaceId, signal)
    const storage = await snapshotDirectory(context.workspace.path, config.historyDirectory, markerText(config), signal)
    const versionTag = comparingToVersion ? `${at}..${toAt}` : at
    const filename = `${prefix(target)}.${target.type.toLowerCase()}.${versionTag}${diffSuffix}`
    const path = `${config.historyDirectory}/${filename}`
    await storage.requireIgnored(path)
    const { system, client } = context.profile
    const rawText = writeDiffDocument({
      title: target.name, detail: `${system}/${client}`,
      before: `Версия SAP ${at}`, after: comparingToVersion ? `Версия SAP ${toAt}` : 'Активный SAP',
      comparedAt: new Date().toISOString(),
      files: fileChanges, warnings: []
    }, patch, sources)
    await writeSnapshotFile(storage.directory, filename, rawText, signal)
    if (openInEditor !== false) {
      await openSnapshot(workspaceId, path, signal)
      return { path }
    }
    const bytes = Buffer.from(rawText, 'utf8')
    return {
      path,
      rawText,
      contentBytes: bytes.byteLength,
      contentDigest: createHash('sha256').update(bytes).digest('hex')
    }
  }

  return { list, exportVersion, compare }
}
