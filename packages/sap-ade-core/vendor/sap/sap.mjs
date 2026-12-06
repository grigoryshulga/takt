import { containsCredential, credentialRedactor, credentialTextGuard, diagnosticPhases, formatToolDiagnostics, redactTransportIdentifiers, safeTransportIdentifier, sapErrorCode, sapErrorMessage, syntaxCheckResult, toolDiagnostics } from './sap-diagnostics.mjs'
import { allowedCustomerNamespaces, isCustomerWriteName, methodName, verifyNamespaceSupport } from '../abap/abap-names.mjs'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { access, constants, open, stat } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { DEFAULT_CORE_CONFIG, bindHostConfig, hostConfig } from '../config.mjs'
import { credentialSnapshots } from './sap-credential-snapshots.mjs'
import { createSapPool } from './sap-pool.mjs'

// Authorization is fixed here. MCP tool annotations are advisory.
const readTools = new Set([
  'sap_get_transport', 'sap_object_status', 'sap_read_source', 'sap_connection_info', 'sap_list_transports',
  'sap_read_ddic', 'sap_read_message_class', 'sap_repository_children', 'sap_search_objects',
  'sap_list_object_history', 'sap_read_history_source', 'sap_read_class_part', 'sap_check_source',
  'sap_workbench_tasks', 'sap_preview_write', 'sap_search_classes', 'sap_bridge_status',
  'sap_preview_ddic', 'sap_preview_class_blocks', 'sap_read_package',
  'sap_run_unit_tests', 'sap_table_definition', 'sap_table_data', 'sap_where_used', 'sap_definition',
  'sap_source_search', 'sap_outline', 'sap_class_overview', 'sap_read_editor_buffer',
  'sap_read_function_group', 'sap_check_new_fm_request', 'sap_preview_structure_patch'
])
const mutationTools = new Set([
  'sap_write_source', 'sap_write_ddic', 'sap_write_class_blocks', 'sap_create_transport',
  'sap_create_package', 'sap_record_object', 'sap_activate', 'sap_revert_source',
  'sap_write_class_texts', 'sap_create_class_component', 'sap_create_interface_component',
  'sap_move_method_visibility', 'sap_write_class_part', 'sap_create_function_group',
  'sap_create_function_module', 'sap_delete_editor_buffer', 'sap_patch_structure',
  'sap_move_object_package', 'sap_install_bridge', 'sap_delete_class_component',
  'sap_delete_ddic', 'sap_delete_object'
])
// These reads return free text that may echo source, messages or table cells.
const freeTextReadTools = new Set([
  'sap_run_unit_tests', 'sap_table_definition', 'sap_table_data', 'sap_where_used', 'sap_definition',
  'sap_source_search', 'sap_outline', 'sap_class_overview', 'sap_read_editor_buffer',
  'sap_read_function_group', 'sap_check_new_fm_request', 'sap_preview_structure_patch'
])
const adapterName = process.platform === 'win32' ? 'sap-headless-mcp.exe' : 'sap-headless-mcp'

// A host that ships the adapter somewhere else binds its configuration once at
// startup (or calls this directly) so every session resolves the same binary.
export const bindSapAdapterConfig = (config) => bindHostConfig(config)

/**
 * Candidate locations for the shipped Go adapter, most specific first:
 * the host's explicit bin directory, the package-local `bin/`, then the
 * monorepo `bin/` that the Orca plugin ships.
 */
export function resolveBundledAdapterPaths(targetDir, binaryName, config = DEFAULT_CORE_CONFIG) {
  const paths = []
  if (config?.adapterBinDir) paths.push(join(config.adapterBinDir, targetDir, binaryName))
  paths.push(fileURLToPath(new URL(`../../bin/${targetDir}/${binaryName}`, import.meta.url)))
  paths.push(fileURLToPath(new URL(`../../../../bin/${targetDir}/${binaryName}`, import.meta.url)))
  return paths
}

export function isSapMutation(name) {
  if (mutationTools.has(name)) return true
  if (readTools.has(name)) return false
  throw new Error('Эта операция SAP недоступна из панели.')
}

function redactReadText(value, redact) {
  if (typeof value === 'string') return redact(value)
  if (Array.isArray(value)) return value.map((item) => redactReadText(item, redact))
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactReadText(item, redact)]))
  }
  return value
}

