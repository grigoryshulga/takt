import { randomUUID } from 'node:crypto'
import { customerName, methodName, objectIdentifier } from '../abap/abap-names.mjs'
import { operationOutcome } from './sap-operation-outcome.mjs'
import { inspectMethodPublication, classKey, sourceJournalKey } from '../publish/method-publish.mjs'
import { inspectSourcePublication } from '../publish/source-publish.mjs'
import { createMultiPublish, basePreflightDigest, deferredSourcePreview } from '../publish/multi-publish.mjs'
import { isLocal, operationJournalKey, storageKey } from './sap-route.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { classPartKeys, sectionKeys } from './sap-cts.mjs'
import { destructiveMutations, lifecycleSummaryValid } from './sap-lifecycle-rules.mjs'
import { credentialRedactor, credentialTextGuard, isPreMutationBadRequest, redactTransportIdentifiers } from './sap-diagnostics.mjs'
import { cleanDiffStats, diffStatsFor, proposalLabel, storedLabel } from '../publish/proposal-label.mjs'
import { staleReview } from './review-provenance.mjs'
import { readRelativeFile } from '../git/safe-file.mjs'
import * as adapter from './sap.mjs'
import {
  DEFAULT_ENV_POLICY, adapterMutation, assertEnvPolicyAllowed, catalogFor, digest, evaluateEnvPolicy, evidence, fileInput,
  goVerifiedFastPathMutations, mutationError, mutationEvidence, mutations,
  operationInput, parseArgs, pick, preflight, preflightDigest, profileRoute, readReconciliation, reconcileReads, reconciliationBlockEvidence, recoveryNumber,
  recoveryProjectionDigest, recoveryProjectionConsistent, recoveryDigestValid, legacyRecoveryVerified, legacyFileRecoveryReads, record, scopeFor,
  standalonePreview, summaryFor, targetKey, validateOperationCredentials, validateTool, validLocalSource, verifiedResult
} from './sap-operation-rules.mjs'

const maxPending = 20
const maxHistory = 20
const version = 1
const journalPrefix = `sap-operations-v${version}-`
const states = new Set(['pending', 'submitted', 'confirmed', 'unknown', 'dismissed'])
const unresolvedSubmission = ({ state }) => state === 'submitted' || state === 'unknown'
const unresolved = (plan) => plan.state === 'pending' || unresolvedSubmission(plan)
const needsRecoveryFile = (plan) => Boolean(plan.argsFile && !plan.recoveryDigest && !legacyRecoveryVerified(plan))
const previewTools = new Set([...mutations.values()].filter(Boolean))
const activeSubmissions = new Set()
const queues = new Map()
const objectName = new RegExp(`^${objectIdentifier}$`)
const hex = /^[a-f0-9]{64}$/

function serial(key, action) {
  const result = (queues.get(key) ?? Promise.resolve()).then(action)
  const tail = result.then(() => undefined, () => undefined)
  queues.set(key, tail)
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key)
  })
  return result
}

function singlePlan(plan, preview = plan.preview) {
  const { id, name, state, summary, scope, argsDigest, argsFile, result, error, createdAt, updatedAt } = plan
  const hideLegacyNumber = name === 'sap_create_transport' && unresolvedSubmission(plan) && !plan.recoveryNumberDigest
  const visibleResult = hideLegacyNumber && result ? pick(result, Object.keys(result).filter((key) => key !== 'header')) : result
  const visibleError = hideLegacyNumber && error ? { ...error, number: undefined, transport: undefined } : error
  const label = storedLabel(plan.proposal)
  const stats = cleanDiffStats(plan.diffStats)
  const report = { id, name, state, preview, summary: Object.keys(label).length ? { ...summary, ...label } : summary, scope: pick(scope, ['workspaceId', 'profileId', 'system', 'client']),
    argsDigest, createdAt, updatedAt, ...(argsFile ? { argsFile } : {}), ...(visibleResult ? { result: visibleResult } : {}),
    ...(visibleError ? { error: mutationError(visibleError) } : {}),
    ...(stats ? { diffStats: { ...stats, fileCount: 1 } } : {}) }
  if (unresolvedSubmission(plan) || plan.dismissedUnknown) report.reconciliation = reconcileReads(plan)
  if (unresolvedSubmission(plan) && needsRecoveryFile(plan)) report.recoveryArgsFileRequired = true
  return structuredClone(report)
}

