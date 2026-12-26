import type { AbapOutlineNode } from "../navigation/abapOutlineTypes";
import type {
  AbapUnitResult,
  AttachableWorktree,
  AuditEventKind,
  AuditEventOutcome,
  AuditQueryResult,
  AvailableProfile,
  BatchPlan,
  BranchCatalog,
  BranchOverlapOwnerMetadata,
  BranchOverlapReason,
  BranchOverlapSeverity,
  BranchOverlapTransition,
  BridgeStatus,
  BugReportCheckGlabStatus,
  BugReportComponent,
  BugReportDraft,
  BugReportErrorCode,
  BugReportingConfig,
  BugReportingMode,
  BugReportMetadata,
  BugReportRecord,
  BugReportSeverity,
  BugReportStatus,
  Checkout,
  ClassOverview,
  Collision,
  CollisionReport,
  CredentialMode,
  DiffFileEntry,
  DiffSnapshotPayload,
  DryRunPreviewResult,
  EnvPolicyDecision,
  EnvPolicyStatus,
  ExportPlan,
  ExportStep,
  FmDiagnostics,
  GitChoice,
  InspectorViewDocument,
  JsonObject,
  JsonValue,
  Login,
  Plan,
  PlanState,
  ProposalLifecycleFields,
  RecoveryPlan,
  RecoveryReview,
  SapAtcGateAction,
  SapAtcGateThreshold,
  SapBugReportCheckGlabParams,
  SapBugReportCheckGlabResult,
  SapBugReportConfirmParams,
  SapBugReportConfirmResult,
  SapBugReportEvent,
  SapBugReportInput,
  SapBugReportListResult,
  SapBugReportRejectParams,
  SapBugReportRejectResult,
  SapBugReportResult,
  SapEnvCapabilities,
  SapEnvironment,
  SapLandscapeErrorCode,
  SapResolvedEnvironment,
  SettingsProject,
  SettingsSystem,
  Snapshot,
  SourceMatch,
  TableSnapshot,
  TableViewDocument,
  TargetProfile,
  Tool,
  TransportOptions,
  TransportStatus,
  Workspace,
} from "./models";

export type SapCallerSurface = "panel" | "editor" | "settings";

export type SapContributionId =
  | "sap"
  | "repository"
  | "operations"
  | "sap-diff"
  | "sap-inspect"
  | "sap-table";

export interface SapCallerContext {
  readonly surface: SapCallerSurface;
  readonly contributionId: SapContributionId;
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
}

export interface SapAdeRpcRequest<P = Readonly<Record<string, unknown>>> {
  readonly params?: P | undefined;
  readonly caller?: SapCallerContext | undefined;
}

export type SapAdeRpcErrorCode =
  | "auth_invalid"
  | "insufficient_scope"
  | "not_found"
  | "rpc_error"
  | SapLandscapeErrorCode
  | "ATC_GATE_BLOCKED"
  | "ATC_ACTION_REQUIRED"
  | "SAP_ATC_UNAVAILABLE"
  | "SAP_OPERATION_UNRESOLVED"
  | "SAP_AGENT_REVIEW_NOT_FOUND"
  | (string & {});

export type CoreFailureEffect = "none" | "unknown" | "partial" | "confirmed";

export type CoreFailureRetryPolicy = "none" | "safe" | "after_reconcile" | "after_user_action";

export interface CoreFailure {
  readonly code: string;
  readonly phase?: string | undefined;
  readonly effect: CoreFailureEffect;
  readonly retry: CoreFailureRetryPolicy;
  readonly message?: string | undefined;
  readonly details?: JsonObject | undefined;
}

export type SapVerificationStatus = "VERIFIED" | "MISMATCH" | "UNVERIFIABLE";

export interface SapVerificationResult {
  readonly status: SapVerificationStatus;
  readonly phase: string;
  readonly mutationMayHaveOccurred: boolean;
  readonly expected?: unknown;
  readonly actual?: unknown;
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
}

export type SapAdeRpcResponse<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: SapAdeRpcErrorCode;
      readonly error: string;
      readonly requiredScope?: string | undefined;
      readonly reviewState?: "stale" | "unknown" | undefined;
      readonly uncertain?: boolean | undefined;
      readonly failure?: CoreFailure | undefined;
      readonly details?: JsonObject | undefined;
    };

export type SapSecretBackend = "keychain" | "safeStorage" | "1password" | "file-0600" | "none";

export interface SapSecretProtection {
  readonly protected: boolean;
  readonly backend: SapSecretBackend;
  readonly detail?: string | undefined;
}

export type SapDiagnosticsEnvironment = "DEV" | "TEST" | "PRD";

export interface SapDiagnosticsCollectRequest {
  readonly errorLimit?: number | undefined;
}

export interface SapDiagnosticsErrorEntry {
  readonly timestamp: string | null;
  readonly kind: string;
  readonly code: string | null;
  readonly message: string;
}

/** Anonymized bug-report diagnostics from the host-owned `sap.diagnostics.collect` RPC. */
export interface SapDiagnosticsCollectResult {
  readonly generatedAt: string;
  readonly app: {
    readonly appVersion: string | null;
    readonly adapterVersion: string;
    readonly hostMode: "desktop" | "web" | "server";
  };
  readonly os: { readonly platform: string; readonly release: string; readonly arch: string };
  readonly runtime: { readonly node: string };
  readonly sidecar: { readonly available: boolean; readonly version: string | null };
  readonly secrets: { readonly backend: SapSecretBackend; readonly protected: boolean };
  readonly profiles: {
    readonly available: boolean;
    readonly total: number;
    readonly byEnvironment: Readonly<Record<SapDiagnosticsEnvironment, number>>;
  };
  readonly recentErrors: readonly SapDiagnosticsErrorEntry[];
  readonly markdown: string;
}

export interface SapAdeHealthResponse {
  readonly ok: true;
  readonly enabled: boolean;
  readonly version: string;
  readonly canOperate: boolean;
  readonly secretProtection: SapSecretProtection;
  readonly goSidecar: {
    readonly available: boolean;
    readonly executable: string;
  };
}

export type SapAdePushTopic =
  | "sap.operations.changed"
  | "sap.operations.progress"
  | "sap.binding.changed"
  | "sap.collision.ownershipChanged"
  | "sap.agent.changed"
  | "sap.audit.changed"
  | "sap.policy.changed"
  | "sap.settings.changed"
  | "sap.navigation"
  | "sap.panel.open"
  | "sap.view.opened"
  | "sap.openLocalFile"
  | "sap.status.changed"
  | "sap.notification"
  | "sap.bugReport.pending"
  | "sap.bugReport.updated"
  | "sap.bugReport.submitted"
  | "sap.job.changed"
  | "sap.pr.changed"
  | "sap.pr.mergeProgress"
  | "sap.pr.reviewSubmitted";

export type SapAdeWsServerFrame =
  | { readonly type: "ready"; readonly canOperate: boolean; readonly timestamp: number }
  | { readonly type: "ping"; readonly timestamp: number }
  | {
      readonly type: "event";
      readonly topic: SapAdePushTopic;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly timestamp: number;
    };

export type SapNotificationTone = "info" | "success" | "warning" | "error";

type SapOperationProgressStepState =
  | "pending"
  | "running"
  | "confirmed"
  | "failed_preflight"
  | "unknown"
  | "unattempted";

export interface SapOperationProgressEvent {
  readonly topic: "sap.operations.progress";
  readonly workspaceId: string;
  readonly planId: string;
  readonly kind: "operation" | "batch" | "method" | "source";
  readonly phase:
    | "starting"
    | "step_running"
    | "step_done"
    | "step_failed"
    | "step_unknown"
    | "settled";
  readonly state:
    | "submitting"
    | "confirmed"
    | "partial_stopped"
    | "failed_preflight"
    | "unknown"
    | "error";
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly objectName?: string | undefined;
  readonly objectType?: string | undefined;
  readonly stepStates?: readonly SapOperationProgressStepState[] | undefined;
  readonly pct: number;
  readonly task?: string | null | undefined;
  readonly errorMessage?: string | undefined;
}

export interface SapCollisionOwnershipChangedEvent extends BranchOverlapOwnerMetadata {
  readonly topic: "sap.collision.ownershipChanged";
  readonly transition: BranchOverlapTransition;
  readonly severity: BranchOverlapSeverity | "none";
  readonly reason: BranchOverlapReason;
  readonly workspaceId: string;
  readonly targetThreadId?: string | undefined;
  readonly objectKey: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly methods?: readonly string[] | undefined;
  readonly agentSignal: string;
}

export type BranchOverlapOwnershipChangedEvent = SapCollisionOwnershipChangedEvent;

export type {
  BugReportCheckGlabStatus,
  BugReportComponent,
  BugReportDraft,
  BugReportErrorCode,
  BugReportingConfig,
  BugReportingMode,
  BugReportMetadata,
  BugReportRecord,
  BugReportSeverity,
  BugReportStatus,
  SapBugReportCheckGlabParams,
  SapBugReportCheckGlabResult,
  SapBugReportConfirmParams,
  SapBugReportConfirmResult,
  SapBugReportEvent,
  SapBugReportInput,
  SapBugReportListResult,
  SapBugReportRejectParams,
  SapBugReportRejectResult,
  SapBugReportResult,
};

export interface SapBugReportServerEvent extends SapBugReportEvent {
  readonly topic: "sap.bugReport.pending" | "sap.bugReport.updated" | "sap.bugReport.submitted";
}

export type SapServerEvent =
  | SapOperationProgressEvent
  | SapCollisionOwnershipChangedEvent
  | SapBugReportServerEvent
  | (SapJobChangedEvent & { readonly topic: "sap.job.changed" })
  | (SapPrChangedEvent & { readonly topic: "sap.pr.changed" })
  | (SapPrMergeProgressEvent & { readonly topic: "sap.pr.mergeProgress" })
  | (SapPrReviewSubmittedEvent & { readonly topic: "sap.pr.reviewSubmitted" })
  | {
      readonly topic: "sap.operations.changed";
      readonly workspaceId?: string | undefined;
      readonly removed?: boolean | undefined;
    }
  | {
      readonly topic: "sap.binding.changed";
      readonly workspaceId?: string | undefined;
      readonly threadId?: string | undefined;
      readonly profileId?: string | undefined;
      readonly source?: SapThreadBindingSource | undefined;
    }
  | {
      readonly topic: "sap.settings.changed";
      readonly workspaceId?: string | undefined;
    }
  | {
      readonly topic: "sap.agent.changed";
      readonly workspaceId: string;
    }
  | {
      readonly topic: "sap.audit.changed";
      readonly workspaceId?: string | undefined;
      readonly id?: string | undefined;
      readonly kind?: string | undefined;
      readonly outcome?: string | undefined;
    }
  | {
      readonly topic: "sap.policy.changed";
      readonly workspaceId?: string | undefined;
    }
  | {
      readonly topic: "sap.navigation";
      readonly panel: "sap" | "repository" | "operations";
      readonly screen?: "approvals" | "refresh" | "settings" | undefined;
      readonly workspaceId?: string | undefined;
    }
  | {
      readonly topic: "sap.view.opened";
      readonly workspaceId: string;
      readonly viewKind: "diff" | "inspector" | "table" | "history";
      readonly viewId: string;
      readonly token?: string | undefined;
      readonly snapshotPath?: string | undefined;
      readonly contentBytes?: number | undefined;
      readonly contentDigest?: string | undefined;
      readonly document:
        | DiffSnapshotPayload
        | InspectorViewDocument
        | TableViewDocument
        | Readonly<Record<string, unknown>>
        | null;
    }
  | {
      readonly topic: "sap.openLocalFile";
      readonly workspaceId: string;
      readonly relativePath: string;
      readonly line?: number | undefined;
    }
  | {
      readonly topic: "sap.status.changed";
      readonly id?: string | undefined;
      readonly workspaceId?: string | undefined;
      readonly pendingApprovals?: number | undefined;
      readonly activeAgentRequests?: number | undefined;
      readonly unresolvedTransportCreation?: number | undefined;
      readonly canOperate?: boolean | undefined;
    }
  | {
      readonly topic: "sap.notification";
      readonly workspaceId?: string | undefined;
      readonly title?: string | undefined;
      readonly message: string;
      readonly tone?: SapNotificationTone | undefined;
    };

export interface SapObjectRef {
  readonly type: string;
  readonly name: string;
  readonly comparable?: boolean | undefined;
}

export interface SapReviewDiffOpened {
  readonly path: string;
  readonly token: string;
  readonly reviewDigest: string;
  readonly canApprove: boolean;
}

export interface SapContextRequest {
  readonly workspaceRoot?: string | undefined;
  readonly projectId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly workspaceId?: string | undefined;
}

export interface SapContextResult {
  readonly workspace: Workspace | null;
  readonly attachable: AttachableWorktree | null;
  readonly canOperate: boolean;
  readonly pendingApprovals?: number | undefined;
  readonly activeAgentRequests?: number | undefined;
  readonly unresolvedTransportCreation?: number | undefined;
  readonly collisions?: readonly Collision[] | undefined;
  readonly unresolvedPlans?: readonly Plan[] | undefined;
  readonly orphanedRecoveryPlans?: readonly RecoveryPlan[] | undefined;
}

export type SapContextWireResult = Workspace | AttachableWorktree | SapContextResult | null;

export interface SapCreationOptionsResult {
  readonly projects: readonly SettingsProject[];
  readonly projectsTruncated: boolean;
  readonly defaultGit: GitChoice | null;
  readonly profiles: readonly AvailableProfile[];
}

export type SapAttachmentOptionsResult =
  | readonly AvailableProfile[]
  | {
      readonly profiles: readonly AvailableProfile[];
      readonly workspaceId?: string | undefined;
    };

export interface SapAttachRequest {
  readonly workspaceId: string;
  readonly profileId: string;
  readonly expectedRoute?: (TargetProfile & { readonly baseUrl?: string | undefined }) | undefined;
}

export type SapAttachResult = Workspace;

export interface SapCreateWorkspaceRequest {
  readonly projectId?: string | undefined;
  readonly baseBranch?: string | undefined;
  readonly profileId: string;
  readonly name: string;
  readonly expectedGit?: GitChoice | null | undefined;
  readonly expectedRoute?: (TargetProfile & { readonly baseUrl?: string | undefined }) | undefined;
}

export type SapCreateWorkspaceResult = Workspace & { readonly opened: boolean };

export type SapNavigationTakeResult = "approvals" | "refresh" | "settings" | null;

export interface SapSettingsSnapshot extends Snapshot {
  readonly protection?: SapSecretProtection | undefined;
  readonly adapterExecutable?: string | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly effectivePrWritingStyle?: SapEffectivePrWritingStyle | undefined;
}

export interface SapSettingsCatalogResult {
  readonly systems: readonly SettingsSystem[];
}

export interface SapSettingsTestEnvironmentInput extends SapSettingsEnvironmentInput {
  readonly env?: SapEnvironment | undefined;
}

export interface SapSettingsTestRequest {
  readonly profile?: Readonly<Record<string, unknown>> | undefined;
  readonly profileId?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly environment?: SapSettingsTestEnvironmentInput | undefined;
}

export interface SapSettingsTestResult {
  readonly connected: boolean;
}

export interface SapSettingsArchitectureGetParams {
  readonly profileId: string;
  readonly path?: string | undefined;
}

export interface SapSettingsArchitectureSummary {
  readonly schemaVersion: number;
  readonly rules?: number | undefined;
}

export interface SapSettingsArchitectureGetResult {
  readonly profileId: string;
  readonly path: string;
  readonly exists: boolean;
  readonly content: string;
  readonly template: string;
  readonly parseError?: string | undefined;
  readonly digest?: string | undefined;
  readonly summary?: SapSettingsArchitectureSummary | undefined;
}

export interface SapSettingsArchitectureSaveParams {
  readonly profileId: string;
  readonly path?: string | undefined;
  readonly content: string;
  readonly expectedDigest?: string | undefined;
}

export type SapSettingsArchitectureSaveRequest = SapSettingsArchitectureSaveParams;

export interface SapSettingsArchitectureSaveResult {
  readonly path: string;
  readonly exists: true;
  readonly content: string;
  readonly digest: string;
}

export interface SapSettingsSaveProfileRequest {
  readonly revision: number;
  readonly profile: Readonly<Record<string, unknown>>;
  readonly verify?: boolean | undefined;
}

export interface SapSettingsEnvironmentInput {
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly credentialMode?: CredentialMode | undefined;
  readonly userFile?: string | undefined;
  readonly passwordFile?: string | undefined;
  readonly credentials?: Login | undefined;
  readonly capabilities?: Partial<SapEnvCapabilities> | undefined;
}

