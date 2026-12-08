import { customerName, methodIdentifier } from '../abap/abap-names.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import {
  buildSpillPreviewText, buildSpillSapUri, cleanupContextDirectory, DEFAULT_CONTEXT_DIRECTORY,
  DEFAULT_CONTEXT_MAX_AGE_MS, DEFAULT_CONTEXT_MAX_FILES, DEFAULT_CONTEXT_SPILL_THRESHOLD_BYTES,
  DEFAULT_PREVIEW_MAX_CHARS, DEFAULT_PREVIEW_MAX_LINES, extractSpillMetadata, isSpilledMcpResult,
  pruneContextArtifacts, resolveSpillThresholdBytes, spillMcpPayload, withContextSpilling
} from './context-spill.mjs'
import { oversizedRequest, requestFrames } from './ipc/stdio-launcher.mjs'
import { startUnixSocket } from './ipc/socket.mjs'
import { startWindowsPipe } from './ipc/windows-pipe.mjs'

export {
  buildSpillPreviewText, buildSpillSapUri, cleanupContextDirectory, DEFAULT_CONTEXT_DIRECTORY,
  DEFAULT_CONTEXT_MAX_AGE_MS, DEFAULT_CONTEXT_MAX_FILES, DEFAULT_CONTEXT_SPILL_THRESHOLD_BYTES,
  DEFAULT_PREVIEW_MAX_CHARS, DEFAULT_PREVIEW_MAX_LINES, extractSpillMetadata, isSpilledMcpResult,
  pruneContextArtifacts, resolveSpillThresholdBytes, spillMcpPayload, withContextSpilling
}

const protocols = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'])
const maxFrameBytes = 1_048_576
const string = (maxLength, pattern, extra = {}) =>
  ({ type: 'string', minLength: 1, maxLength, ...(pattern ? { pattern } : {}), ...extra })
const number = (minimum, maximum) => ({ type: 'integer', minimum, maximum })
const sourceName = string(40, '^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$<>=]+$')
const readSourceName = string(40, '^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$')
const objectName = readSourceName
const dictionaryName = string(30, '^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$')
const csvFields = string(3100, '^ *(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+ *(?:, *(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+ *)*$', { allowControls: true })
const objectType = string(12, '^[A-Za-z]+$')
const proposalTitle = string(80, undefined, { description: 'Short commit subject (up to 80 characters) shown as the approval card heading.' })
const proposalDescription = string(300, undefined, { description: 'What changes and why, in up to 300 characters, shown under the title.' })
const requestNumber = string(20, '^[A-Za-z0-9]+$')
const requestId = string(36, '^[a-f0-9-]{36}$')
const planId = string(64, '^[a-f0-9]{64}$')
const object = { type: objectType, name: objectName }
const operation = { name: string(60, '^sap_[a-z0-9_]+$'), arguments: { type: 'object' }, argsFile: string(2048) }
const dryRunFlag = { type: 'boolean', description: 'Preview preflight checks, diff, locks, CTS and envPolicy decision without creating an approval plan or writing to SAP.' }
const proposedOperation = { ...operation, title: proposalTitle, description: proposalDescription, dryRun: dryRunFlag }
const strings = (maxLength, pattern, maxItems) => ({ type: 'array', items: string(maxLength, pattern), minItems: 1, maxItems })
const sourceTypes = ['CLASS', 'INTERFACE', 'REPORT', 'INCLUDE', 'FUNCTION']
const batchLocalSource = {
  type: 'object',
  properties: { path: string(1024), transport: requestNumber, description: string(60) },
  required: ['path'],
  additionalProperties: false
}
// Each batch step supplies exactly one of the catalog arguments, a relative JSON
// file, or a checked-out local source. The worker validates the combination.
const batchStep = {
  type: 'object',
  properties: { name: string(60, '^sap_[a-z0-9_]+$'), args: { type: 'object' }, argsFile: string(2048),
    localSource: batchLocalSource },
  additionalProperties: false
}

function tool(name, description, properties = {}, required = [], readOnlyHint = true) {
  return { name, description, inputSchema: { type: 'object', properties, required, additionalProperties: false },
    annotations: { readOnlyHint, destructiveHint: false } }
}

