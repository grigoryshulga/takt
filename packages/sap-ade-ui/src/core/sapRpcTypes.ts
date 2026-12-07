import type {
  AbapUnitResult,
  AttachableWorktree,
  AvailableProfile,
  BatchPlan,
  BranchCatalog,
  BridgeStatus,
  Checkout,
  ClassOverview,
  Collision,
  CollisionReport,
  DiffApproval,
  DiffFileEntry,
  DiffSnapshotPayload,
  ExportPlan,
  ExportReport,
  ExportStep,
  InspectorViewDocument,
  JsonObject,
  JsonValue,
  Login,
  Plan,
  PlanState,
  RecoveryPlan,
  RecoveryReview,
  SettingsProfile,
  SettingsProject,
  SettingsSystem,
  Snapshot,
  TableField,
  TableViewDocument,
  TargetProfile,
  Tool,
  TransportOptions,
  TransportStatus,
  Workspace,
} from "./models";

export type SapCallerSurface = "panel" | "editor";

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

export type SapAdeRpcErrorCode = "auth_invalid" | "insufficient_scope" | "not_found" | "rpc_error";

export type SapAdeRpcResponse<T> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: SapAdeRpcErrorCode;
      readonly error: string;
      readonly requiredScope?: string | undefined;
      readonly reviewState?: "stale" | "unknown" | undefined;
      readonly uncertain?: boolean | undefined;
    };

export type SapSecretBackend = "keychain" | "safeStorage" | "1password" | "file-0600" | "none";

export interface SapSecretProtection {
  readonly protected: boolean;
  readonly backend: SapSecretBackend;
  readonly detail?: string | undefined;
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
  | "sap.agent.changed"
  | "sap.navigation"
  | "sap.view.opened"
  | "sap.openLocalFile"
  | "sap.status.changed"
  | "sap.notification";

export type SapAdeWsServerFrame =
  | { readonly type: "ready"; readonly canOperate: boolean; readonly timestamp: number }
  | { readonly type: "ping"; readonly timestamp: number }
  | {
      readonly type: "event";
      readonly topic: SapAdePushTopic;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly timestamp: number;
    };

export interface SapNavigationRef {
  readonly panel: "sap" | "repository" | "operations";
  readonly screen?: "approvals" | "refresh" | "close" | "settings" | undefined;
  readonly workspaceId?: string | undefined;
}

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
  readonly state: "submitting" | "confirmed" | "partial_stopped" | "unknown" | "error";
  readonly stepIndex: number;
  readonly totalSteps: number;
  readonly objectName?: string | undefined;
  readonly objectType?: string | undefined;
  readonly stepStates?: readonly SapOperationProgressStepState[] | undefined;
  readonly pct: number;
  readonly task?: string | null | undefined;
  readonly errorMessage?: string | undefined;
}