export interface SapSettingsSaveEnvironmentRequest {
  readonly revision: number;
  readonly profileId: string;
  readonly env: SapEnvironment;
  readonly environment: SapSettingsEnvironmentInput;
  readonly verify?: boolean | undefined;
}

export interface SapSettingsDeleteEnvironmentRequest {
  readonly revision: number;
  readonly profileId: string;
  readonly env: Exclude<SapEnvironment, "DEV">;
  readonly confirmed: true;
}

export interface SapSettingsDuplicateProfileRequest {
  readonly revision: number;
  readonly id: string;
}

export interface SapSettingsDeleteProfileRequest {
  readonly revision: number;
  readonly id: string;
  readonly confirmed: true;
}

export interface SapSettingsImportRequest {
  readonly revision: number;
}

export interface SapSettingsSetDefaultRequest {
  readonly revision: number;
  readonly git: GitChoice | null;
}

export interface SapSettingsSetAdapterRequest {
  readonly revision: number;
  readonly timeoutSeconds: number;
}

export interface SapSettingsDetachRequest {
  readonly workspaceId: string;
  readonly profileId: string;
  readonly confirmed: true;
}

export interface SapTransportObject {
  readonly type: string;
  readonly name: string;
  readonly comparable?: boolean | undefined;
  readonly packageName?: string | null | undefined;
  readonly transports?: readonly string[] | undefined;
  readonly task?: string | undefined;
  readonly operation?: string | undefined;
}

export interface SapTransportSummary {
  readonly number: string;
  readonly text: string;
  readonly status: TransportStatus;
  readonly total: number;
}

export interface SapTransportTask {
  readonly number: string;
  readonly owner: string;
  readonly type: string;
  readonly status: string;
  readonly text?: string | undefined;
}

export interface SapTransportDetails {
  readonly number: string;
  readonly text: string;
  readonly status: TransportStatus;
  readonly objects: readonly SapTransportObject[];
  readonly offset: number;
  readonly total: number;
  readonly pageSize: number;
  readonly incomplete?: boolean | undefined;
  readonly bound?: boolean | undefined;
  readonly tasks?: readonly SapTransportTask[] | undefined;
  readonly currentUser?: string | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
}

export interface SapPackageGroup {
  readonly name: string | null;
  readonly total: number;
}

export interface SapPackageContents {
  readonly name: string | null;
  readonly offset: number;
  readonly total: number;
  readonly objects: readonly SapTransportObject[];
}

export interface SapTransportPackagesRequest {
  readonly workspaceId: string;
  readonly number: string;
  readonly refresh?: boolean | undefined;
  readonly packageName?: string | null | undefined;
  readonly groupOffset?: number | undefined;
  readonly offset?: number | undefined;
}

export interface SapTransportPackagesResult {
  readonly number: string;
  readonly text: string;
  readonly status: TransportStatus;
  readonly total: number;
  readonly incomplete: boolean;
  readonly hierarchyIncomplete: boolean;
  readonly pageSize: number;
  readonly groupOffset: number;
  readonly groupTotal: number;
  readonly groups: readonly SapPackageGroup[];
  readonly contents: SapPackageContents | null;
}

export interface SapRefreshPackageTransportRequest {
  readonly workspaceId: string;
  readonly number: string;
  readonly force?: boolean | undefined;
}

export type SapRefreshPackageTransportResult = SapTransportSummary | null;

export interface SapPackageNode {
  readonly name: string;
  readonly type: string;
  readonly description?: string | undefined;
  readonly transport?: string | null | undefined;
  readonly children?: readonly SapPackageNode[] | undefined;
  readonly incomplete?: boolean | undefined;
}

export interface SapWorkspacePackagesRequest {
  readonly workspaceId: string;
  readonly packageName?: string | null | undefined;
  readonly groupOffset?: number | undefined;
  readonly offset?: number | undefined;
}

export interface SapWorkspacePackagesResult {
  readonly total: number;
  readonly incomplete: boolean;
  readonly hierarchyIncomplete: boolean;
  readonly pageSize: number;
  readonly groupOffset: number;
  readonly groupTotal: number;
  readonly groups: readonly SapPackageGroup[];
  readonly contents: SapPackageContents | null;
  readonly version: number;
  readonly generation: number;
  readonly failures: readonly { readonly number: string; readonly message: string }[];
  readonly stale: readonly string[];
  readonly summaries: readonly SapTransportSummary[];
}

export interface SapTransportOptionsRequest {
  readonly workspaceId: string;
  readonly query?: string | undefined;
  readonly status?: TransportStatus | undefined;
  readonly includeBound?: boolean | undefined;
}

export interface SapTransportOptionsResult extends TransportOptions {
  readonly truncated?: boolean | undefined;
}

export interface SapBindTransportRequest {
  readonly workspaceId: string;
  readonly number: string;
  readonly autoExport?: boolean | undefined;
}

export type SapBindTransportResult = SapTransportDetails & {
  readonly exportPlan?: ExportPlan | undefined;
};

export interface SapPrepareTransportExportRequest {
  readonly workspaceId: string;
  readonly number: string;
}

export interface SapExportTransportStepRequest {
  readonly workspaceId: string;
  readonly planId: string;
  readonly index: number;
}

export interface SapCreateTransportRequest {
  readonly workspaceId: string;
  readonly text?: string | undefined;
  readonly packageName?: string | undefined;
  readonly requestId?: string | undefined;
}

export interface SapCreateTransportResult {
  readonly workspace: Workspace;
  readonly number: string;
}

export interface SapCheckoutClassRequest {
  readonly workspaceId: string;
  readonly number: string;
  readonly object: SapObjectRef;
  readonly openDiff?: boolean | undefined;
}

export interface SapLocalListRequest {
  readonly workspaceId: string;
  readonly offset?: number | undefined;
  readonly object?: string | undefined;
  readonly selection?: "all" | readonly string[] | undefined;
  readonly otherOffset?: number | null | undefined;
  readonly committedOffset?: number | null | undefined;
  readonly force?: boolean | undefined;
}

export interface SapLocalFileChange {
  readonly path: string;
  readonly object: string | null;
  readonly baseTransport: string | null;
  readonly baseSha: string | null;
  readonly sourceUpload?: boolean | undefined;
  readonly publication?: "published" | "edited" | undefined;
  readonly sapDraft?: boolean | undefined;
  readonly canPrepare: boolean;
  readonly label: string;
  readonly side: "base" | "working" | "published";
  readonly status: string;
  readonly added: number | null;
  readonly deleted: number | null;
  readonly recoverableDiff?: boolean | undefined;
  readonly staged: boolean;
  readonly unstaged: boolean;
}

export interface SapLocalFilePage {
  readonly files: readonly SapLocalFileChange[];
  readonly offset: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface SapLocalListResult {
  readonly files: readonly SapLocalFileChange[];
  readonly offset: number;
  readonly pageSize: number;
  readonly total: number;
  readonly other?: SapLocalFilePage | undefined;
  readonly committed?: SapLocalFilePage | undefined;
  readonly hasUncommitted: boolean;
  readonly uncommittedCount: number;
  readonly enabled: boolean;
  readonly attempts: Readonly<Record<string, SapMethodPublishAttempt>>;
  readonly classes: Readonly<Record<string, string>>;
  readonly sourceAttempts: Readonly<Record<string, SapSourcePublishAttempt>>;
  readonly sources: Readonly<Record<string, string>>;
  readonly selectable?: readonly SapLocalFileChange[] | undefined;
}

export interface SapLocalMergeRequest {
  readonly workspaceId: string;
  readonly path: string;
}

export interface SapLocalMergeResult {
  readonly status: "merged" | "unchanged" | "conflicts";
  readonly path: string;
  readonly conflicts: number;
  readonly sapEtag?: string | null | undefined;
  readonly message: string;
}

export interface SapRollbackPreviewRequest {
  readonly workspaceId: string;
}

export interface SapRollbackPreviewFile {
  readonly path: string;
  readonly action: "restore" | "remove";
}

export interface SapRollbackPreviewResult {
  readonly id: string | null;
  readonly files: readonly SapRollbackPreviewFile[];
}

export interface SapRollbackApplyRequest {
  readonly workspaceId: string;
  readonly previewId: string;
}

export interface SapRollbackApplyResult {
  readonly total: number;
}

export interface SapLocalFormatRequest {
  readonly workspaceId: string;
  readonly paths: readonly string[];
  readonly write?: boolean | undefined;
  readonly indentSize?: number | undefined;
  readonly keywordCase?: "preserve" | "upper" | "lower" | undefined;
  readonly includeDiff?: boolean | undefined;
}

export interface SapLocalFormatFileResult {
  readonly path: string;
  readonly changed: boolean;
  readonly written: boolean;
  readonly beforeDigest: string;
  readonly afterDigest: string;
  readonly linesChanged: number;
  readonly totalLines: number;
  readonly warnings: readonly string[];
  readonly diff?: string | undefined;
  readonly error?: string | undefined;
}

export interface SapLocalFormatResult {
  readonly write: boolean;
  readonly indentSize: number;
  readonly keywordCase: "preserve" | "upper" | "lower";
  readonly changedCount: number;
  readonly writtenCount: number;
  readonly files: readonly SapLocalFormatFileResult[];
  readonly diffTruncated: boolean;
  readonly cancelled?: boolean | undefined;
  readonly reason?: string | undefined;
}

export type SapLocalDiffSide = "base" | "working" | "published" | "staged" | "unstaged";

export interface SapLocalDiffRequest {
  readonly workspaceId: string;
  readonly path: string;
  readonly side: SapLocalDiffSide;
}

export interface SapLocalAllDiffRequest {
  readonly workspaceId: string;
}

export interface SapDiffOpenedPathResult {
  readonly path: string;
}

export interface SapLocalUncommittedResult {
  readonly objects: readonly string[];
}

export interface SapObjectChangeEntry {
  readonly state: "uncommitted" | "committed";
  readonly kind: "added" | "modified" | "deleted";
}

export interface SapObjectChangesResult {
  readonly objects: Readonly<Record<string, SapObjectChangeEntry>>;
  readonly uncommittedCount: number;
  readonly newFileCount?: number | undefined;
}

export interface SapObjectDiffRequest {
  readonly workspaceId: string;
  readonly object: string;
}

export interface SapMethodPublishPrepareRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly transport: string;
}

export interface SapMethodPublishPreview {
  readonly id: string;
  readonly name: string;
  readonly method: string;
  readonly transport: string;
  readonly system: string;
  readonly client: string;
  readonly user: string;
  readonly taskBefore: string | null;
  readonly patch: string;
  readonly source: string;
  readonly truncated: boolean;
  readonly from: "sap" | "git";
}

export interface SapMethodPublishAttempt {
  readonly name: string;
  readonly method: string;
  readonly transport: string;
  readonly state: PlanState | "confirmed" | "stale" | "unknown" | string;
  readonly task?: string | null | undefined;
  readonly sourceState?: string | undefined;
  readonly syntaxVerified?: boolean | undefined;
  readonly classVerified?: boolean | undefined;
  readonly diagnostic?: string | null | undefined;
  readonly requestId?: string | undefined;
}

export interface SapAgentReconcileReviewResult {
  readonly state: PlanState | "confirmed" | "stale" | "unknown" | "dismissed" | (string & {});
  readonly notSubmitted?: boolean | undefined;
  readonly canPrepare?: boolean | undefined;
  readonly requestId?: string | undefined;
  readonly name?: string | undefined;
  readonly method?: string | undefined;
  readonly transport?: string | undefined;
  readonly reconciled?: boolean | undefined;
  readonly task?: string | null | undefined;
  readonly sourceState?: string | undefined;
  readonly syntaxVerified?: boolean | undefined;
  readonly classVerified?: boolean | undefined;
  readonly diagnostic?: string | null | undefined;
}

export interface SapSourcePublishPrepareRequest {
  readonly workspaceId: string;
  readonly path: string;
  readonly transport: string;
}

export interface SapSourcePublishPreview {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly path: string;
  readonly transport: string;
  readonly patch: string;
  readonly truncated: boolean;
  readonly user: string;
  readonly baseState: string;
  readonly writeState: string;
  readonly packageName: string | null;
  readonly task: string | null;
  readonly system: string;
  readonly client: string;
}

export interface SapSourcePublishAttempt {
  readonly type: string;
  readonly name: string;
  readonly path: string;
  readonly transport: string;
  readonly state: PlanState | "confirmed" | "stale" | "unknown" | string;
  readonly task?: string | null | undefined;
  readonly diagnostic?: string | null | undefined;
  readonly etag?: string | null | undefined;
}

export interface SapPublishSubmitRequest {
  readonly workspaceId: string;
  readonly previewId: string;
}

export interface SapPublishDiffRequest {
  readonly workspaceId: string;
  readonly previewId: string;
  readonly id?: string | undefined;
}

export interface SapAgentDismissRequest {
  readonly workspaceId: string;
  readonly kind: "review" | "transport";
  readonly id: string;
}

export interface SapAgentPrepareReviewRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly transport?: string | undefined;
}

export interface SapAgentReviewDiffRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly previewId: string;
}

export type SapAgentSubmitRequest =
  | {
      readonly workspaceId: string;
      readonly id: string;
      readonly previewId: string;
      readonly token: string;
      readonly reviewDigest: string;
      readonly confirmed?: true | undefined;
    }
  | {
      readonly workspaceId: string;
      readonly id: string;
      readonly transport?: string | undefined;
      readonly confirmed: true;
    };

export interface SapAgentReconcileRequest {
  readonly workspaceId: string;
  readonly id: string;
}

export interface SapOperationsReadRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly args?: JsonObject | undefined;
  readonly argsFile?: string | undefined;
}

export interface SapOperationsDryRunRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly args?: JsonObject | undefined;
  readonly argsFile?: string | undefined;
}

export interface SapAuditListRequest {
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly kind?: AuditEventKind | undefined;
  readonly decision?: EnvPolicyDecision | undefined;
  readonly outcome?: AuditEventOutcome | undefined;
  readonly tool?: string | undefined;
  readonly operation?: string | undefined;
  readonly proposalId?: string | undefined;
  readonly search?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface SapPolicyStatusRequest {
  readonly workspaceId: string;
}

export interface SapPolicyApproveRelaxationRequest {
  readonly workspaceId: string;
  readonly relaxationId?: string | undefined;
  readonly candidateDigest?: string | undefined;
  readonly confirmed: true;
}

export interface SapPolicyRejectRelaxationRequest {
  readonly workspaceId: string;
  readonly relaxationId?: string | undefined;
  readonly candidateDigest?: string | undefined;
}

export interface SapOperationsPreviewRequest {
  readonly workspaceId: string;
  readonly id: string;
}

export interface SapOperationsPrepareRemainingRequest extends SapOperationsPreviewRequest {
  readonly recoveryToken?: string | undefined;
}

export interface SapOperationsDiffRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly refresh?: boolean | undefined;
}

export interface SapOperationsPrepareRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly args?: JsonObject | undefined;
  readonly argsFile?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
}

export interface SapBatchStepRequest {
  readonly name?: string | undefined;
  readonly args?: JsonObject | undefined;
  readonly argsFile?: string | undefined;
  readonly transport?: string | undefined;
  readonly localSource?:
    | {
        readonly path: string;
        readonly transport: string;
        readonly description?: string | undefined;
      }
    | undefined;
}

export interface SapOperationsPrepareBatchRequest {
  readonly workspaceId: string;
  readonly steps: readonly SapBatchStepRequest[];
  readonly title?: string | undefined;
  readonly description?: string | undefined;
}

export interface SapOperationsConfirmRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly token?: string | undefined;
  readonly reviewDigest?: string | undefined;
  readonly confirmed?: true | undefined;
}

export interface SapOperationsDismissRequest {
  readonly workspaceId: string;
  readonly id: string;
}

export interface SapOperationsRecoveryInspectRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly argsFile?: string | undefined;
  readonly ownPlan?: boolean | undefined;
}

export interface SapOperationsRecoveryDismissRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly token: string;
  readonly confirmed: true;
  readonly ownPlan?: boolean | undefined;
}

export interface SapOperationsRecoveryDiscardRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly confirmed: true;
}

export interface SapBridgeStatusResult extends BridgeStatus {
  readonly transports: readonly string[];
  readonly adapterExecutable?: string | undefined;
}

export interface SapBridgePrepareInstallRequest {
  readonly workspaceId: string;
  readonly transport: string;
}

export interface SapBridgePrepareInstallResult {
  readonly plan: Plan;
  readonly review: SapReviewDiffOpened;
}

