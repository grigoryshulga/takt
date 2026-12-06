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
  TableViewDocument,
  TargetTone,
  Workspace,
} from "./models";
import { targetTone } from "./models";
import type { SapContextRequest, SapContextResult } from "./sapRpcTypes";

export type SapSurfaceMode =
  | "worktree"
  | "diff"
  | "operations"
  | "repository"
  | "inspector"
  | "table";

export type RequestChannel =
  | "context"
  | "packages"
  | "transports"
  | "local"
  | "approvals"
  | "collisions"
  | "operations"
  | "repository"
  | "inspector"
  | "diff"
  | "table";

export type OperationsTab = "catalog" | "plans" | "recovery" | "bridge";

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
  readonly worktreeTab: MainTab;
  readonly worktreeObjectFilter: string;
  readonly operationsInitialTab: OperationsTab;
  readonly repositoryInitialQuery: string;
  readonly inspectObjectTarget: { readonly type: string; readonly name: string } | null;
  readonly collisions: readonly Collision[];
  readonly newFileCount: number | null;
  readonly activeAgentRequests: number;
  readonly unresolvedTransportCreation: number;
  readonly reportedPendingApprovals: number | null;
  readonly unresolvedPlans: readonly Plan[];
  readonly orphanedRecoveryPlans: readonly RecoveryPlan[];
  readonly activeDiff: DiffSnapshotPayload | null;
  readonly activeInspector: InspectorViewDocument | null;
  readonly activeTable: TableViewDocument | null;
  readonly historyTarget: { readonly type: string; readonly name: string } | null;
  readonly taskCloseMode: "close" | "history" | null;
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

export interface SapStoreState {
  readonly activeWorkspaceId: string | null;
  readonly byWorkspaceId: Readonly<Record<string, WorkspaceSapSlice>>;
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
  navigateWorktreeTab(workspaceId: string, tab: MainTab, objectFilter?: string | undefined): void;
  navigateOperations(workspaceId: string, tab?: OperationsTab | undefined): void;
  navigateRepository(
    workspaceId: string,
    opts?: {
      readonly query?: string | undefined;
      readonly inspectObject?: { readonly type: string; readonly name: string } | null | undefined;
    },
  ): void;
  openDiff(workspaceId: string, payload: DiffSnapshotPayload): void;
  clearDiff(workspaceId: string): void;
  openInspector(workspaceId: string, document: InspectorViewDocument): void;
  openTable(workspaceId: string, document: TableViewDocument): void;
  setHistoryTarget(
    workspaceId: string,
    target: { readonly type: string; readonly name: string } | null,
  ): void;
  setTaskCloseMode(workspaceId: string, mode: "close" | "history" | null): void;
  applyStatusPatch(workspaceId: string, patch: SapStatusPatch): void;
  patchWorkspaceMetrics(
    workspaceId: string,
    patch: Partial<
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
    worktreeTab: "objects",
    worktreeObjectFilter: "",
    operationsInitialTab: "catalog",
    repositoryInitialQuery: "",
    inspectObjectTarget: null,
    collisions: [],
    newFileCount: null,
    activeAgentRequests: 0,
    unresolvedTransportCreation: 0,
    reportedPendingApprovals: null,
    unresolvedPlans: [],
    orphanedRecoveryPlans: [],
    activeDiff: null,
    activeInspector: null,
    activeTable: null,
    historyTarget: null,
    taskCloseMode: null,
  };
}

