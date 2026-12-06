export const repositoryTypeChips = [
  { value: 'all', label: 'Все' },
  { value: 'CLAS', label: 'Классы' },
  { value: 'DEVC', label: 'Пакеты' },
  { value: 'PROG', label: 'Программы' },
  { value: 'FUNC', label: 'ФМ' },
  { value: 'DDIC', label: 'DDIC' }
]

const prefixes = new Map([
  ['cl', { type: 'CLAS' }],
  ['pk', { type: 'DEVC' }],
  ['pr', { type: 'PROG' }],
  ['fm', { type: 'FUNC' }],
  ['dd', { typeGroup: 'DDIC' }],
  ['if', { type: 'INTF' }],
  ['in', { type: 'INCL' }],
  ['fg', { type: 'FUGR' }],
  ['tb', { type: 'TABL' }],
  ['dt', { type: 'DTEL' }],
  ['dm', { type: 'DOMA' }],
  ['ms', { type: 'MSAG' }]
])

export function parseRepositoryQuery(raw) {
  const text = String(raw ?? '').trim()
  const match = /^([a-z]{2}):\s*(.*)$/i.exec(text)
  if (!match) return { query: text, type: 'all' }
  const prefix = match[1].toLowerCase()
  const target = prefixes.get(prefix)
  if (!target) return { query: text, type: 'all' }
  return {
    query: match[2].trim(),
    type: target.type ?? 'all',
    ...(target.typeGroup ? { typeGroup: target.typeGroup } : {}),
    prefix
  }
}

export function chipQuery(value, query) {
  const text = String(query ?? '').trim()
  if (value === 'DDIC') return { query: text, type: 'all', typeGroup: 'DDIC' }
  return { query: text, type: value || 'all' }
}

export function groupSourceMatches(matches) {
  const groups = new Map()
  for (const match of matches ?? []) {
    const objectType = String(match?.objectType ?? '').toUpperCase()
    const objectName = String(match?.objectName ?? '').toUpperCase()
    if (!objectType || !objectName) continue
    const key = `${objectType}:${objectName}`
    if (!groups.has(key)) groups.set(key, { key, objectType, objectName, matches: [], lines: [] })
    const group = groups.get(key)
    group.matches.push(match)
    const line = match.lineNumber ?? (Number.isSafeInteger(match.line) ? match.line + 1 : undefined)
    if (line !== undefined && !group.lines.includes(line)) group.lines.push(line)
  }
  return [...groups.values()]
}