export async function profileCredentials(profile) {
  const fileMode = profile?.credentialSource === 'file' || !profile?.credentials ||
    Boolean(profile?.userFile || profile?.passwordFile)
  if (!fileMode) return profile?.credentials
  const [user, password] = await Promise.all([readCredentialFile(profile.userFile), readCredentialFile(profile.passwordFile)])
  return { user, password }
}

async function adapterCommand(legacyExecutable, config = hostConfig()) {
  if (legacyExecutable && legacyExecutable !== 'sap-headless-mcp') return legacyExecutable
  const candidates = resolveBundledAdapterPaths(`${process.platform}-${process.arch}`, adapterName, config)
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      return candidate
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Не удалось открыть комплектный адаптер SAP. Проверьте установку плагина.')
    }
  }
  return 'sap-headless-mcp'
}

export function gatewayUrl(value, legacy = false) {
  if (typeof value !== 'string' || !URL.canParse(value)) throw new Error('Укажите URL шлюза sap-mcp.')
  const url = new URL(value)
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.search || url.hash || (!legacy && /[?#]/.test(value))) {
    throw new Error('Укажите HTTPS URL sap-mcp без учётных данных, параметров и фрагмента.')
  }
  return url.href.replace(legacy ? /\/$/ : /\/+$/, '')
}

export function parseProfiles(text) {
  let entries
  try {
    entries = JSON.parse(text || '[]')
  } catch {
    throw new Error('Проверьте JSON в настройке «Профили SAP».')
  }
  if (!Array.isArray(entries)) throw new Error('Профили SAP должны быть JSON-массивом.')
  const profiles = new Map()
  for (const entry of entries) {
    const { id, label, system, client, baseUrl, userFile, passwordFile } = entry ?? {}
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || profiles.has(id) ||
        typeof label !== 'string' || !label.trim() ||
        typeof system !== 'string' || !/^[\w-]+$/.test(system) ||
        typeof client !== 'string' || !/^\d{3}$/.test(client) ||
        typeof baseUrl !== 'string' || !URL.canParse(baseUrl) ||
        typeof userFile !== 'string' || !isAbsolute(userFile) ||
        typeof passwordFile !== 'string' || !isAbsolute(passwordFile)) {
      throw new Error('Каждому профилю нужны уникальный id, label, system, клиент из трёх цифр, URL и абсолютные пути к файлам учётных данных.')
    }
    profiles.set(id, { id, label, system, client, baseUrl: gatewayUrl(baseUrl, true), userFile, passwordFile })
  }
  return profiles
}

export function describeProfile({ id, label, system, client }) {
  return { id, label, system, client }
}

export function validateProfileTarget({ id, label, system, client, baseUrl }) {
  if (!label || !/^[\w-]+$/.test(system) || !/^\d{3}$/.test(client)) {
    throw new Error('Укажите название профиля, ID системы и клиент из трёх цифр.')
  }
  return { id, label, system, client, baseUrl: gatewayUrl(baseUrl) }
}

const catalogTtlMs = 60_000
const catalogMaxEntries = 32
const catalogCache = new Map()
const catalogGen = new Map()
const inFlightCatalog = new Map()
const toolCatalogMaxEntries = 8
const toolCatalogCache = new Map()
const inFlightToolsList = new Map()
const defaultCatalogNow = () => performance.now()
const sapPool = createSapPool()

async function toolCatalogKey(command) {
  try {
    const info = await stat(command)
    return `${command}|${info.mtimeMs}|${info.size}|${info.ino}`
  } catch {
    return null
  }
}

async function cachedToolsList(command, fetchTools) {
  const key = await toolCatalogKey(command)
  if (!key) return structuredClone(await fetchTools())
  const hit = toolCatalogCache.get(key)
  if (hit) {
    toolCatalogCache.delete(key)
    toolCatalogCache.set(key, hit)
    return structuredClone(hit)
  }
  const loadAndCache = async () => {
    const snapshot = structuredClone(await fetchTools())
    toolCatalogCache.delete(key)
    toolCatalogCache.set(key, snapshot)
    while (toolCatalogCache.size > toolCatalogMaxEntries) {
      toolCatalogCache.delete(toolCatalogCache.keys().next().value)
    }
    return snapshot
  }
  let promise = inFlightToolsList.get(key)
  const initiator = !promise
  if (initiator) {
    promise = Promise.resolve().then(loadAndCache).finally(() => {
      if (inFlightToolsList.get(key) === promise) inFlightToolsList.delete(key)
    })
    inFlightToolsList.set(key, promise)
  }
  try {
    return structuredClone(await promise)
  } catch (error) {
    if (initiator) throw error
    const hitAfter = toolCatalogCache.get(key)
    if (hitAfter) {
      toolCatalogCache.delete(key)
      toolCatalogCache.set(key, hitAfter)
      return structuredClone(hitAfter)
    }
    return structuredClone(await loadAndCache())
  }
}