export interface SapOpenLocalRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
}

export interface SapOpenLocalResult {
  readonly path: string;
}

export interface SapCompareRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapCompareResult {
  readonly comparable: boolean;
  readonly patch: string;
  readonly files: readonly DiffFileEntry[];
  readonly warnings: readonly string[];
  readonly truncated?: boolean | undefined;
}

export interface SapDiffRenderedRequest {
  readonly workspaceId: string;
  readonly token: string;
  readonly reviewDigest: string;
  readonly renderedDigest: string;
}

export interface SapDiffRenderedResult {
  readonly state: "confirmed" | "stale" | "unknown";
  readonly message?: string | undefined;
}

export interface SapDiffActionRequest {
  readonly workspaceId: string;
  readonly token: string;
  readonly reviewDigest: string;
}

export interface SapDiffActionSourceResult extends SapDiffRenderedResult {
  readonly path?: string | undefined;
}

export interface SapDiffDecisionRequest extends SapDiffActionRequest {
  readonly renderedDigest?: string | undefined;
  readonly confirmed: true;
}

export interface SapDiffDecisionResult {
  readonly state: string;
  readonly message?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly nextAction?: string | undefined;
  readonly failedStepIndex?: number | undefined;
  readonly task?: string | undefined;
  readonly createdTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly displayRef?: string | undefined;
}

export interface SapDiffReadSnapshotRequest {
  readonly workspaceId: string;
  readonly token?: string | undefined;
  readonly viewId?: string | undefined;
}

export interface SapDiffReadSnapshotResult {
  readonly rawText: string;
  readonly contentBytes?: number | undefined;
  readonly contentDigest?: string | undefined;
  readonly document?: unknown;
}

export interface SapRepositoryChildrenRequest {
  readonly workspaceId: string;
  readonly parent?: { readonly type: string; readonly name: string } | null | undefined;
}

export interface SapRepositoryNode {
  readonly type: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName?: string | undefined;
  readonly isLeaf?: boolean | undefined;
}

export interface SapRepositoryChildrenResult {
  readonly entries: readonly SapRepositoryNode[];
  readonly limitReached: boolean;
}

export interface SapRepositorySearchRequest {
  readonly workspaceId: string;
  readonly query: string;
  readonly type?: string | undefined;
  readonly typeGroup?: string | undefined;
  readonly profileId?: string | undefined;
}

export interface SapRepositoryObject {
  readonly type: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName?: string | undefined;
}

export interface SapRepositorySearchResult {
  readonly entries?: readonly SapRepositoryObject[] | undefined;
  readonly items?: readonly SapRepositoryObject[] | undefined;
  readonly limitReached: boolean;
}

export interface SapRepositorySourceRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly method?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapRepositorySourceResult {
  readonly code: string;
  readonly truncated: boolean;
}

export interface SapRepositoryOpenSourceRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly method?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapRepositoryCheckoutRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
}

export interface SapSourceSearchRequest {
  readonly workspaceId: string;
  readonly query: string;
  readonly packages: readonly string[];
  readonly regex?: boolean | undefined;
  readonly maxResults?: number | undefined;
  readonly profileId?: string | undefined;
}

export interface SapSourceSkippedObject {
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
}

export type SapSourceSkippedItem = string | SapSourceSkippedObject;

export interface SapSourceSearchResult {
  readonly matches: readonly SourceMatch[];
  readonly skippedObjects?: readonly SapSourceSkippedItem[] | undefined;
  readonly truncated?: boolean | undefined;
}

export interface SapObjectDetailsRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly language?: string | undefined;
  readonly profileId?: string | undefined;
}

export interface SapObjectDetailsAttribute {
  readonly label: string;
  readonly value: string;
}

export interface SapObjectDetailsEntry {
  readonly name: string;
  readonly detail: string;
  readonly description: string;
}

export interface SapObjectDetailsSection {
  readonly title: string;
  readonly entries: readonly SapObjectDetailsEntry[];
  readonly total: number;
}

export type SapDdicKind = "TTYP" | "TABL" | "STRU" | "DTEL" | "DOMA";

export interface SapDdicLinkTarget {
  readonly type: string;
  readonly name: string;
}

export interface SapDdicKeyFieldInfo {
  readonly fieldName: string;
  readonly dataElement?: string | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly description?: string | undefined;
}

export interface SapDdicTableTypeInfo {
  readonly accessMode?: string | undefined;
  readonly rowType?: string | undefined;
  readonly rowKind?: string | undefined;
  readonly rowTarget?: SapDdicLinkTarget | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly keyDef?: string | undefined;
  readonly keyKind?: string | undefined;
  readonly keyFields: readonly SapDdicKeyFieldInfo[];
}

export interface SapDdicComponent {
  readonly name: string;
  readonly isKey: boolean;
  readonly isInclude: boolean;
  readonly kind?: string | undefined;
  readonly dataElement?: string | undefined;
  readonly typeTarget?: SapDdicLinkTarget | undefined;
  readonly domainName?: string | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly description?: string | undefined;
}

export interface SapDdicFieldLabel {
  readonly kind: string;
  readonly length?: number | undefined;
  readonly text: string;
}

export interface SapDdicDataElementInfo {
  readonly domainName?: string | undefined;
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly outputLength?: number | undefined;
  readonly searchHelp?: string | undefined;
  readonly memoryId?: string | undefined;
  readonly refKind?: string | undefined;
  readonly labels: readonly SapDdicFieldLabel[];
}

export interface SapDdicFixedValue {
  readonly low: string;
  readonly high?: string | undefined;
  readonly description?: string | undefined;
}

export interface SapDdicDomainInfo {
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
  readonly outputLength?: number | undefined;
  readonly lowercase: boolean;
  readonly signFlag: boolean;
  readonly conversionExit?: string | undefined;
  readonly valueTable?: string | undefined;
  readonly fixedValues: readonly SapDdicFixedValue[];
}

export interface SapDdicDefinition {
  readonly kind: SapDdicKind;
  readonly active?: boolean | undefined;
  readonly tabClass?: string | undefined;
  readonly deliveryClass?: string | undefined;
  readonly enhancementCategory?: string | undefined;
  readonly tableType?: SapDdicTableTypeInfo | undefined;
  readonly components?: readonly SapDdicComponent[] | undefined;
  readonly dataElement?: SapDdicDataElementInfo | undefined;
  readonly domain?: SapDdicDomainInfo | undefined;
}

export interface SapObjectDetails {
  readonly type: string;
  readonly name: string;
  readonly packageName?: string | undefined;
  readonly description?: string | undefined;
  readonly language?: string | undefined;
  readonly attributes: readonly SapObjectDetailsAttribute[];
  readonly sections: readonly SapObjectDetailsSection[];
  readonly ddic?: SapDdicDefinition | undefined;
}

export interface SapHistoryListRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly offset?: number | undefined;
}

export interface SapHistoryVersion {
  readonly at: string;
  readonly trkorr?: string | undefined;
  readonly text?: string | undefined;
  readonly author?: string | undefined;
  readonly parts?: readonly string[] | undefined;
  readonly wholeObject?: boolean | undefined;
}

export interface SapHistoryListResult {
  readonly offset: number;
  readonly pageSize: number;
  readonly total: number;
  readonly moments: readonly SapHistoryVersion[];
}

export interface SapHistoryExportRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly at: string;
}

export interface SapHistoryExportResult {
  readonly path: string;
  readonly paths: readonly string[];
}

export interface SapHistoryCompareRequest {
  readonly workspaceId: string;
  readonly object: SapObjectRef;
  readonly at: string;
  readonly toAt?: string | undefined;
  readonly openInEditor?: boolean | undefined;
}

export interface SapHistoryCompareResult extends SapDiffOpenedPathResult {
  readonly rawText?: string | undefined;
  readonly contentBytes?: number | undefined;
  readonly contentDigest?: string | undefined;
}

export type SapUnitTestStatus = "passed" | "failed" | "skipped";

export interface SapUnitRunRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly runMode?: "A" | "S" | "D" | "C" | undefined;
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
  readonly durationMs?: number | undefined;
  readonly message?: string | undefined;
  readonly detail?: string | undefined;
  readonly expected?: string | undefined;
  readonly actual?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly line?: number | undefined;
}

export interface SapUnitTestClass {
  readonly name: string;
  readonly methods: readonly SapUnitTestMethod[];
}

export interface SapUnitRunResult extends AbapUnitResult {
  readonly summary?: SapUnitSummary | undefined;
  readonly testClasses?: readonly SapUnitTestClass[] | undefined;
  readonly details?: readonly string[] | undefined;
  readonly warning?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly runMode?: string | undefined;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly status?: number | null | undefined;
}

export interface SapTableDataRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly fields?: readonly string[] | undefined;
  readonly where?: string | undefined;
  readonly maxRows?: number | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapTableQueryResult {
  readonly definition?: TableSnapshot["definition"];
  readonly data?: TableSnapshot["data"];
  readonly tooLarge?: boolean | undefined;
}

export interface SapWhereUsedRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly contextLines?: number | undefined;
  readonly maxResults?: number | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapWhereUsedResult {
  readonly hits: readonly {
    readonly objectType: string;
    readonly objectName: string;
    readonly include?: string | undefined;
    readonly lineNumber?: number | undefined;
    readonly snippet?: string | undefined;
    readonly snippetStartLine?: number | undefined;
    readonly evidenceStatus?: string | null | undefined;
    readonly sourceReadError?: string | null | undefined;
    readonly sourceLineCount?: number | null | undefined;
    readonly snippets?:
      | readonly {
          readonly snippet?: string | undefined;
          readonly snippetStartLine?: number | undefined;
          readonly lineNumber?: number | undefined;
        }[]
      | undefined;
  }[];
}

export interface SapClassOverviewRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapEditorBufferRequest {
  readonly workspaceId: string;
  readonly name: string;
}

export interface SapEditorBufferResult {
  readonly exists: boolean;
  readonly lines?: readonly string[] | undefined;
  readonly savedAt?: string | undefined;
  readonly etag?: string | undefined;
  readonly deleted?: boolean | undefined;
  readonly status?: string | undefined;
}

export interface SapViewOpenTableRequest {
  readonly workspaceId: string;
  readonly name: string;
  readonly mode?: "data" | "struct" | undefined;
  readonly where?: string | undefined;
  readonly fields?: readonly string[] | undefined;
  readonly maxRows?: number | undefined;
  readonly profileId?: string | undefined;
}

export interface SapViewOpenTableResult {
  readonly viewId: string;
  readonly path: string;
  readonly document: TableViewDocument;
  readonly tooLarge?: boolean | undefined;
}

export interface SapViewOpenInspectorRequest {
  readonly workspaceId: string;
  readonly kind: "class" | "whereUsed" | "unit" | "fm";
  readonly name: string;
  readonly objectType?: string | undefined;
  readonly runMode?: "A" | "S" | "D" | "C" | undefined;
}

export interface SapViewOpenInspectorResult {
  readonly viewId: string;
  readonly path: string;
  readonly document: Partial<InspectorViewDocument> & {
    readonly kind?: "class" | "whereUsed" | "unit" | "fm" | undefined;
    readonly fm?: FmDiagnostics | undefined;
  };
}

export interface SapViewQueryTableRequest {
  readonly viewId: string;
  readonly where?: string | undefined;
  readonly fields?: readonly string[] | undefined;
  readonly maxRows?: number | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapViewClassOverviewRequest {
  readonly viewId: string;
  readonly name: string;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapViewWhereUsedRequest {
  readonly viewId: string;
  readonly name: string;
  readonly maxResults?: number | undefined;
  readonly contextLines?: number | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapViewUnitRunRequest {
  readonly viewId: string;
  readonly type: string;
  readonly name: string;
  readonly runMode?: "A" | "S" | "D" | "C" | undefined;
}

export interface SapViewFmDiagnosticsRequest {
  readonly viewId: string;
  readonly name: string;
}

export interface SapViewPrepareFmMutationRequest {
  readonly viewId: string;
  readonly name: string;
  readonly expectedEtag: string;
}

export interface SapViewPreparedPlanResult {
  readonly plan: Plan;
  readonly review: SapReviewDiffOpened;
}

export interface SapViewOpenSourceRequest {
  readonly viewId: string;
  readonly object: SapObjectRef;
  readonly method?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}

export interface SapViewOpenSourceResult {
  readonly path: string;
  readonly local: boolean;
  readonly readonly?: boolean | undefined;
}

export interface SapPublishedObjectDiffStats {
  readonly added: number;
  readonly deleted: number;
  readonly fileCount?: number | undefined;
}

export interface SapPublishedObjectState {
  readonly id: string;
  readonly kind: "baseline" | "publication" | "current";
  readonly stepNumber: number;
  readonly label: string;
  readonly isCurrent?: boolean | undefined;
  readonly operation?: string | undefined;
  readonly operationId?: string | null | undefined;
  readonly entryId?: string | null | undefined;
  readonly batchStep?: number | null | undefined;
  readonly timestamp?: string | undefined;
  readonly transport?: string | null | undefined;
  readonly task?: string | null | undefined;
  readonly blocks?: readonly string[] | undefined;
  readonly methods?: readonly string[] | undefined;
  readonly diffAvailable: boolean;
  readonly diffStats?: SapPublishedObjectDiffStats | null | undefined;
}

export interface SapPublicationsObjectDiffInput {
  readonly workspaceId: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly fromStateId?: string | undefined;
  readonly toStateId?: string | undefined;
  readonly entryId?: string | undefined;
  readonly stepIndex?: number | undefined;
}

export interface SapPublicationsHistoryRequest {
  readonly workspaceId: string;
}

export interface SapPublicationsHistoryResult {
  readonly workspaceId: string;
  readonly worktreeName: string;
  readonly branch: string;
  readonly system: string;
  readonly client: string;
  readonly summary: SapPublicationsSummary;
  readonly entries: readonly SapPublicationHistoryEntry[];
}

export interface SapPublicationsPostAtcRerunRequest {
  readonly workspaceId?: string | undefined;
  readonly entryId: string;
  readonly variant?: string | undefined;
}

export interface SapPublicationsPostAtcRerunResult {
  readonly postAtc: SapPostAtcResult;
}

export interface SapPublicationsSummary {
  readonly publishedCount: number;
  readonly partialWriteCount?: number | undefined;
  readonly cancelledCount?: number | undefined;
  readonly errorCount: number;
  readonly rejectedCount: number;
  readonly objectCount: number;
  readonly objects: readonly SapPublishedObjectSummary[];
  readonly transports: readonly SapPublishedTransportSummary[];
  readonly markdown: string;
}

export interface SapPublishedObjectSummary {
  readonly objectType: string;
  readonly objectName: string;
  readonly label: string;
  readonly lastOperation: string;
  readonly actionLabel: string;
  readonly sourceState: "ACTIVE" | "INACTIVE" | "REVERTED" | string | null;
  readonly activationIssues: boolean;
  readonly methods: readonly string[];
  readonly blocks?: readonly string[] | undefined;
  readonly transport: string | null;
  readonly task: string | null;
  readonly localPath: string | null;
  readonly updatedAt: string;
  readonly publishCount: number;
  readonly hasLocalChanges?: boolean | undefined;
  readonly diffStats?: SapPublishedObjectDiffStats | null | undefined;
  readonly cumulativeDiffAvailable?: boolean | undefined;
  readonly states?: readonly SapPublishedObjectState[] | undefined;
}

export interface SapPublishedTransportSummary {
  readonly transport: string;
  readonly tasks: readonly string[];
  readonly objectCount: number;
}

export interface SapPublicationEntryDiffStats {
  readonly added: number;
  readonly deleted: number;
  readonly fileCount: number;
}

export interface SapPublicationStepDiffStats {
  readonly added: number;
  readonly deleted: number;
}

export interface SapPublicationHistoryStep {
  readonly index: number;
  readonly operation: string;
  readonly title: string;
  readonly objectType: string | null;
  readonly objectName: string | null;
  readonly method: string | null;
  readonly blocks: readonly string[];
  readonly status:
    | "published"
    | "unknown"
    | "unattempted"
    | "cancelled"
    | "error"
    | "skipped"
    | "rejected"
    | "pending";
  readonly transport: string | null;
  readonly task: string | null;
  readonly localPath: string | null;
  readonly diffStats: SapPublicationStepDiffStats | null;
  readonly errorMessage: string | null;
  readonly errorCode?: string | undefined;
  readonly phase?: string | undefined;
  readonly mutationMayHaveOccurred?: boolean | undefined;
}

export interface SapPublicationHistoryEntry extends ProposalLifecycleFields {
  readonly id: string;
  readonly kind: "operation" | "batch" | "method" | "source" | string;
  readonly status:
    | "published"
    | "partial_write_possible"
    | "cancelled"
    | "error"
    | "rejected"
    | "dismissed";
  readonly timestamp: string;
  readonly title: string;
  readonly description: string;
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
  readonly diffStats: SapPublicationEntryDiffStats | null;
  readonly errorMessage: string | null;
  readonly mutationMayHaveOccurred?: boolean | undefined;
  readonly canReconcile?: boolean | undefined;
  readonly canPrepareRemaining?: boolean | undefined;
  readonly remainingStepCount?: number | undefined;
  readonly uncertainStepIndex?: number | undefined;
  readonly failedStepIndex?: number | undefined;
  readonly cancelPhase?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly dismissedUnknown?: boolean | undefined;
  readonly steps: readonly SapPublicationHistoryStep[];
  readonly postAtc?: SapPostAtcResult | undefined;
}

export type SapAbapUnitGateMode = "off" | "warn" | "block";
export type SapAutoGroupMode = "jira_cts" | "jira" | "cts" | "off";
export type SapAutoSettleTriggerSetting = "off" | "after_test" | "after_prod";
export type SapAutoSettleActionSetting = "settle" | "settle_archive";
export type SapConcurrentEditMode = "pause_warn" | "warn_only" | "off";
export type SapDiffDefaultLayout = "unified" | "split";
export type SapSe16DefaultRowLimit = 50 | 100 | 200 | 500;

export interface SapWorkflowSettings {
  readonly atcGateMode: SapAtcGateMode;
  readonly atcGateThreshold: SapAtcGateThreshold;
  readonly atcGateAction: SapAtcGateAction;
  readonly atcCheckVariant: string;
  readonly architectureRulesEnabled: boolean;
  readonly architectureRulesPath: string;
  readonly abapUnitGateMode: SapAbapUnitGateMode;
  readonly autoGroupEnabled: boolean;
  readonly autoGroupMode: SapAutoGroupMode;
  readonly autoSettleTrigger: SapAutoSettleTriggerSetting;
  readonly autoSettleAction: SapAutoSettleActionSetting;
  readonly agentSyncEnabled: boolean;
  readonly concurrentEditMode: SapConcurrentEditMode;
}

export interface SapUiPreferences {
  readonly diffLayout: SapDiffDefaultLayout;
  readonly se16RowLimit: SapSe16DefaultRowLimit;
  readonly collapsePublicationSteps: boolean;
}

export interface SapProjectSettings {
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly isSapRepository: boolean;
  readonly defaultProfileId: string | null;
  readonly autoAttachWorktrees: boolean;
  readonly workflow?: SapWorkflowSettings | undefined;
  readonly ui?: SapUiPreferences | undefined;
  readonly updatedAt: string | null;
}

export interface SapProjectSettingsGetRequest {
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
}

export interface SapProjectSettingsSetRequest {
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly isSapRepository: boolean;
  readonly defaultProfileId?: string | null | undefined;
  readonly autoAttachWorktrees: boolean;
  readonly workflow?: Partial<SapWorkflowSettings> | undefined;
  readonly ui?: Partial<SapUiPreferences> | undefined;
}

export interface SapTransportImportStep {
  readonly step: string;
  readonly description: string;
  readonly rc: number | null;
  readonly timestamp: string | null;
}

export interface SapTransportImportSystem {
  readonly system: string;
  readonly role: string;
  readonly status: "ok" | "warning" | "error" | "pending";
  readonly maxRc: number | null;
  readonly lastImportedAt: string | null;
  readonly steps: readonly SapTransportImportStep[];
}

export interface SapTransportImportHistoryRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly transport: string;
  readonly refresh?: boolean | undefined;
}

export interface SapTransportImportHistoryResult {
  readonly transport: string;
  readonly available: boolean;
  readonly local?: boolean | undefined;
  readonly cachedAt: string;
  readonly error?: string | null | undefined;
  readonly systems: readonly SapTransportImportSystem[];
}

export interface SapDumpsListRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly date?: string | undefined;
  readonly user?: string | undefined;
  readonly program?: string | undefined;
  readonly maxRows?: number | undefined;
}

export interface SapDumpListItem {
  readonly id: string;
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError: string;
  readonly exception: string;
  readonly program: string;
  readonly objectType: string | null;
  readonly objectName: string | null;
  readonly title: string;
  readonly summary: string;
}

export interface SapDumpsListResult {
  readonly available: boolean;
  readonly system: string;
  readonly client: string;
  readonly defaultUser: string;
  readonly date: string;
  readonly error?: string | null | undefined;
  readonly items: readonly SapDumpListItem[];
}

export interface SapDumpsReadRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly date?: string | undefined;
  readonly time: string;
  readonly user?: string | undefined;
  readonly includeSnap?: boolean | undefined;
}

