import { createCallerGuard } from '../sap/review-provenance.mjs'
import { safeError } from '../sap/sap-route.mjs'

// The editor and the panels share one review outcome vocabulary. Anything the
// backend cannot prove stays "unknown" so the developer reconciles it manually.
export function reviewOutcomeState(state) {
  return state === 'confirmed' ? 'confirmed' : state === 'partial_stopped' ? 'partial_stopped' : 'unknown'
}

// Panel mutations that touch shared state run one after another. The queue
// survives failed actions and publishes the settled status afterwards.
export function createMutationQueue(onSettled = () => {}) {
  let mutation = Promise.resolve()
  function serialize(action) {
    const result = mutation.then(action)
    mutation = result.then(() => undefined, () => undefined)
    void mutation.then(onSettled)
    return result
  }
  return serialize
}

// Wraps every panel handler in the { data } / { error } envelope, honours the
// caller AbortSignal, and keeps the stateful Diff SAP error contract.
export function createRpcRegistrar({ ui, serialize }) {
  const methods = []
  function handle(name, action, serial = false, stateful = false) {
    methods.push(name)
    ui.handleRpc(name, async (input, context = {}) => {
      const perform = async () => {
        try {
          context.signal?.throwIfAborted()
          const value = await action(input ?? {}, context.signal, context.caller)
          return { data: value === undefined ? null : value }
        } catch (error) {
          if (stateful) return { data: { state: error?.reviewState ?? 'error', message: safeError(error) } }
          return { error: safeError(error) }
        }
      }
      return serial ? serialize(perform) : perform()
    })
  }
  return { handle, methods }
}

// Confirmation RPCs are scoped to one host surface. A caller from any other
// panel or editor frame is rejected before any SAP mutation runs.
export function createCallerGuards(hostName = 'Orca') {
  const guard = createCallerGuard(hostName)
  return {
    sapPanel: (caller) => guard(caller, 'panel', 'sap'),
    repositoryPanel: (caller) => guard(caller, 'panel', 'sap', 'repository', 'operations'),
    operationsPanel: (caller) => guard(caller, 'panel', 'sap', 'operations'),
    diffEditor: (caller) => guard(caller, 'editor', 'sap-diff'),
    editorGuard: (caller, contributionId) => guard(caller, 'editor', contributionId),
    requireConfirmation({ confirmed }) {
      if (confirmed !== true) throw new Error(`Подтвердите действие в ${hostName}.`)
    },
    requireCompleteReview(review) {
      if (!review.canApprove) throw new Error('Подтверждение для неполного сравнения недоступно.')
    }
  }
}
