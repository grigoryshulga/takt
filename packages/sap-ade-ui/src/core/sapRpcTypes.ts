import type { AbapOutlineNode } from "../navigation/abapOutlineTypes";
import type * as P from "@sap-ade/core/ports";
import type {
  AbapUnitTest,
  AttachableWorktree,
  AvailableProfile,
  BranchCatalog,
  BridgeStatus,
  Checkout,
  ClassOverview,
  Collision,
  CollisionReport,
  CredentialMode,
  DiffFileEntry,
  DiffSnapshotPayload,
  ExportPlan,
  ExportStep,
  FmDiagnostics,
  GitChoice,
  InspectorViewDocument,
  JsonObject,
  JsonValue,
  Login,
  Plan,
  RecoveryPlan,
  RecoveryReview,
  SapEnvCapabilities,
  SapEnvironment,
  SapLandscapeErrorCode,
  SettingsProject,
  SettingsSystem,
  Snapshot,
  SourceMatch,
  TableSnapshot,
  TableViewDocument,
  TargetProfile,
  TransportOptions,
  TransportStatus,
  Workspace,
} from "./models";
import type { SapUiModelContext } from "./sapAgentBridge";

type OptKeys<T> = {
  [K in keyof T]-?: Record<string, never> extends Pick<T, K> ? K : never;
}[keyof T];
type R<T> = T extends string | number | boolean | symbol | bigint | null | undefined
  ? T
  : T extends readonly (infer U)[]
    ? readonly R<U>[]
    : T extends (...args: never[]) => unknown
      ? T
      : T extends object
        ? { readonly [K in Exclude<keyof T, OptKeys<T>>]: R<T[K]> } & {
            readonly [K in OptKeys<T>]?: R<T[K]> | undefined;
          }
        : T;
type Rpc<I, O> = { readonly input: I; readonly output: O };
type RP<I, O> = Rpc<R<I>, R<O>>;
type WithPr<T, K extends PropertyKey = never> = Omit<R<T>, "pr" | K> & {
  readonly pr?: SapPullRequest | undefined;
};
type WithReqPr<T, K extends PropertyKey = never> = Omit<R<T>, "pr" | K> & {
  readonly pr: SapPullRequest;
};
type ObjRef = {
  readonly type: string;
  readonly name: string;
  readonly comparable?: boolean | undefined;
};
type Ws = { readonly workspaceId: string };
type WsObj<T = unknown> = Ws & { readonly object: ObjRef } & T;
type EnvOpt = {
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
};
type DdicScalar = {
  readonly dataType?: string | undefined;
  readonly length?: number | undefined;
  readonly decimals?: number | undefined;
};

export type {
  BugReportCheckGlabStatus,
  BugReportComponent,
  BugReportErrorCode,
  BugReportSeverity,
  BugReportStatus,
  BugReportingMode,
  CoreFailureEffect,
  CoreFailureRetryPolicy,
  SapAtcGateAction,
  SapAtcGateMode,
  SapAtcGateThreshold,
  SapAtcPriority,
  SapAtcScopeKind,
  SapCompareEnvsCanonicalObjectType,
  SapCompareEnvsObjectType,
  SapDescriptionComponentKind,
  SapHoverDecodeKind,
  SapHoverMessageType,
  SapInheritedWritingStyleMode,
  SapJobKind,
  SapJobPhase,
  SapJobStatus,
  SapLockOwnership,
  SapNavigationResolveSource,
  SapPrBaseEnv,
  SapPrCheckName,
  SapPrReviewThread,
  SapPrReviewVerdict,
  SapPrState,
  SapPrStatus,
  SapPrStepState,
  SapPrWritingStyleMode,
  SapSyncMergeStrategy,
  SapUnitTestStatus,
  SapVerificationStatus,
} from "@sap-ade/core/ports";

export type BugReportDraft = R<P.BugReportDraft>;
export type BugReportingConfig = R<P.BugReportingConfig>;
export type BugReportMetadata = R<P.BugReportMetadata>;
export type BugReportRecord = R<P.BugReportRecord>;
export type SapBugReportCheckGlabParams = R<P.SapBugReportCheckGlabParams>;
export type SapBugReportCheckGlabResult = Omit<R<P.SapBugReportCheckGlabResult>, "message"> & {
  readonly message?: string | undefined;
};
export type SapBugReportConfirmParams = R<P.SapBugReportConfirmParams>;
export type SapBugReportConfirmResult = R<P.SapBugReportConfirmResult> & {
  readonly reason?: string | undefined;
};
export type SapBugReportEvent = R<P.SapBugReportEvent>;
export type SapBugReportInput = R<P.SapBugReportInput>;
export type SapBugReportListResult = Omit<R<P.SapBugReportListResult>, "transportConfigured"> & {
  readonly transportConfigured?: boolean | undefined;
};
export type SapBugReportRejectParams = R<P.SapBugReportRejectParams>;
export type SapBugReportRejectResult = Omit<R<P.SapBugReportRejectResult>, "agentSignal"> & {
  readonly agentSignal?: string | undefined;
  readonly issueId?: number | undefined;
  readonly issueIid?: number | undefined;
  readonly issueUrl?: string | undefined;
  readonly deduplicated?: boolean | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: P.BugReportErrorCode | undefined;
  readonly hint?: string | undefined;
};
export type SapBugReportResult = R<P.SapBugReportResult>;
export type CoreFailure = Omit<R<P.CoreFailure>, "details"> & {
  readonly details?: JsonObject | undefined;
};
export type SapUnitSummary = R<P.SapUnitSummary>;
export type SapUnitTestMethod = R<P.SapUnitTestMethod>;
export type SapUnitTestClass = R<P.SapUnitTestClass>;
export type SapAtcVariant = R<P.SapAtcVariant>;
export type SapAtcVariantsResult = R<P.SapAtcVariantsResult>;
export type SapAtcScope = R<P.SapAtcScope>;
export type SapAtcSummary = R<P.SapAtcSummary>;
export type SapAtcFinding = R<P.SapAtcFinding> & {
  readonly checkId?: string | undefined;
  readonly snippet?: string | undefined;
};
export type SapAtcCheckRequest = R<P.SapAtcCheckParams>;
export type SapAtcCheckResult = Omit<R<P.SapAtcCheckResult>, "findings"> & {
  readonly findings: readonly SapAtcFinding[];
};
export type SapPostAtcStatus = P.SapPrPostAtcStatus;
export type SapPostAtcResult = Omit<
  R<P.SapPrPostAtcResult>,
  "trigger" | "findings" | "variant" | "scope"
