import { create } from "zustand";
import type { SapApiClient } from "./sapApiClient";
import type {
  AttachableWorktree,
  Collision,
  DiffSnapshotPayload,
  InspectorViewDocument,
  MainTab,
  Plan,
  RecoveryPlan,
  RepositoryTypeGroup,
  TableViewDocument,
  TargetTone,
  Workspace,
} from "./models";
import {
  readAgentDeliveryModePreference,
  writeAgentDeliveryModePreference,
  type SapAgentDeliveryMode,
  type SapUiModelContext,
} from "./sapAgentBridge";
import {
  isAgentTerminalProposal,
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeWorktreeTab,
  readDiffDocument,
  targetTone,
  type SapPanelTab,
} from "./models";
import type {
  SapBackgroundJob,
  SapContextRequest,
  SapContextResult,
  SapJobChangedEvent,
  SapJobKind,
  SapObjectDetails,
  SapPrChangedEvent,
  SapPrMergeProgressEvent,
  SapPrStatus,
  SapPullRequest,
  SapUiPreferences,
  SapWorkflowSettings,
} from "./sapRpcTypes";
import {
  describeAtcView,
  describeDdicView,
  describeDumpView,
  describeDumpsListView,
  describeHistoryView,
  describeInspectorView,
  describeTableView,
  describeTransportView,
  type SapAtcOpenTarget,
  type SapOpenViewInput,
  type SapOpenedView,
  type SapTransportOpenTarget,
} from "./sapViews";
import {
  canNavigateBack as canNavigateHistoryBack,
  canNavigateForward as canNavigateHistoryForward,
  createEmptyNavigationHistory,
  navigateHistoryBack as stepNavigationHistoryBack,
  navigateHistoryForward as stepNavigationHistoryForward,
  nextNavigationEntry,
  previousNavigationEntry,
  pushNavigationEntry,
  updateCurrentNavigationScroll,
  type SapNavigationEntry,
  type SapNavigationEntryInput,
  type SapNavigationHistoryState,
  type SapNavigationSurfaceSnapshot,
} from "../navigation/navigationHistory";
import { resolveAtcGatePolicy } from "../settings/atcGatePolicy";
import {
  EMPTY_SAP_PR_REVIEW_DRAFTS,
  nextSapPrReviewDraftId,
  type SapPrReviewDraftComment,
} from "../pr/sapPrReviewDrafts";

export type SapSurfaceMode =
  | "worktree"
  | "repository"
  | "diff"
  | "history"
  | "operations"
  | "inspector"
  | "table";

export interface SapNavEntry {
  readonly surface: SapSurfaceMode;
  readonly worktreeTab: MainTab;
  readonly worktreeObjectFilter: string;
  readonly worktreeOnlyChanged?: boolean | undefined;
  readonly label: string;
}

export type RequestChannel =
  | "context"
  | "packages"
  | "transports"
  | "local"
  | "localList"
  | "approvals"
  | "collisions"
  | "operations"
  | "repository"
  | "inspector"
  | "diff"
  | "publish"
  | "table"
  | "prs";

export type OperationsTab = "catalog" | "plans" | "history" | "recovery" | "bridge";

export interface SapRepositorySearchEntryCache {
  readonly type: string;
  readonly name: string;
  readonly description?: string | undefined;
  readonly packageName?: string | undefined;
  readonly isLeaf?: boolean | undefined;
}

export interface SapRepositorySearchCache {
  readonly mask: string;
  readonly type: string;
  readonly typeGroup: "" | RepositoryTypeGroup;
  readonly query: string;
  readonly entries: readonly SapRepositorySearchEntryCache[];
  readonly limitReached: boolean;
  readonly offset: number;
}

export interface SapRepositoryCodeMatchCache {
  readonly objectType: string;
  readonly objectName: string;
  readonly line?: number | undefined;
  readonly lineNumber?: number | undefined;
  readonly text?: string | undefined;
}

export interface SapDiffFallback {
  readonly id: string;
  readonly message: string;
  readonly target?: { readonly type: string; readonly name: string } | undefined;
}

export interface SapRepositoryCodeSearchCache {
  readonly query: string;
  readonly packages: readonly string[];
  readonly userEditedPackages?: boolean | undefined;
  readonly regex: boolean;
  readonly limit: string;
  readonly searchedQuery: string;
  readonly matches: readonly SapRepositoryCodeMatchCache[];
  readonly skipped: readonly string[];
  readonly truncated: boolean;
}

export interface SapRepositoryWorkspaceState {
  readonly mode: "search" | "code";
  readonly readProfileId?: string | null | undefined;
  readonly search: SapRepositorySearchCache;
  readonly codeSearch: SapRepositoryCodeSearchCache;
}

function emptyRepositoryState(): SapRepositoryWorkspaceState {
  return {
    mode: "search",
    search: {
      mask: "",
      type: "all",
      typeGroup: "",
      query: "",
      entries: [],
      limitReached: false,
      offset: 0,
    },
    codeSearch: {
      query: "",
      packages: [],
      regex: false,
      limit: "150",
      searchedQuery: "",
      matches: [],
      skipped: [],
      truncated: false,
    },
  };
}

export type TerminalApprovalState =
  | "rejected"
  | "confirmed"
  | "dismissed"
  | "superseded"
  | "withdrawn"
  | "failed_preflight";

export function normalizeTerminalApprovalState(
  state: string | null | undefined,
): TerminalApprovalState | null {
  if (!state) return null;
  const normalized = state.trim().toLowerCase();
  if (normalized === "rejected") return "rejected";
  if (normalized === "confirmed") return "confirmed";
  if (normalized === "superseded") return "superseded";
  if (normalized === "withdrawn") return "withdrawn";
  if (normalized === "failed_preflight") return "failed_preflight";
  if (
    normalized === "dismissed" ||
    normalized === "cancelled" ||
    normalized === "canceled" ||
    normalized === "expired"
  ) {
    return "dismissed";
  }
  return null;
}

export interface WorkspaceSapSlice {
  readonly workspaceId: string;
  /**
   * Bumped on every switch away from or into this workspace id, and on binding
   * changes, so an A -> B -> A round trip invalidates an in-flight A request.
   */
  readonly generation: number;
  readonly loadingContext: boolean;
  readonly contextError: string;
  readonly workspace: Workspace | null;
  readonly attachable: AttachableWorktree | null;
  readonly canOperate: boolean;
  readonly activeSurface: SapSurfaceMode;
  readonly navStack: readonly SapNavEntry[];
  readonly navigationHistory: SapNavigationHistoryState;
  readonly pendingNavigationScroll: {
    readonly entryId: string;
    readonly scrollTop: number;
  } | null;
  readonly worktreeTab: MainTab;
  readonly worktreeObjectFilter: string;
  readonly worktreeOnlyChanged: boolean;
  readonly operationsInitialTab: OperationsTab;
  readonly repositoryInitialQuery: string;
  readonly repositoryState: SapRepositoryWorkspaceState;
  readonly inspectObjectTarget: { readonly type: string; readonly name: string } | null;
  readonly collisions: readonly Collision[];
  readonly newFileCount: number | null;
  readonly activeAgentRequests: number;
  readonly unresolvedTransportCreation: number;
  readonly reportedPendingApprovals: number | null;
  readonly unresolvedPlans: readonly Plan[];
  readonly orphanedRecoveryPlans: readonly RecoveryPlan[];
  readonly confirmedPublicationCount: number;
  readonly settledApprovalIds: readonly string[];
  readonly settledApprovalStates: Readonly<Record<string, TerminalApprovalState>>;
  readonly terminalPlansById: Readonly<Record<string, Plan>>;
  readonly activeDiff: DiffSnapshotPayload | null;
  readonly diffHistoryByKey: Readonly<Record<string, DiffSnapshotPayload>>;
  readonly diffFallback: SapDiffFallback | null;
  readonly openViews: Readonly<Record<string, SapOpenedView>>;
  readonly lastOpenedViewKey: string | null;
  readonly lastAgentAction?: SapUiModelContext["lastAction"];
}

export interface GuardedRunContext {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}

export interface SapStatusPatch {
  readonly pendingApprovals?: number | undefined;
  readonly activeAgentRequests?: number | undefined;
  readonly unresolvedTransportCreation?: number | undefined;
  readonly canOperate?: boolean | undefined;
}

export const SAP_UI_PREFERENCES_STORAGE_KEY = "sap-ade:ui-preferences";
export const SAP_WORKFLOW_SETTINGS_STORAGE_KEY = "sap-ade:workflow-settings";

export const DEFAULT_SAP_UI_PREFERENCES: SapUiPreferences = {
  diffLayout: "unified",
  se16RowLimit: 50,
  collapsePublicationSteps: true,
};

export const DEFAULT_SAP_WORKFLOW_SETTINGS: SapWorkflowSettings = {
  atcGateMode: "block",
  atcGateThreshold: "p1",
  atcGateAction: "block",
  atcCheckVariant: "",
  architectureRulesEnabled: true,
  architectureRulesPath: "sap-architecture.json",
  abapUnitGateMode: "warn",
  autoGroupEnabled: true,
  autoGroupMode: "jira_cts",
  autoSettleTrigger: "off",
  autoSettleAction: "settle_archive",
  agentSyncEnabled: true,
  concurrentEditMode: "pause_warn",
};

function normalizeUiPreferences(raw: unknown): SapUiPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_SAP_UI_PREFERENCES;
  const record = raw as Readonly<Record<string, unknown>>;
  const diffLayout = record.diffLayout === "split" ? "split" : "unified";
  const limit = Number(record.se16RowLimit);
  const se16RowLimit = limit === 50 || limit === 100 || limit === 200 || limit === 500 ? limit : 50;
  const collapsePublicationSteps =
    typeof record.collapsePublicationSteps === "boolean"
      ? record.collapsePublicationSteps
      : DEFAULT_SAP_UI_PREFERENCES.collapsePublicationSteps;
  return { diffLayout, se16RowLimit, collapsePublicationSteps };
}

function normalizeWorkflowSettings(
  raw: unknown,
  fallback: SapWorkflowSettings = DEFAULT_SAP_WORKFLOW_SETTINGS,
): SapWorkflowSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return fallback;
  const record = raw as Readonly<Record<string, unknown>>;
  const atcPolicy = resolveAtcGatePolicy(record, fallback);
  return {
    atcGateMode: atcPolicy.atcGateMode,
    atcGateThreshold: atcPolicy.atcGateThreshold,
    atcGateAction: atcPolicy.atcGateAction,
    atcCheckVariant:
      typeof record.atcCheckVariant === "string"
        ? record.atcCheckVariant.trim()
        : fallback.atcCheckVariant,
    architectureRulesEnabled:
      typeof record.architectureRulesEnabled === "boolean"
        ? record.architectureRulesEnabled
        : fallback.architectureRulesEnabled,
    architectureRulesPath:
      typeof record.architectureRulesPath === "string" && record.architectureRulesPath.trim()
        ? record.architectureRulesPath.trim()
        : fallback.architectureRulesPath,
    abapUnitGateMode:
      record.abapUnitGateMode === "off" ||
      record.abapUnitGateMode === "warn" ||
      record.abapUnitGateMode === "block"
        ? record.abapUnitGateMode
        : fallback.abapUnitGateMode,
    autoGroupEnabled:
      typeof record.autoGroupEnabled === "boolean"
        ? record.autoGroupEnabled
        : fallback.autoGroupEnabled,
    autoGroupMode:
      record.autoGroupMode === "jira_cts" ||
      record.autoGroupMode === "jira" ||
      record.autoGroupMode === "cts" ||
      record.autoGroupMode === "off"
        ? record.autoGroupMode
        : fallback.autoGroupMode,
    autoSettleTrigger:
      record.autoSettleTrigger === "off" ||
      record.autoSettleTrigger === "after_test" ||
      record.autoSettleTrigger === "after_prod"
        ? record.autoSettleTrigger
        : fallback.autoSettleTrigger,
    autoSettleAction:
      record.autoSettleAction === "settle" || record.autoSettleAction === "settle_archive"
        ? record.autoSettleAction
        : fallback.autoSettleAction,
    agentSyncEnabled:
      typeof record.agentSyncEnabled === "boolean"
        ? record.agentSyncEnabled
        : fallback.agentSyncEnabled,
    concurrentEditMode:
      record.concurrentEditMode === "pause_warn" ||
      record.concurrentEditMode === "warn_only" ||
      record.concurrentEditMode === "off"
        ? record.concurrentEditMode
        : fallback.concurrentEditMode,
  };
}

function readStoredUiPreferences(): SapUiPreferences {
  if (typeof globalThis.localStorage === "undefined") return DEFAULT_SAP_UI_PREFERENCES;
  try {
    const raw = globalThis.localStorage.getItem(SAP_UI_PREFERENCES_STORAGE_KEY);
    return raw ? normalizeUiPreferences(JSON.parse(raw)) : DEFAULT_SAP_UI_PREFERENCES;
  } catch {
    return DEFAULT_SAP_UI_PREFERENCES;
  }
}

