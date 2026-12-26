import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import {
  extractSapStoreKeyEnvironmentId,
  sapJobStoreKey,
  sapPrStoreKey,
  selectOpenSapPrsForWorkspace,
  useSapStore,
} from "../core/sapStore";
import { TestSapHostProvider, createTestSapHost } from "../host/index";
import {
  makeClient,
  makeConn,
  makeJob,
  makePr,
  renderWithLiveStore,
} from "./prTestFixtures.test-util";
import {
  acceptSapPrStateCore,
  buildSapPrViewState,
  closeSapPrCore,
  commentSapPrCore,
  createSapPrCoordinatorDepsFromHost,
  detachSapPrDependencyCore,
  formatReadableSapPrSyncError,
  hydrateSapPrDetailCore,
  invalidateSapPrNative,
  loadSapPrActivityCore,
  loadSapPrDiffCore,
  mergeSapPrCore,
  rebindSapPrDependencyCore,
  recheckSapPrCore,
  reconcileSapPrCore,
  replySapPrThreadCore,
  rerunSapPrPostAtcCore,
  resetSapPrCoordinatorCachesForTests,
  resolveSapPrThreadCore,
  resumeSapPrMergeCore,
  selectSapPrActiveJob,
  selectSapPrRecord,
  submitSapPrReviewCore,
  syncSapPrBaselineCore,
  updateSapPrCore,
  useSapPrOperations,
  useSapPrState,
} from "./sapPrDataIndex";
import { formatSapPrForeignLockSummary, resolveSapPrForeignLockDetails } from "./sapPrDataModel";
import { humanizeLimuMethodText } from "./sapPrFormatting";

const dataPr = (over: Parameters<typeof makePr>[0] = {}) =>
  makePr({
    workspaceId: "ws-shared",
    checks: [{ id: "syntax", kind: "syntax", status: "success" }],
    ...over,
  });

describe("sapPrDataLayer (ADR-D2-06)", () => {
  beforeEach(() => {
    resetSapPrCoordinatorCachesForTests();
    useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
  });

  it("isolates PRs, jobs, events, and hydrations across environments", async () => {
    const [envA, envB] = ["env-alpha", "env:beta/1"];
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("sap-pr/dev-main", 42, envB))).toBe(envB);
    expect(sapJobStoreKey("j1", envA)).not.toBe(sapJobStoreKey("j1", envB));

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

    const s = useSapStore.getState();
    expect(
      selectSapPrRecord(s, { environmentId: envA, repository: "sap-pr/dev-main", prNumber: 42 })
        ?.title,
    ).toBe("Alpha");
    expect(
      selectSapPrRecord(s, { environmentId: envB, repository: "sap-pr/dev-main", prNumber: 42 })
        ?.title,
    ).toBe("Beta");
    expect(selectSapPrActiveJob(s, { environmentId: envA, prId: "pr-s" })?.label).toBe("A");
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
    expect(
      selectSapPrRecord(useSapStore.getState(), { environmentId: envB, prId: "pr-s" })?.state,
    ).toBe("merged");
  });

  it("deduplicates concurrent hydrations, honors cooldowns, and keeps merge/resume unmount-safe", async () => {
    let resolveGet!: (v: { pr: ReturnType<typeof dataPr> }) => void;
    const req = vi.fn((m: string) =>
      m === "sap.pr.get"
        ? new Promise((r) => (resolveGet = r))
        : Promise.resolve({ jobs: [], pr: dataPr() }),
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

    const pr = dataPr();
    await mergeSapPrCore({ environmentId: "env-1", pr, deps });
    await resumeSapPrMergeCore({ environmentId: "env-1", pr, deps });
    expect(formatReadableSapPrSyncError(new Error("etag conflict"))).toBeTruthy();
  });

  it("executes read/review/lifecycle operations and exposes environment-isolated hooks", async () => {
    const req = vi.fn(async () => ({
      pr: dataPr(),
      jobs: [],
      patch: "",
      comments: [],
      reviewThreads: [],
      review: { verdict: "approve" },
      comment: { id: "c1" },
    })) as unknown as SapApiClient["request"];
    const host = createTestSapHost({
      environment: {
        environmentId: "env-1",
        readConnection: makeConn,
        createClient: () => makeClient("env-1", req),
      },
    });
    const deps = createSapPrCoordinatorDepsFromHost(host);
    const t = { environmentId: "env-1", pr: dataPr(), deps };
    await Promise.all([
      loadSapPrActivityCore(t),
      loadSapPrDiffCore(t),
      commentSapPrCore({ ...t, body: "hi" }),
      submitSapPrReviewCore({ ...t, verdict: "approve" }),
      replySapPrThreadCore({ ...t, reviewThreadId: "th-1", body: "ok" }),
      resolveSapPrThreadCore({ ...t, reviewThreadId: "th-1", resolved: true }),
      updateSapPrCore({ ...t, title: "T" }),
      closeSapPrCore(t),
      acceptSapPrStateCore(t),
      syncSapPrBaselineCore(t),
      reconcileSapPrCore(t),
      recheckSapPrCore(t),
      rerunSapPrPostAtcCore(t),
      detachSapPrDependencyCore(t),
      rebindSapPrDependencyCore({ ...t, dependsOn: 1 }),
    ]);

    useSapStore.getState().hydratePrs([dataPr({ title: "HookPR" })], { environmentId: "env-1" });
    const Probe = () => {
      const state = useSapPrState({ repository: "sap-pr/dev-main", prNumber: 42 });
      const ops = useSapPrOperations({ pr: state?.pr ?? null });
      return <div>{`${state?.pr.title ?? ""}:${ops.canOperate}`}</div>;
    };
    const html = renderWithLiveStore(() =>
      renderToStaticMarkup(
        <TestSapHostProvider host={host}>
          <Probe />
        </TestSapHostProvider>,
      ),
    );
    expect(html).toContain("HookPR:true");
    expect(buildSapPrViewState(dataPr(), null, "env-1").pr.number).toBe(42);
  });

  it("extracts human-readable foreign-lock method details without raw LIMU METH", () => {
    const pr = dataPr({
      reasons: {
        lockConflicts: [
          { objectType: "CLAS", objectName: "ZCL_BILLING", method: "RUN", transport: "DEVK900999" },
        ],
      },
    });
    const summary = formatSapPrForeignLockSummary(resolveSapPrForeignLockDetails(pr, null));
    expect(summary?.details[0]?.label).toContain("ZCL_BILLING");
    expect(humanizeLimuMethodText("LIMU METH ZCL_BILLING RUN")).not.toContain("LIMU METH");
  });
});
