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

export interface FocusedWorkspaceContext {
  readonly workspaceId?: string;
  readonly hostId?: "local" | string;
}

export type SapEnvironment = "DEV" | "TEST" | "PRD";

export type SapLandscapeAccessMode = "read-write" | "read-only" | "restricted";

export type SapLandscapeCapabilityKey = "st22Dumps" | "stmsStatus" | "se16Read" | "readSource";

export type SapLandscapeErrorCode =
  | "ENV_POLICY_DENIED"
  | "LANDSCAPE_WRITE_FORBIDDEN"
  | "LANDSCAPE_CAPABILITY_DENIED"
  | "LANDSCAPE_ENV_NOT_CONFIGURED";

export interface SapEnvCapabilities {
  readonly st22Dumps: boolean;
  readonly stmsStatus: boolean;
  readonly se16Read: boolean;
  readonly readSource: boolean;
}

export interface PublicLandscapeEnvironment {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly accessMode: SapLandscapeAccessMode;
  readonly writable: boolean;
  readonly userFile?: string;
  readonly passwordFile?: string;
  readonly verification?: "legacy" | "verified" | "unverified" | string;
  readonly credentialMode: "stored" | "files";
  readonly capabilities: SapEnvCapabilities;
}

export interface PublicLandscapeProfile {
  readonly id: string;
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly userFile?: string;
  readonly passwordFile?: string;
  readonly allowedNamespaces?: readonly string[];
  readonly verification?: "legacy" | "verified" | "unverified" | string;
  readonly git: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly architecturePath?: string;
  readonly atcGateMode?: SapAtcGateMode;
  readonly defaultCheckVariant?: string;
  readonly credentialMode: "stored" | "files";
  readonly defaultEnv: SapEnvironment;
  readonly availableEnvs: readonly SapEnvironment[];
  readonly environments: Readonly<Partial<Record<SapEnvironment, PublicLandscapeEnvironment>>>;
}

export interface TargetEnvParam {
  readonly targetEnv?: SapEnvironment;
}

export type SapAtcPriority = "P1" | "P2" | "P3";

export type SapAtcScopeKind = "object" | "package" | "transport";

export type SapAtcGateMode = "off" | "warn" | "block";

export type SapAtcErrorCode = "ATC_GATE_BLOCKED" | "SAP_ATC_UNAVAILABLE";

export interface SapAtcVariant {
  readonly name: string;
  readonly description?: string;
  readonly isDefault: boolean;
  readonly owner?: string;
  readonly global?: boolean;
}

export interface SapAtcVariantsParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
}

export interface SapAtcVariantsResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly defaultVariant: string;
  readonly variants: readonly SapAtcVariant[];
  readonly count: number;
}

export interface SapAtcScope {
  readonly kind: SapAtcScopeKind;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly package?: string;
  readonly trkorr?: string;
}

export interface SapAtcSummary {
  readonly p1: number;
  readonly p2: number;
  readonly p3: number;
  readonly total: number;
}

