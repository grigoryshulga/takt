import { spawn } from 'node:child_process'
import { createHmac, randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import { StringDecoder } from 'node:string_decoder'
import { credentialRedactor, sapErrorMessage } from './sap-diagnostics.mjs'
import { credentialSnapshots } from './sap-credential-snapshots.mjs'
import { DEFAULT_CORE_CONFIG, hostConfig } from '../config.mjs'

// Both credential directories are always redacted, whatever the host calls
// them: a migrated session must never print an old absolute path.
function buildMarkerPattern(markers = []) {
  const alt = markers.filter(Boolean).map((marker) => marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  return alt ? new RegExp(`(?:${alt})[^\\s'"]*`, 'g') : null
}

// Host markers extend the baseline: both known credential directories are always
// redacted, whatever else the caller adds.
const markerPatternFor = (markers = hostConfig().credentialRedactionMarkers) => buildMarkerPattern([
  ...DEFAULT_CORE_CONFIG.credentialRedactionMarkers, ...(markers ?? [])
])

const abortMessage = 'Запрос SAP отменён или истекло время ожидания.'
const abortError = () => new Error(abortMessage)
const resetError = () => new Error('Пул адаптера SAP для этого профиля сброшен.')
const adapterExitError = (code) => Object.assign(new Error(sapErrorMessage('ADAPTER_EXIT')), {
  sapCode: 'ADAPTER_EXIT', transportError: true,
  ...(Number.isInteger(code) ? { details: { adapterExit: { code } } } : {})
})
const transportError = (message) => Object.assign(new Error(message), { transportError: true })
const encoded = (message) => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`

const liveChildren = new Set()
let exitHook = false
function trackChild(child) {
  liveChildren.add(child)
  child.once('exit', () => liveChildren.delete(child))
  if (exitHook) return
  exitHook = true
  // process 'exit' cannot await, so only hard-kill leftovers. Snapshot directories are
  // named by pid and reaped by the next worker's startup sweep.
  process.once('exit', () => {
    for (const live of liveChildren) {
      try { live.kill('SIGKILL') } catch { /* already gone */ }
    }
  })
}

const delay = (ms) => new Promise((resolve) => {
  const timer = setTimeout(resolve, ms)
  timer.unref?.()
})

export function createStderrRing({
  maxBytes = 8192, maxLines = 64, maxLineBytes = 1024, redactStatic = (text) => text,
  markers = hostConfig().credentialRedactionMarkers
} = {}) {
  const markerPattern = markerPatternFor(markers)
  const lines = []
  let totalBytes = 0
  let partialRaw = ''
  let overflow = false
  // Keep enough raw tail to recognise a credential that straddles the truncation
  // window, redact first, and only then shorten the retained text.
  const hardRawLimit = Math.max(maxLineBytes + 4096, 8192)
  const stripControls = (text) => text.replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
  const baseline = (text) => text
    .replace(/\bBasic [A-Za-z0-9+/=_-]+/g, 'Basic [redacted]')
    .replace(/\bBearer \S+/g, 'Bearer [redacted]')
    .replace(/\bSAP_(?:USER|PASSWORD)(?:_FILE)?=\S+/g, 'SAP_CREDENTIAL=[redacted]')
    .replace(markerPattern ?? /(?!)/g, '[redacted]')
  const redact = (text) => {
    let value = redactStatic(baseline(stripControls(text)))
    if (ring.activeRedactor) value = ring.activeRedactor(value)
    return value
  }
  const push = (line) => {
    lines.push(line)
    totalBytes += Buffer.byteLength(line, 'utf8')
    while (lines.length > maxLines || totalBytes > maxBytes) {
      totalBytes -= Buffer.byteLength(lines.shift(), 'utf8')
    }
  }
  const trim = () => {
    if (partialRaw.length <= hardRawLimit) return
    partialRaw = redact(partialRaw).slice(-hardRawLimit)
    overflow = true
  }
  const finishLine = () => {
    let text = redact(partialRaw)
    if (text.length > maxLineBytes) text = `${text.slice(0, maxLineBytes)}…[truncated]`
    else if (overflow) text = `${text}…[truncated]`
    push(text)
    partialRaw = ''
    overflow = false
  }
  const ring = {
    activeRedactor: null,
    ingest(chunk) {
      let index = 0
      while (index < chunk.length) {
        const newline = chunk.indexOf('\n', index)
        if (newline < 0) {
          partialRaw += chunk.slice(index)
          trim()
          return
        }
        partialRaw += chunk.slice(index, newline).replace(/\r$/, '')
        trim()
        finishLine()
        index = newline + 1
      }
    },
    flush() {
      if (!partialRaw && !overflow) return
      finishLine()
    },
    snapshot(extraRedactor) {
      // Never publish an unfinished line: a credential may be split across chunks
      // and can only be redacted whole once a newline or the stream end arrives.
      return lines.map((line) => extraRedactor ? extraRedactor(line) : line).join('\n')
    },
    get lineCount() { return lines.length },
    get bytes() { return totalBytes }
  }
  return ring
}

function staticRedactor(paths, markers = hostConfig().credentialRedactionMarkers) {
  const markerPattern = markerPatternFor(markers)
  const escaped = paths.filter(Boolean).map((path) => path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const filePattern = escaped.length ? new RegExp(`(?:${escaped.join('|')})`, 'g') : null
  return (text) => {
    const redacted = text
      .replace(/\bBasic [A-Za-z0-9+/=_-]+/g, 'Basic [redacted]')
      .replace(/\bBearer \S+/g, 'Bearer [redacted]')
      .replace(/\bSAP_(?:USER|PASSWORD)(?:_FILE)?=\S+/g, 'SAP_CREDENTIAL=[redacted]')
      .replace(markerPattern ?? /(?!)/g, '[redacted]')
    return filePattern ? redacted.replace(filePattern, '[redacted]') : redacted
  }
}

const replacedEnv = new Set(['SAP_USER', 'SAP_PASSWORD', 'SAP_USER_FILE', 'SAP_PASSWORD_FILE', 'SAP_ALLOWED_NAMESPACES'])

function sessionEnv(spec, snapshotFiles = {}) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (replacedEnv.has(key.toUpperCase())) delete env[key]
  return Object.assign(env, {
    SAP_BASE_URL: spec.baseUrl,
    SAP_SYSTEM: spec.system,
    SAP_ALLOWED_NAMESPACES: (spec.allowedNamespaces ?? []).join(','),
    SAP_WRITE_ENABLED: 'false',
    SAP_TIMEOUT_MS: String(spec.timeoutMs)
  }, snapshotFiles)
}

/**
 * Create one read-only Go adapter pool for the worker process.
 * Options are injectable for deterministic tests: maxEntries, maxIdleMs, maxAgeMs,
 * maxRequests, killGraceMs, now and spawn.
 */
export function createSapPool(options = {}) {
  const config = {
    maxEntries: 4, maxIdleMs: 300_000, maxAgeMs: 15 * 60_000, maxRequests: 500, killGraceMs: 1_500,
    now: () => performance.now(), spawn: (command, settings) => spawn(command, [], settings),
    ...options
  }
  const keyMaterial = randomBytes(32)
  const hmac = (parts) => createHmac('sha256', keyMaterial).update(JSON.stringify(parts)).digest('hex')
  const slots = new Map()
  const pending = new Set()

  function keysFor(spec) {
    const credentialDigest = hmac(['cred-v1', spec.login.user, spec.login.password])
    const source = spec.fileMode ? 'file' : 'direct'
    const profileId = spec.profileId ?? ''
    const slotKey = hmac(['slot-v1', profileId, spec.command, spec.baseUrl, spec.system, spec.client,
      source, spec.fileMode ? spec.userFile : '', spec.fileMode ? spec.passwordFile : ''])
    const poolKey = hmac(['pool-v1', profileId, spec.command, spec.baseUrl, spec.system, spec.client, spec.timeoutMs,
      (spec.allowedNamespaces ?? []).join(','), source, spec.fileMode ? spec.userFile : '',
      spec.fileMode ? spec.passwordFile : '', credentialDigest])
    return { credentialDigest, slotKey, poolKey }
  }

  function slotKeyForTarget(target) {
    const source = target.fileMode ? 'file' : 'direct'
    return hmac(['slot-v1', target.profileId ?? '', target.command, target.baseUrl, target.system, target.client,
      source, target.fileMode ? target.userFile : '', target.fileMode ? target.passwordFile : ''])
  }

  function metaOf(spec) {
    return {
      profileId: spec.profileId ?? '',
      command: spec.command, baseUrl: spec.baseUrl, system: spec.system, client: spec.client,
      timeoutMs: spec.timeoutMs, allowedNamespaces: spec.allowedNamespaces ?? [], fileMode: spec.fileMode,
      userFile: spec.fileMode ? spec.userFile : '', passwordFile: spec.fileMode ? spec.passwordFile : ''
    }
  }

  function touch(slot) {
    if (slot.ephemeral || slot.fenced) return
    slots.delete(slot.poolKey)
    slots.set(slot.poolKey, slot)
  }

  function liveCount() {
    return [...slots.values()].filter((slot) => slot.reserved || slot.entry || slot.running || slot.queue.length).length
  }

  function evictIdleSlot() {
    for (const [key, slot] of slots) {
      if (!slot.entry || slot.running || slot.queue.length || slot.entry.closing) continue
      const entry = slot.entry
      // Fence the detached slot: a callback that resumes after LRU eviction or a
      // worker dispose must not spawn a new child or reinsert itself into the pool.
      slot.fenced = true
      slot.fence?.abort()
      slot.entry = null
      slots.delete(key)
      void evictChild(slot, entry, 'lru')
      return true
    }
    return false
  }

  function trackEviction(promise) {
    const tracked = Promise.resolve(promise).catch(() => {})
    pending.add(tracked)
    void tracked.finally(() => pending.delete(tracked))
    return tracked
  }

  function clearIdle(slot) {
    if (slot.entry?.idleTimer) {
      clearTimeout(slot.entry.idleTimer)
      slot.entry.idleTimer = null
    }
  }

  function unrefEntry(entry) {
    for (const stream of [entry.child, entry.child.stdin, entry.child.stdout, entry.child.stderr]) stream?.unref?.()
  }

  function refEntry(entry) {
    for (const stream of [entry.child, entry.child.stdin, entry.child.stdout, entry.child.stderr]) stream?.ref?.()
  }

  function reusable(entry) {
    return entry && !entry.closing && !entry.dead && entry.child.exitCode === null && entry.child.signalCode === null &&
      config.now() - entry.createdAt < config.maxAgeMs && entry.requestCount < config.maxRequests
  }

  async function receive(entry, id) {
    while (true) {
      const next = await Promise.race([entry.incoming.next(), entry.closed])
      if (next.done) return entry.closed
      let reply
      try {
        reply = JSON.parse(next.value)
      } catch {
        throw transportError('Адаптер SAP вернул некорректный ответ MCP.')
      }
      if (!reply || reply.jsonrpc !== '2.0') throw transportError('Адаптер SAP вернул некорректный ответ MCP.')
      if (reply.id !== id) continue
      if (reply.error) throw transportError('Адаптер SAP вернул ошибку протокола MCP.')
      return reply.result
    }
  }

  async function request(entry, method, params, stop) {
    stop?.throwIfAborted()
    const id = ++entry.rpcId
    try {
      entry.child.stdin.write(encoded({ id, method, params }))
    } catch {
      throw transportError('Адаптер SAP не принимает запрос. Проверьте подключение в настройках SAP.')
    }
    return receive(entry, id)
  }

  async function spawnEntry(slot, spec, stop) {
    slot.fence?.signal.throwIfAborted()
    const startStop = slot.fence?.signal ? AbortSignal.any([stop, slot.fence.signal].filter(Boolean)) : stop
    startStop?.throwIfAborted()
    let lease
    try {
      if (spec.fileMode) lease = await credentialSnapshots.acquireSnapshot(spec.login)
    } catch {
      throw new Error('Не удалось подготовить файлы реквизитов адаптера SAP.')
    }
    if (slot.fenced) {
      await lease?.release?.()
      throw resetError()
    }
    const env = sessionEnv(spec, lease?.files ?? (!spec.fileMode
      ? { SAP_USER: spec.login.user, SAP_PASSWORD: spec.login.password } : {}))
    // The redactor exists before the child can emit a single stderr byte and stays
    // installed for the whole child lifetime.
    // The credential files of the live lease are as sensitive as the profile's
    // configured paths, so both are redacted from the first stderr byte.
    const snapshotFiles = [lease?.files?.SAP_USER_FILE, lease?.files?.SAP_PASSWORD_FILE]
    const ring = createStderrRing({ redactStatic: staticRedactor([spec.userFile, spec.passwordFile, ...snapshotFiles]) })
    ring.activeRedactor = credentialRedactor(spec.login)
    let child
    try {
      child = config.spawn(spec.command, {
        shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env
      })
    } catch {
      await lease?.release?.()
      throw new Error('Не удалось запустить адаптер SAP. Проверьте установку плагина.')
    }
    trackChild(child)
    const decoder = new StringDecoder('utf8')
    child.stderr?.on('data', (chunk) => ring.ingest(decoder.write(chunk)))
    child.stderr?.on('end', () => {
      ring.ingest(decoder.end())
      ring.flush()
    })
    let failClosed
    const closed = new Promise((_, reject) => { failClosed = reject })
    void closed.catch(() => {})
    let resolveExited
    const exited = new Promise((resolve) => { resolveExited = resolve })
    child.once('exit', (code) => {
      entry.dead = true
      resolveExited()
      failClosed(adapterExitError(code))
    })
    child.once('error', () => {
      entry.dead = true
      resolveExited()
      failClosed(transportError('Не удалось запустить адаптер SAP. Проверьте установку плагина.'))
    })
    child.stdin?.on('error', (error) => {
      if (error.code === 'EPIPE') return
      entry.dead = true
      failClosed(transportError('Адаптер SAP не принимает запрос. Проверьте подключение в настройках SAP.'))
    })
    const entry = {
      child, lines: createInterface({ input: child.stdout, crlfDelay: Infinity }), incoming: null,
      rpcId: 0, createdAt: config.now(), lastUsedAt: config.now(), requestCount: 0,
      releaseSnapshot: lease?.release ?? null, closing: false, dead: false, idleTimer: null,
      stderrRing: ring, closed, exited
    }
    entry.incoming = entry.lines[Symbol.asyncIterator]()
    const signal = startStop
    const aborted = new Promise((_, reject) => {
      if (!signal) return
      if (signal.aborted) reject(abortError())
      else signal.addEventListener('abort', () => reject(abortError()), { once: true })
    })
    void aborted.catch(() => {})
    try {
      await Promise.race([
        request(entry, 'initialize', {
          protocolVersion: '2024-11-05', capabilities: {},
          clientInfo: { name: 'sap-worktrees', version: '0.1.0' }
        }, signal),
        aborted, entry.closed
      ])
      entry.child.stdin.write(encoded({ method: 'notifications/initialized' }))
      const reply = await Promise.race([
        request(entry, 'tools/call', { name: 'sap_connection_info', arguments: {} }, signal), aborted, entry.closed
      ])
      const output = reply?.content?.find((item) => item.type === 'text')?.text
      let info
      try {
        info = JSON.parse(output)
      } catch {
        throw transportError('Адаптер SAP вернул результат в неизвестном формате.')
      }
      if (info?.baseUrl !== spec.baseUrl || info.system !== spec.system || info.writeEnabled !== false) {
        throw new Error('Адаптер SAP не подтвердил выбранный шлюз, систему и режим операции.')
      }
      if (slot.fenced) throw resetError()
      return entry
    } catch (error) {
      await evictEntry(slot, entry, 'spawn_failed')
      throw slot.fenced ? resetError() : error
    }
  }

  async function evictEntry(slot, entry, reason) {
    if (slot.entry === entry) slot.entry = null
    if (entry.closing) return entry.eviction ?? Promise.resolve()
    entry.closing = true
    clearIdle(slot)
    entry.lines?.close()
    try { entry.child.stdin?.end() } catch { /* already closed */ }
    const finish = async () => {
      if (entry.child.exitCode === null && entry.child.signalCode === null) {
        refEntry(entry)
        try {
          try { entry.child.kill() } catch { /* already gone */ }
          await Promise.race([entry.exited, delay(config.killGraceMs)])
          if (entry.child.exitCode === null && entry.child.signalCode === null) {
            try { entry.child.kill('SIGKILL') } catch { /* already gone */ }
            await Promise.race([entry.exited, delay(config.killGraceMs)])
          }
        } finally {
          unrefEntry(entry)
        }
      }
      // Release the credential snapshot only after the child has exited, so Windows
      // cannot keep a file handle that blocks recursive removal.
      await entry.releaseSnapshot?.()
      entry.releaseSnapshot = null
      entry.evictionReason = reason
    }
    entry.eviction = finish()
    await entry.eviction
    return entry.eviction
  }

  function evictChild(slot, entry, reason) {
    return trackEviction(evictEntry(slot, entry, reason))
  }

  async function ensureEntry(slot, task) {
    if (slot.fenced) throw resetError()
    const entry = slot.entry
    if (reusable(entry)) {
      slot.reserved = false
      touch(slot)
      return entry
    }
    if (entry) await evictEntry(slot, entry, 'recycled')
    try {
      const fresh = await spawnEntry(slot, task.spec, task.stop)
      if (slot.fenced) {
        await evictEntry(slot, fresh, 'fenced')
        throw resetError()
      }
      slot.entry = fresh
      slot.reserved = false
      touch(slot)
      return fresh
    } catch (error) {
      slot.reserved = false
      if (slots.get(slot.poolKey) === slot && !slot.queue.length && !slot.running) slots.delete(slot.poolKey)
      throw slot.fenced ? resetError() : error
    }
  }

  async function executeRpc(slot, item) {
    if (slot.fenced) throw resetError()
    const { task } = item
    const entry = await ensureEntry(slot, task)
    if (slot.fenced) throw resetError()
    clearIdle(slot)
    refEntry(entry)
    const id = ++entry.rpcId
    let abortReject
    const aborted = new Promise((_, reject) => {
      abortReject = reject
      if (!task.stop) return
      if (task.stop.aborted) abortReject(abortError())
      else task.stop.addEventListener('abort', onAbort, { once: true })
    })
    void aborted.catch(() => {})
    function onAbort() {
      abortReject(abortError())
      void evictChild(slot, entry, 'aborted_inflight')
    }
    try {
      try {
        entry.child.stdin.write(encoded({ id, method: task.method, params: task.params }))
      } catch {
        throw transportError('Адаптер SAP не принимает запрос. Проверьте подключение в настройках SAP.')
      }
      const reply = await Promise.race([receive(entry, id), entry.closed, aborted])
      entry.requestCount++
      entry.lastUsedAt = config.now()
      const value = task.tool ? task.spec.decode(task.tool, reply) : task.decode(reply)
      return value
    } catch (error) {
      if (slot.fenced) throw resetError()
      if (task.stop?.aborted) throw error?.message === abortMessage ? error : abortError()
      const auth = task.spec.isAuthError?.(error) === true || error?.status === 401 || error?.sapCode === 'HTTP_401'
      if (auth) await evictEntry(slot, entry, 'auth_rejected')
      else if (error?.transportError || error?.sapCode === 'ADAPTER_EXIT') await evictEntry(slot, entry, 'transport_error')
      throw error
    } finally {
      task.stop?.removeEventListener('abort', onAbort)
    }
  }

  async function drain(slot) {
    if (slot.running) return
    slot.running = true
    try {
      while (slot.queue.length) {
        const item = slot.queue.shift()
        item.pre = false
        if (item.onAbort) item.task.stop?.removeEventListener('abort', item.onAbort)
        clearIdle(slot)
        try {
          if (item.task.stop?.aborted) throw abortError()
          let value
          if (item.task.kind === 'ensure') value = await ensureEntry(slot, item.task)
          else if (item.task.kind === 'list') value = await executeRpc(slot, item)
          else value = await executeRpc(slot, item)
          item.resolve(value)
        } catch (error) {
          item.reject(error)
        }
      }
    } finally {
      slot.running = false
      if (!slot.queue.length) becomeIdle(slot)
    }
  }

  function becomeIdle(slot) {
    if (slot.fenced) return
    const entry = slot.entry
    if (!entry && !slot.queue.length && !slot.running) {
      if (slots.get(slot.poolKey) === slot) slots.delete(slot.poolKey)
      return
    }
    if (slot.ephemeral || !entry || entry.closing || entry.dead) return
    unrefEntry(entry)
    clearIdle(slot)
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null
      void evictChild(slot, entry, 'idle_ttl').then(() => becomeIdle(slot))
    }, config.maxIdleMs)
    entry.idleTimer.unref?.()
  }

  function enqueue(slot, task) {
    return new Promise((resolve, reject) => {
      if (slot.fenced) return reject(resetError())
      if (task.stop?.aborted) return reject(abortError())
      const item = { task, resolve, reject, pre: true, onAbort: null }
      if (task.stop) {
        item.onAbort = () => {
          if (!item.pre) return
          const index = slot.queue.indexOf(item)
          if (index >= 0) slot.queue.splice(index, 1)
          reject(abortError())
        }
        task.stop.addEventListener('abort', item.onAbort, { once: true })
      }
      slot.queue.push(item)
      if (!slot.running) void drain(slot)
    })
  }

  function taskBase(spec, stop, extra) {
    return { kind: 'rpc', method: 'tools/call', spec, stop, ...extra }
  }

  function ephemeralTask(spec, stop, extra) {
    return taskBase(spec, stop, extra)
  }

  async function runEphemeral(spec, stop, action) {
    const slot = {
      poolKey: `ephemeral:${randomBytes(8).toString('hex')}`, slotKey: 'ephemeral', credentialDigest: 'ephemeral',
      ...metaOf(spec), entry: null, queue: [], running: false, reserved: true, ephemeral: true,
      fenced: false, fence: new AbortController()
    }
    try {
      slot.entry = await spawnEntry(slot, spec, stop)
      slot.reserved = false
      return await action({
        list: () => enqueue(slot, ephemeralTask(spec, stop, {
          method: 'tools/list',
          decode: (reply) => {
            if (!Array.isArray(reply?.tools)) throw new Error('Адаптер SAP вернул список операций в неизвестном формате.')
            return reply.tools
          }
        })),
        call: (name, args = {}) => {
          let mutation
          try {
            mutation = spec.classify(name)
          } catch (error) {
            return Promise.reject(error)
          }
          if (mutation) return Promise.reject(new Error('Эта операция SAP недоступна из панели.'))
          return enqueue(slot, ephemeralTask(spec, stop, {
            params: { name, arguments: args }, tool: name
          }))
        },
        signal: stop
      })
    } finally {
      for (const item of slot.queue.splice(0)) {
        if (item.onAbort) item.task.stop?.removeEventListener('abort', item.onAbort)
        item.reject(new Error('Сеанс адаптера SAP завершён.'))
      }
      if (slot.entry) await evictEntry(slot, slot.entry, 'ephemeral_done')
    }
  }

  async function run(spec, stop, action) {
    if (!spec?.login?.user || !spec.login.password) {
      throw new Error('Не удалось прочитать реквизиты адаптера SAP. Проверьте файлы логина и пароля.')
    }
    stop?.throwIfAborted()
    const keys = keysFor(spec)
    // Credential rotation is detected by content digest, so a warm child with the old
    // password is killed before this call can reuse it.
    await evictStaleCredentials(keys.slotKey, keys.credentialDigest)
    stop?.throwIfAborted()
    let slot = slots.get(keys.poolKey)
    if (slot) {
      touch(slot)
    } else {
      if (liveCount() >= config.maxEntries && !evictIdleSlot()) return runEphemeral(spec, stop, action)
      slot = {
        ...keys, ...metaOf(spec), entry: null, queue: [], running: false, reserved: true, ephemeral: false,
        fenced: false, fence: new AbortController()
      }
      slots.set(keys.poolKey, slot)
    }
    await enqueue(slot, { kind: 'ensure', spec, stop })
    return action({
      list: () => enqueue(slot, taskBase(spec, stop, {
        method: 'tools/list',
        decode: (reply) => {
          if (!Array.isArray(reply?.tools)) throw new Error('Адаптер SAP вернул список операций в неизвестном формате.')
          return reply.tools
        }
      })),
      call: (name, args = {}) => {
        let mutation
        try {
          mutation = spec.classify(name)
        } catch (error) {
          return Promise.reject(error)
        }
        if (mutation) return Promise.reject(new Error('Эта операция SAP недоступна из панели.'))
        return enqueue(slot, taskBase(spec, stop, { params: { name, arguments: args }, tool: name }))
      },
      signal: stop
    })
  }

  async function invalidate(slot, reason) {
    if (slot.fenced) return
    slot.fenced = true
    slot.fence?.abort()
    const entry = slot.entry
    for (const item of slot.queue.splice(0)) {
      if (item.onAbort) item.task.stop?.removeEventListener('abort', item.onAbort)
      item.reject(resetError())
    }
    if (slots.get(slot.poolKey) === slot) slots.delete(slot.poolKey)
    if (entry) await evictChild(slot, entry, reason)
  }

  async function evictBySlotKey(slotKey) {
    await Promise.all([...slots.values()].filter((slot) => slot.slotKey === slotKey)
      .map((slot) => invalidate(slot, 'credential_change')))
  }

  async function evictStaleCredentials(slotKey, credentialDigest) {
    await Promise.all([...slots.values()].filter((slot) =>
      slot.slotKey === slotKey && slot.credentialDigest !== credentialDigest)
      .map((slot) => invalidate(slot, 'credential_change')))
  }

  const routeBase = (baseUrl) => typeof baseUrl === 'string' ? baseUrl.replace(/\/+$/, '') : baseUrl

  async function evictRoute(route) {
    if (!route) return
    const targetBase = routeBase(route.baseUrl)
    await Promise.all([...slots.values()].filter((slot) =>
      routeBase(slot.baseUrl) === targetBase && slot.system === route.system && slot.client === route.client)
      .map((slot) => invalidate(slot, 'settings_change')))
  }

  async function dispose() {
    await Promise.all([...slots.values()].map((slot) => invalidate(slot, 'dispose')))
    await Promise.all([...pending])
    slots.clear()
  }

  return {
    run,
    evictBySlotKey,
    evictStaleCredentials,
    evictRoute,
    slotKeyForTarget,
    hasWarmEntry(route) {
      if (!route) return false
      const targetBase = routeBase(route.baseUrl)
      for (const slot of slots.values()) {
        if (routeBase(slot.baseUrl) === targetBase && slot.system === route.system && slot.client === route.client &&
            (slot.reserved || slot.running || reusable(slot.entry))) {
          return true
        }
      }
      return false
    },
    dispose,
    inspect() {
      return [...slots.values()].map((slot) => ({
        poolKey: slot.poolKey, slotKey: slot.slotKey, profileId: slot.profileId,
        system: slot.system, client: slot.client,
        baseUrl: slot.baseUrl, command: slot.command, fileMode: slot.fileMode,
        pid: slot.entry?.child.pid ?? null, requestCount: slot.entry?.requestCount ?? 0,
        reserved: slot.reserved, queued: slot.queue.length, running: slot.running,
        stderr: slot.entry?.stderrRing.snapshot() ?? '',
        snapshotReleased: slot.entry ? !slot.entry.releaseSnapshot : true
      }))
    }
  }
}