function normalizeContextPayload(raw: unknown): SapContextResult {
  if (!raw || typeof raw !== "object") {
    return { workspace: null, attachable: null, canOperate: true };
  }
  const record = raw as Record<string, unknown>;
  if ("workspace" in record || "attachable" in record) {
    return {
      workspace: (record.workspace as Workspace | null | undefined) ?? null,
      attachable: (record.attachable as AttachableWorktree | null | undefined) ?? null,
      canOperate: typeof record.canOperate === "boolean" ? record.canOperate : true,
      pendingApprovals:
        typeof record.pendingApprovals === "number" ? record.pendingApprovals : undefined,
      activeAgentRequests:
        typeof record.activeAgentRequests === "number" ? record.activeAgentRequests : undefined,
      unresolvedTransportCreation:
        typeof record.unresolvedTransportCreation === "number"
          ? record.unresolvedTransportCreation
          : undefined,
      collisions: Array.isArray(record.collisions)
        ? (record.collisions as readonly Collision[])
        : undefined,
      unresolvedPlans: Array.isArray(record.unresolvedPlans)
        ? (record.unresolvedPlans as readonly Plan[])
        : undefined,
      orphanedRecoveryPlans: Array.isArray(record.orphanedRecoveryPlans)
        ? (record.orphanedRecoveryPlans as readonly RecoveryPlan[])
        : undefined,
    };
  }
  if ("profile" in record && "transports" in record && typeof record.workspaceId === "string") {
    const workspace = record as unknown as Workspace;
    return {
      workspace,
      attachable: null,
      canOperate: true,
      activeAgentRequests: Array.isArray(workspace.agentRequests)
        ? workspace.agentRequests.length
        : undefined,
      unresolvedTransportCreation: workspace.transportCreation ? 1 : 0,
    };
  }
  if (typeof record.workspaceId === "string") {
    return {
      workspace: null,
      attachable: record as unknown as AttachableWorktree,
      canOperate: true,
    };
  }
  return { workspace: null, attachable: null, canOperate: true };
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Не удалось загрузить маршрут SAP.";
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

    return {
      activeWorkspaceId: null,
      byWorkspaceId: {},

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
              reportedPendingApprovals: data.pendingApprovals ?? slice.reportedPendingApprovals,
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
        updateSlice(workspaceId, (slice) => ({ ...slice, activeSurface: surface }));
      },

      navigateWorktreeTab(workspaceId, tab, objectFilter) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "worktree",
          worktreeTab: tab,
          ...(objectFilter !== undefined ? { worktreeObjectFilter: objectFilter } : {}),
        }));
      },

      navigateOperations(workspaceId, tab) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "operations",
          ...(tab ? { operationsInitialTab: tab } : {}),
        }));
      },

      navigateRepository(workspaceId, opts) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "repository",
          ...(opts?.query !== undefined ? { repositoryInitialQuery: opts.query } : {}),
          ...(opts && "inspectObject" in opts
            ? { inspectObjectTarget: opts.inspectObject ?? null }
            : {}),
        }));
      },

      openDiff(workspaceId, payload) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "diff",
          activeDiff: payload,
        }));
      },

      clearDiff(workspaceId) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "diff",
          activeDiff: null,
        }));
      },

      openInspector(workspaceId, document) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "inspector",
          activeInspector: document,
        }));
      },

      openTable(workspaceId, document) {
        updateSlice(workspaceId, (slice) => ({
          ...slice,
          activeSurface: "table",
          activeTable: document,
        }));
      },

      setHistoryTarget(workspaceId, target) {
        updateSlice(workspaceId, (slice) => ({ ...slice, historyTarget: target }));
      },

      setTaskCloseMode(workspaceId, mode) {
        updateSlice(workspaceId, (slice) => ({ ...slice, taskCloseMode: mode }));
      },

      applyStatusPatch(workspaceId, patch) {
        updateSlice(workspaceId, (slice) => ({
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
        }));
      },

      patchWorkspaceMetrics(workspaceId, patch) {
        updateSlice(workspaceId, (slice) => {
          const countPatched =
            patch.unresolvedPlans !== undefined ||
            patch.orphanedRecoveryPlans !== undefined ||
            patch.activeAgentRequests !== undefined ||
            patch.unresolvedTransportCreation !== undefined;
          const clearsReported = countPatched && patch.reportedPendingApprovals === undefined;
          return {
            ...slice,
            ...patch,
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
                  activeDiff: null,
                  activeInspector: null,
                  activeTable: null,
                  collisions: [],
                  unresolvedPlans: [],
                  orphanedRecoveryPlans: [],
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
