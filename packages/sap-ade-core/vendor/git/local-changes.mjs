import { abapFileName, isCustomerWriteName, readableSourceObject, sourceObject } from '../abap/abap-names.mjs'
import { createHash } from 'node:crypto'
import { basename, dirname } from 'node:path'
import { diffSuffix, writeDiffDocument } from '../ui-models/diff-document.mjs'
import { classParts, compareSnapshots, localSources, saveDiffFile, sourceText } from './diff.mjs'
import {
  baselinesByPath, branchCreation, changedPaths, committedChanges, compare, filePair, hasStaged, hasUnstaged,
  isConflict, literal, openLocalGit, sha, text, validPath, worktreeStatus
} from './local-git.mjs'
import { digest, publicationSnapshots } from '../publish/publication-snapshots.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

const pageSize = 20
export { digest, isConflict, openLocalGit, worktreeStatus }

export async function rememberPublication(context, snapshot, signal, config = DEFAULT_CORE_CONFIG) {
  try {
    const repo = await openLocalGit(context.workspace.path, signal)
    await publicationSnapshots(repo, signal, config).save(snapshot)
  } catch {
    // A confirmed SAP write stays confirmed. The snapshot can be recovered from its hash.
    signal?.throwIfAborted()
  }
}

export async function listUncommittedObjects(context, signal) {
  const links = baselinesByPath(context.saved.baselines)
  if (!links.size) return []
  const repo = await openLocalGit(context.workspace.path, signal)
  const status = await worktreeStatus(repo)
  return [...new Set([...status.keys()].map((path) => links.get(path)?.key).filter(Boolean))]
}

const classSuffix = Object.values(classParts).join('|')
const standaloneSource = new RegExp(`^([a-z0-9_#]+)\\.(clas(?:\\.(?:${classSuffix}))?|intf|prog)\\.abap$`)
const functionSource = /^[a-z0-9_#]+\.fugr\.([a-z0-9_#]+)\.abap$/

function inferredObjects(path) {
  const file = basename(path).toLowerCase()
  const fn = functionSource.exec(file)
  if (fn) return [`FUNCTION:${fn[1].replaceAll('#', '/').toUpperCase()}`]
  const source = standaloneSource.exec(file)
  if (!source) return []
  const name = source[1].replaceAll('#', '/').toUpperCase()
  if (source[2].startsWith('clas')) return [`CLASS:${name}`]
  if (source[2] === 'intf') return [`INTERFACE:${name}`]
  return [`REPORT:${name}`, `INCLUDE:${name}`]
}

async function mapWithConcurrency(items, limit, fn) {
  const results = new Array(items.length)
  let index = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index++
      results[current] = await fn(items[current], current)
    }
  })
  await Promise.all(workers)
  return results
}

async function objectChanges(context, signal) {
  const repo = await openLocalGit(context.workspace.path, signal)
  const baselines = context.saved.baselines ?? {}
  const linkedPaths = baselinesByPath(baselines)
  const [flagsByPath, listed, branchBase] = await Promise.all([
    worktreeStatus(repo), repo.git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ':(icase)*.abap']), branchCreation(repo, context.saved.forkCommit)
  ])
  const currentPaths = new Set(listed.stdout.split('\0').filter(Boolean))
  const branchChanges = await committedChanges(repo, branchBase, [':(icase)*.abap'])
  branchChanges.completeForAbap = true
  const objectsByPath = new Map()
  const pathsByBase = new Map()
  for (const path of new Set([...linkedPaths.keys(), ...flagsByPath.keys(), ...currentPaths, ...branchChanges.keys()])) {
    if (!validPath(path)) continue
    const link = linkedPaths.get(path)
    const keys = linkedPaths.has(path) ? (link ? [link.key] : []) : inferredObjects(path).filter((key) => {
      const files = baselines[key]?.paths
      return !Array.isArray(files) || files.some((file) => validPath(file) && dirname(file) === dirname(path))
    })
    if (!keys.length) continue
    objectsByPath.set(path, keys)
    for (const key of keys) {
      const base = baselines[key]?.sha
      if (!sha.test(base ?? '') || base === branchBase) continue
      if (!pathsByBase.has(base)) pathsByBase.set(base, new Set())
      pathsByBase.get(base).add(path)
    }
  }
  const compared = new Map([[branchBase, branchChanges]])
  await Promise.all([...pathsByBase].map(async ([base, paths]) => {
    const entries = await committedChanges(repo, base, [...paths].map(literal))
    for (const path of paths) {
      // Mark all baseline paths covered for this base so changedPaths skips duplicate git diff.
      if (!entries.has(path)) entries.set(path, null)
    }
    compared.set(base, entries)
  }))

  const objects = new Map()
  for (const [path, keys] of objectsByPath) {
    const flags = flagsByPath.get(path) ?? ''
    const headHasFile = flags ? flags !== '??' && flags[0] !== 'A' : currentPaths.has(path)
    const diskHasFile = flags ? flags[1] !== 'D' && (flags[0] !== 'D' || flags[1] === '?') : currentPaths.has(path)
    for (const key of keys) {
      const base = baselines[key]?.sha ?? branchBase
      const committed = compared.get(base)?.get(path)
      const baseHasFile = committed === 'A' ? false : committed === 'D' || headHasFile
      if (!objects.has(key)) objects.set(key, { base, before: false, head: false, after: false, conflicted: false, dirty: [], committed: [] })
      const object = objects.get(key)
      object.before ||= baseHasFile
      object.head ||= headHasFile
      object.after ||= diskHasFile
      object.conflicted ||= Boolean(flags) && isConflict(flags)
      if (flags) object.dirty.push({ path, flags })
      if (committed) object.committed.push(path)
    }
  }
  return { repo, objects, flagsByPath, committedByBase: compared }
}

