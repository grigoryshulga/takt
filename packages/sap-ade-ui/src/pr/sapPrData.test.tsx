import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient, SapConnectionConfig } from "../core/sapApiClient";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import {
  extractSapStoreKeyEnvironmentId,
  sapJobStoreKey,
  sapPrStoreKey,
  selectOpenSapPrsForWorkspace,
  selectSapPrByKey,
  selectSapPrByNumber,
  selectSapPrsForWorkspace,
  useSapStore,
} from "../core/sapStore";
import { TestSapHostProvider, createTestSapHost } from "../host/index";
import { formatSapPrForeignLockSummary, resolveSapPrForeignLockDetails } from "./sapPrDataModel";
import { humanizeLimuMethodText } from "./sapPrFormatting";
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
  resetSapPrCoordinatorCachesForTests,
  resolveSapPrStaleBannerState,
  resolveSapPrThreadCore,
  resumeSapPrMergeCore,
  rerunSapPrPostAtcCore,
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

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-1",
    number: 42,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-shared",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Исправить расчёт цены",
    body: "Описание изменений",
    state: "open",
    resolvedTransport: "DEVK900120",
    ownerThreadId: "thr-owner",
    commits: [
      {
        oid: "abc1234",
        seq: 1,
        title: "First commit",
        additions: 12,
        deletions: 4,
        changedFiles: 2,
      },
    ],
    checks: [
      { id: "syntax", kind: "syntax", status: "success" },
      { id: "atc_gate", kind: "atc_gate", status: "failure", summary: "legacy ATC" },
    ],
    comments: [
      {
        id: "c-1",
        body: "Проверьте граничный случай",
        createdAt: "2026-12-20T10:00:00.000Z",
      },
    ],
    reviewThreads: [],
    createdAt: "2026-12-20T09:00:00.000Z",
    updatedAt: "2026-12-20T10:00:00.000Z",
    ...overrides,
  };
}

function makeJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-shared",
    kind: "pr_merge",
    workspaceId: "ws-shared",
    profileId: "dev-main",
    prId: "pr-1",
    prNumber: 42,
    commitOid: "abc1234",
    state: "running",
    phase: "executing",
    label: "Запись в SAP (2/4)",
    completedSteps: 2,
    totalSteps: 4,
    pct: 50,
    startedAt: "2026-12-20T10:00:00.000Z",
    updatedAt: "2026-12-20T10:01:00.000Z",
    ...overrides,
  };
}

function makeConn(environmentId: string): SapConnectionConfig {
  return {
    environmentId,
    httpBaseUrl: `https://${encodeURIComponent(environmentId)}.example`,
  };
}

function makeClient(
  environmentId: string,
  request: SapApiClient["request"],
  extras: Partial<SapApiClient> = {},
): SapApiClient {
  return {
    environmentId,
    request,
    getHealth: vi.fn(),
    subscribeEvents: vi.fn(() => () => {}),
    ...extras,
  };
}

