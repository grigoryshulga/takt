import { randomUUID } from 'node:crypto'
import { lstat, realpath } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { snapshotDirectory, writeSnapshotFile } from '../git/snapshots.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

// Snapshot documents are written only into a git-ignored directory of the
// canonical worktree, so an isolated editor frame never needs to know actual
// file paths or credentials.
export const viewDocumentVersion = 1
export const viewEditors = Object.freeze({
  'sap-table': { suffix: '.sap-table.json', name: 'Таблица SAP' },
  'sap-inspect': { suffix: '.sap-inspect.json', name: 'Инспектор SAP' }
})

const unsafeFileName = /[^A-Z0-9_$]+/g
const opaqueName = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/

export function viewFileName(editorId, name) {
  const editor = viewEditors[editorId]
  if (!editor) throw new Error('Неизвестный редактор представления SAP.')
  const raw = String(name ?? '').trim().toUpperCase()
  const safe = raw.replace(/^\/|\/$/g, '').replace(unsafeFileName, '-').replace(/^-+|-+$/g, '')
  if (!safe) throw new Error('Не указано имя объекта SAP для представления.')
  return `${safe.slice(0, 60)}${editor.suffix}`
}

export function redactViewValue(value, redact = (text) => text, seen = new Set()) {
  if (typeof value === 'string') return redact(value)
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) return value.map((item) => redactViewValue(item, redact, seen))
  // Schema keys such as data, definition, rows and fields are application
  // structure. They stay stable; only table-data row keys are SAP-controlled.
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactViewValue(item, redact, seen)]))
}

export function redactViewDocument(document, redact = (text) => text) {
  const safe = redactViewValue(document, redact)
  const rows = safe?.data?.rows
  if (Array.isArray(rows)) {
    safe.data.rows = rows.map((row) => row && typeof row === 'object' && !Array.isArray(row)
      ? Object.fromEntries(Object.entries(row).map(([key, value]) => [redact(String(key)), value]))
      : row)
  }
  return safe
}

export function viewDocument(editorId, viewId, fields) {
  const editor = viewEditors[editorId]
  if (!editor) throw new Error('Неизвестный редактор представления SAP.')
  return { version: viewDocumentVersion, viewId, editorId, ...fields }
}

export function staleView() {
  return new Error('Представление SAP устарело. Откройте его заново из панели SAP.')
}

export function requireViewName(name) {
  if (typeof name !== 'string' || !name || name.length > 40 || !opaqueName.test(name)) {
    throw new Error('Укажите корректное имя объекта SAP.')
  }
  return name.toUpperCase()
}

function directoryError() {
  return new Error('Каталог представлений SAP изменился. Повторите действие.')
}

// Validate the worktree directory and its marker every time. A cached layer
// could survive a symlink swap between the Git ignore check and the write.
async function verifiedDirectory(workspacePath, config) {
  const root = await realpath(workspacePath)
  const { directory, requireIgnored } = await snapshotDirectory(root, config.viewDirectory, '*')
  if (await realpath(directory) !== directory) throw directoryError()
  const status = await lstat(directory, { bigint: true })
  if (!status.isDirectory()) throw directoryError()
  return { root, directory, requireIgnored, status }
}

export function createViewDocuments({ openEditor, maximum = 100, config = DEFAULT_CORE_CONFIG }) {
  const views = new Map()

  async function store({ context, redactText, editorId, name, objectType, viewKind, field, document, signal }) {
    if (!viewEditors[editorId]) throw new Error('Неизвестный редактор представления SAP.')
    if (typeof redactText !== 'function') {
      throw new Error('Не удалось защитить реквизиты представления SAP. Повторите действие.')
    }
    const workspace = context.workspace
    const layer = await verifiedDirectory(workspace.path, config)
    const fileName = viewFileName(editorId, name)
    const path = `${config.viewDirectory}/${fileName}`
    const viewId = randomUUID()
    const payload = viewDocument(editorId, viewId, redactViewDocument({ ...document, ...(field ? { [field]: name } : {}) }, redactText))
    const text = `${JSON.stringify(payload, null, 2)}\n`
    await layer.requireIgnored(path)
    await writeSnapshotFile(layer.directory, fileName, text, signal, layer.status)
    signal?.throwIfAborted()
    // Recheck the canonical directory and the file after the anchored write.
    const current = await verifiedDirectory(workspace.path, config)
    if (current.root !== layer.root || current.directory !== layer.directory ||
        current.status.dev !== layer.status.dev || current.status.ino !== layer.status.ino) throw directoryError()
    const written = await lstat(join(layer.directory, fileName), { bigint: true })
    if (!written.isFile() || dirname(await realpath(join(layer.directory, fileName))) !== layer.directory) {
      throw directoryError()
    }
    await current.requireIgnored(path)
    for (const [id, entry] of views) {
      if (entry.workspaceId === workspace.id && entry.path === path) views.delete(id)
    }
    views.set(viewId, {
      viewId, editorId, workspaceId: workspace.id, workspacePath: layer.root,
      profileId: context.profile.id,
      route: { baseUrl: context.profile.baseUrl, system: context.profile.system, client: context.profile.client },
      objectType, viewKind, objectName: name, path, document: structuredClone(payload), openedAt: Date.now()
    })
    if (views.size > maximum) views.delete(views.keys().next().value)
    const opened = await openEditor(workspace.id, path, { editorId, viewId, document: payload })
    if (opened?.opened !== true) throw new Error(`Не удалось открыть представление SAP в ${config.hostName}.`)
    return { viewId, path, document: payload }
  }

  function find(viewId) {
    if (typeof viewId !== 'string' || !viewId) throw staleView()
    const entry = views.get(viewId)
    if (!entry) throw staleView()
    return entry
  }

  function requireEditor(viewId, editorId) {
    const entry = find(viewId)
    if (entry.editorId !== editorId) throw staleView()
    return entry
  }

  function resetWorkspace(workspaceId) {
    for (const [viewId, entry] of views) if (entry.workspaceId === workspaceId) views.delete(viewId)
  }

  function resetProfile(profileId) {
    for (const [viewId, entry] of views) if (entry.profileId === profileId) views.delete(viewId)
  }

  return { store, find, requireEditor, resetWorkspace, resetProfile }
}
