export const ctsNumber = (value) => typeof value === 'string' && /^[A-Z0-9]{1,20}$/.test(value)

export function ctsRows(occupancy) {
  const rows = occupancy?.entries
  if (occupancy?.supported !== true || !Array.isArray(rows) || rows.some((row) =>
    !row || !['trkorr', 'owner', 'modifiable', 'part', 'task'].every((key) => Object.hasOwn(row, key)) ||
    !ctsNumber(row.trkorr) || typeof row.owner !== 'string' || typeof row.modifiable !== 'boolean' ||
    row.part !== null && typeof row.part !== 'string' || row.task !== null && !ctsNumber(row.task))) {
    throw Object.assign(new Error('SAP did not return complete CTS membership.'), { sapCode: 'INVALID_RESPONSE' })
  }
  return rows
}

export const sectionKeys = { public: 'CPUB', protected: 'CPRO', private: 'CPRI' }
export const classPartKeys = { locals_def: 'CINC CCDEF', locals_imp: 'CINC CCIMP', macros: 'CINC CCMAC', testclasses: 'CINC CCAU' }

export const exactMethodPart = (part, method) => part === `METH ${method}`

export function exactMethodTask(entries, { user, tasks }) {
  const [entry] = entries
  return entries.length === 1 && entry.owner === user && tasks.includes(entry.task) ? entry.task : null
}

export function coversCtsPart(part, target) {
  if (part === null) return true
  if (typeof part !== 'string' || !target) return false
  const key = part.trim().toUpperCase().replace(/\s+/g, ' ')
  if (target.method) return key === `METH ${target.method.toUpperCase()}`
  if (target.section) return key === sectionKeys[target.section.toLowerCase()]
  if (target.part) return key === classPartKeys[target.part.toLowerCase()]
  if (target.type === 'REPORT' || target.type === 'INCLUDE') return key === 'REPS'
  return target.type === 'FUNCTION' && (key === 'FUNC' || key.startsWith('FUGR '))
}

export function validCtsHeader(row) {
  return ctsNumber(row?.trkorr) && typeof row.status === 'string' && /^[A-Z]$/.test(row.status) &&
    (row.strkorr === null || row.strkorr === '' || ctsNumber(row.strkorr))
}

export function validCtsInventory(result) {
  return validCtsHeader(result?.header) && !result.truncated && !result.objectsTruncated && Array.isArray(result.objects) &&
    result.objects.every((object) => typeof object?.type === 'string' && typeof object.name === 'string')
}

export async function historicalPublicationCts(call, target, attempt) {
  const { locks, occupancy } = await call('sap_object_status', { type: target.type, name: target.name }) ?? {}
  if (locks?.name !== target.name || locks.type !== target.type || typeof locks.locked !== 'boolean' ||
      occupancy?.name !== target.name || occupancy.type !== target.type || !occupancy.packageName) {
    throw Object.assign(new Error('SAP did not identify the requested object in CTS.'), { sapCode: 'INVALID_RESPONSE' })
  }
  const rows = ctsRows(occupancy)
  async function readHeader(transport, parent) {
    const result = await call('sap_get_transport', { transport })
    if (!validCtsInventory(result) || result.header.trkorr !== transport || (result.header.strkorr || null) !== parent) {
      throw Object.assign(new Error('SAP did not confirm the requested transport and parent.'), { sapCode: 'INVALID_RESPONSE' })
    }
    return result.header
  }
  const parent = await readHeader(attempt.transport, null)
  const registrations = rows.filter((row) => row.trkorr === parent.trkorr &&
    (target.method ? row.part === null || exactMethodPart(row.part, target.method) : coversCtsPart(row.part, target)))
  const entries = target.method ? registrations.filter((row) => exactMethodPart(row.part, target.method)) : registrations
  const tasks = new Map()
  for (const { task } of registrations) {
    if (task && !tasks.has(task)) tasks.set(task, (await readHeader(task, parent.trkorr)).status)
  }
  const owned = new Set(entries.filter((row) => row.task && row.owner.toUpperCase() === attempt.user.toUpperCase()).map((row) => row.task))
  const task = target.method ? exactMethodTask(entries, { user: attempt.user, tasks: [...tasks.keys()] }) : owned.size === 1 ? [...owned][0] : null
  const display = ({ task, part, modifiable }) => ({ task, part, modifiable, status: tasks.get(task) ?? null })
  return { transport: parent.trkorr, status: parent.status, task, packageName: occupancy.packageName,
    entries: entries.map(display), ...(target.method ? { classRegistrations: registrations.filter(({ part }) => part === null).map(display) } : {}) }
}