export async function collectWorktreeChanges(context, { checkpoints = new Map(), methodSnapshot, cache, cacheKey = '', stamp = '', force = false } = {}, signal, config = DEFAULT_CORE_CONFIG) {
  const compute = async (stop) => {
    const { repo, objects, flagsByPath, committedByBase } = await objectChanges(context, stop)
    const byPath = baselinesByPath(context.saved.baselines)
    const [paths, publications] = await Promise.all([
      changedPaths(repo, byPath, flagsByPath, committedByBase),
      readPublicationMetadata(repo, checkpoints, byPath, methodSnapshot, stop, config)
    ])
    for (const path of publications.keys()) {
      if (!paths.has(path)) paths.set(path, '  ')
    }
    const uncommittedCount = [...paths.values()].filter((flags) => flags !== '  ').length
    return { objects, flagsByPath, byPath, paths, publications, uncommittedCount }
  }
  if (!cache) return compute(signal)
  const snapshot = await cache.getOrLoad('worktreeSnapshot', context.workspace.id, cacheKey, { stamp, force }, compute, signal)
  for (const entry of snapshot.publications.values()) {
    if (entry.disk && !Buffer.isBuffer(entry.disk)) entry.disk = Buffer.from(entry.disk)
  }
  return snapshot
}

export async function listObjectGitChanges(context, signal, publicationOptions, config = DEFAULT_CORE_CONFIG) {
  const snapshot = publicationOptions
    ? await collectWorktreeChanges(context, publicationOptions, signal, config)
    : await objectChanges(context, signal)
  const { objects, flagsByPath } = snapshot
  const changed = Object.fromEntries([...objects].flatMap(([key, object]) => {
    if (!object.dirty.length && !object.committed.length) return []
    const dirty = object.dirty.length > 0
    const before = dirty ? object.head : object.before
    const kind = object.conflicted || before === object.after ? 'modified' : object.after ? 'added' : 'deleted'
    return [[key, { state: dirty ? 'uncommitted' : 'committed', kind }]]
  }))
  if (!publicationOptions) return { objects: changed, uncommittedCount: flagsByPath.size }
  const { uploadEntries } = partitionLocalEntries(snapshot, undefined, { otherOffset: null, committedOffset: null })
  return { objects: changed, uncommittedCount: flagsByPath.size, newFileCount: uploadEntries.length }
}

export async function taskClosureFiles(context, signal) {
  const repo = await openLocalGit(context.workspace.path, signal, { isolated: true })
  const byPath = baselinesByPath(context.saved.baselines)
  const [changed, base] = await Promise.all([changedPaths(repo, byPath), branchCreation(repo, context.saved.forkCommit)])
  const branchChanges = await committedChanges(repo, base, ['.'])
  for (const path of branchChanges.keys()) {
    if (!byPath.get(path) && !changed.has(path)) changed.set(path, '  ')
  }
  const files = []
  for (const [path, flags] of [...changed].sort(([a], [b]) => a.localeCompare(b))) {
    const object = byPath.get(path)?.key ?? null
    let separateIndex = isConflict(flags)
    if (object && !separateIndex && hasStaged(flags) && hasUnstaged(flags)) {
      const [index, disk] = await Promise.all([repo.blob('', path), repo.disk(path)]).catch(() => [null, null])
      separateIndex = !index || !disk || !index.equals(disk)
    }
    files.push({ path, object, separateIndex })
  }
  signal?.throwIfAborted()
  const head = (await repo.git(['rev-parse', '--verify', 'HEAD'])).stdout.trim()
  if (head !== repo.head) throw new Error('История Git изменилась во время проверки. Повторите проверку.')
  return { head, base, files }
}