const catalogKey = (baseUrl) => baseUrl.replace(/\/+$/, '')

function validateCatalog(catalog) {
  if (!Array.isArray(catalog)) throw new Error('Не удалось получить каталог систем sap-mcp. Проверьте URL и доступ к серверу.')
  const systems = new Map()
  for (const row of catalog) {
    if (typeof row?.id !== 'string' || !/^[\w-]+$/.test(row.id) ||
        typeof row.client !== 'string' || !/^\d{3}$/.test(row.client)) {
      throw new Error('Каталог sap-mcp вернул систему без корректного ID или клиента.')
    }
    const key = row.id.toLowerCase()
    if (systems.has(key)) throw new Error('Каталог sap-mcp вернул неоднозначный системный ID.')
    systems.set(key, { id: row.id, client: row.client, label: typeof row.label === 'string' && row.label.trim() ? row.label : row.id })
  }
  return [...systems.values()]
}

async function loadCatalog(key, generation, shared, now) {
  const deadline = AbortSignal.timeout(5_000)
  const signal = AbortSignal.any([shared.controller.signal, deadline])
  const catalog = await fetch(`${key}/system/systems`, { redirect: 'error', signal })
    .then((response) => response.ok ? response.json() : null).catch(() => null)
  const systems = validateCatalog(catalog)
  // A slow fetch from before an explicit refresh must never overwrite the newer result.
  if ((catalogGen.get(key) ?? 0) === generation) {
    catalogCache.delete(key)
    catalogCache.set(key, { systems, expiresAt: now() + catalogTtlMs })
    while (catalogCache.size > catalogMaxEntries) catalogCache.delete(catalogCache.keys().next().value)
  }
  return systems
}

async function catalogLookup(baseUrl, signal, { refresh = false, now = defaultCatalogNow } = {}) {
  const key = catalogKey(baseUrl)
  signal?.throwIfAborted()
  if (!refresh) {
    const hit = catalogCache.get(key)
    if (hit && now() < hit.expiresAt) {
      catalogCache.delete(key)
      catalogCache.set(key, hit)
      return { systems: hit.systems.map((row) => ({ ...row })), cached: true }
    }
  }
  const generation = refresh ? (catalogGen.get(key) ?? 0) + 1 : (catalogGen.get(key) ?? 0)
  if (refresh) {
    catalogGen.set(key, generation)
    // A failed refresh must leave no stale entry behind for the 60 s window.
    catalogCache.delete(key)
  }
  const existing = refresh ? null : inFlightCatalog.get(key)
  const shared = existing ?? { controller: new AbortController(), waiters: new Set(), settled: false }
  if (!existing) {
    shared.promise = loadCatalog(key, generation, shared, now)
    inFlightCatalog.set(key, shared)
    void shared.promise.finally(() => {
      shared.settled = true
      if (inFlightCatalog.get(key) === shared) inFlightCatalog.delete(key)
    }).catch(() => {})
  }
  const waiter = {}
  shared.waiters.add(waiter)
  let abortListener
  const aborted = new Promise((_, reject) => {
    if (!signal) return
    abortListener = () => reject(signal.reason ?? new Error('Запрос SAP отменён или истекло время ожидания.'))
    if (signal.aborted) abortListener()
    else signal.addEventListener('abort', abortListener, { once: true })
  })
  void aborted.catch(() => {})
  try {
    const systems = await Promise.race([shared.promise, aborted])
    return { systems: systems.map((row) => ({ ...row })), cached: false }
  } finally {
    if (abortListener) signal?.removeEventListener('abort', abortListener)
    shared.waiters.delete(waiter)
    // Only cancel the shared HTTP request when nobody is waiting for it anymore, and
    // immediately unregister it so the next caller starts a fresh fetch.
    if (!shared.settled && shared.waiters.size === 0) {
      shared.controller.abort()
      if (inFlightCatalog.get(key) === shared) inFlightCatalog.delete(key)
    }
  }
}

