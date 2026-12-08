import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { sourceTarget, writeOperationDiffDocument } from '../git/diff.mjs'
import { operationPolicyCategory, resolveSapEnvironment } from '../sap/sap-operation-rules.mjs'
import { withSapOperations } from '../sap/sap.mjs'

function extractCtsReceipt(plan) {
  const stepWithTask = Array.isArray(plan?.steps)
    ? plan.steps.find((step) => step?.result?.task ?? step?.result?.write?.task ?? step?.transport)
    : null
  const transport = plan?.result?.header?.trkorr ?? plan?.result?.transport ?? plan?.result?.write?.transport ??
    plan?.result?.write?.request ?? plan?.summary?.transport ?? stepWithTask?.transport ?? null
  const task = plan?.result?.task ?? plan?.result?.write?.task ??
    stepWithTask?.result?.task ?? stepWithTask?.result?.write?.task ?? null
  const sourceState = plan?.result?.state ?? null
  if (!transport && !task && !sourceState) return null
  return {
    ...(transport ? { transport } : {}),
    ...(task ? { task } : {}),
    ...(plan?.id ? { operationId: plan.id } : {}),
    ...(sourceState ? { sourceState } : {}),
    ...(plan?.state ? { status: plan.state } : {})
  }
}

export function createOperationsBridge({
  ports, config = DEFAULT_CORE_CONFIG, handle, guards, ctx, operations, reviews, operationChanged, panelReview, localCache,
  audit
}) {
  const { operationsPanel, requireConfirmation } = guards

  async function openOperationDiff({ workspaceId, id, refresh, focusStep }, signal) {
    const context = await ctx.active(workspaceId)
    const review = await operations.reviewDocument(context, id, signal, { refresh: refresh === true })
    const object = sourceTarget(review.target)
    const path = await ctx.reviewSourcePath(context, object, signal)
    const approval = await ctx.approvalMetadata(context, 'operation', id, review.transport, {
      syntaxSummary: review.syntaxSummary, destructiveWarning: review.destructiveWarning
    })
    return reviews.open(context, { kind: 'operation', id, object, path }, review.reviewDigest,
      (identity) => writeOperationDiffDocument(context.workspace.path, {
        ...review, ...identity, approval, path,
        ...(Number.isInteger(focusStep) && focusStep >= 0 ? { initialStep: focusStep } : {})
      }, signal, config), signal)
  }

  async function confirmOperation({ workspaceId, id }, signal, review, caller) {
    const started = Date.now()
    let context = null
    try {
      context = await ctx.active(workspaceId)
      const result = await operations.confirm(context, id, signal, review?.reviewDigest,
        review ? (stop) => reviews.verify(review, stop) : undefined)
      const threadId = await audit?.resolveProposalThread(id) ?? caller?.threadId ?? null
      const category = operationPolicyCategory(result?.name)
      await audit?.record({
        actor: 'user',
        kind: category === 'cts' ? 'cts' : 'confirm',
        threadId,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        env: resolveSapEnvironment(context.profile ?? context.saved?.profile),
        tool: 'sap.operations.confirm',
        operation: result?.name ?? null,
        target: result?.summary?.target ?? (result?.summary?.packageName ? { type: 'DEVC', name: result.summary.packageName } : null),
        proposalId: id,
        ctsReceipt: extractCtsReceipt(result),
        decision: 'confirm',
        outcome: result?.state === 'confirmed' ? 'confirmed'
          : result?.state === 'partial_stopped' ? 'partial_stopped'
            : result?.state === 'unknown' ? 'unknown' : 'ok',
        durationMs: Date.now() - started,
        ...(result?.error?.code ? { errorCode: result.error.code } : {}),
        ...(result?.error?.message ? { errorMessage: result.error.message } : {})
      }, { credentials: context.profile?.credentials })
      return result
    } catch (error) {
      const threadId = await audit?.resolveProposalThread(id) ?? caller?.threadId ?? null
      await audit?.record({
        actor: 'user',
        kind: 'confirm',
        threadId,
        worktreeId: workspaceId,
        profile: context?.profile ?? context?.saved?.profile,
        tool: 'sap.operations.confirm',
        proposalId: id,
        decision: error?.policyDecision ?? 'confirm',
        outcome: error?.sapCode === 'ENV_POLICY_DENIED' || error?.sapCode === 'ENV_POLICY_CONFIRM_REQUIRED' ? 'denied' : 'error',
        durationMs: Date.now() - started,
        errorCode: error?.sapCode ?? error?.code ?? null,
        errorMessage: error instanceof Error ? error.message : 'SAP operation confirmation failed.'
      }, { credentials: context?.profile?.credentials })
      throw error
    } finally {
      localCache?.invalidate(workspaceId)
      operationChanged(workspaceId)
    }
  }

  async function dismissOperation({ workspaceId, id }, signal, caller) {
    const started = Date.now()
    const context = await ctx.active(workspaceId, false)
    const plan = await operations.dismiss(context, id, () => ctx.requireBoundFocus(context, signal), false)
    operationChanged(workspaceId)
    const threadId = await audit?.resolveProposalThread(id) ?? caller?.threadId ?? null
    await audit?.record({
      actor: 'user',
      kind: 'dismiss',
      threadId,
      worktreeId: workspaceId,
      profile: context.saved?.profile,
      tool: 'sap.operations.dismiss',
      operation: plan?.name ?? null,
      target: plan?.summary?.target ?? null,
      proposalId: id,
      decision: 'confirm',
      outcome: 'dismissed',
      durationMs: Date.now() - started
    })
    return plan
  }

  // ZMCP_BRIDGE status and staged installer. The installer plan uses the same
  // journaled confirmation and Diff SAP review as every other write.
  function bridgeShape(status) {
    if (!status || typeof status !== 'object' || status.group !== 'ZMCP_BRIDGE' ||
        !Array.isArray(status.installed) || !Array.isArray(status.missing) ||
        !status.capabilities || typeof status.capabilities !== 'object' || Array.isArray(status.capabilities)) {
      throw new Error('SAP вернул статус моста в неизвестном формате.')
    }
    return {
      group: status.group,
      installed: status.installed.filter((name) => typeof name === 'string'),
      missing: status.missing.filter((item) => item && typeof item.name === 'string')
        .map(({ name, purpose }) => ({ name, ...(typeof purpose === 'string' ? { purpose } : {}) })),
      capabilities: Object.fromEntries(Object.entries(status.capabilities).filter(([, value]) => typeof value === 'boolean'))
    }
  }

  handle('sap.operations.catalog', async ({ workspaceId }, signal) => operations.catalog(await ctx.active(workspaceId), signal))
  handle('sap.operations.read', async ({ workspaceId, ...input }, signal, caller) => {
    const started = Date.now()
    const context = await ctx.active(workspaceId)
    try {
      const result = await operations.read(context, input, signal)
      await audit?.record({
        actor: 'user',
        kind: 'read',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.read',
        operation: input.name ?? null,
        decision: 'allow',
        outcome: 'ok',
        durationMs: Date.now() - started
      }, { credentials: context.profile?.credentials })
      return result
    } catch (error) {
      await audit?.record({
        actor: 'user',
        kind: 'read',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.read',
        operation: input.name ?? null,
        decision: error?.policyDecision ?? 'allow',
        outcome: error?.sapCode === 'ENV_POLICY_DENIED' || error?.sapCode === 'ENV_POLICY_CONFIRM_REQUIRED' ? 'denied' : 'error',
        durationMs: Date.now() - started,
        errorCode: error?.sapCode ?? error?.code ?? null,
        errorMessage: error instanceof Error ? error.message : 'SAP read failed.'
      }, { credentials: context.profile?.credentials })
      throw error
    }
  })
  handle('sap.operations.dryRun', async ({ workspaceId, ...input }, signal, caller) => {
    const started = Date.now()
    const context = await ctx.active(workspaceId)
    try {
      const result = await operations.dryRun(context, input, signal)
      await audit?.record({
        actor: 'user',
        kind: 'dry_run',
        dryRun: true,
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        env: result.env,
        tool: 'sap.operations.dryRun',
        operation: result.name,
        target: result.target ?? (result.summary?.packageName ? { type: 'DEVC', name: result.summary.packageName } : null),
        decision: result.policyDecision,
        outcome: 'dry_run',
        durationMs: Date.now() - started
      }, { credentials: context.profile?.credentials })
      return result
    } catch (error) {
      await audit?.record({
        actor: 'user',
        kind: 'dry_run',
        dryRun: true,
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.dryRun',
        operation: input.name ?? null,
        decision: error?.policyDecision ?? 'deny',
        outcome: error?.sapCode === 'ENV_POLICY_DENIED' || error?.sapCode === 'ENV_POLICY_CONFIRM_REQUIRED' ? 'denied' : 'error',
        durationMs: Date.now() - started,
        errorCode: error?.sapCode ?? error?.code ?? null,
        errorMessage: error instanceof Error ? error.message : 'SAP dry-run failed.'
      }, { credentials: context.profile?.credentials })
      throw error
    }
  })
  handle('sap.operations.list', async ({ workspaceId }) => operations.list(await ctx.active(workspaceId, false)))
  handle('sap.operations.preview', async ({ workspaceId, id }, signal) => operations.preview(await ctx.active(workspaceId), id, signal))
  handle('sap.operations.diff', openOperationDiff, true)
  handle('sap.operations.prepare', async ({ workspaceId, ...input }, signal, caller) => {
    const started = Date.now()
    const context = await ctx.active(workspaceId)
    try {
      const plan = await operations.prepare(context, input, signal)
      operationChanged(workspaceId)
      if (caller?.threadId && plan?.id) await audit?.linkProposalThread(plan.id, caller.threadId)
      await audit?.record({
        actor: 'user',
        kind: 'propose',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.prepare',
        operation: plan?.name ?? input.name ?? null,
        target: plan?.summary?.target ?? null,
        proposalId: plan?.id ?? null,
        decision: 'confirm',
        outcome: 'pending',
        durationMs: Date.now() - started
      }, { credentials: context.profile?.credentials })
      return plan
    } catch (error) {
      await audit?.record({
        actor: 'user',
        kind: 'propose',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.prepare',
        operation: input.name ?? null,
        decision: error?.policyDecision ?? 'confirm',
        outcome: error?.sapCode === 'ENV_POLICY_DENIED' || error?.sapCode === 'ENV_POLICY_CONFIRM_REQUIRED' ? 'denied' : 'error',
        durationMs: Date.now() - started,
        errorCode: error?.sapCode ?? error?.code ?? null,
        errorMessage: error instanceof Error ? error.message : 'SAP operation prepare failed.'
      }, { credentials: context.profile?.credentials })
      throw error
    }
  }, true)
  handle('sap.operations.prepareBatch', async ({ workspaceId, steps, title, description }, signal, caller) => {
    const started = Date.now()
    const context = await ctx.active(workspaceId)
    try {
      const plan = await operations.prepareBatch(context, { steps, title, description }, signal)
      operationChanged(workspaceId)
      if (caller?.threadId && plan?.id) await audit?.linkProposalThread(plan.id, caller.threadId)
      await audit?.record({
        actor: 'user',
        kind: 'propose',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.prepareBatch',
        operation: 'sap_publish_batch',
        proposalId: plan?.id ?? null,
        decision: 'confirm',
        outcome: 'pending',
        durationMs: Date.now() - started,
        metadata: { stepCount: Array.isArray(steps) ? steps.length : 0 }
      }, { credentials: context.profile?.credentials })
      return plan
    } catch (error) {
      await audit?.record({
        actor: 'user',
        kind: 'propose',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.profile ?? context.saved?.profile,
        tool: 'sap.operations.prepareBatch',
        operation: 'sap_publish_batch',
        decision: error?.policyDecision ?? 'confirm',
        outcome: error?.sapCode === 'ENV_POLICY_DENIED' || error?.sapCode === 'ENV_POLICY_CONFIRM_REQUIRED' ? 'denied' : 'error',
        durationMs: Date.now() - started,
        errorCode: error?.sapCode ?? error?.code ?? null,
        errorMessage: error instanceof Error ? error.message : 'SAP batch prepare failed.'
      }, { credentials: context.profile?.credentials })
      throw error
    }
  }, true)
  handle('sap.operations.prepareRemaining', async ({ workspaceId, id }, signal) => {
    const plan = await operations.prepareRemaining(await ctx.active(workspaceId), id, signal)
    operationChanged(workspaceId)
    return plan
  }, true)
  handle('sap.operations.confirm', async (input, signal, caller) => {
    operationsPanel(caller)
    requireConfirmation(input)
    // Reviewing Diff SAP is optional: an explicit confirmation in Подтверждения
    // passes no review token and is checked by the operations module itself
    // (focus, profile, credentials, ETag, SM12, CTS, route and readback).
    if (input.token === undefined && input.reviewDigest === undefined) {
      return confirmOperation(input, signal, null, caller)
    }
    const review = await panelReview(input, 'operation', signal)
    const result = await confirmOperation(input, signal, review, caller)
    reviews.forget(review.token)
    return result
  }, true)
  handle('sap.operations.dismiss', (input, signal, caller) => {
    operationsPanel(caller)
    return dismissOperation(input, signal, caller)
  }, true)
  handle('sap.operations.recovery.list', async ({ workspaceId }) => operations.listRecovery(await ctx.active(workspaceId, false)))
  handle('sap.operations.recovery.inspect', async ({ workspaceId, id, argsFile, ownPlan }, signal) => {
    const context = await ctx.active(workspaceId)
    const result = await operations.inspectRecovery(context, id, signal, argsFile, ownPlan === true)
    await ctx.requireBoundFocus(context, signal)
    return result
  })
  handle('sap.operations.recovery.dismiss', async ({ workspaceId, id, token, confirmed, ownPlan }, signal) => {
    if (confirmed !== true) throw new Error('Подтвердите сверку результата в SAP и CTS.')
    const context = await ctx.active(workspaceId, false)
    try {
      const result = await operations.resolveRecovery(context, id, token, false,
        { ownPlan: ownPlan === true, verify: () => ctx.requireBoundFocus(context, signal) })
      operationChanged(workspaceId)
      return result
    } finally {
      localCache?.invalidate(workspaceId)
    }
  }, true)
  handle('sap.operations.recovery.discard', async ({ workspaceId, id, confirmed }, signal) => {
    if (confirmed !== true) throw new Error('Подтвердите удаление неотправленного плана.')
    const context = await ctx.active(workspaceId, false)
    try {
      const result = await operations.resolveRecovery(context, id, null, true,
        { verify: () => ctx.requireBoundFocus(context, signal) })
      operationChanged(workspaceId)
      return result
    } finally {
      localCache?.invalidate(workspaceId)
    }
  }, true)

  handle('sap.bridge.status', async ({ workspaceId }, signal) => {
    const context = await ctx.active(workspaceId)
    const status = await withSapOperations(context, signal, ({ call }) => call('sap_bridge_status', {}), null)
    await ctx.requireBoundFocus(context, signal)
    return { ...bridgeShape(status), transports: (context.saved.transports ?? []).filter((number) => /^[A-Z0-9]{1,20}$/.test(number)) }
  })
  handle('sap.bridge.prepareInstall', async ({ workspaceId, transport }, signal) => {
    const number = String(transport ?? '').trim().toUpperCase()
    if (!/^[A-Z0-9]{1,20}$/.test(number)) throw new Error('Укажите изменяемый запрос или задачу Workbench.')
    const context = await ctx.active(workspaceId)
    const plan = await operations.prepare(context, { name: 'sap_install_bridge',
      args: { transport: number, confirmation: 'CONFIRM INSTALL BRIDGE' } }, signal,
    undefined, () => ctx.requireBoundFocus(context, signal))
    await ctx.requireBoundFocus(context, signal)
    const review = await openOperationDiff({ workspaceId, id: plan.id }, signal)
    operationChanged(workspaceId)
    return { plan, review }
  }, true)

  return { openOperationDiff, confirmOperation, dismissOperation }
}
