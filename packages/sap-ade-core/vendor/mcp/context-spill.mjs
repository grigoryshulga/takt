import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, readdir, readFile, realpath, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { runGit } from '../git/git-command.mjs'
import { validRelativePath } from '../git/safe-file.mjs'
import { writeSnapshotFile } from '../git/snapshots.mjs'

export const DEFAULT_CONTEXT_SPILL_THRESHOLD_BYTES = 8 * 1024
export const DEFAULT_CONTEXT_DIRECTORY = '.sap-ade/context'
export const DEFAULT_CONTEXT_MAX_FILES = 50
export const DEFAULT_CONTEXT_MAX_AGE_MS = 24 * 60 * 60 * 1000
export const DEFAULT_PREVIEW_MAX_CHARS = 1200
export const DEFAULT_PREVIEW_MAX_LINES = 20

const CONTEXT_IGNORE_MARKER = '# SAP ADE MCP context artifacts\n*\n'
const NON_PRINTABLE_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g
const REPO_TYPE_CODES = new Map([
  ['CLASS', 'CLAS'],
  ['CLAS', 'CLAS'],
  ['INTERFACE', 'INTF'],
  ['INTF', 'INTF'],
  ['REPORT', 'PROG'],
  ['INCLUDE', 'PROG'],
  ['INCL', 'PROG'],
  ['PROG', 'PROG'],
  ['FUNCTION', 'FUNC'],
  ['FUNC', 'FUNC']
])

export function resolveSpillThresholdBytes(value, env = process.env, fallback = DEFAULT_CONTEXT_SPILL_THRESHOLD_BYTES) {
  if (value === false || value === null || value === Infinity || value === 0) return Infinity
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return Math.floor(value)
  if (typeof value === 'string') {
    const trimmed = value.trim().toLowerCase()
    if (trimmed === '0' || trimmed === 'off' || trimmed === 'false' || trimmed === 'disabled') return Infinity
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  const rawEnv = env?.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES
  if (typeof rawEnv === 'string' && rawEnv.trim().length > 0) {
    const trimmed = rawEnv.trim().toLowerCase()
    if (trimmed === '0' || trimmed === 'off' || trimmed === 'false' || trimmed === 'disabled') return Infinity
    const parsed = Number(trimmed)
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return fallback
}

export function isSpilledMcpResult(value) {
  return Boolean(
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    value.spilled === true &&
    typeof value.filePath === 'string' &&
    typeof value.sizeBytes === 'number'
  )
}

function sanitizeToolSlug(tool) {
  const slug = String(tool ?? 'mcp')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40)
  return slug || 'mcp'
}

function normalizeContextDirectory(directory) {
  const value = String(directory ?? DEFAULT_CONTEXT_DIRECTORY).replace(/\/+$/g, '')
  if (!validRelativePath(value, 256)) {
    throw new Error('SAP ADE context directory must be a valid worktree-relative path.')
  }
  return value
}

function serializeSpillArtifact(tool, value) {
  if (
    tool === 'sap_read_source' &&
    value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.lines) &&
    value.lines.every((line) => typeof line === 'string')
  ) {
    const content = value.lines.length ? `${value.lines.join('\n')}\n` : ''
    return { format: 'abap', extension: 'abap', content }
  }
  if (typeof value === 'string') {
    return { format: 'txt', extension: 'txt', content: value }
  }
  return { format: 'json', extension: 'json', content: `${JSON.stringify(value ?? null, null, 2)}\n` }
}

function countLines(text) {
  if (!text) return 0
  const normalized = text.replace(/\r\n?/g, '\n')
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return trimmed.length === 0 ? 0 : trimmed.split('\n').length
}

export function buildSpillPreviewText(content, {
  maxChars = DEFAULT_PREVIEW_MAX_CHARS,
  maxLines = DEFAULT_PREVIEW_MAX_LINES
} = {}) {
  const normalized = String(content ?? '').replace(/\r\n?/g, '\n').replace(NON_PRINTABLE_CONTROLS, '')
  const lines = normalized.split('\n')
  const limitedLines = lines.slice(0, Math.max(1, maxLines))
  let truncated = lines.length > limitedLines.length
  let preview = limitedLines.join('\n')
  if (preview.length > maxChars) {
    preview = preview.slice(0, Math.max(1, maxChars))
    truncated = true
  }
  preview = preview.trimEnd()
  return truncated ? `${preview}\n... [truncated]` : preview
}