export function createSapOperations({ storage, session = adapter.withSapOperations, listWorkspaces, resolveWorkspaceHost,
  verifyLocalSource, readLocalSource, onLocalSourceConfirmed, onProgress, policy, config = DEFAULT_CORE_CONFIG }) {
  async function evaluatePolicy(context, options, signal) {
    if (typeof policy?.evaluate === 'function') {
      return policy.evaluate(context, options, signal)
    }
    const profile = context?.profile ?? context?.saved?.profile ?? null
    return evaluateEnvPolicy(DEFAULT_ENV_POLICY, { profile, ...options })
  }
  const emitSingle = (plan, extra) => {
    if (typeof onProgress !== 'function') return
    try {
      onProgress({
        workspaceId: plan.scope.workspaceId,
        planId: plan.id,
        kind: 'operation',
        stepIndex: 0,
        totalSteps: 1,
        objectName: plan.summary?.target?.name ?? plan.summary?.packageName ?? '',
        objectType: plan.summary?.target?.type ?? '',
        ...extra
      })
    } catch {
      // Progress notifications must never interrupt SAP execution.
    }
  }
  const isBoilerplateWarning = (text) => typeof text !== 'string' || !text ||
    /^Read-only preview,\s*no reservation/i.test(text) ||
    /^ETag was checked before activation/i.test(text)
  // A host-qualified workspace id names its execution host in the second field.
  const encodedHost = (workspaceId) => /^identity:wt2:([^:]+):[^:]+$/.exec(workspaceId ?? '')?.[1]

  // The host adapter owns the workspace-id format. A host-qualified identity that
  // cannot be decoded belongs to no local worktree: it must fail closed instead
  // of falling back to the GUI host or to the legacy "no host means local" rule.
  function localScope(context) {
    const encoded = encodedHost(context?.workspaceId)
    if (encoded === undefined) {
      const host = typeof resolveWorkspaceHost === 'function' ? resolveWorkspaceHost(context) : undefined
      return (host ?? context?.hostId ?? 'local') === 'local'
    }
    if (typeof resolveWorkspaceHost === 'function') return resolveWorkspaceHost(context) === 'local'
    try {
      return decodeURIComponent(encoded) === 'local'
    } catch {
      return false
    }
  }

  const livePreviews = new Map()
  const reviewPreviews = new Map()
  let previewGeneration = 0
  const recoveryReviews = new Map()

  function rememberReview(plan, data) {
    if (!plan || plan.state !== 'pending' || !hex.test(plan.preflightDigest ?? '')) {
      if (plan?.id) reviewPreviews.delete(plan.id)
      return
    }
    reviewPreviews.set(plan.id, {
      workspaceId: plan.scope.workspaceId, preflightDigest: plan.preflightDigest,
      kind: plan.kind === 'batch' ? 'batch' : 'single', ...data
    })
    if (reviewPreviews.size > maxPending) reviewPreviews.delete(reviewPreviews.keys().next().value)
  }

  function forgetReview(id) {
    reviewPreviews.delete(id)
  }

  function cachedReview(plan, kind) {
    const entry = reviewPreviews.get(plan.id)
    if (!entry || entry.kind !== kind || entry.workspaceId !== plan.scope.workspaceId ||
        entry.preflightDigest !== plan.preflightDigest) return null
    return entry
  }

  function cachedBatchReview(plan) {
    const entry = cachedReview(plan, 'batch')
    if (!entry || !Array.isArray(entry.steps) || entry.steps.length !== plan.steps.length) return null
    if (entry.steps.some((item, index) => item.id !== plan.steps[index].id ||
        item.argsDigest !== plan.steps[index].argsDigest)) return null
    return entry
  }

  function cachedSingleReview(plan) {
    const entry = cachedReview(plan, 'single')
    if (!entry || !record(entry.preview) || entry.argsDigest !== plan.argsDigest) return null
    return entry
  }

  function reviewFacts(name, args) {
    return {
      blockExpectations: [...requestedBlocks(args)],
      ...(name === 'sap_create_package' ? { packageFacts: pick(args, ['packageName', 'description', 'transportLayer', 'superPackage']) } : {})
    }
  }

  async function workspaceIds() {
    const { workspaces, truncated } = await listWorkspaces()
    if (!Array.isArray(workspaces) || truncated) throw new Error(`${config.hostName} returned an incomplete worktree registry.`)
    return new Set(workspaces.filter((entry) => entry.kind === 'worktree' && isLocal(entry) &&
      localScope({ workspaceId: entry.id, hostId: entry.hostId })).map(({ id }) => id))
  }

  function show(plan, preview, generation = previewGeneration) {
    if (generation === previewGeneration && plan.argsFile && preview && plan.state === 'pending') {
      livePreviews.set(plan.id, { workspaceId: plan.scope.workspaceId, preview })
      if (livePreviews.size > maxPending) livePreviews.delete(livePreviews.keys().next().value)
    }
    if (!unresolved(plan)) livePreviews.delete(plan.id)
    return plan.kind === 'batch' ? multi.publicPlan(plan) : singlePlan(plan, preview ?? livePreviews.get(plan.id)?.preview)
  }

  function workspaceKey(scope) {
    return operationJournalKey(scope.workspaceId)
  }

  function invalidJournal(key) {
    return Object.assign(new Error(`SAP journal ${key} is invalid. Restore its original journal or binding from a trusted backup before retrying.`), {
      sapCode: 'SAP_JOURNAL_INVALID', mutationMayHaveOccurred: false
    })
  }

  async function loadJournal(key) {
    const journal = await storage.get(key)
    if (journal == null) return { version, plans: [], confirmed: [] }
    if (journal.version !== version || !Array.isArray(journal.plans)) throw invalidJournal(key)
    const ids = new Set()
    let binding
    for (const plan of journal.plans) {
      const scope = plan?.scope
      if (!hex.test(plan?.id ?? '') || ids.has(plan.id) || !record(scope) || typeof scope.workspaceId !== 'string' || !scope.workspaceId ||
          workspaceKey(scope) !== key || !localScope({ workspaceId: scope.workspaceId }) ||
          !hex.test(scope.workspaceDigest ?? '') || !hex.test(scope.routeDigest ?? '') ||
          typeof scope.profileId !== 'string' || !/^[\w-]+$/.test(scope.profileId) ||
          typeof scope.system !== 'string' || !/^[\w-]+$/.test(scope.system) ||
          typeof scope.client !== 'string' || !/^\d{3}$/.test(scope.client) ||
          (scope.destinationDigest !== undefined && !hex.test(scope.destinationDigest))) throw invalidJournal(key)
      ids.add(plan.id)
      if (plan.kind === 'batch') {
        if (multi.invalidPlan(plan)) throw invalidJournal(key)
        if (plan.routeProof !== routeProof(scope)) throw invalidJournal(key)
        if (unresolved(plan)) {
          binding ??= (await storage.get(storageKey(scope.workspaceId)))?.profile ?? false
          if (binding && !matchesBinding(scope, binding)) throw invalidJournal(key)
        }
        continue
      }
      if (!mutations.has(plan.name) || !states.has(plan.state) ||
          (plan.reconciliationBlocks !== undefined && !Array.isArray(plan.reconciliationBlocks)) ||
          (plan.localSource !== undefined && !validLocalSource(plan.localSource)) ||
          !record(plan.preview) || !record(plan.summary) || !hex.test(plan.argsDigest ?? '') || !hex.test(plan.preflightDigest ?? '') ||
          !validSummary(plan)) throw invalidJournal(key)
      if (plan.routeProof !== undefined && plan.routeProof !== routeProof(scope)) throw invalidJournal(key)
      if (plan.recoveryDigest !== undefined && (!recoveryDigestValid(plan) ||
          !recoveryProjectionConsistent(plan) || plan.submittingPrincipal !== undefined && !hex.test(plan.submittingPrincipal) ||
          plan.name === 'sap_create_transport' && !plan.submittingPrincipal ||
          plan.name === 'sap_create_transport' &&
            plan.recoveryNumberDigest !== (recoveryNumber(plan) ? digest([plan.recoveryDigest, recoveryNumber(plan)]) : undefined))) throw invalidJournal(key)
      if (unresolved(plan)) {
        if (!recoveryProjectionConsistent(plan)) throw invalidJournal(key)
        binding ??= (await storage.get(storageKey(scope.workspaceId)))?.profile ?? false
        if (binding && !matchesBinding(scope, binding)) throw invalidJournal(key)
      }
    }
    const confirmed = journal.confirmed ?? journal.plans.map((plan) => operationOutcome(plan)).filter(Boolean)
    if (!Array.isArray(confirmed) || confirmed.some((value) => !hex.test(value?.id ?? '') ||
        !mutations.has(value.operation) || typeof value.object !== 'string')) throw invalidJournal(key)
    return { version, plans: journal.plans, confirmed }
  }

  async function load(key) {
    return (await loadJournal(key)).plans
  }

  const routeProof = (scope) => digest(pick(scope, [
    'workspaceId', 'workspaceDigest', 'profileId', 'system', 'client', 'routeDigest', 'destinationDigest'
  ]))

  function matchesBinding(scope, binding) {
    try {
      const { id, ...destination } = profileRoute(binding)
      return id === scope.profileId && digest({ id, ...destination }) === scope.routeDigest &&
        (!scope.destinationDigest || digest(destination) === scope.destinationDigest) &&
        destination.system === scope.system && destination.client === scope.client
    } catch {
      return false
    }
  }

  function validSummary(plan) {
    const { name, summary } = plan
    if (name === 'sap_create_transport') return typeof summary.text === 'string' && Boolean(summary.text)
    if (name === 'sap_create_package') {
      return objectName.test(summary.packageName ?? '') && /^[A-Z0-9]{1,20}$/.test(summary.transport ?? '') &&
        (summary.superPackage === undefined ||
          typeof summary.superPackage === 'string' && summary.superPackage.length <= 30 &&
          /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/.test(summary.superPackage) && summary.superPackage !== summary.packageName)
    }
    const basic = objectName.test(summary.target?.name ?? '') && /^[A-Z][A-Z0-9]{2,11}$/.test(summary.target.type ?? '') &&
      (!summary.target.method || methodName.test(summary.target.method)) &&
      (!summary.target.section || ['public', 'protected', 'private'].includes(summary.target.section)) &&
      (!summary.transport || /^[A-Z0-9]{1,20}$/.test(summary.transport))
    return basic && lifecycleSummaryValid(plan)
  }

  async function save(key, previous, plan, receipt = plan.kind === 'batch' ? null : operationOutcome(plan)) {
    if (previous === undefined) previous = await load(key)
    if (plan.kind === 'batch') plan = multi.prepareForStore(plan)
    const rest = previous.filter((entry) => entry.id !== plan.id)
    if (plan.kind !== 'batch' && ['confirmed', 'unknown', 'dismissed'].includes(plan.state)) {
      const { args, ...withoutPayload } = plan
      plan = withoutPayload
    }
    const active = [...rest.filter(unresolved), ...(unresolved(plan) ? [plan] : [])]
    const history = [...rest.filter((entry) => !unresolved(entry)), ...(!unresolved(plan) ? [plan] : [])].slice(-maxHistory)
    const { confirmed } = await loadJournal(key)
    if (receipt && !confirmed.some(({ id }) => id === receipt.id)) confirmed.push(receipt)
    const journal = { version, plans: [...active, ...history], confirmed }
    await storage.set(key, journal)
    if (digest(await storage.get(key)) !== digest(journal)) throw new Error('Could not verify the saved SAP operation state.')
  }

  function matching(entries, scope) {
    return entries.filter((plan) => plan.scope.workspaceDigest === scope.workspaceDigest && plan.scope.routeDigest === scope.routeDigest)
  }

  function onDestination(plan, scope) {
    const saved = plan.scope
    // Older journals lack a gateway fingerprint.
    return saved.destinationDigest ? saved.destinationDigest === scope.destinationDigest :
      saved.system === scope.system && saved.client === scope.client
  }

  async function* operationEntries(scope, includePending = false) {
    const keys = (await storage.keys()).filter((key) => key.startsWith(journalPrefix))
    const loaded = await Promise.all(keys.map(async (key) => ({ key, plans: await load(key) })))
    for (const { key, plans } of loaded) {
      for (const plan of plans) {
        if ((unresolvedSubmission(plan) || includePending && plan.state === 'pending') && onDestination(plan, scope)) {
          yield { key, plan }
        }
      }
    }
  }

  async function* publicationBlockers(profile) {
    const keys = (await storage.keys()).filter((key) => key.startsWith('method-publish-') || key.startsWith('source-publish-'))
    const loaded = await Promise.all(keys.map(async (key) => {
      const method = key.startsWith('method-publish-')
      const journal = await storage.get(key)
      if (!record(journal) || !Object.hasOwn(journal, 'pending')) return { key, invalid: true }
      const attempt = journal.pending
      if (attempt === null) return { key, skip: true }
      if (!validPublication(attempt, method)) return { key, invalid: true }
      const origin = attempt.route ?? (await storage.get(storageKey(attempt.workspaceId)))?.profile
      return { key, method, journal, attempt, origin }
    }))
    for (const entry of loaded) {
      if (entry.invalid) throw invalidJournal(entry.key)
      if (entry.skip) continue
      const { key, method, journal, attempt, origin } = entry
      const { name, transport, workspaceId } = attempt
      const target = method ? { type: 'CLASS', name, method: attempt.method } : { type: attempt.type, name }
      const keyFor = (route) => method ? classKey(route, name) : sourceJournalKey(route, `${target.type}:${name}`)
      try {
        if (origin && keyFor(origin) !== key) throw invalidJournal(key)
      } catch {
        throw invalidJournal(key)
      }
      const routeProven = keyFor(profile) === key
      if (!routeProven && origin) continue
      const plan = { id: digest([key, attempt]), name: 'sap_write_source', state: 'unknown',
        scope: { workspaceId }, summary: { target, transport }, preview: { target, transport } }
      yield { key, plan, journal, method, routeProven }
    }
  }

  function validPublication(value, method) {
    if (!record(value) || typeof value.workspaceId !== 'string' || !value.workspaceId ||
        !localScope({ workspaceId: value.workspaceId }) ||
        !customerName.test(value.name ?? '') ||
        !/^[A-Z0-9]{1,20}$/.test(value.transport ?? '') || typeof value.user !== 'string' || !/^[A-Z0-9_.@/-]{1,40}$/i.test(value.user) ||
        !['unknown', 'partial', 'conflict'].includes(value.state)) return false
    if (method) return methodName.test(value.method ?? '') && ['methodDigest', 'previousMethodDigest', 'classDigest'].every((field) => hex.test(value[field] ?? ''))
    return ['REPORT', 'INCLUDE', 'INTERFACE', 'CLASS', 'FUNCTION'].includes(value.type) &&
      typeof value.packageName === 'string' && ['sourceHash', 'previousHash', 'activeHash'].every((field) => hex.test(value[field] ?? '')) &&
      (value.type !== 'CLASS' || hex.test(value.partsHash ?? ''))
  }

  async function assertRouteCanWrite(scope, profile) {
    for await (const { plan } of operationEntries(scope)) throw blockedRoute(plan)
    if (listWorkspaces) {
      let ids
      for await (const { plan, routeProven } of publicationBlockers(profile)) {
        if (!routeProven) throw blockedRoute(plan)
        ids ??= await workspaceIds()
        if (!ids.has(plan.scope.workspaceId)) throw blockedRoute(plan)
      }
    }
  }

  function blockedRoute(plan) {
    return Object.assign(new Error('Inspect the earlier uncertain SAP outcome on this route and dismiss it after reconciliation.'), {
      sapCode: 'SAP_OPERATION_UNRESOLVED', mutationMayHaveOccurred: false,
      workspaceId: plan.scope.workspaceId, planId: plan.id
    })
  }

  async function recoveryRouteProven(plan, scope) {
    if (plan.scope.destinationDigest) return plan.scope.destinationDigest === scope.destinationDigest
    if (plan.scope.profileId === scope.profileId && plan.scope.routeDigest === scope.routeDigest) return true
    const binding = (await storage.get(storageKey(plan.scope.workspaceId)))?.profile
    try {
      const route = profileRoute(binding)
      const { id, ...destination } = route
      return id === plan.scope.profileId && digest(route) === plan.scope.routeDigest &&
        digest(destination) === scope.destinationDigest
    } catch {
      return false
    }
  }

  async function* recoveryEntries(context, scope) {
    const ids = await workspaceIds()
    for await (const entry of operationEntries(scope, true)) {
      const orphaned = !ids.has(entry.plan.scope.workspaceId)
      if (entry.plan.state === 'pending' && !orphaned) continue
      yield { ...entry, orphaned, routeProven: await recoveryRouteProven(entry.plan, scope) }
    }
    for await (const entry of publicationBlockers(context.profile ?? context.saved.profile)) {
      yield { ...entry, orphaned: !ids.has(entry.plan.scope.workspaceId) }
    }
  }

  async function findRecovery(context, scope, id, pending = false, ownPlan = false) {
    for await (const entry of recoveryEntries(context, scope)) {
      if (entry.plan.id !== id || activeSubmissions.has(id) || (entry.plan.state === 'pending') !== pending) continue
      if (!entry.orphaned && !(ownPlan && !entry.journal && !pending &&
          matching([entry.plan], scope).length)) throw new Error('Reconcile this SAP operation in its owning worktree.')
      if (!entry.routeProven) throw new Error('Use the original SAP profile or restore its verified worktree binding to prove the gateway.')
      return entry
    }
    throw new Error('This SAP operation is no longer available for reconciliation.')
  }

  function find(entries, scope, id) {
    const plan = matching(entries, scope).find((plan) => plan.id === id)
    if (!plan) throw new Error('SAP operation not found in this worktree and route.')
    return plan
  }

  function visible(plan) {
    if (plan.kind === 'batch') return multi.visible(plan)
    if (plan.state !== 'submitted' || activeSubmissions.has(plan.id)) return plan
    return { ...plan, state: 'unknown', error: { code: 'SUBMISSION_INTERRUPTED',
      message: 'The previous SAP submission could not be verified. Inspect SAP and CTS before submitting a new operation.' } }
  }

  function localSourceVerified(descriptor, verified) {
    try {
      const { args, record: facts } = verified ?? {}
      if (descriptor.part) {
        return descriptor.type === 'CLASS' && args.name === descriptor.name &&
          args.part === descriptor.part &&
          (args.expectedEtag ?? null) === (descriptor.expectedEtag ?? null) &&
          facts.baselineSha === descriptor.baselineSha && facts.fileDigest === descriptor.fileDigest &&
          facts.sourceHash === descriptor.sourceHash
      }
      return args.type === descriptor.type && args.name === descriptor.name &&
        args.expectedEtag === descriptor.expectedEtag &&
        facts.baselineSha === descriptor.baselineSha && facts.fileDigest === descriptor.fileDigest &&
        facts.sourceHash === descriptor.sourceHash
    } catch {
      return false
    }
  }

  async function verifiedLocalSource(context, descriptor, signal) {
    if (typeof verifyLocalSource !== 'function') throw new Error('Local source verification is unavailable.')
    const verified = await verifyLocalSource(context, descriptor, signal)
    if (!localSourceVerified(descriptor, verified)) {
      throw staleReview('Локальный файл, Git-база или версия SAP изменились. Подготовьте предложение заново.')
    }
    return verified
  }

  async function verifyLocalFileDigest(context, descriptor, signal) {
    try {
      const file = await readRelativeFile(context.workspace.path, descriptor.path,
        { maxBytes: 4 * 1024 * 1024, signal })
      if (file.digest === descriptor.fileDigest) return
    } catch {
      // A missing, replaced or unreadable file is still a definite pre-dispatch refusal.
    }
    throw Object.assign(staleReview('Локальный файл изменился или удалён. Подготовьте предложение заново.'),
      { mutationMayHaveOccurred: false })
  }

  async function confirmedInput(context, plan, signal, { fastLocal = false } = {}) {
    signal?.throwIfAborted()
    let input
    if (plan.localSource) {
      const reader = fastLocal && typeof readLocalSource === 'function' ? readLocalSource : null
      const verified = reader
        ? await reader(context, plan.localSource, signal)
        : await verifiedLocalSource(context, plan.localSource, signal)
      if (reader && !localSourceVerified(plan.localSource, verified)) {
        throw staleReview('Локальный файл, Git-база или версия SAP изменились. Подготовьте предложение заново.')
      }
      input = { args: { ...verified.args, ...(plan.name === 'sap_write_source' && plan.localSource.description
        ? { description: plan.localSource.description } : {}) } }
    } else {
      input = plan.argsFile ? await fileInput(context.workspace.path, plan.argsFile, signal) : { args: plan.args }
    }
    parseArgs(input.args, credentialTextGuard(context.profile?.credentials))
    if (digest(input.args) !== plan.argsDigest || (plan.argsFile && input.fileDigest !== plan.fileDigest) ||
        digest(summaryFor(plan.name, input.args)) !== digest(plan.summary)) {
      throw staleReview('The SAP arguments have changed. Prepare and review a new operation.')
    }
    return input.args
  }

  function requirePrincipal(expected, actual) {
    if (!expected || actual !== expected) throw Object.assign(new Error('Use the original SAP account for transport reconciliation.'), {
      sapCode: 'SAP_PRINCIPAL_MISMATCH', mutationMayHaveOccurred: false
    })
  }

  async function validateBeforeDispatch({ list, principal, hasCredentialText }, plan, args, profile) {
    validateOperationCredentials(args, plan.summary, plan.argsFile, hasCredentialText ?? credentialTextGuard(profile?.credentials))
    await validateTool(list, plan.name, args, profile)
    if (plan.name === 'sap_create_transport' && plan.submittingPrincipal) requirePrincipal(plan.submittingPrincipal, principal)
  }

  async function freshPreview(adapterSession, scope, plan, args, profile) {
    await validateBeforeDispatch(adapterSession, plan, args, profile)
    const fresh = await preflight(plan.name, args, scope, adapterSession.call, profile)
    if (preflightDigest(fresh) !== plan.preflightDigest) {
      throw staleReview('SAP preflight facts changed. Prepare and review a new operation.')
    }
    return fresh
  }

  async function loadPreview(context, id, signal) {
    const scope = scopeFor(context)
    const key = workspaceKey(scope)
    const plan = visible(find(await load(key), scope, id))
    if (plan.state !== 'pending') return { plan }
    const args = await confirmedInput(context, plan, signal)
    const profile = context.profile ?? context.saved?.profile
    const { preview, redactText } = await session(context, signal, async (adapterSession) => ({
      preview: await freshPreview(adapterSession, scope, plan, args, profile),
      redactText: adapterSession.redactText ?? credentialRedactor(profile?.credentials)
    }), null, { bindPrincipal: plan.name === 'sap_create_transport' })
    const latest = visible(find(await load(key), scope, id))
    if (digest(latest) !== digest(plan)) throw staleReview()
    return { plan, preview, args, redactText }
  }

  async function recoveryReads(context, plan, argsFile, signal) {
    if (plan.kind === 'batch') return multi.reconcile(plan)
    if (plan.recoveryDigest || legacyRecoveryVerified(plan)) return reconcileReads(plan)
    if (!plan.argsFile || argsFile === undefined) return []
    const { args } = await fileInput(context.workspace.path, argsFile, signal)
    return legacyFileRecoveryReads(plan, parseArgs(args, credentialTextGuard(context.profile?.credentials)))
  }

  async function prepareResolved(context, input, signal, onCreated, beforePersist) {
    const scope = scopeFor(context)
    const { name, args, argsFile, fileDigest, localSource } = input
    if (!mutations.has(name)) throw new Error('Choose a supported SAP mutation to prepare.')
    const policyEval = await evaluatePolicy(context, { operation: name }, signal)
    assertEnvPolicyAllowed(policyEval, { allowConfirm: true })
    const key = workspaceKey(scope)
    return serial(key, async () => {
      signal?.throwIfAborted()
      const { plans: entries, confirmed } = await loadJournal(key)
      const profile = context.profile ?? context.saved?.profile
      let label = {}
      const { preview, summary, principal, redactText } = await session(context, signal, async ({ list, call, principal,
        redactText, hasCredentialText = credentialTextGuard(profile?.credentials) }) => {
        await validateTool(list, name, args, profile)
        const summary = summaryFor(name, args)
        validateOperationCredentials(args, summary, argsFile, hasCredentialText)
        label = proposalLabel(input.proposal, hasCredentialText)
        if (localSource) parseArgs({ localSource }, hasCredentialText)
        if (name === 'sap_create_transport' && !principal) requirePrincipal(null, principal)
        return { preview: await preflight(name, args, scope, call, profile), summary, principal, redactText }
      }, null, { bindPrincipal: name === 'sap_create_transport' })
      const argsDigest = digest(args)
      const { destinationDigest, ...approvalScope } = scope
      let fingerprint = { version, scope: approvalScope, name, argsDigest, argsFile: argsFile ?? null, fileDigest: fileDigest ?? null,
        ...(localSource ? { localSource } : {}),
        preflightDigest: preflightDigest(preview),
        ...(name === 'sap_create_transport' ? { submittingPrincipal: principal } : {}) }
      let identity = digest(fingerprint)
      const routePlans = matching(entries, scope)
      let previous = routePlans.findLast((plan) => plan.identity === identity || plan.baseIdentity === identity)
      if (name === 'sap_revert_source' && previous?.state === 'confirmed' && preview.function?.inactive === true) {
        fingerprint = { ...fingerprint, baseIdentity: identity, generation: digest([identity, previous.id]) }
        identity = digest(fingerprint)
        previous = routePlans.findLast((plan) => plan.identity === identity)
      }
      if (name === 'sap_delete_editor_buffer' && previous?.state === 'confirmed' && preview.buffer?.exists === true) {
        fingerprint = { ...fingerprint, baseIdentity: identity, generation: digest([identity, previous.id]) }
        identity = digest(fingerprint)
        previous = routePlans.findLast((plan) => plan.identity === identity)
      }
      if (previous && previous.state !== 'dismissed') {
        if (previous.state === 'pending') {
          const nextUpdatedAt = new Date().toISOString()
          const refreshed = {
            ...previous,
            updatedAt: nextUpdatedAt === previous.updatedAt ? new Date(Date.now() + 1).toISOString() : nextUpdatedAt,
            ...(Object.keys(label).length ? { proposal: label } : {}),
            diffStats: diffStatsFor(name, preview),
            preview: evidence(preview, context.profile, !argsFile && !localSource, redactText)
          }
          await beforePersist?.()
          await save(key, entries, refreshed)
          rememberReview(refreshed, {
            argsDigest: refreshed.argsDigest, preview, redactText, ...reviewFacts(refreshed.name, args)
          })
          onCreated?.()
          return show(visible(refreshed), evidence(preview, context.profile, true, redactText))
        }
        return show(visible(previous), evidence(preview, context.profile, true, redactText))
      }
      if (routePlans.some((plan) => unresolvedSubmission(plan) &&
        targetKey(plan.name, plan.summary) === targetKey(name, summary))) {
        throw new Error('Inspect the earlier uncertain SAP outcome and dismiss it after reconciliation.')
      }
      if (entries.filter(unresolved).length >= maxPending) throw new Error('Resolve existing SAP operation plans before preparing more.')
      signal?.throwIfAborted()
      const priorId = previous?.id ?? confirmed.findLast((entry) => entry.identity === identity)?.id ?? null
      const createdAt = new Date().toISOString()
      const plan = { ...fingerprint, scope, routeProof: routeProof(scope), id: digest([identity, priorId]), identity, state: 'pending', summary,
        ...(name === 'sap_write_class_blocks' ? { reconciliationBlocks: reconciliationBlockEvidence(args, preview) } : {}),
        ...(Object.keys(label).length ? { proposal: label } : {}), diffStats: diffStatsFor(name, preview),
        preview: evidence(preview, context.profile, !argsFile && !localSource, redactText), createdAt, updatedAt: createdAt,
        ...(argsFile || localSource ? {} : { args }) }
      if (!validSummary(plan)) throw new Error('Could not preserve a valid SAP operation summary.')
      plan.recoveryDigest = recoveryProjectionDigest(plan)
      if (!recoveryProjectionConsistent(plan)) throw new Error('Could not preserve safe SAP preview evidence for the operation.')
      await beforePersist?.()
      await save(key, entries, plan)
      if (plan.state === 'pending') rememberReview(plan, { argsDigest, preview, redactText, ...reviewFacts(plan.name, args) })
      onCreated?.()
      return show(plan, evidence(preview, context.profile, !localSource, redactText))
    })
  }

  async function inspectLocalSource(context, descriptor, signal) {
    if (typeof verifyLocalSource !== 'function') throw new Error('Local source verification is unavailable.')
    const syntax = descriptor.allowSyntaxError === true ? { allowSyntaxError: true } : {}
    if (descriptor.expectedEtag || descriptor.baselineSha || descriptor.fileDigest || descriptor.sourceHash) {
      return verifiedLocalSource(context, { ...descriptor, ...syntax }, signal)
    }
    return verifyLocalSource(context, { path: descriptor.path, transport: descriptor.transport, ...syntax,
      ...(descriptor.description ? { description: descriptor.description } : {}) }, signal)
  }

  async function stepArgs(context, step, signal, { fastLocal = false } = {}) {
    signal?.throwIfAborted()
    let args
    if (step.localSource) {
      let verified
      if (fastLocal && typeof readLocalSource === 'function') {
        verified = await readLocalSource(context, step.localSource, signal)
        if (!localSourceVerified(step.localSource, verified)) {
          throw staleReview('Локальный файл, Git-база или версия SAP изменились. Подготовьте предложение заново.')
        }
      } else {
        verified = await inspectLocalSource(context, { ...step.localSource, allowSyntaxError: true }, signal)
      }
      args = { ...verified.args, ...(step.name === 'sap_write_source' && step.localSource.description
        ? { description: step.localSource.description } : {}) }
    } else if (step.argsFile) {
      const input = await fileInput(context.workspace.path, step.argsFile, signal)
      if (input.fileDigest !== step.fileDigest) throw staleReview('The SAP arguments file changed. Prepare and review a new operation.')
      args = step.argsTransport && record(input.args) && input.args.transport === undefined && input.args.packageName !== '$TMP'
        ? { ...input.args, transport: step.argsTransport } : input.args
    } else {
      args = step.args
    }
    parseArgs(args, credentialTextGuard(context.profile?.credentials))
    if (!record(args) || digest(args) !== step.argsDigest ||
        digest(summaryFor(step.name, args)) !== digest(step.summary)) {
      throw staleReview('The SAP arguments have changed. Prepare and review a new operation.')
    }
    return args
  }

  const multi = createMultiPublish({
    load, save: (key, plan, receipt) => save(key, undefined, plan, receipt), find, keyFor: workspaceKey,
    session, scopeFor, assertRouteCanWrite,
    staleReview,
    credentialGuard: (profile) => credentialTextGuard(profile?.credentials),
    redactText: (profile) => credentialRedactor(profile?.credentials),
    routeProof,
    verifyLocalSource: inspectLocalSource,
    validLocalSource,
    fileInput,
    parseArgs,
    activeSubmissions,
    rememberReview,
    reviewFacts,
    async pendingPublication(profile, target) {
      if (!target) return false
      const object = `${target.type}:${target.name}`
      if ((await storage.get(sourceJournalKey(profile, object)))?.pending) return true
      return target.type === 'CLASS' && Boolean((await storage.get(classKey(profile, target.name)))?.pending)
    },
    readStepArgs: stepArgs,
    hasFastLocal: typeof readLocalSource === 'function',
    verifyLocalFileDigest,
    onLocalSourceConfirmed,
    onProgress,
    reconcileStepReads: (step) => reconcileReads(step)
  })

  function deferredAfter(step, plan) {
    if (step.syntaxMode !== 'deferred_upstream' || !step.dependsOn.length) return undefined
    const positions = new Map(plan.steps.map((entry, index) =>
      [`${entry.summary.target?.type}:${entry.summary.target?.name}`, index + 1]))
    const numbers = [...new Set(step.dependsOn.map((target) => positions.get(target)).filter(Number.isInteger))]
      .sort((a, b) => a - b)
    if (!numbers.length) return 'После зависимых'
    const contiguous = numbers.every((value, index) => index === 0 || value === numbers[index - 1] + 1)
    return `После #${contiguous && numbers.length > 1 ? `${numbers[0]}–${numbers.at(-1)}` : numbers.join(', #')}`
  }

  function requestedBlocks(args) {
    return new Map([
      ...(args.methods ?? []).map(({ method, expectedEtag }) => [`METH ${method.toUpperCase()}`, expectedEtag]),
      ...(args.sections ?? []).map(({ section, expectedEtag }) => [sectionKeys[section.toLowerCase()], expectedEtag]),
      ...(args.parts ?? []).map(({ part, expectedEtag }) => [classPartKeys[part.toLowerCase()], expectedEtag])
    ])
  }

  async function batchReview(context, scope, plan, signal, options = {}) {
    if (plan.state !== 'pending') {
      throw new Error('Полный предпросмотр пакетной загрузки доступен для плана в ожидании подтверждения.')
    }
    const profile = context.profile ?? context.saved?.profile
    if (options.refresh === true) forgetReview(plan.id)
    const cached = options.refresh === true ? null : cachedBatchReview(plan)
    let entries
    let redactText
    if (cached) {
      redactText = cached.redactText ?? credentialRedactor(profile?.credentials)
      entries = cached.steps.map((item, index) => ({ ...item, step: plan.steps[index] }))
    } else {
      const prepared = []
      for (const step of plan.steps) {
        const args = await stepArgs(context, step, signal)
        prepared.push({ step, args, ...reviewFacts(step.name, args) })
      }
      const computed = await session(context, signal, async (adapterSession) => {
        const { call, redactText: project = credentialRedactor(profile?.credentials) } = adapterSession
        const previews = []
        for (const { step, args } of prepared) {
          signal?.throwIfAborted()
          let preview
          try {
            preview = await preflight(step.name, args, scope, call, profile)
          } catch (error) {
            if (step.name !== 'sap_write_source' || error?.sapCode !== 'SYNTAX_CHECK_FAILED' ||
                step.syntaxMode !== 'deferred_upstream' || !step.dependsOn.length) throw error
            preview = await deferredSourcePreview(call, args, step.summary, scope, step.classParts)
          }
          if (basePreflightDigest(preview) !== step.basePreflightDigest) {
            throw staleReview('SAP preflight facts changed. Prepare and review a new operation.')
          }
          previews.push(preview)
        }
        return { previews, redactText: project }
      }, null)
      redactText = computed.redactText
      entries = prepared.map((item, index) => ({ ...item, preview: computed.previews[index] }))
      rememberReview(plan, { redactText, steps: entries.map(({ step, argsDigest, preview, blockExpectations, packageFacts }) =>
        ({ id: step.id, argsDigest, preview, blockExpectations, packageFacts })) })
    }
    let complete = true
    const steps = entries.map(({ step, preview, blockExpectations, packageFacts = {} }, position) => {
      let changes
      if (Array.isArray(preview.blocks)) {
        changes = preview.blocks.map(({ block, changed, diff: patch }) => ({
          block, changed: changed === true, patch: typeof patch === 'string' ? patch : ''
        }))
        if (!preview.blocks.length) complete = false
        if (step.name === 'sap_write_class_blocks') {
          const expected = new Map(blockExpectations)
          const ok = expected.size === preview.blocks.length &&
            new Set(preview.blocks.map(({ block }) => block)).size === preview.blocks.length &&
            preview.blocks.every(({ block, expectedEtag }) => expected.has(block) &&
              expected.get(block) === expectedEtag) &&
            preview.changed === preview.blocks.some(({ changed }) => changed === true)
          if (!ok) complete = false
        }
      } else if (typeof preview.diff === 'string') {
        const block = step.name === 'sap_write_class_part' ? step.summary.part : undefined
        if (preview.changed === true) {
          changes = [{ ...(block ? { block } : {}), changed: true, patch: preview.diff }]
          if (!preview.diff) complete = false
        } else {
          // The bundled adapter returns separator and header lines for a no-op
          // whole-source preview; only `changed` decides whether there is a diff.
          changes = [{ ...(block ? { block } : {}), changed: false, patch: '' }]
        }
      } else if (preview.changed === false) {
        changes = [{ changed: false, patch: '' }]
      } else {
        changes = [{ summary: { operation: step.name, target: step.summary.target ?? null,
          transport: step.summary.transport ?? null, packageName: step.summary.packageName ?? null,
          expectedEtag: step.summary.expectedEtag ?? null, ...packageFacts } }]
      }
      return {
        index: position, totalSteps: plan.steps.length,
        target: step.summary.target ?? { type: 'DEVC', name: step.summary.packageName ?? plan.name },
        operation: step.name, tierLabel: step.tierLabel, transport: step.summary.transport ?? null,
        syntaxMode: step.syntaxMode, state: step.state, dependsOn: step.dependsOn,
        after: deferredAfter(step, plan), changes
      }
    })
    const removed = []
    for (const [position, { preview, step }] of entries.entries()) {
      const fields = Array.isArray(preview.removedTableFields)
        ? preview.removedTableFields.filter((field) => typeof field === 'string') : []
      if (!fields.length) continue
      removed.push(`${step.summary.target?.name ?? `#${position + 1}`}: ${fields.join(', ')}`)
    }
    const destructiveWarning = removed.length
      ? `Удаление столбцов может привести к потере данных: ${removed.join('; ')}` : undefined
    const transports = [...new Set(steps.map(({ transport }) => transport).filter(Boolean))].sort()
    const verified = steps.filter(({ syntaxMode }) => syntaxMode === 'verified_at_preflight').length
    const deferred = steps.filter(({ syntaxMode }) => syntaxMode === 'deferred_upstream').length
    const backend = steps.filter(({ syntaxMode }) => syntaxMode === 'backend_post_write').length
    const syntaxParts = []
    if (verified) syntaxParts.push(`${verified} проверено`)
    if (deferred) syntaxParts.push(`${deferred} будут проверены после активации зависимых объектов`)
    if (backend) syntaxParts.push(`${backend} будут проверены после записи в SAP`)
    const syntaxSummary = syntaxParts.length ? `Синтаксис: ${syntaxParts.join(', ')}` : 'Проверка синтаксиса пройдена.'
    const warnings = [...new Set([
      ...entries.flatMap(({ preview }) => !isBoilerplateWarning(preview.warning) ? [preview.warning] : []),
      ...(plan.cycleWarnings?.length ? [`Циклическая зависимость: ${plan.cycleWarnings.map((group) => group.join(', ')).join('; ')}.`] : []),
      ...(destructiveWarning ? [destructiveWarning] : [])
    ])]
    return {
      id: plan.id, reviewDigest: digest(plan), complete, redactText,
      target: { type: 'batch', name: 'Пакетная загрузка' },
      evidence: { operation: 'sap_publish_batch', stepCount: steps.length, transports,
        targets: steps.map(({ target }) => target), steps: steps.map(({ index, target, operation, syntaxMode, transport, state }) =>
          ({ index: index + 1, target, operation, syntaxMode, transport, state })),
        ...(plan.cycleWarnings?.length ? { cycleWarnings: plan.cycleWarnings } : {}) },
      steps, changes: [],
      title: storedLabel(plan.summary).title ?? `Пакетная загрузка (${steps.length})`,
      ...(storedLabel(plan.summary).description ? { description: storedLabel(plan.summary).description } : {}),
      detail: transports.join(', '),
      transport: transports.length === 1 ? transports[0] : undefined,
      destructiveWarning, warnings, syntaxSummary, comparedAt: new Date().toISOString()
    }
  }

  return {
    async prepareBatch(context, input, signal, onCreated, options) {
      const scope = scopeFor(context)
      if (Array.isArray(input?.steps)) {
        for (const step of input.steps) {
          const opName = step?.name || (step?.localSource ? 'sap_write_source' : undefined)
          if (typeof opName === 'string' && opName) {
            const stepEval = await evaluatePolicy(context, { operation: opName }, signal)
            assertEnvPolicyAllowed(stepEval, { allowConfirm: true })
          }
        }
      }
      return serial(workspaceKey(scope), async () => show(await multi.prepare(context, input, signal, onCreated, options)))
    },

    prepareRemaining(context, id, signal, onCreated) {
      const scope = scopeFor(context)
      return serial(workspaceKey(scope), async () => show(await multi.prepareRemaining(context, id, signal, onCreated)))
    },

    assertCanWrite({ profile, saved }) {
      // Existing writes already validate their worktree and need only the SAP destination here.
      const { id: _id, ...destination } = profileRoute(profile ?? saved?.profile)
      return assertRouteCanWrite({ ...destination, destinationDigest: digest(destination) }, profile ?? saved?.profile)
    },

    async listForClosure(workspaceId) {
      const { plans, confirmed } = await loadJournal(workspaceKey({ workspaceId }))
      return { active: plans.filter(unresolved).map((plan) => pick(plan, ['id', 'name', 'state', 'summary', 'result'])), confirmed }
    },

    async listRecovery(context) {
      const result = []
      for await (const { plan, orphaned, routeProven } of recoveryEntries(context, scopeFor(context))) {
        result.push({ ...show(visible(plan)), orphaned, routeProven })
      }
      return result
    },

    inspectRecovery(context, id, signal, argsFile, ownPlan) {
      const scope = scopeFor(context)
      const reviewKey = digest([scope.workspaceId, id])
      return serial(`sap-recovery-review-${reviewKey}`, async () => {
        signal?.throwIfAborted()
        recoveryReviews.delete(reviewKey)
        const entry = await findRecovery(context, scope, id, false, ownPlan)
        const reads = entry.journal ? [] : await recoveryReads(context, entry.plan, argsFile, signal)
        if (!entry.journal && !reads.length) {
          const code = argsFile !== undefined && needsRecoveryFile(entry.plan) ? 'SAP_RECOVERY_ARGUMENTS_MISMATCH' : 'INVALID_RESPONSE'
          return { token: null, reads: [{ error: mutationError({ code }) }], complete: false }
        }
        const inventory = reads.some(({ name }) => name === 'sap_list_transports')
        const redact = (value) => redactTransportIdentifiers(value, context.profile?.credentials)
        const result = await session(context, signal, async ({ list, call, principal, redact: project = redact }) => {
          if (entry.journal) {
            try {
              const inspect = entry.method ? inspectMethodPublication : inspectSourcePublication
              const comparison = await inspect(call, entry.journal.pending)
              return { reads: [], comparison: project(comparison), complete: true }
            } catch (error) {
              signal?.throwIfAborted()
              return { reads: [{ error: mutationError(error, context.profile) }], complete: false }
            }
          }
          if (inventory && !entry.plan.submittingPrincipal) {
            return { reads: [{ error: mutationError({ code: 'SAP_PRINCIPAL_UNRECORDED' }) }], complete: false }
          }
          if (inventory) requirePrincipal(entry.plan.submittingPrincipal, principal)
          const summary = entry.plan.kind === 'batch' ? multi.recoverySummary(entry.plan) : entry.plan.summary
          const results = []
          for (const read of reads) {
            const { name, args } = read
            signal?.throwIfAborted()
            try {
              await validateTool(list, name, args)
              const result = project(await readReconciliation(call, read, summary))
              results.push({ name, args, result })
            } catch (error) {
              signal?.throwIfAborted()
              results.push({ name, args, error: mutationError(error, context.profile) })
            }
          }
          return { reads: results, complete: results.every((item) => !item.error) }
        }, null, { bindPrincipal: inventory }).catch((error) => {
          signal?.throwIfAborted()
          return { reads: [{ error: mutationError(error, context.profile) }], complete: false }
        })
        signal?.throwIfAborted()
        if (entry.plan.name === 'sap_revert_source' && result.complete) {
          const source = result.reads.filter((item) => item.name === 'sap_read_source' && !item.error)
          if (source.length !== 2 || new Set(source.map((item) => item.result?.linesDigest)).size !== 1 ||
              new Set(source.map((item) => item.result?.etag)).size !== 1) result.complete = false
        }
        if (!result.complete) return { ...result, token: null }
        const token = randomUUID()
        recoveryReviews.set(reviewKey, { token, fingerprint: digest([scope, entry.plan]), workspaceId: scope.workspaceId,
          origin: entry.plan.scope.workspaceId, expires: Date.now() + 10 * 60_000 })
        if (recoveryReviews.size > maxPending) recoveryReviews.delete(recoveryReviews.keys().next().value)
        return { ...result, token }
      })
    },

    resolveRecovery(context, id, token, discard = false, { ownPlan, verify } = {}) {
      const scope = scopeFor(context)
      return serial(`sap-write-route-${scope.destinationDigest}`, async () => {
        const { key } = await findRecovery(context, scope, id, discard, ownPlan)
        return serial(key, async () => {
          const { plan, journal } = await findRecovery(context, scope, id, discard, ownPlan)
          const reviewKey = digest([scope.workspaceId, id])
          if (!discard) {
            const review = recoveryReviews.get(reviewKey)
            if (!review || review.token !== token || review.expires <= Date.now() || review.fingerprint !== digest([scope, plan])) {
              throw new Error('Run the SAP reconciliation reads again before dismissing this operation.')
            }
          }
          const base = plan.kind === 'batch' ? visible(plan) : plan
          const dismissed = { ...base, state: 'dismissed', dismissedUnknown: !discard, updatedAt: new Date().toISOString() }
          await verify?.()
          if (journal) {
            const { diagnostic, submissionDiagnostic, ...attempt } = journal.pending
            const next = { ...journal, pending: null, dismissed: attempt }
            await storage.set(key, next)
            if (digest(await storage.get(key)) !== digest(next)) throw new Error('Could not verify the saved SAP publication state.')
          } else {
            await save(key, await load(key), dismissed)
          }
          recoveryReviews.delete(reviewKey)
          forgetReview(id)
          return show(dismissed)
        })
      })
    },

    resetWorkspace(workspaceId) {
      previewGeneration++
      for (const [id, preview] of livePreviews) if (preview.workspaceId === workspaceId) livePreviews.delete(id)
      for (const [id, entry] of reviewPreviews) if (entry.workspaceId === workspaceId) reviewPreviews.delete(id)
      for (const [token, review] of recoveryReviews) {
        if (review.workspaceId === workspaceId || review.origin === workspaceId) recoveryReviews.delete(token)
      }
    },

    catalog(context, signal) {
      scopeFor(context)
      return session(context, signal, ({ list }) => catalogFor(list))
    },

    async read(context, request, signal) {
      scopeFor(context)
      const { name, args } = await operationInput(context, request, signal)
      if (mutations.has(name) || adapterMutation(name) === true) throw new Error('Prepare this SAP mutation for confirmation.')
      const readEval = await evaluatePolicy(context, { operation: name, dryRun: previewTools.has(name) }, signal)
      assertEnvPolicyAllowed(readEval, { allowConfirm: false })
      return session(context, signal, async ({ list, call, hasCredentialText, redactText }) => {
        if (hasCredentialText) parseArgs(args, hasCredentialText)
        await validateTool(list, name, args)
        const result = await call(name, args)
        return previewTools.has(name) ? standalonePreview(result, context.profile, redactText) : result
      })
    },

    async dryRun(context, request, signal) {
      const scope = scopeFor(context)
      const { title: _title, description: _description, dryRun: _dryRun, ...rest } = request ?? {}
      const { name, args, argsFile } = await operationInput(context, rest, signal)
      if (!mutations.has(name)) throw new Error('Choose a supported SAP mutation for dry-run preview.')
      const dryRunEval = await evaluatePolicy(context, { operation: name, dryRun: true }, signal)
      assertEnvPolicyAllowed(dryRunEval, { allowConfirm: false })
      const profile = context.profile ?? context.saved?.profile
      const { preview, summary, redactText } = await session(context, signal, async ({ list, call,
        redactText, hasCredentialText = credentialTextGuard(profile?.credentials) }) => {
        await validateTool(list, name, args, profile)
        const summary = summaryFor(name, args)
        validateOperationCredentials(args, summary, argsFile, hasCredentialText)
        return { preview: await preflight(name, args, scope, call, profile), summary, redactText }
      }, null)
      const removedFields = Array.isArray(preview.removedTableFields)
        ? preview.removedTableFields.filter((value) => typeof value === 'string') : []
      let destructiveWarning = removedFields.length
        ? `Удаление столбцов может привести к потере данных: ${removedFields.join(', ')}` : undefined
      if (destructiveMutations.has(name)) {
        const impact = record(preview.impact) ? preview.impact : null
        const facts = []
        if (Number.isSafeInteger(impact?.whereUsed) && impact.whereUsed > 0) facts.push(`Использование в SAP: ${impact.whereUsed}`)
        if (impact?.tableHasRows === true) facts.push('В таблице есть данные')
        if (name === 'sap_delete_ddic' && impact?.tableHasRows !== true && impact?.tableHasRows !== false) {
          facts.push('Данные таблицы не удалось проверить')
        }
        destructiveWarning = facts.length ? `${facts.join('. ')}.` : 'Объект будет удалён из SAP.'
      }
      const warnings = [...new Set([
        ...(!isBoilerplateWarning(preview.warning) ? [preview.warning] : []),
        ...(destructiveWarning ? [destructiveWarning] : [])
      ])]
      return {
        dryRun: true,
        name,
        env: dryRunEval.env,
        policyDecision: dryRunEval.writeDecision,
        canPropose: dryRunEval.writeDecision !== 'deny',
        summary,
        target: summary.target ?? null,
        transport: summary.transport ?? null,
        argsDigest: digest(args),
        preflightDigest: preflightDigest(preview),
        diffStats: diffStatsFor(name, preview),
        preview: evidence(preview, context.profile, true, redactText),
        warnings,
        ...(destructiveWarning ? { destructiveWarning } : {}),
        checkedAt: new Date().toISOString()
      }
    },

    async prepare(context, request, signal, onCreated, beforePersist) {
      const { title, description, ...rest } = request ?? {}
      const { name, args, argsFile, fileDigest } = await operationInput(context, rest, signal)
      return prepareResolved(context, { name, args, argsFile, fileDigest, proposal: { title, description } }, signal, onCreated, beforePersist)
    },

    async prepareLocalSource(context, { path, transport, description, proposal, inspection }, signal, onCreated) {
      if (!record(inspection) || !record(inspection.args) || !record(inspection.record)) {
        throw new Error('The local source inspection is unavailable.')
      }
      const isClassPart = inspection.operation === 'sap_write_class_part' || Boolean(inspection.record.part)
      const localSource = isClassPart
        ? {
          path, transport, type: 'CLASS', name: inspection.args.name, part: inspection.args.part,
          baselineSha: inspection.record.baselineSha, fileDigest: inspection.record.fileDigest,
          sourceHash: inspection.record.sourceHash,
          ...(inspection.args.expectedEtag ? { expectedEtag: inspection.args.expectedEtag } : {})
        }
        : {
          path, transport, type: inspection.args.type, name: inspection.args.name,
          baselineSha: inspection.record.baselineSha, fileDigest: inspection.record.fileDigest,
          sourceHash: inspection.record.sourceHash, expectedEtag: inspection.args.expectedEtag,
          ...(description ? { description } : {})
        }
      if (!validLocalSource(localSource) || !localSourceVerified(localSource, inspection)) {
        throw new Error('The local source proposal is invalid.')
      }
      return prepareResolved(context, {
        name: isClassPart ? 'sap_write_class_part' : 'sap_write_source',
        args: isClassPart ? inspection.args : { ...inspection.args, ...(description ? { description } : {}) },
        localSource, proposal
      }, signal, onCreated)
    },

    async list(context) {
      const scope = scopeFor(context)
      const entries = await load(workspaceKey(scope))
      return matching(entries, scope).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).map((plan) => show(visible(plan)))
    },

    async status(context, id) {
      const scope = scopeFor(context)
      return show(visible(find(await load(workspaceKey(scope)), scope, id)))
    },

    async preview(context, id, signal) {
      const generation = previewGeneration
      const { plan, preview, redactText } = await loadPreview(context, id, signal)
      return show(plan, preview ? evidence(preview, context.profile, true, redactText) : undefined, generation)
    },

    async reviewDigest(context, id) {
      const scope = scopeFor(context)
      const plan = visible(find(await load(workspaceKey(scope)), scope, id))
      if (plan.state !== 'pending') throw staleReview()
      return digest(plan)
    },

    async reviewDocument(context, id, signal, options = {}) {
      const scope = scopeFor(context)
      const plan = visible(find(await load(workspaceKey(scope)), scope, id))
      if (plan.kind === 'batch') return batchReview(context, scope, plan, signal, options)
      if (plan.state !== 'pending') throw new Error('Полный предпросмотр доступен для плана в ожидании подтверждения.')
      if (options.refresh === true) forgetReview(id)
      const cached = options.refresh === true ? null : cachedSingleReview(plan)
      let preview
      let expectedBlocks
      let redactText
      if (cached) {
        preview = cached.preview
        expectedBlocks = new Map(cached.blockExpectations ?? [])
        redactText = cached.redactText ?? credentialRedactor((context.profile ?? context.saved?.profile)?.credentials)
      } else {
        const loaded = await loadPreview(context, id, signal)
        if (!loaded.preview) throw new Error('Полный предпросмотр доступен для плана в ожидании подтверждения.')
        preview = loaded.preview
        expectedBlocks = requestedBlocks(loaded.args)
        redactText = loaded.redactText
        rememberReview(plan, { argsDigest: plan.argsDigest, preview, redactText, blockExpectations: [...expectedBlocks],
          ...(plan.name === 'sap_create_package'
            ? { packageFacts: pick(loaded.args, ['packageName', 'description', 'transportLayer', 'superPackage']) } : {}) })
      }
      const { diff, blocks: previewBlocks, syntax, ...facts } = preview
      const blockOperation = plan.name === 'sap_write_class_blocks'
      const blocks = blockOperation ? previewBlocks : []
      const { target, transport, packageName } = plan.summary
      const blockSummaries = blocks.map((block) => pick(block, ['block', 'expectedEtag', 'changed']))
      const complete = (!blockOperation ||
        expectedBlocks.size === blocks.length && new Set(blocks.map(({ block }) => block)).size === blocks.length &&
        blocks.every(({ block, expectedEtag }) => expectedBlocks.has(block) &&
          expectedBlocks.get(block) === expectedEtag) &&
        preview.changed === blocks.some(({ changed }) => changed === true)) &&
        (!(typeof diff === 'string' && preview.changed === true) || diff.trim() !== '')
      const narrow = target?.method ?? target?.section ?? plan.summary?.part
      const warnings = [...new Set(!isBoilerplateWarning(preview.warning) ? [preview.warning] : [])]
      const removedFields = Array.isArray(preview.removedTableFields) ? preview.removedTableFields.filter((value) => typeof value === 'string') : []
      let destructiveWarning = removedFields.length
        ? `Удаление столбцов может привести к потере данных: ${removedFields.join(', ')}` : undefined
      const impact = record(preview.impact) ? preview.impact : null
      if (destructiveMutations.has(plan.name)) {
        const facts = []
        if (Number.isSafeInteger(impact?.whereUsed) && impact.whereUsed > 0) facts.push(`Использование в SAP: ${impact.whereUsed}`)
        if (impact?.tableHasRows === true) facts.push('В таблице есть данные')
        if (plan.name === 'sap_delete_ddic' && impact?.tableHasRows !== true && impact?.tableHasRows !== false) {
          facts.push('Данные таблицы не удалось проверить')
        }
        destructiveWarning = facts.length ? `${facts.join('. ')}.` : 'Объект будет удалён из SAP.'
      }
      if (destructiveWarning && !warnings.includes(destructiveWarning)) warnings.push(destructiveWarning)
      return {
        id, reviewDigest: digest(plan), complete, redactText, target: target ?? { type: 'operation', name: packageName ?? plan.name },
        evidence: { operation: plan.name, ...plan.summary, ...facts, ...(syntax ? { syntax: {
          ...pick(syntax, ['status', 'checkedSource', 'subrc', 'note']),
          ...Object.fromEntries(['errors', 'warnings'].filter((key) => Array.isArray(syntax[key])).map((key) =>
            [key, syntax[key].map((entry) => typeof entry === 'string' ? entry :
              pick(entry, ['line', 'column', 'col', 'code', 'message', 'text']))]))
        } } : {}), ...(blocks.length ? { requestedBlocks: [...expectedBlocks.keys()], blocks: blockSummaries } : {}) },
        changes: blockOperation ? blocks.map(({ block, changed, diff: patch }) => ({ block, changed, patch })) :
          typeof diff === 'string' ? [{ block: narrow, changed: preview.changed, patch: diff }] : [],
        title: storedLabel(plan.proposal).title ?? [target?.name ?? packageName ?? plan.name, narrow].filter(Boolean).join(' · '),
        ...(storedLabel(plan.proposal).description ? { description: storedLabel(plan.proposal).description } : {}),
        detail: transport,
        transport, destructiveWarning, warnings, comparedAt: new Date().toISOString(),
        syntaxSummary: syntax?.status === 'BACKEND_POST_WRITE_CHECK' ? 'Синтаксис будет проверен после записи в SAP.' :
          syntax?.status === 'OK' ? 'Проверка синтаксиса пройдена.' : undefined
      }
    },

    confirm(context, id, signal, reviewDigest, verifyReview) {
      const scope = scopeFor(context)
      const key = workspaceKey(scope)
      return serial(`sap-write-route-${scope.destinationDigest}`, () => serial(key, async () => {
        const entries = await load(key)
        const plan = visible(find(entries, scope, id))
        if (plan.kind === 'batch') {
          for (const step of plan.steps ?? []) {
            if (step?.name) {
              const stepEval = await evaluatePolicy(context, { operation: step.name }, signal)
              assertEnvPolicyAllowed(stepEval, { allowConfirm: true })
            }
          }
          return show(await multi.execute(context, id, signal, reviewDigest, verifyReview))
        }
        if (reviewDigest && reviewDigest !== digest(plan)) throw staleReview()
        if (plan.state !== 'pending') return show(plan)
        const confirmEval = await evaluatePolicy(context, { operation: plan.name }, signal)
        assertEnvPolicyAllowed(confirmEval, { allowConfirm: true })
        await assertRouteCanWrite(scope, context.profile ?? context.saved.profile)
        const args = await confirmedInput(context, plan, signal, { fastLocal: true })
        let submitted
        let invoked = false
        let outcome
        let receipt
        let submittingPrincipal
        let sessionRedact = (value) => value
        try {
          const result = await session(context, signal, async (adapterSession) => {
            const { call, principal, signal: stop = signal } = adapterSession
            sessionRedact = adapterSession.redactText ?? credentialRedactor(context.profile?.credentials)
            if (plan.name === 'sap_create_transport') requirePrincipal(plan.submittingPrincipal, principal)
            submittingPrincipal = principal
            const profile = context.profile ?? context.saved?.profile
            if (goVerifiedFastPathMutations.has(plan.name)) {
              await validateBeforeDispatch(adapterSession, plan, args, profile)
            } else {
              await freshPreview(adapterSession, scope, plan, args, profile)
            }
            stop?.throwIfAborted()
            if (digest(scopeFor(context)) !== digest(scope)) throw new Error('The worktree or SAP route changed.')
            const latest = await load(key)
            if (digest(find(latest, scope, id)) !== digest(plan)) throw new Error('The saved SAP operation changed.')
            await assertRouteCanWrite(scope, context.profile ?? context.saved.profile)
            stop?.throwIfAborted()
            activeSubmissions.add(plan.id)
            emitSingle(plan, { phase: 'starting', state: 'submitting', pct: 25 })
            const marker = { ...plan, state: 'submitted', updatedAt: new Date().toISOString() }
            await save(key, latest, marker)
            submitted = marker
            let approved = args
            if (plan.localSource && typeof readLocalSource === 'function') {
              await verifyLocalFileDigest(context, plan.localSource, stop)
            } else {
              approved = await confirmedInput(context, plan, stop)
            }
            await verifyReview?.()
            stop?.throwIfAborted()
            invoked = true
            return call(plan.name, approved, plan.localSource
              ? (boundarySignal) => verifyLocalFileDigest(context, plan.localSource, boundarySignal ?? stop)
              : undefined)
          }, plan.name, { bindPrincipal: plan.name === 'sap_create_transport' })
          if (!invoked) throw new Error('The SAP adapter did not submit the approved operation.')
          const confirmed = verifiedResult(plan, result)
          outcome = { ...submitted, state: confirmed ? 'confirmed' : 'unknown', result: mutationEvidence(result, context.profile),
            ...(!confirmed ? { error: mutationError({ code: 'UNVERIFIED_RESULT' }, context.profile) } : {}) }
          if (confirmed) receipt = operationOutcome(outcome, redactTransportIdentifiers(result, context.profile?.credentials), submittingPrincipal,
            { redactText: sessionRedact })
          if (confirmed && plan.localSource && typeof onLocalSourceConfirmed === 'function') {
            try {
              await onLocalSourceConfirmed({ context, plan, args, result, receipt })
            } catch {
              // The operation receipt remains the authoritative Task Close outcome.
            }
          }
        } catch (error) {
          if (!invoked || error?.mutationMayHaveOccurred === false || isPreMutationBadRequest(error)) {
            try {
              if (activeSubmissions.has(plan.id)) {
                emitSingle(plan, {
                  phase: 'settled', state: 'error', pct: 25,
                  errorMessage: mutationError(error, context.profile).message
                })
              }
              if (submitted) await save(key, await load(key), plan)
            } finally {
              activeSubmissions.delete(plan.id)
            }
            throw error
          }
          outcome = { ...submitted, state: 'unknown', error: mutationError(error, context.profile) }
        }
        const learnedNumber = plan.name === 'sap_create_transport' && recoveryNumber(outcome)
        if (learnedNumber) outcome.recoveryNumberDigest = digest([outcome.recoveryDigest, learnedNumber])
        outcome.updatedAt = new Date().toISOString()
        let settled
        try {
          await save(key, await load(key), outcome, receipt ? { ...receipt, updatedAt: outcome.updatedAt } : receipt)
          settled = show(outcome)
        } catch {
          settled = show({ ...outcome, state: 'unknown', error: { ...mutationError({ code: 'STATE_WRITE_FAILED' }, context.profile),
            message: 'The SAP result could not be saved. Inspect the result and the SAP operation status before continuing.' } })
        } finally {
          activeSubmissions.delete(plan.id)
          livePreviews.delete(plan.id)
        }
        emitSingle(plan, {
          phase: 'settled',
          state: settled.state === 'confirmed' ? 'confirmed' : settled.state === 'unknown' ? 'unknown' : 'error',
          pct: settled.state === 'confirmed' ? 100 : 25,
          task: settled.result?.task ?? settled.result?.write?.task ?? settled.summary?.transport ?? null,
          errorMessage: settled.error?.message
        })
        return settled
      })).finally(() => forgetReview(id))
    },

    dismiss(context, id, verify, allowUnknown = true) {
      const scope = scopeFor(context)
      const key = workspaceKey(scope)
      return serial(key, async () => {
        const entries = await load(key)
        const plan = visible(find(entries, scope, id))
        if (plan.state === 'dismissed') return show(plan)
        if (plan.state !== 'pending' && !(allowUnknown && plan.state === 'unknown') &&
            !(plan.kind === 'batch' && plan.state === 'partial_stopped')) {
          throw new Error('Сначала сверьте результат операции с SAP и CTS.')
        }
        const dismissed = { ...plan, state: 'dismissed', ...(plan.state === 'unknown' ? { dismissedUnknown: true } : {}),
          updatedAt: new Date().toISOString() }
        await verify?.()
        await save(key, entries, dismissed)
        forgetReview(id)
        return show(dismissed)
      })
    }
  }
}
