import { classPartKeys, ctsRows, sectionKeys, validCtsHeader, validCtsInventory } from './sap-cts.mjs'
import { lineArray } from '../abap/abap-class-methods.mjs'
import { isCustomerWriteName, methodName, verifyNamespaceSupport } from '../abap/abap-names.mjs'
import {
  credentialRedactor, credentialTextGuard, diagnosticPhases, formatToolDiagnostics,
  isPreMutationBadRequest, isValidationDetailCode, redactTransportIdentifiers,
  safeTransportIdentifier, sapErrorCode, sapErrorMessage, toolDiagnostics
} from './sap-diagnostics.mjs'
import { readRelativeFile, validRelativePath } from '../git/safe-file.mjs'
import { readObjectStatus } from './sap-preflight.mjs'
import {
  lifecycleMutations, lifecycleOperationObject, lifecyclePreflight, lifecycleReconcileReads,
  lifecycleReconciliationFacts, lifecycleSummary, lifecycleSummaryValid, lifecycleTargetKey, lifecycleVerifiedResult,
  sapObjectAbsent
} from './sap-lifecycle-rules.mjs'
import { canonical, destinationDigest, digest, ETAG_PATTERN as etag, hash, HEX64_PATTERN as hash64, profileRoute, scopeFor } from './sap-route.mjs'
import * as adapter from './sap.mjs'

export { canonical, destinationDigest, digest, hash, profileRoute, scopeFor }

export const mutations = new Map(Object.entries({
  sap_write_source: 'sap_preview_write',
  sap_write_ddic: 'sap_preview_ddic',
  sap_write_class_blocks: 'sap_preview_class_blocks',
  sap_create_transport: null,
  sap_create_package: null,
  sap_record_object: null,
  sap_activate: null,
  sap_revert_source: null,
  ...lifecycleMutations
}))

export const goVerifiedFastPathMutations = new Set([
  'sap_write_source',
  'sap_write_ddic',
  'sap_write_class_blocks',
  'sap_patch_structure',
  'sap_write_class_texts',
  'sap_create_class_component',
  'sap_create_interface_component',
  'sap_move_method_visibility',
  'sap_write_class_part',
  'sap_create_function_group',
  'sap_create_function_module',
  'sap_delete_editor_buffer'
])

const maxInlineBytes = 24 * 1024
const maxFileBytes = 4 * 1024 * 1024
const maxEvidenceBytes = 12 * 1024
const maxStandalonePreviewBytes = 1024 * 1024
const gitOid = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i
const number = /^[a-z0-9]{1,20}$/i
const sortValues = (items) => [...items].sort((a, b) => canonical(a).localeCompare(canonical(b), 'en'))
const bytes = (value) => Buffer.byteLength(value, 'utf8')
const wireKey = (key) => key.replace(/[^a-z0-9]/gi, '').toLowerCase()
const forbidden = /^(?:authorization|authentication|apikey|accesstoken|refreshtoken|token|cookie|secret|secrets|credential|credentials|credentialkey|user|username|userfile|password|passwordfile|system|systemid|sapsystem|sapsystemid|client|clientid|sapclient|mandt|profile|profileid|baseurl|url|endpoint|gateway|host|workspace|workspaceid|worktree|worktreeid|sapuser|sapusername|sapuserfile|sappassword|sappasswordfile|sapwriteenabled|writeenabled|constructor|prototype|proto)$/

export function adapterMutation(name) {
  try {
    return adapter.isSapMutation?.(name)
  } catch {
    return null
  }
}

export const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

export const pick = (value, keys) => Object.fromEntries(keys.filter((key) => Object.hasOwn(value ?? {}, key)).map((key) => [key, value[key]]))

const credentialError = () => new Error('SAP routing and credentials belong to the bound worktree profile.')

function checkJson(value, hasCredentialText, depth = 0) {
  if (depth > 32) throw new Error('SAP operation arguments are nested too deeply.')
  if (typeof value === 'string' && hasCredentialText(value)) throw credentialError()
  if (value === null || ['boolean', 'string'].includes(typeof value) || Number.isFinite(value)) return
  if (Array.isArray(value)) {
    for (const item of value) checkJson(item, hasCredentialText, depth + 1)
    return
  }
  if (!record(value)) throw new Error('SAP operation arguments must be JSON.')
  for (const [key, item] of Object.entries(value)) {
    if (forbidden.test(wireKey(key)) || hasCredentialText(key)) throw credentialError()
    checkJson(item, hasCredentialText, depth + 1)
  }
}

export function parseArgs(args, hasCredentialText) {
  if (!record(args)) throw new Error('SAP operation arguments must be a JSON object.')
  checkJson(args, hasCredentialText)
  return args
}

const localSourceKeys = new Set(['path', 'transport', 'type', 'name', 'part', 'baselineSha', 'fileDigest',
  'sourceHash', 'expectedEtag', 'description'])

export function validLocalSource(value) {
  const hasPart = value?.part !== undefined
  return record(value) && Object.keys(value).every((key) => localSourceKeys.has(key)) && validRelativePath(value.path) &&
    ['REPORT', 'INCLUDE', 'INTERFACE', 'CLASS', 'FUNCTION'].includes(value.type) &&
    typeof value.name === 'string' && value.name.length > 0 && value.name.length <= 40 &&
    (!hasPart || value.type === 'CLASS' && typeof value.part === 'string' && Object.hasOwn(classPartKeys, value.part)) &&
    typeof value.transport === 'string' && /^[A-Z0-9]{1,20}$/.test(value.transport) &&
    (hasPart ? (value.expectedEtag === undefined || etag.test(value.expectedEtag)) : etag.test(value.expectedEtag ?? '')) &&
    gitOid.test(value.baselineSha ?? '') &&
    hash64.test(value.fileDigest ?? '') && hash64.test(value.sourceHash ?? '') &&
    (value.description === undefined || typeof value.description === 'string' && value.description.length <= 60)
}

