import { createHash, randomUUID } from 'node:crypto'
import { sourceTarget } from '../git/diff.mjs'
import { createPackageCache } from './package-cache.mjs'
import { readSap } from '../sap/sap.mjs'

function transportCacheScope(workspaceId, { profile }) {
  return JSON.stringify([workspaceId, profile.id, profile.system, profile.client, profile.baseUrl])
}

const maxWorkspaces = 8

function storedTransportCache(storage, kind) {
  const keyFor = (scope, number) => `sap-cache-v1-${kind}-${createHash('sha256').update(scope).digest('hex')}-${number}`
  return createPackageCache({ maxWorkspaces, persistence: {
    async read(scope, number) {
      const record = await storage.get(keyFor(scope, number))
      return Array.isArray(record?.data?.objects) ? record : null
    },
    write(scope, number, value) {
      const key = keyFor(scope, number)
      return value === null ? storage.delete(key) : storage.set(key, value)
    }
  } })
}

const transportPageSize = 60
// Each expanded level can show a page of child packages alongside a page of objects.
const packagePageSize = 15

function pageStart(offset, total, size = transportPageSize) {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % size !== 0) throw new Error('Некорректная страница транспорта.')
  return Math.min(offset, Math.max(0, Math.floor((total - 1) / size) * size))
}

function packageOf(object) {
  return packageKey(object.packageName) ?? packageKey(object.devclass)
}

function packageKey(name) {
  const value = typeof name === 'string' ? name.trim().toUpperCase() : ''
  return value.length <= 30 && /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$/.test(value) ? value : null
}

function packageTree(groups, relations) {
  const parents = new Map()
  for (const [name, value] of Object.entries(relations ?? {})) {
    const child = packageKey(name)
    const parent = packageKey(value)
    if (child && parent) parents.set(child, parent)
  }
  const children = new Map()
  const placed = new Set()
  let cyclic = false
  for (const pkg of groups.keys()) {
    const path = new Set()
    let name = pkg
    while (!placed.has(name)) {
      path.add(name)
      let parent = parents.get(name)
      if (path.has(parent)) {
        cyclic = true
        parent = undefined
      }
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(name)
      placed.add(name)
      if (parent === undefined) break
      name = parent
    }
  }
  for (const names of children.values()) names.sort((a, b) => a === null ? 1 : b === null ? -1 : a.localeCompare(b))
  return { children, placed, cyclic }
}

function packageInventoryFor(objects, parents, incomplete, hierarchyIncomplete) {
  const groups = new Map()
  for (const { packageName, ...object } of objects) {
    if (!groups.has(packageName)) groups.set(packageName, [])
    groups.get(packageName).push(object)
  }
  const { children, placed, cyclic } = packageTree(groups, parents)
  return { total: objects.length, groups, children, placed, incomplete, hierarchyIncomplete: cyclic || hierarchyIncomplete }
}

function packagePage({ total, groups, children, placed, incomplete, hierarchyIncomplete }, { packageName, groupOffset = 0, offset = 0 }) {
  const packages = children.get(packageName) ?? []
  const start = pageStart(groupOffset, packages.length, packagePageSize)
  const objects = groups.get(packageName) ?? []
  const objectStart = pageStart(offset, objects.length, packagePageSize)
  return {
    total, incomplete, hierarchyIncomplete, pageSize: packagePageSize, groupOffset: start, groupTotal: packages.length,
    groups: packages.slice(start, start + packagePageSize).map((name) => ({ name, total: groups.get(name)?.length ?? 0 })),
    contents: placed.has(packageName)
      ? { name: packageName, offset: objectStart, total: objects.length, objects: objects.slice(objectStart, objectStart + packagePageSize) }
      : null
  }
}

function repositoryObjects(saved) {
  return Object.entries(saved.baselines ?? {}).flatMap(([key, baseline]) => {
    if (baseline?.repository !== true) return []
    const [type, name] = key.split(':')
    const target = sourceTarget({ type, name })
    return target ? [{ ...target, comparable: true, packageName: packageKey(baseline.packageName) }] : []
  })
}