const tools = new Map([
  tool('sap_task_context', 'Read the current Orca worktree, SAP profile and linked transports.'),
  tool('sap_search', 'Search the bound SAP repository by name or mask. Type filters use repository codes such as CLAS.', {
    query: string(60), type: string(4, '^[A-Z0-9]{4}$')
  }, ['query']),
  tool('sap_read_source', 'Read active SAP source, optionally a class method or local part. Follow nextLine for more lines.', {
    ...object, method: string(61, `^${methodIdentifier}$`.replaceAll('A-Z', 'A-Za-z')),
    part: { type: 'string', enum: ['LOCALS_DEF', 'LOCALS_IMP', 'MACROS', 'TESTCLASSES'] },
    startLine: number(1, 1_000_000)
  }, ['type', 'name']),
  tool('sap_checkout', 'Check out an existing SAP object and record its Git baseline in this Orca worktree.', {
    ...object, transport: requestNumber
  }, ['type', 'name'], false),
  tool('sap_check', 'Check a checked-out local source in an SAP buffer. CLASS checks the full class and its local parts; REPORT, INCLUDE, INTERFACE and FUNCTION check their single file.', {
    type: { type: 'string', enum: sourceTypes }, name: readSourceName
  }, ['name']),
  tool('sap_bind_transport', 'Link an existing SAP transport to the worktree and read a page of its objects.', {
    transport: requestNumber, offset: number(0, 1_000_000)
  }, ['transport'], false),
  tool('sap_request_transport', 'Send a proposal to SAP Worktree → Подтверждения. A developer confirms creation in SAP.', {
    text: string(60), packageName: string(30)
  }, ['text'], false),
  tool('sap_transport_status', 'Read the status of a transport proposal in this worktree.', {
    id: requestId
  }, ['id']),
  tool('sap_request_approval', 'Send a local single-method change to SAP Worktree → Подтверждения for review and confirmation.', {
    name: string(30, customerName.source.replaceAll('A-Z', 'A-Za-z').replace('[ZY]', '[ZYzy]')), description: string(500), transport: requestNumber, title: proposalTitle
  }, ['name', 'description'], false),
  tool('sap_review_status', 'Read the review and verified SAP and CTS outcome of a single-method upload.', {
    id: requestId
  }, ['id']),
  tool('sap_operations_catalog', 'List SAP operation names, input schemas, and which operations require approval.'),
  tool('sap_operation_read', 'Run a read or preview from sap_operations_catalog in the current SAP worktree. Pass arguments or a relative JSON file in the worktree.', operation, ['name']),
  tool('sap_operation_propose', 'Prepare a SAP change from sap_operations_catalog for SAP Worktree → Подтверждения. Pass arguments or a relative JSON file in the worktree. Add title and description so the developer sees what changes and why.', proposedOperation, ['name'], false),
  tool('sap_operation_status', 'Read the status of a SAP operation proposed in this worktree.', { id: planId }, ['id']),
  tool('sap_run_unit_tests', 'Run ABAP Unit tests for a class, report, program or function group.', {
    type: { type: 'string', enum: ['CLASS', 'REPORT', 'PROGRAM', 'FUGR', 'FUNCTION_GROUP'] },
    name: sourceName, runMode: string(1, '^[A-Za-z]$')
  }, ['type', 'name']),
  tool('sap_table_definition', 'Read the fields of a DDIC table or structure.', { name: dictionaryName }, ['name']),
  tool('sap_table_data', 'Read bounded SE16 rows from a table, optionally filtered and projected.', {
    table: dictionaryName, fields: { anyOf: [strings(30, '^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$', 100), csvFields] },
    where: string(2048, '^[^\\x00-\\x08\\x0a-\\x1f\\x7f]*$', { allowControls: true }), maxRows: number(1, 500)
  }, ['table']),
  tool('sap_where_used', 'Find cross-references to an SAP repository object.', {
    name: sourceName, maxResults: number(1, 500), contextLines: number(1, 20)
  }, ['name']),
  tool('sap_definition', 'Resolve an ABAP symbol or source line to its definition.', {
    objectType: { type: 'string', enum: ['CLASS', 'INTERFACE', 'FUNCTION', 'REPORT', 'INCLUDE'] },
    objectName: sourceName, symbol: string(120, '^[^\\x00-\\x08\\x0a-\\x1f\\x7f]*$', { allowControls: true }),
    lineText: string(2048, '^[^\\x00-\\x08\\x0a-\\x1f\\x7f]*$', { allowControls: true })
  }, ['objectType', 'objectName', 'symbol']),
  tool('sap_source_search', 'Search ABAP source text within named packages.', {
    query: string(512, '^[^\\x00]*$', { allowControls: true }), packages: strings(30, '^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$', 10),
    regex: { type: 'boolean' }, maxResults: number(1, 500)
  }, ['query', 'packages']),
  tool('sap_outline', 'Read a lightweight outline of a class or interface.', {
    name: dictionaryName, type: { type: 'string', enum: ['CLASS', 'INTERFACE'] }
  }, ['name']),
  tool('sap_class_overview', 'Read a full class or interface overview including parameter descriptions.', {
    name: dictionaryName
  }, ['name']),
  tool('sap_propose_local_changes', 'Propose checked-out local source files from this worktree for developer confirmation in SAP Worktree → Подтверждения. Multiple paths become one dependency-ordered batch plan. Returns operation plan IDs.', {
    paths: strings(1024, undefined, 10), transport: requestNumber, title: proposalTitle, description: proposalDescription, dryRun: dryRunFlag
  }, ['paths', 'description'], false),
  tool('sap_propose_publish_batch', 'Propose one dependency-ordered batch of DDIC and local source changes for a single developer confirmation in SAP Worktree → Подтверждения. Each step supplies catalog arguments, a relative JSON file, or a checked-out local source.', {
    steps: { type: 'array', items: batchStep, minItems: 1, maxItems: 25 },
    transport: requestNumber, title: proposalTitle, description: proposalDescription, dryRun: dryRunFlag
  }, ['steps'], false),
  tool('sap_format', 'Format local ABAP 7.02 source files in this worktree deterministically. Defaults to check mode (write: false); pass write: true to update files atomically.', {
    paths: strings(1024, undefined, 20),
    write: { type: 'boolean' },
    indentSize: number(2, 4),
    keywordCase: { type: 'string', enum: ['preserve', 'upper', 'lower'] },
    includeDiff: { type: 'boolean' }
  }, ['paths'], false)
].map((entry) => [entry.name, entry]))

