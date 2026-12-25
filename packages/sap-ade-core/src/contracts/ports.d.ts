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

export type SapEnvironment = "DEV" | "DEV_DATA" | "TEST" | "PRD";

/** Canonical 3-stage STMS transport route environments (DEV -> TEST -> PRD; DEV_DATA is never an STMS stage). */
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
  readonly atcGateThreshold?: SapAtcGateThreshold;
  readonly atcGateAction?: SapAtcGateAction;
  readonly defaultCheckVariant?: string;
  readonly credentialMode: "stored" | "files";
  readonly defaultEnv: SapResolvedEnvironment;
  readonly availableEnvs: readonly SapEnvironment[];
  readonly environments: Readonly<Partial<Record<SapEnvironment, PublicLandscapeEnvironment>>>;
}

export interface TargetEnvParam {
  readonly targetEnv?: SapEnvironment;
}

export type SapAtcPriority = "P1" | "P2" | "P3";

export type SapAtcScopeKind = "object" | "package" | "transport";

export type SapAtcGateMode = "off" | "warn" | "block";

export type SapAtcGateThreshold = "off" | "p1" | "p2" | "p3";

export type SapAtcGateAction = "warn" | "block";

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

export interface SapNavigationResolveParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly symbol?: string;
  readonly lineText?: string;
  readonly preferDdic?: boolean;
}

export interface SapNavigationResolveResult {
  readonly found: boolean;
  readonly source: SapNavigationResolveSource;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly targetType?: string;
  readonly targetName?: string;
  readonly method?: string;
  readonly line?: number;
  readonly field?: string;
  readonly description?: string;
  readonly reason?: string;
}

export interface SapNavigationTypeMetadataTarget {
  readonly objectType: "CLASS" | "INTERFACE" | "CLAS" | "INTF" | string;
  readonly objectName: string;
}

export interface SapNavigationTypeMetadataParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly targets: readonly SapNavigationTypeMetadataTarget[];
  readonly includeSource?: boolean;
}

export interface SapNavigationTypeMetadataItem {
  readonly objectType: "CLASS" | "INTERFACE" | string;
  readonly objectName: string;
  readonly found: boolean;
  readonly superclass?: string;
  readonly interfaces: readonly string[];
  readonly source?: string;
  readonly error?: string;
}

export interface SapNavigationTypeMetadataResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly items: readonly SapNavigationTypeMetadataItem[];
}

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

export interface SapNavigationOutlineParams {
  readonly workspaceId?: string;
  readonly source?: string;
  readonly filename?: string;
  readonly objectType?: string;
  readonly objectName?: string;
}

export interface SapNavigationOutlineNode {
  readonly name: string;
  readonly kind: SapNavigationOutlineKind;
  readonly visibility?: SapNavigationOutlineVisibility;
  readonly line: number;
  readonly col: number;
  readonly endLine: number;
  readonly definitionLine?: number;
  readonly definitionEndLine?: number;
  readonly implementationLine?: number;
  readonly implementationEndLine?: number;
  readonly signature?: string;
  readonly isLocal: boolean;
  readonly children: readonly SapNavigationOutlineNode[];
}

export interface SapNavigationOutlineResult {
  readonly engine: "tree-sitter";
  readonly objectType: string;
  readonly objectName: string;
  readonly parseMs: number;
  readonly nodes: readonly SapNavigationOutlineNode[];
}

export type SapLockOwnership = "none" | "own_sap_gui" | "foreign";

export interface SapLocksStatusParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly objectType: string;
  readonly objectName: string;
}

export interface SapLocksStatusResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly supported: boolean;
  readonly locked: boolean;
  readonly ownership: SapLockOwnership;
  readonly ownLock: boolean;
  readonly foreignLock: boolean;
  readonly owner: string | null;
  readonly transaction?: string;
  readonly since?: string;
  readonly lockObject?: string;
}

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

export interface SapCompareEnvsParams {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly sourceEnv?: SapEnvironment;
  readonly targetEnv: SapEnvironment;
  readonly objectType: SapCompareEnvsObjectType | string;
  readonly objectName: string;
  readonly method?: string;
}

export interface SapCompareEnvsSide {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly exists: boolean;
  readonly source: string;
  readonly etag: string;
}

export interface SapCompareEnvsResult {
  readonly objectType: SapCompareEnvsCanonicalObjectType;
  readonly objectName: string;
  readonly method?: string;
  readonly sourceEnv: SapEnvironment;
  readonly targetEnv: SapEnvironment;
  readonly source: SapCompareEnvsSide;
  readonly target: SapCompareEnvsSide;
  readonly identical: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly unifiedDiff: string;
}

export type SapHoverDecodeKind = "message" | "textSymbol";

export type SapHoverMessageType = "E" | "W" | "I" | "S" | "A" | "X";

export interface SapHoverDecodeParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly language?: string;
  readonly kind: SapHoverDecodeKind;
  readonly messageClass?: string;
  readonly messageNumber?: string;
  readonly messageType?: SapHoverMessageType | string;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly symbolKey?: string;
}

export interface SapHoverDecodeResult {
  readonly found: boolean;
  readonly kind: SapHoverDecodeKind;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly messageClass?: string;
  readonly messageNumber?: string;
  readonly messageType?: SapHoverMessageType | string;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly symbolKey?: string;
  readonly text?: string;
  readonly language: string;
  readonly fallbackLanguage?: string;
  readonly cached?: boolean;
  readonly unsupported?: boolean;
  readonly reason?: string;
}

export type SapUnitTestStatus = "passed" | "failed" | "skipped";

export interface SapUnitRunParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly type?: string;
  readonly name?: string;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly runMode?: string;
}

export interface SapUnitSummary {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly durationMs: number;
}

export interface SapUnitTestMethod {
  readonly name: string;
  readonly status: SapUnitTestStatus;
  readonly durationMs?: number;
  readonly message?: string;
  readonly detail?: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly line?: number;
}

export interface SapUnitTestClass {
  readonly name: string;
  readonly methods: readonly SapUnitTestMethod[];
}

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

export type SapDescriptionComponentKind = "METHOD" | "ATTRIBUTE" | "EVENT" | "TYPE";

export type SapDescriptionParamDirection =
  | "IMPORTING"
  | "EXPORTING"
  | "CHANGING"
  | "RETURNING"
  | "EXCEPTION";

export interface SapDescriptionsBridgeCapability {
  readonly classTexts: boolean;
  readonly parameterTexts: boolean;
}

export interface SapDescriptionComponent {
  readonly name: string;
  readonly kind: SapDescriptionComponentKind;
  readonly visibility?: string;
  readonly description: string;
  readonly interfaceName?: string;
  readonly redefinition?: boolean;
  readonly static?: boolean;
  readonly editable: boolean;
}

export interface SapDescriptionParameter {
  readonly method: string;
  readonly name: string;
  readonly direction?: SapDescriptionParamDirection | string;
  readonly typeName?: string;
  readonly description: string;
  readonly editable: boolean;
}

export interface SapDescriptionsReadParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly objectType?: "CLASS" | "CLAS" | "INTERFACE" | "INTF" | string;
  readonly objectName: string;
}

export interface SapDescriptionsReadResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly objectType: "CLASS" | "INTERFACE" | string;
  readonly objectName: string;
  readonly classDescription?: string;
  readonly packageName?: string;
  readonly components: readonly SapDescriptionComponent[];
  readonly parameters: readonly SapDescriptionParameter[];
  readonly supported: boolean;
  readonly bridgeCapability: SapDescriptionsBridgeCapability;
}

export interface SapDescriptionComponentEdit {
  readonly name: string;
  readonly kind?: SapDescriptionComponentKind | string;
  readonly description: string;
}

export interface SapDescriptionParameterEdit {
  readonly method: string;
  readonly name: string;
  readonly description: string;
}

export type SapDescriptionChangeTargetKind = "class" | "component" | "parameter";

export interface SapDescriptionChange {
  readonly targetKind: SapDescriptionChangeTargetKind;
  readonly method?: string;
  readonly name: string;
  readonly kind?: SapDescriptionComponentKind | string;
  readonly before: string;
  readonly after: string;
}

export interface SapDescriptionsPrepareParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly objectType?: "CLASS" | "CLAS" | "INTERFACE" | "INTF" | string;
  readonly objectName: string;
  readonly classDescription?: string;
  readonly components?: readonly SapDescriptionComponentEdit[];
  readonly parameters?: readonly SapDescriptionParameterEdit[];
  readonly transport?: string;
  readonly title?: string;
  readonly description?: string;
}

