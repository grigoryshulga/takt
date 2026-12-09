import { createHash } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { alignClassSourceForCompare } from '../abap/abap-format.mjs'
import { abapFileName, objectIdentifier } from '../abap/abap-names.mjs'
import { runGit } from './git-command.mjs'
import { snapshotDirectory, writeSnapshotFile } from './snapshots.mjs'
import { diffSuffix, writeDiffDocument } from '../ui-models/diff-document.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

// Existing Orca worktrees keep their byte-identical marker, so a confirmed
// snapshot directory is never rejected after a host migration.
const snapshotIgnore = (config) => config.diffDirectory === '.orca-sap-diffs'
  ? '# Снимки сравнения SAP Worktrees\n*\n'
  : '# Снимки сравнения SAP ADE\n*\n'
export const classParts = { localsDef: 'locals_def', localsImp: 'locals_imp', macros: 'macros', testClasses: 'testclasses' }
export const sourceText = (lines) => lines.length ? `${lines.join('\n')}\n` : ''
const objectPattern = new RegExp(`^${objectIdentifier}$`, 'i')
const kinds = new Map([
  ['CLASS', 'CLASS'], ['CLAS', 'CLASS'], ['INTERFACE', 'INTERFACE'], ['INTF', 'INTERFACE'],
  ['REPORT', 'REPORT'], ['INCLUDE', 'INCLUDE'], ['INCL', 'INCLUDE'], ['FUNCTION', 'FUNCTION'], ['FUNC', 'FUNCTION']
])

export function sourceTarget({ type, name }) {
  const kind = kinds.get(type)
  if (!kind || typeof name !== 'string' || !objectPattern.test(name)) return null
  return { type: kind, name: name.toUpperCase() }
}