export interface SapDumpSourceLine {
  readonly line: number;
  readonly text: string;
  readonly highlight: boolean;
}

export interface SapDumpStackFrame {
  readonly index: number;
  readonly eventType: string;
  readonly eventName: string;
  readonly program: string;
  readonly include: string;
  readonly line: number | null;
  readonly objectType: string | null;
  readonly objectName: string | null;
  readonly method: string | null;
  readonly isCustom: boolean;
}

export interface SapDumpVariable {
  readonly name: string;
  readonly type?: string | undefined;
  readonly value: string;
  readonly truncated: boolean;
}

export interface SapDumpDetailResult {
  readonly id: string;
  readonly available: boolean;
  readonly system: string;
  readonly client: string;
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError: string;
  readonly exception: string;
  readonly program: string;
  readonly objectType: string | null;
  readonly objectName: string | null;
  readonly whatHappened: string;
  readonly errorAnalysis: string;
  readonly sourceExtract: readonly SapDumpSourceLine[];
  readonly stack: readonly SapDumpStackFrame[];
  readonly variables: readonly SapDumpVariable[];
  readonly spillPath: string | null;
  readonly agentMarkdown: string;
  readonly error?: string | null | undefined;
}

export interface SapTransportTrackerScope {
  readonly scope: string;
  readonly profileId: string;
  readonly system: string;
  readonly client: string;
  readonly label: string;
  readonly user: string;
  readonly env: string;
  readonly writable: boolean;
}

export type SapTransportsTrackerScopesRequest = Readonly<Record<string, never>>;

export interface SapTransportsTrackerScopesResult {
  readonly configured: boolean;
  readonly scopes: readonly SapTransportTrackerScope[];
}

export interface SapTransportTrackerListItem {
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly requestType: string;
  readonly requestTypeLabel: string;
  readonly owner: string;
  readonly targetSystem: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly taskCount: number;
  readonly objectCount: number;
}

export interface SapTransportsTrackerListRequest {
  readonly scope: string;
  readonly state?: "open" | "closed" | "all" | undefined;
  readonly involvement?: string | undefined;
  readonly viewer?: string | undefined;
  readonly query?: string | undefined;
  readonly sort?: string | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}

export interface SapTransportsTrackerListResult {
  readonly viewer: string;
  readonly items: readonly SapTransportTrackerListItem[];
  readonly nextCursor: string | null;
}

export interface SapTransportTrackerTask {
  readonly number: string;
  readonly owner: string;
  readonly status: string;
  readonly description: string;
}

export interface SapTransportTrackerObject {
  readonly pgmid: string;
  readonly object: string;
  readonly objName: string;
  readonly description: string;
}

export interface SapTransportsTrackerGetRequest {
  readonly scope: string;
  readonly key: string;
}

export interface SapTransportsTrackerGetResult {
  readonly viewer: string;
  readonly writable: boolean;
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly requestType: string;
  readonly requestTypeLabel: string;
  readonly owner: string;
  readonly targetSystem: string;
  readonly updatedAt: string;
  readonly createdAt: string;
  readonly tasks: readonly SapTransportTrackerTask[];
  readonly objects: readonly SapTransportTrackerObject[];
  readonly importHistory: SapTransportImportHistoryResult | null;
}

export interface SapTransportsTrackerCreateRequest {
  readonly scope: string;
  readonly title: string;
  readonly packageName?: string | undefined;
}

export interface SapTransportsTrackerCreateResult {
  readonly key: string;
  readonly title: string;
  readonly status: string;
  readonly owner: string;
  readonly task: string;
}

export type SapAtcPriority = "P1" | "P2" | "P3";

export type SapAtcScopeKind = "object" | "package" | "transport";

export type SapAtcGateMode = "off" | "warn" | "block";
export type { SapAtcGateAction, SapAtcGateThreshold };

export interface SapAtcVariant {
  readonly name: string;
  readonly description?: string | undefined;
  readonly isDefault: boolean;
  readonly owner?: string | undefined;
  readonly global?: boolean | undefined;
}

export interface SapAtcVariantsRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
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
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly package?: string | undefined;
  readonly trkorr?: string | undefined;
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
  readonly checkId?: string | undefined;
  readonly message: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly include?: string | undefined;
  readonly line: number;
  readonly column: number;
  readonly sapUri: string;
  readonly snippet?: string | undefined;
  readonly pragma?: string | undefined;
  readonly pseudoComment?: string | undefined;
  readonly suppressible: boolean;
}

export interface SapAtcCheckRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly package?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly checkVariant?: string | undefined;
  readonly priorities?: readonly SapAtcPriority[] | undefined;
  readonly maxPriority?: 1 | 2 | 3 | SapAtcPriority | undefined;
}

export interface SapAtcCheckResult {
  readonly summary: SapAtcSummary;
  readonly variant: string;
  readonly scope: SapAtcScope;
  readonly env: SapEnvironment;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly findings: readonly SapAtcFinding[];
}

export interface SapAtcGateTarget {
  readonly kind: SapAtcScopeKind;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly package?: string | undefined;
  readonly trkorr?: string | undefined;
}

export interface SapAtcGateResult {
  readonly mode: SapAtcGateMode;
  readonly threshold?: SapAtcGateThreshold | undefined;
  readonly action?: SapAtcGateAction | undefined;
  readonly status: "passed" | "warn" | "blocked";
  readonly variant: string;
  readonly env: SapEnvironment;
  readonly summary: SapAtcSummary;
  readonly findings: readonly SapAtcFinding[];
  readonly p1Findings?: readonly SapAtcFinding[] | undefined;
  readonly violatingFindings?: readonly SapAtcFinding[] | undefined;
  readonly warning?: string | undefined;
  readonly checkedAt?: string | undefined;
  readonly targets?: readonly SapAtcGateTarget[] | undefined;
}

export type SapPostAtcStatus =
  | "pending"
  | "running"
  | "passed"
  | "warning"
  | "action_required"
  | "error"
  | "skipped";

export interface SapPostAtcResult {
  readonly status: SapPostAtcStatus;
  readonly trigger?: string | undefined;
  readonly threshold?: SapAtcGateThreshold | undefined;
  readonly action?: SapAtcGateAction | undefined;
  readonly summary: SapAtcSummary;
  readonly violatingSummary: SapAtcSummary;
  readonly violatingCount: number;
  readonly variant: string;
  readonly scope: SapAtcScope;
  readonly targetLabel?: string | undefined;
  readonly env: SapResolvedEnvironment;
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly findings: readonly SapAtcFinding[];
  readonly targets?: readonly SapAtcGateTarget[] | undefined;
  readonly checkedAt?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly commitOid?: string | undefined;
  readonly publicationId?: string | undefined;
}

export interface SapPostAtcBlocker {
  readonly prId: string;
  readonly prNumber: number;
  readonly title?: string | undefined;
  readonly summary: SapAtcSummary;
  readonly violatingSummary: SapAtcSummary;
  readonly status: "action_required";
}

export type SapTransportStmsState = "ok" | "warning" | "error" | "pending";

export interface SapTransportStmsStage {
  readonly env: SapEnvironment;
  readonly state: SapTransportStmsState;
  readonly rc: number | null;
  readonly importedAt: string | null;
  readonly system: string;
  readonly available: boolean;
  readonly capabilityBlocked: boolean;
  readonly note?: string | undefined;
}

export interface SapTransportsSearchRequest {
  readonly scope?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly trkorr?: string | undefined;
  readonly trkorrs?: readonly string[] | undefined;
  readonly owner?: string | undefined;
  readonly status?: "modifiable" | "released" | "all" | "D" | "R" | "open" | "closed" | undefined;
  readonly type?:
    | "workbench"
    | "customizing"
    | "transport_of_copies"
    | "all"
    | "K"
    | "W"
    | "T"
    | undefined;
  readonly query?: string | undefined;
  readonly jiraKey?: string | undefined;
  readonly includeCopyTransports?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
  readonly sort?: "asc" | "desc" | undefined;
}

export interface SapTransportsSearchItem {
  readonly trkorr: string;
  readonly description: string;
  readonly owner: string;
  readonly status: "Modifiable" | "Released" | string;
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
  readonly route?: readonly SapTransportStmsStage[] | undefined;
}

export interface SapTransportsSearchResult {
  readonly viewer: string;
  readonly env: SapEnvironment;
  readonly items: readonly SapTransportsSearchItem[];
  readonly total: number;
  readonly nextCursor: string | null;
  readonly truncated: boolean;
  readonly degraded?: boolean | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface SapTransportsInspectRequest {
  readonly scope?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly trkorr?: string | undefined;
  readonly key?: string | undefined;
  readonly transport?: string | undefined;
  readonly refresh?: boolean | undefined;
  readonly maxObjects?: number | undefined;
}

export interface SapTransportsInspectObject {
  readonly pgmid: string;
  readonly objectType: string;
  readonly objectName: string;
  readonly lockFlag: boolean;
  readonly sapUri: string;
  readonly taskTrkorr: string;
  readonly description: string;
  readonly navigable: boolean;
}

export interface SapTransportsInspectTask {
  readonly trkorr: string;
  readonly owner: string;
  readonly status: "Modifiable" | "Released" | string;
  readonly statusCode: "D" | "R" | string;
  readonly description: string;
  readonly isOwn: boolean;
  readonly objectCount: number;
  readonly objects: readonly SapTransportsInspectObject[];
}

export interface SapTransportsInspectResult {
  readonly viewer: string;
  readonly env: SapEnvironment;
  readonly writable: boolean;
  readonly trkorr: string;
  readonly description: string;
  readonly owner: string;
  readonly status: "Modifiable" | "Released" | string;
  readonly statusCode: "D" | "R" | string;
  readonly type: "workbench" | "customizing" | "transport_of_copies" | string;
  readonly requestType: string;
  readonly requestTypeLabel: string;
  readonly targetSystem: string;
  readonly createdAt: string;
  readonly changedAt: string;
  readonly isOwn: boolean;
  readonly tasks: readonly SapTransportsInspectTask[];
  readonly objects: readonly SapTransportsInspectObject[];
  readonly objectCount: number;
  readonly objectsTruncated: boolean;
  readonly route: readonly SapTransportStmsStage[];
  readonly importHistory?:
    | SapTransportImportHistoryResult
    | Record<string, unknown>
    | null
    | undefined;
  readonly degraded?: boolean | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
}

export interface SapNavigationOutlineRequest {
  readonly workspaceId?: string | undefined;
  readonly source?: string | undefined;
  readonly filename?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
}

export interface SapNavigationOutlineResponse {
  readonly engine: "tree-sitter";
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly parseMs?: number | undefined;
  readonly nodes: readonly AbapOutlineNode[];
}

export type SapNavigationResolveSource = "definition" | "ddic" | "none";

export interface SapNavigationResolveParams {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly symbol?: string | undefined;
  readonly lineText?: string | undefined;
  readonly preferDdic?: boolean | undefined;
}

export interface SapNavigationResolveResult {
  readonly found: boolean;
  readonly source: SapNavigationResolveSource;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly targetType?: string | undefined;
  readonly targetName?: string | undefined;
  readonly method?: string | undefined;
  readonly line?: number | undefined;
  readonly field?: string | undefined;
  readonly description?: string | undefined;
  readonly reason?: string | undefined;
}

export interface SapNavigationTypeMetadataTarget {
  readonly objectType: "CLASS" | "INTERFACE" | "CLAS" | "INTF" | string;
  readonly objectName: string;
}

export interface SapNavigationTypeMetadataParams {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly targets: readonly SapNavigationTypeMetadataTarget[];
  readonly includeSource?: boolean | undefined;
}

export interface SapNavigationTypeMetadataItem {
  readonly objectType: "CLASS" | "INTERFACE" | string;
  readonly objectName: string;
  readonly found: boolean;
  readonly superclass?: string | undefined;
  readonly interfaces: readonly string[];
  readonly source?: string | undefined;
  readonly error?: string | undefined;
}

export interface SapNavigationTypeMetadataResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly items: readonly SapNavigationTypeMetadataItem[];
}