export interface SapDescriptionsPrepareResult {
  readonly operationId: string;
  readonly status: string;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly objectType: "CLASS" | "INTERFACE" | string;
  readonly objectName: string;
  readonly confirmation: string;
  readonly transport?: string;
  readonly ctsScope?: string;
  readonly changes: readonly SapDescriptionChange[];
  readonly changedCount: number;
  readonly bridgeCapability: SapDescriptionsBridgeCapability;
  readonly plan: Readonly<Record<string, unknown>>;
}

export interface SapDescriptionsSaveParams extends TargetEnvParam {
  readonly workspaceId?: string;
  readonly operationId: string;
  readonly confirmation?: string;
  readonly confirmed?: boolean;
  readonly transport?: string;
}

export interface SapDescriptionsSaveResult {
  readonly operationId: string;
  readonly status: string;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly objectType: "CLASS" | "INTERFACE" | string;
  readonly objectName: string;
  readonly textsVerified: boolean;
  readonly transportVerified: boolean;
  readonly transport?: string;
  readonly occupancy?: Readonly<Record<string, unknown>>;
  readonly overview?: Readonly<Record<string, unknown>>;
  readonly result: Readonly<Record<string, unknown>>;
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
  readonly environments: Readonly<Partial<Record<SapEnvironment, EnvPolicyRuleSet>>>;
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
  readonly approvedAt?: string;
}

export interface EnvPolicyStatus {
  readonly workspaceId: string;
  readonly env: SapResolvedEnvironment;
  readonly effectivePolicy: EnvPolicyConfig;
  readonly sourcePath: string;
  readonly localFilePresent: boolean;
  readonly fileDigest?: string | null;
  readonly parseError?: string | null;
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
  | "superseded"
  | "failed_preflight"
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
  readonly parentThreadId?: string;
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

export interface BranchOverlapCollision extends BranchOverlapOwnerMetadata {
  readonly objectType: string;
  readonly objectName: string;
  readonly objectKey: string;
  readonly methods?: readonly string[];
  readonly siblingWorkspaceId: string;
  readonly siblingName: string;
  readonly siblingBranch?: string | null;
  readonly paths: readonly string[];
  readonly severity: BranchOverlapSeverity;
}

export interface BranchOverlapCollisionReport {
  readonly collisions: readonly BranchOverlapCollision[];
  readonly scannedWorktrees: number;
}

export interface BranchOverlapOwnershipChangedEvent extends BranchOverlapOwnerMetadata {
  readonly transition: BranchOverlapTransition;
  readonly severity: BranchOverlapSeverity | "none";
  readonly reason: BranchOverlapReason;
  readonly workspaceId: string;
  readonly targetThreadId?: string;
  readonly objectKey: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly methods?: readonly string[];
  readonly agentSignal: string;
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

export interface OperationProgressEvent {
  readonly workspaceId: string;
  readonly planId: string;
  readonly kind: OperationProgressKind;
  readonly phase: OperationProgressPhase;
  readonly state: OperationProgressState;
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly objectName: string;
  readonly objectType: string;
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

/** Request payload for the read-only `sap.context.read` sidecar RPC. */
export interface SapContextReadParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
  readonly filePath: string;
}

/** Result payload returned by `sap_ui_context_read` and `sap.context.read`. */
export interface SapContextReadResult {
  readonly found: boolean;
  readonly expired?: boolean;
  readonly filePath: string;
  readonly format?: "json" | "abap" | "md" | "txt";
  readonly sizeBytes?: number;
  readonly data?: unknown;
  readonly content?: string;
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
  readonly hostVersion?: string;
  readonly stateDir: string;
  readonly capabilities: HostCapabilities;
  readonly config: HostInitConfig;
}

export interface RpcManifestEntry {
  readonly method: string;
  readonly access: "read-only" | "operate";
  readonly stateful: boolean;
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

export type CoreFailureEffect = "none" | "unknown" | "partial" | "confirmed";

export type CoreFailureRetryPolicy = "none" | "safe" | "after_reconcile" | "after_user_action";

export interface CoreFailure {
  readonly code: string;
  readonly phase?: string;
  readonly effect: CoreFailureEffect;
  readonly retry: CoreFailureRetryPolicy;
  readonly message?: string;
  readonly details?: Record<string, unknown>;
}

export type SapVerificationStatus = "VERIFIED" | "MISMATCH" | "UNVERIFIABLE";

export interface SapVerificationResult {
  readonly status: SapVerificationStatus;
  readonly phase: string;
  readonly mutationMayHaveOccurred: boolean;
  readonly expected?: unknown;
  readonly actual?: unknown;
  readonly reason?: string;
  readonly errorCode?: string;
}

export interface HostRpcCallResult<T = unknown> {
  readonly ok: boolean;
  readonly data?: T;
  readonly code?:
    | "rpc_error"
    | "not_found"
    | SapLandscapeErrorCode
    | SapAtcErrorCode
    | SapBindingErrorCode
    | string;
  readonly error?: string;
  readonly failure?: CoreFailure;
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
  readonly env: SapStmsEnvironment;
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
  readonly targetEnv?: SapEnvironment;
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
  readonly targetEnv?: SapEnvironment;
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
  readonly importHistory: Record<string, unknown> | null;
  readonly degraded?: boolean;
  readonly warnings?: readonly string[];
}

/** Pure SAP package transfer rule evaluation result. */
export interface SapPackageTransferRule {
  readonly allowed: boolean;
  readonly requiresTransport: boolean;
  readonly reason?: string;
  readonly oldPackage?: string;
  readonly newPackage?: string;
  readonly oldIsLocal: boolean;
  readonly newIsLocal: boolean;
  readonly oldTransportLayer?: string;
  readonly newTransportLayer?: string;
}

/** Input parameters for read-only `sap.package.info` RPC. */
export interface SapPackageInfoParams {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly targetEnv?: SapEnvironment;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly packageName?: string;
  readonly targetPackage?: string;
}

/** Strict response contract for `sap.package.info`. */
export interface SapPackageInfoResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly writable: boolean;
  readonly objectType?: string;
  readonly objectName?: string;
  readonly currentPackage?: string;
  readonly currentIsLocal?: boolean;
  readonly currentTransportLayer?: string;
  readonly packageName?: string;
  readonly exists?: boolean;
  readonly isLocal?: boolean;
  readonly transportLayer?: string;
  readonly parent?: string;
  readonly description?: string;
  readonly targetPackage?: string;
  readonly targetExists?: boolean;
  readonly targetIsLocal?: boolean;
  readonly targetTransportLayer?: string;
  readonly transferAllowed?: boolean;
  readonly requiresTransport?: boolean;
  readonly reason?: string;
  readonly transferRule?: SapPackageTransferRule;
  readonly locks?: Record<string, unknown>;
  readonly occupancy?: Record<string, unknown>;
}

/** Execution mode for `sap.package.change`. */
export type SapPackageChangeMode = "preview" | "prepare" | "execute";

/** Input parameters for DEV-only `sap.package.change` RPC. */
export interface SapPackageChangeParams {
  readonly workspaceId?: string;
  readonly profileId?: string;
  readonly system?: string;
  readonly targetEnv?: SapEnvironment;
  readonly objectType: string;
  readonly objectName: string;
  readonly targetPackage: string;
  readonly transport?: string;
  readonly mode?: SapPackageChangeMode;
  readonly dryRun?: boolean;
  readonly planId?: string;
  readonly confirm?: boolean;
}

/** Structured validation preview for a package move (`sap.package.change` and `sap_change_package`). */
export interface SapPackageChangePreview {
  readonly objectType: string;
  readonly objectName: string;
  readonly oldPackage: string;
  readonly newPackage: string;
  readonly oldIsLocal: boolean;
  readonly newIsLocal: boolean;
  readonly oldTransportLayer?: string;
  readonly newTransportLayer?: string;
  readonly requiresTransport: boolean;
  readonly transport?: string;
  readonly allowed: boolean;
  readonly reason?: string;
  readonly locks?: Record<string, unknown>;
  readonly occupancy?: Record<string, unknown>;
  readonly warnings?: readonly string[];
}

/** Strict response contract for `sap.package.change`. */
export interface SapPackageChangeResult {
  readonly status: "preview" | "pending" | "completed" | string;
  readonly env: SapEnvironment;
  readonly objectType: string;
  readonly objectName: string;
  readonly oldPackage: string;
  readonly newPackage: string;
  readonly transport?: string;
  readonly planId?: string;
  readonly reviewDigest?: string;
  readonly preview?: SapPackageChangePreview;
  readonly readbackVerified: boolean;
  readonly warnings?: readonly string[];
}

/** One abapGit FULL package folder discovered via `package.devc.xml` in a local worktree. */
export interface WorktreePackageFolder {
  readonly packageName: string;
  readonly relDir: string;
  readonly manifestPath: string;
  readonly description?: string;
  readonly superPackage?: string;
  readonly transportLayer?: string;
  readonly parseError?: string;
}

/** Result of scanning a local Git worktree for abapGit `package.devc.xml` folders. */
export interface WorktreePackageFolderScan {
  readonly folderLogic: "FULL" | "PREFIX" | string;
  readonly enabled: boolean;
  readonly startingFolder: string;
  readonly packages: readonly WorktreePackageFolder[];
  readonly warnings?: readonly string[];
  readonly errors?: readonly string[];
}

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

/** Secret-free deterministic reference to credentials configured for a profile or environment. */
export interface SapSyncSecretRef {
  readonly mode: SapSyncSecretRefMode;
  readonly refId?: string;
}

/** Syncable representation of one SAP landscape environment tier (DEV/TEST/PRD). */
export interface SapSyncLandscapeEnvironment {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly capabilities?: SapEnvCapabilities;
  readonly secretRef?: SapSyncSecretRef;
}

/** Deterministic, secret-free sync representation of an SAP profile. */
export interface SapSyncProfile {
  readonly id: string;
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly defaultEnv: SapResolvedEnvironment;
  readonly allowedNamespaces?: readonly string[];
  readonly git: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly readOnly?: boolean;
  readonly allowWrites?: boolean;
  readonly architecturePath?: string;
  readonly atcGateMode?: SapAtcGateMode;
  readonly atcGateThreshold?: SapAtcGateThreshold;
  readonly atcGateAction?: SapAtcGateAction;
  readonly defaultCheckVariant?: string;
  readonly updatedAt?: string;
  readonly secretRef?: SapSyncSecretRef;
  readonly environments: Readonly<Partial<Record<SapEnvironment, SapSyncLandscapeEnvironment>>>;
}

/** Strict allowlist of safe syncable global SAP settings. */
export interface SapSyncGlobalSettings {
  readonly agentMcp: boolean;
  readonly timeoutSeconds: number;
  readonly mcpRoleProfile: SapAdeMcpRoleProfile;
  readonly mcpSpillThresholdBytes?: number;
  readonly defaultGit: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly bugReporting?: BugReportingConfig;
  readonly prWritingStyle?: SapPrWritingStyleConfig;
}

/** Deterministic, secret-free sync representation of per-project SAP settings. */
export interface SapSyncProjectSetting {
  readonly projectId: string;
  readonly profileId?: string;
  readonly defaultEnv?: SapEnvironment;
  readonly transports?: readonly string[];
  readonly atcGateMode?: SapAtcGateMode;
  readonly atcGateThreshold?: SapAtcGateThreshold;
  readonly atcGateAction?: SapAtcGateAction;
  readonly defaultCheckVariant?: string;
  readonly architecturePath?: string;
  readonly allowedNamespaces?: readonly string[];
  readonly policy?: EnvPolicyConfig;
  readonly prWritingStyle?: SapPrWritingStyleConfig;
  readonly updatedAt?: string;
}

/** Versioned, deterministic sync snapshot for SAP settings and profiles (`schemaVersion: 1`). */
export interface SapSyncSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly updatedAt: string;
  readonly digest: string;
  readonly settings: SapSyncGlobalSettings;
  readonly profiles: readonly SapSyncProfile[];
  readonly projectSettings: readonly SapSyncProjectSetting[];
  readonly policies?: EnvPolicyConfig;
}

/** Input parameters for `sap.sync.exportSnapshot`. */
export interface SapSyncExportParams {
  readonly includeProjectSettings?: boolean;
  readonly includePolicies?: boolean;
}

/** Response contract for `sap.sync.exportSnapshot`. */
export interface SapSyncExportResult {
  readonly snapshot: SapSyncSnapshot;
}

/** Conflict resolution strategy for `sap.sync.importSnapshot`. */
export type SapSyncMergeStrategy = "merge" | "prefer-incoming" | "prefer-local";

/** Entity scope reported in `sap.sync.importSnapshot` change/skip/conflict items. */
export type SapSyncScope = "settings" | "profile" | "environment" | "projectSetting" | "policy";

/** One applied change produced by `sap.sync.importSnapshot`. */
export interface SapSyncChangeItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly action: "created" | "updated";
  readonly detail?: string;
}

