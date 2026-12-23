import { describe, expect, it } from "vite-plus/test";
import {
  AUTO_NOTIFY_CHAT_STORAGE_KEY,
  formatApprovalChatMessage,
  readAutoNotifyChatPreference,
  writeAutoNotifyChatPreference,
} from "./chatBridge";
import type { SapApiClient, SapRequestOptions } from "./sapApiClient";
import {
  getPlanOutcome,
  isFatalPreMutationCode,
  isFatalUnsupportedPrErrorCode,
  planOutcomes,
  type InspectorViewDocument,
  type Plan,
  type RecoveryPlan,
  type TableViewDocument,
  type Workspace,
} from "./models";
import type { SapContextResult } from "./sapRpcTypes";
import {
  createSapStore,
  isPendingSapPrState,
  normalizeContextPayload,
  normalizeTerminalApprovalState,
  selectBackLabel,
  selectCanGoBack,
  selectEnvironmentTone,
  selectOpenSapPrsForWorkspace,
  selectPendingApprovalCount,
  selectSapPrByNumber,
  type RequestChannel,
} from "./sapStore";
import {
  describeHistoryView,
  describeInspectorView,
  describeTableView,
  parseSapViewKey,
  parseSapViewSurfaceId,
  restoreSapViewFromDescriptor,
} from "./sapViews";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

interface RequestCall {
  readonly method: string;
  readonly options: SapRequestOptions | undefined;
  readonly deferred: Deferred<unknown>;
}

function fakeClient(onRequest: (call: RequestCall) => void = () => {}): SapApiClient {
  return {
    environmentId: "test-env",
    request: ((method: string, _params: unknown, options?: SapRequestOptions) => {
      const pending = deferred<unknown>();
      onRequest({ method, options, deferred: pending });
      return pending.promise;
    }) as SapApiClient["request"],
    getHealth: () => Promise.reject(new Error("health is not used in store tests")),
    subscribeEvents: () => () => {},
  };
}

function workspace(workspaceId: string, system = "dev-100"): Workspace {
  return {
    workspaceId,
    profile: { id: "profile-1", label: system, system, client: "100" },
    transports: [],
  };
}

function context(workspaceId: string, system = "dev-100"): SapContextResult {
  return {
    workspace: workspace(workspaceId, system),
    attachable: null,
    canOperate: true,
    pendingApprovals: 0,
    activeAgentRequests: 0,
    unresolvedTransportCreation: 0,
    collisions: [],
    unresolvedPlans: [],
    orphanedRecoveryPlans: [],
  };
}

function plan(id: string): Plan {
  return { id, name: "sap_write_source", state: "pending", preview: null };
}

function recoveryPlan(id: string, orphaned = true): RecoveryPlan {
  return {
    id,
    name: "sap_write_source",
    state: "unknown",
    preview: null,
    summary: null,
    orphaned,
    routeProven: false,
    scope: { workspaceId: "A" },
  };
}

describe("sapStore generation guards", () => {
  it("ignores a stale A response after an A -> B -> A round trip", async () => {
    const store = createSapStore();
    const calls = new Map<string, Deferred<unknown>[]>();
    const client = fakeClient((call) => {
      const id = String(call.method === "sap.context" ? call.options?.caller?.workspaceId : "");
      const list = calls.get(id) ?? [];
      list.push(call.deferred);
      calls.set(id, list);
    });

    store.getState().setActiveWorkspace("A");
    const firstA = store.getState().loadWorkspaceContext(client, "A", { workspaceRoot: "/a" });
    const firstDeferred = calls.get("A")?.[0];
    expect(firstDeferred).toBeDefined();

    store.getState().setActiveWorkspace("B");
    const pendingB = store.getState().loadWorkspaceContext(client, "B", { workspaceRoot: "/b" });
    const deferredB = calls.get("B")?.[0];
    expect(deferredB).toBeDefined();

    store.getState().setActiveWorkspace("A");
    const secondA = store.getState().loadWorkspaceContext(client, "A", { workspaceRoot: "/a" });
    const secondDeferred = calls.get("A")?.[1];
    expect(secondDeferred).toBeDefined();

    secondDeferred?.resolve(context("A", "test-200"));
    await secondA;

    firstDeferred?.resolve(context("A", "prd-300"));
    deferredB?.resolve(context("B", "dev-100"));
    await Promise.all([firstA, pendingB]);

    const sliceA = store.getState().byWorkspaceId["A"];
    expect(sliceA?.workspace?.profile.system).toBe("test-200");
    expect(sliceA?.loadingContext).toBe(false);
  });

  it("aborts the stale A request when the worktree switches away", async () => {
    const store = createSapStore();
    let captured: SapRequestOptions | undefined;
    const requests: Deferred<unknown>[] = [];
    const client = fakeClient((call) => {
      captured = call.options;
      requests.push(call.deferred);
    });

    store.getState().setActiveWorkspace("A");
    const pending = store.getState().loadWorkspaceContext(client, "A", { workspaceRoot: "/a" });
    expect(captured?.signal?.aborted).toBe(false);
    expect(store.getState().byWorkspaceId["A"]?.loadingContext).toBe(true);

    store.getState().setActiveWorkspace("B");
    expect(captured?.signal?.aborted).toBe(true);
    expect(store.getState().byWorkspaceId["A"]?.loadingContext).toBe(false);

    requests[0]?.resolve(context("A"));
    await pending;
    expect(store.getState().byWorkspaceId["A"]?.contextError).toBe("");
  });

  it("treats a terminal-only focus change as a no-op", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    const generation = store.getState().byWorkspaceId["A"]?.generation;
    store.getState().setActiveWorkspace("A");
    expect(store.getState().byWorkspaceId["A"]?.generation).toBe(generation);
    expect(store.getState().activeWorkspaceId).toBe("A");
  });

  it("invalidates an earlier run on the same channel", async () => {
    const store = createSapStore();
    const first = deferred<void>();
    const second = deferred<void>();
    let firstCurrent: (() => boolean) | undefined;
    let secondCurrent: (() => boolean) | undefined;

    store.getState().setActiveWorkspace("A");
    const firstRun = store.getState().runGuarded("A", "local" as RequestChannel, async (ctx) => {
      firstCurrent = ctx.isCurrent;
      await first.promise;
    });
    const secondRun = store.getState().runGuarded("A", "local" as RequestChannel, async (ctx) => {
      secondCurrent = ctx.isCurrent;
      await second.promise;
    });

    expect(firstCurrent?.()).toBe(false);
    expect(secondCurrent?.()).toBe(true);
    second.resolve();
    first.resolve();
    await Promise.all([firstRun, secondRun]);
  });
});

