// Multi-object batch publish engine: one durable plan, two-phase preflight and
// sequential per-step execution on top of the generic SAP operation journal.
// The plan lives in `sap-operations-v1-*` with `version: 1` and is recognised by
// `kind: 'batch'`, so existing single-operation journals keep working unchanged.

import { bufferArgs } from '../abap/abap-class-methods.mjs'
import { compareSnapshots, sourceText } from '../git/diff.mjs'
import { formatToolDiagnostics, isPreMutationBadRequest, toolDiagnostics } from '../sap/sap-diagnostics.mjs'
import { isSyntaxConfirmed, readObjectStatus } from '../sap/sap-preflight.mjs'
import {
  evidence, goVerifiedFastPathMutations, mutationError, mutationEvidence, preflight, reconciliationBlockEvidence,
  recoveryProjectionDigest, summaryFor, validateOperationCredentials, validateTool, verifiedResult
} from '../sap/sap-operation-rules.mjs'
import { cleanDiffStats, diffStatsFor, proposalLabel, storedLabel, sumDiffStats } from './proposal-label.mjs'
import { fromOperationOutcome } from '../sap/sap-receipt.mjs'
import { ctsRows } from '../sap/sap-cts.mjs'
import { canonical, digest, normalizeLines, TRANSPORT_PATTERN } from '../sap/sap-route.mjs'
import { classifyStep, orderBatch, referencedUpstreamTargets, stepTarget } from './publish-order.mjs'

const batchName = 'sap_publish_batch'
const batchSchemaVersion = 1
const maxSteps = 25
const batchStates = new Set(['pending', 'submitted', 'confirmed', 'partial_stopped', 'unknown', 'dismissed'])
const stepStates = new Set(['pending', 'submitted', 'confirmed', 'failed_preflight', 'unknown', 'unattempted'])
const syntaxModes = new Set(['verified_at_preflight', 'deferred_upstream', 'backend_post_write'])
const batchTools = new Set(['sap_write_source', 'sap_write_ddic', 'sap_write_class_blocks', 'sap_write_class_part', 'sap_activate', 'sap_create_package'])
const settledStates = new Set(['confirmed', 'failed_preflight', 'unknown', 'unattempted'])
const hex = /^[a-f0-9]{64}$/

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))
const pick = (value, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(value ?? {}, key)).map((key) => [key, value[key]]))
const sortValues = (items) => [...items].sort((a, b) => canonical(a).localeCompare(canonical(b), 'en'))
const targetMatches = (actual, expected) => typeof actual?.name === 'string' && actual.name.toUpperCase() === expected.name &&
  actual.type === expected.type && (actual.method ?? '') === (expected.method ?? '') && (actual.section ?? '') === (expected.section ?? '')
const batchError = (code, message) => Object.assign(new Error(message), { sapCode: code, mutationMayHaveOccurred: false })

export function basePreflightDigest(preview) {
  // Syntax and the rendered patch are deliberately excluded: upstream steps can
  // fix a deferred syntax error after approval without invalidating the review.
  const facts = pick(preview, ['system', 'target', 'expectedEtag', 'transport', 'writeState', 'packageName',
    'creation', 'changed', 'locks', 'occupancy', 'request', 'removedTableFields', 'tasks', 'sourceEtags'])
  if (facts.packageName === undefined && typeof preview?.occupancy?.packageName === 'string') {
    facts.packageName = preview.occupancy.packageName
  }
  if (facts.creation === undefined) facts.creation = false
  return digest(facts)
}

const hasClassParts = (parts) => record(parts) &&
  Object.values(parts).some((lines) => Array.isArray(lines) && lines.length > 0)

// The adapter accepts `classParts` only for a whole CLASS buffer; an empty or
// foreign classParts object makes REPORT, INCLUDE, INTERFACE and FUNCTION fail.
function syntaxPayload(target, source, classParts) {
  if (target.type === 'CLASS' && hasClassParts(classParts)) {
    return bufferArgs(target, { main: normalizeLines(source), parts: classParts })
  }
  const lines = normalizeLines(source)
  return { type: target.type, name: target.name, source: lines.length ? `${lines.join('\n')}\n` : '' }
}

function syntaxFacts(check) {
  return { ...pick(check, ['status', 'checkedSource', 'subrc', 'note']),
    ...(Array.isArray(check?.errors) ? { errors: check.errors } : {}) }
}

function statusFacts(status, target) {
  if (!targetMatches(status?.occupancy, target)) throw new Error('Could not verify SAP CTS occupancy for the selected object.')
  const entries = sortValues(ctsRows(status.occupancy).map((entry) => pick(entry, ['trkorr', 'task', 'owner', 'modifiable', 'part'])))
  const facts = { occupancy: { ...pick(status.occupancy, ['type', 'name', 'packageName', 'supported']), entries } }
  if (!targetMatches(status.locks, target) || typeof status.locks.locked !== 'boolean' || status.locks.locked) {
    throw new Error('The selected SAP object has an editor lock or an unverified lock state.')
  }
  facts.locks = pick(status.locks, ['type', 'name', 'locked', 'owner', 'own'])
  return facts
}

