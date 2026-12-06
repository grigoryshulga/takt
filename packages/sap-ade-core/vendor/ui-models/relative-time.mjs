const minute = 60
const hour = 60 * minute
const day = 24 * hour

/** Crisp Russian relative time for the panel; never falls back to English "ago". */
export function relativeTimeRu(at, now = Date.now()) {
  if (!Number.isFinite(at)) return ''
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 5) return 'сейчас'
  if (seconds < minute) return `${seconds} с`
  if (seconds < hour) return `${Math.floor(seconds / minute)} мин`
  if (seconds < day) return `${Math.floor(seconds / hour)} ч`
  if (seconds < 30 * day) return `${Math.floor(seconds / day)} дн`
  if (seconds < 365 * day) return `${Math.floor(seconds / (30 * day))} мес`
  return `${Math.floor(seconds / (365 * day))} г`
}