export type SapLockOwnership = "none" | "own_sap_gui" | "foreign";

export interface SapLocksStatusParams {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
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
  readonly transaction?: string | undefined;
  readonly since?: string | undefined;
  readonly lockObject?: string | undefined;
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
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly sourceEnv?: SapEnvironment | undefined;
  readonly targetEnv: SapEnvironment;
  readonly objectType: SapCompareEnvsObjectType | string;
  readonly objectName: string;
  readonly method?: string | undefined;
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
  readonly method?: string | undefined;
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

export interface SapHoverDecodeParams {
  readonly targetEnv?: SapEnvironment | undefined;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly language?: string | undefined;
  readonly kind: SapHoverDecodeKind;
  readonly messageClass?: string | undefined;
  readonly messageNumber?: string | undefined;
  readonly messageType?: SapHoverMessageType | string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly symbolKey?: string | undefined;
}

export interface SapHoverDecodeResult {
  readonly found: boolean;
  readonly kind: SapHoverDecodeKind;
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly messageClass?: string | undefined;
  readonly messageNumber?: string | undefined;
  readonly messageType?: SapHoverMessageType | string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly symbolKey?: string | undefined;
  readonly text?: string | undefined;
  readonly language: string;
  readonly fallbackLanguage?: string | undefined;
  readonly cached?: boolean | undefined;
  readonly unsupported?: boolean | undefined;
  readonly reason?: string | undefined;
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
  readonly visibility?: string | undefined;
  readonly description: string;
  readonly interfaceName?: string | undefined;
  readonly redefinition?: boolean | undefined;
  readonly static?: boolean | undefined;
  readonly editable: boolean;
}

export interface SapDescriptionParameter {
  readonly method: string;
  readonly name: string;
  readonly direction?: SapDescriptionParamDirection | string | undefined;
  readonly typeName?: string | undefined;
  readonly description: string;
  readonly editable: boolean;
}

export interface SapDescriptionsReadParams {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: "CLASS" | "CLAS" | "INTERFACE" | "INTF" | string | undefined;
  readonly objectName: string;
}

export interface SapDescriptionsReadResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly objectType: "CLASS" | "INTERFACE" | string;
  readonly objectName: string;
  readonly classDescription?: string | undefined;
  readonly packageName?: string | undefined;
  readonly components: readonly SapDescriptionComponent[];
  readonly parameters: readonly SapDescriptionParameter[];
  readonly supported: boolean;
  readonly bridgeCapability: SapDescriptionsBridgeCapability;
}

export interface SapDescriptionComponentEdit {
  readonly name: string;
  readonly kind?: SapDescriptionComponentKind | string | undefined;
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
  readonly method?: string | undefined;
  readonly name: string;
  readonly kind?: SapDescriptionComponentKind | string | undefined;
  readonly before: string;
  readonly after: string;
}

export interface SapDescriptionsPrepareParams {
  readonly workspaceId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: "CLASS" | "CLAS" | "INTERFACE" | "INTF" | string | undefined;
  readonly objectName: string;
  readonly classDescription?: string | undefined;
  readonly components?: readonly SapDescriptionComponentEdit[] | undefined;
  readonly parameters?: readonly SapDescriptionParameterEdit[] | undefined;
  readonly transport?: string | undefined;
  readonly title?: string | undefined;
  readonly description?: string | undefined;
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
  readonly transport?: string | undefined;
  readonly ctsScope?: string | undefined;
  readonly changes: readonly SapDescriptionChange[];
  readonly changedCount: number;
  readonly bridgeCapability: SapDescriptionsBridgeCapability;
  readonly plan: Readonly<Record<string, unknown>>;
}

export interface SapDescriptionsSaveParams {
  readonly workspaceId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly operationId: string;
  readonly confirmation?: string | undefined;
  readonly confirmed?: boolean | undefined;
  readonly transport?: string | undefined;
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
  readonly transport?: string | undefined;
  readonly occupancy?: Readonly<Record<string, unknown>> | undefined;
  readonly overview?: Readonly<Record<string, unknown>> | undefined;
  readonly result: Readonly<Record<string, unknown>>;
}

export interface SapRpcMethodMap {
  readonly "sap.context": {
    readonly input: SapContextRequest;
    readonly output: SapContextWireResult;
  };
  readonly "sap.creationOptions": {
    readonly input: { readonly projectId?: string | undefined };
    readonly output: SapCreationOptionsResult;
  };
  readonly "sap.attachmentOptions": {
    readonly input: {
      readonly workspaceId?: string | undefined;
      readonly workspaceRoot?: string | undefined;
    };
    readonly output: SapAttachmentOptionsResult;
  };
  readonly "sap.attach": { readonly input: SapAttachRequest; readonly output: SapAttachResult };
  readonly "sap.settingsDetach": {
    readonly input: SapSettingsDetachRequest;
    readonly output: { readonly detached: boolean };
  };
  readonly "sap.create": {
    readonly input: SapCreateWorkspaceRequest;
    readonly output: SapCreateWorkspaceResult;
  };
  readonly "sap.navigation.outline": {
    readonly input: SapNavigationOutlineRequest;
    readonly output: SapNavigationOutlineResponse;
  };
  readonly "sap.navigation.resolve": {
    readonly input: SapNavigationResolveParams;
    readonly output: SapNavigationResolveResult;
  };
  readonly "sap.navigation.take": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: SapNavigationTakeResult;
  };
  readonly "sap.navigation.typeMetadata": {
    readonly input: SapNavigationTypeMetadataParams;
    readonly output: SapNavigationTypeMetadataResult;
  };
  readonly "sap.locks.status": {
    readonly input: SapLocksStatusParams;
    readonly output: SapLocksStatusResult;
  };

  readonly "sap.settings": {
    readonly input: Readonly<Record<string, never>>;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsSetAgentMcp": {
    readonly input: { readonly enabled: boolean };
    readonly output: { readonly enabled: boolean };
  };
  readonly "sap.settingsCatalog": {
    readonly input: { readonly baseUrl: string; readonly refresh?: boolean | undefined };
    readonly output: SapSettingsCatalogResult;
  };
  readonly "sap.settingsBranches": {
    readonly input: { readonly projectId: string };
    readonly output: BranchCatalog;
  };
  readonly "sap.settingsTest": {
    readonly input: SapSettingsTestRequest;
    readonly output: SapSettingsTestResult;
  };
  readonly "sap.settingsSaveProfile": {
    readonly input: SapSettingsSaveProfileRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsArchitectureGet": {
    readonly input: SapSettingsArchitectureGetParams;
    readonly output: SapSettingsArchitectureGetResult;
  };
  readonly "sap.settingsArchitectureSave": {
    readonly input: SapSettingsArchitectureSaveParams;
    readonly output: SapSettingsArchitectureSaveResult;
  };
  readonly "sap.settingsSaveEnvironment": {
    readonly input: SapSettingsSaveEnvironmentRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsDeleteEnvironment": {
    readonly input: SapSettingsDeleteEnvironmentRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsDuplicateProfile": {
    readonly input: SapSettingsDuplicateProfileRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsDeleteProfile": {
    readonly input: SapSettingsDeleteProfileRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsImport": {
    readonly input: SapSettingsImportRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsSetDefault": {
    readonly input: SapSettingsSetDefaultRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsSetAdapter": {
    readonly input: SapSettingsSetAdapterRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.projectSettings.get": {
    readonly input: SapProjectSettingsGetRequest;
    readonly output: SapProjectSettings;
  };
  readonly "sap.projectSettings.set": {
    readonly input: SapProjectSettingsSetRequest;
    readonly output: SapProjectSettings;
  };
  readonly "sap.uiContext.set": {
    readonly input: {
      readonly workspaceId: string;
      readonly threadId?: string | undefined;
      readonly environment?: "DEV" | "TEST" | "PROD" | undefined;
      readonly profileId?: string | undefined;
      readonly profileLabel?: string | undefined;
      readonly transport?: string | undefined;
      readonly activeSurface: "worktree" | "diff" | "repository" | "operations" | "view";
      readonly worktreeTab?: string | undefined;
      readonly activeObject?:
        | {
            readonly type: string;
            readonly name: string;
            readonly method?: string | undefined;
          }
        | undefined;
      readonly activeTable?:
        | {
            readonly tableName: string;
            readonly mode?: "data" | "struct" | undefined;
            readonly where?: string | undefined;
          }
        | undefined;
      readonly activeDump?:
        | {
            readonly date: string;
            readonly time: string;
            readonly user: string;
            readonly runtimeError?: string | undefined;
            readonly program?: string | undefined;
          }
        | undefined;
      readonly activeDiff?:
        | {
            readonly proposalId?: string | undefined;
            readonly title?: string | undefined;
            readonly transport?: string | undefined;
          }
        | undefined;
      readonly lastAction?:
        | {
            readonly kind: string;
            readonly summary: string;
            readonly at: string;
          }
        | undefined;
      readonly updatedAt?: string | undefined;
    };
    readonly output: {
      readonly ok: boolean;
      readonly updatedAt: string;
    };
  };
  readonly "sap.uiContext.get": {
    readonly input: {
      readonly workspaceId?: string | undefined;
      readonly threadId?: string | undefined;
    };
    readonly output: {
      readonly uiContext: Record<string, unknown> | null;
    };
  };
  readonly "sap.diagnostics.collect": {
    readonly input: SapDiagnosticsCollectRequest;
    readonly output: SapDiagnosticsCollectResult;
  };

  readonly "sap.transport": {
    readonly input: {
      readonly workspaceId: string;
      readonly number: string;
      readonly offset?: number | undefined;
      readonly refresh?: boolean | undefined;
      readonly cacheFirst?: boolean | undefined;
      readonly allowUnbound?: boolean | undefined;
    };
    readonly output: SapTransportDetails;
  };
  readonly "sap.transportPackages": {
    readonly input: SapTransportPackagesRequest;
    readonly output: SapTransportPackagesResult;
  };
  readonly "sap.refreshPackageTransport": {
    readonly input: SapRefreshPackageTransportRequest;
    readonly output: SapRefreshPackageTransportResult;
  };
  readonly "sap.workspacePackages": {
    readonly input: SapWorkspacePackagesRequest;
    readonly output: SapWorkspacePackagesResult;
  };
  readonly "sap.transportOptions": {
    readonly input: SapTransportOptionsRequest;
    readonly output: SapTransportOptionsResult;
  };
  readonly "sap.bindTransport": {
    readonly input: SapBindTransportRequest;
    readonly output: SapBindTransportResult;
  };
  readonly "sap.prepareTransportExport": {
    readonly input: SapPrepareTransportExportRequest;
    readonly output: ExportPlan;
  };
  readonly "sap.exportTransportStep": {
    readonly input: SapExportTransportStepRequest;
    readonly output: ExportStep;
  };
  readonly "sap.createTransport": {
    readonly input: SapCreateTransportRequest;
    readonly output: SapCreateTransportResult;
  };
  readonly "sap.resetTransportCreation": {
    readonly input: { readonly workspaceId: string };
    readonly output: Workspace;
  };
  readonly "sap.unbindTransport": {
    readonly input: { readonly workspaceId: string; readonly number: string };
    readonly output: Workspace;
  };
  readonly "sap.checkoutClass": {
    readonly input: SapCheckoutClassRequest;
    readonly output: Checkout;
  };

  readonly "sap.local.list": {
    readonly input: SapLocalListRequest;
    readonly output: SapLocalListResult;
  };
  readonly "sap.local.merge": {
    readonly input: SapLocalMergeRequest;
    readonly output: SapLocalMergeResult;
  };
  readonly "sap.collisions": {
    readonly input: { readonly workspaceId: string };
    readonly output: CollisionReport;
  };
  readonly "sap.local.rollback.preview": {
    readonly input: SapRollbackPreviewRequest;
    readonly output: SapRollbackPreviewResult;
  };
  readonly "sap.local.rollback.apply": {
    readonly input: SapRollbackApplyRequest;
    readonly output: SapRollbackApplyResult;
  };
  readonly "sap.local.format": {
    readonly input: SapLocalFormatRequest;
    readonly output: SapLocalFormatResult;
  };
  readonly "sap.local.allDiff": {
    readonly input: SapLocalAllDiffRequest;
    readonly output: SapDiffOpenedPathResult;
  };
  readonly "sap.local.diff": {
    readonly input: SapLocalDiffRequest;
    readonly output: SapDiffOpenedPathResult;
  };
  readonly "sap.local.uncommitted": {
    readonly input: { readonly workspaceId: string };
    readonly output: SapLocalUncommittedResult;
  };
  readonly "sap.local.objectChanges": {
    readonly input: { readonly workspaceId: string };
    readonly output: SapObjectChangesResult;
  };
  readonly "sap.local.objectDiff": {
    readonly input: SapObjectDiffRequest;
    readonly output: SapDiffOpenedPathResult;
  };

  readonly "sap.publish.prepare": {
    readonly input: SapMethodPublishPrepareRequest;
    readonly output: SapMethodPublishPreview;
  };
  readonly "sap.publish.submit": {
    readonly input: SapPublishSubmitRequest;
    readonly output: SapMethodPublishAttempt;
  };
  readonly "sap.publish.reconcile": {
    readonly input: { readonly workspaceId: string; readonly name: string };
    readonly output: SapMethodPublishAttempt;
  };
  readonly "sap.publish.diff": {
    readonly input: SapPublishDiffRequest;
    readonly output: SapReviewDiffOpened;
  };
  readonly "sap.source.prepare": {
    readonly input: SapSourcePublishPrepareRequest;
    readonly output: SapSourcePublishPreview;
  };
  readonly "sap.source.submit": {
    readonly input: SapPublishSubmitRequest;
    readonly output: SapSourcePublishAttempt;
  };
  readonly "sap.source.reconcile": {
    readonly input: { readonly workspaceId: string; readonly type: string; readonly name: string };
    readonly output: SapSourcePublishAttempt;
  };
  readonly "sap.source.diff": {
    readonly input: { readonly workspaceId: string; readonly previewId: string };
    readonly output: SapReviewDiffOpened;
  };

  readonly "sap.agent.dismiss": {
    readonly input: SapAgentDismissRequest;
    readonly output: { readonly ok: true };
  };
  readonly "sap.agent.prepareReview": {
    readonly input: SapAgentPrepareReviewRequest;
    readonly output: SapMethodPublishPreview;
  };
  readonly "sap.agent.reviewDiff": {
    readonly input: SapAgentReviewDiffRequest;
    readonly output: SapReviewDiffOpened;
  };
  readonly "sap.agent.submitReview": {
    readonly input: SapAgentSubmitRequest;
    readonly output: SapMethodPublishAttempt;
  };
  readonly "sap.agent.reconcileReview": {
    readonly input: SapAgentReconcileRequest;
    readonly output: SapAgentReconcileReviewResult;
  };

  readonly "sap.operations.catalog": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: readonly Tool[];
  };
  readonly "sap.operations.read": {
    readonly input: SapOperationsReadRequest;
    readonly output: JsonValue;
  };
  readonly "sap.operations.dryRun": {
    readonly input: SapOperationsDryRunRequest;
    readonly output: DryRunPreviewResult;
  };
  readonly "sap.audit.list": {
    readonly input: SapAuditListRequest;
    readonly output: AuditQueryResult;
  };
  readonly "sap.policy.status": {
    readonly input: SapPolicyStatusRequest;
    readonly output: EnvPolicyStatus;
  };
  readonly "sap.policy.approveRelaxation": {
    readonly input: SapPolicyApproveRelaxationRequest;
    readonly output: EnvPolicyStatus;
  };
  readonly "sap.policy.rejectRelaxation": {
    readonly input: SapPolicyRejectRelaxationRequest;
    readonly output: EnvPolicyStatus;
  };
  readonly "sap.operations.list": {
    readonly input: { readonly workspaceId: string };
    readonly output: readonly Plan[];
  };
  readonly "sap.operations.preview": {
    readonly input: SapOperationsPreviewRequest;
    readonly output: Plan;
  };
  readonly "sap.operations.diff": {
    readonly input: SapOperationsDiffRequest;
    readonly output: SapReviewDiffOpened;
  };
  readonly "sap.operations.prepare": {
    readonly input: SapOperationsPrepareRequest;
    readonly output: Plan;
  };
  readonly "sap.operations.prepareBatch": {
    readonly input: SapOperationsPrepareBatchRequest;
    readonly output: BatchPlan;
  };
  readonly "sap.operations.prepareRemaining": {
    readonly input: SapOperationsPrepareRemainingRequest;
    readonly output: BatchPlan;
  };
  readonly "sap.operations.confirm": {
    readonly input: SapOperationsConfirmRequest;
    readonly output: Plan;
  };
  readonly "sap.operations.dismiss": {
    readonly input: SapOperationsDismissRequest;
    readonly output: Plan;
  };
  readonly "sap.operations.recovery.list": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: readonly RecoveryPlan[];
  };
  readonly "sap.operations.recovery.inspect": {
    readonly input: SapOperationsRecoveryInspectRequest;
    readonly output: RecoveryReview;
  };
  readonly "sap.operations.recovery.dismiss": {
    readonly input: SapOperationsRecoveryDismissRequest;
    readonly output: Plan;
  };
  readonly "sap.operations.recovery.discard": {
    readonly input: SapOperationsRecoveryDiscardRequest;
    readonly output: Plan;
  };

  readonly "sap.bridge.status": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: SapBridgeStatusResult;
  };
  readonly "sap.bridge.prepareInstall": {
    readonly input: SapBridgePrepareInstallRequest;
    readonly output: SapBridgePrepareInstallResult;
  };

  readonly "sap.openLocal": {
    readonly input: SapOpenLocalRequest;
    readonly output: SapOpenLocalResult;
  };
  readonly "sap.compare": {
    readonly input: SapCompareRequest;
    readonly output: SapCompareResult;
  };
  readonly "sap.openDiff": {
    readonly input: SapCompareRequest;
    readonly output: SapDiffOpenedPathResult;
  };
  readonly "sap.diff.rendered": {
    readonly input: SapDiffRenderedRequest;
    readonly output: SapDiffRenderedResult;
  };
  readonly "sap.diff.openSource": {
    readonly input: SapDiffActionRequest;
    readonly output: SapDiffActionSourceResult;
  };
  readonly "sap.diff.refresh": {
    readonly input: SapDiffActionRequest;
    readonly output: SapDiffActionSourceResult;
  };
  readonly "sap.diff.approve": {
    readonly input: SapDiffDecisionRequest;
    readonly output: SapDiffDecisionResult;
  };
  readonly "sap.diff.reject": {
    readonly input: SapDiffDecisionRequest;
    readonly output: SapDiffDecisionResult;
  };
  readonly "sap.diff.readSnapshot": {
    readonly input: SapDiffReadSnapshotRequest;
    readonly output: SapDiffReadSnapshotResult;
  };

  readonly "sap.repository.children": {
    readonly input: SapRepositoryChildrenRequest;
    readonly output: SapRepositoryChildrenResult;
  };
  readonly "sap.repository.search": {
    readonly input: SapRepositorySearchRequest;
    readonly output: SapRepositorySearchResult;
  };
  readonly "sap.repository.source": {
    readonly input: SapRepositorySourceRequest;
    readonly output: SapRepositorySourceResult;
  };
  readonly "sap.repository.openSource": {
    readonly input: SapRepositoryOpenSourceRequest;
    readonly output: SapOpenLocalResult;
  };
  readonly "sap.repository.checkout": {
    readonly input: SapRepositoryCheckoutRequest;
    readonly output: Checkout;
  };
  readonly "sap.sourceSearch": {
    readonly input: SapSourceSearchRequest;
    readonly output: SapSourceSearchResult;
  };
  readonly "sap.objectDetails": {
    readonly input: SapObjectDetailsRequest;
    readonly output: SapObjectDetails;
  };
  readonly "sap.history.list": {
    readonly input: SapHistoryListRequest;
    readonly output: SapHistoryListResult;
  };
  readonly "sap.history.export": {
    readonly input: SapHistoryExportRequest;
    readonly output: SapHistoryExportResult;
  };
  readonly "sap.history.compare": {
    readonly input: SapHistoryCompareRequest;
    readonly output: SapHistoryCompareResult;
  };

  readonly "sap.unit.run": {
    readonly input: SapUnitRunRequest;
    readonly output: SapUnitRunResult;
  };
  readonly "sap.table.data": {
    readonly input: SapTableDataRequest;
    readonly output: SapTableQueryResult;
  };
  readonly "sap.whereUsed": {
    readonly input: SapWhereUsedRequest;
    readonly output: SapWhereUsedResult;
  };
  readonly "sap.classOverview": {
    readonly input: SapClassOverviewRequest;
    readonly output: ClassOverview;
  };
  readonly "sap.editorBuffer": {
    readonly input: SapEditorBufferRequest;
    readonly output: SapEditorBufferResult;
  };
  readonly "sap.view.openTable": {
    readonly input: SapViewOpenTableRequest;
    readonly output: SapViewOpenTableResult;
  };
  readonly "sap.view.openInspector": {
    readonly input: SapViewOpenInspectorRequest;
    readonly output: SapViewOpenInspectorResult;
  };
  readonly "sap.view.queryTable": {
    readonly input: SapViewQueryTableRequest;
    readonly output: SapTableQueryResult;
  };
  readonly "sap.view.classOverview": {
    readonly input: SapViewClassOverviewRequest;
    readonly output: ClassOverview;
  };
  readonly "sap.view.whereUsed": {
    readonly input: SapViewWhereUsedRequest;
    readonly output: SapWhereUsedResult;
  };
  readonly "sap.view.unitRun": {
    readonly input: SapViewUnitRunRequest;
    readonly output: SapUnitRunResult;
  };
  readonly "sap.view.fmDiagnostics": {
    readonly input: SapViewFmDiagnosticsRequest;
    readonly output: FmDiagnostics;
  };
  readonly "sap.view.prepareRevert": {
    readonly input: SapViewPrepareFmMutationRequest;
    readonly output: SapViewPreparedPlanResult;
  };
  readonly "sap.view.prepareDeleteEditorBuffer": {
    readonly input: SapViewPrepareFmMutationRequest;
    readonly output: SapViewPreparedPlanResult;
  };
  readonly "sap.view.openSource": {
    readonly input: SapViewOpenSourceRequest;
    readonly output: SapViewOpenSourceResult;
  };

  readonly "sap.publications.history": {
    readonly input: SapPublicationsHistoryRequest;
    readonly output: SapPublicationsHistoryResult;
  };
  readonly "sap.publications.objectDiff": {
    readonly input: SapPublicationsObjectDiffInput;
    readonly output: SapReviewDiffOpened;
  };
  readonly "sap.publications.postAtcRerun": {
    readonly input: SapPublicationsPostAtcRerunRequest;
    readonly output: SapPublicationsPostAtcRerunResult;
  };
  readonly "sap.transport.importHistory": {
    readonly input: SapTransportImportHistoryRequest;
    readonly output: SapTransportImportHistoryResult;
  };
  readonly "sap.dumps.list": {
    readonly input: SapDumpsListRequest;
    readonly output: SapDumpsListResult;
  };
  readonly "sap.dumps.read": {
    readonly input: SapDumpsReadRequest;
    readonly output: SapDumpDetailResult;
  };
  readonly "sap.transports.trackerScopes": {
    readonly input: SapTransportsTrackerScopesRequest;
    readonly output: SapTransportsTrackerScopesResult;
  };
  readonly "sap.transports.trackerList": {
    readonly input: SapTransportsTrackerListRequest;
    readonly output: SapTransportsTrackerListResult;
  };
  readonly "sap.transports.trackerGet": {
    readonly input: SapTransportsTrackerGetRequest;
    readonly output: SapTransportsTrackerGetResult;
  };
  readonly "sap.transports.trackerCreate": {
    readonly input: SapTransportsTrackerCreateRequest;
    readonly output: SapTransportsTrackerCreateResult;
  };
  readonly "sap.atc.variants": {
    readonly input: SapAtcVariantsRequest;
    readonly output: SapAtcVariantsResult;
  };
  readonly "sap.atc.check": {
    readonly input: SapAtcCheckRequest;
    readonly output: SapAtcCheckResult;
  };
  readonly "sap.transports.search": {
    readonly input: SapTransportsSearchRequest;
    readonly output: SapTransportsSearchResult;
  };
  readonly "sap.transports.inspect": {
    readonly input: SapTransportsInspectRequest;
    readonly output: SapTransportsInspectResult;
  };
  readonly "sap.package.info": {
    readonly input: SapPackageInfoRequest;
    readonly output: SapPackageInfoResult;
  };
  readonly "sap.package.change": {
    readonly input: SapPackageChangeRequest;
    readonly output: SapPackageChangeResult;
  };
  readonly "sap.compare.envs": {
    readonly input: SapCompareEnvsParams;
    readonly output: SapCompareEnvsResult;
  };
  readonly "sap.hover.decode": {
    readonly input: SapHoverDecodeParams;
    readonly output: SapHoverDecodeResult;
  };
  readonly "sap.descriptions.read": {
    readonly input: SapDescriptionsReadParams;
    readonly output: SapDescriptionsReadResult;
  };
  readonly "sap.descriptions.prepare": {
    readonly input: SapDescriptionsPrepareParams;
    readonly output: SapDescriptionsPrepareResult;
  };
  readonly "sap.descriptions.save": {
    readonly input: SapDescriptionsSaveParams;
    readonly output: SapDescriptionsSaveResult;
  };
}

