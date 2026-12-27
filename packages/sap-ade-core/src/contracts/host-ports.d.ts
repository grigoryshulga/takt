// Hand-written host-port interfaces and TS-only RPC envelope/event/param types.
// Wire DTO structs and enums are generated into ./rpc-types.generated.d.ts by sidecar/cmd/gen-ts-rpc.

import type {
  AuditEvent,
  AuditQuery,
  AuditQueryResult,
  BugReportComponent,
  BugReportDraft,
  BugReportErrorCode,
  BugReportMetadata,
  BugReportSeverity,
  BugReportStatus,
  BugReportTransportKind,
  BugReportingMode,
  CreateWorktreeInput,
  FocusedWorkspaceContext,
  McpToolCallResult,
  McpToolDescriptor,
  OpenSapViewInput,
  RpcCaller,
  SapAtcFinding,
  SapAtcSummary,
  SapBackgroundJob,
  SapBinding,
  SapDatasetComposeAggregation,
  SapDatasetComposeComputedColumn,
  SapDatasetComposeFilter,
  SapDatasetComposeHaving,
  SapDatasetComposeJoin,
  SapDatasetComposeOrderBy,
  SapDatasetComposeSelectItem,
  SapDatasetComposeSource,
  SapDatasetInFilter,
  SapDatasetQueryRef,
  SapJobKind,
  SapJobStatus,
  SapPrActor,
  SapPrCheck,
  SapPrComment,
  SapPrCommit,
  SapPrPostAtcResult,
  SapPrReconcileReport,
  SapPrReviewInlineComment,
  SapPrStatus,
  SapPrStepsView,
  SapPrThread,
  SapPullRequest,
  SapUIDatasetAggregateMetric,
  SapUIDatasetFilter,
  SapUnitSummary,
  SapUnitTestClass,
  SecretProtectionStatus,
  StatusBarItemUpdate,
} from "./rpc-types.generated.js";

export interface WorkspaceRef {
  readonly id: string;
  readonly kind: "worktree" | "repo" | "folder" | "remote" | string;
  readonly path?: string;
  readonly hostId?: "local" | string;
  readonly projectId?: string;
  readonly name?: string;
  readonly displayName?: string;
  readonly branch?: string | null;
}

export interface ProjectRef {
  readonly id: string;
  readonly name?: string;
  readonly path?: string;
  readonly kind?: "git" | string;
  readonly hostId?: "local" | string;
  readonly hidden?: boolean;
  readonly defaultBranch?: string;
}

export type SapEnvironment = "DEV" | "DEV_DATA" | "SAND" | "TEST" | "PRD";

/** Canonical 3-stage STMS transport route environments (DEV -> TEST -> PRD; DEV_DATA and SAND are never STMS stages). */
export type SapStmsEnvironment = "DEV" | "TEST" | "PRD";

export type SapResolvedEnvironment = SapEnvironment | "UNKNOWN";

export type SapLandscapeAccessMode = "read-write" | "read-only" | "restricted";

export type SapLandscapeCapabilityKey = "st22Dumps" | "stmsStatus" | "se16Read" | "readSource";

export type SapLandscapeErrorCode =
  | "ENV_POLICY_DENIED"
  | "LANDSCAPE_WRITE_FORBIDDEN"
  | "LANDSCAPE_CAPABILITY_DENIED"
  | "LANDSCAPE_ENV_NOT_CONFIGURED"
  | "LANDSCAPE_ENV_UNKNOWN";

export interface TargetEnvParam {
  readonly targetEnv?: SapEnvironment;
}

export type SapAtcPriority = "P1" | "P2" | "P3";

export type SapAtcScopeKind = "object" | "package" | "transport";

export type SapAtcGateMode = "off" | "warn" | "block";

export type SapAtcGateThreshold = "off" | "p1" | "p2" | "p3";

export type SapAtcGateAction = "warn" | "block";

export type SapAtcErrorCode = "ATC_GATE_BLOCKED" | "SAP_ATC_UNAVAILABLE";

export interface SapAtcVariantsParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
}

export interface SapAtcCheckParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly package?: string;
  readonly trkorr?: string;
  readonly checkVariant?: string;
  readonly priorities?: readonly SapAtcPriority[];
  readonly maxPriority?: 1 | 2 | 3 | SapAtcPriority;
}

export interface SapAtcGateTarget {
  readonly kind: SapAtcScopeKind;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly package?: string;
  readonly trkorr?: string;
}

export interface SapAtcGateResult {
  readonly mode: SapAtcGateMode;
  readonly threshold?: SapAtcGateThreshold;
  readonly action?: SapAtcGateAction;
  readonly status: "passed" | "warn" | "blocked";
  readonly variant: string;
  readonly env: SapEnvironment;
  readonly summary: SapAtcSummary;
  readonly findings: readonly SapAtcFinding[];
  readonly p1Findings?: readonly SapAtcFinding[];
  readonly violatingFindings?: readonly SapAtcFinding[];
  readonly warning?: string;
  readonly checkedAt?: string;
  readonly targets?: readonly SapAtcGateTarget[];
}

export type SapNavigationResolveSource = "definition" | "ddic" | "none";

export type SapNavigationOutlineKind =
  | "class"
  | "interface"
  | "method"
  | "attribute"
  | "constant"
  | "type"
  | "event"
  | "alias"
  | "form"
  | "variable"
  | "include"
  | "function"
  | "program"
  | "unknown";

export type SapNavigationOutlineVisibility = "PUBLIC" | "PROTECTED" | "PRIVATE";

export type SapLockOwnership = "none" | "own_sap_gui" | "foreign";

export type SapCompareEnvsObjectType =
  | "CLASS"
  | "CLAS"
  | "INTERFACE"
  | "INTF"
  | "REPORT"
  | "PROG"
  | "INCLUDE"
  | "INCL"
  | "FUNCTION"
  | "FUNC";

export type SapCompareEnvsCanonicalObjectType =
  | "CLASS"
  | "INTERFACE"
  | "REPORT"
  | "INCLUDE"
  | "FUNCTION";

