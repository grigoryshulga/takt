import { readFile, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'

function waitFor(promise, signal) {
  signal.throwIfAborted()
  let rejectOnAbort
  const aborted = new Promise((_, reject) => {
    rejectOnAbort = () => reject(signal.reason)
    signal.addEventListener('abort', rejectOnAbort, { once: true })
  })
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', rejectOnAbort))
}

async function statStamp(path) {
  try {
    const info = await stat(path)
    return `${info.mtimeMs}:${info.size}`
  } catch {
    return 'missing'
  }
}

function parseGitDir(content, workspacePath) {
  const match = /^gitdir:\s*(.+)$/m.exec(content)
  if (!match) return null
  const raw = match[1].trim()
  return isAbsolute(raw) ? raw : resolve(workspacePath, raw)
}

export function createLocalCache({
  worktreeTtlMs = 2_000,
  collisionTtlMs = 10_000,
  maxEntries = 32,
  now = Date.now
} = {}) {
  const entries = new Map()
  const inFlight = new Map()
  const revisions = new Map()
  const gitLocations = new Map()
  const headRefs = new Map()
  let globalRev = 0
  let collisionsRev = 0

  function setBounded(map, key, value) {
    map.delete(key)
    map.set(key, value)
    while (map.size > maxEntries) {
      map.delete(map.keys().next().value)
    }
  }

  async function resolveGitDirs(workspacePath) {
    const dotGitPath = join(workspacePath, '.git')
    let dotGitStat
    try {
      dotGitStat = await stat(dotGitPath)
    } catch {
      gitLocations.delete(workspacePath)
      return null
    }
    const dotGitKey = `${dotGitStat.isDirectory() ? 'd' : 'f'}:${dotGitStat.mtimeMs}:${dotGitStat.size}`
    const cached = gitLocations.get(workspacePath)
    if (cached && cached.dotGitKey === dotGitKey) {
      setBounded(gitLocations, workspacePath, cached)
      return cached
    }

    let gitDir = dotGitPath
    let commonDir = dotGitPath
    if (!dotGitStat.isDirectory()) {
      const content = await readFile(dotGitPath, 'utf8').catch(() => '')
      const parsed = parseGitDir(content, workspacePath)
      if (!parsed) {
        gitLocations.delete(workspacePath)
        return null
      }
      gitDir = parsed
      const commondirContent = await readFile(join(gitDir, 'commondir'), 'utf8').catch(() => '')
      const trimmed = commondirContent.trim()
      commonDir = trimmed ? (isAbsolute(trimmed) ? trimmed : resolve(gitDir, trimmed)) : gitDir
    }
    const resolved = { dotGitKey, gitDir, commonDir }
    setBounded(gitLocations, workspacePath, resolved)
    return resolved
  }

  async function resolveHeadRefStat(gitDir, commonDir, headStat) {
    if (headStat === 'missing') {
      headRefs.delete(gitDir)
      return 'missing'
    }
    let cached = headRefs.get(gitDir)
    if (!cached || cached.headStat !== headStat) {
      const content = await readFile(join(gitDir, 'HEAD'), 'utf8').catch(() => '')
      const match = /^ref:\s*(.+)$/m.exec(content)
      const refPath = match ? resolve(commonDir, match[1].trim()) : null
      cached = { headStat, refPath }
    }
    setBounded(headRefs, gitDir, cached)
    return cached.refPath ? statStamp(cached.refPath) : 'detached'
  }

  async function worktreeStamp(workspacePath, extraKey = '', trackedPaths = []) {
    const [dirs, rootStat] = await Promise.all([resolveGitDirs(workspacePath), statStamp(workspacePath)])
    const fileStats = trackedPaths.length
      ? await Promise.all(trackedPaths.slice(0, 64).map((rel) => statStamp(resolve(workspacePath, rel))))
      : []
    const filesStamp = fileStats.length ? `|f=${fileStats.join(',')}` : ''
    if (!dirs) return `nogit|${rootStat}|g=${globalRev}|${extraKey}${filesStamp}`
    const [indexStat, headStat, packedRefsStat] = await Promise.all([
      statStamp(join(dirs.gitDir, 'index')),
      statStamp(join(dirs.gitDir, 'HEAD')),
      statStamp(join(dirs.commonDir, 'packed-refs'))
    ])
    const refStat = await resolveHeadRefStat(dirs.gitDir, dirs.commonDir, headStat)
    return `${indexStat}|${headStat}|${refStat}|${packedRefsStat}|${rootStat}|g=${globalRev}|${extraKey}${filesStamp}`
  }

  function workspaceRevision(workspaceId, namespace) {
    const base = `${revisions.get(workspaceId) ?? 0}:${globalRev}`
    return namespace === 'collisions' ? `${base}:c=${collisionsRev}` : base
  }

  function touchEntry(cacheKey, entry) {
    setBounded(entries, cacheKey, entry)
  }

  async function getOrLoad(namespace, workspaceId, key, { ttlMs, stamp = '', force = false } = {}, loader, signal) {
    signal?.throwIfAborted()
    const effectiveTtl = ttlMs ?? (namespace === 'collisions' || namespace === 'editedTargets' ? collisionTtlMs : worktreeTtlMs)
    const cacheKey = JSON.stringify([namespace, workspaceId, key])
    const effectiveStamp = `${stamp}|r=${workspaceRevision(workspaceId, namespace)}`

    if (!force && entries.has(cacheKey)) {
      const existing = entries.get(cacheKey)
      if (existing.stamp === effectiveStamp && now() < existing.expiresAt) {
        touchEntry(cacheKey, existing)
        return structuredClone(existing.value)
      }
      entries.delete(cacheKey)
    }
    if (force) entries.delete(cacheKey)

    const flightKey = force ? `${cacheKey}#force#${now()}#${Math.random()}` : `${cacheKey}|${effectiveStamp}`
    let task = !force ? inFlight.get(flightKey) : undefined
    if (!task) {
      const controller = new AbortController()
      const startRevision = workspaceRevision(workspaceId, namespace)
      task = {
        controller,
        waiters: 0,
        invalidated: false,
        namespace,
        workspaceId,
        promise: Promise.resolve().then(() => {
          controller.signal.throwIfAborted()
          return loader(controller.signal)
        }).then((value) => {
          controller.signal.throwIfAborted()
          if (!task.invalidated && workspaceRevision(workspaceId, namespace) === startRevision && effectiveTtl > 0) {
            touchEntry(cacheKey, {
              namespace,
              workspaceId,
              stamp: effectiveStamp,
              value: structuredClone(value),
              expiresAt: now() + effectiveTtl
            })
          }
          return value
        }).finally(() => {
          if (inFlight.get(flightKey) === task) inFlight.delete(flightKey)
        })
      }
      inFlight.set(flightKey, task)
    }

    task.waiters += 1
    const stop = signal ? AbortSignal.any([signal, task.controller.signal]) : task.controller.signal
    try {
      const result = await waitFor(task.promise, stop)
      return structuredClone(result)
    } finally {
      task.waiters -= 1
      if (task.waiters === 0 && inFlight.get(flightKey) === task) {
        inFlight.delete(flightKey)
        task.controller.abort()
      }
    }
  }

  function invalidate(workspaceId, workspacePath) {
    if (workspaceId === undefined) return invalidateAll()
    revisions.set(workspaceId, (revisions.get(workspaceId) ?? 0) + 1)
    collisionsRev += 1
    for (const [cacheKey, entry] of entries) {
      if (entry.workspaceId === workspaceId || entry.namespace === 'collisions') {
        entries.delete(cacheKey)
      }
    }
    for (const task of inFlight.values()) {
      if (task.workspaceId === workspaceId || task.namespace === 'collisions') {
        task.invalidated = true
      }
    }
    if (workspacePath) {
      const cached = gitLocations.get(workspacePath)
      if (cached) headRefs.delete(cached.gitDir)
      gitLocations.delete(workspacePath)
    }
  }

  function invalidateAll() {
    globalRev += 1
    collisionsRev += 1
    entries.clear()
    gitLocations.clear()
    headRefs.clear()
    for (const task of inFlight.values()) task.invalidated = true
  }

  return { worktreeStamp, getOrLoad, invalidate, invalidateAll }
}
