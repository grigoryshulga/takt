import { createHash } from 'node:crypto'
import { boundedUnifiedDiff, formatAbap } from './abap-format.mjs'
import { readRelativeFile, replaceRelativeFile, validRelativePath } from '../git/safe-file.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

const maxFiles = 20
const maxFileBytes = 1024 * 1024
const maxBatchBytes = 4 * 1024 * 1024
const maxDiffBytes = 64 * 1024
const decoder = new TextDecoder('utf-8', { fatal: true })

const messages = {
  en: {
    paths: 'Provide 1 to 20 worktree-relative .abap paths.',
    path: (path) => `Format only regular .abap files inside the worktree: ${path}`,
    hidden: (path) => `Do not format Git or plugin state files: ${path}`,
    indent: 'Indent size must be 2, 3 or 4 spaces.',
    keywordCase: 'Keyword case must be preserve, upper or lower.',
    read: (path) => `Cannot read ${path} as UTF-8 ABAP source.`,
    nuls: (path) => `${path} contains NUL bytes.`,
    large: (path) => `${path} is larger than 1 MiB.`,
    batch: 'The selected files exceed the 4 MiB formatting budget.',
    changed: 'Files changed while formatting. Re-read them and retry.',
    cancelled: 'Formatting was cancelled.'
  },
  ru: {
    paths: 'Укажите от 1 до 20 относительных путей .abap внутри worktree.',
    path: (path) => `Форматировать можно только обычные .abap-файлы внутри worktree: ${path}`,
    hidden: (path) => `Нельзя форматировать служебные файлы Git и плагина: ${path}`,
    indent: 'Размер отступа должен быть 2, 3 или 4 пробела.',
    keywordCase: 'Регистр ключевых слов: preserve, upper или lower.',
    read: (path) => `Не удалось прочитать ${path} как исходник ABAP в UTF-8.`,
    nuls: (path) => `Файл ${path} содержит байты NUL.`,
    large: (path) => `Файл ${path} больше 1 МиБ.`,
    batch: 'Выбранные файлы превышают лимит форматирования 4 МиБ.',
    changed: 'Файлы изменились во время форматирования. Прочитайте их заново и повторите.',
    cancelled: 'Форматирование отменено.'
  }
}

const sha256 = (buffer) => createHash('sha256').update(buffer).digest('hex')

function normalizeInput(input, text, config) {
  if (!Array.isArray(input?.paths) || input.paths.length < 1 || input.paths.length > maxFiles ||
      input.paths.some((path) => typeof path !== 'string' || !path)) throw new Error(text.paths)
  const indentSize = input.indentSize ?? 2
  if (!Number.isInteger(indentSize) || indentSize < 2 || indentSize > 4) throw new Error(text.indent)
  const keywordCase = input.keywordCase ?? 'preserve'
  if (!['preserve', 'upper', 'lower'].includes(keywordCase)) throw new Error(text.keywordCase)
  const paths = [...new Set(input.paths)]
  for (const path of paths) {
    if (!validRelativePath(path, 1024) || !/\.abap$/i.test(path)) throw new Error(text.path(path))
    const [first] = path.split('/')
    const prefixes = config.hiddenWorktreePrefixes ?? DEFAULT_CORE_CONFIG.hiddenWorktreePrefixes
    if (first === '.git' || prefixes.some((prefix) => first.startsWith(prefix))) throw new Error(text.hidden(path))
  }
  return {
    paths, write: input.write === true, indentSize, keywordCase, includeDiff: input.includeDiff === true
  }
}

/**
 * Format one batch of worktree-relative ABAP files.
 * Hooks: `verifyScope` re-proves worktree focus before every write, `signal` cancels,
 * `locale` selects Russian panel copy or English agent copy.
 */