export type SapServerEvent =
  | SapOperationProgressEvent
  | {
      readonly topic: "sap.operations.changed";
      readonly workspaceId?: string | undefined;
      readonly removed?: boolean | undefined;
    }
  | {
      readonly topic: "sap.binding.changed";
      readonly workspaceId?: string | undefined;
    }
  | {
      readonly topic: "sap.agent.changed";
      readonly workspaceId: string;
    }
  | {
      readonly topic: "sap.navigation";
      readonly panel: "sap" | "repository" | "operations";
      readonly screen?: "approvals" | "refresh" | "close" | "settings" | undefined;
      readonly workspaceId?: string | undefined;
    }
  | {
      readonly topic: "sap.view.opened";
      readonly workspaceId: string;
      readonly viewKind: "diff" | "inspector" | "table";
      readonly viewId: string;
      readonly token?: string | undefined;
      readonly snapshotPath?: string | undefined;
      readonly contentBytes?: number | undefined;
      readonly contentDigest?: string | undefined;
      readonly document: DiffSnapshotPayload | InspectorViewDocument | TableViewDocument | null;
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

export interface SapCreationOptionsResult {
  readonly projects: readonly SettingsProject[];
  readonly profiles: readonly AvailableProfile[];
  readonly branches: BranchCatalog;
}

export interface SapAttachmentOptionsResult {
  readonly profiles: readonly AvailableProfile[];
  readonly suggestions?:
    | readonly { readonly profileId: string; readonly reason: string }[]
    | undefined;
}

export interface SapAttachRequest {
  readonly workspaceId: string;
  readonly profileId: string;
  readonly expectedRoute?: (TargetProfile & { readonly baseUrl?: string | undefined }) | undefined;
}

export interface SapAttachResult {
  readonly workspace: Workspace;
}

export interface SapCreateWorkspaceRequest {
  readonly projectId: string;
  readonly baseBranch: string;
  readonly name?: string | undefined;
}

export interface SapCreateWorkspaceResult {
  readonly workspaceId: string;
  readonly branch: string;
}

export interface SapNavigationTakeResult {
  readonly navigation: SapNavigationRef | null;
}

export interface SapSettingsSnapshot extends Snapshot {
  readonly protection?: SapSecretProtection | undefined;
  readonly adapterExecutable?: string | undefined;
}

export interface SapSettingsCatalogResult {
  readonly systems: readonly SettingsSystem[];
  readonly truncated?: boolean | undefined;
}

export interface SapSettingsTestResult {
  readonly ok: boolean;
  readonly message?: string | undefined;
  readonly verification?: "legacy" | "verified" | "unverified" | undefined;
}

export interface SapSettingsSaveProfileRequest {
  readonly revision: number;
  readonly profile: Readonly<Record<string, unknown>>;
  readonly verify?: boolean | undefined;
}

export interface SapSettingsMutationResult {
  readonly snapshot: SapSettingsSnapshot;
  readonly profile?: SettingsProfile | undefined;
}

export interface SapSettingsDuplicateProfileRequest {
  readonly revision: number;
  readonly id: string;
}

export interface SapSettingsDeleteProfileRequest {
  readonly revision: number;
  readonly id: string;
}

export interface SapSettingsImportRequest {
  readonly revision: number;
  readonly json: string;
}

export interface SapSettingsSetDefaultRequest {
  readonly profileId: string | null;
}

export interface SapSettingsSetAdapterRequest {
  readonly revision: number;
  readonly timeoutSeconds: number;
  readonly executable?: string | undefined;
}

export interface SapTransportTask {
  readonly task: string;
  readonly text: string;
  readonly type?: string | undefined;
}

export interface SapTransportObject {
  readonly type: string;
  readonly name: string;
  readonly task?: string | undefined;
  readonly operation?: string | undefined;
}

export interface SapTransportDetails {
  readonly number: string;
  readonly text: string;
  readonly status: TransportStatus;
  readonly tasks?: readonly SapTransportTask[] | undefined;
  readonly objects?: readonly SapTransportObject[] | undefined;
  readonly incomplete?: boolean | undefined;
}

export interface SapTransportResult {
  readonly transport: SapTransportDetails;
}

export interface SapTransportPackagesRequest {
  readonly workspaceId: string;
  readonly numbers: readonly string[];
}

export interface SapTransportPackagesResult {
  readonly transports: readonly SapTransportDetails[];
}

export interface SapRefreshPackageTransportRequest {
  readonly workspaceId: string;
  readonly packageName: string;
  readonly number?: string | undefined;
}

export interface SapRefreshPackageTransportResult {
  readonly transport: string | null;
  readonly packageName: string;
}

export interface SapPackageNode {
  readonly name: string;
  readonly type: string;
  readonly description?: string | undefined;
  readonly transport?: string | null | undefined;
  readonly children?: readonly SapPackageNode[] | undefined;
  readonly incomplete?: boolean | undefined;
}

export interface SapWorkspacePackagesResult {
  readonly packages: readonly SapPackageNode[];
  readonly incomplete?: boolean | undefined;
  readonly hierarchyIncomplete?: boolean | undefined;
}

export interface SapTransportOptionsRequest {
  readonly workspaceId: string;
  readonly query?: string | undefined;
  readonly status?: TransportStatus | undefined;
}

export interface SapTransportOptionsResult extends TransportOptions {
  readonly truncated?: boolean | undefined;
}

export interface SapBindTransportRequest {
  readonly workspaceId: string;
  readonly number: string;
}

export interface SapBindTransportResult {
  readonly workspace: Workspace;
}

export interface SapPrepareTransportExportRequest {
  readonly workspaceId: string;
  readonly number: string;
}

export interface SapExportTransportStepRequest {
  readonly workspaceId: string;
  readonly planId: string;
  readonly index: number;
}

export interface SapExportTransportStepResult {
  readonly step: ExportStep;
  readonly done: number;
  readonly total: number;
  readonly report?: ExportReport | undefined;
}

export interface SapCreateTransportRequest {
  readonly workspaceId: string;
  readonly text: string;
  readonly packageName: string;
}

export interface SapCreateTransportResult {
  readonly workspace: Workspace;
  readonly number?: string | undefined;
}

export interface SapWorkspaceMutationResult {
  readonly workspace: Workspace;
}

export interface SapCheckoutClassRequest {
  readonly workspaceId: string;
  readonly type?: string | undefined;
  readonly name: string;
  readonly transport?: string | undefined;
}

export interface SapLocalListRequest {
  readonly workspaceId: string;
  readonly group?: "new" | "uploaded" | "other" | "all" | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

export interface SapLocalChange {
  readonly path: string;
  readonly group: "new" | "uploaded" | "other";
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly baseTransport?: string | null | undefined;
  readonly baseSha?: string | undefined;
  readonly status?: string | undefined;
}

export interface SapLocalListResult {
  readonly changes: readonly SapLocalChange[];
  readonly total: number;
  readonly offset?: number | undefined;
  readonly newCount?: number | undefined;
  readonly uploadedCount?: number | undefined;
  readonly otherCount?: number | undefined;
  readonly missing?: readonly string[] | undefined;
}

export interface SapLocalMergeRequest {
  readonly workspaceId: string;
  readonly path: string;
  readonly base?: string | undefined;
  readonly local?: string | undefined;
  readonly remote?: string | undefined;
}

export interface SapLocalMergeResult {
  readonly merged: string;
  readonly conflicts: number;
  readonly unchanged?: boolean | undefined;
}

export interface SapRollbackPreviewRequest {
  readonly workspaceId: string;
  readonly selection: "all" | readonly string[];
}

export interface SapRollbackPreviewResult {
  readonly token: string;
  readonly files: readonly { readonly path: string; readonly sha: string }[];
  readonly total: number;
}

export interface SapRollbackApplyRequest {
  readonly workspaceId: string;
  readonly token: string;
}

export interface SapRollbackApplyResult {
  readonly restored: number;
  readonly failed?: readonly string[] | undefined;
}

export interface SapLocalFormatRequest {
  readonly workspaceId: string;
  readonly path: string;
  readonly write?: boolean | undefined;
  readonly indentSize?: number | undefined;
  readonly keywordCase?: "preserve" | "upper" | "lower" | undefined;
}

export interface SapLocalFormatResult {
  readonly diff: string;
  readonly formatted: string;
  readonly changed: boolean;
}

export interface SapLocalDiffRequest {
  readonly workspaceId: string;
  readonly path: string;
}

export interface SapLocalDiffResult {
  readonly path: string;
  readonly diff: string;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
}

export interface SapLocalUncommittedResult {
  readonly paths: readonly string[];
  readonly count: number;
}

export interface SapObjectChange {
  readonly type: string;
  readonly name: string;
  readonly status: "added" | "modified" | "deleted" | "unchanged" | string;
  readonly path?: string | undefined;
}

export interface SapObjectChangesResult {
  readonly changes: readonly SapObjectChange[];
}

export interface SapObjectDiffRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
}

export interface SapPublishPrepareRequest {
  readonly workspaceId: string;
  readonly path?: string | undefined;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly transport?: string | undefined;
}

export interface SapPublishPreview {
  readonly token: string;
  readonly reviewDigest: string;
  readonly rawText?: string | undefined;
  readonly approval?: DiffApproval | null | undefined;
  readonly files?: readonly DiffFileEntry[] | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly message?: string | undefined;
}

export interface SapPublishTokenRequest {
  readonly workspaceId: string;
  readonly token: string;
}

export interface SapPublishSubmitRequest {
  readonly workspaceId: string;
  readonly token: string;
  readonly reviewDigest: string;
  readonly renderedDigest?: string | undefined;
  readonly confirmed: true;
}

export interface SapPublishResult {
  readonly state: PlanState | "confirmed" | "stale" | "unknown";
  readonly message?: string | undefined;
  readonly transport?: string | undefined;
  readonly task?: string | undefined;
}

export interface SapAgentRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly transport?: string | undefined;
}