> & {
  readonly trigger?: P.SapPrPostAtcTrigger | undefined;
  readonly variant?: string | undefined;
  readonly scope: SapAtcScope;
  readonly findings: readonly SapAtcFinding[];
};
export type SapPostAtcBlocker = Omit<R<P.SapPrPostAtcBlocker>, "prNumber"> & {
  readonly prNumber: number;
};
export type SapTransportStmsState = P.TransportStmsState;
export type SapTransportStmsStage = Omit<R<P.TransportStmsStage>, "env"> & {
  readonly env: SapEnvironment | string;
};
export type SapTransportsSearchResult = Omit<R<P.TransportSearchResult>, "items"> & {
  readonly items: readonly (R<P.TransportSearchItem> & {
    readonly route?: readonly SapTransportStmsStage[] | undefined;
  })[];
};
export type SapTransportsInspectObject = R<P.TransportInspectObject>;
export type SapTransportsInspectTask = R<P.TransportInspectTask>;
export type SapTransportsInspectResult = Omit<
  R<P.TransportInspectResult>,
  "importHistory" | "route"
> & {
  readonly importHistory?:
    | SapTransportImportHistoryResult
    | R<P.TransportInspectResult["importHistory"]>
    | undefined;
  readonly route: readonly SapTransportStmsStage[];
  readonly postAtc?: SapPostAtcResult | undefined;
};
export type SapNavigationOutlineRequest = R<P.SapNavigationOutlineParams>;
export type SapNavigationOutlineResponse = Omit<
  R<P.SapNavigationOutlineResult>,
  "nodes" | "objectType" | "objectName" | "parseMs"
> & {
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly parseMs?: number | undefined;
  readonly nodes: readonly AbapOutlineNode[];
};
export type SapNavigationResolveResult = R<P.SapNavigationResolveResult>;
export type SapLocksStatusResult = R<P.SapLocksStatusResult>;
export type SapCompareEnvsResult = R<P.SapCompareEnvsResult>;
export type SapHoverDecodeParams = R<P.SapHoverDecodeParams>;
export type SapHoverDecodeResult = R<P.SapHoverDecodeResult>;
export type SapDescriptionComponent = R<P.SapDescriptionComponent>;
export type SapDescriptionParameter = R<P.SapDescriptionParameter>;
export type SapDescriptionsReadResult = R<P.SapDescriptionsReadResult>;
export type SapDescriptionComponentEdit = R<P.SapDescriptionComponentEdit>;
export type SapDescriptionParameterEdit = R<P.SapDescriptionParameterEdit>;
export type SapDescriptionChange = R<P.SapDescriptionChange>;
export type SapDescriptionsPrepareParams = R<P.SapDescriptionsPrepareParams>;
export type SapDescriptionsPrepareResult = R<P.SapDescriptionsPrepareResult>;
export type SapDescriptionsSaveParams = R<P.SapDescriptionsSaveParams>;
export type SapDescriptionsSaveResult = R<P.SapDescriptionsSaveResult>;
export type SapPackageInfoResult = R<P.SapPackageInfoResult>;
export type SapPackageChangePreview = R<P.SapPackageChangePreview>;
export type SapPackageChangeResult = R<P.SapPackageChangeResult>;
export type SapSyncSnapshot = R<P.SapSyncSnapshot>;
export type SapSyncImportResult = R<P.SapSyncImportResult>;
export type SapPrWritingStyleConfig = R<P.SapPrWritingStyleConfig>;
export type SapEffectivePrWritingStyle = R<P.SapEffectivePrWritingStyle>;
export type SapPrActor = R<P.SapPrActor>;
type PrCheckState = P.SapPrCheckState | "failed";
export type SapPrCheck = Omit<R<P.SapPrCheck>, "status" | "state"> & {
  readonly status?: PrCheckState | undefined;
  readonly state?: PrCheckState | undefined;
};
export type SapPrCommit = Omit<R<P.SapPrCommit>, "contentHash"> & {
  readonly contentHash?: string | undefined;
};
export type SapPrReviewInlineInput = R<P.SapPrReviewInlineInput>;
export type SapPrComment = R<P.SapPrComment> & {
  readonly replyToCommentId?: string | null | undefined;
  readonly answerState?: "answered" | "unanswered" | undefined;
};
export type SapPrThread = Omit<R<P.SapPrThread>, "comments"> & {
  readonly comments: readonly SapPrComment[];
};
export type SapPrStackInfo = R<P.SapPrStackInfo>;
export type SapPrMergeJob = R<P.SapPrMergeJob>;
export type SapPrReconcileReport = Omit<
  R<P.SapPrReconcileReport>,
  "recordedSteps" | "remainingSteps" | "unknownSteps"