function combineTransportPackages(snapshots, imported) {
  const entries = new Map()
  const parents = new Map()
  let incomplete = false
  let hierarchyIncomplete = false
  for (const [number, snapshot] of snapshots) {
    if (!snapshot) continue
    incomplete ||= snapshot.incomplete
    hierarchyIncomplete ||= snapshot.hierarchyIncomplete
    for (const [name, parent] of Object.entries(snapshot.parents ?? {})) {
      if (parents.has(name) && parents.get(name) !== parent) {
        parents.set(name, null)
        hierarchyIncomplete = true
      } else parents.set(name, parent)
    }
    for (const { packageName, ...object } of snapshot.objects) {
      const key = JSON.stringify([object.type.toUpperCase(), object.name.toUpperCase()])
      if (!entries.has(key)) entries.set(key, { object, packages: new Set(), transports: [] })
      const entry = entries.get(key)
      if (packageName) entry.packages.add(packageName)
      if (entry.transports.at(-1) !== number) entry.transports.push(number)
    }
  }
  for (const { packageName, ...object } of imported) {
    const key = JSON.stringify([object.type, object.name])
    if (!entries.has(key)) entries.set(key, { object, packages: new Set(), transports: [] })
    const entry = entries.get(key)
    if (!entry.packages.size && packageName) entry.packages.add(packageName)
  }
  const objects = [...entries.values()].map(({ object, packages, transports }) => {
    if (packages.size > 1) incomplete = true
    return { ...object, packageName: packages.size === 1 ? packages.values().next().value : null, transports }
  }).sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
  return packageInventoryFor(objects, Object.fromEntries(parents), incomplete, hierarchyIncomplete)
}

async function readTransport({ executable, profile, timeoutMs }, number, signal, withPackages = false) {
  const args = { transport: number, ...(withPackages ? { withPackages: true } : {}) }
  const reply = await readSap(executable, profile, 'sap_get_transport', args, signal, timeoutMs)
  if (reply?.header?.trkorr !== number || !Array.isArray(reply.objects)) throw new Error('Адаптер SAP вернул транспорт в неизвестном формате.')
  return reply
}

function transportObjects(reply, withPackages = false) {
  const objects = new Map()
  const packages = new Map()
  for (const object of reply.objects) {
    if (typeof object?.type === 'string' && typeof object.name === 'string') {
      const target = sourceTarget(object)
      const { type, name } = target ?? object
      const key = JSON.stringify([type, name])
      const pkg = packageOf(object)
      if (pkg) packages.set(key, !packages.has(key) || packages.get(key) === pkg ? pkg : null)
      objects.set(key, { type, name, comparable: target !== null })
    }
  }
  return [...objects].map(([key, object]) => withPackages || packages.has(key) ? { ...object, packageName: packages.get(key) ?? null } : object)
    .sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type))
}

async function readPackageTransport(context, number, signal) {
  const reply = await readTransport(context, number, signal, true)
  if (typeof reply.packageLookupIncomplete !== 'boolean') throw new Error('Для просмотра пакетов обновите встроенный адаптер SAP ADE (sap-ade-sidecar).')
  return {
    objects: transportObjects(reply, true), parents: reply.packageParents ?? {},
    incomplete: reply.packageLookupIncomplete, hierarchyIncomplete: reply.packageHierarchyIncomplete !== false,
    text: String(reply.header.text ?? ''), status: String(reply.header.status ?? '')
  }
}

function transportPage(number, { text, status }, objects, offset = 0) {
  // If SAP removed items since the last read, stay on the last available page.
  const start = pageStart(offset, objects.length)
  return {
    number,
    text: String(text ?? ''),
    status: String(status ?? ''),
    objects: objects.slice(start, start + transportPageSize),
    offset: start,
    total: objects.length,
    pageSize: transportPageSize
  }
}

function summarize(number, { text, status, objects }) {
  return { number, text, status, total: objects.length }
}

