import { coversCtsPart, ctsRows, sectionKeys } from './sap-cts.mjs'
import { lifecycleOperationObject } from './sap-lifecycle-rules.mjs'
import { digest, destinationOfRecord, normalizeLines } from './sap-route.mjs'
import { readRelativeFile } from '../git/safe-file.mjs'
import { sapPrincipalDigest } from './sap.mjs'

// Canonical publication receipt projection and Task Close attribution shared by
// the operation journal, method uploads and file uploads.

const transportNumber = /^[A-Z0-9]{1,20}$/
const ctsNumber = (...values) => values.find((value) => typeof value === 'string' && transportNumber.test(value)) ?? null
const sectionParts = new Set([...Object.values(sectionKeys), 'CLSD'])

export function operationObject({ name, summary, result }) {
  const lifecycle = lifecycleOperationObject({ name, summary, result })
  if (lifecycle) return lifecycle
  const target = summary.target
  if (target) return [target.type, target.name, target.method ?? target.section].filter(Boolean).join(' ')
  if (name === 'sap_create_package') return `DEVC ${summary.packageName}`
  return result?.header?.trkorr ?? summary.text
}

export function operationOutcome(plan, result = plan.result, principal, { redactText = (value) => value } = {}) {
  if (plan.state !== 'confirmed' || result?.mutationPerformed === false ||
      plan.name === 'sap_revert_source' && result?.reverted === false) return null
  const { id, name, summary, scope, updatedAt, preview } = plan
  const request = preview?.request
  const selected = request?.selected
  const parent = request?.parent
  const write = name === 'sap_activate' ? result?.activation : result?.write
  const submitted = ctsNumber(summary.transport)
  const expectedParent = ctsNumber(parent?.trkorr, selected?.trkorr, submitted)
  let entries = []
  try {
    if (result?.occupancy) entries = ctsRows(result.occupancy)
  } catch {
    // Legacy projections may lack required membership fields.
  }
  const knownParent = ctsNumber(result?.header?.trkorr, parent?.trkorr, write?.request, write?.transport, result?.transport, selected?.trkorr)
  const blocks = name === 'sap_write_class_blocks' && Array.isArray(result?.blocks) ? result.blocks.map((entry) => entry?.block) : []
  if (blocks.includes('CPUB')) blocks.push('CLSD')
  const coversBlock = (part, block) => part === block || part === null
  const ctsTarget = summary.part && summary.target ? { ...summary.target, part: summary.part } : summary.target
  const membership = entries.filter((entry) => entry.trkorr === (knownParent ?? expectedParent) &&
    entry.modifiable && (!principal || sapPrincipalDigest(entry.owner) === principal) &&
    (blocks.length ? blocks.some((block) => coversBlock(entry.part, block)) : coversCtsPart(entry.part, ctsTarget)))
  const tasks = new Set(membership.map((entry) => ctsNumber(entry.task)).filter(Boolean))
  const [candidate] = tasks
  const verifiedTask = tasks.size === 1 && blocks.every((block) => membership.some((entry) =>
    entry.task === candidate && coversBlock(entry.part, block))) ? candidate : null
  const transport = knownParent ?? (membership.length ? expectedParent : null)
  const task = ctsNumber(write?.task, result?.task, verifiedTask)
  const sourceState = name === 'sap_revert_source' ? (result?.reverted === true ? 'ACTIVE' : null) :
    result?.state === 'INACTIVE' ? 'INACTIVE' :
      result?.state === 'ACTIVE' || result?.activated === true ? 'ACTIVE' : null
  const activationIssues = result?.activationIssues === true || write?.activationIssues === true || Number.isInteger(write?.activationRc) && write.activationRc >= 8
  return { id, ...(plan.identity ? { identity: plan.identity } : {}), operation: name, object: operationObject({ ...plan, result }), transport, task, sourceState, ...(activationIssues ? { activationIssues } : {}),
    target: summary.target ?? null, etag: result?.etag ?? null, expectedEtag: summary.expectedEtag ?? null,
    profileId: scope?.profileId ?? null, system: scope?.system ?? null, client: scope?.client ?? null,
    destinationDigest: scope?.destinationDigest ?? null,
    ...(plan.localSource?.sourceHash ? { sourceHash: plan.localSource.sourceHash } : {}),
    ...(plan.localSource?.baselineSha ? { baselineSha: plan.localSource.baselineSha } : {}),
    ...(plan.localSource?.path ? { filePath: plan.localSource.path } : {}),
    ...(plan.localSource?.fileDigest ? { fileDigest: plan.localSource.fileDigest } : {}), updatedAt,
    ...(result?.maintenanceDialog ? { maintenanceDialog: {
      functionGroup: redactText(result.maintenanceDialog.functionGroup ?? ''),
      authorizationGroup: redactText(result.maintenanceDialog.authorizationGroup ?? ''),
      transportObject: redactText(result.maintenanceDialog.transportObject ?? '')
    } } : {}) }
}

// Operation receipts may carry optional batch metadata without changing the
// persisted schema for single-operation plans.
export function fromOperationOutcome(plan, result, principal, { batchId, stepIndex } = {}) {
  const receipt = operationOutcome(plan, result, principal)
  if (!receipt) return null
  return { ...receipt, ...(typeof batchId === 'string' && batchId ? { batchId } : {}),
    ...(Number.isInteger(stepIndex) ? { stepIndex } : {}) }
}