export interface SapAgentSubmitRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly reviewDigest: string;
  readonly renderedDigest?: string | undefined;
  readonly confirmed: true;
}

export interface SapOperationsCatalogResult {
  readonly tools: readonly Tool[];
}

export interface SapOperationsReadRequest {
  readonly workspaceId: string;
  readonly tool: string;
  readonly args?: JsonObject | undefined;
}

export interface SapOperationsListResult {
  readonly plans: readonly Plan[];
}

export interface SapOperationsPreviewRequest {
  readonly workspaceId: string;
  readonly id: string;
}

export interface SapOperationsPreviewResult {
  readonly plan: Plan;
  readonly rawText?: string | undefined;
  readonly token?: string | undefined;
  readonly reviewDigest?: string | undefined;
}

export interface SapOperationsPrepareRequest {
  readonly workspaceId: string;
  readonly tool: string;
  readonly args?: JsonObject | undefined;
}

export interface SapOperationsPrepareResult {
  readonly plan: Plan;
}

export interface SapBatchStepRequest {
  readonly tool: string;
  readonly args: JsonObject;
  readonly transport?: string | undefined;
}

export interface SapOperationsPrepareBatchRequest {
  readonly workspaceId: string;
  readonly steps: readonly SapBatchStepRequest[];
}

