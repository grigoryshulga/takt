import type {
  AuditEvent, AuditQuery, AuditQueryResult, AuditSink, CorePathsConfig, EnvPolicyCategory, EnvPolicyConfig,
  EnvPolicyDecision, EnvPolicyStatus, FocusedWorkspaceContext, PendingPolicyRelaxation, SapAdeCoreInstance,
  SapAdeCoreOptions, SapEnvironment, WorkspaceRef
} from './ports.js'

export type {
  AuditCtsReceipt, AuditEvent, AuditEventKind, AuditEventOutcome, AuditQuery, AuditQueryResult, AuditSink,
  AuditTargetRef, CorePathsConfig, EnvPolicyCategory, EnvPolicyConfig, EnvPolicyDecision, EnvPolicyRuleSet,
  EnvPolicyStatus, FocusedWorkspaceContext, OperationProgressEvent, OperationProgressKind,
  OperationProgressPhase, OperationProgressState, OperationProgressStepState, PendingPolicyRelaxation,
  SapAdeCoreInstance, SapAdeCoreOptions, SapAdePorts, SapEnvironment, SapUiTopic, WorkspaceRef
} from './ports.js'

export declare const coreVersion: string
export declare const AUDIT_EVENT_SCHEMA_VERSION: 1
export declare const ENV_POLICY_SCHEMA_VERSION: 1
export declare const DEFAULT_ENV_POLICY: EnvPolicyConfig

export declare function createSapAdeCore(options: SapAdeCoreOptions & {
  readonly mcpLauncher?: string
}): SapAdeCoreInstance

export declare function reviewOutcomeState(state: string): 'confirmed' | 'partial_stopped' | 'unknown'

export declare function storageKey(id: string): string

export declare function findFocusedWorkspace(
  catalog: { readonly workspaces: readonly WorkspaceRef[]; readonly truncated: boolean },
  current: FocusedWorkspaceContext | null | undefined,
  resolveHost?: (context: FocusedWorkspaceContext | null | undefined) => string | undefined
): WorkspaceRef | null

export declare function resolveSapEnvironment(profile: Record<string, unknown> | null | undefined): SapEnvironment
export declare function operationPolicyCategory(
  name: string,
  options?: { readonly dryRun?: boolean; readonly write?: boolean }
): EnvPolicyCategory
export declare function parseEnvPolicyConfig(raw: unknown): EnvPolicyConfig
export declare function mergeMonotonicEnvPolicy(
  baseline?: EnvPolicyConfig,
  candidate?: unknown,
  options?: {
    readonly approvedRelaxations?: readonly PendingPolicyRelaxation[]
    readonly sourcePath?: string
    readonly detectedAt?: string
  }
): {
  readonly effectivePolicy: EnvPolicyConfig
  readonly blockedRelaxations: readonly PendingPolicyRelaxation[]
  readonly candidateDigest: string | null
}
export declare function evaluateEnvPolicy(
  policy: EnvPolicyConfig | null | undefined,
  options: {
    readonly env?: SapEnvironment
    readonly profile?: Record<string, unknown> | null
    readonly operation?: string
    readonly category?: EnvPolicyCategory
    readonly dryRun?: boolean
    readonly write?: boolean
  }
): {
  readonly env: SapEnvironment
  readonly category: EnvPolicyCategory
  readonly decision: EnvPolicyDecision
  readonly writeDecision: EnvPolicyDecision
  readonly operation: string | null
}
export declare function sanitizeAuditEvent(
  draft: Partial<AuditEvent> & Record<string, unknown>,
  options?: { readonly credentials?: { readonly user?: string; readonly password?: string }; readonly extraSecrets?: readonly string[] }
): AuditEvent
export declare function createStorageAuditSink(options: { readonly storage: unknown; readonly stream?: string }): AuditSink & {
  readLines(options?: { readonly maxLines?: number }): Promise<string[]>
}
export declare function createCompositeAuditSink(
  sinks?: readonly AuditSink[],
  options?: { readonly onError?: (sink: AuditSink, cause: unknown) => void }
): AuditSink & { add(sink: AuditSink): () => void }
export declare function createAuditLogger(options: {
  readonly storage: unknown
  readonly sinks?: readonly AuditSink[]
  readonly stream?: string
  readonly onEvent?: (event: AuditEvent) => void
  readonly log?: (message: string) => void
}): {
  record(draft: Partial<AuditEvent> & Record<string, unknown>, options?: { readonly credentials?: unknown; readonly extraSecrets?: readonly string[] }): Promise<AuditEvent>
  query(filter?: AuditQuery): Promise<AuditQueryResult>
  linkProposalThread(proposalId: string, threadId: string): Promise<void>
  resolveProposalThread(proposalId: string): Promise<string | null>
  registerSink(sink: AuditSink): () => void
  flush(): Promise<void>
  dispose(): Promise<void>
}

export declare const DEFAULT_CORE_CONFIG: CorePathsConfig
export declare const ORCA_COMPAT_CONFIG: CorePathsConfig
export declare function resolveCoreConfig(overrides?: Partial<CorePathsConfig>): CorePathsConfig
