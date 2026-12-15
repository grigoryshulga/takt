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
  targetTone,
  type SapPanelTab,
} from "./models";
import type {
  SapContextRequest,
  SapContextResult,
  SapUiPreferences,
  SapWorkflowSettings,
} from "./sapRpcTypes";
import {
  describeAtcView,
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
} from "../navigation/navigationHistory";
import { resolveAtcGatePolicy } from "../settings/atcGatePolicy";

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
  | "table";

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
  | "withdrawn";

export function normalizeTerminalApprovalState(
  state: string | null | undefined,
): TerminalApprovalState | null {
  if (!state) return null;
  const normalized = state.trim().toLowerCase();
  if (normalized === "rejected") return "rejected";
  if (normalized === "confirmed") return "confirmed";
  if (normalized === "superseded") return "superseded";
  if (normalized === "withdrawn") return "withdrawn";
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

export interface SapStoreState {
  readonly activeWorkspaceId: string | null;
  readonly byWorkspaceId: Readonly<Record<string, WorkspaceSapSlice>>;
  readonly agentDeliveryMode: SapAgentDeliveryMode;
  readonly autoNotifyChat: boolean;
  readonly uiPreferences: SapUiPreferences;
  readonly workflowSettings: SapWorkflowSettings;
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
  openDiff(workspaceId: string, payload: DiffSnapshotPayload): void;
  openDiffFallback(workspaceId: string, fallback: SapDiffFallback): void;
  clearDiff(workspaceId: string): void;
  clearDiffApproval(workspaceId: string, approvalId: string): void;
  openSapView(
    workspaceId: string,
    input: SapOpenViewInput,
    opts?: { readonly silent?: boolean | undefined },
  ): SapOpenedView | null;
  closeSapView(workspaceId: string, viewKey: string): void;
  closeAllSapViews(workspaceId: string): void;
  subscribeViewOpen(
    listener: (event: { readonly workspaceId: string; readonly view: SapOpenedView }) => void,
  ): () => void;
  openInspector(workspaceId: string, document: InspectorViewDocument): SapOpenedView | null;
  closeInspector(workspaceId: string, viewKey?: string | undefined): void;
  openTable(workspaceId: string, document: TableViewDocument): SapOpenedView | null;
  closeTable(workspaceId: string, viewKey?: string | undefined): void;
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
    worktreeTab: "pending",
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

function worktreeTabLabel(tab: MainTab): string {
  switch (normalizeWorktreeTab(tab)) {
    case "confirmed":
      return "Подтверждённые";
    case "summary":
      return "Сводка";
    case "pending":
    default:
      return "Ожидающие";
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
      agentDeliveryMode: initialDeliveryMode,
      autoNotifyChat: initialDeliveryMode !== "draft",
      uiPreferences: initialUiPreferences,
      workflowSettings: initialWorkflowSettings,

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
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: surface,
          ...(surface === "worktree" || surface === "repository" ? { navStack: [] } : {}),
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
          return {
            ...slice,
            activeSurface: "worktree",
            navStack: [],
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
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "operations",
          ...(slice.activeSurface !== "operations"
            ? { navStack: pushNavEntry(slice.navStack, navEntryForSlice(slice)) }
            : {}),
          ...(tab ? { operationsInitialTab: tab } : {}),
        }));
      },

      navigateRepository(workspaceId, opts) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "repository",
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
        }));
      },

      openDiff(workspaceId, payload) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "diff",
          ...(slice.activeSurface !== "diff"
            ? { navStack: pushNavEntry(slice.navStack, navEntryForSlice(slice)) }
            : {}),
          activeDiff: payload,
          diffFallback: null,
        }));
      },

      openDiffFallback(workspaceId, fallback) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "diff",
          ...(slice.activeSurface !== "diff"
            ? { navStack: pushNavEntry(slice.navStack, navEntryForSlice(slice)) }
            : {}),
          activeDiff: null,
          diffFallback: fallback,
        }));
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
          if (slice.activeDiff?.approval?.id !== approvalId) return slice;
          return {
            ...slice,
            activeDiff: null,
            diffFallback: null,
          };
        });
      },

      openSapView(workspaceId, input, opts) {
        if (!workspaceId) return null;
        let openedView: SapOpenedView | null = null;
        ensureAndUpdateSlice(workspaceId, (slice) => {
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
                return slice.lastOpenedViewKey === existing.viewKey
                  ? slice
                  : { ...slice, lastOpenedViewKey: existing.viewKey };
              }
              openedView = {
                kind: "inspector",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                document: mergedDoc,
                revision: existing.revision + 1,
              };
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
                return slice.lastOpenedViewKey === existing.viewKey
                  ? slice
                  : { ...slice, lastOpenedViewKey: existing.viewKey };
              }
              openedView = {
                kind: "table",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                document: canonicalDoc,
                revision: existing.revision + 1,
              };
            } else {
              openedView = {
                kind: "table",
                viewKey: descriptor.viewKey,
                title: descriptor.title,
                document: canonicalDoc,
                revision: 1,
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
          return {
            ...slice,
            openViews: { ...slice.openViews, [openedView.viewKey]: openedView },
            lastOpenedViewKey: openedView.viewKey,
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

      openInspector(workspaceId, document) {
        return get().openSapView(workspaceId, { kind: "inspector", document });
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

      openTable(workspaceId, document) {
        return get().openSapView(workspaceId, { kind: "table", document });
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
            activeSurface: previous.surface,
            worktreeTab: previous.worktreeTab,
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
): number {
  const slice = selectWorkspaceSlice(state, workspaceId);
  if (!slice) return 0;
  if (slice.reportedPendingApprovals !== null) return slice.reportedPendingApprovals;
  return (
    slice.activeAgentRequests +
    slice.unresolvedTransportCreation +
    slice.unresolvedPlans.length +
    slice.orphanedRecoveryPlans.filter((plan) => plan.orphaned).length
  );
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
