import { randomUUID } from 'node:crypto'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { formatLocalAbapFiles } from '../abap/local-format.mjs'
import { saveDiffSnapshot } from '../git/diff.mjs'
import { scanCollisions } from '../git/collision-radar.mjs'
import { applyLocalRollback, planLocalRollback, staleRollback } from '../git/local-rollback.mjs'
import {
  listLocalChanges, listObjectGitChanges, listUncommittedObjects, saveLocalDiff, saveObjectGitDiff
} from '../git/local-changes.mjs'
import { mergeWithSap } from '../git/merge3.mjs'
import { findAgentRequest, saveAgentRequest } from '../sap/agent-requests.mjs'
import { credentialTextGuard } from '../sap/sap-diagnostics.mjs'
import { profileCredentials, readSap } from '../sap/sap.mjs'
import { resultError, staleReview } from '../sap/review-provenance.mjs'
import { sameRoute, storageKey } from '../sap/sap-route.mjs'
import { reviewOutcomeState } from './rpc.mjs'

export function createLocalPublishReviews({
  ports, config = DEFAULT_CORE_CONFIG, handle, guards, ctx, settings, operations, publisher, sourcePublisher,
  repository, reviews, rollbackPreviews, preparedAgentReviews, openOperationDiff, confirmOperation, dismissOperation,
  panelReview
}) {
  const { sapPanel, diffEditor, requireConfirmation, requireCompleteReview } = guards
  const storage = ports.storage
  const requireSapFocus = ctx.requireSapFocus
  const requireBoundFocus = ctx.requireBoundFocus

  handle('sap.local.list', async ({ workspaceId, offset, object, selection, otherOffset, committedOffset }, signal) => {
    const context = await ctx.active(workspaceId, false)
    if (Object.keys(context.saved.baselines ?? {}).some((key) => key.includes(':/'))) {
      const profile = (await settings.load()).profiles.get(context.saved.profile.id)
      if (profile && sameRoute(profile, context.saved.profile)) context.namespaceProfile = profile
    }
    const checkpoints = await ctx.publicationCheckpoints(context, workspaceId, { object })
    const { candidates, ...local } = await listLocalChanges(context, offset, signal, object, selection, otherOffset, {
      committedOffset, checkpoints, methodSnapshot: (checkpoint) => publisher.localSnapshot(context, checkpoint, signal)
    }, config)
    const files = [...local.files, ...(local.other?.files ?? []), ...(local.committed?.files ?? []), ...candidates]
    const [publication, reports] = await Promise.all([
      publisher.overview(workspaceId, context, files, signal),
      sourcePublisher.overview(workspaceId, context, files, signal)
    ])
    const selectable = publication.enabled ? candidates.filter(({ object, publication: localState }) => {
      const states = [reports.sources[object], publication.classes[object]]
      const state = localState ?? states.find(Boolean)
      return !states.some((item) => item === 'pending' || item === 'other-worktree') && (!state || state === 'edited')
    }) : []
    await requireSapFocus(workspaceId)
    return { ...local, ...publication, ...reports, selectable }
  })
  handle('sap.local.merge', async ({ workspaceId, path }, signal, caller) => {
    sapPanel(caller)
    const context = await ctx.active(workspaceId)
    const credentials = await profileCredentials(context.profile)
    return mergeWithSap(context, { path }, signal, {
      readSap: (loaded, tool, args, stop) => readSap(loaded.executable, loaded.profile, tool, args, stop, loaded.timeoutMs),
      verifyFocus: () => requireBoundFocus(context, signal),
      hasCredentialText: credentialTextGuard(credentials),
      config
    })
  }, true)
  handle('sap.collisions', async ({ workspaceId }, signal, caller) => {
    sapPanel(caller)
    const context = await ctx.active(workspaceId, false)
    const result = await scanCollisions(context, {
      listWorkspaces: () => ports.workspace.listWorkspaces(),
      storage,
      publicationCheckpoints: (workspace, saved) => ctx.publicationCheckpoints({ workspace, saved }, workspace.id)
    }, signal, config)
    await requireSapFocus(workspaceId)
    return result
  })
  handle('sap.local.rollback.preview', async ({ workspaceId }, signal) => {
    rollbackPreviews.delete(workspaceId)
    const plan = await planLocalRollback(await ctx.active(workspaceId, false), signal, config)
    await requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    const files = plan.files.map(({ path, action }) => ({ path, action }))
    if (!files.length) return { id: null, files }
    const id = randomUUID()
    rollbackPreviews.set(workspaceId, { id, fingerprint: plan.fingerprint })
    return { id, files }
  }, true)
  handle('sap.local.rollback.apply', async ({ workspaceId, previewId }, signal) => {
    const rollbackPreview = rollbackPreviews.get(workspaceId)
    if (!rollbackPreview || rollbackPreview.id !== previewId) {
      throw new Error('Откройте новый предпросмотр отката для текущего SAP-worktree.')
    }
    const { fingerprint } = rollbackPreview
    rollbackPreviews.delete(workspaceId)
    const plan = await planLocalRollback(await ctx.active(workspaceId, false), signal, config)
    if (plan.fingerprint !== fingerprint) throw new Error(staleRollback)
    await requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    return applyLocalRollback(plan)
  }, true)
  handle('sap.local.format', async ({ workspaceId, paths, write = false, indentSize = 2, keywordCase = 'preserve', includeDiff = false }, signal) => {
    const context = await ctx.active(workspaceId, false)
    return formatLocalAbapFiles(context.workspace.path, { paths, write, indentSize, keywordCase, includeDiff }, {
      verifyScope: () => requireSapFocus(workspaceId),
      signal,
      locale: 'ru',
      config
    })
  }, true)
  handle('sap.local.diff', async ({ workspaceId, path, side }, signal) => {
    const context = await ctx.active(workspaceId, false)
    const checkpoint = side === 'published' ? (await ctx.publicationCheckpoints(context, workspaceId, { path })).get(path) : null
    const snapshot = await saveLocalDiff(context, { path, side }, signal, {
      checkpoint, recover: (entry) => (entry.kind === 'method' ? publisher : sourcePublisher).recoverSnapshot(workspaceId, entry, signal)
    }, config)
    await requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    await ports.editor.openSapView({ workspaceId, viewKind: 'diff', snapshotPath: snapshot })
    return { path: snapshot }
  })
  handle('sap.local.uncommitted', async ({ workspaceId }, signal) => {
    const objects = await listUncommittedObjects(await ctx.active(workspaceId, false), signal)
    await requireSapFocus(workspaceId)
    return { objects }
  })
  handle('sap.local.objectChanges', async ({ workspaceId }, signal) => {
    const context = await ctx.active(workspaceId, false)
    const checkpoints = await ctx.publicationCheckpoints(context, workspaceId)
    const changes = await listObjectGitChanges(context, signal, {
      checkpoints, methodSnapshot: (checkpoint) => publisher.localSnapshot(context, checkpoint, signal)
    }, config)
    await requireSapFocus(workspaceId)
    return changes
  })
  handle('sap.local.objectDiff', async ({ workspaceId, object }, signal) => {
    const snapshot = await saveObjectGitDiff(await ctx.active(workspaceId, false), object, signal, config)
    await requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    await ports.editor.openSapView({ workspaceId, viewKind: 'diff', snapshotPath: snapshot })
    return { path: snapshot }
  })
  handle('sap.publish.prepare', ({ workspaceId, name, transport }, signal) =>
    publisher.prepare({ workspaceId, name, transport }, signal), true)
  handle('sap.publish.submit', ({ workspaceId, previewId, requestId }, signal, caller) => {
    sapPanel(caller)
    if (requestId !== undefined) throw new Error('Подтвердите предложение агента в Diff SAP.')
    return publisher.submit({ workspaceId, previewId }, signal)
  }, true)
  handle('sap.publish.reconcile', publisher.reconcile, true)
  handle('sap.source.prepare', sourcePublisher.prepare, true)
  handle('sap.source.submit', (input, signal, caller) => {
    sapPanel(caller)
    return sourcePublisher.submit(input, signal)
  }, true)
  handle('sap.source.reconcile', sourcePublisher.reconcile, true)
  async function openSourceReview({ workspaceId, previewId }, signal, filename) {
    const context = await ctx.active(workspaceId, false)
    const { target, transport, reviewDigest, before, ...diff } = await sourcePublisher.reviewPreview({ workspaceId, previewId }, signal)
    const { path } = diff.localSource
    filename ??= 'publish-source-' + previewId
    const action = { kind: 'source', id: previewId, previewId, object: target, path, transport, filename }
    const approval = await ctx.approvalMetadata(context, 'source', previewId, transport, {
      canApprove: diff.fileChanges.some(({ status }) => status === 'modified') && /^@@ /m.test(diff.patch),
      syntaxSummary: 'Проверка синтаксиса пройдена.'
    })
    return reviews.open(context, action, reviewDigest, (identity) => saveDiffSnapshot(context.workspace.path, target,
      context.saved.profile, diff, signal, { ...identity, approval, filename, before, after: 'К загрузке' }, config), signal)
  }
  async function openMethodReview({ workspaceId, id, previewId }, signal, filename) {
    const context = await ctx.active(workspaceId, false)
    if (id) {
      const request = findAgentRequest(context.saved, 'review', id)
      const review = preparedAgentReviews.get(workspaceId)
      if (request.state !== 'pending' || review?.id !== id || review.preview.id !== previewId) throw staleReview()
    }
    const { method, name, transport, stamp, from, diff } = publisher.reviewPreview({ workspaceId, previewId, requestId: id })
    const object = { type: 'CLASS', name }
    const path = await ctx.reviewSourcePath(context, object, signal)
    filename ??= 'publish-method-' + (id ?? previewId)
    const action = { kind: 'method', id: id ?? previewId, requestId: id, previewId, transport, object, path, filename }
    const approval = await ctx.approvalMetadata(context, 'method', action.id, transport, {
      canApprove: /^@@ /m.test(diff.patch), syntaxSummary: 'Проверка синтаксиса пройдена.'
    })
    return reviews.open(context, action, stamp, (identity) => saveDiffSnapshot(context.workspace.path, { ...object, method },
      context.saved.profile, { ...diff, localSource: { path } }, signal, {
        ...identity, approval, filename, title: `${name} · ${method}`, before: from, after: 'К загрузке'
      }, config), signal)
  }
  handle('sap.source.diff', (input, signal) => openSourceReview(input, signal), true)
  handle('sap.publish.diff', (input, signal) => openMethodReview(input, signal), true)

  // Agent review proposals
  async function dismissAgent({ workspaceId, kind, id }, signal) {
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
  }
  handle('sap.agent.dismiss', (input, signal, caller) => {
    sapPanel(caller)
    return dismissAgent(input, signal)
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
  async function submitAgentReview({ workspaceId, id, previewId }, signal, verifyReview) {
    const { saved } = await ctx.active(workspaceId, false)
    const request = findAgentRequest(saved, 'review', id)
    if (request.state !== 'pending' || await publisher.reviewResult(workspaceId, saved.profile, request.name, id)) {
      throw new Error('Предложение уже обработано.')
    }
    const result = await publisher.submit({ workspaceId, requestId: id, previewId }, signal, verifyReview)
    try {
      await storage.set(storageKey(workspaceId), saveAgentRequest(saved, { ...request, state: 'submitted' }))
    } catch (error) {
      throw resultError(error, 'Не удалось обновить предложение агента. Проверьте журнал, SAP и CTS.')
    }
    preparedAgentReviews.delete(workspaceId)
    ports.ui.postEvent('sap.agent.changed', { workspaceId })
    return result
  }
  handle('sap.agent.submitReview', async (input, signal, caller) => {
    sapPanel(caller)
    const review = await panelReview(input, 'method', signal)
    const result = await submitAgentReview(input, signal, (stop) => reviews.verify(review, stop))
    reviews.forget(review.token)
    return result
  }, true)
  handle('sap.agent.reconcileReview', async ({ workspaceId, id }, signal) => {
    const { saved } = await ctx.active(workspaceId, false)
    const request = findAgentRequest(saved, 'review', id)
    const prior = await publisher.reviewResult(workspaceId, saved.profile, request.name, id)
    if (!prior) throw new Error('Попытка загрузки для этого предложения не найдена.')
    const result = prior.state === 'confirmed' ? prior : await publisher.reconcile({ workspaceId, name: request.name }, signal)
    await storage.set(storageKey(workspaceId), saveAgentRequest(saved, {
      ...request, state: result.state === 'confirmed' ? 'confirmed' : 'submitted', result
    }))
    ports.ui.postEvent('sap.agent.changed', { workspaceId })
    return result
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

  async function rejectReview(review, signal) {
    const { workspaceId } = review
    const { kind, id, previewId, requestId } = review.action
    if (kind === 'operation') {
      const context = await ctx.active(workspaceId, false)
      if (await operations.reviewDigest(context, id) !== review.reviewDigest) throw staleReview()
      await dismissOperation({ workspaceId, id }, signal)
      return { state: 'dismissed' }
    }
    if (kind === 'method') {
      const args = { workspaceId, previewId, requestId }
      if (publisher.reviewPreview(args).stamp !== review.reviewDigest) throw staleReview()
      if (requestId) {
        await dismissAgent({ workspaceId, kind: 'review', id }, signal)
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

  async function approveReview(review, signal) {
    requireCompleteReview(review)
    const { workspaceId } = review
    const { kind, id, previewId, requestId } = review.action
    const verify = (stop) => reviews.verify(review, stop)
    let result
    if (kind === 'operation') {
      result = await confirmOperation({ workspaceId, id }, signal, review)
    } else if (kind === 'method') {
      const args = { workspaceId, previewId, requestId }
      if (publisher.reviewPreview(args).stamp !== review.reviewDigest) throw staleReview()
      result = requestId ? await submitAgentReview({ ...args, id }, signal, verify)
        : await publisher.submit(args, signal, verify)
    } else {
      const args = { workspaceId, previewId }
      if (sourcePublisher.reviewDigest(args) !== review.reviewDigest) throw staleReview()
      result = await sourcePublisher.submit(args, signal, verify)
    }
    const state = reviewOutcomeState(result.state)
    const message = result.diagnostic ?? result.error?.message
    return { state, ...(message ? { message } : {}) }
  }

  function decideInEditor(decide) {
    return async (input, signal, caller) => {
      diffEditor(caller)
      requireConfirmation(input)
      const review = reviews.find(input)
      if (review.action.kind === 'object') throw new Error('Для этого сравнения нет запроса на запись в SAP.')
      reviews.requireRenderedDigest(review, input.renderedDigest)
      await reviews.verify(review, signal)
      const result = await decide(review, signal)
      reviews.forget(review.token)
      return result
    }
  }
  handle('sap.diff.approve', decideInEditor(approveReview), true, true)
  handle('sap.diff.reject', decideInEditor(rejectReview), true, true)

  return { openSourceReview, openMethodReview, dismissAgent, prepareAgentReview, submitAgentReview }
}
