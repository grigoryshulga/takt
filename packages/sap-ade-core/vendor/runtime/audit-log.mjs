import { randomUUID } from 'node:crypto'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { credentialRedactor } from '../sap/sap-diagnostics.mjs'
import { ENV_POLICY_DECISIONS, SAP_ENVIRONMENTS, record, resolveSapEnvironment } from '../sap/sap-operation-rules.mjs'

export const AUDIT_EVENT_SCHEMA_VERSION = 1

const VALID_ACTORS = new Set(['agent', 'user', 'system'])
const VALID_KINDS = new Set(['read', 'preflight', 'dry_run', 'propose', 'confirm', 'dismiss', 'publish', 'cts', 'policy'])
const VALID_OUTCOMES = new Set(['ok', 'denied', 'error', 'confirmed', 'dismissed', 'pending', 'unknown', 'partial_stopped', 'dry_run'])
const KV_AUDIT_KEY_PREFIX = 'sap-audit-log-v1-'
const KV_PROPOSAL_THREADS_KEY = 'sap-audit-proposal-threads-v1'
const MAX_PROPOSAL_THREAD_LINKS = 500
const KV_FALLBACK_MAX_LINES = 2500
const MAX_TEXT_LENGTH = 500
const MAX_METADATA_DEPTH = 6

const SENSITIVE_KEY_PATTERN = /(?:password|passwd|pwd|secret|token|apikey|authorization|authentication|cookie|credential|privatekey|passphrase|sessionid)/i
const SECRET_VALUE_PATTERNS = [
  /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\bBasic\s+[A-Za-z0-9+/=]{6,}/gi,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /((?:password|passwd|pwd|secret|token|api[_-]?key|authorization|cookie)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi
]

export function redactAuditText(value, credentials, extraSecrets = []) {
  if (typeof value !== 'string') return ''
  let text = credentialRedactor(credentials)(value)
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      text = text.split(secret).join('[redacted]')
    }
  }
  for (const pattern of SECRET_VALUE_PATTERNS) {
    text = text.replace(pattern, (match, prefix) => (prefix ? `${prefix}[redacted]` : '[redacted]'))
  }
  return text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, ' ').trim()
}