export const SAP_RPC_METHODS = [
  "sap.context",
  "sap.creationOptions",
  "sap.attachmentOptions",
  "sap.attach",
  "sap.settingsDetach",
  "sap.create",
  "sap.locks.status",
  "sap.navigation.outline",
  "sap.navigation.resolve",
  "sap.navigation.take",
  "sap.navigation.typeMetadata",
  "sap.settings",
  "sap.settingsSetAgentMcp",
  "sap.settingsCatalog",
  "sap.settingsBranches",
  "sap.settingsTest",
  "sap.settingsSaveProfile",
  "sap.settingsArchitectureGet",
  "sap.settingsArchitectureSave",
  "sap.settingsSaveEnvironment",
  "sap.settingsDeleteEnvironment",
  "sap.settingsDuplicateProfile",
  "sap.settingsDeleteProfile",
  "sap.settingsImport",
  "sap.settingsSetDefault",
  "sap.settingsSetAdapter",
  "sap.projectSettings.get",
  "sap.projectSettings.set",
  "sap.uiContext.get",
  "sap.uiContext.set",
  "sap.diagnostics.collect",
  "sap.transport",
  "sap.transportPackages",
  "sap.refreshPackageTransport",
  "sap.workspacePackages",
  "sap.transportOptions",
  "sap.bindTransport",
  "sap.prepareTransportExport",
  "sap.exportTransportStep",
  "sap.createTransport",
  "sap.resetTransportCreation",
  "sap.unbindTransport",
  "sap.checkoutClass",
  "sap.local.list",
  "sap.local.merge",
  "sap.collisions",
  "sap.local.rollback.preview",
  "sap.local.rollback.apply",
  "sap.local.format",
  "sap.local.allDiff",
  "sap.local.diff",
  "sap.local.uncommitted",
  "sap.local.objectChanges",
  "sap.local.objectDiff",
  "sap.publish.prepare",
  "sap.publish.submit",
  "sap.publish.reconcile",
  "sap.publish.diff",
  "sap.source.prepare",
  "sap.source.submit",
  "sap.source.reconcile",
  "sap.source.diff",
  "sap.agent.dismiss",
  "sap.agent.prepareReview",
  "sap.agent.reviewDiff",
  "sap.agent.submitReview",
  "sap.agent.reconcileReview",
  "sap.operations.catalog",
  "sap.operations.read",
  "sap.operations.dryRun",
  "sap.audit.list",
  "sap.policy.status",
  "sap.policy.approveRelaxation",
  "sap.policy.rejectRelaxation",
  "sap.operations.list",
  "sap.operations.preview",
  "sap.operations.diff",
  "sap.operations.prepare",
  "sap.operations.prepareBatch",
  "sap.operations.prepareRemaining",
  "sap.operations.confirm",
  "sap.operations.dismiss",
  "sap.operations.recovery.list",
  "sap.operations.recovery.inspect",
  "sap.operations.recovery.dismiss",
  "sap.operations.recovery.discard",
  "sap.bridge.status",
  "sap.bridge.prepareInstall",
  "sap.openLocal",
  "sap.compare",
  "sap.compare.envs",
  "sap.hover.decode",
  "sap.openDiff",
  "sap.diff.rendered",
  "sap.diff.openSource",
  "sap.diff.refresh",
  "sap.diff.approve",
  "sap.diff.reject",
  "sap.diff.readSnapshot",
  "sap.repository.children",
  "sap.repository.search",
  "sap.repository.source",
  "sap.repository.openSource",
  "sap.repository.checkout",
  "sap.sourceSearch",
  "sap.objectDetails",
  "sap.history.list",
  "sap.history.export",
  "sap.history.compare",
  "sap.unit.run",
  "sap.table.data",
  "sap.whereUsed",
  "sap.classOverview",
  "sap.editorBuffer",
  "sap.view.openTable",
  "sap.view.openInspector",
  "sap.view.queryTable",
  "sap.view.classOverview",
  "sap.view.whereUsed",
  "sap.view.unitRun",
  "sap.view.fmDiagnostics",
  "sap.view.prepareRevert",
  "sap.view.prepareDeleteEditorBuffer",
  "sap.view.openSource",
  "sap.publications.history",
  "sap.publications.objectDiff",
  "sap.publications.postAtcRerun",
  "sap.transport.importHistory",
  "sap.dumps.list",
  "sap.dumps.read",
  "sap.transports.trackerScopes",
  "sap.transports.trackerList",
  "sap.transports.trackerGet",
  "sap.transports.trackerCreate",
  "sap.atc.variants",
  "sap.atc.check",
  "sap.transports.search",
  "sap.transports.inspect",
  "sap.package.info",
  "sap.package.change",
  "sap.descriptions.read",
  "sap.descriptions.prepare",
  "sap.descriptions.save",
  "sap.jobs.list",
  "sap.pr.list",
  "sap.pr.get",
  "sap.pr.activity",
  "sap.pr.diff",
  "sap.pr.diffFileContents",
  "sap.pr.recheck",
  "sap.pr.postAtcRerun",
  "sap.pr.update",
  "sap.pr.comment",
  "sap.pr.submitReview",
  "sap.pr.replyThread",
  "sap.pr.resolveThread",
  "sap.pr.close",
  "sap.pr.merge",
  "sap.pr.reconcile",
  "sap.pr.resumeMerge",
  "sap.pr.acceptSapState",
  "sap.pr.syncBaseline",
  "sap.settingsSetPrWritingStyle",
  "sap.binding.get",
  "sap.binding.set",
  "sap.binding.assignOwner",
] as const satisfies readonly (keyof SapRpcMethodMap)[];

export type SapRpcMethod = (typeof SAP_RPC_METHODS)[number];

export interface SapPackageTransferRule {
  readonly allowed: boolean;
  readonly requiresTransport: boolean;
  readonly reason?: string | undefined;
  readonly oldPackage?: string | undefined;
  readonly newPackage?: string | undefined;
  readonly oldIsLocal: boolean;
  readonly newIsLocal: boolean;
  readonly oldTransportLayer?: string | undefined;
  readonly newTransportLayer?: string | undefined;
}

export interface SapPackageInfoRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly packageName?: string | undefined;
  readonly targetPackage?: string | undefined;
}

export interface SapPackageInfoResult {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly writable: boolean;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly currentPackage?: string | undefined;
  readonly currentIsLocal?: boolean | undefined;
  readonly currentTransportLayer?: string | undefined;
  readonly packageName?: string | undefined;
  readonly exists?: boolean | undefined;
  readonly isLocal?: boolean | undefined;
  readonly transportLayer?: string | undefined;
  readonly parent?: string | undefined;
  readonly description?: string | undefined;
  readonly targetPackage?: string | undefined;
  readonly targetExists?: boolean | undefined;
  readonly targetIsLocal?: boolean | undefined;
  readonly targetTransportLayer?: string | undefined;
  readonly transferAllowed?: boolean | undefined;
  readonly requiresTransport?: boolean | undefined;
  readonly reason?: string | undefined;
  readonly transferRule?: SapPackageTransferRule | undefined;
  readonly locks?: Readonly<Record<string, unknown>> | undefined;
  readonly occupancy?: Readonly<Record<string, unknown>> | undefined;
}

export type SapPackageChangeMode = "preview" | "prepare" | "execute";

export interface SapPackageChangeRequest {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly objectType: string;
  readonly objectName: string;
  readonly targetPackage: string;
  readonly transport?: string | undefined;
  readonly mode?: SapPackageChangeMode | undefined;
  readonly dryRun?: boolean | undefined;
  readonly planId?: string | undefined;
  readonly confirm?: boolean | undefined;
}

