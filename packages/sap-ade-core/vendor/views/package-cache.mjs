function waitFor(promise, signal) {
  signal.throwIfAborted()
  let rejectOnAbort
  const aborted = new Promise((_, reject) => {
    rejectOnAbort = () => reject(signal.reason)
    signal.addEventListener('abort', rejectOnAbort, { once: true })
  })
  return Promise.race([promise, aborted]).finally(() => signal.removeEventListener('abort', rejectOnAbort))
}

export function createPackageCache({ ttlMs = 60_000, retryMs = 15_000, maxWorkspaces = 8, now = Date.now, persistence } = {}) {
  const workspaces = new Map()
  const pendingWrites = new Map()

  function describe(entry) {
    if (entry?.updatedAt == null && entry?.failedAt == null) return undefined
    const time = now()
    const fresh = !entry.stale && entry.failedAt == null && entry.updatedAt != null && time - entry.updatedAt < ttlMs
    const refreshDue = !fresh && (entry.failedAt == null || time - entry.failedAt >= retryMs)
    const { data, failure, updatedAt, view } = entry
    if (view?.data === data && view?.failure === failure && view?.updatedAt === updatedAt &&
      view?.fresh === fresh && view?.refreshDue === refreshDue) return view
    entry.view = { data, failure, updatedAt, fresh, refreshDue }
    return entry.view
  }

  function workspaceEntries(workspaceId, create = false) {
    const entries = workspaces.get(workspaceId) ?? (create ? new Map() : undefined)
    if (entries) {
      workspaces.delete(workspaceId)
      workspaces.set(workspaceId, entries)
    }
    return entries
  }

  function trim() {
    const current = [...workspaces.keys()].at(-1)
    for (const [id, entries] of workspaces) {
      if (workspaces.size <= maxWorkspaces || id === current) return
      if (![...entries.values()].some(({ task, restoring }) => task || restoring)) workspaces.delete(id)
    }
  }

  function read(workspaceId, number) {
    return describe(workspaceEntries(workspaceId)?.get(number))
  }

  function persist(workspaceId, number, value) {
    if (!persistence) return
    const key = JSON.stringify([workspaceId, number])
    const next = (pendingWrites.get(key) ?? Promise.resolve())
      .then(() => persistence.write(workspaceId, number, value)).catch(() => {})
    pendingWrites.set(key, next)
    return next.finally(() => {
      if (pendingWrites.get(key) === next) pendingWrites.delete(key)
    })
  }

  function cacheEntry(workspaceId, number) {
    const entries = workspaceEntries(workspaceId, true)
    if (!entries.has(number)) entries.set(number, { updatedAt: null, failedAt: null })
    return entries.get(number)
  }

  async function restoreEntry(workspaceId, number, entry) {
    if (!persistence || entry.restored) return
    if (!entry.restoring) {
      const key = JSON.stringify([workspaceId, number])
      entry.restoring = Promise.resolve(pendingWrites.get(key))
        .then(() => persistence.read(workspaceId, number)).then((stored) => {
          if (stored?.data === undefined || !Number.isFinite(stored.updatedAt) || stored.updatedAt > now()) return
          entry.data = stored.data
          entry.updatedAt = stored.updatedAt
          entry.stale = stored.stale === true
        }).catch(() => {}).finally(() => {
          entry.restored = true
          entry.restoring = null
        })
    }
    await entry.restoring
  }

  async function restore(workspaceId, number) {
    if (!persistence) return read(workspaceId, number)
    await restoreEntry(workspaceId, number, cacheEntry(workspaceId, number))
    const entry = read(workspaceId, number)
    trim()
    return entry
  }

  function invalidate(workspaceId, number) {
    const entries = workspaces.get(workspaceId)
    const entry = entries?.get(number)
    entries?.delete(number)
    if (entries?.size === 0) workspaces.delete(workspaceId)
    entry?.task?.controller.abort()
    return persist(workspaceId, number, null)
  }

  function markStale(workspaceId, number) {
    const entry = workspaces.get(workspaceId)?.get(number)
    if (!entry) return
    const task = entry.task
    entry.task = undefined
    entry.stale = true
    entry.failedAt = null
    entry.failure = undefined
    task?.controller.abort()
    if (entry.updatedAt !== null) return persist(workspaceId, number, { data: entry.data, updatedAt: entry.updatedAt, stale: true })
  }

  async function refresh(workspaceId, number, load, { force = false, signal } = {}) {
    signal?.throwIfAborted()
    const entry = cacheEntry(workspaceId, number)
    if (persistence) {
      await restoreEntry(workspaceId, number, entry)
      signal?.throwIfAborted()
      if (workspaces.get(workspaceId)?.get(number) !== entry) throw new DOMException('Cache entry invalidated', 'AbortError')
    }
    const existing = describe(entry)
    if (!force && existing && !existing.refreshDue) return existing

    if (!entry.task) {
      const controller = new AbortController()
      const stop = controller.signal
      const task = { controller, waiters: 0 }
      entry.task = task
      task.promise = Promise.resolve().then(() => {
        stop.throwIfAborted()
        return load(stop)
      }).then(async (data) => {
        stop.throwIfAborted()
        entry.data = data
        entry.updatedAt = now()
        entry.stale = false
        entry.failure = undefined
        entry.failedAt = null
        await persist(workspaceId, number, { data, updatedAt: entry.updatedAt })
        return describe(entry)
      }, (error) => {
        stop.throwIfAborted()
        entry.failure = error instanceof Error && error.message ? error.message.slice(0, 240) : 'Операция SAP не выполнена.'
        entry.failedAt = now()
        return describe(entry)
      }).finally(() => {
        if (entry.task === task) entry.task = undefined
        trim()
      })
      trim()
    }

    const task = entry.task
    task.waiters += 1
    const stop = signal ? AbortSignal.any([signal, task.controller.signal]) : task.controller.signal
    try {
      return await waitFor(task.promise, stop)
    } finally {
      task.waiters -= 1
      if (task.waiters === 0 && entry.task === task) {
        entry.task = undefined
        task.controller.abort()
      }
    }
  }

  return { read, restore, refresh, invalidate, markStale }
}