describe("sapStore views and badges", () => {
  it("sums pending approvals until the server reports an authoritative count", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().patchWorkspaceMetrics("A", {
      activeAgentRequests: 1,
      unresolvedTransportCreation: 2,
      unresolvedPlans: [plan("plan-1")],
      orphanedRecoveryPlans: [recoveryPlan("recovery-1"), recoveryPlan("recovery-2")],
    });
    expect(selectPendingApprovalCount(store.getState(), "A")).toBe(6);

    store.getState().applyStatusPatch("A", { pendingApprovals: 4 });
    expect(selectPendingApprovalCount(store.getState(), "A")).toBe(4);

    store.getState().patchWorkspaceMetrics("A", {
      activeAgentRequests: 0,
      unresolvedTransportCreation: 0,
      unresolvedPlans: [plan("plan-2")],
      orphanedRecoveryPlans: [],
    });
    expect(selectPendingApprovalCount(store.getState(), "A")).toBe(1);

    store.getState().applyStatusPatch("A", { pendingApprovals: 0 });
    expect(selectPendingApprovalCount(store.getState(), "A")).toBe(0);
  });

  it("initializes a missing slice on applyStatusPatch and decrements optimistically on markApprovalSettled", () => {
    const store = createSapStore();
    store.getState().applyStatusPatch("B", { pendingApprovals: 3 });
    expect(selectPendingApprovalCount(store.getState(), "B")).toBe(3);

    store.getState().markApprovalSettled("B", "plan-1");
    expect(selectPendingApprovalCount(store.getState(), "B")).toBe(2);
    expect(store.getState().byWorkspaceId["B"]?.settledApprovalIds).toEqual(["plan-1"]);

    // Settling the same id twice does not double-decrement.
    store.getState().markApprovalSettled("B", "plan-1");
    expect(selectPendingApprovalCount(store.getState(), "B")).toBe(2);

    // Removes plan from unresolvedPlans and agent request from workspace.
    store.getState().applyWorkspaceMutation("B", {
      ...workspace("B"),
      agentRequests: [
        {
          id: "rev-1",
          kind: "review",
          state: "pending",
          title: "Review ZCL_DEMO",
        },
      ],
    });
    store.getState().patchWorkspaceMetrics("B", {
      activeAgentRequests: 1,
      unresolvedPlans: [plan("plan-2")],
    });
    expect(selectPendingApprovalCount(store.getState(), "B")).toBe(2);

    store.getState().markApprovalSettled("B", "plan-2");
    expect(store.getState().byWorkspaceId["B"]?.unresolvedPlans).toEqual([]);
    expect(selectPendingApprovalCount(store.getState(), "B")).toBe(1);

    store.getState().markApprovalSettled("B", "rev-1");
    expect(store.getState().byWorkspaceId["B"]?.workspace?.agentRequests).toEqual([]);
    expect(selectPendingApprovalCount(store.getState(), "B")).toBe(0);
  });

  it("falls back to objects tab and Объекты back label when navigating from legacy approvals/pending", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().navigateWorktreeTab("A", "approvals");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("objects");
    store.getState().openDiff("A", {
      version: 1,
      files: [],
      warnings: [],
      rawText: "diff",
    });
    expect(selectBackLabel(store.getState(), "A")).toBe("Объекты");
    store.getState().goBack("A");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("objects");
  });

  it("counts only orphaned recovery plans", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().patchWorkspaceMetrics("A", {
      orphanedRecoveryPlans: [recoveryPlan("orphan-1"), recoveryPlan("route-proven-1", false)],
    });
    expect(selectPendingApprovalCount(store.getState(), "A")).toBe(1);
  });

  it("tracks pending SAP PR states, isolates workspace/profile, syncs scoped hydratePrs, and deduplicates legacyPlanIds", () => {
    expect(isPendingSapPrState("open")).toBe(true);
    expect(isPendingSapPrState("merging")).toBe(true);
    expect(isPendingSapPrState("reconciling")).toBe(true);
    expect(isPendingSapPrState("needs_attention")).toBe(true);
    expect(isPendingSapPrState("merged")).toBe(false);
    expect(isPendingSapPrState("closed")).toBe(false);
    expect(isPendingSapPrState(undefined)).toBe(false);

    const makePr = (overrides: Record<string, unknown>) => ({
      id: "pr-1",
      number: 1,
      workspaceId: "ws-a",
      profileId: "dev-a",
      baseEnv: "DEV" as const,
      title: "SAP PR",
      state: "open" as const,
      commits: [],
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:05:00.000Z",
      ...overrides,
    });

    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-a");
    store.getState().applyWorkspaceMutation("ws-a", {
      ...workspace("ws-a"),
      profile: { id: "dev-a", label: "DEV", system: "S4D", client: "100" },
    });

    store.getState().hydratePrs(
      [
        makePr({ id: "pr-10", number: 10, workspaceId: "ws-a", profileId: "dev-a", state: "open" }),
        makePr({
          id: "pr-12",
          number: 12,
          workspaceId: "ws-a",
          profileId: "dev-a",
          state: "merging",
          legacyPlanIds: ["plan-dup"],
        }),
        makePr({
          id: "pr-11",
          number: 11,
          workspaceId: "ws-a",
          profileId: "dev-a",
          state: "merged",
        }),
        makePr({
          id: "pr-9",
          number: 9,
          workspaceId: "ws-a",
          profileId: "other-prof",
          state: "open",
        }),
        makePr({ id: "pr-99", number: 99, workspaceId: "ws-b", profileId: "dev-a", state: "open" }),
      ],
      { workspaceId: "ws-a" },
    );

    const openForWsA = selectOpenSapPrsForWorkspace(store.getState(), "ws-a", "dev-a");
    expect(openForWsA.map((item) => item.number)).toEqual([12, 10]);

    // Deduplicates legacyPlanIds against unresolvedPlans and preserves reportedPendingApprovals.
    store.getState().patchWorkspaceMetrics("ws-a", {
      unresolvedPlans: [plan("plan-dup"), plan("plan-standalone")],
    });
    expect(selectPendingApprovalCount(store.getState(), "ws-a")).toBe(3);

    store.getState().applyStatusPatch("ws-a", { pendingApprovals: 2 });
    expect(selectPendingApprovalCount(store.getState(), "ws-a")).toBe(3);
    expect(store.getState().byWorkspaceId["ws-a"]?.reportedPendingApprovals).toBe(2);

    // Scoped hydratePrs removes disappeared PRs for ws-a without touching ws-b.
    store.getState().hydratePrs([], { workspaceId: "ws-a" });
    expect(selectOpenSapPrsForWorkspace(store.getState(), "ws-a", "dev-a")).toEqual([]);
    expect(selectSapPrByNumber(store.getState(), 99, { workspaceId: "ws-b" })?.id).toBe("pr-99");
  });

  it("isolates pending PR counts and reconciliation across environments and unscoped entries", () => {
    const makePr = (overrides: Record<string, unknown>) => ({
      id: "pr-1",
      number: 1,
      workspaceId: "ws-shared",
      profileId: "dev-a",
      baseEnv: "DEV" as const,
      title: "SAP PR",
      state: "open" as const,
      commits: [],
      createdAt: "2026-12-10T10:00:00.000Z",
      updatedAt: "2026-12-10T10:05:00.000Z",
      ...overrides,
    });
    const store = createSapStore();
    store.getState().hydratePrs(
      [
        makePr({
          id: "pr-unscoped",
          number: 7,
          workspaceId: "ws-shared",
          profileId: "dev-a",
          state: "open",
        }),
      ],
      { workspaceId: "ws-shared" },
    );
    store.getState().hydratePrs(
      [
        makePr({
          id: "pr-env-a",
          number: 7,
          workspaceId: "ws-shared",
          profileId: "dev-a",
          state: "open",
        }),
      ],
      { environmentId: "env-a", workspaceId: "ws-shared" },
    );
    store.getState().hydratePrs(
      [
        makePr({
          id: "pr-env-b",
          number: 7,
          workspaceId: "ws-shared",
          profileId: "dev-a",
          state: "open",
        }),
      ],
      { environmentId: "env-b", workspaceId: "ws-shared" },
    );

    expect(
      selectOpenSapPrsForWorkspace(store.getState(), "ws-shared", "dev-a", {
        environmentId: "env-a",
      }).map((item) => item.id),
    ).toEqual(["pr-env-a"]);
    expect(
      selectPendingApprovalCount(store.getState(), "ws-shared", { environmentId: "env-a" }),
    ).toBe(1);
    expect(
      selectPendingApprovalCount(store.getState(), "ws-shared", { environmentId: "env-b" }),
    ).toBe(1);

    // Scoped empty reconciliation clears only env-a without deleting env-b or unscoped entries.
    store.getState().hydratePrs([], { environmentId: "env-a", workspaceId: "ws-shared" });
    expect(
      selectPendingApprovalCount(store.getState(), "ws-shared", { environmentId: "env-a" }),
    ).toBe(0);
    expect(
      selectOpenSapPrsForWorkspace(store.getState(), "ws-shared", "dev-a", {
        environmentId: "env-b",
      }).map((item) => item.id),
    ).toEqual(["pr-env-b"]);
    expect(selectSapPrByNumber(store.getState(), 7, { workspaceId: "ws-shared" })?.id).toBe(
      "pr-unscoped",
    );
  });

  it("preserves transport-creation and recovery safety fields when applyJobEvent updates the same job", () => {
    const store = createSapStore();
    store.getState().hydratePrs(
      [
        {
          id: "pr-safe-1",
          number: 88,
          workspaceId: "ws-safe",
          profileId: "dev-a",
          baseEnv: "DEV",
          title: "Safety PR",
          state: "needs_attention",
          pendingTransportCreate: true,
          transportCreateAttemptedAt: "2026-12-23T03:00:00.000Z",
          recoveryBlock: {
            active: true,
            reason: "transport_unresolved",
            errorCode: "reconcile_required",
          },
          pendingPublication: true,
          reconcileReport: {
            checkedAt: "2026-12-23T03:05:00.000Z",
            outcome: "needs_attention",
            recordedSteps: 2,
            remainingSteps: 1,
            unknownSteps: 1,
          },
          mergeJob: {
            jobId: "job-safe-1",
            state: "running",
            completedSteps: 1,
            totalSteps: 4,
            pendingTransportCreate: true,
            transportCreateAttemptedAt: "2026-12-23T03:00:00.000Z",
          },
          commits: [],
          createdAt: "2026-12-23T02:55:00.000Z",
          updatedAt: "2026-12-23T03:05:00.000Z",
        },
      ],
      { environmentId: "env-safe" },
    );

    store.getState().applyJobEvent({
      environmentId: "env-safe",
      prId: "pr-safe-1",
      prNumber: 88,
      workspaceId: "ws-safe",
      job: {
        id: "job-safe-1",
        kind: "pr_merge",
        workspaceId: "ws-safe",
        profileId: "dev-a",
        prId: "pr-safe-1",
        prNumber: 88,
        commitOid: "abc1234",
        state: "failed",
        phase: "activating",
        label: "Failed",
        completedSteps: 2,
        totalSteps: 4,
        pct: 50,
        startedAt: "2026-12-23T02:59:00.000Z",
        updatedAt: "2026-12-23T03:06:00.000Z",
      },
    });

    const updated = selectSapPrByNumber(store.getState(), 88, { environmentId: "env-safe" });
    expect(updated?.pendingTransportCreate).toBe(true);
    expect(updated?.transportCreateAttemptedAt).toBe("2026-12-23T03:00:00.000Z");
    expect(updated?.recoveryBlock?.active).toBe(true);
    expect(updated?.pendingPublication).toBe(true);
    expect(updated?.reconcileReport?.unknownSteps).toBe(1);
    expect(updated?.mergeJob?.pendingTransportCreate).toBe(true);
    expect(updated?.mergeJob?.transportCreateAttemptedAt).toBe("2026-12-23T03:00:00.000Z");
  });

  it("clears route-scoped state when the bound profile route changes", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().applyWorkspaceMutation("A", workspace("A", "dev-100"));
    store.getState().openDiff("A", {
      version: 1,
      files: [],
      warnings: [],
      rawText: "old diff",
    });
    store.getState().patchWorkspaceMetrics("A", {
      collisions: [
        {
          objectType: "CLAS",
          objectName: "ZCL_TEST",
          siblingWorkspaceId: "B",
          siblingName: "B",
          siblingBranch: "main",
          paths: [],
        },
      ],
      unresolvedPlans: [plan("plan-1")],
      orphanedRecoveryPlans: [recoveryPlan("recovery-1")],
      activeAgentRequests: 2,
    });
    const generation = store.getState().byWorkspaceId["A"]?.generation;

    store.getState().applyWorkspaceMutation("A", workspace("A", "test-200"));

    const slice = store.getState().byWorkspaceId["A"];
    expect(slice?.generation).toBe((generation ?? 0) + 1);
    expect(slice?.workspace?.profile.system).toBe("test-200");
    expect(slice?.navStack).toEqual([]);
    expect(slice?.activeDiff).toBeNull();
    expect(slice?.collisions).toEqual([]);
    expect(slice?.unresolvedPlans).toEqual([]);
    expect(slice?.orphanedRecoveryPlans).toEqual([]);
    expect(slice?.reportedPendingApprovals).toBeNull();
  });

  it("keeps the generation when only attachable metadata changes", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().applyWorkspaceMutation("A", workspace("A", "dev-100"));
    const generation = store.getState().byWorkspaceId["A"]?.generation;
    store.getState().applyWorkspaceMutation("A", workspace("A", "dev-100"));
    expect(store.getState().byWorkspaceId["A"]?.generation).toBe(generation);
  });

  it("maps a bound workspace route to an environment tone", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    expect(selectEnvironmentTone(store.getState(), "A")).toBeNull();
    store.getState().applyWorkspaceMutation("A", workspace("A", "prd-100"));
    expect(selectEnvironmentTone(store.getState(), "A")).toBe("danger");
    store.getState().applyWorkspaceMutation("A", workspace("A", "test-200"));
    expect(selectEnvironmentTone(store.getState(), "A")).toBe("warning");
    store.getState().applyWorkspaceMutation("A", workspace("A", "qas-200"));
    expect(selectEnvironmentTone(store.getState(), "A")).toBe("warning");
    store.getState().applyWorkspaceMutation("A", null);
    expect(selectEnvironmentTone(store.getState(), "A")).toBeNull();
  });

  it("opens diff on its surface and stores multiple inspector/table/history entries in openViews without changing activeSurface", () => {
    const store = createSapStore();
    const openedEvents: Array<{ workspaceId: string; viewKey: string; title: string }> = [];
    const unsubscribe = store.getState().subscribeViewOpen(({ workspaceId, view }) => {
      openedEvents.push({ workspaceId, viewKey: view.viewKey, title: view.title });
    });
    store.getState().setActiveWorkspace("A");
    store.getState().navigateRepository("A", { query: "ZCL" });

    const inspector: InspectorViewDocument = {
      viewKind: "class",
      objectType: "CLAS",
      objectName: "ZCL_TEST",
    };
    store.getState().openInspector("A", inspector);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");
    expect(store.getState().byWorkspaceId["A"]?.openViews["class:CLAS:ZCL_TEST"]).toMatchObject({
      kind: "inspector",
      title: "ZCL_TEST",
      document: { objectName: "ZCL_TEST", objectType: "CLAS", viewKind: "class" },
    });

    const secondClass: InspectorViewDocument = {
      viewKind: "class",
      objectType: "INTF",
      objectName: "ZIF_ORDER",
    };
    store.getState().openInspector("A", secondClass);

    const table: TableViewDocument = { tableName: "T000", kind: "table" };
    store.getState().openTable("A", table);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");
    expect(store.getState().byWorkspaceId["A"]?.openViews["table:T000"]).toMatchObject({
      kind: "table",
      title: "SE16: T000",
      document: { tableName: "T000" },
    });
    expect(Object.keys(store.getState().byWorkspaceId["A"]?.openViews ?? {})).toEqual([
      "class:CLAS:ZCL_TEST",
      "class:INTF:ZIF_ORDER",
      "table:T000",
    ]);
    expect(openedEvents).toEqual([
      { workspaceId: "A", viewKey: "class:CLAS:ZCL_TEST", title: "ZCL_TEST" },
      { workspaceId: "A", viewKey: "class:INTF:ZIF_ORDER", title: "ZIF_ORDER" },
      { workspaceId: "A", viewKey: "table:T000", title: "SE16: T000" },
    ]);

    store.getState().closeSapView("A", "class:CLAS:ZCL_TEST");
    expect(store.getState().byWorkspaceId["A"]?.openViews["class:CLAS:ZCL_TEST"]).toBeUndefined();
    expect(store.getState().byWorkspaceId["A"]?.openViews["class:INTF:ZIF_ORDER"]).toBeDefined();

    store.getState().closeInspector("A");
    expect(store.getState().byWorkspaceId["A"]?.openViews["class:INTF:ZIF_ORDER"]).toBeUndefined();
    expect(store.getState().byWorkspaceId["A"]?.openViews["table:T000"]).toBeDefined();
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");

    store.getState().closeTable("A");
    expect(store.getState().byWorkspaceId["A"]?.openViews["table:T000"]).toBeUndefined();
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");

    store.getState().setSurface("A", "inspector");
    store.getState().closeInspector("A");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");

    store.getState().setSurface("A", "table");
    store.getState().closeTable("A");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");

    const diffDocument = {
      version: 1 as const,
      files: [],
      warnings: [],
      rawText: "diff",
    };
    store.getState().openDiff("A", diffDocument);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("diff");
    expect(store.getState().byWorkspaceId["A"]?.activeDiff?.rawText).toBe("diff");

    store.getState().clearDiff("A");
    expect(store.getState().byWorkspaceId["A"]?.activeDiff).toBeNull();
    unsubscribe();
  });

  it("clears only the active diff whose approval disappeared from the server", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().openDiff("A", {
      version: 1,
      files: [],
      warnings: [],
      rawText: "diff",
      approval: {
        canApprove: true,
        id: "plan-42",
        kind: "operation",
        systemLabel: "DEV/100",
      },
    });
    expect(store.getState().byWorkspaceId["A"]?.activeDiff?.approval?.id).toBe("plan-42");

    store.getState().clearDiffApproval("A", "plan-other");
    expect(store.getState().byWorkspaceId["A"]?.activeDiff?.approval?.id).toBe("plan-42");

    store.getState().clearDiffApproval("A", "plan-42");
    expect(store.getState().byWorkspaceId["A"]?.activeDiff).toBeNull();
    expect(store.getState().byWorkspaceId["A"]?.diffFallback).toBeNull();
  });

  it("tracks drill-down navigation stack for diff, history, and operations and restores on goBack", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    expect(selectCanGoBack(store.getState(), "A")).toBe(false);
    expect(selectBackLabel(store.getState(), "A")).toBeNull();

    store.getState().navigateWorktreeTab("A", "local", "ZCL_DEMO");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("objects");
    expect(store.getState().byWorkspaceId["A"]?.worktreeOnlyChanged).toBe(true);
    store.getState().openDiff("A", {
      version: 1,
      files: [],
      warnings: [],
      rawText: "diff-1",
    });
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("diff");
    expect(selectCanGoBack(store.getState(), "A")).toBe(true);
    expect(selectBackLabel(store.getState(), "A")).toBe("Объекты");

    // Opening another diff while already on diff does not duplicate stack entry
    store.getState().openDiff("A", {
      version: 1,
      files: [],
      warnings: [],
      rawText: "diff-2",
    });
    expect(store.getState().byWorkspaceId["A"]?.navStack).toHaveLength(1);

    // Opening history records an openViews entry without hijacking activeSurface
    store.getState().setHistoryTarget("A", { type: "CLAS", name: "ZCL_DEMO" });
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("diff");
    expect(store.getState().byWorkspaceId["A"]?.openViews["history:CLAS:ZCL_DEMO"]).toMatchObject({
      kind: "history",
      title: "История: ZCL_DEMO",
      target: {
        type: "CLAS",
        name: "ZCL_DEMO",
      },
    });

    store.getState().setHistoryTarget("A", null);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("diff");
    expect(store.getState().byWorkspaceId["A"]?.openViews["history:CLAS:ZCL_DEMO"]).toBeUndefined();
    expect(selectBackLabel(store.getState(), "A")).toBe("Объекты");

    // Go back from diff -> worktree/objects with onlyChanged and filter preserved
    store.getState().goBack("A");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("objects");
    expect(store.getState().byWorkspaceId["A"]?.worktreeOnlyChanged).toBe(true);
    expect(store.getState().byWorkspaceId["A"]?.worktreeObjectFilter).toBe("ZCL_DEMO");
    expect(selectCanGoBack(store.getState(), "A")).toBe(false);

    // Toggling worktreeOnlyChanged updates the slice without resetting the filter
    store.getState().setWorktreeOnlyChanged("A", false);
    expect(store.getState().byWorkspaceId["A"]?.worktreeOnlyChanged).toBe(false);
    expect(store.getState().byWorkspaceId["A"]?.worktreeObjectFilter).toBe("ZCL_DEMO");

    // Legacy operations navigation safely normalizes to worktree surface
    store.getState().navigateRepository("A", { query: "ZCL" });
    store.getState().navigateOperations("A", "bridge");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("objects");
    expect(selectCanGoBack(store.getState(), "A")).toBe(false);

    // Top-level navigation clears navStack
    store.getState().setSurface("A", "worktree");
    expect(selectCanGoBack(store.getState(), "A")).toBe(false);

    // goBack with empty stack safely returns to worktree
    store.getState().goBack("A");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");
  });

  it("navigates worktree, operations and repository subtabs", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().navigateWorktreeTab("A", "transports", "ZCL_TEST");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("transports");
    expect(store.getState().byWorkspaceId["A"]?.worktreeObjectFilter).toBe("ZCL_TEST");

    store.getState().navigateWorktreeTab("A", "approvals");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("objects");

    store.getState().navigateOperations("A", "recovery");
    expect(store.getState().byWorkspaceId["A"]?.operationsInitialTab).toBe("recovery");

    store
      .getState()
      .navigateRepository("A", { query: "cl:", inspectObject: { type: "CLAS", name: "ZCL_TEST" } });
    expect(store.getState().byWorkspaceId["A"]?.repositoryInitialQuery).toBe("cl:");
    expect(store.getState().byWorkspaceId["A"]?.inspectObjectTarget?.name).toBe("ZCL_TEST");
  });

  it("disposes a workspace and clears it as the active one", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().disposeWorkspace("A");
    expect(store.getState().activeWorkspaceId).toBeNull();
    expect(store.getState().byWorkspaceId["A"]).toBeUndefined();
  });
});

