/** Visible position of the active hunk, e.g. `2/7`; empty when there is nothing to navigate. */
export function hunkCounter(active, total) {
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(active) || active < 0) return ''
  return `${Math.min(Math.trunc(active) + 1, Math.trunc(total))}/${Math.trunc(total)}`
}