export function buildSpillSapUri(tool, input = {}, value = null) {
  const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const upper = (candidate) => typeof candidate === 'string' && candidate.trim() ? candidate.trim().toUpperCase() : ''
  const encode = (candidate) => encodeURIComponent(candidate)

  if (tool === 'sap_read_source') {
    const type = upper(obj.type ?? args.type)
    const name = upper(obj.name ?? args.name)
    if (!name) return undefined
    if (type === 'FUNCTION' || type === 'FUNC') return `sap://fm/${encode(name)}`
    const code = REPO_TYPE_CODES.get(type) ?? (type || 'PROG')
    return `sap://object/${encode(code)}/${encode(name)}?view=source`
  }
  if (tool === 'sap_table_data') {
    const table = upper(obj.table ?? args.table)
    if (!table) return undefined
    const params = new URLSearchParams({ mode: 'data' })
    if (Number.isSafeInteger(args.maxRows) && args.maxRows > 0) params.set('maxRows', String(args.maxRows))
    return `sap://table/${encode(table)}?${params.toString()}`
  }
  if (tool === 'sap_table_definition') {
    const name = upper(obj.name ?? args.name)
    return name ? `sap://table/${encode(name)}?mode=struct` : undefined
  }
  if (tool === 'sap_where_used') {
    const name = upper(obj.name ?? args.name)
    return name ? `sap://where-used/${encode(name)}` : undefined
  }
  if (tool === 'sap_outline' || tool === 'sap_class_overview') {
    const name = upper(obj.name ?? args.name)
    if (!name) return undefined
    const type = upper(obj.type ?? args.type ?? 'CLASS')
    const code = REPO_TYPE_CODES.get(type) ?? 'CLAS'
    return `sap://object/${encode(code)}/${encode(name)}?view=overview`
  }
  if (tool === 'sap_run_unit_tests') {
    const type = upper(obj.type ?? args.type)
    const name = upper(obj.name ?? args.name)
    return type && name ? `sap://unit/${encode(type)}/${encode(name)}` : undefined
  }
  if (tool === 'sap_search') {
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    return query ? `sap://search/${encode(query)}` : undefined
  }
  if (tool === 'sap_bind_transport') {
    const trkorr = upper(obj.number ?? args.transport)
    return trkorr ? `sap://transport/${encode(trkorr)}` : undefined
  }
  return undefined
}

