// oxlint-disable t3code/no-mock-soup-in-tests -- Isolates SAP PR action helpers, link interception, and Zero Human Proxying without booting host toast/router/connection subsystems.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { SapBackgroundJob, SapPullRequest } from "@sap-ade/ui/rpc-types";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = {
  toastAdd: vi.fn(),
  dispatchSapLink: vi.fn(),
  readThreadShell: vi.fn(),
  readProjects: vi.fn(),
  registeredRouterNavigate: vi.fn(),
};

let selectActiveJobForPr: typeof import("@sap-ade/ui/store").selectActiveJobForPr;
let selectSapPrByNumber: typeof import("@sap-ade/ui/store").selectSapPrByNumber;
let useSapStore: typeof import("@sap-ade/ui/store").useSapStore;
let useComposerDraftStore: typeof import("../composerDraftStore").useComposerDraftStore;
let useRightPanelStore: typeof import("../rightPanelStore").useRightPanelStore;
let acceptSapPrState: typeof import("./sapPrActions").acceptSapPrState;
let detachSapPrDependency: typeof import("./sapPrActions").detachSapPrDependency;
let fixSapPrWithAgent: typeof import("./sapPrActions").fixSapPrWithAgent;
let hydrateSapPrDetail: typeof import("./sapPrActions").hydrateSapPrDetail;
let hydrateWorkspaceSapPrs: typeof import("./sapPrActions").hydrateWorkspaceSapPrs;
let invalidateNativePullRequest: typeof import("./sapPrActions").invalidateNativePullRequest;
let mergeSapPr: typeof import("./sapPrActions").mergeSapPr;
let openSapPrTransport: typeof import("./sapPrActions").openSapPrTransport;
let recheckSapPr: typeof import("./sapPrActions").recheckSapPr;
let reconcileSapPr: typeof import("./sapPrActions").reconcileSapPr;
let resetSapPrActionsCachesForTests: typeof import("./sapPrActions").resetSapPrActionsCachesForTests;
let resumeSapPrMerge: typeof import("./sapPrActions").resumeSapPrMerge;
let syncSapPrBaseline: typeof import("./sapPrActions").syncSapPrBaseline;
let tryOpenSyntheticSapUrl: typeof import("./sapPrActions").tryOpenSyntheticSapUrl;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock("../components/ui/toast", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    toastManager: {
      add: mocks.toastAdd,
      close: vi.fn(),
    } as never,
  }));
  vi.doMock("./sapLinks", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    dispatchSapLink: mocks.dispatchSapLink,
  }));
  vi.doMock("../state/entities", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    readThreadShell: mocks.readThreadShell,
    readProjects: mocks.readProjects,
  }));
  vi.doMock("./sapRuntime", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    readRegisteredSapRouter: () => ({ navigate: mocks.registeredRouterNavigate }) as never,
    readSapActiveWorkspaceId: () => "ws-1",
  }));

  ({ selectActiveJobForPr, selectSapPrByNumber, useSapStore } = await import("@sap-ade/ui/store"));
  ({ useComposerDraftStore } = await import("../composerDraftStore"));
  ({ useRightPanelStore } = await import("../rightPanelStore"));
  ({
    acceptSapPrState,
    detachSapPrDependency,
    fixSapPrWithAgent,
    hydrateSapPrDetail,
    hydrateWorkspaceSapPrs,
    invalidateNativePullRequest,
    mergeSapPr,
    openSapPrTransport,
    recheckSapPr,
    reconcileSapPr,
    resetSapPrActionsCachesForTests,
    resumeSapPrMerge,
    syncSapPrBaseline,
    tryOpenSyntheticSapUrl,
  } = await import("./sapPrActions"));
});

afterAll(() => {
  vi.doUnmock("../components/ui/toast");
  vi.doUnmock("./sapLinks");
  vi.doUnmock("../state/entities");
  vi.doUnmock("./sapRuntime");
  vi.resetModules();
});

const envId = EnvironmentId.make("env-1");
const projectId = ProjectId.make("proj-1");
const threadId = ThreadId.make("thread-1");
const threadRef = scopeThreadRef(envId, threadId);