export interface SapOperationsConfirmRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly token?: string | undefined;
  readonly reviewDigest?: string | undefined;
  readonly confirmed: true;
}

export interface SapOperationsConfirmResult {
  readonly plan: Plan;
  readonly state: PlanState;
}

export interface SapOperationsDismissRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly confirmed?: boolean | undefined;
}

export interface SapOperationsRecoveryListResult {
  readonly plans: readonly RecoveryPlan[];
}

export interface SapOperationsRecoveryInspectRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly argsFile?: string | undefined;
}

export interface SapOperationsRecoveryDismissRequest {
  readonly workspaceId: string;
  readonly id: string;
  readonly reconciled: true;
}

export interface SapBridgeStatusResult extends BridgeStatus {
  readonly adapterExecutable?: string | undefined;
}

export interface SapBridgePrepareInstallRequest {
  readonly workspaceId: string;
  readonly transport?: string | undefined;
  readonly modules?: readonly string[] | undefined;
}

export interface SapDiffSnapshot {
  readonly state?: "confirmed" | "stale" | "unknown" | string;
  readonly token: string;
  readonly reviewDigest: string;
  readonly rawText: string;
  readonly approval?: DiffApproval | null | undefined;
  readonly files?: readonly DiffFileEntry[] | undefined;
  readonly warnings?: readonly string[] | undefined;
  readonly target?: { readonly type: string; readonly name: string } | null | undefined;
  readonly stale?: boolean | undefined;
  readonly message?: string | undefined;
  readonly path?: string | undefined;
  readonly sourceFingerprint?: string | undefined;
}

export interface SapOpenLocalRequest {
  readonly workspaceId: string;
  readonly relativePath?: string | undefined;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly line?: number | undefined;
}

export interface SapOpenLocalResult {
  readonly opened: boolean;
  readonly path?: string | undefined;
}

export interface SapCompareRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly transport?: string | undefined;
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

export interface SapDiffReadSnapshotRequest {
  readonly workspaceId: string;
  readonly token: string;
}

export interface SapDiffReadSnapshotResult {
  readonly rawText: string;
}

export interface SapRepositoryChildrenRequest {
  readonly workspaceId: string;
  readonly type?: string | undefined;
  readonly name?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

export interface SapRepositoryNode {
  readonly type: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName?: string | undefined;
  readonly isLeaf?: boolean | undefined;
}

export interface SapRepositoryChildrenResult {
  readonly nodes: readonly SapRepositoryNode[];
  readonly limitReached?: boolean | undefined;
  readonly truncated?: boolean | undefined;
}

export interface SapRepositorySearchRequest {
  readonly workspaceId: string;
  readonly query: string;
  readonly type?: string | undefined;
  readonly typeGroup?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

export interface SapRepositoryObject {
  readonly type: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName?: string | undefined;
}

export interface SapRepositorySearchResult {
  readonly objects: readonly SapRepositoryObject[];
  readonly truncated?: boolean | undefined;
}

export interface SapRepositorySourceRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly part?: string | undefined;
}

export interface SapRepositorySourceResult {
  readonly source: string;
  readonly type: string;
  readonly name: string;
  readonly part?: string | undefined;
}

export interface SapRepositoryOpenSourceRequest extends SapRepositorySourceRequest {
  readonly line?: number | undefined;
}

export interface SapRepositoryCheckoutRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly transport?: string | undefined;
}

export interface SapSourceSearchRequest {
  readonly workspaceId: string;
  readonly query: string;
  readonly packages: readonly string[];
  readonly regex?: boolean | undefined;
  readonly maxResults?: number | undefined;
}