export async function sapCatalog(baseUrl, signal, { refresh = false, now = defaultCatalogNow } = {}) {
  return (await catalogLookup(baseUrl, signal, { refresh, now })).systems
}

export function clearSapCatalogCache(baseUrl) {
  if (baseUrl === undefined) {
    for (const shared of inFlightCatalog.values()) shared.controller.abort()
    catalogCache.clear()
    catalogGen.clear()
    inFlightCatalog.clear()
    toolCatalogCache.clear()
    inFlightToolsList.clear()
    return
  }
  const key = catalogKey(baseUrl)
  catalogCache.delete(key)
  catalogGen.set(key, (catalogGen.get(key) ?? 0) + 1)
  const shared = inFlightCatalog.get(key)
  if (shared) {
    shared.controller.abort()
    inFlightCatalog.delete(key)
  }
}

export function disposeSapPool() {
  return sapPool.dispose()
}

function normalizePoolRoute(route) {
  if (!route || typeof route.baseUrl !== 'string') return route
  try {
    return { ...route, baseUrl: gatewayUrl(route.baseUrl) }
  } catch {
    return { ...route, baseUrl: route.baseUrl.replace(/\/+$/, '') }
  }
}

export function invalidateSapPoolForRoute(route) {
  return sapPool.evictRoute(normalizePoolRoute(route))
}

export function hasWarmSapPoolEntry(route) {
  return sapPool.hasWarmEntry(normalizePoolRoute(route))
}

export function readSap(executable, profile, name, args, signal, timeoutMs = 15_000) {
  const budget = name === 'sap_get_transport' && args?.withPackages ? Math.max(115_000, timeoutMs * 2 + 5_000) :
    name === 'sap_repository_children' ? timeoutMs * 2 + 5_000 : undefined
  return withSap(executable, profile, signal, timeoutMs, (call) => call(name, args), null, budget)
}

export function testSap(executable, profile, signal, timeoutMs = 15_000) {
  return withSapSession(executable, profile, signal, timeoutMs, async (operations) => {
    const transports = await operations.call('sap_list_transports', { status: 'D' })
    if (!Array.isArray(transports) || transports.some((row) => typeof row?.trkorr !== 'string')) {
      throw new Error('Адаптер SAP вернул список транспортов в неизвестном формате.')
    }
  }, { writeTool: null, budget: Math.max(125_000, timeoutMs * 4 + 5_000), legacy: true,
    bypassPool: true, freshCatalog: true })
}

export class TransportCreationUncertain extends Error {
  constructor(number) {
    super(number
      ? `SAP вернул номер ${number}, но не подтвердил создание. Проверьте запрос в SAP перед повтором.`
      : 'Результат создания не подтверждён. Проверьте список запросов SAP перед повтором.')
    this.number = number
  }
}

export async function createSapTransport(executable, profile, args, signal, timeoutMs, beforeSend) {
  let sent = false
  try {
    const result = await withSap(executable, profile, signal, timeoutMs, async (call, stop) => {
      await beforeSend(stop)
      stop.throwIfAborted()
      sent = true
      return call('sap_create_transport', args)
    }, 'sap_create_transport')
    const header = result?.header
    if (!validTransport(header?.trkorr) || header.status !== 'D' || header.strkorr) {
      throw new TransportCreationUncertain(validTransport(header?.trkorr) ? header.trkorr : undefined)
    }
    return header.trkorr
  } catch (error) {
    if (!sent || error instanceof TransportCreationUncertain || error?.transportRejectedBeforeWrite) throw error
    throw new TransportCreationUncertain()
  }
}

function validTransport(number) {
  return typeof number === 'string' && /^[A-Z0-9]{1,20}$/.test(number)
}

export function sapPrincipalDigest(user) {
  return typeof user === 'string' && /^[A-Z0-9_.@/-]{1,40}$/i.test(user) ?
    createHash('sha256').update(user.toUpperCase()).digest('hex') : undefined
}

export function withSapOperations({ executable, profile, timeoutMs = 15_000 }, signal, action, writeTool = null, { bindPrincipal = false } = {}) {
  // Composite Go operations may make several REST calls within one session.
  const budget = Math.max(115_000, timeoutMs * (writeTool ? 4 : 3) + 5_000)
  return withSapSession(executable, profile, signal, timeoutMs, action, { writeTool, budget, bindPrincipal })
}