> & {
  readonly recordedSteps?: number | readonly unknown[] | undefined;
  readonly remainingSteps?: number | readonly unknown[] | undefined;
  readonly unknownSteps?: number | readonly unknown[] | undefined;
};
export interface SapPrRecoveryBlock {
  readonly active: boolean;
  readonly reason?: string | undefined;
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
type PrLockConflict = {
  readonly [key: string]: unknown;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly objectKey?: string | undefined;
  readonly method?: string | undefined;
  readonly part?: string | undefined;
  readonly transport?: string | undefined;
  readonly trkorr?: string | undefined;
  readonly owner?: string | undefined;
  readonly message?: string | undefined;
};
export type SapPullRequest = Omit<
  R<P.SapPullRequest>,
  | "commits"
  | "checks"
  | "comments"
  | "reviewThreads"
  | "lastReconcile"
  | "reconcileReport"
  | "postAtc"
  | "blockedByPostAtc"
  | "reasons"
  | "author"
  | "mergedBy"
> & {
  readonly recoveryBlock?: SapPrRecoveryBlock | undefined;
  readonly pendingPublication?: boolean | SapPrRecoveryBlock | undefined;
  readonly commits: readonly SapPrCommit[];
  readonly checks?: readonly SapPrCheck[] | undefined;
  readonly comments?: readonly SapPrComment[] | undefined;
  readonly reviewThreads?: readonly SapPrThread[] | undefined;
  readonly lastReconcile?: SapPrReconcileReport | undefined;
  readonly reconcileReport?: SapPrReconcileReport | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly blockedByPostAtc?: SapPostAtcBlocker | undefined;
  readonly reasons?:
    | (Omit<R<P.SapPrReasons>, "stale"> & {
        readonly stale?: boolean | undefined;
        readonly lockConflicts?: readonly PrLockConflict[] | undefined;
        readonly [key: string]: unknown;
      })
    | undefined;
  readonly author?: R<P.SapPrActor> | undefined;
  readonly mergedBy?: R<P.SapPrActor> | undefined;
};
export type SapBackgroundJob = R<P.SapBackgroundJob>;
export type SapPrListResult = Omit<R<P.SapPrListResult>, "prs" | "items" | "pullRequests"> & {
  readonly prs: readonly SapPullRequest[];
  readonly items?: readonly SapPullRequest[] | undefined;
  readonly pullRequests?: readonly SapPullRequest[] | undefined;
};
export type SapPrActivityResult = Omit<R<P.SapPrActivityResult>, "comments" | "reviewThreads"> & {
  readonly comments?: readonly SapPrComment[] | undefined;
  readonly reviewThreads?: readonly SapPrThread[] | undefined;
};
export type SapPrDiffResult = R<P.SapPrDiffResult>;
export type SapPrDiffFileContentsResult = R<P.SapPrDiffFileContentsResult>;
export type SapJobsListResult = R<P.SapJobsListResult>;
export type SapPrRecheckResult = WithReqPr<P.SapPrRecheckResult, "checks"> & {
  readonly checks?: readonly SapPrCheck[] | undefined;
};
export type SapPrPostAtcRerunResult = WithReqPr<
  P.SapPrPostAtcRerunResult,
  "postAtc" | "pullRequest"
> & {
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly pullRequest?: SapPullRequest | undefined;
};
export type SapPrUpdateResult = WithReqPr<P.SapPrUpdateResult>;
export type SapPrCommentResult = WithPr<P.SapPrCommentResult, "comment"> & {
  readonly comment: SapPrComment;
};
export type SapPrSubmitReviewResult = WithPr<
  P.SapPrSubmitReviewResult,
  "reviewThreads" | "review"
> & {
  readonly review: R<P.SapPrReview>;
  readonly reviewThreads?: readonly SapPrThread[] | undefined;
};
export type SapPrReplyThreadResult = WithPr<P.SapPrReplyThreadResult, "thread" | "comment"> & {
  readonly thread?: SapPrThread | undefined;
  readonly comment?: SapPrComment | undefined;
};
export type SapPrResolveThreadResult = WithPr<P.SapPrResolveThreadResult, "thread"> & {
  readonly thread?: SapPrThread | undefined;
};
export type SapPrCloseResult = WithReqPr<P.SapPrCloseResult>;
export type SapPrMergeResult = WithPr<P.SapPrMergeResult>;
export type SapPrReconcileResult = WithPr<P.SapPrReconcileResult, "reconcileReport" | "report"> & {
  readonly reconcileReport?: SapPrReconcileReport | undefined;
  readonly report?: SapPrReconcileReport | undefined;
};
export type SapPrResumeMergeResult = WithPr<P.SapPrResumeMergeResult>;
export type SapPrAcceptSapStateResult = WithPr<P.SapPrAcceptSapStateResult>;
export type SapPrSyncBaselineParams = R<P.SapPrSyncBaselineParams>;
export type SapPrSyncBaselineResult = WithPr<P.SapPrSyncBaselineResult, "pullRequest"> & {
  readonly ok?: boolean | undefined;
  readonly job?: SapBackgroundJob | undefined;
  readonly pullRequest?: SapPullRequest | undefined;
};
export type SapJobChangedEvent = R<P.SapJobChangedEvent>;
export type SapPrChangedEvent = WithPr<P.SapPrChangedEvent>;
export type SapPrMergeProgressEvent = Omit<R<P.SapPrMergeProgressEvent>, "progress" | "state"> & {
  readonly state: P.SapJobStatus;
  readonly progress: R<NonNullable<P.SapPrMergeProgressEvent["progress"]>>;
};
export type SapThreadBinding = R<P.SapBinding>;
export type SapThreadBindingSetResult = R<P.SapSetBindingResult>;
export type SapSecretProtection = R<P.SecretProtectionStatus>;
export type SapSecretBackend = SapSecretProtection["backend"];
export type SapOperationProgressEvent = Omit<
  R<P.OperationProgressEvent>,
  "objectName" | "objectType"
> & {
  readonly topic: "sap.operations.progress";
  readonly objectName?: string | undefined;
  readonly objectType?: string | undefined;
};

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
    readonly byEnvironment: Readonly<Record<"DEV" | "TEST" | "PRD", number>>;
  };
  readonly recentErrors: readonly {
    readonly timestamp: string | null;
    readonly kind: string;
    readonly code: string | null;
    readonly message: string;
  }[];
  readonly markdown: string;
}
export interface SapAdeHealthResponse {
  readonly ok: true;
  readonly enabled: boolean;
  readonly version: string;
  readonly canOperate: boolean;
  readonly secretProtection: SapSecretProtection;
  readonly goSidecar: { readonly available: boolean; readonly executable: string };
}
export type SapAdeWsServerFrame =
  | { readonly type: "ready"; readonly canOperate: boolean; readonly timestamp: number }
  | { readonly type: "ping"; readonly timestamp: number }
  | {
      readonly type: "event";
      readonly topic: string;
      readonly payload: Readonly<Record<string, unknown>>;
      readonly timestamp: number;
    };