export type SapUnitTestStatus = "passed" | "failed" | "skipped";

export interface SapUnitRunResult {
  readonly type: string;
  readonly name: string;
  readonly passed: boolean | null;
  readonly testsFound: boolean;
  readonly failureCount: number;
  readonly details: readonly string[];
  readonly warning: string | null;
  readonly message: string | null;
  readonly status: number | null;
  readonly runMode: string;
  readonly executedMethods?: number | null;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly summary: SapUnitSummary;
  readonly testClasses: readonly SapUnitTestClass[];
}

export type EnvPolicyDecision = "allow" | "confirm" | "deny";

export type EnvPolicyCategory = "read" | "dryRun" | "local" | "write" | "cts" | "destructive";

export type AuditEventKind =
  | "read"
  | "preflight"
  | "dry_run"
  | "propose"
  | "confirm"
  | "dismiss"
  | "publish"
  | "cts"
  | "policy";

export type AuditEventOutcome =
  | "ok"
  | "denied"
  | "error"
  | "confirmed"
  | "dismissed"
  | "pending"
  | "unknown"
  | "partial_stopped"
  | "superseded"
  | "failed_preflight"
  | "dry_run";

/** Extensible sink contract for durable local JSONL storage and optional corporate telemetry. */
export interface AuditSink {
  readonly name: string;
  append(event: AuditEvent): Promise<void> | void;
  flush?(): Promise<void> | void;
  dispose?(): Promise<void> | void;
}

/** 1. Persistent KV store for bindings, operation/upload journals, package caches, and preferences. */
export interface StoragePort {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set<T = unknown>(key: string, value: T): Promise<void>;
  delete?(key: string): Promise<void | boolean>;
  keys(): Promise<string[]>;
  /** Optional append-only line log (e.g. `audit.jsonl`) persisted alongside KV storage. */
  appendLine?(stream: string, line: string): Promise<void>;
  readLines?(stream: string, options?: { readonly maxLines?: number }): Promise<string[]>;
  readonly limits?: {
    readonly maxKeys?: number;
    readonly maxValueBytes?: number;
    readonly maxTotalBytes?: number;
  };
}

/** 2. Protected credential store for SAP profile logins (`sap-login-<uuid>`). */
export interface SecretStorePort {
  protectionStatus(): Promise<SecretProtectionStatus>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<{ readonly ok: boolean; readonly error?: string }>;
  delete(key: string): Promise<{ readonly ok: boolean; readonly error?: string }>;
}

/** 3. Host plugin/module settings (`agentMcp`, `executable`, legacy `profiles` JSON). */
export interface SettingsPort {
  readonly supportsWatch?: boolean;
  get<T = unknown>(key: string): Promise<T | undefined>;
  getAll(): Promise<Record<string, unknown>>;
  set(key: string, value: unknown): Promise<void>;
  onDidChange(listener: (event: { readonly key: string }) => void): () => void;
}

/** 4. Project & Git worktree registry + active GUI focus verification (ADR-0002, ADR-0003). */
export interface WorkspacePort {
  listProjects(): Promise<{
    readonly projects: readonly ProjectRef[];
    readonly truncated: boolean;
  }>;
  listWorkspaces(): Promise<{
    readonly workspaces: readonly WorkspaceRef[];
    readonly truncated: boolean;
  }>;
  readFocusedContext(): Promise<FocusedWorkspaceContext | null>;
  /** Extract hostId when encoded inside host-specific workspaceId (e.g. Orca `identity:wt2:<host>:<id>`). */
  resolveWorkspaceHost?(context: FocusedWorkspaceContext | null | undefined): string | undefined;
  createWorktree(input: CreateWorktreeInput): Promise<{ readonly workspaceId: string }>;
  openWorkspace(workspaceId: string): Promise<boolean>;
  onWorkspaceChanged(
    listener: (event?: { readonly workspaceId?: string }) => unknown | Promise<unknown>,
  ): () => void;
  onWorkspaceRemoved(
    listener: (event: {
      readonly workspaceId?: string;
      readonly workspaceListId?: string;
    }) => unknown | Promise<unknown>,
  ): () => void;
}

export interface RpcContext {
  readonly signal?: AbortSignal;
  readonly caller?: RpcCaller;
}

export type RpcEnvelope<T = unknown> =
  | { readonly data: T; readonly error?: never }
  | { readonly error: string; readonly data?: never };

export type SapUiTopic =
  | "sap.operations.changed"
  | "sap.operations.progress"
  | "sap.binding.changed"
  | "sap.agent.changed"
  | "sap.navigation"
  | "sap.audit.changed"
  | "sap.policy.changed"
  | "sap.collision.ownershipChanged"
  | "sap.bugReport.pending"
  | "sap.bugReport.updated"
  | "sap.bugReport.submitted"
  | "sap.job.changed"
  | "sap.pr.changed"
  | "sap.pr.mergeProgress"
  | "sap.pr.reviewSubmitted";

export type BranchOverlapSeverity = "warning" | "error";

export type BranchOverlapTransition = "claimed" | "released";

export type BranchOverlapReason = "batch_prepared" | "published" | "cancelled";

export interface BranchOverlapOwnerMetadata {
  readonly ownerThreadId?: string;
  readonly ownerWorkspaceId?: string;
  readonly ownerWorktreePath?: string;
  readonly ownerBatchId?: string;
  readonly ownerDisplayRef?: string;
  readonly ownerBranch?: string;
  readonly ownerName?: string;
}

export type OperationProgressKind = "operation" | "batch" | "method" | "source";

export type OperationProgressStepState =
  | "pending"
  | "running"
  | "confirmed"
  | "failed_preflight"
  | "unknown"
  | "unattempted";

export type OperationProgressPhase =
  | "starting"
  | "step_running"
  | "step_done"
  | "step_failed"
  | "step_unknown"
  | "settled";

