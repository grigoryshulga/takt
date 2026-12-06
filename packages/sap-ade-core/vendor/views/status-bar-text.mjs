const prd = /(^|[-_\s])(prd|prod|production)([-_\s]|$)/i
const qas = /(^|[-_\s])(qas|qa|test|preprod|stg)([-_\s]|$)/i
const dev = /(^|[-_\s])(dev|sandbox|sbx)([-_\s]|$)/i

/** Russian 3-form pluralization: 1 ждёт, 2 ждут, 5 ждут. */
export function russianPlural(count, one, few, many) {
  const value = Math.abs(Math.trunc(Number(count))) % 100
  const last = value % 10
  if (value >= 11 && value <= 14) return many
  if (last === 1) return one
  if (last >= 2 && last <= 4) return few
  return many
}

/** Environment tone shared by the panel headers, approval cards and the status bar. */
export function targetTone(system) {
  if (prd.test(system)) return 'danger'
  if (qas.test(system)) return 'warning'
  if (dev.test(system)) return 'success'
  return 'neutral'
}

/** Diff SAP environment tone for the approval bar. */
export function environmentTone(tone) {
  return tone === 'success' ? 'dev' : tone === 'warning' ? 'qas' : tone === 'danger' ? 'prd' : 'neutral'
}

/** `${system}/${client}`, prefixed with the profile label only when it adds information. */
export function formatTarget(profile) {
  const route = `${String(profile.system).trim()}/${String(profile.client).trim()}`
  const label = profile.label?.trim()
  return label && label.toLocaleLowerCase() !== String(profile.system).trim().toLocaleLowerCase() ? `${label} · ${route}` : route
}

export function approvalCountText(count) {
  return `SAP: ${count} ${russianPlural(count, 'ждёт', 'ждут', 'ждут')}`
}
