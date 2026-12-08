import { resolveCoreConfig } from './config.mjs'
import { saveDiffSnapshot } from './git/diff.mjs'
import { createLocalCache } from './git/local-cache.mjs'
import { agentToolNames, createAgentMcpLifecycle, listAgentTools, resultContent, withContextSpilling } from './mcp/agent-mcp.mjs'
import { createAgentTools } from './mcp/agent-tools.mjs'
import { createMethodPublisher } from './publish/method-publish.mjs'
import { createSourcePublisher } from './publish/source-publish.mjs'
import { bindCredentialSnapshots, sweepCredentialSnapshotsOnStartup } from './sap/sap-credential-snapshots.mjs'
import { createSapOperations } from './sap/sap-operations.mjs'
import {
  bindSapAdapterConfig, clearSapCatalogCache, disposeSapPool, hasWarmSapPoolEntry, sapCatalog,
  withSapOperations, writeSapMethod, writeSapSourceFile
} from './sap/sap.mjs'
import { createReviewProvenance, staleReview } from './sap/review-provenance.mjs'
import { sameRoute, storageKey } from './sap/sap-route.mjs'
import { createObjectHistory } from './views/object-history.mjs'
import { createRepositoryReader } from './views/repository.mjs'
import { createTaskClosure } from './views/task-close.mjs'
import { createTransportReader } from './views/transport-reader.mjs'
import { createViewDocuments } from './views/view-documents.mjs'
import { registerAgentAndDiffReviews } from './runtime/agent-reviews.mjs'
import { AUDIT_EVENT_SCHEMA_VERSION, createAuditLogger, createCompositeAuditSink, createStorageAuditSink, registerAuditHandlers, sanitizeAuditEvent } from './runtime/audit-log.mjs'
import { createWorktreeContext } from './runtime/context.mjs'
import { createEnvPolicyManager } from './runtime/env-policy.mjs'
import { createInspectorViews } from './runtime/inspector-views.mjs'
import { createLocalPublishReviews } from './runtime/local-publish-reviews.mjs'
import { createOperationsBridge } from './runtime/operations-bridge.mjs'
import { createRepositoryReads } from './runtime/repository-reads.mjs'
import { createCallerGuards, createMutationQueue, createRpcRegistrar } from './runtime/rpc.mjs'
import { createSettings } from './runtime/settings.mjs'
import { createStatusBar, registerStatusNavigation } from './runtime/status-navigation.mjs'
import { createTransportCheckout, registerWorktreeAndTransportHandlers } from './runtime/worktree-transports.mjs'
import {
  DEFAULT_ENV_POLICY, ENV_POLICY_SCHEMA_VERSION, assertEnvPolicyAllowed, evaluateEnvPolicy,
  mergeMonotonicEnvPolicy, operationPolicyCategory, parseEnvPolicyConfig, resolveSapEnvironment
} from './sap/sap-operation-rules.mjs'

export { DEFAULT_CORE_CONFIG, ORCA_COMPAT_CONFIG, resolveCoreConfig } from './config.mjs'
export { reviewOutcomeState } from './runtime/rpc.mjs'
export { findFocusedWorkspace, storageKey } from './runtime/context.mjs'
export {
  AUDIT_EVENT_SCHEMA_VERSION, createAuditLogger, createCompositeAuditSink, createStorageAuditSink, sanitizeAuditEvent
}
export {
  DEFAULT_ENV_POLICY, ENV_POLICY_SCHEMA_VERSION, evaluateEnvPolicy,
  mergeMonotonicEnvPolicy, operationPolicyCategory, parseEnvPolicyConfig, resolveSapEnvironment
}
export const coreVersion = '0.5.0'

function errorText(error) {
  return error instanceof Error ? error.message : 'Операция SAP не выполнена.'
}