const sides = {
  base: ['Git-база SAP', 'Диск'], working: ['HEAD', 'Диск'],
  published: ['Последняя загрузка SAP', 'Диск'],
  staged: ['HEAD', 'Индекс'], unstaged: ['Индекс', 'Диск']
}
const withoutPatch = ({ patch, ...change }) => change

function publicationLines(bytes) {
  if (bytes === null) return null
  try {
    const source = text(bytes).replace(/\r\n?/g, '\n')
    return source === '' ? [] : source.replace(/\n$/, '').split('\n')
  } catch {
    return null
  }
}

const snapshotLines = (snapshot) => Array.isArray(snapshot) ? snapshot : snapshot?.main
const sourceBytes = (lines) => Buffer.from(sourceText(lines))

async function readPublicationMetadata(repo, checkpoints, baselines, methodSnapshot, signal, config) {
  const store = publicationSnapshots(repo, signal, config)
  const metadata = new Map()
  const items = [...checkpoints].filter(([path, checkpoint]) => baselines.get(path)?.key === checkpoint.object)
  await mapWithConcurrency(items, 8, async ([path, checkpoint]) => {
    try {
      const disk = await repo.disk(path)
      const current = publicationLines(disk)
      if (checkpoint.ambiguous) {
        metadata.set(path, { ...checkpoint, disk, current, matches: false })
        return
      }
      let snapshot = await store.read(checkpoint.hash).catch(() => { signal?.throwIfAborted(); return null })
      if (!snapshot && current) {
        snapshot = checkpoint.kind === 'method' ? await methodSnapshot?.(checkpoint) :
          digest(current) === checkpoint.hash ? current : null
        if (snapshot && digest(snapshot) === checkpoint.hash) {
          await store.save(snapshot).catch(() => signal?.throwIfAborted())
        }
      }
      const before = snapshotLines(snapshot)
      const matches = current !== null && (before ?
        digest(before) === digest(current) : checkpoint.kind === 'source' && digest(current) === checkpoint.hash)
      metadata.set(path, { ...checkpoint, disk, current, before, matches })
    } catch {
      signal?.throwIfAborted()
      // Leave an unreadable publication in the working group.
    }
  })
  return metadata
}

function partitionLocalEntries({ byPath, paths, publications, uncommittedCount }, object, { otherOffset, committedOffset }) {
  const entries = [...paths].filter(([path]) => validPath(path) && (!object || byPath.get(path)?.key === object))
    .sort(([a], [b]) => a.localeCompare(b))
  const uploadEntries = []
  const otherEntries = []
  const committedEntries = []
  for (const entry of entries) {
    const [path, flags] = entry
    const publication = publications.get(path)
    const committed = committedOffset !== undefined && publication?.matches && !publication.pending && !isConflict(flags)
    const group = committed ? committedEntries :
      otherOffset !== undefined && !sourceFileTarget(path, byPath.get(path)?.key) ? otherEntries : uploadEntries
    group.push(entry)
  }
  return { byPath, publications, uploadEntries, otherEntries, committedEntries, uncommittedCount }
}

