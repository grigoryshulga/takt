import { classMethods, classSnapshot, selectMethod } from '../abap/abap-class-methods.mjs'
import { isCustomerWriteName, methodName } from '../abap/abap-names.mjs'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { findAgentRequest, isActiveAgentRequest, propose, saveAgentRequest, transportDraft } from '../sap/agent-requests.mjs'
import { compareSnapshots, localSources } from '../git/diff.mjs'
import { objectText, proposalLabel } from '../publish/proposal-label.mjs'
import { formatLocalAbapFiles } from '../abap/local-format.mjs'
import { readClassFiles, readPublicationFile } from '../git/local-changes.mjs'
import { checkLocalClass, workbench } from '../publish/method-publish.mjs'
import { repositoryTarget } from '../views/repository.mjs'
import { profileCredentials, readSap, withSapOperations } from '../sap/sap.mjs'
import { credentialTextGuard } from '../sap/sap-diagnostics.mjs'
import { boundedReadResult } from '../sap/sap-read-results.mjs'
import { classKey, digest, sameRoute, storageKey } from '../sap/sap-route.mjs'
import { DEFAULT_ENV_POLICY, assertEnvPolicyAllowed, evaluateEnvPolicy } from '../sap/sap-operation-rules.mjs'
import { transportNumber } from '../runtime/worktree-transports.mjs'