export function extractSpillMetadata(tool, input = {}, value = null, fileInfo = {}) {
  const metadata = {}
  if (Number.isInteger(fileInfo.lineCount)) metadata.lineCount = fileInfo.lineCount
  const obj = value && typeof value === 'object' && !Array.isArray(value) ? value : null
  const args = input && typeof input === 'object' && !Array.isArray(input) ? input : {}

  if (!obj) {
    if (Array.isArray(value)) metadata.itemCount = value.length
    return metadata
  }

  if (tool === 'sap_read_source') {
    if (typeof obj.type === 'string') metadata.type = obj.type
    if (typeof obj.name === 'string') metadata.name = obj.name
    if (typeof obj.state === 'string') metadata.state = obj.state
    if (typeof obj.method === 'string') metadata.method = obj.method
    if (typeof obj.part === 'string') metadata.part = obj.part
    if (Number.isInteger(obj.startLine)) metadata.startLine = obj.startLine
    if (Array.isArray(obj.lines)) metadata.returnedLines = obj.lines.length
    if (Number.isInteger(obj.totalLines)) metadata.totalLines = obj.totalLines
    if (obj.nextLine !== undefined) metadata.nextLine = obj.nextLine
    return metadata
  }

  if (tool === 'sap_table_data') {
    const table = obj.table ?? args.table
    if (typeof table === 'string') metadata.table = table
    if (Array.isArray(obj.rows)) {
      metadata.rowCount = obj.rows.length
      const firstRow = obj.rows[0]
      if (firstRow && typeof firstRow === 'object' && !Array.isArray(firstRow)) {
        const cols = Object.keys(firstRow)
        metadata.columnCount = cols.length
        metadata.columns = cols.slice(0, 50)
      }
    }
    if (typeof obj.truncated === 'boolean') metadata.truncated = obj.truncated
    return metadata
  }

  if (tool === 'sap_where_used') {
    const name = obj.name ?? args.name
    if (typeof name === 'string') metadata.name = name
    if (Array.isArray(obj.hits)) metadata.hitCount = obj.hits.length
    if (typeof obj.truncated === 'boolean') metadata.truncated = obj.truncated
    return metadata
  }

  if (tool === 'sap_operations_catalog') {
    const items = Array.isArray(obj.tools) ? obj.tools : []
    metadata.toolCount = items.length
    const names = items.map((item) => item?.name).filter((name) => typeof name === 'string')
    if (names.length) {
      metadata.toolNames = names.slice(0, 50)
      if (names.length > 50) metadata.toolNamesTruncated = true
    }
    return metadata
  }

  if (tool === 'sap_source_search') {
    if (typeof args.query === 'string') metadata.query = args.query
    if (Array.isArray(obj.matches)) metadata.matchCount = obj.matches.length
    if (Array.isArray(obj.skippedObjects)) metadata.skippedCount = obj.skippedObjects.length
    if (typeof obj.truncated === 'boolean') metadata.truncated = obj.truncated
    return metadata
  }

  if (tool === 'sap_table_definition') {
    const name = obj.name ?? args.name
    if (typeof name === 'string') metadata.name = name
    if (Array.isArray(obj.fields)) metadata.fieldCount = obj.fields.length
    return metadata
  }

  if (tool === 'sap_class_overview' || tool === 'sap_outline') {
    const name = obj.name ?? args.name
    if (typeof name === 'string') metadata.name = name
    if (typeof obj.type === 'string') metadata.type = obj.type
    for (const [field, key] of [
      ['methods', 'methodCount'],
      ['attributes', 'attributeCount'],
      ['events', 'eventCount'],
      ['types', 'typeCount'],
      ['interfaces', 'interfaceCount'],
      ['parameters', 'parameterCount']
    ]) {
      if (Array.isArray(obj[field])) metadata[key] = obj[field].length
    }
    return metadata
  }

  if (tool === 'sap_run_unit_tests') {
    const type = obj.type ?? args.type
    const name = obj.name ?? args.name
    if (typeof type === 'string') metadata.type = type
    if (typeof name === 'string') metadata.name = name
    if (Array.isArray(obj.details)) metadata.detailCount = obj.details.length
    return metadata
  }

  if (tool === 'sap_search') {
    if (typeof args.query === 'string') metadata.query = args.query
    const items = Array.isArray(obj.results) ? obj.results : Array.isArray(obj.items) ? obj.items : null
    if (items) metadata.resultCount = items.length
    return metadata
  }

  const keys = Object.keys(obj)
  metadata.keys = keys.slice(0, 25)
  const arrayCounts = {}
  for (const key of keys) {
    if (Array.isArray(obj[key])) arrayCounts[key] = obj[key].length
  }
  if (Object.keys(arrayCounts).length > 0) metadata.arrayCounts = arrayCounts
  if (typeof obj.truncated === 'boolean') metadata.truncated = obj.truncated
  return metadata
}

async function isGitRepository(realRoot, signal) {
  try {
    await runGit(['rev-parse', '--git-dir'], { cwd: realRoot, signal })
    return true
  } catch (error) {
    signal?.throwIfAborted()
    if (error?.code === 128) return false
    return false
  }
}

async function ensureDirectoryChain(realRoot, relativeDir) {
  const parts = relativeDir.split('/')
  let parent = realRoot
  for (const part of parts) {
    const candidate = join(parent, part)
    await mkdir(candidate, { mode: 0o700 }).catch((error) => {
      if (error.code !== 'EEXIST') throw error
    })
    const info = await lstat(candidate, { bigint: true })
    if (!info.isDirectory()) {
      throw new Error('SAP ADE context directory must be a regular local directory without symlinks.')
    }
    const canonical = await realpath(candidate)
    if (dirname(canonical) !== parent) {
      throw new Error('SAP ADE context directory escapes the worktree root.')
    }
    parent = canonical
  }
  return parent
}