describe("sapPrDataLayer (ADR-D2-06)", () => {
  beforeEach(() => {
    resetSapPrCoordinatorCachesForTests();
    useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
  });

  it("isolates PRs, jobs, events, hydrations, and invalidations across environments with identical PR numbers and job ids", async () => {
    const envAlpha = "env-alpha";
    const envBeta = "env:beta/1";
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("sap-pr/dev-main", 42))).toBeNull();
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("sap-pr/dev-main", 42, envAlpha))).toBe(
      envAlpha,
    );
    expect(extractSapStoreKeyEnvironmentId(sapPrStoreKey("sap-pr/dev-main", 42, envBeta))).toBe(
      envBeta,
    );
    expect(sapJobStoreKey("job-shared", envAlpha)).not.toBe(sapJobStoreKey("job-shared", envBeta));

    const alphaPr = makePr({ id: "pr-shared", title: "Alpha PR", state: "open" });
    const betaPr = makePr({ id: "pr-shared", title: "Beta PR", state: "merging" });
    const unscopedPr = makePr({ id: "pr-legacy", title: "Legacy PR", number: 42 });

    useSapStore.getState().hydratePrs([unscopedPr]);
    useSapStore.getState().hydratePrs([alphaPr], { environmentId: envAlpha });
    useSapStore.getState().hydratePrs([betaPr], { environmentId: envBeta });
    useSapStore
      .getState()
      .hydrateJobs(
        [makeJob({ id: "job-shared", prId: "pr-shared", label: "Alpha job", pct: 25 })],
        { environmentId: envAlpha },
      );
    useSapStore
      .getState()
      .hydrateJobs([makeJob({ id: "job-shared", prId: "pr-shared", label: "Beta job", pct: 75 })], {
        environmentId: envBeta,
      });

    const state = useSapStore.getState();
    expect(
      selectSapPrRecord(state, {
        environmentId: envAlpha,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      })?.title,
    ).toBe("Alpha PR");
    expect(
      selectSapPrRecord(state, {
        environmentId: envBeta,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      })?.title,
    ).toBe("Beta PR");
    expect(
      selectSapPrRecord(state, {
        environmentId: "env-gamma",
        repository: "sap-pr/dev-main",
        prNumber: 42,
      }),
    ).toBeNull();
    expect(selectSapPrByNumber(state, 42, { repository: "sap-pr/dev-main" })?.title).toBe(
      "Legacy PR",
    );

    expect(selectSapPrActiveJob(state, { environmentId: envAlpha, prId: "pr-shared" })?.label).toBe(
      "Alpha job",
    );
    expect(selectSapPrActiveJob(state, { environmentId: envBeta, prId: "pr-shared" })?.label).toBe(
      "Beta job",
    );
    expect(selectSapPrJobs(state, "pr-shared", envAlpha)).toHaveLength(1);
    expect(selectSapPrJobs(state, "pr-shared", "env-gamma")).toEqual([]);
    expect(
      selectOpenSapPrsForWorkspace(state, "ws-shared", "dev-main", { environmentId: envAlpha }),
    ).toHaveLength(1);
    expect(selectSapPrsForWorkspace(state, "ws-shared", { environmentId: envBeta })[0]?.title).toBe(
      "Beta PR",
    );

    // Event updates stay strictly inside the target environment.
    useSapStore.getState().applyPrEvent({
      environmentId: envBeta,
      prId: "pr-shared",
      prNumber: 42,
      workspaceId: "ws-shared",
      state: "merged",
    });
    useSapStore.getState().applyMergeProgressEvent({
      environmentId: envAlpha,
      jobId: "job-shared",
      prId: "pr-shared",
      prNumber: 42,
      workspaceId: "ws-shared",
      state: "running",
      progress: {
        phase: "activating",
        completedSteps: 3,
        totalSteps: 4,
        label: "Alpha activating",
        pct: 80,
      },
    });
    useSapStore.getState().applyJobEvent({
      environmentId: envBeta,
      job: makeJob({ id: "job-shared", prId: "pr-shared", state: "succeeded", pct: 100 }),
    });

    const afterEvents = useSapStore.getState();
    expect(
      selectSapPrRecord(afterEvents, { environmentId: envAlpha, prId: "pr-shared" })?.state,
    ).toBe("open");
    expect(
      selectSapPrRecord(afterEvents, { environmentId: envBeta, prId: "pr-shared" })?.state,
    ).toBe("merged");
    expect(
      selectSapPrActiveJob(afterEvents, { environmentId: envAlpha, prId: "pr-shared" })?.pct,
    ).toBe(80);
    expect(selectSapPrJobs(afterEvents, "pr-shared", envBeta)[0]?.state).toBe("succeeded");

    // Scoped empty workspace hydration clears only the matching environment/scope.
    useSapStore.getState().hydratePrs([], { environmentId: envAlpha, workspaceId: "ws-shared" });
    expect(
      selectSapPrRecord(useSapStore.getState(), {
        environmentId: envAlpha,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      }),
    ).toBeNull();
    expect(
      selectSapPrRecord(useSapStore.getState(), {
        environmentId: envBeta,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      })?.title,
    ).toBe("Beta PR");
    expect(
      selectSapPrByNumber(useSapStore.getState(), 42, { repository: "sap-pr/dev-main" })?.title,
    ).toBe("Legacy PR");

    // Unscoped empty workspace hydration must not wipe env-scoped entries.
    useSapStore.getState().hydratePrs([], { workspaceId: "ws-shared" });
    expect(
      selectSapPrByKey(useSapStore.getState(), sapPrStoreKey("sap-pr/dev-main", 42)),
    ).toBeNull();
    expect(
      selectSapPrRecord(useSapStore.getState(), {
        environmentId: envBeta,
        repository: "sap-pr/dev-main",
        prNumber: 42,
      })?.title,
    ).toBe("Beta PR");

    // Parallel detail/workspace hydrations and invalidations isolate by environmentId.
    const alphaRequest = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") return { pr: makePr({ id: "pr-a-42", title: "Alpha live" }) };
      if (method === "sap.pr.list")
        return { prs: [makePr({ id: "pr-a-42", title: "Alpha live" })] };
      return { jobs: [] };
    }) as SapApiClient["request"];
    const betaRequest = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") return { pr: makePr({ id: "pr-b-42", title: "Beta live" }) };
      if (method === "sap.pr.list") return { prs: [makePr({ id: "pr-b-42", title: "Beta live" })] };
      return { jobs: [] };
    }) as SapApiClient["request"];
    const alphaInvalidate = vi.fn(async () => {});
    const betaInvalidate = vi.fn(async () => {});
    const ref = {
      projectId: "proj-1",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
    };

    const [aPr, bPr] = await Promise.all([
      hydrateSapPrDetailCore(envAlpha, "sap-pr/dev-main", 42, {
        deps: { readConnection: makeConn, createClient: () => makeClient(envAlpha, alphaRequest) },
      }),
      hydrateSapPrDetailCore(envBeta, "sap-pr/dev-main", 42, {
        deps: { readConnection: makeConn, createClient: () => makeClient(envBeta, betaRequest) },
      }),
      hydrateWorkspaceSapPrsCore(envAlpha, "ws-shared", {
        deps: { readConnection: makeConn, createClient: () => makeClient(envAlpha, alphaRequest) },
      }),
      hydrateWorkspaceSapPrsCore(envBeta, "ws-shared", {
        deps: { readConnection: makeConn, createClient: () => makeClient(envBeta, betaRequest) },
      }),
      invalidateSapPrNative(envAlpha, ref, { invalidateNative: alphaInvalidate }),
      invalidateSapPrNative(envBeta, ref, { invalidateNative: betaInvalidate }),
    ]);

    expect(aPr?.id).toBe("pr-a-42");
    expect(bPr?.id).toBe("pr-b-42");
    expect(alphaInvalidate).toHaveBeenCalledTimes(1);
    expect(betaInvalidate).toHaveBeenCalledTimes(1);
  });

  it("deduplicates concurrent hydrations/invalidations, honors cooldowns, and recovers after invalidation rejection", async () => {
    let resolveGet!: (value: { pr: SapPullRequest }) => void;
    let resolveList!: (value: { prs: SapPullRequest[] }) => void;
    const request = vi.fn((method: string) => {
      if (method === "sap.pr.get") {
        return new Promise((resolve) => {
          resolveGet = resolve;
        });
      }
      if (method === "sap.pr.list") {
        return new Promise((resolve) => {
          resolveList = resolve;
        });
      }
      return Promise.resolve({ jobs: [makeJob()] });
    }) as SapApiClient["request"];
    const deps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-1",
          readConnection: makeConn,
          createClient: () => makeClient("env-1", request),
        },
      }),
    );

    const p1 = hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps });
    const p2 = hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps });
    resolveGet({ pr: makePr() });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1?.id).toBe("pr-1");
    expect(r2?.id).toBe("pr-1");
    expect(
      (request as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "sap.pr.get"),
    ).toHaveLength(1);

    // Cooldown skips repeat call without force; force bypasses cooldown.
    await hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps });
    expect(
      (request as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "sap.pr.get"),
    ).toHaveLength(1);
    const forcedPromise = hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, {
      force: true,
      deps,
    });
    resolveGet({ pr: makePr({ title: "Updated" }) });
    const forced = await forcedPromise;
    expect(forced?.title).toBe("Updated");
    expect(
      (request as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "sap.pr.get"),
    ).toHaveLength(2);

    const w1 = hydrateWorkspaceSapPrsCore("env-1", "ws-shared", { deps });
    const w2 = hydrateWorkspaceSapPrsCore("env-1", "ws-shared", { deps });
    resolveList({ prs: [makePr()] });
    await Promise.all([w1, w2]);
    expect(
      (request as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "sap.pr.list"),
    ).toHaveLength(1);

    const ref = {
      projectId: "proj-1",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
    };
    const invalidateNative = vi
      .fn()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(undefined);
    await expect(
      invalidateSapPrNative("env-1", ref, { force: true, invalidateNative }),
    ).rejects.toThrow("boom");
    // Rejected invalidation clears its cooldown timestamp so non-forced retry runs immediately.
    await invalidateSapPrNative("env-1", ref, { invalidateNative });
    expect(invalidateNative).toHaveBeenCalledTimes(2);
  });

  it("handles disconnect cleanly without caching failed connection lookups and preserves unmount-safety", async () => {
    let connected = false;
    const toastAdd = vi.fn(() => "toast-1");
    const request = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") return { pr: makePr() };
      if (method === "sap.jobs.list") return { jobs: [] };
      if (method === "sap.pr.merge") throw new Error("Соединение с сервером SAP ADE прервано.");
      if (method === "sap.pr.reconcile") return { pr: makePr({ state: "needs_attention" }) };
      return {};
    }) as SapApiClient["request"];
    const host = createTestSapHost({
      environment: {
        environmentId: "env-1",
        readConnection: () => (connected ? makeConn("env-1") : null),
        createClient: () => makeClient("env-1", request),
      },
      toast: { add: toastAdd },
    });
    const deps = createSapPrCoordinatorDepsFromHost(host);

    // Offline hydration returns null without burning the cooldown window.
    expect(await hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps })).toBeNull();
    connected = true;
    expect((await hydrateSapPrDetailCore("env-1", "sap-pr/dev-main", 42, { deps }))?.id).toBe(
      "pr-1",
    );

    // Failed detail/list RPC clears cooldown timestamp so non-forced retry runs immediately.
    let failGetOnce = true;
    let failListOnce = true;
    const flakyRequest = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") {
        if (failGetOnce) {
          failGetOnce = false;
          throw new Error("disconnect");
        }
        return { pr: makePr({ id: "pr-retry-ok" }) };
      }
      if (method === "sap.pr.list") {
        if (failListOnce) {
          failListOnce = false;
          throw new Error("disconnect");
        }
        return { prs: [makePr({ id: "pr-list-ok" })] };
      }
      return { jobs: [] };
    }) as SapApiClient["request"];
    const flakyDeps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-flaky",
          readConnection: makeConn,
          createClient: () => makeClient("env-flaky", flakyRequest),
        },
      }),
    );
    expect(
      await hydrateSapPrDetailCore("env-flaky", "sap-pr/dev-main", 42, { deps: flakyDeps }),
    ).toBeNull();
    expect(
      (await hydrateSapPrDetailCore("env-flaky", "sap-pr/dev-main", 42, { deps: flakyDeps }))?.id,
    ).toBe("pr-retry-ok");
    expect(await hydrateWorkspaceSapPrsCore("env-flaky", "ws-flaky", { deps: flakyDeps })).toEqual(
      [],
    );
    expect(
      (await hydrateWorkspaceSapPrsCore("env-flaky", "ws-flaky", { deps: flakyDeps }))[0]?.id,
    ).toBe("pr-list-ok");

    // rerunSapPrPostAtcCore emits notifyError symmetrically when RPC fails.
    const postAtcToast = vi.fn(() => "toast-atc");
    const postAtcDeps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-flaky",
          readConnection: makeConn,
          createClient: () =>
            makeClient(
              "env-flaky",
              vi.fn(async () => {
                throw new Error("ATC failed");
              }) as SapApiClient["request"],
            ),
        },
        toast: { add: postAtcToast },
      }),
    );
    await expect(
      rerunSapPrPostAtcCore({ environmentId: "env-flaky", pr: makePr(), deps: postAtcDeps }),
    ).rejects.toThrow("ATC failed");
    expect(postAtcToast).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Не удалось перезапустить post-ATC" }),
    );

    // Offline mutation fails loudly with toast.
    connected = false;
    await expect(mergeSapPrCore({ environmentId: "env-1", pr: makePr(), deps })).rejects.toThrow(
      /Подключение/,
    );
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));

    // Disconnect during merge surfaces error without silent retry; reconcile recovers.
    connected = true;
    await expect(mergeSapPrCore({ environmentId: "env-1", pr: makePr(), deps })).rejects.toThrow(
      /прервано/,
    );
    expect(
      (request as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[0] === "sap.pr.merge"),
    ).toHaveLength(1);
    const reconciled = await reconcileSapPrCore({ environmentId: "env-1", pr: makePr(), deps });
    expect(reconciled.pr?.state).toBe("needs_attention");

    // Unmount-safety: prMerge and prResumeMerge never receive AbortSignal.
    const prMerge = vi.fn<NonNullable<SapApiClient["prMerge"]>>(async () => ({
      jobId: "j-1",
      pr: makePr({ state: "merging" }),
    }));
    const prResumeMerge = vi.fn<NonNullable<SapApiClient["prResumeMerge"]>>(async () => ({
      jobId: "j-2",
      pr: makePr({ state: "merging" }),
    }));
    const unmountSafeDeps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-1",
          readConnection: makeConn,
          createClient: () => makeClient("env-1", request, { prMerge, prResumeMerge }),
        },
      }),
    );
    await mergeSapPrCore({
      environmentId: "env-1",
      pr: makePr(),
      threadId: "thr-1",
      deps: unmountSafeDeps,
    });
    await resumeSapPrMergeCore({
      environmentId: "env-1",
      pr: makePr({ state: "needs_attention" }),
      fromStep: 2,
      deps: unmountSafeDeps,
    });
    expect("signal" in (prMerge.mock.calls[0]?.[1] ?? {})).toBe(false);
    expect("signal" in (prResumeMerge.mock.calls[0]?.[1] ?? {})).toBe(false);
  });

  it("derives metadata, publish steps, checks/ATC, stale state, and executes full read/comment/review/lifecycle operations", async () => {
    const pr = makePr({
      baseEnv: "DEV",
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-20T10:05:00.000Z",
        conflictReason: "LOCKED_BY_OTHER_TRANSPORT",
        recordedSteps: [{ id: "s1" }],
        remainingSteps: [{ id: "s2" }, { id: "s3" }],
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
          { prId: "pr-41", prNumber: 41, title: "Closed parent", state: "closed", depth: 1 },
          { prId: "pr-1", prNumber: 42, title: "Current", state: "needs_attention", depth: 2 },
          { prId: "pr-child", prNumber: 43, title: "Child", state: "open", depth: 3 },
        ],
      },
      postAtc: {
        status: "action_required",
        threshold: "p1",
        action: "block",
        summary: { p1: 1, p2: 0, p3: 0, total: 1 },
        violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
        violatingCount: 1,
        variant: "Z_STRICT",
        scope: { kind: "transport", trkorr: "DEVK900120" },
        env: "DEV",
        findings: [
          {
            priority: "P1",
            checkTitle: "CI_SUBRC",
            message: "Missing sy-subrc",
            objectType: "CLAS",
            objectName: "ZCL_DEMO",
            line: 10,
            column: 1,
            sapUri: "",
            suppressible: false,
          },
        ],
      },
    });
    const view = buildSapPrViewState(pr, makeJob({ kind: "pr_checks" }), "env-1");
    expect(view.metadata.baseEnv).toBe("DEV");
    expect(view.metadata.hasOwnerThread).toBe(true);
    expect(view.metadata.additions).toBe(12);
    expect(view.metadata.deletions).toBe(4);
    expect(view.metadata.changedFiles).toBe(2);
    expect(view.publishSteps.recordedSteps).toBe(1);
    expect(view.publishSteps.remainingSteps).toBe(2);
    expect(view.publishSteps.isPausedNeedsAttention).toBe(true);
    expect(view.checks.checks).toHaveLength(1);
    expect(view.checks.isRunning).toBe(true);
    expect(view.checks.postAtcActionableFindings).toHaveLength(1);
    expect(view.staleBannerState).toBe("foreign-lock");
    expect(resolveSapPrStaleBannerState(makePr({ reasons: { stale: true } }))).toBe(
      "sync-conflict",
    );
    expect(formatReadableSapPrSyncError(new Error('{"code":"INTERNAL"}'))).toBe(
      SYNC_BASELINE_ERROR_FALLBACK,
    );

    const request = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") return { pr };
      if (method === "sap.jobs.list") return { jobs: [] };
      if (method === "sap.pr.activity")
        return { entries: [{ id: "a1", kind: "comment", createdAt: "2026-12-20T10:00:00.000Z" }] };
      if (method === "sap.pr.diff")
        return { patch: "diff --git a/x b/x", additions: 1, deletions: 0, changedFiles: 1 };
      if (method === "sap.pr.diffFileContents")
        return { path: "x.abap", beforeContent: "a", afterContent: "b" };
      if (method === "sap.pr.comment")
        return { comment: { id: "c2", body: "hi", createdAt: "2026-12-20T10:00:00.000Z" } };
      if (method === "sap.pr.submitReview")
        return {
          review: { id: "rev1", verdict: "approve", createdAt: "2026-12-20T10:00:00.000Z" },
          pr,
        };
      if (method === "sap.pr.replyThread")
        return {
          thread: {
            id: "t1",
            comments: [],
            createdAt: "2026-12-20T10:00:00.000Z",
            updatedAt: "2026-12-20T10:00:00.000Z",
          },
          pr,
        };
      if (method === "sap.pr.resolveThread")
        return {
          thread: {
            id: "t1",
            resolved: true,
            comments: [],
            createdAt: "2026-12-20T10:00:00.000Z",
            updatedAt: "2026-12-20T10:00:00.000Z",
          },
          pr,
        };
      if (method === "sap.pr.update") return { pr: makePr({ title: "Renamed" }) };
      if (method === "sap.pr.close") return { pr: makePr({ state: "closed" }) };
      if (method === "sap.pr.acceptSapState") return { pr: makePr({ state: "merged" }) };
      if (method === "sap.pr.syncBaseline") return { ok: true };
      if (method === "sap.pr.recheck") return { pr };
      if (method === "sap.pr.postAtcRerun")
        return {
          pullRequest: makePr({ postAtc: { ...pr.postAtc!, status: "passed", findings: [] } }),
        };
      return {};
    }) as SapApiClient["request"];
    const invalidateNative = vi.fn(async () => {});
    const toastAdd = vi.fn(() => "toast-1");
    const deps = createSapPrCoordinatorDepsFromHost(
      createTestSapHost({
        environment: {
          environmentId: "env-1",
          readConnection: makeConn,
          createClient: () => makeClient("env-1", request),
          invalidateNative,
        },
        toast: { add: toastAdd },
      }),
    );

    useSapStore.getState().hydratePrs([pr], { environmentId: "env-1" });
    const target = {
      environmentId: "env-1",
      pr,
      reference: {
        projectId: "proj-1",
        host: "sap-pr.local",
        repository: "sap-pr/dev-main",
        number: 42,
      },
      threadId: "thr-1",
      deps,
    };

    const controller = new AbortController();
    expect(
      (await loadSapPrActivityCore({ ...target, limit: 10 }, { signal: controller.signal }))
        .entries,
    ).toHaveLength(1);
    expect(
      (await loadSapPrDiffCore({ ...target, commitOid: "abc1234" }, { signal: controller.signal }))
        .patch,
    ).toContain("diff --git");
    expect(
      (
        await loadSapPrDiffFileContentsCore(
          { ...target, path: "x.abap" },
          { signal: controller.signal },
        )
      ).afterContent,
    ).toBe("b");

    // comment omits `pr`, so coordinator triggers force re-hydration into sapStore.
    await commentSapPrCore({ ...target, body: "hi" });
    await submitSapPrReviewCore({ ...target, verdict: "approve", body: "LGTM" });
    await replySapPrThreadCore({ ...target, reviewThreadId: "t1", body: "Fixed", resolve: true });
    await resolveSapPrThreadCore({ ...target, reviewThreadId: "t1", resolved: true });
    await updateSapPrCore({ ...target, title: "Renamed" });
    await recheckSapPrCore({ ...target, checks: ["syntax"] });
    await rerunSapPrPostAtcCore({ ...target, variant: "Z_STRICT" });
    await syncSapPrBaselineCore({ ...target, workspaceRoot: "/wt" });
    await acceptSapPrStateCore({ ...target, reason: "manual" });
    await detachSapPrDependencyCore(target);
    // Rebind picks open ancestor PR #40.
    useSapStore.getState().hydratePrs([pr], { environmentId: "env-1" });
    await rebindSapPrDependencyCore(target);
    await closeSapPrCore({ ...target, reason: "done" });

    const calls = (request as ReturnType<typeof vi.fn>).mock.calls;
    const rebindCall = calls.filter((c) => c[0] === "sap.pr.update").at(-1);
    expect(rebindCall?.[1]).toMatchObject({ dependsOn: 40 });
    expect(invalidateNative).toHaveBeenCalled();
    expect(toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "База синхронизирована с SAP" }),
    );

    // When no open ancestor exists, rebindDependency notifies info and skips RPC.
    const noAncestorPr = makePr({ stack: { base: "DEV", layers: [] } });
    useSapStore.getState().hydratePrs([noAncestorPr], { environmentId: "env-1" });
    expect(await rebindSapPrDependencyCore({ ...target, pr: noAncestorPr })).toBeNull();
    expect(toastAdd).toHaveBeenCalledWith(expect.objectContaining({ type: "info" }));
  });

  it("exposes environment-isolated state and operations through hooks with TestSapHostProvider without T3 Code", () => {
    useSapStore
      .getState()
      .hydratePrs([makePr({ id: "pr-a", title: "Env A PR" })], { environmentId: "env-a" });
    useSapStore
      .getState()
      .hydratePrs([makePr({ id: "pr-b", title: "Env B PR" })], { environmentId: "env-b" });
    useSapStore
      .getState()
      .hydrateJobs([makeJob({ id: "job-a", prId: "pr-a" })], { environmentId: "env-a" });

    function Probe() {
      const state = useSapPrState({ repository: "sap-pr/dev-main", prNumber: 42 });
      const jobs = useSapPrJobs(state?.metadata.id);
      const workspace = useSapPrWorkspaceData({
        repository: "sap-pr/dev-main",
        prNumber: 42,
        autoHydrate: false,
      });
      const ops = useSapPrOperations({ pr: state?.pr ?? null });
      return (
        <div
          data-can-operate={String(ops.canOperate)}
          data-connected={String(ops.isConnected)}
          data-env={workspace.environmentId ?? ""}
          data-jobs={String(jobs.length)}
          data-title={state?.metadata.title ?? ""}
        />
      );
    }

    // renderToStaticMarkup invokes useSyncExternalStore's server snapshot (empty initialState in
    // Zustand v5); route SSR snapshots to getSnapshot so this Node test exercises live useSapStore.
    const useSyncSpy = vi
      .spyOn(React, "useSyncExternalStore")
      .mockImplementation((_subscribe, getSnapshot) => getSnapshot());
    let htmlA = "";
    let htmlB = "";
    try {
      expect(() => renderToStaticMarkup(<Probe />)).toThrow(
        /useSapHost must be used within a SapHostProvider/,
      );
      htmlA = renderToStaticMarkup(
        <TestSapHostProvider environment={{ environmentId: "env-a", readConnection: makeConn }}>
          <Probe />
        </TestSapHostProvider>,
      );
      htmlB = renderToStaticMarkup(
        <TestSapHostProvider
          environment={{
            environmentId: "env-b",
            readConnection: () => null,
            hasOperateScope: () => false,
          }}
        >
          <Probe />
        </TestSapHostProvider>,
      );
    } finally {
      useSyncSpy.mockRestore();
    }

    expect(htmlA).toContain('data-env="env-a"');
    expect(htmlA).toContain('data-title="Env A PR"');
    expect(htmlA).toContain('data-jobs="1"');
    expect(htmlA).toContain('data-connected="true"');
    expect(htmlA).toContain('data-can-operate="true"');

    expect(htmlB).toContain('data-env="env-b"');
    expect(htmlB).toContain('data-title="Env B PR"');
    expect(htmlB).toContain('data-jobs="0"');
    expect(htmlB).toContain('data-connected="false"');
    expect(htmlB).toContain('data-can-operate="false"');

    expect(
      selectSapPrViewState(useSapStore.getState(), {
        environmentId: "env-missing",
        repository: "sap-pr/dev-main",
        prNumber: 42,
      }),
    ).toBeNull();
  });

  it("uses numeric reconcile step counts and suppresses staleBannerState on active safety blocks", () => {
    const blockedPr = makePr({
      id: "pr-safety-block",
      number: 77,
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-23T04:00:00.000Z",
        outcome: "needs_attention",
        recordedSteps: 3,
        remainingSteps: 2,
        unknownSteps: 1,
      },
      recoveryBlock: {
        active: true,
        reason: "reconcile_required",
        errorCode: "reconcile_start_failed",
      },
      mergeJob: {
        jobId: "job-77",
        state: "failed",
        completedSteps: 1,
        totalSteps: 5,
        errorCode: "SAP_STALE_SOURCE",
        errorMessage: "object changed in SAP",
      },
    });
    const view = buildSapPrViewState(blockedPr, null, "env-a");
    expect(view.publishSteps.recordedSteps).toBe(3);
    expect(view.publishSteps.remainingSteps).toBe(2);
    expect(view.staleBannerState).toBe("none");
  });

  it("extracts human-readable method lock details from lockConflicts and check details without raw LIMU METH", () => {
    expect(
      resolveSapPrStaleBannerState(
        makePr({
          reasons: { lockConflicts: [] },
        }),
      ),
    ).toBe("none");

    const prWithConflicts = makePr({
      reasons: {
        blockedReason: "LOCKED_BY_OTHER_TRANSPORT",
        foreignTransport: "DEVK900999",
        lockConflicts: [
          { objectType: "CLAS", objectName: "ZCL_DEMO", method: "RUN" },
          { objectType: "CLAS", objectName: "ZCL_DEMO", part: "METH SAVE" },
          { objectType: "CLAS", objectName: "ZCL_DEMO", part: "LIMU METH CHECK" },
          { objectName: "ZCL_ORDER_PROCESSOR", part: "LIMU METH ZCL_ORDER_PROCESSOR" },
          { method: "INIT" },
        ],
      },
      checks: [
        {
          id: "preflight_etag",
          kind: "preflight_etag",
          status: "failure",
          description: "Заблокировано: LIMU METH ZCL_DEMO RUN locked by DEVK900999",
          details: {
            lockConflicts: [
              { objectName: "ZCL_DEMO", method: "RUN", transport: "DEVK900777" },
              { part: "LIMU METH ZCL_OTHER EXEC" },
            ],
          },
        },
      ],
    });

    expect(resolveSapPrStaleBannerState(prWithConflicts)).toBe("foreign-lock");
    const details = resolveSapPrForeignLockDetails(prWithConflicts);
    expect(details.map((item) => item.label)).toEqual([
      "ZCL_DEMO · RUN",
      "ZCL_DEMO · SAVE",
      "ZCL_DEMO · CHECK",
      "ZCL_ORDER_PROCESSOR",
      "Метод INIT",
      "ZCL_OTHER · EXEC",
    ]);
    expect(details[0]?.transport).toBe("DEVK900999");
    expect(details.some((item) => item.label.includes("LIMU METH"))).toBe(false);

    const mixedSummary = formatSapPrForeignLockSummary(details);
    expect(mixedSummary?.heading).toBe("Объект заблокирован другим запросом");

    const methodOnlySummary = formatSapPrForeignLockSummary(
      resolveSapPrForeignLockDetails(
        makePr({
          reasons: {
            foreignLock: true,
            lockConflicts: [{ objectName: "ZCL_DEMO", part: "LIMU METH RUN" }],
          },
        }),
      ),
    );
    expect(methodOnlySummary?.heading).toBe("Метод заблокирован другим запросом");
    expect(methodOnlySummary?.details[0]?.label).toBe("ZCL_DEMO · RUN");

    const clearedByPassingCheck = makePr({
      checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "success" }],
      reconcileReport: {
        checkedAt: "2026-12-23T04:00:00.000Z",
        conflictReason: "LOCKED_BY_OTHER_TRANSPORT",
        summary: "LIMU METH ZCL_DEMO RUN",
      },
    });
    expect(resolveSapPrForeignLockDetails(clearedByPassingCheck)).toEqual([]);

    expect(humanizeLimuMethodText("limu meth ZCL_DEMO RUN")).toBe("ZCL_DEMO · RUN");
    expect(humanizeLimuMethodText("LIMU METH locked by DEVK900999")).toBe(
      "метод locked by DEVK900999",
    );
    expect(humanizeLimuMethodText("LIMU METH RUN DEVK900999")).toBe("Метод RUN DEVK900999");
    expect(humanizeLimuMethodText("LIMU METH RUN LOCKED_BY_OTHER_TRANSPORT")).toBe(
      "Метод RUN LOCKED_BY_OTHER_TRANSPORT",
    );

    const dedupPr = makePr({
      reasons: {
        foreignLock: true,
        lockConflicts: [{ objectName: "ZCL_DEMO", method: "RUN" }, { method: "METH" }],
      },
      checks: [
        {
          id: "preflight_etag",
          kind: "preflight_etag",
          status: "failure",
          summary: "LIMU METH RUN LOCKED_BY_OTHER_TRANSPORT",
          details: { foreignTransport: "DEVK900555" },
        },
      ],
    });
    const dedupDetails = resolveSapPrForeignLockDetails(dedupPr);
    expect(dedupDetails).toEqual([
      {
        objectName: "ZCL_DEMO",
        method: "RUN",
        transport: "DEVK900555",
        label: "ZCL_DEMO · RUN",
      },
    ]);
    expect(formatSapPrForeignLockSummary(dedupDetails)?.heading).toBe(
      "Метод заблокирован другим запросом",
    );

    const reversedOrderDetails = resolveSapPrForeignLockDetails(
      makePr({
        reasons: { foreignLock: true },
        checks: [
          {
            id: "preflight_etag",
            kind: "preflight_etag",
            status: "failure",
            summary: "LIMU METH RUN DEVK900888",
            details: {
              foreignTransport: "DEVK900888",
              lockConflicts: [{ method: "RUN" }, { objectName: "ZCL_DEMO", method: "RUN" }],
            },
          },
        ],
      }),
    );
    expect(reversedOrderDetails).toEqual([
      {
        objectName: "ZCL_DEMO",
        method: "RUN",
        transport: "DEVK900888",
        label: "ZCL_DEMO · RUN",
      },
    ]);
  });
});