/** One skipped entity reported by `sap.sync.importSnapshot`. */
export interface SapSyncSkippedItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly reason: "unchanged" | "kept_local";
}

/** One conflict resolved by `sap.sync.importSnapshot`. */
export interface SapSyncConflictItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly field?: string;
  readonly resolution: "kept_local" | "applied_incoming";
  readonly reason?: string;
}

/** Summary counters returned by `sap.sync.importSnapshot`. */
export interface SapSyncImportSummary {
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly conflictCount: number;
}

/** Input parameters for `sap.sync.importSnapshot`. */
export interface SapSyncImportParams {
  readonly snapshot: SapSyncSnapshot;
  readonly strategy?: SapSyncMergeStrategy;
  readonly dryRun?: boolean;
  readonly expectedRevision?: number;
}

/** Response contract for `sap.sync.importSnapshot`. */
export interface SapSyncImportResult {
  readonly schemaVersion: 1;
  readonly dryRun: boolean;
  readonly strategy: SapSyncMergeStrategy;
  readonly changed: boolean;
  readonly revisionBefore: number;
  readonly revisionAfter: number;
  readonly digestBefore: string;
  readonly digestAfter: string;
  readonly applied: readonly SapSyncChangeItem[];
  readonly skipped: readonly SapSyncSkippedItem[];
  readonly conflicts: readonly SapSyncConflictItem[];
  readonly summary: SapSyncImportSummary;
  readonly snapshot: SapSyncSnapshot;
}

/** Persistent user configuration for best-effort anonymized telemetry reporting. */
export interface TelemetryConfig {
  readonly enabled: boolean;
  readonly endpointUrl?: string;
}

/** Normalized outcome status for an anonymized publish telemetry report. */
export type TelemetryPushStatus = "success" | "partial" | "failed";

/** Anonymized SAP object metadata included in a push report (never contains source code). */
export interface TelemetryPushObjectRef {
  readonly type: string;
  readonly name: string;
  readonly action?: string;
  readonly status?: string;
}

/** Sanitized SAP error metadata included in a push report. */
export interface TelemetryPushError {
  readonly code?: string;
  readonly message?: string;
  readonly objectName?: string;
}

/** Anonymized publish outcome payload posted to `POST /api/ide/client/pushes`. */
export interface TelemetryPushReport {
  readonly status: TelemetryPushStatus;
  readonly objects: readonly TelemetryPushObjectRef[];
  readonly environment: SapEnvironment | "";
  readonly durationMs: number;
  readonly errors?: readonly TelemetryPushError[];
  readonly sidecarVersion: string;
  readonly timestamp: string;
}

/** Failure category for an anonymized tool issue report. */
export type TelemetryIssueCategory =
  | "rpc"
  | "sap_http"
  | "sidecar"
  | "publish"
  | "worktree"
  | string;

/** Anonymized tool failure payload posted to `POST /api/ide/client/issues`. */
export interface TelemetryIssueReport {
  readonly category: TelemetryIssueCategory;
  readonly errorCode?: string;
  readonly message: string;
  readonly sidecarVersion: string;
  readonly environment?: SapEnvironment | "";
  readonly context?: Readonly<Record<string, string>>;
  readonly timestamp: string;
}

/** Mode controlling agent-initiated bug reports via `sap_report_bug`. */
export type BugReportingMode = "off" | "consent" | "auto";

/** Persistent, secret-free bug reporting settings. */
export interface BugReportingConfig {
  readonly mode: BugReportingMode;
  readonly gitlabHost?: string;
  readonly gitlabProject?: string;
  /** @deprecated Legacy HTTP proxy URL; prefer gitlabHost + gitlabProject via local glab CLI. */
  readonly endpointUrl?: string;
}

/** Input parameters for `sap.settingsSetBugReporting`. */
export interface SapSettingsSetBugReportingParams {
  readonly revision?: number;
  readonly mode: BugReportingMode;
  readonly gitlabHost?: string;
  readonly gitlabProject?: string;
  /** @deprecated Legacy HTTP proxy URL fallback. */
  readonly endpointUrl?: string;
}

/** Effective submission transport selected for bug reports. */
export type BugReportTransportKind = "glab" | "proxy" | "";

/** Structured error codes for bug report submission and glab diagnostics. */
export type BugReportErrorCode =
  | "not_configured"
  | "glab_not_installed"
  | "glab_not_authenticated"
  | "project_inaccessible"
  | "network_error"
  | "timeout"
  | "rate_limited";

/** Diagnostic status returned by `sap.bugReports.checkGlab`. */
export type BugReportCheckGlabStatus = "ok" | BugReportErrorCode;

/** Input parameters for `sap.bugReports.checkGlab`. */
export interface SapBugReportCheckGlabParams {
  readonly gitlabHost?: string;
  readonly gitlabProject?: string;
}