export async function localSources(root, target, signal) {
  const encoded = abapFileName(target.name)
  const extensions = { CLASS: 'clas', INTERFACE: 'intf', REPORT: 'prog', INCLUDE: 'prog' }
  const prefix = `${encoded}.${extensions[target.type]}`
  const expected = [target.type === 'FUNCTION' ? `*.fugr.${encoded}.abap` : `${prefix}.abap`]
  if (target.type === 'CLASS') expected.push(...Object.values(classParts).map((part) => `${prefix}.${part}.abap`))
  const pathspecs = expected.map((name) => `:(icase,glob)**/${name}`)
  const command = (args) => runGit([...args, '--', ...pathspecs], {
    cwd: root, signal, maxBuffer: 1024 * 1024
  })
  const [listed, removed] = await Promise.all([
    command(['ls-files', '-z', '--cached', '--others', '--exclude-standard']),
    command(['diff', '--name-only', '--no-renames', '--diff-filter=D', '-z', 'HEAD'])
  ])
  const deleted = new Set(removed.stdout.split('\0').filter(Boolean))
  const selected = new Set([...listed.stdout.split('\0').filter(Boolean), ...deleted])
  const files = new Map()
  const missingFromCheckout = []
  const realRoot = await realpath(root)
  for (const path of selected) {
    const key = basename(path).toLowerCase()
    const actual = await realpath(resolve(realRoot, path)).catch((error) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (actual === null && !deleted.has(path)) {
      missingFromCheckout.push(path)
      continue
    }
    if (actual !== null) {
      const resolvedPath = relative(realRoot, actual)
      if (resolvedPath.split(/[\\/]/)[0] === '..' || isAbsolute(resolvedPath)) throw new Error('Локальный исходник находится вне worktree.')
      if (!(await stat(actual)).isFile()) throw new Error('Локальный исходник должен быть обычным файлом.')
    }
    if (files.has(key)) throw new Error(`В worktree несколько файлов с именем ${key}.`)
    files.set(key, { path, actual })
  }
  if (target.type === 'FUNCTION' && files.size > 1) throw new Error('В worktree несколько исходников этого функционального модуля.')
  if (target.type === 'CLASS' && new Set([...files.values()].map(({ path }) => dirname(path))).size > 1) {
    throw new Error('Части класса лежат в разных каталогах. Оставьте один комплект файлов для сравнения.')
  }
  return { files, prefix, pathspecs, missingFromCheckout }
}

function gitPatchPath(side, path) {
  const value = `${side}/${path}`
  if (!/[\u0000-\u0020"\\\u007f]/.test(value)) return value
  const escaped = value.replace(/[\u0000-\u001f"\\\u007f]/g, (char) => {
    if (char === '"' || char === '\\') return `\\${char}`
    return `\\${char.charCodeAt(0).toString(8).padStart(3, '0')}`
  })
  return `"${escaped}"`
}

async function compareFile(temp, before, after, path, signal) {
  if (before === after) return { patch: '', change: { path, status: 'unchanged', added: 0, deleted: 0 } }
  const oldFile = before === null ? '/dev/null' : join(temp, 'before')
  const newFile = after === null ? '/dev/null' : join(temp, 'after')
  await Promise.all([
    before === null ? null : writeFile(oldFile, before),
    after === null ? null : writeFile(newFile, after)
  ])
  let output
  try {
    await runGit(['diff', '--no-index', '--no-color', '--no-ext-diff', '--text',
      '--output-indicator-new=+', '--output-indicator-old=-', '--output-indicator-context= ', '--', oldFile, newFile], {
      cwd: temp, signal, maxBuffer: 8 * 1024 * 1024
    })
    return { patch: '', change: { path, status: 'unchanged', added: 0, deleted: 0 } }
  } catch (error) {
    if (error.code !== 1 || typeof error.stdout !== 'string') throw error
    output = error.stdout
  }
  const lines = output.split('\n')
  const firstHunk = lines.findIndex((line) => line.startsWith('@@ '))
  const hunks = firstHunk < 0 ? [] : lines.slice(firstHunk)
  let added = 0
  let deleted = 0
  for (const line of hunks) {
    if (line.startsWith('+')) added += 1
    if (line.startsWith('-')) deleted += 1
  }
  const status = before === null ? 'added' : after === null ? 'deleted' : 'modified'
  const oldPath = gitPatchPath('a', path)
  const newPath = gitPatchPath('b', path)
  const header = `diff --git ${oldPath} ${newPath}`
  const headers = firstHunk < 0 ? [header, ...lines.slice(1)] : [
    header, ...lines.slice(1, firstHunk - 2),
    `--- ${before === null ? '/dev/null' : oldPath}`, `+++ ${after === null ? '/dev/null' : newPath}`, ...hunks
  ]
  return { patch: headers.join('\n'), change: { path, status, added, deleted } }
}

export async function compareSnapshots(before, after, signal, config = DEFAULT_CORE_CONFIG) {
  const temp = await mkdtemp(join(tmpdir(), config.tempPrefixes.diff))
  try {
    let patch = ''
    const fileChanges = []
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const compared = await compareFile(temp, before.get(path) ?? null, after.get(path) ?? null, path, signal)
      patch += compared.patch
      fileChanges.push(compared.change)
    }
    return { patch, fileChanges }
  } finally {
    await rm(temp, { force: true, recursive: true })
  }
}

export async function compareSources(localFiles, target, source, signal,
  { patchLimit = 58_000, includeContext = false } = {}, config = DEFAULT_CORE_CONFIG) {
  const { files, prefix } = localFiles
  const isSource = (lines) => Array.isArray(lines) && lines.every((line) => typeof line === 'string')
  if (!isSource(source?.lines) || (source.name != null && source.name !== target.name) ||
      (source.type != null && source.type !== target.type)) {
    throw new Error('Адаптер SAP вернул исходник в неизвестном формате.')
  }
  if (target.type === 'FUNCTION' && source.function?.state != null && source.function.state !== 'ACTIVE') {
    throw new Error('SAP вернул черновик функционального модуля вместо активного исходника.')
  }
  const primary = target.type === 'FUNCTION' ? files.keys().next().value : `${prefix}.abap`
  if (target.type === 'FUNCTION' && typeof source.group === 'string' && source.group) {
    const group = source.group.toLowerCase().replaceAll('/', '#')
    if (primary !== `${group}.fugr.${abapFileName(target.name)}.abap`) {
      throw new Error('Локальный функциональный модуль относится к другой группе функций.')
    }
  }
  const remote = new Map([[primary, source.lines]])
  if (target.type === 'CLASS') {
    for (const [property, suffix] of Object.entries(classParts)) {
      const lines = source.locals?.[property]
      if (lines == null) continue
      if (!isSource(lines)) throw new Error('SAP вернул некорректную локальную секцию класса.')
      if (lines.length) remote.set(`${prefix}.${suffix}.abap`, lines)
    }
  }
  const temp = await mkdtemp(join(tmpdir(), config.tempPrefixes.diff))
  let diff = ''
  const fileChanges = []
  const missingLocal = []
  const unavailableSap = []
  const sources = []
  let localSource
  try {
    for (const key of new Set([...remote.keys(), ...files.keys()])) {
      const file = files.get(key)
      if (!file) {
        missingLocal.push(key)
        continue
      }
      // Older backends can omit `locals` even if local includes exist in SAP.
      if (target.type === 'CLASS' && key !== primary && source.locals == null) {
        unavailableSap.push(file.path)
        continue
      }
      const lines = remote.get(key)
      if (!file.actual && !lines) continue
      const contents = file.actual ? await readFile(file.actual, { signal }) : null
      const text = contents === null ? null : contents.toString().replaceAll('\r\n', '\n')
      if (includeContext && key === primary && contents !== null) {
        localSource = { path: file.path, sourceFingerprint: createHash('sha256').update(contents).digest('hex') }
      }
      let before = lines ? sourceText(lines) : null
      if (target.type === 'CLASS' && key === primary && before !== null && text !== null) {
        before = alignClassSourceForCompare(before, text)
      }
      const compared = await compareFile(temp, before, text, file.path, signal)
      diff += compared.patch
      fileChanges.push(compared.change)
      if (includeContext && compared.change.status === 'modified') sources.push([file.path, before, text])
    }
  } finally {
    await rm(temp, { force: true, recursive: true })
  }
  const output = Buffer.from(diff)
  const truncated = output.length > patchLimit
  const end = truncated ? output.lastIndexOf(10, patchLimit - 1) + 1 : output.length
  return {
    patch: output.subarray(0, end).toString(), truncated, fileChanges, missingLocal, unavailableSap,
    comparedAt: Date.now(), paths: [...files.values()].map((file) => file.path), etag: source.etag ?? null,
    ...(includeContext ? { sources, ...(localSource ? { localSource } : {}) } : {})
  }
}

export async function saveDiffFile(root, filename, contents, signal, config = DEFAULT_CORE_CONFIG) {
  const path = `${config.diffDirectory}/${filename}`
  const { directory, requireIgnored } = await snapshotDirectory(root, config.diffDirectory, snapshotIgnore(config), signal)
  await requireIgnored(path)
  await writeSnapshotFile(directory, filename, contents, signal)
  return path
}

async function writeSnapshot(root, filename, metadata, patch, sources, signal, config) {
  const document = writeDiffDocument(metadata, patch, sources)
  const path = await saveDiffFile(root, filename, document, signal, config)
  return { path, contentBytes: Buffer.byteLength(document), contentDigest: createHash('sha256').update(document).digest('hex'),
    approval: metadata.approval }
}

export function operationHunks(patch) {
  if (typeof patch !== 'string') return null
  const normalized = patch.replace(/\r\n/g, '\n').replace(/^=+\n/, '')
  if (!normalized) return []
  const lines = normalized.replace(/\n$/, '').split('\n')
  const firstHunk = lines.findIndex((line) => line.startsWith('@@ '))
  if (firstHunk < 0) return lines.every((line) => /^(?:diff --git |index |--- |\+\+\+ |={3,}$)/.test(line)) ? [] : null
  const hunks = lines.slice(firstHunk)
  let oldLines = 0
  let newLines = 0
  let hasHunk = false
  let changes = 0
  for (const line of hunks) {
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@(?: .*)?$/.exec(line)
    if (hunk && !oldLines && !newLines) {
      oldLines = Number(hunk[1] ?? 1)
      newLines = Number(hunk[2] ?? 1)
      hasHunk = true
    } else if (hasHunk && /^[ +-]/.test(line)) {
      if (line[0] !== '+') oldLines--
      if (line[0] !== '-') newLines--
      if (line[0] !== ' ') changes++
      if (oldLines < 0 || newLines < 0) return null
    } else if (!(hasHunk && line === '\\ No newline at end of file')) {
      return null
    }
  }
  return hasHunk && changes && !oldLines && !newLines ? hunks : null
}

function redactReviewValue(value, redact) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((item) => redactReviewValue(item, redact))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [key, redactReviewValue(item, redact)]))
  return value
}