function withSap(executable, profile, signal, timeoutMs, action, writeTool = null, budget) {
  return withSapSession(executable, profile, signal, timeoutMs,
    (operations) => action(operations.call, operations.signal, operations.list), { writeTool, budget, legacy: true })
}

async function readCredentialFileWithStat(path) {
  if (typeof path !== 'string') return undefined
  let handle
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0))
    const stat = await handle.stat({ bigint: true })
    if (!stat.isFile() || stat.size < 1n || stat.size > 4098n) return undefined
    const buffer = Buffer.alloc(Number(stat.size) + 1)
    const { bytesRead } = await handle.read(buffer)
    if (bytesRead !== Number(stat.size)) return undefined
    const value = buffer.subarray(0, bytesRead).toString('utf8').replace(/\r?\n$/, '')
    if (!value || /[\r\n\0\uFFFD]/.test(value)) return undefined
    return {
      value,
      stat: { dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs, ctimeNs: stat.ctimeNs }
    }
  } catch {
    return undefined
  } finally {
    await handle?.close().catch(() => {})
  }
}

async function readCredentialFile(path) {
  return (await readCredentialFileWithStat(path))?.value
}

// Start one short-lived stdio session on the worker host. Its stdout is MCP JSON-RPC.
async function withSapSession(executable, profile, signal, timeoutMs, action, {
  writeTool = null, budget = timeoutMs * (writeTool ? 2 : 1) + 5_000, legacy = false, bindPrincipal = false,
  bypassPool = false, freshCatalog = false
}) {
  if (writeTool !== null && !isSapMutation(writeTool)) throw new Error('Для разрешения записи выберите операцию изменения SAP.')
  const stop = AbortSignal.any([AbortSignal.timeout(budget), ...(signal ? [signal] : [])])
  stop.throwIfAborted()
  // Older saved profiles stripped one trailing slash. Derive only the adapter route here,
  // so the catalog and authenticated calls agree without changing worktree identity.
  const baseUrl = gatewayUrl(profile.baseUrl)
  const wantsCatalog = writeTool !== null || freshCatalog
  const fileMode = profile.credentialSource === 'file' || !profile.credentials || Boolean(profile.userFile || profile.passwordFile)
  const poolEligible = writeTool === null && !bindPrincipal && !bypassPool
  const [catalogLookupResult, command, credPair] = await Promise.all([
    wantsCatalog ? catalogLookup(baseUrl, stop, { refresh: true }) : catalogLookup(baseUrl, stop, { refresh: false }),
    adapterCommand(executable, hostConfig()),
    fileMode ? Promise.all([readCredentialFileWithStat(profile.userFile), readCredentialFileWithStat(profile.passwordFile)]) : null
  ])
  let catalog = catalogLookupResult.systems
  // A newly added SAP system must work before the 60 s cache expires.
  if (!wantsCatalog && catalogLookupResult.cached && !catalog.some((row) => row.id === profile.system && row.client === profile.client)) {
    catalog = await sapCatalog(baseUrl, stop, { refresh: true })
  }
  if (!catalog.some((row) => row.id === profile.system && row.client === profile.client)) {
    throw new Error('В каталоге sap-mcp нет указанной системы с этим клиентом. Проверьте профиль.')
  }
  let login = profile.credentials
  if (fileMode) {
    const [user, password] = credPair
    if (!user || !password) {
      // A failing test or write probe must never interrupt an unrelated pooled read.
      if (poolEligible) {
        await sapPool.evictBySlotKey(sapPool.slotKeyForTarget({
          profileId: profile.id, command, baseUrl, system: profile.system, client: profile.client, fileMode: true,
          userFile: profile.userFile, passwordFile: profile.passwordFile
        }))
      }
      throw new Error('Не удалось прочитать реквизиты адаптера SAP. Проверьте файлы логина и пароля.')
    }
    login = { user: user.value, password: password.value }
  }
  if (!login.user || !login.password) throw new Error('Не удалось прочитать реквизиты адаптера SAP. Проверьте файлы логина и пароля.')
  const principal = sapPrincipalDigest(login.user)
  if (bindPrincipal && !principal) throw Object.assign(new Error(sapErrorMessage('SAP_PRINCIPAL_MISMATCH')), { sapCode: 'SAP_PRINCIPAL_MISMATCH' })
  const allowedNamespaces = allowedCustomerNamespaces(profile)
  stop.throwIfAborted()
  if (poolEligible) {
    const decode = (name, reply) => decodeSapReply(name, reply, { mutation: false, legacy, login })
    return sapPool.run({
      profileId: profile.id, command, baseUrl, system: profile.system, client: profile.client, timeoutMs,
      allowedNamespaces, fileMode,
      userFile: fileMode ? profile.userFile : '', passwordFile: fileMode ? profile.passwordFile : '',
      login,
      classify: (name) => isSapMutation(name),
      decode,
      isAuthError: (error) => error?.status === 401 || error?.sapCode === 'HTTP_401' ||
        /отклонил учётные данные \(401\)/.test(String(error?.message))
    }, stop, ({ list, call, signal: sessionSignal }) => action({
      list: () => cachedToolsList(command, list), call, signal: sessionSignal, principal,
      redact: (result) => redactTransportIdentifiers(result, login),
      redactText: credentialRedactor(login),
      hasCredentialText: credentialTextGuard(login)
    }))
  }
  const env = { ...process.env }
  const replaced = new Set(['SAP_USER', 'SAP_PASSWORD', 'SAP_USER_FILE', 'SAP_PASSWORD_FILE', 'SAP_ALLOWED_NAMESPACES'])
  for (const key of Object.keys(env)) if (replaced.has(key.toUpperCase())) delete env[key]
  Object.assign(env, { SAP_BASE_URL: baseUrl, SAP_SYSTEM: profile.system,
    SAP_ALLOWED_NAMESPACES: allowedNamespaces.join(','),
    SAP_WRITE_ENABLED: String(writeTool !== null), SAP_TIMEOUT_MS: String(timeoutMs) })
  stop.throwIfAborted()
  if (!fileMode) {
    Object.assign(env, { SAP_USER: login.user, SAP_PASSWORD: login.password })
    return runSapSession(command, env, stop, action, { writeTool, legacy, login, principal })
  }
  return credentialSnapshots.withSnapshot(login, (files) =>
    runSapSession(command, { ...env, ...files }, stop, action, { writeTool, legacy, login, principal }))
}