const connection: SapConnectionConfig = {
  environmentId: envId,
  httpBaseUrl: "http://127.0.0.1:4100",
};

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-1",
    number: 2,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Добавить проверку sy-subrc",
    state: "open",
    commits: [],
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:10:00.000Z",
    ...overrides,
  };
}

function makeJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-1",
    kind: "pr_merge",
    workspaceId: "ws-1",
    profileId: "dev-main",
    prId: "pr-1",
    prNumber: 2,
    commitOid: "8f3a1c2",
    state: "running",
    phase: "executing",
    label: "Запись в SAP (2/5)",
    completedSteps: 2,
    totalSteps: 5,
    pct: 40,
    startedAt: "2026-12-16T08:09:00.000Z",
    updatedAt: "2026-12-16T08:10:00.000Z",
    ...overrides,
  };
}

describe("sapPrActions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetSapPrActionsCachesForTests();
    useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
    useRightPanelStore.setState({ byThreadKey: {} });
    useComposerDraftStore.setState({ draftsByThreadKey: {} });
    mocks.readThreadShell.mockReturnValue({
      id: threadId,
      projectId,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    mocks.readProjects.mockReturnValue([{ id: projectId, environmentId: envId }]);
  });

  it("executes unmount-safe mergeSapPr and resumeSapPrMerge with human panel/sap caller and no AbortSignal", async () => {
    const prMerge = vi.fn().mockResolvedValue({
      jobId: "job-1",
      pr: makePr({ state: "merging" }),
      job: makeJob(),
    });
    const prResumeMerge = vi.fn().mockResolvedValue({
      jobId: "job-2",
      pr: makePr({ state: "merging" }),
      job: makeJob({ id: "job-2", phase: "resuming", completedSteps: 3 }),
    });
    const invalidateNative = vi.fn().mockResolvedValue(undefined);
    const client = {
      environmentId: envId,
      request: vi.fn(),
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
      prMerge,
      prResumeMerge,
    } as unknown as SapApiClient;

    await mergeSapPr({
      environmentId: envId,
      pr: makePr(),
      threadRef,
      deps: {
        readConnection: () => connection,
        createClient: () => client,
        invalidateNative,
      },
    });

    expect(prMerge).toHaveBeenCalledTimes(1);
    const [, mergeOpts] = prMerge.mock.calls[0]!;
    expect(mergeOpts).toEqual({
      caller: {
        surface: "panel",
        contributionId: "sap",
        workspaceId: "ws-1",
        threadId,
      },
    });
    expect("signal" in (mergeOpts as Record<string, unknown>)).toBe(false);
    expect(
      selectSapPrByNumber(useSapStore.getState(), 2, { repository: "sap-pr/dev-main" })?.state,
    ).toBe("merging");
    expect(selectActiveJobForPr(useSapStore.getState(), { prId: "pr-1" })?.id).toBe("job-1");
    expect(invalidateNative).toHaveBeenCalledTimes(1);

    await resumeSapPrMerge({
      environmentId: envId,
      pr: makePr({ state: "needs_attention" }),
      threadRef,
      deps: {
        readConnection: () => connection,
        createClient: () => client,
        invalidateNative,
      },
    });

    expect(prResumeMerge).toHaveBeenCalledTimes(1);
    const [, resumeOpts] = prResumeMerge.mock.calls[0]!;
    expect(resumeOpts).toEqual({
      caller: {
        surface: "panel",
        contributionId: "sap",
        workspaceId: "ws-1",
        threadId,
      },
    });
    expect("signal" in (resumeOpts as Record<string, unknown>)).toBe(false);
    expect(selectActiveJobForPr(useSapStore.getState(), { prId: "pr-1" })?.id).toBe("job-2");
  });

  it("supports acceptSapPrState, reconcileSapPr, recheckSapPr, and detachSapPrDependency", async () => {
    const request = vi.fn().mockImplementation(async (method: string) => {
      if (method === "sap.pr.acceptSapState") return { pr: makePr({ state: "merged" }) };
      if (method === "sap.pr.reconcile") return { pr: makePr({ state: "reconciling" }) };
      if (method === "sap.pr.recheck") return { pr: makePr({ state: "open" }) };
      if (method === "sap.pr.update") return { pr: makePr({ dependsOnNumber: undefined }) };
      return {};
    });
    const invalidateNative = vi.fn().mockResolvedValue(undefined);
    const client = {
      environmentId: envId,
      request,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
    } as unknown as SapApiClient;
    const deps = {
      readConnection: () => connection,
      createClient: () => client,
      invalidateNative,
    };

    await acceptSapPrState({ environmentId: envId, pr: makePr(), deps });
    await reconcileSapPr({ environmentId: envId, pr: makePr(), deps });
    await recheckSapPr({ environmentId: envId, pr: makePr(), deps });
    await detachSapPrDependency({ environmentId: envId, pr: makePr(), deps });

    expect(request.mock.calls.map((c) => c[0])).toEqual([
      "sap.pr.acceptSapState",
      "sap.pr.reconcile",
      "sap.pr.recheck",
      "sap.pr.update",
    ]);
    expect(request.mock.calls[3]![1]).toMatchObject({ dependsOn: null });
  });

  it("sends structured fixSapPrWithAgent directly to threadEnvironment.startTurn without writing composer drafts", async () => {
    const sendTurn = vi.fn().mockResolvedValue({ _tag: "Success" as const });
    const pr = makePr({
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-16T08:10:00.000Z",
        conflictReason: "Ошибка активации ABAP",
        recordedSteps: [{ id: "s1", label: "Запись ZCL_ORDER" }],
        remainingSteps: [{ id: "s2", label: "Активация ZCL_ORDER" }],
      },
      checks: [
        {
          id: "atc",
          name: "ATC Gate",
          status: "failure",
          summary: "2 ошибки приоритета 1",
        },
      ],
    });

    const res = await fixSapPrWithAgent({
      environmentId: envId,
      pr,
      threadRef,
      deps: {
        hasOperateScope: () => true,
        sendTurn,
      },
    });

    expect(res).toEqual({ ok: true });
    expect(sendTurn).toHaveBeenCalledTimes(1);
    const sentText = sendTurn.mock.calls[0]![0].input.message.text as string;
    expect(sentText).toContain("SAP PR #2");
    expect(sentText).toContain("Ошибка активации ABAP");
    expect(sentText).toContain("Активация ZCL_ORDER");
    expect(sentText).toContain("ATC Gate");
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");

    const numericPr = makePr({
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-23T06:10:00.000Z",
        conflictReason: "Ошибка активации ABAP",
        recordedSteps: 1,
        remainingSteps: 2,
        unknownSteps: 1,
      },
    });
    const numericRes = await fixSapPrWithAgent({
      environmentId: envId,
      pr: numericPr,
      threadRef,
      deps: {
        hasOperateScope: () => true,
        sendTurn,
      },
    });
    expect(numericRes).toEqual({ ok: true });
    const numericText = sendTurn.mock.calls[1]![0].input.message.text as string;
    expect(numericText).toContain("Невыполненные шаги: 2");
    expect(numericText).toContain("Шаги с неизвестным исходом: 1");
  });

  it("shows toast and skips startTurn when fixSapPrWithAgent has no linked thread or lacks scope", async () => {
    const sendTurn = vi.fn();
    const missing = await fixSapPrWithAgent({
      environmentId: envId,
      pr: makePr({ workspaceId: "ws-unlinked" }),
      threadRef: null,
      deps: { hasOperateScope: () => true, sendTurn },
    });
    expect(missing).toEqual({ ok: false, reason: "missing_thread" });
    expect(sendTurn).not.toHaveBeenCalled();
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "warning", title: "Связанный тред не найден" }),
    );

    const forbidden = await fixSapPrWithAgent({
      environmentId: envId,
      pr: makePr(),
      threadRef,
      deps: { hasOperateScope: () => false, sendTurn },
    });
    expect(forbidden).toEqual({ ok: false, reason: "forbidden" });
    expect(sendTurn).not.toHaveBeenCalled();
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "error", title: "Недостаточно прав" }),
    );
  });

  it("intercepts synthetic sap-pr.local and sap-transport.local URLs and leaves GitHub/GitLab URLs untouched", () => {
    const handledPr = tryOpenSyntheticSapUrl(
      "https://sap-pr.local/sap-pr/dev-main/pull/42",
      threadRef,
    );
    expect(handledPr).toBe(true);
    const panelState = Object.values(useRightPanelStore.getState().byThreadKey)[0];
    expect(panelState?.isOpen).toBe(true);
    expect(panelState?.surfaces[0]).toMatchObject({
      kind: "pull-request",
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
    });

    const handledNoThread = tryOpenSyntheticSapUrl(
      "https://sap-pr.local/sap-pr/dev-main/pull/7",
      null,
    );
    expect(handledNoThread).toBe(true);
    expect(mocks.registeredRouterNavigate).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "/pull-requests",
      }),
    );

    const handledTransport = tryOpenSyntheticSapUrl(
      "https://sap-transport.local/transports/DEVK904812",
      threadRef,
    );
    expect(handledTransport).toBe(true);
    expect(mocks.dispatchSapLink).toHaveBeenCalledWith(
      { kind: "transport", trkorr: "DEVK904812", tab: "transports" },
      expect.objectContaining({ environmentId: envId, threadRef }),
    );

    const handledRepo = tryOpenSyntheticSapUrl("https://sap-pr.local/sap-pr/dev-main", threadRef);
    expect(handledRepo).toBe(true);

    const handledBareTransport = tryOpenSyntheticSapUrl("https://sap-transport.local/", threadRef);
    expect(handledBareTransport).toBe(true);

    expect(tryOpenSyntheticSapUrl("https://github.com/org/repo/pull/1", threadRef)).toBe(false);
    expect(
      tryOpenSyntheticSapUrl(
        "https://gitlab.example.com/team/repo/-/merge_requests/142",
        threadRef,
      ),
    ).toBe(false);
  });

  it("opens CTS transport inside Takt via openSapPrTransport", () => {
    openSapPrTransport({
      environmentId: envId,
      trkorr: "devk904812",
      threadRef,
      cwd: "/workspace",
    });
    expect(mocks.dispatchSapLink).toHaveBeenCalledWith(
      { kind: "transport", trkorr: "DEVK904812", tab: "transports" },
      expect.objectContaining({ environmentId: envId, threadRef, cwd: "/workspace" }),
    );
  });

  it("deduplicates concurrent hydrateSapPrDetail, hydrateWorkspaceSapPrs, and rapid invalidateNativePullRequest calls", async () => {
    let resolveGet!: (value: { pr: SapPullRequest }) => void;
    let resolveList!: (value: { prs: SapPullRequest[] }) => void;
    const request = vi.fn().mockImplementation((method: string) => {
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
    });
    const client = {
      environmentId: envId,
      request,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
    } as unknown as SapApiClient;
    const deps = {
      readConnection: () => connection,
      createClient: () => client,
    };

    const p1 = hydrateSapPrDetail(envId, "sap-pr/dev-main", 2, { deps });
    const p2 = hydrateSapPrDetail(envId, "sap-pr/dev-main", 2, { deps });
    resolveGet({ pr: makePr() });
    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1?.number).toBe(2);
    expect(r2?.number).toBe(2);
    expect(request.mock.calls.filter((c) => c[0] === "sap.pr.get")).toHaveLength(1);

    const w1 = hydrateWorkspaceSapPrs(envId, "ws-1", { deps });
    const w2 = hydrateWorkspaceSapPrs(envId, "ws-1", { deps });
    resolveList({ prs: [makePr({ number: 5, id: "pr-5" })] });
    await Promise.all([w1, w2]);
    expect(request.mock.calls.filter((c) => c[0] === "sap.pr.list")).toHaveLength(1);
    expect(selectSapPrByNumber(useSapStore.getState(), 5)?.id).toBe("pr-5");

    const invalidateNative = vi.fn().mockResolvedValue(undefined);
    const ref = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 2,
    };
    await Promise.all([
      invalidateNativePullRequest(envId, ref, { deps: { invalidateNative } }),
      invalidateNativePullRequest(envId, ref, { deps: { invalidateNative } }),
    ]);
    await invalidateNativePullRequest(envId, ref, { deps: { invalidateNative } });
    expect(invalidateNative).toHaveBeenCalledTimes(1);
  });

  it("reads legacy pullRequest/pullRequests fallbacks in hydrateSapPrDetail and hydrateWorkspaceSapPrs", async () => {
    const request = vi.fn().mockImplementation((method: string) => {
      if (method === "sap.pr.get") {
        return Promise.resolve({ pullRequest: makePr({ id: "pr-fallback-2", number: 2 }) });
      }
      if (method === "sap.pr.list") {
        return Promise.resolve({ pullRequests: [makePr({ id: "pr-fallback-6", number: 6 })] });
      }
      return Promise.resolve({ jobs: [] });
    });
    const client = {
      environmentId: envId,
      request,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
    } as unknown as SapApiClient;
    const deps = {
      readConnection: () => connection,
      createClient: () => client,
    };

    const detail = await hydrateSapPrDetail(envId, "sap-pr/dev-main", 2, { force: true, deps });
    expect(detail?.id).toBe("pr-fallback-2");
    expect(selectSapPrByNumber(useSapStore.getState(), 2)?.id).toBe("pr-fallback-2");

    const list = await hydrateWorkspaceSapPrs(envId, "ws-1", { force: true, deps });
    expect(list).toHaveLength(1);
    expect(selectSapPrByNumber(useSapStore.getState(), 6)?.id).toBe("pr-fallback-6");
  });

  it("syncSapPrBaseline calls sap.pr.syncBaseline, updates PR store, and shows success toast", async () => {
    const request = vi.fn().mockResolvedValue({
      pr: makePr({
        checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "success" }],
      }),
    });
    const invalidateNative = vi.fn().mockResolvedValue(undefined);
    const client = {
      environmentId: envId,
      request,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
    } as unknown as SapApiClient;

    await syncSapPrBaseline({
      environmentId: envId,
      pr: makePr({
        checks: [{ id: "preflight_etag", kind: "preflight_etag", status: "failure" }],
      }),
      threadRef,
      workspaceRoot: "/workspace/repo",
      deps: {
        readConnection: () => connection,
        createClient: () => client,
        invalidateNative,
      },
    });

    expect(request).toHaveBeenCalledWith(
      "sap.pr.syncBaseline",
      {
        prId: "pr-1",
        profileId: "dev-main",
        workspaceRoot: "/workspace/repo",
      },
      {
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: "ws-1",
          threadId,
        },
      },
    );
    expect(invalidateNative).toHaveBeenCalledTimes(1);
    expect(
      selectSapPrByNumber(useSapStore.getState(), 2, { repository: "sap-pr/dev-main" })?.checks?.[0]
        ?.status,
    ).toBe("success");
    expect(mocks.toastAdd).toHaveBeenCalledWith({
      type: "success",
      title: "База синхронизирована с SAP",
      description: "Проверка ETag обновлена. Можно повторить слияние PR.",
    });
  });

  it("syncSapPrBaseline shows readable error toast without raw JSON or stacktrace", async () => {
    const makeDeps = (error: Error) => {
      const client = {
        environmentId: envId,
        request: vi.fn().mockRejectedValue(error),
        getHealth: vi.fn(),
        subscribeEvents: vi.fn(),
      } as unknown as SapApiClient;
      return {
        readConnection: () => connection,
        createClient: () => client,
        invalidateNative: vi.fn().mockResolvedValue(undefined),
      };
    };

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error('{"code":"INTERNAL","stack":"Error: boom\\n    at fn"}')),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "Проверьте подключение к SAP и повторите попытку.",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error('{"message":"Объект заблокирован в SE24"}')),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "Объект заблокирован в SE24",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error("Ошибка связи с SAP\n    at SapClient.sync (client.ts:12:5)")),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "Ошибка связи с SAP",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error('HTTP 500: {"code":"INTERNAL"}')),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "HTTP 500",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error('{"code":"INTERNAL"}\n    at SapClient.sync (client.ts:12:5)')),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "Проверьте подключение к SAP и повторите попытку.",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error('{"message":"    at fn (x.ts:1:1)"}')),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "Проверьте подключение к SAP и повторите попытку.",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error("[SAP] Объект заблокирован")),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "[SAP] Объект заблокирован",
    });

    await expect(
      syncSapPrBaseline({
        environmentId: envId,
        pr: makePr(),
        deps: makeDeps(new Error("Ошибка [423]: занят")),
      }),
    ).rejects.toThrow();
    expect(mocks.toastAdd).toHaveBeenLastCalledWith({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: "Ошибка [423]: занят",
    });
  });

  it("[D2-13] isolates hydration, invalidation, merge routing, and right-panel tabs across environments with identical PR numbers", async () => {
    const envAlpha = EnvironmentId.make("env-alpha");
    const envBeta = EnvironmentId.make("env-beta");
    const alphaRequest = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") {
        return { pr: makePr({ id: "pr-alpha-42", number: 42, workspaceId: "ws-shared" }) };
      }
      if (method === "sap.pr.list") {
        return { prs: [makePr({ id: "pr-alpha-42", number: 42, workspaceId: "ws-shared" })] };
      }
      if (method === "sap.jobs.list") return { jobs: [] };
      if (method === "sap.pr.merge") {
        return { pr: makePr({ id: "pr-alpha-42", number: 42, state: "merging" }) };
      }
      return {};
    });
    const betaRequest = vi.fn(async (method: string) => {
      if (method === "sap.pr.get") {
        return { pr: makePr({ id: "pr-beta-42", number: 42, workspaceId: "ws-shared" }) };
      }
      if (method === "sap.pr.list") {
        return { prs: [makePr({ id: "pr-beta-42", number: 42, workspaceId: "ws-shared" })] };
      }
      if (method === "sap.jobs.list") return { jobs: [] };
      if (method === "sap.pr.merge") {
        return { pr: makePr({ id: "pr-beta-42", number: 42, state: "merging" }) };
      }
      return {};
    });
    const alphaInvalidate = vi.fn(async () => {});
    const betaInvalidate = vi.fn(async () => {});

    const makeEnvDeps = (targetEnv: EnvironmentId) => ({
      readConnection: () => ({
        environmentId: targetEnv,
        httpBaseUrl: targetEnv === envAlpha ? "https://alpha.example" : "https://beta.example",
      }),
      createClient: () =>
        ({
          environmentId: targetEnv,
          getHealth: vi.fn(),
          subscribeEvents: vi.fn(() => () => {}),
          request: targetEnv === envAlpha ? alphaRequest : betaRequest,
        }) as unknown as SapApiClient,
      invalidateNative: targetEnv === envAlpha ? alphaInvalidate : betaInvalidate,
    });

    const alphaDeps = makeEnvDeps(envAlpha);
    const betaDeps = makeEnvDeps(envBeta);
    const [alphaDetail, betaDetail] = await Promise.all([
      hydrateSapPrDetail(envAlpha, "sap-pr/dev-main", 42, {
        workspaceId: "ws-shared",
        deps: alphaDeps,
      }),
      hydrateSapPrDetail(envBeta, "sap-pr/dev-main", 42, {
        workspaceId: "ws-shared",
        deps: betaDeps,
      }),
    ]);
    expect(alphaDetail?.id).toBe("pr-alpha-42");
    expect(betaDetail?.id).toBe("pr-beta-42");
    expect(
      selectSapPrByNumber(useSapStore.getState(), 42, {
        environmentId: envAlpha,
        repository: "sap-pr/dev-main",
      })?.id,
    ).toBe("pr-alpha-42");
    expect(
      selectSapPrByNumber(useSapStore.getState(), 42, {
        environmentId: envBeta,
        repository: "sap-pr/dev-main",
      })?.id,
    ).toBe("pr-beta-42");
    expect(alphaRequest).toHaveBeenCalledWith("sap.pr.get", expect.any(Object), expect.any(Object));
    expect(betaRequest).toHaveBeenCalledWith("sap.pr.get", expect.any(Object), expect.any(Object));

    await Promise.all([
      hydrateWorkspaceSapPrs(envAlpha, "ws-shared", { deps: alphaDeps }),
      hydrateWorkspaceSapPrs(envBeta, "ws-shared", { deps: betaDeps }),
    ]);
    expect(alphaRequest).toHaveBeenCalledWith(
      "sap.pr.list",
      expect.objectContaining({ workspaceId: "ws-shared" }),
      expect.any(Object),
    );
    expect(betaRequest).toHaveBeenCalledWith(
      "sap.pr.list",
      expect.objectContaining({ workspaceId: "ws-shared" }),
      expect.any(Object),
    );

    const sharedRef = {
      projectId,
      host: "sap-pr.local",
      repository: "sap-pr/dev-main",
      number: 42,
    };
    await Promise.all([
      invalidateNativePullRequest(envAlpha, sharedRef, { deps: alphaDeps }),
      invalidateNativePullRequest(envBeta, sharedRef, { deps: betaDeps }),
    ]);
    expect(alphaInvalidate).toHaveBeenCalledTimes(1);
    expect(betaInvalidate).toHaveBeenCalledTimes(1);

    alphaRequest.mockClear();
    betaRequest.mockClear();
    await mergeSapPr({
      environmentId: envBeta,
      pr: makePr({ id: "pr-beta-42", number: 42, workspaceId: "ws-shared" }),
      reference: sharedRef,
      deps: betaDeps,
    });
    expect(alphaRequest).not.toHaveBeenCalled();
    expect(betaRequest).toHaveBeenCalledWith(
      "sap.pr.merge",
      expect.objectContaining({ prId: "pr-beta-42", prNumber: 42, workspaceId: "ws-shared" }),
      expect.any(Object),
    );

    // Right-panel tab IDs remain distinct per environment for identical PR references.
    useRightPanelStore.setState({ byThreadKey: {} });
    useRightPanelStore
      .getState()
      .openPullRequest(threadRef, { ...sharedRef, environmentId: envAlpha, detailTab: "commits" });
    useRightPanelStore
      .getState()
      .openPullRequest(threadRef, { ...sharedRef, environmentId: envBeta, detailTab: "code" });
    const panelState = useRightPanelStore.getState().byThreadKey[`${envId}:${threadId}`];
    expect(panelState?.surfaces).toHaveLength(2);
    expect(panelState?.surfaces[0]?.id).not.toBe(panelState?.surfaces[1]?.id);
  });

  it("[D2-16] reports disconnect failure on mergeSapPr without silent retry and allows reconcile recovery", async () => {
    const request = vi.fn(async (method: string) => {
      if (method === "sap.pr.merge") {
        throw new Error("Соединение с сервером SAP ADE прервано.");
      }
      if (method === "sap.pr.reconcile") {
        return { pr: makePr({ id: "pr-2", number: 2, state: "needs_attention" }) };
      }
      return {};
    });
    const deps = {
      readConnection: () => connection,
      createClient: () =>
        ({
          environmentId: envId,
          getHealth: vi.fn(),
          subscribeEvents: vi.fn(() => () => {}),
          request,
        }) as unknown as SapApiClient,
      invalidateNative: vi.fn(async () => {}),
    };

    await expect(
      mergeSapPr({
        environmentId: envId,
        pr: makePr({ id: "pr-2", number: 2 }),
        deps,
      }),
    ).rejects.toThrow("Соединение с сервером SAP ADE прервано.");
    expect(request).toHaveBeenCalledTimes(1);
    expect(mocks.toastAdd).toHaveBeenLastCalledWith(
      expect.objectContaining({
        type: "error",
        title: "Не удалось запустить публикацию SAP PR",
      }),
    );

    const reconciled = await reconcileSapPr({
      environmentId: envId,
      pr: makePr({ id: "pr-2", number: 2 }),
      deps,
    });
    expect(reconciled.pr?.state).toBe("needs_attention");
  });
});