export function validateOperationCredentials(args, summary, argsFile, hasCredentialText) {
  parseArgs(args, hasCredentialText)
  checkJson(summary, hasCredentialText)
  if (argsFile && hasCredentialText(argsFile)) throw credentialError()
}

export async function fileInput(worktreePath, argsFile, signal) {
  if (!validRelativePath(argsFile)) throw new Error('argsFile must be a canonical relative path inside the worktree.')
  let file
  try {
    file = await readRelativeFile(worktreePath, argsFile, { maxBytes: maxFileBytes, signal })
  } catch {
    signal?.throwIfAborted()
    throw new Error('argsFile must be a readable regular file inside the worktree and at most 4 MiB.')
  }
  let args
  try {
    args = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes))
  } catch {
    throw new Error('argsFile must contain a valid UTF-8 JSON object.')
  }
  return { args, argsFile, fileDigest: file.digest }
}

export async function operationInput(context, request, signal) {
  if (!record(request) || Object.keys(request).some((key) => !['name', 'args', 'argsFile'].includes(key)) ||
      typeof request.name !== 'string' || !/^sap_[a-z0-9_]+$/.test(request.name)) {
    throw new Error('Choose an SAP tool and supply its arguments.')
  }
  const { name } = request
  const hasCredentialText = credentialTextGuard(context.profile?.credentials)
  signal?.throwIfAborted()
  if (Object.hasOwn(request, 'argsFile')) {
    if (Object.hasOwn(request, 'args')) throw new Error('Supply either args or argsFile.')
    const input = await fileInput(context.workspace.path, request.argsFile, signal)
    return { name, ...input, args: parseArgs(input.args, hasCredentialText) }
  }
  const json = canonical(parseArgs(Object.hasOwn(request, 'args') ? request.args : {}, hasCredentialText))
  if (bytes(json) > maxInlineBytes) throw new Error('Use argsFile for SAP arguments larger than 24 KiB.')
  return { name, args: JSON.parse(json) }
}

// The Go catalog supplies the public argument contracts. Go strips unknown
// keys on some tools, but an approval must cover the arguments Go will use.
function matchesSchema(value, schema) {
  if (!record(schema)) return false
  const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  if (schema.type && !types.includes(type) && !(types.includes('integer') && Number.isSafeInteger(value))) return false
  if (schema.enum && !schema.enum.includes(value)) return false
  if (type === 'null') return true
  if (type === 'string') return value.length >= (schema.minLength ?? 0) && value.length <= (schema.maxLength ?? Infinity) &&
    (!schema.pattern || new RegExp(schema.pattern, 'u').test(value))
  if (type === 'number') return value >= (schema.minimum ?? -Infinity) && value <= (schema.maximum ?? Infinity)
  if (type === 'array') return value.length >= (schema.minItems ?? 0) && value.length <= (schema.maxItems ?? Infinity) &&
    value.every((item) => matchesSchema(item, schema.items))
  if (type !== 'object') return true
  const entries = Object.entries(value)
  return entries.length >= (schema.minProperties ?? 0) && (schema.required ?? []).every((key) => Object.hasOwn(value, key)) &&
    entries.every(([key, item]) => matchesSchema(item, Object.hasOwn(schema.properties ?? {}, key)
      ? schema.properties[key] : schema.additionalProperties))
}

export async function catalogFor(list) {
  const tools = await list()
  if (!Array.isArray(tools)) throw new Error('Invalid SAP tool catalog.')
  const supported = tools.filter((tool) => {
    if (typeof tool?.name !== 'string' || !/^sap_[a-z0-9_]+$/.test(tool.name) || !record(tool.inputSchema)) return false
    if (mutations.has(tool.name)) return true
    const mutation = adapterMutation(tool.name)
    return (mutation === false || mutation === undefined) && tool.annotations?.readOnlyHint === true
  })
  if (new Set(supported.map(({ name }) => name)).size !== supported.length) throw new Error('Ambiguous SAP tool catalog.')
  return supported
}

export async function validateTool(list, name, args, profile) {
  const tools = await catalogFor(list)
  const tool = tools.find((item) => item.name === name)
  if (!tool) throw new Error('This SAP tool is unavailable through the adapter.')
  if (mutations.has(name)) {
    const target = name === 'sap_create_package' ? args.packageName : args.name
    if (typeof target === 'string' && target.startsWith('/')) {
      if (!isCustomerWriteName(target.toUpperCase(), profile)) throw new Error('Select a customer object in an allowed namespace.')
      await verifyNamespaceSupport(target, () => tools)
    }
  }
  const comparable = { ...args }
  for (const key of ['transport', 'text', 'query']) {
    if (typeof comparable[key] === 'string') comparable[key] = comparable[key].trim()
  }
  if (!matchesSchema(comparable, tool.inputSchema)) throw new Error(`Arguments do not match the ${name} tool schema.`)
}

const objectTarget = (args) => ({ type: args.type, name: args.name.toUpperCase() })
const transportNumber = (value) => value?.trim().toUpperCase()
const packageName = (value) => value?.trim().toUpperCase()
const packageIdentifier = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/

export function summaryFor(name, args) {
  const lifecycle = lifecycleSummary(name, args)
  if (lifecycle) return lifecycle
  const summary = {}
  if (args.type && args.name) summary.target = objectTarget(args)
  else if (name === 'sap_write_class_blocks') summary.target = { type: 'CLASS', name: args.name.toUpperCase() }
  if (args.method) summary.target.method = args.method.toUpperCase()
  if (args.section) summary.target.section = args.section
  if (args.transport) summary.transport = transportNumber(args.transport)
  if (args.packageName) summary.packageName = packageName(args.packageName)
  if (typeof args.superPackage === 'string') {
    const superPackage = packageName(args.superPackage)
    if (superPackage) summary.superPackage = superPackage
  }
  if (args.transportLayer) summary.transportLayer = args.transportLayer.toUpperCase()
  if (args.expectedEtag) summary.expectedEtag = args.expectedEtag
  if (args.text) summary.text = args.text.trim()
  if (args.description) summary.description = args.description.trim()
  return summary
}

