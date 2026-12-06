import { exactMethodPart, exactMethodTask, historicalPublicationCts } from '../sap/sap-cts.mjs'
import { publicationDiagnostic } from '../sap/sap-diagnostics.mjs'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { bufferArgs, classMethods, classSnapshot, equal, lineArray, methodPayload, partNames, selectMethod } from '../abap/abap-class-methods.mjs'
import { compareSnapshots, sourceText } from '../git/diff.mjs'
import { digest, readClassFiles, rememberPublication } from '../git/local-changes.mjs'
import { classKey, isValidEtag, isValidTransport, publicationDestination, publicationRoute, sameExecutionContext, sourceJournalKey } from '../sap/sap-route.mjs'
import {
  checkCtsAdmission, comparePublicationHash, readObjectStatus, runJournaledDispatch, verifyBufferSyntax,
  verifyJournalReadback, verifyWorkbenchTasks
} from '../sap/sap-preflight.mjs'
import { readMethodSap, writeSapMethod } from '../sap/sap.mjs'
import { resultError, staleReview } from '../sap/review-provenance.mjs'

import { customerName as targetName, isCustomerWriteName, verifyNamespaceSupport } from '../abap/abap-names.mjs'

const previewLifetime = 10 * 60_000

// Stable import surface for the older publisher hub.
export { classKey, comparePublicationHash, publicationDestination, publicationRoute, sourceJournalKey }
export { verifyWorkbenchTasks as workbench } from '../sap/sap-preflight.mjs'

async function activeClass(call, target) {
  const source = await call('sap_read_source', target)
  if (source?.type !== 'CLASS' || source.name !== target.name || !lineArray(source.lines) || !source.lines.length) {
    throw new Error('SAP не вернул полный активный исходник выбранного класса.')
  }
  const parts = {}
  for (const [property, part] of partNames) {
    let content = source.locals?.[property]
    if (!lineArray(content)) {
      // A missing field or a 404 on the legacy part route cannot distinguish absence from a read failure.
      const detail = await call('sap_read_class_part', { name: target.name, part }).catch((error) => {
        if (!['HTTP_404', 'GATEWAY_404'].includes(error?.sapCode)) throw error
        throw new Error(`SAP не подтвердил содержимое части класса ${part}. Для публикации нужен полный ответ шлюза.`)
      })
      if (detail?.name !== target.name || detail.type !== 'CLASS' || detail.part !== part || !lineArray(detail.lines)) {
        throw new Error(`Не удалось подтвердить исходник части класса ${part}.`)
      }
      content = detail.lines
    }
    parts[part] = content
  }
  return { main: source.lines, parts }
}

async function activeMethod(call, target) {
  const result = await call('sap_read_source', target)
  if (result?.type !== 'METHOD' || result.name !== `${target.name}.${target.method}` ||
      !isValidEtag(result.etag) || !lineArray(result.lines) || result.lines.length < 2) {
    throw new Error('SAP не подтвердил активное тело выбранного метода и его ETag.')
  }
  return result
}

export async function checkLocalClass(context, name, signal) {
  const { local, prefix, baselineSha, bytes } = await readClassFiles(context, name, signal)
  const args = bufferArgs({ type: 'CLASS', name }, classSnapshot(local, prefix))
  const check = await readMethodSap(context, signal, (call) => call('sap_check_source', args))
  if (check?.checkedSource !== 'BUFFER' || !Array.isArray(check.errors)) {
    throw new Error('SAP did not return a syntax result for the local source buffer.')
  }
  return { ...check, baselineSha, snapshot: bytes }
}

function matchingEntries(status, transport, method) {
  return status.occupancy.entries.filter((entry) => entry.trkorr === transport && exactMethodPart(entry.part, method) && entry.modifiable)
}

async function currentMethodTask(call, target, attempt) {
  const request = await verifyWorkbenchTasks(call, attempt.transport)
  if (request.user !== attempt.user) throw new Error('Для сверки нужен SAP-пользователь исходной попытки.')
  const status = await readObjectStatus(call, target, { allowLocked: true })
  return { task: exactMethodTask(matchingEntries(status, attempt.transport, attempt.method), request) }
}