export interface SapPackageChangePreview {
  readonly objectType: string;
  readonly objectName: string;
  readonly oldPackage: string;
  readonly newPackage: string;
  readonly oldIsLocal: boolean;
  readonly newIsLocal: boolean;
  readonly oldTransportLayer?: string | undefined;
  readonly newTransportLayer?: string | undefined;
  readonly requiresTransport: boolean;
  readonly transport?: string | undefined;
  readonly allowed: boolean;
  readonly reason?: string | undefined;
  readonly locks?: Readonly<Record<string, unknown>> | undefined;
  readonly occupancy?: Readonly<Record<string, unknown>> | undefined;
  readonly warnings?: readonly string[] | undefined;
}

export interface SapPackageChangeResult {
  readonly status: "preview" | "pending" | "completed" | string;
  readonly env: SapEnvironment;
  readonly objectType: string;
  readonly objectName: string;
  readonly oldPackage: string;
  readonly newPackage: string;
  readonly transport?: string | undefined;
  readonly planId?: string | undefined;
  readonly reviewDigest?: string | undefined;
  readonly preview?: SapPackageChangePreview | undefined;
  readonly readbackVerified: boolean;
  readonly warnings?: readonly string[] | undefined;
}

export interface WorktreePackageFolder {
  readonly packageName: string;
  readonly relDir: string;
  readonly manifestPath: string;
  readonly description?: string | undefined;
  readonly superPackage?: string | undefined;
  readonly transportLayer?: string | undefined;
  readonly parseError?: string | undefined;
}

export interface WorktreePackageFolderScan {
  readonly folderLogic: "FULL" | "PREFIX" | string;
  readonly enabled: boolean;
  readonly startingFolder: string;
  readonly packages: readonly WorktreePackageFolder[];
  readonly warnings?: readonly string[] | undefined;
  readonly errors?: readonly string[] | undefined;
}

export interface PublishBatchPackageSummary {
  readonly hasPackageCreation: boolean;
  readonly createdPackages: readonly string[];
  readonly packageCreationNote?: string | undefined;
}

export interface PublishBatchStepPackageMeta {
  readonly order: number;
  readonly tier?: number | undefined;
  readonly subTier?: string | undefined;
  readonly tierLabel?: string | undefined;
  readonly isPackageCreation: boolean;
  readonly firstStep: boolean;
  readonly autoCreated: boolean;
  readonly createdUpstream?: boolean | undefined;
  readonly targetPackage?: string | undefined;
  readonly superPackage?: string | undefined;
  readonly description?: string | undefined;
}

export type SapAdeMcpRoleProfile = "full" | "read-only" | "abap-author" | "cts-ops";

export type SapSyncSecretRefMode = "stored" | "files" | "none";

export interface SapSyncSecretRef {
  readonly mode: SapSyncSecretRefMode;
  readonly refId?: string | undefined;
}

export interface SapSyncLandscapeEnvironment {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly capabilities?: SapEnvCapabilities | undefined;
  readonly secretRef?: SapSyncSecretRef | undefined;
}

export interface SapSyncProfile {
  readonly id: string;
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly defaultEnv: SapEnvironment;
  readonly allowedNamespaces?: readonly string[] | undefined;
  readonly git: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly readOnly?: boolean | undefined;
  readonly allowWrites?: boolean | undefined;
  readonly architecturePath?: string | undefined;
  readonly atcGateMode?: SapAtcGateMode | undefined;
  readonly atcGateThreshold?: SapAtcGateThreshold | undefined;
  readonly atcGateAction?: SapAtcGateAction | undefined;
  readonly defaultCheckVariant?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly secretRef?: SapSyncSecretRef | undefined;
  readonly environments: Readonly<Partial<Record<SapEnvironment, SapSyncLandscapeEnvironment>>>;
}

export interface SapSyncGlobalSettings {
  readonly agentMcp: boolean;
  readonly timeoutSeconds: number;
  readonly mcpRoleProfile: SapAdeMcpRoleProfile;
  readonly mcpSpillThresholdBytes?: number | undefined;
  readonly defaultGit: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly bugReporting?: BugReportingConfig | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
}

export interface SapSyncProjectSetting {
  readonly projectId: string;
  readonly profileId?: string | undefined;
  readonly defaultEnv?: SapEnvironment | undefined;
  readonly transports?: readonly string[] | undefined;
  readonly atcGateMode?: SapAtcGateMode | undefined;
  readonly atcGateThreshold?: SapAtcGateThreshold | undefined;
  readonly atcGateAction?: SapAtcGateAction | undefined;
  readonly defaultCheckVariant?: string | undefined;
  readonly architecturePath?: string | undefined;
  readonly allowedNamespaces?: readonly string[] | undefined;
  readonly policy?: import("./models").EnvPolicyConfig | undefined;
  readonly updatedAt?: string | undefined;
}

export interface SapSyncSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly updatedAt: string;
  readonly digest: string;
  readonly settings: SapSyncGlobalSettings;
  readonly profiles: readonly SapSyncProfile[];
  readonly projectSettings: readonly SapSyncProjectSetting[];
  readonly policies?: import("./models").EnvPolicyConfig | undefined;
}

export interface SapSyncExportParams {
  readonly includeProjectSettings?: boolean | undefined;
  readonly includePolicies?: boolean | undefined;
}

export interface SapSyncExportResult {
  readonly snapshot: SapSyncSnapshot;
}

export type SapSyncMergeStrategy = "merge" | "prefer-incoming" | "prefer-local";

export type SapSyncScope = "settings" | "profile" | "environment" | "projectSetting" | "policy";

export interface SapSyncChangeItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly action: "created" | "updated";
  readonly detail?: string | undefined;
}

export interface SapSyncSkippedItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly reason: "unchanged" | "kept_local";
}

export interface SapSyncConflictItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly field?: string | undefined;
  readonly resolution: "kept_local" | "applied_incoming";
  readonly reason?: string | undefined;
}

export interface SapSyncImportSummary {
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly conflictCount: number;
}

export interface SapSyncImportParams {
  readonly snapshot: SapSyncSnapshot;
  readonly strategy?: SapSyncMergeStrategy | undefined;
  readonly dryRun?: boolean | undefined;
  readonly expectedRevision?: number | undefined;
}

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

export interface SapSettingsSetBugReportingParams {
  readonly revision?: number | undefined;
  readonly mode: BugReportingMode;
  readonly gitlabHost?: string | undefined;
  readonly gitlabProject?: string | undefined;
  readonly endpointUrl?: string | undefined;
}

export interface SapSettingsSetBugReportingResult {
  readonly revision?: number | undefined;
  readonly bugReporting?: BugReportingConfig | undefined;
  readonly snapshot?: Snapshot | undefined;
}

export interface SapBugReportsListParams {
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly status?: BugReportStatus | undefined;
  readonly limit?: number | undefined;
}

export interface SapBugReportsGetParams {
  readonly reportId: string;
}

export interface SapBugReportsGetResult {
  readonly report: BugReportRecord | null;
}

export interface SapRpcMethodMap {
  readonly "sap.sync.exportSnapshot": {
    readonly input: SapSyncExportParams;
    readonly output: SapSyncExportResult;
  };
  readonly "sap.sync.importSnapshot": {
    readonly input: SapSyncImportParams;
    readonly output: SapSyncImportResult;
  };
  readonly "sap.settingsSetBugReporting": {
    readonly input: SapSettingsSetBugReportingParams;
    readonly output: SapSettingsSetBugReportingResult;
  };
  readonly "sap.bugReports.list": {
    readonly input: SapBugReportsListParams;
    readonly output: SapBugReportListResult;
  };
  readonly "sap.bugReports.get": {
    readonly input: SapBugReportsGetParams;
    readonly output: SapBugReportsGetResult;
  };
  readonly "sap.bugReports.confirm": {
    readonly input: SapBugReportConfirmParams;
    readonly output: SapBugReportConfirmResult;
  };
  readonly "sap.bugReports.reject": {
    readonly input: SapBugReportRejectParams;
    readonly output: SapBugReportRejectResult;
  };
  readonly "sap.bugReports.checkGlab": {
    readonly input: SapBugReportCheckGlabParams;
    readonly output: SapBugReportCheckGlabResult;
  };
  readonly "sap.jobs.list": {
    readonly input: SapJobsListParams;
    readonly output: SapJobsListResult;
  };
  readonly "sap.pr.list": {
    readonly input: SapPrListParams;
    readonly output: SapPrListResult;
  };
  readonly "sap.pr.get": {
    readonly input: SapPrGetParams;
    readonly output: SapPrGetResult;
  };
  readonly "sap.pr.activity": {
    readonly input: SapPrActivityParams;
    readonly output: SapPrActivityResult;
  };
  readonly "sap.pr.diff": {
    readonly input: SapPrDiffParams;
    readonly output: SapPrDiffResult;
  };
  readonly "sap.pr.diffFileContents": {
    readonly input: SapPrDiffFileContentsParams;
    readonly output: SapPrDiffFileContentsResult;
  };
  readonly "sap.pr.recheck": {
    readonly input: SapPrRecheckParams;
    readonly output: SapPrRecheckResult;
  };
  readonly "sap.pr.postAtcRerun": {
    readonly input: SapPrPostAtcRerunParams;
    readonly output: SapPrPostAtcRerunResult;
  };
  readonly "sap.pr.update": {
    readonly input: SapPrUpdateParams;
    readonly output: SapPrUpdateResult;
  };
  readonly "sap.pr.comment": {
    readonly input: SapPrCommentParams;
    readonly output: SapPrCommentResult;
  };
  readonly "sap.pr.submitReview": {
    readonly input: SapPrSubmitReviewParams;
    readonly output: SapPrSubmitReviewResult;
  };
  readonly "sap.pr.replyThread": {
    readonly input: SapPrReplyThreadParams;
    readonly output: SapPrReplyThreadResult;
  };
  readonly "sap.pr.resolveThread": {
    readonly input: SapPrResolveThreadParams;
    readonly output: SapPrResolveThreadResult;
  };
  readonly "sap.pr.close": {
    readonly input: SapPrCloseParams;
    readonly output: SapPrCloseResult;
  };
  readonly "sap.pr.merge": {
    readonly input: SapPrMergeParams;
    readonly output: SapPrMergeResult;
  };
  readonly "sap.pr.reconcile": {
    readonly input: SapPrReconcileParams;
    readonly output: SapPrReconcileResult;
  };
  readonly "sap.pr.resumeMerge": {
    readonly input: SapPrResumeMergeParams;
    readonly output: SapPrResumeMergeResult;
  };
  readonly "sap.pr.acceptSapState": {
    readonly input: SapPrAcceptSapStateParams;
    readonly output: SapPrAcceptSapStateResult;
  };
  readonly "sap.pr.syncBaseline": {
    readonly input: SapPrSyncBaselineParams;
    readonly output: SapPrSyncBaselineResult;
  };
  readonly "sap.settingsSetPrWritingStyle": {
    readonly input: SapSettingsSetPrWritingStyleParams;
    readonly output: SapSettingsSetPrWritingStyleResult;
  };
  readonly "sap.binding.get": {
    readonly input: SapThreadBindingGetParams;
    readonly output: SapThreadBinding;
  };
  readonly "sap.binding.set": {
    readonly input: SapThreadBindingSetParams;
    readonly output: SapThreadBindingSetResult;
  };
  readonly "sap.binding.assignOwner": {
    readonly input: SapThreadBindingAssignOwnerParams;
    readonly output: SapThreadBindingAssignOwnerResult;
  };
}

export type SapPrWritingStyleMode = "inherit" | "custom";

export interface SapPrWritingStyleConfig {
  readonly mode: SapPrWritingStyleMode;
  readonly customInstructions: string;
}

export interface SapSettingsSetPrWritingStyleParams {
  readonly revision?: number | undefined;
  readonly mode: SapPrWritingStyleMode;
  readonly customInstructions?: string | undefined;
}

export interface SapSettingsSetPrWritingStyleResult {
  readonly revision?: number | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly effectivePrWritingStyle?: SapEffectivePrWritingStyle | undefined;
  readonly snapshot?: SapSettingsSnapshot | undefined;
}

export type SapInheritedWritingStyleMode = "repo_conventions" | "conventional_commits" | "custom";

export interface SapInheritedWritingStyle {
  readonly mode: SapInheritedWritingStyleMode;
  readonly customInstructions: string;
  readonly followChangeRequestTemplates?: boolean | undefined;
}

export interface SapEffectivePrWritingStyle {
  readonly mode: SapPrWritingStyleMode;
  readonly source: "custom" | "inherited" | "none";
  readonly instructions: string;
  readonly customInstructions: string;
  readonly inheritedMode?: SapInheritedWritingStyleMode | undefined;
}

export type SapPrBaseEnv = "DEV" | "TEST" | "PRD";

export type SapPrStatus =
  | "open"
  | "merging"
  | "reconciling"
  | "checkpoint_pending"
  | "merged"
  | "needs_attention"
  | "closed";

export type SapPrState = SapPrStatus;

export type SapPrCheckName =
  | "preflight"
  | "syntax"
  | "atc"
  | "architecture"
  | "worktree_overlap"
  | "stack_dependency"
  | "transport"
  | (string & {});

export type SapPrCheckState =
  | "pending"
  | "running"
  | "success"
  | "warning"
  | "failure"
  | "failed"
  | "skipped"
  | "neutral"
  | "cancelled"
  | "action-required";

export interface SapPrActor {
  readonly kind?: "user" | "agent" | "system" | undefined;
  readonly id?: string | undefined;
  readonly login?: string | undefined;
  readonly name?: string | null | undefined;
  readonly avatarUrl?: string | null | undefined;
  readonly isBot?: boolean | undefined;
}

export interface SapPrObjectRef {
  readonly pgmid?: string | undefined;
  readonly objectType: string;
  readonly objectName: string;
  readonly objectKey?: string | undefined;
  readonly methods?: readonly string[] | undefined;
  readonly paths?: readonly string[] | undefined;
  readonly package?: string | undefined;
  readonly packageName?: string | undefined;
}

