// oxlint-disable t3code/no-mock-soup-in-tests -- isolates post-publish ATC PR actions without booting host toast/router subsystems.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { SapPostAtcResult, SapPullRequest } from "@sap-ade/ui/rpc-types";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = {
  toastAdd: vi.fn(),
  readThreadShell: vi.fn(),
  readProjects: vi.fn(),
  dispatchSapLink: vi.fn(),
};

let selectSapPrByNumber: typeof import("@sap-ade/ui/store").selectSapPrByNumber;
let useSapStore: typeof import("@sap-ade/ui/store").useSapStore;
let fixSapPrWithAgent: typeof import("./sapPrActions").fixSapPrWithAgent;
let openSapPrAtcFinding: typeof import("./sapPrActions").openSapPrAtcFinding;
let rerunSapPrPostAtc: typeof import("./sapPrActions").rerunSapPrPostAtc;

beforeAll(async () => {
  vi.resetModules();
  vi.doMock("../components/ui/toast", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    toastManager: {
      add: mocks.toastAdd,
      close: vi.fn(),
    } as never,
  }));
  vi.doMock("../state/entities", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    readThreadShell: mocks.readThreadShell,
    readProjects: mocks.readProjects,
  }));
  vi.doMock("./sapRuntime", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    readRegisteredSapRouter: () => null,
    readSapActiveWorkspaceId: () => "ws-1",
  }));
  vi.doMock("./sapLinks", async (importOriginal) => ({
    ...((await importOriginal()) as Record<string, unknown>),
    dispatchSapLink: mocks.dispatchSapLink,
  }));

  ({ selectSapPrByNumber, useSapStore } = await import("@sap-ade/ui/store"));
  ({ fixSapPrWithAgent, openSapPrAtcFinding, rerunSapPrPostAtc } = await import("./sapPrActions"));
});

afterAll(() => {
  vi.doUnmock("../components/ui/toast");
  vi.doUnmock("../state/entities");
  vi.doUnmock("./sapRuntime");
  vi.doUnmock("./sapLinks");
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

function makePostAtc(overrides: Partial<SapPostAtcResult> = {}): SapPostAtcResult {
  return {
    status: "action_required",
    threshold: "p1",
    action: "block",
    summary: { p1: 2, p2: 1, p3: 0, total: 3 },
    violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
    violatingCount: 2,
    variant: "Z_TAKT_STRICT",
    scope: { kind: "transport", trkorr: "DEVK900184" },
    env: "DEV",
    findings: [
      {
        priority: "P1",
        checkTitle: "CI_LOOP_SELECT",
        checkId: "CI_LOOP_SELECT",
        message: "SELECT внутри LOOP",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        line: 118,
        column: 4,
        sapUri: "",
        suppressible: true,
      },
      {
        priority: "P1",
        checkTitle: "CI_SUBRC",
        message: "Нет проверки SY-SUBRC",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        line: 142,
        column: 2,
        sapUri: "",
        suppressible: true,
      },
      {
        priority: "P2",
        checkTitle: "CI_EXCEPTION",
        message: "Не перехвачено исключение",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        line: 84,
        column: 2,
        sapUri: "",
        suppressible: true,
      },
    ],
    ...overrides,
  };
}

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-1",
    number: 2,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Добавить проверку sy-subrc",
    state: "merged",
    resolvedTransport: "DEVK900184",
    commits: [],
    createdAt: "2026-12-16T08:00:00.000Z",
    updatedAt: "2026-12-16T08:10:00.000Z",
    postAtc: makePostAtc(),
    ...overrides,
  };
}