export const agentToolNames = [...tools.keys()]

export const DEFAULT_MCP_ROLE_PROFILE = 'full'
export const MCP_ROLE_PROFILES = Object.freeze(['full', 'read-only', 'abap-author', 'cts-ops'])

export const MCP_ROLE_PROFILE_TOOLS = Object.freeze({
  full: Object.freeze([...tools.keys()]),
  'read-only': Object.freeze(
    [...tools.values()].filter((entry) => entry.annotations?.readOnlyHint === true).map((entry) => entry.name)
  ),
  'abap-author': Object.freeze([
    'sap_task_context',
    'sap_search',
    'sap_read_source',
    'sap_checkout',
    'sap_check',
    'sap_request_approval',
    'sap_review_status',
    'sap_operation_status',
    'sap_run_unit_tests',
    'sap_table_definition',
    'sap_table_data',
    'sap_where_used',
    'sap_definition',
    'sap_source_search',
    'sap_outline',
    'sap_class_overview',
    'sap_propose_local_changes',
    'sap_format'
  ]),
  'cts-ops': Object.freeze([
    'sap_task_context',
    'sap_search',
    'sap_bind_transport',
    'sap_request_transport',
    'sap_transport_status',
    'sap_review_status',
    'sap_operations_catalog',
    'sap_operation_read',
    'sap_operation_propose',
    'sap_operation_status',
    'sap_table_definition',
    'sap_propose_publish_batch'
  ])
})