/** Response contract for `sap.bugReports.checkGlab`. */
export interface SapBugReportCheckGlabResult {
  readonly ok: boolean;
  readonly status: BugReportCheckGlabStatus;
  readonly username?: string;
  readonly gitlabHost?: string;
  readonly gitlabProject?: string;
  readonly message: string;
  readonly hint?: string;
}

/** Impact severity for a bug report. */
export type BugReportSeverity = "low" | "medium" | "high" | "critical";

/** Takt / SAP ADE subsystem affected by a bug report. */
export type BugReportComponent = "ui" | "sidecar" | "mcp" | "publish" | "ddic" | "other";

/** Lifecycle state of a bug report record or tool response. */
export type BugReportStatus =
  | "disabled"
  | "pending_consent"
  | "submitted"
  | "rejected"
  | "deduplicated"
  | "rate_limited"
  | "failed";

/** Automatically collected anonymized client/runtime metadata (strictly DEV/TEST/PRD, never SAP client numbers). */
export interface BugReportMetadata {
  readonly taktVersion: string;
  readonly sidecarVersion: string;
  readonly os: string;
  readonly environment?: SapEnvironment | "";
}

/** Sanitized bug report draft safe for developer review in UI and submission via local glab CLI. */
export interface BugReportDraft {
  readonly title: string;
  readonly summary: string;
  readonly stepsToReproduce: string;
  readonly expected: string;
  readonly actual: string;
  readonly severity: BugReportSeverity;
  readonly component: BugReportComponent;
  readonly errorDetails?: string;
}

/** Stored bug report lifecycle record returned by `sap.bugReports.list` and `sap.bugReports.get`. */
export interface BugReportRecord {
  readonly reportId: string;
  readonly status: BugReportStatus;
  readonly mode: BugReportingMode;
  readonly fingerprint: string;
  readonly draft: BugReportDraft;
  readonly metadata: BugReportMetadata;
  readonly redactionsApplied: readonly string[];
  readonly redactionCount?: number;
  readonly issueId?: number;
  readonly issueIid?: number;
  readonly issueUrl?: string;
  readonly deduplicated?: boolean;
  readonly error?: string;
  readonly errorCode?: BugReportErrorCode;
  readonly hint?: string;
  readonly rejectionReason?: string;
  readonly workspaceId?: string;
  readonly threadId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly submittedAt?: string;
}

/** Raw agent input payload for the `sap_report_bug` MCP tool. */
export interface SapBugReportInput {
  readonly title: string;
  readonly summary: string;
  readonly stepsToReproduce: string;
  readonly expected: string;
  readonly actual: string;
  readonly severity: BugReportSeverity;
  readonly component: BugReportComponent;
  readonly errorDetails?: string;
}

/** Structured response returned by the `sap_report_bug` MCP tool. */
export interface SapBugReportResult {
  readonly ok: boolean;
  readonly status: BugReportStatus;
  readonly mode: BugReportingMode;
  readonly reportId?: string;
  readonly fingerprint?: string;
  readonly draft?: BugReportDraft;
  readonly metadata?: BugReportMetadata;
  readonly redactionsApplied?: readonly string[];
  readonly redactionCount?: number;
  readonly issueId?: number;
  readonly issueIid?: number;
  readonly issueUrl?: string;
  readonly deduplicated?: boolean;
  readonly retryAfterSeconds?: number;
  readonly error?: string;
  readonly errorCode?: BugReportErrorCode;
  readonly hint?: string;
  readonly message?: string;
  readonly transportConfigured: boolean;
  readonly transportKind?: BugReportTransportKind;
  readonly transportErrorCode?: BugReportErrorCode;
  readonly transportHint?: string;
  readonly effectiveGitlabHost?: string;
  readonly effectiveGitlabProject?: string;
}

/** Input parameters for `sap.bugReports.confirm` (with optional user edits before re-sanitization and submission). */
export interface SapBugReportConfirmParams {
  readonly reportId: string;
  readonly title?: string;
  readonly summary?: string;
  readonly stepsToReproduce?: string;
  readonly expected?: string;
  readonly actual?: string;
  readonly errorDetails?: string;
}

/** Response contract for `sap.bugReports.confirm`. */
export interface SapBugReportConfirmResult {
  readonly ok: boolean;
  readonly status: BugReportStatus;
  readonly reportId: string;
  readonly issueId?: number;
  readonly issueIid?: number;
  readonly issueUrl?: string;
  readonly deduplicated?: boolean;
  readonly retryAfterSeconds?: number;
  readonly error?: string;
  readonly errorCode?: BugReportErrorCode;
  readonly hint?: string;
  readonly message?: string;
  readonly agentSignal?: string;
  readonly record?: BugReportRecord;
}

/** Input parameters for `sap.bugReports.reject`. */
export interface SapBugReportRejectParams {
  readonly reportId: string;
  readonly reason?: string;
}

/** Response contract for `sap.bugReports.reject`. */
export interface SapBugReportRejectResult {
  readonly ok: boolean;
  readonly status: BugReportStatus;
  readonly reportId: string;
  readonly reason?: string;
  readonly agentSignal: string;
  readonly record?: BugReportRecord;
}

/** Response contract for `sap.bugReports.list`. */
export interface SapBugReportListResult {
  readonly reports: readonly BugReportRecord[];
  readonly pendingCount: number;
  readonly config: BugReportingConfig;
  readonly transportConfigured: boolean;
  readonly transportKind?: BugReportTransportKind;
  readonly transportErrorCode?: BugReportErrorCode;
  readonly transportHint?: string;
  readonly effectiveGitlabHost?: string;
  readonly effectiveGitlabProject?: string;
}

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

/** Column schema descriptor stored in a local ephemeral SQLite dataset. */
export interface SapDatasetColumnSchema {
  readonly name: string;
  readonly label?: string;
  readonly description?: string;
  readonly sapType: string;
  readonly sqliteType: "INTEGER" | "REAL" | "TEXT";
  readonly length: number;
  readonly key: boolean;
}

/** Lineage entry describing one upstream SAP table or dataset contributing to a derived dataset. */
export interface SapDatasetSource {
  readonly table: string;
  readonly env?: SapEnvironment;
  readonly datasetId?: string;
  readonly alias?: string;
}

/** Source node in a structured dataset execution/lineage QueryPlan. */
export interface SapDatasetQueryPlanNode {
  readonly alias?: string;
  readonly table: string;
  readonly env?: SapEnvironment;
  readonly datasetId?: string;
  readonly rowCount: number;
  readonly where?: string;
  readonly inFilterSummary?: string;
  readonly indexCoverage?: SapDatasetIndexCoverage;
  readonly subPlan?: SapDatasetQueryPlan;
}

/** Equality join key pair in a structured QueryPlan join edge. */
export interface SapDatasetQueryPlanJoinKey {
  readonly leftColumn: string;
  readonly rightColumn: string;
}

/** Join edge between two source aliases in a structured QueryPlan. */
export interface SapDatasetQueryPlanJoin {
  readonly type: "inner" | "left" | "cross" | "right" | "full" | (string & {});
  readonly leftAlias: string;
  readonly rightAlias: string;
  readonly keys?: readonly SapDatasetQueryPlanJoinKey[];
}

/** Structured execution and lineage plan persisted in DatasetMetadata. */
export interface SapDatasetQueryPlan {
  readonly kind: "fetch" | "compose" | "query" | (string & {});
  readonly nodes: readonly SapDatasetQueryPlanNode[];
  readonly joins?: readonly SapDatasetQueryPlanJoin[];
  readonly where?: readonly string[];
  readonly groupBy?: readonly string[];
  readonly aggregations?: readonly string[];
  readonly having?: readonly string[];
  readonly orderBy?: readonly string[];
  readonly generatedSql?: string;
}

/** Full dataset metadata returned by the direct `sap.dataset.meta` sidecar RPC. */
export interface SapDatasetMetadata {
  readonly datasetId: string;
  readonly workspaceId: string;
  readonly tableName: string;
  readonly title?: string;
  readonly env: SapEnvironment;
  readonly schema: readonly SapDatasetColumnSchema[];
  readonly primaryKey: readonly string[];
  readonly rowCount: number;
  readonly rfcCalls: number;
  readonly elapsedMs: number;
  readonly indexCoverage?: SapDatasetIndexCoverage;
  readonly sources?: readonly SapDatasetSource[];
  readonly queryPlan?: SapDatasetQueryPlan;
  readonly derivedFrom?: readonly string[];
  readonly derivedKind?: string;
  readonly createdAt: string;
  readonly lastAccessedAt: string;
  readonly sizeBytes: number;
}

