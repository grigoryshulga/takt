// Pure SAP dependency planner. It classifies batch targets into the canonical
// dependency tiers, extracts static references from DDIC JSON and ABAP source,
// and produces a deterministic dependency order without any SAP or file I/O.

const maxBatchSteps = 25

const aliases = new Map([
  ['STRU', 'STRUCTURE'],
  ['PROG', 'REPORT'],
  ['INCL', 'INCLUDE'],
  ['INTF', 'INTERFACE'],
  ['CLAS', 'CLASS'],
  ['FUNC', 'FUNCTION'],
  ['FUNCTION_GROUP', 'FUGR']
])

const subTierRanks = new Map([
  ['0', 0], ['1', 1], ['2', 2], ['3a', 3], ['3b', 4], ['3c', 5], ['3d', 6],
  ['4', 7], ['5', 8], ['6', 9], ['6b', 10], ['7a', 11], ['7b', 12], ['7c', 13], ['8', 14]
])

const classPartOrder = new Map([
  ['MACROS', 0], ['LOCALS_DEF', 1], ['LOCALS_IMP', 2], ['TESTCLASSES', 3]
])

const tiers = new Map([
  ['DEVC', { tier: 0, subTier: '0', tierLabel: 'Пакет' }],
  ['DOMA', { tier: 1, subTier: '1', tierLabel: 'DDIC Домен' }],
  ['DTEL', { tier: 2, subTier: '2', tierLabel: 'DDIC Элемент данных' }],
  ['STRUCTURE', { tier: 3, subTier: '3a', tierLabel: 'DDIC Структура' }],
  ['TABL', { tier: 3, subTier: '3b', tierLabel: 'DDIC Таблица' }],
  ['VIEW', { tier: 3, subTier: '3c', tierLabel: 'DDIC Ракурс' }],
  ['TTYP', { tier: 3, subTier: '3c', tierLabel: 'DDIC Табличный тип' }],
  ['ENQU', { tier: 3, subTier: '3d', tierLabel: 'DDIC Блокировка' }],
  ['SHLP', { tier: 3, subTier: '3d', tierLabel: 'DDIC Средство поиска' }],
  ['FUGR', { tier: 4, subTier: '4', tierLabel: 'Группа функций' }],
  ['INTERFACE', { tier: 5, subTier: '5', tierLabel: 'Интерфейс' }],
  ['CLASS', { tier: 6, subTier: '6', tierLabel: 'Класс' }],
  ['INCLUDE', { tier: 7, subTier: '7a', tierLabel: 'Инклюд' }],
  ['REPORT', { tier: 7, subTier: '7b', tierLabel: 'Программа' }],
  ['FUNCTION', { tier: 7, subTier: '7c', tierLabel: 'Функциональный модуль' }],
  ['ACTIVATE', { tier: 8, subTier: '8', tierLabel: 'Активация' }]
])

// Field names that carry a cross-object reference inside DDIC tables and
// components. Values are matched case-insensitively against batch targets.
const ddicReferenceFields = new Set([
  'entitytab', 'domname', 'shlpname', 'rollname', 'precfield', 'checktable',
  'rowtype', 'tabname', 'selmtab', 'type', 'includename', 'componenttype'
])