export type PlanState =
  | "pending"
  | "submitted"
  | "confirmed"
  | "failed_preflight"
  | "unknown"
  | "dismissed"
  | "partial_stopped"
  | "superseded";

export type OperationProgressState =
  | "submitting"
  | "confirmed"
  | "partial_stopped"
  | "unknown"
  | "error";

/** 5. Bidirectional UI bridge: RPC registration, push topics, notifications, status bar, commands, panel focus. */
export interface UiBridgePort {
  handleRpc(
    method: string,
    handler: (input: unknown, ctx: RpcContext) => Promise<RpcEnvelope>,
  ): void;
  postEvent(topic: SapUiTopic, payload: Record<string, unknown>): void;
  notify(input: {
    readonly title: string;
    readonly body?: string;
    readonly tone?: "info" | "warning" | "error" | "success";
  }): Promise<void>;
  updateStatusBar?(
    items: readonly StatusBarItemUpdate[],
  ): Promise<{ readonly allSucceeded: boolean }>;
  registerCommand?(
    name: string,
    handler: (args: unknown, ctx: { readonly signal?: AbortSignal }) => Promise<unknown>,
  ): void;
  openPanel?(
    panel: "sap" | "repository" | "operations",
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly opened: boolean }>;
}

/** 6. Opening local ABAP files and SAP comparison/inspector/table/history views (ADR-0004). */
export interface EditorHostPort {
  openLocalFile(
    workspaceId: string,
    relativePath: string,
    options?: { readonly readonly?: boolean },
  ): Promise<{ readonly opened: boolean }>;
  openSapView(input: OpenSapViewInput): Promise<{ readonly opened: boolean }>;
}

/** 7. Structured host logging and internal domain event bus. */
export interface EventBusPort {
  emit(event: string, payload?: unknown): void;
  on(event: string, listener: (payload: unknown) => void): () => void;
  log(message: string, meta?: Record<string, unknown>): void;
}

export interface SapAdePorts {
  readonly storage: StoragePort;
  readonly secrets: SecretStorePort;
  readonly settings: SettingsPort;
  readonly workspace: WorkspacePort;
  readonly ui: UiBridgePort;
  readonly events: EventBusPort;
  readonly editor: EditorHostPort;
}

export type SapAdeMcpRoleProfile = "full" | "read-only" | "abap-author" | "cts-ops";

export type McpRoleProfile = SapAdeMcpRoleProfile;

export interface McpToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

export type SapAdeAgentToolDefinition = McpToolDescriptor;

export type StructuredContentTruncationReason =
  | "structured_content_limit_exceeded"
  | "frame_size_limit";

export interface CorePathsConfig {
  readonly hostName: string;
  readonly mcpServerName: string;
  readonly diffDirectory: string;
  readonly historyDirectory: string;
  readonly viewDirectory: string;
  readonly contextDirectory: string;
  readonly contextSpillThresholdBytes: number;
  readonly contextSpillMaxFiles: number;
  readonly contextSpillMaxAgeMs: number;
  readonly mcpRoleProfile: SapAdeMcpRoleProfile;
  readonly publicationGitSubdir: string;
  readonly legacyPublicationGitSubdirs: readonly string[];
  readonly credentialSnapshotDirName: string;
  readonly credentialRedactionMarkers: readonly string[];
  readonly hiddenWorktreePrefixes: readonly string[];
  readonly rollbackExcludedDirs: readonly string[];
  readonly tempPrefixes: {
    readonly diff: string;
    readonly merge3: string;
  };
  readonly mcpUnixDirPrefix: string;
  readonly mcpDirectory?: string;
  readonly mcpWindowsPipePrefix: string;
  readonly mcpWindowsPipeFlag: "--sap-ade-pipe" | "--orca-worktrees-pipe";
  readonly adapterBinDir?: string;
  readonly auditLogFile?: string;
  readonly policyFileName?: string;
}

export interface SapAdeCoreOptions {
  readonly ports: SapAdePorts;
  readonly config?: Partial<CorePathsConfig>;
  readonly auditSinks?: readonly AuditSink[];
}

export interface SapAdeCoreInstance {
  /** Resolves once the Go sidecar host session finishes initialization. */
  readonly ready: Promise<unknown>;
  /** Registered RPC method names advertised by `initialize.rpcManifest`. */
  readonly rpcMethods: readonly string[];
  /** Audit log query and extensible corporate telemetry sink registration. */
  readonly audit?: {
    query(filter?: AuditQuery): Promise<AuditQueryResult>;
    registerSink(sink: AuditSink): () => void;
  };
  /** Agent MCP actions (`open`, `call`, `timeoutMs`) for HTTP/SSE or custom IPC embedding. */
  readonly agentMcp: {
    open(
      worktreeRoot: string,
      meta?: { readonly threadId?: string },
    ): Promise<{
      path: string;
      workspaceId: string;
      profile: Record<string, unknown> | null;
      threadId?: string | null;
    }>;
    call(
      scope: unknown,
      tool: string,
      input: Record<string, unknown>,
      signal: AbortSignal,
    ): Promise<unknown>;
    timeoutMs(scope?: unknown): Promise<number>;
    /** All 25 tool definitions (with inputSchema and outputSchema), optionally filtered by role profile. */
    listTools?(
      scopeOrOptions?: { readonly profile?: SapAdeMcpRoleProfile | string } | string | unknown,
    ): Promise<readonly McpToolDescriptor[]> | readonly McpToolDescriptor[];
    /** Optional configured default MCP role profile. */
    roleProfile?(
      scope?: unknown,
    ):
      | Promise<SapAdeMcpRoleProfile | string | undefined>
      | SapAdeMcpRoleProfile
      | string
      | undefined;
    /** The shared MCP result envelope formatter. */
    formatResult?(value: unknown, isError?: boolean): McpToolCallResult;
  };
  /** Tears down the Go sidecar session and unsubscribes host listeners. */
  dispose(): Promise<void>;
}

/** STMS stage state in the canonical DEV / TEST / PRD transport route. */
export type TransportStmsState = "ok" | "warning" | "error" | "pending";

