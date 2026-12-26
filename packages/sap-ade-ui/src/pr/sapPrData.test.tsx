import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import {
  extractSapStoreKeyEnvironmentId,
  sapJobStoreKey,
  sapPrStoreKey,
  selectOpenSapPrsForWorkspace,
  selectSapPrByNumber,
  useSapStore,
} from "../core/sapStore";
import { TestSapHostProvider, createTestSapHost } from "../host/index";
import { makeClient, makeConn, makeJob, makePr, renderWithLiveStore } from "./prTestFixtures";
import {
  SYNC_BASELINE_ERROR_FALLBACK,
  acceptSapPrStateCore,
  buildSapPrViewState,
  closeSapPrCore,
  commentSapPrCore,
  createSapPrCoordinatorDepsFromHost,
  detachSapPrDependencyCore,
  formatReadableSapPrSyncError,
  hydrateSapPrDetailCore,
  hydrateWorkspaceSapPrsCore,
  invalidateSapPrNative,
  loadSapPrActivityCore,
  loadSapPrDiffCore,
  loadSapPrDiffFileContentsCore,
  mergeSapPrCore,
  rebindSapPrDependencyCore,
  recheckSapPrCore,
  reconcileSapPrCore,
  replySapPrThreadCore,
  rerunSapPrPostAtcCore,
  resetSapPrCoordinatorCachesForTests,
  resolveSapPrStaleBannerState,
  resolveSapPrThreadCore,
  resumeSapPrMergeCore,
  selectSapPrActiveJob,
  selectSapPrJobs,
  selectSapPrRecord,
  selectSapPrViewState,
  submitSapPrReviewCore,
  syncSapPrBaselineCore,
  updateSapPrCore,
  useSapPrJobs,
  useSapPrOperations,
  useSapPrState,
  useSapPrWorkspaceData,
} from "./sapPrDataIndex";
import { formatSapPrForeignLockSummary, resolveSapPrForeignLockDetails } from "./sapPrDataModel";
import { humanizeLimuMethodText } from "./sapPrFormatting";

const dataPr = (overrides: Parameters<typeof makePr>[0] = {}) =>
  makePr({
    workspaceId: "ws-shared",
    checks: [
      { id: "syntax", kind: "syntax", status: "success" },
      { id: "atc_gate", kind: "atc_gate", status: "failure", summary: "legacy" },
    ],
    ...overrides,
  });

