import { historicalPublicationCts } from '../sap/sap-cts.mjs'
import { publicationDiagnostic } from '../sap/sap-diagnostics.mjs'
import { randomUUID } from 'node:crypto'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { lineArray } from '../abap/abap-class-methods.mjs'
import { classParts, compareSnapshots, sourceText } from '../git/diff.mjs'
import { digest, readPublicationFile, rememberPublication } from '../git/local-changes.mjs'
import { classKey, isValidEtag, isValidTransport, normalizeLines, publicationDestination, publicationRoute, sameExecutionContext, sourceJournalKey } from '../sap/sap-route.mjs'
import { checkCtsAdmission, comparePublicationHash, isSyntaxConfirmed, readObjectStatus, runJournaledDispatch, verifyJournalReadback, verifyWorkbenchTasks } from '../sap/sap-preflight.mjs'
import { readMethodSap, withSapOperations, writeSapSourceFile } from '../sap/sap.mjs'
import { resultError, staleReview } from '../sap/review-provenance.mjs'

import { sapObjectAbsent } from '../sap/sap-lifecycle-rules.mjs'
import { isCustomerWriteName, sourceObject, verifyNamespaceSupport } from '../abap/abap-names.mjs'
const lines = normalizeLines
const writeStates = new Set(['WRITTEN_ACTIVE', 'CLASS_SOURCE_WRITTEN', 'INTERFACE_SOURCE_WRITTEN', 'UPDATED_INACTIVE'])

async function readSource(call, target, state = 'ACTIVE', strict = false) {
  const source = await call('sap_read_source', target.type === 'FUNCTION' ? { ...target, state } : target)
  if (!isValidEtag(source?.etag) || !lineArray(source.lines) || !source.lines.length ||
      ((strict || source.name != null) && source.name !== target.name) || ((strict || source.type != null) && source.type !== target.type) ||
      (target.type === 'FUNCTION' && (state === 'LATEST' ? !['ACTIVE', 'INACTIVE'].includes(source.function?.state) : source.function?.state !== state))) {
    throw new Error('SAP не подтвердил запрошенный исходник.')
  }
  return source
}

async function readClassParts(call, target, current, expectedHash) {
  const result = {}
  let missing = false
  for (const [key, part] of Object.entries(classParts)) {
    let value = current.locals?.[key]
    if (value === undefined) {
      try {
        const detail = await call('sap_read_class_part', { name: target.name, part })
        const identified = detail?.name === target.name && detail.type === 'CLASS' && detail.part === part
        if (identified && detail.readback === 'NO_CODE' && detail.etag === null) {
          missing = true
          value = []
        } else if (expectedHash && (!identified || !isValidEtag(detail.etag))) {
          throw Object.assign(new Error('Не удалось подтвердить часть класса.'), { sapCode: 'INVALID_RESPONSE' })
        } else {
          value = detail?.lines
        }
      } catch (error) {
        if (!['HTTP_404', 'NO_CODE'].includes(error?.sapCode)) throw error
        missing = true
        value = []
      }
    }
    if (!lineArray(value)) throw new Error('SAP не подтвердил контекст локальных частей класса.')
    result[part] = value
  }
  if (missing && expectedHash && digest(result) !== expectedHash) {
    throw Object.assign(new Error('Не удалось сверить отсутствующие части класса с сохранённым снимком.'), { sapCode: 'INVALID_RESPONSE' })
  }
  return result
}

async function destination(call, target, transport, admit) {
  const request = await verifyWorkbenchTasks(call, transport)
  const status = await readObjectStatus(call, target, { requirePackage: true, allowLocked: true })
  const admission = checkCtsAdmission({ status, request, transport, target, mode: 'source', admit })
  return { user: admission.user, tasks: admission.tasks, task: admission.task, packageName: admission.packageName }
}