/** Execution mode for `sap.package.change`. */
export type SapPackageChangeMode = "preview" | "prepare" | "execute";

/** Batch summary metadata describing DEVC-first package creation (UI макет 5.10). */
export interface PublishBatchPackageSummary {
  readonly hasPackageCreation: boolean;
  readonly createdPackages: readonly string[];
  readonly packageCreationNote?: string;
}

/** Per-step DEVC-first & package target metadata in a publish batch preview. */
export interface PublishBatchStepPackageMeta {
  readonly order: number;
  readonly tier?: number;
  readonly subTier?: string;
  readonly tierLabel?: string;
  readonly isPackageCreation: boolean;
  readonly firstStep: boolean;
  readonly autoCreated: boolean;
  readonly createdUpstream?: boolean;
  readonly targetPackage?: string;
  readonly superPackage?: string;
  readonly description?: string;
}

/** Credential storage mode advertised in a secret-free sync reference. */
export type SapSyncSecretRefMode = "stored" | "files" | "none";

/** Conflict resolution strategy for `sap.sync.importSnapshot`. */
export type SapSyncMergeStrategy = "merge" | "prefer-incoming" | "prefer-local";

/** Entity scope reported in `sap.sync.importSnapshot` change/skip/conflict items. */
export type SapSyncScope = "settings" | "profile" | "environment" | "projectSetting" | "policy";

/** Normalized outcome status for an anonymized publish telemetry report. */
export type TelemetryPushStatus = "success" | "partial" | "failed";

/** Failure category for an anonymized tool issue report. */
export type TelemetryIssueCategory =
  | "rpc"
  | "sap_http"
  | "sidecar"
  | "publish"
  | "worktree"
  | string;

/** Input parameters for `sap.settingsSetBugReporting`. */
export interface SapSettingsSetBugReportingParams {
  readonly revision?: number;
  readonly mode: BugReportingMode;
  readonly gitlabHost?: string;
  readonly gitlabProject?: string;
  /** @deprecated Legacy HTTP proxy URL fallback. */
  readonly endpointUrl?: string;
}

/** Diagnostic status returned by `sap.bugReports.checkGlab`. */
export type BugReportCheckGlabStatus = "ok" | BugReportErrorCode;

/** UI event payload emitted on `sap.bugReport.pending`, `sap.bugReport.updated`, and `sap.bugReport.submitted`. */
export interface SapBugReportEvent {
  readonly reportId: string;
  readonly status: BugReportStatus;
  readonly mode: BugReportingMode;
  readonly fingerprint?: string;
  readonly title?: string;
  readonly component?: BugReportComponent;
  readonly severity?: BugReportSeverity;
  readonly draft?: BugReportDraft;
  readonly metadata: BugReportMetadata;
  readonly redactionsApplied?: readonly string[];
  readonly redactionCount?: number;
  readonly issueId?: number;
  readonly issueIid?: number;
  readonly issueUrl?: string;
  readonly deduplicated?: boolean;
  readonly error?: string;
  readonly errorCode?: BugReportErrorCode;
  readonly hint?: string;
  readonly reason?: string;
  readonly agentSignal?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly transportConfigured?: boolean;
  readonly transportKind?: BugReportTransportKind;
  readonly transportErrorCode?: BugReportErrorCode;
  readonly transportHint?: string;
  readonly effectiveGitlabHost?: string;
  readonly effectiveGitlabProject?: string;
}

/** Structured error codes returned by the SAP Data Engine (fetch, query, compose, benchmark, UI ops). */
export type SapDataEngineErrorCode =
  | "SAP_DATA_DEEP_TABLE_UNSUPPORTED"
  | "SAP_DATA_FIELD_TOO_WIDE"
  | "SAP_DATA_UNINDEXED_SCAN_DENIED"
  | "SAP_DATA_PRD_ROW_LIMIT_EXCEEDED"
  | "SAP_BENCHMARK_PRD_FORBIDDEN"
  | "SAP_DATA_INVALID_SQL"
  | "SAP_DATA_DATASET_NOT_FOUND"
  | "SAP_BENCHMARK_NOT_FOUND"
  | "SAP_DATA_BENCHMARK_NOT_FOUND"
  | "SAP_DATA_INVALID_ARGUMENTS"
  | "SAP_DATA_RFC_BUDGET_EXCEEDED"
  | "SAP_DATA_WHERE_TOO_LONG"
  | "SAP_DATA_QUERY_TIMEOUT"
  | "MATERIALIZE_ROW_LIMIT_EXCEEDED"
  | "CARTESIAN_EXPLOSION";

/** Input parameters for the `sap_dataset_fetch` MCP tool. */
export interface SapDatasetFetchParams extends TargetEnvParam {
  readonly table: string;
  readonly fields?: readonly string[] | string;
  readonly where?: string;
  readonly inFilter?: SapDatasetInFilter;
  readonly maxRows?: number;
  readonly refreshIndexMetadata?: boolean;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly showWidget?: boolean;
  readonly suppressWidget?: boolean;
}

/** Input parameters for the `sap_dataset_query` MCP tool. */
export interface SapDatasetQueryParams {
  readonly datasetId?: string;
  readonly datasets?: readonly SapDatasetQueryRef[];
  readonly sql: string;
  readonly limit?: number;
  readonly materialize?: boolean;
  readonly title?: string;
  readonly maxRows?: number;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly showWidget?: boolean;
  readonly suppressWidget?: boolean;
}

/** Supported declarative JOIN types in `sap_dataset_compose`. */
export type SapDatasetComposeJoinType = "inner" | "left" | "cross";

/** Supported WHERE filter operators in `sap_dataset_compose`. */
export type SapDatasetComposeFilterOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "not_in"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "is_null"
  | "not_null"
  | "between";

/** GROUP BY reference item in `sap_dataset_compose` (either `{ source?, column }` or `'alias.col'`/`'col'`). */
export type SapDatasetComposeGroupByItem =
  | string
  | {
      readonly source?: string;
      readonly column: string;
    };

