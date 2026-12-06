const exposureOrder = { PUBLIC: 0, PROTECTED: 1, PRIVATE: 2 }

export function unitVerdict(result) {
  const failures = Number.isSafeInteger(result?.failureCount) ? result.failureCount : 0
  if (result?.testsFound === false) return { tone: 'quiet', text: 'Тесты не найдены' }
  if (result?.passed === true && failures === 0) return { tone: 'pass', text: 'ABAP Unit пройден' }
  if (result?.passed === false || failures > 0) {
    return { tone: 'fail', text: failures > 0 ? `Ошибки ABAP Unit · ${failures}` : 'Ошибки ABAP Unit' }
  }
  if (result?.testsFound && result?.passed === null) return { tone: 'warn', text: 'Результат не определён' }
  return { tone: 'quiet', text: 'Результат не определён' }
}

export function normalizedMember(name) {
  return String(name ?? '').toUpperCase().replace(/^.*~/, '')
}

export function memberMatches(candidate, member) {
  const left = normalizedMember(candidate)
  const right = normalizedMember(member)
  return Boolean(left && right) && (left === right || left.endsWith(`~${right}`) || right.endsWith(`~${left}`))
}

export function memberParameters(overview, member) {
  const parameters = Array.isArray(overview?.parameters) ? overview.parameters : []
  const requested = String(member ?? '').toUpperCase()
  const exact = parameters.filter((parameter) => String(parameter?.method ?? '').toUpperCase() === requested)
  if (exact.length) return exact.map((parameter) => ({
    name: String(parameter.name ?? ''), description: String(parameter.description ?? '')
  }))
  const requestedOwner = normalizedMember(requested)
  // A qualified request may only fall back to an unqualified parameter owner.
  // Falling back to another interface would attribute its parameters to this one.
  const candidates = requested.includes('~')
    ? parameters.filter((parameter) => String(parameter?.method ?? '').toUpperCase() === requestedOwner)
    : parameters.filter((parameter) => memberMatches(parameter?.method, member))
  const owners = new Set(candidates.map((parameter) => String(parameter?.method ?? '').toUpperCase()).filter(Boolean))
  if (owners.size !== 1) return []
  return candidates.map((parameter) => ({
    name: String(parameter.name ?? ''), description: String(parameter.description ?? '')
  }))
}

export function members(overview) {
  const list = [
    ...(overview?.methods ?? []).map((member) => ({ ...member, kind: 'METHOD' })),
    ...(overview?.attributes ?? []).map((member) => ({ ...member, kind: 'ATTRIBUTE' })),
    ...(overview?.events ?? []).map((member) => ({ ...member, kind: 'EVENT' })),
    ...(overview?.types ?? []).map((member) => ({ ...member, kind: 'TYPE' })),
    ...(overview?.aliases ?? []).map((member) => ({ ...member, kind: 'ALIAS' }))
  ]
  return list.sort((left, right) =>
    (exposureOrder[left.exposure] ?? 9) - (exposureOrder[right.exposure] ?? 9) ||
    String(left.name).localeCompare(String(right.name), 'en'))
}

export function filterMembers(memberList, { query = '', exposure = 'all', kind = 'all' } = {}) {
  const needle = String(query).trim().toLocaleLowerCase()
  return memberList.filter((member) => {
    if (exposure !== 'all' && String(member.exposure ?? '').toUpperCase() !== exposure) return false
    if (kind !== 'all' && String(member.kind ?? '').toUpperCase() !== kind) return false
    if (!needle) return true
    return `${member.name} ${member.description} ${member.declaration} ${member.interfaceName ?? ''}`
      .toLocaleLowerCase().includes(needle)
  })
}

export function canOpenMethodSource(objectType, member) {
  return member?.kind === 'METHOD' && ['CLASS', 'CLAS'].includes(String(objectType ?? '').toUpperCase())
}

export function memberTitle(member) {  const exposure = String(member?.exposure ?? '').toLowerCase()
  const labels = { public: 'Публичный', protected: 'Защищённый', private: 'Приватный' }
  return labels[exposure] ?? String(member?.exposure ?? '')
}

export function memberDeclaration(overview, member) {
  const declaration = String(member?.declaration ?? '').trim()
  if (declaration) return declaration
  const name = String(member?.name ?? '')
  if (member?.kind === 'ATTRIBUTE') return `DATA ${name.toLowerCase()} TYPE ${String(member.type ?? 'abap_bool').toLowerCase()}.`
  if (member?.kind === 'EVENT') return `EVENTS ${name.toLowerCase()}.`
  return `METHODS ${name.toLowerCase()}.`
}

