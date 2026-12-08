import { findAgentRequest, saveAgentRequest } from '../sap/agent-requests.mjs'
import { resultError, staleReview } from '../sap/review-provenance.mjs'
import { assertEnvPolicyAllowed } from '../sap/sap-operation-rules.mjs'
import { safeError, storageKey } from '../sap/sap-route.mjs'
import { reviewOutcomeState } from './rpc.mjs'

export function registerAgentAndDiffReviews({
  ports, handle, guards, ctx, operations, publisher, sourcePublisher, repository, reviews,
  preparedAgentReviews, openSourceReview, openMethodReview, openOperationDiff, confirmOperation,
  dismissOperation, panelReview, localCache, operationProgress, audit, envPolicy
}) {
  const { sapPanel, diffEditor, requireConfirmation, requireCompleteReview } = guards
  const storage = ports.storage
  const requireBoundFocus = ctx.requireBoundFocus

  async function dismissAgent({ workspaceId, kind, id }, signal, caller) {
    const started = Date.now()
    if (kind !== 'review' && kind !== 'transport') throw new Error('Неизвестный тип запроса.')
    const context = await ctx.active(workspaceId, false)
    const { saved } = context
    const request = findAgentRequest(saved, kind, id)
    if (request.state !== 'pending' || saved.transportCreation?.requestId === id ||
        (kind === 'review' && await publisher.reviewResult(workspaceId, saved.profile, request.name, id))) {
      throw new Error('Запрос уже обрабатывается. Проверьте результат перед повтором.')
    }
    await requireBoundFocus(context, signal)
    await storage.set(storageKey(workspaceId), saveAgentRequest(saved, { ...request, state: 'declined' }))
    ports.ui.postEvent('sap.agent.changed', { workspaceId })
    const threadId = await audit?.resolveProposalThread(id) ?? caller?.threadId ?? null
    await audit?.record({
      actor: 'user',
      kind: 'dismiss',
      threadId,
      worktreeId: workspaceId,
      profile: saved.profile,
      tool: 'sap.agent.dismiss',
      operation: kind === 'transport' ? 'sap_create_transport' : 'sap_write_source',
      target: kind === 'review' ? { type: 'CLASS', name: request.name, ...(request.method ? { method: request.method } : {}) } : null,
      proposalId: id,
      decision: 'confirm',
      outcome: 'dismissed',
      durationMs: Date.now() - started
    })
    return { ok: true }
  }
  handle('sap.agent.dismiss', (input, signal, caller) => {
    sapPanel(caller)
    return dismissAgent(input, signal, caller)
  }, true)

  async function prepareAgentReview({ workspaceId, id, transport }, signal) {
    const { saved } = await ctx.active(workspaceId, false)
    const request = findAgentRequest(saved, 'review', id)
    if (request.state !== 'pending' || await publisher.reviewResult(workspaceId, saved.profile, request.name, id)) {
      throw new Error('Предложение уже обработано.')
    }
    preparedAgentReviews.delete(workspaceId)
    const preview = await publisher.prepare({ workspaceId, name: request.name, transport: request.transport ?? transport,
      requestId: id, expectedSnapshot: request }, signal)
    preparedAgentReviews.set(workspaceId, { id, preview })
    return preview
  }
  handle('sap.agent.prepareReview', prepareAgentReview, true)
  handle('sap.agent.reviewDiff', (input, signal) => openMethodReview(input, signal), true)

  async function submitAgentReview({ workspaceId, id, previewId, directPanelConfirm = false }, signal, verifyReview, caller) {
    const started = Date.now()
    const context = await ctx.active(workspaceId, false)
    const { saved } = context
    const request = findAgentRequest(saved, 'review', id)
    if (request.state !== 'pending' || await publisher.reviewResult(workspaceId, saved.profile, request.name, id)) {
      throw new Error('Предложение уже обработано.')
    }
    if (envPolicy) {
      assertEnvPolicyAllowed(await envPolicy.evaluate(context, { operation: 'sap_write_source' }, signal), { allowConfirm: true })
    }
    const result = await publisher.submit({ workspaceId, requestId: id, previewId, directPanelConfirm }, signal, verifyReview)
    try {
      await storage.set(storageKey(workspaceId), saveAgentRequest(saved, { ...request, state: 'submitted' }))
    } catch (error) {
      throw resultError(error, 'Не удалось обновить предложение агента. Проверьте журнал, SAP и CTS.')
    }
    preparedAgentReviews.delete(workspaceId)
    ports.ui.postEvent('sap.agent.changed', { workspaceId })
    const threadId = await audit?.resolveProposalThread(id) ?? caller?.threadId ?? null
    await audit?.record({
      actor: 'user',
      kind: 'publish',
      threadId,
      worktreeId: workspaceId,
      profile: saved.profile,
      tool: 'sap.agent.submitReview',
      operation: 'sap_write_source',
      target: { type: 'CLASS', name: request.name, ...(request.method ? { method: request.method } : {}) },
      proposalId: id,
      ctsReceipt: {
        ...(result?.transport ?? request.transport ? { transport: result?.transport ?? request.transport } : {}),
        ...(result?.task ? { task: result.task } : {}),
        ...(result?.sourceState ? { sourceState: result.sourceState } : {}),
        ...(result?.state ? { status: result.state } : {})
      },
      decision: 'confirm',
      outcome: result?.state === 'confirmed' ? 'confirmed' : result?.state === 'unknown' ? 'unknown' : 'ok',
      durationMs: Date.now() - started
    })
    return result
  }

  handle('sap.agent.submitReview', async (input, signal, caller) => {
    sapPanel(caller)
    if (input.previewId === undefined && input.token === undefined && input.reviewDigest === undefined) {
      requireConfirmation(input)
      const { saved } = await ctx.active(input.workspaceId, false)
      const request = findAgentRequest(saved, 'review', input.id)
      const transport = request.transport ?? input.transport
      if (!transport) throw new Error('Выберите привязанный запрос Workbench.')
      operationProgress({
        workspaceId: input.workspaceId, planId: input.id, kind: 'method',
        phase: 'starting', state: 'submitting', stepIndex: 0, totalSteps: 1,
        objectName: request.name, objectType: 'CLASS', pct: 25
      })
      try {
        const preview = await prepareAgentReview({ workspaceId: input.workspaceId, id: input.id, transport }, signal)
        const result = await submitAgentReview(
          { workspaceId: input.workspaceId, id: input.id, previewId: preview.id, directPanelConfirm: true },
          signal, undefined, caller
        )
        if (result.state === 'confirmed') {
          operationProgress({
            workspaceId: input.workspaceId, planId: input.id, kind: 'method',
            phase: 'settled', state: 'confirmed', stepIndex: 0, totalSteps: 1,
            objectName: request.name, objectType: 'CLASS', pct: 100,
            task: result.task ?? null, errorMessage: result.diagnostic ?? undefined
          })
        } else {
          operationProgress({
            workspaceId: input.workspaceId, planId: input.id, kind: 'method',
            phase: 'step_done', state: 'submitting', stepIndex: 0, totalSteps: 1,
            objectName: request.name, objectType: 'CLASS', pct: 60
          })
        }
        return result
      } catch (error) {
        operationProgress({
          workspaceId: input.workspaceId, planId: input.id, kind: 'method',
          phase: 'settled', state: 'error', stepIndex: 0, totalSteps: 1,
          objectName: request.name, objectType: 'CLASS', pct: 25,
          errorMessage: safeError(error)
        })
        throw error
      } finally {
        localCache.invalidate(input.workspaceId)
      }
    }
    const review = await panelReview(input, 'method', signal)
    try {
      const result = await submitAgentReview(input, signal, (stop) => reviews.verify(review, stop), caller)
      reviews.forget(review.token)
      return result
    } finally {
      localCache.invalidate(input.workspaceId)
    }
  }, true)

  handle('sap.agent.reconcileReview', async ({ workspaceId, id }, signal) => {
    const { saved } = await ctx.active(workspaceId, false)
    const request = findAgentRequest(saved, 'review', id)
    const prior = await publisher.reviewResult(workspaceId, saved.profile, request.name, id)
    if (!prior) throw new Error('Попытка загрузки для этого предложения не найдена.')
    try {
      const result = prior.state === 'confirmed' ? prior : await publisher.reconcile({ workspaceId, name: request.name }, signal)
      await storage.set(storageKey(workspaceId), saveAgentRequest(saved, {
        ...request, state: result.state === 'confirmed' ? 'confirmed' : 'submitted', result
      }))
      ports.ui.postEvent('sap.agent.changed', { workspaceId })
      operationProgress({
        workspaceId, planId: id, kind: 'method', phase: 'settled',
        state: result.state === 'confirmed' ? 'confirmed' : 'unknown',
        stepIndex: 0, totalSteps: 1, objectName: request.name, objectType: 'CLASS',
        pct: result.state === 'confirmed' ? 100 : 50,
        task: result.task ?? null, errorMessage: result.diagnostic ?? undefined
      })
      return result
    } catch (error) {
      operationProgress({
        workspaceId, planId: id, kind: 'method', phase: 'settled', state: 'error',
        stepIndex: 0, totalSteps: 1, objectName: request.name, objectType: 'CLASS',
        pct: 50, errorMessage: safeError(error)
      })
      throw error
    } finally {
      localCache.invalidate(workspaceId)
    }
  }, true)

  handle('sap.diff.rendered', async (input, signal, caller) => {
    diffEditor(caller)
    await reviews.recordRender(input, signal)
    return { state: 'confirmed' }
  }, true, true)

  handle('sap.diff.openSource', async (input, signal, caller) => {
    diffEditor(caller)
    const review = reviews.find(input)
    await reviews.verify(review, signal)
    const { object, path } = review.action
    if (!path || !object) throw new Error('В этом предпросмотре нет локального исходника.')
    const { files } = await repository.objectFiles({ workspaceId: review.workspaceId, object }, signal, false)
    if (![...files.files.values()].some((file) => file.path === path && file.actual)) throw staleReview()
    await requireBoundFocus(review.context, signal)
    const opened = await ports.editor.openLocalFile(review.workspaceId, path)
    if (opened?.opened !== true) throw new Error('Не удалось открыть локальный исходник.')
    return { state: 'confirmed' }
  }, false, true)

  handle('sap.diff.refresh', async (input, signal, caller) => {
    diffEditor(caller)
    const review = reviews.find(input)
    const { workspaceId } = review
    const { kind, id, requestId, object, path, transport, filename } = review.action
    try {
      await requireBoundFocus(review.context, signal)
    } catch {
      signal?.throwIfAborted()
      throw staleReview()
    }
    if (kind === 'operation') {
      await openOperationDiff({ workspaceId, id, refresh: true }, signal)
    } else if (kind === 'method') {
      const preview = requestId ? await prepareAgentReview({ workspaceId, id: requestId, transport }, signal)
        : await publisher.prepare({ workspaceId, name: object.name, transport }, signal)
      await openMethodReview({ workspaceId, id: requestId, previewId: preview.id }, signal, filename)
    } else if (kind === 'source') {
      const preview = await sourcePublisher.prepare({ workspaceId, path, transport }, signal)
      await openSourceReview({ workspaceId, previewId: preview.id }, signal, filename)
    } else {
      await repository.openObjectDiff({ workspaceId, object }, signal)
    }
    return { state: 'confirmed' }
  }, true, true)

  async function rejectReview(review, signal, caller) {
    const { workspaceId } = review
    const { kind, id, previewId, requestId } = review.action
    if (kind === 'operation') {
      const context = await ctx.active(workspaceId, false)
      if (await operations.reviewDigest(context, id) !== review.reviewDigest) throw staleReview()
      await dismissOperation({ workspaceId, id }, signal, caller)
      return { state: 'dismissed' }
    }
    if (kind === 'method') {
      const args = { workspaceId, previewId, requestId }
      if (publisher.reviewPreview(args).stamp !== review.reviewDigest) throw staleReview()
      if (requestId) {
        await dismissAgent({ workspaceId, kind: 'review', id }, signal, caller)
        preparedAgentReviews.delete(workspaceId)
      }
      publisher.discard(args)
    } else {
      const args = { workspaceId, previewId }
      if (sourcePublisher.reviewDigest(args) !== review.reviewDigest) throw staleReview()
      sourcePublisher.discard(args)
    }
    return { state: 'rejected' }
  }

  async function approveReview(review, signal, caller) {
    requireCompleteReview(review)
    const { workspaceId } = review
    const { kind, id, previewId, requestId } = review.action
    const verify = (stop) => reviews.verify(review, stop)
    let result
    if (kind === 'operation') {
      result = await confirmOperation({ workspaceId, id }, signal, review, caller)
    } else if (kind === 'method') {
      const args = { workspaceId, previewId, requestId }
      if (publisher.reviewPreview(args).stamp !== review.reviewDigest) throw staleReview()
      result = requestId ? await submitAgentReview({ ...args, id }, signal, verify, caller)
        : await publisher.submit(args, signal, verify)
    } else {
      const args = { workspaceId, previewId }
      if (sourcePublisher.reviewDigest(args) !== review.reviewDigest) throw staleReview()
      result = await sourcePublisher.submit(args, signal, verify)
    }
    const state = reviewOutcomeState(result.state)
    const message = result.diagnostic ?? result.error?.message
    const stepWithTask = result.steps?.find((step) => step.result?.task ?? step.result?.write?.task)
    const task = result.task ?? result.result?.task ?? result.result?.write?.task ??
      stepWithTask?.result?.task ?? stepWithTask?.result?.write?.task
    return {
      state,
      ...(message ? { message } : {}),
      ...(Number.isInteger(result.failedStepIndex) ? { failedStepIndex: result.failedStepIndex } : {}),
      ...(typeof task === 'string' && task ? { task } : {})
    }
  }

  function decideInEditor(decide) {
    return async (input, signal, caller) => {
      diffEditor(caller)
      requireConfirmation(input)
      const review = reviews.find(input)
      if (review.action.kind === 'object') throw new Error('Для этого сравнения нет запроса на запись в SAP.')
      reviews.requireRenderedDigest(review, input.renderedDigest)
      await reviews.verify(review, signal)
      const result = await decide(review, signal, caller)
      reviews.forget(review.token)
      return result
    }
  }
  handle('sap.diff.approve', decideInEditor(approveReview), true, true)
  handle('sap.diff.reject', decideInEditor(rejectReview), true, true)

  return { dismissAgent, prepareAgentReview, submitAgentReview }
}