/** Supported aggregate operators in `sap_dataset_compose`. */
export type SapDatasetComposeAggregationOp =
  | "count"
  | "count_distinct"
  | "sum"
  | "avg"
  | "min"
  | "max"
  | "group_concat";

/** Supported HAVING filter operators in `sap_dataset_compose`. */
export type SapDatasetComposeHavingOp =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "in"
  | "not_in"
  | "is_null"
  | "not_null";

/** Input parameters for the declarative `sap_dataset_compose` MCP tool. */
export interface SapDatasetComposeParams {
  readonly sources: readonly SapDatasetComposeSource[];
  readonly joins?: readonly SapDatasetComposeJoin[];
  readonly where?: readonly SapDatasetComposeFilter[];
  readonly select?: readonly SapDatasetComposeSelectItem[];
  readonly computedColumns?: readonly SapDatasetComposeComputedColumn[];
  readonly groupBy?: readonly SapDatasetComposeGroupByItem[];
  readonly aggregations?: readonly SapDatasetComposeAggregation[];
  readonly having?: readonly SapDatasetComposeHaving[];
  readonly orderBy?: readonly SapDatasetComposeOrderBy[];
  readonly limit?: number;
  readonly maxRows?: number;
  readonly title?: string;
  readonly materialize?: boolean;
  readonly columnLabels?: Readonly<Record<string, string>>;
  readonly showWidget?: boolean;
  readonly suppressWidget?: boolean;
}

/** Supported widget filter operators for app-only dataset tools and direct `sap.dataset.*` RPCs. */
export type SapUIDatasetFilterOp =
  | "eq"
  | "neq"
  | "contains"
  | "starts_with"
  | "ends_with"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "between"
  | "in"
  | "not_in"
  | "is_null"
  | "not_null"
  | "is_empty"
  | "is_not_empty";

/** Input parameters for the app-only `sap_ui_dataset_page` tool. */
export interface SapUIDatasetPageParams {
  readonly datasetId: string;
  readonly offset?: number;
  readonly limit?: number;
  readonly sortBy?: string;
  readonly sortDir?: "asc" | "desc";
  readonly filters?: readonly SapUIDatasetFilter[];
  readonly search?: string;
}

/** Supported metric operators for `sap_ui_dataset_aggregate`. */
export type SapUIDatasetAggregateOp = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";

/** Input parameters for the app-only `sap_ui_dataset_aggregate` tool. */
export interface SapUIDatasetAggregateParams {
  readonly datasetId: string;
  readonly groupBy?: readonly string[];
  readonly metrics: readonly SapUIDatasetAggregateMetric[];
  readonly filters?: readonly SapUIDatasetFilter[];
  readonly search?: string;
  readonly sortBy?: string;
  readonly sortDir?: "asc" | "desc";
  readonly limit?: number;
}

/** Supported export formats for `sap_ui_dataset_export`. */
export type SapUIDatasetExportFormat = "csv" | "tsv" | "json" | "xlsx";

/** Input parameters for the app-only `sap_ui_dataset_export` tool. */
export interface SapUIDatasetExportParams {
  readonly datasetId: string;
  readonly format: SapUIDatasetExportFormat;
  readonly filters?: readonly SapUIDatasetFilter[];
  readonly search?: string;
  readonly sortBy?: string;
  readonly sortDir?: "asc" | "desc";
  readonly maxBytes?: number;
  readonly columns?: readonly string[];
  readonly useLabels?: boolean;
}

/** Mode for SAP Pull Request writing style instructions. */
export type SapPrWritingStyleMode = "inherit" | "custom";

/** Input parameters for `sap.settingsSetPrWritingStyle`. */
export interface SapSettingsSetPrWritingStyleParams {
  readonly revision?: number;
  readonly mode: SapPrWritingStyleMode;
  readonly customInstructions?: string;
}

/** Host source-control writing style mode inherited when SAP mode is `"inherit"`. */
export type SapInheritedWritingStyleMode = "repo_conventions" | "conventional_commits" | "custom";

/** Host source-control writing style snapshot read from T3 Code settings. */
export interface SapInheritedWritingStyle {
  readonly mode: SapInheritedWritingStyleMode;
  readonly customInstructions: string;
  readonly followChangeRequestTemplates?: boolean;
}

/** Resolved effective PR writing style after combining SAP config with host settings. */
export interface SapEffectivePrWritingStyle {
  readonly mode: SapPrWritingStyleMode;
  readonly source: "custom" | "inherited" | "none";
  readonly instructions: string;
  readonly customInstructions: string;
  readonly inheritedMode?: SapInheritedWritingStyleMode;
}

/** Target SAP landscape environment for an SAP Pull Request (`DEV`, `TEST`, or `PRD`; never client numbers). */
export type SapPrBaseEnv = "DEV" | "TEST" | "PRD";

/** Alias for `SapPrStatus` used across source-control contracts. */
export type SapPrState = SapPrStatus;

/** Well-known check names evaluated on an SAP Pull Request. */
export type SapPrCheckName =
  | "preflight"
  | "syntax"
  | "atc"
  | "architecture"
  | "worktree_overlap"
  | "stack_dependency"
  | "transport"
  | (string & {});

/** Status of a single check on an SAP Pull Request. */
export type SapPrCheckState =
  | "pending"
  | "running"
  | "success"
  | "warning"
  | "failure"
  | "skipped"
  | "neutral"
  | "cancelled"
  | "action-required";

/** Canonical check status aligned with `takt-core` `SapPrCheckStatus`. */
export type SapPrCheckStatus =
  | "pending"
  | "action-required"
  | "success"
  | "failure"
  | "skipped"
  | "neutral"
  | "cancelled";

/** Diff side for inline SAP PR review comments. */
export type SapPrReviewSide = "left" | "right";

/** Aggregated review decision on an SAP Pull Request. */
export type SapPrReviewDecision = "approved" | "changes-requested" | "review-required";

