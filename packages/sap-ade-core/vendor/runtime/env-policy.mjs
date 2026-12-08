import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { DEFAULT_CORE_CONFIG } from '../config.mjs'
import { readRelativeFile } from '../git/safe-file.mjs'
import { hash } from '../sap/sap-route.mjs'
import {
  DEFAULT_ENV_POLICY, ENV_POLICY_SCHEMA_VERSION, cloneEnvPolicy, digest, evaluateEnvPolicy,
  mergeMonotonicEnvPolicy, parseEnvPolicyConfig, record, resolveSapEnvironment
} from '../sap/sap-operation-rules.mjs'

const MAX_POLICY_FILE_BYTES = 128 * 1024
const policyStateKey = (workspaceId) => `sap-env-policy-v1-${hash(workspaceId)}`

export function createEnvPolicyManager({
  ports,
  config = DEFAULT_CORE_CONFIG,
  ctx,
  audit,
  handle,
  guards
}) {
  const storage = ports.storage
  const fileName = config.policyFileName ?? '.sap-ade-policy.json'
  const fileCache = new Map()
  const queues = new Map()
  const loggedBlockedIds = new Set()

  const serial = (key, task) => {
    const next = (queues.get(key) ?? Promise.resolve()).then(task)
    const tail = next.then(() => undefined, () => undefined)
    queues.set(key, tail)
    void tail.then(() => {
      if (queues.get(key) === tail) queues.delete(key)
    })
    return next
  }

  const notifyPolicyChanged = (workspaceId) => {
    try {
      ports.ui.postEvent('sap.policy.changed', { workspaceId })
    } catch {
      // Best-effort UI refresh notification.
    }
  }

  async function loadPersistedState(workspaceId) {
    const stored = await storage.get(policyStateKey(workspaceId))
    if (!record(stored) || stored.schemaVersion !== ENV_POLICY_SCHEMA_VERSION) {
      return {
        schemaVersion: ENV_POLICY_SCHEMA_VERSION,
        highWaterPolicy: cloneEnvPolicy(DEFAULT_ENV_POLICY),
        approvedRelaxations: [],
        rejectedRelaxationIds: []
      }
    }
    return {
      schemaVersion: ENV_POLICY_SCHEMA_VERSION,
      highWaterPolicy: cloneEnvPolicy(stored.highWaterPolicy ?? DEFAULT_ENV_POLICY),
      approvedRelaxations: Array.isArray(stored.approvedRelaxations) ? stored.approvedRelaxations : [],
      rejectedRelaxationIds: Array.isArray(stored.rejectedRelaxationIds) ? stored.rejectedRelaxationIds : []
    }
  }

  async function savePersistedState(workspaceId, state) {
    await storage.set(policyStateKey(workspaceId), state)
  }

  async function readLocalPolicyFile(worktreePath, signal) {
    if (typeof worktreePath !== 'string' || !worktreePath) {
      return { present: false, parsed: null, fileDigest: null, parseError: null }
    }
    const fullPath = join(worktreePath, fileName)
    let stat
    try {
      stat = await lstat(fullPath)
    } catch (error) {
      if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') {
        fileCache.delete(worktreePath)
        return { present: false, parsed: null, fileDigest: null, parseError: null }
      }
      return {
        present: true,
        parsed: null,
        fileDigest: null,
        parseError: `Не удалось прочитать файл политик ${fileName}.`
      }
    }
    const stamp = `${stat.mtimeMs}:${stat.size}:${stat.ino}`
    const cached = fileCache.get(worktreePath)
    if (cached && cached.stamp === stamp) return cached.result

    let result
    try {
      const file = await readRelativeFile(worktreePath, fileName, { maxBytes: MAX_POLICY_FILE_BYTES, signal })
      const raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(file.bytes))
      const parsed = parseEnvPolicyConfig(raw)
      result = { present: true, parsed, fileDigest: file.digest, parseError: null }
    } catch (error) {
      signal?.throwIfAborted()
      result = {
        present: true,
        parsed: null,
        fileDigest: null,
        parseError: error instanceof Error ? error.message : `Некорректный файл политик ${fileName}.`
      }
    }
    fileCache.set(worktreePath, { stamp, result })
    return result
  }

  async function resolveForWorkspace(workspaceId, worktreePath, profile, signal) {
    const env = resolveSapEnvironment(profile)
    const key = policyStateKey(workspaceId)
    return serial(key, async () => {
      const persisted = await loadPersistedState(workspaceId)
      const local = await readLocalPolicyFile(worktreePath, signal)
      const baseline = persisted.highWaterPolicy

      let effectivePolicy = cloneEnvPolicy(baseline)
      let pendingRelaxations = []
      if (local.present && local.parsed) {
        const merged = mergeMonotonicEnvPolicy(baseline, local.parsed, {
          approvedRelaxations: persisted.approvedRelaxations,
          sourcePath: fileName
        })
        effectivePolicy = merged.effectivePolicy
        const rejectedSet = new Set(persisted.rejectedRelaxationIds)
        pendingRelaxations = merged.blockedRelaxations.filter((item) => !rejectedSet.has(item.id))

        const newlyBlocked = pendingRelaxations.filter((item) => !loggedBlockedIds.has(`${workspaceId}:${item.id}`))
        if (newlyBlocked.length > 0) {
          for (const item of newlyBlocked) loggedBlockedIds.add(`${workspaceId}:${item.id}`)
          await audit?.record({
            actor: 'system',
            kind: 'policy',
            worktreeId: workspaceId,
            profile,
            env,
            tool: 'envPolicy',
            operation: 'envPolicy.relaxation_blocked',
            decision: 'deny',
            outcome: 'denied',
            durationMs: 0,
            errorCode: 'ENV_POLICY_DENIED',
            errorMessage: `Заблокировано ослабление политики из ${fileName}: требуется подтверждение в UI.`,
            metadata: {
              sourcePath: fileName,
              rules: newlyBlocked.map(({ env: targetEnv, scope, key: targetKey, from, to }) => `${targetEnv}:${scope}:${targetKey}:${from}->${to}`)
            }
          })
          notifyPolicyChanged(workspaceId)
        }

        // Persist monotonic tightening high-water mark when policy tightened.
        const tightened = mergeMonotonicEnvPolicy(baseline, effectivePolicy, {
          approvedRelaxations: persisted.approvedRelaxations,
          sourcePath: fileName
        }).effectivePolicy
        if (digest(tightened) !== digest(baseline)) {
          await savePersistedState(workspaceId, {
            ...persisted,
            highWaterPolicy: tightened
          })
        }
      }

      return {
        workspaceId,
        env,
        effectivePolicy,
        sourcePath: fileName,
        localFilePresent: local.present,
        fileDigest: local.fileDigest,
        parseError: local.parseError,
        pendingRelaxations,
        approvedRelaxationCount: persisted.approvedRelaxations.length
      }
    })
  }

  async function evaluate(context, { operation, category, dryRun = false, write = false } = {}, signal) {
    const workspaceId = context?.workspace?.id ?? context?.workspaceId ?? ''
    const worktreePath = context?.workspace?.path ?? context?.path ?? ''
    const profile = context?.profile ?? context?.saved?.profile ?? null
    const status = workspaceId
      ? await resolveForWorkspace(workspaceId, worktreePath, profile, signal)
      : {
          workspaceId: '',
          env: resolveSapEnvironment(profile),
          effectivePolicy: cloneEnvPolicy(DEFAULT_ENV_POLICY),
          sourcePath: fileName,
          localFilePresent: false,
          fileDigest: null,
          parseError: null,
          pendingRelaxations: [],
          approvedRelaxationCount: 0
        }
    const evaluation = evaluateEnvPolicy(status.effectivePolicy, {
      env: status.env,
      profile,
      operation,
      category,
      dryRun,
      write
    })
    return { ...evaluation, status }
  }

  async function approveRelaxation({ workspaceId, relaxationId, candidateDigest, confirmed }, signal, caller) {
    guards?.operationsPanel?.(caller)
    guards?.requireConfirmation?.({ confirmed })
    const context = await ctx.active(workspaceId, false)
    await ctx.requireBoundFocus(context, signal)
    const profile = context.saved?.profile ?? null
    const env = resolveSapEnvironment(profile)
    const key = policyStateKey(context.workspace.id)
    const started = Date.now()
    const nextStatus = await serial(key, async () => {
      const persisted = await loadPersistedState(context.workspace.id)
      const local = await readLocalPolicyFile(context.workspace.path, signal)
      if (!local.present || !local.parsed) {
        throw new Error(`Файл политик ${fileName} отсутствует или содержит ошибки.`)
      }
      const merged = mergeMonotonicEnvPolicy(persisted.highWaterPolicy, local.parsed, {
        approvedRelaxations: persisted.approvedRelaxations,
        sourcePath: fileName
      })
      const matches = merged.blockedRelaxations.filter((item) => {
        if (candidateDigest && item.candidateDigest !== candidateDigest) return false
        if (relaxationId) return item.id === relaxationId
        return true
      })
      if (!matches.length) {
        throw new Error('Ожидающее подтверждения ослабление политики больше не актуально.')
      }
      const approvedAt = new Date().toISOString()
      const approvedRelaxations = [
        ...persisted.approvedRelaxations.filter((item) => !matches.some((entry) => entry.id === item.id)),
        ...matches.map((item) => ({ ...item, approvedAt }))
      ]
      const updatedMerge = mergeMonotonicEnvPolicy(persisted.highWaterPolicy, local.parsed, {
        approvedRelaxations,
        sourcePath: fileName
      })
      const rejectedRelaxationIds = persisted.rejectedRelaxationIds.filter((id) => !matches.some((entry) => entry.id === id))
      await savePersistedState(context.workspace.id, {
        schemaVersion: ENV_POLICY_SCHEMA_VERSION,
        highWaterPolicy: updatedMerge.effectivePolicy,
        approvedRelaxations,
        rejectedRelaxationIds
      })
      await audit?.record({
        actor: 'user',
        kind: 'policy',
        threadId: caller?.threadId ?? null,
        worktreeId: context.workspace.id,
        profile,
        env,
        tool: 'sap.policy.approveRelaxation',
        operation: 'sap.policy.approveRelaxation',
        decision: 'confirm',
        outcome: 'confirmed',
        durationMs: Date.now() - started,
        metadata: {
          approvedCount: matches.length,
          rules: matches.map(({ env: targetEnv, scope, key: targetKey, from, to }) => `${targetEnv}:${scope}:${targetKey}:${from}->${to}`)
        }
      })
      return {
        workspaceId: context.workspace.id,
        env,
        effectivePolicy: updatedMerge.effectivePolicy,
        sourcePath: fileName,
        localFilePresent: true,
        fileDigest: local.fileDigest,
        parseError: null,
        pendingRelaxations: updatedMerge.blockedRelaxations.filter((item) => !rejectedRelaxationIds.includes(item.id)),
        approvedRelaxationCount: approvedRelaxations.length
      }
    })
    notifyPolicyChanged(context.workspace.id)
    return nextStatus
  }

  async function rejectRelaxation({ workspaceId, relaxationId, candidateDigest }, signal, caller) {
    guards?.operationsPanel?.(caller)
    const context = await ctx.active(workspaceId, false)
    await ctx.requireBoundFocus(context, signal)
    const profile = context.saved?.profile ?? null
    const env = resolveSapEnvironment(profile)
    const key = policyStateKey(context.workspace.id)
    const started = Date.now()
    const nextStatus = await serial(key, async () => {
      const persisted = await loadPersistedState(context.workspace.id)
      const local = await readLocalPolicyFile(context.workspace.path, signal)
      const merged = local.present && local.parsed
        ? mergeMonotonicEnvPolicy(persisted.highWaterPolicy, local.parsed, {
            approvedRelaxations: persisted.approvedRelaxations,
            sourcePath: fileName
          })
        : { effectivePolicy: persisted.highWaterPolicy, blockedRelaxations: [] }
      const matches = merged.blockedRelaxations.filter((item) => {
        if (candidateDigest && item.candidateDigest !== candidateDigest) return false
        if (relaxationId) return item.id === relaxationId
        return true
      })
      const rejectedRelaxationIds = [...new Set([...persisted.rejectedRelaxationIds, ...matches.map((item) => item.id)])]
      await savePersistedState(context.workspace.id, {
        ...persisted,
        rejectedRelaxationIds
      })
      await audit?.record({
        actor: 'user',
        kind: 'policy',
        threadId: caller?.threadId ?? null,
        worktreeId: context.workspace.id,
        profile,
        env,
        tool: 'sap.policy.rejectRelaxation',
        operation: 'sap.policy.rejectRelaxation',
        decision: 'deny',
        outcome: 'dismissed',
        durationMs: Date.now() - started,
        metadata: {
          rejectedCount: matches.length,
          rules: matches.map(({ env: targetEnv, scope, key: targetKey, from, to }) => `${targetEnv}:${scope}:${targetKey}:${from}->${to}`)
        }
      })
      return {
        workspaceId: context.workspace.id,
        env,
        effectivePolicy: merged.effectivePolicy,
        sourcePath: fileName,
        localFilePresent: local.present,
        fileDigest: local.fileDigest,
        parseError: local.parseError,
        pendingRelaxations: merged.blockedRelaxations.filter((item) => !rejectedRelaxationIds.includes(item.id)),
        approvedRelaxationCount: persisted.approvedRelaxations.length
      }
    })
    notifyPolicyChanged(context.workspace.id)
    return nextStatus
  }

  if (typeof handle === 'function') {
    handle('sap.policy.status', async ({ workspaceId }, signal) => {
      const context = await ctx.active(workspaceId, false)
      return resolveForWorkspace(context.workspace.id, context.workspace.path, context.saved?.profile, signal)
    })
    handle('sap.policy.approveRelaxation', (input, signal, caller) => approveRelaxation(input, signal, caller), true)
    handle('sap.policy.rejectRelaxation', (input, signal, caller) => rejectRelaxation(input, signal, caller), true)
  }

  return {
    resolveForWorkspace,
    evaluate,
    approveRelaxation,
    rejectRelaxation,
    resetWorkspace(workspaceId) {
      fileCache.clear()
      queues.delete(policyStateKey(workspaceId))
    }
  }
}