describe("normalizeContextPayload (JS and Go formats)", () => {
  it("normalizes Go unbound context { bound: false, workspaceId, workspace } into attachable", async () => {
    const goUnbound = {
      bound: false,
      workspaceId: "wt:111",
      workspace: {
        id: "wt:111",
        name: "Sales order fix",
        path: "/repo/wt-sales",
        branch: "feat/sales",
      },
    };
    expect(normalizeContextPayload(goUnbound)).toEqual({
      workspace: null,
      attachable: {
        workspaceId: "wt:111",
        name: "Sales order fix",
        branch: "feat/sales",
      },
      canOperate: true,
      pendingApprovals: undefined,
      activeAgentRequests: undefined,
      unresolvedTransportCreation: undefined,
      collisions: undefined,
      unresolvedPlans: undefined,
      orphanedRecoveryPlans: undefined,
    });

    const store = createSapStore();
    const client = fakeClient((call) => {
      call.deferred.resolve(goUnbound);
    });
    store.getState().setActiveWorkspace("wt:111");
    await store.getState().loadWorkspaceContext(client, "wt:111", {
      workspaceRoot: "/repo/wt-sales",
      threadId: "thread-1",
    });
    const slice = store.getState().byWorkspaceId["wt:111"];
    expect(slice?.workspace).toBeNull();
    expect(slice?.attachable).toEqual({
      workspaceId: "wt:111",
      name: "Sales order fix",
      branch: "feat/sales",
    });
  });

  it("normalizes Go unbound repo context (worktreePath === null, empty branch) into attachable", () => {
    expect(
      normalizeContextPayload({
        bound: false,
        workspaceId: "wt:repo",
        workspace: {
          id: "wt:repo",
          name: "Orders",
          path: "/repo",
          branch: "",
        },
      }),
    ).toMatchObject({
      workspace: null,
      attachable: {
        workspaceId: "wt:repo",
        name: "Orders",
        branch: "",
      },
      canOperate: true,
    });
  });

  it("normalizes Go bound context with top-level profile/transports and metadata workspace", () => {
    const goBound = {
      bound: true,
      workspaceId: "wt:111",
      profile: { id: "prof-1", label: "DEV", system: "dev-100", client: "100" },
      transports: ["DEVK900123"],
      baselines: {},
      workspace: {
        id: "wt:111",
        name: "Sales order fix",
        path: "/repo/wt-sales",
        branch: "feat/sales",
        issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales" }],
      },
      issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales" }],
    };
    const normalized = normalizeContextPayload(goBound);
    expect(normalized.attachable).toBeNull();
    expect(normalized.workspace).toEqual({
      workspaceId: "wt:111",
      profile: { id: "prof-1", label: "DEV", system: "dev-100", client: "100" },
      transports: ["DEVK900123"],
      baselines: {},
      issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales" }],
    });
    expect(normalized.unresolvedTransportCreation).toBe(0);
  });

  it("normalizes Go unfocused context { bound: false, workspace: null, workspaceId: null } to empty", () => {
    expect(
      normalizeContextPayload({ bound: false, workspace: null, workspaceId: null }),
    ).toMatchObject({
      workspace: null,
      attachable: null,
      canOperate: true,
    });
  });

  it("preserves JS flat Workspace, flat AttachableWorktree, and wrapped SapContextResult", () => {
    expect(
      normalizeContextPayload({
        workspaceId: "wt:js",
        profile: { id: "p1", label: "DEV", system: "dev-100", client: "100" },
        transports: ["DEVK900001"],
      }),
    ).toMatchObject({
      workspace: {
        workspaceId: "wt:js",
        profile: { id: "p1", label: "DEV", system: "dev-100", client: "100" },
        transports: ["DEVK900001"],
      },
      attachable: null,
    });

    expect(
      normalizeContextPayload({
        workspaceId: "wt:js-unbound",
        name: "My WT",
        branch: "feat/x",
      }),
    ).toMatchObject({
      workspace: null,
      attachable: { workspaceId: "wt:js-unbound", name: "My WT", branch: "feat/x" },
    });

    expect(
      normalizeContextPayload({
        workspace: null,
        attachable: { workspaceId: "wt:wrapped", name: "Wrapped", branch: "main" },
        canOperate: false,
      }),
    ).toMatchObject({
      workspace: null,
      attachable: { workspaceId: "wt:wrapped", name: "Wrapped", branch: "main" },
      canOperate: false,
    });
  });
});