export function createSapAdeCore({ ports, config, mcpLauncher, auditSinks } = {}) {
  if (!ports) throw new Error('createSapAdeCore requires the seven host ports.')
  const cfg = resolveCoreConfig(config)
  // Bind the host singleton configuration before any SAP adapter or credential
  // snapshot call so ORCA_COMPAT_CONFIG and DEFAULT_CORE_CONFIG both follow it.
  bindCredentialSnapshots(cfg)
  bindSapAdapterConfig(cfg)
  const ready = sweepCredentialSnapshotsOnStartup((message) => ports.events.log(message), cfg)
  let refreshStatusBar = () => Promise.resolve()
  const serialize = createMutationQueue(() => refreshStatusBar())
  const { handle, methods } = createRpcRegistrar({ ui: ports.ui, serialize })
  const guards = createCallerGuards(cfg.hostName)
  const settings = createSettings({ ports, config: cfg, handle, bindingKey: storageKey })
  const audit = createAuditLogger({
    storage: ports.storage,
    sinks: Array.isArray(auditSinks) ? auditSinks : [],
    stream: cfg.auditLogFile,
    onEvent: (event) => {
      try {
        ports.ui.postEvent('sap.audit.changed', {
          ...(event.worktreeId ? { workspaceId: event.worktreeId } : {}),
          id: event.id,
          kind: event.kind,
          outcome: event.outcome
        })
      } catch {
        // UI notifications must never break auditing.
      }
    },
    log: (message) => ports.events.log(message)
  })
  registerAuditHandlers({ handle, audit })
  const localCache = createLocalCache()
  const warmControllers = new Set()
  const warmCooldown = new Map()
  let operations
  const ctx = createWorktreeContext({
    ports, config: cfg, settings,
    canWrite: (context) => operations.assertCanWrite(context)
  })
  const envPolicy = createEnvPolicyManager({ ports, config: cfg, ctx, audit, handle, guards })
  const openEditor = (workspaceId, path) => ports.editor.openSapView({ workspaceId, viewKind: 'diff', snapshotPath: path })
  const reviews = createReviewProvenance({ requireBoundFocus: ctx.requireBoundFocus, openEditor })
  const views = createViewDocuments({
    openEditor: (workspaceId, path, meta = {}) => ports.editor.openSapView({
      workspaceId,
      viewKind: meta.editorId === 'sap-table' ? 'table' : 'inspector',
      viewId: meta.viewId,
      snapshotPath: path,
      document: meta.document
    }),
    config: cfg
  })

  async function panelReview(input, kind, signal) {
    guards.requireConfirmation(input)
    const review = reviews.find(input)
    if (review.action.kind !== kind || review.action.id !== input.id ||
        review.action.previewId !== input.previewId) throw staleReview()
    guards.requireCompleteReview(review)
    await reviews.verifyPanel(review, signal)
    return review
  }

  // A host resolver that exists owns the workspace-id format completely: a
  // malformed identity must not fall back to the untrusted GUI hostId.
  const resolveWorkspaceHost = ports.workspace.resolveWorkspaceHost
    ? (context) => ports.workspace.resolveWorkspaceHost(context)
    : undefined
  const operationChanged = (workspaceId) => ports.ui.postEvent('sap.operations.changed', { workspaceId })
  const operationProgress = (payload) => ports.ui.postEvent('sap.operations.progress', payload)
  const bindingChanged = (workspaceId) => ports.ui.postEvent('sap.binding.changed', { workspaceId })
  operations = createSapOperations({
    storage: ports.storage,
    listWorkspaces: () => ports.workspace.listWorkspaces(),
    resolveWorkspaceHost,
    verifyLocalSource: (context, localSource, signal) =>
      sourcePublisher.inspectFile({ ...localSource, workspaceId: context.workspace.id }, signal),
    readLocalSource: (context, localSource, signal) =>
      sourcePublisher.readLocalFile({ ...localSource, workspaceId: context.workspace.id }, signal),
    onLocalSourceConfirmed: ({ context, plan, args, result, receipt }) => sourcePublisher.recordConfirmed({
      context, workspaceId: context.workspace.id, path: plan.localSource.path, transport: plan.localSource.transport,
      type: plan.localSource.type, name: plan.localSource.name,
      ...(plan.localSource.part ? { part: plan.localSource.part } : {}),
      source: args.source ?? (Array.isArray(args.lines) ? `${args.lines.join('\n')}${args.lines.length ? '\n' : ''}` : ''),
      etag: result.etag,
      baselineSha: plan.localSource.baselineSha, fileDigest: plan.localSource.fileDigest,
      sourceHash: plan.localSource.sourceHash, operationId: receipt?.id ?? plan.id,
      task: receipt?.task ?? result.task ?? result.write?.task ?? null
    }),
    onProgress: (payload) => operationProgress(payload),
    policy: envPolicy,
    session: (context, signal, action, writeTool, options) => withSapOperations(context, signal, (session) => action({
      ...session,
      async call(name, args, beforeSend) {
        if (name === writeTool) await ctx.verifyOperationWrite(context, name, args, session.signal)
        await beforeSend?.(session.signal)
        return session.call(name, args)
      }
    }), writeTool, options),
    config: cfg
  })
  const guardedSourceWrite = (write) => (context, args, signal, beforeSend) => write(context, args, signal, async (stop, call) => {
    await operations.assertCanWrite(context)
    stop.throwIfAborted()
    return beforeSend(stop, call)
  })

  async function openDiffSnapshot(workspaceId, context, target, diff, signal) {
    await ctx.requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    const { path } = await saveDiffSnapshot(context.workspace.path, target, context.profile, diff, signal, {}, cfg)
    await ctx.requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    await openEditor(workspaceId, path)
    return { path }
  }

  const transports = createTransportReader({
    storage: ports.storage,
    loadBoundContext: ctx.boundTransport,
    requireFocus: ctx.requireSapFocus
  })
  const checkout = createTransportCheckout({ storage: ports.storage, config: cfg, context: ctx, transports, operations, openDiffSnapshot })
  const repository = createRepositoryReader({ loadContext: ctx.active, requireFocus: ctx.requireSapFocus })
  const agentRepository = createRepositoryReader({ loadContext: ctx.loadAgentContext, requireFocus: ctx.readAgentScope })
  const history = createObjectHistory({
    loadContext: ctx.active, requireFocus: ctx.requireSapFocus,
    openEditor: (workspaceId, path) => path.endsWith('.abap')
      ? ports.editor.openLocalFile(workspaceId, path, { readonly: true })
      : openEditor(workspaceId, path),
    config: cfg
  })
  const publisher = createMethodPublisher({
    loadContext: ctx.active, requireFocus: ctx.requireSapFocus, storage: ports.storage,
    writeSap: guardedSourceWrite(writeSapMethod), config: cfg
  })
  const sourcePublisher = createSourcePublisher({
    loadContext: ctx.active, requireFocus: ctx.requireSapFocus, storage: ports.storage,
    writeSap: guardedSourceWrite(writeSapSourceFile), config: cfg
  })
  // Agent proposals keep their registered worktree scope without depending on
  // GUI focus. Resolve the current binding for every call so a reconnect after
  // rebinding the same path cannot reuse the previous profile.
  const agentSourceInspector = (scope) => createSourcePublisher({
    loadContext: async () => ctx.loadAgentContext(scope),
    requireFocus: async () => { await ctx.readAgentScope(scope) },
    storage: ports.storage, config: cfg
  })
  const closure = createTaskClosure({
    storage: ports.storage, load: ctx.active, requireFocus: ctx.requireSapFocus,
    methods: publisher, sources: sourcePublisher, operations
  })

  const rollbackPreviews = new Map()
  const preparedAgentReviews = new Map()
  const navigation = new Map()
  const statusBar = createStatusBar({ ports, ctx, settings, operations, publisher })
  refreshStatusBar = statusBar.refreshStatusBar

  function maybeWarmReadPool(saved) {
    const route = saved?.profile
    if (!route?.id || !route?.baseUrl || !route?.system || !route?.client) return
    if (hasWarmSapPoolEntry(route)) return
    const key = `${route.baseUrl}|${route.system}|${route.client}`
    const now = Date.now()
    if ((warmCooldown.get(key) ?? 0) > now) return
    warmCooldown.set(key, now + 30_000)
    const controller = new AbortController()
    warmControllers.add(controller)
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5_000)])
    void (async () => {
      const configuration = await settings.load()
      const profile = configuration.profiles.get(route.id)
      if (!profile || !sameRoute(profile, route) || profile.verification === 'unverified' || profile.verified === false) return
      const credentials = await settings.credentialsFor(profile, { silent: true })
      if (!credentials) return
      await sapCatalog(profile.baseUrl, signal)
      await withSapOperations({
        executable: configuration.executable,
        profile: credentials,
        timeoutMs: settings.timeoutMs(configuration)
      }, signal, () => undefined)
    })().catch(() => {}).finally(() => warmControllers.delete(controller))
  }

  function removal(id) {
    localCache.invalidate(id)
    closure.reset(id)
    rollbackPreviews.delete(id)
    reviews.resetWorkspace(id)
    views.resetWorkspace(id)
    preparedAgentReviews.delete(id)
    operations.resetWorkspace(id)
    envPolicy.resetWorkspace(id)
    return serialize(async () => {
      operations.resetWorkspace(id)
      publisher.resetWorkspace(id)
      sourcePublisher.resetWorkspace(id)
      const saved = await ports.storage.get(storageKey(id))
      if (saved?.profile) await transports.removeWorkspace(id, saved)
      ports.ui.postEvent('sap.operations.changed', { workspaceId: id, removed: true })
    }).catch((error) => ports.events.log(errorText(error)))
  }

  registerWorktreeAndTransportHandlers({
    ports, config: cfg, handle, context: ctx, settings, operations, transports, checkout,
    reviews, views, preparedAgentReviews, bindingChanged, openDiffSnapshot, guards,
    publisher, sourcePublisher, localCache, maybeWarmReadPool, audit, envPolicy
  })
  const operationsBridge = createOperationsBridge({
    ports, config: cfg, handle, guards, ctx, operations, reviews, operationChanged, panelReview, localCache, audit
  })
  const repositoryReads = createRepositoryReads({
    ports, config: cfg, handle, ctx, repository, history, reviews, checkout, localCache
  })
  createInspectorViews({
    ports, config: cfg, handle, guards, ctx, views, operations,
    openOperationDiff: operationsBridge.openOperationDiff
  })
  const localPublishReviews = createLocalPublishReviews({
    ports, config: cfg, handle, guards, ctx, settings, publisher, sourcePublisher,
    reviews, rollbackPreviews, preparedAgentReviews, localCache, audit, envPolicy
  })
  registerAgentAndDiffReviews({
    ports, handle, guards, ctx, operations, publisher, sourcePublisher,
    repository: repositoryReads, reviews, preparedAgentReviews,
    openSourceReview: localPublishReviews.openSourceReview,
    openMethodReview: localPublishReviews.openMethodReview,
    openOperationDiff: operationsBridge.openOperationDiff,
    confirmOperation: operationsBridge.confirmOperation,
    dismissOperation: operationsBridge.dismissOperation,
    panelReview, localCache, operationProgress, audit, envPolicy
  })
  const statusNavigation = registerStatusNavigation({
    ports, config: cfg, handle, ctx, closure, navigation, removal, refreshStatusBar
  })

  function notifyApproval(body) {
    void Promise.resolve().then(() => ports.ui.notify({ title: 'SAP Worktree · Подтверждения', body })).catch(() => {})
  }
  const agentTools = createAgentTools({
    ports, context: ctx, settings, operations: {
      ...operations,
      prepare: (context, request, signal, notify = true) => operations.prepare(context, request, signal,
        notify ? () => notifyApproval('Агент подготовил план изменения SAP. Откройте вкладку «Подтверждения».') : undefined)
    }, transports, agentRepository, publisher, checkout, serialize, operationChanged, config: cfg,
    inspectSourceFile: async (scope, input, signal) =>
      agentSourceInspector(scope).inspectFile({ ...input, workspaceId: scope.workspaceId }, signal),
    notifyApproval,
    policy: envPolicy
  })
  const notifiedRequests = new Set()
  const mutatesWorktreeCache = (tool, input) =>
    tool === 'sap_checkout' || tool === 'sap_bind_transport' || (tool === 'sap_format' && input?.write === true)
  const proposalAgentTools = new Set([
    'sap_operation_propose', 'sap_propose_local_changes', 'sap_propose_publish_batch',
    'sap_request_transport', 'sap_request_approval'
  ])
  function agentOperationFor(tool, input) {
    if (tool === 'sap_operation_read' || tool === 'sap_operation_propose') {
      return typeof input?.name === 'string' && input.name ? input.name : tool
    }
    if (tool === 'sap_request_transport') return 'sap_create_transport'
    if (tool === 'sap_request_approval' || tool === 'sap_propose_local_changes') return 'sap_write_source'
    return tool
  }
  function agentTargetFor(tool, input, result) {
    if (result?.target && typeof result.target === 'object') return result.target
    if (result?.summary?.target && typeof result.summary.target === 'object') return result.summary.target
    if (typeof input?.table === 'string') return { type: 'TABL', name: input.table.toUpperCase() }
    if (typeof input?.objectName === 'string') {
      return { type: typeof input.objectType === 'string' ? input.objectType.toUpperCase() : null, name: input.objectName.toUpperCase() }
    }
    if (typeof input?.name === 'string' && tool !== 'sap_operation_read' && tool !== 'sap_operation_propose') {
      return {
        type: typeof input.type === 'string' ? input.type.toUpperCase() : tool === 'sap_request_approval' ? 'CLASS' : null,
        name: input.name.toUpperCase(),
        ...(typeof input.method === 'string' ? { method: input.method.toUpperCase() } : {})
      }
    }
    if (typeof input?.arguments?.name === 'string') {
      return {
        type: typeof input.arguments.type === 'string' ? input.arguments.type.toUpperCase() : null,
        name: input.arguments.name.toUpperCase()
      }
    }
    if (typeof input?.packageName === 'string') return { type: 'DEVC', name: input.packageName.toUpperCase() }
    if (typeof input?.transport === 'string') return { transport: input.transport.toUpperCase() }
    return null
  }
  function agentAuditKind(tool, operation, dryRun) {
    if (dryRun) return 'dry_run'
    if (proposalAgentTools.has(tool)) return 'propose'
    if (tool === 'sap_bind_transport') return 'cts'
    if (tool === 'sap_check') return 'preflight'
    if (operationPolicyCategory(operation) === 'dryRun') return 'preflight'
    return 'read'
  }
  const knownAgentTools = new Set(agentToolNames)
  async function callAgent(scope, tool, input, signal) {
    const started = Date.now()
    const invalidateCache = mutatesWorktreeCache(tool, input)
    const dryRun = input?.dryRun === true && proposalAgentTools.has(tool)
    const operation = agentOperationFor(tool, input)
    const write = tool === 'sap_format' && input?.write === true
    const profile = scope?.profile ?? null
    const threadId = typeof scope?.threadId === 'string' ? scope.threadId : null
    const kind = agentAuditKind(tool, operation, dryRun)
    let decision = 'allow'
    let env = profile ? resolveSapEnvironment(profile) : null

    try {
      if (!knownAgentTools.has(tool)) {
        throw new Error('Unknown SAP Worktrees MCP tool.')
      }
      if (scope?.workspaceId && tool !== 'sap_task_context') {
        const evalResult = await envPolicy.evaluate(
          { workspaceId: scope.workspaceId, path: scope.path, profile },
          { operation, dryRun, write },
          signal
        )
        decision = evalResult.decision
        env = evalResult.env
        const allowConfirm = proposalAgentTools.has(tool) && !dryRun
        assertEnvPolicyAllowed(evalResult, { allowConfirm })
      }

      let result
      if (tool !== 'sap_request_transport' && tool !== 'sap_request_approval') {
        result = await agentTools.call(scope, tool, input, signal)
      } else {
        const saved = await ports.storage.get(storageKey(scope.workspaceId))
        result = await agentTools.call(scope, tool, input, signal)
        if (!saved?.agentRequests?.some(({ id }) => id === result.id) && !notifiedRequests.has(result.id)) {
          notifiedRequests.add(result.id)
          if (notifiedRequests.size > 100) notifiedRequests.delete(notifiedRequests.values().next().value)
          notifyApproval(tool === 'sap_request_transport'
            ? 'Агент предложил создать запрос CTS. Откройте вкладку «Подтверждения».'
            : 'Агент подготовил изменение метода. Откройте вкладку «Подтверждения».')
        }
      }

      const proposalId = !dryRun && proposalAgentTools.has(tool) && typeof result?.id === 'string' ? result.id : null
      if (proposalId && threadId) {
        await audit.linkProposalThread(proposalId, threadId)
      }
      if (!dryRun && Array.isArray(result?.proposals) && threadId) {
        for (const item of result.proposals) {
          if (typeof item?.id === 'string') await audit.linkProposalThread(item.id, threadId)
        }
      }
      const ctsTransport = result?.number ?? result?.transport ?? result?.summary?.transport ?? null
      const ctsReceipt = ctsTransport
        ? {
            transport: ctsTransport,
            ...(typeof result?.task === 'string' ? { task: result.task } : {}),
            ...(typeof result?.status === 'string' ? { status: result.status } : {})
          }
        : null
      await audit.record({
        actor: 'agent',
        kind,
        dryRun,
        threadId,
        worktreeId: scope?.workspaceId ?? null,
        profile,
        env,
        tool,
        operation,
        target: agentTargetFor(tool, input, result),
        proposalId,
        ctsReceipt,
        decision: dryRun && typeof result?.policyDecision === 'string' ? result.policyDecision : decision,
        outcome: dryRun ? 'dry_run' : proposalId ? 'pending' : 'ok',
        durationMs: Date.now() - started
      })
      return result
    } catch (error) {
      const denied = error?.sapCode === 'ENV_POLICY_DENIED' || error?.sapCode === 'ENV_POLICY_CONFIRM_REQUIRED'
      await audit.record({
        actor: 'agent',
        kind,
        dryRun,
        threadId,
        worktreeId: scope?.workspaceId ?? null,
        profile,
        env: error?.env ?? env,
        tool,
        operation,
        target: agentTargetFor(tool, input, null),
        decision: error?.policyDecision ?? decision,
        outcome: denied ? 'denied' : 'error',
        durationMs: Date.now() - started,
        errorCode: error?.sapCode ?? error?.code ?? null,
        errorMessage: error instanceof Error ? error.message : 'SAP Worktrees operation failed.'
      })
      throw error
    } finally {
      if (invalidateCache) localCache.invalidate(scope.workspaceId, scope.path)
    }
  }

  const callAgentWithSpilling = withContextSpilling(callAgent, {
    contextDirectory: cfg.contextDirectory,
    thresholdBytes: async () => {
      const configured = await ports.settings.get('mcpSpillThresholdBytes')
      return configured !== undefined ? configured : cfg.contextSpillThresholdBytes
    },
    maxFiles: cfg.contextSpillMaxFiles,
    maxAgeMs: cfg.contextSpillMaxAgeMs
  })

  const actions = {
    open: (root, meta) => ctx.openAgentScope(root, meta),
    call: callAgentWithSpilling,
    timeoutMs: async () => settings.timeoutMs(await settings.load()),
    listTools: (options) => {
      const requested = typeof options === 'string'
        ? options
        : options?.roleProfile ?? (typeof options?.profile === 'string' ? options.profile : undefined)
      return listAgentTools(requested ?? cfg.mcpRoleProfile)
    },
    roleProfile: async () => (await ports.settings.get('mcpRoleProfile')) ?? cfg.mcpRoleProfile,
    formatResult: resultContent
  }
  const lifecycle = ports.settings.supportsWatch === true
    ? createAgentMcpLifecycle({ ports, config: cfg, actions, launcher: mcpLauncher })
    : null
  const stopAgentMcp = lifecycle?.start()

  void refreshStatusBar()

  return {
    ready,
    rpcMethods: [...methods],
    audit: {
      query: (filter) => audit.query(filter),
      registerSink: (sink) => audit.registerSink(sink)
    },
    agentMcp: actions,
    async dispose() {
      for (const controller of warmControllers) controller.abort()
      warmControllers.clear()
      statusNavigation.dispose()
      await stopAgentMcp?.()
      await audit.dispose()
      await disposeSapPool()
      clearSapCatalogCache()
    }
  }
}
