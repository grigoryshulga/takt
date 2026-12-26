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
  Workspace,
} from "./models";
import {
  isAgentTerminalProposal,
  normalizeInspectorDocument,
  normalizeTableDocument,
  normalizeWorktreeTab,
  readDiffDocument,
} from "./models";
import {
  readAgentDeliveryModePreference,
  writeAgentDeliveryModePreference,
  type SapAgentDeliveryMode,
  type SapUiModelContext,
} from "./sapAgentBridge";
import type {
  SapBackgroundJob,
  SapContextRequest,
  SapContextResult,
  SapJobChangedEvent,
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
  canNavigateBack as canBack,
  canNavigateForward as canFwd,
  createEmptyNavigationHistory,
  navigateHistoryBack as stepBack,
  navigateHistoryForward as stepFwd,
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
export type TerminalApprovalState =
  | "rejected"
  | "confirmed"
  | "dismissed"
  | "superseded"
  | "withdrawn"
  | "failed_preflight";
type OpsTab = "catalog" | "plans" | "history" | "recovery" | "bridge";
type ObjRef = { readonly type: string; readonly name: string };
type PrFilter = {
  readonly environmentId?: string | undefined;
  readonly repository?: string | undefined;
  readonly profileId?: string | undefined;
  readonly workspaceId?: string | undefined;
};
type EnvScope = { readonly environmentId?: string | undefined };
type SkipOpt = { readonly skipHistory?: boolean | undefined };
type DiffOpt = { readonly originEntry?: SapNavigationEntryInput | undefined };
type DumpTgt = {
  readonly date: string;
  readonly time: string;
  readonly user: string;
  readonly runtimeError?: string | undefined;
  readonly profileId?: string | null | undefined;
};
type DumpsOpt = {
  readonly date?: string | undefined;
  readonly program?: string | undefined;
  readonly user?: string | undefined;
  readonly profileId?: string | null | undefined;
};
type OmitDist<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export interface SapNavEntry {
  readonly surface: SapSurfaceMode;
  readonly worktreeTab: MainTab;
  readonly worktreeObjectFilter: string;
  readonly worktreeOnlyChanged?: boolean | undefined;
  readonly label: string;
}
export interface SapDiffFallback {
  readonly id: string;
  readonly message: string;
  readonly target?: ObjRef | undefined;
}
export interface GuardedRunContext {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}
type RepoSearchCache = {
  readonly mask: string;
  readonly type: string;
  readonly typeGroup: "" | RepositoryTypeGroup;
  readonly query: string;
  readonly entries: readonly {
    readonly type: string;
    readonly name: string;
    readonly description?: string | undefined;
    readonly packageName?: string | undefined;
    readonly isLeaf?: boolean | undefined;
  }[];
  readonly limitReached: boolean;
  readonly offset: number;
};
type RepoCodeCache = {
  readonly query: string;
  readonly packages: readonly string[];
  readonly userEditedPackages?: boolean | undefined;
  readonly regex: boolean;
  readonly limit: string;
  readonly searchedQuery: string;
  readonly matches: readonly {
    readonly objectType: string;
    readonly objectName: string;
    readonly line?: number | undefined;
    readonly lineNumber?: number | undefined;
    readonly text?: string | undefined;
  }[];
  readonly skipped: readonly string[];
  readonly truncated: boolean;
};
export interface WorkspaceSapSlice {
  readonly workspaceId: string;
  readonly generation: number;
  readonly loadingContext: boolean;
  readonly contextError: string;
  readonly workspace: Workspace | null;
  readonly attachable: AttachableWorktree | null;
  readonly canOperate: boolean;
  readonly activeSurface: SapSurfaceMode;
  readonly navStack: readonly SapNavEntry[];
  readonly navigationHistory: SapNavigationHistoryState;
  readonly pendingNavigationScroll: { readonly entryId: string; readonly scrollTop: number } | null;
  readonly worktreeTab: MainTab;
  readonly worktreeObjectFilter: string;
  readonly worktreeOnlyChanged: boolean;
  readonly operationsInitialTab: OpsTab;
  readonly repositoryInitialQuery: string;
  readonly repositoryState: {
    readonly mode: "search" | "code";
    readonly readProfileId?: string | null | undefined;
    readonly search: RepoSearchCache;
    readonly codeSearch: RepoCodeCache;
  };
  readonly inspectObjectTarget: ObjRef | null;
  readonly collisions: readonly Collision[];
  readonly newFileCount: number | null;
  readonly activeAgentRequests: number;
  readonly unresolvedTransportCreation: number;
  readonly reportedPendingApprovals: number | null;
  readonly unresolvedPlans: readonly Plan[];
  readonly orphanedRecoveryPlans: readonly RecoveryPlan[];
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

interface SapStoreData {
  readonly activeWorkspaceId: string | null;
  readonly byWorkspaceId: Readonly<Record<string, WorkspaceSapSlice>>;
  readonly sapPrByKey: Readonly<Record<string, SapPullRequest>>;
  readonly sapPrReviewDraftsByKey: Readonly<Record<string, readonly SapPrReviewDraftComment[]>>;
  readonly jobsById: Readonly<Record<string, SapBackgroundJob>>;
  readonly agentDeliveryMode: SapAgentDeliveryMode;
  readonly autoNotifyChat: boolean;
  readonly uiPreferences: SapUiPreferences;
  readonly workflowSettings: SapWorkflowSettings;
}

const TERM_MAP: Readonly<Record<string, TerminalApprovalState>> = {
  rejected: "rejected",
  confirmed: "confirmed",
  superseded: "superseded",
  withdrawn: "withdrawn",
  failed_preflight: "failed_preflight",
  dismissed: "dismissed",
  cancelled: "dismissed",
  canceled: "dismissed",
  expired: "dismissed",
};
export const normalizeTerminalApprovalState = (
  s: string | null | undefined,
): TerminalApprovalState | null => (s ? (TERM_MAP[s.trim().toLowerCase()] ?? null) : null);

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

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const opt = <T extends Record<string, unknown>>(
  o: T,
): { [K in keyof T]?: Exclude<T[K], undefined> } =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as {
    [K in keyof T]?: Exclude<T[K], undefined>;
  };
const pickOne = <T extends string>(v: unknown, words: string, fb: T): T =>
  typeof v === "string" && words.split(" ").includes(v) ? (v as T) : fb;
const normUi = (raw: unknown): SapUiPreferences => {
  if (!isRec(raw)) return DEFAULT_SAP_UI_PREFERENCES;
  const lim = Number(raw.se16RowLimit);
  return {
    diffLayout: raw.diffLayout === "split" ? "split" : "unified",
    se16RowLimit: lim === 50 || lim === 100 || lim === 200 || lim === 500 ? lim : 50,
    collapsePublicationSteps:
      typeof raw.collapsePublicationSteps === "boolean" ? raw.collapsePublicationSteps : true,
  };
};
const normWf = (raw: unknown, fb = DEFAULT_SAP_WORKFLOW_SETTINGS): SapWorkflowSettings => {
  if (!isRec(raw)) return fb;
  const b = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  return {
    ...resolveAtcGatePolicy(raw, fb),
    atcCheckVariant:
      typeof raw.atcCheckVariant === "string" ? raw.atcCheckVariant.trim() : fb.atcCheckVariant,
    architectureRulesEnabled: b(raw.architectureRulesEnabled, fb.architectureRulesEnabled),
    architectureRulesPath:
      typeof raw.architectureRulesPath === "string" && raw.architectureRulesPath.trim()
        ? raw.architectureRulesPath.trim()
        : fb.architectureRulesPath,
    abapUnitGateMode: pickOne(raw.abapUnitGateMode, "off warn block", fb.abapUnitGateMode),
    autoGroupEnabled: b(raw.autoGroupEnabled, fb.autoGroupEnabled),
    autoGroupMode: pickOne(raw.autoGroupMode, "jira_cts jira cts off", fb.autoGroupMode),
    autoSettleTrigger: pickOne(
      raw.autoSettleTrigger,
      "off after_test after_prod",
      fb.autoSettleTrigger,
    ),
    autoSettleAction: pickOne(raw.autoSettleAction, "settle settle_archive", fb.autoSettleAction),
    agentSyncEnabled: b(raw.agentSyncEnabled, fb.agentSyncEnabled),
    concurrentEditMode: pickOne(
      raw.concurrentEditMode,
      "pause_warn warn_only off",
      fb.concurrentEditMode,
    ),
  };
};
const readStored = <T>(k: string, norm: (r: unknown) => T, fb: T): T => {
  try {
    const r = globalThis.localStorage?.getItem(k);
    return r ? norm(JSON.parse(r)) : fb;
  } catch {
    return fb;
  }
};
const writeStored = (k: string, v: unknown) => {
  try {
    globalThis.localStorage?.setItem(k, JSON.stringify(v));
  } catch {
    /* ignore */
  }
};

const emptySlice = (workspaceId: string): WorkspaceSapSlice => ({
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
  repositoryState: {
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
  },
  inspectObjectTarget: null,
  collisions: [],
  newFileCount: null,
  activeAgentRequests: 0,
  unresolvedTransportCreation: 0,
  reportedPendingApprovals: null,
  unresolvedPlans: [],
  orphanedRecoveryPlans: [],
  settledApprovalIds: [],
  settledApprovalStates: {},
  terminalPlansById: {},
  activeDiff: null,
  diffHistoryByKey: {},
  diffFallback: null,
  openViews: {},
  lastOpenedViewKey: null,
});

const isProfileObj = (v: unknown): v is Workspace["profile"] =>
  isRec(v) &&
  typeof v.id === "string" &&
  typeof v.system === "string" &&
  typeof v.client === "string";
const isBoundWs = (v: unknown): v is Workspace =>
  isRec(v) &&
  typeof v.workspaceId === "string" &&
  v.workspaceId.length > 0 &&
  isProfileObj(v.profile) &&
  Array.isArray(v.transports);
const toAttachable = (v: unknown, fbId?: string): AttachableWorktree | null => {
  if (!isRec(v)) return null;
  const workspaceId =
    (typeof v.workspaceId === "string" && v.workspaceId) ||
    (typeof v.id === "string" && v.id) ||
    fbId;
  return workspaceId
    ? {
        workspaceId,
        name: typeof v.name === "string" && v.name ? v.name : "Текущее worktree",
        branch: typeof v.branch === "string" ? v.branch : "",
      }
    : null;
};

export function normalizeContextPayload(raw: unknown): SapContextResult {
  if (!isRec(raw)) return { workspace: null, attachable: null, canOperate: true };
  const metrics = (ws: Workspace | null) => ({
    canOperate: typeof raw.canOperate === "boolean" ? raw.canOperate : true,
    pendingApprovals: typeof raw.pendingApprovals === "number" ? raw.pendingApprovals : undefined,
    activeAgentRequests:
      typeof raw.activeAgentRequests === "number"
        ? raw.activeAgentRequests
        : ws && Array.isArray(ws.agentRequests)
          ? ws.agentRequests.length
          : undefined,
    unresolvedTransportCreation:
      typeof raw.unresolvedTransportCreation === "number"
        ? raw.unresolvedTransportCreation
        : ws
          ? ws.transportCreation &&
            !(ws.agentRequests ?? []).some((r) => r.id === ws.transportCreation?.requestId)
            ? 1
            : 0
          : undefined,
    collisions: Array.isArray(raw.collisions)
      ? (raw.collisions as readonly Collision[])
      : undefined,
    unresolvedPlans: Array.isArray(raw.unresolvedPlans)
      ? (raw.unresolvedPlans as readonly Plan[])
      : undefined,
    orphanedRecoveryPlans: Array.isArray(raw.orphanedRecoveryPlans)
      ? (raw.orphanedRecoveryPlans as readonly RecoveryPlan[])
      : undefined,
  });
  if (isBoundWs(raw.workspace))
    return { workspace: raw.workspace, attachable: null, ...metrics(raw.workspace) };
  if (
    raw.bound !== false &&
    typeof raw.workspaceId === "string" &&
    raw.workspaceId &&
    isProfileObj(raw.profile) &&
    (Array.isArray(raw.transports) || raw.bound === true)
  ) {
    const nested = isRec(raw.workspace) ? raw.workspace : undefined;
    const issues = Array.isArray(raw.issues)
      ? raw.issues
      : Array.isArray(nested?.issues)
        ? nested.issues
        : undefined;
    const ws = {
      workspaceId: raw.workspaceId,
      profile: raw.profile,
      transports: Array.isArray(raw.transports) ? (raw.transports as readonly string[]) : [],
      ...opt({
        baselines: isRec(raw.baselines) ? (raw.baselines as Workspace["baselines"]) : undefined,
        transportCreation: isRec(raw.transportCreation)
          ? (raw.transportCreation as unknown as Workspace["transportCreation"])
          : undefined,
        agentRequests: Array.isArray(raw.agentRequests)
          ? (raw.agentRequests as Workspace["agentRequests"])
          : undefined,
        issues,
      }),
    } as Workspace;
    return { workspace: ws, attachable: null, ...metrics(ws) };
  }
  const topId =
    typeof raw.workspaceId === "string" && raw.workspaceId ? raw.workspaceId : undefined;
  const attachable = isRec(raw.attachable)
    ? toAttachable(raw.attachable, topId)
    : isRec(raw.workspace)
      ? toAttachable(raw.workspace, topId)
      : topId
        ? toAttachable(raw, topId)
        : null;
  return { workspace: null, attachable, ...metrics(null) };
}

const cacheDiff = (
  c: Readonly<Record<string, DiffSnapshotPayload>>,
  k: string,
  p: DiffSnapshotPayload,
) => Object.fromEntries([...Object.entries(c).filter(([x]) => x !== k), [k, p]].slice(-8));
const wtLabel = (t: MainTab) =>
  normalizeWorktreeTab(t) === "transports" ? "Транспорты" : "Объекты";

function surfaceNavEntry(
  s: Pick<
    WorkspaceSapSlice,
    | "activeSurface"
    | "worktreeTab"
    | "worktreeObjectFilter"
    | "worktreeOnlyChanged"
    | "operationsInitialTab"
  >,
): SapNavigationEntryInput | null {
  if (s.activeSurface === "worktree") {
    const tab = normalizeWorktreeTab(s.worktreeTab);
    return {
      kind: "surface",
      label: wtLabel(tab),
      surface: {
        surface: "worktree",
        worktreeTab: tab,
        ...opt({ worktreeObjectFilter: s.worktreeObjectFilter.trim() || undefined }),
        worktreeOnlyChanged: s.worktreeOnlyChanged,
      },
    };
  }
  if (s.activeSurface === "repository")
    return { kind: "surface", label: "Репозиторий", surface: { surface: "repository" } };
  return s.activeSurface === "operations"
    ? {
        kind: "surface",
        label: "Операции",
        surface: { surface: "operations", operationsInitialTab: s.operationsInitialTab },
      }
    : null;
}

function diffKeyForPayload(p: DiffSnapshotPayload): string {
  if (p.contentDigest?.trim()) return `digest:${p.contentDigest.trim()}`;
  const raw = typeof p.rawText === "string" ? p.rawText : "";
  const parts = [
    p.viewId?.trim(),
    p.token?.trim(),
    p.reviewDigest?.trim(),
    p.approval?.id?.trim(),
    p.target?.type?.trim().toUpperCase(),
    p.target?.name?.trim().toUpperCase(),
    p.title?.trim(),
    Array.isArray(p.files) ? p.files[0]?.path?.trim() : undefined,
  ].filter(Boolean);
  const sfx = `${raw.length}:${raw.slice(0, 80)}`;
  return parts.length ? `${parts.join("|")}|${sfx}` : `raw:${sfx}`;
}

function diffNavEntry(p: DiffSnapshotPayload, diffKey: string): SapNavigationEntryInput {
  const files = Array.isArray(p.files) ? p.files : [];
  let [target, firstObj, title, firstPath, cnt] = [
    p.target?.name?.trim() ? p.target : undefined,
    files[0]?.object?.name?.trim() ? files[0]?.object : undefined,
    p.title?.trim() || undefined,
    files[0]?.path?.trim() || undefined,
    files.length,
  ];
  if (!target && !firstObj && !title && typeof p.rawText === "string" && p.rawText) {
    try {
      const parsed = readDiffDocument(p.rawText);
      const pf = Array.isArray(parsed.files) ? parsed.files : [];
      target = parsed.target?.name?.trim() ? parsed.target : target;
      firstObj = pf[0]?.object?.name?.trim() ? pf[0]?.object : firstObj;
      title = parsed.title?.trim() || title;
      firstPath = firstPath || pf[0]?.path?.trim() || undefined;
      cnt = cnt || pf.length;
    } catch {
      /* ignore */
    }
  }
  const label =
    target?.name?.trim() ||
    (cnt === 1 ? firstObj?.name?.trim() : undefined) ||
    title ||
    firstObj?.name?.trim() ||
    firstPath ||
    "Diff SAP";
  return {
    kind: "diff",
    diffKey,
    ...opt({
      objectType: target?.type?.trim() || firstObj?.type?.trim() || undefined,
      objectName: target?.name?.trim() || firstObj?.name?.trim() || undefined,
    }),
    label,
  };
}

export function navEntryForSlice(s: WorkspaceSapSlice): SapNavEntry {
  const lbl: Readonly<Record<string, string>> = {
    worktree: wtLabel(s.worktreeTab),
    repository: "Репозиторий",
    diff: "Diff SAP",
    history: "История версий",
    operations: "Операции",
  };
  return {
    surface: s.activeSurface,
    worktreeTab: s.worktreeTab,
    worktreeObjectFilter: s.worktreeObjectFilter,
    worktreeOnlyChanged: s.worktreeOnlyChanged,
    label: lbl[s.activeSurface] ?? "Worktree",
  };
}
const pushNav = (stack: readonly SapNavEntry[], e: SapNavEntry): readonly SapNavEntry[] => {
  const t = stack.at(-1);
  return t &&
    t.surface === e.surface &&
    t.worktreeTab === e.worktreeTab &&
    t.worktreeObjectFilter === e.worktreeObjectFilter &&
    t.worktreeOnlyChanged === e.worktreeOnlyChanged &&
    t.label === e.label
    ? stack
    : [...stack, e].slice(-16);
};
const sameRoute = (a: Workspace | null | undefined, b: Workspace | null | undefined): boolean =>
  !a || !b
    ? a === b
    : a.profile.id === b.profile.id &&
      a.profile.system === b.profile.system &&
      a.profile.client === b.profile.client;

function upsertView(
  ex: SapOpenedView | undefined,
  same: boolean,
  next: OmitDist<SapOpenedView, "revision">,
): { readonly view: SapOpenedView; readonly reused: boolean } {
  if (ex && ex.kind === next.kind && same) return { view: ex, reused: true };
  return {
    view: { ...next, revision: ex?.kind === next.kind ? ex.revision + 1 : 1 } as SapOpenedView,
    reused: false,
  };
}

function resolveOpenedView(
  slice: WorkspaceSapSlice,
  input: SapOpenViewInput,
): { readonly view: SapOpenedView; readonly reused: boolean } | null {
  switch (input.kind) {
    case "inspector": {
      const norm = normalizeInspectorDocument(input.document);
      const d = describeInspectorView(norm);
      if (!d) return null;
      const doc: InspectorViewDocument = {
        ...norm,
        ...(d.kind === "fm"
          ? { objectType: "FUNC", functionName: d.functionName }
          : d.kind === "whereUsed"
            ? { ...opt({ objectType: d.objectType }), objectName: d.objectName }
            : { objectType: d.objectType, objectName: d.objectName }),
      };
      const ex = slice.openViews[d.viewKey];
      const has = [
        doc.overview,
        doc.whereUsed,
        doc.unit,
        doc.diagnostics,
        doc.viewId,
        doc.initialMethod,
        doc.highlightLine,
        doc.scrollTop,
      ].some((v) => v !== undefined);
      const merged: InspectorViewDocument =
        ex?.kind === "inspector"
          ? {
              ...ex.document,
              ...doc,
              ...opt({
                overview: doc.overview ?? ex.document.overview,
                whereUsed: doc.whereUsed ?? ex.document.whereUsed,
                unit: doc.unit ?? ex.document.unit,
                diagnostics: doc.diagnostics ?? ex.document.diagnostics,
              }),
            }
          : doc;
      return upsertView(
        ex,
        ex?.kind === "inspector" &&
          (!has || JSON.stringify(ex.document) === JSON.stringify(merged)),
        { kind: "inspector", viewKey: d.viewKey, title: d.title, document: merged },
      );
    }
    case "table": {
      const norm = normalizeTableDocument(input.document);
      const d = describeTableView(norm);
      if (!d) return null;
      const doc: TableViewDocument = { ...norm, tableName: d.tableName };
      const ex = slice.openViews[d.viewKey];
      const has = [doc.data, doc.definition, doc.viewId, doc.where, doc.mode, doc.kind].some(
        (v) => v !== undefined,
      );
      return upsertView(
        ex,
        ex?.kind === "table" && (!has || JSON.stringify(ex.document) === JSON.stringify(doc)),
        { kind: "table", viewKey: d.viewKey, title: d.title, document: doc },
      );
    }
    case "ddic": {
      const d = describeDdicView(input.target, input.profileId);
      if (!d) return null;
      const ex = slice.openViews[d.viewKey];
      const initialDetails =
        input.initialDetails ?? (ex?.kind === "ddic" ? ex.initialDetails : undefined);
      return upsertView(ex, ex?.kind === "ddic" && ex.initialDetails === initialDetails, {
        kind: "ddic",
        viewKey: d.viewKey,
        title: d.title,
        target: { type: d.objectType, name: d.objectName },
        ...opt({ profileId: d.profileId, initialDetails }),
      });
    }
    case "dumpsList": {
      const d = describeDumpsListView(input);
      const ex = slice.openViews[d.viewKey];
      return upsertView(
        ex,
        ex?.kind === "dumpsList" &&
          ex.user === d.user &&
          ex.date === d.date &&
          ex.program === d.program,
        d,
      );
    }
    case "dump": {
      const d = describeDumpView(input);
      if (!d) return null;
      const ex = slice.openViews[d.viewKey];
      const runtimeError = d.runtimeError ?? (ex?.kind === "dump" ? ex.runtimeError : undefined);
      const title = d.runtimeError ? d.title : ex?.kind === "dump" ? ex.title : d.title;
      return upsertView(
        ex,
        ex?.kind === "dump" && ex.runtimeError === runtimeError && ex.title === title,
        { ...d, title, ...opt({ runtimeError }) },
      );
    }
    case "atc": {
      const d = describeAtcView(input);
      if (!d) return null;
      const ex = slice.openViews[d.viewKey];
      const variant = d.variant ?? (ex?.kind === "atc" ? ex.variant : undefined);
      const autoRun = input.autoRun ?? (ex?.kind === "atc" ? ex.autoRun : undefined);
      const initialResult =
        input.initialResult !== undefined
          ? input.initialResult
          : ex?.kind === "atc"
            ? ex.initialResult
            : undefined;
      return upsertView(
        ex,
        ex?.kind === "atc" &&
          ex.variant === variant &&
          ex.autoRun === autoRun &&
          ex.initialResult === initialResult,
        { ...d, ...opt({ variant, autoRun, initialResult }) },
      );
    }
    case "transport": {
      const d = describeTransportView(input);
      if (!d) return null;
      const ex = slice.openViews[d.viewKey];
      const initialInspect =
        input.initialInspect !== undefined
          ? input.initialInspect
          : ex?.kind === "transport"
            ? ex.initialInspect
            : undefined;
      return upsertView(ex, ex?.kind === "transport" && ex.initialInspect === initialInspect, {
        ...d,
        ...opt({ initialInspect }),
      });
    }
    default: {
      const d = describeHistoryView(input.target, input.profileId);
      if (!d) return null;
      const ex = slice.openViews[d.viewKey];
      return upsertView(ex, ex?.kind === "history", {
        kind: "history",
        viewKey: d.viewKey,
        title: d.title,
        target: { type: d.objectType, name: d.objectName },
        ...opt({ profileId: d.profileId }),
      });
    }
  }
}

type SetFn = (fn: (s: SapStoreData) => Partial<SapStoreData> | SapStoreData) => void;
type GetFn = () => SapStoreData;

function buildSapStore(set: SetFn, get: GetFn) {
  const controllers = new Map<string, AbortController>();
  const viewListeners = new Set<
    (e: { readonly workspaceId: string; readonly view: SapOpenedView }) => void
  >();
  const abortWs = (wsId: string) => {
    for (const [k, c] of controllers)
      if (k.startsWith(`${wsId}::`)) {
        c.abort();
        controllers.delete(k);
      }
  };

  const mutate = (
    wsId: string,
    createMissing: boolean,
    fn: (s: WorkspaceSapSlice) => WorkspaceSapSlice,
  ) =>
    set((st) => {
      const ex = st.byWorkspaceId[wsId];
      const s = ex ?? (createMissing ? emptySlice(wsId) : undefined);
      if (!s) return st;
      const next = fn(s);
      return next === ex ? st : { byWorkspaceId: { ...st.byWorkspaceId, [wsId]: next } };
    });
  const upd = (wsId: string, fn: (s: WorkspaceSapSlice) => WorkspaceSapSlice) =>
    mutate(wsId, false, fn);
  const ens = (wsId: string, fn: (s: WorkspaceSapSlice) => WorkspaceSapSlice) =>
    mutate(wsId, true, fn);

  const dropViews = (
    s: WorkspaceSapSlice,
    pred: (k: string, v: SapOpenedView) => boolean,
  ): WorkspaceSapSlice => {
    const kept = Object.entries(s.openViews).filter(([k, v]) => !pred(k, v));
    if (kept.length === Object.keys(s.openViews).length) return s;
    const openViews = Object.fromEntries(kept);
    return {
      ...s,
      openViews,
      lastOpenedViewKey:
        s.lastOpenedViewKey && openViews[s.lastOpenedViewKey]
          ? s.lastOpenedViewKey
          : (kept.at(-1)?.[0] ?? null),
    };
  };
  const closeKind = (wsId: string, kind: "inspector" | "table", viewKey?: string) =>
    upd(wsId, (s) => {
      const c = dropViews(s, (k, v) => (viewKey ? k === viewKey : v.kind === kind));
      return c.activeSurface === kind ? { ...c, activeSurface: "worktree" } : c;
    });

  const stepHistory = (wsId: string, dir: "back" | "fwd"): SapNavigationEntry | null => {
    let target: SapNavigationEntry | null = null;
    if (wsId)
      upd(wsId, (s) => {
        const res = dir === "back" ? stepBack(s.navigationHistory) : stepFwd(s.navigationHistory);
        if (!res.entry) return s;
        target = res.entry;
        return {
          ...s,
          navigationHistory: res.state,
          pendingNavigationScroll:
            res.entry.scrollTop !== undefined
              ? { entryId: res.entry.id, scrollTop: res.entry.scrollTop }
              : null,
        };
      });
    return target;
  };

  const openDiffState = (
    wsId: string,
    opts: DiffOpt | undefined,
    next: (s: WorkspaceSapSlice) => {
      readonly nav: SapNavigationEntryInput;
      readonly activeDiff: DiffSnapshotPayload | null;
      readonly cache?: readonly [string, DiffSnapshotPayload];
      readonly fallback: SapDiffFallback | null;
    },
  ) =>
    upd(wsId, (s) => {
      let diffCache = s.diffHistoryByKey;
      let navHist = s.navigationHistory;
      const prevKey = s.activeDiff ? diffKeyForPayload(s.activeDiff) : null;
      if (s.activeDiff && prevKey) diffCache = cacheDiff(diffCache, prevKey, s.activeDiff);
      if (opts?.originEntry) navHist = pushNavigationEntry(navHist, opts.originEntry);
      else if (s.activeSurface !== "diff") {
        const o = surfaceNavEntry(s);
        if (o) navHist = pushNavigationEntry(navHist, o);
      } else if (!navHist.entries.length && s.activeDiff && prevKey)
        navHist = pushNavigationEntry(navHist, diffNavEntry(s.activeDiff, prevKey));
      const r = next(s);
      return {
        ...s,
        activeSurface: "diff",
        lastOpenedViewKey: null,
        pendingNavigationScroll: null,
        ...(s.activeSurface !== "diff"
          ? { navStack: pushNav(s.navStack, navEntryForSlice(s)) }
          : {}),
        navigationHistory: pushNavigationEntry(navHist, r.nav),
        activeDiff: r.activeDiff,
        diffHistoryByKey: r.cache ? cacheDiff(diffCache, r.cache[0], r.cache[1]) : diffCache,
        diffFallback: r.fallback,
      };
    });

  const removeDrafts = (prKey: string, ids: ReadonlySet<string>) =>
    set((st) => {
      const ex = st.sapPrReviewDraftsByKey[prKey];
      if (!ex?.length) return st;
      const kept = ex.filter((i) => !ids.has(i.id));
      if (kept.length === ex.length) return st;
      if (kept.length)
        return { sapPrReviewDraftsByKey: { ...st.sapPrReviewDraftsByKey, [prKey]: kept } };
      const { [prKey]: _, ...rest } = st.sapPrReviewDraftsByKey;
      return { sapPrReviewDraftsByKey: rest };
    });

  const patchPrForJob = (
    st: SapStoreData,
    envId: string | undefined,
    q: PrFilter & { readonly prId?: string | undefined; readonly prNumber?: number | undefined },
    jobId: string,
    jobState: SapBackgroundJob["state"],
    fn: (ex: SapPullRequest) => Partial<SapPullRequest>,
  ) => {
    const prKey = findPrKey(st.sapPrByKey, { environmentId: envId, ...q });
    const exPr = prKey ? st.sapPrByKey[prKey] : undefined;
    if (!prKey || !exPr) return st.sapPrByKey;
    const activeJobId = isActiveJob(jobState)
      ? jobId
      : exPr.activeJobId === jobId
        ? undefined
        : exPr.activeJobId;
    return { ...st.sapPrByKey, [prKey]: { ...exPr, activeJobId, ...fn(exPr) } };
  };

  const setAgentDeliveryMode = (mode: SapAgentDeliveryMode) => {
    writeAgentDeliveryModePreference(mode);
    const autoNotifyChat = mode !== "draft";
    set((s) =>
      s.agentDeliveryMode === mode && s.autoNotifyChat === autoNotifyChat
        ? s
        : { agentDeliveryMode: mode, autoNotifyChat },
    );
  };

  async function runGuarded<T>(
    wsId: string,
    channel: RequestChannel,
    task: (ctx: GuardedRunContext) => Promise<T>,
  ): Promise<T | undefined> {
    if (!get().byWorkspaceId[wsId]) ens(wsId, (s) => s);
    const key = `${wsId}::${channel}`;
    controllers.get(key)?.abort();
    const ctrl = new AbortController();
    controllers.set(key, ctrl);
    const gen = get().byWorkspaceId[wsId]?.generation ?? 0;
    const isCurrent = () =>
      !ctrl.signal.aborted && (get().byWorkspaceId[wsId]?.generation ?? 0) === gen;
    try {
      return await task({ signal: ctrl.signal, isCurrent });
    } catch (err) {
      if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError"))
        return undefined;
      throw err;
    } finally {
      if (controllers.get(key) === ctrl) controllers.delete(key);
    }
  }

  function openSapView(
    wsId: string,
    input: SapOpenViewInput,
    opts?: SkipOpt & { readonly silent?: boolean | undefined },
  ): SapOpenedView | null {
    if (!wsId) return null;
    let opened: SapOpenedView | null = null;
    ens(wsId, (s) => {
      const res = resolveOpenedView(s, input);
      if (!res) return s;
      opened = res.view;
      let navHist = s.navigationHistory;
      if (
        !opts?.silent &&
        !opts?.skipHistory &&
        (opened.kind === "ddic" || opened.kind === "inspector" || opened.kind === "table")
      ) {
        if (
          s.lastOpenedViewKey === null &&
          (s.activeSurface === "worktree" ||
            s.activeSurface === "operations" ||
            (s.activeSurface === "repository" && s.inspectObjectTarget === null))
        ) {
          const o = surfaceNavEntry(s);
          if (o) navHist = pushNavigationEntry(navHist, o);
        }
        const entry: SapNavigationEntryInput =
          opened.kind === "ddic"
            ? {
                kind: "ddic",
                viewKey: opened.viewKey,
                objectType: opened.target.type,
                objectName: opened.target.name,
                label: opened.title,
              }
            : opened.kind === "table"
              ? {
                  kind: "view",
                  viewKey: opened.viewKey,
                  objectType: "TABL",
                  objectName: opened.document.tableName,
                  label: opened.title,
                }
              : {
                  kind: "view",
                  viewKey: opened.viewKey,
                  ...opt({
                    objectType: opened.document.objectType || undefined,
                    objectName: opened.document.objectName || undefined,
                  }),
                  label: opened.title,
                };
        navHist = pushNavigationEntry(navHist, entry);
      }
      if (res.reused)
        return s.lastOpenedViewKey === opened.viewKey && navHist === s.navigationHistory
          ? s
          : { ...s, lastOpenedViewKey: opened.viewKey, navigationHistory: navHist };
      return {
        ...s,
        openViews: { ...s.openViews, [opened.viewKey]: opened },
        lastOpenedViewKey: opened.viewKey,
        navigationHistory: navHist,
      };
    });
    if (opened && !opts?.silent)
      for (const l of viewListeners) l({ workspaceId: wsId, view: opened });
    return opened;
  }

  const initialDelivery = readAgentDeliveryModePreference();
  return {
    activeWorkspaceId: null as string | null,
    byWorkspaceId: {} as Readonly<Record<string, WorkspaceSapSlice>>,
    sapPrByKey: {} as Readonly<Record<string, SapPullRequest>>,
    sapPrReviewDraftsByKey: {} as Readonly<Record<string, readonly SapPrReviewDraftComment[]>>,
    jobsById: {} as Readonly<Record<string, SapBackgroundJob>>,
    agentDeliveryMode: initialDelivery,
    autoNotifyChat: initialDelivery !== "draft",
    uiPreferences: readStored(SAP_UI_PREFERENCES_STORAGE_KEY, normUi, DEFAULT_SAP_UI_PREFERENCES),
    workflowSettings: readStored(
      SAP_WORKFLOW_SETTINGS_STORAGE_KEY,
      normWf,
      DEFAULT_SAP_WORKFLOW_SETTINGS,
    ),

    addSapPrReviewDraft(
      prKey: string,
      draft: Omit<SapPrReviewDraftComment, "id"> & { readonly id?: string | undefined },
    ): SapPrReviewDraftComment {
      const created: SapPrReviewDraftComment = {
        id: draft.id?.trim() || nextSapPrReviewDraftId(),
        path: draft.path,
        line: draft.line,
        side: draft.side,
        body: draft.body,
      };
      set((st) => ({
        sapPrReviewDraftsByKey: {
          ...st.sapPrReviewDraftsByKey,
          [prKey]: [...(st.sapPrReviewDraftsByKey[prKey] ?? EMPTY_SAP_PR_REVIEW_DRAFTS), created],
        },
      }));
      return created;
    },
    updateSapPrReviewDraft(prKey: string, draftId: string, body: string) {
      set((st) => {
        const ex = st.sapPrReviewDraftsByKey[prKey];
        if (!ex?.length) return st;
        let ch = false;
        const next = ex.map((i) =>
          i.id === draftId && i.body !== body ? ((ch = true), { ...i, body }) : i,
        );
        return ch
          ? { sapPrReviewDraftsByKey: { ...st.sapPrReviewDraftsByKey, [prKey]: next } }
          : st;
      });
    },
    removeSapPrReviewDraft: (prKey: string, id: string) => removeDrafts(prKey, new Set([id])),
    removeSapPrReviewDrafts: (prKey: string, ids: readonly string[]) => {
      if (ids.length) removeDrafts(prKey, new Set(ids));
    },
    clearSapPrReviewDrafts: (prKey: string) =>
      set((st) => {
        if (!(prKey in st.sapPrReviewDraftsByKey)) return st;
        const { [prKey]: _, ...rest } = st.sapPrReviewDraftsByKey;
        return { sapPrReviewDraftsByKey: rest };
      }),

    hydratePrs(prs: readonly SapPullRequest[], scope?: Omit<PrFilter, "profileId">) {
      const [envId, wsId] = [
        normalizeEnvId(scope?.environmentId),
        scope?.workspaceId?.trim() || undefined,
      ];
      if (!prs.length && !wsId) return;
      set((st) => {
        let ch = false;
        const next: Record<string, SapPullRequest> = { ...st.sapPrByKey };
        const inc = new Set<string>();
        for (const pr of prs) {
          const k = sapPrStoreKeyForPr(pr, envId);
          inc.add(k);
          const ex = next[k];
          if (ex && isNewerTs(ex.updatedAt, pr.updatedAt)) continue;
          const live =
            ex &&
            !isNewerTs(pr.updatedAt, ex.updatedAt) &&
            ex.activeJobId &&
            !pr.activeJobId &&
            isActiveJob(st.jobsById[sapJobStoreKey(ex.activeJobId, envId)]?.state);
          next[k] = live
            ? {
                ...pr,
                activeJobId: ex.activeJobId,
                ...opt({ mergeJob: pr.mergeJob ?? ex.mergeJob }),
              }
            : pr;
          ch = true;
        }
        if (wsId)
          for (const [k, ex] of Object.entries(next)) {
            if (
              (envId
                ? extractSapStoreKeyEnvironmentId(k) === envId
                : extractSapStoreKeyEnvironmentId(k) === null) &&
              ex.workspaceId === wsId &&
              !inc.has(k)
            ) {
              delete next[k];
              ch = true;
            }
          }
        return ch ? { sapPrByKey: next } : st;
      });
    },
    hydrateJobs(jobs: readonly SapBackgroundJob[], scope?: EnvScope) {
      if (!jobs.length) return;
      const envId = normalizeEnvId(scope?.environmentId);
      set((st) => {
        let ch = false;
        const next = { ...st.jobsById };
        for (const j of jobs) {
          if (!j.id) continue;
          const k = sapJobStoreKey(j.id, envId);
          if (!next[k] || !ignoreJob(next[k]!, j.state, j.updatedAt)) {
            next[k] = j;
            ch = true;
          }
        }
        return ch ? { jobsById: next } : st;
      });
    },
    applyPrEvent(ev: SapPrChangedEvent & EnvScope) {
      const envId = normalizeEnvId(ev.environmentId);
      set((st) => {
        if (ev.pr) {
          const k = sapPrStoreKeyForPr(ev.pr, envId);
          const ex = st.sapPrByKey[k];
          return ex && isNewerTs(ex.updatedAt, ev.pr.updatedAt)
            ? st
            : { sapPrByKey: { ...st.sapPrByKey, [k]: ev.pr } };
        }
        const k = findPrKey(st.sapPrByKey, {
          environmentId: envId,
          prId: ev.prId,
          prNumber: ev.prNumber,
          workspaceId: ev.workspaceId,
        });
        const ex = k ? st.sapPrByKey[k] : undefined;
        return !k || !ev.state || !ex || ex.state === ev.state
          ? st
          : { sapPrByKey: { ...st.sapPrByKey, [k]: { ...ex, state: ev.state } } };
      });
    },
    applyJobEvent(ev: SapJobChangedEvent & EnvScope) {
      const j = ev.job;
      if (!j?.id) return;
      const envId = normalizeEnvId(ev.environmentId);
      const k = sapJobStoreKey(j.id, envId);
      set((st) => {
        if (st.jobsById[k] && ignoreJob(st.jobsById[k]!, j.state, j.updatedAt)) return st;
        const sapPrByKey = patchPrForJob(
          st,
          envId,
          {
            prId: ev.prId ?? j.prId,
            prNumber: ev.prNumber ?? j.prNumber,
            workspaceId: ev.workspaceId ?? j.workspaceId,
            profileId: j.profileId,
          },
          j.id,
          j.state,
          (exPr) => {
            const sameMj = exPr.mergeJob?.jobId === j.id ? exPr.mergeJob : undefined;
            const mergeJob =
              j.kind === "pr_merge" || j.kind === "pr_reconcile"
                ? {
                    jobId: j.id,
                    commitOid: j.commitOid,
                    state: j.state,
                    phase: j.phase,
                    label: j.label,
                    completedSteps: j.completedSteps,
                    totalSteps: j.totalSteps,
                    pct: j.pct,
                    startedAt: j.startedAt,
                    ...opt({
                      resumeAttempt: j.resumeAttempt,
                      maxResumeAttempts: j.maxResumeAttempts,
                      createdTransport: j.createdTransport || undefined,
                      pendingTransportCreate: sameMj?.pendingTransportCreate,
                      transportCreateAttemptedAt: sameMj?.transportCreateAttemptedAt,
                      finishedAt: j.finishedAt || undefined,
                      errorCode: j.errorCode || undefined,
                      errorMessage: j.errorMessage || undefined,
                    }),
                  }
                : exPr.mergeJob;
            return opt({
              mergeJob,
              resolvedTransport:
                !exPr.resolvedTransport && j.createdTransport ? j.createdTransport : undefined,
            });
          },
        );
        return { jobsById: { ...st.jobsById, [k]: j }, sapPrByKey };
      });
    },
    applyMergeProgressEvent(ev: SapPrMergeProgressEvent & EnvScope) {
      if (!ev.jobId || !ev.prId) return;
      const envId = normalizeEnvId(ev.environmentId);
      const k = sapJobStoreKey(ev.jobId, envId);
      set((st) => {
        const ex = st.jobsById[k];
        if (ex && isTermJob(ex.state) && !isTermJob(ev.state)) return st;
        const { phase, label, completedSteps, totalSteps, pct, stepStates } = ev.progress;
        const merged: SapBackgroundJob = {
          ...ex,
          id: ev.jobId,
          kind: ex?.kind ?? "pr_merge",
          workspaceId: ev.workspaceId ?? ex?.workspaceId ?? "",
          profileId: ex?.profileId ?? "",
          prId: ev.prId,
          prNumber: ev.prNumber ?? ex?.prNumber ?? 0,
          commitOid: ex?.commitOid ?? "",
          state: ev.state,
          phase,
          label,
          completedSteps,
          totalSteps,
          pct,
          ...opt({ stepStates }),
          startedAt: ex?.startedAt ?? "",
          updatedAt: ex?.updatedAt ?? "",
        };
        const sapPrByKey = patchPrForJob(
          st,
          envId,
          { prId: ev.prId, prNumber: ev.prNumber, workspaceId: ev.workspaceId },
          ev.jobId,
          ev.state,
          (exPr) => ({
            mergeJob: {
              ...exPr.mergeJob,
              jobId: ev.jobId,
              state: ev.state,
              phase,
              label,
              completedSteps,
              totalSteps,
              pct,
            },
          }),
        );
        return { jobsById: { ...st.jobsById, [k]: merged }, sapPrByKey };
      });
    },

    setAgentDeliveryMode,
    setAutoNotifyChat: (enabled: boolean) => setAgentDeliveryMode(enabled ? "immediate" : "draft"),
    setUiPreferences: (patch: Partial<SapUiPreferences>) =>
      set((st) => {
        const uiPreferences = normUi({ ...st.uiPreferences, ...patch });
        writeStored(SAP_UI_PREFERENCES_STORAGE_KEY, uiPreferences);
        return { uiPreferences };
      }),
    setWorkflowSettings: (patch: Partial<SapWorkflowSettings>) =>
      set((st) => {
        const workflowSettings = normWf(patch, st.workflowSettings);
        writeStored(SAP_WORKFLOW_SETTINGS_STORAGE_KEY, workflowSettings);
        const agentDeliveryMode: SapAgentDeliveryMode =
          patch.agentSyncEnabled === undefined
            ? st.agentDeliveryMode
            : workflowSettings.agentSyncEnabled
              ? "immediate"
              : "draft";
        if (patch.agentSyncEnabled !== undefined)
          writeAgentDeliveryModePreference(agentDeliveryMode);
        return {
          workflowSettings,
          agentDeliveryMode,
          autoNotifyChat: agentDeliveryMode !== "draft",
        };
      }),
    recordLastAgentAction: (
      wsId: string,
      lastAgentAction: NonNullable<SapUiModelContext["lastAction"]>,
    ) => {
      if (wsId) ens(wsId, (s) => ({ ...s, lastAgentAction }));
    },

    setActiveWorkspace(wsId: string | null) {
      const prev = get().activeWorkspaceId;
      if (prev === wsId) return;
      if (prev) abortWs(prev);
      set((st) => {
        const byWorkspaceId = { ...st.byWorkspaceId };
        if (prev && byWorkspaceId[prev])
          byWorkspaceId[prev] = {
            ...byWorkspaceId[prev],
            generation: byWorkspaceId[prev].generation + 1,
            loadingContext: false,
          };
        if (wsId) {
          const n = byWorkspaceId[wsId] ?? emptySlice(wsId);
          byWorkspaceId[wsId] = { ...n, generation: n.generation + 1 };
        }
        return { activeWorkspaceId: wsId, byWorkspaceId };
      });
    },
    runGuarded,
    async loadWorkspaceContext(
      client: SapApiClient,
      wsId: string,
      hints?: SapContextRequest,
      channel: RequestChannel = "context",
    ) {
      ens(wsId, (s) => ({ ...s, loadingContext: true, contextError: "" }));
      await runGuarded(wsId, channel, async ({ signal, isCurrent }) => {
        try {
          const raw = (await client.request("sap.context", hints ?? {}, {
            signal,
            caller: {
              surface: "panel",
              contributionId: "sap",
              workspaceId: wsId,
              ...opt({ threadId: hints?.threadId || undefined }),
            },
          })) as unknown;
          if (!isCurrent()) return;
          const d = normalizeContextPayload(raw);
          upd(wsId, (s) => ({
            ...s,
            loadingContext: false,
            contextError: "",
            workspace: d.workspace,
            attachable: d.attachable,
            canOperate: d.canOperate,
            collisions: d.collisions ?? s.collisions,
            activeAgentRequests: d.activeAgentRequests ?? s.activeAgentRequests,
            unresolvedTransportCreation:
              d.unresolvedTransportCreation ?? s.unresolvedTransportCreation,
            reportedPendingApprovals:
              d.pendingApprovals !== undefined
                ? d.pendingApprovals
                : d.unresolvedPlans !== undefined
                  ? null
                  : s.reportedPendingApprovals,
            unresolvedPlans: d.unresolvedPlans ?? s.unresolvedPlans,
            orphanedRecoveryPlans: d.orphanedRecoveryPlans ?? s.orphanedRecoveryPlans,
          }));
        } catch (err) {
          if (isCurrent())
            upd(wsId, (s) => ({
              ...s,
              loadingContext: false,
              contextError:
                err instanceof Error && err.message
                  ? err.message
                  : "Не удалось загрузить маршрут SAP.",
            }));
        }
      });
    },

    setSurface: (wsId: string, surface: SapSurfaceMode) =>
      upd(wsId, (s) => {
        const activeSurface = surface === "operations" ? "worktree" : surface;
        return {
          ...s,
          activeSurface,
          ...(activeSurface === "worktree" || activeSurface === "repository"
            ? { navStack: [] }
            : {}),
        };
      }),
    navigateWorktreeTab: (
      wsId: string,
      tab: MainTab,
      objectFilter?: string,
      opts?: { readonly onlyChanged?: boolean | undefined },
    ) =>
      upd(wsId, (s) => {
        const worktreeTab = normalizeWorktreeTab(tab);
        const worktreeOnlyChanged =
          tab === "local" ? true : (opts?.onlyChanged ?? s.worktreeOnlyChanged);
        const worktreeObjectFilter = objectFilter ?? s.worktreeObjectFilter;
        const e =
          s.activeSurface === "diff" && s.navigationHistory.entries.length
            ? surfaceNavEntry({
                ...s,
                activeSurface: "worktree",
                worktreeTab,
                worktreeObjectFilter,
                worktreeOnlyChanged,
              })
            : null;
        return {
          ...s,
          activeSurface: "worktree",
          lastOpenedViewKey: null,
          navStack: [],
          navigationHistory: e ? pushNavigationEntry(s.navigationHistory, e) : s.navigationHistory,
          worktreeTab,
          worktreeOnlyChanged,
          worktreeObjectFilter,
        };
      }),
    setWorktreeOnlyChanged: (wsId: string, onlyChanged: boolean) =>
      upd(wsId, (s) =>
        s.worktreeOnlyChanged === onlyChanged ? s : { ...s, worktreeOnlyChanged: onlyChanged },
      ),
    navigateRepository: (
      wsId: string,
      opts?: {
        readonly query?: string | undefined;
        readonly inspectObject?: ObjRef | null | undefined;
        readonly readProfileId?: string | null | undefined;
      },
    ) =>
      upd(wsId, (s) => {
        const e =
          s.activeSurface === "diff" && s.navigationHistory.entries.length
            ? surfaceNavEntry({ ...s, activeSurface: "repository" })
            : null;
        return {
          ...s,
          activeSurface: "repository",
          lastOpenedViewKey: null,
          navigationHistory: e ? pushNavigationEntry(s.navigationHistory, e) : s.navigationHistory,
          ...(s.activeSurface !== "repository"
            ? { navStack: pushNav(s.navStack, navEntryForSlice(s)) }
            : {}),
          ...opt({ repositoryInitialQuery: opts?.query }),
          ...(opts && "inspectObject" in opts
            ? { inspectObjectTarget: opts.inspectObject ?? null }
            : {}),
          ...(opts && "readProfileId" in opts
            ? {
                repositoryState: {
                  ...s.repositoryState,
                  readProfileId: opts.readProfileId ?? null,
                },
              }
            : {}),
        };
      }),

    openDiff: (wsId: string, payload: DiffSnapshotPayload, opts?: DiffOpt) =>
      openDiffState(wsId, opts, () => {
        const k = diffKeyForPayload(payload);
        return {
          nav: diffNavEntry(payload, k),
          activeDiff: payload,
          cache: [k, payload],
          fallback: null,
        };
      }),
    openDiffFallback: (wsId: string, fb: SapDiffFallback, opts?: DiffOpt) =>
      openDiffState(wsId, opts, () => ({
        nav: {
          kind: "diff",
          diffKey: `fallback:${fb.id}`,
          ...opt({
            objectType: fb.target?.type || undefined,
            objectName: fb.target?.name || undefined,
          }),
          label: fb.target?.name?.trim() || "Diff SAP",
        },
        activeDiff: null,
        fallback: fb,
      })),
    restoreNavigationSurface: (wsId: string, snap: SapNavigationSurfaceSnapshot) =>
      upd(wsId, (s) => ({
        ...s,
        activeSurface: snap.surface === "operations" ? "worktree" : snap.surface,
        inspectObjectTarget: null,
        lastOpenedViewKey: null,
        ...(snap.surface === "worktree" || snap.surface === "operations"
          ? {
              worktreeTab: normalizeWorktreeTab(snap.worktreeTab ?? "objects"),
              worktreeObjectFilter: snap.worktreeObjectFilter ?? "",
              worktreeOnlyChanged: Boolean(snap.worktreeOnlyChanged),
              navStack: [],
            }
          : snap.surface === "repository"
            ? { navStack: [] }
            : opt({ operationsInitialTab: snap.operationsInitialTab })),
        ...(s.activeSurface === "diff" ? { diffFallback: null } : {}),
      })),
    restoreNavigationDiff: (wsId: string, diffKey?: string) =>
      upd(wsId, (s) => {
        const r = diffKey ? s.diffHistoryByKey[diffKey] : undefined;
        const ok =
          !diffKey || (s.activeDiff !== null && diffKeyForPayload(s.activeDiff) === diffKey);
        return {
          ...s,
          activeSurface: "diff",
          ...(r ? { activeDiff: r } : !ok ? { activeDiff: null } : {}),
          diffFallback: null,
        };
      }),
    clearDiff: (wsId: string) =>
      upd(wsId, (s) => ({ ...s, activeSurface: "diff", activeDiff: null, diffFallback: null })),
    clearDiffApproval(wsId: string, approvalId: string) {
      if (!approvalId) return;
      upd(wsId, (s) => {
        const match = s.activeDiff?.approval?.id === approvalId;
        const entries = Object.entries(s.diffHistoryByKey);
        const kept = entries.filter(([, c]) => c.approval?.id !== approvalId);
        return !match && kept.length === entries.length
          ? s
          : {
              ...s,
              ...(match ? { activeDiff: null, diffFallback: null } : {}),
              ...(kept.length !== entries.length
                ? { diffHistoryByKey: Object.fromEntries(kept) }
                : {}),
            };
      });
    },

    openSapView,
    closeSapView: (wsId: string, vk: string) => upd(wsId, (s) => dropViews(s, (k) => k === vk)),
    subscribeViewOpen: (
      l: (e: { readonly workspaceId: string; readonly view: SapOpenedView }) => void,
    ) => {
      viewListeners.add(l);
      return () => {
        viewListeners.delete(l);
      };
    },
    openInspector: (wsId: string, document: InspectorViewDocument, opts?: SkipOpt) =>
      openSapView(wsId, { kind: "inspector", document }, opts),
    closeInspector: (wsId: string, vk?: string) => closeKind(wsId, "inspector", vk),
    openTable: (wsId: string, document: TableViewDocument, opts?: SkipOpt) =>
      openSapView(wsId, { kind: "table", document }, opts),
    closeTable: (wsId: string, vk?: string) => closeKind(wsId, "table", vk),
    openDdicDefinition: (
      wsId: string,
      target: ObjRef,
      opts?: SkipOpt & {
        readonly profileId?: string | null | undefined;
        readonly initialDetails?: SapObjectDetails | undefined;
      },
    ) =>
      openSapView(
        wsId,
        {
          kind: "ddic",
          target,
          ...opt({ profileId: opts?.profileId, initialDetails: opts?.initialDetails }),
        },
        opts?.skipHistory ? { skipHistory: true } : undefined,
      ),
    openDumpsList: (wsId: string, opts?: DumpsOpt) =>
      openSapView(wsId, { kind: "dumpsList", ...opts }),
    openDump: (wsId: string, target: DumpTgt) => openSapView(wsId, { kind: "dump", ...target }),
    openAtc: (wsId: string, target: SapAtcOpenTarget) =>
      openSapView(wsId, { kind: "atc", ...target }),
    openTransport: (wsId: string, target: SapTransportOpenTarget) =>
      openSapView(wsId, { kind: "transport", ...target }),

    goBack: (wsId: string) =>
      upd(wsId, (s) => {
        const prev = s.navStack.at(-1);
        const fb = s.activeSurface === "diff" ? { diffFallback: null } : {};
        return !prev
          ? { ...s, activeSurface: "worktree", navStack: [], ...fb }
          : {
              ...s,
              activeSurface: prev.surface === "operations" ? "worktree" : prev.surface,
              worktreeTab: normalizeWorktreeTab(prev.worktreeTab),
              worktreeObjectFilter: prev.worktreeObjectFilter,
              worktreeOnlyChanged: prev.worktreeOnlyChanged ?? false,
              navStack: s.navStack.slice(0, -1),
              ...fb,
            };
      }),
    pushNavigationHistory: (wsId: string, entry: SapNavigationEntryInput) => {
      if (wsId)
        ens(wsId, (s) => {
          const n = pushNavigationEntry(s.navigationHistory, entry);
          return n === s.navigationHistory
            ? s
            : { ...s, navigationHistory: n, pendingNavigationScroll: null };
        });
    },
    navigateHistoryBack: (wsId: string) => stepHistory(wsId, "back"),
    navigateHistoryForward: (wsId: string) => stepHistory(wsId, "fwd"),
    updateNavigationScroll: (wsId: string, top: number) => {
      if (wsId)
        upd(wsId, (s) => {
          const n = updateCurrentNavigationScroll(s.navigationHistory, top);
          return n === s.navigationHistory ? s : { ...s, navigationHistory: n };
        });
    },
    consumePendingNavigationScroll(wsId: string, entryId?: string): number | null {
      let top: number | null = null;
      if (wsId)
        upd(wsId, (s) => {
          const p = s.pendingNavigationScroll;
          if (!p || (entryId && p.entryId !== entryId)) return s;
          top = p.scrollTop;
          return { ...s, pendingNavigationScroll: null };
        });
      return top;
    },
    setHistoryTarget(
      wsId: string,
      target: ObjRef | null,
      profileId?: string | null,
    ): SapOpenedView | null {
      if (target !== null) return openSapView(wsId, { kind: "history", target, profileId });
      upd(wsId, (s) => {
        const c = dropViews(s, (_k, v) => v.kind === "history");
        if (c.activeSurface !== "history") return c;
        const prev = c.navStack.at(-1);
        return prev
          ? {
              ...c,
              activeSurface: prev.surface,
              worktreeTab: prev.worktreeTab,
              worktreeObjectFilter: prev.worktreeObjectFilter,
              worktreeOnlyChanged: prev.worktreeOnlyChanged ?? false,
              navStack: c.navStack.slice(0, -1),
            }
          : { ...c, activeSurface: "worktree", navStack: [] };
      });
      return null;
    },
    patchRepositoryState: (
      wsId: string,
      p: {
        readonly mode?: "search" | "code" | undefined;
        readonly readProfileId?: string | null | undefined;
        readonly search?: Partial<RepoSearchCache> | undefined;
        readonly codeSearch?: Partial<RepoCodeCache> | undefined;
      },
    ) =>
      ens(wsId, (s) => {
        const cur = s.repositoryState;
        return {
          ...s,
          repositoryState: {
            mode: p.mode ?? cur.mode,
            ...("readProfileId" in p
              ? { readProfileId: p.readProfileId ?? null }
              : opt({ readProfileId: cur.readProfileId })),
            search: p.search ? { ...cur.search, ...p.search } : cur.search,
            codeSearch: p.codeSearch ? { ...cur.codeSearch, ...p.codeSearch } : cur.codeSearch,
          },
        };
      }),
    applyStatusPatch: (
      wsId: string,
      p: {
        readonly pendingApprovals?: number | undefined;
        readonly activeAgentRequests?: number | undefined;
        readonly unresolvedTransportCreation?: number | undefined;
        readonly canOperate?: boolean | undefined;
      },
    ) =>
      ens(wsId, (s) => ({
        ...s,
        ...opt({
          reportedPendingApprovals: p.pendingApprovals,
          activeAgentRequests: p.activeAgentRequests,
          unresolvedTransportCreation: p.unresolvedTransportCreation,
          canOperate: p.canOperate,
        }),
      })),
    markApprovalSettled(wsId: string, id: string, state?: string) {
      if (!id) return;
      const norm = normalizeTerminalApprovalState(state);
      upd(wsId, (s) => {
        const seen = s.settledApprovalIds.includes(id);
        const reqs = s.workspace?.agentRequests;
        const hadReq = Boolean(reqs?.some((r) => r.id === id));
        const nextReqs = hadReq ? reqs!.filter((r) => r.id !== id) : reqs;
        const hadTr =
          s.workspace?.transportCreation?.requestId === id || id === "transport-creation";
        const ids = seen ? s.settledApprovalIds : [...s.settledApprovalIds, id].slice(-64);
        const states: Record<string, TerminalApprovalState> = {};
        for (const sid of ids)
          if (s.settledApprovalStates[sid]) states[sid] = s.settledApprovalStates[sid]!;
        if (norm) states[id] = norm;
        return {
          ...s,
          workspace:
            s.workspace && (hadReq || hadTr)
              ? {
                  ...s.workspace,
                  ...(hadReq ? { agentRequests: nextReqs } : {}),
                  ...(hadTr ? { transportCreation: undefined } : {}),
                }
              : s.workspace,
          activeAgentRequests: hadReq ? (nextReqs?.length ?? 0) : s.activeAgentRequests,
          unresolvedTransportCreation: hadTr ? 0 : s.unresolvedTransportCreation,
          unresolvedPlans: s.unresolvedPlans.filter((p) => p.id !== id),
          orphanedRecoveryPlans: s.orphanedRecoveryPlans.filter((p) => p.id !== id),
          reportedPendingApprovals:
            !seen && s.reportedPendingApprovals !== null
              ? Math.max(0, s.reportedPendingApprovals - 1)
              : s.reportedPendingApprovals,
          settledApprovalIds: ids,
          settledApprovalStates: states,
        };
      });
    },
    patchWorkspaceMetrics: (
      wsId: string,
      p: Partial<
        Pick<
          WorkspaceSapSlice,
          | "newFileCount"
          | "unresolvedPlans"
          | "orphanedRecoveryPlans"
          | "collisions"
          | "activeAgentRequests"
          | "unresolvedTransportCreation"
          | "reportedPendingApprovals"
          | "canOperate"
        >
      >,
    ) =>
      upd(wsId, (s) => {
        const countPatched = [
          p.unresolvedPlans,
          p.orphanedRecoveryPlans,
          p.activeAgentRequests,
          p.unresolvedTransportCreation,
        ].some((v) => v !== undefined);
        let terminalPlansById = s.terminalPlansById;
        const added = p.unresolvedPlans?.filter(isAgentTerminalProposal);
        if (added?.length)
          terminalPlansById = {
            ...terminalPlansById,
            ...Object.fromEntries(added.map((x) => [x.id, x])),
          };
        return {
          ...s,
          ...p,
          terminalPlansById,
          ...(countPatched && p.reportedPendingApprovals === undefined
            ? { reportedPendingApprovals: null }
            : {}),
        };
      }),
    applyWorkspaceMutation(
      wsId: string,
      workspace: Workspace | null,
      attachable?: AttachableWorktree | null,
    ) {
      const cur = get().byWorkspaceId[wsId];
      const ch = !cur || workspace === null || !sameRoute(cur.workspace, workspace);
      if (ch) abortWs(wsId);
      upd(wsId, (s) =>
        ch
          ? {
              ...emptySlice(wsId),
              generation: s.generation + 1,
              workspace,
              attachable: attachable !== undefined ? attachable : s.attachable,
              canOperate: s.canOperate,
              worktreeTab: s.worktreeTab,
              worktreeObjectFilter: s.worktreeObjectFilter,
              worktreeOnlyChanged: s.worktreeOnlyChanged,
            }
          : { ...s, workspace, ...(attachable !== undefined ? { attachable } : {}) },
      );
    },
    disposeWorkspace(wsId: string) {
      abortWs(wsId);
      set((st) => {
        if (!st.byWorkspaceId[wsId]) return st;
        const { [wsId]: _, ...byWorkspaceId } = st.byWorkspaceId;
        return {
          activeWorkspaceId: st.activeWorkspaceId === wsId ? null : st.activeWorkspaceId,
          byWorkspaceId,
        };
      });
    },
  };
}

export type SapStoreState = ReturnType<typeof buildSapStore>;
export const createSapStore = () => create<SapStoreState>()((set, get) => buildSapStore(set, get));
export type SapStore = ReturnType<typeof createSapStore>;
export const useSapStore = createSapStore();

export const readSapWorkspaceSlice = (wsId: string | null): WorkspaceSapSlice | null =>
  wsId ? (useSapStore.getState().byWorkspaceId[wsId] ?? null) : null;
export const selectWorkspaceSlice = (
  s: SapStoreState,
  wsId: string | null,
): WorkspaceSapSlice | null => (wsId ? (s.byWorkspaceId[wsId] ?? null) : null);

export function selectPendingApprovalCount(
  state: SapStoreState,
  wsId: string | null,
  scope?: EnvScope,
): number {
  if (!wsId) return 0;
  const s = selectWorkspaceSlice(state, wsId);
  const openPrs = selectOpenSapPrsForWorkspace(state, wsId, s?.workspace?.profile.id, scope);
  if (!s) return openPrs.length;
  const cov = new Set(openPrs.flatMap((pr) => pr.legacyPlanIds ?? []));
  const unres = s.unresolvedPlans.filter((p) => !cov.has(p.id)).length;
  const orph = s.orphanedRecoveryPlans.filter((p) => p.orphaned);
  const orphOpen = orph.filter((p) => !cov.has(p.id)).length;
  const covIn = s.unresolvedPlans.length - unres + (orph.length - orphOpen);
  const ops =
    s.reportedPendingApprovals !== null
      ? Math.max(0, s.reportedPendingApprovals - covIn)
      : s.activeAgentRequests + s.unresolvedTransportCreation + unres + orphOpen;
  return ops + openPrs.length;
}

export const selectCanGoBack = (s: SapStoreState, w: string | null): boolean =>
  (selectWorkspaceSlice(s, w)?.navStack.length ?? 0) > 0;
export const selectBackLabel = (s: SapStoreState, w: string | null): string | null =>
  selectWorkspaceSlice(s, w)?.navStack.at(-1)?.label ?? null;
export const selectCanNavigateBack = (s: SapStoreState, w: string | null): boolean =>
  canBack(selectWorkspaceSlice(s, w)?.navigationHistory);
export const selectCanNavigateForward = (s: SapStoreState, w: string | null): boolean =>
  canFwd(selectWorkspaceSlice(s, w)?.navigationHistory);
export const selectPreviousNavigationLabel = (s: SapStoreState, w: string | null): string | null =>
  previousNavigationEntry(selectWorkspaceSlice(s, w)?.navigationHistory)?.label ?? null;
export const selectNextNavigationLabel = (s: SapStoreState, w: string | null): string | null =>
  nextNavigationEntry(selectWorkspaceSlice(s, w)?.navigationHistory)?.label ?? null;

const normalizeEnvId = (id: string | null | undefined): string | undefined =>
  id?.trim() || undefined;
const prefixEnv = (key: string, envId?: string | null): string => {
  const n = normalizeEnvId(envId);
  return n ? `env:${encodeURIComponent(n)}::${key}` : key;
};
export function extractSapStoreKeyEnvironmentId(key: string): string | null {
  if (!key.startsWith("env:")) return null;
  const sep = key.indexOf("::", 4);
  if (sep === -1) return null;
  try {
    return decodeURIComponent(key.slice(4, sep));
  } catch {
    return null;
  }
}
const matchesEnv = (k: string, env?: string | null): boolean =>
  !normalizeEnvId(env) || extractSapStoreKeyEnvironmentId(k) === normalizeEnvId(env);
const normRepo = (r: string): string => {
  const t = r.trim();
  return !t ? "sap-pr/default" : t.startsWith("sap-pr/") ? t : `sap-pr/${t}`;
};
export const sapPrStoreKey = (r: string, n: number, env?: string | null): string =>
  prefixEnv(`${normRepo(r)}#${n}`, env);
export const sapPrStoreKeyForPr = (
  pr: Pick<SapPullRequest, "repository" | "profileId" | "number">,
  env?: string | null,
): string => sapPrStoreKey(pr.repository || pr.profileId || "default", pr.number, env);
export const sapJobStoreKey = (id: string, env?: string | null): string => prefixEnv(id, env);

const isNewerTs = (a?: string, b?: string): boolean => {
  if (!a || !b) return false;
  const [am, bm] = [Date.parse(a), Date.parse(b)];
  return Number.isFinite(am) && Number.isFinite(bm) && am > bm;
};
const isActiveJob = (s: SapBackgroundJob["state"] | undefined): boolean =>
  s === "queued" || s === "running";
const isTermJob = (s: SapBackgroundJob["state"] | undefined): boolean =>
  s === "succeeded" || s === "failed" || s === "superseded";
const ignoreJob = (ex: SapBackgroundJob, st: SapBackgroundJob["state"], upd?: string): boolean =>
  (isTermJob(ex.state) && !isTermJob(st)) ||
  (!(isTermJob(st) && !isTermJob(ex.state)) && isNewerTs(ex.updatedAt, upd));

function findPrKey(
  byKey: Readonly<Record<string, SapPullRequest>>,
  q: PrFilter & { readonly prId?: string | undefined; readonly prNumber?: number | undefined },
): string | null {
  if (q.prId)
    return (
      Object.entries(byKey).find(
        ([k, pr]) => matchesEnv(k, q.environmentId) && pr.id === q.prId,
      )?.[0] ?? null
    );
  if (typeof q.prNumber === "number" && Number.isFinite(q.prNumber)) {
    return (
      Object.entries(byKey).find(
        ([k, pr]) =>
          matchesEnv(k, q.environmentId) &&
          pr.number === q.prNumber &&
          (!q.workspaceId || pr.workspaceId === q.workspaceId) &&
          (!q.profileId || pr.profileId === q.profileId),
      )?.[0] ?? null
    );
  }
  return null;
}

function findPrByNumber(
  s: SapStoreState,
  n: number,
  f?: PrFilter,
): { readonly key: string; readonly pr: SapPullRequest } | null {
  const [env, repo] = [
    normalizeEnvId(f?.environmentId),
    f?.repository ? normRepo(f.repository) : undefined,
  ];
  for (const cand of [repo, f?.profileId]) {
    if (!cand) continue;
    const key = sapPrStoreKey(cand, n, env);
    const pr = s.sapPrByKey[key];
    if (pr && (!f?.workspaceId || pr.workspaceId === f.workspaceId)) return { key, pr };
  }
  const hit = Object.entries(s.sapPrByKey).find(
    ([k, pr]) =>
      matchesEnv(k, env) &&
      pr.number === n &&
      (!f?.workspaceId || pr.workspaceId === f.workspaceId) &&
      (!f?.profileId || pr.profileId === f.profileId) &&
      (!repo || normRepo(pr.repository || pr.profileId) === repo),
  );
  return hit ? { key: hit[0], pr: hit[1] } : null;
}

export const selectSapPrByKey = (s: SapStoreState, key: string): SapPullRequest | null =>
  s.sapPrByKey[key] ?? null;
export const selectSapPrById = (
  s: SapStoreState,
  prId: string | null | undefined,
  scope?: EnvScope,
): SapPullRequest | null => {
  const k = prId ? findPrKey(s.sapPrByKey, { environmentId: scope?.environmentId, prId }) : null;
  return k ? (s.sapPrByKey[k] ?? null) : null;
};
export const selectSapPrByNumber = (
  s: SapStoreState,
  n: number,
  f?: PrFilter,
): SapPullRequest | null => findPrByNumber(s, n, f)?.pr ?? null;
export const isPendingSapPrState = (st: SapPrStatus | undefined): boolean =>
  st === "open" ||
  st === "merging" ||
  st === "reconciling" ||
  st === "checkpoint_pending" ||
  st === "needs_attention";

export const selectOpenSapPrsForWorkspace = (
  s: SapStoreState,
  wsId: string | null | undefined,
  profileId?: string | null | undefined,
  scope?: EnvScope,
): readonly SapPullRequest[] => {
  if (!wsId) return [];
  const prof = profileId?.trim() || undefined;
  return Object.entries(s.sapPrByKey)
    .filter(
      ([k, pr]) =>
        matchesEnv(k, scope?.environmentId) &&
        pr.workspaceId === wsId &&
        (!prof || pr.profileId === prof) &&
        isPendingSapPrState(pr.state),
    )
    .map(([, pr]) => pr)
    .sort((a, b) => b.number - a.number);
};
export const selectSapPrsForWorkspace = (
  s: SapStoreState,
  wsId: string | null | undefined,
  scope?: EnvScope,
): readonly SapPullRequest[] =>
  wsId
    ? Object.entries(s.sapPrByKey)
        .filter(([k, pr]) => matchesEnv(k, scope?.environmentId) && pr.workspaceId === wsId)
        .map(([, pr]) => pr)
        .sort((a, b) => b.number - a.number)
    : [];

export const selectJobsForPr = (
  s: SapStoreState,
  prId: string | null | undefined,
  scope?: EnvScope,
): readonly SapBackgroundJob[] =>
  prId
    ? Object.entries(s.jobsById)
        .filter(([k, j]) => matchesEnv(k, scope?.environmentId) && j.prId === prId)
        .map(([, j]) => j)
        .sort((a, b) => {
          const [am, bm] = [
            Date.parse(a.updatedAt || a.startedAt),
            Date.parse(b.updatedAt || b.startedAt),
          ];
          return Number.isFinite(am) && Number.isFinite(bm) && am !== bm
            ? bm - am
            : b.id.localeCompare(a.id);
        })
    : [];
export function selectActiveJobForPr(
  s: SapStoreState,
  ref:
    | string
    | (PrFilter & { readonly prId?: string | undefined; readonly prNumber?: number | undefined })
    | null
    | undefined,
): SapBackgroundJob | null {
  if (!ref) return null;
  const env = typeof ref === "string" ? undefined : normalizeEnvId(ref.environmentId);
  const prKey =
    typeof ref === "string"
      ? findPrKey(s.sapPrByKey, { prId: ref })
      : ref.prId
        ? findPrKey(s.sapPrByKey, { environmentId: env, prId: ref.prId })
        : ref.prNumber !== undefined
          ? (findPrByNumber(s, ref.prNumber, ref)?.key ?? null)
          : null;
  const pr = prKey ? (s.sapPrByKey[prKey] ?? null) : null;
  const effEnv = env ?? (prKey ? (extractSapStoreKeyEnvironmentId(prKey) ?? undefined) : undefined);
  const prId = typeof ref === "string" ? ref : (ref.prId ?? pr?.id);
  if (pr?.activeJobId) {
    const active =
      s.jobsById[sapJobStoreKey(pr.activeJobId, effEnv)] ??
      (!effEnv ? s.jobsById[pr.activeJobId] : undefined);
    if (active && isActiveJob(active.state)) return active;
  }
  return prId
    ? (selectJobsForPr(s, prId, effEnv ? { environmentId: effEnv } : undefined).find((j) =>
        isActiveJob(j.state),
      ) ?? null)
    : null;
}