describe("chatBridge and autoNotifyChat store preference", () => {
  it("defaults autoNotifyChat to true on fresh storage and persists toggles across store recreation", () => {
    const data = new Map<string, string>();
    const storageMock: Storage = {
      get length() {
        return data.size;
      },
      clear() {
        data.clear();
      },
      getItem(key) {
        return data.get(key) ?? null;
      },
      key(index) {
        return [...data.keys()][index] ?? null;
      },
      removeItem(key) {
        data.delete(key);
      },
      setItem(key, value) {
        data.set(key, value);
      },
    };
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: storageMock,
    });
    try {
      expect(readAutoNotifyChatPreference()).toBe(true);
      const store1 = createSapStore();
      expect(store1.getState().autoNotifyChat).toBe(true);

      store1.getState().setAutoNotifyChat(false);
      expect(store1.getState().autoNotifyChat).toBe(false);
      expect(storageMock.getItem(AUTO_NOTIFY_CHAT_STORAGE_KEY)).toBe("0");

      const store2 = createSapStore();
      expect(store2.getState().autoNotifyChat).toBe(false);

      store2.getState().setAutoNotifyChat(true);
      expect(store2.getState().autoNotifyChat).toBe(true);
      expect(storageMock.getItem(AUTO_NOTIFY_CHAT_STORAGE_KEY)).toBe("1");

      const store3 = createSapStore();
      expect(store3.getState().autoNotifyChat).toBe(true);

      writeAutoNotifyChatPreference(false);
      expect(readAutoNotifyChatPreference()).toBe(false);
      writeAutoNotifyChatPreference(true);
      expect(readAutoNotifyChatPreference()).toBe(true);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });

  it("defaults readAutoNotifyChatPreference to true when localStorage is unavailable or throws", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: undefined,
    });
    try {
      expect(readAutoNotifyChatPreference()).toBe(true);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem() {
          throw new Error("SecurityError");
        },
      },
    });
    try {
      expect(readAutoNotifyChatPreference()).toBe(true);
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(globalThis, "localStorage", originalDescriptor);
      } else {
        delete (globalThis as Record<string, unknown>).localStorage;
      }
    }
  });

  it("formats structured chat notifications with sap:// links for approval, rejection, and transport binding", () => {
    expect(
      formatApprovalChatMessage({
        status: "confirmed",
        displayRef: "PR#4",
        target: { type: "CLAS", name: "ZCL_ORDER" },
        transport: "DEVK900123",
        proposalId: "plan-1",
        diffKind: "operation",
      }),
    ).toBe(
      "Подтверждено в SAP: [PR#4](sap://diff/plan-1?kind=operation) · запрос [DEVK900123](sap://transport/DEVK900123)",
    );

    expect(
      formatApprovalChatMessage({
        status: "rejected",
        title: "Обновление метода SAVE",
        proposalId: "rev-2",
        diffKind: "review",
      }),
    ).toBe("Отклонено без записи в SAP: [Обновление метода SAVE](sap://diff/rev-2?kind=review)");

    expect(
      formatApprovalChatMessage({
        status: "transport_bound",
        title: "Запрос DEVK900555",
        transport: "DEVK900555",
        detail: "LT-42 Fix pricing",
      }),
    ).toBe(
      "Запрос привязан к треду: Запрос DEVK900555 · запрос [DEVK900555](sap://transport/DEVK900555) · LT-42 Fix pricing",
    );

    expect(
      formatApprovalChatMessage({
        status: "partial_stopped",
        target: { type: "PROG", name: "Z_ORDER_REPORT" },
      }),
    ).toContain("[Pull Requests](sap://worktree/approvals)");

    expect(
      formatApprovalChatMessage({
        status: "confirmed",
        target: { type: "PROG", name: "ZCL_FOO=======================CM003" },
      }),
    ).toBe("Подтверждено в SAP: [CLAS ZCL_FOO](sap://object/CLAS/ZCL_FOO)");
  });
});