async function ensureContextIgnoreFile(directory) {
  const ignorePath = join(directory, '.gitignore')
  let handle
  try {
    handle = await open(
      ignorePath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0),
      0o600
    )
    await handle.writeFile(CONTEXT_IGNORE_MARKER, 'utf8')
    await handle.sync()
    await handle.close()
    handle = undefined
    return
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  } finally {
    await handle?.close().catch(() => {})
  }
  const info = await lstat(ignorePath)
  if (!info.isFile()) {
    throw new Error('SAP ADE context .gitignore must be a regular file.')
  }
  const existing = await readFile(ignorePath, 'utf8')
  const lines = existing.split(/\r?\n/).map((line) => line.trim())
  if (!lines.includes('*')) {
    throw new Error('SAP ADE context directory is occupied by an incompatible .gitignore.')
  }
}

async function ensureContextDirectory(worktreeRoot, contextDirectory, signal) {
  const realRoot = await realpath(worktreeRoot)
  const inGit = await isGitRepository(realRoot, signal)
  if (inGit) {
    const tracked = await runGit(['ls-files', '--', contextDirectory], { cwd: realRoot, signal })
    if (tracked.stdout.trim().length > 0) {
      throw new Error('Git already tracks the SAP ADE context directory.')
    }
  }
  const directory = await ensureDirectoryChain(realRoot, contextDirectory)
  await ensureContextIgnoreFile(directory)
  async function requireIgnored(relativePath) {
    if (!inGit) return
    await runGit(['check-ignore', '-q', '--', relativePath], { cwd: realRoot, signal }).catch((error) => {
      if (error.code === 1) throw new Error('Git does not ignore SAP ADE context artifacts.')
      throw error
    })
  }
  return { realRoot, directory, requireIgnored }
}

export async function pruneContextArtifacts(directory, {
  maxFiles = DEFAULT_CONTEXT_MAX_FILES,
  maxAgeMs = DEFAULT_CONTEXT_MAX_AGE_MS,
  now = Date.now(),
  keepFilename
} = {}) {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return { removed: [] }
    throw error
  }
  const files = []
  for (const entry of entries) {
    if (entry.name === '.gitignore' || entry.name.startsWith('.')) continue
    if (!entry.isFile()) continue
    const fullPath = join(directory, entry.name)
    const info = await stat(fullPath).catch(() => null)
    if (!info?.isFile()) continue
    files.push({ name: entry.name, fullPath, mtimeMs: info.mtimeMs })
  }
  const removed = []
  const remaining = []
  for (const file of files) {
    if (file.name !== keepFilename && Number.isFinite(maxAgeMs) && maxAgeMs >= 0 && now - file.mtimeMs > maxAgeMs) {
      await rm(file.fullPath, { force: true }).catch(() => {})
      removed.push(file.name)
    } else {
      remaining.push(file)
    }
  }
  if (Number.isInteger(maxFiles) && maxFiles >= 0 && remaining.length > maxFiles) {
    remaining.sort((left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name))
    let excess = remaining.length - maxFiles
    for (const file of remaining) {
      if (excess <= 0) break
      if (file.name === keepFilename) continue
      await rm(file.fullPath, { force: true }).catch(() => {})
      removed.push(file.name)
      excess--
    }
  }
  return { removed }
}

export async function cleanupContextDirectory(worktreeRoot, {
  contextDirectory = DEFAULT_CORE_CONFIG.contextDirectory ?? DEFAULT_CONTEXT_DIRECTORY,
  maxFiles = DEFAULT_CONTEXT_MAX_FILES,
  maxAgeMs = DEFAULT_CONTEXT_MAX_AGE_MS,
  removeAll = false,
  now = Date.now()
} = {}) {
  const normalized = normalizeContextDirectory(contextDirectory)
  const realRoot = await realpath(worktreeRoot)
  let current = realRoot
  for (const part of normalized.split('/')) {
    const candidate = join(current, part)
    const info = await lstat(candidate, { bigint: true }).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!info) return { removed: [] }
    if (!info.isDirectory()) {
      throw new Error('SAP ADE context directory must be a regular local directory without symlinks.')
    }
    const canonical = await realpath(candidate)
    if (dirname(canonical) !== current) {
      throw new Error('SAP ADE context directory escapes the worktree root.')
    }
    current = canonical
  }
  return pruneContextArtifacts(current, {
    maxFiles: removeAll ? 0 : maxFiles,
    maxAgeMs: removeAll ? -1 : maxAgeMs,
    now
  })
}

