import { allowedCustomerNamespaces } from '../abap/abap-names.mjs'
import { createHash } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { gatewayUrl } from './sap.mjs'

// One source of truth for SAP target identity, route digests, credential
// comparison, line normalization and journal keys. The publishers re-export
// these helpers so existing imports and persisted keys keep working unchanged.

export const ETAG_PATTERN = /^"[a-f0-9]{64}"$/i
export const TRANSPORT_PATTERN = /^[A-Z0-9]{1,20}$/
export const HEX64_PATTERN = /^[a-f0-9]{64}$/

export const isValidEtag = (value) => ETAG_PATTERN.test(value ?? '')
export const isValidTransport = (value) => TRANSPORT_PATTERN.test(value ?? '')

const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

// Canonical line view: CRLF and CR become LF, at most one trailing LF is
// dropped, and an empty source is an empty array.
export function normalizeLines(text) {
  const source = String(text ?? '').replace(/\r\n?/g, '\n')
  return source === '' ? [] : source.replace(/\n$/, '').split('\n')
}

export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (!record(value)) return JSON.stringify(value)
  return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`
}

export const hash = (value) => createHash('sha256').update(value).digest('hex')
export const digest = (value) => hash(canonical(value))

export function profileRoute({ id, system, client, baseUrl } = {}) {
  if (!/^[\w-]+$/.test(id ?? '') || !/^[\w-]+$/.test(system ?? '') || !/^\d{3}$/.test(client ?? '')) {
    throw new Error('A bound SAP profile is required.')
  }
  return { id, system, client, baseUrl: gatewayUrl(baseUrl) }
}

export function destinationDigest({ system, client, baseUrl } = {}) {
  if (!/^[\w-]+$/.test(system ?? '') || !/^\d{3}$/.test(client ?? '')) {
    throw new Error('A bound SAP destination is required.')
  }
  return digest({ system, client, baseUrl: gatewayUrl(baseUrl) })
}

export function publicationRoute(profile) {
  if (!profile?.system || !/^\d{3}$/.test(profile.client ?? '')) return false
  try {
    return Boolean(gatewayUrl(profile.baseUrl))
  } catch {
    return false
  }
}

export function publicationDestination(profile) {
  return { baseUrl: gatewayUrl(profile.baseUrl), system: profile.system, client: profile.client }
}

export function scopeFor(context) {
  const { workspace, profile, saved } = context
  if (typeof workspace?.id !== 'string' || !workspace.id || typeof workspace.path !== 'string' || !isAbsolute(workspace.path)) {
    throw new Error('A registered SAP worktree is required.')
  }
  const selected = profileRoute(profile ?? saved?.profile)
  const routeDigest = digest(selected)
  if (profile && saved?.profile && routeDigest !== digest(profileRoute(saved.profile))) {
    throw new Error('The selected SAP route differs from the worktree binding.')
  }
  return { workspaceId: workspace.id, workspaceDigest: digest([workspace.id, workspace.path]),
    profileId: selected.id, system: selected.system, client: selected.client, routeDigest,
    destinationDigest: destinationDigest(selected) }
}

export function destinationOfRecord(record) {
  return record?.destinationDigest ?? (record?.route ? destinationDigest(record.route) : null)
}

const normalizedBase = (profile) => {
  try {
    return gatewayUrl(profile?.baseUrl)
  } catch {
    return null
  }
}

const sameCredentials = (left, right) =>
  (left?.user ?? null) === (right?.user ?? null) && (left?.password ?? null) === (right?.password ?? null)

// Compare the execution context captured at preview time with the context at
// the write boundary: worktree, profile route, executable, credential files,
// allowed namespaces and resolved credentials.
export function sameExecutionContext(before, after) {
  if (!before || !after) return false
  const left = before.profile ?? {}
  const right = after.profile ?? {}
  return before.workspace?.path === after.workspace?.path && left.id === right.id &&
    left.system === right.system && left.client === right.client &&
    normalizedBase(left) === normalizedBase(right) && before.executable === after.executable &&
    (left.userFile ?? null) === (right.userFile ?? null) &&
    (left.passwordFile ?? null) === (right.passwordFile ?? null) &&
    allowedCustomerNamespaces(left).join(',') === allowedCustomerNamespaces(right).join(',') &&
    sameCredentials(left.credentials, right.credentials)
}

export function classKey(profile, name) {
  return `method-publish-${digest([gatewayUrl(profile.baseUrl), profile.system, profile.client, name])}`
}

export function sourceJournalKey(profile, object) {
  return `source-publish-${digest([gatewayUrl(profile.baseUrl), profile.system, profile.client, object])}`
}

export const operationJournalKey = (workspaceId) => `sap-operations-v1-${hash(workspaceId)}`

// Worktree binding key and local-host checks shared by every host adapter.
export const storageKey = (id) => `workspace-${hash(id)}`

export const sameRoute = (left, right) => ['system', 'client', 'baseUrl'].every((key) => left?.[key] === right?.[key])

export const isLocal = ({ hostId, path } = {}) =>
  (hostId === 'local' || hostId == null) && !/^[\\/]{2}wsl(?:\$|\.localhost)[\\/]/i.test(path ?? '')

export function safeError(error) {
  return error instanceof Error ? error.message : 'Операция SAP не выполнена.'
}
