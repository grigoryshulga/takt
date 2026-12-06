const prd = /(^|[-_\s])(prd|prod|production)([-_\s]|$)/i
const qas = /(^|[-_\s])(qas|qa|test|preprod|stg)([-_\s]|$)/i
const dev = /(^|[-_\s])(dev|sandbox|sbx)([-_\s]|$)/i

/** Environment tone shared by every panel header, approval card and the status bar. */
export function targetTone(system) {
  if (prd.test(system)) return 'danger'
  if (qas.test(system)) return 'warning'
  if (dev.test(system)) return 'success'
  return 'neutral'
}

/** `${system}/${client}`, prefixed with the profile label only when it adds information. */
export function formatTarget(profile) {
  const route = `${profile.system.trim()}/${profile.client.trim()}`
  const label = profile.label?.trim()
  return label && label.toLocaleLowerCase() !== profile.system.trim().toLocaleLowerCase() ? `${label} · ${route}` : route
}

/** Compact profile name for headers; the route stays available in Settings. */
export function targetLabel(profile) {
  const label = profile.label?.trim()
  return label || `${profile.system.trim()}/${profile.client.trim()}`
}

/** Full route for the profile, used as the accessible description of the badge. */
export function targetTitle(profile) {
  return `${targetLabel(profile)} · ${profile.system.trim()}/${profile.client.trim()}`
}