/** One DDIC index entry returned by pre-flight DD12L/DD17S index inspection. */
export interface SapDatasetIndexInfo {
  readonly name: string;
  readonly dbIndex: string;
  readonly primary: boolean;
  readonly unique: boolean;
  readonly createdInDb: boolean;
  readonly fields: readonly string[];
}

/** Best matching active DB index for a WHERE predicate. */
export interface SapDatasetIndexMatch {
  readonly name: string;
  readonly dbIndex: string;
  readonly primary: boolean;
  readonly unique: boolean;
  readonly fields: readonly string[];
  readonly matchedFields: readonly string[];
  readonly missingLeadingFields: readonly string[];
}

/** Pre-flight index coverage classification. */
export type SapDatasetIndexCoverageStatus =
  | "primary_key"
  | "secondary_index"
  | "partial_index"
  | "full_table_scan";

/** Pre-flight index coverage report attached to `sap_dataset_fetch` results. */
export interface SapDatasetIndexCoverage {
  readonly status: SapDatasetIndexCoverageStatus;
  readonly matchedIndex?: SapDatasetIndexMatch;
  readonly allIndexes: readonly SapDatasetIndexInfo[];
  readonly sizeCategory: number;
  readonly largeTable: boolean;
  readonly warnings: readonly string[];
  readonly antiPatterns: readonly string[];
  readonly recommendations: readonly string[];
}

/** Structured IN-list filter automatically chunked for RFC_READ_TABLE limits. */
export interface SapDatasetInFilter {
  readonly field: string;
  readonly values: readonly string[];
}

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

/** Compact dataset passport returned by `sap_dataset_fetch`. */
export interface SapDatasetFetchResult {
  readonly datasetId: string;
  readonly table: string;
  readonly env: SapEnvironment;
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly rowCount: number;
  readonly truncated: boolean;
  readonly rfcCalls: number;
  readonly elapsedMs: number;
  readonly verticalChunks: number;
  readonly inChunks: number;
  readonly indexCoverage: SapDatasetIndexCoverage | null;
  readonly sampleRows: readonly Readonly<Record<string, unknown>>[];
  readonly warnings: readonly string[];
}