const profileToolSets = new Map(
  MCP_ROLE_PROFILES.map((profile) => [profile, new Set(MCP_ROLE_PROFILE_TOOLS[profile])])
)

export function parseMcpRoleProfile(value) {
  if (typeof value !== 'string') return null
  const normalized = value.trim().toLowerCase()
  return profileToolSets.has(normalized) ? normalized : null
}

export function isMcpRoleProfile(value) {
  return parseMcpRoleProfile(value) !== null
}

export function normalizeMcpRoleProfile(value, fallback = DEFAULT_MCP_ROLE_PROFILE) {
  if (value === undefined || value === null) return fallback
  if (typeof value === 'string' && value.trim().length === 0) return fallback
  const parsed = parseMcpRoleProfile(value)
  if (!parsed) {
    throw new Error(
      `Unsupported SAP ADE MCP role profile: ${String(value)}. Expected one of: ${MCP_ROLE_PROFILES.join(', ')}.`
    )
  }
  return parsed
}

export function isToolAllowedInProfile(name, profile = DEFAULT_MCP_ROLE_PROFILE) {
  const normalized = normalizeMcpRoleProfile(profile)
  if (normalized === 'full') return true
  return profileToolSets.get(normalized)?.has(name) === true
}

export function filterAgentToolsByProfile(definitions, profile = DEFAULT_MCP_ROLE_PROFILE) {
  const normalized = normalizeMcpRoleProfile(profile)
  if (normalized === 'full') return [...definitions]
  const allowed = profileToolSets.get(normalized)
  return definitions.filter((entry) => allowed?.has(entry?.name))
}

// Transport-agnostic access to the exact JSON schemas the MCP server exposes.
export function listAgentTools(options) {
  const profile = typeof options === 'string'
    ? options
    : options?.roleProfile ?? (typeof options?.profile === 'string' ? options.profile : undefined)
  const filtered = filterAgentToolsByProfile([...tools.values()], profile)
  return structuredClone(filtered)
}

export const agentToolDefinitions = Object.freeze([...tools.values()])

export function agentToolMatches(name, args, options = {}) {
  const entry = tools.get(name)
  if (!entry) return false
  if (options?.profile !== undefined && !isToolAllowedInProfile(name, options.profile)) return false
  return argumentsMatch(args, entry.inputSchema)
}

function ruleMatches(value, rule) {
  if (rule.anyOf) return rule.anyOf.some((item) => ruleMatches(value, item))
  if (rule.enum) return rule.enum.includes(value)
  if (rule.type === 'integer') return Number.isSafeInteger(value) && value >= rule.minimum && value <= rule.maximum
  if (rule.type === 'boolean') return typeof value === 'boolean'
  if (rule.type === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value)
  if (rule.type === 'array') {
    return Array.isArray(value) && value.length >= (rule.minItems ?? 0) && value.length <= (rule.maxItems ?? Infinity) &&
      value.every((item) => ruleMatches(item, rule.items ?? {}))
  }
  return typeof value === 'string' && value.length >= (rule.minLength ?? 0) && value.length <= (rule.maxLength ?? Infinity) &&
    (rule.allowControls === true || !/[\p{Cc}]/u.test(value)) && (!rule.pattern || new RegExp(rule.pattern).test(value))
}

function argumentsMatch(args, { properties, required }) {
  return args && typeof args === 'object' && !Array.isArray(args) &&
    required.every((key) => Object.hasOwn(args, key)) && Object.entries(args).every(([key, value]) =>
      Object.hasOwn(properties, key) && ruleMatches(value, properties[key]))
}

export function resultContent(value, isError = false) {
  if (isError) return { content: [{ type: 'text', text: value }], isError }
  const data = value ?? null
  const text = JSON.stringify(data)
  // Structured content is an optional convenience. Skip it for large results so
  // the protocol does not serialize the same payload a second time.
  if (text.length > 256 * 1024) return { content: [{ type: 'text', text }] }
  const structuredContent = data && typeof data === 'object' && !Array.isArray(data) ? data : { data }
  return { content: [{ type: 'text', text }], structuredContent }
}