export type SapServerEvent =
  | SapOperationProgressEvent
  | (R<P.BranchOverlapOwnershipChangedEvent> & { readonly topic: "sap.collision.ownershipChanged" })
  | (SapBugReportEvent & {
      readonly topic: "sap.bugReport.pending" | "sap.bugReport.updated" | "sap.bugReport.submitted";
    })
  | (SapJobChangedEvent & { readonly topic: "sap.job.changed" })
  | (SapPrChangedEvent & { readonly topic: "sap.pr.changed" })
  | (SapPrMergeProgressEvent & { readonly topic: "sap.pr.mergeProgress" })
  | (Omit<R<P.SapPrReviewSubmittedEvent>, "review"> & {
      readonly topic: "sap.pr.reviewSubmitted";
      readonly review: R<P.SapPrReview>;
    })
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
      readonly source?: P.SapBindingSource | undefined;
    }
  | { readonly topic: "sap.settings.changed"; readonly workspaceId?: string | undefined }
  | { readonly topic: "sap.agent.changed"; readonly workspaceId: string }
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
      readonly tone?: "info" | "success" | "warning" | "error" | undefined;
    };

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
export interface SapAttachRequest {
  readonly workspaceId: string;
  readonly profileId: string;
  readonly expectedRoute?: (TargetProfile & { readonly baseUrl?: string | undefined }) | undefined;
}
export interface SapSettingsSnapshot extends Snapshot {
  readonly protection?: SapSecretProtection | undefined;
  readonly adapterExecutable?: string | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly effectivePrWritingStyle?: SapEffectivePrWritingStyle | undefined;
}
type SettingsEnvInput = {
  readonly system?: string | undefined;
  readonly client?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly enabled?: boolean | undefined;
  readonly credentialMode?: CredentialMode | undefined;
  readonly userFile?: string | undefined;
  readonly passwordFile?: string | undefined;
  readonly credentials?: Login | undefined;
  readonly capabilities?: Partial<SapEnvCapabilities> | undefined;
};
export interface SapSettingsTestRequest {
  readonly profile?: Readonly<Record<string, unknown>> | undefined;
  readonly profileId?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly environment?:
    | (SettingsEnvInput & { readonly env?: SapEnvironment | undefined })
    | undefined;
}
export interface SapSettingsSaveProfileRequest {
  readonly revision: number;
  readonly profile: Readonly<Record<string, unknown>>;
  readonly verify?: boolean | undefined;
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
export interface SapPackageNode {
  readonly name: string;
  readonly type: string;
  readonly description?: string | undefined;
  readonly transport?: string | null | undefined;
  readonly children?: readonly SapPackageNode[] | undefined;
  readonly incomplete?: boolean | undefined;
}
type TrSummary = {
  readonly number: string;
  readonly text: string;
  readonly status: TransportStatus;
  readonly total: number;
};
export interface SapWorkspacePackagesResult {
  readonly total: number;
  readonly incomplete: boolean;
  readonly hierarchyIncomplete: boolean;
  readonly pageSize: number;
  readonly groupOffset: number;
  readonly groupTotal: number;
  readonly groups: readonly SapPackageGroup[];
  readonly contents: {
    readonly name: string | null;
    readonly offset: number;
    readonly total: number;
    readonly objects: readonly SapTransportObject[];
  } | null;
  readonly version: number;
  readonly generation: number;
  readonly failures: readonly { readonly number: string; readonly message: string }[];
  readonly stale: readonly string[];
  readonly summaries: readonly TrSummary[];
}
export interface SapTransportOptionsResult extends TransportOptions {
  readonly truncated?: boolean | undefined;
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
type LocalPage = {
  readonly files: readonly SapLocalFileChange[];
  readonly offset: number;
  readonly pageSize: number;
  readonly total: number;
};
export interface SapLocalListResult extends LocalPage {
  readonly other?: LocalPage | undefined;
  readonly committed?: LocalPage | undefined;
  readonly hasUncommitted: boolean;
  readonly uncommittedCount: number;
  readonly enabled: boolean;
  readonly attempts: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly classes: Readonly<Record<string, string>>;
  readonly sourceAttempts: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly sources: Readonly<Record<string, string>>;
  readonly selectable?: readonly SapLocalFileChange[] | undefined;
}
export interface SapLocalMergeResult {
  readonly status: "merged" | "unchanged" | "conflicts";
  readonly path: string;
  readonly conflicts: number;
  readonly sapEtag?: string | null | undefined;
  readonly message: string;
}
export interface SapRollbackPreviewResult {
  readonly id: string | null;
  readonly files: readonly { readonly path: string; readonly action: "restore" | "remove" }[];
}
export interface SapLocalFormatResult {
  readonly write: boolean;
  readonly indentSize: number;
  readonly keywordCase: "preserve" | "upper" | "lower";
  readonly changedCount: number;
  readonly writtenCount: number;
  readonly files: readonly {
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
  }[];
  readonly diffTruncated: boolean;
  readonly cancelled?: boolean | undefined;
  readonly reason?: string | undefined;
}
export interface SapObjectChangeEntry {
  readonly state: "uncommitted" | "committed";
  readonly kind: "added" | "modified" | "deleted";
}
export interface SapBridgeStatusResult extends BridgeStatus {
  readonly transports: readonly string[];
  readonly adapterExecutable?: string | undefined;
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
export interface SapRepositoryObject {
  readonly type: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName?: string | undefined;
}
export interface SapRepositoryOpenSourceRequest extends WsObj<EnvOpt> {
  readonly method?: string | undefined;
}
export type SapSourceSkippedItem =
  | string
  | { readonly objectType?: string | undefined; readonly objectName?: string | undefined };
export interface SapObjectDetailsEntry {
  readonly name: string;
  readonly detail: string;
  readonly description: string;
}
export type SapDdicKind = "TTYP" | "TABL" | "STRU" | "DTEL" | "DOMA";
export interface SapDdicLinkTarget {
  readonly type: string;
  readonly name: string;
}
export interface SapDdicKeyFieldInfo extends DdicScalar {
  readonly fieldName: string;
  readonly dataElement?: string | undefined;
  readonly description?: string | undefined;
}
export interface SapDdicTableTypeInfo extends DdicScalar {
  readonly accessMode?: string | undefined;
  readonly rowType?: string | undefined;
  readonly rowKind?: string | undefined;
  readonly rowTarget?: SapDdicLinkTarget | undefined;
  readonly keyDef?: string | undefined;
  readonly keyKind?: string | undefined;
  readonly keyFields: readonly SapDdicKeyFieldInfo[];
}
export interface SapDdicComponent extends DdicScalar {
  readonly name: string;
  readonly isKey: boolean;
  readonly isInclude: boolean;
  readonly kind?: string | undefined;
  readonly dataElement?: string | undefined;
  readonly typeTarget?: SapDdicLinkTarget | undefined;
  readonly domainName?: string | undefined;
  readonly description?: string | undefined;
}
export interface SapDdicFieldLabel {
  readonly kind: string;
  readonly length?: number | undefined;
  readonly text: string;
}
export interface SapDdicDataElementInfo extends DdicScalar {
  readonly domainName?: string | undefined;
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
export interface SapDdicDomainInfo extends DdicScalar {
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
  readonly attributes: readonly { readonly label: string; readonly value: string }[];
  readonly sections: readonly {
    readonly title: string;
    readonly entries: readonly SapObjectDetailsEntry[];
    readonly total: number;
  }[];
  readonly ddic?: SapDdicDefinition | undefined;
}
export interface SapHistoryVersion {
  readonly at: string;
  readonly trkorr?: string | undefined;
  readonly text?: string | undefined;
  readonly author?: string | undefined;
  readonly parts?: readonly string[] | undefined;
  readonly wholeObject?: boolean | undefined;
}
export type SapUnitRunResult = Partial<R<P.SapUnitRunResult>> & {
  readonly tests?: readonly AbapUnitTest[] | undefined;
};
export interface SapTableQueryResult {
  readonly definition?: TableSnapshot["definition"];
  readonly data?: TableSnapshot["data"];
  readonly tooLarge?: boolean | undefined;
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
export interface SapEditorBufferResult {
  readonly exists: boolean;
  readonly lines?: readonly string[] | undefined;
  readonly savedAt?: string | undefined;
  readonly etag?: string | undefined;
  readonly deleted?: boolean | undefined;
  readonly status?: string | undefined;
}
export interface SapViewOpenSourceRequest {
  readonly viewId: string;
  readonly object: ObjRef;
  readonly method?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
}
export type SapAbapUnitGateMode = "off" | "warn" | "block";
export type SapAutoGroupMode = "jira_cts" | "jira" | "cts" | "off";
export type SapAutoSettleTriggerSetting = "off" | "after_test" | "after_prod";
export type SapAutoSettleActionSetting = "settle" | "settle_archive";
export type SapConcurrentEditMode = "pause_warn" | "warn_only" | "off";
export type SapDiffDefaultLayout = "unified" | "split";
export type SapSe16DefaultRowLimit = 50 | 100 | 200 | 500;
export interface SapWorkflowSettings {
  readonly atcGateMode: P.SapAtcGateMode;
  readonly atcGateThreshold: P.SapAtcGateThreshold;
  readonly atcGateAction: P.SapAtcGateAction;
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
export interface SapProjectSettingsSetRequest {
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly isSapRepository: boolean;
  readonly defaultProfileId?: string | null | undefined;
  readonly autoAttachWorktrees: boolean;
  readonly workflow?: Partial<SapWorkflowSettings> | undefined;
  readonly ui?: Partial<SapUiPreferences> | undefined;
}
export interface SapTransportImportSystem {
  readonly system: string;
  readonly role: string;
  readonly status: "ok" | "warning" | "error" | "pending";
  readonly maxRc: number | null;
  readonly lastImportedAt: string | null;
  readonly steps: readonly {
    readonly step: string;
    readonly description: string;
    readonly rc: number | null;
    readonly timestamp: string | null;
  }[];
}
export interface SapTransportImportHistoryResult {
  readonly transport: string;
  readonly available: boolean;
  readonly local?: boolean | undefined;
  readonly cachedAt: string;
  readonly error?: string | null | undefined;
  readonly systems: readonly SapTransportImportSystem[];
}
type DumpBase = {
  readonly id: string;
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError: string;
  readonly exception: string;
  readonly program: string;
  readonly objectType: string | null;
  readonly objectName: string | null;
};
export interface SapDumpListItem extends DumpBase {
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
export interface SapDumpDetailResult extends DumpBase {
  readonly available: boolean;
  readonly system: string;
  readonly client: string;
  readonly whatHappened: string;
  readonly errorAnalysis: string;
  readonly sourceExtract: readonly {
    readonly line: number;
    readonly text: string;
    readonly highlight: boolean;
  }[];
  readonly stack: readonly SapDumpStackFrame[];
  readonly variables: readonly {
    readonly name: string;
    readonly type?: string | undefined;
    readonly value: string;
    readonly truncated: boolean;
  }[];
  readonly spillPath: string | null;
  readonly agentMarkdown: string;
  readonly error?: string | null | undefined;
}

type DiffReq = Ws & { readonly token: string; readonly reviewDigest: string };
type DiffRes = {
  readonly state: "confirmed" | "stale" | "unknown";
  readonly message?: string | undefined;
};
type PathRes = { readonly path: string };
type ViewFmReq = { readonly viewId: string; readonly name: string; readonly expectedEtag: string };
type ViewPlanRes = { readonly plan: Plan; readonly review: SapReviewDiffOpened };
type CmpReq = WsObj<{ readonly targetEnv?: SapEnvironment | undefined }>;
type DumpScope = {
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly system?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly date?: string | undefined;
  readonly user?: string | undefined;
};
type WsNum = Ws & { readonly number: string };
type WsName = Ws & { readonly name: string } & EnvOpt;

export interface SapRpcMethodMap {
  readonly "sap.context": Rpc<
    SapContextRequest,
    Workspace | AttachableWorktree | SapContextResult | null
  >;
  readonly "sap.creationOptions": Rpc<
    { readonly projectId?: string | undefined },
    {
      readonly projects: readonly SettingsProject[];
      readonly projectsTruncated: boolean;
      readonly defaultGit: GitChoice | null;
      readonly profiles: readonly AvailableProfile[];
    }
  >;
  readonly "sap.attachmentOptions": Rpc<
    { readonly workspaceId?: string | undefined; readonly workspaceRoot?: string | undefined },
    | readonly AvailableProfile[]
    | { readonly profiles: readonly AvailableProfile[]; readonly workspaceId?: string | undefined }
  >;
  readonly "sap.attach": Rpc<SapAttachRequest, Workspace>;
  readonly "sap.settingsDetach": Rpc<
    Ws & { readonly profileId: string; readonly confirmed: true },
    { readonly detached: boolean }
  >;
  readonly "sap.create": Rpc<
    {
      readonly projectId?: string | undefined;
      readonly baseBranch?: string | undefined;
      readonly profileId: string;
      readonly name: string;
      readonly expectedGit?: GitChoice | null | undefined;
      readonly expectedRoute?:
        | (TargetProfile & { readonly baseUrl?: string | undefined })
        | undefined;
    },
    Workspace & { readonly opened: boolean }
  >;
  readonly "sap.navigation.outline": Rpc<SapNavigationOutlineRequest, SapNavigationOutlineResponse>;
  readonly "sap.navigation.resolve": RP<P.SapNavigationResolveParams, P.SapNavigationResolveResult>;
  readonly "sap.locks.status": RP<P.SapLocksStatusParams, P.SapLocksStatusResult>;
  readonly "sap.settings": Rpc<Readonly<Record<string, never>>, SapSettingsSnapshot>;
  readonly "sap.settingsSetAgentMcp": Rpc<
    { readonly enabled: boolean },
    { readonly enabled: boolean }
  >;
  readonly "sap.settingsCatalog": Rpc<
    { readonly baseUrl: string; readonly refresh?: boolean | undefined },
    { readonly systems: readonly SettingsSystem[] }
  >;
  readonly "sap.settingsBranches": Rpc<{ readonly projectId: string }, BranchCatalog>;
  readonly "sap.settingsTest": Rpc<SapSettingsTestRequest, { readonly connected: boolean }>;
  readonly "sap.settingsSaveProfile": Rpc<SapSettingsSaveProfileRequest, SapSettingsSnapshot>;
  readonly "sap.settingsSaveEnvironment": Rpc<
    {
      readonly revision: number;
      readonly profileId: string;
      readonly env: SapEnvironment;
      readonly environment: SettingsEnvInput;
      readonly verify?: boolean | undefined;
    },
    SapSettingsSnapshot
  >;
  readonly "sap.settingsDeleteEnvironment": Rpc<
    {
      readonly revision: number;
      readonly profileId: string;
      readonly env: Exclude<SapEnvironment, "DEV">;
      readonly confirmed: true;
    },
    SapSettingsSnapshot
  >;
  readonly "sap.settingsDuplicateProfile": Rpc<
    { readonly revision: number; readonly id: string },
    SapSettingsSnapshot
  >;
  readonly "sap.settingsDeleteProfile": Rpc<
    { readonly revision: number; readonly id: string; readonly confirmed: true },
    SapSettingsSnapshot
  >;
  readonly "sap.settingsImport": Rpc<{ readonly revision: number }, SapSettingsSnapshot>;
  readonly "sap.settingsSetDefault": Rpc<
    { readonly revision: number; readonly git: GitChoice | null },
    SapSettingsSnapshot
  >;
  readonly "sap.settingsSetAdapter": Rpc<
    { readonly revision: number; readonly timeoutSeconds: number },
    SapSettingsSnapshot
  >;
  readonly "sap.projectSettings.get": Rpc<
    { readonly projectId?: string | undefined; readonly workspaceRoot?: string | undefined },
    SapProjectSettings
  >;
  readonly "sap.projectSettings.set": Rpc<SapProjectSettingsSetRequest, SapProjectSettings>;
  readonly "sap.uiContext.set": Rpc<
    Omit<SapUiModelContext, "environment" | "lastAction"> & {
      readonly environment?: "DEV" | "TEST" | "PROD" | undefined;
      readonly lastAction?:
        | { readonly kind: string; readonly summary: string; readonly at: string }
        | undefined;
    },
    { readonly ok: boolean; readonly updatedAt: string }
  >;
  readonly "sap.diagnostics.collect": Rpc<
    { readonly errorLimit?: number | undefined },
    SapDiagnosticsCollectResult
  >;
  readonly "sap.transport": Rpc<
    WsNum & {
      readonly offset?: number | undefined;
      readonly refresh?: boolean | undefined;
      readonly cacheFirst?: boolean | undefined;
      readonly allowUnbound?: boolean | undefined;
    },
    SapTransportDetails
  >;
  readonly "sap.refreshPackageTransport": Rpc<
    WsNum & { readonly force?: boolean | undefined },
    TrSummary | null
  >;
  readonly "sap.workspacePackages": Rpc<
    Ws & {
      readonly packageName?: string | null | undefined;
      readonly groupOffset?: number | undefined;
      readonly offset?: number | undefined;
    },
    SapWorkspacePackagesResult
  >;
  readonly "sap.transportOptions": Rpc<
    Ws & {
      readonly query?: string | undefined;
      readonly status?: TransportStatus | undefined;
      readonly includeBound?: boolean | undefined;
    },
    SapTransportOptionsResult
  >;
  readonly "sap.bindTransport": Rpc<
    WsNum & { readonly autoExport?: boolean | undefined },
    SapTransportDetails & { readonly exportPlan?: ExportPlan | undefined }
  >;
  readonly "sap.prepareTransportExport": Rpc<WsNum, ExportPlan>;
  readonly "sap.exportTransportStep": Rpc<
    Ws & { readonly planId: string; readonly index: number },
    ExportStep
  >;
  readonly "sap.createTransport": Rpc<
    Ws & {
      readonly text?: string | undefined;
      readonly packageName?: string | undefined;
      readonly requestId?: string | undefined;
    },
    { readonly workspace: Workspace; readonly number: string }
  >;
  readonly "sap.resetTransportCreation": Rpc<Ws, Workspace>;
  readonly "sap.unbindTransport": Rpc<WsNum, Workspace>;
  readonly "sap.checkoutClass": Rpc<
    WsNum & { readonly object: ObjRef; readonly openDiff?: boolean | undefined },
    Checkout
  >;
  readonly "sap.local.list": Rpc<
    Ws & {
      readonly offset?: number | undefined;
      readonly object?: string | undefined;
      readonly selection?: "all" | readonly string[] | undefined;
      readonly otherOffset?: number | null | undefined;
      readonly committedOffset?: number | null | undefined;
      readonly force?: boolean | undefined;
    },
    SapLocalListResult
  >;
  readonly "sap.local.merge": Rpc<Ws & { readonly path: string }, SapLocalMergeResult>;
  readonly "sap.collisions": Rpc<Ws, CollisionReport>;
  readonly "sap.local.rollback.preview": Rpc<Ws, SapRollbackPreviewResult>;
  readonly "sap.local.rollback.apply": Rpc<
    Ws & { readonly previewId: string },
    { readonly total: number }
  >;
  readonly "sap.local.format": Rpc<
    Ws & {
      readonly paths: readonly string[];
      readonly write?: boolean | undefined;
      readonly indentSize?: number | undefined;
      readonly keywordCase?: "preserve" | "upper" | "lower" | undefined;
      readonly includeDiff?: boolean | undefined;
    },
    SapLocalFormatResult
  >;
  readonly "sap.local.allDiff": Rpc<Ws, PathRes>;
  readonly "sap.local.diff": Rpc<
    Ws & {
      readonly path: string;
      readonly side: "base" | "working" | "published" | "staged" | "unstaged";
    },
    PathRes
  >;
  readonly "sap.local.objectChanges": Rpc<
    Ws,
    {
      readonly objects: Readonly<Record<string, SapObjectChangeEntry>>;
      readonly uncommittedCount: number;
      readonly newFileCount?: number | undefined;
    }
  >;
  readonly "sap.local.objectDiff": Rpc<Ws & { readonly object: string }, PathRes>;
  readonly "sap.operations.read": Rpc<
    Ws & {
      readonly name: string;
      readonly args?: JsonObject | undefined;
      readonly argsFile?: string | undefined;
    },
    JsonValue
  >;
  readonly "sap.operations.list": Rpc<Ws, readonly Plan[]>;
  readonly "sap.operations.diff": Rpc<
    Ws & { readonly id: string; readonly refresh?: boolean | undefined },
    SapReviewDiffOpened
  >;
  readonly "sap.operations.dismiss": Rpc<Ws & { readonly id: string }, Plan>;
  readonly "sap.operations.recovery.inspect": Rpc<
    Ws & {
      readonly id: string;
      readonly argsFile?: string | undefined;
      readonly ownPlan?: boolean | undefined;
    },
    RecoveryReview
  >;
  readonly "sap.operations.recovery.dismiss": Rpc<
    Ws & {
      readonly id: string;
      readonly token: string;
      readonly confirmed: true;
      readonly ownPlan?: boolean | undefined;
    },
    Plan
  >;
  readonly "sap.bridge.status": Rpc<
    { readonly workspaceId?: string | undefined },
    SapBridgeStatusResult
  >;
  readonly "sap.bridge.prepareInstall": Rpc<Ws & { readonly transport: string }, ViewPlanRes>;
  readonly "sap.openLocal": Rpc<WsObj, PathRes>;
  readonly "sap.compare": Rpc<
    CmpReq,
    {
      readonly comparable: boolean;
      readonly patch: string;
      readonly files: readonly DiffFileEntry[];
      readonly warnings: readonly string[];
      readonly truncated?: boolean | undefined;
    }
  >;
  readonly "sap.openDiff": Rpc<CmpReq, PathRes>;
  readonly "sap.diff.rendered": Rpc<DiffReq & { readonly renderedDigest: string }, DiffRes>;
  readonly "sap.diff.openSource": Rpc<DiffReq, DiffRes & { readonly path?: string | undefined }>;
  readonly "sap.diff.refresh": Rpc<DiffReq, DiffRes & { readonly path?: string | undefined }>;
  readonly "sap.diff.approve": Rpc<
    DiffReq & { readonly renderedDigest?: string | undefined; readonly confirmed: true },
    SapDiffDecisionResult
  >;
  readonly "sap.diff.reject": Rpc<
    DiffReq & { readonly renderedDigest?: string | undefined; readonly confirmed: true },
    SapDiffDecisionResult
  >;
  readonly "sap.diff.readSnapshot": Rpc<
    Ws & { readonly token?: string | undefined; readonly viewId?: string | undefined },
    {
      readonly rawText: string;
      readonly contentBytes?: number | undefined;
      readonly contentDigest?: string | undefined;
      readonly document?: unknown;
    }
  >;
  readonly "sap.repository.children": Rpc<
    Ws & { readonly parent?: { readonly type: string; readonly name: string } | null | undefined },
    {
      readonly entries: readonly (SapRepositoryObject & {
        readonly isLeaf?: boolean | undefined;
      })[];
      readonly limitReached: boolean;
    }
  >;
  readonly "sap.repository.search": Rpc<
    Ws & {
      readonly query: string;
      readonly type?: string | undefined;
      readonly typeGroup?: string | undefined;
      readonly profileId?: string | undefined;
    },
    {
      readonly entries?: readonly SapRepositoryObject[] | undefined;
      readonly items?: readonly SapRepositoryObject[] | undefined;
      readonly limitReached: boolean;
    }
  >;
  readonly "sap.repository.source": Rpc<
    SapRepositoryOpenSourceRequest,
    { readonly code: string; readonly truncated: boolean }
  >;
  readonly "sap.repository.openSource": Rpc<SapRepositoryOpenSourceRequest, PathRes>;
  readonly "sap.repository.checkout": Rpc<WsObj, Checkout>;
  readonly "sap.sourceSearch": Rpc<
    Ws & {
      readonly query: string;
      readonly packages: readonly string[];
      readonly regex?: boolean | undefined;
      readonly maxResults?: number | undefined;
      readonly profileId?: string | undefined;
    },
    {
      readonly matches: readonly SourceMatch[];
      readonly skippedObjects?: readonly SapSourceSkippedItem[] | undefined;
      readonly truncated?: boolean | undefined;
    }
  >;
  readonly "sap.objectDetails": Rpc<
    WsObj<{ readonly language?: string | undefined; readonly profileId?: string | undefined }>,
    SapObjectDetails
  >;
  readonly "sap.history.list": Rpc<
    WsObj<{ readonly offset?: number | undefined }>,
    {
      readonly offset: number;
      readonly pageSize: number;
      readonly total: number;
      readonly moments: readonly SapHistoryVersion[];
    }
  >;
  readonly "sap.history.export": Rpc<
    WsObj<{ readonly at: string }>,
    { readonly path: string; readonly paths: readonly string[] }
  >;
  readonly "sap.history.compare": Rpc<
    WsObj<{
      readonly at: string;
      readonly toAt?: string | undefined;
      readonly openInEditor?: boolean | undefined;
    }>,
    PathRes & {
      readonly rawText?: string | undefined;
      readonly contentBytes?: number | undefined;
      readonly contentDigest?: string | undefined;
    }
  >;
  readonly "sap.unit.run": Rpc<R<P.SapUnitRunParams>, SapUnitRunResult>;
  readonly "sap.table.data": Rpc<
    WsName & {
      readonly fields?: readonly string[] | undefined;
      readonly where?: string | undefined;
      readonly maxRows?: number | undefined;
    },
    SapTableQueryResult
  >;
  readonly "sap.whereUsed": Rpc<
    WsName & {
      readonly contextLines?: number | undefined;
      readonly maxResults?: number | undefined;
    },
    SapWhereUsedResult
  >;
  readonly "sap.classOverview": Rpc<WsName, ClassOverview>;
  readonly "sap.editorBuffer": Rpc<Ws & { readonly name: string }, SapEditorBufferResult>;
  readonly "sap.view.openTable": Rpc<
    Ws & {
      readonly name: string;
      readonly mode?: "data" | "struct" | undefined;
      readonly where?: string | undefined;
      readonly fields?: readonly string[] | undefined;
      readonly maxRows?: number | undefined;
      readonly profileId?: string | undefined;
    },
    {
      readonly viewId: string;
      readonly path: string;
      readonly document: TableViewDocument;
      readonly tooLarge?: boolean | undefined;
    }
  >;
  readonly "sap.view.openInspector": Rpc<
    Ws & {
      readonly kind: "class" | "whereUsed" | "unit" | "fm";
      readonly name: string;
      readonly objectType?: string | undefined;
      readonly runMode?: "A" | "S" | "D" | "C" | undefined;
    },
    {
      readonly viewId: string;
      readonly path: string;
      readonly document: Partial<InspectorViewDocument> & {
        readonly kind?: "class" | "whereUsed" | "unit" | "fm" | undefined;
        readonly fm?: FmDiagnostics | undefined;
      };
    }
  >;
  readonly "sap.view.queryTable": Rpc<
    {
      readonly viewId: string;
      readonly where?: string | undefined;
      readonly fields?: readonly string[] | undefined;
      readonly maxRows?: number | undefined;
      readonly targetEnv?: SapEnvironment | undefined;
    },
    SapTableQueryResult
  >;
  readonly "sap.view.classOverview": Rpc<
    {
      readonly viewId: string;
      readonly name: string;
      readonly targetEnv?: SapEnvironment | undefined;
    },
    ClassOverview
  >;
  readonly "sap.view.whereUsed": Rpc<
    {
      readonly viewId: string;
      readonly name: string;
      readonly maxResults?: number | undefined;
      readonly contextLines?: number | undefined;
      readonly targetEnv?: SapEnvironment | undefined;
    },
    SapWhereUsedResult
  >;
  readonly "sap.view.unitRun": Rpc<
    {
      readonly viewId: string;
      readonly type: string;
      readonly name: string;
      readonly runMode?: "A" | "S" | "D" | "C" | undefined;
    },
    SapUnitRunResult
  >;
  readonly "sap.view.fmDiagnostics": Rpc<
    { readonly viewId: string; readonly name: string },
    FmDiagnostics
  >;
  readonly "sap.view.prepareRevert": Rpc<ViewFmReq, ViewPlanRes>;
  readonly "sap.view.prepareDeleteEditorBuffer": Rpc<ViewFmReq, ViewPlanRes>;
  readonly "sap.view.openSource": Rpc<
    SapViewOpenSourceRequest,
    { readonly path: string; readonly local: boolean; readonly readonly?: boolean | undefined }
  >;
  readonly "sap.publications.postAtcRerun": Rpc<
    R<P.SapPublicationsPostAtcRerunParams>,
    Omit<R<P.SapPublicationsPostAtcRerunResult>, "postAtc"> & {
      readonly postAtc?: SapPostAtcResult | undefined;
    }
  >;
  readonly "sap.transport.importHistory": Rpc<
    {
      readonly workspaceId?: string | undefined;
      readonly profileId?: string | undefined;
      readonly system?: string | undefined;
      readonly transport: string;
      readonly refresh?: boolean | undefined;
    },
    SapTransportImportHistoryResult
  >;
  readonly "sap.dumps.list": Rpc<
    DumpScope & { readonly program?: string | undefined; readonly maxRows?: number | undefined },
    SapDumpsListResult
  >;
  readonly "sap.dumps.read": Rpc<
    DumpScope & { readonly time: string; readonly includeSnap?: boolean | undefined },
    SapDumpDetailResult
  >;
  readonly "sap.atc.variants": RP<P.SapAtcVariantsParams, P.SapAtcVariantsResult>;
  readonly "sap.atc.check": Rpc<SapAtcCheckRequest, SapAtcCheckResult>;
  readonly "sap.transports.search": Rpc<R<P.TransportSearchParams>, SapTransportsSearchResult>;
  readonly "sap.transports.inspect": Rpc<R<P.TransportInspectParams>, SapTransportsInspectResult>;
  readonly "sap.package.info": RP<P.SapPackageInfoParams, P.SapPackageInfoResult>;
  readonly "sap.package.change": RP<P.SapPackageChangeParams, P.SapPackageChangeResult>;
  readonly "sap.compare.envs": RP<P.SapCompareEnvsParams, P.SapCompareEnvsResult>;
  readonly "sap.hover.decode": RP<P.SapHoverDecodeParams, P.SapHoverDecodeResult>;
  readonly "sap.descriptions.read": RP<P.SapDescriptionsReadParams, P.SapDescriptionsReadResult>;
  readonly "sap.descriptions.prepare": RP<
    P.SapDescriptionsPrepareParams,
    P.SapDescriptionsPrepareResult
  >;
  readonly "sap.descriptions.save": RP<P.SapDescriptionsSaveParams, P.SapDescriptionsSaveResult>;
  readonly "sap.sync.exportSnapshot": RP<P.SapSyncExportParams, P.SapSyncExportResult>;
  readonly "sap.sync.importSnapshot": RP<P.SapSyncImportParams, P.SapSyncImportResult>;
  readonly "sap.settingsSetBugReporting": Rpc<
    R<P.SapSettingsSetBugReportingParams>,
    {
      readonly revision?: number | undefined;
      readonly bugReporting?: BugReportingConfig | undefined;
      readonly snapshot?: Snapshot | undefined;
    }
  >;
  readonly "sap.bugReports.list": Rpc<
    {
      readonly workspaceId?: string | undefined;
      readonly threadId?: string | undefined;
      readonly status?: P.BugReportStatus | undefined;
      readonly limit?: number | undefined;
    },
    SapBugReportListResult
  >;
  readonly "sap.bugReports.confirm": Rpc<SapBugReportConfirmParams, SapBugReportConfirmResult>;
  readonly "sap.bugReports.reject": Rpc<SapBugReportRejectParams, SapBugReportRejectResult>;
  readonly "sap.bugReports.checkGlab": Rpc<
    SapBugReportCheckGlabParams,
    SapBugReportCheckGlabResult
  >;
  readonly "sap.jobs.list": RP<P.SapJobsListParams, P.SapJobsListResult>;
  readonly "sap.pr.list": Rpc<R<P.SapPrListParams>, SapPrListResult>;
  readonly "sap.pr.get": Rpc<
    R<P.SapPrGetParams>,
    WithReqPr<P.SapPrGetResult, "pullRequest"> & {
      readonly pullRequest?: SapPullRequest | undefined;
    }
  >;
  readonly "sap.pr.activity": Rpc<R<P.SapPrActivityParams>, SapPrActivityResult>;
  readonly "sap.pr.diff": RP<P.SapPrDiffParams, P.SapPrDiffResult>;
  readonly "sap.pr.diffFileContents": RP<
    P.SapPrDiffFileContentsParams,
    P.SapPrDiffFileContentsResult
  >;
  readonly "sap.pr.recheck": Rpc<R<P.SapPrRecheckParams>, SapPrRecheckResult>;
  readonly "sap.pr.postAtcRerun": Rpc<R<P.SapPrPostAtcRerunParams>, SapPrPostAtcRerunResult>;
  readonly "sap.pr.update": Rpc<R<P.SapPrUpdateParams>, SapPrUpdateResult>;
  readonly "sap.pr.comment": Rpc<R<P.SapPrCommentParams>, SapPrCommentResult>;
  readonly "sap.pr.submitReview": Rpc<R<P.SapPrSubmitReviewParams>, SapPrSubmitReviewResult>;
  readonly "sap.pr.replyThread": Rpc<R<P.SapPrReplyThreadParams>, SapPrReplyThreadResult>;
  readonly "sap.pr.resolveThread": Rpc<R<P.SapPrResolveThreadParams>, SapPrResolveThreadResult>;
  readonly "sap.pr.close": Rpc<R<P.SapPrCloseParams>, SapPrCloseResult>;
  readonly "sap.pr.merge": Rpc<R<P.SapPrMergeParams>, SapPrMergeResult>;
  readonly "sap.pr.reconcile": Rpc<R<P.SapPrReconcileParams>, SapPrReconcileResult>;
  readonly "sap.pr.resumeMerge": Rpc<R<P.SapPrResumeMergeParams>, SapPrResumeMergeResult>;
  readonly "sap.pr.acceptSapState": Rpc<R<P.SapPrAcceptSapStateParams>, SapPrAcceptSapStateResult>;
  readonly "sap.pr.syncBaseline": Rpc<SapPrSyncBaselineParams, SapPrSyncBaselineResult>;
  readonly "sap.settingsSetPrWritingStyle": Rpc<
    R<P.SapSettingsSetPrWritingStyleParams>,
    {
      readonly revision?: number | undefined;
      readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
      readonly effectivePrWritingStyle?: SapEffectivePrWritingStyle | undefined;
      readonly snapshot?: SapSettingsSnapshot | undefined;
    }
  >;
  readonly "sap.binding.get": Rpc<{ readonly threadId: string }, SapThreadBinding>;
  readonly "sap.binding.set": Rpc<R<P.SapSetBindingParams>, SapThreadBindingSetResult>;
}
