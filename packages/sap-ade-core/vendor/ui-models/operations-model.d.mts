export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = { [key: string]: JsonValue }

export type Schema = {
  type?: string | string[]
  properties?: Record<string, Schema>
  required?: string[]
  enum?: JsonValue[]
  default?: JsonValue
  description?: string
  maxLength?: number
}

export type Tool = {
  name: string
  description: string
  inputSchema: Schema
  annotations?: { readOnlyHint?: boolean }
}

export type Profile = { id?: string; system: string; client: string; label?: string }
export type Workspace = { workspaceId: string; profile: Profile }
export type StepState = 'pending' | 'submitted' | 'confirmed' | 'failed_preflight' | 'unknown' | 'unattempted'

export type DiffStats = {
  added: number
  deleted: number
  status?: 'added' | 'modified' | 'deleted'
  fileCount?: number
}

export type BatchStep = {
  index: number
  id?: string
  name: string
  state: StepState
  tier?: number
  tierLabel?: string
  target: { type: string; name: string } | null
  transport: string | null
  expectedEtag?: string | null
  packageName?: string | null
  syntaxMode: 'verified_at_preflight' | 'deferred_upstream' | 'backend_post_write'
  diffStats?: DiffStats
  dependsOn?: string[]
  deferredSyntax?: { errorCount: number; lines: number[] } | null
  error?: JsonValue
  result?: JsonValue
}

export type Plan = {
  id: string
  kind?: 'batch'
  name: string
  state: 'pending' | 'submitted' | 'confirmed' | 'unknown' | 'dismissed' | 'partial_stopped'
  preview: JsonValue
  result?: JsonValue
  error?: JsonValue
  reconciliation?: JsonValue
  recoveryArgsFileRequired?: boolean
  createdAt?: string
  updatedAt?: string
  summary?: JsonValue
  diffStats?: DiffStats
  steps?: BatchStep[]
  failedStepIndex?: number | null
  uncertainStepIndex?: number | null
  destructiveWarning?: string
  canPrepareRemaining?: boolean
  scope?: { workspaceId: string; profileId?: string; system?: string; client?: string }
}

export type BatchPlan = Plan & { kind: 'batch'; steps: BatchStep[] }

export type RecoveryPlan = Plan & {
  orphaned: boolean
  routeProven: boolean
  recoveryArgsFileRequired?: boolean
  scope: { workspaceId: string }
  summary: JsonValue
}

export type RecoveryReview = { token: string | null; reads: JsonValue; comparison?: JsonValue }
export type Draft = { name: string; values: Record<string, string>; fromFile: boolean; path: string }

export declare const planOutcomes: Readonly<Record<Plan['state'], { label: string; tone: string }>>

export declare function batchStepAfter(step: BatchStep, steps: BatchStep[]): string | undefined

export declare function batchStepStatus(step: BatchStep, steps: BatchStep[]): string

export declare function batchTransport(plan: Plan): string | undefined

export declare function proposalSummary(plan: Plan): { title?: string; description?: string }

export declare function objectCountRu(count: number): string

export declare function formatTransportLine(transport: string | undefined, name?: string): string | undefined

export declare function operationName(name: string): string

export declare function fieldName(name: string): string

export declare function asJsonObject(value: JsonValue | undefined): JsonObject | undefined

export declare function isReadTool(tool: Tool): boolean

export declare function fieldKind(schema: Schema): string

export declare function buildArgumentInput(tool: Tool, current: Draft): JsonObject

export declare function hasDeferredDiff(value: JsonValue | undefined): boolean

export declare function paginateCode(code: string): string[]

export declare function splitOperationPayload(
  data: JsonValue
): { diff: string; removedColumns: string[]; summary: JsonValue }

export declare function profileName(profile: Profile): string

export declare const destructiveOperations: ReadonlySet<string>

export declare function destructiveImpact(plan: Plan): {
  destructive: boolean
  whereUsed: number | null
  tableHasRows: boolean | null
  tableUnverified: boolean
}

export declare function planTransport(plan: Plan): string

export declare function planDescription(plan: Plan): string

export { relativeTimeRu } from './relative-time.mjs'