function writeStoredUiPreferences(preferences: SapUiPreferences): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.setItem(SAP_UI_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

function readStoredWorkflowSettings(): SapWorkflowSettings {
  if (typeof globalThis.localStorage === "undefined") return DEFAULT_SAP_WORKFLOW_SETTINGS;
  try {
    const raw = globalThis.localStorage.getItem(SAP_WORKFLOW_SETTINGS_STORAGE_KEY);
    return raw ? normalizeWorkflowSettings(JSON.parse(raw)) : DEFAULT_SAP_WORKFLOW_SETTINGS;
  } catch {
    return DEFAULT_SAP_WORKFLOW_SETTINGS;
  }
}

function writeStoredWorkflowSettings(settings: SapWorkflowSettings): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.setItem(SAP_WORKFLOW_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
}

export interface SapStoreEnvironmentScope {
  readonly environmentId?: string | undefined;
}

export interface SapStoreState {
  readonly activeWorkspaceId: string | null;
  readonly byWorkspaceId: Readonly<Record<string, WorkspaceSapSlice>>;
  /** Global SAP Pull Requests keyed by `sapPrStoreKey(repository, number, environmentId?)` (survives tab unmount). */
  readonly sapPrByKey: Readonly<Record<string, SapPullRequest>>;
  /** Pending inline review comment drafts keyed by `buildSapPrReviewDraftKey(...)` (isolated per PR, survives tab switch). */
  readonly sapPrReviewDraftsByKey: Readonly<Record<string, readonly SapPrReviewDraftComment[]>>;
  /** Global SAP background jobs keyed by `sapJobStoreKey(job.id, environmentId?)` (survives tab unmount). */
  readonly jobsById: Readonly<Record<string, SapBackgroundJob>>;
  readonly agentDeliveryMode: SapAgentDeliveryMode;
  readonly autoNotifyChat: boolean;
  readonly uiPreferences: SapUiPreferences;
  readonly workflowSettings: SapWorkflowSettings;
  addSapPrReviewDraft(
    prKey: string,
    draft: Omit<SapPrReviewDraftComment, "id"> & { readonly id?: string | undefined },
  ): SapPrReviewDraftComment;
  updateSapPrReviewDraft(prKey: string, draftId: string, body: string): void;
  removeSapPrReviewDraft(prKey: string, draftId: string): void;
  removeSapPrReviewDrafts(prKey: string, draftIds: readonly string[]): void;
  clearSapPrReviewDrafts(prKey: string): void;
  hydratePrs(
    prs: readonly SapPullRequest[],
    scope?: {
      readonly environmentId?: string | undefined;
      readonly workspaceId?: string | undefined;
      readonly repository?: string | undefined;
    },
  ): void;
  hydrateJobs(jobs: readonly SapBackgroundJob[], scope?: SapStoreEnvironmentScope): void;
  applyPrEvent(event: SapPrChangedEvent & SapStoreEnvironmentScope): void;
  applyJobEvent(event: SapJobChangedEvent & SapStoreEnvironmentScope): void;
  applyMergeProgressEvent(event: SapPrMergeProgressEvent & SapStoreEnvironmentScope): void;
  setAgentDeliveryMode(mode: SapAgentDeliveryMode): void;
  setAutoNotifyChat(enabled: boolean): void;
  setUiPreferences(patch: Partial<SapUiPreferences>): void;
  setWorkflowSettings(patch: Partial<SapWorkflowSettings>): void;
  recordLastAgentAction(
    workspaceId: string,
    action: NonNullable<SapUiModelContext["lastAction"]>,
  ): void;
  setActiveWorkspace(workspaceId: string | null): void;
  runGuarded<T>(
    workspaceId: string,
    channel: RequestChannel,
    task: (ctx: GuardedRunContext) => Promise<T>,
  ): Promise<T | undefined>;
  loadWorkspaceContext(
    client: SapApiClient,
    workspaceId: string,
    hints?: SapContextRequest | undefined,
    channel?: RequestChannel | undefined,
  ): Promise<void>;
  setSurface(workspaceId: string, surface: SapSurfaceMode): void;
  navigateWorktreeTab(
    workspaceId: string,
    tab: MainTab,
    objectFilter?: string | undefined,
    opts?: { readonly onlyChanged?: boolean | undefined },
  ): void;
  setWorktreeOnlyChanged(workspaceId: string, onlyChanged: boolean): void;
  navigateOperations(workspaceId: string, tab?: OperationsTab | undefined): void;
  navigateRepository(
    workspaceId: string,
    opts?: {
      readonly query?: string | undefined;
      readonly inspectObject?: { readonly type: string; readonly name: string } | null | undefined;
      readonly readProfileId?: string | null | undefined;
    },
  ): void;
  openDiff(
    workspaceId: string,
    payload: DiffSnapshotPayload,
    opts?: { readonly originEntry?: SapNavigationEntryInput | undefined },
  ): void;
  openDiffFallback(
    workspaceId: string,
    fallback: SapDiffFallback,
    opts?: { readonly originEntry?: SapNavigationEntryInput | undefined },
  ): void;
  restoreNavigationSurface(workspaceId: string, snapshot: SapNavigationSurfaceSnapshot): void;
  restoreNavigationDiff(workspaceId: string, diffKey?: string | undefined): void;
  clearDiff(workspaceId: string): void;
  clearDiffApproval(workspaceId: string, approvalId: string): void;
  openSapView(
    workspaceId: string,
    input: SapOpenViewInput,
    opts?: {
      readonly silent?: boolean | undefined;
      readonly skipHistory?: boolean | undefined;
    },
  ): SapOpenedView | null;
  closeSapView(workspaceId: string, viewKey: string): void;
  closeAllSapViews(workspaceId: string): void;
  subscribeViewOpen(
    listener: (event: { readonly workspaceId: string; readonly view: SapOpenedView }) => void,
  ): () => void;
  openInspector(
    workspaceId: string,
    document: InspectorViewDocument,
    opts?: { readonly skipHistory?: boolean | undefined },
  ): SapOpenedView | null;
  closeInspector(workspaceId: string, viewKey?: string | undefined): void;
  openTable(
    workspaceId: string,
    document: TableViewDocument,
    opts?: { readonly skipHistory?: boolean | undefined },
  ): SapOpenedView | null;
  closeTable(workspaceId: string, viewKey?: string | undefined): void;
  openDdicDefinition(
    workspaceId: string,
    target: { readonly type: string; readonly name: string },
    opts?: {
      readonly profileId?: string | null | undefined;
      readonly initialDetails?: SapObjectDetails | undefined;
      readonly skipHistory?: boolean | undefined;
    },
  ): SapOpenedView | null;
  openDumpsList(
    workspaceId: string,
    opts?: {
      readonly date?: string | undefined;
      readonly program?: string | undefined;
      readonly user?: string | undefined;
      readonly profileId?: string | null | undefined;
    },
  ): SapOpenedView | null;
  openDump(
    workspaceId: string,
    target: {
      readonly date: string;
      readonly time: string;
      readonly user: string;
      readonly runtimeError?: string | undefined;
      readonly profileId?: string | null | undefined;
    },
  ): SapOpenedView | null;
  openAtc(workspaceId: string, target: SapAtcOpenTarget): SapOpenedView | null;
  openTransport(workspaceId: string, target: SapTransportOpenTarget): SapOpenedView | null;
  goBack(workspaceId: string): void;
  pushNavigationHistory(workspaceId: string, entry: SapNavigationEntryInput): void;
  navigateHistoryBack(workspaceId: string): SapNavigationEntry | null;
  navigateHistoryForward(workspaceId: string): SapNavigationEntry | null;
  updateNavigationScroll(workspaceId: string, scrollTop: number): void;
  consumePendingNavigationScroll(workspaceId: string, entryId?: string | undefined): number | null;
  setHistoryTarget(
    workspaceId: string,
    target: { readonly type: string; readonly name: string } | null,
    profileId?: string | null | undefined,
  ): SapOpenedView | null;
  patchRepositoryState(
    workspaceId: string,
    patch: {
      readonly mode?: "search" | "code" | undefined;
      readonly readProfileId?: string | null | undefined;
      readonly search?: Partial<SapRepositorySearchCache> | undefined;
      readonly codeSearch?: Partial<SapRepositoryCodeSearchCache> | undefined;
    },
  ): void;
  applyStatusPatch(workspaceId: string, patch: SapStatusPatch): void;
  markApprovalSettled(workspaceId: string, id: string, state?: string | undefined): void;
  patchWorkspaceMetrics(
    workspaceId: string,
    patch: Partial<
      Pick<
        WorkspaceSapSlice,
        | "newFileCount"
        | "unresolvedPlans"
        | "orphanedRecoveryPlans"
        | "confirmedPublicationCount"
        | "collisions"
        | "activeAgentRequests"
        | "unresolvedTransportCreation"
        | "reportedPendingApprovals"
        | "canOperate"
      >
    >,
  ): void;
  applyWorkspaceMutation(
    workspaceId: string,
    workspace: Workspace | null,
    attachable?: AttachableWorktree | null | undefined,
  ): void;
  disposeWorkspace(workspaceId: string): void;
}

function emptySlice(workspaceId: string): WorkspaceSapSlice {
  return {
    workspaceId,
    generation: 0,
    loadingContext: false,
    contextError: "",
    workspace: null,
    attachable: null,
    canOperate: false,
    activeSurface: "worktree",
    navStack: [],
    navigationHistory: createEmptyNavigationHistory(),
    pendingNavigationScroll: null,
    worktreeTab: "objects",
    worktreeObjectFilter: "",
    worktreeOnlyChanged: false,
    operationsInitialTab: "catalog",
    repositoryInitialQuery: "",
    repositoryState: emptyRepositoryState(),
    inspectObjectTarget: null,
    collisions: [],
    newFileCount: null,
    activeAgentRequests: 0,
    unresolvedTransportCreation: 0,
    reportedPendingApprovals: null,
    unresolvedPlans: [],
    orphanedRecoveryPlans: [],
    confirmedPublicationCount: 0,
    settledApprovalIds: [],
    settledApprovalStates: {},
    terminalPlansById: {},
    activeDiff: null,
    diffHistoryByKey: {},
    diffFallback: null,
    openViews: {},
    lastOpenedViewKey: null,
  };
}

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProfileObject(value: unknown): value is Workspace["profile"] {
  if (!isRecordObject(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.system === "string" &&
    typeof value.client === "string"
  );
}

function isBoundWorkspace(value: unknown): value is Workspace {
  if (!isRecordObject(value)) return false;
  return (
    typeof value.workspaceId === "string" &&
    value.workspaceId.length > 0 &&
    isProfileObject(value.profile) &&
    Array.isArray(value.transports)
  );
}

function toAttachableWorktree(
  value: unknown,
  fallbackWorkspaceId?: string,
): AttachableWorktree | null {
  if (!isRecordObject(value)) return null;
  const workspaceId =
    typeof value.workspaceId === "string" && value.workspaceId.length > 0
      ? value.workspaceId
      : typeof value.id === "string" && value.id.length > 0
        ? value.id
        : fallbackWorkspaceId;
  if (!workspaceId) return null;
  const name =
    typeof value.name === "string" && value.name.length > 0 ? value.name : "Текущее worktree";
  const branch = typeof value.branch === "string" ? value.branch : "";
  return { workspaceId, name, branch };
}

export function normalizeContextPayload(raw: unknown): SapContextResult {
  if (!isRecordObject(raw)) {
    return { workspace: null, attachable: null, canOperate: true };
  }
  const record = raw;

  const canOperate = typeof record.canOperate === "boolean" ? record.canOperate : true;
  const pendingApprovals =
    typeof record.pendingApprovals === "number" ? record.pendingApprovals : undefined;
  const collisions = Array.isArray(record.collisions)
    ? (record.collisions as readonly Collision[])
    : undefined;
  const unresolvedPlans = Array.isArray(record.unresolvedPlans)
    ? (record.unresolvedPlans as readonly Plan[])
    : undefined;
  const orphanedRecoveryPlans = Array.isArray(record.orphanedRecoveryPlans)
    ? (record.orphanedRecoveryPlans as readonly RecoveryPlan[])
    : undefined;

  const extraMetrics = (ws: Workspace | null) => ({
    canOperate,
    pendingApprovals,
    activeAgentRequests:
      typeof record.activeAgentRequests === "number"
        ? record.activeAgentRequests
        : ws && Array.isArray(ws.agentRequests)
          ? ws.agentRequests.length
          : undefined,
    unresolvedTransportCreation:
      typeof record.unresolvedTransportCreation === "number"
        ? record.unresolvedTransportCreation
        : ws
          ? ws.transportCreation &&
            !(ws.agentRequests ?? []).some(
              (request) => request.id === ws.transportCreation?.requestId,
            )
            ? 1
            : 0
          : undefined,
    collisions,
    unresolvedPlans,
    orphanedRecoveryPlans,
  });

  if (isBoundWorkspace(record.workspace)) {
    return {
      workspace: record.workspace,
      attachable: null,
      ...extraMetrics(record.workspace),
    };
  }

  // Handle both JS flat Workspace and Go bound format (`bound: true`, top-level profile/transports,
  // alongside metadata `workspace: { id, name, path, branch }`).
  if (
    record.bound !== false &&
    typeof record.workspaceId === "string" &&
    record.workspaceId.length > 0 &&
    isProfileObject(record.profile) &&
    (Array.isArray(record.transports) || record.bound === true)
  ) {
    const nestedWorkspace = isRecordObject(record.workspace) ? record.workspace : undefined;
    const issues = Array.isArray(record.issues)
      ? record.issues
      : Array.isArray(nestedWorkspace?.issues)
        ? nestedWorkspace.issues
        : undefined;
    const workspace: Workspace & { readonly issues?: readonly unknown[] } = {
      workspaceId: record.workspaceId,
      profile: record.profile,
      transports: Array.isArray(record.transports) ? (record.transports as readonly string[]) : [],
      ...(isRecordObject(record.baselines)
        ? { baselines: record.baselines as Workspace["baselines"] }
        : {}),
      ...(isRecordObject(record.transportCreation)
        ? {
            transportCreation:
              record.transportCreation as unknown as Workspace["transportCreation"],
          }
        : {}),
      ...(Array.isArray(record.agentRequests)
        ? { agentRequests: record.agentRequests as Workspace["agentRequests"] }
        : {}),
      ...(issues !== undefined ? { issues } : {}),
    };
    return {
      workspace,
      attachable: null,
      ...extraMetrics(workspace),
    };
  }

  const topLevelWorkspaceId =
    typeof record.workspaceId === "string" && record.workspaceId.length > 0
      ? record.workspaceId
      : undefined;

  if (isRecordObject(record.attachable)) {
    return {
      workspace: null,
      attachable: toAttachableWorktree(record.attachable, topLevelWorkspaceId),
      ...extraMetrics(null),
    };
  }

  if (isRecordObject(record.workspace)) {
    return {
      workspace: null,
      attachable: toAttachableWorktree(record.workspace, topLevelWorkspaceId),
      ...extraMetrics(null),
    };
  }

  if (topLevelWorkspaceId !== undefined) {
    return {
      workspace: null,
      attachable: toAttachableWorktree(record, topLevelWorkspaceId),
      ...extraMetrics(null),
    };
  }

  return {
    workspace: null,
    attachable: null,
    ...extraMetrics(null),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Не удалось загрузить маршрут SAP.";
}

const MAX_NAV_STACK = 16;
const MAX_DIFF_HISTORY_CACHE = 8;

function cacheDiffPayload(
  cache: Readonly<Record<string, DiffSnapshotPayload>>,
  key: string,
  payload: DiffSnapshotPayload,
): Readonly<Record<string, DiffSnapshotPayload>> {
  const next: Record<string, DiffSnapshotPayload> = {};
  for (const [existingKey, existingValue] of Object.entries(cache)) {
    if (existingKey !== key) {
      next[existingKey] = existingValue;
    }
  }
  next[key] = payload;
  const keys = Object.keys(next);
  if (keys.length <= MAX_DIFF_HISTORY_CACHE) {
    return next;
  }
  const trimmed: Record<string, DiffSnapshotPayload> = {};
  for (const keepKey of keys.slice(keys.length - MAX_DIFF_HISTORY_CACHE)) {
    const value = next[keepKey];
    if (value) trimmed[keepKey] = value;
  }
  return trimmed;
}

function surfaceNavigationEntryForSlice(
  slice: Pick<
    WorkspaceSapSlice,
    | "activeSurface"
    | "worktreeTab"
    | "worktreeObjectFilter"
    | "worktreeOnlyChanged"
    | "operationsInitialTab"
  >,
): SapNavigationEntryInput | null {
  if (slice.activeSurface === "worktree") {
    const tab = normalizeWorktreeTab(slice.worktreeTab);
    return {
      kind: "surface",
      label: worktreeTabLabel(tab),
      surface: {
        surface: "worktree",
        worktreeTab: tab,
        ...(slice.worktreeObjectFilter.trim()
          ? { worktreeObjectFilter: slice.worktreeObjectFilter.trim() }
          : {}),
        worktreeOnlyChanged: slice.worktreeOnlyChanged,
      },
    };
  }
  if (slice.activeSurface === "repository") {
    return {
      kind: "surface",
      label: "Репозиторий",
      surface: { surface: "repository" },
    };
  }
  if (slice.activeSurface === "operations") {
    return {
      kind: "surface",
      label: "Операции",
      surface: {
        surface: "operations",
        operationsInitialTab: slice.operationsInitialTab,
      },
    };
  }
  return null;
}

function diffKeyForPayload(payload: DiffSnapshotPayload): string {
  const digest = payload.contentDigest?.trim();
  if (digest) return `digest:${digest}`;
  const files = Array.isArray(payload.files) ? payload.files : [];
  const rawText = typeof payload.rawText === "string" ? payload.rawText : "";
  const parts = [
    payload.viewId?.trim(),
    payload.token?.trim(),
    payload.reviewDigest?.trim(),
    payload.approval?.id?.trim(),
    payload.target?.type?.trim().toUpperCase(),
    payload.target?.name?.trim().toUpperCase(),
    payload.title?.trim(),
    files[0]?.path?.trim(),
  ].filter((part): part is string => Boolean(part));
  const rawSuffix = `${rawText.length}:${rawText.slice(0, 80)}`;
  return parts.length > 0 ? `${parts.join("|")}|${rawSuffix}` : `raw:${rawSuffix}`;
}

function diffNavigationEntryForPayload(
  payload: DiffSnapshotPayload,
  diffKey: string,
): SapNavigationEntryInput {
  const files = Array.isArray(payload.files) ? payload.files : [];
  const rawText = typeof payload.rawText === "string" ? payload.rawText : "";
  let target = payload.target?.name?.trim() ? payload.target : undefined;
  let firstFileObject = files[0]?.object?.name?.trim() ? files[0]?.object : undefined;
  let title = payload.title?.trim() || undefined;
  let firstFilePath = files[0]?.path?.trim() || undefined;
  let fileCount = files.length;

  if (!target && !firstFileObject && !title && rawText) {
    try {
      const parsed = readDiffDocument(rawText);
      const parsedFiles = Array.isArray(parsed.files) ? parsed.files : [];
      if (parsed.target?.name?.trim()) target = parsed.target;
      if (parsedFiles[0]?.object?.name?.trim()) firstFileObject = parsedFiles[0]?.object;
      if (parsed.title?.trim()) title = parsed.title.trim();
      if (!firstFilePath && parsedFiles[0]?.path?.trim()) {
        firstFilePath = parsedFiles[0]?.path.trim();
      }
      if (fileCount === 0) fileCount = parsedFiles.length;
    } catch {
      // Ignore malformed diff text when deriving navigation metadata.
    }
  }

  const objectType = target?.type?.trim() || firstFileObject?.type?.trim() || undefined;
  const objectName = target?.name?.trim() || firstFileObject?.name?.trim() || undefined;
  const label =
    target?.name?.trim() ||
    (fileCount === 1 ? firstFileObject?.name?.trim() : undefined) ||
    title ||
    firstFileObject?.name?.trim() ||
    firstFilePath ||
    "Diff SAP";

  return {
    kind: "diff",
    diffKey,
    ...(objectType ? { objectType } : {}),
    ...(objectName ? { objectName } : {}),
    label,
  };
}

function worktreeTabLabel(tab: MainTab): string {
  switch (normalizeWorktreeTab(tab)) {
    case "transports":
      return "Транспорты";
    case "objects":
    default:
      return "Объекты";
  }
}

export function navEntryForSlice(slice: WorkspaceSapSlice): SapNavEntry {
  let label: string;
  switch (slice.activeSurface) {
    case "worktree":
      label = worktreeTabLabel(slice.worktreeTab);
      break;
    case "repository":
      label = "Репозиторий";
      break;
    case "diff":
      label = "Diff SAP";
      break;
    case "history":
      label = "История версий";
      break;
    case "operations":
      label = "Операции";
      break;
    default:
      label = "Worktree";
      break;
  }
  return {
    surface: slice.activeSurface,
    worktreeTab: slice.worktreeTab,
    worktreeObjectFilter: slice.worktreeObjectFilter,
    worktreeOnlyChanged: slice.worktreeOnlyChanged,
    label,
  };
}

function pushNavEntry(stack: readonly SapNavEntry[], entry: SapNavEntry): readonly SapNavEntry[] {
  const top = stack[stack.length - 1];
  if (
    top &&
    top.surface === entry.surface &&
    top.worktreeTab === entry.worktreeTab &&
    top.worktreeObjectFilter === entry.worktreeObjectFilter &&
    top.worktreeOnlyChanged === entry.worktreeOnlyChanged &&
    top.label === entry.label
  ) {
    return stack;
  }
  const next = [...stack, entry];
  return next.length > MAX_NAV_STACK ? next.slice(-MAX_NAV_STACK) : next;
}

function sameWorkspaceRoute(
  left: Workspace | null | undefined,
  right: Workspace | null | undefined,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.profile.id === right.profile.id &&
    left.profile.system === right.profile.system &&
    left.profile.client === right.profile.client
  );
}

export function createSapStore() {
  const channelControllers = new Map<string, AbortController>();
  const viewOpenListeners = new Set<
    (event: { readonly workspaceId: string; readonly view: SapOpenedView }) => void
  >();
  const abortWorkspaceChannels = (workspaceId: string): void => {
    const prefix = `${workspaceId}::`;
    for (const [key, controller] of channelControllers) {
      if (key.startsWith(prefix)) {
        controller.abort();
        channelControllers.delete(key);
      }
    }
  };

  return create<SapStoreState>()((set, get) => {
    const updateSlice = (
      workspaceId: string,
      update: (slice: WorkspaceSapSlice) => WorkspaceSapSlice,
    ): void => {
      set((state) => {
        const slice = state.byWorkspaceId[workspaceId];
        if (!slice) return state;
        const next = update(slice);
        if (next === slice) return state;
        return { ...state, byWorkspaceId: { ...state.byWorkspaceId, [workspaceId]: next } };
      });
    };

    const ensureAndUpdateSlice = (
      workspaceId: string,
      update: (slice: WorkspaceSapSlice) => WorkspaceSapSlice,
    ): void => {
      set((state) => {
        const slice = state.byWorkspaceId[workspaceId] ?? emptySlice(workspaceId);
        const next = update(slice);
        if (next === state.byWorkspaceId[workspaceId]) return state;
        return { ...state, byWorkspaceId: { ...state.byWorkspaceId, [workspaceId]: next } };
      });
    };

    const removeViewsMatching = (
      slice: WorkspaceSapSlice,
      shouldRemove: (key: string, view: SapOpenedView) => boolean,
    ): WorkspaceSapSlice => {
      let changed = false;
      const nextViews: Record<string, SapOpenedView> = {};
      for (const [key, view] of Object.entries(slice.openViews)) {
        if (shouldRemove(key, view)) {
          changed = true;
        } else {
          nextViews[key] = view;
        }
      }
      if (!changed) return slice;
      const remainingKeys = Object.keys(nextViews);
      const nextLastKey =
        slice.lastOpenedViewKey && nextViews[slice.lastOpenedViewKey]
          ? slice.lastOpenedViewKey
          : (remainingKeys[remainingKeys.length - 1] ?? null);
      return {
        ...slice,
        openViews: nextViews,
        lastOpenedViewKey: nextLastKey,
      };
    };

    const initialDeliveryMode = readAgentDeliveryModePreference();
    const initialUiPreferences = readStoredUiPreferences();
    const initialWorkflowSettings = readStoredWorkflowSettings();

    return {
      activeWorkspaceId: null,
      byWorkspaceId: {},
      sapPrByKey: {},
      sapPrReviewDraftsByKey: {},
      jobsById: {},
      agentDeliveryMode: initialDeliveryMode,
      autoNotifyChat: initialDeliveryMode !== "draft",
      uiPreferences: initialUiPreferences,
      workflowSettings: initialWorkflowSettings,

      addSapPrReviewDraft(prKey, draft) {
        const created: SapPrReviewDraftComment = {
          id: draft.id?.trim() || nextSapPrReviewDraftId(),
          path: draft.path,
          line: draft.line,
          side: draft.side,
          body: draft.body,
        };
        set((state) => ({
          sapPrReviewDraftsByKey: {
            ...state.sapPrReviewDraftsByKey,
            [prKey]: [
              ...(state.sapPrReviewDraftsByKey[prKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS),
              created,
            ],
          },
        }));
        return created;
      },

      updateSapPrReviewDraft(prKey, draftId, body) {
        set((state) => {
          const existing = state.sapPrReviewDraftsByKey[prKey];
          if (!existing || existing.length === 0) return state;
          let changed = false;
          const nextList = existing.map((item) => {
            if (item.id !== draftId || item.body === body) return item;
            changed = true;
            return { ...item, body };
          });
          if (!changed) return state;
          return {
            sapPrReviewDraftsByKey: {
              ...state.sapPrReviewDraftsByKey,
              [prKey]: nextList,
            },
          };
        });
      },

      removeSapPrReviewDraft(prKey, draftId) {
        set((state) => {
          const existing = state.sapPrReviewDraftsByKey[prKey];
          if (!existing || existing.length === 0) return state;
          const remaining = existing.filter((item) => item.id !== draftId);
          if (remaining.length === existing.length) return state;
          if (remaining.length > 0) {
            return {
              sapPrReviewDraftsByKey: {
                ...state.sapPrReviewDraftsByKey,
                [prKey]: remaining,
              },
            };
          }
          const { [prKey]: _removed, ...rest } = state.sapPrReviewDraftsByKey;
          return { sapPrReviewDraftsByKey: rest };
        });
      },

      removeSapPrReviewDrafts(prKey, draftIds) {
        if (draftIds.length === 0) return;
        const removedSet = new Set(draftIds);
        set((state) => {
          const existing = state.sapPrReviewDraftsByKey[prKey];
          if (!existing || existing.length === 0) return state;
          const remaining = existing.filter((item) => !removedSet.has(item.id));
          if (remaining.length === existing.length) return state;
          if (remaining.length > 0) {
            return {
              sapPrReviewDraftsByKey: {
                ...state.sapPrReviewDraftsByKey,
                [prKey]: remaining,
              },
            };
          }
          const { [prKey]: _removed, ...rest } = state.sapPrReviewDraftsByKey;
          return { sapPrReviewDraftsByKey: rest };
        });
      },

      clearSapPrReviewDrafts(prKey) {
        set((state) => {
          if (!(prKey in state.sapPrReviewDraftsByKey)) return state;
          const { [prKey]: _removed, ...rest } = state.sapPrReviewDraftsByKey;
          return { sapPrReviewDraftsByKey: rest };
        });
      },

      hydratePrs(prs, scope) {
        const scopedEnvironmentId = normalizeStoreEnvironmentId(scope?.environmentId);
        const scopedWorkspaceId = scope?.workspaceId?.trim() || undefined;
        if (prs.length === 0 && !scopedWorkspaceId) return;
        set((state) => {
          let changed = false;
          const nextByKey: Record<string, SapPullRequest> = { ...state.sapPrByKey };
          const incomingKeys = new Set<string>();
          for (const pr of prs) {
            const key = sapPrStoreKeyForPr(pr, scopedEnvironmentId);
            incomingKeys.add(key);
            const existing = nextByKey[key];
            if (existing && isTimestampStrictlyNewer(existing.updatedAt, pr.updatedAt)) {
              continue;
            }
            const activeJobKey = existing?.activeJobId
              ? sapJobStoreKey(existing.activeJobId, scopedEnvironmentId)
              : undefined;
            const preserveLiveJob =
              existing &&
              !isTimestampStrictlyNewer(pr.updatedAt, existing.updatedAt) &&
              existing.activeJobId &&
              !pr.activeJobId &&
              activeJobKey !== undefined &&
              isActiveJobState(state.jobsById[activeJobKey]?.state);
            nextByKey[key] = preserveLiveJob
              ? {
                  ...pr,
                  activeJobId: existing.activeJobId,
                  ...(existing.mergeJob && !pr.mergeJob ? { mergeJob: existing.mergeJob } : {}),
                }
              : pr;
            changed = true;
          }
          if (scopedWorkspaceId) {
            for (const [key, existing] of Object.entries(nextByKey)) {
              const keyEnvId = extractSapStoreKeyEnvironmentId(key);
              const inScope = scopedEnvironmentId
                ? keyEnvId === scopedEnvironmentId
                : keyEnvId === null;
              if (inScope && existing.workspaceId === scopedWorkspaceId && !incomingKeys.has(key)) {
                delete nextByKey[key];
                changed = true;
              }
            }
          }
          return changed ? { ...state, sapPrByKey: nextByKey } : state;
        });
      },

      hydrateJobs(jobs, scope) {
        if (jobs.length === 0) return;
        const scopedEnvironmentId = normalizeStoreEnvironmentId(scope?.environmentId);
        set((state) => {
          let changed = false;
          const nextJobs: Record<string, SapBackgroundJob> = { ...state.jobsById };
          for (const job of jobs) {
            if (!job.id) continue;
            const jobKey = sapJobStoreKey(job.id, scopedEnvironmentId);
            const existing = nextJobs[jobKey];
            if (existing) {
              const existingTerminal = isTerminalJobState(existing.state);
              const incomingTerminal = isTerminalJobState(job.state);
              if (existingTerminal && !incomingTerminal) continue;
              if (
                !(incomingTerminal && !existingTerminal) &&
                isTimestampStrictlyNewer(existing.updatedAt, job.updatedAt)
              ) {
                continue;
              }
            }
            nextJobs[jobKey] = job;
            changed = true;
          }
          return changed ? { ...state, jobsById: nextJobs } : state;
        });
      },

      applyPrEvent(event) {
        const scopedEnvironmentId = normalizeStoreEnvironmentId(event.environmentId);
        set((state) => {
          if (event.pr) {
            const key = sapPrStoreKeyForPr(event.pr, scopedEnvironmentId);
            const existing = state.sapPrByKey[key];
            if (existing && isTimestampStrictlyNewer(existing.updatedAt, event.pr.updatedAt)) {
              return state;
            }
            return {
              ...state,
              sapPrByKey: {
                ...state.sapPrByKey,
                [key]: event.pr,
              },
            };
          }
          const matchedKey = findPrKeyByIdOrNumber(state.sapPrByKey, {
            environmentId: scopedEnvironmentId,
            prId: event.prId,
            prNumber: event.prNumber,
            workspaceId: event.workspaceId,
          });
          if (!matchedKey || !event.state) return state;
          const existing = state.sapPrByKey[matchedKey];
          if (!existing || existing.state === event.state) return state;
          return {
            ...state,
            sapPrByKey: {
              ...state.sapPrByKey,
              [matchedKey]: {
                ...existing,
                state: event.state,
              },
            },
          };
        });
      },

      applyJobEvent(event) {
        const job = event.job;
        if (!job?.id) return;
        const scopedEnvironmentId = normalizeStoreEnvironmentId(event.environmentId);
        const jobKey = sapJobStoreKey(job.id, scopedEnvironmentId);
        set((state) => {
          const existingJob = state.jobsById[jobKey];
          if (existingJob) {
            const existingTerminal = isTerminalJobState(existingJob.state);
            const incomingTerminal = isTerminalJobState(job.state);
            if (existingTerminal && !incomingTerminal) return state;
            if (
              !(incomingTerminal && !existingTerminal) &&
              isTimestampStrictlyNewer(existingJob.updatedAt, job.updatedAt)
            ) {
              return state;
            }
          }
          const nextJobsById = {
            ...state.jobsById,
            [jobKey]: job,
          };
          const matchedPrKey = findPrKeyByIdOrNumber(state.sapPrByKey, {
            environmentId: scopedEnvironmentId,
            prId: event.prId ?? job.prId,
            prNumber: event.prNumber ?? job.prNumber,
            workspaceId: event.workspaceId ?? job.workspaceId,
            profileId: job.profileId,
          });
          if (!matchedPrKey) {
            return { ...state, jobsById: nextJobsById };
          }
          const existingPr = state.sapPrByKey[matchedPrKey];
          if (!existingPr) {
            return { ...state, jobsById: nextJobsById };
          }
          const isRunning = isActiveJobState(job.state);
          const nextActiveJobId = isRunning
            ? job.id
            : existingPr.activeJobId === job.id
              ? undefined
              : existingPr.activeJobId;
          const nextMergeJob =
            job.kind === "pr_merge" || job.kind === "pr_reconcile"
              ? {
                  jobId: job.id,
                  commitOid: job.commitOid,
                  state: job.state,
                  phase: job.phase,
                  label: job.label,
                  completedSteps: job.completedSteps,
                  totalSteps: job.totalSteps,
                  pct: job.pct,
                  ...(job.resumeAttempt !== undefined ? { resumeAttempt: job.resumeAttempt } : {}),
                  ...(job.maxResumeAttempts !== undefined
                    ? { maxResumeAttempts: job.maxResumeAttempts }
                    : {}),
                  ...(job.createdTransport ? { createdTransport: job.createdTransport } : {}),
                  ...(existingPr.mergeJob?.jobId === job.id &&
                  existingPr.mergeJob.pendingTransportCreate !== undefined
                    ? { pendingTransportCreate: existingPr.mergeJob.pendingTransportCreate }
                    : {}),
                  ...(existingPr.mergeJob?.jobId === job.id &&
                  existingPr.mergeJob.transportCreateAttemptedAt !== undefined
                    ? {
                        transportCreateAttemptedAt: existingPr.mergeJob.transportCreateAttemptedAt,
                      }
                    : {}),
                  startedAt: job.startedAt,
                  ...(job.finishedAt ? { finishedAt: job.finishedAt } : {}),
                  ...(job.errorCode ? { errorCode: job.errorCode } : {}),
                  ...(job.errorMessage ? { errorMessage: job.errorMessage } : {}),
                }
              : existingPr.mergeJob;
          return {
            ...state,
            jobsById: nextJobsById,
            sapPrByKey: {
              ...state.sapPrByKey,
              [matchedPrKey]: {
                ...existingPr,
                activeJobId: nextActiveJobId,
                ...(nextMergeJob ? { mergeJob: nextMergeJob } : {}),
                ...(job.createdTransport && !existingPr.resolvedTransport
                  ? { resolvedTransport: job.createdTransport }
                  : {}),
              },
            },
          };
        });
      },

      applyMergeProgressEvent(event) {
        if (!event.jobId || !event.prId) return;
        const scopedEnvironmentId = normalizeStoreEnvironmentId(event.environmentId);
        const jobKey = sapJobStoreKey(event.jobId, scopedEnvironmentId);
        set((state) => {
          const existingJob = state.jobsById[jobKey];
          if (
            existingJob &&
            isTerminalJobState(existingJob.state) &&
            !isTerminalJobState(event.state)
          ) {
            return state;
          }
          const mergedJob: SapBackgroundJob = {
            id: event.jobId,
            kind: existingJob?.kind ?? "pr_merge",
            workspaceId: event.workspaceId ?? existingJob?.workspaceId ?? "",
            profileId: existingJob?.profileId ?? "",
            prId: event.prId,
            prNumber: event.prNumber ?? existingJob?.prNumber ?? 0,
            commitOid: existingJob?.commitOid ?? "",
            state: event.state,
            phase: event.progress.phase,
            label: event.progress.label,
            completedSteps: event.progress.completedSteps,
            totalSteps: event.progress.totalSteps,
            pct: event.progress.pct,
            ...(event.progress.stepStates
              ? { stepStates: event.progress.stepStates }
              : existingJob?.stepStates
                ? { stepStates: existingJob.stepStates }
                : {}),
            ...(existingJob?.resumeAttempt !== undefined
              ? { resumeAttempt: existingJob.resumeAttempt }
              : {}),
            ...(existingJob?.maxResumeAttempts !== undefined
              ? { maxResumeAttempts: existingJob.maxResumeAttempts }
              : {}),
            ...(existingJob?.createdTransport
              ? { createdTransport: existingJob.createdTransport }
              : {}),
            startedAt: existingJob?.startedAt ?? "",
            // Never stamp client wall-clock into updatedAt so authoritative server timestamps always win.
            updatedAt: existingJob?.updatedAt ?? "",
          };
          const nextJobsById = {
            ...state.jobsById,
            [jobKey]: mergedJob,
          };
          const matchedPrKey = findPrKeyByIdOrNumber(state.sapPrByKey, {
            environmentId: scopedEnvironmentId,
            prId: event.prId,
            prNumber: event.prNumber,
            workspaceId: event.workspaceId,
          });
          if (!matchedPrKey) {
            return { ...state, jobsById: nextJobsById };
          }
          const existingPr = state.sapPrByKey[matchedPrKey];
          if (!existingPr) {
            return { ...state, jobsById: nextJobsById };
          }
          const isRunning = isActiveJobState(event.state);
          return {
            ...state,
            jobsById: nextJobsById,
            sapPrByKey: {
              ...state.sapPrByKey,
              [matchedPrKey]: {
                ...existingPr,
                activeJobId: isRunning
                  ? event.jobId
                  : existingPr.activeJobId === event.jobId
                    ? undefined
                    : existingPr.activeJobId,
                mergeJob: {
                  ...existingPr.mergeJob,
                  jobId: event.jobId,
                  state: event.state,
                  phase: event.progress.phase,
                  label: event.progress.label,
                  completedSteps: event.progress.completedSteps,
                  totalSteps: event.progress.totalSteps,
                  pct: event.progress.pct,
                },
              },
            },
          };
        });
      },

      setAgentDeliveryMode(mode) {
        writeAgentDeliveryModePreference(mode);
        const autoNotifyChat = mode !== "draft";
        set((state) =>
          state.agentDeliveryMode === mode && state.autoNotifyChat === autoNotifyChat
            ? state
            : { ...state, agentDeliveryMode: mode, autoNotifyChat },
        );
      },

      setAutoNotifyChat(enabled) {
        const nextMode: SapAgentDeliveryMode = enabled ? "immediate" : "draft";
        writeAgentDeliveryModePreference(nextMode);
        set((state) =>
          state.autoNotifyChat === enabled && state.agentDeliveryMode === nextMode
            ? state
            : { ...state, autoNotifyChat: enabled, agentDeliveryMode: nextMode },
        );
      },

      setUiPreferences(patch) {
        set((state) => {
          const next = normalizeUiPreferences({ ...state.uiPreferences, ...patch });
          writeStoredUiPreferences(next);
          return { ...state, uiPreferences: next };
        });
      },

      setWorkflowSettings(patch) {
        set((state) => {
          const next = normalizeWorkflowSettings(patch, state.workflowSettings);
          writeStoredWorkflowSettings(next);
          const nextDeliveryMode: SapAgentDeliveryMode =
            patch.agentSyncEnabled === undefined
              ? state.agentDeliveryMode
              : next.agentSyncEnabled
                ? "immediate"
                : "draft";
          if (patch.agentSyncEnabled !== undefined) {
            writeAgentDeliveryModePreference(nextDeliveryMode);
          }
          return {
            ...state,
            workflowSettings: next,
            agentDeliveryMode: nextDeliveryMode,
            autoNotifyChat: nextDeliveryMode !== "draft",
          };
        });
      },

      recordLastAgentAction(workspaceId, action) {
        if (!workspaceId) return;
        set((state) => {
          const slice = state.byWorkspaceId[workspaceId] ?? emptySlice(workspaceId);
          return {
            ...state,
            byWorkspaceId: {
              ...state.byWorkspaceId,
              [workspaceId]: { ...slice, lastAgentAction: action },
            },
          };
        });
      },

      setActiveWorkspace(workspaceId) {
        const previousId = get().activeWorkspaceId;
        if (previousId === workspaceId) return;
        if (previousId) abortWorkspaceChannels(previousId);
        set((state) => {
          const byWorkspaceId = { ...state.byWorkspaceId };
          if (previousId) {
            const previous = byWorkspaceId[previousId];
            if (previous) {
              byWorkspaceId[previousId] = {
                ...previous,
                generation: previous.generation + 1,
                loadingContext: false,
              };
            }
          }
          if (workspaceId) {
            const next = byWorkspaceId[workspaceId] ?? emptySlice(workspaceId);
            byWorkspaceId[workspaceId] = { ...next, generation: next.generation + 1 };
          }
          return { ...state, activeWorkspaceId: workspaceId, byWorkspaceId };
        });
      },

      async runGuarded(workspaceId, channel, task) {
        if (!get().byWorkspaceId[workspaceId]) {
          set((state) => ({
            ...state,
            byWorkspaceId: {
              ...state.byWorkspaceId,
              [workspaceId]: emptySlice(workspaceId),
            },
          }));
        }
        const key = `${workspaceId}::${channel}`;
        channelControllers.get(key)?.abort();
        const controller = new AbortController();
        channelControllers.set(key, controller);
        const capturedGeneration = get().byWorkspaceId[workspaceId]?.generation ?? 0;
        const isCurrent = () =>
          !controller.signal.aborted &&
          (get().byWorkspaceId[workspaceId]?.generation ?? 0) === capturedGeneration;
        try {
          return await task({ signal: controller.signal, isCurrent });
        } catch (error) {
          if (
            controller.signal.aborted ||
            (error instanceof DOMException && error.name === "AbortError")
          ) {
            return undefined;
          }
          throw error;
        } finally {
          if (channelControllers.get(key) === controller) channelControllers.delete(key);
        }
      },

      async loadWorkspaceContext(client, workspaceId, hints, channel = "context") {
        set((state) => {
          const slice = state.byWorkspaceId[workspaceId] ?? emptySlice(workspaceId);
          return {
            ...state,
            byWorkspaceId: {
              ...state.byWorkspaceId,
              [workspaceId]: { ...slice, loadingContext: true, contextError: "" },
            },
          };
        });
        await get().runGuarded(workspaceId, channel, async ({ signal, isCurrent }) => {
          try {
            const rawData = (await client.request("sap.context", hints ?? {}, {
              signal,
              caller: {
                surface: "panel",
                contributionId: "sap",
                workspaceId,
                ...(hints?.threadId ? { threadId: hints.threadId } : {}),
              },
            })) as unknown;
            if (!isCurrent()) return;
            const data = normalizeContextPayload(rawData);
            updateSlice(workspaceId, (slice) => ({
              ...slice,
              loadingContext: false,
              contextError: "",
              workspace: data.workspace,
              attachable: data.attachable,
              canOperate: data.canOperate,
              collisions: data.collisions ?? slice.collisions,
              newFileCount: slice.newFileCount,
              activeAgentRequests: data.activeAgentRequests ?? slice.activeAgentRequests,
              unresolvedTransportCreation:
                data.unresolvedTransportCreation ?? slice.unresolvedTransportCreation,
              reportedPendingApprovals:
                data.pendingApprovals !== undefined
                  ? data.pendingApprovals
                  : data.unresolvedPlans !== undefined
                    ? null
                    : slice.reportedPendingApprovals,
              unresolvedPlans: data.unresolvedPlans ?? slice.unresolvedPlans,
              orphanedRecoveryPlans: data.orphanedRecoveryPlans ?? slice.orphanedRecoveryPlans,
            }));
          } catch (error) {
            if (!isCurrent()) return;
            updateSlice(workspaceId, (slice) => ({
              ...slice,
              loadingContext: false,
              contextError: errorMessage(error),
            }));
          }
        });
      },

      setSurface(workspaceId, surface) {
        const resolved = surface === "operations" ? "worktree" : surface;
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: resolved,
          ...(resolved === "worktree" || resolved === "repository" ? { navStack: [] } : {}),
        }));
      },

      navigateWorktreeTab(workspaceId, tab, objectFilter, opts) {
        const resolvedTab: SapPanelTab = normalizeWorktreeTab(tab);
        updateSlice(workspaceId, (slice) => {
          const nextOnlyChanged =
            tab === "local"
              ? true
              : opts?.onlyChanged !== undefined
                ? opts.onlyChanged
                : slice.worktreeOnlyChanged;
          const nextFilter = objectFilter !== undefined ? objectFilter : slice.worktreeObjectFilter;
          let nextHistory = slice.navigationHistory;
          if (slice.activeSurface === "diff" && slice.navigationHistory.entries.length > 0) {
            const targetEntry = surfaceNavigationEntryForSlice({
              activeSurface: "worktree",
              worktreeTab: resolvedTab,
              worktreeObjectFilter: nextFilter,
              worktreeOnlyChanged: nextOnlyChanged,
              operationsInitialTab: slice.operationsInitialTab,
            });
            if (targetEntry) {
              nextHistory = pushNavigationEntry(nextHistory, targetEntry);
            }
          }
          return {
            ...slice,
            activeSurface: "worktree",
            lastOpenedViewKey: null,
            navStack: [],
            navigationHistory: nextHistory,
            worktreeTab: resolvedTab,
            worktreeOnlyChanged: nextOnlyChanged,
            ...(objectFilter !== undefined ? { worktreeObjectFilter: objectFilter } : {}),
          };
        });
      },

      setWorktreeOnlyChanged(workspaceId, onlyChanged) {
        updateSlice(workspaceId, (slice) =>
          slice.worktreeOnlyChanged === onlyChanged
            ? slice
            : { ...slice, worktreeOnlyChanged: onlyChanged },
        );
      },

      navigateOperations(workspaceId, tab) {
        updateSlice(workspaceId, (slice) => {
          const nextTab = normalizeWorktreeTab(slice.worktreeTab);
          let nextHistory = slice.navigationHistory;
          if (slice.activeSurface === "diff" && slice.navigationHistory.entries.length > 0) {
            const targetEntry = surfaceNavigationEntryForSlice({
              activeSurface: "worktree",
              worktreeTab: nextTab,
              worktreeObjectFilter: slice.worktreeObjectFilter,
              worktreeOnlyChanged: slice.worktreeOnlyChanged,
              operationsInitialTab: tab ?? slice.operationsInitialTab,
            });
            if (targetEntry) {
              nextHistory = pushNavigationEntry(nextHistory, targetEntry);
            }
          }
          return {
            ...slice,
            activeSurface: "worktree",
            worktreeTab: nextTab,
            lastOpenedViewKey: null,
            navStack: [],
            navigationHistory: nextHistory,
            ...(tab ? { operationsInitialTab: tab } : {}),
          };
        });
      },

      navigateRepository(workspaceId, opts) {
        updateSlice(workspaceId, (slice) => {
          let nextHistory = slice.navigationHistory;
          if (slice.activeSurface === "diff" && slice.navigationHistory.entries.length > 0) {
            const targetEntry = surfaceNavigationEntryForSlice({
              activeSurface: "repository",
              worktreeTab: slice.worktreeTab,
              worktreeObjectFilter: slice.worktreeObjectFilter,
              worktreeOnlyChanged: slice.worktreeOnlyChanged,
              operationsInitialTab: slice.operationsInitialTab,
            });
            if (targetEntry) {
              nextHistory = pushNavigationEntry(nextHistory, targetEntry);
            }
          }
          return {
            ...slice,
            activeSurface: "repository",
            lastOpenedViewKey: null,
            navigationHistory: nextHistory,
            ...(slice.activeSurface !== "repository"
              ? { navStack: pushNavEntry(slice.navStack, navEntryForSlice(slice)) }
              : {}),
            ...(opts?.query !== undefined ? { repositoryInitialQuery: opts.query } : {}),
            ...(opts && "inspectObject" in opts
              ? { inspectObjectTarget: opts.inspectObject ?? null }
              : {}),
            ...(opts && "readProfileId" in opts
              ? {
                  repositoryState: {
                    ...slice.repositoryState,
                    readProfileId: opts.readProfileId ?? null,
                  },
                }
              : {}),
          };
        });
      },

      openDiff(workspaceId, payload, opts) {
        updateSlice(workspaceId, (slice) => {
          let nextDiffCache = slice.diffHistoryByKey;
          let nextHistory = slice.navigationHistory;
          const prevDiffKey = slice.activeDiff ? diffKeyForPayload(slice.activeDiff) : null;
          if (slice.activeDiff && prevDiffKey) {
            nextDiffCache = cacheDiffPayload(nextDiffCache, prevDiffKey, slice.activeDiff);
          }
          if (opts?.originEntry) {
            nextHistory = pushNavigationEntry(nextHistory, opts.originEntry);
          } else if (slice.activeSurface !== "diff") {
            const originSurface = surfaceNavigationEntryForSlice(slice);
            if (originSurface) {
              nextHistory = pushNavigationEntry(nextHistory, originSurface);
            }
          } else if (nextHistory.entries.length === 0 && slice.activeDiff && prevDiffKey) {
            nextHistory = pushNavigationEntry(
              nextHistory,
              diffNavigationEntryForPayload(slice.activeDiff, prevDiffKey),
            );
          }
          const nextDiffKey = diffKeyForPayload(payload);
          nextDiffCache = cacheDiffPayload(nextDiffCache, nextDiffKey, payload);
          nextHistory = pushNavigationEntry(
            nextHistory,
            diffNavigationEntryForPayload(payload, nextDiffKey),
          );
          return {
            ...slice,
            activeSurface: "diff",
            lastOpenedViewKey: null,
            ...(slice.activeSurface !== "diff"
              ? { navStack: pushNavEntry(slice.navStack, navEntryForSlice(slice)) }
              : {}),
            navigationHistory: nextHistory,
            pendingNavigationScroll: null,
            activeDiff: payload,
            diffHistoryByKey: nextDiffCache,
            diffFallback: null,
          };
        });
      },

      openDiffFallback(workspaceId, fallback, opts) {
        updateSlice(workspaceId, (slice) => {
          let nextDiffCache = slice.diffHistoryByKey;
          let nextHistory = slice.navigationHistory;
          const prevDiffKey = slice.activeDiff ? diffKeyForPayload(slice.activeDiff) : null;
          if (slice.activeDiff && prevDiffKey) {
            nextDiffCache = cacheDiffPayload(nextDiffCache, prevDiffKey, slice.activeDiff);
          }
          if (opts?.originEntry) {
            nextHistory = pushNavigationEntry(nextHistory, opts.originEntry);
          } else if (slice.activeSurface !== "diff") {
            const originSurface = surfaceNavigationEntryForSlice(slice);
            if (originSurface) {
              nextHistory = pushNavigationEntry(nextHistory, originSurface);
            }
          } else if (nextHistory.entries.length === 0 && slice.activeDiff && prevDiffKey) {
            nextHistory = pushNavigationEntry(
              nextHistory,
              diffNavigationEntryForPayload(slice.activeDiff, prevDiffKey),
            );
          }
          nextHistory = pushNavigationEntry(nextHistory, {
            kind: "diff",
            diffKey: `fallback:${fallback.id}`,
            ...(fallback.target?.type ? { objectType: fallback.target.type } : {}),
            ...(fallback.target?.name ? { objectName: fallback.target.name } : {}),
            label: fallback.target?.name?.trim() || "Diff SAP",
          });
          return {
            ...slice,
            activeSurface: "diff",
            lastOpenedViewKey: null,
            ...(slice.activeSurface !== "diff"
              ? { navStack: pushNavEntry(slice.navStack, navEntryForSlice(slice)) }
              : {}),
            navigationHistory: nextHistory,
            pendingNavigationScroll: null,
            activeDiff: null,
            diffHistoryByKey: nextDiffCache,
            diffFallback: fallback,
          };
        });
      },

      restoreNavigationSurface(workspaceId, snapshot) {
        updateSlice(workspaceId, (slice) => {
          const leavingDiff = slice.activeSurface === "diff";
          return {
            ...slice,
            activeSurface: snapshot.surface === "operations" ? "worktree" : snapshot.surface,
            inspectObjectTarget: null,
            lastOpenedViewKey: null,
            ...(snapshot.surface === "worktree" || snapshot.surface === "operations"
              ? {
                  worktreeTab: normalizeWorktreeTab(snapshot.worktreeTab ?? "objects"),
                  worktreeObjectFilter: snapshot.worktreeObjectFilter ?? "",
                  worktreeOnlyChanged: Boolean(snapshot.worktreeOnlyChanged),
                  navStack: [],
                }
              : snapshot.surface === "repository"
                ? { navStack: [] }
                : snapshot.operationsInitialTab
                  ? { operationsInitialTab: snapshot.operationsInitialTab }
                  : {}),
            ...(leavingDiff ? { diffFallback: null } : {}),
          };
        });
      },

      restoreNavigationDiff(workspaceId, diffKey) {
        updateSlice(workspaceId, (slice) => {
          const restoredDiff = diffKey ? slice.diffHistoryByKey[diffKey] : undefined;
          const activeMatchesKey =
            !diffKey ||
            (slice.activeDiff !== null && diffKeyForPayload(slice.activeDiff) === diffKey);
          return {
            ...slice,
            activeSurface: "diff",
            ...(restoredDiff
              ? { activeDiff: restoredDiff }
              : !activeMatchesKey
                ? { activeDiff: null }
                : {}),
            diffFallback: null,
          };
        });
      },

      clearDiff(workspaceId) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "diff",
          activeDiff: null,
          diffFallback: null,
        }));
      },

      clearDiffApproval(workspaceId, approvalId) {
        if (!approvalId) return;
        updateSlice(workspaceId, (slice) => {
          const matchesActive = slice.activeDiff?.approval?.id === approvalId;
          let cacheChanged = false;
          const nextCache: Record<string, DiffSnapshotPayload> = {};
          for (const [key, cached] of Object.entries(slice.diffHistoryByKey)) {
            if (cached.approval?.id === approvalId) {
              cacheChanged = true;
            } else {
              nextCache[key] = cached;
            }
          }
          if (!matchesActive && !cacheChanged) return slice;
          return {
            ...slice,
            ...(matchesActive ? { activeDiff: null, diffFallback: null } : {}),
            ...(cacheChanged ? { diffHistoryByKey: nextCache } : {}),
          };
        });
      },

      openSapView(workspaceId, input, opts) {
        if (!workspaceId) return null;
        let openedView: SapOpenedView | null = null;
        const shouldRecordHistory = !opts?.silent && !opts?.skipHistory;
        const withViewNavigationHistory = (
          slice: WorkspaceSapSlice,
          view: SapOpenedView,
        ): SapNavigationHistoryState => {
          if (!shouldRecordHistory) return slice.navigationHistory;
          if (view.kind !== "ddic" && view.kind !== "inspector" && view.kind !== "table") {
            return slice.navigationHistory;
          }
          let nextHistory = slice.navigationHistory;
          const canSeedSurfaceOrigin =
            slice.lastOpenedViewKey === null &&
            (slice.activeSurface === "worktree" ||
              slice.activeSurface === "operations" ||
              (slice.activeSurface === "repository" && slice.inspectObjectTarget === null));
          if (canSeedSurfaceOrigin) {
            const originSurface = surfaceNavigationEntryForSlice(slice);
            if (originSurface) {
              nextHistory = pushNavigationEntry(nextHistory, originSurface);
            }
          }
          if (view.kind === "ddic") {
            return pushNavigationEntry(nextHistory, {
              kind: "ddic",
              viewKey: view.viewKey,
              objectType: view.target.type,
              objectName: view.target.name,
              label: view.title,
            });
          }
          if (view.kind === "table") {
            return pushNavigationEntry(nextHistory, {
              kind: "view",
              viewKey: view.viewKey,
              objectType: "TABL",
              objectName: view.document.tableName,
              label: view.title,
            });
          }
          return pushNavigationEntry(nextHistory, {
            kind: "view",
            viewKey: view.viewKey,
            ...(view.document.objectType ? { objectType: view.document.objectType } : {}),
            ...(view.document.objectName ? { objectName: view.document.objectName } : {}),
            label: view.title,
          });
        };
        ensureAndUpdateSlice(workspaceId, (slice) => {
          let reusedExisting = false;
          if (input.kind === "inspector") {
            const normalized = normalizeInspectorDocument(input.document);
            const descriptor = describeInspectorView(normalized);
            if (!descriptor) return slice;
            const canonicalDoc: InspectorViewDocument = {
              ...normalized,
              ...(descriptor.kind === "fm"
                ? { objectType: "FUNC", functionName: descriptor.functionName }
                : descriptor.kind === "whereUsed"
                  ? {
                      ...(descriptor.objectType ? { objectType: descriptor.objectType } : {}),
                      objectName: descriptor.objectName,
                    }
                  : {
                      objectType: descriptor.objectType,
                      objectName: descriptor.objectName,
                    }),
            };
            const existing = slice.openViews[descriptor.viewKey];
            const hasPayload =
              canonicalDoc.overview !== undefined ||
              canonicalDoc.whereUsed !== undefined ||
              canonicalDoc.unit !== undefined ||
              canonicalDoc.diagnostics !== undefined ||
              canonicalDoc.viewId !== undefined ||
              canonicalDoc.initialMethod !== undefined ||
              canonicalDoc.highlightLine !== undefined ||
              canonicalDoc.scrollTop !== undefined;
            if (existing?.kind === "inspector") {
              const mergedDoc: InspectorViewDocument = {
                ...existing.document,
                ...canonicalDoc,
                ...(canonicalDoc.overview === undefined && existing.document.overview !== undefined
                  ? { overview: existing.document.overview }
                  : {}),
                ...(canonicalDoc.whereUsed === undefined &&
                existing.document.whereUsed !== undefined
                  ? { whereUsed: existing.document.whereUsed }
                  : {}),
                ...(canonicalDoc.unit === undefined && existing.document.unit !== undefined
                  ? { unit: existing.document.unit }
                  : {}),
                ...(canonicalDoc.diagnostics === undefined &&
                existing.document.diagnostics !== undefined
                  ? { diagnostics: existing.document.diagnostics }
                  : {}),
              };
              if (!hasPayload || JSON.stringify(existing.document) === JSON.stringify(mergedDoc)) {
                openedView = existing;
                reusedExisting = true;
              } else {
                openedView = {
                  kind: "inspector",
                  viewKey: descriptor.viewKey,
                  title: descriptor.title,
                  document: mergedDoc,
                  revision: existing.revision + 1,
                };
              }
            } else {
              openedView = {
                kind: "inspector",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                document: canonicalDoc,
                revision: 1,
              };
            }
          } else if (input.kind === "table") {
            const normalized = normalizeTableDocument(input.document);
            const descriptor = describeTableView(normalized);
            if (!descriptor) return slice;
            const canonicalDoc: TableViewDocument = {
              ...normalized,
              tableName: descriptor.tableName,
            };
            const existing = slice.openViews[descriptor.viewKey];
            const hasPayload =
              canonicalDoc.data !== undefined ||
              canonicalDoc.definition !== undefined ||
              canonicalDoc.viewId !== undefined ||
              canonicalDoc.where !== undefined ||
              canonicalDoc.mode !== undefined ||
              canonicalDoc.kind !== undefined;
            if (existing?.kind === "table") {
              if (
                !hasPayload ||
                JSON.stringify(existing.document) === JSON.stringify(canonicalDoc)
              ) {
                openedView = existing;
                reusedExisting = true;
              } else {
                openedView = {
                  kind: "table",
                  viewKey: descriptor.viewKey,
                  title: descriptor.title,
                  document: canonicalDoc,
                  revision: existing.revision + 1,
                };
              }
            } else {
              openedView = {
                kind: "table",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                document: canonicalDoc,
                revision: 1,
              };
            }
          } else if (input.kind === "ddic") {
            const descriptor = describeDdicView(input.target, input.profileId);
            if (!descriptor) return slice;
            const existing = slice.openViews[descriptor.viewKey];
            const nextInitialDetails =
              input.initialDetails !== undefined
                ? input.initialDetails
                : existing?.kind === "ddic"
                  ? existing.initialDetails
                  : undefined;
            if (existing?.kind === "ddic" && existing.initialDetails === nextInitialDetails) {
              openedView = existing;
              reusedExisting = true;
            } else {
              openedView = {
                kind: "ddic",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                target: { type: descriptor.objectType, name: descriptor.objectName },
                ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
                ...(nextInitialDetails !== undefined ? { initialDetails: nextInitialDetails } : {}),
                revision: existing?.kind === "ddic" ? existing.revision + 1 : 1,
              };
            }
          } else if (input.kind === "dumpsList") {
            const descriptor = describeDumpsListView({
              date: input.date,
              program: input.program,
              user: input.user,
              profileId: input.profileId,
            });
            const existing = slice.openViews[descriptor.viewKey];
            if (
              existing?.kind === "dumpsList" &&
              existing.user === descriptor.user &&
              existing.date === descriptor.date &&
              existing.program === descriptor.program
            ) {
              openedView = existing;
              return slice.lastOpenedViewKey === existing.viewKey
                ? slice
                : { ...slice, lastOpenedViewKey: existing.viewKey };
            }
            openedView = {
              kind: "dumpsList",
              viewKey: descriptor.viewKey,
              title: descriptor.title,
              ...(descriptor.date ? { date: descriptor.date } : {}),
              ...(descriptor.program ? { program: descriptor.program } : {}),
              ...(descriptor.user ? { user: descriptor.user } : {}),
              ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
              revision: existing?.kind === "dumpsList" ? existing.revision + 1 : 1,
            };
          } else if (input.kind === "dump") {
            const descriptor = describeDumpView({
              date: input.date,
              time: input.time,
              user: input.user,
              runtimeError: input.runtimeError,
              profileId: input.profileId,
            });
            if (!descriptor) return slice;
            const existing = slice.openViews[descriptor.viewKey];
            if (existing?.kind === "dump") {
              const nextRuntimeError = descriptor.runtimeError ?? existing.runtimeError;
              const nextTitle = descriptor.runtimeError ? descriptor.title : existing.title;
              if (existing.runtimeError === nextRuntimeError && existing.title === nextTitle) {
                openedView = existing;
                return slice.lastOpenedViewKey === existing.viewKey
                  ? slice
                  : { ...slice, lastOpenedViewKey: existing.viewKey };
              }
              openedView = {
                ...existing,
                title: nextTitle,
                ...(nextRuntimeError ? { runtimeError: nextRuntimeError } : {}),
                revision: existing.revision + 1,
              };
            } else {
              openedView = {
                kind: "dump",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                date: descriptor.date,
                time: descriptor.time,
                user: descriptor.user,
                ...(descriptor.runtimeError ? { runtimeError: descriptor.runtimeError } : {}),
                ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
                revision: 1,
              };
            }
          } else if (input.kind === "atc") {
            const descriptor = describeAtcView(input);
            if (!descriptor) return slice;
            const existing = slice.openViews[descriptor.viewKey];
            const nextVariant =
              descriptor.variant ?? (existing?.kind === "atc" ? existing.variant : undefined);
            const nextAutoRun =
              input.autoRun ?? (existing?.kind === "atc" ? existing.autoRun : undefined);
            const nextInitialResult =
              input.initialResult !== undefined
                ? input.initialResult
                : existing?.kind === "atc"
                  ? existing.initialResult
                  : undefined;
            if (
              existing?.kind === "atc" &&
              existing.variant === nextVariant &&
              existing.autoRun === nextAutoRun &&
              existing.initialResult === nextInitialResult
            ) {
              openedView = existing;
              return slice.lastOpenedViewKey === existing.viewKey
                ? slice
                : { ...slice, lastOpenedViewKey: existing.viewKey };
            }
            openedView = {
              kind: "atc",
              viewKey: descriptor.viewKey,
              title: descriptor.title,
              scopeKind: descriptor.scopeKind,
              ...(descriptor.objectType ? { objectType: descriptor.objectType } : {}),
              ...(descriptor.objectName ? { objectName: descriptor.objectName } : {}),
              ...(descriptor.packageName ? { packageName: descriptor.packageName } : {}),
              ...(descriptor.trkorr ? { trkorr: descriptor.trkorr } : {}),
              ...(nextVariant ? { variant: nextVariant } : {}),
              ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
              ...(nextAutoRun !== undefined ? { autoRun: nextAutoRun } : {}),
              ...(nextInitialResult !== undefined ? { initialResult: nextInitialResult } : {}),
              revision: existing?.kind === "atc" ? existing.revision + 1 : 1,
            };
          } else if (input.kind === "transport") {
            const descriptor = describeTransportView(input);
            if (!descriptor) return slice;
            const existing = slice.openViews[descriptor.viewKey];
            const nextInitialInspect =
              input.initialInspect !== undefined
                ? input.initialInspect
                : existing?.kind === "transport"
                  ? existing.initialInspect
                  : undefined;
            if (existing?.kind === "transport" && existing.initialInspect === nextInitialInspect) {
              openedView = existing;
              return slice.lastOpenedViewKey === existing.viewKey
                ? slice
                : { ...slice, lastOpenedViewKey: existing.viewKey };
            }
            openedView = {
              kind: "transport",
              viewKey: descriptor.viewKey,
              title: descriptor.title,
              trkorr: descriptor.trkorr,
              ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
              ...(nextInitialInspect !== undefined ? { initialInspect: nextInitialInspect } : {}),
              revision: existing?.kind === "transport" ? existing.revision + 1 : 1,
            };
          } else {
            const descriptor = describeHistoryView(input.target, input.profileId);
            if (!descriptor || descriptor.kind !== "history") return slice;
            const existing = slice.openViews[descriptor.viewKey];
            if (existing?.kind === "history") {
              openedView = existing;
              return slice.lastOpenedViewKey === existing.viewKey
                ? slice
                : { ...slice, lastOpenedViewKey: existing.viewKey };
            }
            openedView = {
              kind: "history",
              viewKey: descriptor.viewKey,
              title: descriptor.title,
              target: { type: descriptor.objectType, name: descriptor.objectName },
              ...(descriptor.profileId ? { profileId: descriptor.profileId } : {}),
              revision: 1,
            };
          }
          if (!openedView) return slice;
          const nextHistory = withViewNavigationHistory(slice, openedView);
          if (reusedExisting) {
            if (
              slice.lastOpenedViewKey === openedView.viewKey &&
              nextHistory === slice.navigationHistory
            ) {
              return slice;
            }
            return {
              ...slice,
              lastOpenedViewKey: openedView.viewKey,
              navigationHistory: nextHistory,
            };
          }
          return {
            ...slice,
            openViews: { ...slice.openViews, [openedView.viewKey]: openedView },
            lastOpenedViewKey: openedView.viewKey,
            navigationHistory: nextHistory,
          };
        });
        if (openedView && !opts?.silent) {
          for (const listener of viewOpenListeners) {
            listener({ workspaceId, view: openedView });
          }
        }
        return openedView;
      },

      closeSapView(workspaceId, viewKey) {
        updateSlice(workspaceId, (slice) => removeViewsMatching(slice, (key) => key === viewKey));
      },

      closeAllSapViews(workspaceId) {
        updateSlice(workspaceId, (slice) =>
          Object.keys(slice.openViews).length === 0 && slice.lastOpenedViewKey === null
            ? slice
            : { ...slice, openViews: {}, lastOpenedViewKey: null },
        );
      },

      subscribeViewOpen(listener) {
        viewOpenListeners.add(listener);
        return () => {
          viewOpenListeners.delete(listener);
        };
      },

      openInspector(workspaceId, document, opts) {
        return get().openSapView(workspaceId, { kind: "inspector", document }, opts);
      },

      closeInspector(workspaceId, viewKey) {
        updateSlice(workspaceId, (slice) => {
          const cleaned = removeViewsMatching(slice, (key, view) =>
            viewKey ? key === viewKey : view.kind === "inspector",
          );
          return cleaned.activeSurface === "inspector"
            ? { ...cleaned, activeSurface: "worktree" }
            : cleaned;
        });
      },

      openTable(workspaceId, document, opts) {
        return get().openSapView(workspaceId, { kind: "table", document }, opts);
      },

      closeTable(workspaceId, viewKey) {
        updateSlice(workspaceId, (slice) => {
          const cleaned = removeViewsMatching(slice, (key, view) =>
            viewKey ? key === viewKey : view.kind === "table",
          );
          return cleaned.activeSurface === "table"
            ? { ...cleaned, activeSurface: "worktree" }
            : cleaned;
        });
      },

      openDdicDefinition(workspaceId, target, opts) {
        return get().openSapView(
          workspaceId,
          {
            kind: "ddic",
            target,
            ...(opts?.profileId !== undefined ? { profileId: opts.profileId } : {}),
            ...(opts?.initialDetails !== undefined ? { initialDetails: opts.initialDetails } : {}),
          },
          opts?.skipHistory ? { skipHistory: true } : undefined,
        );
      },

      openDumpsList(workspaceId, opts) {
        return get().openSapView(workspaceId, {
          kind: "dumpsList",
          ...(opts?.date ? { date: opts.date } : {}),
          ...(opts?.program ? { program: opts.program } : {}),
          ...(opts?.user ? { user: opts.user } : {}),
          ...(opts?.profileId !== undefined ? { profileId: opts.profileId } : {}),
        });
      },

      openDump(workspaceId, target) {
        return get().openSapView(workspaceId, {
          kind: "dump",
          date: target.date,
          time: target.time,
          user: target.user,
          ...(target.runtimeError ? { runtimeError: target.runtimeError } : {}),
          ...(target.profileId !== undefined ? { profileId: target.profileId } : {}),
        });
      },

      openAtc(workspaceId, target) {
        return get().openSapView(workspaceId, {
          kind: "atc",
          ...target,
        });
      },

      openTransport(workspaceId, target) {
        return get().openSapView(workspaceId, {
          kind: "transport",
          ...target,
        });
      },

      goBack(workspaceId) {
        updateSlice(workspaceId, (slice) => {
          const leavingDiff = slice.activeSurface === "diff";
          const previous = slice.navStack[slice.navStack.length - 1];
          if (!previous) {
            return {
              ...slice,
              activeSurface: "worktree",
              navStack: [],
              ...(leavingDiff ? { diffFallback: null } : {}),
            };
          }
          return {
            ...slice,
            activeSurface: previous.surface === "operations" ? "worktree" : previous.surface,
            worktreeTab: normalizeWorktreeTab(previous.worktreeTab),
            worktreeObjectFilter: previous.worktreeObjectFilter,
            worktreeOnlyChanged: previous.worktreeOnlyChanged ?? false,
            navStack: slice.navStack.slice(0, -1),
            ...(leavingDiff ? { diffFallback: null } : {}),
          };
        });
      },

      pushNavigationHistory(workspaceId, entry) {
        if (!workspaceId) return;
        ensureAndUpdateSlice(workspaceId, (slice) => {
          const nextHistory = pushNavigationEntry(slice.navigationHistory, entry);
          if (nextHistory === slice.navigationHistory) return slice;
          return {
            ...slice,
            navigationHistory: nextHistory,
            pendingNavigationScroll: null,
          };
        });
      },

      navigateHistoryBack(workspaceId) {
        if (!workspaceId) return null;
        let target: SapNavigationEntry | null = null;
        updateSlice(workspaceId, (slice) => {
          const stepped = stepNavigationHistoryBack(slice.navigationHistory);
          if (!stepped.entry) return slice;
          target = stepped.entry;
          return {
            ...slice,
            navigationHistory: stepped.state,
            pendingNavigationScroll:
              stepped.entry.scrollTop !== undefined
                ? { entryId: stepped.entry.id, scrollTop: stepped.entry.scrollTop }
                : null,
          };
        });
        return target;
      },

      navigateHistoryForward(workspaceId) {
        if (!workspaceId) return null;
        let target: SapNavigationEntry | null = null;
        updateSlice(workspaceId, (slice) => {
          const stepped = stepNavigationHistoryForward(slice.navigationHistory);
          if (!stepped.entry) return slice;
          target = stepped.entry;
          return {
            ...slice,
            navigationHistory: stepped.state,
            pendingNavigationScroll:
              stepped.entry.scrollTop !== undefined
                ? { entryId: stepped.entry.id, scrollTop: stepped.entry.scrollTop }
                : null,
          };
        });
        return target;
      },

      updateNavigationScroll(workspaceId, scrollTop) {
        if (!workspaceId) return;
        updateSlice(workspaceId, (slice) => {
          const nextHistory = updateCurrentNavigationScroll(slice.navigationHistory, scrollTop);
          if (nextHistory === slice.navigationHistory) return slice;
          return { ...slice, navigationHistory: nextHistory };
        });
      },

      consumePendingNavigationScroll(workspaceId, entryId) {
        if (!workspaceId) return null;
        let scrollTop: number | null = null;
        updateSlice(workspaceId, (slice) => {
          const pending = slice.pendingNavigationScroll;
          if (!pending) return slice;
          if (entryId && pending.entryId !== entryId) return slice;
          scrollTop = pending.scrollTop;
          return { ...slice, pendingNavigationScroll: null };
        });
        return scrollTop;
      },

      setHistoryTarget(workspaceId, target, profileId) {
        if (target !== null) {
          return get().openSapView(workspaceId, { kind: "history", target, profileId });
        }
        updateSlice(workspaceId, (slice) => {
          const cleaned = removeViewsMatching(slice, (_key, view) => view.kind === "history");
          if (cleaned.activeSurface === "history") {
            const previous = cleaned.navStack[cleaned.navStack.length - 1];
            if (previous) {
              return {
                ...cleaned,
                activeSurface: previous.surface,
                worktreeTab: previous.worktreeTab,
                worktreeObjectFilter: previous.worktreeObjectFilter,
                worktreeOnlyChanged: previous.worktreeOnlyChanged ?? false,
                navStack: cleaned.navStack.slice(0, -1),
              };
            }
            return {
              ...cleaned,
              activeSurface: "worktree",
              navStack: [],
            };
          }
          return cleaned;
        });
        return null;
      },

      patchRepositoryState(workspaceId, patch) {
        set((state) => {
          const slice = state.byWorkspaceId[workspaceId] ?? emptySlice(workspaceId);
          const current = slice.repositoryState;
          const nextRepo: SapRepositoryWorkspaceState = {
            mode: patch.mode ?? current.mode,
            ...("readProfileId" in patch
              ? { readProfileId: patch.readProfileId ?? null }
              : current.readProfileId !== undefined
                ? { readProfileId: current.readProfileId }
                : {}),
            search: patch.search ? { ...current.search, ...patch.search } : current.search,
            codeSearch: patch.codeSearch
              ? { ...current.codeSearch, ...patch.codeSearch }
              : current.codeSearch,
          };
          return {
            ...state,
            byWorkspaceId: {
              ...state.byWorkspaceId,
              [workspaceId]: { ...slice, repositoryState: nextRepo },
            },
          };
        });
      },

      applyStatusPatch(workspaceId, patch) {
        set((state) => {
          const slice = state.byWorkspaceId[workspaceId] ?? emptySlice(workspaceId);
          return {
            ...state,
            byWorkspaceId: {
              ...state.byWorkspaceId,
              [workspaceId]: {
                ...slice,
                ...(patch.pendingApprovals !== undefined
                  ? { reportedPendingApprovals: patch.pendingApprovals }
                  : {}),
                ...(patch.activeAgentRequests !== undefined
                  ? { activeAgentRequests: patch.activeAgentRequests }
                  : {}),
                ...(patch.unresolvedTransportCreation !== undefined
                  ? { unresolvedTransportCreation: patch.unresolvedTransportCreation }
                  : {}),
                ...(patch.canOperate !== undefined ? { canOperate: patch.canOperate } : {}),
              },
            },
          };
        });
      },

      markApprovalSettled(workspaceId, id, state) {
        if (!id) return;
        const normalizedState = normalizeTerminalApprovalState(state);
        updateSlice(workspaceId, (slice) => {
          const alreadySettled = slice.settledApprovalIds.includes(id);
          const nextUnresolvedPlans = slice.unresolvedPlans.filter((plan) => plan.id !== id);
          const nextOrphaned = slice.orphanedRecoveryPlans.filter((plan) => plan.id !== id);
          const currentRequests = slice.workspace?.agentRequests;
          const hadAgentRequest = Boolean(currentRequests?.some((request) => request.id === id));
          const nextAgentRequests = hadAgentRequest
            ? currentRequests!.filter((request) => request.id !== id)
            : currentRequests;
          const hadTransportCreation =
            slice.workspace?.transportCreation?.requestId === id || id === "transport-creation";
          const nextWorkspace =
            slice.workspace && (hadAgentRequest || hadTransportCreation)
              ? {
                  ...slice.workspace,
                  ...(hadAgentRequest ? { agentRequests: nextAgentRequests } : {}),
                  ...(hadTransportCreation ? { transportCreation: undefined } : {}),
                }
              : slice.workspace;
          const nextActiveAgentRequests = hadAgentRequest
            ? (nextAgentRequests?.length ?? 0)
            : slice.activeAgentRequests;
          const nextUnresolvedTransportCreation = hadTransportCreation
            ? 0
            : slice.unresolvedTransportCreation;
          const nextReportedPendingApprovals =
            !alreadySettled && slice.reportedPendingApprovals !== null
              ? Math.max(0, slice.reportedPendingApprovals - 1)
              : slice.reportedPendingApprovals;
          const nextSettledApprovalIds = alreadySettled
            ? slice.settledApprovalIds
            : [...slice.settledApprovalIds, id].slice(-64);
          const nextSettledApprovalStates: Record<string, TerminalApprovalState> = {};
          for (const settledId of nextSettledApprovalIds) {
            const existing = slice.settledApprovalStates[settledId];
            if (existing) nextSettledApprovalStates[settledId] = existing;
          }
          if (normalizedState) {
            nextSettledApprovalStates[id] = normalizedState;
          }
          return {
            ...slice,
            workspace: nextWorkspace,
            activeAgentRequests: nextActiveAgentRequests,
            unresolvedTransportCreation: nextUnresolvedTransportCreation,
            unresolvedPlans: nextUnresolvedPlans,
            orphanedRecoveryPlans: nextOrphaned,
            reportedPendingApprovals: nextReportedPendingApprovals,
            settledApprovalIds: nextSettledApprovalIds,
            settledApprovalStates: nextSettledApprovalStates,
          };
        });
      },

      patchWorkspaceMetrics(workspaceId, patch) {
        updateSlice(workspaceId, (slice) => {
          const countPatched =
            patch.unresolvedPlans !== undefined ||
            patch.orphanedRecoveryPlans !== undefined ||
            patch.activeAgentRequests !== undefined ||
            patch.unresolvedTransportCreation !== undefined;
          const clearsReported = countPatched && patch.reportedPendingApprovals === undefined;
          let nextTerminalPlans = slice.terminalPlansById;
          if (patch.unresolvedPlans) {
            for (const plan of patch.unresolvedPlans) {
              if (isAgentTerminalProposal(plan)) {
                if (nextTerminalPlans === slice.terminalPlansById) {
                  nextTerminalPlans = { ...slice.terminalPlansById };
                }
                nextTerminalPlans = { ...nextTerminalPlans, [plan.id]: plan };
              }
            }
          }
          return {
            ...slice,
            ...patch,
            terminalPlansById: nextTerminalPlans,
            ...(clearsReported ? { reportedPendingApprovals: null } : {}),
          };
        });
      },

      applyWorkspaceMutation(workspaceId, workspace, attachable) {
        const currentSlice = get().byWorkspaceId[workspaceId];
        const routeChanged =
          !currentSlice ||
          workspace === null ||
          !sameWorkspaceRoute(currentSlice.workspace, workspace);
        if (routeChanged) abortWorkspaceChannels(workspaceId);
        set((state) => {
          const slice = state.byWorkspaceId[workspaceId];
          if (!slice) return state;
          const next: WorkspaceSapSlice = {
            ...slice,
            workspace,
            ...(attachable !== undefined ? { attachable } : {}),
            ...(routeChanged
              ? {
                  generation: slice.generation + 1,
                  loadingContext: false,
                  navStack: [],
                  navigationHistory: createEmptyNavigationHistory(),
                  pendingNavigationScroll: null,
                  repositoryState: emptyRepositoryState(),
                  activeDiff: null,
                  diffHistoryByKey: {},
                  openViews: {},
                  lastOpenedViewKey: null,
                  collisions: [],
                  unresolvedPlans: [],
                  orphanedRecoveryPlans: [],
                  confirmedPublicationCount: 0,
                  settledApprovalIds: [],
                  settledApprovalStates: {},
                  terminalPlansById: {},
                  reportedPendingApprovals: null,
                }
              : {}),
          };
          return { ...state, byWorkspaceId: { ...state.byWorkspaceId, [workspaceId]: next } };
        });
      },

      disposeWorkspace(workspaceId) {
        abortWorkspaceChannels(workspaceId);
        set((state) => {
          if (!state.byWorkspaceId[workspaceId]) return state;
          const byWorkspaceId = { ...state.byWorkspaceId };
          delete byWorkspaceId[workspaceId];
          return {
            ...state,
            activeWorkspaceId:
              state.activeWorkspaceId === workspaceId ? null : state.activeWorkspaceId,
            byWorkspaceId,
          };
        });
      },
    };
  });
}