function targetMatches(actual, expected) {
  return typeof actual?.name === 'string' && actual.name.toUpperCase() === expected.name && actual.type === expected.type &&
    (actual.method ?? '') === (expected.method ?? '') && (actual.section ?? '') === (expected.section ?? '')
}

function statusFacts({ locks, occupancy } = {}, target, { requireLocks = true, allowLocked = false } = {}) {
  if (!targetMatches(occupancy, target)) {
    throw new Error('Could not verify SAP CTS occupancy for the selected object.')
  }
  const entries = sortValues(ctsRows(occupancy).map((entry) => pick(entry, ['trkorr', 'task', 'owner', 'modifiable', 'part'])))
  const facts = { occupancy: { ...pick(occupancy, ['type', 'name', 'packageName', 'supported']), entries } }
  if (requireLocks) {
    if (!targetMatches(locks, target) || typeof locks.locked !== 'boolean' || !allowLocked && locks.locked) throw new Error('The selected SAP object has an editor lock or an unverified lock state.')
    facts.locks = pick(locks, ['type', 'name', 'locked', 'owner', 'own'])
  }
  return facts
}

async function transportFacts(call, transport) {
  async function headerFor(trkorr) {
    const { header } = await call('sap_get_transport', { transport: trkorr }) ?? {}
    if (!number.test(trkorr) || header?.trkorr !== trkorr || header.status !== 'D' ||
        (header.strkorr != null && header.strkorr !== '' && !number.test(header.strkorr))) {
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

async function packageFacts(call, name) {
  const result = await call('sap_read_package', { packageName: name })
  if (result?.packageName !== name || typeof result.exists !== 'boolean') throw new Error('Could not verify the SAP package.')
  return pick(result, ['packageName', 'exists', 'parent', 'transportLayer'])
}

export async function preflight(name, args, scope, call, profile) {
  const summary = summaryFor(name, args)
  const lockObject = name === 'sap_delete_ddic' && summary.target?.type === 'ENQU' && /^E[ZY][A-Z0-9_]{0,28}$/.test(summary.target.name ?? '')
  if (summary.target && !lockObject && !isCustomerWriteName(summary.target.name, profile)) {
    throw new Error('Select a Z/Y or namespaced customer object for mutation.')
  }
  if ((summary.target?.method && !methodName.test(summary.target.method)) ||
      args.methods?.some(({ method }) => typeof method !== 'string' || !methodName.test(method.toUpperCase()))) {
    throw new Error('Select a valid ABAP method.')
  }
  const lifecycle = await lifecyclePreflight({ name, args, summary, scope, call, profile,
    helpers: { statusFacts, transportFacts, packageFacts } })
  if (lifecycle) return lifecycle
  const previewTool = mutations.get(name)
  if (previewTool) {
    const response = await call(previewTool, args)
    const state = summary.target.type === 'FUNCTION' ? 'INACTIVE' : 'ACTIVE'
    if (response?.system !== scope.system || !targetMatches(response.target, summary.target) ||
        (response.transport || null) !== (summary.transport ?? null) || response.writeState !== state ||
        typeof response.changed !== 'boolean' || (args.expectedEtag && response.expectedEtag !== args.expectedEtag)) {
      throw new Error('SAP returned a preview for an unverified operation.')
    }
    const blockOperation = name === 'sap_write_class_blocks'
    const validShape = blockOperation
      ? !Object.hasOwn(response, 'diff') && Array.isArray(response.blocks) && response.blocks.length > 0 &&
        response.blocks.every((block) => typeof block?.block === 'string' && typeof block.changed === 'boolean' &&
          typeof block.diff === 'string')
      : !Object.hasOwn(response, 'blocks') && typeof response.diff === 'string'
    if (!validShape) throw new Error('SAP returned an inconsistent preview for the proposed change.')
    const facts = statusFacts(response, objectTarget(summary.target), { requireLocks: name !== 'sap_write_ddic' })
    if (summary.transport) facts.request = await transportFacts(call, summary.transport)
    return { ...pick(response, ['system', 'target', 'expectedEtag', 'transport', 'writeState', 'packageName',
      'creation', 'changed', 'syntax', 'removedTableFields', 'warning', 'note', 'maintenanceDialog']), ...facts,
    ...(blockOperation ? { blocks: response.blocks.map((block) => pick(block, ['block', 'expectedEtag', 'changed', 'diff'])) } :
      { diff: response.diff }) }
  }
  if (name === 'sap_create_transport') {
    if (!summary.text || /\p{Cc}/u.test(summary.text)) throw new Error('Enter a transport description without control characters.')
    const transports = await call('sap_list_transports', { status: 'D' })
    if (!Array.isArray(transports) || transports.some((item) => !number.test(item?.trkorr ?? ''))) {
      throw new Error('Could not verify the modifiable SAP transport inventory.')
    }
    const matchingRequests = sortValues(transports.filter((item) => !item.strkorr && item.text?.trim() === summary.text)
      .map(({ trkorr }) => trkorr))
    const preview = { ...summary, matchingRequests, writeState: 'WORKBENCH_REQUEST' }
    if (summary.packageName) {
      preview.package = await packageFacts(call, summary.packageName)
      if (!preview.package.exists) throw new Error('The transport package does not exist in the bound SAP system.')
    }
    return preview
  }
  if (name === 'sap_create_package') {
    if (!isCustomerWriteName(summary.packageName, profile)) throw new Error('Select a customer package name.')
    if (!summary.description || /\p{Cc}/u.test(summary.description)) throw new Error('Enter a package description without control characters.')
    if (args.superPackage !== undefined && args.superPackage !== '') {
      const parent = summary.superPackage
      if (typeof args.superPackage !== 'string' || !parent || parent.length > 30 || !packageIdentifier.test(parent) ||
          parent === summary.packageName || /\p{Cc}/u.test(args.superPackage)) {
        throw new Error('Supply a valid superPackage distinct from the new package.')
      }
    }
    const pkg = await packageFacts(call, summary.packageName)
    if (pkg.exists) throw new Error('The SAP package already exists.')
    const taskInfo = await call('sap_workbench_tasks', { transport: summary.transport })
    if (taskInfo?.transport !== summary.transport || !Array.isArray(taskInfo.tasks) ||
        taskInfo.tasks.some((item) => !number.test(item))) throw new Error('Could not verify the SAP Workbench request.')
    return { ...summary, package: pkg, tasks: sortValues(taskInfo.tasks),
      writeState: summary.superPackage ? 'SUBPACKAGE' : 'TOP_LEVEL_PACKAGE',
      note: 'Go checks for an eligible owned task during submission. Its package check also considers unclassified tasks.' }
  }
  if (name === 'sap_revert_source') {
    const target = summary.target
    if (target.type !== 'FUNCTION' || !etag.test(args.expectedEtag ?? '')) {
      throw new Error('Revert requires a customer function module and its exact draft ETag.')
    }
    const bridge = await call('sap_bridge_status')
    if (bridge?.capabilities?.functionInactive !== true) {
      throw Object.assign(new Error('The SAP bridge does not advertise functionInactive.'), { sapCode: 'BRIDGE_UNAVAILABLE' })
    }
    // A 404 on the general source reader can also mean an unverified gateway
    // failure. Only the identified responses below count as draft evidence.
    const inactive = await call('sap_read_source', { ...target, state: 'INACTIVE' })
    if (!targetMatches(inactive, target) || inactive?.function?.state !== 'INACTIVE' ||
        inactive.function?.inactive !== true || inactive.etag !== args.expectedEtag ||
        !etag.test(inactive.etag ?? '') || !lineArray(inactive.lines) || !inactive.lines.length) {
      throw Object.assign(new Error('The SAP draft has changed since it was read. Read it again.'), { sapCode: 'STALE_SOURCE' })
    }
    const active = await call('sap_read_source', { ...target, state: 'ACTIVE' })
    if (!targetMatches(active, target) || active?.function?.state !== 'ACTIVE' ||
        active.function?.inactive !== true || !etag.test(active.etag ?? '') || !lineArray(active.lines) || !active.lines.length) {
      throw new Error('Could not verify the active function module while a draft exists.')
    }
    const latest = await call('sap_read_source', { ...target, state: 'LATEST' })
    if (!targetMatches(latest, target) || latest?.function?.state !== 'INACTIVE' || latest.function?.inactive !== true ||
        latest.etag !== inactive.etag || !lineArray(latest.lines) || digest(latest.lines) !== digest(inactive.lines)) {
      throw new Error('LATEST does not identify the reviewed inactive draft. Read the function module again.')
    }
    const status = await readObjectStatus(call, target, { requireLocks: false, requireOccupancy: false })
    if (!targetMatches(status?.locks, target) || typeof status?.locks?.locked !== 'boolean' || status.locks.locked) {
      throw Object.assign(new Error('The function module is open in an SAP editor (SM12).'), { sapCode: 'OBJECT_LOCKED' })
    }
    return { ...summary, function: { inactive: true, activeEtag: active.etag, inactiveEtag: inactive.etag },
      sourceEtags: { active: active.etag, inactive: inactive.etag, latest: latest.etag },
      locks: pick(status.locks, ['type', 'name', 'locked', 'owner', 'own']), writeState: 'INACTIVE' }
  }

  const target = summary.target
  let source
  if (name === 'sap_activate') {
    if (!etag.test(args.expectedEtag)) throw new Error('Activation requires the exact SAP draft ETag.')
    const latest = await call('sap_read_source', { ...target, state: 'LATEST' })
    if (latest?.etag !== args.expectedEtag) throw new Error('The SAP draft ETag has changed. Read the draft again.')
    const active = await call('sap_read_source', { ...target, state: 'ACTIVE' })
    if (!etag.test(active?.etag ?? '')) throw new Error('Could not verify the active SAP source ETag.')
    source = { latestEtag: latest.etag, activeEtag: active.etag }
  }
  const facts = statusFacts(await readObjectStatus(call, target), target)
  const request = summary.transport ? await transportFacts(call, summary.transport) : null
  if (!request && facts.occupancy.packageName !== '$TMP') throw new Error('Select a modifiable SAP request or task.')
  const parent = request?.parent?.trkorr ?? request?.selected.trkorr
  if (parent && facts.occupancy.entries.some((entry) => entry.modifiable && entry.trkorr !== parent)) {
    throw new Error('The object is already assigned to another open SAP request.')
  }
  return { ...summary, ...facts, request, ...(source ? { sourceEtags: source, writeState: 'ACTIVE' } : { writeState: 'CTS_ONLY' }) }
}

function exposedPreviewField(normalized) {
  return !forbidden.test(normalized) || normalized === 'system' || normalized === 'user'
}

export function standalonePreview(value, profile, redactText = credentialRedactor(profile?.credentials)) {
  function project(item) {
    if (typeof item === 'string') return redactText(item)
    if (Array.isArray(item)) return item.map(project)
    if (!record(item)) return item
    return Object.fromEntries(Object.entries(item).filter(([key]) => exposedPreviewField(wireKey(key)))
      .map(([key, value]) => [redactText(key), project(value)]))
  }
  const data = project(value)
  if (bytes(JSON.stringify({ data })) > maxStandalonePreviewBytes) {
    throw new Error('The SAP preview exceeds the standalone read response size limit.')
  }
  return data
}

export function evidence(value, profile, includeDiff = false, redactText = credentialRedactor(profile?.credentials)) {
  let budget = maxEvidenceBytes
  let truncated = false
  function project(item, depth = 0) {
    if (depth > 12 || budget <= 0) {
      truncated = true
      return null
    }
    if (typeof item === 'string') {
      const text = redactText(item)
      const limit = Math.min(budget, 4096)
      if (bytes(text) <= limit) {
        budget -= bytes(text)
        return text
      }
      budget -= limit
      truncated = true
      return `${Buffer.from(text).subarray(0, limit).toString('utf8')}\n[Evidence truncated]`
    }
    budget -= 8
    if (Array.isArray(item)) {
      const items = []
      for (const part of item) {
        if (budget <= 0) {
          truncated = true
          break
        }
        items.push(project(part, depth + 1))
      }
      return items
    }
    if (!record(item)) return item ?? null
    const fields = []
    for (const [key, part] of Object.entries(item)) {
      const normalized = wireKey(key)
      if (!exposedPreviewField(normalized)) continue
      const field = redactText(key)
      budget -= bytes(key)
      if (budget <= 0) {
        truncated = true
        break
      }
      if (['source', 'lines', 'tables', 'components'].includes(normalized)) {
        fields.push([`${field}Digest`, digest(part)])
      } else if (key === 'diff' && typeof part === 'string' && !includeDiff) {
        fields.push(['diffDigest', hash(part)], ['diffBytes', bytes(part)])
      } else {
        fields.push([field, project(part, depth + 1)])
      }
    }
    return Object.fromEntries(fields)
  }
  const projected = project(value)
  return truncated && record(projected) ? { ...projected, evidenceTruncated: true } : projected
}

export function preflightDigest(preview) {
  // Go emits explanatory notes alongside the facts. CTS entries and tasks are
  // already ordered by value so a different backend listing order is harmless.
  const { note, ...facts } = preview
  if (record(facts.syntax)) {
    const { note: syntaxNote, ...syntax } = facts.syntax
    facts.syntax = syntax
  }
  return digest(facts)
}

const classPartsByBlock = Object.fromEntries(Object.entries(classPartKeys).map(([part, block]) => [block, part]))
const sectionsByBlock = Object.fromEntries(Object.entries(sectionKeys).map(([section, block]) => [block, section]))
const blockName = (value) => typeof value === 'string' ? value : value?.block

export function reconciliationBlockEvidence(args, preview) {
  const proposedParts = new Map((args.parts ?? []).map(({ part, lines }) => [classPartKeys[part.toLowerCase()], lines]))
  return preview.blocks.map(({ block }) => {
    const lines = proposedParts.get(block)
    const noCode = Array.isArray(lines) && lines.length > 0 && lines.every((line) =>
      line.trim() === '' || line.startsWith('*') || line.trimStart().startsWith('"'))
    return { block, noCode }
  })
}

export function revertActiveEtag(plan) {
  return plan?.preview?.sourceEtags?.active ?? plan?.preview?.function?.activeEtag
}

export function legacyRecoveryProjectionDigest(plan) {
  return digest([plan.name, plan.summary, plan.reconciliationBlocks ?? null, plan.submittingPrincipal ?? null])
}

export function recoveryProjectionDigest(plan) {
  const active = plan.name === 'sap_revert_source' ? revertActiveEtag(plan) ?? null : null
  return digest([plan.name, plan.summary, plan.reconciliationBlocks ?? null, plan.submittingPrincipal ?? null,
    ...(plan.name === 'sap_revert_source' ? [active] : [])])
}

export function predecessorRevertEvidence(plan) {
  if (plan.name !== 'sap_revert_source' || plan.preview?.evidenceTruncated === true) return false
  const preview = plan.preview ?? {}
  if (!record(preview.function) || !record(preview.locks) || typeof preview.writeState !== 'string') return false
  const reconstructed = { ...plan.summary, function: preview.function, locks: preview.locks, writeState: preview.writeState }
  if (preview.sourceEtags !== undefined) reconstructed.sourceEtags = preview.sourceEtags
  return preflightDigest(reconstructed) === plan.preflightDigest
}

export function recoveryDigestValid(plan) {
  if (plan.recoveryDigest === recoveryProjectionDigest(plan)) return true
  if (plan.name !== 'sap_revert_source') return false
  return plan.recoveryDigest === legacyRecoveryProjectionDigest(plan) && predecessorRevertEvidence(plan)
}

export function recoveryNumber(plan) {
  const value = plan.result?.header?.trkorr ?? plan.error?.transport
  return safeTransportIdentifier(value)
}

export function recoveryProjectionConsistent(plan) {
  const { name, preview, summary, reconciliationBlocks } = plan
  if (name === 'sap_create_transport') {
    return preview.text === summary.text && (preview.packageName ?? null) === (summary.packageName ?? null)
  }
  if ((preview.transport || null) !== (summary.transport || null)) return false
  if (name === 'sap_create_package') {
    return ['packageName', 'description', 'transportLayer'].every((field) => preview[field] === summary[field]) &&
      (preview.superPackage ?? null) === (summary.superPackage ?? null)
  }
  if (!targetMatches(preview.target, summary.target)) return false
  if (name === 'sap_revert_source') return etag.test(revertActiveEtag(plan) ?? '')
  if (name !== 'sap_write_class_blocks') return true
  if (!reconciliationBlocks) return true // An incomplete legacy preview cannot supply reconciliation reads.
  const expected = reconciliationBlocks.map(blockName)
  const displayed = Array.isArray(preview.blocks) ? preview.blocks.map(blockName).filter(Boolean) : []
  return new Set(expected).size === expected.length && displayed.every((block) => expected.includes(block)) &&
    (preview.evidenceTruncated === true || displayed.length === expected.length)
}

export function legacyRecoveryVerified(plan) {
  if (plan.args && digest(plan.args) === plan.argsDigest && digest(summaryFor(plan.name, plan.args)) === digest(plan.summary)) return true
  return !plan.preview.evidenceTruncated && preflightDigest(plan.preview) === plan.preflightDigest
}

export function legacyFileRecoveryReads(plan, args) {
  const { destinationDigest, ...scope } = plan.scope
  const { version, name, argsDigest, argsFile, fileDigest, preflightDigest } = plan
  if (version !== 1 || !argsFile || !/^[a-f0-9]{64}$/.test(fileDigest ?? '') ||
      digest({ version, scope, name, argsDigest, argsFile, fileDigest, preflightDigest }) !== plan.identity ||
      digest(args) !== argsDigest) return []
  const summary = summaryFor(name, args)
  if (digest(summary) !== digest(plan.summary)) return []
  if (name !== 'sap_write_class_blocks') return reconcileReads({ ...plan, summary })

  // The legacy preview omits patch text. Rebuild the complete read set from
  // the verified proposal and check it against the original block inventory.
  const blocks = [
    ...(args.sections ?? []).map(({ section }) => sectionKeys[section]),
    ...(args.methods ?? []).map(({ method }) => `METH ${method.toUpperCase()}`),
    ...(args.parts ?? []).map(({ part }) => classPartKeys[part])
  ]
  if (!blocks.length || new Set(blocks).size !== blocks.length || digest(blocks) !== digest(plan.reconciliationBlocks ?? null)) return []
  const verifiedBlocks = reconciliationBlockEvidence(args, { blocks: blocks.map((block) => ({ block })) })
  return reconcileReads({ ...plan, summary }, verifiedBlocks)
}

export async function readReconciliation(call, read, summary) {
  let result
  try {
    result = await call(read.name, read.args)
  } catch (error) {
    if (read.requireAbsent) {
      // Only the Go core's structured SAP 404 proves absence. A gateway 404 or
      // any other read failure keeps the plan unresolved for manual inspection.
      if (sapObjectAbsent(error)) return { name: read.args.name, type: read.args.type, outcome: 'verified_absent' }
      throw error
    }
    if (read.noCode && ['HTTP_404', 'NO_CODE'].includes(error?.sapCode)) {
      return { name: read.args.name, part: read.args.part, outcome: 'NO_CODE' }
    }
    throw error
  }
  if (read.requireAbsent) {
    throw Object.assign(new Error('SAP still returns the reviewed object.'), { sapCode: 'INVALID_RESPONSE' })
  }
  if (read.expectComponentAbsent !== undefined) {
    const components = ['methods', 'attributes', 'events', 'types'].flatMap((key) =>
      Array.isArray(result?.[key]) ? result[key] : [])
    if (result?.name !== read.args.name || components.some((item) => String(item?.name).toUpperCase() === read.expectComponentAbsent)) {
      throw Object.assign(new Error('SAP still reports the deleted class component.'), { sapCode: 'INVALID_RESPONSE' })
    }
  }
  if (read.expectBufferAbsent && (result?.functionName !== read.args.name || result?.exists !== false)) {
    throw Object.assign(new Error('SAP still reports the SE37 editor buffer.'), { sapCode: 'INVALID_RESPONSE' })
  }
  if (read.expectTadirAbsent && (result?.occupancy?.supported !== true || result.occupancy.packageName !== '')) {
    throw Object.assign(new Error('SAP still reports an active TADIR entry for the deleted object.'), { sapCode: 'INVALID_RESPONSE' })
  }
  if (read.expectPackage !== undefined) {
    const actual = result?.occupancy?.packageName ?? result?.packageName
    if (actual !== read.expectPackage) {
      throw Object.assign(new Error('SAP does not report the moved object in the requested package.'), { sapCode: 'INVALID_RESPONSE' })
    }
  }
  if (read.noCode && result?.readback === 'NO_CODE' && result.name === read.args.name &&
      result.type === 'CLASS' && result.part === read.args.part && result.etag === null) {
    return { name: result.name, part: result.part, outcome: 'NO_CODE' }
  }
  if (read.requireDraftAbsent) {
    const identified = result?.name === read.args.name && result.type === read.args.type &&
      result.function?.state === 'ACTIVE' && result.function?.inactive === false && etag.test(result.etag ?? '') &&
      lineArray(result.lines) && result.lines.length > 0 &&
      (!read.expectedEtag || result.etag === read.expectedEtag)
    if (!identified) {
      throw Object.assign(new Error('SAP did not prove draft absence for the reviewed active version.'), {
        sapCode: 'INVALID_RESPONSE'
      })
    }
  }
  return reconciliationFacts(read.name, read.args, result, summary)
}

export function reconcileReads(plan, verifiedBlocks = plan.recoveryDigest ? plan.reconciliationBlocks : undefined) {
  const { name, summary } = plan
  const { target, transport, packageName: pkg } = summary
  const read = (name, args) => ({ name, args })
  const lifecycleReads = lifecycleReconcileReads(plan)
  if (lifecycleReads) return lifecycleReads
  if (name === 'sap_create_transport') {
    const created = plan.recoveryNumberDigest ? recoveryNumber(plan) : undefined
    return number.test(created ?? '') ? [read('sap_get_transport', { transport: created })] :
      ['D', 'R', 'N', 'L'].map((status) => read('sap_list_transports', { status }))
  }
  const calls = []
  if (name === 'sap_revert_source') {
    if (!target) return []
    // Absence of a draft is proven only by an identified ACTIVE and LATEST
    // pair with inactive=false and the reviewed active ETag. A bare 404 is
    // not evidence and leaves the operation unresolved.
    const expectedEtag = revertActiveEtag(plan)
    if (!etag.test(expectedEtag ?? '')) return []
    calls.push(
      { ...read('sap_read_source', { ...target, state: 'ACTIVE' }), requireDraftAbsent: true, expectedEtag },
      { ...read('sap_read_source', { ...target, state: 'LATEST' }), requireDraftAbsent: true, expectedEtag },
      read('sap_object_status', objectTarget(target)))
    return calls
  }
  if (name === 'sap_create_package') calls.push(read('sap_read_package', { packageName: pkg }))
  if (name === 'sap_write_ddic') calls.push(read('sap_read_ddic', target))
  if (name === 'sap_write_class_blocks') {
    const blocks = verifiedBlocks ?? (!plan.preview.evidenceTruncated && plan.preview.blocks)
    if (!Array.isArray(blocks) || !blocks.length) return []
    for (const entry of blocks) {
      const block = blockName(entry)
      if (Object.hasOwn(sectionsByBlock, block)) calls.push(read('sap_read_source', { ...target, section: sectionsByBlock[block] }))
      else if (Object.hasOwn(classPartsByBlock, block)) calls.push({
        ...read('sap_read_class_part', { name: target.name, part: classPartsByBlock[block] }),
        ...(verifiedBlocks && entry?.noCode ? { noCode: true } : {})
      })
      else if (typeof block === 'string' && block.startsWith('METH ') && methodName.test(block.slice(5))) {
        calls.push(read('sap_read_source', { ...target, method: block.slice(5) }))
      } else return []
    }
  }
  if (['sap_write_source', 'sap_activate'].includes(name)) {
    calls.push(read('sap_read_source', target.type === 'FUNCTION' ? { ...target, state: name === 'sap_activate' ? 'ACTIVE' : 'LATEST' } : target))
  }
  if (target && name !== 'sap_write_ddic') calls.push(read('sap_object_status', objectTarget(target)))
  if (transport) calls.push(read('sap_get_transport', { transport }))
  return calls
}

export function targetKey(name, summary) {
  const lifecycle = lifecycleTargetKey(name, summary)
  if (lifecycle) return lifecycle
  if (summary.target) {
    const { type, name } = summary.target
    return `${type}:${name}`
  }
  if (name === 'sap_create_package') return `DEVC:${summary.packageName}`
  return `CTS:${summary.text}`
}

export function verifiedResult(plan, result) {
  const { name, summary } = plan
  const lifecycle = lifecycleVerifiedResult(name, plan, result)
  if (lifecycle !== null) return lifecycle
  if (result?.occupancy) {
    try {
      ctsRows(result.occupancy)
    } catch {
      return false
    }
  }
  if (name === 'sap_create_transport') {
    const h = result?.header
    return number.test(h?.trkorr ?? '') && h.status === 'D' && (h.strkorr === '' || h.strkorr === null)
  }
  if (name === 'sap_create_package') {
    const pkg = result?.package
    const expectedParent = typeof summary.superPackage === 'string' ? packageName(summary.superPackage) : ''
    const actualParent = typeof pkg?.parent === 'string' ? packageName(pkg.parent) : null
    return result?.status === 'PACKAGE_CREATED' && pkg?.packageName === summary.packageName &&
      pkg.exists === true && actualParent === expectedParent &&
      pkg.transportLayer === summary.transportLayer && result.transport === summary.transport
  }
  if (name === 'sap_record_object') {
    return result?.recorded === true && result.occupancy?.supported === true && targetMatches(result.occupancy, summary.target)
  }
  if (name === 'sap_activate') {
    return result?.activated === true && result.sourceVerified === true && etag.test(result.etag ?? '')
  }
  if (name === 'sap_revert_source') {
    return ['REVERTED', 'NOTHING_TO_REVERT'].includes(result?.status) && result.name === summary.target.name &&
      typeof result.reverted === 'boolean' && result.reverted === (result.status === 'REVERTED') &&
      result.sourceVerified === true && etag.test(result.etag ?? '') &&
      result.etag === revertActiveEtag(plan)
  }
  if (result?.status === 'UNCHANGED' && result.mutationPerformed === false) return plan.preview.changed === false
  if (result?.mutationPerformed !== true || result.state !== plan.preview.writeState) return false
  if (name === 'sap_write_ddic') return result.definitionVerified === true && result.transportVerified === true && etag.test(result.etag ?? '')
  if (name === 'sap_write_class_blocks') return result.sourceVerified === true && result.transportVerified === true && Array.isArray(result.blocks)
  return result.sourceVerified === true && etag.test(result.etag ?? '') && (!summary.transport || result.transportVerified === true)
}

export function mutationError(cause, profile) {
  const code = sapErrorCode(cause?.sapCode) ?? sapErrorCode(cause?.code) ?? 'SUBMISSION_INTERRUPTED'
  const rawDetail = cause?.sapResult ?? cause?.details ?? cause?.evidence ??
    (typeof cause?.detail === 'string' || typeof cause?.backendCode === 'string' ? cause : undefined)
  const diagnostics = toolDiagnostics(rawDetail, profile?.credentials, {
    allowDetail: isValidationDetailCode(code) || cause?.status === 400
  })
  const error = {
    code,
    message: diagnostics.detail
      ? formatToolDiagnostics(sapErrorMessage(code), { detail: diagnostics.detail })
      : sapErrorMessage(code)
  }
  if (diagnosticPhases.has(cause?.phase)) error.phase = cause.phase
  if (Number.isInteger(cause?.status) && cause.status >= 100 && cause.status <= 599) error.status = cause.status
  if (isPreMutationBadRequest(cause)) error.mutationMayHaveOccurred = false
  else if (typeof cause?.mutationMayHaveOccurred === 'boolean') error.mutationMayHaveOccurred = cause.mutationMayHaveOccurred
  if (typeof cause?.responded === 'boolean') error.responded = cause.responded
  const transport = safeTransportIdentifier(cause?.number ?? cause?.transport, profile?.credentials)
  if (transport) error.transport = transport
  if (Object.keys(diagnostics).length) error.evidence = diagnostics
  return error
}

export function mutationEvidence(result, profile) {
  if (!record(result)) return null
  const snapshot = pick(result, ['status', 'state', 'mutationPerformed', 'etag', 'sourceVerified', 'definitionVerified',
    'transportVerified', 'recorded', 'activated', 'reverted', 'activationIssues', 'transport', 'task'])
  for (const field of ['write', 'activation']) {
    if (record(result[field])) snapshot[field] = pick(result[field], ['status', 'request', 'transport', 'task', 'activationRc'])
  }
  if (record(result.header)) snapshot.header = pick(result.header, ['trkorr', 'status', 'strkorr'])
  if (record(result.package)) snapshot.package = pick(result.package, ['packageName', 'exists', 'parent', 'transportLayer'])
  if (record(result.definition)) snapshot.definition = pick(result.definition, ['type', 'name', 'etag', 'tables', 'components'])
  if (record(result.maintenanceDialog)) snapshot.maintenanceDialog = pick(result.maintenanceDialog,
    ['functionGroup', 'authorizationGroup', 'transportObject'])
  if (record(result.occupancy)) {
    snapshot.occupancy = {
      ...pick(result.occupancy, ['type', 'name', 'packageName', 'supported']),
      entries: Array.isArray(result.occupancy.entries) ? result.occupancy.entries.map((item) => pick(item, ['trkorr', 'task', 'part', 'modifiable', 'owner'])) : []
    }
  }
  if (Array.isArray(result.blocks)) snapshot.blocks = result.blocks.map((block) => pick(block, ['block', 'etag', 'readback']))
  if (record(result.check)) snapshot.check = {
    ...pick(result.check, ['status', 'checkedSource', 'subrc']),
    ...toolDiagnostics({ syntax: result.check }, profile?.credentials).syntax
  }
  return evidence(redactTransportIdentifiers(snapshot, profile?.credentials), profile)
}

export function reconciliationFacts(name, args, result, summary) {
  const lifecycle = lifecycleReconciliationFacts(name, args, result, summary)
  if (lifecycle !== undefined) return lifecycle
  const complete = (condition) => {
    if (!condition) throw Object.assign(new Error('SAP did not return complete reconciliation evidence.'), { sapCode: 'INVALID_RESPONSE' })
  }
  switch (name) {
    case 'sap_read_package': {
      complete(result?.packageName === args.packageName && typeof result.exists === 'boolean')
      if (!result.exists) return { packageName: args.packageName, outcome: 'verified_absent' }
      complete(typeof result.parent === 'string' && typeof result.transportLayer === 'string')
      return pick(result, ['packageName', 'exists', 'parent', 'transportLayer'])
    }
    case 'sap_read_ddic':
      complete(result?.name === args.name && result.type === args.type && etag.test(result.etag ?? '') &&
        (record(result.tables) || args.type === 'STRUCTURE' && Array.isArray(result.components)))
      return { ...pick(result, ['type', 'name', 'etag']), definitionDigest: digest(result.tables ?? result.components) }
    case 'sap_read_class_part':
    case 'sap_read_source': {
      const part = name === 'sap_read_class_part'
      const expectedName = args.method ? `${args.name}.${args.method}` : args.name
      const expectedType = part ? 'CLASS' : args.method ? 'METHOD' : args.type
      complete(result?.name === expectedName && result.type === expectedType && etag.test(result.etag ?? '') &&
        Array.isArray(result.lines) && result.lines.every((line) => typeof line === 'string' && !/[\r\n\0]/.test(line)) &&
        (part || result.lines.length > 0) &&
        (!args.section || result.section?.toLowerCase() === args.section) && (!part || result.part === args.part) &&
        (!args.state || (args.state === 'LATEST' ? ['ACTIVE', 'INACTIVE'].includes(result.function?.state) : result.function?.state === args.state)))
      return { ...pick(result, ['name', 'type', 'etag', 'section', 'part']), linesDigest: digest(result.lines),
        ...(args.state ? { state: result.function?.state,
          ...(typeof result.function?.inactive === 'boolean' ? { inactive: result.function.inactive } : {}) } : {}) }
    }
    case 'sap_object_status':
      return statusFacts(result, args, { allowLocked: true })
    case 'sap_get_transport':
      complete(validCtsInventory(result) && result.header.trkorr === args.transport &&
        (!summary.text || !result.header.strkorr && result.header.text?.trim() === summary.text))
      return { header: pick(result.header, ['trkorr', 'status', 'strkorr']), objectCount: result.objects.length,
        objectsDigest: digest(result.objects), matchingObjects: result.objects.filter((item) =>
          item.name === (summary.target?.name ?? summary.packageName)).map((item) => pick(item, ['type', 'name'])) }
    case 'sap_list_transports':
      complete(Array.isArray(result) && result.every((row) => validCtsHeader(row) && row.status === args.status &&
        (row.strkorr || typeof row.text === 'string')))
      return { count: result.length, matchingRequests: result.filter((row) => !row.strkorr && row.text.trim() === summary.text)
        .map((row) => pick(row, ['trkorr', 'status'])) }
    default:
      complete(false)
  }
}