export const receiptTime = (value) => typeof value === 'number' ? value : Date.parse(value ?? '') || 0

export function attemptObject(attempt) {
  return attempt?.method ? `CLASS ${attempt.name} → ${attempt.method}` : `${attempt?.type} ${attempt?.name}`
}

export function fromMethodAttempt(attempt) {
  return { ...attempt, type: 'CLASS', object: attemptObject(attempt) }
}

export function fromSourceAttempt(attempt) {
  return { ...attempt, object: attemptObject(attempt) }
}

// Coalesce only the mirrored copy of the same generic write. Content ETags are
// reusable across independent uploads and cannot establish identity.
export function coalesceConfirmedReceipts({ methodAttempts = [], sourceAttempts = [], operationReceipts = [] } = {}) {
  const sourceSet = new Set(sourceAttempts)
  const genericOperationIds = new Set(operationReceipts
    .filter((record) => record?.operation === 'sap_write_source' || record?.operation === 'sap_write_class_part')
    .map((record) => record.id).filter((id) => typeof id === 'string'))
  const entries = [...methodAttempts, ...sourceAttempts].filter((attempt) =>
    !(sourceSet.has(attempt) && typeof attempt.operationId === 'string' && genericOperationIds.has(attempt.operationId)))
  return { entries, genericOperationIds }
}

const draftKey = (destination, target, etag) => JSON.stringify([destination, target.type, target.name, etag])

// Single draft-resolution index for source and operation receipts. A draft is
// resolved only by a later activation or revert of the same destination,
// object and ETag; the destination comes from each receipt, never from the
// currently bound profile.
export function resolveInactiveDrafts(receipts = []) {
  const resolutions = new Map()
  for (const record of receipts) {
    if ((record.operation !== 'sap_activate' && record.operation !== 'sap_revert_source') || !record.expectedEtag) continue
    const destination = destinationOfRecord(record)
    if (!destination) continue
    const target = record.target ?? {}
    if (!target.type || !target.name) continue
    const time = receiptTime(record.updatedAt)
    if (!time) continue
    const key = draftKey(destination, target, record.expectedEtag)
    const kind = record.operation === 'sap_activate' ? 'activated' : 'reverted'
    const previous = resolutions.get(key)
    if (!previous || time >= previous.time) resolutions.set(key, { time, kind })
  }
  function resolutionFor(record, etag) {
    const destination = destinationOfRecord(record)
    const target = record?.target ?? {}
    if (!destination || typeof etag !== 'string' || !target.type || !target.name) return null
    return resolutions.get(draftKey(destination, target, etag)) ?? null
  }
  return { resolutions, resolutionFor }
}

// Project every confirmed publication into one chronological list, dropping
// drafts that were later reverted.
export function collectPublishedReceipts({ operationReceipts = [], sourceAttempts = [],
  isOnBoundDestination = () => true, resolutionFor = () => null } = {}) {
  const publications = []
  for (const record of operationReceipts) {
    if (record.operation !== 'sap_write_source' || !record.target ||
        typeof record.filePath !== 'string' || !isOnBoundDestination(record)) continue
    const time = receiptTime(record.updatedAt)
    if (!time) continue
    if (record.sourceState === 'INACTIVE' && record.etag) {
      const resolution = resolutionFor(record, record.etag)
      if (resolution?.kind === 'reverted' && resolution.time >= time) continue
    }
    publications.push({ path: record.filePath, object: `${record.target.type}:${record.target.name}`, time,
      fileDigest: record.fileDigest, sourceHash: record.sourceHash, baselineSha: record.baselineSha, etag: record.etag })
  }
  for (const attempt of sourceAttempts) {
    if (attempt.state !== 'confirmed' || typeof attempt.path !== 'string' || !attempt.type || !attempt.name ||
        !isOnBoundDestination(attempt)) continue
    const time = receiptTime(attempt.confirmedAt)
    if (!time) continue
    const record = { route: attempt.route, target: { type: attempt.type, name: attempt.name } }
    if (attempt.type === 'FUNCTION' && attempt.etag) {
      const resolution = resolutionFor(record, attempt.etag)
      if (resolution?.kind === 'reverted' && resolution.time >= time) continue
    }
    publications.push({ path: attempt.path, object: `${attempt.type}:${attempt.name}`, time,
      fileDigest: attempt.fileDigest, sourceHash: attempt.sourceHash, baselineSha: attempt.baselineSha, etag: attempt.etag })
  }
  return publications
}

// Credit a local file only when its current bytes match the latest confirmed
// publication for that path and baseline.
export async function findPublishedLocalPaths(files, publications, { baselines = {}, context, signal } = {}) {
  const published = new Set()
  for (const file of files) {
    if (!file.object) continue
    const baseline = baselines[file.object]
    const [latest] = publications.filter((item) => item.path === file.path && item.object === file.object &&
      (!item.baselineSha || !baseline?.sha || item.baselineSha === baseline.sha)).sort((a, b) => b.time - a.time)
    if (!latest) continue
    const current = await readRelativeFile(context.workspace.path, file.path,
      { maxBytes: 4 * 1024 * 1024, signal }).catch(() => null)
    if (!current) continue
    const matches = typeof latest.fileDigest === 'string'
      ? current.digest === latest.fileDigest
      : typeof latest.sourceHash === 'string' &&
        digest(normalizeLines(current.bytes.toString('utf8'))) === latest.sourceHash
    if (matches) published.add(file.path)
  }
  return published
}
