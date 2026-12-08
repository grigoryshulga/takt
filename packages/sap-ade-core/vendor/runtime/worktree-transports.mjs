import { randomUUID } from 'node:crypto'
import { findAgentRequest, finishTransportRequest, isActiveAgentRequest, transportDraft } from '../sap/agent-requests.mjs'
import { checkoutSources } from '../git/checkout.mjs'
import { sourceTarget } from '../git/diff.mjs'
import { runGit } from '../git/git-command.mjs'
import { createSapTransport, describeProfile, readSap, TransportCreationUncertain } from '../sap/sap.mjs'
import { assertEnvPolicyAllowed } from '../sap/sap-operation-rules.mjs'
import { sameRoute, storageKey } from '../sap/sap-route.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { findFocusedWorkspace } from './context.mjs'

export function transportNumber(value) {
  const number = String(value ?? '').trim().toUpperCase()
  if (!/^[A-Z0-9]{1,20}$/.test(number)) throw new Error('Введите номер транспортного запроса SAP.')
  return number
}

export function createTransportCheckout({ storage, config = DEFAULT_CORE_CONFIG, context, transports, operations, openDiffSnapshot }) {
  void config
  const exportPlans = new Map()
  function prepareExport(workspaceId, number, { parent, targets, detail }) {
    const id = randomUUID()
    // A new pass replaces the previous one for this worktree. Each finished object has its own durable Git base.
    if (targets.length) exportPlans.set(workspaceId, { id, number, parent, targets, next: 0 })
    else exportPlans.delete(workspaceId)
    return { id, total: targets.length, unsupported: detail.total - targets.length }
  }
  async function linkTransport(bound, number, signal, verify, { resolveByDescription = true, offset } = {}) {
    const { saved } = bound
    const id = transportNumber(number)
    const transport = await transports.forExport(bound, id, signal, offset)
    const { detail } = transport
    const added = !saved.transports.includes(id)
    const attempt = saved.transportCreation
    const resolvesAttempt = Boolean(attempt && (attempt.number ? attempt.number === id : resolveByDescription && attempt.text === detail.text))
    await verify()
    signal?.throwIfAborted()
    if (added || resolvesAttempt) {
      let next = { ...saved, transports: added ? [...saved.transports, id] : saved.transports }
      if (resolvesAttempt) {
        delete next.transportCreation
        next = finishTransportRequest(next, attempt.requestId, { state: 'created', number: id })
      }
      await storage.set(storageKey(bound.workspace.id), next)
    }
    return { added, transport, detail }
  }
  async function checkoutObject(bound, workspaceId, number, parent, target, signal, includeDiff, diffOptions, verify) {
    const fromRepository = number === null
    const status = await readSap(bound.executable, bound.profile, 'sap_object_status', target, signal, bound.timeoutMs)
    if (status?.occupancy?.supported !== true || !Array.isArray(status.occupancy.entries) ||
        typeof status?.locks?.locked !== 'boolean') throw new Error('Не удалось подтвердить доступность объекта по SM12 и CTS.')
    const warnings = []
    const label = target.type === 'CLASS' ? 'Класс' : 'Объект'
    if (status.locks.locked) warnings.push(`${label} заблокирован в SAP${status.locks.owner ? ` (${status.locks.owner})` : ''}.`)
    const other = status.occupancy.entries.filter((entry) => entry?.modifiable === true &&
      (fromRepository || (entry.trkorr !== parent && entry.task !== number)))
    const requests = [...new Set(other.map(({ trkorr }) => trkorr))].filter(Boolean)
    if (requests.length) warnings.push(`${label} также занят в запросах CTS: ${requests.join(', ')}.`)

    const args = target.type === 'FUNCTION' ? { ...target, state: 'ACTIVE' } : target
    const source = await readSap(bound.executable, bound.profile, 'sap_read_source', args, signal, bound.timeoutMs)
    if (verify) await verify()
    else await context.requireFocus(workspaceId, 'SAP-worktree')
    const baselines = bound.saved.baselines ?? {}
    const key = `${target.type}:${target.name}`
    const previouslySaved = baselines[key]
    const result = await checkoutSources(bound.workspace.path, target, source, previouslySaved, signal, includeDiff, diffOptions)
    if (result.status !== 'ready') return { ...result, warnings }
    const packageName = typeof status.occupancy.packageName === 'string' ? status.occupancy.packageName : null
    if (previouslySaved && (!fromRepository || (previouslySaved.repository === true && previouslySaved.packageName === packageName))) {
      return { ...result, warnings }
    }

    const baseline = {
      ...(previouslySaved ?? {
        ...result.baseline, transport: number, system: bound.profile.system,
        client: bound.profile.client, recordedAt: Date.now()
      }),
      ...(fromRepository ? { repository: true, packageName } : {})
    }
    try {
      await verify?.()
      await storage.set(storageKey(bound.workspace.id), { ...bound.saved, baselines: { ...baselines, [key]: baseline } })
    } catch {
      throw new Error(`Базовый коммит ${baseline.sha} есть в Git, но хост не сохранил привязку. Повторите выгрузку до редактирования объекта.`)
    }
    return { ...result, baseline, warnings }
  }
  async function transportOptions({ workspaceId, status, includeBound }, signal) {
    if (status !== 'D' && status !== 'R') throw new Error('Выберите статус транспорта.')
    const bound = await context.active(workspaceId)
    const { executable, profile, timeoutMs } = bound
    const reply = await readSap(executable, profile, 'sap_list_transports', { status }, signal, timeoutMs)
    if (!Array.isArray(reply) || reply.some((row) => typeof row?.trkorr !== 'string' || !/^[A-Z0-9]{1,20}$/i.test(row.trkorr))) {
      throw new Error('Адаптер SAP вернул список транспортов в неизвестном формате.')
    }
    const existing = includeBound === true ? null : new Set(bound.saved.transports)
    const list = new Map()
    for (const row of reply) {
      const number = row.trkorr.toUpperCase()
      if (!existing || !existing.has(number)) list.set(number, { number, text: typeof row.text === 'string' ? row.text : '' })
    }
    return { transports: [...list.values()], limitReached: reply.length >= 100 }
  }
  async function bindTransport({ workspaceId, number }, signal) {
    const { added, transport, detail } = await linkTransport(await context.active(workspaceId), number, signal,
      () => context.requireFocus(workspaceId, 'SAP-worktree'))
    return added && detail.total ? { ...detail, exportPlan: prepareExport(workspaceId, detail.number, transport) } : detail
  }
  async function prepareTransportExport({ workspaceId, number }, signal) {
    const bound = await context.boundTransport(workspaceId, number)
    return prepareExport(workspaceId, number, await transports.forExport(bound, number, signal))
  }
  async function exportTransportStep({ workspaceId, planId, index }, signal) {
    const plan = exportPlans.get(workspaceId)
    if (!plan || plan.id !== planId || plan.next !== index) throw new Error('Начните выгрузку транспорта заново.')
    const bound = await context.active(workspaceId)
    if (!bound.saved.transports.includes(plan.number)) throw new Error('Транспорт не привязан к этому worktree.')
    const target = plan.targets[index]
    let outcome
    try {
      const result = await checkoutObject(bound, workspaceId, plan.number, plan.parent, target, signal, false)
      outcome = result.status === 'ready'
        ? { status: result.created ? 'saved' : 'present', warnings: result.warnings }
        : { status: 'blocked', message: result.message, warnings: result.warnings }
    } catch (error) {
      signal?.throwIfAborted()
      await context.requireFocus(workspaceId, 'SAP-worktree')
      outcome = { status: 'failed', message: (error instanceof Error ? error.message : 'Операция SAP не выполнена.').slice(0, 350), warnings: [] }
    }
    plan.next += 1
    if (plan.next === plan.targets.length && exportPlans.get(workspaceId) === plan) exportPlans.delete(workspaceId)
    return { ...target, ...outcome }
  }
  async function createTransport({ workspaceId, text, packageName, requestId }, signal) {
    const draft = requestId === undefined ? transportDraft(text, packageName) : null
    const bound = await context.active(workspaceId)
    const { executable, profile, saved, timeoutMs } = bound
    if (saved.transportCreation) throw new Error('Проверьте результат предыдущего создания транспорта перед повтором.')
    const request = requestId === undefined ? null : findAgentRequest(saved, 'transport', requestId)
    if (request && request.state !== 'pending') throw new Error('Запрос агента уже обработан.')
    const { text: description, packageName: sapPackage } = request ?? draft
    const key = storageKey(workspaceId)
    const attempt = { text: description, ...(request ? { requestId: request.id } : {}) }
    let journaled = false
    let number
    try {
      number = await createSapTransport(executable, profile, {
        text: description, ...(sapPackage ? { packageName: sapPackage } : {})
      }, signal, timeoutMs, async (stop) => {
        await operations.assertCanWrite(bound)
        await context.requireFocus(workspaceId, 'SAP-worktree')
        stop.throwIfAborted()
        await storage.set(key, { ...saved, transportCreation: attempt })
        journaled = true
        await context.requireFocus(workspaceId, 'SAP-worktree')
      })
    } catch (error) {
      if (journaled) {
        if (!(error instanceof TransportCreationUncertain)) await storage.set(key, saved).catch(() => {})
        else if (error.number) {
          await storage.set(key, { ...saved, transportCreation: { ...attempt, number: error.number } }).catch(() => {})
        }
      }
      throw error
    }
    const next = finishTransportRequest({ ...saved, transports: [...new Set([...saved.transports, number])] },
      request?.id, { state: 'created', number })
    try {
      await storage.set(key, next)
    } catch {
      await storage.set(key, { ...saved, transportCreation: { ...attempt, number } }).catch(() => {})
      throw new Error(`Транспорт ${number} создан в SAP. Повторите привязку по номеру.`)
    }
    return { number, workspace: context.snapshot(workspaceId, next) }
  }
  async function resetTransportCreation({ workspaceId }, signal) {
    const { saved } = await context.active(workspaceId, false)
    if (!saved.transportCreation) return context.snapshot(workspaceId, saved)
    await context.requireFocus(workspaceId, 'SAP-worktree')
    signal?.throwIfAborted()
    const next = finishTransportRequest(saved, saved.transportCreation.requestId, { state: 'not_created' })
    delete next.transportCreation
    await storage.set(storageKey(workspaceId), next)
    return context.snapshot(workspaceId, next)
  }
  async function unbindTransport({ workspaceId, number }) {
    const { saved } = await context.active(workspaceId, false)
    saved.transports = saved.transports.filter((entry) => entry !== number)
    await storage.set(storageKey(workspaceId), saved)
    if (exportPlans.get(workspaceId)?.number === number) exportPlans.delete(workspaceId)
    await transports.invalidate(workspaceId, saved, number)
    return context.snapshot(workspaceId, saved)
  }
  async function checkoutClass({ workspaceId, number, object, openDiff }, signal) {
    const bound = await context.active(workspaceId)
    const target = sourceTarget(object ?? {})
    if (target?.type !== 'CLASS') throw new Error('Этот сценарий выгружает существующие классы из транспорта.')
    if (!bound.saved.transports.includes(number)) throw new Error('Транспорт не привязан к этому worktree.')
    const parent = await transports.classParent(bound, number, target, signal)
    const diffOptions = openDiff ? { patchLimit: Infinity, includeContext: true } : undefined
    const result = await checkoutObject(bound, workspaceId, number, parent, target, signal, true, diffOptions)
    if (!openDiff || result.status !== 'blocked') return result
    const { diff, ...outcome } = result
    try {
      await openDiffSnapshot(workspaceId, bound, target, diff, signal)
      return outcome
    } catch (error) {
      signal?.throwIfAborted()
      return { ...outcome, diffOpenError: error instanceof Error ? error.message : 'Операция SAP не выполнена.' }
    }
  }

  return {
    linkTransport, checkoutObject,
    transportOptions, bindTransport, prepareTransportExport, exportTransportStep,
    createTransport, resetTransportCreation, unbindTransport, checkoutClass
  }
}