describe("post-publish ATC PR actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSapStore.setState({ sapPrByKey: {}, jobsById: {} });
    mocks.readThreadShell.mockReturnValue({
      id: threadId,
      projectId,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    mocks.readProjects.mockReturnValue([{ id: projectId, environmentId: envId }]);
  });

  it("builds the extended post-ATC fix prompt and reports the ATC success toast", async () => {
    const sendTurn = vi.fn().mockResolvedValue({ _tag: "Success" as const });
    const pr = makePr();
    const res = await fixSapPrWithAgent({
      postAtc: pr.postAtc,
      environmentId: envId,
      pr,
      threadRef,
      deps: {
        hasOperateScope: () => true,
        sendTurn,
      },
    });
    expect(res).toEqual({ ok: true });
    const text = sendTurn.mock.calls[0]![0].input.message.text as string;
    expect(text).toContain(
      "Исправь замечания ATC после публикации SAP PR #2 («Добавить проверку sy-subrc»)",
    );
    expect(text).toContain("P1");
    expect(text).toContain("ZCL_ORDER_SERVICE:118");
    expect(text).toContain("CI_LOOP_SELECT");
    expect(text).toContain("SELECT внутри LOOP");
    expect(text).toContain("Замечания ATC (2)");
    expect(text).toContain("ZCL_ORDER_SERVICE:142");
    expect(text).toContain("Z_TAKT_STRICT");
    expect(text).toContain("DEVK900184");
    expect(text).toContain("DEV");
    expect(text).toContain("sap_format");
    expect(text).toContain("sap_check");
    expect(text).toContain("тот же SAP PR");
    expect(text).toContain("post-ATC");
    expect(text).toContain("ABAP Unit");
    expect(text).toContain("ATC до публикации не вызывать");
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", title: "Замечания ATC переданы агенту" }),
    );
  });

  it("omits legacy atc/atc_gate checks from the publication fix prompt", async () => {
    const sendTurn = vi.fn().mockResolvedValue({ _tag: "Success" as const });
    const pr = makePr({
      state: "needs_attention",
      checks: [
        { kind: "atc_gate", name: "ATC Gate", status: "failure", summary: "legacy ATC finding" },
        { kind: "atc", name: "atc", status: "failure", summary: "old atc check" },
        { kind: "syntax", name: "Синтаксис", status: "failure", summary: "syntax broken" },
      ],
    });
    const res = await fixSapPrWithAgent({
      environmentId: envId,
      pr,
      threadRef,
      deps: { hasOperateScope: () => true, sendTurn },
    });
    expect(res).toEqual({ ok: true });
    const text = sendTurn.mock.calls[0]![0].input.message.text as string;
    expect(text).toContain("Упавшие проверки:");
    expect(text).toContain("syntax broken");
    expect(text).not.toContain("Упавшие проверки / ATC");
    expect(text).not.toContain("legacy ATC finding");
    expect(text).not.toContain("old atc check");
  });

  it("falls back to object definition when finding source cannot open a local file without a thread", async () => {
    const request = vi.fn().mockImplementation(async (method: string) => {
      if (method === "sap.openLocal") return { path: "src/zcl_order_service.clas.abap" };
      if (method === "sap.repository.openSource") return {};
      return {};
    });
    const client = {
      environmentId: envId,
      request,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
    } as unknown as SapApiClient;
    await openSapPrAtcFinding({
      environmentId: envId,
      workspaceId: "ws-1",
      finding: makePostAtc().findings[0]!,
      threadRef: null,
      deps: {
        readConnection: () => connection,
        createClient: () => client,
      },
    });
    expect(request).toHaveBeenCalledWith("sap.openLocal", expect.anything(), expect.anything());
    expect(mocks.dispatchSapLink).toHaveBeenCalledWith(
      {
        kind: "object",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
        view: "definition",
      },
      expect.anything(),
    );
  });

  it("reruns post-ATC with the same variant and hydrates the updated PR", async () => {
    const request = vi.fn().mockResolvedValue({
      pr: makePr({ postAtc: makePostAtc({ status: "passed", findings: [] }) }),
      pullRequest: makePr({ postAtc: makePostAtc({ status: "passed", findings: [] }) }),
    });
    const invalidateNative = vi.fn().mockResolvedValue(undefined);
    const client = {
      environmentId: envId,
      request,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(),
    } as unknown as SapApiClient;

    const result = await rerunSapPrPostAtc({
      environmentId: envId,
      pr: makePr(),
      threadRef,
      variant: "Z_TAKT_STRICT",
      deps: {
        readConnection: () => connection,
        createClient: () => client,
        invalidateNative,
      },
    });
    expect(request).toHaveBeenCalledWith(
      "sap.pr.postAtcRerun",
      {
        prId: "pr-1",
        prNumber: 2,
        workspaceId: "ws-1",
        variant: "Z_TAKT_STRICT",
      },
      {
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: "ws-1",
          threadId: "thread-1",
        },
      },
    );
    expect(
      selectSapPrByNumber(useSapStore.getState(), 2, { repository: "sap-pr/dev-main" })?.postAtc
        ?.status,
    ).toBe("passed");
    expect(result.pullRequest?.postAtc?.status).toBe("passed");
    expect(invalidateNative).toHaveBeenCalledTimes(1);
  });
});
