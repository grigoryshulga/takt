export const selectLimit = 500
// Orca requires a nonempty option value. A colon cannot occur in a Git ref.
export const orcaDefault = ':default'

export function defaultLocalBranch({ branches, currentBranch }) {
  if (branches.length === 1) return branches[0]
  return currentBranch && branches.includes(currentBranch) ? currentBranch : ''
}

export function visibleOptions(options, query, selected, reserved = 0) {
  const term = query.trim().toLowerCase()
  const limit = selectLimit - reserved
  const visible = options.filter(({ label }) => label.toLowerCase().includes(term)).slice(0, limit)
  const chosen = options.find(({ value }) => value === selected)
  if (chosen && !visible.includes(chosen)) {
    if (visible.length === limit) visible.pop()
    visible.push(chosen)
  }
  return visible
}