/** Trigger origin of a post-publish ATC run. */
export type SapPrPostAtcTrigger = "auto" | "manual";

/** Input parameters for `sap.pr.postAtcRerun`. */
export interface SapPrPostAtcRerunParams extends SapPrGetParams {
  readonly variant?: string;
  readonly checkVariant?: string;
}

/** Response contract for `sap.pr.postAtcRerun`. */
export interface SapPrPostAtcRerunResult {
  readonly pr: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for `sap.publications.postAtcRerun`. */
export interface SapPublicationsPostAtcRerunParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
  readonly entryId: string;
  readonly variant?: string;
  readonly checkVariant?: string;
}

/** Response contract for `sap.publications.postAtcRerun`. */
export interface SapPublicationsPostAtcRerunResult {
  readonly postAtc: SapPrPostAtcResult;
}

/** Per-step execution status inside an SAP PR merge/prepare job. */
export type SapPrStepState =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped"
  | (string & {});

/** Review verdict submitted on an SAP Pull Request. */
export type SapPrReviewVerdict = "comment" | "approve" | "request-changes";

/** Inline review comment input attached to `sap.pr.submitReview`. */
export interface SapPrReviewInlineInput {
  readonly path: string;
  readonly line?: number;
  readonly side?: "LEFT" | "RIGHT" | SapPrReviewSide;
  readonly body: string;
  readonly position?: {
    readonly kind?: "added" | "deleted" | "context";
    readonly oldLine?: number;
    readonly newLine?: number;
    readonly side?: SapPrReviewSide;
  };
}

/** Review submission record on an SAP Pull Request. */
export interface SapPrReview {
  readonly id?: string;
  readonly verdict: SapPrReviewVerdict;
  readonly decision?: SapPrReviewDecision | string;
  readonly body?: string;
  readonly author?: SapPrActor;
  readonly commitOid?: string;
  readonly headCommitOid?: string;
  readonly createdAt?: string;
  readonly comments?: readonly SapPrReviewInlineInput[];
}