export async function listLocalChanges(context, offset, signal, object, selection, otherOffset,
  { committedOffset, checkpoints, methodSnapshot, cache, cacheKey, stamp, force } = {}, config = DEFAULT_CORE_CONFIG) {
  const snapshot = await collectWorktreeChanges(context, { checkpoints, methodSnapshot, cache, cacheKey, stamp, force }, signal, config)
  const { byPath, publications, uploadEntries, otherEntries, committedEntries, uncommittedCount } =
    partitionLocalEntries(snapshot, object, { otherOffset, committedOffset })
  let repoPromise
  const getRepo = () => (repoPromise ??= openLocalGit(context.workspace.path, signal))

  async function inspect([path, flags]) {
    const baseline = byPath.get(path)
    const recent = publications.get(path)
    const side = recent?.active ? 'published' : baseline ? 'base' : 'working'
    const label = `${sides[side][0]} → диск`
    const object = baseline?.key ?? null
    const source = sourceFileTarget(path, object)
    const sourceUpload = source !== null && isCustomerWriteName(source.name, context.profile ?? context.namespaceProfile)
    const canPrepare = sourceUpload || object?.startsWith('CLASS:') && isCustomerWriteName(object.slice(6), context.profile ?? context.namespaceProfile) &&
      basename(path).toLowerCase() === `${abapFileName(object.slice(6))}.clas.abap`
    const link = { object, baseTransport: baseline?.transport ?? null, baseSha: baseline?.sha ?? null }
    try {
      if (isConflict(flags)) throw new Error('Неразрешённый конфликт Git.')
      const againstPublication = side === 'published'
      const missingSnapshot = againstPublication && !recent.before
      const pair = missingSnapshot ? null : againstPublication ?
        [sourceBytes(recent.before), recent.current ? sourceBytes(recent.current) : recent.disk] :
        await filePair(await getRepo(), path, side, baseline)
      const change = missingSnapshot ? {
        status: recent.disk === null ? 'deleted' : 'modified', added: null, deleted: null,
        recoverableDiff: recent.disk === null || recent.current !== null
      } : withoutPatch(await compare(path, ...pair, signal))
      return {
        path, ...link, sourceUpload,
        ...(recent ? { publication: recent.matches && !recent.pending ? 'published' : 'edited', sapDraft: !recent.active } : {}),
        canPrepare: canPrepare && change.status === 'modified' && (change.added !== null || change.recoverableDiff),
        label, side, ...change, staged: hasStaged(flags), unstaged: hasUnstaged(flags)
      }
    } catch {
      signal?.throwIfAborted()
      return { path, ...link, label, side, canPrepare: false, status: 'unavailable', added: null, deleted: null, staged: false, unstaged: false }
    }
  }

  async function page(items, start) {
    const last = Math.max(0, items.length - 1)
    const bounded = Number.isSafeInteger(start) && start >= 0 ? Math.min(start, last) : 0
    const offset = bounded - bounded % pageSize
    const slice = start === null ? [] : items.slice(offset, offset + pageSize)
    if (slice.some(([path]) => !(publications.get(path)?.active))) await getRepo()
    const files = await mapWithConcurrency(slice, 4, inspect)
    return { files, offset, pageSize, total: items.length }
  }

  const primary = await page(uploadEntries, offset ?? 0)
  const other = otherOffset === undefined ? undefined : await page(otherEntries, otherOffset)
  const committed = committedOffset === undefined ? undefined : await page(committedEntries, committedOffset)
  const candidates = []
  const requested = new Set(Array.isArray(selection) ? selection : [])
  const visible = new Map(primary.files.map((file) => [file.path, file]))
  for (const entry of uploadEntries) {
    const [path] = entry
    if (selection !== 'all' && !requested.has(path)) continue
    if (!sourceFileTarget(path, byPath.get(path)?.key)) continue
    const file = visible.get(path) ?? await inspect(entry)
    if (file.sourceUpload && file.canPrepare) candidates.push(file)
  }
  return { ...primary, ...(other ? { other } : {}), ...(committed ? { committed } : {}),
    candidates, hasUncommitted: uncommittedCount > 0, uncommittedCount }
}

const classPartValues = Object.values(classParts)

function fileTarget(pattern, path, key, { allowClassParts = false } = {}) {
  const match = pattern.exec(key ?? '')
  if (!match) return null
  const [, type, name] = match
  if (type === 'FUNCTION') return basename(path).toLowerCase().endsWith(`.fugr.${abapFileName(name)}.abap`) ? { type, name } : null
  const extension = type === 'INTERFACE' ? 'intf' : type === 'CLASS' ? 'clas' : 'prog'
  const file = basename(path).toLowerCase()
  const prefix = `${abapFileName(name)}.${extension}`
  if (file === `${prefix}.abap`) return { type, name }
  if (allowClassParts && type === 'CLASS') {
    for (const part of classPartValues) {
      if (file === `${prefix}.${part}.abap`) return { type, name, part }
    }
  }
  return null
}

export function sourceFileTarget(path, key) {
  return fileTarget(sourceObject, path, key)
}

export function localSourceFileTarget(path, key) {
  return fileTarget(sourceObject, path, key, { allowClassParts: true })
}

export function readOnlySourceFileTarget(path, key, options) {
  return fileTarget(readableSourceObject, path, key, options)
}