describe("sapViews canonical descriptors, parsing, and reload hydration", () => {
  it("builds and parses canonical viewKeys across all 6 view kinds, slash namespaces, and @profileId", () => {
    const classDesc = describeInspectorView({
      viewKind: "class",
      objectType: "CLASS",
      objectName: "/SCWM/CL_ORDER",
      profileId: "prof-test",
    });
    expect(classDesc).toEqual({
      kind: "class",
      viewKey: "class:CLAS:/SCWM/CL_ORDER@prof-test",
      title: "/SCWM/CL_ORDER",
      objectType: "CLAS",
      objectName: "/SCWM/CL_ORDER",
      profileId: "prof-test",
    });
    expect(parseSapViewSurfaceId("sap-view:class:CLAS:/SCWM/CL_ORDER@prof-test")).toEqual(
      classDesc,
    );

    const wuAny = describeInspectorView({
      viewKind: "whereUsed",
      objectName: "ZCL_UTIL",
    });
    expect(wuAny).toEqual({
      kind: "whereUsed",
      viewKey: "whereUsed:ANY:ZCL_UTIL",
      title: "Где используется: ZCL_UTIL",
      objectType: undefined,
      objectName: "ZCL_UTIL",
    });
    expect(parseSapViewKey("whereUsed:ANY:ZCL_UTIL")).toEqual(wuAny);

    const historyDesc = describeHistoryView({ type: "CLAS", name: "ZCL_ORDER" });
    expect(historyDesc).toEqual({
      kind: "history",
      viewKey: "history:CLAS:ZCL_ORDER",
      title: "История: ZCL_ORDER",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
    expect(parseSapViewKey("history:CLAS:ZCL_ORDER")).toEqual(historyDesc);

    const tableDesc = describeTableView({
      viewKind: "table",
      tableName: "BUT000",
      kind: "table",
      maxRows: 100,
      profileId: "prof-test",
    });
    expect(tableDesc).toEqual({
      kind: "table",
      viewKey: "table:BUT000@prof-test",
      title: "SE16: BUT000",
      tableName: "BUT000",
      profileId: "prof-test",
    });
    expect(parseSapViewKey("table:BUT000@prof-test")).toEqual(tableDesc);

    const fmDesc = describeInspectorView({
      viewKind: "fm",
      objectName: "BAPI_USER_GET_DETAIL",
    });
    expect(fmDesc).toEqual({
      kind: "fm",
      viewKey: "fm:FUNC:BAPI_USER_GET_DETAIL",
      title: "FM: BAPI_USER_GET_DETAIL",
      objectType: "FUNC",
      functionName: "BAPI_USER_GET_DETAIL",
    });
    expect(parseSapViewKey("fm:FUNC:BAPI_USER_GET_DETAIL")).toEqual(fmDesc);

    const unitDesc = describeInspectorView({
      viewKind: "unit",
      objectType: "CLASS",
      objectName: "ZCL_ORDER",
    });
    expect(unitDesc).toEqual({
      kind: "unit",
      viewKey: "unit:CLAS:ZCL_ORDER",
      title: "Unit: ZCL_ORDER",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });
    expect(parseSapViewKey("unit:CLAS:ZCL_ORDER")).toEqual(unitDesc);

    expect(parseSapViewKey("")).toBeNull();
    expect(parseSapViewKey("unknown:CLAS:ZCL_ORDER")).toBeNull();
    expect(parseSapViewKey("class:CLAS:")).toBeNull();
    expect(parseSapViewKey("table:../etc/passwd")).toBeNull();
    expect(parseSapViewSurfaceId("file:src/zcl_order.clas.abap")).toBeNull();
    expect(parseSapViewSurfaceId("sap-view:broken")).toBeNull();
  });

  it("hydrates inspector, table, and history views from descriptors after window reload", async () => {
    const rpcCalls: Array<{ method: string; params: unknown }> = [];
    const client: SapApiClient = {
      environmentId: "test-env",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (async (method: string, params: unknown) => {
        rpcCalls.push({ method, params });
        if (method === "sap.view.openTable") {
          return {
            viewId: "v-tbl",
            document: {
              tableName: "BUT000",
              kind: "table",
              data: { fields: ["PARTNER"], rows: [{ PARTNER: "100" }] },
            },
          };
        }
        if (method === "sap.view.openInspector") {
          return {
            viewId: "v-cls",
            document: {
              kind: "class",
              objectType: "CLAS",
              objectName: "ZCL_ORDER",
              overview: { name: "ZCL_ORDER", methods: [] },
            },
          };
        }
        return {};
      }) as SapApiClient["request"],
    };

    const restoredHistory = await restoreSapViewFromDescriptor(
      client,
      "ws-1",
      parseSapViewKey("history:CLAS:ZCL_ORDER")!,
    );
    expect(restoredHistory).toEqual({
      kind: "history",
      target: { type: "CLAS", name: "ZCL_ORDER" },
    });

    const restoredTable = await restoreSapViewFromDescriptor(
      client,
      "ws-1",
      parseSapViewKey("table:BUT000@prof-test")!,
    );
    expect(restoredTable?.kind).toBe("table");
    if (restoredTable?.kind === "table") {
      expect(restoredTable.document.tableName).toBe("BUT000");
      expect(restoredTable.document.profileId).toBe("prof-test");
    }

    const restoredClass = await restoreSapViewFromDescriptor(
      client,
      "ws-1",
      parseSapViewKey("class:CLAS:ZCL_ORDER")!,
    );
    expect(restoredClass?.kind).toBe("inspector");
    if (restoredClass?.kind === "inspector") {
      expect(restoredClass.document.objectName).toBe("ZCL_ORDER");
      expect(restoredClass.document.viewId).toBe("v-cls");
    }

    expect(rpcCalls).toEqual([
      {
        method: "sap.view.openTable",
        params: {
          workspaceId: "ws-1",
          name: "BUT000",
          mode: "data",
          maxRows: 100,
          profileId: "prof-test",
        },
      },
      {
        method: "sap.view.openInspector",
        params: { workspaceId: "ws-1", kind: "class", name: "ZCL_ORDER", objectType: "CLAS" },
      },
    ]);
  });
});

describe("failed_preflight outcomes, terminal state, and fatal error helpers (#76)", () => {
  it("resolves failed_preflight and safely falls back on unknown or prototype keys", () => {
    expect(planOutcomes.failed_preflight).toEqual({
      label: "Ошибка проверки",
      tone: "danger",
    });
    expect(getPlanOutcome("failed_preflight")).toEqual({
      label: "Ошибка проверки",
      tone: "danger",
    });
    expect(getPlanOutcome("future_state")).toEqual({
      label: "future_state",
      tone: "neutral",
    });
    expect(getPlanOutcome("toString")).toEqual({
      label: "toString",
      tone: "neutral",
    });
    expect(getPlanOutcome("  ")).toEqual({
      label: "Неизвестно",
      tone: "neutral",
    });
    expect(getPlanOutcome(null)).toEqual({
      label: "Неизвестно",
      tone: "neutral",
    });
  });

  it("classifies fatal pre-mutation and unsupported PR error codes case-insensitively", () => {
    expect(isFatalPreMutationCode(" operation_unsupported ")).toBe(true);
    expect(isFatalPreMutationCode("LANDSCAPE_WRITE_FORBIDDEN")).toBe(true);
    expect(isFatalPreMutationCode("INVALID_ETAG")).toBe(true);
    expect(isFatalPreMutationCode("HTTP_503")).toBe(false);
    expect(isFatalPreMutationCode(null)).toBe(false);

    expect(isFatalUnsupportedPrErrorCode(" operation_unsupported ")).toBe(true);
    expect(isFatalUnsupportedPrErrorCode("CREATION_UNSUPPORTED")).toBe(true);
    expect(isFatalUnsupportedPrErrorCode("ACTIVATION_UNSUPPORTED")).toBe(true);
    expect(isFatalUnsupportedPrErrorCode("LANDSCAPE_WRITE_FORBIDDEN")).toBe(true);
    expect(isFatalUnsupportedPrErrorCode("INVALID_ETAG")).toBe(false);
    expect(isFatalUnsupportedPrErrorCode(undefined)).toBe(false);
  });

  it("normalizes failed_preflight in normalizeTerminalApprovalState", () => {
    expect(normalizeTerminalApprovalState("failed_preflight")).toBe("failed_preflight");
    expect(normalizeTerminalApprovalState(" FAILED_PREFLIGHT ")).toBe("failed_preflight");
  });
});