export type SapStore = ReturnType<typeof createSapStore>;

export const useSapStore = createSapStore();

export function readSapWorkspaceSlice(workspaceId: string | null): WorkspaceSapSlice | null {
  return workspaceId ? (useSapStore.getState().byWorkspaceId[workspaceId] ?? null) : null;
}

export function selectWorkspaceSlice(
  state: SapStoreState,
  workspaceId: string | null,
): WorkspaceSapSlice | null {
  return workspaceId ? (state.byWorkspaceId[workspaceId] ?? null) : null;
}

export function selectPendingApprovalCount(
  state: SapStoreState,
  workspaceId: string | null,
  scope?: SapStoreEnvironmentScope,
): number {
  if (!workspaceId) return 0;
  const slice = selectWorkspaceSlice(state, workspaceId);
  const openPrs = selectOpenSapPrsForWorkspace(
    state,
    workspaceId,
    slice?.workspace?.profile.id,
    scope,
  );
  if (!slice) return openPrs.length;
  const coveredPlanIds = new Set<string>();
  for (const pr of openPrs) {
    for (const planId of pr.legacyPlanIds ?? []) {
      coveredPlanIds.add(planId);
    }
  }
  const unresolvedPlansCount = slice.unresolvedPlans.filter(
    (plan) => !coveredPlanIds.has(plan.id),
  ).length;
  const totalOrphanedCount = slice.orphanedRecoveryPlans.filter((plan) => plan.orphaned).length;
  const orphanedCount = slice.orphanedRecoveryPlans.filter(
    (plan) => plan.orphaned && !coveredPlanIds.has(plan.id),
  ).length;
  const coveredInSliceCount =
    slice.unresolvedPlans.length - unresolvedPlansCount + (totalOrphanedCount - orphanedCount);
  const operationsCount =
    slice.reportedPendingApprovals !== null
      ? Math.max(0, slice.reportedPendingApprovals - coveredInSliceCount)
      : slice.activeAgentRequests +
        slice.unresolvedTransportCreation +
        unresolvedPlansCount +
        orphanedCount;
  return operationsCount + openPrs.length;
}

