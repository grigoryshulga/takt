import { describe, expect, it } from "vite-plus/test";
import { formatApprovalChatMessage } from "./chatBridge";
import type { SapApiClient, SapRequestOptions } from "./sapApiClient";
import type {
  InspectorViewDocument,
  Plan,
  RecoveryPlan,
  TableViewDocument,
  Workspace,
} from "./models";
import type { SapContextResult } from "./sapRpcTypes";
import {
  createSapStore,
  normalizeContextPayload,
  selectBackLabel,
  selectCanGoBack,
  selectEnvironmentTone,
  selectPendingApprovalCount,
  type RequestChannel,
} from "./sapStore";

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

    secondDeferred?.resolve(context("A", "qas-200"));
    await secondA;

    firstDeferred?.resolve(context("A", "prd-300"));
    deferredB?.resolve(context("B", "dev-100"));
    await Promise.all([firstA, pendingB]);

    const sliceA = store.getState().byWorkspaceId["A"];
    expect(sliceA?.workspace?.profile.system).toBe("qas-200");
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

  it("uses Публикация as the back label when drilling down from the approvals tab", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().navigateWorktreeTab("A", "approvals");
    store.getState().openDiff("A", {
      version: 1,
      files: [],
      warnings: [],
      rawText: "diff",
    });
    expect(selectBackLabel(store.getState(), "A")).toBe("Публикация");
    store.getState().goBack("A");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("worktree");
    expect(store.getState().byWorkspaceId["A"]?.worktreeTab).toBe("approvals");
  });

  it("counts only orphaned recovery plans", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().patchWorkspaceMetrics("A", {
      orphanedRecoveryPlans: [recoveryPlan("orphan-1"), recoveryPlan("route-proven-1", false)],
    });
    expect(selectPendingApprovalCount(store.getState(), "A")).toBe(1);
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

    store.getState().applyWorkspaceMutation("A", workspace("A", "qas-200"));

    const slice = store.getState().byWorkspaceId["A"];
    expect(slice?.generation).toBe((generation ?? 0) + 1);
    expect(slice?.workspace?.profile.system).toBe("qas-200");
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
    store.getState().applyWorkspaceMutation("A", workspace("A", "qas-200"));
    expect(selectEnvironmentTone(store.getState(), "A")).toBe("warning");
    store.getState().applyWorkspaceMutation("A", null);
    expect(selectEnvironmentTone(store.getState(), "A")).toBeNull();
  });

  it("opens diff on its surface and inspector/table as contextual popups without changing activeSurface", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
    store.getState().navigateRepository("A", { query: "ZCL" });

    const inspector: InspectorViewDocument = {
      viewKind: "class",
      objectType: "CLAS",
      objectName: "ZCL_TEST",
    };
    store.getState().openInspector("A", inspector);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");
    expect(store.getState().byWorkspaceId["A"]?.activeInspector?.objectName).toBe("ZCL_TEST");

    const table: TableViewDocument = { tableName: "T000", kind: "table" };
    store.getState().openTable("A", table);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");
    expect(store.getState().byWorkspaceId["A"]?.activeTable?.tableName).toBe("T000");

    store.getState().closeInspector("A");
    expect(store.getState().byWorkspaceId["A"]?.activeInspector).toBeNull();
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("repository");

    store.getState().closeTable("A");
    expect(store.getState().byWorkspaceId["A"]?.activeTable).toBeNull();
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

    // Drill down from diff -> history -> pop via setHistoryTarget(null)
    store.getState().setHistoryTarget("A", { type: "CLAS", name: "ZCL_DEMO" });
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("history");
    expect(selectBackLabel(store.getState(), "A")).toBe("Diff SAP");
    expect(store.getState().byWorkspaceId["A"]?.historyTarget).toEqual({
      type: "CLAS",
      name: "ZCL_DEMO",
    });

    store.getState().setHistoryTarget("A", null);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("diff");
    expect(store.getState().byWorkspaceId["A"]?.historyTarget).toBeNull();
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

    // Drill down from repository -> operations -> goBack
    store.getState().navigateRepository("A", { query: "ZCL" });
    store.getState().navigateOperations("A", "bridge");
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("operations");
    expect(selectBackLabel(store.getState(), "A")).toBe("Репозиторий");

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
  it("toggles autoNotifyChat in sapStore", () => {
    const store = createSapStore();
    expect(store.getState().autoNotifyChat).toBe(false);
    store.getState().setAutoNotifyChat(true);
    expect(store.getState().autoNotifyChat).toBe(true);
    store.getState().setAutoNotifyChat(false);
    expect(store.getState().autoNotifyChat).toBe(false);
  });

  it("formats structured chat notifications with sap:// links for approval, rejection, and transport binding", () => {
    expect(
      formatApprovalChatMessage({
        status: "confirmed",
        target: { type: "CLAS", name: "ZCL_ORDER" },
        transport: "DEVK900123",
        proposalId: "plan-1",
        diffKind: "operation",
      }),
    ).toBe(
      "Подтверждено в SAP: [CLAS ZCL_ORDER](sap://object/CLAS/ZCL_ORDER) · запрос [DEVK900123](sap://transport/DEVK900123)",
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
      "Запрос привязан к worktree: Запрос DEVK900555 · запрос [DEVK900555](sap://transport/DEVK900555) · LT-42 Fix pricing",
    );

    expect(
      formatApprovalChatMessage({
        status: "partial_stopped",
        target: { type: "PROG", name: "Z_ORDER_REPORT" },
      }),
    ).toContain("[Публикация](sap://worktree/approvals)");
  });
});