export async function inspectMethodPublication(call, attempt) {
  const target = { type: 'CLASS', name: attempt.name, method: attempt.method }
  const method = await activeMethod(call, target)
  const snapshot = await activeClass(call, { type: target.type, name: target.name })
  const cts = await historicalPublicationCts(call, target, attempt)
  const classDigest = digest(snapshot)
  return {
    source: comparePublicationHash(digest(method.lines), attempt.methodDigest, attempt.previousMethodDigest),
    class: { actual: classDigest, expected: attempt.classDigest, matches: classDigest === attempt.classDigest,
      parts: Object.fromEntries(Object.entries(snapshot.parts).map(([part, lines]) => [part, digest(lines)])) },
    cts: { previousTask: attempt.taskBefore ?? null, ...cts }
  }
}

async function checkDestination(call, target, transport, method) {
  const request = await verifyWorkbenchTasks(call, transport)
  const status = await readObjectStatus(call, target, { allowLocked: true })
  const admission = checkCtsAdmission({ status, request, transport, target, mode: 'method', method })
  return { request, taskBefore: admission.taskBefore }
}

export function createMethodPublisher({ loadContext, requireFocus, storage, allowRoute = publicationRoute,
  readSap = readMethodSap, writeSap = writeSapMethod, config = DEFAULT_CORE_CONFIG }) {
  const previews = new Map()

  async function load(workspaceId, name, transport) {
    if (!targetName.test(name ?? '') || !isValidTransport(transport ?? '')) {
      throw new Error('Выберите существующий класс заказчика и привязанный запрос Workbench.')
    }
    const context = await loadContext(workspaceId)
    if (!isCustomerWriteName(name, context.profile)) throw new Error('Запись разрешена для объектов заказчика.')
    if (!allowRoute(context.profile)) throw new Error('Проверьте профиль SAP этого worktree.')
    if (!context.saved.transports.includes(transport)) throw new Error('Запрос Workbench больше не привязан к этому worktree.')
    const baseline = context.saved.baselines?.[`CLASS:${name}`]
    if (baseline?.system !== context.profile.system || baseline?.client !== context.profile.client) {
      throw new Error('Зафиксируйте Git-базу класса из этой системы SAP.')
    }
    return context
  }

  async function preparePlan(workspaceId, name, transport, signal, checkBuffer = true, expectedSnapshot) {
    const context = await load(workspaceId, name, transport)
    const key = classKey(context.profile, name)
    const journal = await storage.get(key)
    if (journal?.pending) throw new Error('У этого класса есть незавершённая попытка. Сверьте её с SAP и CTS в исходном worktree.')
    if ((await storage.get(sourceJournalKey(context.profile, `CLASS:${name}`)))?.pending) {
      throw new Error('У класса есть незавершённая загрузка исходного файла. Сверьте её с SAP и CTS.')
    }
    const prior = journal?.confirmed?.[digest(workspaceId)]
    const files = await readClassFiles(context, name, signal)
    if (expectedSnapshot && (expectedSnapshot.baselineSha !== files.baselineSha || expectedSnapshot.bytes !== files.bytes)) {
      throw new Error('Локальный снимок изменился. Запросите ревью новой версии.')
    }
    const checkpoint = prior?.baselineSha === files.baselineSha ? prior : null
    const base = classSnapshot(files.base, files.prefix)
    const proposed = classSnapshot(files.local, files.prefix)
    const { method, block } = selectMethod(base, proposed, checkpoint)
    const target = { type: 'CLASS', name }
    const narrowTarget = { ...target, method }
    const expected = checkpoint?.classDigest ?? digest(base)
    return readSap(context, signal, async (call, _stop, list) => {
      await verifyNamespaceSupport(name, list)
      const destination = await checkDestination(call, target, transport, method)
      const { request, taskBefore } = destination
      const remoteClass = await activeClass(call, target)
      if (digest(remoteClass) !== expected) throw new Error('Активный класс SAP изменился относительно ожидаемой версии. Сравните версии перед загрузкой.')
      const before = await activeMethod(call, narrowTarget)
      if (checkpoint && digest(before.lines) !== checkpoint.methodDigest) {
        throw new Error('Активный метод отличается от последней подтверждённой загрузки.')
      }
      const remoteBlock = classMethods(remoteClass.main).methods.get(method)
      const payload = methodPayload(before, remoteBlock, block, method)
      if (equal(payload, before.lines)) throw new Error('Тело метода уже совпадает с активной версией SAP.')
      const args = { ...narrowTarget, source: sourceText(payload), expectedEtag: before.etag, transport }
      if (checkBuffer) {
        await verifyBufferSyntax(call, target, proposed)
        const preview = await call('sap_preview_write', args)
        if (preview?.changed !== true || preview.creation !== false || preview.writeState !== 'ACTIVE' ||
            preview.system !== context.profile.system || preview.expectedEtag !== before.etag || preview.transport !== transport ||
            preview.target?.type !== 'CLASS' || preview.target.name !== name || preview.target.method !== method) {
          throw new Error('Адаптер SAP не подтвердил предпросмотр узкой загрузки.')
        }
      }
      const classDigest = digest(proposed)
      const methodDigest = digest(payload)
      const stamp = digest([files.baselineSha, files.bytes, expected, classDigest, methodDigest,
        before.etag, request, taskBefore, transport])
      await requireFocus(workspaceId)
      signal?.throwIfAborted()
      return {
        key, context, args, stamp, checkpoint, journal, bytes: files.bytes, destination,
        record: { workspaceId, name, method, transport, route: publicationDestination(context.profile), user: request.user, taskBefore, baselineSha: files.baselineSha,
          system: context.profile.system, client: context.profile.client, classDigest, methodDigest,
          previousMethodDigest: digest(before.lines), expectedETag: before.etag },
        before: sourceText(before.lines)
      }
    })
  }

  async function prepare({ workspaceId, name, transport, requestId, expectedSnapshot }, signal) {
    previews.delete(workspaceId)
    const plan = await preparePlan(workspaceId, name, transport, signal, true, expectedSnapshot)
    const path = plan.record.method + '.abap'
    const diff = await compareSnapshots(new Map([[path, plan.before]]), new Map([[path, plan.args.source]]), signal)
    const { patch } = diff
    await requireFocus(workspaceId)
    const id = randomUUID()
    const { record } = plan
    const from = plan.checkpoint ? 'Последняя подтверждённая загрузка' : 'Git-база SAP'
    previews.set(workspaceId, { id, name, method: record.method, transport, requestId, stamp: plan.stamp,
      from, diff, expires: Date.now() + previewLifetime })
    const truncated = Buffer.byteLength(patch) > 60_000 || Buffer.byteLength(plan.args.source) > 60_000
    return { id, name, method: record.method, transport, system: record.system, client: record.client,
      user: record.user, taskBefore: record.taskBefore, patch: truncated ? patch.slice(0, 15_000) : patch,
      source: truncated ? plan.args.source.slice(0, 15_000) : plan.args.source, truncated,
      from }
  }

  function reviewPreview({ workspaceId, previewId, requestId }) {
    const preview = previews.get(workspaceId)
    if (!preview || preview.id !== previewId || preview.requestId !== requestId || preview.expires <= Date.now()) throw staleReview()
    return preview
  }

  function visible(record) {
    return {
      name: record.name, method: record.method, transport: record.transport, state: record.state,
      task: record.task ?? null, sourceState: record.sourceState ?? 'unknown',
      syntaxVerified: record.syntaxVerified === true, classVerified: record.classVerified === true,
      diagnostic: record.diagnosticVersion === 1 ? record.diagnostic ?? null : null, ...(record.requestId ? { requestId: record.requestId } : {})
    }
  }

  async function finish(key, journal, attempt, signal) {
    // Reopen a read-only adapter after the mutation. Keeping the attempt is intentional on read failures.
    const context = await loadContext(attempt.workspaceId)
    if (!allowRoute(context.profile) || classKey(context.profile, attempt.name) !== key) {
      throw new Error('Для сверки откройте исходный профиль SAP.')
    }
    const target = { type: 'CLASS', name: attempt.name }
    const outcome = { ...attempt, diagnosticVersion: 1, diagnostic: attempt.diagnosticVersion === 1 ? attempt.diagnostic : null, state: 'unknown', sourceState: 'unknown', task: null, syntaxVerified: false, classVerified: false }
    let snapshot
    try {
      await readSap(context, signal, async (call) => {
        try {
          outcome.task = (await currentMethodTask(call, target, attempt)).task
        } catch (error) {
          outcome.diagnostic = publicationDiagnostic(error)
        }
        const method = await activeMethod(call, { ...target, method: attempt.method })
        const source = comparePublicationHash(digest(method.lines), attempt.methodDigest, attempt.previousMethodDigest)
        outcome.sourceState = source.outcome === 'other' ? 'different' : source.outcome
        if (outcome.sourceState !== 'expected') return
        const remote = await activeClass(call, target)
        outcome.classVerified = digest(remote) === attempt.classDigest
        if (!outcome.classVerified) return
        await verifyBufferSyntax(call, target, null)
        outcome.syntaxVerified = true
        outcome.etag = method.etag
        snapshot = remote
      })
    } catch (error) {
      if (signal?.aborted) throw error
      outcome.diagnostic = publicationDiagnostic(error)
    }
    if (attempt.responded && outcome.sourceState === 'expected' && outcome.task && outcome.classVerified && outcome.syntaxVerified) {
      outcome.state = 'confirmed'
      outcome.diagnostic = null
    } else if (outcome.sourceState === 'expected' && outcome.task && outcome.classVerified && outcome.syntaxVerified) {
      outcome.diagnostic = 'Исходник и CTS совпали. Шлюз ещё не подтвердил завершение запроса на запись.'
    } else if ((outcome.sourceState === 'expected' && !outcome.task) ||
      (outcome.sourceState === 'previous' && outcome.task && outcome.task !== attempt.taskBefore) ||
      (outcome.sourceState === 'expected' && attempt.responded && !outcome.syntaxVerified)) {
      outcome.state = 'partial'
    } else if (outcome.sourceState === 'different') {
      outcome.state = 'conflict'
    }
    const confirmed = { ...journal.confirmed }
    const recent = { ...journal.recent }
    const reviews = { ...journal.reviews }
    if (outcome.state === 'confirmed') {
      await rememberPublication(context, snapshot, signal, config)
      confirmed[digest(attempt.workspaceId)] = { baselineSha: attempt.baselineSha, method: attempt.method,
        classDigest: attempt.classDigest, methodDigest: attempt.methodDigest, etag: outcome.etag, confirmedAt: Date.now() }
      recent[digest(attempt.workspaceId)] = visible(outcome)
      if (attempt.requestId) reviews[digest(attempt.workspaceId)] = { id: attempt.requestId, result: visible(outcome) }
    }
    await storage.set(key, { pending: outcome.state === 'confirmed' ? null : outcome, confirmed, recent, reviews })
    return visible(outcome)
  }

  async function submit({ workspaceId, previewId, requestId, directPanelConfirm = false }, signal, verifyReview) {
    const preview = reviewPreview({ workspaceId, previewId, requestId })
    if (preview.requestId && !directPanelConfirm && typeof verifyReview !== 'function') throw staleReview()
    previews.delete(workspaceId)
    const plan = await preparePlan(workspaceId, preview.name, preview.transport, signal, false)
    if (plan.stamp !== preview.stamp) throw staleReview('Файл, версия SAP или состояние CTS изменились. Создайте новый предпросмотр.')
    let attempt
    let result
    const journal = plan.journal ?? { confirmed: {}, recent: {} }
    try {
      result = await writeSap(plan.context, plan.args, signal, async (stop, call) => {
        const destination = await checkDestination(call, { type: 'CLASS', name: preview.name }, preview.transport, plan.record.method)
        if (!equal(destination, plan.destination)) {
          throw new Error('Пользователь или задача CTS изменились. Повторите предпросмотр.')
        }
        const current = await load(workspaceId, preview.name, preview.transport)
        const freshFiles = await readClassFiles(current, preview.name, stop)
        if (!sameExecutionContext(plan.context, current) ||
            freshFiles.baselineSha !== plan.record.baselineSha || freshFiles.bytes !== plan.bytes) {
          throw new Error('Локальный снимок или подключение изменились. Повторите предпросмотр.')
        }
        await requireFocus(workspaceId)
        stop.throwIfAborted()
        const record = { ...plan.record, id: randomUUID(), state: 'unknown', diagnosticVersion: 1, sentAt: Date.now(), responded: false,
          ...(preview.requestId ? { requestId: preview.requestId } : {}) }
        const pendingJournal = { ...journal, pending: record }
        await runJournaledDispatch({
          persist: async () => {
            await storage.set(plan.key, pendingJournal)
            attempt = record
          },
          readback: () => verifyJournalReadback(storage, plan.key, pendingJournal),
          review: async () => {
            await requireFocus(workspaceId)
            await verifyReview?.(stop)
            stop.throwIfAborted()
          },
          clear: () => storage.set(plan.key, { ...journal, pending: null }),
          // writeSapMethod sends the PUT only after this boundary callback resolves.
          dispatch: async () => undefined
        })
      })
    } catch (error) {
      if (!attempt) throw error
      if (error?.mutationMayHaveOccurred === false) {
        await storage.set(plan.key, { ...journal, pending: null })
        throw error
      }
      attempt.responded = error?.responded === true
      attempt.diagnostic = publicationDiagnostic(error)
      attempt.code = error?.sapCode ?? null
      attempt.phase = error?.phase ?? null
      attempt.mutationMayHaveOccurred = true
    }
    if (result?.status === 'UNCHANGED' && result.mutationPerformed === false) {
      await storage.set(plan.key, { ...journal, pending: null })
      throw new Error('SAP уже содержит такое тело метода. Загрузка не выполнялась.')
    }
    if (result?.status === 'METHOD_WRITTEN' && result.mutationPerformed === true) attempt.responded = true
    try {
      await storage.set(plan.key, { ...journal, pending: attempt })
    } catch (error) {
      throw resultError(error, 'Не удалось сохранить результат загрузки. Проверьте журнал, SAP и CTS.')
    }
    return visible(attempt)
  }

  async function reconcile({ workspaceId, name }, signal) {
    if (!targetName.test(name ?? '')) throw new Error('Выберите попытку загрузки метода.')
    const { saved } = await loadContext(workspaceId, false)
    const key = classKey(saved.profile, name)
    const journal = await storage.get(key)
    if (journal?.pending?.workspaceId !== workspaceId) throw new Error('В этом worktree нет незавершённой загрузки класса.')
    return finish(key, journal, journal.pending, signal)
  }

  async function reviewResult(workspaceId, profile, name, requestId) {
    const journal = await storage.get(classKey(profile, name))
    if (journal?.pending?.workspaceId === workspaceId && journal.pending.requestId === requestId) return visible(journal.pending)
    const review = journal?.reviews?.[digest(workspaceId)]
    return review?.id === requestId ? review.result : null
  }

  async function overview(workspaceId, context, files = [], signal) {
    const { saved } = context
    if (!allowRoute(saved.profile)) return { enabled: false, attempts: [], classes: {} }
    const keys = await storage.keys()
    const names = Object.keys(saved.baselines ?? {}).filter((key) => key.startsWith('CLASS:') && targetName.test(key.slice(6)))
    const shared = new Set(keys)
    const attempts = []
    const classes = {}
    await Promise.all(names.map(async (className) => {
      const key = classKey(saved.profile, className.slice(6))
      if (!shared.has(key)) return
      const journal = await storage.get(key)
      const workspaceKey = digest(workspaceId)
      const attempt = journal?.pending?.workspaceId === workspaceId ? visible(journal.pending) : journal?.recent?.[workspaceKey]
      if (attempt) attempts.push(attempt)
      if (!files.some((file) => file.object === className)) return
      if (journal?.pending) {
        classes[className] = journal.pending.workspaceId === workspaceId ? 'pending' : 'other-worktree'
        return
      }
      const confirmed = journal?.confirmed?.[workspaceKey]
      if (!confirmed) return
      try {
        const snapshot = await readClassFiles(context, className.slice(6), signal)
        if (snapshot.baselineSha !== confirmed.baselineSha) return
        classes[className] = digest(classSnapshot(snapshot.local, snapshot.prefix)) === confirmed.classDigest ? 'published' : 'edited'
      } catch {
        signal?.throwIfAborted()
        classes[className] = 'edited'
      }
    }))
    return { enabled: true, attempts: attempts.sort((a, b) => a.name.localeCompare(b.name)), classes }
  }

  async function recoverSnapshot(workspaceId, { name, hash }, signal) {
    const context = await loadContext(workspaceId)
    if (!allowRoute(context.profile)) return null
    return readSap(context, signal, async (call) => {
      const snapshot = await activeClass(call, { type: 'CLASS', name })
      return digest(snapshot) === hash ? snapshot : null
    })
  }

  async function localSnapshot(context, { name, hash }, signal) {
    try {
      const local = await readClassFiles(context, name, signal)
      const snapshot = classSnapshot(local.local, local.prefix)
      return digest(snapshot) === hash ? snapshot : null
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }

  return { prepare, submit, reconcile, overview, reviewPreview, recoverSnapshot, localSnapshot, reviewResult,
    discard(input) {
      reviewPreview(input)
      previews.delete(input.workspaceId)
    },
    resetWorkspace: (id) => previews.delete(id) }
}