// One JSON-RPC request in, one response out. HTTP/SSE adapters can reuse the
// exact validation, response budget and result envelope without a socket.
export async function handleAgentMcpRequest(request, {
  scope, call, timeoutMs = () => 15_000, signal, serverName = 'sap-ade-worktrees',
  profile = DEFAULT_MCP_ROLE_PROFILE, contextSpill
} = {}) {
  const { id, method, params } = request ?? {}
  if (request?.jsonrpc !== '2.0' || typeof method !== 'string' ||
      (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } }
  }
  if (id === undefined) return null
  if (method === 'initialize') {
    const protocol = typeof params?.protocolVersion === 'string' && protocols.has(params.protocolVersion)
      ? params.protocolVersion : '2025-06-18'
    return { jsonrpc: '2.0', id, result: {
      protocolVersion: protocol,
      capabilities: { tools: {} },
      serverInfo: { name: serverName, version: '1.0.0' },
      instructions: 'Read sap_task_context first. SAP writes require developer confirmation in SAP Worktree → Подтверждения.'
    } }
  }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  let activeProfile
  try {
    const rawProfile = typeof profile === 'function' ? await profile(scope) : profile
    activeProfile = normalizeMcpRoleProfile(rawProfile)
  } catch (cause) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: cause instanceof Error ? cause.message : 'Invalid MCP role profile' } }
  }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: listAgentTools({ profile: activeProfile }) } }
  if (method !== 'tools/call') return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } }
  const entry = tools.get(params?.name)
  const args = params?.arguments === undefined ? {} : params.arguments
  if (!entry || !argumentsMatch(args, entry.inputSchema)) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool or invalid arguments' } }
  }
  if (!isToolAllowedInProfile(entry.name, activeProfile)) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: `Tool ${entry.name} is not available in the ${activeProfile} MCP profile` } }
  }
  const invoke = contextSpill === false
    ? call
    : withContextSpilling(call, contextSpill && typeof contextSpill === 'object' ? contextSpill : {})
  const controller = new AbortController()
  const cancelled = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal
  try {
    const setup = AbortSignal.any([cancelled, AbortSignal.timeout(10_000)])
    const adapterTimeout = await waitFor(() => timeoutMs(scope), setup)
    const budget = Math.max(125_000, adapterTimeout * 4 + 15_000)
    const limited = AbortSignal.any([cancelled, AbortSignal.timeout(budget)])
    limited.throwIfAborted()
    return { jsonrpc: '2.0', id, result: resultContent(await invoke(scope, entry.name, args, limited)) }
  } catch (cause) {
    return { jsonrpc: '2.0', id, result: resultContent(
      cause instanceof Error ? cause.message : 'SAP Worktrees operation failed.', true) }
  }
}