describe("sapPrDataLayer (ADR-D2-06)", () => {
  beforeEach(() => {
    resetSapPrCoordinatorCachesForTests();
    useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
  });

  it("isolates PRs, jobs, events, hydrations, and invalidations across environments", async () => {
    const [envA, envB] = ["env-alpha", "env:beta/1"];
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("sap-pr/dev-main", 42))).toBeNull();
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("sap-pr/dev-main", 42, envB))).toBe(envB);
    expect(sapJobStoreKey("j1", envA)).not.toBe(sapJobStoreKey("j1", envB));

    useSapStore.getState().hydratePrs([dataPr({ id: "pr-legacy", title: "Legacy" })]);
    useSapStore
      .getState()
      .hydratePrs([dataPr({ id: "pr-s", title: "Alpha" })], { environmentId: envA });
    useSapStore.getState().hydratePrs([dataPr({ id: "pr-s", title: "Beta", state: "merging" })], {
      environmentId: envB,
    });
    useSapStore
      .getState()
      .hydrateJobs([makeJob({ id: "j-s", prId: "pr-s", label: "A", pct: 25 })], {
        environmentId: envA,
      });
    useSapStore
      .getState()
      .hydrateJobs([makeJob({ id: "j-s", prId: "pr-s", label: "B", pct: 75 })], {
        environmentId: envB,
      });

    const s = useSapStore.getState();
    expect(
      selectSapPrRecord(s, { environmentId: envA, repository: "sap-pr/dev-main", prNumber: 42 })
        ?.title,
    ).toBe("Alpha");
    expect(
      selectSapPrRecord(s, { environmentId: envB, repository: "sap-pr/dev-main", prNumber: 42 })
        ?.title,
    ).toBe("Beta");
    expect(
      selectSapPrRecord(s, { environmentId: "env-g", repository: "sap-pr/dev-main", prNumber: 42 }),
    ).toBeNull();
    expect(selectSapPrByNumber(s, 42, { repository: "sap-pr/dev-main" })?.title).toBe("Legacy");
    expect(selectSapPrActiveJob(s, { environmentId: envA, prId: "pr-s" })?.label).toBe("A");
    expect(selectSapPrJobs(s, "pr-s", envA)).toHaveLength(1);
    expect(
      selectOpenSapPrsForWorkspace(s, "ws-shared", "dev-main", { environmentId: envA }),
    ).toHaveLength(1);

    useSapStore.getState().applyPrEvent({
      environmentId: envB,
      prId: "pr-s",
      prNumber: 42,
      workspaceId: "ws-shared",
      state: "merged",
    });
    useSapStore.getState().applyMergeProgressEvent({
      environmentId: envA,
      jobId: "j-s",
      prId: "pr-s",
      prNumber: 42,
      workspaceId: "ws-shared",
      state: "running",
      progress: { phase: "activating", completedSteps: 3, totalSteps: 4, label: "A", pct: 80 },
    });
    expect(
      selectSapPrRecord(useSapStore.getState(), { environmentId: envB, prId: "pr-s" })?.state,
    ).toBe("merged");
    expect(
      selectSapPrActiveJob(useSapStore.getState(), { environmentId: envA, prId: "pr-s" })?.pct,
    ).toBe(80);

    useSapStore.getState().hydratePrs([], { environmentId: envA, workspaceId: "ws-shared" });
    expect(
      selectSapPrRecord(useSapStore.getState(), {
        environmentId: envA,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      }),
    ).toBeNull();
    expect(
      selectSapPrRecord(useSapStore.getState(), {
        environmentId: envB,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      })?.title,
    ).toBe("Beta");

    const mkReq = (id: string) =>
      vi.fn(async (m: string) =>
        m === "sap.pr.get"
          ? { pr: dataPr({ id }) }
          : m === "sap.pr.list"
            ? { prs: [dataPr({ id })] }
            : { jobs: [] },
      ) as SapApiClient["request"];
    const invA = vi.fn(async () => {});
    const invB = vi.fn(async () => {});
    const ref = {
      projectId: "p1",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
    };
    const [aPr, bPr] = await Promise.all([
      hydrateSapPrDetailCore(envA, "sap-pr/dev-main", 42, {
        deps: { readConnection: makeConn, createClient: () => makeClient(envA, mkReq("pr-a")) },
      }),
      hydrateSapPrDetailCore(envB, "sap-pr/dev-main", 42, {
        deps: { readConnection: makeConn, createClient: () => makeClient(envB, mkReq("pr-b")) },
      }),
      invalidateSapPrNative(envA, ref, { invalidateNative: invA }),
      invalidateSapPrNative(envB, ref, { invalidateNative: invB }),
    ]);
    expect([aPr?.id, bPr?.id]).toEqual(["pr-a", "pr-b"]);
    expect(invA).toHaveBeenCalledTimes(1);
    expect(invB).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent hydrations, honors cooldowns, and handles disconnect + unmount-safety", async () => {
    let resolveGet!: (v: { pr: ReturnType<typeof dataPr> }) => void;
    const req = vi.fn((m: string) =>
      m === "sap.pr.get"
        ? new Promise((r) => (resolveGet = r))
        : m === "sap.pr.list"
          ? Promise.resolve({ prs: [dataPr()] })
          : Promise.resolve({ jobs: [] }),
    ) as SapApiClient["request"];
    const deps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-1",
          readConnection: makeConn,
          createClient: () => makeClient("env-1", req),
        },
      }),
    );

    const [p1, p2] = [
      hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps }),
      hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps }),
    ];
    resolveGet({ pr: dataPr() });
    await Promise.all([p1, p2]);
    await hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps });
    expect(
      (req as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "sap.pr.get"),
    ).toHaveLength(1);

    const inv = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(undefined);
    await expect(
      invalidateSapPrNative("env-1", undefined, { force: true, invalidateNative: inv }),
    ).rejects.toThrow("boom");
    await invalidateSapPrNative("env-1", undefined, { invalidateNative: inv });
    expect(inv).toHaveBeenCalledTimes(2);

    // Unmount-safety: merge and resume never bind to AbortSignal.
    const prMerge = vi.fn<NonNullable<SapApiClient["prMerge"]>>(async () => ({
      jobId: "j1",
      pr: dataPr({ state: "merging" }),
    }));
    const prResumeMerge = vi.fn<NonNullable<SapApiClient["prResumeMerge"]>>(async () => ({
      jobId: "j2",
      pr: dataPr({ state: "merging" }),
    }));
    const safeDeps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-1",
          readConnection: makeConn,
          createClient: () => makeClient("env-1", req, { prMerge, prResumeMerge }),
        },
      }),
    );
    await mergeSapPrCore({ environmentId: "env-1", pr: dataPr(), deps: safeDeps });
    await resumeSapPrMergeCore({
      environmentId: "env-1",
      pr: dataPr({ state: "needs_attention" }),
      fromStep: 2,
      deps: safeDeps,
    });
    expect("signal" in (prMerge.mock.calls[0]?.[1] ?? {})).toBe(false);
    expect("signal" in (prResumeMerge.mock.calls[0]?.[1] ?? {})).toBe(false);
  });

  it("executes all read/review/lifecycle operations and exposes environment-isolated hooks", async () => {
    const pr = dataPr({
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-20T10:05:00Z",
        conflictReason: "LOCKED_BY_OTHER_TRANSPORT",
        recordedSteps: [{ id: "s1" }],
        remainingSteps: [{ id: "s2" }],
      },
      stack: {
        base: "DEV",
        membership: {
          prId: "pr-1",
          rootPrId: "pr-root",
          depth: 2,
          totalInChain: 3,
          parentPrNumber: 41,
          childPrIds: ["pr-child"],
          blockedByParent: false,
        },
        layers: [
          { prId: "pr-root", prNumber: 40, title: "Root", state: "open", depth: 0 },
          { prId: "pr-41", prNumber: 41, title: "Closed", state: "closed", depth: 1 },
          { prId: "pr-1", prNumber: 42, title: "Cur", state: "needs_attention", depth: 2 },
        ],
      },
    });
    const view = buildSapPrViewState(pr, makeJob({ kind: "pr_checks" }), "env-1");
    expect(view).toMatchObject({
      staleBannerState: "foreign-lock",
      publishSteps: { recordedSteps: 1, remainingSteps: 1, isPausedNeedsAttention: true },
      checks: { isRunning: true },
    });
    expect(resolveSapPrStaleBannerState(dataPr({ reasons: { stale: true } }))).toBe(
      "sync-conflict",
    );
    expect(formatReadableSapPrSyncError(new Error('{"code":"INTERNAL"}'))).toBe(
      SYNC_BASELINE_ERROR_FALLBACK,
    );

    const req = vi.fn(async (m: string) => {
      if (m === "sap.pr.activity")
        return { entries: [{ id: "a1", kind: "comment", createdAt: "2026-12-20T10:00:00Z" }] };
      if (m === "sap.pr.diff")
        return { patch: "diff --git a/x b/x", additions: 1, deletions: 0, changedFiles: 1 };
      if (m === "sap.pr.diffFileContents")
        return { path: "x.abap", beforeContent: "a", afterContent: "b" };
      if (m === "sap.pr.postAtcRerun") return { pullRequest: pr };
      if (m === "sap.pr.syncBaseline") return { ok: true };
      return { pr, jobs: [] };
    }) as SapApiClient["request"];
    const toastAdd = vi.fn(() => "t1");
    const deps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-1",
          readConnection: makeConn,
          createClient: () => makeClient("env-1", req),
        },
        toast: { add: toastAdd },
      }),
    );
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-1" });
    const target = { environmentId: "env-1", pr, threadId: "thr-1", deps };

    expect((await loadSapPrActivityCore({ ...target, limit: 10 })).entries).toHaveLength(1);
    expect((await loadSapPrDiffCore({ ...target, commitOid: "abc" })).patch).toContain(
      "diff --git",
    );
    expect((await loadSapPrDiffFileContentsCore({ ...target, path: "x.abap" })).afterContent).toBe(
      "b",
    );
    await commentSapPrCore({ ...target, body: "hi" });
    await submitSapPrReviewCore({ ...target, verdict: "approve", body: "LGTM" });
    await replySapPrThreadCore({ ...target, reviewThreadId: "t1", body: "Fixed", resolve: true });
    await resolveSapPrThreadCore({ ...target, reviewThreadId: "t1", resolved: true });
    await updateSapPrCore({ ...target, title: "Renamed" });
    await recheckSapPrCore({ ...target, checks: ["syntax"] });
    await rerunSapPrPostAtcCore({ ...target, variant: "Z_STRICT" });
    await syncSapPrBaselineCore({ ...target, workspaceRoot: "/wt" });
    await acceptSapPrStateCore({ ...target, reason: "manual" });
    await reconcileSapPrCore(target);
    await detachSapPrDependencyCore(target);
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-1" });
    await rebindSapPrDependencyCore(target);
    await closeSapPrCore({ ...target, reason: "done" });
    await hydrateWorkspaceSapPrsCore("env-1", "ws-shared", { force: true, deps });

    expect(
      (req as ReturnType<typeof vi.fn>).mock.calls
        .filter((c) => c[0] === "sap.pr.update")
        .at(-1)?.[1],
    ).toMatchObject({ dependsOn: 40 });
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "База синхронизирована с SAP" }),
    );

    // Hooks + provider isolation
    useSapStore
      .getState()
      .hydratePrs([dataPr({ id: "pr-a", title: "Env A" })], { environmentId: "env-a" });
    useSapStore
      .getState()
      .hydrateJobs([makeJob({ id: "j-a", prId: "pr-a" })], { environmentId: "env-a" });
    function Probe() {
      const st = useSapPrState({ repository: "sap-pr/dev-main", prNumber: 42 });
      const jobs = useSapPrJobs(st?.metadata.id);
      const ws = useSapPrWorkspaceData({
        repository: "sap-pr/dev-main",
        prNumber: 42,
        autoHydrate: false,
      });
      const ops = useSapPrOperations({ pr: st?.pr ?? null });
      return (
        <div
          data-env={ws.environmentId ?? ""}
          data-jobs={String(jobs.length)}
          data-op={String(ops.canOperate)}
          data-title={st?.metadata.title ?? ""}
        />
      );
    }
    const htmlA = renderWithLiveStore(() =>
      renderToStaticMarkup(
        <TestSapHostProvider environment={{ environmentId: "env-a", readConnection: makeConn }}>
          <Probe />
        </TestSapHostProvider>,
      ),
    );
    expect(htmlA).toContain('data-env="env-a"');
    expect(htmlA).toContain('data-title="Env A"');
    expect(htmlA).toContain('data-jobs="1"');
    expect(
      selectSapPrViewState(useSapStore.getState(), {
        environmentId: "missing",
        repository: "sap-pr/dev-main",
        prNumber: 42,
      }),
    ).toBeNull();
  });

  it("extracts human-readable foreign-lock method details without raw LIMU METH", () => {
    const details = resolveSapPrForeignLockDetails(
      dataPr({
        reasons: {
          blockedReason: "LOCKED_BY_OTHER_TRANSPORT",
          foreignTransport: "DEVK900999",
          lockConflicts: [
            { objectName: "ZCL_DEMO", method: "RUN" },
            { objectName: "ZCL_DEMO", part: "LIMU METH CHECK" },
            { method: "INIT" },
          ],
        },
        checks: [
          {
            id: "preflight_etag",
            kind: "preflight_etag",
            status: "failure",
            description: "LIMU METH ZCL_DEMO RUN locked by DEVK900999",
          },
        ],
      }),
    );
    expect(details.map((d) => d.label)).toEqual([
      "ZCL_DEMO · RUN",
      "ZCL_DEMO · CHECK",
      "Метод INIT",
    ]);
    expect(formatSapPrForeignLockSummary(details)?.heading).toBe(
      "Методы заблокированы другим запросом",
    );
    expect(humanizeLimuMethodText("limu meth ZCL_DEMO RUN")).toBe("ZCL_DEMO · RUN");
    expect(humanizeLimuMethodText("LIMU METH RUN DEVK900999")).toBe("Метод RUN DEVK900999");
  });
});