async function runSapSession(command, env, stop, action, { writeTool, legacy, login, principal }) {
  stop.throwIfAborted()
  const child = spawn(command, [], {
    shell: false,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env
  })
  // Drain stderr. It may contain credentials, paths or source, so expose only exit metadata.
  child.stderr.resume()
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  let fail = () => {}
  const closed = new Promise((_, reject) => { fail = reject })
  // Listen immediately, including startup failures before the first response.
  void closed.catch(() => {})
  child.once('error', () => fail(new Error('Не удалось запустить адаптер SAP. Проверьте установку плагина.')))
  child.stdin.on('error', (error) => {
    if (error.code !== 'EPIPE') fail(new Error('Адаптер SAP не принимает запрос. Проверьте подключение в настройках SAP.'))
  })
  child.once('close', (code) => {
    const details = Number.isInteger(code) ? { adapterExit: { code } } : {}
    fail(Object.assign(new Error(sapErrorMessage('ADAPTER_EXIT')), { sapCode: 'ADAPTER_EXIT', details }))
  })
  const abort = () => { fail(new Error('Запрос SAP отменён или истекло время ожидания.')) }
  stop.addEventListener('abort', abort, { once: true })
  if (stop.aborted) abort()
  const incoming = lines[Symbol.asyncIterator]()
  const encode = (message) => `${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`
  async function receive(id) {
    while (true) {
      const next = await Promise.race([incoming.next(), closed])
      if (next.done) return closed
      let reply
      try {
        reply = JSON.parse(next.value)
      } catch {
        throw new Error('Адаптер SAP вернул некорректный ответ MCP.')
      }
      if (!reply || reply.jsonrpc !== '2.0') throw new Error('Адаптер SAP вернул некорректный ответ MCP.')
      if (reply.id !== id) continue
      if (reply.error) throw new Error('Адаптер SAP вернул ошибку протокола MCP.')
      return reply.result
    }
  }
  let rpcId = 0
  let pending = Promise.resolve()
  let active = true
  function request(method, params, decode = (result) => result, trackMutation = false) {
    // One reader consumes stdout. Queue calls so a parallel caller cannot consume another reply.
    const result = pending.then(async () => {
      stop.throwIfAborted()
      if (!active) throw new Error('Сеанс адаптера SAP завершён.')
      const id = ++rpcId
      let message
      try {
        message = encode({ id, method, params })
      } catch {
        throw new Error('Не удалось подготовить аргументы операции SAP.')
      }
      stop.throwIfAborted()
      try {
        child.stdin.write(message)
        return decode(await receive(id))
      } catch (error) {
        if (trackMutation) error.mutationMayHaveOccurred ??= true
        throw error
      }
    })
    pending = result.catch(() => {})
    return result
  }
  async function call(name, args = {}) {
    const mutation = isSapMutation(name)
    if (mutation && name !== writeTool) throw new Error('Эта операция SAP недоступна из панели.')
    return request('tools/call', { name, arguments: args },
      (reply) => decodeSapReply(name, reply, { mutation, legacy, login }), mutation && !legacy)
  }
  function list() {
    return cachedToolsList(command, () => request('tools/list', {}, (result) => {
      if (!Array.isArray(result?.tools)) throw new Error('Адаптер SAP вернул список операций в неизвестном формате.')
      return result.tools
    }))
  }
  try {
    await request('initialize', { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'sap-worktrees', version: '0.1.0' } })
    child.stdin.write(encode({ method: 'notifications/initialized' }))
    const info = await call('sap_connection_info', {})
    if (info?.baseUrl !== env.SAP_BASE_URL || info.system !== env.SAP_SYSTEM || info.writeEnabled !== (writeTool !== null)) {
      throw new Error('Адаптер SAP не подтвердил выбранный шлюз, систему и режим операции.')
    }
    return await action({ list, call, signal: stop, principal, redact: (result) => redactTransportIdentifiers(result, login),
      redactText: credentialRedactor(login), hasCredentialText: credentialTextGuard(login) })
  } finally {
    active = false
    stop.removeEventListener('abort', abort)
    lines.close()
    child.kill()
  }
}