/** Attached dataset alias reference for multi-dataset SQL queries. */
export interface SapDatasetQueryRef {
  readonly alias: string;
  readonly datasetId: string;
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

/** Structured result returned by `sap_dataset_query` (backward compatible; includes materialization fields when `materialize: true`). */
export interface SapDatasetQueryResult {
  readonly datasetIds: readonly string[];
  readonly columns: readonly string[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly rowCount: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
  readonly datasetId?: string;
  readonly table?: string;
  readonly title?: string;
  readonly env?: SapEnvironment;
  readonly schema?: readonly SapDatasetColumnSchema[];
  readonly sources?: readonly SapDatasetSource[];
  readonly sampleRows?: readonly Readonly<Record<string, unknown>>[];
  readonly materialized?: boolean;
  readonly warnings?: readonly string[];
}

/** Source dataset binding for `sap_dataset_compose`. */
export interface SapDatasetComposeSource {
  readonly datasetId: string;
  readonly alias: string;
}

/** Supported declarative JOIN types in `sap_dataset_compose`. */
export type SapDatasetComposeJoinType = "inner" | "left" | "cross";

/** Equality join key pair between left and right aliases. */
export interface SapDatasetComposeJoinOn {
  readonly leftColumn: string;
  readonly rightColumn: string;
}

/** Declarative JOIN definition for `sap_dataset_compose`. */
export interface SapDatasetComposeJoin {
  readonly type: SapDatasetComposeJoinType;
  readonly left: string;
  readonly right: string;
  readonly on?: readonly SapDatasetComposeJoinOn[];
}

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

/** Structured WHERE predicate in `sap_dataset_compose`. */
export interface SapDatasetComposeFilter {
  readonly source?: string;
  readonly column: string;
  readonly op: SapDatasetComposeFilterOp;
  readonly value?: string | number | boolean;
  readonly values?: readonly (string | number | boolean)[];
  readonly valueTo?: string | number | boolean;
}

/** Projected column item in `sap_dataset_compose`. */
export interface SapDatasetComposeSelectItem {
  readonly source?: string;
  readonly column: string;
  readonly alias?: string;
  readonly label?: string;
}

/** Validated read-only computed SQL expression column in `sap_dataset_compose`. */
export interface SapDatasetComposeComputedColumn {
  readonly alias: string;
  readonly expr: string;
  readonly label?: string;
}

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

/** Aggregate expression definition in `sap_dataset_compose`. */
export interface SapDatasetComposeAggregation {
  readonly op: SapDatasetComposeAggregationOp;
  readonly source?: string;
  readonly column?: string;
  readonly alias?: string;
  readonly label?: string;
  readonly separator?: string;
}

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

/** Post-aggregation HAVING predicate in `sap_dataset_compose`. */
export interface SapDatasetComposeHaving {
  readonly column: string;
  readonly op: SapDatasetComposeHavingOp;
  readonly value?: string | number | boolean;
  readonly values?: readonly (string | number | boolean)[];
}

/** Sort clause in `sap_dataset_compose`. */
export interface SapDatasetComposeOrderBy {
  readonly source?: string;
  readonly column: string;
  readonly dir?: "asc" | "desc";
}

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

/** Compact structured passport returned by `sap_dataset_compose`. */
export interface SapDatasetComposeResult {
  readonly datasetId?: string;
  readonly table: string;
  readonly title: string;
  readonly env: SapEnvironment;
  readonly sources: readonly SapDatasetSource[];
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly rowCount: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
  readonly sampleRows: readonly Readonly<Record<string, unknown>>[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly materialized: boolean;
  readonly generatedSql: string;
  readonly warnings: readonly string[];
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

/** Structured column filter passed from the SAP Data Explorer widget or direct `sap.dataset.*` RPCs. */
export interface SapUIDatasetFilter {
  readonly field: string;
  readonly op: SapUIDatasetFilterOp;
  readonly value?: string | number | boolean;
  readonly values?: readonly (string | number | boolean)[];
  readonly valueTo?: string | number | boolean;
}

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

/** Paginated slice returned by `sap_ui_dataset_page`. */
export interface SapUIDatasetPageResult {
  readonly datasetId: string;
  readonly table: string;
  readonly title?: string;
  readonly env: SapEnvironment;
  readonly sources?: readonly SapDatasetSource[];
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly offset: number;
  readonly limit: number;
  readonly totalRows: number;
  readonly totalFiltered: number;
  readonly elapsedMs: number;
}

/** Supported metric operators for `sap_ui_dataset_aggregate`. */
export type SapUIDatasetAggregateOp = "count" | "count_distinct" | "sum" | "avg" | "min" | "max";

/** Metric specification for `sap_ui_dataset_aggregate`. */
export interface SapUIDatasetAggregateMetric {
  readonly field?: string;
  readonly op: SapUIDatasetAggregateOp;
  readonly alias?: string;
}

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

/** Grouped aggregation response returned by `sap_ui_dataset_aggregate`. */
export interface SapUIDatasetAggregateResult {
  readonly datasetId: string;
  readonly groupBy: readonly string[];
  readonly columns: readonly string[];
  readonly groups: readonly Readonly<Record<string, unknown>>[];
  readonly totalGroups: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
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

/** Base64-encoded export response returned by `sap_ui_dataset_export` and `sap.dataset.export`. */
export interface SapUIDatasetExportResult {
  readonly datasetId: string;
  readonly format: SapUIDatasetExportFormat;
  readonly filename: string;
  readonly mimeType: string;
  readonly contentBase64: string;
  readonly byteSize: number;
  readonly rowCount: number;
  readonly totalFiltered: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

/** Request payload for the direct read-only `sap.dataset.meta` sidecar RPC. */
export interface SapDatasetMetaParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
  readonly datasetId: string;
}

/** Request payload for the direct read-only `sap.dataset.page` sidecar RPC. */
export interface SapDatasetPageParams extends SapUIDatasetPageParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
}

/** Request payload for the direct read-only `sap.dataset.aggregate` sidecar RPC. */
export interface SapDatasetAggregateParams extends SapUIDatasetAggregateParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
}

/** Request payload for the direct read-only `sap.dataset.distinct` sidecar RPC. */
export interface SapDatasetDistinctParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
  readonly datasetId: string;
  readonly field: string;
  readonly filters?: readonly SapUIDatasetFilter[];
  readonly globalSearch?: string;
  readonly search?: string;
  readonly limit?: number;
}

/** One distinct column value and its row count returned by `sap.dataset.distinct`. */
export interface SapDatasetDistinctValue {
  readonly value: unknown;
  readonly count: number;
}

/** Faceted distinct-values response returned by `sap.dataset.distinct`. */
export interface SapDatasetDistinctResult {
  readonly datasetId: string;
  readonly field: string;
  readonly values: readonly SapDatasetDistinctValue[];
  readonly totalDistinct: number;
  readonly truncated: boolean;
  readonly elapsedMs: number;
}

/** Request payload for the direct read-only `sap.dataset.export` sidecar RPC. */
export interface SapDatasetExportParams extends SapUIDatasetExportParams {
  readonly workspaceId?: string;
  readonly workspaceRoot?: string;
}

/** Mode for SAP Pull Request writing style instructions. */
export type SapPrWritingStyleMode = "inherit" | "custom";

/** Persisted SAP Pull Request writing style configuration. */
export interface SapPrWritingStyleConfig {
  readonly mode: SapPrWritingStyleMode;
  readonly customInstructions: string;
}

/** Input parameters for `sap.settingsSetPrWritingStyle`. */
export interface SapSettingsSetPrWritingStyleParams {
  readonly revision?: number;
  readonly mode: SapPrWritingStyleMode;
  readonly customInstructions?: string;
}

/** Compact summary of a parsed `sap-architecture.json` document. */
export interface SapArchitectureConfigSummary {
  readonly schemaVersion: number;
  readonly rules?: number;
}

/** Input parameters for `sap.settingsArchitectureGet`. */
export interface SapSettingsArchitectureGetParams {
  readonly profileId: string;
  readonly path?: string;
}

/** Response contract for `sap.settingsArchitectureGet`. */
export interface SapSettingsArchitectureGetResult {
  readonly profileId: string;
  readonly path: string;
  readonly configuredPath?: string;
  readonly exists: boolean;
  readonly content: string;
  readonly template: string;
  readonly parseError?: string;
  readonly digest?: string;
  readonly summary?: SapArchitectureConfigSummary;
}

/** Input parameters for `sap.settingsArchitectureSave`. */
export interface SapSettingsArchitectureSaveParams {
  readonly profileId: string;
  readonly path?: string;
  readonly content: string;
  readonly expectedDigest?: string;
}

/** Response contract for `sap.settingsArchitectureSave`. */
export interface SapSettingsArchitectureSaveResult {
  readonly path: string;
  readonly exists: boolean;
  readonly content: string;
  readonly digest: string;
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

/** Lifecycle status of an SAP Pull Request. */
export type SapPrStatus =
  | "open"
  | "merging"
  | "reconciling"
  | "checkpoint_pending"
  | "merged"
  | "needs_attention"
  | "closed";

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

/** Actor metadata for SAP PR commits, comments, reviews, and activity entries. */
export interface SapPrActor {
  readonly kind?: "user" | "agent" | "system";
  readonly id?: string;
  readonly login?: string;
  readonly name?: string | null;
  readonly avatarUrl?: string | null;
  readonly isBot?: boolean;
}

/**
 * Touched SAP repository object reference.
 * Only for Diff/Commits views — never render on PR cards or PR list rows.
 */
export interface SapPrObjectRef {
  readonly pgmid?: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly objectKey?: string;
  readonly methods?: readonly string[];
  readonly paths?: readonly string[];
  readonly package?: string;
  readonly packageName?: string;
}

/** Alias aligned with `takt-core` `SapPrTouchedObject`. */
export type SapPrTouchedObject = SapPrObjectRef;

/** Check evaluation record on an SAP Pull Request. */
export interface SapPrCheck {
  readonly id?: string;
  readonly kind?: SapPrCheckName;
  readonly name?: SapPrCheckName;
  readonly status: SapPrCheckState;
  readonly summary?: string;
  readonly description?: string;
  readonly reason?: string;
  readonly blocking?: boolean;
  readonly required?: boolean;
  readonly url?: string;
  readonly log?: string;
  readonly rerunnable?: boolean;
  readonly commitOid?: string;
  readonly updatedAt?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Alias aligned with `takt-core` `SapPrCheckRecord`. */
export type SapPrCheckRecord = SapPrCheck;

/** Status of a post-publish ATC run attached to a SAP PR or legacy publication. */
export type SapPrPostAtcStatus =
  | "pending"
  | "running"
  | "passed"
  | "warning"
  | "action_required"
  | "error"
  | "skipped";

/** Trigger origin of a post-publish ATC run. */
export type SapPrPostAtcTrigger = "auto" | "manual";

/** Post-publish ATC finding mirrored from `sap.ATCFinding`. */
export interface SapPrPostAtcFinding {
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

/** Post-publish ATC target descriptor. */
export interface SapPrPostAtcTarget {
  readonly kind: SapAtcScopeKind | (string & {});
  readonly objectType?: string;
  readonly objectName?: string;
  readonly package?: string;
  readonly trkorr?: string;
}

/** Structured post-publish ATC result stored on a SAP PR or publication history entry. */
export interface SapPrPostAtcResult {
  readonly status: SapPrPostAtcStatus;
  readonly trigger: SapPrPostAtcTrigger;
  readonly threshold?: SapAtcGateThreshold;
  readonly action?: SapAtcGateAction;
  readonly summary: SapAtcSummary;
  readonly violatingSummary: SapAtcSummary;
  readonly violatingCount: number;
  readonly variant?: string;
  readonly scope: SapPrPostAtcTarget;
  readonly targetLabel?: string;
  readonly env?: SapResolvedEnvironment;
  readonly system?: string;
  readonly client?: string;
  readonly findings: readonly SapPrPostAtcFinding[];
  readonly targets?: readonly SapPrPostAtcTarget[];
  readonly checkedAt?: string;
  readonly updatedAt?: string;
  readonly error?: string;
  readonly errorCode?: string;
  readonly commitOid?: string;
  readonly publicationId?: string;
}

/** Wire blocker set on a PR when a related action_required post-ATC result blocks publication. */
export interface SapPrPostAtcBlocker {
  readonly prId?: string;
  readonly prNumber?: number;
  readonly entryId?: string;
  readonly title?: string;
  readonly summary: SapAtcSummary;
  readonly violatingSummary: SapAtcSummary;
  readonly status: "action_required";
}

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

/** Commit snapshot recorded in an SAP Pull Request. */
export interface SapPrCommit {
  readonly oid: string;
  readonly parentOid?: string;
  readonly contentHash: string;
  readonly seq?: number;
  readonly message?: string;
  readonly title?: string;
  readonly body?: string;
  readonly author?: SapPrActor | null;
  readonly createdAt?: string;
  readonly timestamp?: string;
  readonly beforeFiles?: Readonly<Record<string, string>>;
  readonly afterFiles?: Readonly<Record<string, string>>;
  readonly touchedObjects?: readonly SapPrObjectRef[];
  readonly steps?: readonly Readonly<Record<string, unknown>>[];
  readonly replaceSteps?: boolean;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

/** Alias aligned with `takt-core` `SapPrCommitRecord`. */
export type SapPrCommitRecord = SapPrCommit;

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

/** Issue comment or inline thread comment on an SAP Pull Request. */
export interface SapPrComment {
  readonly id: string;
  readonly kind?: "issue-comment" | "review-comment" | "review" | (string & {});
  readonly author?: SapPrActor | null;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt?: string;
  readonly editedAt?: string;
  readonly path?: string;
  readonly reviewState?: SapPrReviewVerdict | (string & {});
}

/** Alias aligned with `takt-core` `SapPrCommentRecord`. */
export type SapPrCommentRecord = SapPrComment;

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

/** Inline comment summary emitted with `"sap.pr.reviewSubmitted"`. */
export interface SapPrReviewInlineComment {
  readonly threadId: string;
  readonly path: string;
  readonly line: number;
  readonly side: SapPrReviewSide;
  readonly body: string;
}

/** Inline review thread on an SAP Pull Request diff. */
export interface SapPrThread {
  readonly id: string;
  readonly path: string;
  readonly line?: number;
  readonly side?: "LEFT" | "RIGHT" | "left" | "right";
  readonly commitOid?: string;
  readonly resolved?: boolean;
  readonly isResolved?: boolean;
  readonly isOutdated?: boolean;
  readonly canResolve?: boolean;
  readonly resolvedBy?: SapPrActor | string;
  readonly resolvedAt?: string;
  readonly comments: readonly SapPrComment[];
  readonly createdAt?: string;
  readonly updatedAt?: string;
}

/** Alias for `SapPrThread`. */
export type SapPrReviewThread = SapPrThread;

/** Alias aligned with `takt-core` `SapPrReviewThreadRecord`. */
export type SapPrReviewThreadRecord = SapPrThread;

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

/** Single layer in an SAP PR dependency stack. */
export interface SapPrStackLayer {
  readonly prId: string;
  readonly prNumber: number;
  readonly title: string;
  readonly state: SapPrStatus;
  readonly depth: number;
  readonly dependsOn?: string;
  readonly isCurrent?: boolean;
}

/** Membership metadata of an SAP PR within a dependency stack. */
export interface SapPrStackMembership {
  readonly prId: string;
  readonly rootPrId: string;
  readonly depth: number;
  readonly totalInChain: number;
  readonly parentPrId?: string;
  readonly parentPrNumber?: number;
  readonly parentState?: SapPrStatus;
  readonly childPrIds?: readonly string[];
  readonly blockedByParent: boolean;
}

/** Stack topology summary for an SAP Pull Request. */
export interface SapPrStackInfo {
  readonly base: SapPrBaseEnv;
  readonly layers: readonly SapPrStackLayer[];
  readonly membership?: SapPrStackMembership;
}

/** Human-signed ADR-0003 merge approval grant bound to a specific commit content hash. */
export interface SapPrMergeApprovalGrant {
  readonly id: string;
  readonly prId: string;
  readonly commitOid: string;
  readonly contentHash: string;
  readonly effectiveTargetDigest?: string;
  readonly profileId: string;
  readonly approvedBy?: SapPrActor | string;
  readonly approvedAt: string;
  readonly expiresAt?: string;
  readonly revoked?: boolean;
  readonly revokedReason?: string;
}

/** Summary of the most recent merge job attached to an SAP Pull Request. */
export interface SapPrMergeJob {
  readonly jobId: string;
  readonly commitOid?: string;
  readonly state: SapJobStatus | (string & {});
  readonly phase?: SapJobPhase;
  readonly label?: string;
  readonly completedSteps?: number;
  readonly totalSteps?: number;
  readonly pct?: number;
  readonly resumeAttempt?: number;
  readonly maxResumeAttempts?: number;
  readonly transport?: string;
  readonly createdTransport?: string;
  readonly pendingTransportCreate?: boolean;
  readonly transportCreateAttemptedAt?: string;
  readonly startedAt?: string;
  readonly finishedAt?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly pushReportId?: string;
}

/** Alias aligned with `takt-core` `SapPrMergeJobSummary`. */
export type SapPrMergeJobSummary = SapPrMergeJob;

/** Reconciliation report comparing local SAP PR commit against live SAP system state. */
export interface SapPrReconcileReport {
  readonly checkedAt: string;
  readonly commitOid?: string;
  readonly inSync?: boolean;
  readonly outcome?:
    | "merged"
    | "checkpoint_pending"
    | "auto_resuming"
    | "reverted_to_open"
    | "needs_attention"
    | (string & {});
  readonly driftedObjects?: readonly string[];
  readonly recordedSteps?: number;
  readonly remainingSteps?: number;
  readonly unknownSteps?: number;
  readonly conflictReason?: string;
  readonly summary?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

/** Alias aligned with `takt-core` `SapPrReconcileReportSummary`. */
export type SapPrReconcileReportSummary = SapPrReconcileReport;

/** Durable local checkpoint finalization status after SAP publication is confirmed. */
export interface SapPrPendingCheckpoint {
  readonly commitOid?: string;
  readonly transport?: string;
  readonly confirmedAt: string;
  readonly completedSteps?: number;
  readonly totalSteps?: number;
  readonly attempts?: number;
  readonly lastAttemptAt?: string;
  readonly lastErrorCode?: string;
  readonly lastError?: string;
}

/** Full SAP Pull Request model synchronized with `sidecar/internal/sappr/types.go`. */
export interface SapPullRequest {
  readonly schemaVersion?: number;
  readonly id: string;
  readonly number: number;
  readonly repository?: string;
  readonly workspaceId: string;
  readonly worktreePath?: string;
  readonly branch?: string;
  readonly profileId: string;
  readonly ownerThreadId?: string;
  readonly baseEnv: SapPrBaseEnv;
  readonly title: string;
  readonly body?: string;
  readonly state: SapPrStatus;
  readonly isDraft?: boolean;
  readonly dependsOn?: string;
  readonly dependsOnPrId?: string | null;
  readonly dependsOnNumber?: number;
  readonly requestedTransport?: string;
  readonly transport?: string;
  readonly resolvedTransport?: string;
  readonly pendingTransportCreate?: boolean;
  readonly transportCreateAttemptedAt?: string;
  readonly baseBaseline?: Readonly<Record<string, string>>;
  readonly headCommitOid?: string;
  readonly commits: readonly SapPrCommit[];
  readonly checks?: readonly SapPrCheck[];
  readonly comments?: readonly SapPrComment[];
  readonly reviewThreads?: readonly SapPrThread[];
  readonly activeJobId?: string;
  readonly sapConfirmedAt?: string;
  readonly pendingCheckpoint?: SapPrPendingCheckpoint;
  readonly approvalGrant?: SapPrMergeApprovalGrant;
  readonly lastMergeJob?: SapPrMergeJob;
  readonly mergeJob?: SapPrMergeJob;
  readonly lastReconcile?: SapPrReconcileReport;
  readonly reconcileReport?: SapPrReconcileReport;
  readonly postAtc?: SapPrPostAtcResult;
  readonly blockedByPostAtc?: SapPrPostAtcBlocker;
  readonly reasons?: SapPrReasons;
  readonly stack?: SapPrStackInfo;
  readonly author?: SapPrActor | null;
  readonly mergedBy?: SapPrActor | null;
  readonly additions?: number;
  readonly deletions?: number;
  readonly changedFiles?: number;
  readonly reviewDecision?: SapPrReviewDecision | (string & {});
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt?: string;
  readonly closedAt?: string;
  readonly legacyPlanIds?: readonly string[];
}

/** Alias aligned with `takt-core` `SapPullRequestRecord`. */
export type SapPullRequestRecord = SapPullRequest;

/** Background job category managed by `sidecar/internal/jobs`. */
export type SapJobKind = "pr_merge" | "pr_reconcile" | "pr_checks" | "pr_commit_prepare";

/** Alias aligned with `takt-core` `SapBackgroundJobKind`. */
export type SapBackgroundJobKind = SapJobKind;

/** Lifecycle status of a background SAP job. */
export type SapJobStatus = "queued" | "running" | "succeeded" | "failed" | "superseded";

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

/** Telemetry metric for a single phase of a background job. */
export interface SapJobPhaseMetric {
  readonly phase: string;
  readonly durationMs: number;
  readonly httpCalls?: number;
  readonly waves?: number;
  readonly cacheHits?: number;
  readonly cacheMisses?: number;
  readonly startedAt?: string;
  readonly finishedAt?: string;
}

/** Alias aligned with `takt-core` `SapBackgroundJobPhaseMetric`. */
export type SapBackgroundJobPhaseMetric = SapJobPhaseMetric;

/** Background job record returned by `sap.jobs.list` and job push events. */
export interface SapBackgroundJob {
  readonly id: string;
  readonly kind: SapJobKind;
  readonly workspaceId: string;
  readonly profileId: string;
  readonly ownerThreadId?: string;
  readonly prId: string;
  readonly prNumber: number;
  readonly commitOid: string;
  readonly state: SapJobStatus;
  readonly phase: SapJobPhase;
  readonly label: string;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly pct: number;
  readonly stepStates?: readonly SapPrStepState[];
  readonly resumeAttempt?: number;
  readonly maxResumeAttempts?: number;
  readonly nextRetryAt?: string;
  readonly createdTransport?: string;
  readonly errorCode?: string;
  readonly errorMessage?: string;
  readonly phaseStats?: readonly SapJobPhaseMetric[];
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string;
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
}

/** Response contract for `sap.pr.get`. */
export interface SapPrGetResult {
  readonly pr: SapPullRequest;
  /** @deprecated No longer emitted by `sap.pr.get`; use `pr`. */
  readonly pullRequest?: SapPullRequest;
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

/** Derived status flags exposed on an SAP Pull Request wire record. */
export interface SapPrReasons {
  readonly stale: boolean;
  readonly conflict?: boolean;
  readonly foreignLock?: boolean;
  readonly lockedByOtherTransport?: boolean;
  readonly blockedReason?: "stale_source" | "conflict" | "foreign_lock" | (string & {});
  readonly foreignTransport?: string;
  readonly conflictingObjects?: readonly string[];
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

/** Status of one entry in `sap.publications.history`. */
export type PublicationHistoryEntryStatus =
  | "published"
  | "partial_write_possible"
  | "superseded"
  | "cancelled"
  | "error"
  | "rejected"
  | "dismissed";

/** Status of one batch step in `sap.publications.history`. */
export type PublicationHistoryStepStatus =
  | "published"
  | "transferred"
  | "unknown"
  | "unattempted"
  | "cancelled"
  | "error"
  | "skipped"
  | "rejected";

/** Diff line/file totals on a publication history entry or object state. */
export interface PublicationEntryDiffStats {
  readonly added: number;
  readonly deleted: number;
  readonly fileCount: number;
}

/** Diff line totals on a batch step in `sap.publications.history`. */
export interface PublicationStepDiffStats {
  readonly added: number;
  readonly deleted: number;
}

/** One step inside a batch entry in `sap.publications.history`. */
export interface PublicationHistoryStep {
  readonly index: number;
  readonly operation: string;
  readonly title: string;
  readonly objectType: string | null;
  readonly objectName: string | null;
  readonly method: string | null;
  readonly blocks: readonly string[];
  readonly status: PublicationHistoryStepStatus;
  readonly transport: string | null;
  readonly task: string | null;
  readonly localPath: string | null;
  readonly diffStats: PublicationStepDiffStats | null;
  readonly errorMessage: string | null;
  readonly errorCode?: string;
  readonly phase?: string;
  readonly mutationMayHaveOccurred: boolean;
}

/** One chronological item (newest first) in `sap.publications.history`. */
export interface PublicationHistoryEntry {
  readonly id: string;
  readonly displayNumber?: number;
  readonly displayRef?: string;
  readonly kind: string;
  readonly status: PublicationHistoryEntryStatus;
  readonly timestamp: string;
  readonly updatedAt?: string;
  readonly title: string;
  readonly description: string;
  readonly body?: string;
  readonly operation: string;
  readonly objectType: string | null;
  readonly objectName: string | null;
  readonly method: string | null;
  readonly blocks: readonly string[];
  readonly transport: string | null;
  readonly task: string | null;
  readonly localPath: string | null;
  readonly diffPlanId: string | null;
  readonly diffAvailable: boolean;
  readonly diffStats: PublicationEntryDiffStats | null;
  readonly errorMessage: string | null;
  readonly mutationMayHaveOccurred: boolean;
  readonly canReconcile: boolean;
  readonly canPrepareRemaining: boolean;
  readonly remainingStepCount: number;
  readonly uncertainStepIndex?: number;
  readonly failedStepIndex?: number;
  readonly cancelPhase?: string;
  readonly errorCode?: string;
  readonly dismissedUnknown?: boolean;
  readonly steps: readonly PublicationHistoryStep[];
  readonly dismissedBy?: string;
  readonly withdrawnByAgent?: boolean;
  readonly withdrawnAt?: string;
  readonly withdrawReason?: string;
  readonly supersedes?: string;
  readonly supersedesRef?: string;
  readonly supersededBy?: string;
  readonly supersededByRef?: string;
  readonly supersededAt?: string;
  readonly dismissedPartial?: boolean;
  readonly updateNote?: string;
  readonly postAtc?: SapPrPostAtcResult;
}

/** One state node in an object's snapshot/publication chain (`baseline -> rev:N -> current`). */
export interface PublishedObjectState {
  readonly id: string;
  readonly kind: "baseline" | "publication" | "current" | string;
  readonly stepNumber: number;
  readonly label: string;
  readonly isCurrent: boolean;
  readonly operation?: string;
  readonly operationId?: string | null;
  readonly entryId?: string | null;
  readonly batchStep?: number | null;
  readonly timestamp?: string;
  readonly transport?: string | null;
  readonly task?: string | null;
  readonly blocks: readonly string[];
  readonly methods: readonly string[];
  readonly diffAvailable: boolean;
  readonly diffStats?: PublicationEntryDiffStats;
}

/** Summary of one unique SAP object published or locally modified in the current worktree. */
export interface PublishedObjectSummary {
  readonly objectType: string;
  readonly objectName: string;
  readonly label: string;
  readonly lastOperation: string;
  readonly actionLabel: string;
  readonly sourceState: string | null;
  readonly activationIssues: boolean;
  readonly methods: readonly string[];
  readonly blocks: readonly string[];
  readonly transport: string | null;
  readonly task: string | null;
  readonly localPath: string | null;
  readonly updatedAt: string;
  readonly publishCount: number;
  readonly hasLocalChanges: boolean;
  readonly diffStats?: PublicationEntryDiffStats;
  readonly cumulativeDiffAvailable: boolean;
  readonly states: readonly PublishedObjectState[];
}

/** Summary of one CTS transport request and its subtasks used in publications. */
export interface PublishedTransportSummary {
  readonly transport: string;
  readonly tasks: readonly string[];
  readonly objectCount: number;
}

/** Aggregated counts, objects, transports, and Markdown receipt for `sap.publications.history`. */
export interface PublicationsSummary {
  readonly publishedCount: number;
  readonly partialWriteCount: number;
  readonly supersededCount: number;
  readonly cancelledCount: number;
  readonly errorCount: number;
  readonly rejectedCount: number;
  readonly objectCount: number;
  readonly objects: readonly PublishedObjectSummary[];
  readonly transports: readonly PublishedTransportSummary[];
  readonly markdown: string;
}

/** Strict JSON response contract of `sap.publications.history`. */
export interface PublicationsHistoryResult {
  readonly workspaceId: string;
  readonly worktreeName: string;
  readonly branch: string;
  readonly system: string;
  readonly client: string;
  readonly summary: PublicationsSummary;
  readonly entries: readonly PublicationHistoryEntry[];
}

/** Top-level verdict returned by `sap.operations.recovery.inspect`. */
export type RecoveryVerdict = "matched" | "diverged" | "error";

/** Per-step verdict status returned by `sap.operations.recovery.inspect`. */
export type RecoveryStepVerdictStatus =
  | "confirmed"
  | "matched"
  | "diverged"
  | "not_applied"
  | "unattempted"
  | "error";

/** Read-only reconciliation verdict for one operation or batch step. */
export interface RecoveryStepVerdict {
  readonly index: number;
  readonly operation: string;
  readonly title: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly method?: string;
  readonly localPath?: string;
  readonly stepState: string;
  readonly status: RecoveryStepVerdictStatus;
  readonly sapExists?: boolean;
  readonly ctsVerified?: boolean;
  readonly transport?: string;
  readonly task?: string;
  readonly willResume: boolean;
  readonly message?: string;
}

/** Redacted SAP-vs-local source diff item produced by `sap.operations.recovery.inspect`. */
export interface RecoveryDiffItem {
  readonly stepIndex: number;
  readonly operation: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly part?: string;
  readonly method?: string;
  readonly localPath?: string;
  readonly sapSource: string;
  readonly localSource: string;
  readonly expectedSource?: string;
  readonly unifiedDiff: string;
  readonly added: number;
  readonly deleted: number;
  readonly truncated?: boolean;
}

/** Parameters for `sap.operations.recovery.inspect`. */
export interface RecoveryInspectParams {
  readonly workspaceId?: string;
  readonly id: string;
  readonly argsFile?: string;
  readonly ownPlan?: boolean;
}

/** Response contract of `sap.operations.recovery.inspect`. */
export interface RecoveryInspectResult {
  readonly token: string | null;
  readonly reads: readonly Readonly<Record<string, unknown>>[];
  readonly comparison?: unknown;
  readonly complete: boolean;
  readonly sourceWorktreeMissing?: boolean;
  readonly reconciledApplied?: boolean;
  readonly canResumeAfterReconcile?: boolean;
  readonly resumeFromStepIndex?: number;
  readonly resumeStepCount?: number;
  readonly verdict: RecoveryVerdict;
  readonly errorMessage?: string;
  readonly reconciledTransport?: string;
  readonly reconciledTask?: string;
  readonly remainingStepCount: number;
  readonly steps: readonly RecoveryStepVerdict[];
  readonly diffs: readonly RecoveryDiffItem[];
}

/** Parameters for `sap.operations.prepareRemaining`. */
export interface PrepareRemainingParams {
  readonly workspaceId?: string;
  readonly id: string;
  readonly recoveryToken?: string;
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

/** Thread-scoped SAP profile binding returned by `sap.binding.get` and `sap.binding.set` (`#91`). */
export interface SapBinding {
  readonly threadId: string;
  readonly version: number;
  readonly profileId: string;
  readonly source: SapBindingSource;
  readonly mode: SapBindingMode;
  readonly mixed: boolean;
  readonly diagnostic?: SapBindingDiagnostic;
}

/** Payload of the single `sap.binding.changed` event (`#91`). */
export type SapBindingChangedEvent = Pick<SapBinding, "threadId" | "profileId" | "source">;

/** Parameters for `sap.binding.set` (`#91`). */
export interface SapSetBindingParams {
  readonly threadId: string;
  readonly profileId: string;
  readonly expectedVersion?: number;
}

/** Response of `sap.binding.set` (`#91`). */
export interface SapSetBindingResult extends SapBinding {
  readonly undoUntil?: number;
}

/** Parameters for `sap.binding.assignOwner` (`#91`). */
export interface SapAssignOwnerParams {
  readonly threadId: string;
  readonly workId: string;
  readonly ownerThreadId: string;
}

/** Response of `sap.binding.assignOwner` (`#91`). */
export interface SapAssignOwnerResult {
  readonly workId: string;
  readonly ownerThreadId: string;
}