export async function formatLocalAbapFiles(root, input, hooks = {}) {
  const text = messages[hooks.locale === 'ru' ? 'ru' : 'en']
  const config = hooks.config ?? DEFAULT_CORE_CONFIG
  const options = normalizeInput(input, text, config)
  const files = []
  let totalBytes = 0
  // Phase 1: read, decode, format and verify every file before the first byte is written.
  for (const path of options.paths) {
    hooks.signal?.throwIfAborted()
    let read
    try {
      read = await readRelativeFile(root, path, { maxBytes: maxFileBytes, signal: hooks.signal })
    } catch (error) {
      hooks.signal?.throwIfAborted()
      if (/больше|too large|слишком велик/i.test(error.message)) throw new Error(text.large(path))
      throw new Error(text.read(path))
    }
    totalBytes += read.bytes.length
    if (totalBytes > maxBatchBytes) throw new Error(text.batch)
    let source
    try {
      source = decoder.decode(read.bytes)
    } catch {
      throw new Error(text.read(path))
    }
    if (source.includes('\0')) throw new Error(text.nuls(path))
    const bom = read.bytes.length >= 3 && read.bytes[0] === 0xef && read.bytes[1] === 0xbb && read.bytes[2] === 0xbf
    const result = formatAbap(source, { indentSize: options.indentSize, keywordCase: options.keywordCase })
    const formatted = bom ? `\uFEFF${result.formatted}` : result.formatted
    const formattedBytes = Buffer.from(formatted, 'utf8')
    // Compare raw bytes so a UTF-8 BOM or line-ending change is reported accurately.
    const changed = !formattedBytes.equals(read.bytes)
    files.push({
      path, read, source, result: { ...result, changed, formatted }, formattedForDiff: result.formatted, formattedBytes
    })
  }
  const response = {
    write: options.write,
    indentSize: options.indentSize,
    keywordCase: options.keywordCase,
    changedCount: files.filter(({ result }) => result.changed).length,
    writtenCount: 0,
    files: [],
    diffTruncated: false
  }
  let diffBytes = 0
  let diffStopped = false
  for (const file of files) {
    const entry = {
      path: file.path,
      changed: file.result.changed,
      written: false,
      beforeDigest: file.read.digest,
      afterDigest: sha256(file.formattedBytes),
      linesChanged: file.result.linesChanged,
      totalLines: file.result.totalLines,
      warnings: file.result.warnings
    }
    if (options.includeDiff && file.result.changed && !diffStopped) {
      const { diff, truncated } = boundedUnifiedDiff(file.source, file.formattedForDiff, file.path)
      const size = Buffer.byteLength(diff, 'utf8')
      if (truncated || diffBytes + size > maxDiffBytes) {
        response.diffTruncated = true
        diffStopped = true
      } else {
        entry.diff = diff
        diffBytes += size
      }
    }
    response.files.push(entry)
  }
  if (!options.write) return response
  const pending = files.filter(({ result }) => result.changed)
  if (!pending.length) return response
  for (const [index, file] of pending.entries()) {
    const entry = response.files.find((item) => item.path === file.path)
    if (hooks.signal?.aborted) {
      markRemaining(pending, index, response, text.cancelled)
      return finishPartial(response, hooks.signal)
    }
    try {
      await hooks.verifyScope?.()
      hooks.signal?.throwIfAborted()
      await replaceRelativeFile(root, file.path, file.formattedBytes, file.read, { signal: hooks.signal })
      entry.written = true
      response.writtenCount++
    } catch (error) {
      hooks.signal?.throwIfAborted()
      if (response.writtenCount === 0) throw error
      entry.error = error instanceof Error ? error.message : String(error)
      markRemaining(pending, index + 1, response, text.cancelled)
      return finishPartial(response)
    }
  }
  return response
}

function markRemaining(pending, start, response, message) {
  for (let index = start; index < pending.length; index++) {
    const entry = response.files.find((item) => item.path === pending[index].path)
    if (entry && !entry.written) entry.error ??= message
  }
  response.cancelled = true
}

function finishPartial(response, signal) {
  if (signal?.reason instanceof Error) response.reason = signal.reason.message
  return response
}
