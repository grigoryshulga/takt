import { bufferArgs } from '../abap/abap-class-methods.mjs'
import { coversCtsPart, ctsRows, exactMethodPart, exactMethodTask } from './sap-cts.mjs'
import { formatToolDiagnostics, toolDiagnostics } from './sap-diagnostics.mjs'
import { digest, TRANSPORT_PATTERN } from './sap-route.mjs'

// Unified SAP verification and the pre-dispatch mutation barrier shared by the
// method, source and generic operation publishers.

export async function verifyWorkbenchTasks(call, transport) {
  const result = await call('sap_workbench_tasks', { transport })
  if (result?.transport !== transport || typeof result.user !== 'string' || !/^[A-Z0-9_.@/-]{1,40}$/.test(result.user) ||
      !Array.isArray(result.tasks) || result.tasks.some((task) => !TRANSPORT_PATTERN.test(task) || task === transport) ||
      !result.tasks.length || new Set(result.tasks).size !== result.tasks.length) {
    throw new Error('В CTS не подтверждена собственная изменяемая задача выбранного запроса Workbench.')
  }
  return { user: result.user, tasks: result.tasks.toSorted() }
}

export async function readObjectStatus(call, target, {
  requireLocks = true, allowLocked = false, requirePackage = false, requireOccupancy = true
} = {}) {
  const status = await call('sap_object_status', target)
  const { locks, occupancy } = status ?? {}
  if (!status || (requireOccupancy && (occupancy === null || typeof occupancy !== 'object'))) {
    throw new Error('Не удалось прочитать блокировки SM12 или статус объекта в CTS.')
  }
  if (requirePackage && (typeof occupancy?.packageName !== 'string' || !occupancy.packageName)) {
    throw new Error('Не удалось подтвердить пакет, блокировки или статус объекта в CTS.')
  }
  if (requireOccupancy) ctsRows(occupancy)
  if (requireLocks && (typeof locks?.locked !== 'boolean' || !allowLocked && locks.locked)) {
    throw new Error('Объект заблокирован в SAP (SM12) или состояние блокировки не подтверждено.')
  }
  return status
}

// Parameterized CTS admission. `method` keeps the exact LIMU METH semantics,
// `source` keeps the strict single-own-task rule, and `operation`/`ddic`
// preserve the generic request membership rule used by the operation journal.
export function checkCtsAdmission({ status, request, transport, target, mode, method, admit = true, allowLocked = false }) {
  const entries = ctsRows(status?.occupancy)
  const packageName = status?.occupancy?.packageName ?? null
  if (mode === 'method') {
    if (!admit) {
      return { request, taskBefore: null, user: request.user, tasks: request.tasks, task: null, packageName, entries }
    }
    if (status?.locks?.locked) throw new Error('Класс заблокирован в SAP (SM12). Закройте редактор класса перед загрузкой.')
    if (entries.some((entry) => entry.modifiable && entry.trkorr !== transport)) {
      throw new Error('Класс уже занят другим изменяемым запросом CTS.')
    }
    const matching = entries.filter((entry) => entry.trkorr === transport && exactMethodPart(entry.part, method) && entry.modifiable)
    const taskBefore = exactMethodTask(matching, request)
    if (matching.length && !taskBefore) throw new Error('Метод уже зарегистрирован в чужой или неоднозначной задаче CTS.')
    return { request, taskBefore, user: request.user, tasks: request.tasks, task: taskBefore, packageName, entries: matching }
  }
  if (mode === 'source') {
    const own = entries.filter((entry) => entry.modifiable && entry.trkorr === transport && entry.task != null &&
      coversCtsPart(entry.part, target))
    const ownTasks = new Set(own.map((entry) => entry.task))
    const task = own.length > 0 && own.every((entry) => entry.owner === request.user && request.tasks.includes(entry.task)) &&
      ownTasks.size === 1 ? [...ownTasks][0] : null
    if (admit && (status?.locks?.locked || entries.some((entry) => entry.modifiable && entry.trkorr !== transport) ||
        (own.length && !task) ||
        entries.some((entry) => entry.modifiable && entry.trkorr === transport && entry.task && !request.tasks.includes(entry.task)))) {
      throw new Error('Объект заблокирован в SAP или занят другим запросом или задачей CTS.')
    }
    return { user: request.user, tasks: request.tasks, task, packageName, entries: own }
  }
  if (mode === 'operation' || mode === 'ddic') {
    if (!allowLocked && status?.locks?.locked) {
      throw new Error('The selected SAP object has an editor lock or an unverified lock state.')
    }
    if (mode === 'ddic' && !transport && packageName !== '$TMP') {
      throw new Error('Select a modifiable SAP request or task.')
    }
    if (transport && entries.some((entry) => entry.modifiable && entry.trkorr !== transport)) {
      throw new Error('The object is already assigned to another open SAP request.')
    }
    return { user: request?.user ?? null, tasks: request?.tasks ?? [], task: request?.task ?? null, packageName, entries }
  }
  throw new Error(`Unsupported SAP CTS admission mode: ${mode}.`)
}

export function isSyntaxConfirmed(check, expectedSource) {
  return check?.checkedSource === expectedSource && check.status === 'OK' && check.subrc === 0 &&
    Array.isArray(check.errors) && !check.errors.length
}

export async function verifyBufferSyntax(call, target, buffer, { classParts } = {}) {
  const args = classParts
    ? { type: target.type, name: target.name, source: buffer, classParts }
    : buffer ? bufferArgs(target, buffer) : target
  const mode = classParts || buffer ? 'BUFFER' : 'REPOSITORY'
  const response = await call('sap_check_source', args)
  if (!isSyntaxConfirmed(response, mode)) {
    const details = toolDiagnostics({ syntax: response })
    throw Object.assign(new Error(formatToolDiagnostics(`SAP не подтвердил синтаксис (${mode}).`, details)),
      { sapCode: 'SYNTAX_CHECK_FAILED', details })
  }
  return response
}

export function comparePublicationHash(actual, expected, previous) {
  return { actual, expected, previous, outcome: actual === expected ? 'expected' : actual === previous ? 'previous' : 'other' }
}

// The ADR-0003 barrier: persist the pending/submitted marker, verify it is
// readable back from storage, re-verify focus and review provenance, then
// dispatch. A definite pre-dispatch failure clears the marker; an uncertain
// post-dispatch failure keeps it for reconciliation.
export async function runJournaledDispatch({ persist, readback, review, clear, dispatch }) {
  await persist()
  try {
    if (readback) await readback()
    await review?.()
  } catch (error) {
    const failure = error instanceof Error ? error : new Error(String(error))
    failure.mutationMayHaveOccurred = false
    try {
      await clear?.()
    } catch (clearError) {
      const cleanup = clearError instanceof Error ? clearError : new Error(String(clearError))
      throw Object.assign(cleanup, { mutationMayHaveOccurred: false, cause: failure })
    }
    throw failure
  }
  try {
    return await dispatch()
  } catch (error) {
    if (error?.mutationMayHaveOccurred === false) {
      try {
        await clear?.()
      } catch (clearError) {
        const cleanup = clearError instanceof Error ? clearError : new Error(String(clearError))
        throw Object.assign(cleanup, { mutationMayHaveOccurred: false, cause: error })
      }
    }
    throw error
  }
}

// Shared readback assertion for journal writes. Both sides are canonicalized so
// a storage layer that reorders object keys still compares equal.
export async function verifyJournalReadback(storage, key, written) {
  const stored = await storage.get(key)
  if (digest(stored) !== digest(written)) {
    throw new Error('Could not verify the saved SAP publication state.')
  }
}
