import { describe, expect, it } from "vite-plus/test";
import type { SapPullRequest } from "./sapRpcTypes";
import {
  createSapStore,
  extractSapStoreKeyEnvironmentId,
  normalizeContextPayload,
  normalizeTerminalApprovalState,
  sapPrStoreKey,
  selectActiveJobForPr,
  selectBackLabel,
  selectCanGoBack,
  selectCanNavigateBack,
  selectCanNavigateForward,
  selectOpenSapPrsForWorkspace,
  selectPendingApprovalCount,
  selectWorkspaceSlice,
} from "./sapStore";

const makePr = (over: Partial<SapPullRequest> = {}): SapPullRequest => ({
  id: "pr-1",
  number: 10,
  repository: "sap-pr/dev-main",
  workspaceId: "ws-1",
  profileId: "dev-main",
  baseEnv: "DEV",
  title: "PR 10",
  body: "",
  state: "open",
  createdAt: "2026-12-20T09:00:00.000Z",
  updatedAt: "2026-12-20T10:00:00.000Z",
  commits: [],
  ...over,
});

describe("sapStore generation guards & context", () => {
  it("aborts stale channel/workspace runs and ignores out-of-order responses", async () => {
    const store = createSapStore();
    store.getState().setActiveWorkspace("ws-a");
    let aborted = false;
    let resolveA!: () => void;
    const pA = store.getState().runGuarded("ws-a", "context", ({ signal, isCurrent }) => {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      return new Promise<boolean>((r) => {
        resolveA = () => r(isCurrent());
      });
    });
    store.getState().setActiveWorkspace("ws-b");
    expect(aborted).toBe(true);
    resolveA();
    expect(await pA).toBe(false);
  });

  it("normalizes bound, flat, and attachable context payloads", () => {
    const bound = normalizeContextPayload({
      workspace: {
        workspaceId: "ws-1",
        profile: { id: "p1", label: "DEV", system: "DEV", client: "100" },
        transports: ["DEVK900001"],
      },
      canOperate: true,
      pendingApprovals: 2,
    });
    expect(bound.workspace?.workspaceId).toBe("ws-1");
    expect(bound.pendingApprovals).toBe(2);

    const attach = normalizeContextPayload({ workspaceId: "ws-2", name: "wt", branch: "feat/x" });
    expect(attach.workspace).toBeNull();
    expect(attach.attachable?.workspaceId).toBe("ws-2");
  });
});

describe("sapStore approvals, views, navigation & mutations", () => {
  it("tracks pending approvals, settles optimistically, and deduplicates legacyPlanIds with open PRs", () => {
    const store = createSapStore();
    store.getState().applyStatusPatch("ws-1", { pendingApprovals: 2, canOperate: true });
    expect(selectPendingApprovalCount(store.getState(), "ws-1")).toBe(2);
    store.getState().markApprovalSettled("ws-1", "plan-1", "failed_preflight");
    expect(selectPendingApprovalCount(store.getState(), "ws-1")).toBe(1);
    expect(normalizeTerminalApprovalState("failed_preflight")).toBe("failed_preflight");
    expect(normalizeTerminalApprovalState("canceled")).toBe("dismissed");

    store.getState().patchWorkspaceMetrics("ws-1", {
      unresolvedPlans: [
        { id: "plan-2", kind: "operation", state: "pending", name: "sap_write" } as never,
      ],
    });
    store.getState().hydratePrs([makePr({ id: "pr-2", number: 2, legacyPlanIds: ["plan-2"] })], {
      environmentId: "env-a",
      workspaceId: "ws-1",
    });
    expect(
      selectOpenSapPrsForWorkspace(store.getState(), "ws-1", "dev-main", {
        environmentId: "env-a",
      }),
    ).toHaveLength(1);
    expect(selectPendingApprovalCount(store.getState(), "ws-1", { environmentId: "env-a" })).toBe(
      1,
    );
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("dev-main", 2, "env-a"))).toBe("env-a");
  });

  it("opens diff & views, maintains back/forward navigation history, and resets route-scoped state on route change", () => {
    const store = createSapStore();
    const ws = {
      workspaceId: "ws-1",
      profile: { id: "p1", label: "DEV", system: "DEV", client: "100" },
      transports: [],
    };
    store.getState().applyStatusPatch("ws-1", { canOperate: true });
    store.getState().applyWorkspaceMutation("ws-1", ws);
    store
      .getState()
      .openDiff("ws-1", { version: 1, files: [], warnings: [], rawText: "diff", title: "ZCL_A" });
    expect(selectCanGoBack(store.getState(), "ws-1")).toBe(true);
    expect(selectBackLabel(store.getState(), "ws-1")).toBe("Объекты");
    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    store.getState().navigateHistoryBack("ws-1");
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(true);

    const view = store
      .getState()
      .openInspector("ws-1", { viewKind: "class", objectType: "CLAS", objectName: "ZCL_DEMO" });
    expect(view?.kind).toBe("inspector");
    expect(
      Object.keys(selectWorkspaceSlice(store.getState(), "ws-1")?.openViews ?? {}),
    ).toHaveLength(1);

    store.getState().applyWorkspaceMutation("ws-1", {
      ...ws,
      profile: { ...ws.profile, id: "p2", system: "DEV2" },
    });
    expect(
      Object.keys(selectWorkspaceSlice(store.getState(), "ws-1")?.openViews ?? {}),
    ).toHaveLength(0);
  });

  it("preserves transport-creation metadata when applyJobEvent updates the same merge job", () => {
    const store = createSapStore();
    store.getState().hydratePrs(
      [
        makePr({
          activeJobId: "job-1",
          mergeJob: {
            jobId: "job-1",
            commitOid: "abc",
            state: "running",
            phase: "creating_transport",
            label: "TR",
            completedSteps: 0,
            totalSteps: 2,
            pct: 10,
            startedAt: "2026-12-20T10:00:00.000Z",
            pendingTransportCreate: true,
          },
        }),
      ],
      { environmentId: "env-a" },
    );
    store.getState().applyJobEvent({
      environmentId: "env-a",
      job: {
        id: "job-1",
        kind: "pr_merge",
        workspaceId: "ws-1",
        profileId: "dev-main",
        prId: "pr-1",
        prNumber: 10,
        commitOid: "abc",
        state: "running",
        phase: "executing",
        label: "Step 1",
        completedSteps: 1,
        totalSteps: 2,
        pct: 50,
        startedAt: "2026-12-20T10:00:00.000Z",
        updatedAt: "2026-12-20T10:00:05.000Z",
      },
    });
    const pr = store.getState().sapPrByKey[sapPrStoreKey("dev-main", 10, "env-a")];
    expect(pr?.mergeJob?.pendingTransportCreate).toBe(true);
    expect(
      selectActiveJobForPr(store.getState(), { environmentId: "env-a", prId: "pr-1" })?.id,
    ).toBe("job-1");
  });
});