export interface SapSourceSearchResult {
  readonly matches: readonly {
    readonly objectType: string;
    readonly objectName: string;
    readonly line?: number | undefined;
    readonly lineNumber?: number | undefined;
    readonly text?: string | undefined;
  }[];
  readonly skipped?: readonly string[] | undefined;
  readonly truncated?: boolean | undefined;
}

export interface SapObjectDetailsRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly language?: string | undefined;
}

export interface SapMessageEntry {
  readonly number: string;
  readonly text: string;
}

export interface SapObjectDetails {
  readonly type: string;
  readonly name: string;
  readonly mode:
    | "table"
    | "structure"
    | "domain"
    | "dataElement"
    | "tableType"
    | "view"
    | "lockObject"
    | "searchHelp"
    | "messageClass"
    | string;
  readonly fields?: readonly TableField[] | undefined;
  readonly messages?: readonly SapMessageEntry[] | undefined;
  readonly rows?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly description?: string | undefined;
  readonly raw?: JsonValue | undefined;
}

export interface SapHistoryListRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
}

export interface SapHistoryVersion {
  readonly at: string;
  readonly trkorr?: string | undefined;
  readonly author?: string | undefined;
  readonly parts?: readonly string[] | undefined;
  readonly wholeObject?: boolean | undefined;
}

export interface SapHistoryListResult {
  readonly versions: readonly SapHistoryVersion[];
}

export interface SapHistoryExportRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly at: string;
}

export interface SapHistoryCompareRequest extends SapHistoryExportRequest {
  readonly against?: string | undefined;
}

export interface SapUnitRunRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly runMode?: "A" | "S" | "D" | "C" | undefined;
}

export interface AbapUnitAssertion {
  readonly kind?: string | undefined;
  readonly message?: string | undefined;
  readonly expected?: unknown;
  readonly actual?: unknown;
}

export interface AbapUnitTest {
  readonly name: string;
  readonly status?: string | undefined;
  readonly message?: string | undefined;
  readonly assertions?: readonly AbapUnitAssertion[] | undefined;
}

export interface SapTableDataRequest {
  readonly workspaceId: string;
  readonly table: string;
  readonly where?: string | undefined;
  readonly maxRows?: number | undefined;
}

export interface SapWhereUsedRequest {
  readonly workspaceId: string;
  readonly type: string;
  readonly name: string;
  readonly contextLines?: number | undefined;
  readonly maxResults?: number | undefined;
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
  readonly type: string;
  readonly name: string;
}

export interface SapEditorBufferRequest {
  readonly workspaceId: string;
  readonly functionName: string;
}

export interface SapEditorBufferResult {
  readonly exists: boolean;
  readonly source?: string | undefined;
  readonly savedAt?: string | undefined;
  readonly etag?: string | undefined;
  readonly status?: string | undefined;
}

export interface SapViewOpenTableRequest {
  readonly workspaceId: string;
  readonly table: string;
  readonly mode?: "data" | "struct" | undefined;
  readonly maxRows?: number | undefined;
}

export interface SapViewOpenInspectorRequest {
  readonly workspaceId: string;
  readonly document?: InspectorViewDocument | undefined;
}

export interface SapViewQueryTableRequest {
  readonly workspaceId: string;
  readonly table: string;
  readonly where: string;
  readonly fields?: readonly string[] | undefined;
  readonly maxRows?: number | undefined;
}

export type SapViewClassOverviewRequest = SapClassOverviewRequest;
export type SapViewWhereUsedRequest = SapWhereUsedRequest;
export type SapViewUnitRunRequest = SapUnitRunRequest;

export interface SapViewFmDiagnosticsRequest {
  readonly workspaceId: string;
  readonly functionName: string;
}

export interface SapViewPrepareRevertRequest {
  readonly workspaceId: string;
  readonly functionName: string;
  readonly etag: string;
}

export interface SapViewPrepareDeleteBufferRequest {
  readonly workspaceId: string;
  readonly functionName: string;
  readonly etag: string;
}

export interface SapViewOpenSourceRequest extends SapRepositorySourceRequest {
  readonly line?: number | undefined;
}

export interface SapViewOpenedResult {
  readonly opened: boolean;
  readonly document?: InspectorViewDocument | TableViewDocument | undefined;
}

export interface SapTaskClosePrepareRequest {
  readonly workspaceId: string;
  readonly jiraKey?: string | undefined;
  readonly allowDrafts?: boolean | undefined;
}