function batchFilePath(index, target, block, extension) {
  const base = `${String(index + 1).padStart(2, '0')} · ${target.type} ${target.name}`
  return base + (block ? ` · ${block}` : '') + '.' + extension
}

const batchSourceBudget = 8 * 1024 * 1024

async function writeBatchDiffDocument(root, review, signal, config) {
  const { id, workspaceId, token, reviewDigest, target, approval, title, description, detail, comparedAt,
    warnings, redactText: redact, steps = [], initialStep } = review
  const files = []
  const patches = []
  const unrenderable = []
  let complete = review.complete !== false
  for (const step of steps) {
    const { index = 0, totalSteps = steps.length, target: object = { type: 'operation', name: 'step' },
      operation, tierLabel, transport, syntaxMode, after, dependsOn, changes = [] } = step
    if (!changes.length) complete = false
    for (const change of changes) {
      const meta = { stepIndex: index + 1, totalSteps, object, tierLabel, transport, syntaxMode,
        ...(Array.isArray(dependsOn) && dependsOn.length ? { dependsOn } : {}),
        ...(after ? { after } : {}), ...(change.block ? { block: change.block } : {}) }
      if (change.summary) {
        const filePath = batchFilePath(index, object, undefined, 'json')
        const compared = await compareSnapshots(new Map(), new Map([[filePath,
          JSON.stringify(redactReviewValue(change.summary, redact), null, 2) + '\n']]), signal, config)
        files.push({ path: filePath, status: 'added', added: compared.fileChanges[0]?.added ?? 0, deleted: 0, ...meta })
        patches.push(compared.patch)
        continue
      }
      const hunks = operationHunks(change.patch)
      const extension = operation === 'sap_write_ddic' ? 'json' : 'abap'
      const filePath = batchFilePath(index, object, change.block, extension)
      const unchanged = change.changed === false && hunks?.length === 0
      if ((!unchanged && (change.changed !== true || !hunks?.length)) || files.some(({ path }) => path === filePath)) {
        complete = false
        unrenderable.push(redactReviewValue({ step: index + 1, object, ...change }, redact))
        continue
      }
      const added = hunks.filter((line) => line.startsWith('+')).length
      const deleted = hunks.filter((line) => line.startsWith('-')).length
      files.push({ path: filePath, status: unchanged ? 'unchanged' : 'modified', added, deleted, ...meta })
      if (!unchanged) {
        const a = gitPatchPath('a', filePath)
        const b = gitPatchPath('b', filePath)
        const header = 'diff --git ' + a + ' ' + b + '\n--- ' + a + '\n+++ ' + b + '\n'
        const lines = hunks.map((line) => /^[ +-]/.test(line) ? line[0] + redact(line.slice(1)) :
          line.replace(/^(@@ .*? @@)( .*)$/, (_, range, context) => range + redact(context)))
        patches.push(header + lines.join('\n') + '\n')
      }
    }
  }
  const safeWarnings = [...new Set(warnings.map(redact))]
  if (!patches.length && steps.length) {
    const summaryPath = batchFilePath(steps.length, { type: 'batch', name: 'Пакетная загрузка' }, undefined, 'json')
    const compared = await compareSnapshots(new Map(), new Map([[summaryPath,
      JSON.stringify(redactReviewValue(review.evidence ?? {}, redact), null, 2) + '\n']]), signal, config)
    files.push({ path: summaryPath, status: 'added', added: compared.fileChanges[0]?.added ?? 0, deleted: 0,
      stepIndex: steps.length, totalSteps: steps.length })
    patches.push(compared.patch)
  }
  const rawSources = Array.isArray(review.sources) ? review.sources : steps.flatMap((step) => step.sources ?? [])
  let sources = rawSources.map(([path, before, after]) => [
    typeof path === 'string' ? redact(path) : path,
    typeof before === 'string' ? redact(before) : before,
    typeof after === 'string' ? redact(after) : after
  ])
  if (sources.length && new TextEncoder().encode(JSON.stringify(sources)).byteLength > batchSourceBudget) {
    sources = []
    safeWarnings.push('Контекст исходников превысил 8 МиБ и не сохранён. Показаны только изменения.')
  }
  if (!complete) safeWarnings.push('SAP вернул неполное сравнение пакетной загрузки. Подтверждение плана недоступно.')
  const uniqueWarnings = [...new Set(safeWarnings)]
  const details = { ...redactReviewValue(review.evidence ?? {}, redact), steps: steps.map(({ index, target: object,
    operation, syntaxMode, transport, state, after: stepAfter, dependsOn, changes = [] }) => ({
    index: index + 1, target: object, operation, syntaxMode, transport, state,
    ...(Array.isArray(dependsOn) && dependsOn.length ? { dependsOn } : {}),
    ...(stepAfter ? { after: stepAfter } : {}), changes: changes.map((change) => change.summary
      ? { summary: redactReviewValue(change.summary, redact) }
      : { block: change.block ?? null, changed: change.changed === true }) })) }
  if (unrenderable.length) details.unrenderable = unrenderable
  const safeApproval = redactReviewValue(approval, redact)
  return writeSnapshot(root, 'batch-' + steps.length + '-' + id.slice(0, 8) + diffSuffix, {
    ...redactReviewValue({ title, ...(description ? { description } : {}), detail, target }, redact), workspaceId, token, reviewDigest, comparedAt,
    ...(Number.isInteger(initialStep) && initialStep >= 0 ? { initialStep } : {}),
    before: 'SAP до операции', after: 'Предлагаемые изменения', files, warnings: uniqueWarnings,
    reviewDetails: JSON.stringify(details, null, 2),
    approval: { ...safeApproval, kind: approval.kind, id: approval.id, canApprove: complete && approval.canApprove }
  }, patches.join(''), sources, signal, config)
}