export function selectConfirmedPublicationCount(
  state: SapStoreState,
  workspaceId: string | null,
): number {
  return selectWorkspaceSlice(state, workspaceId)?.confirmedPublicationCount ?? 0;
}

export function selectEnvironmentTone(
  state: SapStoreState,
  workspaceId: string | null,
): TargetTone | null {
  const slice = selectWorkspaceSlice(state, workspaceId);
  if (!slice?.workspace) return null;
  return targetTone(`${slice.workspace.profile.system} ${slice.workspace.profile.label ?? ""}`);
}

export function selectCanOperate(state: SapStoreState, workspaceId: string | null): boolean {
  return selectWorkspaceSlice(state, workspaceId)?.canOperate ?? false;
}

export function selectCanGoBack(state: SapStoreState, workspaceId: string | null): boolean {
  return (selectWorkspaceSlice(state, workspaceId)?.navStack.length ?? 0) > 0;
}

export function selectBackLabel(state: SapStoreState, workspaceId: string | null): string | null {
  const stack = selectWorkspaceSlice(state, workspaceId)?.navStack;
  if (!stack || stack.length === 0) return null;
  return stack[stack.length - 1]?.label ?? null;
}

export function selectNavigationHistory(
  state: SapStoreState,
  workspaceId: string | null,
): SapNavigationHistoryState {
  return (
    selectWorkspaceSlice(state, workspaceId)?.navigationHistory ?? createEmptyNavigationHistory()
  );
}