export interface SapTaskCloseOutcome {
  readonly objectType: string;
  readonly objectName: string;
  readonly state: "active" | "draft" | "draft-reset" | "failed" | "skipped" | string;
  readonly message?: string | undefined;
}

export interface SapTaskClosePreview {
  readonly token: string;
  readonly outcomes: readonly SapTaskCloseOutcome[];
  readonly blockers: readonly string[];
  readonly dirtyPaths: readonly string[];
  readonly allowDrafts: boolean;
  readonly suggestedJiraKey?: string | undefined;
}

export interface SapTaskCloseConfirmRequest {
  readonly workspaceId: string;
  readonly token: string;
  readonly jiraKey?: string | undefined;
  readonly allowDrafts?: boolean | undefined;
}

export interface SapTaskCloseReceipt {
  readonly id: string;
  readonly workspaceId: string;
  readonly createdAt: string;
  readonly jiraKey?: string | undefined;
  readonly markdown?: string | undefined;
  readonly outcomes: readonly SapTaskCloseOutcome[];
}

export interface SapTaskCloseConfirmResult {
  readonly receipt: SapTaskCloseReceipt;
  readonly markdown: string;
}

export interface SapTaskCloseListRequest {
  readonly workspaceId?: string | undefined;
  readonly offset?: number | undefined;
  readonly limit?: number | undefined;
}

export interface SapTaskCloseListResult {
  readonly receipts: readonly SapTaskCloseReceipt[];
  readonly total: number;
}

export interface SapTaskCloseGetRequest {
  readonly workspaceId: string;
  readonly id: string;
}

export interface SapTaskCloseGetResult {
  readonly receipt: SapTaskCloseReceipt;
  readonly markdown?: string | undefined;
}