async function requestFacts(call, transport) {
  async function headerFor(trkorr) {
    const { header } = await call('sap_get_transport', { transport: trkorr }) ?? {}
    if (!TRANSPORT_PATTERN.test(trkorr) || header?.trkorr !== trkorr || header.status !== 'D' ||
        (header.strkorr != null && header.strkorr !== '' && !TRANSPORT_PATTERN.test(header.strkorr))) {
      throw new Error('Could not verify a modifiable SAP request or task.')
    }
    return { trkorr, status: header.status, parent: header.strkorr || null, owner: header.user ?? null }
  }
  const selected = await headerFor(transport)
  if (!selected.parent) return { selected }
  const parent = await headerFor(selected.parent)
  if (parent.parent) throw new Error('Could not verify the parent SAP request.')
  return { selected, parent }
}

// The safe fallback for a whole-source step whose forward reference is not yet
// active in SAP: verify the same ETag, SM12/CTS facts and the draft syntax, then
// build the unified patch locally. No mutation and no Go-core change is needed.
export async function deferredSourcePreview(call, args, summary, scope, classParts) {
  const target = summary.target
  const inactive = target.type === 'FUNCTION'
  const creation = args.expectedEtag === 'new'
  let source = null
  if (creation) {
    let present = false
    try {
      await call('sap_read_source', inactive ? { ...target, state: 'LATEST' } : target)
      present = true
    } catch (error) {
      if (!['HTTP_404', 'NO_CODE'].includes(error?.sapCode)) throw error
    }
    if (present) throw new Error('SAP already contains the object proposed for creation.')
  } else {
    source = await call('sap_read_source', inactive ? { ...target, state: 'LATEST' } : target)
    if (source?.etag !== args.expectedEtag) throw new Error('The SAP source ETag changed. Read the source again.')
    if (!Array.isArray(source.lines) || source.lines.some((line) => typeof line !== 'string')) {
      throw new Error('SAP returned an unexpected source for the proposed change.')
    }
  }
  const status = await readObjectStatus(call, target)
  const facts = statusFacts(status, target)
  const request = summary.transport ? await requestFacts(call, summary.transport) : null
  if (!request && facts.occupancy.packageName !== '$TMP') throw new Error('Select a modifiable SAP request or task.')
  const parent = request?.parent?.trkorr ?? request?.selected.trkorr
  if (parent && facts.occupancy.entries.some((entry) => entry.modifiable && entry.trkorr !== parent)) {
    throw new Error('The object is already assigned to another open SAP request.')
  }
  const proposed = normalizeLines(args.source)
  const check = await call('sap_check_source', syntaxPayload(target, args.source, classParts))
  if (!Array.isArray(check?.errors)) throw new Error('SAP returned an incomplete syntax check.')
  const patch = source
    ? await compareSnapshots(new Map([[target.name, sourceText(source.lines)]]),
      new Map([[target.name, sourceText(proposed)]]))
    : await compareSnapshots(new Map(), new Map([[target.name, sourceText(proposed)]]))
  return {
    system: scope.system, target: { type: target.type, name: target.name }, expectedEtag: args.expectedEtag,
    transport: summary.transport ?? null, writeState: inactive ? 'INACTIVE' : 'ACTIVE',
    packageName: facts.occupancy.packageName ?? null, creation, changed: true,
    ...facts, ...(request ? { request } : {}), diff: patch.patch, syntax: syntaxFacts(check)
  }
}

const previewFields = ['system', 'target', 'expectedEtag', 'transport', 'writeState', 'packageName', 'creation', 'changed',
  'syntax', 'removedTableFields', 'warning', 'note', 'locks', 'occupancy', 'request']

