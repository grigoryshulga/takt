import { realpath as fsRealpath } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'
import { isActiveAgentRequest } from '../sap/agent-requests.mjs'
import { branchCreation, openLocalGit } from '../git/local-git.mjs'
import { digest, sourceFileTarget } from '../git/local-changes.mjs'
import { classKey, hash, isLocal, publicationRoute, sameExecutionContext, sameRoute, sourceJournalKey } from '../sap/sap-route.mjs'
import { lifecycleTarget } from '../sap/sap-lifecycle-rules.mjs'
import { describeProfile } from '../sap/sap.mjs'
import { environmentTone, formatTarget, targetTone } from '../views/status-bar-text.mjs'
import { localSources, sourceTarget } from '../git/diff.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'

export const storageKey = (id) => `workspace-${hash(id)}`

// Resolve the actual on-disk case on Windows, including in case-sensitive directories.
const agentRealpath = process.platform === 'win32' ? promisify(fsRealpath.native) : realpath

export function findFocusedWorkspace({ workspaces, truncated }, current, resolveHost = (context) => context?.hostId) {
  const host = resolveHost(current)
  if (!current?.workspaceId || (host != null && host !== 'local') || (host == null && truncated)) return null
  // readContext can omit the host on legacy ids. Resolve those against every
  // host in workspace.list before deciding whether the focused checkout is local.
  const matches = workspaces.filter((entry) => entry.id === current.workspaceId && (host == null || isLocal(entry)))
  return matches.length === 1 && isLocal(matches[0]) ? matches[0] : null
}