export async function writeOperationDiffDocument(root, review, signal, config = DEFAULT_CORE_CONFIG) {
  const { id, workspaceId, token, reviewDigest, path, target, approval, title, description, detail, comparedAt,
    warnings, evidence, changes, redactText: redact } = review
  if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || approval.id !== id || approval.kind !== 'operation') {
    throw new Error('Некорректный идентификатор плана операции SAP.')
  }
  if (Array.isArray(review.steps)) return writeBatchDiffDocument(root, review, signal, config)
  const extension = ['sap_write_ddic', 'sap_patch_structure'].includes(evidence.operation) ? 'json' : 'abap'
  const filePart = (value) => value.toLowerCase().replace(/[^a-z0-9_#~-]+/g, '-')
  const objectName = filePart(redact(abapFileName(target.name)))
  const files = []
  const patches = []
  const unrenderable = []
  let complete = review.complete
  for (const { block, changed, patch } of changes) {
    const hunks = operationHunks(patch)
    const blockLabel = block ? redact(block) : undefined
    const filePath = objectName + (blockLabel ? '.' + filePart(blockLabel) : '') + '.' + extension
    const unchanged = changed === false && hunks?.length === 0
    if ((!unchanged && (changed !== true || !hunks?.length)) || files.some(({ path }) => path === filePath)) {
      complete = false
      unrenderable.push(redactReviewValue({ block, changed, patch }, redact))
      continue
    }
    const added = hunks.filter((line) => line.startsWith('+')).length
    const deleted = hunks.filter((line) => line.startsWith('-')).length
    files.push({ path: filePath, status: unchanged ? 'unchanged' : 'modified', added, deleted,
      object: redactReviewValue(target, redact),
      ...(blockLabel ? { block: blockLabel } : {}) })
    if (!unchanged) {
      const a = gitPatchPath('a', filePath)
      const b = gitPatchPath('b', filePath)
      const header = 'diff --git ' + a + ' ' + b + '\n--- ' + a + '\n+++ ' + b + '\n'
      const lines = hunks.map((line) => /^[ +-]/.test(line) ? line[0] + redact(line.slice(1)) :
        line.replace(/^(@@ .*? @@)( .*)$/, (_, range, context) => range + redact(context)))
      patches.push(header + lines.join('\n') + '\n')
    }
  }
  const details = { ...redactReviewValue(evidence, redact), ...(unrenderable.length ? { unrenderable } : {}) }
  const reviewDetails = JSON.stringify(details, null, 2)
  const safeWarnings = [...new Set(warnings.map(redact))]
  if (!complete) safeWarnings.push('SAP вернул неполное сравнение. Подтверждение плана недоступно.')
  if (!changes.length && complete) {
    const summary = await compareSnapshots(new Map(), new Map([['operation.json', reviewDetails + '\n']]), signal, config)
    files.push(...summary.fileChanges)
    patches.push(summary.patch)
  }
  const safeApproval = redactReviewValue(approval, redact)
  return writeSnapshot(root, `${objectName}-${id.slice(0, 8)}${diffSuffix}`, {
    ...redactReviewValue({ title, ...(description ? { description } : {}), detail, path, target }, redact), workspaceId, token, reviewDigest,
    comparedAt, before: 'SAP до операции', after: 'Предлагаемые изменения', files, warnings: [...new Set(safeWarnings)], reviewDetails,
    approval: { ...safeApproval, kind: approval.kind, id: approval.id, canApprove: complete && approval.canApprove }
  }, patches.join(''), [], signal, config)
}

export async function saveDiffSnapshot(root, target, profile, diff, signal, options = {}, config = DEFAULT_CORE_CONFIG) {
  const { workspaceId, token, reviewDigest, approval, title = target.name,
    detail = profile.system + '/' + profile.client, before = 'Активный SAP', after = 'Worktree',
    filename = abapFileName(target.name) + '.' + target.type.toLowerCase() } = options
  const warnings = [
    ...(diff.missingLocal?.length ? ['Локально отсутствуют: ' + diff.missingLocal.join(', ')] : []),
    ...(diff.unavailableSap?.length ? ['SAP не вернул: ' + diff.unavailableSap.join(', ')] : []),
    ...(diff.truncated ? ['Показана начальная часть diff.'] : [])
  ]
  return writeSnapshot(root, filename + diffSuffix, {
    title, detail, before, after, comparedAt: new Date(diff.comparedAt ?? Date.now()).toISOString(),
    files: diff.fileChanges, warnings, ...diff.localSource, ...(workspaceId ? { workspaceId, target } : {}),
    token, reviewDigest, approval
  }, diff.patch, diff.sources, signal, config)
}