function clampText(value, maxLength = MAX_TEXT_LENGTH) {
  if (typeof value !== 'string' || !value) return null
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}…` : value
}

function sanitizeJsonValue(value, redact, depth = 0) {
  if (depth > MAX_METADATA_DEPTH || value === undefined || value === null) return null
  if (typeof value === 'string') return clampText(redact(value), MAX_TEXT_LENGTH) ?? ''
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) {
    return value.slice(0, 50).map((item) => sanitizeJsonValue(item, redact, depth + 1))
  }
  if (!record(value)) return null
  const out = {}
  for (const [key, item] of Object.entries(value).slice(0, 50)) {
    const cleanKey = redact(key)
    if (SENSITIVE_KEY_PATTERN.test(key) || SENSITIVE_KEY_PATTERN.test(cleanKey)) {
      out[cleanKey] = '[redacted]'
    } else {
      out[cleanKey] = sanitizeJsonValue(item, redact, depth + 1)
    }
  }
  return out
}

function normalizeTarget(target, redact) {
  if (!record(target)) return null
  const clean = {}
  for (const field of ['type', 'name', 'method', 'packageName', 'transport']) {
    const raw = target[field]
    if (typeof raw === 'string' && raw.trim()) {
      clean[field] = clampText(redact(raw.trim()), 120)
    }
  }
  return Object.keys(clean).length ? clean : null
}

function normalizeCtsReceipt(receipt, redact) {
  if (!record(receipt)) return null
  const clean = {}
  for (const field of ['transport', 'task', 'operationId', 'sourceState', 'status']) {
    const raw = receipt[field]
    if (typeof raw === 'string' && raw.trim()) {
      clean[field] = clampText(redact(raw.trim()), 120)
    }
  }
  return Object.keys(clean).length ? clean : null
}

export function sanitizeAuditEvent(draft, { credentials, extraSecrets = [] } = {}) {
  const redact = (text) => redactAuditText(text, credentials, extraSecrets)
  const cleanId = (value, max = 128) =>
    typeof value === 'string' && value.trim() ? clampText(redact(value.trim()), max) : null

  const envCandidate = typeof draft?.env === 'string' ? draft.env.trim().toUpperCase() : ''
  const env = SAP_ENVIRONMENTS.includes(envCandidate)
    ? envCandidate
    : draft?.profile ? resolveSapEnvironment(draft.profile) : null

  const decision = ENV_POLICY_DECISIONS.includes(draft?.decision) ? draft.decision : 'allow'
  const actor = VALID_ACTORS.has(draft?.actor) ? draft.actor : 'agent'
  const kind = VALID_KINDS.has(draft?.kind) ? draft.kind : 'read'
  const outcome = VALID_OUTCOMES.has(draft?.outcome) ? draft.outcome : 'ok'
  const durationRaw = Number(draft?.durationMs)
  const durationMs = Number.isFinite(durationRaw) && durationRaw >= 0 ? Math.round(durationRaw) : 0
  const timestamp = typeof draft?.timestamp === 'string' && !Number.isNaN(Date.parse(draft.timestamp))
    ? draft.timestamp : new Date().toISOString()

  const metadata = record(draft?.metadata) ? sanitizeJsonValue(draft.metadata, redact, 0) : undefined
  const errorCode = cleanId(draft?.errorCode, 80)
  const errorMessage = typeof draft?.errorMessage === 'string' && draft.errorMessage.trim()
    ? clampText(redact(draft.errorMessage), MAX_TEXT_LENGTH) : null

  return {
    schemaVersion: AUDIT_EVENT_SCHEMA_VERSION,
    id: cleanId(draft?.id, 128) ?? randomUUID(),
    timestamp,
    actor,
    kind,
    threadId: cleanId(draft?.threadId, 160),
    worktreeId: cleanId(draft?.worktreeId ?? draft?.workspaceId, 200),
    profileId: cleanId(draft?.profileId ?? draft?.profile?.id, 128),
    system: cleanId(draft?.system ?? draft?.profile?.system, 80),
    client: cleanId(draft?.client ?? draft?.profile?.client, 16),
    env,
    tool: cleanId(draft?.tool, 120),
    operation: cleanId(draft?.operation, 120),
    target: normalizeTarget(draft?.target, redact),
    proposalId: cleanId(draft?.proposalId, 128),
    ctsReceipt: normalizeCtsReceipt(draft?.ctsReceipt, redact),
    decision,
    outcome,
    durationMs,
    ...(draft?.dryRun === true ? { dryRun: true } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(errorMessage ? { errorMessage } : {}),
    ...(metadata && Object.keys(metadata).length ? { metadata } : {})
  }
}

export function createStorageAuditSink({ storage, stream = DEFAULT_CORE_CONFIG.auditLogFile } = {}) {
  const kvKey = `${KV_AUDIT_KEY_PREFIX}${stream}`
  let queue = Promise.resolve()

  const serial = (task) => {
    const next = queue.then(task)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  return {
    name: `storage:${stream}`,
    append(event) {
      const line = JSON.stringify(event)
      return serial(async () => {
        if (typeof storage?.appendLine === 'function') {
          await storage.appendLine(stream, line)
          return
        }
        const existing = await storage.get(kvKey)
        const lines = Array.isArray(existing) ? existing.slice(-(KV_FALLBACK_MAX_LINES - 1)) : []
        lines.push(line)
        await storage.set(kvKey, lines)
      })
    },
    async readLines(options = {}) {
      await queue
      if (typeof storage?.readLines === 'function') {
        const lines = await storage.readLines(stream, options)
        return Array.isArray(lines) ? lines : []
      }
      const existing = await storage.get(kvKey)
      if (!Array.isArray(existing)) return []
      const maxLines = Number.isInteger(options?.maxLines) && options.maxLines > 0 ? options.maxLines : undefined
      return maxLines ? existing.slice(-maxLines) : existing
    }
  }
}

export function createCompositeAuditSink(sinks = [], { onError = () => {} } = {}) {
  const registry = new Set(sinks.filter((sink) => sink && typeof sink.append === 'function'))
  return {
    name: 'composite',
    add(sink) {
      if (!sink || typeof sink.append !== 'function') {
        throw new Error('AuditSink must provide an append(event) method.')
      }
      registry.add(sink)
      return () => { registry.delete(sink) }
    },
    async append(event) {
      const targets = [...registry]
      const results = await Promise.allSettled(targets.map((sink) => Promise.resolve().then(() => sink.append(event))))
      results.forEach((result, index) => {
        if (result.status === 'rejected') onError(targets[index], result.reason)
      })
    },
    async flush() {
      const targets = [...registry].filter((sink) => typeof sink.flush === 'function')
      await Promise.allSettled(targets.map((sink) => Promise.resolve().then(() => sink.flush())))
    },
    async dispose() {
      const targets = [...registry].filter((sink) => typeof sink.dispose === 'function')
      await Promise.allSettled(targets.map((sink) => Promise.resolve().then(() => sink.dispose())))
      registry.clear()
    }
  }
}

function parseAuditLines(lines) {
  const events = []
  for (const rawLine of lines) {
    if (typeof rawLine !== 'string' || !rawLine.trim()) continue
    try {
      const parsed = JSON.parse(rawLine)
      if (record(parsed) && parsed.schemaVersion === AUDIT_EVENT_SCHEMA_VERSION && typeof parsed.timestamp === 'string') {
        events.push(parsed)
      }
    } catch {
      // Ignore truncated or corrupted trailing lines so history remains readable.
    }
  }
  return events
}

function matchesSearch(event, term) {
  const haystack = [
    event.tool,
    event.operation,
    event.threadId,
    event.proposalId,
    event.profileId,
    event.system,
    event.client,
    event.env,
    event.target?.type,
    event.target?.name,
    event.target?.method,
    event.target?.packageName,
    event.target?.transport,
    event.ctsReceipt?.transport,
    event.ctsReceipt?.task,
    event.errorCode,
    event.errorMessage
  ].filter((part) => typeof part === 'string' && part.length > 0).join(' ').toLocaleLowerCase()
  return haystack.includes(term)
}

export function createAuditLogger({
  storage,
  sinks = [],
  stream = DEFAULT_CORE_CONFIG.auditLogFile,
  onEvent,
  log = () => {}
} = {}) {
  const primarySink = createStorageAuditSink({ storage, stream })
  const externalSinks = createCompositeAuditSink(sinks, {
    onError: (sink, cause) => {
      log(`SAP ADE audit sink (${sink?.name ?? 'unknown'}) failed: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
  })
  const proposalThreads = new Map()
  let proposalThreadsLoaded = false

  async function ensureProposalThreadsLoaded() {
    if (proposalThreadsLoaded || !storage) return
    proposalThreadsLoaded = true
    try {
      const stored = await storage.get(KV_PROPOSAL_THREADS_KEY)
      if (record(stored)) {
        for (const [proposalId, threadId] of Object.entries(stored)) {
          if (typeof threadId === 'string' && threadId.trim()) proposalThreads.set(proposalId, threadId.trim())
        }
      }
    } catch {
      // Best-effort cache hydration.
    }
  }

  async function linkProposalThread(proposalId, threadId) {
    if (typeof proposalId !== 'string' || !proposalId.trim() || typeof threadId !== 'string' || !threadId.trim()) return
    await ensureProposalThreadsLoaded()
    const cleanProposal = proposalId.trim()
    const cleanThread = threadId.trim()
    proposalThreads.delete(cleanProposal)
    proposalThreads.set(cleanProposal, cleanThread)
    while (proposalThreads.size > MAX_PROPOSAL_THREAD_LINKS) {
      proposalThreads.delete(proposalThreads.keys().next().value)
    }
    try {
      await storage?.set(KV_PROPOSAL_THREADS_KEY, Object.fromEntries(proposalThreads))
    } catch {
      // Best-effort persistence.
    }
  }

  async function resolveProposalThread(proposalId) {
    if (typeof proposalId !== 'string' || !proposalId.trim()) return null
    await ensureProposalThreadsLoaded()
    return proposalThreads.get(proposalId.trim()) ?? null
  }

  async function recordEvent(draft, options = {}) {
    const event = sanitizeAuditEvent(draft, options)
    try {
      await primarySink.append(event)
    } catch (cause) {
      log(`SAP ADE primary audit log failed: ${cause instanceof Error ? cause.message : String(cause)}`)
    }
    await externalSinks.append(event)
    try {
      onEvent?.(event)
    } catch {
      // UI notifications must never disrupt SAP operations.
    }
    return event
  }

  async function query(filter = {}) {
    const rawLines = await primarySink.readLines()
    const all = parseAuditLines(rawLines).reverse()
    const workspaceId = typeof filter?.workspaceId === 'string' && filter.workspaceId.trim() ? filter.workspaceId.trim() : null
    const scoped = workspaceId ? all.filter((item) => item.worktreeId === workspaceId) : all

    const threads = [...new Set(scoped.map((item) => item.threadId).filter(Boolean))]
    const tools = [...new Set(scoped.map((item) => item.tool).filter(Boolean))].sort()
    const operations = [...new Set(scoped.map((item) => item.operation).filter(Boolean))].sort()

    const threadId = typeof filter?.threadId === 'string' && filter.threadId.trim() ? filter.threadId.trim() : null
    const env = typeof filter?.env === 'string' && SAP_ENVIRONMENTS.includes(filter.env.toUpperCase())
      ? filter.env.toUpperCase() : null
    const kind = typeof filter?.kind === 'string' && VALID_KINDS.has(filter.kind) ? filter.kind : null
    const decision = typeof filter?.decision === 'string' && ENV_POLICY_DECISIONS.includes(filter.decision)
      ? filter.decision : null
    const outcome = typeof filter?.outcome === 'string' && VALID_OUTCOMES.has(filter.outcome) ? filter.outcome : null
    const tool = typeof filter?.tool === 'string' && filter.tool.trim() ? filter.tool.trim() : null
    const operation = typeof filter?.operation === 'string' && filter.operation.trim() ? filter.operation.trim() : null
    const proposalId = typeof filter?.proposalId === 'string' && filter.proposalId.trim() ? filter.proposalId.trim() : null
    const search = typeof filter?.search === 'string' && filter.search.trim() ? filter.search.trim().toLocaleLowerCase() : null

    const filtered = scoped.filter((item) => {
      if (threadId && item.threadId !== threadId) return false
      if (env && item.env !== env) return false
      if (kind && item.kind !== kind) return false
      if (decision && item.decision !== decision) return false
      if (outcome && item.outcome !== outcome) return false
      if (tool && item.tool !== tool) return false
      if (operation && item.operation !== operation) return false
      if (proposalId && item.proposalId !== proposalId) return false
      if (search && !matchesSearch(item, search)) return false
      return true
    })

    const offsetRaw = Number(filter?.offset)
    const offset = Number.isInteger(offsetRaw) && offsetRaw > 0 ? offsetRaw : 0
    const limitRaw = Number(filter?.limit)
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, 500) : 100
    const page = filtered.slice(offset, offset + limit)

    return {
      schemaVersion: AUDIT_EVENT_SCHEMA_VERSION,
      events: page,
      total: filtered.length,
      hasMore: offset + page.length < filtered.length,
      facets: { threads, tools, operations }
    }
  }

  return {
    record: recordEvent,
    query,
    linkProposalThread,
    resolveProposalThread,
    registerSink: (sink) => externalSinks.add(sink),
    flush: () => externalSinks.flush(),
    dispose: () => externalSinks.dispose()
  }
}

export function registerAuditHandlers({ handle, audit }) {
  handle('sap.audit.list', async (input) => audit.query(input ?? {}))
}
