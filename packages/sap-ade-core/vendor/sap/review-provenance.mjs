import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { diffSuffix } from '../ui-models/diff-document.mjs'

export const staleReview = (message = 'Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP.') =>
  Object.assign(new Error(message), { reviewState: 'stale' })

export function resultError(error, message) {
  return Object.assign(new Error(message, { cause: error }), { reviewState: 'unknown' })
}

/** Builds the panel/editor caller check bound to one host name. */
export function createCallerGuard(hostName = 'Orca') {
  return function guard(caller, surface, ...contributions) {
    if (caller?.surface !== surface || !contributions.includes(caller.contributionId)) {
      throw new Error(`Подтвердите действие в предназначенном для него окне ${hostName}.`)
    }
  }
}

export function requireReviewCaller(caller, surface, ...contributions) {
  const trailing = contributions.at(-1)
  if (trailing && typeof trailing === 'object') {
    return createCallerGuard(trailing.hostName ?? 'Orca')(caller, surface, ...contributions.slice(0, -1))
  }
  return createCallerGuard()(caller, surface, ...contributions)
}

export function createReviewProvenance({ openEditor, requireBoundFocus }) {
  const reviews = new Map()

  function find({ workspaceId, token, reviewDigest }) {
    const review = reviews.get(token)
    if (!review || review.workspaceId !== workspaceId || review.reviewDigest !== reviewDigest ||
        review.expires <= Date.now()) throw staleReview()
    return review
  }

  async function verify(review, signal) {
    let file
    try {
      find(review)
      if (await realpath(review.context.workspace.path) !== review.root ||
          await realpath(review.snapshot) !== review.snapshot || !(await lstat(review.snapshot)).isFile()) throw staleReview()
      file = await open(review.snapshot, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
      const status = await file.stat()
      if (!status.isFile() || status.size !== review.contentBytes) throw staleReview()
      const hash = createHash('sha256')
      for await (const bytes of file.createReadStream({ end: review.contentBytes, signal, autoClose: false })) hash.update(bytes)
      if (hash.digest('hex') !== review.contentDigest || (await file.stat()).size !== review.contentBytes) throw staleReview()
    } catch (error) {
      signal?.throwIfAborted()
      if (error?.reviewState === 'stale') throw error
      if (error && typeof error.code === 'string' && ['ENOENT', 'ENOTDIR', 'ELOOP', 'EINVAL'].includes(error.code)) {
        throw staleReview()
      }
      throw error
    } finally {
      await file?.close()
    }
    await requireBoundFocus(review.context, signal)
    find(review)
  }

  function requireRenderedDigest(review, digest) {
    if (digest !== review.contentDigest) throw staleReview()
  }

  return {
    async open(context, action, reviewDigest, write, signal) {
      const { workspace, saved } = context
      const workspaceId = workspace.id
      const { id, baseUrl, system, client } = saved.profile
      const bound = { workspace, saved: { profile: { id, baseUrl, system, client } } }
      const root = await realpath(workspace.path)
      await requireBoundFocus(bound, signal)
      const token = randomUUID()
      const { path, contentDigest, contentBytes, approval } = await write({ workspaceId, token, reviewDigest })
      const snapshot = join(root, path)
      if (!path.endsWith(diffSuffix)) throw new Error('Не удалось записать снимок Diff SAP.')
      await requireBoundFocus(bound, signal)
      const opened = await openEditor(workspaceId, path)
      if (opened?.opened !== true) throw new Error('Не удалось открыть снимок в Diff SAP.')
      await requireBoundFocus(bound, signal)
      for (const [key, review] of reviews) {
        if (review.snapshot === snapshot || review.expires <= Date.now()) reviews.delete(key)
      }
      reviews.set(token, { workspaceId, token, reviewDigest, action, context: bound, root, snapshot, contentDigest,
        contentBytes, canApprove: approval?.canApprove === true, expires: Date.now() + 10 * 60_000 })
      if (reviews.size > 100) reviews.delete(reviews.keys().next().value)
      return { path, token, reviewDigest, canApprove: approval?.canApprove === true }
    },
    find,
    verify,
    requireRenderedDigest,
    async recordRender(input, signal) {
      const review = find(input)
      review.rendered = false
      requireRenderedDigest(review, input.renderedDigest)
      await verify(review, signal)
      review.rendered = true
    },
    async verifyPanel(review, signal) {
      if (review.rendered !== true) throw staleReview('Сначала откройте и проверьте полное сравнение в Diff SAP.')
      await verify(review, signal)
    },
    forget: (token) => reviews.delete(token),
    resetWorkspace(workspaceId) {
      for (const [token, review] of reviews) if (review.workspaceId === workspaceId) reviews.delete(token)
    }
  }
}
