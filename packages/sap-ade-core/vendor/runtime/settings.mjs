import { randomUUID } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { normalizeCustomerNamespaces } from '../abap/abap-names.mjs'
import { runGit } from '../git/git-command.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import {
  clearSapCatalogCache, disposeSapPool, gatewayUrl, invalidateSapPoolForRoute, parseProfiles, sapCatalog,
  testSap, validateProfileTarget
} from '../sap/sap.mjs'
import { isLocal, sameRoute } from '../sap/sap-route.mjs'

const registryKey = 'sap-settings'
const emptyRegistry = { schemaVersion: 1, revision: 0, profiles: null, defaultGit: null }
const defaultTimeoutSeconds = 15

function profileDraft(input, prior) {
  const id = prior?.id ?? randomUUID()
  const draft = Object.fromEntries(['label', 'system', 'client', 'baseUrl']
    .map((key) => [key, typeof input?.[key] === 'string' ? input[key].trim() : '']))
  const target = validateProfileTarget({ ...draft, id })
  const namespaces = input?.allowedNamespaces ?? prior?.allowedNamespaces
  const parsed = namespaces === undefined ? target : { ...target, allowedNamespaces: normalizeCustomerNamespaces(namespaces) }
  // Preserve the exact stored route of legacy bindings.
  if (prior && draft.baseUrl === prior.baseUrl) parsed.baseUrl = prior.baseUrl
  if (prior && !sameRoute(parsed, prior)) throw new Error('Шлюз, система и клиент закреплены за профилем. Для другой цели создайте профиль.')
  if (input?.credentials != null) return { target: parsed, credentials: credentialPair(input.credentials) }
  if (prior?.credentialKey && input?.userFile == null && input?.passwordFile == null) {
    return { target: { ...parsed, credentialKey: prior.credentialKey } }
  }
  const userFile = input?.userFile ?? prior?.userFile
  const passwordFile = input?.passwordFile ?? prior?.passwordFile
  if (typeof userFile !== 'string' || !isAbsolute(userFile) ||
      typeof passwordFile !== 'string' || !isAbsolute(passwordFile)) {
    throw new Error('Укажите абсолютные пути к файлам логина и пароля SAP.')
  }
  return { target: { ...parsed, userFile, passwordFile } }
}

function credentialPair(value) {
  const user = typeof value?.user === 'string' ? value.user.trim() : ''
  const password = typeof value?.password === 'string' ? value.password : ''
  if (!user || user.length > 256 || /[:\r\n\x00]/.test(user) ||
      !password || password.length > 4096 || /[\r\n\x00]/.test(password)) {
    throw new Error('Проверьте логин и пароль SAP. Оба значения должны занимать одну строку.')
  }
  return { user, password }
}

function describeProject({ id, name, path }) {
  return { id, name: name ?? id, path: path ?? '' }
}

async function projectBranches(project, signal) {
  if (!project?.path) throw new Error('Выберите доступный локальный Git-проект в Projects.')
  try {
    const options = {
      cwd: project.path, signal, timeout: 5_000, maxBuffer: 2 * 1024 * 1024
    }
    const { stdout: prefix } = await runGit(['rev-parse', '--show-prefix'], options)
    if (prefix.trim()) throw new Error('Expected the Git project root')
    const { stdout } = await runGit(['for-each-ref', '--format=%(HEAD)%09%(refname:lstrip=2)', 'refs/heads/'], options)
    const entries = stdout.split(/\r?\n/).filter(Boolean).map((line) => line.split('\t'))
    return {
      branches: entries.map(([, name]) => name),
      currentBranch: entries.find(([marker]) => marker === '*')?.[1] ?? null
    }
  } catch {
    signal?.throwIfAborted()
    throw new Error('Не удалось прочитать локальные ветки Git-проекта.')
  }
}

function timeoutMs({ registry }) {
  return (registry.timeoutSeconds ?? defaultTimeoutSeconds) * 1_000
}