export interface SapAtcFinding {
  readonly priority: SapAtcPriority;
  readonly checkTitle: string;
  readonly message: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly include?: string;
  readonly line: number;
  readonly column: number;
  readonly sapUri: string;
  readonly pragma?: string;
  readonly pseudoComment?: string;
  readonly suppressible: boolean;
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

export interface SapAtcCheckResult {
  readonly summary: SapAtcSummary;
  readonly variant: string;
  readonly scope: SapAtcScope;
  readonly env: SapEnvironment;
  readonly system?: string;
  readonly client?: string;
  readonly findings: readonly SapAtcFinding[];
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
  readonly status: "passed" | "warn" | "blocked";
  readonly variant: string;
  readonly env: SapEnvironment;
  readonly summary: SapAtcSummary;
  readonly findings: readonly SapAtcFinding[];
  readonly p1Findings?: readonly SapAtcFinding[];
  readonly warning?: string;
  readonly checkedAt?: string;
  readonly targets?: readonly SapAtcGateTarget[];
}

export type EnvPolicyDecision = "allow" | "confirm" | "deny";

export type EnvPolicyCategory = "read" | "dryRun" | "local" | "write" | "cts" | "destructive";

export interface EnvPolicyRuleSet {
  readonly read: EnvPolicyDecision;
  readonly dryRun: EnvPolicyDecision;
  readonly local: EnvPolicyDecision;
  readonly write: EnvPolicyDecision;
  readonly cts: EnvPolicyDecision;
  readonly destructive: EnvPolicyDecision;
  readonly operations: Readonly<Record<string, EnvPolicyDecision>>;
}

export interface EnvPolicyConfig {
  readonly schemaVersion: 1;
  readonly environments: Readonly<Record<SapEnvironment, EnvPolicyRuleSet>>;
}

export interface PendingPolicyRelaxation {
  readonly id: string;
  readonly env: SapEnvironment;
  readonly scope: "category" | "operation";
  readonly key: string;
  readonly from: EnvPolicyDecision;
  readonly to: EnvPolicyDecision;
  readonly candidateDigest: string;
  readonly sourcePath: string;
  readonly detectedAt: string;
}

export interface EnvPolicyStatus {
  readonly workspaceId: string;
  readonly env: SapEnvironment;
  readonly effectivePolicy: EnvPolicyConfig;
  readonly sourcePath: string;
  readonly localFilePresent: boolean;
  readonly fileDigest: string | null;
  readonly parseError: string | null;
  readonly pendingRelaxations: readonly PendingPolicyRelaxation[];
  readonly approvedRelaxationCount: number;
}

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
  | "dry_run";

export interface AuditTargetRef {
  readonly type?: string | null;
  readonly name?: string | null;
  readonly method?: string | null;
  readonly packageName?: string | null;
  readonly transport?: string | null;
}

export interface AuditCtsReceipt {
  readonly transport?: string | null;
  readonly task?: string | null;
  readonly operationId?: string | null;
  readonly sourceState?: string | null;
  readonly status?: string | null;
}

export interface AuditEvent {
  readonly schemaVersion: 1;
  readonly id: string;
  readonly timestamp: string;
  readonly actor: "agent" | "user" | "system";
  readonly kind: AuditEventKind;
  readonly threadId: string | null;
  readonly worktreeId: string | null;
  readonly profileId: string | null;
  readonly system: string | null;
  readonly client: string | null;
  readonly env: SapEnvironment | null;
  readonly tool: string | null;
  readonly operation: string | null;
  readonly target: AuditTargetRef | null;
  readonly proposalId: string | null;
  readonly ctsReceipt: AuditCtsReceipt | null;
  readonly decision: EnvPolicyDecision;
  readonly outcome: AuditEventOutcome;
  readonly durationMs: number;
  readonly dryRun?: boolean;
  readonly errorCode?: string | null;
  readonly errorMessage?: string | null;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AuditQuery {
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly env?: SapEnvironment;
  readonly kind?: AuditEventKind;
  readonly decision?: EnvPolicyDecision;
  readonly outcome?: AuditEventOutcome;
  readonly tool?: string;
  readonly operation?: string;
  readonly proposalId?: string;
  readonly search?: string;
  readonly limit?: number;
  readonly offset?: number;
}

export interface AuditQueryResult {
  readonly schemaVersion: 1;
  readonly events: readonly AuditEvent[];
  readonly total: number;
  readonly hasMore: boolean;
  readonly facets?: {
    readonly threads: readonly string[];
    readonly tools: readonly string[];
    readonly operations: readonly string[];
  };
}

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

export interface SecretProtectionStatus {
  readonly protected: boolean;
  readonly backend: "keychain" | "safeStorage" | "1password" | "file-0600" | "none";
  readonly detail?: string;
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

export interface CreateWorktreeInput {
  readonly projectId: string;
  readonly hostId?: string;
  readonly name: string;
  /** Full Git ref `refs/heads/<branch>` when a starting branch is selected. */
  readonly baseBranch?: string;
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

export interface RpcCaller {
  readonly surface: "panel" | "editor" | string;
  readonly contributionId?:
    | "sap"
    | "repository"
    | "operations"
    | "sap-diff"
    | "sap-table"
    | "sap-inspect"
    | string;
  readonly workspaceId?: string;
  readonly threadId?: string;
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
  | "sap.policy.changed";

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

export type OperationProgressState =
  | "submitting"
  | "confirmed"
  | "partial_stopped"
  | "unknown"
  | "error";

export interface OperationProgressEvent {
  readonly workspaceId: string;
  readonly planId: string;
  readonly kind: OperationProgressKind;
  readonly phase: OperationProgressPhase;
  readonly state: OperationProgressState;
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly objectName?: string;
  readonly objectType?: string;
  readonly stepStates?: readonly OperationProgressStepState[];
  readonly pct: number;
  readonly task?: string | null;
  readonly errorMessage?: string;
}

export interface StatusBarItemUpdate {
  readonly id: "agent-mcp" | "sap-target" | "sap-approvals" | string;
  readonly text?: string;
  readonly visible: boolean;
  readonly tone?: "neutral" | "success" | "warning" | "danger" | string;
  readonly tooltip?: string;
  readonly command?: string;
}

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

export interface OpenSapViewInput {
  readonly workspaceId: string;
  readonly viewKind: "diff" | "inspector" | "table" | "history";
  readonly snapshotPath: string;
  readonly viewId?: string;
  readonly token?: string;
  readonly document?: unknown;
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

export interface McpToolExecution {
  readonly taskSupport?: "optional" | "required" | "forbidden";
}

/** Agent MCP tool definition returned by `sap-ade-sidecar host` initialize and MCP `tools/list`. */
export interface McpToolDescriptor {
  readonly name: string;
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly annotations?: McpToolAnnotations;
  readonly execution?: McpToolExecution;
  readonly _meta?: Record<string, unknown>;
}

export type McpTaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** MCP 2025-11-25 background task metadata returned by `tasks/*` and `notifications/tasks/status`. */
export interface McpTask {
  readonly taskId: string;
  readonly status: McpTaskStatus;
  readonly statusMessage?: string;
  readonly createdAt: string;
  readonly lastUpdatedAt: string;
  readonly ttl: number | null;
  readonly pollInterval?: number;
}

export interface McpCreateTaskResult {
  readonly task: McpTask;
}

export interface McpListTasksResult {
  readonly tasks: readonly McpTask[];
  readonly nextCursor?: string;
}

/** MCP `resources/list` descriptor for embedded or overridden SAP ADE workflow skills and MCP App UI views. */
export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
  readonly size?: number;
  readonly _meta?: Record<string, unknown>;
}

export interface McpResourceTemplateDescriptor {
  readonly uriTemplate: string;
  readonly name: string;
  readonly description?: string;
  readonly mimeType?: string;
}

export interface McpResourceContents {
  readonly uri: string;
  readonly mimeType?: string;
  readonly text: string;
  readonly _meta?: Record<string, unknown>;
}

export type SapAdeAgentToolDefinition = McpToolDescriptor;

export interface McpTextContent {
  readonly type: "text";
  readonly text: string;
}

/** Spilled payload envelope returned when a tool response exceeds the context spill threshold. */
export interface AgentMcpSpilledResult {
  readonly spilled: true;
  readonly tool: string;
  readonly id: string;
  readonly filePath: string;
  readonly sapUri?: string;
  readonly sizeBytes: number;
  readonly payloadBytes: number;
  readonly format: "json" | "abap" | "txt";
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly preview: string;
  readonly hint: string;
}

export type StructuredContentTruncationReason =
  | "structured_content_limit_exceeded"
  | "frame_size_limit";

/** Compact structuredContent envelope returned when an unspilled payload exceeds the structuredContent budget. */
export interface TruncatedStructuredContent {
  readonly structuredContentTruncated: true;
  readonly reason: StructuredContentTruncationReason;
  readonly tool?: string;
  readonly payloadBytes: number;
  readonly limitBytes: number;
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly preview: string;
  readonly hint: string;
}

/** Unified MCP `tools/call` result envelope produced by the Go sidecar. */
export interface McpToolCallResult<TStructured = unknown> {
  readonly content: readonly McpTextContent[];
  readonly structuredContent?: TStructured | AgentMcpSpilledResult | TruncatedStructuredContent;
  readonly isError?: boolean;
  readonly _meta?: Record<string, unknown>;
}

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

/** Bidirectional Go host protocol (`sap-ade-sidecar host`, RFC-0001 v1.0) contracts. */
export interface HostCapabilities {
  readonly hostStorage: boolean;
  readonly hostSettings: boolean;
  readonly focusViaCaller: boolean;
  readonly openPanel: boolean;
  readonly statusBar: boolean;
  readonly registerCommands: boolean;
}

export interface HostInitConfig {
  readonly mcpServerName?: string;
  readonly diffDirectory?: string;
  readonly historyDirectory?: string;
  readonly viewDirectory?: string;
  readonly contextDirectory?: string;
  readonly contextSpillThresholdBytes?: number;
  readonly contextSpillMaxFiles?: number;
  readonly contextSpillMaxAgeMs?: number;
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile;
  readonly publicationGitSubdir?: string;
  readonly legacyPublicationGitSubdirs?: readonly string[];
  readonly auditLogFile?: string;
  readonly policyFileName?: string;
}

export interface HostInitializeParams {
  readonly protocolVersion: string;
  readonly hostName: string;
  readonly stateDir: string;
  readonly capabilities: HostCapabilities;
  readonly config: HostInitConfig;
}

export interface RpcManifestEntry {
  readonly method: string;
  readonly access: "read-only" | "operate";
  readonly stateful?: boolean;
}

export interface HostInitializeResult {
  readonly protocolVersion: string;
  readonly coreVersion: string;
  readonly rpcManifest: readonly RpcManifestEntry[];
  readonly mcpTools: readonly McpToolDescriptor[];
  readonly commands?: readonly string[];
}

export interface HostRpcCallParams {
  readonly method: string;
  readonly params?: unknown;
  readonly caller?: RpcCaller;
}

export interface HostRpcCallResult<T = unknown> {
  readonly ok: boolean;
  readonly data?: T;
  readonly code?: "rpc_error" | "not_found" | SapLandscapeErrorCode | SapAtcErrorCode | string;
  readonly error?: string;
  readonly reviewState?: "stale" | "unknown" | string;
}

export interface HostMcpIdentity {
  readonly worktreeRoot: string;
  readonly threadId?: string;
  readonly roleProfile?: SapAdeMcpRoleProfile;
}

export interface HostMcpRequestParams {
  readonly identity: HostMcpIdentity;
  readonly message: unknown;
}

export interface HostMcpRequestResult {
  readonly response: unknown | null;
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

/** One landscape stage (strictly DEV / TEST / PRD) in the STMS transport route. */
export interface TransportStmsStage {
  readonly env: SapEnvironment;
  readonly state: TransportStmsState;
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly available: boolean;
  readonly capabilityBlocked: boolean;
  readonly note?: string;
}

/** Input parameters for `sap.transports.search` RPC and `sap_search_transports` MCP tool. */
export interface TransportSearchParams {
  readonly scope?: string;
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly targetEnv?: TargetEnvParam;
  readonly trkorr?: string;
  readonly trkorrs?: readonly string[];
  readonly owner?: string;
  readonly status?: "modifiable" | "released" | "all" | "D" | "R" | "open" | "closed";
  readonly type?: "workbench" | "customizing" | "transport_of_copies" | "all" | "K" | "W" | "T";
  readonly query?: string;
  readonly jiraKey?: string;
  readonly includeCopyTransports?: boolean;
  readonly limit?: number;
  readonly cursor?: string;
  readonly sort?: "asc" | "desc";
}

/** One CTS transport request entry returned by `sap.transports.search`. */
export interface TransportSearchItem {
  readonly trkorr: string;
  readonly description: string;
  readonly owner: string;
  readonly status: "Modifiable" | "Released";
  readonly statusCode: "D" | "R" | string;
  readonly type: "workbench" | "customizing" | "transport_of_copies" | string;
  readonly requestType: string;
  readonly requestTypeLabel: string;
  readonly targetSystem: string;
  readonly createdAt: string;
  readonly changedAt: string;
  readonly isOwn: boolean;
  readonly hasOwnTask: boolean;
  readonly taskCount: number;
  readonly objectCount: number;
}

/** Strict response contract for `sap.transports.search`. */
export interface TransportSearchResult {
  readonly viewer: string;
  readonly env: SapEnvironment;
  readonly items: readonly TransportSearchItem[];
  readonly total: number;
  readonly nextCursor: string | null;
  readonly truncated: boolean;
  readonly degraded?: boolean;
  readonly warnings?: readonly string[];
}

/** Input parameters for `sap.transports.inspect` RPC and `sap_inspect_transport` MCP tool. */
export interface TransportInspectParams {
  readonly scope?: string;
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly targetEnv?: TargetEnvParam;
  readonly trkorr?: string;
  readonly key?: string;
  readonly transport?: string;
  readonly refresh?: boolean;
  readonly maxObjects?: number;
}

/** One object entry inside a CTS transport request or child task. */
export interface TransportInspectObject {
  readonly pgmid: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly lockFlag: boolean;
  readonly sapUri: string;
  readonly taskTrkorr: string;
  readonly description: string;
  readonly navigable: boolean;
}

/** One child task entry inside a CTS transport request. */
export interface TransportInspectTask {
  readonly trkorr: string;
  readonly owner: string;
  readonly status: "Modifiable" | "Released";
  readonly statusCode: "D" | "R" | string;
  readonly description: string;
  readonly isOwn: boolean;
  readonly objectCount: number;
  readonly objects: readonly TransportInspectObject[];
}

/** Strict response contract for `sap.transports.inspect`. */
export interface TransportInspectResult {
  readonly viewer: string;
  readonly env: SapEnvironment;
  readonly writable: boolean;
  readonly trkorr: string;
  readonly description: string;
  readonly owner: string;
  readonly status: "Modifiable" | "Released";
  readonly statusCode: "D" | "R" | string;
  readonly type: "workbench" | "customizing" | "transport_of_copies" | string;
  readonly requestType: string;
  readonly requestTypeLabel: string;
  readonly targetSystem: string;
  readonly createdAt: string;
  readonly changedAt: string;
  readonly isOwn: boolean;
  readonly tasks: readonly TransportInspectTask[];
  readonly objects: readonly TransportInspectObject[];
  readonly objectCount: number;
  readonly objectsTruncated: boolean;
  readonly route: readonly TransportStmsStage[];
  readonly importHistory?: Record<string, unknown> | null;
  readonly degraded?: boolean;
  readonly warnings?: readonly string[];
}