export interface SapPrCheck {
  readonly id?: string | undefined;
  readonly kind?: SapPrCheckName | undefined;
  readonly name?: SapPrCheckName | undefined;
  readonly status: SapPrCheckState;
  readonly summary?: string | undefined;
  readonly description?: string | undefined;
  readonly reason?: string | undefined;
  readonly blocking?: boolean | undefined;
  readonly required?: boolean | undefined;
  readonly url?: string | undefined;
  readonly log?: string | undefined;
  readonly rerunnable?: boolean | undefined;
  readonly commitOid?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export type SapPrStepState =
  | "pending"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped"
  | (string & {});

export interface SapPrCommit {
  readonly oid: string;
  readonly parentOid?: string | undefined;
  readonly contentHash?: string | undefined;
  readonly seq?: number | undefined;
  readonly message?: string | undefined;
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly author?: SapPrActor | undefined;
  readonly createdAt?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly beforeFiles?: Readonly<Record<string, string>> | undefined;
  readonly afterFiles?: Readonly<Record<string, string>> | undefined;
  readonly touchedObjects?: readonly SapPrObjectRef[] | undefined;
  readonly steps?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
}

export type SapPrReviewVerdict = "comment" | "approve" | "request-changes";

export interface SapPrReviewInlineInput {
  readonly path: string;
  readonly line: number;
  readonly side?: "LEFT" | "RIGHT" | "left" | "right" | undefined;
  readonly body: string;
}

export interface SapPrComment {
  readonly id: string;
  readonly kind?: "issue-comment" | "review-comment" | "review" | undefined;
  readonly author?: SapPrActor | undefined;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt?: string | undefined;
  readonly editedAt?: string | undefined;
  readonly path?: string | undefined;
  readonly reviewState?: SapPrReviewVerdict | undefined;
  /** Explicit parent comment ID for general discussions (`null` = known root, omitted = legacy `unknown`). */
  readonly replyToCommentId?: string | null | undefined;
  readonly answerState?: "answered" | "unanswered" | "unknown" | undefined;
}

export interface SapPrReview {
  readonly id?: string | undefined;
  readonly verdict: SapPrReviewVerdict;
  readonly body?: string | undefined;
  readonly author?: SapPrActor | undefined;
  readonly commitOid?: string | undefined;
  readonly createdAt?: string | undefined;
  readonly comments?: readonly SapPrReviewInlineInput[] | undefined;
}

export interface SapPrThread {
  readonly id: string;
  readonly path: string;
  readonly line?: number | undefined;
  readonly side?: "LEFT" | "RIGHT" | "left" | "right" | undefined;
  readonly commitOid?: string | undefined;
  readonly resolved?: boolean | undefined;
  readonly isResolved?: boolean | undefined;
  readonly isOutdated?: boolean | undefined;
  readonly canResolve?: boolean | undefined;
  readonly resolvedBy?: SapPrActor | string | undefined;
  readonly resolvedAt?: string | undefined;
  readonly comments: readonly SapPrComment[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type SapPrReviewThread = SapPrThread;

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
  readonly actor?: SapPrActor | undefined;
  readonly createdAt: string;
  readonly summary?: string | undefined;
  readonly body?: string | undefined;
  readonly commitOid?: string | undefined;
  readonly threadId?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

export interface SapPrStackLayer {
  readonly prId: string;
  readonly prNumber: number;
  readonly title: string;
  readonly state: SapPrStatus;
  readonly depth: number;
  readonly dependsOn?: string | undefined;
  readonly isCurrent?: boolean | undefined;
}

export interface SapPrStackMembership {
  readonly prId: string;
  readonly rootPrId: string;
  readonly depth: number;
  readonly totalInChain: number;
  readonly parentPrId?: string | undefined;
  readonly parentPrNumber?: number | undefined;
  readonly parentState?: SapPrStatus | undefined;
  readonly childPrIds?: readonly string[] | undefined;
  readonly blockedByParent: boolean;
}

export interface SapPrStackInfo {
  readonly base: SapPrBaseEnv;
  readonly layers: readonly SapPrStackLayer[];
  readonly membership?: SapPrStackMembership | undefined;
}

export interface SapPrMergeApprovalGrant {
  readonly id: string;
  readonly prId: string;
  readonly commitOid: string;
  readonly contentHash: string;
  readonly profileId: string;
  readonly approvedBy?: SapPrActor | string | undefined;
  readonly approvedAt: string;
  readonly expiresAt?: string | undefined;
  readonly revoked?: boolean | undefined;
  readonly revokedReason?: string | undefined;
}

export interface SapPrMergeJob {
  readonly jobId: string;
  readonly commitOid?: string | undefined;
  readonly state: SapJobStatus | (string & {});
  readonly phase?: SapJobPhase | undefined;
  readonly label?: string | undefined;
  readonly completedSteps?: number | undefined;
  readonly totalSteps?: number | undefined;
  readonly pct?: number | undefined;
  readonly resumeAttempt?: number | undefined;
  readonly maxResumeAttempts?: number | undefined;
  readonly transport?: string | undefined;
  readonly createdTransport?: string | undefined;
  readonly pendingTransportCreate?: boolean | undefined;
  readonly transportCreateAttemptedAt?: string | undefined;
  readonly startedAt?: string | undefined;
  readonly finishedAt?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export type SapPrRecoveryBlockReason =
  | "unknown_mutation"
  | "partial_write"
  | "reconcile_required"
  | "cts_missing"
  | "cts_unknown"
  | "conflict"
  | "transport_unresolved"
  | "pending_publication"
  | (string & {});

export interface SapPrRecoveryBlock {
  readonly active: boolean;
  readonly reason?: SapPrRecoveryBlockReason | undefined;
  readonly errorCode?: string | undefined;
  readonly summary?: string | undefined;
  readonly commitOid?: string | undefined;
  readonly transport?: string | undefined;
  readonly jobId?: string | undefined;
  readonly recordedSteps?: number | undefined;
  readonly remainingSteps?: number | undefined;
  readonly unknownSteps?: number | undefined;
  readonly blockedAt?: string | undefined;
}

export interface SapPrReconcileReport {
  readonly checkedAt: string;
  readonly commitOid?: string | undefined;
  readonly inSync?: boolean | undefined;
  readonly outcome?:
    | "merged"
    | "checkpoint_pending"
    | "auto_resuming"
    | "reverted_to_open"
    | "needs_attention"
    | (string & {})
    | undefined;
  readonly driftedObjects?: readonly (SapPrObjectRef | string)[] | undefined;
  readonly recordedSteps?: number | readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly remainingSteps?: number | readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly unknownSteps?: number | undefined;
  readonly conflictReason?: string | undefined;
  readonly summary?: string | undefined;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
}

/** Durable local checkpoint finalization status after SAP publication is confirmed. */
export interface SapPrPendingCheckpoint {
  readonly commitOid?: string | undefined;
  readonly transport?: string | undefined;
  readonly confirmedAt: string;
  readonly completedSteps?: number | undefined;
  readonly totalSteps?: number | undefined;
  readonly attempts?: number | undefined;
  readonly lastAttemptAt?: string | undefined;
  readonly lastErrorCode?: string | undefined;
  readonly lastError?: string | undefined;
}

export interface SapPrLockConflict {
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly objectKey?: string | undefined;
  readonly method?: string | undefined;
  readonly part?: string | undefined;
  readonly transport?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly owner?: string | undefined;
  readonly message?: string | undefined;
  readonly [key: string]: unknown;
}

export interface SapPullRequest {
  readonly schemaVersion?: number | undefined;
  readonly id: string;
  readonly number: number;
  readonly repository?: string | undefined;
  readonly workspaceId: string;
  readonly worktreePath?: string | undefined;
  readonly branch?: string | undefined;
  readonly profileId: string;
  readonly ownerThreadId?: string | undefined;
  readonly baseEnv: SapPrBaseEnv;
  readonly title: string;
  readonly body?: string | undefined;
  readonly state: SapPrStatus;
  readonly isDraft?: boolean | undefined;
  readonly dependsOn?: string | undefined;
  readonly dependsOnPrId?: string | null | undefined;
  readonly dependsOnNumber?: number | undefined;
  readonly requestedTransport?: string | undefined;
  readonly transport?: string | undefined;
  readonly resolvedTransport?: string | undefined;
  readonly pendingTransportCreate?: boolean | undefined;
  readonly transportCreateAttemptedAt?: string | undefined;
  readonly recoveryBlock?: SapPrRecoveryBlock | undefined;
  readonly pendingPublication?: boolean | SapPrRecoveryBlock | undefined;
  readonly baseBaseline?: Readonly<Record<string, string>> | undefined;
  readonly headCommitOid?: string | undefined;
  readonly commits: readonly SapPrCommit[];
  readonly checks?: readonly SapPrCheck[] | undefined;
  readonly comments?: readonly SapPrComment[] | undefined;
  readonly reviewThreads?: readonly SapPrThread[] | undefined;
  readonly activeJobId?: string | undefined;
  readonly sapConfirmedAt?: string | undefined;
  readonly pendingCheckpoint?: SapPrPendingCheckpoint | undefined;
  readonly approvalGrant?: SapPrMergeApprovalGrant | undefined;
  readonly lastMergeJob?: SapPrMergeJob | undefined;
  readonly mergeJob?: SapPrMergeJob | undefined;
  readonly lastReconcile?: SapPrReconcileReport | undefined;
  readonly reconcileReport?: SapPrReconcileReport | undefined;
  readonly reasons?:
    | {
        readonly stale?: boolean | undefined;
        readonly foreignLock?: boolean | undefined;
        readonly lockedByOtherTransport?: boolean | undefined;
        readonly blockedReason?: string | undefined;
        readonly foreignTransport?: string | undefined;
        readonly conflictingObjects?: readonly string[] | undefined;
        readonly lockConflicts?: readonly SapPrLockConflict[] | undefined;
        readonly [key: string]: unknown;
      }
    | undefined;
  readonly stack?: SapPrStackInfo | undefined;
  readonly blockedByPostAtc?: SapPostAtcBlocker | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly author?: SapPrActor | undefined;
  readonly mergedBy?: SapPrActor | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly changedFiles?: number | undefined;
  readonly reviewDecision?: string | undefined;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt?: string | undefined;
  readonly closedAt?: string | undefined;
  readonly legacyPlanIds?: readonly string[] | undefined;
}

export type SapJobKind = "pr_merge" | "pr_reconcile" | "pr_checks" | "pr_commit_prepare";

export type SapJobStatus = "queued" | "running" | "succeeded" | "failed" | "superseded";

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

export interface SapJobProgress {
  readonly phase: SapJobPhase;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly label: string;
  readonly pct: number;
  readonly stepStates?: readonly SapPrStepState[] | undefined;
}

export interface SapJobPhaseMetric {
  readonly phase: string;
  readonly durationMs: number;
  readonly httpCalls?: number | undefined;
  readonly waves?: number | undefined;
  readonly cacheHits?: number | undefined;
  readonly cacheMisses?: number | undefined;
  readonly startedAt?: string | undefined;
  readonly finishedAt?: string | undefined;
}

export interface SapBackgroundJob {
  readonly id: string;
  readonly kind: SapJobKind;
  readonly workspaceId: string;
  readonly profileId: string;
  readonly prId: string;
  readonly prNumber: number;
  readonly commitOid: string;
  readonly state: SapJobStatus;
  readonly phase: SapJobPhase;
  readonly label: string;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly pct: number;
  readonly stepStates?: readonly SapPrStepState[] | undefined;
  readonly resumeAttempt?: number | undefined;
  readonly maxResumeAttempts?: number | undefined;
  readonly nextRetryAt?: string | undefined;
  readonly createdTransport?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly phaseStats?: readonly SapJobPhaseMetric[] | undefined;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly finishedAt?: string | undefined;
}

export interface SapPrListParams {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly state?: SapPrStatus | "all" | undefined;
  readonly states?: readonly SapPrStatus[] | undefined;
  readonly includeClosed?: boolean | undefined;
  readonly search?: string | undefined;
  readonly limit?: number | undefined;
}

export interface SapPrListResult {
  readonly prs: readonly SapPullRequest[];
  readonly total?: number | undefined;
}

export interface SapPrGetParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
}

export interface SapPrGetResult {
  readonly pr: SapPullRequest;
}

export interface SapPrActivityParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly limit?: number | undefined;
}

export interface SapPrActivityResult {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly entries: readonly SapPrActivityEntry[];
}

export interface SapPrDiffParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly commitOid?: string | undefined;
}

export interface SapPrDiffResult {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly commitOid?: string | undefined;
  readonly patch: string;
  readonly files?:
    | readonly {
        readonly path: string;
        readonly oldPath?: string | undefined;
        readonly status?: "added" | "modified" | "deleted" | "renamed" | (string & {}) | undefined;
        readonly additions?: number | undefined;
        readonly deletions?: number | undefined;
        readonly patch?: string | undefined;
      }[]
    | undefined;
  readonly additions?: number | undefined;
  readonly deletions?: number | undefined;
  readonly changedFiles?: number | undefined;
}

export interface SapPrDiffFileContentsParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly path: string;
  readonly commitOid?: string | undefined;
}

export interface SapPrDiffFileContentsResult {
  readonly path: string;
  readonly commitOid?: string | undefined;
  readonly beforeContent: string;
  readonly afterContent: string;
  readonly binary?: boolean | undefined;
  readonly truncated?: boolean | undefined;
}

export interface SapJobsListParams {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly kind?: SapJobKind | undefined;
  readonly state?: SapJobStatus | "active" | "all" | undefined;
  readonly includeFinished?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface SapJobsListResult {
  readonly jobs: readonly SapBackgroundJob[];
}

export interface SapPrRecheckParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly checks?: readonly SapPrCheckName[] | undefined;
}

export interface SapPrRecheckResult {
  readonly pr?: SapPullRequest | undefined;
  readonly jobId?: string | undefined;
  readonly job?: SapBackgroundJob | undefined;
  readonly checks?: readonly SapPrCheck[] | undefined;
}

export interface SapPrPostAtcRerunParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly variant?: string | undefined;
}

export interface SapPrPostAtcRerunResult {
  readonly pr: SapPullRequest;
  readonly pullRequest?: SapPullRequest | undefined;
}

export interface SapPrUpdateParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly title?: string | undefined;
  readonly body?: string | undefined;
  readonly isDraft?: boolean | undefined;
  readonly transport?: string | null | undefined;
  readonly dependsOn?: number | string | null | undefined;
}

export interface SapPrUpdateResult {
  readonly pr: SapPullRequest;
}

export interface SapPrCommentParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly body: string;
}

export interface SapPrCommentResult {
  readonly comment: SapPrComment;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrSubmitReviewParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly verdict: SapPrReviewVerdict;
  readonly body?: string | undefined;
  readonly commitOid?: string | undefined;
  readonly comments?: readonly SapPrReviewInlineInput[] | undefined;
}

export interface SapPrSubmitReviewResult {
  readonly review: SapPrReview;
  readonly threads?: readonly SapPrThread[] | undefined;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrReplyThreadParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly threadId: string;
  readonly body: string;
  readonly resolve?: boolean | undefined;
  readonly commitOid?: string | undefined;
}

export interface SapPrReplyThreadResult {
  readonly thread: SapPrThread;
  readonly comment?: SapPrComment | undefined;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrResolveThreadParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly threadId: string;
  readonly resolved: boolean;
}

export interface SapPrResolveThreadResult {
  readonly thread: SapPrThread;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrCloseParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly reason?: string | undefined;
}

export interface SapPrCloseResult {
  readonly pr: SapPullRequest;
}

export interface SapPrMergeParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly expectedHeadCommitOid?: string | undefined;
  readonly transport?: string | undefined;
  readonly force?: boolean | undefined;
}

export interface SapPrMergeResult {
  readonly jobId: string;
  readonly job?: SapBackgroundJob | undefined;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrReconcileParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
}

export interface SapPrReconcileResult {
  readonly jobId?: string | undefined;
  readonly job?: SapBackgroundJob | undefined;
  readonly report?: SapPrReconcileReport | undefined;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrResumeMergeParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly fromStep?: number | undefined;
}

export interface SapPrResumeMergeResult {
  readonly jobId: string;
  readonly job?: SapBackgroundJob | undefined;
  readonly pr?: SapPullRequest | undefined;
}

export interface SapPrAcceptSapStateParams {
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly reason?: string | undefined;
}

export interface SapPrAcceptSapStateResult {
  readonly pr: SapPullRequest;
}

export interface SapPrSyncBaselineParams {
  readonly prId: string;
  readonly profileId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
}

export interface SapPrSyncBaselineResult {
  readonly pr?: SapPullRequest | undefined;
  readonly pullRequest?: SapPullRequest | undefined;
  readonly job?: SapBackgroundJob | undefined;
  readonly ok?: boolean | undefined;
}

export interface SapJobChangedEvent {
  readonly job: SapBackgroundJob;
  readonly workspaceId?: string | undefined;
  readonly prId?: string | undefined;
  readonly prNumber?: number | undefined;
}

export interface SapPrChangedEvent {
  readonly pr?: SapPullRequest | undefined;
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly state?: SapPrStatus | undefined;
  readonly reason?: string | undefined;
}

export interface SapPrMergeProgressEvent {
  readonly jobId: string;
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly state: SapJobStatus;
  readonly progress: SapJobProgress;
}

export interface SapPrReviewSubmittedEvent {
  readonly prId: string;
  readonly prNumber?: number | undefined;
  readonly workspaceId?: string | undefined;
  readonly ownerThreadId?: string | undefined;
  readonly decision?: string | undefined;
  readonly verdict?: string | undefined;
  readonly review?: SapPrReview | undefined;
  readonly inlineComments?: readonly SapPrReviewInlineInput[] | undefined;
  readonly threads?: readonly SapPrThread[] | undefined;
  readonly agentSignal?: Readonly<Record<string, unknown>> | undefined;
}

export type SapThreadBindingSource = "auto" | "manual";

export type SapThreadBindingMode = "bound" | "mixed" | "unbound";

export type SapThreadBindingDiagnostic = "missing" | "ambiguous" | "unverified";

export interface SapThreadBinding {
  readonly threadId: string;
  readonly version: number;
  readonly profileId: string;
  readonly source: SapThreadBindingSource;
  readonly mode: SapThreadBindingMode;
  readonly mixed: boolean;
  readonly diagnostic?: SapThreadBindingDiagnostic | undefined;
}

export interface SapThreadBindingGetParams {
  readonly threadId: string;
}

export interface SapThreadBindingSetParams {
  readonly threadId: string;
  readonly profileId: string;
  readonly expectedVersion?: number | undefined;
}

export interface SapThreadBindingSetResult extends SapThreadBinding {
  readonly undoUntil?: number | undefined;
}

export interface SapThreadBindingAssignOwnerParams {
  readonly threadId: string;
  readonly workId: string;
  readonly ownerThreadId: string;
}

export interface SapThreadBindingAssignOwnerResult {
  readonly workId: string;
  readonly ownerThreadId: string;
}
