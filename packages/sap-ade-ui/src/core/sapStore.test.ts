import { describe, expect, it } from "vite-plus/test";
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

  it("opens live diff, inspector and table documents on their surfaces", () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("A");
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

    const inspector: InspectorViewDocument = {
      viewKind: "class",
      objectType: "CLAS",
      objectName: "ZCL_TEST",
    };
    store.getState().openInspector("A", inspector);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("inspector");

    const table: TableViewDocument = { tableName: "T000", kind: "table" };
    store.getState().openTable("A", table);
    expect(store.getState().byWorkspaceId["A"]?.activeSurface).toBe("table");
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