export function createSettings({ ports, config = DEFAULT_CORE_CONFIG, handle, bindingKey }) {
  let settingsQueue = Promise.resolve()
  function serial(action) {
    const result = settingsQueue.then(action)
    settingsQueue = result.catch(() => {})
    return result
  }

  async function protection() {
    const result = await ports.secrets.protectionStatus().catch(() => null)
    return result?.protected === true
  }

  async function credentialsFor(profile, { silent = false } = {}) {
    if (!profile) return null
    if (!profile.credentialKey) return profile
    if (!await protection()) {
      if (silent) return null
      throw new Error(`Защищённое хранилище ${config.hostName} недоступно. Разблокируйте системное хранилище паролей.`)
    }
    const reply = await ports.secrets.get(profile.credentialKey).catch(() => null)
    try {
      return { ...profile, credentials: credentialPair(JSON.parse(reply)) }
    } catch {
      if (silent) return null
      throw new Error('Не удалось прочитать сохранённые реквизиты. Введите логин и пароль заново в настройках SAP.')
    }
  }

  async function readRegistry() {
    const stored = await ports.storage.get(registryKey)
    if (stored && stored.schemaVersion !== 1) throw new Error('Версия сохранённых настроек SAP требует обновления плагина.')
    return stored ?? emptyRegistry
  }

  async function drainSecretCleanup() {
    const registry = await readRegistry()
    let pending = registry.secretCleanup ?? []
    for (const key of pending) {
      if (registry.profiles?.some((profile) => profile.credentialKey === key)) continue
      const result = await ports.secrets.delete(key).catch(() => null)
      if (result?.ok !== true) {
        ports.events.log('Удаление сохранённых реквизитов SAP будет повторено.')
        continue
      }
      pending = pending.filter((entry) => entry !== key)
      await ports.storage.set(registryKey, { ...registry, secretCleanup: pending })
    }
  }

  const retrySecretCleanup = () => drainSecretCleanup().catch(() => {
    ports.events.log('Не удалось обработать очередь удаления реквизитов SAP.')
  })
  void serial(retrySecretCleanup)

  async function stageSecret(configuration, key, credentials) {
    const registry = configuration.registry
    const staged = { ...registry, secretCleanup: [...(registry.secretCleanup ?? []), key] }
    // Record the key before writing it. A crash or failed profile save leaves it queued.
    await ports.storage.set(registryKey, staged)
    configuration.registry = staged
    const result = await ports.secrets.set(key, JSON.stringify(credentials)).catch(() => null)
    if (result?.ok !== true) throw new Error(`Не удалось сохранить логин и пароль в защищённом хранилище ${config.hostName}.`)
  }

  async function load() {
    const [settings, stored] = await Promise.all([ports.settings.getAll(), readRegistry()])
    const registry = { ...stored, profiles: stored.profiles?.map(({ archived, ...profile }) => profile) ?? null }
    let legacy = []
    let legacyError = null
    try {
      legacy = [...parseProfiles(settings.profiles).values()]
        .map((entry) => ({ ...entry, verification: 'legacy', git: null }))
    } catch (error) {
      legacyError = error.message
    }
    const profiles = new Map((registry.profiles ?? legacy).map((entry) => [entry.id, entry]))
    return {
      registry, profiles, legacy, legacyError, agentMcp: settings.agentMcp === true,
      executable: String(settings.executable ?? '').trim() || 'sap-headless-mcp'
    }
  }

  async function projects() {
    const { projects, truncated } = await ports.workspace.listProjects()
    return {
      projects: projects.filter((project) => project.kind === 'git' && isLocal(project) && !project.hidden),
      projectsTruncated: truncated ?? false
    }
  }

  async function snapshot(configuration, catalog) {
    return {
      revision: configuration.registry.revision,
      agentMcp: configuration.agentMcp,
      timeoutSeconds: configuration.registry.timeoutSeconds ?? defaultTimeoutSeconds,
      profiles: [...configuration.profiles.values()].map(({ credentialKey, ...profile }) =>
        ({ ...profile, credentialMode: credentialKey ? 'stored' : 'files' })),
      keyringAvailable: await protection(),
      projects: catalog.projects.map(describeProject),
      projectsTruncated: catalog.projectsTruncated,
      defaultGit: configuration.registry.defaultGit,
      legacyCount: configuration.legacy.filter((entry) =>
        !configuration.registry.profiles?.some((profile) => profile.id === entry.id && sameRoute(profile, entry))).length,
      legacyError: configuration.legacyError
    }
  }

  async function save(configuration, changes, catalog) {
    const registry = { ...configuration.registry, ...changes, revision: configuration.registry.revision + 1 }
    await ports.storage.set(registryKey, registry)
    return snapshot({ ...configuration, registry, profiles: registry.profiles
      ? new Map(registry.profiles.map((entry) => [entry.id, entry])) : configuration.profiles }, catalog)
  }

  function change(name, action) {
    handle(name, (input, signal) => serial(async () => {
      await retrySecretCleanup()
      const [configuration, catalog] = await Promise.all([load(), projects()])
      if (input.revision !== configuration.registry.revision) {
        throw new Error('Настройки изменились в другом окне. Обновите их перед сохранением.')
      }
      const commit = (changes) => {
        signal?.throwIfAborted()
        return changes ? save(configuration, changes, catalog) : snapshot(configuration, catalog)
      }
      return action(input, configuration, catalog, signal, commit)
    }), true)
  }

  function withSecretCleanup(action) {
    return async (input, signal) => {
      await serial(retrySecretCleanup)
      return action(input, signal)
    }
  }

  async function validateGit(choice, catalog, signal) {
    if (choice == null) return null
    const { projectId, baseBranch = '' } = choice
    const project = catalog.projects.find((entry) => entry.id === projectId)
    if (!project) throw new Error('Выберите доступный локальный Git-проект в Projects.')
    if (typeof baseBranch !== 'string') throw new Error('Выберите локальную стартовую ветку.')
    const branch = baseBranch.trim()
    const { branches } = await projectBranches(project, signal)
    if (branch && !branches.includes(branch)) {
      throw new Error('Стартовая ветка больше не найдена в Git-проекте. Выберите другую ветку в настройках SAP.')
    }
    return { projectId, baseBranch: branch }
  }

  function registryProfiles(configuration) {
    if (configuration.registry.profiles === null && configuration.legacyError) {
      throw new Error(`${configuration.legacyError} Исправьте старый JSON в настройках плагина.`)
    }
    return configuration.profiles
  }

  handle('sap.settings', withSecretCleanup(async () => {
    const [configuration, catalog] = await Promise.all([load(), projects()])
    return snapshot(configuration, catalog)
  }))
  handle('sap.settingsSetAgentMcp', withSecretCleanup(async ({ enabled }, signal) => {
    if (typeof enabled !== 'boolean') throw new Error('Выберите состояние MCP для агентов.')
    signal?.throwIfAborted()
    await ports.settings.set('agentMcp', enabled)
    return { enabled }
  }), true)
  handle('sap.settingsCatalog', withSecretCleanup(async ({ baseUrl, refresh }, signal) =>
    ({ systems: await sapCatalog(gatewayUrl(baseUrl), signal, { refresh: refresh !== false }) })))
  handle('sap.settingsBranches', withSecretCleanup(async ({ projectId }, signal) => {
    const catalog = await projects()
    return projectBranches(catalog.projects.find((entry) => entry.id === projectId), signal)
  }))
  handle('sap.settingsTest', withSecretCleanup(async ({ profile }, signal) => {
    const configuration = await load()
    const prior = profile?.id ? configuration.profiles.get(profile.id) : null
    if (profile?.id && !prior) throw new Error('Профиль SAP больше не найден. Обновите настройки.')
    const { target, credentials } = profileDraft(profile, prior)
    await testSap(configuration.executable, credentials ? { ...target, credentials } : await credentialsFor(target), signal, timeoutMs(configuration))
    return { connected: true }
  }))
  change('sap.settingsSaveProfile', async ({ profile, verify }, configuration, catalog, signal, commit) => {
    const entries = registryProfiles(configuration)
    const prior = profile?.id ? entries.get(profile.id) : null
    if (profile?.id && !prior) throw new Error('Профиль SAP больше не найден. Обновите настройки.')
    const { target: next, credentials } = profileDraft(profile, prior)
    const sameGit = prior && prior.git?.projectId === profile?.git?.projectId && prior.git?.baseBranch === profile?.git?.baseBranch
    const gitChoice = sameGit ? prior.git : await validateGit(profile?.git, catalog, signal)
    if (credentials && !await protection()) {
      throw new Error(`Защищённое хранилище ${config.hostName} недоступно. Разблокируйте системное хранилище паролей.`)
    }
    const grantsNamespace = next.allowedNamespaces?.some((prefix) => !prior?.allowedNamespaces?.includes(prefix))
    if (grantsNamespace && verify !== true) throw new Error('Подтвердите подключение для разрешения записи в пространства имён.')
    if (verify === true) {
      await testSap(configuration.executable, credentials ? { ...next, credentials } : await credentialsFor(next), signal, timeoutMs(configuration))
    }
    const sameCredentials = prior && !credentials && next.credentialKey === prior.credentialKey &&
      next.userFile === prior.userFile && next.passwordFile === prior.passwordFile
    const newKey = credentials ? `sap-login-${randomUUID()}` : null
    entries.set(next.id, { ...next, git: gitChoice,
      ...(newKey ? { credentialKey: newKey } : {}),
      verification: verify === true ? 'verified' : sameCredentials ? prior.verification : 'unverified' })
    try {
      if (newKey) {
        signal?.throwIfAborted()
        await stageSecret(configuration, newKey, credentials)
      }
      const pending = (configuration.registry.secretCleanup ?? []).filter((key) => key !== newKey)
      if (prior?.credentialKey && (newKey || next.credentialKey !== prior.credentialKey)) pending.push(prior.credentialKey)
      const result = await commit({ profiles: [...entries.values()], secretCleanup: pending })
      await invalidateSapPoolForRoute({ baseUrl: next.baseUrl, system: next.system, client: next.client })
      clearSapCatalogCache(next.baseUrl)
      if (prior && !sameRoute(prior, next)) {
        await invalidateSapPoolForRoute({ baseUrl: prior.baseUrl, system: prior.system, client: prior.client })
        clearSapCatalogCache(prior.baseUrl)
      }
      return result
    } finally {
      await retrySecretCleanup()
    }
  })
  change('sap.settingsDuplicateProfile', async ({ id }, configuration, _catalog, signal, commit) => {
    const entries = registryProfiles(configuration)
    const prior = entries.get(id)
    if (!prior) throw new Error('Профиль SAP больше не найден. Обновите настройки.')
    const copy = { ...prior, id: randomUUID(), label: `${prior.label} (копия)` }
    let key
    try {
      if (prior.credentialKey) {
        const { credentials } = await credentialsFor(prior)
        signal?.throwIfAborted()
        key = `sap-login-${randomUUID()}`
        await stageSecret(configuration, key, credentials)
        copy.credentialKey = key
      }
      return await commit({ profiles: [...entries.values(), copy],
        secretCleanup: (configuration.registry.secretCleanup ?? []).filter((entry) => entry !== key) })
    } finally {
      if (key) await retrySecretCleanup()
    }
  })
  change('sap.settingsDeleteProfile', async ({ id, confirmed }, configuration, _catalog, _signal, commit) => {
    if (confirmed !== true) throw new Error('Подтвердите удаление профиля SAP.')
    const entries = registryProfiles(configuration)
    const prior = entries.get(id)
    if (!prior) throw new Error('Профиль SAP больше не найден. Обновите настройки.')
    const { workspaces, truncated } = await ports.workspace.listWorkspaces()
    if (truncated || !Array.isArray(workspaces) || !bindingKey) {
      throw new Error('Не удалось проверить привязки профиля. Повторите удаление позже.')
    }
    for (const workspace of workspaces) {
      if (workspace.kind !== 'worktree' || !isLocal(workspace)) continue
      const saved = await ports.storage.get(bindingKey(workspace.id))
      if (!saved?.detached && saved?.profile?.id === id) {
        throw new Error(`Профиль используется в «${workspace.name}». Сначала отвяжите его в настройках этого worktree.`)
      }
    }
    entries.delete(id)
    const secretCleanup = [...(configuration.registry.secretCleanup ?? []), ...(prior.credentialKey ? [prior.credentialKey] : [])]
    const result = await commit({ profiles: [...entries.values()], secretCleanup })
    await invalidateSapPoolForRoute({ baseUrl: prior.baseUrl, system: prior.system, client: prior.client })
    clearSapCatalogCache(prior.baseUrl)
    await retrySecretCleanup()
    return result
  })
  change('sap.settingsImport', async (_input, configuration, _catalog, _signal, commit) => {
    if (configuration.legacyError) throw new Error(configuration.legacyError)
    if (!configuration.legacy.length) return commit()
    const entries = configuration.profiles
    let added = configuration.registry.profiles === null
    for (const entry of configuration.legacy) {
      const prior = entries.get(entry.id)
      if (prior && !sameRoute(prior, entry)) throw new Error(`У профиля «${entry.id}» в JSON другой шлюз, система или клиент. Укажите новый ID.`)
      if (prior) continue
      entries.set(entry.id, entry)
      added = true
    }
    return commit(added ? { profiles: [...entries.values()] } : null)
  })
  change('sap.settingsSetDefault', async ({ git }, _configuration, catalog, signal, commit) => commit({
    defaultGit: await validateGit(git, catalog, signal)
  }))
  change('sap.settingsSetAdapter', async ({ timeoutSeconds }, _configuration, _catalog, _signal, commit) => {
    if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 1 || timeoutSeconds > 300) {
      throw new Error('Укажите таймаут от 1 до 300 секунд.')
    }
    const result = await commit({ timeoutSeconds })
    // The timeout is part of the pooled adapter key, so old children cannot be reused.
    await disposeSapPool()
    return result
  })

  return { load, projects, describeProject, validateGit, timeoutMs, credentialsFor, stageSecret, drainSecretCleanup, retrySecretCleanup }
}