async function waitFor(action, signal) {
  signal.throwIfAborted()
  let abort
  const cancelled = new Promise((_, reject) => {
    abort = () => reject(signal.reason)
    signal.addEventListener('abort', abort, { once: true })
  })
  try {
    return await Promise.race([Promise.resolve().then(action), cancelled])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function serve(socket, { open, call, timeoutMs = () => 15_000, roleProfile }, serverName, config = DEFAULT_CORE_CONFIG) {
  const queue = new Map()
  const closed = new AbortController()
  const invoke = withContextSpilling(call, {
    contextDirectory: config?.contextDirectory ?? DEFAULT_CONTEXT_DIRECTORY,
    thresholdBytes: config?.contextSpillThresholdBytes,
    maxFiles: config?.contextSpillMaxFiles,
    maxAgeMs: config?.contextSpillMaxAgeMs
  })
  let binding
  let sessionProfile
  let protocol
  const resolveSessionProfile = async (scope) => {
    const candidate = sessionProfile ??
      (typeof roleProfile === 'function' ? await roleProfile(scope) : undefined) ??
      process.env.SAP_ADE_MCP_ROLE_PROFILE ??
      config?.mcpRoleProfile
    return normalizeMcpRoleProfile(candidate)
  }
  const frame = (message) => `${JSON.stringify(message)}\n`
  const reply = (id, value) => {
    if (socket.destroyed) return
    let message = { jsonrpc: '2.0', id, ...value }
    let text = frame(message)
    if (Buffer.byteLength(text, 'utf8') > maxFrameBytes && message.result?.structuredContent) {
      const { structuredContent: _structuredContent, ...result } = message.result
      message = { ...message, result }
      text = frame(message)
    }
    if (Buffer.byteLength(text, 'utf8') > maxFrameBytes) {
      text = frame({ jsonrpc: '2.0', id, result: {
        content: [{ type: 'text', text: 'SAP response exceeds the MCP size limit.' }], isError: true
      } })
    }
    if (Buffer.byteLength(text, 'utf8') > maxFrameBytes) {
      text = frame({ jsonrpc: '2.0', id, error: { code: -32000, message: 'Response exceeds size limit' } })
    }
    socket.write(text)
  }
  const error = (id, code, message) => reply(id, { error: { code, message } })
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    closed.abort()
  })
  const initial = setTimeout(() => socket.destroy(), 10_000)
  initial.unref()
  socket.once('close', () => clearTimeout(initial))

  const feed = requestFrames((line) => void onLine(line.toString('utf8')),
    () => reply(null, { error: oversizedRequest.error }))
  socket.on('data', (chunk) => {
    if (socket.writableLength > 1024 * 1024) return socket.destroy()
    feed(chunk)
  })

  async function onLine(line) {
    if (socket.writableLength > 1024 * 1024) return socket.destroy()
    let message
    try {
      message = JSON.parse(line)
    } catch {
      error(null, -32700, 'Parse error')
      return
    }
    if (!binding) {
      if (typeof message?.worktree !== 'string' || message.worktree.length > 4096) return socket.destroy()
      if (message.profile !== undefined) {
        if (typeof message.profile !== 'string' || !isMcpRoleProfile(message.profile)) return socket.destroy()
        sessionProfile = parseMcpRoleProfile(message.profile)
      }
      binding = Promise.resolve().then(() => open(message.worktree)).then(
        (scope) => ({ scope }), (cause) => ({ error: cause.message }))
      return
    }
    const { id, method, params } = message ?? {}
    if (message?.jsonrpc !== '2.0' || typeof method !== 'string' ||
        (id !== undefined && typeof id !== 'string' && !Number.isSafeInteger(id))) {
      error(null, -32600, 'Invalid request')
      return
    }
    if (id === undefined) {
      if (method === 'notifications/cancelled') queue.get(params?.requestId)?.abort()
      return
    }
    if (method === 'initialize' && !protocol && typeof params?.protocolVersion === 'string') {
      protocol = protocols.has(params.protocolVersion) ? params.protocolVersion : '2025-06-18'
      clearTimeout(initial)
      reply(id, { result: { protocolVersion: protocol, capabilities: { tools: {} },
        serverInfo: { name: serverName, version: '1.0.0' },
        instructions: 'Read sap_task_context first. SAP writes require developer confirmation in SAP Worktree → Подтверждения.' } })
      return
    }
    if (method === 'ping') return reply(id, { result: {} })
    if (!protocol) return error(id, -32002, 'Server is not initialized')
    if (method === 'tools/list') {
      try {
        const session = await binding
        const activeProfile = await resolveSessionProfile(session?.scope)
        return reply(id, { result: { tools: listAgentTools({ profile: activeProfile }) } })
      } catch (cause) {
        return error(id, -32602, cause instanceof Error ? cause.message : 'Invalid MCP role profile')
      }
    }
    if (method !== 'tools/call') return error(id, -32601, 'Method not found')
    const entry = tools.get(params?.name)
    const args = params?.arguments === undefined ? {} : params.arguments
    if (!entry || !argumentsMatch(args, entry.inputSchema)) return error(id, -32602, 'Unknown tool or invalid arguments')
    if (queue.has(id) || queue.size >= 8) return error(id, -32000, 'Too many or duplicate active requests')
    const controller = new AbortController()
    queue.set(id, controller)
    const cancelled = AbortSignal.any([controller.signal, closed.signal])
    try {
      const setup = AbortSignal.any([cancelled, AbortSignal.timeout(10_000)])
      const session = await waitFor(() => binding, setup)
      if (session.error) throw new Error(session.error)
      const activeProfile = await waitFor(() => resolveSessionProfile(session.scope), setup)
      if (!isToolAllowedInProfile(entry.name, activeProfile)) {
        return error(id, -32602, `Tool ${entry.name} is not available in the ${activeProfile} MCP profile`)
      }
      const adapterTimeout = await waitFor(() => timeoutMs(session.scope), setup)
      const budget = Math.max(125_000, adapterTimeout * 4 + 15_000)
      const signal = AbortSignal.any([cancelled, AbortSignal.timeout(budget)])
      signal.throwIfAborted()
      const value = await invoke(session.scope, entry.name, args, signal)
      reply(id, { result: resultContent(value) })
    } catch (cause) {
      reply(id, { result: resultContent(cause instanceof Error ? cause.message : 'SAP Worktrees operation failed.', true) })
    } finally {
      queue.delete(id)
    }
  }
}