/** Timeline entry returned by `sap.pr.activity`. */
export interface SapPrActivityEntry {
  readonly id: string;
  readonly kind:
    | "commit"
    | "comment"
    | "review"
    | "thread"
    | "status"
    | "merge"
    | "reconcile"
    | (string & {});
  readonly actor?: SapPrActor | null;
  readonly author?: SapPrActor | null;
  readonly createdAt?: string;
  readonly timestamp?: string;
  readonly summary?: string;
  readonly body?: string;
  readonly commitOid?: string;
  readonly threadId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Alias aligned with `takt-core` `SapBackgroundJobKind`. */
export type SapBackgroundJobKind = SapJobKind;

/** Alias aligned with `takt-core` `SapBackgroundJobState`. */
export type SapBackgroundJobState = SapJobStatus;

/** Execution phase of a background SAP job. */
export type SapJobPhase =
  | "preflight"
  | "executing"
  | "activating"
  | "reconciling"
  | "resuming"
  | "syncing_checkpoints"
  | "checkpoint_pending"
  | "checking_atc"
  | "checking_syntax"
  | "preparing_commit"
  | (string & {});

/** Progress snapshot for a running SAP background job. */
export interface SapJobProgress {
  readonly phase: SapJobPhase;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly label: string;
  readonly pct: number;
  readonly stepStates?: readonly SapPrStepState[];
}

/** Input parameters for `sap.pr.list`. */
export interface SapPrListParams {
  readonly repository?: string;
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly state?: SapPrStatus | "all";
  readonly states?: readonly SapPrStatus[];
  readonly includeClosed?: boolean;
  readonly query?: string;
  readonly search?: string;
  readonly branch?: string;
  readonly limit?: number;
}

/** Response contract for `sap.pr.list`. */
export interface SapPrListResult {
  readonly prs: readonly SapPullRequest[];
  /** @deprecated No longer emitted by `sap.pr.list`; use `prs`. */
  readonly items?: readonly SapPullRequest[];
  /** @deprecated No longer emitted by `sap.pr.list`; use `prs`. */
  readonly pullRequests?: readonly SapPullRequest[];
  readonly total?: number;
  readonly viewer?: string | null;
  readonly truncated?: boolean;
}

/** Input parameters for `sap.pr.get`. */
export interface SapPrGetParams {
  readonly repository?: string;
  readonly profileId?: string;
  readonly prId?: string;
  readonly prNumber?: number;
  readonly number?: number;
  readonly workspaceId?: string;
  readonly includeSteps?: boolean;
}

/** Response contract for `sap.pr.get`. */
export interface SapPrGetResult {
  readonly pr: SapPullRequest;
  /** @deprecated No longer emitted by `sap.pr.get`; use `pr`. */
  readonly pullRequest?: SapPullRequest;
  readonly planStepCount?: number;
  readonly steps?: SapPrStepsView;
}

/** Input parameters for `sap.pr.activity`. */
export interface SapPrActivityParams extends SapPrGetParams {
  readonly limit?: number;
}

/** Response contract for `sap.pr.activity`. */
export interface SapPrActivityResult {
  readonly prId?: string;
  readonly prNumber?: number;
  readonly author?: SapPrActor | null;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
  readonly commits?: readonly SapPrCommit[];
  readonly comments?: readonly SapPrComment[];
  readonly commentCount?: number;
  readonly commentsTruncated?: boolean;
  readonly reviewThreads?: readonly SapPrThread[];
  readonly checks?: readonly SapPrCheck[];
  readonly entries: readonly SapPrActivityEntry[];
}

/** File entry returned by `sap.pr.diff`. */
export interface SapPrDiffFile {
  readonly path: string;
  readonly oldPath?: string;
  readonly newPath?: string;
  readonly status?: "added" | "modified" | "deleted" | "renamed" | (string & {});
  readonly additions?: number;
  readonly deletions?: number;
  readonly isBinary?: boolean;
  readonly patch?: string;
  readonly diffUnified?: string;
}

/** Input parameters for `sap.pr.diff`. */
export interface SapPrDiffParams extends SapPrGetParams {
  readonly commitOid?: string;
  readonly commit?: string;
  readonly path?: string;
  readonly cursor?: string;
  readonly offset?: number;
  readonly limit?: number;
}

/** Response contract for `sap.pr.diff`. */
export interface SapPrDiffResult {
  readonly prId?: string;
  readonly prNumber?: number;
  readonly number?: number;
  readonly commitOid?: string;
  readonly patch: string;
  readonly unifiedDiff?: string;
  readonly files?: readonly SapPrDiffFile[];
  readonly totalFiles?: number;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changedFiles?: number;
  readonly truncated?: boolean;
  readonly hasMore?: boolean;
  readonly nextCursor?: string | null;
}

/** Input parameters for `sap.pr.diffFileContents`. */
export interface SapPrDiffFileContentsParams extends SapPrGetParams {
  readonly commitOid?: string;
  readonly commit?: string;
  readonly path?: string;
  readonly oldPath?: string;
  readonly newPath?: string;
  readonly changeType?: "change" | "rename-pure" | "rename-changed" | "new" | "deleted";
}

/** Response contract for `sap.pr.diffFileContents`. */
export interface SapPrDiffFileContentsResult {
  readonly prId?: string;
  readonly path: string;
  readonly commitOid?: string;
  readonly oldContents?: string;
  readonly newContents?: string;
  readonly oldContent?: string;
  readonly newContent?: string;
  readonly beforeContent: string;
  readonly afterContent: string;
  readonly oldHash?: string;
  readonly newHash?: string;
  readonly binary?: boolean;
  readonly isBinary?: boolean;
  readonly truncated?: boolean;
}

/** Input parameters for `sap.jobs.list`. */
export interface SapJobsListParams {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly repository?: string;
  readonly prId?: string;
  readonly prNumber?: number;
  readonly kind?: SapJobKind;
  readonly state?: SapJobStatus | "active" | "all";
  readonly states?: readonly SapJobStatus[];
  readonly kinds?: readonly SapJobKind[];
  readonly includeFinished?: boolean;
  readonly limit?: number;
}

/** Response contract for `sap.jobs.list`. */
export interface SapJobsListResult {
  readonly jobs: readonly SapBackgroundJob[];
}

/** Input parameters for `sap.pr.recheck`. */
export interface SapPrRecheckParams extends SapPrGetParams {
  readonly checks?: readonly SapPrCheckName[];
  readonly checkNames?: readonly SapPrCheckName[];
}

/** Response contract for `sap.pr.recheck`. */
export interface SapPrRecheckResult {
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
  readonly jobId?: string;
  readonly job?: SapBackgroundJob;
  readonly checks?: readonly SapPrCheck[];
}

/** Input parameters for `sap.pr.update`. */
export interface SapPrUpdateParams extends SapPrGetParams {
  readonly title?: string;
  readonly body?: string;
  readonly isDraft?: boolean;
  readonly transport?: string | null;
  readonly transportDescription?: string;
  readonly dependsOnPrId?: string | null;
  readonly dependsOn?: number | string | null;
}

/** Response contract for `sap.pr.update`. */
export interface SapPrUpdateResult {
  readonly pr: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for `sap.pr.comment`. */
export interface SapPrCommentParams extends SapPrGetParams {
  readonly body: string;
  readonly path?: string;
  readonly line?: number;
  readonly side?: SapPrReviewSide;
}

/** Response contract for `sap.pr.comment`. */
export interface SapPrCommentResult {
  readonly comment?: SapPrComment;
  readonly thread?: SapPrThread;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for `sap.pr.submitReview`. */
export interface SapPrSubmitReviewParams extends SapPrGetParams {
  readonly verdict?: SapPrReviewVerdict;
  readonly decision?: SapPrReviewVerdict | string;
  readonly body?: string;
  readonly expectedHeadSha?: string;
  readonly commitOid?: string;
  readonly comments?: readonly SapPrReviewInlineInput[];
  readonly inlineComments?: readonly SapPrReviewInlineInput[];
}

/** Response contract for `sap.pr.submitReview`. */
export interface SapPrSubmitReviewResult {
  readonly review?: SapPrReview | Readonly<Record<string, unknown>>;
  readonly reviewDecision?: SapPrReviewDecision;
  readonly inlineComments?: readonly SapPrReviewInlineComment[];
  readonly threads?: readonly SapPrThread[];
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
  readonly agentSignal?: Readonly<Record<string, unknown>>;
}

/** Input parameters for `sap.pr.replyThread`. */
export interface SapPrReplyThreadParams extends SapPrGetParams {
  readonly threadId: string;
  readonly body: string;
  readonly resolve?: boolean;
  readonly commitOid?: string;
}

/** Response contract for `sap.pr.replyThread`. */
export interface SapPrReplyThreadResult {
  readonly thread: SapPrThread;
  readonly comment?: SapPrComment;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for `sap.pr.resolveThread`. */
export interface SapPrResolveThreadParams extends SapPrGetParams {
  readonly threadId: string;
  readonly resolved: boolean;
}

/** Response contract for `sap.pr.resolveThread`. */
export interface SapPrResolveThreadResult {
  readonly thread: SapPrThread;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for `sap.pr.close`. */
export interface SapPrCloseParams extends SapPrGetParams {
  readonly reason?: string;
}

/** Response contract for `sap.pr.close`. */
export interface SapPrCloseResult {
  readonly pr: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for human-only `sap.pr.merge` (ADR-0003). */
export interface SapPrMergeParams extends SapPrGetParams {
  readonly expectedHeadSha?: string;
  readonly expectedHeadCommitOid?: string;
  readonly headCommitOid?: string;
  readonly transport?: string;
  readonly force?: boolean;
}

/** Response contract for `sap.pr.merge`. */
export interface SapPrMergeResult {
  readonly jobId: string;
  readonly job?: SapBackgroundJob;
  readonly approvalGrantId?: string;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for human-only `sap.pr.reconcile` (ADR-0003). */
export interface SapPrReconcileParams extends SapPrGetParams {}

/** Response contract for `sap.pr.reconcile`. */
export interface SapPrReconcileResult {
  readonly jobId?: string;
  readonly job?: SapBackgroundJob;
  readonly report?: SapPrReconcileReport;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for human-only `sap.pr.resumeMerge` (ADR-0003). */
export interface SapPrResumeMergeParams extends SapPrGetParams {
  readonly transport?: string;
  readonly expectedHeadSha?: string;
  readonly expectedHeadCommitOid?: string;
  readonly headCommitOid?: string;
  readonly fromStep?: number;
}

/** Response contract for `sap.pr.resumeMerge`. */
export interface SapPrResumeMergeResult {
  readonly jobId: string;
  readonly job?: SapBackgroundJob;
  readonly approvalGrantId?: string;
  readonly pr?: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Input parameters for `sap.pr.syncBaseline`. */
export interface SapPrSyncBaselineParams extends SapPrGetParams {
  readonly workspaceRoot?: string;
}

/** Response contract for `sap.pr.syncBaseline`. */
export interface SapPrSyncBaselineResult {
  readonly pr: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
  readonly syncedObjects: readonly string[];
  readonly updatedSteps: number;
  readonly checksJobId?: string;
}

/** Input parameters for human-only `sap.pr.acceptSapState` (ADR-0003). */
export interface SapPrAcceptSapStateParams extends SapPrGetParams {
  readonly reason?: string;
}

/** Response contract for `sap.pr.acceptSapState`. */
export interface SapPrAcceptSapStateResult {
  readonly pr: SapPullRequest;
  readonly pullRequest?: SapPullRequest;
}

/** Push payload emitted on `"sap.job.changed"`. */
export interface SapJobChangedEvent {
  readonly job: SapBackgroundJob;
  readonly workspaceId?: string;
  readonly prId?: string;
  readonly prNumber?: number;
}

/** Push payload emitted on `"sap.pr.changed"`. */
export interface SapPrChangedEvent {
  readonly repository?: string;
  readonly profileId?: string;
  readonly pr?: SapPullRequest;
  readonly prId: string;
  readonly prNumber?: number;
  readonly workspaceId?: string;
  readonly state?: SapPrStatus;
  readonly reason?: string;
  readonly actorKind?: "agent" | "user" | "system";
}

/** Push payload emitted on `"sap.pr.mergeProgress"`. */
export interface SapPrMergeProgressEvent {
  readonly repository?: string;
  readonly profileId?: string;
  readonly jobId: string;
  readonly prId: string;
  readonly prNumber?: number;
  readonly workspaceId?: string;
  readonly phase?: SapJobPhase;
  readonly completedSteps?: number;
  readonly totalSteps?: number;
  readonly label?: string;
  readonly pct?: number;
  readonly stepStates?: readonly SapPrStepState[];
  readonly state?: SapJobStatus;
  readonly progress?: SapJobProgress;
}

/** Push payload emitted on `"sap.pr.reviewSubmitted"`. */
export interface SapPrReviewSubmittedEvent {
  readonly repository?: string;
  readonly profileId?: string;
  readonly prId: string;
  readonly prNumber?: number;
  readonly workspaceId?: string;
  readonly ownerThreadId?: string;
  readonly decision?: SapPrReviewDecision;
  readonly verdict?: SapPrReviewVerdict | string;
  readonly review?: SapPrReview;
  readonly inlineComments?: readonly SapPrReviewInlineComment[];
  readonly threads?: readonly SapPrThread[];
  readonly agentSignal?: Readonly<Record<string, unknown>>;
}

/** Source of a thread SAP profile binding (`#91`). */
export type SapBindingSource = "auto" | "manual";

/** Effective mode of a thread SAP profile binding (`#91`). */
export type SapBindingMode = "bound" | "mixed" | "unbound";

/** Diagnostic reason when a thread has no active SAP profile binding (`#91`). */
export type SapBindingDiagnostic = "missing" | "ambiguous" | "unverified";

/** Canonical error codes for thread binding, ownership, Undo, and read-only env guards (`#91 §3`). */
export type SapBindingErrorCode =
  | "THREAD_REQUIRED"
  | "THREAD_SCOPE_MISMATCH"
  | "INVALID_BINDING_PARAMS"
  | "PROFILE_NOT_FOUND"
  | "PROFILE_UNVERIFIED"
  | "PROFILE_ROUTE_CHANGED"
  | "BINDING_BUSY"
  | "BINDING_OWNER_REQUIRED"
  | "BINDING_OWNER_UNAVAILABLE"
  | "BINDING_WORK_NOT_FOUND"
  | "BINDING_WORK_TARGET_UNKNOWN"
  | "BINDING_OWNER_MISMATCH"
  | "BINDING_OWNER_CONFLICT"
  | "FORBIDDEN"
  | "BINDING_UNDO_EXPIRED"
  | "BINDING_STALE"
  | "BINDING_PR_ACTIVE"
  | "BINDING_PLAN_PENDING"
  | "BINDING_TRANSPORT_OPEN"
  | "BINDING_STATE_UNKNOWN"
  | "BINDING_STORE_ERROR"
  | "TEST_READ_ONLY"
  | "PRD_READ_ONLY"
  | "LANDSCAPE_WRITE_FORBIDDEN"
  | "LANDSCAPE_ENV_NOT_CONFIGURED";

/** Payload of the single `sap.binding.changed` event (`#91`). */
export type SapBindingChangedEvent = Pick<SapBinding, "threadId" | "profileId" | "source">;

/** Parameters for `sap.binding.set` (`#91`). */
export interface SapSetBindingParams {
  readonly threadId: string;
  readonly profileId: string;
  readonly expectedVersion?: number;
}

/** Parameters for `sap.binding.assignOwner` (`#91`). */
export interface SapAssignOwnerParams {
  readonly threadId: string;
  readonly workId: string;
  readonly ownerThreadId: string;
}
