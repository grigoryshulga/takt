import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { isActiveAgentRequest } from '../sap/agent-requests.mjs'
import { storageKey } from '../sap/sap-route.mjs'
import { approvalCountText, formatTarget, targetTone } from '../views/status-bar-text.mjs'
import { taskCloseMarkdown } from '../views/task-close-markdown.mjs'

// Publish the status bar for one worktree. A failed target or count lookup must
// never leave the previous worktree's numbers behind.
export function createStatusBar({ ports, ctx, settings, operations, publisher }) {
  const publishStatus = (updates) => Promise.allSettled(updates.map((update) =>
    ports.ui.updateStatusBar ? ports.ui.updateStatusBar([update]) : Promise.resolve({ allSucceeded: true })))
  const unavailableStatus = { text: 'SAP: статус недоступен', visible: true, tone: 'warning' }
  let statusRevision = 0
  let statusPublication = Promise.resolve()

  async function approvalCount(workspace, saved) {
    const scope = { workspace, saved }
    const [local, recovery] = await Promise.all([
      operations.listForClosure(workspace.id),
      operations.listRecovery(scope)
    ])
    const requests = (saved.agentRequests ?? []).filter(isActiveAgentRequest)
    const review = requests.find(({ kind }) => kind === 'review')
    const resolved = review && (await publisher.reviewResult(workspace.id, saved.profile, review.name, review.id))?.state === 'confirmed'
    return requests.length - Number(Boolean(resolved)) + Number(Boolean(saved.transportCreation &&
      !requests.some(({ id }) => id === saved.transportCreation.requestId))) + local.active.length +
      recovery.filter(({ orphaned }) => orphaned).length
  }

  function refreshStatusBar() {
    const revision = ++statusRevision
    statusPublication = statusPublication.then(async () => {
      if (statusRevision !== revision) return
      try {
        const workspace = await ctx.currentWorktree()
        const [saved, configuration] = workspace
          ? await Promise.all([ports.storage.get(storageKey(workspace.id)), settings.load().catch(() => null)])
          : [null, null]
        const profile = saved?.profile && !saved.detached ? await ctx.displayProfile(saved, configuration) : null
        const target = profile ? formatTarget(profile) : 'SAP: не привязано'
        const count = profile ? await approvalCount(workspace, saved).catch(() => null) : 0
        if (statusRevision !== revision) return
        const results = await publishStatus([
          { id: 'sap-target', text: target, visible: true,
            tooltip: profile ? `Открыть SAP Worktree · ${target}` : 'Привязать профиль SAP к worktree',
            tone: profile ? targetTone(`${profile.system} ${profile.label}`) : 'neutral' },
          { id: 'sap-approvals', text: count === null ? unavailableStatus.text : count ? approvalCountText(count) : '',
            visible: count === null || count > 0, tone: 'warning', tooltip: 'Открыть подтверждения SAP' }
        ])
        if (results.every(({ status, value }) => status === 'fulfilled' && value?.allSucceeded !== false)) return
      } catch {
        // A failed lookup has the same status as a failed publication.
      }
      if (statusRevision !== revision) return
      await publishStatus(['sap-target', 'sap-approvals'].map((id) => ({ id, ...unavailableStatus })))
    }).catch(() => {})
    return statusPublication
  }

  return { refreshStatusBar, approvalCount }
}

export function registerStatusNavigation({
  ports, config = DEFAULT_CORE_CONFIG, handle, ctx, closure, navigation, removal, refreshStatusBar
}) {
  const openPanel = ports.ui.openPanel?.bind(ports.ui)
  function showPanel(panel, screen) {
    return async (_args, { signal } = {}) => {
      const current = await ports.workspace.readFocusedContext()
      if (!current?.workspaceId) return `Откройте worktree в ${config.hostName}.`
      if (screen) navigation.set(panel, { screen, workspaceId: current.workspaceId, expires: Date.now() + 15_000 })
      try {
        if (!openPanel) throw new Error('The host cannot open panels.')
        await openPanel(panel, { signal })
      } catch {
        ports.ui.postEvent('sap.navigation', { panel })
        return `Откройте панель SAP в правой боковой панели ${config.hostName}.`
      }
      ports.ui.postEvent('sap.navigation', { panel })
      return undefined
    }
  }
  const commands = {
    'sap.openWorktree': showPanel('sap'),
    'sap.openApprovals': showPanel('sap', 'approvals'),
    'sap.openRepository': showPanel('repository'),
    'sap.refreshWorktree': showPanel('sap', 'refresh'),
    'sap.closeTask': showPanel('sap', 'close'),
    'sap.openSettings': showPanel('sap', 'settings'),
    async 'sap.toggleAgentMcp'() {
      const enabled = await ports.settings.get('agentMcp') !== true
      await ports.settings.set('agentMcp', enabled)
      return enabled ? 'MCP для агентов включён.' : 'MCP для агентов выключен.'
    }
  }
  for (const [name, command] of Object.entries(commands)) ports.ui.registerCommand?.(name, command)
  handle('sap.navigation.take', async ({ workspaceId }, signal, panel) => {
    if (panel?.surface !== 'panel' || panel.contributionId !== 'sap') return null
    const next = navigation.get('sap')
    if (!next || next.workspaceId !== workspaceId) return null
    if (next.expires <= Date.now()) {
      navigation.delete('sap')
      return null
    }
    await ctx.requireFocus(workspaceId)
    signal?.throwIfAborted()
    if (navigation.get('sap') !== next) return null
    navigation.delete('sap')
    return next.screen
  })

  handle('sap.taskClose.prepare', closure.prepare, true)
  const receiptWithMarkdown = async (read, input, signal) => {
    const receipt = await read(input, signal)
    return { ...receipt, markdown: taskCloseMarkdown(receipt) }
  }
  handle('sap.taskClose.confirm', (input, signal) => receiptWithMarkdown(closure.confirm, input, signal), true)
  handle('sap.taskClose.list', closure.list)
  handle('sap.taskClose.get', (input, signal) => receiptWithMarkdown(closure.get, input, signal))

  const stopChanged = ports.workspace.onWorkspaceChanged(() => refreshStatusBar())
  const stopRemoved = ports.workspace.onWorkspaceRemoved((event) => {
    const id = event?.workspaceListId ?? event?.workspaceId
    return removal(id)
  })
  return {
    dispose() {
      if (typeof stopChanged === 'function') stopChanged()
      if (typeof stopRemoved === 'function') stopRemoved()
    }
  }
}
