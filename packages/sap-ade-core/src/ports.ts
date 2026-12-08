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
}

export interface FocusedWorkspaceContext {
  readonly workspaceId?: string;
  readonly hostId?: "local" | string;
}

export type SapEnvironment = "DEV" | "QAS" | "PRD";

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
  readonly objectName?: string | undefined;
  readonly objectType?: string | undefined;
  readonly stepStates?: readonly OperationProgressStepState[] | undefined;
  readonly pct: number;
  readonly task?: string | null | undefined;
  readonly errorMessage?: string | undefined;
}

export interface StatusBarItemUpdate {
  readonly id: "agent-mcp" | "sap-target" | "sap-approvals" | string;
  readonly text?: string;
  readonly visible: boolean;
  readonly tone?: "neutral" | "success" | "warning" | "danger" | string;
  readonly tooltip?: string;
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
  /** Resolves once initial startup credential-snapshot sweep settles. */
  readonly ready: Promise<unknown>;
  /** Registered RPC method names (111 total). */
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
    /** Optional catalog of the agent tools the core serves, for HTTP MCP `tools/list`. */
    listTools?(scopeOrOptions?: unknown): Promise<ReadonlyArray<unknown>> | ReadonlyArray<unknown>;
    /** Optional configured default MCP role profile. */
    roleProfile?(scope?: unknown): Promise<string | undefined> | string | undefined;
    /** The shared MCP result envelope used by the socket server. */
    formatResult?(value: unknown, isError?: boolean): unknown;
  };
  /** Tears down agent MCP listener, disposes all pooled Go sidecars, clears catalog caches, and unsubscribes listeners. */
  dispose(): Promise<void>;
}

export declare function createSapAdeCore(options: SapAdeCoreOptions): SapAdeCoreInstance;