function decodeSapReply(name, reply, { mutation, legacy, login }) {
  const output = reply?.content?.find((item) => item.type === 'text')?.text
  let data
  try {
    data = JSON.parse(output)
  } catch {
    throw new Error('Адаптер SAP вернул результат в неизвестном формате.')
  }
  if (reply.isError) throw sapToolError(name, data, mutation, legacy, login)
  if (name === 'sap_check_source') return syntaxCheckResult(data, login)
  const redacted = redactTransportIdentifiers(data, login)
  return freeTextReadTools.has(name) ? redactReadText(redacted, credentialRedactor(login)) : redacted
}

function sapToolError(name, data, mutation, legacy, login) {
  const diagnostics = name === 'sap_check_source' && !data?.syntax && !data?.check && Array.isArray(data?.errors) ?
    { ...data, syntax: data } : data
  const details = toolDiagnostics(diagnostics, login)
  const errorWithDetails = (message) => Object.assign(new Error(formatToolDiagnostics(message, details)),
    Object.keys(details).length ? { details } : {})
  const code = containsCredential(data?.code, login, false) ? 'ERROR' : sapErrorCode(data?.code) ?? 'ERROR'
  if (legacy && name === 'sap_write_source') {
    const phases = ['write', 'readback', 'repository_check', 'transport_readback']
    const phase = phases.includes(data?.phase) ? data.phase : null
    const responded = phase !== null && ['METHOD_WRITTEN', 'WRITTEN_ACTIVE', 'CLASS_SOURCE_WRITTEN', 'INTERFACE_SOURCE_WRITTEN', 'UPDATED_INACTIVE'].includes(data?.write?.status)
    const rejected = !phase && data?.mutationMayHaveOccurred !== true &&
      /^(?:HTTP_(?:401|403|404|409|423)|INVALID_(?:ARGUMENTS|TARGET|ETAG|SOURCE)|STALE_SOURCE|WRITES_DISABLED|OBJECT_LOCKED|UNKNOWN_CTS_STATUS|TRANSPORT_(?:CONFLICT|REQUIRED|NOT_MODIFIABLE))$/.test(code)
    return Object.assign(errorWithDetails(sapErrorMessage(code)), {
      sapCode: code, phase, mutationMayHaveOccurred: !rejected, responded
    })
  }
  const status = Number.isInteger(data?.status) && data.status >= 100 && data.status <= 599 ? data.status : undefined
  const denied = [401, 403].find((value) => code === `HTTP_${value}` || (code === 'INVALID_RESPONSE' && status === value))
  if (legacy && name === 'sap_create_transport') {
    const beforeWrite = ['WRITES_DISABLED', 'INVALID_ARGUMENTS'].includes(code) ||
      (data?.phase === 'create_transport' && denied !== undefined)
    if (beforeWrite) {
      const message = denied === 401 ? 'SAP отклонил учётные данные (401).' :
        denied === 403 ? 'SAP запретил создание транспорта (403). Проверьте права и разрешение записи для системы.' :
          'Адаптер SAP отклонил создание транспорта. Проверьте параметры и настройки адаптера.'
      return Object.assign(errorWithDetails(message), { transportRejectedBeforeWrite: true })
    }
    const error = new TransportCreationUncertain(safeTransportIdentifier(data?.header?.trkorr, login))
    const diagnosticError = errorWithDetails(error.message)
    error.message = diagnosticError.message
    return Object.assign(error, { details: diagnosticError.details })
  }
  const message = denied === 401 ? 'SAP отклонил учётные данные (401).' :
    denied === 403 ? 'SAP отклонил доступ к операции (403). Проверьте полномочия пользователя.' :
      code === 'HTTP_404' ? 'Транспорт или исходник не найден в целевой системе.' :
        sapErrorMessage(code)
  const error = errorWithDetails(message)
  if (legacy) return denied ? error : Object.assign(error, { sapCode: code })

  // Forward typed diagnostics only. Diagnostic text was filtered before reaching the caller.
  error.sapCode = code
  if (name === 'sap_create_transport') error.number = safeTransportIdentifier(data?.header?.trkorr, login)
  if (status !== undefined) error.status = status
  if (diagnosticPhases.has(data?.phase)) error.phase = data.phase
  // Structured absence proof is authoritative only when the Go core verified
  // the full SAP ProblemDetail contract and forwarded its own flag.
  if (data?.sapObjectAbsent === true && code === 'HTTP_404' && status === 404) error.objectAbsent = true
  if (typeof data?.mutationMayHaveOccurred === 'boolean') error.mutationMayHaveOccurred = data.mutationMayHaveOccurred
  else if (mutation) error.mutationMayHaveOccurred = error.phase !== undefined || ['ERROR', 'INTERNAL_ERROR'].includes(code)
  return error
}