function resolvePublicationBaseline(baselines, path) {
  const link = baselinesByPath(baselines).get(path)
  if (link) return { key: link.key, baseline: baselines?.[link.key], inBaseline: true }
  const candidates = inferredObjects(path).filter((key) => {
    if (!key.startsWith('CLASS:')) return false
    const files = baselines?.[key]?.paths
    return Array.isArray(files) && files.some((file) => validPath(file) && dirname(file) === dirname(path))
  })
  if (candidates.length !== 1) return { key: null, baseline: null, inBaseline: false }
  const key = candidates[0]
  return { key, baseline: baselines?.[key], inBaseline: false }
}

export async function readPublicationFile(context, path, signal) {
  if (!validPath(path)) throw new Error('Выберите файл в worktree.')
  const { key, baseline, inBaseline } = resolvePublicationBaseline(context.saved.baselines, path)
  const target = readOnlySourceFileTarget(path, key, { allowClassParts: true })
  if (!target || !baseline || baseline.system !== context.profile.system || baseline.client !== context.profile.client) {
    throw new Error('У выбранного файла нет однозначной Git-базы объекта из этой системы SAP.')
  }
  const repo = await openLocalGit(context.workspace.path, signal)
  await repo.assertBase(baseline)
  const conflictPaths = inBaseline ? baseline.paths : [...baseline.paths, path]
  const { stdout: conflicts } = await repo.git(['ls-files', '--unmerged', '--', ...conflictPaths.map(literal)])
  const [before, after] = inBaseline
    ? await filePair(repo, path, 'base', baseline)
    : [Buffer.alloc(0), await repo.disk(path)]
  if (conflicts || before === null || after === null) throw new Error('Восстановите файл и разрешите конфликты Git.')
  const original = text(before).replace(/\r\n?/g, '\n')
  const source = text(after).replace(/\r\n?/g, '\n')
  const baseParts = await Promise.all(baseline.paths.map(async (file) => [basename(file).toLowerCase(),
    inBaseline && file === path ? original : text(await repo.blob(baseline.sha, file))?.replace(/\r\n?/g, '\n')]))
  if (digest(baseParts) !== baseline.hash) {
    throw new Error('Содержимое Git-базы объекта не подтверждено.')
  }
  return { target, baseline, original, source, baseParts, bytes: createHash('sha256').update(after).digest('hex') }
}

export async function saveLocalDiff(context, { path, side }, signal, { checkpoint, recover } = {},
  config = DEFAULT_CORE_CONFIG) {
  if (!validPath(path) || !Object.hasOwn(sides, side)) throw new Error('Выберите файл и вид локального сравнения.')
  const repo = await openLocalGit(context.workspace.path, signal)
  const baseline = baselinesByPath(context.saved.baselines).get(path)
  if (side === 'base' && !baseline) throw new Error('У файла нет Git-базы SAP.')
  let pair
  if (side === 'published') {
    if (!checkpoint?.active || baseline?.key !== checkpoint.object) throw new Error('Нет подтверждённой активной загрузки этого файла.')
    if (checkpoint.ambiguous) throw new Error('В старых подтверждениях нет порядка загрузок. Последнюю активную версию определить не удалось.')
    const store = publicationSnapshots(repo, signal, config)
    let snapshot = await store.read(checkpoint.hash).catch(() => { signal?.throwIfAborted(); return null })
    if (!snapshot) {
      if (checkpoint.kind === 'source') {
        // Old receipts can also be recovered from an exact copy in Git.
        for (const revision of [repo.head, '']) {
          if (revision === null) continue
          const candidate = publicationLines(await repo.blob(revision, path))
          if (candidate && digest(candidate) === checkpoint.hash) {
            snapshot = candidate
            break
          }
        }
      }
      snapshot ??= await recover?.(checkpoint)
      if (snapshot && digest(snapshot) === checkpoint.hash) await store.save(snapshot).catch(() => signal?.throwIfAborted())
    }
    if (!snapshot || digest(snapshot) !== checkpoint.hash || !snapshotLines(snapshot)) {
      throw new Error('Последняя подтверждённая версия не сохранилась локально и не совпадает с текущей версией SAP.')
    }
    const disk = await repo.disk(path)
    const current = publicationLines(disk)
    pair = [sourceBytes(snapshotLines(snapshot)), current ? sourceBytes(current) : disk]
  } else {
    pair = await filePair(repo, path, side, baseline)
  }
  const [before, after] = pair
  const { patch, ...change } = await compare(path, before, after, signal)
  if (change.added === null) throw new Error('Сравнение доступно для текстовых файлов UTF-8.')
  const filename = `local-${side}-${digest(path).slice(0, 20)}${diffSuffix}`
  const [beforeLabel, afterLabel] = sides[side]
  const sources = change.status === 'modified' ? [[path, text(before), text(after)]] : []
  return saveDiffFile(repo.root, filename, writeDiffDocument({
    title: basename(path), before: beforeLabel, after: afterLabel,
    files: [{ path, ...change }], warnings: []
  }, patch, sources), signal, config)
}

