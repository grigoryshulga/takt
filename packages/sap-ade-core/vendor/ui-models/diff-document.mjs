export const diffSuffix = '.sap-review.diff'

/**
 * @typedef {object} DiffApproval
 * @property {'method' | 'source' | 'operation'} kind
 * @property {string} id
 * @property {string} systemLabel
 * @property {'dev' | 'qas' | 'prd' | 'neutral'} [environmentTone]
 * @property {string} [transport]
 * @property {string} [syntaxSummary]
 * @property {string} [destructiveWarning]
 * @property {boolean} [routeBlocked]
 * @property {boolean} canApprove
 */

/**
 * Actionable snapshots carry a worker-issued token and reviewDigest alongside
 * workspaceId and target. The optional path identifies the local source.
 *
 * @param {object & { approval?: DiffApproval }} metadata
 * @param {string} patch
 * @param {Array} sources
 */
export function writeDiffDocument(metadata, patch, sources = []) {
  // Keep the extra context bounded independently of the patch shown in Source.
  const hasContext = sources.length && new TextEncoder().encode(JSON.stringify(sources)).byteLength <= 8 * 1024 * 1024
  const header = JSON.stringify({ version: 1, ...metadata, ...(hasContext ? { sources } : {}) }, null, 2)
  return `${header}\n\n${patch}`
}

export function readDiffDocument(text) {
  const separator = /\r?\n\r?\n/.exec(text)
  if (!separator) throw new Error('Нет заголовка сравнения.')
  const metadata = JSON.parse(text.slice(0, separator.index))
  if (metadata?.version !== 1 || !Array.isArray(metadata.files) || !Array.isArray(metadata.warnings)) {
    throw new Error('Неизвестный формат снимка.')
  }
  if (metadata.initialStep !== undefined && (!Number.isInteger(metadata.initialStep) || metadata.initialStep < 0)) {
    throw new Error('Некорректный индекс шага сравнения.')
  }
  const { approval } = metadata
  if (approval != null && (
    !['method', 'source', 'operation'].includes(approval.kind) ||
    ![approval.id, approval.systemLabel].every((value) => typeof value === 'string' && value.trim()) ||
    typeof approval.canApprove !== 'boolean' || !reviewIdentity(metadata)
  )) {
    throw new Error('Неизвестный формат подтверждения SAP.')
  }
  return { ...metadata, patch: text.slice(separator.index + separator[0].length) }
}

export function reviewIdentity(snapshot) {
  const { workspaceId, token, reviewDigest, target } = snapshot ?? {}
  if (typeof workspaceId !== 'string' || !workspaceId || typeof token !== 'string' || !token ||
      typeof reviewDigest !== 'string' || !/^[a-f0-9]{64}$/.test(reviewDigest) ||
      typeof target?.name !== 'string' || typeof target?.type !== 'string') return undefined
  return { workspaceId, token, reviewDigest }
}

// Diff SAP shows the snapshot file list as authored. Dependency order is fixed
// when the review document is written, so the viewer must never re-sort it.
export function orderedDiffFiles(files, parsed) {
  const byPath = new Map(parsed.map((file) => [file.name, file]))
  return { byPath, ordered: files.filter((file) => byPath.has(file.path)) }
}
