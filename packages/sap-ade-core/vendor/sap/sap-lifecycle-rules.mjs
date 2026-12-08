import { classPartKeys, ctsRows } from './sap-cts.mjs'
import { unifiedDiff } from '../abap/abap-format.mjs'
import { readObjectStatus } from './sap-preflight.mjs'
import { digest, ETAG_PATTERN as etag } from './sap-route.mjs'
// Declarative Wave 3C rules: Go owns validation/readback; the worker owns approval and absence proof.
export const lifecycleMutations = Object.freeze({
  sap_write_class_texts: null, sap_create_class_component: null, sap_create_interface_component: null,
  sap_move_method_visibility: null, sap_write_class_part: null, sap_create_function_group: null,
  sap_create_function_module: null, sap_delete_editor_buffer: null,
  sap_patch_structure: 'sap_preview_structure_patch', sap_move_object_package: null, sap_install_bridge: null,
  sap_delete_class_component: null, sap_delete_ddic: null, sap_delete_object: null
})
export const destructiveMutations = new Set(['sap_delete_class_component', 'sap_delete_ddic', 'sap_delete_object'])
const packagePattern = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]{1,30}$/
const transportPattern = /^[A-Z0-9]{1,20}$/
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
const upper = (value) => typeof value === 'string' ? value.trim().toUpperCase() : ''
const targetOf = (type, name) => ({ type, name: upper(name) })
const visibilityOf = (value) => ({ 2: 'PUBLIC', 1: 'PROTECTED', 0: 'PRIVATE' }[upper(value)] ?? upper(value))
const problem = (code, message) => Object.assign(new Error(message), { sapCode: code, ...(code === 'STALE_SOURCE' ? { mutationMayHaveOccurred: false } : {}) })
const read = (name, args = {}, extra = {}) => ({ name, args, ...extra })
// Only the Go core's structured SAP 404 proves absence; a bare gateway 404 stays unresolved.
export function sapObjectAbsent(error) {
  return error?.sapCode === 'HTTP_404' && error?.status === 404 && error?.objectAbsent === true
}
const targets = {
  sap_write_class_texts: (a) => targetOf('CLASS', a.name), sap_create_class_component: (a) => targetOf('CLASS', a.name),
  sap_create_interface_component: (a) => targetOf('INTERFACE', a.name), sap_move_method_visibility: (a) => targetOf('CLASS', a.name),
  sap_write_class_part: (a) => targetOf('CLASS', a.name), sap_delete_class_component: (a) => targetOf('CLASS', a.name),
  sap_create_function_group: (a) => targetOf('FUGR', a.functionGroup), sap_create_function_module: (a) => targetOf('FUNCTION', a.functionName),
  sap_delete_editor_buffer: (a) => targetOf('FUNCTION', a.name), sap_patch_structure: (a) => targetOf('STRUCTURE', a.name),
  sap_move_object_package: (a) => targetOf(upper(a.type), a.name), sap_install_bridge: () => targetOf('FUGR', 'ZMCP_BRIDGE'),
  sap_delete_ddic: (a) => targetOf(upper(a.type), a.name), sap_delete_object: (a) => targetOf(upper(a.type), a.name)
}
const confirmations = {
  sap_write_class_texts: (a) => upper(a.name) ? `CONFIRM TEXTS ${upper(a.name)}` : null,
  sap_install_bridge: () => 'CONFIRM INSTALL BRIDGE'
}
export function expectedConfirmationPhrase(name, args = {}) {
  return confirmations[name]?.(args) ?? null
}
const details = {
  sap_create_class_component: (a) => ({ component: upper(a.component), kind: upper(a.kind), redefinition: a.redefinition === true }),
  sap_create_interface_component: (a) => ({ component: upper(a.component), kind: upper(a.kind) }),
  sap_move_method_visibility: (a) => ({ method: upper(a.method), visibility: visibilityOf(a.visibility) }),
  sap_write_class_part: (a) => ({ part: upper(a.part) }),
  sap_delete_class_component: (a) => ({ component: upper(a.component) }),
  sap_create_function_module: (a) => ({ functionGroup: upper(a.functionGroup) })
}
export function lifecycleTarget(name, args = {}) {
  return targets[name]?.(args) ?? null
}
export function lifecycleSummary(name, args = {}) {
  const target = lifecycleTarget(name, args)
  if (!target) return null
  const summary = { target, ...(details[name]?.(args) ?? {}) }
  if (args.transport) summary.transport = upper(args.transport)
  if (args.packageName) summary.packageName = upper(args.packageName)
  if (typeof args.expectedEtag === 'string' && etag.test(args.expectedEtag)) summary.expectedEtag = args.expectedEtag
  return summary
}
export function lifecycleSummaryValid(plan) {
  const { name, summary } = plan
  if (!Object.hasOwn(lifecycleMutations, name)) return true
  const target = summary?.target
  const transportOk = !summary.transport || transportPattern.test(summary.transport)
  if (name === 'sap_install_bridge') return transportPattern.test(summary.transport ?? '')
  if (name === 'sap_create_function_group') return /^[ZY][A-Z0-9_]{0,25}$/.test(target?.name ?? '') && packagePattern.test(summary.packageName ?? '') && transportOk
  if (name === 'sap_create_function_module') return /^[ZY][A-Z0-9_]{0,29}$/.test(target?.name ?? '') && /^[ZY][A-Z0-9_]{0,25}$/.test(summary.functionGroup ?? '') && transportOk
  if (name === 'sap_move_object_package') return /^[A-Z0-9]{4}$/.test(target?.type ?? '') && packagePattern.test(summary.packageName ?? '') && transportOk
  const detailOk = {
    sap_move_method_visibility: () => /^[A-Z_][A-Z0-9_]{0,29}$/.test(summary.method ?? '') && ['PUBLIC', 'PROTECTED', 'PRIVATE', '2', '1', '0'].includes(summary.visibility),
    sap_delete_class_component: () => /^[A-Z_][A-Z0-9_]{0,29}$/.test(summary.component ?? ''),
    sap_create_class_component: () => (summary.redefinition
      ? /^(?:[A-Z_/][A-Z0-9_/]{0,29}~)?[A-Z_][A-Z0-9_]{0,29}$/
      : /^[A-Z_][A-Z0-9_]{0,29}$/).test(summary.component ?? '') && ['METHOD', 'TYPE'].includes(summary.kind),
    sap_create_interface_component: () => /^[A-Z_][A-Z0-9_]{0,29}$/.test(summary.component ?? '') && ['METHOD', 'TYPE'].includes(summary.kind),
    sap_write_class_part: () => Object.hasOwn(classPartKeys, (summary.part ?? '').toLowerCase()) && (!summary.expectedEtag || etag.test(summary.expectedEtag))
  }[name]
  if (detailOk) return name === 'sap_write_class_part' ? detailOk() : detailOk() && etag.test(summary.expectedEtag ?? '')
  return ['sap_write_class_texts', 'sap_delete_object'].includes(name) || etag.test(summary.expectedEtag ?? '')
}
export function lifecycleTargetKey(name, summary) {
  if (!summary?.target) return null
  if (name === 'sap_install_bridge') return 'FUGR:ZMCP_BRIDGE'
  const detail = summary.component ?? summary.method ?? summary.part
  return `${summary.target.type}:${summary.target.name}${detail ? `:${detail}` : ''}`
}
export function lifecycleOperationObject({ name, summary }) {
  if (name === 'sap_install_bridge') return 'FUGR ZMCP_BRIDGE'
  const target = summary?.target
  const detail = summary?.component ?? (name === 'sap_move_method_visibility' ? summary?.method : undefined) ?? summary?.part
  return target && detail ? `${target.type} ${target.name} ${detail}` : null
}
async function requireBridge(call, capability) {
  const status = await call('sap_bridge_status', {})
  if (status?.capabilities?.[capability] !== true) throw problem('BRIDGE_UNAVAILABLE', `The SAP bridge does not advertise ${capability}`)
}
async function whereUsed(call, name) {
  try {
    const result = await call('sap_where_used', { name, maxResults: 1 })
    return Number.isSafeInteger(result?.hitCount) ? result.hitCount : Array.isArray(result?.hits) ? result.hits.length : null
  } catch { return null }
}
async function fullSource(call, type, name, expectedEtag) {
  const source = await call('sap_read_source', { type, name })
  if (upper(source?.name) !== upper(name) || source?.type !== type || !etag.test(source?.etag ?? '')) throw problem('INVALID_RESPONSE', 'SAP did not identify the requested source.')
  if (source.etag !== expectedEtag) throw problem('STALE_SOURCE', 'The SAP source changed since it was read.')
  return source
}
async function editable(call, target, lock = true) {
  const status = await readObjectStatus(call, target, { requireLocks: lock, requirePackage: true })
  if (status.occupancy?.packageName === '$TMP') throw problem('CLASS_NOT_TRANSPORTABLE', 'This operation requires a transportable SAP object.')
  return status
}
function impact(whereUsedCount, tableHasRows) {
  return { whereUsed: Number.isSafeInteger(whereUsedCount) ? whereUsedCount : null,
    tableHasRows: tableHasRows === true ? true : tableHasRows === false ? false : null }
}
function diffText(lines) {
  return Array.isArray(lines) ? `${lines.join('\n')}${lines.length ? '\n' : ''}` : ''
}
function componentProposal(args) {
  const kind = upper(args.kind)
  const visibility = visibilityOf(args.visibility) || 'PUBLIC'
  const header = kind === 'TYPE' ? `TYPES ${String(args.component).toLowerCase()} TYPE ${args.typeSpec ?? ''}.` :
    `METHODS ${String(args.component).toLowerCase()}${args.isStatic ? ' STATIC' : ''}${args.isAbstract ? ' ABSTRACT' : ''}${args.isFinal ? ' FINAL' : ''}${args.redefinition ? ' REDEFINITION' : ''}.`
  const parameters = (args.parameters ?? []).map((parameter) =>
    `  ${upper(parameter.direction) || 'IMPORTING'} ${parameter.name} TYPE ${parameter.typeSpec}${parameter.optional ? ' OPTIONAL' : ''}${parameter.defaultValue ? ` DEFAULT ${parameter.defaultValue}` : ''}`)
  const exceptions = Array.isArray(args.exceptions) && args.exceptions.length ? [`  RAISING ${args.exceptions.map(upper).join(' ')}`] : []
  const body = Array.isArray(args.lines) && args.lines.length ? ['', ...args.lines.map((line) => String(line))] : []
  return [`${visibility} SECTION`, header, ...parameters, ...exceptions, ...body].join('\n') + '\n'
}
function classPartMembership(plan, result) {
  const part = classPartKeys[String(plan.summary.part ?? '').toLowerCase()]
  if (!part) return false
  try {
    const rows = ctsRows(result?.occupancy)
    const request = plan.preview?.request ?? {}
    const parents = new Set([request.selected?.trkorr, request.parent?.trkorr, plan.summary.transport].filter(Boolean))
    return rows.some((row) => row.modifiable && parents.has(row.trkorr) &&
      (row.part === null || row.part === part) && (row.part === null || row.task !== null))
  } catch {
    return false
  }
}
function proposal(scope, summary, extra) {
  return { system: scope.system, target: summary.target, transport: summary.transport ?? null, changed: true, writeState: 'ACTIVE', ...extra }
}
async function requestFacts(call, summary, helpers) {
  if (!summary.transport) throw new Error('Select a modifiable SAP request or task.')
  return helpers.transportFacts(call, summary.transport)
}
async function editableProposal(call, scope, summary, helpers, extra, lock = true, target = summary.target) {
  const status = await editable(call, target, lock)
  const request = await requestFacts(call, summary, helpers)
  return proposal(scope, summary, { ...(request ? { request } : {}), locks: status.locks, occupancy: status.occupancy, ...extra })
}
export async function lifecyclePreflight({ name, args, summary, scope, call, helpers }) {
  if (!Object.hasOwn(lifecycleMutations, name)) return undefined
  const expected = expectedConfirmationPhrase(name, args)
  if (expected && upper(args.confirmation) !== expected) {
    throw Object.assign(
      problem('INVALID_ARGUMENTS', `Confirmation must read "${expected}".`),
      { mutationMayHaveOccurred: false, preserveMessage: true }
    )
  }
  const target = summary.target
  switch (name) {
    case 'sap_write_class_texts': {
      const overview = await call('sap_class_overview', { name: target.name })
      if (upper(overview?.name) !== target.name || !['CLAS', 'INTF'].includes(overview?.objectType)) throw problem('INVALID_RESPONSE', 'SAP did not identify the class.')
      const components = args.components ?? []
      const parameters = args.parameters ?? []
      if (!args.description && !components.length && !parameters.length) throw problem('INVALID_ARGUMENTS', 'Supply at least one text edit.')
      if (args.description || components.length) await requireBridge(call, 'classTexts')
      if (parameters.length) await requireBridge(call, 'parameterTexts')
      return editableProposal(call, scope, summary, helpers,
        { texts: { description: upper(args.description), components: components.length, parameters: parameters.length, objectType: overview.objectType } },
        true, { ...target, type: overview.objectType === 'INTF' ? 'INTERFACE' : 'CLASS' })
    }
    case 'sap_create_class_component': case 'sap_create_interface_component': {
      await fullSource(call, target.type, target.name, summary.expectedEtag)
      const redefinition = name === 'sap_create_class_component' && args.redefinition === true
      const capability = redefinition ? 'methodRedefine' : target.type === 'INTERFACE' && upper(args.kind) === 'METHOD' ? 'methodCreate' : null
      if (capability) await requireBridge(call, capability)
      const diff = unifiedDiff('', componentProposal(target.type === 'INTERFACE' ? { ...args, visibility: 'PUBLIC' } : args),
        `${target.name}.${summary.component}.abap`)
      return editableProposal(call, scope, summary, helpers, { expectedEtag: summary.expectedEtag, changed: diff !== '', diff })
    }
    case 'sap_move_method_visibility': {
      await fullSource(call, 'CLASS', target.name, summary.expectedEtag)
      const overview = await call('sap_class_overview', { name: target.name })
      const method = (overview?.methods ?? []).find((item) => upper(item?.name) === summary.method)
      if (!method) throw problem('COMPONENT_NOT_FOUND', 'The class has no such method.')
      const same = upper(method.exposure) === summary.visibility
      if (!same) await requireBridge(call, 'methodVisibility')
      return editableProposal(call, scope, summary, helpers, { expectedEtag: summary.expectedEtag, changed: !same, currentVisibility: upper(method.exposure) })
    }
    case 'sap_write_class_part': {
      const part = upper(args.part)
      const partKey = classPartKeys[part.toLowerCase()]
      if (!partKey) throw problem('INVALID_TARGET', 'Choose a class-pool part.')
      let before
      try { before = await call('sap_read_class_part', { name: target.name, part: part.toLowerCase() }) }
      catch (error) { if (!sapObjectAbsent(error) || summary.expectedEtag) throw error }
      if (before?.readback === 'NO_CODE' && before.etag === null) before = summary.expectedEtag ? before : null
      if (before && before.etag !== summary.expectedEtag) throw problem('STALE_SOURCE', 'The class-pool part changed since it was read.')
      const diff = unifiedDiff(diffText(before?.lines), diffText(args.lines), `${target.name}.${part.toLowerCase()}.abap`)
      const preview = await editableProposal(call, scope, summary, helpers,
        { expectedEtag: before?.etag ?? null, existing: Boolean(before), changed: diff !== '', diff })
      const parent = preview.request?.parent?.trkorr ?? preview.request?.selected?.trkorr
      const normalizePart = (value) => typeof value === 'string' ? value.trim().toUpperCase().replace(/\s+/g, ' ') : ''
      if (parent) {
        const rows = ctsRows(preview.occupancy)
        if (rows.some((row) => row.modifiable && row.trkorr !== parent && (row.part === null || normalizePart(row.part) === partKey))) {
          throw problem('TRANSPORT_CONFLICT', 'The class-pool part is already assigned to another open SAP request.')
        }
        const taskInfo = await call('sap_workbench_tasks', { transport: parent })
        const selectedTask = preview.request?.parent ? preview.request.selected?.trkorr : null
        if (taskInfo?.transport !== parent || !Array.isArray(taskInfo.tasks) || !taskInfo.tasks.length ||
            (selectedTask && !taskInfo.tasks.includes(selectedTask))) {
          throw problem('OWN_TASK_REQUIRED', 'Choose a Workbench request with a modifiable task owned by the SAP user.')
        }
      }
      return preview
    }
    case 'sap_create_function_group': {
      try {
        const existing = await call('sap_read_function_group', { functionGroup: target.name })
        if (upper(existing?.packageName) !== '') throw problem('OBJECT_EXISTS', 'The function group already exists.')
      } catch (error) { if (!sapObjectAbsent(error)) throw error }
      let request = null
      if (summary.packageName !== '$TMP') {
        if (!(await helpers.packageFacts(call, summary.packageName)).exists) throw problem('PACKAGE_NOT_FOUND', 'The target package does not exist.')
        request = await requestFacts(call, summary, helpers)
      } else if (summary.transport) throw problem('INVALID_ARGUMENTS', 'Omit transport for a local function group.')
      return proposal(scope, summary, { ...(request ? { request } : {}), packageName: summary.packageName })
    }
    case 'sap_create_function_module': {
      const group = await call('sap_read_function_group', { functionGroup: summary.functionGroup })
      if (upper(group?.functionGroup) !== summary.functionGroup) throw problem('INVALID_RESPONSE', 'SAP did not identify the function group.')
      let request = null
      if (upper(group.packageName) === '$TMP') {
        if (summary.transport) throw problem('INVALID_ARGUMENTS', 'Omit transport for a local function module.')
      } else {
        request = await requestFacts(call, summary, helpers)
        const precheck = await call('sap_check_new_fm_request', { functionGroup: summary.functionGroup })
        if (precheck?.failure) throw problem('CTS_PRECHECK_FAILED', 'CTS could not verify the UXX include holder.')
        const parent = request?.parent?.trkorr ?? request?.selected?.trkorr
        if ((precheck?.holders ?? []).some((holder) => holder?.request && upper(holder.request) !== parent)) {
          throw problem('TRANSPORT_CONFLICT', 'The function group is held by another open SAP request.')
        }
      }
      try {
        await call('sap_read_source', { type: 'FUNCTION', name: target.name, state: 'LATEST' })
        throw problem('OBJECT_EXISTS', 'The function module already exists.')
      } catch (error) { if (!sapObjectAbsent(error)) throw error }
      return proposal(scope, summary, { ...(request ? { request } : {}), packageName: upper(group.packageName), writeState: 'INACTIVE' })
    }
    case 'sap_delete_editor_buffer': {
      await requireBridge(call, 'functionBuffer')
      const buffer = await call('sap_read_editor_buffer', { name: target.name })
      if (upper(buffer?.functionName) !== target.name || buffer?.exists !== true || buffer.etag !== summary.expectedEtag) {
        throw problem('STALE_SOURCE', 'The SE37 editor buffer changed since it was read.')
      }
      const status = await readObjectStatus(call, target, { requireLocks: true, requireOccupancy: false })
      return proposal(scope, summary, { locks: status.locks, buffer: { exists: true, contentHash: buffer.contentHash ?? null } })
    }
    case 'sap_patch_structure': {
      if (!etag.test(args.expectedEtag ?? '')) throw problem('INVALID_ETAG', 'Use the quoted structure hash.')
      const preview = await call('sap_preview_structure_patch', args)
      if (preview?.system !== scope.system || upper(preview?.target?.name) !== target.name || preview?.target?.type !== 'STRUCTURE' ||
          preview.expectedEtag !== args.expectedEtag || typeof preview.changed !== 'boolean' || typeof preview.diff !== 'string') {
        throw problem('INVALID_RESPONSE', 'SAP returned an inconsistent structure preview.')
      }
      const facts = helpers.statusFacts(preview, target, { requireLocks: false })
      const request = summary.transport ? await helpers.transportFacts(call, summary.transport) : null
      return proposal(scope, summary, { ...facts, ...(request ? { request } : {}), expectedEtag: args.expectedEtag,
        changed: preview.changed, packageName: upper(preview.packageName), diff: preview.diff, operations: preview.operations ?? [], note: preview.note })
    }
    case 'sap_move_object_package': {
      let pkg = { exists: true, transportLayer: '' }
      if (!summary.packageName.startsWith('$')) {
        pkg = await helpers.packageFacts(call, summary.packageName)
        if (!pkg.exists) throw problem('PACKAGE_NOT_FOUND', 'The target package does not exist.')
      }
      const statusType = { CLAS: 'CLASS', INTF: 'INTERFACE', PROG: 'REPORT' }[target.type]
      const status = statusType ? await readObjectStatus(call, { type: statusType, name: target.name }, { requireLocks: true }) : null
      const local = summary.packageName.startsWith('$') || pkg.transportLayer === ''
      if (local) { if (summary.transport) throw problem('INVALID_ARGUMENTS', 'Omit transport for a local target package.') }
      else await requestFacts(call, summary, helpers)
      const request = summary.transport ? await helpers.transportFacts(call, summary.transport) : null
      return proposal(scope, summary, { ...(request ? { request } : {}), packageName: summary.packageName,
        ...(status ? { locks: status.locks, occupancy: status.occupancy } : {}) })
    }
    case 'sap_install_bridge': {
      const status = await call('sap_bridge_status', {})
      if (!record(status) || !Array.isArray(status.installed) || !Array.isArray(status.missing) || !record(status.capabilities)) {
        throw problem('INVALID_RESPONSE', 'SAP returned an incomplete bridge status.')
      }
      if (status.missing.length === 0) throw problem('OBJECT_EXISTS', 'All bridge modules are already installed.')
      const request = await requestFacts(call, summary, helpers)
      return proposal(scope, summary, { ...(request ? { request } : {}), missing: status.missing.map((item) => upper(item?.name)).filter(Boolean), capabilities: status.capabilities })
    }
    case 'sap_delete_class_component': {
      await fullSource(call, 'CLASS', target.name, summary.expectedEtag)
      const overview = await call('sap_class_overview', { name: target.name })
      if (!(overview?.methods ?? []).some((item) => upper(item?.name) === summary.component)) throw problem('COMPONENT_NOT_FOUND', 'The class has no such method.')
      return editableProposal(call, scope, summary, helpers, { expectedEtag: summary.expectedEtag,
        impact: impact(await whereUsed(call, `${target.name}=>${summary.component}`), false) })
    }
    case 'sap_delete_ddic': {
      const definition = await call('sap_read_ddic', { type: target.type, name: target.name })
      if (upper(definition?.name) !== target.name || definition?.type !== target.type || definition.etag !== summary.expectedEtag) {
        throw problem('STALE_SOURCE', 'The DDIC definition changed since it was read.')
      }
      await requireBridge(call, 'ddicDelete')
      const whereUsedCount = await whereUsed(call, target.name)
      let tableHasRows = target.type === 'TABL' ? null : false
      if (target.type === 'TABL') {
        try { const rows = await call('sap_table_data', { table: target.name, maxRows: 1 }); tableHasRows = (rows?.rows ?? []).length > 0 }
        catch { tableHasRows = null }
      }
      const pkg = upper(definition.packageName)
      let request = null
      if (pkg !== '$TMP') request = await requestFacts(call, summary, helpers)
      else if (summary.transport) throw problem('INVALID_ARGUMENTS', 'Omit transport for a local DDIC object.')
      return proposal(scope, summary, { ...(request ? { request } : {}), expectedEtag: summary.expectedEtag, packageName: pkg, impact: impact(whereUsedCount, tableHasRows) })
    }
    case 'sap_delete_object': {
      const status = await readObjectStatus(call, target, { requireLocks: true, requirePackage: true })
      const request = await requestFacts(call, summary, helpers)
      return proposal(scope, summary, { ...(request ? { request } : {}), locks: status.locks, occupancy: status.occupancy, impact: impact(await whereUsed(call, target.name), false) })
    }
    default: return undefined
  }
}
const reconcile = {
  sap_create_function_group: (t, s, status, transport) => [read('sap_read_function_group', { functionGroup: t.name }), ...transport],
  sap_delete_editor_buffer: (t) => [read('sap_read_editor_buffer', { name: t.name }, { expectBufferAbsent: true })],
  sap_patch_structure: (t, s, status, transport) => [read('sap_read_ddic', { type: 'STRUCTURE', name: t.name }), ...transport],
  sap_move_object_package: (t, s, status, transport) => {
    const type = { CLAS: 'CLASS', INTF: 'INTERFACE', PROG: 'REPORT', FUGR: 'FUNCTION_GROUP' }[t.type]
    const ddic = ['TABL', 'VIEW', 'DOMA', 'DTEL', 'TTYP', 'ENQU', 'SHLP', 'STRUCTURE'].includes(t.type)
    const objectRead = type && type !== 'FUNCTION_GROUP' ? read('sap_object_status', { type, name: t.name }, { expectPackage: s.packageName })
      : type === 'FUNCTION_GROUP' ? read('sap_read_function_group', { functionGroup: t.name }, { expectPackage: s.packageName })
        : ddic ? read('sap_read_ddic', { type: t.type, name: t.name }, { expectPackage: s.packageName })
          : read('sap_object_status', { type: t.type, name: t.name }, { expectPackage: s.packageName })
    return [objectRead, ...transport]
  },
  sap_install_bridge: (t, s, status, transport) => [read('sap_bridge_status'), ...transport],
  sap_delete_ddic: (t, s, status, transport) => [read('sap_read_ddic', { type: t.type, name: t.name }, { requireAbsent: true }), ...transport],
  sap_delete_object: (t, s, status, transport) => [read('sap_read_source', { type: t.type, name: t.name }, { requireAbsent: true }),
    read('sap_object_status', { type: t.type, name: t.name }, { expectTadirAbsent: true }), ...transport],
  sap_create_function_module: (t, s, status, transport) => [read('sap_read_source', { type: 'FUNCTION', name: t.name, state: 'LATEST' }), status, ...transport],
  sap_write_class_part: (t, s, status, transport) => [read('sap_read_class_part', { name: t.name, part: s.part.toLowerCase() }), status, ...transport],
  sap_delete_class_component: (t, s, status, transport) => [read('sap_class_overview', { name: t.name }, { expectComponentAbsent: s.component }), status, ...transport]
}
export function lifecycleReconcileReads(plan) {
  const { name, summary } = plan
  if (!Object.hasOwn(lifecycleMutations, name)) return null
  if (!summary?.target) return []
  const status = read('sap_object_status', summary.target)
  const transport = summary.transport ? [read('sap_get_transport', { transport: summary.transport })] : []
  if (name === 'sap_write_class_texts') {
    const type = plan.preview?.texts?.objectType === 'INTF' ? 'INTERFACE' : 'CLASS'
    return [read('sap_class_overview', { name: summary.target.name }), read('sap_object_status', { type, name: summary.target.name }), ...transport]
  }
  return reconcile[name]?.(summary.target, summary, status, transport) ?? [read('sap_class_overview', { name: summary.target.name }), status, ...transport]
}
export function lifecycleReconciliationFacts(name, args, result, summary) {
  if (name === 'sap_class_overview') {
    if (upper(result?.name) !== upper(args.name) || !['CLAS', 'INTF'].includes(result?.objectType)) throw problem('INVALID_RESPONSE', 'SAP did not identify the class.')
    const components = ['methods', 'attributes', 'events', 'types'].flatMap((key) => Array.isArray(result?.[key])
      ? result[key].map((item) => ({ kind: key, name: upper(item?.name), exposure: upper(item?.exposure) })) : [])
    const expected = upper(summary?.component ?? summary?.method)
    const found = expected ? components.find((item) => item.name === expected) : undefined
    return { name: result.name, objectType: result.objectType, componentDigest: digest(components),
      ...(expected ? { componentPresent: Boolean(found), ...(found?.exposure ? { exposure: found.exposure } : {}) } : {}) }
  }
  if (name === 'sap_read_function_group') {
    if (upper(result?.functionGroup) !== upper(args.functionGroup) || typeof result?.packageName !== 'string') throw problem('INVALID_RESPONSE', 'SAP did not identify the function group.')
    return { functionGroup: result.functionGroup, packageName: result.packageName, shortText: result.shortText ?? '' }
  }
  if (name === 'sap_read_editor_buffer') {
    if (upper(result?.functionName) !== upper(args.name) || typeof result?.exists !== 'boolean') throw problem('INVALID_RESPONSE', 'SAP did not identify the editor buffer.')
    return { functionName: result.functionName, exists: result.exists }
  }
  if (name === 'sap_bridge_status') {
    if (!record(result) || !Array.isArray(result.installed) || !Array.isArray(result.missing) || !record(result.capabilities)) throw problem('INVALID_RESPONSE', 'SAP returned an incomplete bridge status.')
    return { group: result.group, installedCount: result.installed.length,
      missing: result.missing.map((item) => upper(item?.name)).filter(Boolean),
      available: Object.values(result.capabilities).filter((value) => value === true).length }
  }
  return undefined
}
const verified = {
  sap_write_class_texts: (s, r, t) => r.textsVerified === true && t,
  sap_create_class_component: (s, r, t) => ['METHOD_CREATED', 'METHOD_REDEFINED', 'TYPE_CREATED'].includes(r.status) && r.sourceVerified === true && etag.test(r.etag ?? '') && t,
  sap_create_interface_component: (s, r, t) => ['METHOD_CREATED', 'METHOD_REDEFINED', 'TYPE_CREATED'].includes(r.status) && r.sourceVerified === true && etag.test(r.etag ?? '') && t,
  sap_move_method_visibility: (s, r, t) => r.status === 'VISIBILITY_CHANGED' && r.sourceVerified === true && etag.test(r.etag ?? '') && t,
  sap_write_class_part: (s, r, t, plan) => r.sourceVerified === true && etag.test(r.etag ?? '') && classPartMembership(plan, r),
  sap_create_function_group: (s, r, t) => r.status === 'CREATED' && upper(r.functionGroup?.functionGroup) === s.target.name && upper(r.packageName) === s.packageName && t,
  sap_create_function_module: (s, r, t) => r.status === 'CREATED_INACTIVE' && r.state === 'INACTIVE' && upper(r.functionName) === s.target.name && t,
  sap_delete_editor_buffer: (s, r) => r.status === 'DELETED' && r.deleted === true && r.exists === false,
  sap_patch_structure: (s, r, t) => r.status === 'UPDATED' && r.sourceVerified === true && etag.test(r.etag ?? '') && t,
  sap_move_object_package: (s, r, t) => r.status === 'PACKAGE_CHANGED' && r.type === s.target.type && upper(r.name) === s.target.name && upper(r.newPackage) === s.packageName && t,
  sap_install_bridge: (s, r) => r.status === 'INSTALLED' && ((r.created ?? []).length > 0 || r.groupCreated === true) && Array.isArray(r.bridge?.missing) && r.bridge.missing.length === 0,
  sap_delete_class_component: (s, r, t) => r.status === 'METHOD_DELETED' && upper(r.component) === s.component && r.sourceVerified === true && t,
  sap_delete_ddic: (s, r, t) => r.status === 'DELETED' && r.deleted === true && r.sourceVerified === true && r.type === s.target.type && upper(r.name) === s.target.name && t,
  sap_delete_object: (s, r) => r.status === 'OBJECT_DELETED' && r.deleted === true && r.sourceVerified === true && r.type === s.target.type && upper(r.name) === s.target.name
}
export function lifecycleVerifiedResult(name, plan, result) {
  if (!Object.hasOwn(lifecycleMutations, name)) return null
  const transportOk = plan.summary.transport ? result?.transportVerified === true : true
  if (['UNCHANGED', 'VISIBILITY_UNCHANGED'].includes(result?.status) && result.mutationPerformed === false) return plan.preview.changed === false
  if (result?.mutationPerformed !== true) return false
  return verified[name]?.(plan.summary, result, transportOk, plan) ?? false
}