export function createMultiPublish(deps) {
  const { load, save, find, keyFor, session, scopeFor, assertRouteCanWrite, readStepArgs, hasFastLocal, verifyLocalFileDigest,
    onLocalSourceConfirmed, pendingPublication, activeSubmissions, staleReview, credentialGuard, redactText } = deps

  function invalidPlan(plan) {
    if (!record(plan) || plan.version !== 1 || plan.kind !== 'batch') return true
    if (plan.batchSchemaVersion !== batchSchemaVersion) return true
    if (plan.name !== batchName || !hex.test(plan.id ?? '') || !hex.test(plan.identity ?? '')) return true
    if (!batchStates.has(plan.state) || !hex.test(plan.routeProof ?? '')) return true
    if (!Array.isArray(plan.steps) || !plan.steps.length || plan.steps.length > maxSteps) return true
    if (!hex.test(plan.preflightDigest ?? '') || !hex.test(plan.argsDigest ?? '')) return true
    if (!record(plan.summary) || plan.summary.stepCount !== plan.steps.length ||
        !Array.isArray(plan.summary.targets) || plan.summary.targets.length !== plan.steps.length ||
        !Array.isArray(plan.summary.transports) ||
        plan.summary.transports.some((item) => !TRANSPORT_PATTERN.test(item))) return true
    if (!Array.isArray(plan.cycleWarnings) || plan.cycleWarnings.some((warning) => !Array.isArray(warning))) return true
    for (const [field, value] of [['activeStepIndex', plan.activeStepIndex], ['failedStepIndex', plan.failedStepIndex],
      ['uncertainStepIndex', plan.uncertainStepIndex]]) {
      if (value === null || value === undefined) continue
      if (!Number.isInteger(value) || value < 0 || value >= plan.steps.length) return true
      void field
    }
    return plan.steps.some((step, index) => !record(step) || step.index !== index || !hex.test(step.id ?? '') ||
      !batchTools.has(step.name) || !stepStates.has(step.state) || !Number.isInteger(step.tier) ||
      typeof step.subTier !== 'string' || typeof step.tierLabel !== 'string' || !record(step.summary) ||
      !record(step.preview) || !hex.test(step.argsDigest ?? '') || !hex.test(step.basePreflightDigest ?? '') ||
      !syntaxModes.has(step.syntaxMode) || !Array.isArray(step.dependsOn) ||
      step.dependsOn.some((item) => typeof item !== 'string') || !hex.test(step.recoveryDigest ?? '') ||
      step.classParts !== undefined && (!record(step.classParts) || Object.values(step.classParts).some((lines) =>
        !Array.isArray(lines) || lines.some((line) => typeof line !== 'string'))))
  }

  const isBatch = (plan) => plan?.kind === 'batch'

  function recoveryStep(plan) {
    const index = Number.isInteger(plan.uncertainStepIndex) ? plan.uncertainStepIndex : plan.activeStepIndex
    return Number.isInteger(index) ? plan.steps[index] : null
  }

  function reconcile(plan) {
    const step = recoveryStep(plan)
    return step ? deps.reconcileStepReads(step) : []
  }

  const needsRecoveryFile = (plan) => Boolean(recoveryStep(plan)?.argsFile && !recoveryStep(plan)?.recoveryDigest)

  const recoverySummary = (plan) => recoveryStep(plan)?.summary ?? plan.summary

  function visible(plan) {
    if (plan.state !== 'submitted' || activeSubmissions.has(plan.id)) return plan
    const index = Number.isInteger(plan.activeStepIndex) ? plan.activeStepIndex : plan.uncertainStepIndex
    return {
      ...plan, state: 'unknown', activeStepIndex: null, uncertainStepIndex: index,
      ...(Number.isInteger(index) ? { steps: plan.steps.map((step, position) => position === index
        ? { ...step, state: 'unknown', error: { code: 'SUBMISSION_INTERRUPTED',
          message: 'The previous SAP submission could not be verified. Inspect SAP and CTS before submitting a new operation.' } }
        : step) } : {})
    }
  }

  function publicPlan(plan) {
    const report = {
      id: plan.id, kind: 'batch', name: plan.name, state: plan.state, batchSchemaVersion: plan.batchSchemaVersion,
      summary: plan.summary, scope: pick(plan.scope, ['workspaceId', 'profileId', 'system', 'client']),
      preflightDigest: plan.preflightDigest, argsDigest: plan.argsDigest, cycleWarnings: plan.cycleWarnings,
      activeStepIndex: plan.activeStepIndex ?? null, failedStepIndex: plan.failedStepIndex ?? null,
      uncertainStepIndex: plan.uncertainStepIndex ?? null, createdAt: plan.createdAt, updatedAt: plan.updatedAt,
      canPrepareRemaining: plan.state === 'partial_stopped' && Number.isInteger(plan.failedStepIndex) &&
        plan.steps.slice(plan.failedStepIndex).every((step) => Boolean(step.localSource || step.argsFile)),
      steps: plan.steps.map((step) => ({
        index: step.index, id: step.id, name: step.name, state: step.state, tier: step.tier,
        subTier: step.subTier, tierLabel: step.tierLabel,
        target: step.summary.target ?? (typeof step.summary.packageName === 'string'
          ? { type: 'DEVC', name: step.summary.packageName } : null),
        transport: step.summary.transport ?? null, expectedEtag: step.summary.expectedEtag ?? null,
        packageName: step.summary.packageName ?? null, syntaxMode: step.syntaxMode,
        ...(cleanDiffStats(step.diffStats) ? { diffStats: cleanDiffStats(step.diffStats) } : {}),
        dependsOn: step.dependsOn, deferredSyntax: step.deferredSyntax ?? null, receiptId: step.receiptId ?? null,
        sentAt: step.sentAt ?? null, updatedAt: step.updatedAt,
        ...(step.result ? { result: step.result } : {}), ...(step.error ? { error: step.error } : {})
      }))
    }
    const total = sumDiffStats(plan.steps.map((step) => step.diffStats))
    if (total) report.diffStats = total
    if (plan.state === 'submitted' || plan.state === 'unknown' || plan.dismissedUnknown) report.reconciliation = reconcile(plan)
    if ((plan.state === 'unknown' || plan.dismissedUnknown) && needsRecoveryFile(plan)) report.recoveryArgsFileRequired = true
    const removed = plan.steps.flatMap((step) => {
      const fields = Array.isArray(step.preview?.removedTableFields)
        ? step.preview.removedTableFields.filter((field) => typeof field === 'string') : []
      const name = step.summary.target?.name
      return fields.length && name ? fields.map((field) => `${name}: ${field}`) : []
    })
    if (removed.length) report.destructiveWarning = removed.join(', ')
    return structuredClone(report)
  }

  function prepareForStore(plan) {
    const terminal = ['confirmed', 'unknown', 'dismissed', 'partial_stopped'].includes(plan.state)
    return {
      ...plan,
      steps: plan.steps.map((step) => terminal || settledStates.has(step.state)
        ? (({ args, classParts, ...rest }) => rest)(step) : step)
    }
  }

  async function loadStepInput(context, item, signal, guard, verifyLocalSource) {
    if (item?.localSource) {
      const descriptor = item.localSource
      if (typeof descriptor.path !== 'string' || typeof descriptor.transport !== 'string') {
        throw new Error('Choose a local SAP source and its transport.')
      }
      const verified = await verifyLocalSource(context, { path: descriptor.path, transport: descriptor.transport,
        allowSyntaxError: true,
        ...(descriptor.description ? { description: descriptor.description } : {}) }, signal)
      if (!record(verified?.args) || !record(verified?.record)) throw new Error('The local source inspection is unavailable.')
      const isClassPart = verified.operation === 'sap_write_class_part' || Boolean(verified.record.part)
      const stepName = isClassPart ? 'sap_write_class_part' : (item.name ?? 'sap_write_source')
      if (!batchTools.has(stepName)) throw new Error('Choose a supported SAP object for the batch.')
      const localSource = isClassPart
        ? {
          path: descriptor.path, transport: descriptor.transport, type: 'CLASS', name: verified.args.name,
          part: verified.args.part,
          baselineSha: verified.record.baselineSha, fileDigest: verified.record.fileDigest,
          sourceHash: verified.record.sourceHash,
          ...(verified.args.expectedEtag ? { expectedEtag: verified.args.expectedEtag } : {})
        }
        : {
          path: descriptor.path, transport: descriptor.transport, type: verified.args.type, name: verified.args.name,
          baselineSha: verified.record.baselineSha, fileDigest: verified.record.fileDigest,
          sourceHash: verified.record.sourceHash, expectedEtag: verified.args.expectedEtag,
          ...(descriptor.description ? { description: descriptor.description } : {})
        }
      if (!deps.validLocalSource(localSource) ||
          ['baselineSha', 'fileDigest', 'sourceHash'].some((key) => descriptor[key] && descriptor[key] !== localSource[key])) {
        throw new Error('The local source proposal is invalid.')
      }
      return { name: stepName,
        args: isClassPart ? { ...verified.args } : { ...verified.args, ...(descriptor.description ? { description: descriptor.description } : {}) },
        localSource, ...(verified.parts ? { classParts: verified.parts } : {}),
        ...(verified.syntaxError ? { syntaxError: true, syntaxCheck: verified.syntaxCheck } : {}) }
    }
    const name = item?.name
    if (!batchTools.has(name)) throw new Error('Choose a supported SAP object for the batch.')
    const withTransport = (args) => item.transport && args.transport === undefined && args.packageName !== '$TMP'
      ? { ...args, transport: item.transport } : args
    if (item.argsFile !== undefined) {
      const input = await deps.fileInput(context.workspace.path, item.argsFile, signal)
      const parsed = deps.parseArgs(input.args, guard)
      const args = withTransport(parsed)
      return { name, args, argsFile: item.argsFile, fileDigest: input.fileDigest,
        ...(args === parsed ? {} : { argsTransport: item.transport }) }
    }
    const parsed = deps.parseArgs(item.args ?? {}, guard)
    const args = withTransport(parsed)
    if (Buffer.byteLength(canonical(args)) > 24 * 1024) throw new Error('Use argsFile for SAP arguments larger than 24 KiB.')
    return { name, args }
  }

  async function prepare(context, input, signal, onCreated, options = {}) {
    const scope = scopeFor(context)
    const profile = context.profile ?? context.saved?.profile
    const guard = credentialGuard(profile)
    if (!record(input) || !Array.isArray(input.steps)) throw new Error('A batch requires a list of SAP objects.')
    if (!input.steps.length) throw new Error('A batch requires at least one SAP object.')
    if (input.steps.length > maxSteps) throw new Error(`A batch may contain at most ${maxSteps} SAP objects.`)
    const verifyLocalSource = options.verifyLocalSource ?? deps.verifyLocalSource
    const prepared = []
    for (const item of input.steps) {
      const loaded = await loadStepInput(context, item, signal, guard, verifyLocalSource)
      const summary = summaryFor(loaded.name, loaded.args)
      if (loaded.name === 'sap_write_source' && (summary.target?.method || summary.target?.section)) {
        throw new Error('Prepare a narrow class method or section write as its own operation.')
      }
      prepared.push({ ...loaded, summary })
    }
    const ordered = orderBatch(prepared)
    await assertRouteCanWrite(scope, profile)
    const key = keyFor(scope)
    let sessionRedact
    let label = {}
    const stepsWithPreview = await session(context, signal, async (adapterSession) => {
      // File-backed profiles resolve their credentials inside the adapter
      // session; the batch must validate with the same resolved guard.
      const sessionGuard = adapterSession.hasCredentialText ?? guard
      sessionRedact = adapterSession.redactText ?? (profile ? redactText(profile) : undefined)
      if (typeof input.description === 'string' && sessionGuard(input.description)) {
        throw new Error('SAP routing and credentials belong to the bound worktree profile.')
      }
      label = proposalLabel(input, sessionGuard)
      for (const step of prepared) {
        validateOperationCredentials(step.args, step.summary, step.argsFile, sessionGuard)
        if (step.localSource) deps.parseArgs({ localSource: step.localSource }, sessionGuard)
      }
      const output = []
      for (const [index, step] of ordered.steps.entries()) output.push(
        await phaseA(adapterSession, step, index, scope, profile, sessionGuard, ordered.steps.slice(0, index)))
      return output
    }, null)
    const steps = stepsWithPreview.map(({ step }) => step)
    const fingerprint = {
      version: 1, kind: 'batch',
      scope: pick(scope, ['workspaceId', 'workspaceDigest', 'profileId', 'system', 'client', 'routeDigest']),
      name: batchName,
      steps: steps.map(({ name, summary, argsDigest, argsFile, fileDigest, localSource, classParts, basePreflightDigest }) =>
        ({ name, target: stepTarget({ name, summary }), argsDigest, argsFile: argsFile ?? null,
          fileDigest: fileDigest ?? null, localSource: localSource ?? null, classParts: classParts ?? null,
          basePreflightDigest }))
    }
    const identity = digest(fingerprint)
    const entries = await load(key)
    const previous = entries.findLast((plan) => plan.identity === identity)
    if (previous && !['dismissed', 'partial_stopped'].includes(previous.state)) {
      if (previous.state === 'pending') {
        const nextUpdatedAt = new Date().toISOString()
        const refreshed = {
          ...previous,
          updatedAt: nextUpdatedAt === previous.updatedAt ? new Date(Date.now() + 1).toISOString() : nextUpdatedAt
        }
        await save(key, refreshed)
        if (typeof deps.rememberReview === 'function') {
          deps.rememberReview(refreshed, { redactText: sessionRedact, steps: stepsWithPreview.map(({ preview, ...facts }, index) =>
            ({ id: refreshed.steps[index].id, argsDigest: refreshed.steps[index].argsDigest, preview, ...facts })) })
        }
        if (typeof onCreated === 'function') onCreated()
        return refreshed
      }
      return previous
    }
    const priorId = previous?.id ?? null
    const id = digest([identity, priorId])
    for (const step of steps) {
      step.id = digest([identity, step.index, digest({ name: step.name, argsDigest: step.argsDigest,
        basePreflightDigest: step.basePreflightDigest })])
    }
    const summary = {
      stepCount: steps.length,
      transports: sortValues([...new Set(steps.map(({ summary: facts }) => facts.transport).filter(Boolean))]),
      targets: steps.map(({ name, summary: facts }) => stepTarget({ name, summary: facts }) ?? { type: 'DEVC', name: facts.packageName }),
      ...label
    }
    const createdAt = new Date().toISOString()
    const plan = {
      version: 1, kind: 'batch', batchSchemaVersion, id, identity, name: batchName, state: 'pending', scope,
      routeProof: deps.routeProof(scope), summary, preflightDigest: digest(steps.map((step) => step.basePreflightDigest)),
      argsDigest: digest(steps.map((step) => step.argsDigest)),
      recoveryDigest: digest([batchName, summary, steps.map((step) => step.recoveryDigest)]),
      activeStepIndex: null, failedStepIndex: null, uncertainStepIndex: null,
      cycleWarnings: ordered.cycleWarnings, steps, createdAt, updatedAt: createdAt
    }
    if (invalidPlan(plan)) throw batchError('SAP_JOURNAL_INVALID', 'Could not preserve a safe SAP batch plan.')
    await save(key, plan)
    if (typeof deps.rememberReview === 'function') {
      deps.rememberReview(plan, { redactText: sessionRedact, steps: stepsWithPreview.map(({ step, preview, ...facts }) =>
        ({ id: step.id, argsDigest: step.argsDigest, preview, ...facts })) })
    }
    if (typeof onCreated === 'function') onCreated()
    return plan
  }

  async function phaseA(adapterSession, prepared, index, scope, profile, guard, priorSteps) {
    const { call, list } = adapterSession
    const { name, args, argsFile, fileDigest, localSource, classParts, summary, argsTransport } = prepared
    const target = stepTarget({ name, summary })
    await validateTool(list, name, args, profile)
    validateOperationCredentials(args, summary, argsFile, guard)
    if (target && await pendingPublication(profile, target)) {
      throw new Error('Сначала проверьте результат предыдущей загрузки этого SAP-объекта.')
    }
    let preview
    let deferred = null
    try {
      preview = await preflight(name, args, scope, call, profile)
      if (prepared.syntaxError && name === 'sap_write_source') {
        const upstream = referencedUpstreamTargets({ name, summary, args, classParts }, priorSteps)
        if (!upstream.length) {
          throw Object.assign(new Error('Проверка полного класса с локальными частями в SAP завершилась ошибкой.'),
            { sapCode: 'SYNTAX_CHECK_FAILED' })
        }
        const errors = Array.isArray(prepared.syntaxCheck?.errors) ? prepared.syntaxCheck.errors : []
        deferred = {
          upstream,
          deferredSyntax: { errorCount: errors.length,
            lines: errors.map((entry) => entry?.line).filter((line) => Number.isInteger(line)).slice(0, 5) }
        }
      }
    } catch (error) {
      if (name !== 'sap_write_source' || error?.sapCode !== 'SYNTAX_CHECK_FAILED') throw error
      const upstream = referencedUpstreamTargets({ name, summary, args, classParts }, priorSteps)
      if (!upstream.length) throw error
      preview = await deferredSourcePreview(call, args, summary, scope, classParts)
      const errors = Array.isArray(preview.syntax.errors) ? preview.syntax.errors : []
      deferred = {
        upstream,
        deferredSyntax: { errorCount: errors.length,
          lines: errors.map((entry) => entry?.line).filter((line) => Number.isInteger(line)).slice(0, 5) }
      }
    }
    const tier = classifyStep({ name, summary })
    const now = new Date().toISOString()
    const syntaxMode = name === 'sap_write_ddic' || name === 'sap_write_class_blocks' || name === 'sap_write_class_part' ? 'backend_post_write' :
      deferred ? 'deferred_upstream' : 'verified_at_preflight'
    const step = {
      index, id: null, tier: tier.tier, subTier: tier.subTier, tierLabel: tier.tierLabel,
      name, state: 'pending', summary,
      argsDigest: digest(args), argsFile: argsFile ?? null, fileDigest: fileDigest ?? null,
      ...(localSource ? { localSource } : {}), ...(classParts ? { classParts } : {}),
      ...(argsTransport ? { argsTransport } : {}),
      basePreflightDigest: basePreflightDigest(preview),
      diffStats: diffStatsFor(name, preview),
      syntaxMode, dependsOn: deferred ? deferred.upstream : [], deferredSyntax: deferred?.deferredSyntax ?? null,
      ...(name === 'sap_write_class_blocks' ? { reconciliationBlocks: reconciliationBlockEvidence(args, preview) } : {}),
      preview: evidence(pick(preview, previewFields), profile, false, redactText(profile)),
      updatedAt: now,
      ...(argsFile || localSource ? {} : { args })
    }
    step.recoveryDigest = recoveryProjectionDigest(step)
    return { step, preview, ...(typeof deps.reviewFacts === 'function' ? deps.reviewFacts(name, args) : {}) }
  }

  async function prepareRemaining(context, id, signal, onCreated) {
    const scope = scopeFor(context)
    const plan = visible(find(await load(keyFor(scope)), scope, id))
    if (plan.state !== 'partial_stopped' || !Number.isInteger(plan.failedStepIndex)) {
      throw new Error('Only a batch stopped before a confirmed SAP change can continue with the remaining objects.')
    }
    const steps = plan.steps.slice(plan.failedStepIndex).map((step) => {
      if (step.localSource) {
        const { path, transport, description } = step.localSource
        return { name: step.name, localSource: { path, transport, ...(description ? { description } : {}) } }
      }
      if (step.argsFile) return { name: step.name, argsFile: step.argsFile, ...(step.argsTransport ? { transport: step.argsTransport } : {}) }
      throw new Error('The remaining objects must be prepared again from local sources or argument files.')
    })
    return prepare(context, { steps, ...storedLabel(plan.summary) }, signal, onCreated)
  }

  const emit = (plan, extra) => {
    if (typeof deps.onProgress !== 'function') return
    try {
      deps.onProgress({
        workspaceId: plan.scope.workspaceId,
        planId: plan.id,
        kind: 'batch',
        totalSteps: plan.steps.length,
        ...extra
      })
    } catch {
      // Progress notifications must never interrupt SAP execution.
    }
  }
  const stepStatesFor = (steps, activeIndex) => steps.map((entry, position) =>
    position === activeIndex ? 'running' : entry.state === 'submitted' ? 'running' : entry.state)
  const extractBatchTask = (plan) => {
    for (const step of plan.steps ?? []) {
      const task = step.result?.task ?? step.result?.write?.task
      if (typeof task === 'string' && task) return task
    }
    return plan.summary?.transports?.[0] ?? null
  }

  async function execute(context, id, signal, reviewDigest, verifyReview) {
    const scope = scopeFor(context)
    const key = keyFor(scope)
    const profile = context.profile ?? context.saved?.profile
    let plan = visible(find(await load(key), scope, id))
    if (reviewDigest && reviewDigest !== digest(plan)) throw staleReview()
    if (plan.state !== 'pending') return plan
    await assertRouteCanWrite(scope, profile)
    activeSubmissions.add(plan.id)
    const total = Math.max(1, plan.steps.length)
    const firstPendingIndex = Math.max(0, plan.steps.findIndex((entry) => entry.state !== 'confirmed'))
    const doneCount = plan.steps.filter((entry) => entry.state === 'confirmed').length
    const firstStep = plan.steps[firstPendingIndex]
    emit(plan, {
      phase: 'starting',
      state: 'submitting',
      stepIndex: firstPendingIndex,
      objectName: firstStep?.summary?.target?.name ?? firstStep?.summary?.packageName ?? '',
      objectType: firstStep?.summary?.target?.type ?? 'DEVC',
      stepStates: stepStatesFor(plan.steps, firstPendingIndex),
      pct: Math.max(5, Math.round((doneCount / total) * 100))
    })
    let terminalEmitted = false
    try {
      for (const [index, step] of plan.steps.entries()) {
        if (step.state === 'confirmed') continue
        signal?.throwIfAborted()
        const objectName = step.summary?.target?.name ?? step.summary?.packageName ?? ''
        const objectType = step.summary?.target?.type ?? 'DEVC'
        emit(plan, {
          phase: 'step_running',
          state: 'submitting',
          stepIndex: index,
          objectName,
          objectType,
          stepStates: stepStatesFor(plan.steps, index),
          pct: Math.max(8, Math.round((index / total) * 100))
        })
        let invoked = false
        let submitted = null
        let dispatchedArgs = null
        let result
        let failure
        try {
          result = await session(context, signal, async (adapterSession) => {
            const { call, principal, signal: stop = signal } = adapterSession
            const approved = await readStepArgs(context, step, stop, { fastLocal: true })
            if (digest(scopeFor(context)) !== digest(scope)) throw new Error('The worktree or SAP route changed.')
            await assertRouteCanWrite(scope, profile)
            await jitGate(adapterSession, step, approved, scope, profile)
            const latest = await load(key)
            if (digest(find(latest, scope, id)) !== digest(plan)) throw new Error('The saved SAP operation changed.')
            activeSubmissions.add(plan.id)
            const now = new Date().toISOString()
            submitted = {
              ...plan, state: 'submitted', activeStepIndex: index, submittedPrincipal: principal ?? plan.submittedPrincipal,
              updatedAt: now,
              steps: plan.steps.map((entry, position) => position === index
                ? { ...entry, state: 'submitted', sentAt: now, updatedAt: now } : entry)
            }
            await save(key, submitted)
            // Re-read the arguments immediately before dispatch so an edited
            // argsFile or local source cannot send its pre-marker content.
            let approvedNow = approved
            if (step.localSource && hasFastLocal) {
              await verifyLocalFileDigest(context, step.localSource, stop)
            } else {
              approvedNow = await readStepArgs(context, step, stop)
              if (digest(approvedNow) !== digest(approved)) {
                throw Object.assign(staleReview(), { mutationMayHaveOccurred: false })
              }
            }
            await verifyReview?.(stop)
            stop?.throwIfAborted()
            invoked = true
            dispatchedArgs = approvedNow
            return call(step.name, approvedNow, step.localSource
              ? (boundarySignal) => verifyLocalFileDigest(context, step.localSource, boundarySignal ?? stop)
              : undefined)
          }, step.name, { bindPrincipal: step.name === 'sap_create_transport' })
        } catch (error) {
          failure = error
        }
        if (failure) {
          const definite = !invoked || failure?.mutationMayHaveOccurred === false || isPreMutationBadRequest(failure)
          const settled = await persistSettlement(key, settle(plan, index, definite ? {
            stepState: 'failed_preflight', planState: 'partial_stopped', fields: { error: mutationError(failure, profile) }
          } : {
            stepState: 'unknown', planState: 'unknown', fields: { error: mutationError(failure, profile) }
          }), profile)
          terminalEmitted = true
          emit(settled, {
            phase: settled.state === 'unknown' ? 'step_unknown' : 'step_failed',
            state: settled.state,
            stepIndex: index,
            objectName,
            objectType,
            stepStates: settled.steps.map((entry) => entry.state),
            pct: Math.round((index / total) * 100),
            errorMessage: settled.steps[index]?.error?.message ?? settled.error?.message
          })
          return settled
        }
        let confirmed = false
        try {
          confirmed = verifiedResult(step, result)
        } catch {
          confirmed = false
        }
        if (!confirmed) {
          const settled = await persistSettlement(key, settle(plan, index, {
            stepState: 'unknown', planState: 'unknown',
            fields: { result: mutationEvidence(result, profile), error: mutationError({ code: 'UNVERIFIED_RESULT' }, profile) }
          }), profile)
          terminalEmitted = true
          emit(settled, {
            phase: 'step_unknown',
            state: 'unknown',
            stepIndex: index,
            objectName,
            objectType,
            stepStates: settled.steps.map((entry) => entry.state),
            pct: Math.round((index / total) * 100),
            errorMessage: settled.steps[index]?.error?.message ?? settled.error?.message
          })
          return settled
        }
        const now = new Date().toISOString()
        const stepPlan = { ...step, state: 'confirmed', preview: step.preview, scope: plan.scope, updatedAt: now }
        const receipt = fromOperationOutcome(stepPlan, result, submitted?.submittedPrincipal ?? plan.submittedPrincipal,
          { batchId: plan.id, stepIndex: index })
        const next = settle(plan, index, {
          stepState: 'confirmed', planState: 'pending',
          fields: { result: mutationEvidence(result, profile), ...(receipt ? { receiptId: receipt.id } : {}) }
        })
        try {
          await save(key, next, receipt ? { ...receipt, updatedAt: now } : null)
        } catch {
          const failedSave = {
            ...settle(next, index, { stepState: 'unknown', planState: 'unknown', fields: {
              error: { ...mutationError({ code: 'STATE_WRITE_FAILED' }, profile),
                message: 'The SAP result could not be saved. Inspect the result and the SAP operation status before continuing.' }
            } })
          }
          terminalEmitted = true
          emit(failedSave, {
            phase: 'step_unknown',
            state: 'unknown',
            stepIndex: index,
            objectName,
            objectType,
            stepStates: failedSave.steps.map((entry) => entry.state),
            pct: Math.round((index / total) * 100),
            errorMessage: failedSave.error?.message
          })
          return failedSave
        }
        emit(next, {
          phase: 'step_done',
          state: 'submitting',
          stepIndex: index,
          objectName,
          objectType,
          stepStates: next.steps.map((entry) => entry.state),
          pct: Math.round(((index + 1) / total) * 100)
        })
        if (step.localSource && typeof onLocalSourceConfirmed === 'function') {
          try {
            // Use the payload sent to SAP; re-inspecting after the write would
            // compare against the pre-write ETag and lose the checkpoint.
            await onLocalSourceConfirmed({ context, plan: stepPlan, args: dispatchedArgs, result, receipt })
          } catch {
            // The operation receipt remains the authoritative Task Close outcome.
          }
        }
        plan = next
      }
      plan = { ...plan, state: 'confirmed', activeStepIndex: null, uncertainStepIndex: null, updatedAt: new Date().toISOString() }
      await save(key, plan)
      terminalEmitted = true
      emit(plan, {
        phase: 'settled',
        state: 'confirmed',
        stepIndex: total - 1,
        objectName: plan.steps[total - 1]?.summary?.target?.name ?? plan.steps[total - 1]?.summary?.packageName ?? '',
        objectType: plan.steps[total - 1]?.summary?.target?.type ?? 'DEVC',
        stepStates: plan.steps.map(() => 'confirmed'),
        pct: 100,
        task: extractBatchTask(plan)
      })
      return plan
    } catch (unexpected) {
      if (!terminalEmitted) {
        const currentDoneCount = plan.steps.filter((entry) => entry.state === 'confirmed').length
        const currentPendingIndex = Math.max(0, plan.steps.findIndex((entry) => entry.state !== 'confirmed'))
        const currentStep = plan.steps[currentPendingIndex]
        emit(plan, {
          phase: 'step_unknown',
          state: 'unknown',
          stepIndex: currentPendingIndex,
          objectName: currentStep?.summary?.target?.name ?? currentStep?.summary?.packageName ?? '',
          objectType: currentStep?.summary?.target?.type ?? 'DEVC',
          stepStates: plan.steps.map((e) => e.state),
          pct: Math.round((currentDoneCount / total) * 100),
          errorMessage: mutationError(unexpected, profile).message
        })
      }
      throw unexpected
    } finally {
      activeSubmissions.delete(plan.id)
    }
  }

  function settle(plan, index, { stepState, planState, fields = {} }) {
    const now = new Date().toISOString()
    return {
      ...plan, state: planState, activeStepIndex: null,
      ...(planState === 'partial_stopped' ? { failedStepIndex: index, uncertainStepIndex: null } : {}),
      ...(planState === 'unknown' ? { uncertainStepIndex: index, failedStepIndex: null } : {}),
      updatedAt: now,
      steps: plan.steps.map((step, position) => {
        if (position === index) {
          const { args, classParts: _classParts, ...rest } = step
          return { ...rest, state: stepState, ...fields, updatedAt: now }
        }
        if (position > index && planState !== 'pending') {
          const { args, classParts: _classParts, ...rest } = step
          return { ...rest, state: 'unattempted', updatedAt: now }
        }
        return step
      })
    }
  }

  async function persistSettlement(key, plan, profile) {
    try {
      await save(key, plan)
      return plan
    } catch {
      return {
        ...plan, state: 'unknown', uncertainStepIndex: plan.failedStepIndex ?? plan.uncertainStepIndex,
        failedStepIndex: null, error: { ...mutationError({ code: 'STATE_WRITE_FAILED' }, profile),
          message: 'The SAP result could not be saved. Inspect the result and the SAP operation status before continuing.' }
      }
    }
  }

  async function jitGate(adapterSession, step, args, scope, profile) {
    const { call, list } = adapterSession
    await validateTool(list, step.name, args, profile)
    const summary = summaryFor(step.name, args)
    if (digest(summary) !== digest(step.summary)) {
      throw Object.assign(staleReview(), { mutationMayHaveOccurred: false })
    }
    await validateOperationCredentials(args, summary, step.argsFile ?? undefined, credentialGuard(profile))
    const target = stepTarget({ name: step.name, summary })
    if (target && await pendingPublication(profile, target)) {
      throw Object.assign(new Error('Сначала проверьте результат предыдущей загрузки этого SAP-объекта.'),
        { mutationMayHaveOccurred: false })
    }
    if (step.name === 'sap_write_source' && hasClassParts(step.classParts)) {
      const check = await call('sap_check_source', syntaxPayload(summary.target, args.source, step.classParts))
      if (!isSyntaxConfirmed(check, 'BUFFER')) {
        const details = toolDiagnostics({ syntax: check })
        throw Object.assign(new Error(formatToolDiagnostics('SAP не подтвердил синтаксис (BUFFER).', details)), {
          sapCode: 'SYNTAX_CHECK_FAILED', mutationMayHaveOccurred: false, details
        })
      }
    }
    if (!goVerifiedFastPathMutations.has(step.name)) {
      const preview = await preflight(step.name, args, scope, call, profile)
      if (basePreflightDigest(preview) !== step.basePreflightDigest) {
        throw Object.assign(staleReview(), { mutationMayHaveOccurred: false })
      }
      return preview
    }
  }

  return { isBatch, invalidPlan, visible, publicPlan, reconcile, recoverySummary, needsRecoveryFile, prepareForStore,
    prepare, prepareRemaining, execute, settle }
}

export const batchKind = batchName
export const batchVersion = batchSchemaVersion