async function saveUncommittedDiff(repo, object, files, signal, config) {
  let patch = `# Незакоммиченные изменения · ${object.replace(/[\r\n]/g, ' ')}\n\n`
  for (const { path, flags } of files) {
    const sections = isConflict(flags) ? [['working', 'Конфликт · HEAD → диск']] : [
      ...(hasStaged(flags) ? [['staged', 'В индексе']] : []),
      ...(hasUnstaged(flags) ? [['unstaged', 'Вне индекса']] : [])
    ]
    for (const [side, label] of sections) {
      const [before, after] = await filePair(repo, path, side, null)
      const change = await compare(path, before, after, signal)
      patch += `# ${label} · ${path.replace(/[\r\n]/g, ' ')}\n${change.patch || '# Текстовый diff отсутствует.\n'}\n`
    }
  }
  return saveDiffFile(repo.root, `uncommitted-${digest(object).slice(0, 20)}.diff`, patch, signal, config)
}

export async function saveObjectGitDiff(context, object, signal, config = DEFAULT_CORE_CONFIG) {
  const { repo, objects } = await objectChanges(context, signal)
  const entry = objects.get(object)
  if (entry?.dirty.length) return saveUncommittedDiff(repo, object, entry.dirty, signal, config)
  if (!entry?.committed.length) throw new Error('У объекта сейчас нет локальных изменений.')
  const before = new Map()
  const after = new Map()
  for (const path of entry.committed) {
    const [base, head] = await Promise.all([repo.blob(entry.base, path), repo.blob(repo.head, path)])
    before.set(path, text(base))
    after.set(path, text(head))
  }
  const { patch, fileChanges } = await compareSnapshots(before, after, signal, config)
  const sources = fileChanges.filter(({ status }) => status === 'modified').map(({ path }) => [path, before.get(path), after.get(path)])
  const filename = `committed-${digest(object).slice(0, 20)}${diffSuffix}`
  return saveDiffFile(repo.root, filename, writeDiffDocument({
    title: object, before: context.saved.baselines?.[object] ? 'Git-база SAP' : 'Начало ветки', after: 'HEAD',
    files: fileChanges, warnings: []
  }, patch, sources), signal, config)
}

export async function readClassFiles(context, name, signal) {
  const baseline = context.saved.baselines?.[`CLASS:${name}`]
  const repo = await openLocalGit(context.workspace.path, signal)
  await repo.assertBase(baseline)
  const { files, pathspecs, missingFromCheckout, prefix } = await localSources(repo.root, { type: 'CLASS', name }, signal)
  const { stdout: conflicts } = await repo.git(['ls-files', '--unmerged', '--', ...pathspecs])
  if (conflicts || missingFromCheckout.length || files.size !== baseline.paths.length ||
      [...files.values()].some(({ path }) => !baseline.paths.includes(path))) {
    throw new Error('Восстановите полный комплект файлов Git-базы класса и разрешите конфликты Git.')
  }
  const base = new Map()
  const local = new Map()
  const hashes = []
  for (const path of baseline.paths) {
    const [original, current] = await Promise.all([repo.blob(baseline.sha, path), repo.disk(path)])
    if (original === null || current === null) throw new Error('В исходниках класса отсутствует файл Git-базы.')
    const key = basename(path).toLowerCase()
    base.set(key, text(original))
    local.set(key, text(current))
    hashes.push([path, createHash('sha256').update(current).digest('hex')])
  }
  if (!local.has(`${prefix}.abap`) || (baseline.hash && digest([...base].map(([path, value]) => [path, value.replaceAll('\r\n', '\n')])) !== baseline.hash)) {
    throw new Error('Содержимое Git-базы класса не подтверждено.')
  }
  return { base, local, prefix, baselineSha: baseline.sha, bytes: digest(hashes) }
}