export interface SapRpcMethodMap {
  readonly "sap.context": { readonly input: SapContextRequest; readonly output: SapContextResult };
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
    readonly input: { readonly workspaceId: string };
    readonly output: { readonly detached: boolean };
  };
  readonly "sap.create": {
    readonly input: SapCreateWorkspaceRequest;
    readonly output: SapCreateWorkspaceResult;
  };
  readonly "sap.navigation.take": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: SapNavigationTakeResult;
  };

  readonly "sap.settings": {
    readonly input: Readonly<Record<string, never>>;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsSetAgentMcp": {
    readonly input: { readonly enabled: boolean };
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsCatalog": {
    readonly input: { readonly refresh?: boolean | undefined; readonly query?: string | undefined };
    readonly output: SapSettingsCatalogResult;
  };
  readonly "sap.settingsBranches": {
    readonly input: { readonly projectId: string };
    readonly output: BranchCatalog;
  };
  readonly "sap.settingsTest": {
    readonly input: {
      readonly profile?: Readonly<Record<string, unknown>> | undefined;
      readonly login?: Login | undefined;
      readonly credentialMode?: "files" | "stored" | undefined;
      readonly files?: { readonly userFile: string; readonly passwordFile: string } | undefined;
    };
    readonly output: SapSettingsTestResult;
  };
  readonly "sap.settingsSaveProfile": {
    readonly input: SapSettingsSaveProfileRequest;
    readonly output: SapSettingsMutationResult;
  };
  readonly "sap.settingsDuplicateProfile": {
    readonly input: SapSettingsDuplicateProfileRequest;
    readonly output: SapSettingsMutationResult;
  };
  readonly "sap.settingsDeleteProfile": {
    readonly input: SapSettingsDeleteProfileRequest;
    readonly output: SapSettingsMutationResult;
  };
  readonly "sap.settingsImport": {
    readonly input: SapSettingsImportRequest;
    readonly output: SapSettingsMutationResult;
  };
  readonly "sap.settingsSetDefault": {
    readonly input: SapSettingsSetDefaultRequest;
    readonly output: SapSettingsSnapshot;
  };
  readonly "sap.settingsSetAdapter": {
    readonly input: SapSettingsSetAdapterRequest;
    readonly output: SapSettingsSnapshot;
  };

  readonly "sap.transport": {
    readonly input: { readonly workspaceId: string; readonly number: string };
    readonly output: SapTransportResult;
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
    readonly input: { readonly workspaceId: string; readonly withPackages?: boolean | undefined };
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
    readonly output: SapExportTransportStepResult;
  };
  readonly "sap.createTransport": {
    readonly input: SapCreateTransportRequest;
    readonly output: SapCreateTransportResult;
  };
  readonly "sap.resetTransportCreation": {
    readonly input: { readonly workspaceId: string };
    readonly output: SapWorkspaceMutationResult;
  };
  readonly "sap.unbindTransport": {
    readonly input: { readonly workspaceId: string; readonly number: string };
    readonly output: SapWorkspaceMutationResult;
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
  readonly "sap.local.diff": {
    readonly input: SapLocalDiffRequest;
    readonly output: SapLocalDiffResult;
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
    readonly output: SapDiffSnapshot;
  };

  readonly "sap.publish.prepare": {
    readonly input: SapPublishPrepareRequest;
    readonly output: SapPublishPreview;
  };
  readonly "sap.publish.submit": {
    readonly input: SapPublishSubmitRequest;
    readonly output: SapPublishResult;
  };
  readonly "sap.publish.reconcile": {
    readonly input: SapPublishTokenRequest;
    readonly output: SapPublishResult;
  };
  readonly "sap.publish.diff": {
    readonly input: SapPublishTokenRequest;
    readonly output: SapDiffSnapshot;
  };
  readonly "sap.source.prepare": {
    readonly input: SapPublishPrepareRequest;
    readonly output: SapPublishPreview;
  };
  readonly "sap.source.submit": {
    readonly input: SapPublishSubmitRequest;
    readonly output: SapPublishResult;
  };
  readonly "sap.source.reconcile": {
    readonly input: SapPublishTokenRequest;
    readonly output: SapPublishResult;
  };
  readonly "sap.source.diff": {
    readonly input: SapPublishTokenRequest;
    readonly output: SapDiffSnapshot;
  };

  readonly "sap.agent.dismiss": {
    readonly input: SapAgentRequest;
    readonly output: SapWorkspaceMutationResult;
  };
  readonly "sap.agent.prepareReview": {
    readonly input: SapAgentRequest;
    readonly output: SapPublishPreview;
  };
  readonly "sap.agent.reviewDiff": {
    readonly input: SapAgentRequest;
    readonly output: SapDiffSnapshot;
  };
  readonly "sap.agent.submitReview": {
    readonly input: SapAgentSubmitRequest;
    readonly output: SapPublishResult;
  };
  readonly "sap.agent.reconcileReview": {
    readonly input: SapAgentRequest;
    readonly output: SapPublishResult;
  };

  readonly "sap.operations.catalog": {
    readonly input: {
      readonly workspaceId?: string | undefined;
      readonly query?: string | undefined;
    };
    readonly output: SapOperationsCatalogResult;
  };
  readonly "sap.operations.read": {
    readonly input: SapOperationsReadRequest;
    readonly output: JsonValue;
  };
  readonly "sap.operations.list": {
    readonly input: { readonly workspaceId: string };
    readonly output: SapOperationsListResult;
  };
  readonly "sap.operations.preview": {
    readonly input: SapOperationsPreviewRequest;
    readonly output: SapOperationsPreviewResult;
  };
  readonly "sap.operations.diff": {
    readonly input: SapOperationsPreviewRequest;
    readonly output: SapOperationsPreviewResult;
  };
  readonly "sap.operations.prepare": {
    readonly input: SapOperationsPrepareRequest;
    readonly output: SapOperationsPrepareResult;
  };
  readonly "sap.operations.prepareBatch": {
    readonly input: SapOperationsPrepareBatchRequest;
    readonly output: SapOperationsPrepareResult;
  };
  readonly "sap.operations.prepareRemaining": {
    readonly input: SapOperationsPreviewRequest;
    readonly output: SapOperationsPrepareResult & { readonly plan: BatchPlan };
  };
  readonly "sap.operations.confirm": {
    readonly input: SapOperationsConfirmRequest;
    readonly output: SapOperationsConfirmResult;
  };
  readonly "sap.operations.dismiss": {
    readonly input: SapOperationsDismissRequest;
    readonly output: SapOperationsConfirmResult;
  };
  readonly "sap.operations.recovery.list": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: SapOperationsRecoveryListResult;
  };
  readonly "sap.operations.recovery.inspect": {
    readonly input: SapOperationsRecoveryInspectRequest;
    readonly output: RecoveryReview;
  };
  readonly "sap.operations.recovery.dismiss": {
    readonly input: SapOperationsRecoveryDismissRequest;
    readonly output: { readonly plan: RecoveryPlan };
  };
  readonly "sap.operations.recovery.discard": {
    readonly input: { readonly workspaceId: string; readonly id: string };
    readonly output: { readonly discarded: boolean };
  };

  readonly "sap.bridge.status": {
    readonly input: { readonly workspaceId?: string | undefined };
    readonly output: SapBridgeStatusResult;
  };
  readonly "sap.bridge.prepareInstall": {
    readonly input: SapBridgePrepareInstallRequest;
    readonly output: SapOperationsPrepareResult;
  };

  readonly "sap.openLocal": {
    readonly input: SapOpenLocalRequest;
    readonly output: SapOpenLocalResult;
  };
  readonly "sap.compare": {
    readonly input: SapCompareRequest;
    readonly output: SapDiffSnapshot;
  };
  readonly "sap.openDiff": {
    readonly input: SapCompareRequest;
    readonly output: SapDiffSnapshot;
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
    readonly output: SapDiffRenderedResult;
  };
  readonly "sap.diff.reject": {
    readonly input: SapDiffDecisionRequest;
    readonly output: SapDiffRenderedResult;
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
    readonly output: SapOpenLocalResult;
  };
  readonly "sap.history.compare": {
    readonly input: SapHistoryCompareRequest;
    readonly output: SapDiffSnapshot;
  };

  readonly "sap.unit.run": {
    readonly input: SapUnitRunRequest;
    readonly output: AbapUnitResult;
  };
  readonly "sap.table.data": {
    readonly input: SapTableDataRequest;
    readonly output: TableViewDocument;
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
    readonly output: SapViewOpenedResult;
  };
  readonly "sap.view.openInspector": {
    readonly input: SapViewOpenInspectorRequest;
    readonly output: SapViewOpenedResult;
  };
  readonly "sap.view.queryTable": {
    readonly input: SapViewQueryTableRequest;
    readonly output: TableViewDocument;
  };
  readonly "sap.view.classOverview": {
    readonly input: SapViewClassOverviewRequest;
    readonly output: SapViewOpenedResult;
  };
  readonly "sap.view.whereUsed": {
    readonly input: SapViewWhereUsedRequest;
    readonly output: SapViewOpenedResult;
  };
  readonly "sap.view.unitRun": {
    readonly input: SapViewUnitRunRequest;
    readonly output: SapViewOpenedResult;
  };
  readonly "sap.view.fmDiagnostics": {
    readonly input: SapViewFmDiagnosticsRequest;
    readonly output: SapViewOpenedResult;
  };
  readonly "sap.view.prepareRevert": {
    readonly input: SapViewPrepareRevertRequest;
    readonly output: SapPublishPreview;
  };
  readonly "sap.view.prepareDeleteEditorBuffer": {
    readonly input: SapViewPrepareDeleteBufferRequest;
    readonly output: SapPublishPreview;
  };
  readonly "sap.view.openSource": {
    readonly input: SapViewOpenSourceRequest;
    readonly output: SapOpenLocalResult;
  };

  readonly "sap.taskClose.prepare": {
    readonly input: SapTaskClosePrepareRequest;
    readonly output: SapTaskClosePreview;
  };
  readonly "sap.taskClose.confirm": {
    readonly input: SapTaskCloseConfirmRequest;
    readonly output: SapTaskCloseConfirmResult;
  };
  readonly "sap.taskClose.list": {
    readonly input: SapTaskCloseListRequest;
    readonly output: SapTaskCloseListResult;
  };
  readonly "sap.taskClose.get": {
    readonly input: SapTaskCloseGetRequest;
    readonly output: SapTaskCloseGetResult;
  };
}

export const SAP_RPC_METHODS = [
  "sap.context",
  "sap.creationOptions",
  "sap.attachmentOptions",
  "sap.attach",
  "sap.settingsDetach",
  "sap.create",
  "sap.navigation.take",
  "sap.settings",
  "sap.settingsSetAgentMcp",
  "sap.settingsCatalog",
  "sap.settingsBranches",
  "sap.settingsTest",
  "sap.settingsSaveProfile",
  "sap.settingsDuplicateProfile",
  "sap.settingsDeleteProfile",
  "sap.settingsImport",
  "sap.settingsSetDefault",
  "sap.settingsSetAdapter",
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
  "sap.taskClose.prepare",
  "sap.taskClose.confirm",
  "sap.taskClose.list",
  "sap.taskClose.get",
] as const satisfies readonly (keyof SapRpcMethodMap)[];

export type SapRpcMethod = (typeof SAP_RPC_METHODS)[number];