export function readMethodSap({ executable, profile, timeoutMs = 15_000 }, signal, action) {
  return withSap(executable, profile, signal, timeoutMs, action, null, Math.max(110_000, timeoutMs * 4 + 5_000))
}

export function writeSapMethod({ executable, profile, timeoutMs = 15_000 }, args, signal, beforeSend) {
  if (args?.type !== 'CLASS' || !isCustomerWriteName(args.name, profile) || args.name.length > 30 ||
      !methodName.test(args.method) || args.method.length > 61 || !/^"[A-Fa-f0-9]{64}"$/.test(args.expectedEtag) ||
      !validTransport(args.transport)) throw new Error('Выберите существующий метод класса заказчика с точным ETag и запросом Workbench.')
  return withSap(executable, profile, signal, timeoutMs, async (call, stop, list) => {
    await verifyNamespaceSupport(args.name, list)
    await beforeSend(stop, call)
    return call('sap_write_source', args)
  }, 'sap_write_source', Math.max(65_000, timeoutMs * 4 + 5_000))
}

export function writeSapSourceFile({ executable, profile, timeoutMs = 15_000 }, args, signal, beforeSend) {
  if (!['REPORT', 'INCLUDE', 'INTERFACE', 'CLASS', 'FUNCTION'].includes(args?.type) || !isCustomerWriteName(args.name, profile) || args.name.length > 40 || args.method || args.section ||
      !/^"[A-Fa-f0-9]{64}"$/.test(args.expectedEtag) || !validTransport(args.transport)) {
    throw new Error('Выберите существующий объект с точным ETag и запросом Workbench.')
  }
  return withSap(executable, profile, signal, timeoutMs, async (call, stop, list) => {
    await verifyNamespaceSupport(args.name, list)
    await beforeSend(stop, call)
    return call('sap_write_source', args)
  }, 'sap_write_source', Math.max(100_000, timeoutMs * 5 + 5_000))
}