async function startAgentMcp(actions, directory, config, launcher, onFailure = () => {}) {
  const listen = process.platform === 'win32' ? startWindowsPipe : startUnixSocket
  return listen((socket) => serve(socket, actions, config.mcpServerName, config),
    process.platform === 'win32'
      ? { onFailure, pipeFlag: config.mcpWindowsPipeFlag, config }
      : { directory: directory ?? config.mcpDirectory ?? `/tmp/${config.mcpUnixDirPrefix}-${process.getuid()}`,
        launcher, onFailure })
}

// Keeps the background MCP listener in sync with the host setting. The caller
// owns the lifecycle and disposes it together with the rest of the core.
export function createAgentMcpLifecycle({ ports, config = DEFAULT_CORE_CONFIG, actions, launcher }) {
  let stopServer
  let stopped = false
  let retry
  let attempts = 0
  let startedAt = 0
  let refresh = Promise.resolve()
  const status = (value) => ports.ui.updateStatusBar
    ? ports.ui.updateStatusBar([{ id: 'agent-mcp', ...value }]).then(() => {}, () => {})
    : Promise.resolve()

  async function failed(cause) {
    if (stopped) return
    ports.events.log(`SAP Worktrees MCP: ${cause.message}`)
    await status({ visible: true, tone: 'warning', tooltip: 'Не удалось запустить SAP Worktrees MCP. Откройте настройки SAP и проверьте подключение.' })
    if (stopped || retry) return
    const delay = Math.min(30_000, 500 * 2 ** Math.min(attempts++, 6))
    retry = setTimeout(() => {
      retry = undefined
      update()
    }, delay)
    retry.unref()
  }

  function update() {
    refresh = refresh.then(async () => {
      if (stopped) return
      const enabled = await ports.settings.get('agentMcp') === true
      if (enabled && !stopServer && !retry) {
        stopServer = await startAgentMcp(actions, config.mcpDirectory, config, launcher, (cause) => {
          refresh = refresh.then(async () => {
            if (Date.now() - startedAt > 30_000) attempts = 0
            const stop = stopServer
            stopServer = undefined
            await stop?.()
            if (!stopped && await ports.settings.get('agentMcp') === true) await failed(cause)
          }).catch(failed)
        })
        startedAt = Date.now()
      }
      if (!enabled) {
        clearTimeout(retry)
        retry = undefined
        attempts = 0
        await stopServer?.()
        stopServer = undefined
      }
      if (!enabled || stopServer) {
        await status({ visible: true, tone: enabled ? 'success' : 'neutral',
          tooltip: enabled ? 'SAP Worktrees MCP готов к подключению' : 'MCP для агентов выключен. Откройте настройки SAP.' })
      }
    }).catch(failed)
  }

  return {
    start() {
      const subscription = ports.settings.onDidChange(({ key }) => { if (key === 'agentMcp') update() })
      update()
      return async () => {
        stopped = true
        clearTimeout(retry)
        subscription?.()
        await refresh
        await stopServer?.()
      }
    }
  }
}