export function registerWorktreeAndTransportHandlers({
  ports, config = DEFAULT_CORE_CONFIG, handle, context: ctx, settings, operations, transports, checkout,
  reviews, views, preparedAgentReviews, bindingChanged, openDiffSnapshot, guards, publisher, sourcePublisher,
  localCache, maybeWarmReadPool, audit, envPolicy
}) {
  const { sapPanel } = guards
  const storage = ports.storage
  const displayProfile = ctx.displayProfile

  handle('sap.context', async () => {
    const workspace = await ctx.currentWorktree()
    if (!workspace) return null
    const saved = await storage.get(storageKey(workspace.id))
    if (saved && !saved.detached) {
      const result = ctx.snapshot(workspace.id, saved)
      result.profile = await displayProfile(saved)
      maybeWarmReadPool?.(saved)
      const review = result.agentRequests?.find(({ kind }) => kind === 'review')
      if (review) {
        const outcome = await publisher.reviewResult(workspace.id, saved.profile, review.name, review.id)
        if (outcome) {
          result.agentRequests = result.agentRequests.map((request) => request === review ? {
            ...review, state: outcome.state === 'confirmed' ? 'confirmed' : 'submitted', diagnostic: outcome.diagnostic
          } : request).filter(isActiveAgentRequest)
        }
      }
      return result
    }
    return { workspaceId: workspace.id, name: workspace.name || 'Текущее worktree', branch: workspace.branch ?? '' }
  })
  handle('sap.creationOptions', async () => {
    const [catalog, configuration] = await Promise.all([settings.projects(), settings.load()])
    return {
      projects: catalog.projects.map(settings.describeProject),
      projectsTruncated: catalog.projectsTruncated,
      defaultGit: configuration.registry.defaultGit,
      profiles: ctx.availableProfiles(configuration)
    }
  })
  handle('sap.attachmentOptions', async ({ workspaceId }) => {
    await ctx.activeWorktree(workspaceId, 'worktree')
    return ctx.availableProfiles(await settings.load())
  })
  handle('sap.attach', async ({ workspaceId, profileId, expectedRoute }, signal) => {
    const workspace = await ctx.activeWorktree(workspaceId, 'worktree')
    const { profiles } = await settings.load()
    const profile = ctx.selectedProfile(profiles, profileId, expectedRoute)
    const key = storageKey(workspace.id)
    const previous = await storage.get(key)
    const sameTarget = previous && sameRoute(previous.profile, profile)
    const sameBinding = sameTarget && previous.profile.id === profile.id
    if (previous?.detached && !sameTarget) {
      const history = await operations.listForClosure(workspaceId)
      if (history.confirmed.length) {
        throw new Error('В worktree есть подтверждённые операции для другой SAP-системы. Используйте отдельное worktree.')
      }
    }
    if (previous && !sameBinding && (!previous.detached || (!sameTarget && Object.keys(previous.baselines ?? {}).length))) {
      throw new Error('К этому worktree уже привязана другая SAP-система.')
    }
    await ctx.requireFocus(workspaceId, 'worktree')
    signal?.throwIfAborted()
    let saved
    if (sameTarget) {
      const { detached, ...binding } = previous
      if (detached) {
        binding.profile = { ...describeProfile(profile), baseUrl: profile.baseUrl }
        await storage.set(key, binding)
      }
      saved = binding
    } else {
      saved = await ctx.saveBinding(key, profile, workspace, signal)
    }
    views.resetWorkspace(workspaceId)
    localCache?.invalidate(workspaceId, workspace.path)
    bindingChanged(workspaceId)
    return ctx.snapshot(workspaceId, saved)
  }, true)
  handle('sap.settingsDetach', async ({ workspaceId, profileId, confirmed }, signal) => {
    if (confirmed !== true) throw new Error('Подтвердите отвязку профиля SAP.')
    const context = await ctx.active(workspaceId, false)
    const { saved } = context
    if (saved.profile.id !== profileId) throw new Error('Привязка SAP изменилась. Обновите настройки.')
    const [plans, recovery] = await Promise.all([
      operations.listForClosure(workspaceId),
      operations.listRecovery(context)
    ])
    const requests = (saved.agentRequests ?? []).filter(isActiveAgentRequest)
    const unresolved = await Promise.all(requests.map(async (request) => request.kind === 'transport' ||
      (await publisher.reviewResult(workspaceId, saved.profile, request.name, request.id))?.state !== 'confirmed'))
    if (saved.transportCreation || unresolved.some(Boolean) || plans.active.length ||
        recovery.some((entry) => entry.orphaned || entry.scope.workspaceId === workspaceId)) {
      throw new Error('Сначала обработайте запросы и сверку в SAP Worktree → Подтверждения.')
    }
    await ctx.requireBoundFocus(context, signal)
    await storage.set(storageKey(workspaceId), { ...saved, detached: true, bindingSchemaVersion: 1 })
    reviews.resetWorkspace(workspaceId)
    views.resetWorkspace(workspaceId)
    preparedAgentReviews.delete(workspaceId)
    publisher.resetWorkspace(workspaceId)
    sourcePublisher.resetWorkspace(workspaceId)
    operations.resetWorkspace(workspaceId)
    localCache?.invalidate(workspaceId, context.workspace.path)
    bindingChanged(workspaceId)
    return { detached: true }
  }, true)
  handle('sap.create', async ({ projectId, baseBranch, profileId, name, expectedGit, expectedRoute }, signal) => {
    const displayName = String(name ?? '').trim()
    if (!displayName || displayName.length > 100) throw new Error('Введите имя worktree длиной до 100 символов.')
    const [catalog, { profiles, registry }] = await Promise.all([settings.projects(), settings.load()])
    const profile = ctx.selectedProfile(profiles, profileId, expectedRoute)
    const preferred = profile.git ?? registry.defaultGit
    if (!projectId && expectedGit &&
        (expectedGit.projectId !== preferred?.projectId || expectedGit.baseBranch !== preferred?.baseBranch)) {
      throw new Error('Git-проект по умолчанию изменился. Обновите список проектов и повторите.')
    }
    const choice = await settings.validateGit(projectId ? { projectId, baseBranch } : preferred, catalog, signal)
    if (!choice) throw new Error('Выберите Git-проект для worktree или задайте его по умолчанию в настройках SAP.')
    const project = catalog.projects.find((entry) => entry.id === choice.projectId)
    const baseRef = choice.baseBranch ? `refs/heads/${choice.baseBranch}` : null
    const expectedFork = baseRef && (await runGit(['rev-parse', '--verify', baseRef], { cwd: project.path, signal })).stdout.trim()
    signal?.throwIfAborted()
    const { workspaceId } = await ports.workspace.createWorktree({
      projectId: project.id, hostId: project.hostId ?? 'local', name: displayName,
      ...(baseRef ? { baseBranch: baseRef } : {})
    })
    let saved
    try {
      const catalogAfter = await ports.workspace.listWorkspaces()
      const workspace = findFocusedWorkspace(catalogAfter, { workspaceId, hostId: 'local' },
        ports.workspace.resolveWorkspaceHost ?? ((current) => current?.hostId))
      saved = await ctx.saveBinding(storageKey(workspaceId), profile, workspace, undefined, expectedFork)
    } catch {
      throw new Error(`Git-worktree «${displayName}» создано, но профиль SAP не сохранился. Проверьте его в Projects перед повтором.`)
    }
    // Creation and binding have succeeded even if the user closes the panel before navigation.
    const opened = await ports.workspace.openWorkspace(workspaceId).then(() => true, () => false)
    return { ...ctx.snapshot(workspaceId, saved), opened }
  }, true)

  handle('sap.transport', async ({ workspaceId, ...page }, signal) => {
    if (page.allowUnbound === true) {
      const id = transportNumber(page.number)
      const context = await ctx.active(workspaceId)
      return transports.unboundPage(context, id, page.offset ?? 0, signal)
    }
    return transports.flatPage(workspaceId, page, signal)
  })
  handle('sap.transportPackages', async ({ workspaceId, ...page }, signal) => {
    const context = await ctx.boundTransport(workspaceId, page.number)
    return transports.transportPackages(workspaceId, context, page, signal)
  }, true)
  handle('sap.refreshPackageTransport', ({ workspaceId, ...input }, signal) => transports.refreshPackageTransport(workspaceId, input, signal))
  handle('sap.workspacePackages', async ({ workspaceId, ...page }) => {
    const { saved } = await ctx.active(workspaceId, false)
    return transports.workspacePackages(workspaceId, saved, page)
  })
  handle('sap.transportOptions', checkout.transportOptions)
  handle('sap.bindTransport', async (input, signal, caller) => {
    const started = Date.now()
    try {
      const result = await checkout.bindTransport(input, signal)
      await audit?.record({
        actor: 'user',
        kind: 'cts',
        threadId: caller?.threadId ?? null,
        worktreeId: input.workspaceId,
        tool: 'sap.bindTransport',
        operation: 'sap_bind_transport',
        ctsReceipt: result?.number ? { transport: result.number, status: result.status ?? 'D' } : null,
        decision: 'allow',
        outcome: 'ok',
        durationMs: Date.now() - started
      })
      return result
    } finally {
      localCache?.invalidate(input.workspaceId)
    }
  }, true)
  handle('sap.prepareTransportExport', checkout.prepareTransportExport)
  handle('sap.exportTransportStep', async (input, signal) => {
    try {
      return await checkout.exportTransportStep(input, signal)
    } finally {
      localCache?.invalidate(input.workspaceId)
    }
  }, true)
  handle('sap.createTransport', async (input, signal, caller) => {
    sapPanel(caller)
    const started = Date.now()
    const context = await ctx.active(input.workspaceId, false)
    if (envPolicy) {
      assertEnvPolicyAllowed(await envPolicy.evaluate(context, { operation: 'sap_create_transport' }, signal), { allowConfirm: true })
    }
    const result = await checkout.createTransport(input, signal)
    const threadId = (input.requestId ? await audit?.resolveProposalThread(input.requestId) : null) ?? caller?.threadId ?? null
    await audit?.record({
      actor: 'user',
      kind: 'cts',
      threadId,
      worktreeId: input.workspaceId,
      profile: context.saved?.profile,
      tool: 'sap.createTransport',
      operation: 'sap_create_transport',
      proposalId: input.requestId ?? null,
      ctsReceipt: result?.number ? { transport: result.number, status: 'D' } : null,
      decision: 'confirm',
      outcome: 'confirmed',
      durationMs: Date.now() - started
    })
    return result
  }, true)
  handle('sap.resetTransportCreation', checkout.resetTransportCreation, true)
  handle('sap.unbindTransport', async (input, signal) => {
    try {
      return await checkout.unbindTransport(input, signal)
    } finally {
      localCache?.invalidate(input.workspaceId)
    }
  }, true)
  handle('sap.checkoutClass', async (input, signal) => {
    try {
      const target = sourceTarget(input.object ?? {})
      if (!target || target.type === 'CLASS') return await checkout.checkoutClass(input, signal)
      const { workspaceId, number, openDiff } = input
      const bound = await ctx.boundTransport(workspaceId, number)
      const { targets, parent } = await transports.forExport(bound, number, signal)
      if (!targets.some((item) => item.type === target.type && item.name === target.name)) {
        throw new Error('Объекта больше нет в составе транспорта. Обновите его в панели.')
      }
      const diffOptions = openDiff ? { patchLimit: Infinity, includeContext: true } : undefined
      const result = await checkout.checkoutObject(bound, workspaceId, number, parent, target, signal, true, diffOptions)
      if (!openDiff || result.status !== 'blocked') return result
      const { diff, ...outcome } = result
      try {
        await openDiffSnapshot(workspaceId, bound, target, diff, signal)
        return outcome
      } catch (error) {
        signal?.throwIfAborted()
        return { ...outcome, diffOpenError: error instanceof Error ? error.message : 'Операция SAP не выполнена.' }
      }
    } finally {
      localCache?.invalidate(input.workspaceId)
    }
  }, true)
}