export function createTransportReader({ storage, loadBoundContext, requireFocus }) {
  const packages = storedTransportCache(storage, 'packages')
  const flat = storedTransportCache(storage, 'flat')
  const bindingReads = new Map()
  const combinedByScope = new Map()
  const generation = randomUUID()
  let packageVersion = 0
  let singleTransport = null

  function readWhileBound(read) {
    return async (workspaceId, input, signal) => {
      // Track reads before loading the binding. Storage may return the old binding after an unbind.
      const key = JSON.stringify([workspaceId, input.number])
      const binding = bindingReads.get(key) ?? { controller: new AbortController(), readers: 0 }
      bindingReads.set(key, binding)
      binding.readers += 1
      const stop = signal ? AbortSignal.any([signal, binding.controller.signal]) : binding.controller.signal
      try {
        const { saved } = await loadBoundContext(workspaceId, input.number, false)
        stop.throwIfAborted()
        const result = await read(workspaceId, saved, input, stop)
        stop.throwIfAborted()
        return result
      } finally {
        binding.readers -= 1
        if (binding.readers === 0 && bindingReads.get(key) === binding) bindingReads.delete(key)
      }
    }
  }

  async function flatPage(workspaceId, saved, { number, offset = 0, refresh, cacheFirst }, signal) {
    pageStart(offset, 0)
    const scope = transportCacheScope(workspaceId, saved)
    const packaged = await packages.restore(scope, number)
    signal.throwIfAborted()
    if (refresh !== true && packaged?.fresh && packaged.data) {
      return transportPage(number, packaged.data, packaged.data.objects, offset)
    }
    if (cacheFirst === true && refresh !== true) {
      const cached = await flat.restore(scope, number)
      if (packaged?.data && (!cached?.data || packaged.updatedAt >= cached.updatedAt)) {
        return transportPage(number, packaged.data, packaged.data.objects, offset)
      }
      if (cached?.data) return transportPage(number, cached.data.header, cached.data.objects, offset)
    }
    const { data, failure } = await flat.refresh(scope, number, async (readSignal) => {
      const context = await loadBoundContext(workspaceId, number)
      readSignal.throwIfAborted()
      const reply = await readTransport(context, number, readSignal)
      return { header: { text: String(reply.header.text ?? ''), status: String(reply.header.status ?? '') }, objects: transportObjects(reply) }
    }, { force: refresh === true, signal })
    signal.throwIfAborted()
    if (!data || (refresh === true && failure)) throw new Error(failure ?? 'Не удалось прочитать транспорт SAP.')
    if (refresh === true) await packages.markStale(scope, number)
    return transportPage(number, data.header, data.objects, offset)
  }

  async function transportPackages(workspaceId, context, { number, refresh, ...page }, signal) {
    pageStart(page.groupOffset ?? 0, 0, packagePageSize)
    pageStart(page.offset ?? 0, 0, packagePageSize)
    if (refresh || singleTransport?.workspaceId !== workspaceId || singleTransport.number !== number) {
      const { objects, parents, incomplete, hierarchyIncomplete, text, status } = await readPackageTransport(context, number, signal)
      await requireFocus(workspaceId)
      signal?.throwIfAborted()
      singleTransport = { workspaceId, number, text, status, inventory: packageInventoryFor(objects, parents, incomplete, hierarchyIncomplete) }
    }
    const { text, status, inventory } = singleTransport
    return { number, text, status, ...packagePage(inventory, page) }
  }

  // Each background transport read gets its own adapter timeout.
  async function refreshPackageTransport(workspaceId, saved, { number, force }, signal) {
    const scope = transportCacheScope(workspaceId, saved)
    const { data } = await packages.refresh(scope, number, async (readSignal) => {
      const context = await loadBoundContext(workspaceId, number)
      readSignal.throwIfAborted()
      const result = await readPackageTransport(context, number, readSignal)
      await requireFocus(workspaceId)
      return result
    }, { force: force === true, signal })
    return data ? summarize(number, data) : null
  }

  async function workspacePackages(workspaceId, saved, page) {
    const scope = transportCacheScope(workspaceId, saved)
    const reads = await Promise.all(saved.transports.map(async (number) => [number, await packages.restore(scope, number)]))
    const imported = repositoryObjects(saved)
    const importedSignature = JSON.stringify(imported)
    let combined = combinedByScope.get(scope)
    // A freshness or failure change updates the response without rebuilding the tree.
    if (combined?.importedSignature !== importedSignature || combined.snapshots.length !== reads.length || reads.some(([number, entry], index) => {
      const [previousNumber, previousData] = combined.snapshots[index]
      return previousNumber !== number || previousData !== entry?.data
    })) {
      const snapshots = reads.map(([number, entry]) => [number, entry?.data])
      combined = { snapshots, importedSignature, version: ++packageVersion, inventory: combineTransportPackages(snapshots, imported) }
    }
    combinedByScope.delete(scope)
    combinedByScope.set(scope, combined)
    if (combinedByScope.size > maxWorkspaces) combinedByScope.delete(combinedByScope.keys().next().value)

    const failures = reads.flatMap(([number, entry]) => entry?.failure ? [{ number, message: entry.failure }] : [])
    const stale = reads.filter(([, entry]) => !entry || entry.refreshDue).map(([number]) => number)
    const summaries = page.packageName === undefined ? reads.flatMap(([number, entry]) => entry?.data ? [summarize(number, entry.data)] : []) : []
    return { ...packagePage(combined.inventory, page), version: combined.version, generation, failures, stale, summaries }
  }

  async function invalidate(workspaceId, saved, number) {
    const key = JSON.stringify([workspaceId, number])
    const binding = bindingReads.get(key)
    bindingReads.delete(key)
    binding?.controller.abort(new Error('Привязка транспорта изменилась.'))
    if (singleTransport?.workspaceId === workspaceId && singleTransport.number === number) singleTransport = null
    const scope = transportCacheScope(workspaceId, saved)
    if (combinedByScope.get(scope)?.snapshots.some(([previousNumber]) => previousNumber === number)) combinedByScope.delete(scope)
    await Promise.all([packages.invalidate(scope, number), flat.invalidate(scope, number)])
  }

  async function removeWorkspace(workspaceId, saved) {
    const scope = transportCacheScope(workspaceId, saved)
    const fingerprint = createHash('sha256').update(scope).digest('hex')
    const prefixes = ['packages', 'flat'].map((kind) => `sap-cache-v1-${kind}-${fingerprint}-`)
    const numbers = new Set(saved.transports ?? [])
    for (const key of await storage.keys()) {
      const prefix = prefixes.find((part) => key.startsWith(part))
      if (prefix) numbers.add(key.slice(prefix.length))
    }
    combinedByScope.delete(scope)
    if (singleTransport?.workspaceId === workspaceId) singleTransport = null
    await Promise.all([...numbers].map((number) => invalidate(workspaceId, saved, number)))
  }

  async function forExport(context, number, signal, offset = 0) {
    const reply = await readTransport(context, number, signal)
    const objects = transportObjects(reply)
    const targets = objects.filter(({ comparable }) => comparable).map(({ type, name }) => ({ type, name }))
    return { parent: reply.header.strkorr || number, detail: transportPage(number, reply.header, objects, offset), targets }
  }

  async function classParent(context, number, target, signal) {
    const { header, objects } = await readTransport(context, number, signal)
    if (!objects.some((row) => {
      const candidate = sourceTarget(row ?? {})
      return candidate?.type === target.type && candidate.name === target.name
    })) throw new Error('Класса больше нет в составе транспорта. Обновите его в панели.')
    return header.strkorr || number
  }

  async function unboundPage(context, number, offset = 0, signal) {
    pageStart(offset, 0)
    const reply = await readTransport(context, number, signal)
    await requireFocus(context.workspace.id)
    signal?.throwIfAborted()
    return {
      ...transportPage(number, reply.header, transportObjects(reply), offset),
      bound: Array.isArray(context.saved?.transports) && context.saved.transports.includes(number)
    }
  }

  return {
    flatPage: readWhileBound(flatPage), unboundPage, transportPackages,
    refreshPackageTransport: readWhileBound(refreshPackageTransport), workspacePackages, invalidate, removeWorkspace, forExport, classParent
  }
}
