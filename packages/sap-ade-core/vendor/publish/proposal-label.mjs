// Agent-authored proposal text (`title`, `description`) and typed diff statistics
// shown on approval cards. Text is guarded against SAP credentials before it can
// reach a plan, a diff snapshot or a log.

import { operationHunks } from '../git/diff.mjs'

export const titleMax = 80
export const descriptionMax = 300
const objectTextMax = 60
const statuses = new Set(['added', 'modified', 'deleted'])

function cleanText(value, field, max, guard) {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new Error(`The proposal ${field} must be text.`)
  const text = value.replace(/[\p{Cc}\s]+/gu, ' ').trim()
  if (!text) return undefined
  if (text.length > max) throw new Error(`The proposal ${field} may contain at most ${max} characters.`)
  if (typeof guard === 'function' && (guard(value) || guard(text))) {
    throw new Error(`Remove SAP credentials from the proposal ${field}.`)
  }
  return text
}

/** Validates, trims and credential-guards `{ title, description }` from an agent request. */
export function proposalLabel(input, guard) {
  const title = cleanText(input?.title, 'title', titleMax, guard)
  const description = cleanText(input?.description, 'description', descriptionMax, guard)
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) }
}

/** Reads back a stored label; anything unexpected is dropped. */
export function storedLabel(value) {
  const result = {}
  for (const [key, max] of [['title', titleMax], ['description', descriptionMax]]) {
    if (typeof value?.[key] === 'string' && value[key].trim() && value[key].length <= max) result[key] = value[key]
  }
  return result
}

/** Descriptions up to 60 characters double as the SAP short text of a new object. */
export const objectText = (description) =>
  typeof description === 'string' && description.trim() && description.trim().length <= objectTextMax
    ? description.trim() : undefined

/** Lightweight `{ added, deleted, status }` from a preflight preview's diff. */
export function diffStatsFor(name, preview) {
  const patches = Array.isArray(preview?.blocks) ? preview.blocks.map((block) => block?.diff) : [preview?.diff]
  let added = 0
  let deleted = 0
  for (const patch of patches) {
    for (const line of operationHunks(patch) ?? []) {
      if (line.startsWith('+')) added++
      else if (line.startsWith('-')) deleted++
    }
  }
  const status = String(name).startsWith('sap_delete_') ? 'deleted'
    : String(name).startsWith('sap_create_') || preview?.creation === true || preview?.expectedEtag === 'new' ? 'added' : 'modified'
  return { added, deleted, status }
}

/** A stored `diffStats` value when it is well formed. */
export function cleanDiffStats(value) {
  const { added, deleted, status } = value ?? {}
  return Number.isSafeInteger(added) && added >= 0 && Number.isSafeInteger(deleted) && deleted >= 0 && statuses.has(status)
    ? { added, deleted, status } : undefined
}

export function sumDiffStats(items) {
  const valid = items.map(cleanDiffStats).filter(Boolean)
  return valid.length
    ? { added: valid.reduce((sum, item) => sum + item.added, 0), deleted: valid.reduce((sum, item) => sum + item.deleted, 0),
      fileCount: items.length }
    : undefined
}