export async function spillMcpPayload({
  worktreeRoot,
  tool,
  input = {},
  value,
  thresholdBytes = DEFAULT_CONTEXT_SPILL_THRESHOLD_BYTES,
  contextDirectory = DEFAULT_CORE_CONFIG.contextDirectory ?? DEFAULT_CONTEXT_DIRECTORY,
  maxFiles = DEFAULT_CONTEXT_MAX_FILES,
  maxAgeMs = DEFAULT_CONTEXT_MAX_AGE_MS,
  previewMaxChars = DEFAULT_PREVIEW_MAX_CHARS,
  previewMaxLines = DEFAULT_PREVIEW_MAX_LINES,
  now = () => Date.now(),
  signal
}) {
  if (isSpilledMcpResult(value)) return { spilled: false, value }
  const limit = resolveSpillThresholdBytes(thresholdBytes, {})
  if (!Number.isFinite(limit) || limit <= 0) return { spilled: false, value }

  const rawSerialized = typeof value === 'string' ? value : JSON.stringify(value ?? null)
  const payloadBytes = Buffer.byteLength(rawSerialized, 'utf8')
  if (payloadBytes <= limit) return { spilled: false, value }

  const normalizedDir = normalizeContextDirectory(contextDirectory)
  const { format, extension, content } = serializeSpillArtifact(tool, value)
  const fileBytes = Buffer.byteLength(content, 'utf8')
  const timestamp = now()
  const id = `${sanitizeToolSlug(tool)}-${timestamp}-${randomBytes(4).toString('hex')}`
  const filename = `${id}.${extension}`
  const filePath = `${normalizedDir}/${filename}`

  const { directory, requireIgnored } = await ensureContextDirectory(worktreeRoot, normalizedDir, signal)
  await requireIgnored(filePath)
  await writeSnapshotFile(directory, filename, content, signal)
  await pruneContextArtifacts(directory, { maxFiles, maxAgeMs, now: timestamp, keepFilename: filename }).catch(() => {})

  const sapUri = buildSpillSapUri(tool, input, value)
  const metadata = extractSpillMetadata(tool, input, value, { lineCount: countLines(content) })
  const preview = buildSpillPreviewText(content, { maxChars: previewMaxChars, maxLines: previewMaxLines })

  const compact = {
    spilled: true,
    tool,
    id,
    filePath,
    ...(sapUri ? { sapUri } : {}),
    sizeBytes: fileBytes,
    payloadBytes,
    format,
    metadata,
    preview,
    hint: `Full response saved to ${filePath} (${fileBytes} bytes). Read specific line ranges or search this file locally.`
  }
  return { spilled: true, value: compact }
}

export function withContextSpilling(call, options = {}) {
  return async function callWithContextSpilling(scope, tool, input, signal) {
    const value = await call(scope, tool, input, signal)
    if (isSpilledMcpResult(value)) return value
    const rawThreshold = typeof options.thresholdBytes === 'function'
      ? await options.thresholdBytes(scope, tool)
      : options.thresholdBytes
    const thresholdBytes = resolveSpillThresholdBytes(rawThreshold, options.env ?? process.env)
    if (!Number.isFinite(thresholdBytes) || thresholdBytes <= 0) return value
    const worktreeRoot = typeof options.resolveWorktreeRoot === 'function'
      ? options.resolveWorktreeRoot(scope)
      : scope?.path
    if (typeof worktreeRoot !== 'string' || worktreeRoot.trim().length === 0) return value
    const outcome = await spillMcpPayload({
      worktreeRoot,
      tool,
      input,
      value,
      thresholdBytes,
      contextDirectory: options.contextDirectory ?? DEFAULT_CONTEXT_DIRECTORY,
      maxFiles: options.maxFiles ?? DEFAULT_CONTEXT_MAX_FILES,
      maxAgeMs: options.maxAgeMs ?? DEFAULT_CONTEXT_MAX_AGE_MS,
      previewMaxChars: options.previewMaxChars ?? DEFAULT_PREVIEW_MAX_CHARS,
      previewMaxLines: options.previewMaxLines ?? DEFAULT_PREVIEW_MAX_LINES,
      ...(options.now ? { now: options.now } : {}),
      signal
    })
    return outcome.value
  }
}