export function snippetLines(snippet, highlight) {
  const start = Number.isSafeInteger(snippet?.snippetStartLine) ? snippet.snippetStartLine : 1
  const text = String(snippet?.snippet ?? '').replace(/\r\n?/g, '\n')
  const target = Number.isSafeInteger(highlight) ? highlight : snippet?.lineNumber
  return text.split('\n').map((line, index) => ({
    number: start + index, text: line, highlight: start + index === target
  }))
}

export function whereUsedGroups(result) {
  const hits = Array.isArray(result?.hits) ? result.hits : []
  return hits.map((hit) => ({
    key: [hit.objectType, hit.objectName, hit.include ?? ''].join(':'),
    objectType: String(hit.objectType ?? ''),
    objectName: String(hit.objectName ?? ''),
    include: String(hit.include ?? ''),
    evidenceStatus: hit.evidenceStatus ?? null,
    sourceReadError: hit.sourceReadError ?? hit.readError ?? null,
    sourceLineCount: Number.isSafeInteger(hit.sourceLineCount) ? hit.sourceLineCount : null,
    snippets: Array.isArray(hit.snippets) ? hit.snippets : []
  }))
}

export function whereUsedEntries(result) {
  return whereUsedGroups(result).flatMap((group) => {
    if (!group.snippets.length) return [{ ...group, snippet: null, line: null }]
    return group.snippets.map((snippet) => ({
      ...group, snippet, line: Number.isSafeInteger(snippet?.lineNumber) ? snippet.lineNumber : null
    }))
  })
}

export function assertionPair(text) {
  const value = String(text ?? '')
  const english = /Expected\s*[:=]\s*([^\n;]+?)\s*[,;]\s*(?:Actual|Received)\s*[:=]\s*([^\n;]+)/i.exec(value)
  const localized = /Ожидалось\s*[:=]?\s*([^;]+?)\s*[,;]\s*Получено\s*[:=]?\s*([^;]+)/i.exec(value)
  const match = english ?? localized
  if (!match) return null
  const expected = match[1].trim()
  const received = match[2].trim()
  return expected || received ? { expected, received } : null
}

export function fmStats(diagnostics) {
  const active = diagnostics?.active
  const lock = diagnostics?.lock
  const buffer = diagnostics?.buffer
  const version = active?.inactive === true
    ? { label: 'Версия в SAP', value: 'Черновик (INACTIVE)', tone: 'warn' }
    : { label: 'Версия в SAP', value: active ? 'Активная' : 'Нет данных', tone: active ? 'ok' : '' }
  const locking = lock?.unavailable === true
    ? { label: 'Блокировка SM12', value: 'Нет данных', tone: '' }
    : lock?.locks?.locked === true || lock?.locked === true
      ? { label: 'Блокировка SM12', value: lock?.locks?.owner ? `Занят: ${lock.locks.owner}` : 'Занят', tone: 'warn' }
      : { label: 'Блокировка SM12', value: 'Свободен', tone: 'ok' }
  const savedAt = typeof buffer?.savedAt === 'string' ? buffer.savedAt : ''
  const time = savedAt ? new Date(savedAt) : null
  const bufferState = buffer?.status === 'unavailable'
    ? { label: 'Буфер SE37', value: 'Недоступен', tone: '' }
    : buffer?.exists === true && buffer?.deleted !== true
      ? { label: 'Буфер SE37', value: `Найден${time && Number.isFinite(time.getTime()) ? ` (${time.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })})` : ''}`, tone: 'warn' }
      : { label: 'Буфер SE37', value: 'Пуст', tone: '' }
  return [version, locking, bufferState]
}

export function canRevert(diagnostics) {
  return diagnostics?.active?.inactive === true && diagnostics?.lock?.locks?.locked !== true &&
    typeof diagnostics?.inactive?.etag === 'string' && diagnostics.inactive.unavailable !== true
}

export function canDeleteBuffer(diagnostics) {
  const buffer = diagnostics?.buffer
  const lock = diagnostics?.lock
  return buffer?.status !== 'unavailable' && buffer?.exists === true && buffer?.deleted !== true &&
    typeof buffer?.etag === 'string' && /^"[a-f0-9]{64}"$/i.test(buffer.etag) &&
    lock?.unavailable !== true && lock?.locks?.locked !== true
}