export function createAgentTools({
  ports, context, settings, operations, transports, agentRepository, publisher, checkout, serialize, operationChanged,
  inspectSourceFile, notifyApproval = () => {}, policy, config = DEFAULT_CORE_CONFIG
}) {
  async function evaluatePolicy(bound, options, signal) {
    if (typeof policy?.evaluate === 'function') return policy.evaluate(bound, options, signal)
    return evaluateEnvPolicy(DEFAULT_ENV_POLICY, { profile: bound?.profile ?? bound?.saved?.profile, ...options })
  }
  async function agentSource(scope, { type, name, method, part, startLine = 1 }, signal) {
    const target = repositoryTarget({ type: type.toUpperCase(), name })
    if (!target || ((method || part) && target.type !== 'CLASS') || (method && (part || !methodName.test(method.toUpperCase())))) {
      throw new Error('Select a supported SAP object or one method or local part of a class.')
    }
    const { executable, profile, timeoutMs } = await context.loadAgentContext(scope)
    const args = { ...target, ...(method ? { method: method.toUpperCase() } : {}),
      ...(target.type === 'FUNCTION' ? { state: 'ACTIVE' } : {}) }
    const source = await readSap(executable, profile, part ? 'sap_read_class_part' : 'sap_read_source',
      part ? { name: target.name, part: part.toLowerCase() } : args, signal, timeoutMs)
    await context.readAgentScope(scope)
    signal.throwIfAborted()
    const expectedName = method ? `${target.name}.${args.method}` : target.name
    const expectedType = method ? 'METHOD' : target.type
    if (!Array.isArray(source?.lines) || source.lines.some((line) => typeof line !== 'string') ||
        (source.name != null && source.name !== expectedName) ||
        (source.type != null && source.type !== expectedType) ||
        (part && source.part !== part.toLowerCase()) ||
        (source.function?.state != null && source.function.state !== 'ACTIVE')) {
      throw new Error('SAP returned an unexpected source.')
    }
    const lines = []
    let bytes = 0
    let index = startLine - 1
    for (; index < source.lines.length; index++) {
      const size = Buffer.byteLength(source.lines[index]) + 1
      if (bytes + size > 48 * 1024) {
        if (!lines.length) throw new Error('An SAP source line exceeds the MCP response size limit.')
        break
      }
      lines.push(source.lines[index])
      bytes += size
    }
    return { ...target, state: 'ACTIVE', ...(method ? { method: args.method } : {}), ...(part ? { part } : {}),
      startLine, lines, totalLines: source.lines.length, nextLine: index < source.lines.length ? index + 1 : null }
  }

  async function directRead(scope, tool, args, signal, arrays) {
    const { executable, profile, timeoutMs } = await context.loadAgentContext(scope)
    const result = await readSap(executable, profile, tool, args, signal, timeoutMs)
    await context.readAgentScope(scope)
    signal.throwIfAborted()
    return boundedReadResult(result, arrays)
  }

  async function checkLocalSource(scope, input, signal) {
    const bound = await context.loadAgentContext(scope)
    const type = (input.type ?? 'CLASS').toUpperCase()
    const name = input.name.toUpperCase()
    if (type === 'CLASS') {
      const checked = await checkLocalClass(bound, name, signal)
      await context.readAgentScope(scope)
      return checked
    }
    const target = repositoryTarget({ type, name })
    if (!target || target.type === 'CLASS') {
      throw new Error('Select a checked-out class, interface, report, include or function module.')
    }
    if (!bound.saved?.baselines?.[`${target.type}:${target.name}`]) {
      throw new Error('Check out this object in the worktree before checking its local source.')
    }
    const { files, missingFromCheckout } = await localSources(bound.workspace.path, target, signal)
    const entries = [...files.values()].filter(({ actual }) => actual)
    if (entries.length !== 1 || missingFromCheckout.length) {
      throw new Error('Restore the single checked-out source file for this object.')
    }
    const local = await readPublicationFile(bound, entries[0].path, signal)
    if (local.target.type !== target.type || local.target.name !== target.name) {
      throw new Error('The local file does not match the selected SAP object.')
    }
    const check = await withSapOperations(bound, signal, async ({ call, hasCredentialText }) => {
      if (hasCredentialText(local.source)) {
        throw new Error('Remove SAP credentials from the local source before checking it.')
      }
      return call('sap_check_source', { type: target.type, name: target.name, source: local.source })
    })
    await context.readAgentScope(scope)
    signal.throwIfAborted()
    if (check?.checkedSource !== 'BUFFER' || !Array.isArray(check.errors)) {
      throw new Error('SAP did not return a syntax result for the local source buffer.')
    }
    return { ...check, baselineSha: local.baseline.sha, snapshot: local.bytes }
  }

  async function proposeLocalChanges(scope, input, signal) {
    const bound = await context.loadAgentContext(scope)
    const { saved } = bound
    if (!saved) throw new Error('Link a SAP profile to this worktree in Orca first.')
    if (typeof inspectSourceFile !== 'function') throw new Error('Local source proposal support is unavailable.')
    const login = await profileCredentials(bound.profile)
    const proposal = proposalLabel(input, credentialTextGuard(login))
    const paths = [...new Set(input.paths)]
    if (!paths.length) throw new Error('Choose at least one checked-out local source file.')
    let transport = input.transport ? transportNumber(input.transport) : null
    if (transport && !saved.transports.includes(transport)) throw new Error('Link the transport to this worktree first.')
    if (!transport && saved.transports.length === 1) transport = saved.transports[0]
    if (!transport && saved.transports.length > 1) throw new Error('Select one linked transport for these proposals.')
    if (!transport) throw new Error('Link a modifiable Workbench request to this worktree first.')

    const label = (path) => credentialTextGuard(login)(path) ? '[redacted path]' : path
    // Validate every file and its SAP baseline before persisting any plan.
    const allowSyntaxError = paths.length > 1
    const inspections = []
    for (const path of paths) {
      try {
        inspections.push({ path, inspection: await inspectSourceFile(scope,
          { workspaceId: scope.workspaceId, path, transport, ...(allowSyntaxError ? { allowSyntaxError: true } : {}) }, signal) })
      } catch (error) {
        signal?.throwIfAborted()
        throw new Error(`Cannot propose ${label(path)}: ${error instanceof Error ? error.message : 'verification failed.'}`)
      }
    }
    if (input.dryRun === true) {
      const dryRunEval = await evaluatePolicy(bound, { operation: 'sap_write_source', dryRun: true }, signal)
      assertEnvPolicyAllowed(dryRunEval, { allowConfirm: false })
      const files = inspections.map(({ path, inspection }) => ({
        path: label(path),
        type: inspection.args?.type ?? (inspection.record?.part ? 'CLASS' : null),
        name: inspection.args?.name ?? null,
        ...(inspection.args?.part ? { part: inspection.args.part } : {}),
        transport,
        expectedEtag: inspection.args?.expectedEtag ?? null,
        baselineSha: inspection.record?.baselineSha ?? null,
        fileDigest: inspection.record?.fileDigest ?? null
      }))
      return {
        dryRun: true,
        env: dryRunEval.env,
        policyDecision: dryRunEval.writeDecision,
        canPropose: dryRunEval.writeDecision !== 'deny',
        transport,
        files,
        ...(proposal.title ? { title: proposal.title } : {}),
        description: input.description,
        checkedAt: new Date().toISOString()
      }
    }
    for (const { inspection } of inspections) {
      const opName = inspection?.operation === 'sap_write_class_part' || Boolean(inspection?.record?.part)
        ? 'sap_write_class_part' : 'sap_write_source'
      const writeEval = await evaluatePolicy(bound, { operation: opName }, signal)
      assertEnvPolicyAllowed(writeEval, { allowConfirm: true })
    }
    const proposals = []
    const failures = []
    if (inspections.length > 1 && typeof operations.prepareBatch === 'function') {
      try {
        await context.readAgentScope(scope)
      } catch {
        throw new Error('The Orca worktree or SAP binding changed. Reconnect the MCP session.')
      }
      signal?.throwIfAborted()
      let plan
      try {
        plan = await operations.prepareBatch(bound, {
          steps: inspections.map(({ path, inspection }) => {
            const isClassPart = inspection?.operation === 'sap_write_class_part' || Boolean(inspection?.record?.part)
            return {
              name: isClassPart ? 'sap_write_class_part' : 'sap_write_source',
              localSource: {
                path, transport,
                ...(!isClassPart && objectText(input.description) ? { description: objectText(input.description) } : {})
              }
            }
          }),
          ...proposal
        }, signal, undefined, {
          // Agent proposals stay bound to their registered worktree. The panel
          // publisher would require GUI focus on the same worktree.
          verifyLocalSource: (context, descriptor, stop) =>
            inspectSourceFile(scope, { ...descriptor, workspaceId: context.workspace.id }, stop)
        })
      } catch (error) {
        signal?.throwIfAborted()
        throw new Error(`Cannot propose a batch: ${error instanceof Error ? error.message : 'preparation failed.'}`)
      }
      try {
        operationChanged(scope.workspaceId)
      } catch {
        // The persisted plan is discoverable in the approvals queue.
      }
      try {
        notifyApproval('Агент подготовил пакетную загрузку локальных исходников. Откройте вкладку «Подтверждения».')
      } catch {
        // The durable plan remains visible in the approvals queue.
      }
      let scopeChanged = false
      try {
        await context.readAgentScope(scope)
      } catch {
        scopeChanged = true
      }
      return { id: plan.id, kind: 'batch', transport,
        steps: (plan.steps ?? []).map(({ index, target, transport: number, state }) => ({ index, target, transport: number, state })),
        ...(proposal.title ? { title: proposal.title } : {}), description: input.description, failures,
        ...(scopeChanged ? { scopeChanged: true } : {}), ...(signal?.aborted ? { cancelled: true } : {}) }
    }
    const deferRemaining = (start, message) => {
      for (let index = start; index < inspections.length; index++) {
        failures.push({ path: label(inspections[index].path), message })
      }
    }
    for (let index = 0; index < inspections.length; index++) {
      const { path, inspection } = inspections[index]
      if (signal?.aborted) {
        deferRemaining(index, 'not attempted: cancelled')
        break
      }
      try {
        await context.readAgentScope(scope)
      } catch {
        deferRemaining(index, 'not attempted: the worktree binding changed')
        break
      }
      const { args } = inspection
      try {
        const plan = await operations.prepareLocalSource(bound,
          { path, transport, description: objectText(input.description), proposal, inspection }, signal)
        try {
          operationChanged(scope.workspaceId)
        } catch {
          // The persisted plan is discoverable in the approvals queue.
        }
        proposals.push({
          id: plan.id, path: label(path), type: args.type ?? 'CLASS', name: args.name,
          ...(args.part ? { part: args.part } : {}), state: plan.state
        })
      } catch (error) {
        failures.push({ path: label(path), message: signal?.aborted ? 'cancelled'
          : error instanceof Error ? error.message : 'preparation failed.' })
        if (signal?.aborted) {
          deferRemaining(index + 1, 'not attempted: cancelled')
          break
        }
      }
    }
    if (!proposals.length) {
      throw new Error(failures.map(({ path, message }) => `${path}: ${message}`).join('; ') || 'No local changes were proposed.')
    }
    try {
      notifyApproval('Агент подготовил предложение загрузки локальных исходников. Откройте вкладку «Подтверждения».')
    } catch {
      // The durable plans remain visible in the approvals queue.
    }
    let scopeChanged = false
    try {
      await context.readAgentScope(scope)
    } catch {
      scopeChanged = true
    }
    return { proposals, id: proposals[0].id, transport, ...(proposal.title ? { title: proposal.title } : {}),
      description: input.description, failures,
      ...(scopeChanged ? { scopeChanged: true } : {}), ...(signal?.aborted ? { cancelled: true } : {}) }
  }

  async function proposePublishBatch(scope, input, signal) {
    const bound = await context.loadAgentContext(scope)
    const { saved } = bound
    if (!saved) throw new Error('Link a SAP profile to this worktree in Orca first.')
    if (typeof operations.prepareBatch !== 'function') throw new Error('Batch proposal support is unavailable.')
    if (typeof inspectSourceFile !== 'function') throw new Error('Local source proposal support is unavailable.')
    const login = await profileCredentials(bound.profile)
    const proposal = proposalLabel(input, credentialTextGuard(login))
    if (!Array.isArray(input.steps) || !input.steps.length) throw new Error('Choose at least one SAP object for the batch.')
    if (input.steps.length > 25) throw new Error('A batch may contain at most 25 SAP objects.')
    const defaultTransport = input.transport ? transportNumber(input.transport)
      : saved.transports.length === 1 ? saved.transports[0] : null
    if (defaultTransport && !saved.transports.includes(defaultTransport)) throw new Error('Link the transport to this worktree first.')
    const withTransport = (args) => defaultTransport && args.transport === undefined && args.packageName !== '$TMP'
      ? { ...args, transport: defaultTransport } : args
    const steps = input.steps.map((step, index) => {
      if (!step || typeof step !== 'object' || Array.isArray(step)) throw new Error(`Step ${index + 1} is invalid.`)
      const supplied = ['args', 'argsFile', 'localSource'].filter((key) => step[key] !== undefined)
      if (supplied.length !== 1) throw new Error(`Step ${index + 1} must supply args, argsFile or localSource.`)
      if (step.localSource) {
        const source = step.localSource
        if (typeof source?.path !== 'string' || !source.path) throw new Error(`Step ${index + 1} requires a local source path.`)
        const transport = source.transport ? transportNumber(source.transport) : defaultTransport
        if (!transport) throw new Error('Select one linked transport for these proposals.')
        if (!saved.transports.includes(transport)) throw new Error('Link the transport to this worktree first.')
        const description = source.description ?? objectText(input.description)
        return { localSource: { path: source.path, transport, ...(description ? { description } : {}) } }
      }
      if (typeof step.name !== 'string' || !/^sap_[a-z0-9_]+$/.test(step.name)) {
        throw new Error(`Step ${index + 1} requires a SAP operation name.`)
      }
      if (step.argsFile !== undefined) {
        return { name: step.name, argsFile: step.argsFile, ...(defaultTransport ? { transport: defaultTransport } : {}) }
      }
      return { name: step.name, args: withTransport(step.args ?? {}) }
    })
    await context.readAgentScope(scope)
    signal?.throwIfAborted()
    if (input.dryRun === true) {
      const dryRunEval = await evaluatePolicy(bound, { operation: 'sap_propose_publish_batch', dryRun: true }, signal)
      assertEnvPolicyAllowed(dryRunEval, { allowConfirm: false })
      const previews = []
      let canPropose = true
      for (const [index, step] of steps.entries()) {
        if (step.localSource) {
          const inspection = await inspectSourceFile(scope, { ...step.localSource, workspaceId: bound.workspace.id }, signal)
          const stepEval = await evaluatePolicy(bound, { operation: 'sap_write_source', dryRun: true }, signal)
          if (stepEval.writeDecision === 'deny') canPropose = false
          previews.push({
            index,
            operation: 'sap_write_source',
            policyDecision: stepEval.writeDecision,
            target: { type: inspection.args?.type ?? null, name: inspection.args?.name ?? null },
            transport: step.localSource.transport ?? defaultTransport
          })
        } else {
          const preview = await operations.dryRun(bound, {
            name: step.name,
            ...(step.argsFile !== undefined ? { argsFile: step.argsFile } : { args: step.args })
          }, signal)
          if (!preview.canPropose) canPropose = false
          previews.push({
            index,
            operation: step.name,
            policyDecision: preview.policyDecision,
            target: preview.target,
            transport: preview.transport,
            diffStats: preview.diffStats,
            warnings: preview.warnings
          })
        }
      }
      return {
        dryRun: true,
        kind: 'batch',
        env: dryRunEval.env,
        canPropose,
        steps: previews,
        ...(proposal.title ? { title: proposal.title } : {}),
        ...(input.description ? { description: input.description } : {}),
        checkedAt: new Date().toISOString()
      }
    }
    let plan
    try {
      plan = await operations.prepareBatch(bound, { steps, ...proposal }, signal, undefined, {
        verifyLocalSource: (context, descriptor, stop) =>
          inspectSourceFile(scope, { ...descriptor, workspaceId: context.workspace.id }, stop)
      })
    } catch (error) {
      signal?.throwIfAborted()
      throw new Error(error instanceof Error ? error.message : 'Batch preparation failed.')
    }
    try {
      operationChanged(scope.workspaceId)
    } catch {
      // The persisted plan is discoverable in the approvals queue.
    }
    try {
      notifyApproval('Агент подготовил пакетную загрузку SAP. Откройте вкладку «Подтверждения».')
    } catch {
      // The durable plan remains visible in the approvals queue.
    }
    let scopeChanged = false
    try {
      await context.readAgentScope(scope)
    } catch {
      scopeChanged = true
    }
    const transports = plan.summary?.transports ?? [...new Set((plan.steps ?? []).map(({ transport }) => transport).filter(Boolean))]
    return { id: plan.id, kind: 'batch', transports,
      transport: transports.length === 1 ? transports[0] : null,
      steps: (plan.steps ?? []).map(({ index, target, transport: number, state }) => ({ index, target, transport: number, state })),
      ...(proposal.title ? { title: proposal.title } : {}), description: input.description,
      ...(scopeChanged ? { scopeChanged: true } : {}), ...(signal?.aborted ? { cancelled: true } : {}) }
  }

  async function requestFromAgent(scope, kind, input, signal) {
    const bound = await context.readAgentScope(scope)
    const { workspace } = bound
    let { saved } = bound
    if (!saved) throw new Error('Link a SAP profile to this worktree in Orca first.')
    const reqOp = kind === 'transport' ? 'sap_create_transport' : 'sap_write_source'
    const reqEval = await evaluatePolicy(bound, { operation: reqOp }, signal)
    assertEnvPolicyAllowed(reqEval, { allowConfirm: true })
    let fields
    if (kind === 'transport') {
      fields = transportDraft(input.text, input.packageName)
    } else {
      const name = input.name.toUpperCase()
      const description = input.description.trim()
      const agentContext = await context.loadAgentContext(scope)
      const profile = name.startsWith('/') ? agentContext.profile : null
      if (!isCustomerWriteName(name, profile) || name.length > 30 || !description) {
        throw new Error('Select an existing customer class and describe the change.')
      }
      const guard = credentialTextGuard(await profileCredentials(agentContext.profile))
      if (guard(input.description) || guard(description)) {
        throw new Error('Remove SAP credentials from the proposal description.')
      }
      const transport = input.transport ? transportNumber(input.transport) : null
      if (transport && !saved.transports.includes(transport)) throw new Error('Link the transport before requesting review.')
      const files = await readClassFiles(bound, name, signal)
      const journal = await ports.storage.get(classKey(saved.profile, name))
      const priorConfirmed = journal?.confirmed?.[digest(workspace.id)]
      const checkpoint = priorConfirmed?.baselineSha === files.baselineSha ? priorConfirmed : null
      const base = classSnapshot(files.base, files.prefix)
      const proposed = classSnapshot(files.local, files.prefix)
      let selected
      try {
        selected = selectMethod(base, proposed, checkpoint)
      } catch (error) {
        throw new Error(
          `${error.message} Use sap_propose_local_changes to submit full-class, DEFINITION, local-part, or multi-method edits.`
        )
      }
      const beforeLines = classMethods(base.main).methods.get(selected.method) ?? []
      const mainPath = `${files.prefix}.abap`
      const { fileChanges } = await compareSnapshots(
        new Map([[mainPath, `${beforeLines.join('\n')}\n`]]),
        new Map([[mainPath, `${selected.block.join('\n')}\n`]]),
        signal,
        config
      )
      const diffStats = fileChanges[0] ? { added: fileChanges[0].added, deleted: fileChanges[0].deleted } : undefined
      const { title } = input.title === undefined ? {} : proposalLabel({ title: input.title }, guard)
      fields = {
        name, description, ...(title ? { title } : {}), transport,
        baselineSha: files.baselineSha, bytes: files.bytes,
        method: selected.method, ...(diffStats ? { diffStats } : {})
      }
      const prior = saved.agentRequests?.find((item) => item.kind === kind && isActiveAgentRequest(item))
      const outcome = prior && await publisher.reviewResult(workspace.id, saved.profile, prior.name, prior.id)
      if (outcome?.state === 'confirmed') {
        saved = saveAgentRequest(saved, { ...prior, state: 'confirmed', result: outcome })
      }
    }
    const request = propose(saved, kind, fields)
    await context.readAgentScope(scope)
    signal.throwIfAborted()
    await ports.storage.set(storageKey(workspace.id), saveAgentRequest(saved, request))
    ports.ui.postEvent('sap.agent.changed', { workspaceId: workspace.id })
    return kind === 'review' ? { id: request.id, state: request.state, method: fields.method } : { id: request.id, state: request.state }
  }

  async function call(scope, tool, input, signal) {
    const verify = () => context.readAgentScope(scope)
    if (tool === 'sap_operations_catalog') return { tools: await operations.catalog(await context.loadAgentContext(scope), signal) }
    if (tool === 'sap_operation_read' || tool === 'sap_operation_propose') {
      const { arguments: args, dryRun, ...request } = input
      if (args !== undefined) request.args = args
      if (tool === 'sap_operation_propose') {
        if (dryRun === true) {
          return operations.dryRun(await context.loadAgentContext(scope), request, signal)
        }
        return serialize(async () => {
          const plan = await operations.prepare(await context.loadAgentContext(scope), request, signal)
          operationChanged(scope.workspaceId)
          return plan
        })
      }
      const result = await operations.read(await context.loadAgentContext(scope), request, signal)
      await verify()
      return result
    }
    if (tool === 'sap_operation_status') return operations.status(await context.loadAgentContext(scope), input.id)
    if (tool === 'sap_task_context') {
      const { workspace, saved } = await verify()
      const { profiles } = await settings.load()
      const profile = saved && profiles.get(saved.profile.id)
      const status = !saved ? 'unbound' : profile && sameRoute(profile, saved.profile) && profile.verification !== 'unverified' ? 'bound' : 'profile_unavailable'
      // The worker SDK projects the repo ID as projectId and uses a host-qualified identity as id.
      // Orca's CLI and Toolkit launcher use the repo ID and registered path as the worktree ID.
      const id = workspace.projectId ? `${workspace.projectId}::${workspace.path}` : workspace.id
      return { worktree: { id, identity: workspace.id, path: scope.path, name: workspace.name, branch: workspace.branch },
        status, profile: status === 'bound' ? saved.profile.id : null,
        system: saved?.profile.system ?? null, client: saved?.profile.client ?? null, linkedTransports: saved?.transports ?? [] }
    }
    if (tool === 'sap_search') return agentRepository.search({ ...input, workspaceId: scope }, signal)
    if (tool === 'sap_read_source') return agentSource(scope, input, signal)
    if (tool === 'sap_check') return checkLocalSource(scope, input, signal)
    if (tool === 'sap_run_unit_tests') {
      return directRead(scope, tool, { type: input.type, name: input.name, ...(input.runMode ? { runMode: input.runMode } : {}) },
        signal, ['details'])
    }
    if (tool === 'sap_table_definition') return directRead(scope, tool, { name: input.name }, signal, ['fields'])
    if (tool === 'sap_table_data') {
      return directRead(scope, tool, {
        table: input.table, ...(input.fields ? { fields: input.fields } : {}),
        ...(input.where ? { where: input.where } : {}), ...(input.maxRows ? { maxRows: input.maxRows } : {})
      }, signal, ['rows'])
    }
    if (tool === 'sap_where_used') {
      return directRead(scope, tool, {
        name: input.name, ...(input.maxResults ? { maxResults: input.maxResults } : {}),
        ...(input.contextLines ? { contextLines: input.contextLines } : {})
      }, signal, ['hits'])
    }
    if (tool === 'sap_definition') {
      return directRead(scope, tool, {
        objectType: input.objectType, objectName: input.objectName.toUpperCase(), symbol: input.symbol,
        ...(input.lineText ? { lineText: input.lineText } : {})
      }, signal)
    }
    if (tool === 'sap_source_search') {
      return directRead(scope, tool, {
        query: input.query, packages: input.packages, regex: input.regex === true,
        ...(input.maxResults ? { maxResults: input.maxResults } : {})
      }, signal, ['matches', 'skippedObjects'])
    }
    if (tool === 'sap_outline') {
      return directRead(scope, tool, { name: input.name, ...(input.type ? { type: input.type } : {}) }, signal,
        ['methods', 'attributes', 'events', 'types', 'interfaces', 'aliases'])
    }
    if (tool === 'sap_class_overview') {
      return directRead(scope, tool, { name: input.name }, signal,
        ['methods', 'attributes', 'events', 'types', 'interfaces', 'aliases', 'parameters'])
    }
    if (tool === 'sap_propose_local_changes') {
      return serialize(() => proposeLocalChanges(scope, input, signal))
    }
    if (tool === 'sap_propose_publish_batch') {
      return serialize(() => proposePublishBatch(scope, input, signal))
    }
    if (tool === 'sap_format') {
      const run = async () => {
        const { workspace } = await verify()
        const result = await formatLocalAbapFiles(workspace.path, input, {
          verifyScope: verify, signal, locale: 'en', config
        })
        return boundedReadResult(result, ['files'], 256 * 1024)
      }
      return input.write === true ? serialize(run) : run()
    }
    if (tool === 'sap_checkout') return serialize(async () => {
      const target = repositoryTarget({ type: input.type.toUpperCase(), name: input.name })
      if (!target) throw new Error('Select a supported SAP object.')
      const bound = await context.loadAgentContext(scope)
      let number = null
      let parent = null
      if (input.transport) {
        number = transportNumber(input.transport)
        if (!bound.saved.transports.includes(number)) throw new Error('Link the transport to this worktree first.')
        const transport = await transports.forExport(bound, number, signal)
        if (!transport.targets.some((item) => item.type === target.type && item.name === target.name)) {
          throw new Error('This object is not part of the linked transport.')
        }
        parent = transport.parent
      }
      const result = await checkout.checkoutObject(bound, scope.workspaceId, number, parent, target, signal, false, undefined, verify)
      if (result.status === 'ready') ports.ui.postEvent('sap.agent.changed', { workspaceId: scope.workspaceId })
      return result
    })
    if (tool === 'sap_bind_transport') return serialize(async () => {
      const bound = await context.loadAgentContext(scope)
      const { added, detail } = await checkout.linkTransport(bound, input.transport, signal, verify,
        { resolveByDescription: false, offset: input.offset })
      if (added) ports.ui.postEvent('sap.agent.changed', { workspaceId: scope.workspaceId })
      const destination = detail.status === 'D' ? await workbench(
        (name, args) => readSap(bound.executable, bound.profile, name, args, signal, bound.timeoutMs),
        detail.number
      ).then(({ tasks }) => ({ tasks }), () => ({ tasks: null })) : { tasks: null }
      await verify()
      return { ...detail, linked: true, added, ...destination }
    })
    if (tool === 'sap_request_transport' || tool === 'sap_request_approval') {
      return serialize(() => requestFromAgent(scope, tool === 'sap_request_transport' ? 'transport' : 'review', input, signal))
    }
    if (tool === 'sap_transport_status') {
      const { saved } = await verify()
      const request = findAgentRequest(saved, 'transport', input.id)
      const attempt = saved.transportCreation
      const uncertain = attempt?.requestId === input.id
      const number = (uncertain ? attempt.number : request.number) ?? null
      return { ...request, number, state: uncertain ? 'unknown' : request.state, linked: saved.transports.includes(number) }
    }
    if (tool === 'sap_review_status') {
      const { saved } = await verify()
      const request = findAgentRequest(saved, 'review', input.id)
      const result = await publisher.reviewResult(scope.workspaceId, saved.profile, request.name, input.id) ?? request.result ?? null
      const { id, name, title, description, transport, state } = request
      return { id, name, ...(title ? { title } : {}), description, transport: result?.transport ?? transport, state: result?.state ?? state, result }
    }
    throw new Error('Unknown SAP Worktrees MCP tool.')
  }

  return { call }
}
