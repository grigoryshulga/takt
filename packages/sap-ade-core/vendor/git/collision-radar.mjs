import { basename } from 'node:path'
import { classMethods, classSnapshot, equal } from '../abap/abap-class-methods.mjs'
import { abapFileName } from '../abap/abap-names.mjs'
import { baselinesByPath, changedPaths, openLocalGit, text, validPath } from './local-git.mjs'
import { publicationSnapshots } from '../publish/publication-snapshots.mjs'
import { digest, isLocal, sameRoute, storageKey } from '../sap/sap-route.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

const maxSiblings = 20
const siblingConcurrency = 4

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
const classPartSource = /^[a-z0-9_#]+\.clas\.(?:locals_def|locals_imp|macros|testclasses)\.abap$/i
const classMainSource = /^([a-z0-9_#]+)\.clas\.abap$/i
const interfaceSource = /^([a-z0-9_#]+)\.intf\.abap$/i
const programSource = /^([a-z0-9_#]+)\.prog\.abap$/i
const functionSource = /^[a-z0-9_#]+\.fugr\.([a-z0-9_#]+)\.abap$/i
const remotePath = /^[\\/]{2}/

const decodeName = (value) => value.replaceAll('#', '/').toUpperCase()
const lines = (value) => value === '' ? [] : value.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')

function targetFor(path, baselines) {
  const file = basename(path)
  const link = baselines.get(path)
  const part = classPartSource.exec(file)
  if (part) {
    const name = decodeName(part[1])
    return !link || link.key === `CLASS:${name}` ? { type: 'CLASS', name, part: true, main: false } : null
  }
  const fn = functionSource.exec(file)
  if (fn) {
    const name = decodeName(fn[1])
    return !link || link.key === `FUNCTION:${name}` ? { type: 'FUNCTION', name, part: false, main: false } : null
  }
  const main = classMainSource.exec(file)
  if (main) {
    const name = decodeName(main[1])
    return !link || link.key === `CLASS:${name}` ? { type: 'CLASS', name, part: false, main: true } : null
  }
  const intf = interfaceSource.exec(file)
  if (intf) {
    const name = decodeName(intf[1])
    return !link || link.key === `INTERFACE:${name}` ? { type: 'INTERFACE', name, part: false, main: false } : null
  }
  const program = programSource.exec(file)
  if (program) {
    const name = decodeName(program[1])
    const type = link?.key?.startsWith('INCLUDE:') ? 'INCLUDE' : 'REPORT'
    if (link && link.key !== `${type}:${name}`) return null
    return { type, name, part: false, main: false }
  }
  return null
}

// Compare the current class methods against the saved publication snapshot when
// one exists, otherwise against the Git baseline. Both method sets are used so
// a deleted method still collides with a sibling edit to that method.
async function classChange(repo, path, baseline, publishedMain, signal) {
  try {
    const disk = await repo.disk(path)
    signal?.throwIfAborted()
    if (!disk) return undefined
    let before
    if (Array.isArray(publishedMain)) {
      before = publishedMain
    } else {
      if (!baseline?.sha) return undefined
      const base = await repo.blob(baseline.sha, path)
      signal?.throwIfAborted()
      if (!base) return undefined
      before = lines(text(base))
    }
    const local = classMethods(lines(text(disk)))
    const git = classMethods(before)
    const names = new Set([...local.methods.keys(), ...git.methods.keys()])
    const methods = [...names].filter((name) => !local.methods.has(name) || !git.methods.has(name) ||
      !equal(local.methods.get(name), git.methods.get(name)))
    return { methods, declared: !equal(local.outside, git.outside) }
  } catch {
    signal?.throwIfAborted()
    return undefined
  }
}

// A local file whose content still equals its last confirmed SAP upload is not
// an unpublished edit, even when Git shows it as dirty or committed.
async function methodUploaded(repo, saved, checkpoint, signal) {
  const object = checkpoint.object
  const baseline = saved?.baselines?.[object]
  if (typeof object !== 'string' || !object.startsWith('CLASS:') ||
      !Array.isArray(baseline?.paths) || !baseline.paths.length) return false
  const prefix = `${abapFileName(object.slice('CLASS:'.length))}.clas`
  const files = new Map()
  for (const file of baseline.paths) {
    if (!validPath(file)) return false
    const disk = await repo.disk(file)
    signal?.throwIfAborted()
    if (!disk) return false
    files.set(basename(file).toLowerCase(), text(disk))
  }
  return digest(classSnapshot(files, prefix)) === checkpoint.hash
}

async function publicationState(repo, workspace, saved, options, signal, config) {
  const state = new Map()
  if (typeof options.publicationCheckpoints !== 'function') return state
  let checkpoints
  try {
    checkpoints = await options.publicationCheckpoints(workspace, saved, signal)
  } catch {
    signal?.throwIfAborted()
    return state
  }
  const store = publicationSnapshots(repo, signal, config)
  for (const [path, checkpoint] of checkpoints ?? []) {
    signal?.throwIfAborted()
    if (!checkpoint || checkpoint.pending || checkpoint.ambiguous) continue
    let snapshot = null
    try {
      snapshot = await store.read(checkpoint.hash)
    } catch {
      signal?.throwIfAborted()
    }
    const main = Array.isArray(snapshot) ? snapshot : Array.isArray(snapshot?.main) ? snapshot.main : null
    let published = false
    try {
      published = checkpoint.kind === 'method' ? await methodUploaded(repo, saved, checkpoint, signal) :
        await repo.disk(path).then((disk) => Boolean(disk && digest(lines(text(disk))) === checkpoint.hash))
    } catch {
      signal?.throwIfAborted()
    }
    state.set(path, { published, main })
  }
  return state
}

// Read only the unpublished ABAP targets of one local worktree. Committed
// baseline-to-HEAD edits count too. Every failure is converted to an empty map
// so the radar can keep checking the other siblings.
async function editedTargets(workspace, saved, signal, options = {}, config = DEFAULT_CORE_CONFIG) {
  const repo = await openLocalGit(workspace.path, signal, { isolated: true, noLazyFetch: true })
  const baselines = baselinesByPath(saved?.baselines)
  const [status, publication] = await Promise.all([
    changedPaths(repo, baselines),
    publicationState(repo, workspace, saved, options, signal, config)
  ])
  for (const [path, state] of publication) {
    // A published edit reverted to the Git baseline is invisible in Git status
    // but is still an unpublished local change relative to its snapshot.
    if (!state.published && !status.has(path)) status.set(path, '  ')
  }
  const targets = new Map()
  for (const path of status.keys()) {
    signal?.throwIfAborted()
    if (publication.get(path)?.published || !validPath(path) || !/\.abap$/i.test(path)) continue
    const target = targetFor(path, baselines)
    if (!target) continue
    const key = `${target.type}:${target.name}`
    const entry = targets.get(key) ?? {
      type: target.type, name: target.name, paths: [], methods: undefined, methodsKnown: false, declared: false, hasPart: false
    }
    entry.paths.push(path)
    if (target.main && !entry.methodsKnown && entry.methods === undefined) {
      const change = await classChange(repo, path, baselines.get(path), publication.get(path)?.main, signal)
      entry.methods = change?.methods
      entry.methodsKnown = change !== undefined
      entry.declared ||= change?.declared === true
    }
    if (target.part) entry.hasPart = true
    targets.set(key, entry)
  }
  for (const entry of targets.values()) {
    // A class-part edit has no method attribution. Report the object itself.
    if (entry.hasPart) {
      entry.methods = undefined
      entry.methodsKnown = false
    }
  }
  return targets
}

function collide(current, siblings) {
  const collisions = []
  for (const [key, mine] of current) {
    const separator = key.indexOf(':')
    const objectType = key.slice(0, separator)
    const objectName = key.slice(separator + 1)
    for (const sibling of siblings) {
      const theirs = sibling.targets.get(key)
      if (!theirs) continue
      let methods
      if (mine.methodsKnown && theirs.methodsKnown) {
        methods = mine.methods.filter((name) => theirs.methods.includes(name))
      }
      const declared = mine.declared || theirs.declared
      const unknown = !mine.methodsKnown || !theirs.methodsKnown
      if (!methods?.length && !declared && !unknown) continue
      collisions.push({
        objectType,
        objectName,
        ...(methods?.length ? { methods } : {}),
        siblingWorkspaceId: sibling.workspace.id,
        siblingName: sibling.workspace.name ?? sibling.workspace.displayName ?? basename(sibling.workspace.path),
        siblingBranch: sibling.workspace.branch ?? null,
        paths: [...new Set([...mine.paths, ...theirs.paths])]
      })
    }
  }
  return collisions.sort((left, right) =>
    left.objectName.localeCompare(right.objectName) || left.siblingName.localeCompare(right.siblingName))
}

async function cachedEditedTargets(workspace, saved, signal, options, config) {
  const cache = options.localCache
  if (!cache) return editedTargets(workspace, saved, signal, options, config)
  const savedDigest = digest([saved?.profile ?? null, saved?.baselines ?? null])
  const stamp = await cache.worktreeStamp(workspace.path, savedDigest, [...baselinesByPath(saved?.baselines).keys()])
  return cache.getOrLoad(
    'editedTargets',
    workspace.id,
    savedDigest,
    { stamp, force: options.force === true },
    (stop) => editedTargets(workspace, saved, stop, options, config),
    signal
  )
}

// Scan local sibling worktrees bound to the same immutable SAP route for
// unpublished edits that overlap the current worktree's edited ABAP objects.
export async function scanCollisions(context, options = {}, signal, config = options.config ?? DEFAULT_CORE_CONFIG) {
  const current = context?.workspace
  const saved = context?.saved
  if (!current?.path || remotePath.test(current.path) || !isLocal(current) || !saved?.profile ||
      typeof options.listWorkspaces !== 'function' || !options.storage) {
    return { collisions: [], scannedWorktrees: 0 }
  }
  let currentTargets
  try {
    currentTargets = await cachedEditedTargets(current, saved, signal, options, config)
  } catch {
    signal?.throwIfAborted()
    return { collisions: [], scannedWorktrees: 0 }
  }
  if (!currentTargets.size) return { collisions: [], scannedWorktrees: 0 }
  let catalog
  try {
    catalog = await options.listWorkspaces()
  } catch {
    signal?.throwIfAborted()
    return { collisions: [], scannedWorktrees: 0 }
  }
  const workspaces = Array.isArray(catalog?.workspaces) ? catalog.workspaces : []
  const candidates = workspaces.filter((workspace) =>
    workspace && workspace.id !== current.id && workspace.kind === 'worktree' &&
    !remotePath.test(workspace.path ?? '') && isLocal(workspace) &&
    typeof workspace.path === 'string' && workspace.path)
  const bindings = await Promise.all(candidates.map(async (workspace) => {
    try {
      return { workspace, saved: await options.storage.get(storageKey(workspace.id)) }
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }))
  const siblings = bindings
    .filter((item) => item?.saved && !item.saved.detached && item.saved.profile && sameRoute(item.saved.profile, saved.profile))
    .slice(0, maxSiblings)
  const scanned = (await mapWithConcurrency(siblings, siblingConcurrency, async (sibling) => {
    signal?.throwIfAborted()
    try {
      return { ...sibling, targets: await cachedEditedTargets(sibling.workspace, sibling.saved, signal, options, config) }
    } catch {
      signal?.throwIfAborted()
      // A broken or removed sibling must never crash the radar.
      return null
    }
  })).filter(Boolean)
  return { collisions: collide(currentTargets, scanned), scannedWorktrees: siblings.length }
}