export async function inspectSourcePublication(call, attempt) {
  const target = { type: attempt.type, name: attempt.name }
  const active = await readSource(call, target, 'ACTIVE', true)
  let current = active
  let draftState = null
  const activeHash = digest(active.lines)
  if (target.type === 'FUNCTION') {
    current = await readSource(call, target, 'LATEST', true)
    if (current.function.state === 'INACTIVE') {
      draftState = 'INACTIVE'
    } else if (current.etag !== active.etag || digest(current.lines) !== activeHash) {
      throw Object.assign(new Error('SAP вернул несовместимые версии ACTIVE и LATEST.'), { sapCode: 'INVALID_RESPONSE' })
    } else if (activeHash === attempt.sourceHash) {
      draftState = 'ACTIVATED'
    } else if (activeHash === attempt.previousHash && activeHash === attempt.activeHash) {
      draftState = 'UNCHANGED'
    } else {
      throw Object.assign(new Error('SAP не подтвердил исходный или предложенный исходник функции.'), { sapCode: 'INVALID_RESPONSE' })
    }
  }
  const parts = target.type === 'CLASS' ? digest(await readClassParts(call, target, active, attempt.partsHash)) : null
  const cts = await historicalPublicationCts(call, target, attempt)
  return {
    source: comparePublicationHash(digest(current.lines), attempt.sourceHash, attempt.previousHash),
    ...(target.type === 'FUNCTION' ? { active: { actual: activeHash, previous: attempt.activeHash }, draftState } : {}),
    ...(parts ? { classParts: { actual: parts, expected: attempt.partsHash, matches: parts === attempt.partsHash } } : {}),
    cts: { ...cts, expectedPackage: attempt.packageName }
  }
}