const ddicRows = (args) => {
  const values = []
  const visit = (value, depth = 0) => {
    if (depth > 6 || value === null || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    for (const [key, item] of Object.entries(value)) {
      if (ddicReferenceFields.has(key.toLowerCase())) values.push(item)
      else visit(item, depth + 1)
    }
  }
  visit(args?.tables)
  visit(args?.components)
  return values
}

const abapTexts = (args) => {
  const texts = []
  const add = (value) => {
    if (typeof value === 'string') texts.push(value)
    else if (Array.isArray(value) && value.every((line) => typeof line === 'string')) texts.push(value.join('\n'))
  }
  add(args?.source)
  add(args?.lines)
  for (const key of ['parts', 'methods', 'sections']) {
    for (const item of Array.isArray(args?.[key]) ? args[key] : []) add(item?.lines)
  }
  for (const value of Object.values(args?.classParts ?? {})) add(value)
  return texts
}

// Remove ABAP comments and literals so a referenced name is never taken from
// documentation, a string, a template, or an inline comment. The scanner keeps
// the meaning of doubled quotes and escaped backticks/pipes.
export function stripAbapCommentsAndLiterals(text) {
  const source = String(text ?? '')
  let output = ''
  let quote = null
  let lineStart = true
  for (let index = 0; index < source.length; index++) {
    const char = source[index]
    if (quote !== null) {
      if (char === '\n') {
        quote = null
        lineStart = true
        output += char
        continue
      }
      if (char === quote) {
        if (source[index + 1] === quote) index++
        else quote = null
      } else if (quote === '|' && char === '\\' && source[index + 1] === '|') index++
      continue
    }
    if (char === '\n') {
      lineStart = true
      output += char
      continue
    }
    if (lineStart && char === '*') {
      while (index < source.length && source[index] !== '\n') index++
      if (index < source.length) {
        output += '\n'
        lineStart = true
      }
      continue
    }
    lineStart = false
    if (char === '\'' || char === '`' || char === '|') {
      quote = char
      continue
    }
    if (char === '"') {
      while (index < source.length && source[index] !== '\n') index++
      if (index < source.length) {
        output += '\n'
        lineStart = true
      }
      continue
    }
    output += char
  }
  return output
}

const tokenPattern = /(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+/gi

export function canonicalType(type) {
  const value = String(type ?? '').trim().toUpperCase()
  return aliases.get(value) ?? value
}

export function classifyStep(step) {
  const name = step?.name ?? step?.tool
  const summary = step?.summary ?? {}
  const activate = name === 'sap_activate'
  const target = stepTarget(step)
  if (!target) throw Object.assign(new Error('The batch step does not identify an SAP object.'), { sapCode: 'UNSUPPORTED_BATCH_STEP' })
  if (name === 'sap_write_class_part' && canonicalType(target.type) === 'CLASS') {
    const partTier = { tier: 6, subTier: '6b', tierLabel: 'Часть класса' }
    return { ...partTier, tierRank: partTier.tier, subTierRank: subTierRanks.get(partTier.subTier),
      type: 'CLASS', wireType: target.type, activate: false }
  }
  const type = activate ? 'ACTIVATE' : canonicalType(target.type)
  const tier = tiers.get(type)
  if (!tier) throw Object.assign(new Error(`The ${target.type} object type has no dependency tier.`), {
    sapCode: 'UNSUPPORTED_BATCH_STEP'
  })
  return { ...tier, tierRank: tier.tier, subTierRank: subTierRanks.get(tier.subTier), type, wireType: target.type,
    activate }
}

export function stepTarget(step) {
  const summary = step?.summary ?? {}
  if (typeof summary.target?.type === 'string' && typeof summary.target?.name === 'string') {
    return { type: summary.target.type.toUpperCase(), name: summary.target.name.toUpperCase() }
  }
  if ((step?.name ?? step?.tool) === 'sap_create_package') {
    const name = summary.packageName ?? step?.args?.packageName
    if (typeof name === 'string') return { type: 'DEVC', name: name.toUpperCase() }
  }
  return null
}

export function extractReferences(step) {
  const names = new Set()
  const add = (value) => {
    if (typeof value !== 'string') return
    const token = value.trim().toUpperCase()
    if (token && /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+$/.test(token)) names.add(token)
  }
  for (const value of ddicRows(step?.args ?? {})) add(value)
  for (const text of abapTexts(step?.args ?? {})) {
    for (const [token] of stripAbapCommentsAndLiterals(text).matchAll(tokenPattern)) add(token)
  }
  const parts = step?.classParts ?? step?.args?.classParts
  if (parts && typeof parts === 'object') {
    for (const lines of Object.values(parts)) {
      if (!Array.isArray(lines)) continue
      for (const [token] of stripAbapCommentsAndLiterals(lines.join('\n')).matchAll(tokenPattern)) add(token)
    }
  }
  const target = stepTarget(step)
  if (target) names.delete(target.name)
  return names
}

function priority(entry) {
  const part = typeof entry.step?.summary?.part === 'string' ? entry.step.summary.part.toUpperCase() : ''
  const partRank = part ? (classPartOrder.get(part) ?? 9) : -1
  return [entry.tier.tierRank, entry.tier.subTierRank, entry.tier.type, entry.target.name, partRank, part]
}

function compareEntries(left, right) {
  const a = priority(left)
  const b = priority(right)
  for (let index = 0; index < a.length; index++) {
    if (a[index] < b[index]) return -1
    if (a[index] > b[index]) return 1
  }
  return left.index - right.index
}

const targetKey = (target) => `${canonicalType(target.type)}:${target.name}`
const stepDuplicateKey = (entry) => {
  const key = targetKey(entry.target)
  const part = entry.step?.name === 'sap_write_class_part' && typeof entry.step?.summary?.part === 'string'
    ? entry.step.summary.part.toUpperCase() : ''
  return part ? `${key}:${part}` : key
}

export function referencedUpstreamTargets(step, priorSteps = []) {
  const references = extractReferences(step)
  const seen = new Set()
  const result = []
  for (const prior of priorSteps) {
    const target = stepTarget(prior)
    if (!target || !references.has(target.name)) continue
    const key = targetKey(target)
    if (seen.has(key)) continue
    seen.add(key)
    result.push(key)
  }
  return result
}

// Minimal strongly connected components of the remaining subgraph. Only these
// nodes actually lie on a directed cycle; downstream objects are never broken.
function cyclicComponents(remaining, outgoing) {
  let nextIndex = 0
  const index = new Map()
  const low = new Map()
  const stack = []
  const onStack = new Set()
  const components = []
  function connect(node) {
    index.set(node, nextIndex)
    low.set(node, nextIndex)
    nextIndex++
    stack.push(node)
    onStack.add(node)
    for (const downstream of outgoing.get(node)) {
      if (!remaining.has(downstream)) continue
      if (!index.has(downstream)) {
        connect(downstream)
        low.set(node, Math.min(low.get(node), low.get(downstream)))
      } else if (onStack.has(downstream)) {
        low.set(node, Math.min(low.get(node), index.get(downstream)))
      }
    }
    if (low.get(node) === index.get(node)) {
      const component = []
      let member
      do {
        member = stack.pop()
        onStack.delete(member)
        component.push(member)
      } while (member !== node)
      if (component.length > 1) components.push(component.sort(compareEntries))
    }
  }
  for (const node of [...remaining].sort(compareEntries)) if (!index.has(node)) connect(node)
  return components.sort((left, right) => compareEntries(left[0], right[0]))
}

export function orderBatch(steps) {
  if (!Array.isArray(steps) || !steps.length) {
    throw Object.assign(new Error('A batch requires at least one SAP object.'), { sapCode: 'EMPTY_BATCH' })
  }
  if (steps.length > maxBatchSteps) {
    throw Object.assign(new Error(`A batch may contain at most ${maxBatchSteps} SAP objects.`), { sapCode: 'BATCH_TOO_LARGE' })
  }
  const entries = steps.map((step, index) => {
    const target = stepTarget(step)
    if (!target) throw Object.assign(new Error('The batch step does not identify an SAP object.'), {
      sapCode: 'UNSUPPORTED_BATCH_STEP'
    })
    return { step, index, target, tier: classifyStep(step) }
  })
  const duplicates = new Map()
  for (const entry of entries) {
    const key = stepDuplicateKey(entry)
    duplicates.set(key, [...(duplicates.get(key) ?? []), entry])
  }
  for (const [key, group] of duplicates) {
    if (group.length === 1) continue
    const activates = group.filter((entry) => entry.tier.activate)
    if (activates.length && group.length > activates.length) {
      throw Object.assign(new Error(`Activate ${key} in a separate operation after its verified draft.`), {
        sapCode: 'FUNCTION_ACTIVATION_PAIR', target: key
      })
    }
    if (group.length > 1) {
      throw Object.assign(new Error(`The batch contains the same SAP object more than once: ${key}.`), {
        sapCode: 'DUPLICATE_BATCH_TARGET', target: key
      })
    }
  }
  const groups = new Map()
  for (const entry of entries) groups.set(entry.tier.tier, [...(groups.get(entry.tier.tier) ?? []), entry])
  const cycleWarnings = []
  const ordered = []
  for (const tier of [...groups.keys()].sort((a, b) => a - b)) {
    ordered.push(...orderTier(groups.get(tier), cycleWarnings))
  }
  return { steps: ordered.map((entry) => entry.step), cycleWarnings, entries: ordered }
}

function orderTier(group, cycleWarnings) {
  const byName = new Map()
  const mainClassByName = new Map()
  for (const entry of group) {
    if (entry.step?.name === 'sap_write_class_part') continue
    byName.set(entry.target.name, [...(byName.get(entry.target.name) ?? []), entry])
    if (entry.tier.type === 'CLASS' && entry.step?.name === 'sap_write_source') {
      mainClassByName.set(entry.target.name, entry)
    }
  }
  const incoming = new Map(group.map((entry) => [entry, new Set()]))
  const outgoing = new Map(group.map((entry) => [entry, new Set()]))
  for (const entry of group) {
    if (entry.step?.name === 'sap_write_class_part') {
      const main = mainClassByName.get(entry.target.name)
      if (main && main !== entry) {
        incoming.get(entry).add(main)
        outgoing.get(main).add(entry)
      }
    }
    for (const reference of extractReferences(entry.step)) {
      const candidates = byName.get(reference)
      // A name shared by two object types inside one tier is ambiguous; skip
      // the edge instead of guessing which object the source meant.
      if (candidates?.length !== 1 || candidates[0] === entry) continue
      const [upstream] = candidates
      incoming.get(entry).add(upstream)
      outgoing.get(upstream).add(entry)
    }
  }
  const remaining = new Set(group)
  const sorted = []
  while (remaining.size) {
    const ready = [...remaining].filter((entry) => [...incoming.get(entry)].every((upstream) => !remaining.has(upstream)))
      .sort(compareEntries)
    if (!ready.length) {
      const components = cyclicComponents(remaining, outgoing)
      const sourceComponents = components.filter((component) => {
        const members = new Set(component)
        return component.every((entry) =>
          [...incoming.get(entry)].every((upstream) => !remaining.has(upstream) || members.has(upstream)))
      })
      const [component] = sourceComponents.length ? sourceComponents : components
      const chosen = component?.[0] ?? [...remaining].sort(compareEntries)[0]
      if (component) cycleWarnings.push(component.map((entry) => targetKey(entry.target)).sort())
      remaining.delete(chosen)
      sorted.push(chosen)
      for (const downstream of outgoing.get(chosen)) incoming.get(downstream).delete(chosen)
      continue
    }
    const [entry] = ready
    remaining.delete(entry)
    sorted.push(entry)
    for (const downstream of outgoing.get(entry)) incoming.get(downstream).delete(entry)
  }
  return sorted
}

export const maxSteps = maxBatchSteps
export const tierFor = (type) => tiers.get(canonicalType(type)) ?? null
