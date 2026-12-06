import type { BatchPlan, Plan, RecoveryPlan } from './operations-model.mjs'
import type { AgentReview, AgentTransport, TransportCreation } from './panel-types.mjs'

export type OperationProgressStepState =
  | 'pending'
  | 'running'
  | 'confirmed'
  | 'failed_preflight'
  | 'unknown'
  | 'unattempted'

export type OperationProgressEvent = {
  workspaceId: string
  planId: string
  kind: 'operation' | 'batch' | 'method' | 'source'
  phase: 'starting' | 'step_running' | 'step_done' | 'step_failed' | 'step_unknown' | 'settled'
  state: 'submitting' | 'confirmed' | 'partial_stopped' | 'unknown' | 'error'
  stepIndex: number
  totalSteps: number
  objectName?: string
  objectType?: string
  stepStates?: OperationProgressStepState[]
  pct: number
  task?: string | null
  errorMessage?: string
}

export type UnifiedApprovalKind =
  | 'batch'
  | 'operation'
  | 'agent_review'
  | 'agent_transport'
  | 'transport_recovery'

export type ConfirmedReceipt = {
  id: string
  kind: UnifiedApprovalKind
  title: string
  subtitle: string
  task: string | null
  count: number
  confirmedAt: number
  expiresAt: number
  secondsLeft: number
}

export type UnifiedApprovalItem =
  | { kind: 'batch'; id: string; plan: BatchPlan | RecoveryPlan; orphaned?: boolean; routeProven?: boolean }
  | { kind: 'operation'; id: string; plan: Plan | RecoveryPlan; orphaned?: boolean; routeProven?: boolean }
  | { kind: 'agent_review'; id: string; request: AgentReview }
  | { kind: 'agent_transport'; id: string; proposal: AgentTransport }
  | { kind: 'transport_recovery'; id: 'transport-creation'; attempt: TransportCreation }

export declare function isRouteBlocking(item: UnifiedApprovalItem): boolean

export declare function hasRouteBlocker(items: readonly UnifiedApprovalItem[]): boolean

export declare function sortApprovalQueue(items: readonly UnifiedApprovalItem[]): UnifiedApprovalItem[]

export declare function shortTransportCode(
  planOrItem: UnifiedApprovalItem | Plan | AgentReview | { summary?: unknown; preview?: unknown; transport?: string | null }
): string | null

export declare function approvalItemTitle(item: UnifiedApprovalItem): { title: string; subtitle: string }

export declare function matchesApprovalFilter(item: UnifiedApprovalItem, query: string): boolean

export declare function cardMetaParts(
  item: UnifiedApprovalItem,
  nowMs?: number
): { transport: string | null; added: number | null; deleted: number | null; age: string | null }

export declare function computeSubmittingPipeline(
  plan: BatchPlan,
  progress?: OperationProgressEvent
): {
  doneCount: number
  total: number
  prevStepLabel: string | null
  activeStepLabel: string
  activeIndex: number
  remainingAfter: number
  pct: number
}

export declare function computePartialStoppedBoundary(plan: BatchPlan): {
  failedIndex: number
  doneText: string | null
  failedText: string
  errorMessage: string
  skippedText: string | null
  remainingCount: number
}

export declare function extractConfirmedTask(plan: Plan | Record<string, unknown>): string | null