export function createSourcePublisher({ loadContext, requireFocus, storage, allowRoute = publicationRoute,
  readSap = readMethodSap, writeSap = writeSapSourceFile, credentialGuard = null,
  readSapSession = readSap === readMethodSap ? withSapOperations : null, config = DEFAULT_CORE_CONFIG }) {
  const previews = new Map()

  async function load(workspaceId, transport) {
    const context = await loadContext(workspaceId)
    if (!allowRoute(context.profile)) throw new Error('Проверьте профиль SAP этого worktree.')
    if (!isValidTransport(transport ?? '') || !context.saved.transports.includes(transport)) {
      throw new Error('Выберите привязанный запрос Workbench.')
    }
    return context
  }

  async function plan(workspaceId, path, transport, context, call, signal, list, { allowClassParts = false } = {}) {
    const { target, baseline, original, source, baseParts, bytes } = await readPublicationFile(context, path, signal)
    const { name, type, part } = target
    if (part && !allowClassParts) {
      throw new Error('Для публикации локальной части класса используйте sap_propose_local_changes.')
    }
    if (!isCustomerWriteName(name, context.profile)) throw new Error('Запись разрешена для объектов заказчика.')
    if (list) await verifyNamespaceSupport(name, list)
    const object = `${type}:${name}`
    const key = sourceJournalKey(context.profile, object)
    const journal = await storage.get(key)
    if (journal?.pending) throw new Error('У объекта есть незавершённая загрузка. Сверьте её с SAP и CTS.')
    if (type === 'CLASS' && (await storage.get(classKey(context.profile, name)))?.pending) {
      throw new Error('У класса есть незавершённая загрузка метода. Сверьте её с SAP и CTS.')
    }
    if (part) {
      const partKey = sourceJournalKey(context.profile, `CLASS:${name}:${part.toUpperCase()}`)
      const partJournal = await storage.get(partKey)
      const confirmedPart = partJournal?.confirmed?.[digest(workspaceId)]
      const checkpoint = confirmedPart?.baselineSha === baseline.sha ? confirmedPart : null
      const initialLines = lines(original)
      const initialHash = digest(initialLines)
      let current = null
      try {
        current = await call('sap_read_class_part', { name, part })
      } catch (error) {
        if (!sapObjectAbsent(error) && !['HTTP_404', 'NO_CODE'].includes(error?.sapCode)) throw error
      }
      if (current?.readback === 'NO_CODE' && current.etag === null) current = null
      if (current && (!lineArray(current.lines) || (current.name != null && current.name !== name) ||
          (current.type != null && current.type !== 'CLASS') || (current.part != null && current.part !== part) ||
          !isValidEtag(current.etag))) {
        throw new Error('SAP не подтвердил запрошенную локальную часть класса.')
      }
      const currentLines = current?.lines ?? []
      const currentHash = digest(currentLines)
      const expectedHash = checkpoint?.sourceHash ?? initialHash
      if (currentHash !== expectedHash || (checkpoint && (current?.etag ?? null) !== (checkpoint.etag ?? null))) {
        throw new Error('Локальная часть класса в SAP изменилась. Сравните версии перед загрузкой.')
      }
      const proposed = lines(source)
      const sourceHash = digest(proposed)
      if (sourceHash === currentHash) {
        throw new Error('Файл уже совпадает с активной частью класса в SAP.')
      }
      const cts = await destination(call, { type: 'CLASS', name, part }, transport, true)
      const args = { name, part, lines: proposed, transport, ...(current?.etag ? { expectedEtag: current.etag } : {}) }
      const record = { workspaceId, type: 'CLASS', name, part, path, transport, route: publicationDestination(context.profile),
        baselineSha: baseline.sha, fileDigest: bytes, sourceHash, user: cts.user, packageName: cts.packageName,
        previousHash: currentHash }
      const stamp = digest([partKey, context.executable, context.profile.id, context.profile.credentials ?? null,
        context.profile.userFile ?? null, context.profile.passwordFile ?? null, bytes, baseline.sha, cts, current?.etag ?? null])
      return { operation: 'sap_write_class_part', key: partKey, journal: partJournal, args, stamp, record, cts,
        parts: null, before: sourceText(currentLines), draft: false, writeState: 'ACTIVE' }
    }
    const confirmed = journal?.confirmed?.[digest(workspaceId)]
    const checkpoint = confirmed?.baselineSha === baseline.sha ? confirmed : null
    const initialHash = digest(lines(original))
    const active = await readSource(call, target)
    const inactive = type === 'FUNCTION'
    const current = inactive ? await readSource(call, target, 'LATEST') : active
    const draft = inactive && current.function.state === 'INACTIVE'
    if ((inactive && (active.etag !== baseline.etag || digest(active.lines) !== initialHash ||
        current.function.state !== (checkpoint ? 'INACTIVE' : 'ACTIVE'))) ||
        current.etag !== (checkpoint?.etag ?? baseline.etag) || digest(current.lines) !== (checkpoint?.sourceHash ?? initialHash)) {
      throw new Error('Активный исходник SAP изменился. Сравните версии перед загрузкой.')
    }
    const parts = type === 'CLASS' ? await readClassParts(call, target, active) : null
    if (parts) {
      const workspaceKey = digest(workspaceId)
      for (const [partName, activeLines] of Object.entries(parts)) {
        const base = baseParts.find(([file]) => file.endsWith(`.${partName}.abap`))?.[1] ?? ''
        if (sourceText(activeLines) === base) continue
        const partJournal = await storage.get(sourceJournalKey(context.profile, `CLASS:${name}:${partName.toUpperCase()}`))
        const confirmedPart = partJournal?.confirmed?.[workspaceKey]
        if (confirmedPart?.baselineSha === baseline.sha && confirmedPart.sourceHash === digest(activeLines)) continue
        throw new Error('В SAP изменились локальные части класса. Сравните версии перед загрузкой.')
      }
    }
    const proposed = lines(source)
    const sourceHash = digest(proposed)
    if (sourceHash === digest(current.lines)) throw new Error(`Файл уже совпадает с ${draft ? 'черновиком SAP' : 'активным исходником SAP'}.`)
    const cts = await destination(call, target, transport, true)
    const args = { ...target, transport, expectedEtag: current.etag, source: sourceText(proposed) }
    const record = { workspaceId, type, name, path, transport, route: publicationDestination(context.profile), baselineSha: baseline.sha,
      fileDigest: bytes, sourceHash, user: cts.user, packageName: cts.packageName,
      previousHash: digest(current.lines), activeHash: digest(active.lines), partsHash: parts && digest(parts) }
    const stamp = digest([key, context.executable, context.profile.id, context.profile.credentials ?? null,
      context.profile.userFile ?? null, context.profile.passwordFile ?? null, bytes, baseline.sha, cts, args.expectedEtag, record.partsHash])
    return { key, journal, args, stamp, record, cts, parts, before: sourceText(current.lines),
      draft, writeState: inactive ? 'INACTIVE' : 'ACTIVE' }
  }

  async function prepare({ workspaceId, path, transport }, signal) {
    const context = await load(workspaceId, transport)
    const entry = await readSap(context, signal, async (call, _stop, list) => {
      const next = await plan(workspaceId, path, transport, context, call, signal, list)
      const preview = await call('sap_preview_write', next.args)
      if (preview?.creation !== false || preview.changed !== true || preview.writeState !== next.writeState ||
          preview.system !== context.profile.system || preview.transport !== transport || preview.expectedEtag !== next.args.expectedEtag ||
          preview.target?.type !== next.args.type || preview.target.name !== next.args.name || !isSyntaxConfirmed(preview.syntax, 'BUFFER') ||
          typeof preview.diff !== 'string' || !preview.diff) throw new Error('SAP не подтвердил предпросмотр активного исходника.')
      if (next.parts && !isSyntaxConfirmed(await call('sap_check_source', { type: next.args.type, name: next.args.name,
        source: next.args.source, classParts: next.parts }), 'BUFFER')) throw new Error('Проверка полного класса в SAP завершилась ошибкой.')
      return { ...next, patch: preview.diff }
    })
    await requireFocus(workspaceId)
    signal?.throwIfAborted()
    for (const [id, value] of previews) {
      if (value.expires <= Date.now() || value.workspaceId === workspaceId && value.path === path) previews.delete(id)
    }
    const id = randomUUID()
    previews.set(id, { workspaceId, path, transport, stamp: entry.stamp, args: entry.args,
      reviewDigest: digest([entry.args, entry.record, entry.cts]),
      before: entry.before, draft: entry.draft, expires: Date.now() + 600_000 })
    const truncated = Buffer.byteLength(entry.patch) > 60_000
    return { id, type: entry.args.type, name: entry.args.name, path, transport,
      patch: truncated ? entry.patch.slice(0, 15_000) : entry.patch, truncated, user: entry.cts.user,
      baseState: entry.draft ? 'INACTIVE' : 'ACTIVE', writeState: entry.writeState,
      packageName: entry.cts.packageName, task: entry.cts.task, system: context.profile.system, client: context.profile.client }
  }

  function findPreview({ workspaceId, previewId }) {
    const preview = previews.get(previewId)
    if (!preview || preview.workspaceId !== workspaceId || preview.expires <= Date.now()) throw staleReview()
    return preview
  }

  async function reviewPreview(input, signal) {
    const { path, before, args: { type, name, source }, draft, transport, reviewDigest } = findPreview(input)
    const diff = await compareSnapshots(new Map([[path, before]]), new Map([[path, source]]), signal)
    return { ...diff, localSource: { path }, sources: [[path, before, source]],
      target: { type, name }, transport, reviewDigest, before: draft ? 'Черновик SAP' : 'Активный SAP' }
  }

  function visible(record) {
    const { type, name, path, transport, state, diagnostic, task, etag, route, confirmedAt, fileDigest,
      baselineSha, sourceHash, operationId, diagnosticVersion } = record
    return { type, name, path, transport, state, diagnostic: diagnosticVersion === 1 ? diagnostic ?? null : null,
      task: task ?? null, ...(typeof etag === 'string' ? { etag } : {}),
      ...(route && typeof route === 'object' ? { route } : {}),
      ...(typeof confirmedAt === 'number' ? { confirmedAt } : {}),
      ...(typeof fileDigest === 'string' ? { fileDigest } : {}),
      ...(typeof baselineSha === 'string' ? { baselineSha } : {}),
      ...(typeof sourceHash === 'string' ? { sourceHash } : {}),
      ...(typeof operationId === 'string' ? { operationId } : {}) }
  }

  async function finish(context, key, journal, attempt, signal) {
    let snapshot
    if (attempt.diagnosticVersion !== 1) {
      const { submissionDiagnostic, diagnostic, ...safeAttempt } = attempt
      attempt = safeAttempt
    }
    try {
      const verification = await readSap(context, signal, async (call) => {
        const target = { type: attempt.type, name: attempt.name }
        const inactive = target.type === 'FUNCTION'
        const active = await readSource(call, target)
        const current = inactive ? await readSource(call, target, 'INACTIVE') : active
        const source = comparePublicationHash(digest(current.lines), attempt.sourceHash, attempt.previousHash)
        if (source.outcome !== 'expected') {
          return { state: source.outcome === 'previous' ? 'unknown' : 'conflict', diagnostic: 'SAP вернул другой исходник.' }
        }
        if (inactive && digest(active.lines) !== attempt.activeHash || target.type === 'CLASS' &&
            digest(await readClassParts(call, target, active)) !== attempt.partsHash) {
          return { state: 'partial', diagnostic: 'SAP вернул неожиданные изменения связанного исходника.' }
        }
        const cts = await destination(call, target, attempt.transport, false)
        const task = cts.user === attempt.user && cts.packageName === attempt.packageName ? cts.task : null
        const syntax = await call('sap_check_source', inactive ? { ...target, source: sourceText(current.lines) } : target)
        if (!task || !isSyntaxConfirmed(syntax, inactive ? 'BUFFER' : 'REPOSITORY')) {
          return { state: 'partial', task, diagnostic: 'Исходник совпал, но синтаксис SAP или задача CTS не подтверждены.' }
        }
        if (!attempt.responded) return { state: 'unknown', task, diagnostic: 'Исходник и CTS совпали. Шлюз ещё не подтвердил завершение записи.' }
        snapshot = current.lines
        return { state: 'confirmed', task, etag: current.etag, diagnostic: null }
      })
      const diagnostic = verification.state === 'confirmed' ? null :
        [attempt.diagnosticVersion === 1 ? attempt.submissionDiagnostic : null, verification.diagnostic].filter(Boolean).join(' · ')
      attempt = { ...attempt, ...verification, diagnostic, diagnosticVersion: 1 }
    } catch (error) {
      signal?.throwIfAborted()
      attempt = { ...attempt, state: 'unknown', diagnostic: publicationDiagnostic(error), diagnosticVersion: 1 }
    }
    const confirmed = { ...journal.confirmed }
    if (attempt.state === 'confirmed') {
      await rememberPublication(context, snapshot, signal, config)
      confirmed[digest(attempt.workspaceId)] = { ...attempt, confirmedAt: Date.now() }
    }
    await storage.set(key, { confirmed, pending: attempt.state === 'confirmed' ? null : attempt })
    return visible(attempt)
  }

  async function submit({ workspaceId, previewId }, signal, verifyReview) {
    const preview = findPreview({ workspaceId, previewId })
    previews.delete(previewId)
    const context = await load(workspaceId, preview.transport)
    let pending
    let result
    try {
      result = await writeSap(context, preview.args, signal, async (stop, call) => {
        const current = await load(workspaceId, preview.transport)
        const entry = await plan(workspaceId, preview.path, preview.transport, current, call, stop)
        if (entry.stamp !== preview.stamp || !sameExecutionContext(context, current)) {
          throw staleReview('Файл, подключение, версия SAP или CTS изменились. Создайте новый предпросмотр.')
        }
        await requireFocus(workspaceId)
        stop.throwIfAborted()
        const attempt = { ...entry.record, state: 'unknown', responded: false, diagnosticVersion: 1 }
        const journal = entry.journal ?? {}
        const pendingJournal = { ...journal, pending: attempt }
        await runJournaledDispatch({
          persist: async () => {
            await storage.set(entry.key, pendingJournal)
            pending = { key: entry.key, attempt, journal }
          },
          readback: () => verifyJournalReadback(storage, entry.key, pendingJournal),
          review: async () => {
            await requireFocus(workspaceId)
            await verifyReview?.(stop)
            stop.throwIfAborted()
          },
          clear: () => storage.set(entry.key, { ...journal, pending: null }),
          // writeSapSourceFile sends the PUT only after this boundary callback resolves.
          dispatch: async () => undefined
        })
      })
    } catch (error) {
      if (!pending) throw error
      if (error.mutationMayHaveOccurred === false) {
        await storage.set(pending.key, { ...pending.journal, pending: null })
        throw error
      }
      pending.attempt.responded = error.responded === true
      pending.attempt.submissionDiagnostic = publicationDiagnostic(error)
    }
    if (result?.status === 'UNCHANGED' && result.mutationPerformed === false) {
      await storage.set(pending.key, { ...pending.journal, pending: null })
      throw new Error('SAP уже содержит такой исходник. Загрузка не выполнялась.')
    }
    if (writeStates.has(result?.status) && result.mutationPerformed === true) pending.attempt.responded = true
    try {
      await storage.set(pending.key, { ...pending.journal, pending: pending.attempt })
      return await finish(context, pending.key, pending.journal, pending.attempt, signal)
    } catch (error) {
      throw resultError(error, 'Не удалось сохранить или проверить результат загрузки. Проверьте журнал, SAP и CTS.')
    }
  }

  async function reconcile({ workspaceId, type, name }, signal) {
    const context = await loadContext(workspaceId)
    const object = `${type}:${name}`
    if (!allowRoute(context.profile) || !sourceObject.test(object)) throw new Error('Выберите исходный профиль и объект.')
    const key = sourceJournalKey(context.profile, object)
    const journal = await storage.get(key)
    if (journal?.pending?.workspaceId !== workspaceId) throw new Error('В этом worktree нет незавершённой загрузки объекта.')
    return finish(context, key, journal, journal.pending, signal)
  }

  async function overview(workspaceId, context, files, signal) {
    const attempts = []
    const sources = {}
    if (!allowRoute(context.saved.profile)) return { sourceAttempts: attempts, sources }
    const profile = context.saved.profile
    const workspaceKey = digest(workspaceId)
    const keys = new Set(await storage.keys())
    const objects = Object.keys(context.saved.baselines ?? {}).filter((key) => sourceObject.test(key))
    const loaded = await Promise.all(objects.map(async (object) => {
      const key = sourceJournalKey(profile, object)
      if (!keys.has(key)) return null
      const journal = await storage.get(key)
      const confirmed = journal?.confirmed?.[workspaceKey]
      const pending = journal?.pending
      const attempt = pending?.workspaceId === workspaceId ? pending : confirmed
      const file = files.find((entry) => entry.object === object && entry.path === (pending ?? confirmed)?.path)
      let sourceStatus
      if (file) {
        if (pending) sourceStatus = pending.workspaceId === workspaceId ? 'pending' : 'other-worktree'
        else if (confirmed) {
          const local = await readPublicationFile({ ...context, profile }, file.path, signal).catch(() => null)
          signal?.throwIfAborted()
          sourceStatus = local?.baseline.sha === confirmed.baselineSha && digest(lines(local.source)) === confirmed.sourceHash ? 'published' : 'edited'
        }
      }
      return { attempt, file, sourceStatus }
    }))
    for (const item of loaded) {
      if (!item) continue
      if (item.attempt) attempts.push(visible(item.attempt))
      if (item.file && item.sourceStatus) sources[item.file.object] = item.sourceStatus
    }
    return { sourceAttempts: attempts, sources }
  }

  async function recoverSnapshot(workspaceId, { type, name, hash }, signal) {
    const context = await loadContext(workspaceId)
    if (!allowRoute(context.profile)) return null
    return readSap(context, signal, async (call) => {
      const { lines } = await readSource(call, { type, name })
      return digest(lines) === hash ? lines : null
    })
  }

  async function verifyActivation(workspaceId, name, signal) {
    const context = await loadContext(workspaceId)
    const journal = await storage.get(sourceJournalKey(context.profile, `FUNCTION:${name}`))
    const record = journal?.confirmed?.[digest(workspaceId)]
    if (!record || journal.pending) return false
    return readSap(context, signal, async (call) => {
      const target = { type: 'FUNCTION', name }
      const active = await readSource(call, target)
      return digest(active.lines) === record.sourceHash &&
        isSyntaxConfirmed(await call('sap_check_source', target), 'REPOSITORY')
    })
  }

  async function recordConfirmed({ context: loaded, workspaceId, path, transport, type, name, part, source, etag, baselineSha,
    fileDigest, sourceHash, operationId, task = null, signal }) {
    const context = loaded ?? await loadContext(workspaceId)
    const target = { type, name, ...(part ? { part } : {}) }
    const key = sourceJournalKey(context.profile, part ? `CLASS:${name}:${part.toUpperCase()}` : `${type}:${name}`)
    const journal = await storage.get(key) ?? {}
    const workspaceKey = digest(workspaceId)
    const attempt = {
      workspaceId, type, name, ...(part ? { part } : {}), path, transport, route: publicationDestination(context.profile),
      baselineSha, fileDigest, sourceHash: sourceHash ?? digest(lines(source)), operationId,
      state: 'confirmed', task, etag,
      sourceState: type === 'FUNCTION' ? 'INACTIVE' : 'ACTIVE', diagnostic: null, diagnosticVersion: 1, responded: true
    }
    const confirmed = { ...journal.confirmed, [workspaceKey]: { ...attempt, confirmedAt: Date.now() } }
    await storage.set(key, { confirmed, pending: null })
    await rememberPublication(context, lines(source), signal, config)
    return { ...visible(attempt), target }
  }

  async function inspectFile({ workspaceId, path, transport, allowSyntaxError = false }, signal) {
    const context = await load(workspaceId, transport)
    const inspect = async (call, list, hasCredentialText) => {
      const next = await plan(workspaceId, path, transport, context, call, signal, list, { allowClassParts: true })
      if (next.operation === 'sap_write_class_part') return next
      if (next.parts) {
        const payload = { type: next.args.type, name: next.args.name, source: next.args.source, classParts: next.parts }
        const guard = hasCredentialText ?? credentialGuard
        if (guard?.(JSON.stringify(payload))) {
          throw new Error('Remove SAP credentials from the local class source before checking it.')
        }
        const check = await call('sap_check_source', payload)
        if (!isSyntaxConfirmed(check, 'BUFFER')) {
          // A batch planner needs the inspected entry to qualify a forward
          // reference; its JIT gate still runs the full class-parts check.
          if (allowSyntaxError) return { ...next, syntaxError: true, syntaxCheck: check }
          throw new Error('Проверка полного класса с локальными частями в SAP завершилась ошибкой.')
        }
      }
      return next
    }
    const entry = readSapSession
      ? await readSapSession(context, signal, async (session) => inspect(session.call, session.list, session.hasCredentialText))
      : await readSap(context, signal, (call, _stop, list) => inspect(call, list, credentialGuard))
    await requireFocus(workspaceId)
    signal?.throwIfAborted()
    return entry
  }

  async function readLocalFile({ workspaceId, path, transport, type, name, part, expectedEtag, baselineSha, fileDigest, sourceHash, description }, signal) {
    const context = await load(workspaceId, transport)
    const { target, baseline, source, bytes } = await readPublicationFile(context, path, signal)
    const proposed = lines(source)
    const actualSourceHash = digest(proposed)
    if (!isCustomerWriteName(target.name, context.profile) || target.type !== type || target.name !== name ||
        (target.part ?? null) !== (part ?? null) ||
        baseline.sha !== baselineSha || bytes !== fileDigest || actualSourceHash !== sourceHash) {
      throw Object.assign(staleReview('Локальный файл или Git-база изменились. Подготовьте предложение заново.'),
        { mutationMayHaveOccurred: false })
    }
    if (part) {
      return {
        args: { name: target.name, part: target.part, lines: proposed, transport,
          ...(expectedEtag ? { expectedEtag } : {}) },
        record: { baselineSha: baseline.sha, fileDigest: bytes, sourceHash: actualSourceHash }
      }
    }
    return {
      args: { type: target.type, name: target.name, source: sourceText(proposed), expectedEtag, transport,
        ...(description ? { description } : {}) },
      record: { baselineSha: baseline.sha, fileDigest: bytes, sourceHash: actualSourceHash }
    }
  }

  function resetWorkspace(id) {
    for (const [key, preview] of previews) if (preview.workspaceId === id) previews.delete(key)
  }

  return { prepare, submit, reconcile, overview, reviewPreview, recoverSnapshot, verifyActivation, inspectFile, readLocalFile,
    recordConfirmed, resetWorkspace,
    reviewDigest: (input) => findPreview(input).reviewDigest,
    discard(input) {
      findPreview(input)
      previews.delete(input.previewId)
    }
  }
}
