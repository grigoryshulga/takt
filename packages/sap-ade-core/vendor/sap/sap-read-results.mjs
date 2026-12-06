// Bound complete JSON read envelopes so one SAP response cannot exceed the
// MCP/RPC contract. The Go adapter already enforces its own response limits;
// this shrinks arrays and then long strings, and finally returns a small safe
// error if a payload cannot be represented within the budget.
const defaultMaxBytes = 512 * 1024
const size = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')

function collectArrays(value, result = [], seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return result
  seen.add(value)
  if (Array.isArray(value)) {
    if (value.length) result.push(value)
    for (const item of value) collectArrays(item, result, seen)
    return result
  }
  for (const item of Object.values(value)) collectArrays(item, result, seen)
  return result
}

function collectStrings(value, result = [], seen = new Set()) {
  if (typeof value === 'string') {
    if (value.length) result.push(value)
    return result
  }
  if (!value || typeof value !== 'object' || seen.has(value)) return result
  seen.add(value)
  for (const item of Array.isArray(value) ? value : Object.values(value)) collectStrings(item, result, seen)
  return result
}

function replaceStrings(value, replace, seen = new Set()) {
  if (typeof value === 'string') return replace(value)
  if (!value || typeof value !== 'object' || seen.has(value)) return value
  seen.add(value)
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index++) value[index] = replaceStrings(value[index], replace, seen)
    return value
  }
  for (const key of Object.keys(value)) value[key] = replaceStrings(value[key], replace, seen)
  return value
}

function tooLarge() {
  return { truncated: true, error: 'RESULT_TOO_LARGE', message: 'The SAP result exceeds the read response size limit.' }
}

export function boundedReadResult(value, _arrays = [], maxBytes = defaultMaxBytes) {
  if (value === null || typeof value !== 'object' || size(value) <= maxBytes) return value
  const result = structuredClone(value)
  let truncated = false
  const arrays = collectArrays(result)
  for (let round = 0; round < 128 && size(result) > maxBytes; round++) {
    let changed = false
    for (const items of arrays) {
      if (!items.length) continue
      items.length = Math.max(0, Math.ceil(items.length / 2))
      truncated = true
      changed = true
      if (size(result) <= maxBytes) break
    }
    if (!changed) break
  }
  if (size(result) > maxBytes) {
    const strings = collectStrings(result).sort((a, b) => Buffer.byteLength(b) - Buffer.byteLength(a))
    for (const text of strings) {
      if (size(result) <= maxBytes) break
      let bytes = Buffer.byteLength(text)
      let keep = text.length
      while (bytes > 4096 && keep > 0) {
        keep = Math.floor(keep / 2)
        bytes = Buffer.byteLength(text.slice(0, keep))
      }
      const replacement = bytes > 4096 ? '[truncated]' : `${text.slice(0, keep)}\n[truncated]`
      replaceStrings(result, (item) => item === text ? replacement : item)
      truncated = true
    }
  }
  if (truncated) result.truncated = true
  if (size(result) > maxBytes) {
    for (const text of collectStrings(result).sort((a, b) => Buffer.byteLength(b) - Buffer.byteLength(a))) {
      if (size(result) <= maxBytes) break
      replaceStrings(result, (item) => item === text ? '' : item)
    }
  }
  if (size(result) > maxBytes) return tooLarge()
  return result
}