export function createWorktreeContext({ ports, config = DEFAULT_CORE_CONFIG, settings }) {
  const workspacePort = ports.workspace
  // A host resolver that exists owns the workspace-id format completely: a
  // malformed identity must not fall back to the untrusted GUI hostId.
  const resolveHost = workspacePort.resolveWorkspaceHost ?? ((context) => context?.hostId)

  async function requireFocus(id, label = 'worktree', catalog) {
    let current = await workspacePort.readFocusedContext()
    if (id && current?.workspaceId === id) {
      const host = resolveHost(current)
      if (host === 'local') return current
      if (host == null) {
        if (!catalog) {
          catalog = await workspacePort.listWorkspaces()
          current = await workspacePort.readFocusedContext()
        }
        if (current?.workspaceId === id && findFocusedWorkspace(catalog, current, resolveHost)?.kind === 'worktree') return current
      }
    }
    throw new Error(`Откройте нужное ${label} и повторите действие.`)
  }

  async function activeWorktree(id, label) {
    const catalog = await workspacePort.listWorkspaces()
    const current = await requireFocus(id, label, catalog)
    const workspace = findFocusedWorkspace(catalog, current, resolveHost)
    if (workspace?.kind !== 'worktree') {
      throw new Error('Для этой операции требуется локальное Git-worktree.')
    }
    return workspace
  }

  async function contextFor(workspace, saved, requireProfile = true) {
    if (!saved || saved.detached) throw new Error('Для этого worktree не задана SAP-система.')
    if (!requireProfile) return { workspace, saved }
    const configuration = await settings.load()
    const { executable, profiles } = configuration
    const profile = profiles.get(saved.profile.id)
    if (!profile || !sameRoute(profile, saved.profile)) {
      throw new Error('Верните исходный профиль SAP для этого worktree в настройках плагина.')
    }
    if (profile.verification === 'unverified') throw new Error('Проверьте и сохраните профиль этого worktree в настройках SAP.')
    return { workspace, saved, profile: await settings.credentialsFor(profile), executable, timeoutMs: settings.timeoutMs(configuration) }
  }

  async function active(id, requireProfile = true) {
    const workspace = await activeWorktree(id, 'SAP-worktree')
    const saved = await ports.storage.get(storageKey(workspace.id))
    return contextFor(workspace, saved, requireProfile)
  }

  async function boundTransport(workspaceId, number, requireProfile = true) {
    const context = await active(workspaceId, requireProfile)
    if (!context.saved.transports.includes(number)) throw new Error('Транспорт не привязан к этому worktree.')
    return context
  }

  async function agentWorkspace(path) {
    const { workspaces, truncated } = await workspacePort.listWorkspaces()
    if (truncated) throw new Error('The host returned an incomplete worktree registry.')
    const local = workspaces.filter((entry) => entry.kind === 'worktree' && isLocal(entry))
    const matches = await Promise.all(local.map(async (entry) =>
      await agentRealpath(entry.path).catch(() => null) === path ? entry : null))
    const found = matches.filter(Boolean)
    if (found.length !== 1) throw new Error('Open the MCP server for one registered local Git worktree.')
    return found[0]
  }

  async function openAgentScope(root) {
    if (!isAbsolute(root)) throw new Error('The MCP client must supply an absolute worktree root.')
    const path = await agentRealpath(root)
    const workspace = await agentWorkspace(path)
    const saved = await ports.storage.get(storageKey(workspace.id))
    return { path, workspaceId: workspace.id, profile: saved?.detached ? null : saved?.profile ?? null }
  }

  async function readAgentScope(scope) {
    const workspace = await agentWorkspace(scope.path)
    const stored = await ports.storage.get(storageKey(workspace.id))
    const saved = stored?.detached ? null : stored
    const profile = saved?.profile ?? null
    if (workspace.id !== scope.workspaceId || (profile?.id !== scope.profile?.id) ||
        (profile && !sameRoute(profile, scope.profile))) {
      throw new Error('The worktree or SAP binding changed. Reconnect the MCP session.')
    }
    return { workspace, saved }
  }

  async function loadAgentContext(scope) {
    const { workspace, saved } = await readAgentScope(scope)
    return contextFor(workspace, saved)
  }

  async function verifyOperationWrite(context, name, args, signal) {
    try {
      const current = await active(context.workspace.id)
      const profile = context.profile
      if (!sameExecutionContext(current, context)) {
        throw new Error('Профиль SAP изменился. Подготовьте новый план.')
      }
      if (name === 'sap_create_transport' && current.saved.transportCreation) {
        throw new Error('Проверьте результат предыдущего создания транспорта перед повтором.')
      }
      const lifecycle = lifecycleTarget(name, args)
      const type = String(lifecycle?.type ?? args.type ?? (name === 'sap_write_class_blocks' ? 'CLASS' : '')).toUpperCase()
      const target = String(lifecycle?.name ?? args.name ?? '').toUpperCase()
      if (type && target && ((await ports.storage.get(sourceJournalKey(profile, `${type}:${target}`)))?.pending ||
          ((type === 'CLASS' || type === 'INTERFACE') && (await ports.storage.get(classKey(profile, target)))?.pending))) {
        throw new Error('Сначала проверьте результат предыдущей загрузки этого SAP-объекта.')
      }
      await requireFocus(context.workspace.id, 'SAP-worktree')
      signal.throwIfAborted()
    } catch (error) {
      throw Object.assign(new Error(error instanceof Error ? error.message : 'Операция SAP не выполнена.'), { mutationMayHaveOccurred: false })
    }
  }

  async function publicationCheckpoints(context, workspaceId, { object: onlyObject, path: onlyPath } = {}) {
    const { profile, baselines } = context.saved
    const checkpoints = new Map()
    if (!publicationRoute(profile)) return checkpoints
    const keys = new Set(await ports.storage.keys())
    const workspaceKey = digest(workspaceId)
    for (const [object, baseline] of Object.entries(baselines ?? {})) {
      if (onlyObject && object !== onlyObject) continue
      const paths = Array.isArray(baseline?.paths) ? baseline.paths.filter((path) =>
        typeof path === 'string' && sourceFileTarget(path, object)) : []
      if (!paths.length || onlyPath && !paths.includes(onlyPath)) continue
      const target = sourceFileTarget(paths[0], object)
      const sourceKey = sourceJournalKey(profile, object)
      const methodKey = target.type === 'CLASS' ? classKey(profile, target.name) : null
      const [source, method] = await Promise.all([
        keys.has(sourceKey) ? ports.storage.get(sourceKey) : null,
        keys.has(methodKey) ? ports.storage.get(methodKey) : null
      ])
      const confirmedSource = source?.confirmed?.[workspaceKey]
      const confirmedMethod = method?.confirmed?.[workspaceKey]
      for (const path of paths) {
        if (onlyPath && path !== onlyPath) continue
        const entries = []
        if (confirmedSource && confirmedSource.baselineSha === baseline.sha && confirmedSource.path === path && confirmedSource.sourceHash) {
          entries.push({ kind: 'source', hash: confirmedSource.sourceHash, time: confirmedSource.confirmedAt ?? 0 })
        }
        if (paths.length === 1 && confirmedMethod && confirmedMethod.baselineSha === baseline.sha && confirmedMethod.classDigest) {
          entries.push({ kind: 'method', hash: confirmedMethod.classDigest, time: confirmedMethod.confirmedAt ?? 0 })
        }
        const [latest, previous] = entries.sort((a, b) => b.time - a.time)
        if (latest) checkpoints.set(path, {
          ...latest, ...target, object, active: target.type !== 'FUNCTION',
          ambiguous: latest.time === previous?.time, pending: Boolean(source?.pending || method?.pending)
        })
      }
    }
    return checkpoints
  }

  function snapshot(workspaceId, saved) {
    return {
      workspaceId, profile: describeProfile(saved.profile), transports: saved.transports, baselines: saved.baselines ?? {},
      ...(saved.transportCreation ? { transportCreation: saved.transportCreation } : {}),
      ...(saved.agentRequests ? { agentRequests: saved.agentRequests.filter(isActiveAgentRequest) } : {})
    }
  }

  function availableProfiles({ profiles }) {
    return [...profiles.values()]
      .map((profile) => ({ ...describeProfile(profile), baseUrl: profile.baseUrl, verification: profile.verification, git: profile.git }))
  }

  function selectedProfile(profiles, id, expectedRoute) {
    const profile = profiles.get(id)
    if (!profile) throw new Error('Выберите профиль SAP.')
    if (expectedRoute && !sameRoute(profile, expectedRoute)) throw new Error('Цель профиля SAP изменилась. Обновите список профилей.')
    if (profile.verification === 'unverified') throw new Error('Проверьте и сохраните профиль в настройках SAP.')
    return profile
  }

  async function saveBinding(key, profile, workspace, signal, expectedFork) {
    const forkCommit = workspace?.path && await openLocalGit(workspace.path, signal, { isolated: true })
      .then(async (repo) => {
        const fromReflog = await branchCreation(repo)
        return fromReflog ?? (expectedFork === repo.head ? expectedFork : null)
      }).catch(() => { signal?.throwIfAborted() })
    const saved = { profile: { ...describeProfile(profile), baseUrl: profile.baseUrl }, transports: [],
      ...(forkCommit ? { forkCommit } : {}) }
    await ports.storage.set(key, saved)
    return saved
  }

  async function currentWorktree() {
    const current = await workspacePort.readFocusedContext()
    const host = resolveHost(current)
    if (!current?.workspaceId || (host != null && host !== 'local')) return null
    const workspace = findFocusedWorkspace(await workspacePort.listWorkspaces(), current, resolveHost)
    return workspace?.kind === 'worktree' ? workspace : null
  }

  async function displayProfile(saved) {
    const configuration = await settings.load().catch(() => null)
    const profile = configuration?.profiles.get(saved.profile.id)
    return profile && sameRoute(profile, saved.profile) ? describeProfile(profile) : describeProfile(saved.profile)
  }

  const requireSapFocus = (id) => requireFocus(id, 'SAP-worktree')

  async function requireBoundFocus({ workspace, saved }, signal) {
    const current = await active(workspace.id, false)
    if (current.workspace.path !== workspace.path || current.saved.profile.id !== saved.profile.id ||
        !sameRoute(current.saved.profile, saved.profile)) {
      throw new Error('Привязка SAP изменилась. Откройте новый предпросмотр.')
    }
    await requireSapFocus(workspace.id)
    signal?.throwIfAborted()
  }

  async function approvalMetadata(context, kind, id, transport, extra) {
    const profile = await displayProfile(context.saved)
    const tone = targetTone(`${profile.system} ${profile.label}`)
    return { kind, id, systemLabel: formatTarget(profile), environmentTone: environmentTone(tone), transport, canApprove: true, ...extra }
  }

  async function reviewSourcePath(context, object, signal) {
    if (!object || !sourceTarget(object)) return undefined
    const local = await localSources(context.workspace.path, object, signal).catch(() => null)
    signal?.throwIfAborted()
    const files = [...(local?.files.values() ?? [])].filter(({ actual }) => actual)
    return (files.find(({ path }) => /\.(clas|prog|intf)\.abap$/i.test(path)) ?? files[0])?.path
  }

  return {
    requireFocus, activeWorktree, active, boundTransport,
    openAgentScope, readAgentScope, loadAgentContext,
    verifyOperationWrite, publicationCheckpoints,
    snapshot, availableProfiles, selectedProfile, saveBinding,
    currentWorktree, displayProfile, approvalMetadata, reviewSourcePath,
    requireSapFocus, requireBoundFocus, isLocal
  }
}