export function selectCanNavigateBack(state: SapStoreState, workspaceId: string | null): boolean {
  return canNavigateHistoryBack(selectWorkspaceSlice(state, workspaceId)?.navigationHistory);
}

export function selectCanNavigateForward(
  state: SapStoreState,
  workspaceId: string | null,
): boolean {
  return canNavigateHistoryForward(selectWorkspaceSlice(state, workspaceId)?.navigationHistory);
}

export function selectPreviousNavigationLabel(
  state: SapStoreState,
  workspaceId: string | null,
): string | null {
  return (
    previousNavigationEntry(selectWorkspaceSlice(state, workspaceId)?.navigationHistory)?.label ??
    null
  );
}

export function selectNextNavigationLabel(
  state: SapStoreState,
  workspaceId: string | null,
): string | null {
  return (
    nextNavigationEntry(selectWorkspaceSlice(state, workspaceId)?.navigationHistory)?.label ?? null
  );
}

const SAP_ENV_KEY_PREFIX = "env:";
const SAP_ENV_KEY_SEPARATOR = "::";

function normalizeStoreEnvironmentId(environmentId: string | null | undefined): string | undefined {
  const trimmed = environmentId?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

function prefixStoreKeyWithEnvironment(key: string, environmentId?: string | null): string {
  const normalized = normalizeStoreEnvironmentId(environmentId);
  if (!normalized) return key;
  return `${SAP_ENV_KEY_PREFIX}${encodeURIComponent(normalized)}${SAP_ENV_KEY_SEPARATOR}${key}`;
}

export function extractSapStoreKeyEnvironmentId(key: string): string | null {
  if (!key.startsWith(SAP_ENV_KEY_PREFIX)) return null;
  const separatorIndex = key.indexOf(SAP_ENV_KEY_SEPARATOR, SAP_ENV_KEY_PREFIX.length);
  if (separatorIndex === -1) return null;
  const encoded = key.slice(SAP_ENV_KEY_PREFIX.length, separatorIndex);
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

function matchesEnvironmentScope(key: string, environmentId?: string | null): boolean {
  const normalized = normalizeStoreEnvironmentId(environmentId);
  if (!normalized) return true;
  return extractSapStoreKeyEnvironmentId(key) === normalized;
}

function normalizeSapPrRepository(repositoryOrProfile: string): string {
  const trimmed = repositoryOrProfile.trim();
  if (!trimmed) return "sap-pr/default";
  return trimmed.startsWith("sap-pr/") ? trimmed : `sap-pr/${trimmed}`;
}

/**
 * Canonical store key for an SAP Pull Request (`sap-pr/<profileId>#<number>`, or
 * `env:<encodedEnvId>::sap-pr/<profileId>#<number>` when scoped to a T3 environment).
 */
export function sapPrStoreKey(
  repositoryOrProfile: string,
  prNumber: number,
  environmentId?: string | null,
): string {
  return prefixStoreKeyWithEnvironment(
    `${normalizeSapPrRepository(repositoryOrProfile)}#${prNumber}`,
    environmentId,
  );
}

export function sapPrStoreKeyForPr(
  pr: Pick<SapPullRequest, "repository" | "profileId" | "number">,
  environmentId?: string | null,
): string {
  return sapPrStoreKey(pr.repository || pr.profileId || "default", pr.number, environmentId);
}

export function sapJobStoreKey(jobId: string, environmentId?: string | null): string {
  return prefixStoreKeyWithEnvironment(jobId, environmentId);
}

function isTimestampStrictlyNewer(
  candidateIso: string | undefined,
  baselineIso: string | undefined,
): boolean {
  if (!candidateIso || !baselineIso) return false;
  const candidateMs = Date.parse(candidateIso);
  const baselineMs = Date.parse(baselineIso);
  if (!Number.isFinite(candidateMs) || !Number.isFinite(baselineMs)) return false;
  return candidateMs > baselineMs;
}

function isActiveJobState(state: SapBackgroundJob["state"] | undefined): boolean {
  return state === "queued" || state === "running";
}

function isTerminalJobState(state: SapBackgroundJob["state"] | undefined): boolean {
  return state === "succeeded" || state === "failed" || state === "superseded";
}

function findPrKeyByIdOrNumber(
  sapPrByKey: Readonly<Record<string, SapPullRequest>>,
  lookup: {
    readonly environmentId?: string | undefined;
    readonly prId?: string | undefined;
    readonly prNumber?: number | undefined;
    readonly workspaceId?: string | undefined;
    readonly profileId?: string | undefined;
  },
): string | null {
  if (lookup.prId) {
    for (const [key, pr] of Object.entries(sapPrByKey)) {
      if (!matchesEnvironmentScope(key, lookup.environmentId)) continue;
      if (pr.id === lookup.prId) return key;
    }
    // Never fall back to unscoped prNumber when prId is known (PR numbers are per-profile).
    return null;
  }
  if (typeof lookup.prNumber === "number" && Number.isFinite(lookup.prNumber)) {
    for (const [key, pr] of Object.entries(sapPrByKey)) {
      if (!matchesEnvironmentScope(key, lookup.environmentId)) continue;
      if (pr.number !== lookup.prNumber) continue;
      if (lookup.workspaceId && pr.workspaceId !== lookup.workspaceId) continue;
      if (lookup.profileId && pr.profileId !== lookup.profileId) continue;
      return key;
    }
  }
  return null;
}

function findPrEntryById(
  state: SapStoreState,
  prId: string,
  environmentId?: string | undefined,
): { readonly key: string; readonly pr: SapPullRequest } | null {
  for (const [key, pr] of Object.entries(state.sapPrByKey)) {
    if (!matchesEnvironmentScope(key, environmentId)) continue;
    if (pr.id === prId) return { key, pr };
  }
  return null;
}

function findPrEntryByNumber(
  state: SapStoreState,
  prNumber: number,
  filter?: {
    readonly environmentId?: string | undefined;
    readonly repository?: string | undefined;
    readonly profileId?: string | undefined;
    readonly workspaceId?: string | undefined;
  },
): { readonly key: string; readonly pr: SapPullRequest } | null {
  const normalizedEnvId = normalizeStoreEnvironmentId(filter?.environmentId);
  const normalizedRepo = filter?.repository
    ? normalizeSapPrRepository(filter.repository)
    : undefined;
  if (normalizedRepo) {
    const directKey = sapPrStoreKey(normalizedRepo, prNumber, normalizedEnvId);
    const direct = state.sapPrByKey[directKey];
    if (direct && (!filter?.workspaceId || direct.workspaceId === filter.workspaceId)) {
      return { key: directKey, pr: direct };
    }
  }
  if (filter?.profileId) {
    const profileKey = sapPrStoreKey(filter.profileId, prNumber, normalizedEnvId);
    const byProfile = state.sapPrByKey[profileKey];
    if (byProfile && (!filter?.workspaceId || byProfile.workspaceId === filter.workspaceId)) {
      return { key: profileKey, pr: byProfile };
    }
  }
  for (const [key, pr] of Object.entries(state.sapPrByKey)) {
    if (!matchesEnvironmentScope(key, normalizedEnvId)) continue;
    if (pr.number !== prNumber) continue;
    if (filter?.workspaceId && pr.workspaceId !== filter.workspaceId) continue;
    if (filter?.profileId && pr.profileId !== filter.profileId) continue;
    if (
      normalizedRepo &&
      normalizeSapPrRepository(pr.repository || pr.profileId) !== normalizedRepo
    ) {
      continue;
    }
    return { key, pr };
  }
  return null;
}

export function selectSapPrByKey(state: SapStoreState, key: string): SapPullRequest | null {
  return state.sapPrByKey[key] ?? null;
}

export function selectSapPrById(
  state: SapStoreState,
  prId: string | null | undefined,
  scope?: SapStoreEnvironmentScope,
): SapPullRequest | null {
  if (!prId) return null;
  return findPrEntryById(state, prId, scope?.environmentId)?.pr ?? null;
}

export function selectSapPrByNumber(
  state: SapStoreState,
  prNumber: number,
  filter?: {
    readonly environmentId?: string | undefined;
    readonly repository?: string | undefined;
    readonly profileId?: string | undefined;
    readonly workspaceId?: string | undefined;
  },
): SapPullRequest | null {
  return findPrEntryByNumber(state, prNumber, filter)?.pr ?? null;
}

export function isPendingSapPrState(state: SapPrStatus | undefined): boolean {
  return (
    state === "open" ||
    state === "merging" ||
    state === "reconciling" ||
    state === "checkpoint_pending" ||
    state === "needs_attention"
  );
}

/** Returns open/pending SAP PRs for a workspace (and optional profile/environment). Wrap with `useShallow` when subscribing via `useSapStore`. */
export function selectOpenSapPrsForWorkspace(
  state: SapStoreState,
  workspaceId: string | null | undefined,
  profileId?: string | null | undefined,
  scope?: SapStoreEnvironmentScope,
): readonly SapPullRequest[] {
  if (!workspaceId) return [];
  const normalizedProfileId = profileId?.trim() || undefined;
  return Object.entries(state.sapPrByKey)
    .filter(
      ([key, pr]) =>
        matchesEnvironmentScope(key, scope?.environmentId) &&
        pr.workspaceId === workspaceId &&
        (!normalizedProfileId || pr.profileId === normalizedProfileId) &&
        isPendingSapPrState(pr.state),
    )
    .map(([, pr]) => pr)
    .sort((left, right) => right.number - left.number);
}

/** Returns PRs for a workspace (optionally scoped to a T3 environment). Wrap with `useShallow` when subscribing via `useSapStore`. */
export function selectSapPrsForWorkspace(
  state: SapStoreState,
  workspaceId: string | null | undefined,
  scope?: SapStoreEnvironmentScope,
): readonly SapPullRequest[] {
  if (!workspaceId) return [];
  return Object.entries(state.sapPrByKey)
    .filter(
      ([key, pr]) =>
        matchesEnvironmentScope(key, scope?.environmentId) && pr.workspaceId === workspaceId,
    )
    .map(([, pr]) => pr)
    .sort((left, right) => right.number - left.number);
}

/** Returns jobs for a PR (optionally scoped to a T3 environment). Wrap with `useShallow` when subscribing via `useSapStore`. */
export function selectJobsForPr(
  state: SapStoreState,
  prId: string | null | undefined,
  scope?: SapStoreEnvironmentScope,
): readonly SapBackgroundJob[] {
  if (!prId) return [];
  return Object.entries(state.jobsById)
    .filter(([key, job]) => matchesEnvironmentScope(key, scope?.environmentId) && job.prId === prId)
    .map(([, job]) => job)
    .sort((left, right) => {
      const leftMs = Date.parse(left.updatedAt || left.startedAt);
      const rightMs = Date.parse(right.updatedAt || right.startedAt);
      if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
        return rightMs - leftMs;
      }
      return right.id.localeCompare(left.id);
    });
}

export function selectLatestJobForPr(
  state: SapStoreState,
  prId: string | null | undefined,
  kind?: SapJobKind | undefined,
  scope?: SapStoreEnvironmentScope,
): SapBackgroundJob | null {
  const jobs = selectJobsForPr(state, prId, scope);
  if (!kind) return jobs[0] ?? null;
  return jobs.find((job) => job.kind === kind) ?? null;
}

export function selectActiveJobForPr(
  state: SapStoreState,
  prIdOrRef:
    | string
    | {
        readonly environmentId?: string | undefined;
        readonly prId?: string | undefined;
        readonly repository?: string | undefined;
        readonly profileId?: string | undefined;
        readonly workspaceId?: string | undefined;
        readonly prNumber?: number | undefined;
      }
    | null
    | undefined,
): SapBackgroundJob | null {
  if (!prIdOrRef) return null;
  const explicitEnvId =
    typeof prIdOrRef === "string"
      ? undefined
      : normalizeStoreEnvironmentId(prIdOrRef.environmentId);
  const prEntry =
    typeof prIdOrRef === "string"
      ? findPrEntryById(state, prIdOrRef)
      : prIdOrRef.prId
        ? findPrEntryById(state, prIdOrRef.prId, explicitEnvId)
        : prIdOrRef.prNumber !== undefined
          ? findPrEntryByNumber(state, prIdOrRef.prNumber, {
              environmentId: explicitEnvId,
              repository: prIdOrRef.repository,
              profileId: prIdOrRef.profileId,
              workspaceId: prIdOrRef.workspaceId,
            })
          : null;
  const pr = prEntry?.pr ?? null;
  const effectiveEnvId =
    explicitEnvId ??
    (prEntry ? (extractSapStoreKeyEnvironmentId(prEntry.key) ?? undefined) : undefined);
  const prId = typeof prIdOrRef === "string" ? prIdOrRef : (prIdOrRef.prId ?? pr?.id);
  if (pr?.activeJobId) {
    const active =
      state.jobsById[sapJobStoreKey(pr.activeJobId, effectiveEnvId)] ??
      (!effectiveEnvId ? state.jobsById[pr.activeJobId] : undefined);
    if (active && (active.state === "queued" || active.state === "running")) {
      return active;
    }
  }
  if (!prId) return null;
  const jobs = selectJobsForPr(
    state,
    prId,
    effectiveEnvId ? { environmentId: effectiveEnvId } : undefined,
  );
  return jobs.find((job) => job.state === "queued" || job.state === "running") ?? null;
}
