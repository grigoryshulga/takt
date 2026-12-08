import { randomUUID } from 'node:crypto'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { formatLocalAbapFiles } from '../abap/local-format.mjs'
import { saveDiffSnapshot } from '../git/diff.mjs'
import { scanCollisions } from '../git/collision-radar.mjs'
import { baselinesByPath } from '../git/local-git.mjs'
import { applyLocalRollback, planLocalRollback, staleRollback } from '../git/local-rollback.mjs'
import {
  digest, listLocalChanges, listObjectGitChanges, listUncommittedObjects, saveLocalDiff, saveObjectGitDiff
} from '../git/local-changes.mjs'
import { mergeWithSap } from '../git/merge3.mjs'
import { findAgentRequest } from '../sap/agent-requests.mjs'
import { credentialTextGuard } from '../sap/sap-diagnostics.mjs'
import { assertEnvPolicyAllowed } from '../sap/sap-operation-rules.mjs'
import { profileCredentials, readSap } from '../sap/sap.mjs'
import { staleReview } from '../sap/review-provenance.mjs'
import { sameRoute } from '../sap/sap-route.mjs'

const trackedBaselinePaths = (saved) => [...baselinesByPath(saved?.baselines).keys()]

export function createLocalPublishReviews({
  ports, config = DEFAULT_CORE_CONFIG, handle, guards, ctx, settings, publisher, sourcePublisher,
  reviews, rollbackPreviews, preparedAgentReviews, localCache, audit, envPolicy
}) {
  const { sapPanel } = guards
  const storage = ports.storage
  const requireSapFocus = ctx.requireSapFocus
  const requireBoundFocus = ctx.requireBoundFocus

  handle('sap.local.list', async ({ workspaceId, offset, object, selection, otherOffset, committedOffset, force }, signal) => {
    const context = await ctx.active(workspaceId, false)
    if (Object.keys(context.saved.baselines ?? {}).some((key) => key.includes(':/'))) {
      const profile = (await settings.load()).profiles.get(context.saved.profile.id)
      if (profile && sameRoute(profile, context.saved.profile)) context.namespaceProfile = profile
    }
    const checkpoints = await ctx.publicationCheckpoints(context, workspaceId, { object })
    const checkpointsKey = digest([...checkpoints])
    const snapshotSavedDigest = digest([context.saved.profile, context.saved.baselines ?? null, context.saved.forkCommit ?? null])
    const snapshotStamp = await localCache.worktreeStamp(
      context.workspace.path, `${snapshotSavedDigest}:${checkpointsKey}`, trackedBaselinePaths(context.saved)
    )
    const listKey = digest([
      offset ?? 0, object ?? '', selection ?? null, otherOffset ?? null, committedOffset ?? null,
      checkpointsKey, Boolean(context.namespaceProfile)
    ])
    const payload = await localCache.getOrLoad('localList', workspaceId, listKey,
      { stamp: snapshotStamp, force: force === true }, async (stop) => {
        const { candidates, ...local } = await listLocalChanges(context, offset, stop, object, selection, otherOffset, {
          committedOffset, checkpoints, methodSnapshot: (checkpoint) => publisher.localSnapshot(context, checkpoint, stop),
          cache: localCache, cacheKey: checkpointsKey, stamp: snapshotStamp, force: force === true
        }, config)
        const files = [...local.files, ...(local.other?.files ?? []), ...(local.committed?.files ?? []), ...candidates]
        const [publication, reports] = await Promise.all([
          publisher.overview(workspaceId, context, files, stop),
          sourcePublisher.overview(workspaceId, context, files, stop)
        ])
        const selectable = publication.enabled ? candidates.filter(({ object, publication: localState }) => {
          const states = [reports.sources[object], publication.classes[object]]
          const state = localState ?? states.find(Boolean)
          return !states.some((item) => item === 'pending' || item === 'other-worktree') && (!state || state === 'edited')
        }) : []
        return { ...local, ...publication, ...reports, selectable }
      }, signal)
    await requireSapFocus(workspaceId)
    return payload
  })

  handle('sap.local.merge', async ({ workspaceId, path }, signal, caller) => {
    sapPanel(caller)
    const context = await ctx.active(workspaceId)
    const credentials = await profileCredentials(context.profile)
    try {
      return await mergeWithSap(context, { path }, signal, {
        readSap: (loaded, tool, args, stop) => readSap(loaded.executable, loaded.profile, tool, args, stop, loaded.timeoutMs),
        verifyFocus: () => requireBoundFocus(context, signal),
        hasCredentialText: credentialTextGuard(credentials),
        config
      })
    } finally {
      localCache.invalidate(workspaceId, context.workspace.path)
    }
  }, true)

  handle('sap.collisions', async ({ workspaceId, force }, signal, caller) => {
    sapPanel(caller)
    const context = await ctx.active(workspaceId, false)
    const savedDigest = digest([context.saved.profile, context.saved.baselines ?? null])
    const stamp = await localCache.worktreeStamp(context.workspace.path, savedDigest, trackedBaselinePaths(context.saved))
    const result = await localCache.getOrLoad('collisions', workspaceId, savedDigest, { stamp, force: force === true },
      (stop) => scanCollisions(context, {
        listWorkspaces: () => ports.workspace.listWorkspaces(),
        storage,
        publicationCheckpoints: (workspace, saved) => ctx.publicationCheckpoints({ workspace, saved }, workspace.id),
        localCache,
        force: force === true
      }, stop, config), signal)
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
    const context = await ctx.active(workspaceId, false)
    const plan = await planLocalRollback(context, signal, config)
    if (plan.fingerprint !== fingerprint) throw new Error(staleRollback)
    await requireSapFocus(workspaceId)
    signal?.throwIfAborted()
    try {
      return await applyLocalRollback(plan)
    } finally {
      localCache.invalidate(workspaceId, context.workspace.path)
    }
  }, true)

  handle('sap.local.format', async ({ workspaceId, paths, write = false, indentSize = 2, keywordCase = 'preserve', includeDiff = false }, signal) => {
    const context = await ctx.active(workspaceId, false)
    try {
      return await formatLocalAbapFiles(context.workspace.path, { paths, write, indentSize, keywordCase, includeDiff }, {
        verifyScope: () => requireSapFocus(workspaceId),
        signal,
        locale: 'ru',
        config
      })
    } finally {
      if (write) localCache.invalidate(workspaceId, context.workspace.path)
    }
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

  handle('sap.local.objectChanges', async ({ workspaceId, force }, signal) => {
    const context = await ctx.active(workspaceId, false)
    const checkpoints = await ctx.publicationCheckpoints(context, workspaceId)
    const checkpointsKey = digest([...checkpoints])
    const snapshotSavedDigest = digest([context.saved.profile, context.saved.baselines ?? null, context.saved.forkCommit ?? null])
    const snapshotStamp = await localCache.worktreeStamp(
      context.workspace.path, `${snapshotSavedDigest}:${checkpointsKey}`, trackedBaselinePaths(context.saved)
    )
    const changes = await localCache.getOrLoad('objectChanges', workspaceId, checkpointsKey,
      { stamp: snapshotStamp, force: force === true },
      (stop) => listObjectGitChanges(context, stop, {
        checkpoints, methodSnapshot: (checkpoint) => publisher.localSnapshot(context, checkpoint, stop),
        cache: localCache, cacheKey: checkpointsKey, stamp: snapshotStamp, force: force === true
      }, config), signal)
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
  handle('sap.publish.submit', async ({ workspaceId, previewId, requestId }, signal, caller) => {
    sapPanel(caller)
    if (requestId !== undefined) throw new Error('Подтвердите предложение агента в Diff SAP.')
    const started = Date.now()
    const context = await ctx.active(workspaceId, false)
    if (envPolicy) {
      assertEnvPolicyAllowed(await envPolicy.evaluate(context, { operation: 'sap_write_source' }, signal), { allowConfirm: true })
    }
    try {
      const result = await publisher.submit({ workspaceId, previewId }, signal)
      await audit?.record({
        actor: 'user',
        kind: 'publish',
        threadId: caller?.threadId ?? null,
        worktreeId: workspaceId,
        profile: context.saved?.profile,
        tool: 'sap.publish.submit',
        operation: 'sap_write_source',
        target: result?.name ? { type: 'CLASS', name: result.name, ...(result.method ? { method: result.method } : {}) } : null,
        ctsReceipt: {
          ...(result?.transport ? { transport: result.transport } : {}),
          ...(result?.task ? { task: result.task } : {}),
          ...(result?.state ? { status: result.state } : {})
        },
        decision: 'confirm',
        outcome: result?.state === 'confirmed' ? 'confirmed' : result?.state === 'unknown' ? 'unknown' : 'ok',
        durationMs: Date.now() - started
      })
      return result
    } finally {
      localCache.invalidate(workspaceId)
    }
  }, true)
  handle('sap.publish.reconcile', async (input, signal) => {
    try {
      return await publisher.reconcile(input, signal)
    } finally {
      localCache.invalidate(input.workspaceId)
    }
  }, true)
  handle('sap.source.prepare', sourcePublisher.prepare, true)
  handle('sap.source.submit', async (input, signal, caller) => {
    sapPanel(caller)
    const started = Date.now()
    const context = await ctx.active(input.workspaceId, false)
    if (envPolicy) {
      assertEnvPolicyAllowed(await envPolicy.evaluate(context, { operation: 'sap_write_source' }, signal), { allowConfirm: true })
    }
    try {
      const result = await sourcePublisher.submit(input, signal)
      await audit?.record({
        actor: 'user',
        kind: 'publish',
        threadId: caller?.threadId ?? null,
        worktreeId: input.workspaceId,
        profile: context.saved?.profile,
        tool: 'sap.source.submit',
        operation: 'sap_write_source',
        target: result?.name ? { type: result.type ?? null, name: result.name } : null,
        ctsReceipt: {
          ...(result?.transport ? { transport: result.transport } : {}),
          ...(result?.task ? { task: result.task } : {}),
          ...(result?.state ? { status: result.state } : {})
        },
        decision: 'confirm',
        outcome: result?.state === 'confirmed' ? 'confirmed' : result?.state === 'unknown' ? 'unknown' : 'ok',
        durationMs: Date.now() - started
      })
      return result
    } finally {
      localCache.invalidate(input.workspaceId)
    }
  }, true)
  handle('sap.source.reconcile', async (input, signal) => {
    try {
      return await sourcePublisher.reconcile(input, signal)
    } finally {
      localCache.invalidate(input.workspaceId)
    }
  }, true)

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

  return { openSourceReview, openMethodReview }
}
