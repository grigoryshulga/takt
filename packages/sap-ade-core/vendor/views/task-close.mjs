import { operationObject } from '../sap/sap-operation-outcome.mjs'
import { digest, taskClosureFiles } from '../git/local-changes.mjs'
import { destinationDigest, destinationOfRecord } from '../sap/sap-route.mjs'
import {
  attemptObject, coalesceConfirmedReceipts, collectPublishedReceipts, findPublishedLocalPaths, receiptTime,
  resolveInactiveDrafts
} from '../sap/sap-receipt.mjs'

const prefix = 'sap-task-outcome-'
const outcomeId = /^[a-f0-9]{64}$/

export function createTaskClosure({ storage, load, requireFocus, methods, sources, operations }) {
  const previews = new Map()

  async function inspect(workspaceId, allowDrafts, signal) {
    const context = await load(workspaceId, false)
    const { workspace, saved } = context
    const { head, base, files } = await taskClosureFiles(context, signal)
    const [{ attempts, classes }, { sourceAttempts }, journal] = await Promise.all([
      methods.overview(workspaceId, context, files, signal),
      sources.overview(workspaceId, context, files, signal),
      operations?.listForClosure(workspaceId) ?? { active: [], confirmed: [] }
    ])

    const blockers = []
    if (!base) blockers.push('Не удалось установить начальный коммит worktree из привязки или reflog.')
    if (saved.transportCreation) blockers.push('Сверьте результат создания транспорта с CTS.')
    for (const request of saved.agentRequests ?? []) {
      if (request.state !== 'pending' && request.state !== 'submitted') continue
      if (request.kind === 'review' &&
          (await methods.reviewResult(workspaceId, saved.profile, request.name, request.id))?.state === 'confirmed') continue
      blockers.push(request.kind === 'transport' ? 'Обработайте предложение о создании транспорта.' : `Завершите ревью ${request.name}.`)
    }

    const boundDestination = saved.profile.baseUrl ? destinationDigest(saved.profile) : null
    const onBoundDestination = (record) => boundDestination !== null && destinationOfRecord(record) === boundDestination
    const { resolutionFor } = resolveInactiveDrafts(journal.confirmed)
    const publications = collectPublishedReceipts({
      operationReceipts: journal.confirmed, sourceAttempts, isOnBoundDestination: onBoundDestination, resolutionFor
    })
    const publishedPaths = await findPublishedLocalPaths(files, publications, {
      baselines: context.saved.baselines, context, signal
    })
    const remaining = files.flatMap(({ path, object, separateIndex }) => {
      if (separateIndex) return [{ path, reason: 'Проверьте отдельные изменения в индексе Git.' }]
      const published = classes[object] === 'published' || publishedPaths.has(path)
      if (published) return []
      return [{ path, reason: object ? 'Локальная версия не подтверждена журналом SAP.' : 'Сохраните нужные локальные изменения в Git.' }]
    })

    const outcomes = []
    const drafts = []
    const { entries: confirmedAttempts } = coalesceConfirmedReceipts({
      methodAttempts: attempts, sourceAttempts, operationReceipts: journal.confirmed
    })
    for (const attempt of confirmedAttempts) {
      const { name, task, transport, state } = attempt
      const object = attemptObject(attempt)
      if (state !== 'confirmed' || !task) {
        blockers.push(`Сверьте ${object} с SAP и CTS.`)
        continue
      }
      let sourceState = 'ACTIVE'
      if (attempt.type === 'FUNCTION') {
        const active = await sources.verifyActivation(workspaceId, name, signal).catch(() => false)
        signal?.throwIfAborted()
        const attemptAt = receiptTime(attempt.confirmedAt)
        const resolution = resolutionFor({ route: attempt.route, target: { type: 'FUNCTION', name } }, attempt.etag)
        if (!active && attemptAt > 0 && resolution?.kind === 'reverted' && resolution.time >= attemptAt) {
          sourceState = 'REVERTED'
        } else if (!active) {
          drafts.push(object)
          sourceState = 'INACTIVE'
        }
      }
      outcomes.push({ object, transport, task, sourceState, checks: { source: true, syntax: true, cts: true } })
    }
    for (const plan of journal.active) {
      blockers.push(`Завершите операцию SAP ${plan.name} (${operationObject(plan)}, ${plan.state}).`)
    }
    for (const { target, etag, expectedEtag, profileId, updatedAt, identity, ...record } of journal.confirmed) {
      const draft = record.sourceState === 'INACTIVE'
      const updated = receiptTime(updatedAt)
      const resolution = draft && etag ? resolutionFor({ ...record, target }, etag) : null
      const resolved = draft && updated > 0 && resolution && resolution.time >= updated
      if (draft && !resolved) drafts.push(record.object)
      outcomes.push(draft ? { ...record, sourceState: resolved
        ? resolution.kind === 'reverted' ? 'REVERTED' : 'ACTIVE' : 'INACTIVE' } : record)
    }
    const uniqueDrafts = [...new Set(drafts)]
    if (uniqueDrafts.length && !allowDrafts) blockers.push('Подтвердите активацию в SAP или завершение задачи с проверенным черновиком.')
    if (!outcomes.length) blockers.push('В worktree нет подтверждённых результатов операций SAP.')
    signal?.throwIfAborted()
    await requireFocus(workspaceId)

    const project = workspace.project ?? null
    const suggestedIssue = (workspace.name ?? workspace.branch ?? '').match(/\b[A-Z][A-Z0-9]*-\d+\b/i)?.[0]?.toUpperCase() ?? ''
    const record = { project, worktree: workspace.name ?? workspace.branch ?? 'SAP Worktree', branch: workspace.branch ?? null,
      system: saved.profile.system, client: saved.profile.client, outcomes }
    return {
      blockers, remaining, drafts: uniqueDrafts, suggestedIssue, record,
      fingerprint: digest([head, base, blockers, remaining, uniqueDrafts, record, allowDrafts])
    }
  }

  async function prepare({ workspaceId, allowDrafts = false }, signal) {
    if (typeof allowDrafts !== 'boolean') throw new Error('Укажите, нужно ли сохранять подтверждённый черновик как результат.')
    previews.delete(workspaceId)
    const result = await inspect(workspaceId, allowDrafts, signal)
    const { fingerprint, record, blockers, remaining, drafts, suggestedIssue } = result
    const ready = !blockers.length && !remaining.length
    if (ready) previews.set(workspaceId, { fingerprint, allowDrafts })
    return { id: ready ? fingerprint : null, record, suggestedIssue, drafts,
      blockers: blockers.slice(0, 20), remaining: remaining.slice(0, 30), remainingCount: remaining.length }
  }

  async function confirm({ workspaceId, previewId, issue = '' }, signal) {
    const preview = previews.get(workspaceId)
    if (!preview || preview.fingerprint !== previewId) throw new Error('Повторите проверку перед закрытием SAP-задачи.')
    if (typeof issue !== 'string' || (issue.trim() && !/^[A-Z][A-Z0-9]*-\d{1,12}$/i.test(issue.trim())) || issue.length > 40) {
      throw new Error('Укажите ключ Jira, например LT-1234.')
    }
    const result = await inspect(workspaceId, preview.allowDrafts, signal)
    if (result.fingerprint !== preview.fingerprint) throw new Error('Локальные файлы или состояние SAP изменились. Повторите проверку.')
    const id = digest(workspaceId)
    const key = `${prefix}${id}`
    const task = issue.trim().toUpperCase() || null
    const previous = await storage.get(key)
    if (previous?.fingerprint === preview.fingerprint && previous.issue === task) {
      const { fingerprint, ...record } = previous
      return record
    }
    const record = { ...result.record, id, issue: task, closedAt: new Date().toISOString() }
    signal?.throwIfAborted()
    await storage.set(key, { ...record, fingerprint: preview.fingerprint })
    return record
  }

  async function list({ offset = 0 }) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw new Error('Выберите страницу итогов SAP-задач.')
    const ids = (await storage.keys()).filter((key) => key.startsWith(prefix))
    const all = (await Promise.all(ids.map((key) => storage.get(key)))).filter(Boolean)
      .sort((a, b) => b.closedAt.localeCompare(a.closedAt))
    const records = all.slice(offset, offset + 20).map(({ id, worktree, issue, system, client, closedAt }) =>
      ({ id, worktree, issue, system, client, closedAt }))
    return { records, total: all.length, nextOffset: offset + records.length < all.length ? offset + records.length : null }
  }

  async function get({ id }) {
    if (!outcomeId.test(id ?? '')) throw new Error('Выберите сохранённый итог SAP-задачи.')
    const result = await storage.get(`${prefix}${id}`)
    if (!result) throw new Error('Итог SAP-задачи не найден.')
    const { fingerprint, ...record } = result
    return record
  }

  return { prepare, confirm, list, get, reset: (id) => previews.delete(id) }
}
