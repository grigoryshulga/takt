// oxlint-disable t3code/no-mock-soup-in-tests -- SAP ADE browser DX suite stubs host router/store/connection hooks to isolate right-panel flows without booting a backend.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import {
  clearSapViewHydrationCache,
  createSapStore,
  useSapStore,
  type DiffSnapshotPayload,
  type SapConnectionConfig,
} from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { useComposerDraftStore } from "../composerDraftStore";
import { useRightPanelStore } from "../rightPanelStore";
import { SapRightPanelHost, SapViewPanelHost } from "../sapAdePanels";
import { SapMarkdownLinkChip, parseSapUri } from "./sapLinks";
import { resetSapAgentDeduplicator } from "./sapChatBridge";

const envId = EnvironmentId.make("env-dx");
const projectId = ProjectId.make("proj-dx");
const threadRef = scopeThreadRef(envId, ThreadId.make("thread-dx"));
const workspaceId = "ws-dx-1";
const reviewDigest = "b".repeat(64);

type RpcResponseBody =
  | { readonly ok: true; readonly data: unknown }
  | {
      readonly ok: false;
      readonly code: string;
      readonly error: string;
      readonly reviewState?: "stale" | "unknown";
      readonly status?: number;
    };

const testState = vi.hoisted(() => ({
  rpcHandler: null as
    | ((method: string, params: unknown) => Promise<RpcResponseBody> | RpcResponseBody)
    | null,
  navigateMock: vi.fn(),
  notifyMock: vi.fn(),
  threadShell: null as Record<string, unknown> | null,
  startTurnMock: vi.fn(async (_arg: unknown) => ({ _tag: "Success" as const, value: undefined })),
  connection: {
    environmentId: "env-dx",
    httpBaseUrl: "http://sap-dx.test",
  } satisfies SapConnectionConfig,
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => testState.navigateMock,
}));

vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useThreadShell: () => testState.threadShell as never,
}));

vi.mock(import("../state/use-orchestration-command"), async (original) => ({
  ...(await original()),
  useOrchestrationCommand: () => testState.startTurnMock as never,
}));

vi.mock(import("../sapAde"), async (original) => ({
  ...(await original()),
  useSapAdeConnection: () => testState.connection,
  readSapWorkspaceId: async () => workspaceId,
  recordSapActiveWorkspace: () => {},
  retainSapActiveWorkspace: () => () => {},
  notifySap: (notification: unknown) => testState.notifyMock(notification),
}));

const multiHunkPatch = [
  "diff --git a/zcl_order.clas.abap b/zcl_order.clas.abap",
  "--- a/zcl_order.clas.abap",
  "+++ b/zcl_order.clas.abap",
  "@@ -2,3 +2,3 @@",
  " DATA lv_a TYPE i.",
  "-lv_total = 1.",
  "+lv_total = 2.",
  " RETURN.",
  "@@ -40,3 +40,3 @@",
  " DATA lv_b TYPE i.",
  "-lv_total = 10.",
  "+lv_total = 20.",
  " ENDMETHOD.",
  "",
].join("\n");

function buildDiffPayload(overrides: Partial<DiffSnapshotPayload> = {}): DiffSnapshotPayload {
  const header = {
    version: 1 as const,
    files: [
      {
        added: 2,
        deleted: 2,
        object: { name: "ZCL_ORDER", type: "CLAS" },
        path: "zcl_order.clas.abap",
        status: "modified",
      },
    ],
    warnings: [],
    approval: {
      canApprove: true,
      environmentTone: "dev" as const,
      id: "plan-dx-1",
      kind: "operation" as const,
      systemLabel: "DEV/100",
      transport: "DEVK900123",
    },
    path: "src/zcl_order.clas.abap",
    reviewDigest,
    target: { name: "ZCL_ORDER", type: "CLAS" },
    title: "CLAS ZCL_ORDER",
    token: "tok-dx-1",
    workspaceId,
    ...(overrides.stale !== undefined ? { stale: overrides.stale } : {}),
  };
  return {
    ...header,
    rawText: `${JSON.stringify(header, null, 2)}\n\n${multiHunkPatch}`,
    state: overrides.stale ? "stale" : "confirmed",
    ...overrides,
  };
}

function defaultRpcData(method: string): RpcResponseBody {
  if (method === "sap.local.list") {
    return {
      ok: true,
      data: {
        files: [],
        offset: 0,
        pageSize: 50,
        total: 0,
        hasUncommitted: false,
        uncommittedCount: 0,
        enabled: true,
        attempts: {},
        classes: {},
        sourceAttempts: {},
        sources: {},
      },
    };
  }
  if (method === "sap.workspacePackages") {
    return {
      ok: true,
      data: {
        total: 0,
        incomplete: false,
        hierarchyIncomplete: false,
        pageSize: 50,
        groupOffset: 0,
        groupTotal: 0,
        groups: [],
        contents: null,
        version: 1,
        generation: 1,
        failures: [],
        stale: [],
        summaries: [],
      },
    };
  }
  if (method === "sap.local.objectChanges") {
    return { ok: true, data: { objects: {}, uncommittedCount: 0 } };
  }
  if (method === "sap.collisions") {
    return { ok: true, data: { collisions: [], scannedWorktrees: 1 } };
  }
  if (method === "sap.operations.list" || method === "sap.operations.recovery.list") {
    return { ok: true, data: [] };
  }
  return { ok: true, data: {} };
}

const liveSockets = new Set<SilentWebSocket>();

class SilentWebSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  constructor() {
    liveSockets.add(this);
  }
  close() {
    liveSockets.delete(this);
  }
}

function emitWsEvent(topic: string, payload: Record<string, unknown>) {
  const frame = JSON.stringify({ type: "event", topic, payload });
  for (const socket of liveSockets) {
    socket.onmessage?.(new MessageEvent("message", { data: frame }));
  }
}

describe("SAP ADE DX browser integration (Blocks 1-4)", () => {
  const createDxTestEnv = (
    handler: (method: string, params: unknown) => RpcResponseBody | Promise<RpcResponseBody>,
  ): Disposable => {
    const originalFetch = globalThis.fetch;
    const originalWebSocket = globalThis.WebSocket;
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    resetSapAgentDeduplicator();
    useSapStore.getState().setAutoNotifyChat(false);
    useSapStore.getState().disposeWorkspace(workspaceId);
    useRightPanelStore.setState({ byThreadKey: {} });
    testState.notifyMock.mockReset();
    testState.threadShell = null;
    testState.startTurnMock.mockReset();
    testState.startTurnMock.mockResolvedValue({ _tag: "Success", value: undefined });
    testState.rpcHandler = handler;
    globalThis.WebSocket = SilentWebSocket as unknown as typeof WebSocket;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("http://sap-dx.test/api/sap-ade/rpc/")) {
        const method = decodeURIComponent(
          url.slice("http://sap-dx.test/api/sap-ade/rpc/".length).split("?")[0] ?? "",
        );
        const rawBody = typeof init?.body === "string" ? JSON.parse(init.body) : {};
        const result = testState.rpcHandler
          ? await testState.rpcHandler(method, rawBody.params ?? {})
          : { ok: true as const, data: {} };
        const status = result.ok ? 200 : (result.status ?? 500);
        return new Response(JSON.stringify(result), {
          status,
          headers: { "content-type": "application/json" },
        });
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    return {
      [Symbol.dispose]() {
        globalThis.fetch = originalFetch;
        globalThis.WebSocket = originalWebSocket;
        liveSockets.clear();
        testState.rpcHandler = null;
        useSapStore.getState().disposeWorkspace(workspaceId);
        useSapStore.getState().setAutoNotifyChat(false);
        useRightPanelStore.setState({ byThreadKey: {} });
        clearSapViewHydrationCache();
      },
    };
  };

  function SapRightPanelWithViewTabs(props: {
    readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
  }) {
    const threadState = useRightPanelStore(
      (state) => state.byThreadKey[`${envId}:${threadRef.threadId}`],
    );
    const activeSurfaceId = threadState?.activeSurfaceId ?? "sap";
    const sapViewSurfaces = (threadState?.surfaces ?? []).filter(
      (surface): surface is Extract<typeof surface, { kind: "sap-view" }> =>
        surface.kind === "sap-view",
    );
    return (
      <div className="flex h-[720px] w-[640px] flex-col">
        <div className="min-h-0 flex-1" hidden={activeSurfaceId !== "sap"}>
          <SapRightPanelHost
            environmentId={envId}
            onOpenFile={props.onOpenFile}
            projectId={projectId}
            threadRef={threadRef}
            visible={activeSurfaceId === "sap"}
            workspaceRoot="/tmp/wt-dx"
          />
        </div>
        {sapViewSurfaces.map((surface) => (
          <div className="min-h-0 flex-1" hidden={activeSurfaceId !== surface.id} key={surface.id}>
            <SapViewPanelHost
              environmentId={envId}
              onOpenFile={props.onOpenFile}
              projectId={projectId}
              surfaceId={surface.id}
              threadRef={threadRef}
              visible={activeSurfaceId === surface.id}
              workspaceRoot="/tmp/wt-dx"
            />
          </div>
        ))}
      </div>
    );
  }

  it("supports Ctrl+F search navigation, j/k hunk stepping, and resets stale status after refresh in Diff SAP", async () => {
    const rpcCalls: string[] = [];
    using _env = createDxTestEnv((method) => {
      rpcCalls.push(method);
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      if (method === "sap.diff.refresh") {
        return { ok: true, data: { state: "confirmed", message: "Снимок обновлён." } };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(
      <div className="h-[720px] w-[640px]">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    useSapStore.getState().openDiff(workspaceId, buildDiffPayload({ stale: true }));

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Устарело");
      expect(screen.container.textContent).toContain("1/2");
    });

    // Block 4: j/k hunk navigation advances 1/2 -> 2/2 -> 1/2
    const diffRoot = screen.container.querySelector<HTMLElement>("[tabindex='0']");
    expect(diffRoot).not.toBeNull();
    diffRoot!.focus();
    await userEvent.keyboard("j");
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("2/2");
    });
    await userEvent.keyboard("k");
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("1/2");
    });

    // Block 4: Overflow menu opens search bar, finds 4 matches for lv_total, navigates 1/4 -> 2/4
    const overflowBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-diff-toolbar-overflow-trigger"]',
    );
    expect(overflowBtn).not.toBeNull();
    await userEvent.click(overflowBtn!);

    const findBtn = await vi.waitFor(() => {
      const el = Array.from(
        document.querySelectorAll<HTMLButtonElement>(
          '[data-slot="sap-diff-toolbar-overflow-menu"] button',
        ),
      ).find((button) => button.textContent?.includes("Найти в сравнении"));
      expect(el).toBeDefined();
      return el!;
    });
    await userEvent.click(findBtn);

    const findInput = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLInputElement>("#sap-diff-find");
      expect(el).not.toBeNull();
      return el!;
    });
    await userEvent.fill(findInput, "lv_total");
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-slot='sap-diff-find-count']")?.textContent).toBe(
        "1/4",
      );
    });

    const nextMatchBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Следующее совпадение"]',
    );
    expect(nextMatchBtn).not.toBeNull();
    await userEvent.click(nextMatchBtn!);
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-slot='sap-diff-find-count']")?.textContent).toBe(
        "2/4",
      );
    });

    // Block 4: Refresh resets stale badge and removes "Обновить снимок" button
    const refreshBtn = Array.from(screen.container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Обновить снимок"),
    );
    expect(refreshBtn).toBeDefined();
    await userEvent.click(refreshBtn!);
    await vi.waitFor(() => {
      expect(rpcCalls).toContain("sap.diff.refresh");
      expect(screen.container.textContent).not.toContain("Устарело");
    });
  });

  it("surfaces READBACK_MISMATCH in Diff SAP, reconciles inline, and sends summary to chat composer", async () => {
    using _env = createDxTestEnv((method) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      if (method === "sap.diff.approve") {
        return {
          ok: false,
          code: "READBACK_MISMATCH",
          error: "SAP сохранил исходник, но обратное чтение отличается.",
          reviewState: "unknown",
          status: 500,
        };
      }
      if (method === "sap.operations.list") {
        return {
          ok: true,
          data: [
            {
              id: "plan-dx-1",
              name: "sap_write_source",
              state: "unknown",
              preview: { target: { type: "CLAS", name: "ZCL_ORDER" }, transport: "DEVK900123" },
              summary: { target: { type: "CLAS", name: "ZCL_ORDER" }, transport: "DEVK900123" },
              error: {
                code: "READBACK_MISMATCH",
                message: "SAP сохранил исходник, но обратное чтение отличается.",
              },
            },
          ],
        };
      }
      if (method === "sap.operations.recovery.inspect") {
        return {
          ok: true,
          data: {
            token: "rec-tok-1",
            reads: [
              {
                name: "sap_get_transport",
                args: { transport: "DEVK900123" },
                result: {
                  header: { trkorr: "DEVK900123", status: "D", strkorr: "" },
                  objectCount: 1,
                  matchingObjects: [],
                },
              },
            ],
          },
        };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(
      <div className="h-[720px] w-[640px]">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    useSapStore.getState().openDiff(workspaceId, buildDiffPayload());

    const approveBtn = await vi.waitFor(() => {
      const btn = Array.from(screen.container.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.includes("Опубликовать в SAP") && !candidate.disabled,
      );
      expect(btn).toBeDefined();
      return btn!;
    });

    await userEvent.click(approveBtn);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("READBACK_MISMATCH");
      expect(screen.container.textContent).toContain("Сверить с SAP и CTS");
    });

    const reconcileBtn = Array.from(screen.container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.includes("Сверить с SAP и CTS") && btn.offsetParent !== null,
    );
    expect(reconcileBtn).toBeDefined();
    await userEvent.click(reconcileBtn!);

    const sendSummaryBtn = await vi.waitFor(() => {
      const btn = Array.from(document.body.querySelectorAll("button")).find((candidate) =>
        candidate.textContent?.includes("Отправить сводку агенту"),
      );
      expect(btn).toBeDefined();
      return btn!;
    });

    await userEvent.click(sendSummaryBtn);

    await vi.waitFor(() => {
      const prompt = useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
      expect(prompt).toContain("Сверка SAP/CTS");
      expect(prompt).toContain("READBACK_MISMATCH");
      expect(prompt).toContain("sap://object/CLAS/ZCL_ORDER");
    });
  });

  it("auto-closes Diff SAP after confirmed approval (after refreshing context), bridges auto-notify to chat, and runs smart AbapUnitPane", async () => {
    const openedFiles: Array<{ readonly path: string; readonly line: number | undefined }> = [];
    const callOrder: string[] = [];
    let pendingPlans: unknown[] = [
      {
        id: "plan-dx-1",
        name: "sap_write_source",
        state: "pending",
        preview: { target: { type: "CLAS", name: "ZCL_ORDER" }, transport: "DEVK900123" },
        summary: {
          title: "CLAS ZCL_ORDER",
          target: { type: "CLAS", name: "ZCL_ORDER" },
          transport: "DEVK900123",
        },
      },
      {
        id: "plan-dx-2",
        name: "sap_write_source",
        state: "pending",
        preview: { target: { type: "CLAS", name: "ZCL_SECOND" } },
      },
    ];
    using _env = createDxTestEnv((method) => {
      callOrder.push(method);
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
            pendingApprovals: pendingPlans.length,
            unresolvedPlans: pendingPlans,
          },
        };
      }
      if (method === "sap.operations.list") {
        return { ok: true, data: pendingPlans };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      if (method === "sap.diff.approve") {
        pendingPlans = pendingPlans.filter((item) => (item as { id: string }).id !== "plan-dx-1");
        return { ok: true, data: { state: "confirmed", message: "Подтверждено в SAP." } };
      }
      if (method === "sap.openLocal") {
        return { ok: true, data: { path: "src/zcl_order.clas.testclasses.abap" } };
      }
      return defaultRpcData(method);
    });

    useSapStore.getState().setAutoNotifyChat(true);

    await using screen = await render(
      <SapRightPanelWithViewTabs
        onOpenFile={(path) => {
          openedFiles.push({ path, line: undefined });
        }}
      />,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    useSapStore.getState().navigateWorktreeTab(workspaceId, "approvals");
    useSapStore.getState().openDiff(workspaceId, buildDiffPayload());

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Ожидающие");
    });

    const approveBtn = await vi.waitFor(() => {
      const btn = Array.from(screen.container.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.includes("Опубликовать в SAP") && !candidate.disabled,
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    const contextCallsBefore = callOrder.filter((m) => m === "sap.context").length;
    await userEvent.click(approveBtn);

    // Diff auto-closes after sap.context refresh and returns to the Ожидающие tab with plan-dx-1 gone
    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("worktree");
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.worktreeTab).toBe("pending");
      expect(callOrder.filter((m) => m === "sap.context").length).toBeGreaterThan(
        contextCallsBefore,
      );
    });
    await vi.waitFor(() => {
      expect(screen.container.textContent).not.toContain("CLAS ZCL_ORDER");
      expect(screen.container.textContent).toContain("ZCL_SECOND");
    });

    // Auto-notify bridged the confirmed status into the active thread composer
    await vi.waitFor(() => {
      const prompt = useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
      expect(prompt).toContain("Подтверждено в SAP");
      expect(prompt).toContain("sap://diff/plan-dx-1?kind=operation");
      expect(prompt).toContain("sap://transport/DEVK900123");
    });

    // Block 3: smart AbapUnitPane filtering, chat summary, and line jump
    useSapStore.getState().openInspector(workspaceId, {
      viewKind: "unit",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      unit: {
        passed: false,
        testsFound: true,
        failureCount: 1,
        tests: [
          {
            name: "LCL_TEST=>TEST_PASS",
            status: "PASSED",
          },
          {
            name: "LCL_TEST=>TEST_FAIL",
            status: "FAILED",
            message: "Broken at line 42",
            assertions: [
              { kind: "ASSERT_EQUALS", message: "Expected: 1, Actual: 2", lineNumber: 42 },
            ],
          },
        ],
      },
    });

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("LCL_TEST");
      expect(document.body.textContent).toContain("TEST_PASS");
      expect(document.body.textContent).toContain("TEST_FAIL");
      expect(document.body.textContent).toContain("Упавшие (1)");
      expect(document.body.textContent).toContain("Все тесты (A)");
    });

    const onlyFailedBtn = document.body.querySelector<HTMLButtonElement>(
      "[data-slot='sap-unit-only-failed']",
    );
    expect(onlyFailedBtn).not.toBeNull();
    await userEvent.click(onlyFailedBtn!);
    await vi.waitFor(() => {
      expect(document.body.textContent).not.toContain("TEST_PASS");
      expect(document.body.textContent).toContain("TEST_FAIL");
      expect(document.body.textContent).toContain("ZCL_ORDER · L42");
    });

    useComposerDraftStore.getState().clearComposerContent(threadRef);
    const sendFailedBtn = Array.from(document.body.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Отправить упавшие в чат"),
    );
    expect(sendFailedBtn).toBeDefined();
    await userEvent.click(sendFailedBtn!);
    await vi.waitFor(() => {
      const prompt = useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
      expect(prompt).toContain("sap://unit/CLAS/ZCL_ORDER");
      expect(prompt).toContain("LCL_TEST=>TEST_FAIL");
      expect(prompt).toContain("строка 42");
    });

    const jumpBtn = document.body.querySelector<HTMLButtonElement>(
      "[data-slot='sap-unit-open-source']",
    );
    expect(jumpBtn).not.toBeNull();
    await userEvent.click(jumpBtn!);
    await vi.waitFor(() => {
      expect(openedFiles).toContainEqual({
        path: "src/zcl_order.clas.testclasses.abap",
        line: undefined,
      });
    });
  });

  it("Issue #25: keeps Diff SAP open on partial_stopped and auto-closes on rejected", async () => {
    let decisionMode: "partial_stopped" | "dismissed" = "partial_stopped";
    using _env = createDxTestEnv((method) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      if (method === "sap.diff.approve") {
        return { ok: true, data: { state: decisionMode } };
      }
      if (method === "sap.diff.reject") {
        return { ok: true, data: { state: "dismissed" } };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(
      <div className="h-[720px] w-[640px]">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    // 1. partial_stopped keeps Diff open so the developer sees the failed step
    useSapStore.getState().navigateWorktreeTab(workspaceId, "approvals");
    useSapStore.getState().openDiff(workspaceId, buildDiffPayload());

    const approveBtn = await vi.waitFor(() => {
      const btn = Array.from(screen.container.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.includes("Опубликовать в SAP") && !candidate.disabled,
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(approveBtn);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain(
        "Проверьте оставшиеся объекты в «Публикации».",
      );
    });
    expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");

    // 2. Rejecting a fresh Diff auto-closes back to Публикация
    decisionMode = "dismissed";
    useSapStore.getState().openDiff(
      workspaceId,
      buildDiffPayload({
        token: "tok-dx-reject",
        contentDigest: "digest-reject",
      }),
    );

    const rejectBtn = await vi.waitFor(() => {
      const btn = Array.from(screen.container.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.trim() === "Отклонить" && !candidate.disabled,
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(rejectBtn);

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("worktree");
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.worktreeTab).toBe("pending");
    });
  });

  it("Issue #25: live Публикация badge before tab visit, auto-reload & optimistic dismiss, and Objects auto-refresh on sap.operations.changed", async () => {
    const rpcCalls: Array<{ readonly method: string; readonly params: Record<string, unknown> }> =
      [];
    let serverPlans: Array<Record<string, unknown>> = [];
    let hasLocalEdit = true;

    using _env = createDxTestEnv((method, params) => {
      const record = (params ?? {}) as Record<string, unknown>;
      rpcCalls.push({ method, params: record });
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.operations.list") {
        return { ok: true, data: serverPlans };
      }
      if (method === "sap.operations.dismiss") {
        serverPlans = serverPlans.filter((item) => item.id !== record.id);
        return { ok: true, data: { id: record.id, state: "dismissed" } };
      }
      if (method === "sap.workspacePackages") {
        return {
          ok: true,
          data: {
            total: 1,
            incomplete: false,
            hierarchyIncomplete: false,
            pageSize: 50,
            groupOffset: 0,
            groupTotal: 1,
            groups: [{ name: "ZORDER", total: 1 }],
            contents:
              record.packageName === "ZORDER"
                ? {
                    name: "ZORDER",
                    offset: 0,
                    total: 1,
                    objects: [{ type: "CLAS", name: "ZCL_ORDER", transports: ["DEVK900123"] }],
                  }
                : null,
            version: 1,
            generation: 1,
            failures: [],
            stale: [],
            summaries: [],
          },
        };
      }
      if (method === "sap.local.objectChanges") {
        return {
          ok: true,
          data: {
            objects: hasLocalEdit
              ? { "CLASS:ZCL_ORDER": { state: "uncommitted", kind: "modified" } }
              : {},
            uncommittedCount: hasLocalEdit ? 1 : 0,
          },
        };
      }
      if (method === "sap.local.list") {
        return {
          ok: true,
          data: {
            files: hasLocalEdit
              ? [
                  {
                    path: "src/zcl_order.clas.abap",
                    object: "CLASS:ZCL_ORDER",
                    baseTransport: "DEVK900123",
                    canPrepare: true,
                    status: "modified",
                    added: 3,
                    deleted: 1,
                  },
                ]
              : [],
            offset: 0,
            pageSize: 50,
            total: hasLocalEdit ? 1 : 0,
            hasUncommitted: hasLocalEdit,
            uncommittedCount: hasLocalEdit ? 1 : 0,
            enabled: true,
            attempts: {},
            classes: {},
            sourceAttempts: {},
            sources: {},
          },
        };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(
      <div className="h-[720px] w-[640px]">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Ожидающие");
      expect(screen.container.textContent).toContain("Подтверждённые");
      expect(screen.container.textContent).toContain("Сводка");
    });

    // 1. Live badge on Ожидающие tab driven by sap.status.changed while viewing another tab (Сводка)
    useSapStore.getState().navigateWorktreeTab(workspaceId, "summary");
    serverPlans = [
      { id: "plan-badge-1", name: "sap_write_source", state: "pending", preview: null },
      { id: "plan-badge-2", name: "sap_write_source", state: "pending", preview: null },
    ];
    emitWsEvent("sap.status.changed", { workspaceId, pendingApprovals: 2 });
    await vi.waitFor(() => {
      const pubTab = Array.from(screen.container.querySelectorAll('[role="tab"]')).find((el) =>
        el.textContent?.includes("Ожидающие"),
      );
      expect(pubTab?.textContent).toContain("2");
    });

    // 2. When server clears plans and user opens Ожидающие tab -> empty ("Нет ожидающих публикаций") and badge clears
    serverPlans = [];
    emitWsEvent("sap.operations.changed", { workspaceId });
    const pubTabBtn = Array.from(screen.container.querySelectorAll('[role="tab"]')).find((el) =>
      el.textContent?.includes("Ожидающие"),
    ) as HTMLButtonElement;
    await userEvent.click(pubTabBtn);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Нет ожидающих публикаций");
    });

    // 3. Direct sap.operations.changed subscription reloads list automatically without clicking Refresh
    serverPlans = [
      {
        id: "plan-live-25",
        name: "sap_write_source",
        state: "pending",
        preview: { target: { type: "CLAS", name: "ZCL_LIVE_25" }, transport: "DEVK900123" },
        summary: {
          title: "Live plan ZCL_LIVE_25",
          target: { type: "CLAS", name: "ZCL_LIVE_25" },
          transport: "DEVK900123",
        },
      },
    ];
    // Event for another workspace is ignored; event for current workspace triggers reload
    emitWsEvent("sap.operations.changed", { workspaceId: "ws-other" });
    emitWsEvent("sap.operations.changed", { workspaceId });

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Live plan ZCL_LIVE_25");
      const tab = Array.from(screen.container.querySelectorAll('[role="tab"]')).find((el) =>
        el.textContent?.includes("Ожидающие"),
      );
      expect(tab?.textContent).toContain("1");
    });

    // 4. Dismissing removes the active card immediately (only compact receipt remains) and clears badge
    const dismissBtn = Array.from(screen.container.querySelectorAll("button")).find(
      (btn) => btn.textContent?.trim() === "Отклонить",
    );
    expect(dismissBtn).toBeDefined();
    await userEvent.click(dismissBtn!);

    await vi.waitFor(() => {
      const remainingButtons = Array.from(screen.container.querySelectorAll("button")).map((btn) =>
        btn.textContent?.trim(),
      );
      expect(remainingButtons).not.toContain("Отклонить");
      expect(remainingButtons).not.toContain("Подтвердить");
      const receipt = screen.container.querySelector("[data-slot='sap-approval-receipt']");
      expect(receipt?.textContent).toContain("Live plan ZCL_LIVE_25 · Отклонено");
      const tab = Array.from(screen.container.querySelectorAll('[role="tab"]')).find((el) =>
        el.textContent?.includes("Ожидающие"),
      );
      expect(tab?.textContent?.trim()).toBe("Ожидающие");
    });

    // 5. sap.operations.changed refreshes useWorktreeData (objectChanges + local.list with force: true) and updates Сводка
    const summaryTabBtn = Array.from(screen.container.querySelectorAll('[role="tab"]')).find((el) =>
      el.textContent?.includes("Сводка"),
    ) as HTMLButtonElement;
    await userEvent.click(summaryTabBtn);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("CLAS ZCL_ORDER");
      expect(screen.container.textContent).toContain("Локально");
    });

    const forcedBefore = rpcCalls.filter(
      (call) => call.method === "sap.local.list" && call.params.force === true,
    ).length;
    const objChangesBefore = rpcCalls.filter(
      (call) => call.method === "sap.local.objectChanges",
    ).length;

    hasLocalEdit = false;
    emitWsEvent("sap.operations.changed", { workspaceId });

    await vi.waitFor(() => {
      expect(
        rpcCalls.filter((call) => call.method === "sap.local.list" && call.params.force === true)
          .length,
      ).toBeGreaterThan(forcedBefore);
      expect(
        rpcCalls.filter((call) => call.method === "sap.local.objectChanges").length,
      ).toBeGreaterThan(objChangesBefore);
      expect(screen.container.textContent).not.toContain("CLAS ZCL_ORDER");
    });
  });

  it("Package C: clickable health indicator, SE16 1-click WHERE & RO profile switcher, Where-Used line jump, and live Approvals sync", async () => {
    const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
    const openedFiles: Array<{ path: string; line?: number | undefined }> = [];
    let contextAgentRequests: unknown[] = [];

    using _env = createDxTestEnv((method, params) => {
      rpcCalls.push({ method, params: (params ?? {}) as Record<string, unknown> });
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspaceId,
            profile: { id: "prof-dev", label: "DEV 100", system: "DEV", client: "100" },
            transports: ["DEVK900123"],
            agentRequests: contextAgentRequests,
          },
        };
      }
      if (method === "sap.bridge.status") {
        return {
          ok: true,
          data: {
            group: "ZMCP_BRIDGE",
            installed: ["Z_MCP_CHECK_CLAS"],
            missing: [],
            capabilities: {
              classOverview: true,
              functionInactive: true,
            },
          },
        };
      }
      if (method === "sap.attachmentOptions") {
        return {
          ok: true,
          data: [
            {
              id: "prof-dev",
              label: "DEV 100",
              system: "DEV",
              client: "100",
              verification: "verified",
            },
            {
              id: "prof-test",
              label: "TEST 800",
              system: "TEST",
              client: "800",
              verification: "verified",
            },
          ],
        };
      }
      if (method === "sap.table.data") {
        const p = (params ?? {}) as { where?: string; profileId?: string };
        return {
          ok: true,
          data: {
            definition: {
              fields: [
                {
                  fieldname: "VBELN",
                  datatype: "CHAR",
                  leng: "10",
                  keyflag: "X",
                  description: "Документ",
                },
                {
                  fieldname: "AUART",
                  datatype: "CHAR",
                  leng: "4",
                  keyflag: "",
                  description: "Вид",
                },
              ],
            },
            data: {
              fields: ["VBELN", "AUART"],
              rows: [{ VBELN: p.profileId === "prof-test" ? "8000001" : "1000001", AUART: "OR" }],
            },
          },
        };
      }
      if (method === "sap.openLocal") {
        return { ok: true, data: { path: "src/zcl_caller.clas.abap" } };
      }
      if (method === "sap.operations.list" || method === "sap.operations.recovery.list") {
        return { ok: true, data: [] };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(
      <SapRightPanelWithViewTabs
        onOpenFile={(path, line) => {
          openedFiles.push({ path, line });
        }}
      />,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    // Block 6: Clickable SAP/Bridge health indicator opens Bridge diagnostics
    const healthBtn = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLButtonElement>(
        "[data-slot='sap-health-indicator']",
      );
      expect(el).not.toBeNull();
      expect(el?.getAttribute("data-health")).toBe("degraded");
      return el!;
    });
    await userEvent.click(healthBtn);
    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("operations");
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.operationsInitialTab).toBe(
        "bridge",
      );
    });

    // Block 4: Live Approvals sync when activeAgentRequests changes in store
    useSapStore.getState().navigateWorktreeTab(workspaceId, "approvals");
    await vi.waitFor(() => {
      expect(rpcCalls.some((c) => c.method === "sap.operations.list")).toBe(true);
    });
    const listCountBefore = rpcCalls.filter((c) => c.method === "sap.operations.list").length;
    contextAgentRequests = [
      {
        id: "req-live-1",
        kind: "review",
        state: "pending",
        title: "Live method review",
        target: { type: "CLAS", name: "ZCL_LIVE" },
      },
    ];
    useSapStore.getState().applyStatusPatch(workspaceId, { activeAgentRequests: 1 });
    await vi.waitFor(() => {
      expect(rpcCalls.filter((c) => c.method === "sap.operations.list").length).toBeGreaterThan(
        listCountBefore,
      );
      expect(screen.container.textContent).toContain("Live method review");
    });

    // Block 5: 1-click WHERE in TableRowDrawer
    useSapStore.getState().openTable(workspaceId, {
      viewKind: "table",
      tableName: "VBAK",
      kind: "table",
      maxRows: 100,
      definition: {
        fields: [
          {
            fieldname: "VBELN",
            datatype: "CHAR",
            leng: "10",
            keyflag: "X",
            description: "Документ",
          },
          { fieldname: "AUART", datatype: "CHAR", leng: "4", keyflag: "", description: "Вид" },
        ],
      },
      data: {
        fields: ["VBELN", "AUART"],
        rows: [{ VBELN: "1000001", AUART: "OR" }],
      },
    });

    const rowCell = await vi.waitFor(() => {
      const td = Array.from(document.body.querySelectorAll("td")).find((cell) =>
        cell.textContent?.includes("1000001"),
      );
      expect(td).toBeDefined();
      return td!;
    });
    await userEvent.click(rowCell);

    const filterBtn = await vi.waitFor(() => {
      const btn = document.body.querySelector<HTMLButtonElement>(
        "button[aria-label=\"Фильтр WHERE: VBELN = '1000001'\"]",
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(filterBtn);
    await vi.waitFor(() => {
      expect(
        rpcCalls.some(
          (c) => c.method === "sap.table.data" && c.params.where === "VBELN = '1000001'",
        ),
      ).toBe(true);
    });
    useRightPanelStore.getState().closeSurface(threadRef, "sap-view:table:VBAK");
    expect(
      useSapStore.getState().byWorkspaceId[workspaceId]?.openViews["table:VBAK"],
    ).toBeUndefined();

    // Block 5: Where-Used line jump calls openFile with exact line
    useSapStore.getState().openInspector(workspaceId, {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_TARGET",
      whereUsed: {
        hits: [
          {
            objectType: "CLAS",
            objectName: "ZCL_CALLER",
            snippets: [
              { snippet: "CALL METHOD zcl_target=>run( ).", lineNumber: 77, snippetStartLine: 76 },
            ],
          },
        ],
      },
    });
    const openEditorBtn = await vi.waitFor(() => {
      const btn = Array.from(document.body.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Открыть в редакторе"),
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(openEditorBtn);
    await vi.waitFor(() => {
      expect(openedFiles).toContainEqual({ path: "src/zcl_caller.clas.abap", line: 77 });
    });
    useRightPanelStore.getState().closeSurface(threadRef, "sap-view:whereUsed:CLAS:ZCL_TARGET");
    expect(
      useSapStore.getState().byWorkspaceId[workspaceId]?.openViews["whereUsed:CLAS:ZCL_TARGET"],
    ).toBeUndefined();
  });

  it("Issue #28: opens Class Overview transitions as peer sap-view tabs, hydrates persisted tabs on reload, and drops broken keys", async () => {
    const openedFiles: Array<{ path: string; line: number | undefined }> = [];
    const inspectorRequests: Array<Record<string, unknown>> = [];
    using _env = createDxTestEnv((method, params) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.view.openInspector") {
        const req = (params ?? {}) as Record<string, unknown>;
        inspectorRequests.push(req);
        const name = String(req.name ?? "ZCL_ORDER");
        const kind = String(req.kind ?? "class");
        const objectType = String(req.objectType ?? "CLAS");
        if (kind === "whereUsed") {
          return {
            ok: true,
            data: {
              viewId: `wu-${name}`,
              document: {
                kind: "whereUsed",
                objectType,
                objectName: name,
                whereUsed: {
                  hits: [{ objectType: "PROG", objectName: "ZREP_CALLER" }],
                },
              },
            },
          };
        }
        return {
          ok: true,
          data: {
            viewId: `cls-${name}`,
            document: {
              kind: "class",
              objectType,
              objectName: name,
              overview: {
                objectType,
                objectName: name,
                superClass: name === "ZCL_ORDER" ? "ZCL_ORDER_BASE" : undefined,
                subClasses: name === "ZCL_ORDER" ? ["ZCL_ORDER_EXT"] : [],
                interfaces: name === "ZCL_ORDER" ? ["ZIF_ORDER_API"] : [],
                methods: [
                  {
                    name: "SAVE",
                    exposure: "PUBLIC",
                    description: `Save ${name}`,
                    declaration: "METHODS save.",
                  },
                ],
              },
            },
          },
        };
      }
      if (method === "sap.repository.whereUsed") {
        return {
          ok: true,
          data: { hits: [{ objectType: "PROG", objectName: "ZREP_CALLER" }] },
        };
      }
      if (method === "sap.repository.source") {
        return { ok: true, data: { code: "METHOD save.\nENDMETHOD." } };
      }
      if (method === "sap.repository.versions") {
        return { ok: true, data: { versions: [] } };
      }
      if (
        method === "sap.openLocal" ||
        method === "sap.repository.openSource" ||
        method === "sap.view.openSource"
      ) {
        return { ok: true, data: { path: "src/zcl_order.clas.abap" } };
      }
      if (method === "sap.table.data") {
        return { ok: true, data: { data: { fields: [], rows: [] } } };
      }
      return defaultRpcData(method);
    });

    const { SapTabSurfaceIcon } = await import("../sapAde");
    // Seed a valid persisted sap-view tab AND a malformed sap-view tab to test reload hydration & cleanup
    const threadKey = `${envId}:${threadRef.threadId}`;
    useRightPanelStore.setState({
      byThreadKey: {
        [threadKey]: {
          isOpen: true,
          activeSurfaceId: "sap-view:class:CLAS:ZCL_ORDER",
          surfaces: [
            { id: "sap", kind: "sap" },
            { id: "sap-view:class:CLAS:ZCL_ORDER", kind: "sap-view", title: "ZCL_ORDER" },
            { id: "sap-view:broken", kind: "sap-view", title: "Broken" },
          ],
        },
      },
    });

    await using screen = await render(
      <div>
        <div data-testid="sap-tab-icons">
          <SapTabSurfaceIcon environmentId={envId} surface={{ id: "sap", kind: "sap" }} />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{ id: "sap-view:class:CLAS:ZCL_ORDER", kind: "sap-view", title: "ZCL_ORDER" }}
          />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{
              id: "sap-view:class:INTF:ZIF_ORDER_API",
              kind: "sap-view",
              title: "ZIF_ORDER_API",
            }}
          />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{ id: "sap-view:table:VBAK", kind: "sap-view", title: "SE16: VBAK" }}
          />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{
              id: "sap-view:whereUsed:CLAS:ZCL_ORDER",
              kind: "sap-view",
              title: "Где используется: ZCL_ORDER",
            }}
          />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{
              id: "sap-view:history:CLAS:ZCL_ORDER",
              kind: "sap-view",
              title: "История: ZCL_ORDER",
            }}
          />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{ id: "sap-view:fm:FUNC:Z_FM", kind: "sap-view", title: "FM: Z_FM" }}
          />
          <SapTabSurfaceIcon
            environmentId={envId}
            surface={{
              id: "sap-view:unit:CLAS:ZCL_ORDER",
              kind: "sap-view",
              title: "Unit: ZCL_ORDER",
            }}
          />
        </div>
        <SapRightPanelWithViewTabs
          onOpenFile={(path, line) => {
            openedFiles.push({ path, line });
          }}
        />
      </div>,
    );

    const iconSvgs = screen.container.querySelectorAll("[data-testid='sap-tab-icons'] svg");
    expect(iconSvgs.length).toBe(8);

    // Malformed sap-view:broken auto-closes while valid sap-view:class:CLAS:ZCL_ORDER hydrates via RPC
    await vi.waitFor(() => {
      const surfaces = useRightPanelStore.getState().byThreadKey[threadKey]?.surfaces ?? [];
      expect(surfaces.some((s) => s.id === "sap-view:broken")).toBe(false);
      expect(surfaces.some((s) => s.id === "sap-view:class:CLAS:ZCL_ORDER")).toBe(true);
      expect(screen.container.textContent).toContain("ZCL_ORDER_BASE");
      expect(screen.container.textContent).toContain("ZIF_ORDER_API");
      expect(screen.container.textContent).toContain("Наследники");
    });
    expect(screen.container.querySelector("[data-slot='sap-modal']")).toBeNull();

    // Transition 1: "В чат" inserts class chat reference
    const activeClassPane = () =>
      screen.container.querySelector<HTMLElement>("[data-sap-view-key='class:CLAS:ZCL_ORDER']")!;
    const toChatBtn = Array.from(activeClassPane().querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "В чат",
    );
    expect(toChatBtn).toBeDefined();
    await userEvent.click(toChatBtn!);
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toContain(
      "sap://object/CLAS/ZCL_ORDER",
    );

    // Transition 2: "Открыть код" opens .abap file
    const openCodeBtn = Array.from(activeClassPane().querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Открыть код"),
    );
    expect(openCodeBtn).toBeDefined();
    await userEvent.click(openCodeBtn!);
    await vi.waitFor(() => {
      expect(openedFiles).toContainEqual({ path: "src/zcl_order.clas.abap", line: undefined });
    });

    // Transition 3: Superclass chip opens peer class tab without closing ZCL_ORDER
    const superBtn = Array.from(activeClassPane().querySelectorAll("button")).find((b) =>
      b.textContent?.includes("ZCL_ORDER_BASE"),
    );
    expect(superBtn).toBeDefined();
    await userEvent.click(superBtn!);
    await vi.waitFor(() => {
      const panel = useRightPanelStore.getState().byThreadKey[threadKey];
      expect(panel?.activeSurfaceId).toBe("sap-view:class:CLAS:ZCL_ORDER_BASE");
      expect(panel?.surfaces.map((s) => s.id)).toContain("sap-view:class:CLAS:ZCL_ORDER");
      expect(screen.container.textContent).toContain("Save ZCL_ORDER_BASE");
    });

    // Switch back to ZCL_ORDER and trigger interface, subclass, Where-Used, and History transitions
    useRightPanelStore.getState().activateSurface(threadRef, "sap-view:class:CLAS:ZCL_ORDER");
    await vi.waitFor(() => {
      expect(activeClassPane().hidden).toBe(false);
    });

    const intfBtn = Array.from(activeClassPane().querySelectorAll("button")).find((b) =>
      b.textContent?.includes("ZIF_ORDER_API"),
    );
    await userEvent.click(intfBtn!);
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
        "sap-view:class:INTF:ZIF_ORDER_API",
      );
    });

    useRightPanelStore.getState().activateSurface(threadRef, "sap-view:class:CLAS:ZCL_ORDER");
    await vi.waitFor(() => {
      expect(activeClassPane().hidden).toBe(false);
    });

    const subclassesTab = Array.from(activeClassPane().querySelectorAll("[role='tab']")).find((t) =>
      t.textContent?.includes("Наследники"),
    );
    expect(subclassesTab).toBeDefined();
    await userEvent.click(subclassesTab!);
    const subBtn = await vi.waitFor(() => {
      const btn = Array.from(activeClassPane().querySelectorAll("button")).find((b) =>
        b.textContent?.includes("ZCL_ORDER_EXT"),
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(subBtn);
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
        "sap-view:class:CLAS:ZCL_ORDER_EXT",
      );
    });

    useRightPanelStore.getState().activateSurface(threadRef, "sap-view:class:CLAS:ZCL_ORDER");
    await vi.waitFor(() => {
      expect(activeClassPane().hidden).toBe(false);
    });

    const overflowTriggerForWhereUsed = activeClassPane().querySelector<HTMLButtonElement>(
      '[data-slot="object-overflow-menu-trigger"]',
    );
    await userEvent.click(overflowTriggerForWhereUsed!);
    const whereUsedBtn = Array.from(
      document.querySelectorAll('[data-slot="object-overflow-menu"] button'),
    ).find((b) => b.textContent?.includes("Где используется")) as HTMLElement | undefined;
    await userEvent.click(whereUsedBtn!);
    await vi.waitFor(() => {
      expect(useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId).toBe(
        "sap-view:whereUsed:CLAS:ZCL_ORDER",
      );
      expect(screen.container.textContent).toContain("ZREP_CALLER");
    });

    useRightPanelStore.getState().activateSurface(threadRef, "sap-view:class:CLAS:ZCL_ORDER");
    await vi.waitFor(() => {
      expect(activeClassPane().hidden).toBe(false);
    });

    const overflowTriggerForHistory = activeClassPane().querySelector<HTMLButtonElement>(
      '[data-slot="object-overflow-menu-trigger"]',
    );
    await userEvent.click(overflowTriggerForHistory!);
    const historyBtn = Array.from(
      document.querySelectorAll('[data-slot="object-overflow-menu"] button'),
    ).find((b) => b.textContent?.includes("История версий")) as HTMLElement | undefined;
    await userEvent.click(historyBtn!);
    await vi.waitFor(() => {
      const panel = useRightPanelStore.getState().byThreadKey[threadKey];
      expect(panel?.activeSurfaceId).toBe("sap-view:history:CLAS:ZCL_ORDER");
      expect(panel?.surfaces.map((s) => s.id)).toEqual(
        expect.arrayContaining([
          "sap",
          "sap-view:class:CLAS:ZCL_ORDER",
          "sap-view:class:CLAS:ZCL_ORDER_BASE",
          "sap-view:class:INTF:ZIF_ORDER_API",
          "sap-view:class:CLAS:ZCL_ORDER_EXT",
          "sap-view:whereUsed:CLAS:ZCL_ORDER",
          "sap-view:history:CLAS:ZCL_ORDER",
        ]),
      );
    });
  });

  it("Package C Block 3: SapMarkdownLinkChip shows pending spinner while dispatching", async () => {
    let resolveRpc!: (value: unknown) => void;
    const pendingPromise = new Promise((resolve) => {
      resolveRpc = resolve;
    });
    const mockClient = {
      environmentId: envId,
      getHealth: vi.fn(),
      subscribeEvents: vi.fn(() => () => {}),
      request: vi.fn(() => pendingPromise),
    } as never;

    const href = "sap://table/MARA";
    const parsed = parseSapUri(href)!;
    await using screen = await render(
      <SapMarkdownLinkChip
        context={{
          environmentId: envId,
          threadRef,
          cwd: "/tmp/wt-dx",
          readConnection: () => testState.connection,
          readActiveWorkspaceId: () => workspaceId,
          readWorkspaceId: async () => workspaceId,
          notify: () => {},
          createClient: () => mockClient,
        }}
        href={href}
        parsed={parsed}
      />,
    );

    const chip = screen.container.querySelector<HTMLButtonElement>(
      `button[data-sap-uri="${href}"]`,
    )!;
    expect(chip).not.toBeNull();
    expect(chip.getAttribute("data-pending")).toBeNull();

    await userEvent.click(chip);
    await vi.waitFor(() => {
      expect(chip.getAttribute("data-pending")).toBe("true");
      expect(chip.disabled).toBe(true);
    });

    resolveRpc({
      viewId: "v-mara",
      document: { tableName: "MARA", kind: "table" },
    });
    await vi.waitFor(() => {
      expect(chip.getAttribute("data-pending")).toBeNull();
      expect(chip.disabled).toBe(false);
    });
    expect(
      useRightPanelStore.getState().byThreadKey[`${envId}:${threadRef.threadId}`]?.isOpen,
    ).toBe(true);
  });

  it("Issue #29: renders Publications History inside Публикация, copies Markdown, filters feed, expands steps, navigates, and auto-reloads", async () => {
    let historyFetches = 0;
    const openedFiles: string[] = [];
    const writeTextMock = vi.fn(async () => {});
    const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: writeTextMock },
    });

    const longErrorText = `${"E".repeat(160)}\nDETAIL: Activation failed in ZCL_ORDER`;
    const buildHistory = (publishedCount: number) => ({
      workspaceId,
      worktreeName: "wt-dx",
      branch: "feat/publications",
      system: "DEV",
      client: "100",
      summary: {
        publishedCount,
        errorCount: 1,
        rejectedCount: 0,
        objectCount: 1,
        objects: [
          {
            objectType: "CLAS",
            objectName: "ZCL_ORDER",
            label: "CLAS ZCL_ORDER",
            lastOperation: "sap_write_class_blocks",
            actionLabel: "Обновление класса",
            sourceState: "INACTIVE",
            activationIssues: true,
            methods: ["CALC_PRICE"],
            transport: "DEVK900123",
            task: "DEVK900124",
            localPath: "src/zcl_order.clas.abap",
            updatedAt: "2026-12-10T09:00:00.000Z",
            publishCount: publishedCount,
          },
        ],
        transports: [{ transport: "DEVK900123", tasks: ["DEVK900124"], objectCount: 1 }],
        markdown: "## Итог публикаций SAP (DEV/100)\n- CLAS ZCL_ORDER (DEVK900123)",
      },
      entries: [
        {
          id: "entry-pub-1",
          kind: "batch",
          status: "published",
          timestamp: "2026-12-10T09:00:00.000Z",
          title: "Пакетная публикация ZCL_ORDER",
          description: "Обновлён метод CALC_PRICE",
          operation: "sap_propose_publish_batch",
          objectType: "CLAS",
          objectName: "ZCL_ORDER",
          method: "CALC_PRICE",
          blocks: ["IMPL"],
          transport: "DEVK900123",
          task: "DEVK900124",
          localPath: "src/zcl_order.clas.abap",
          diffPlanId: "plan-hist-diff-1",
          diffAvailable: true,
          diffStats: { added: 12, deleted: 3, fileCount: 1 },
          errorMessage: null,
          steps: [
            {
              index: 0,
              operation: "sap_write_class_blocks",
              title: "Запись блока IMPL",
              objectType: "CLAS",
              objectName: "ZCL_ORDER",
              method: "CALC_PRICE",
              blocks: ["IMPL"],
              status: "published",
              transport: "DEVK900123",
              task: "DEVK900124",
              localPath: "src/zcl_order.clas.abap",
              diffStats: { added: 12, deleted: 3 },
              errorMessage: null,
            },
            {
              index: 1,
              operation: "sap_activate",
              title: "Активация класса",
              objectType: "CLAS",
              objectName: "ZCL_ORDER",
              method: null,
              blocks: [],
              status: "published",
              transport: "DEVK900123",
              task: "DEVK900124",
              localPath: null,
              diffStats: null,
              errorMessage: null,
            },
          ],
        },
        {
          id: "entry-err-2",
          kind: "operation",
          status: "error",
          timestamp: "2026-12-10T08:30:00.000Z",
          title: "Проверка активации ZTAB_FAIL",
          description: "",
          operation: "sap_activate",
          objectType: "TABL",
          objectName: "ZTAB_FAIL",
          method: null,
          blocks: [],
          transport: "DEVK900123",
          task: null,
          localPath: null,
          diffPlanId: null,
          diffAvailable: false,
          diffStats: null,
          errorMessage: longErrorText,
          steps: [],
        },
      ],
    });

    using _env = createDxTestEnv((method, params) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "DEV", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
            pendingApprovals: 0,
            unresolvedPlans: [],
          },
        };
      }
      if (method === "sap.publications.history") {
        historyFetches += 1;
        return { ok: true, data: buildHistory(historyFetches >= 2 ? 3 : 2) };
      }
      if (method === "sap.operations.diff") {
        expect((params as { id?: string }).id).toBe("plan-hist-diff-1");
        return {
          ok: true,
          data: {
            viewId: "v-hist-diff",
            document: buildDiffPayload(),
          },
        };
      }
      if (method === "sap.view.classOverview") {
        return {
          ok: true,
          data: {
            objectType: "CLAS",
            objectName: "ZCL_ORDER",
            description: "Order helper",
            methods: [],
          },
        };
      }
      return defaultRpcData(method);
    });

    try {
      await using screen = await render(
        <SapRightPanelWithViewTabs
          onOpenFile={(path) => {
            openedFiles.push(path);
          }}
        />,
      );

      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
      });

      useSapStore.getState().navigateWorktreeTab(workspaceId, "pending");

      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Нет ожидающих публикаций");
      });

      // Switch to Сводка -> verify summary counts and Copy Markdown.
      useSapStore.getState().navigateWorktreeTab(workspaceId, "summary");
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Объектов: 1 · Публикаций: 2");
        expect(screen.container.textContent).toContain("DEVK900123 · DEVK900124");
      });

      // Removed task-close controls must not exist.
      expect(screen.container.querySelector('[aria-label="Закрыть SAP-задачу"]')).toBeNull();
      expect(screen.container.querySelector('[aria-label="Итоги SAP-задач"]')).toBeNull();

      // Copy summary Markdown to clipboard.
      const copyBtn = Array.from(screen.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Скопировать сводку"),
      );
      expect(copyBtn).toBeDefined();
      await userEvent.click(copyBtn!);
      await vi.waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledWith(
          "## Итог публикаций SAP (DEV/100)\n- CLAS ZCL_ORDER (DEVK900123)",
        );
        expect(screen.container.textContent).toContain("Скопировано");
      });

      // Switch to Подтверждённые -> verify compact cards without transport numbers, steps expansion, error expansion, error toggle, file & Diff.
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");
      await vi.waitFor(() => {
        expect(
          screen.container.querySelectorAll('[data-slot="sap-publication-entry"]').length,
        ).toBe(2);
      });
      const feedText =
        screen.container.querySelector('[data-slot="sap-publications-feed"]')?.textContent ?? "";
      expect(feedText).not.toContain("DEVK900123");

      // Expand batch steps and long error message.
      const stepsBtn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-publication-steps-trigger"]',
      );
      expect(stepsBtn).not.toBeNull();
      await userEvent.click(stepsBtn!);
      await vi.waitFor(() => {
        expect(
          screen.container.querySelector('[data-slot="sap-publication-steps"]'),
        ).not.toBeNull();
        expect(screen.container.textContent).toContain("CLAS ZCL_ORDER");
      });

      const moreErrorBtn = Array.from(screen.container.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Подробнее"),
      );
      expect(moreErrorBtn).toBeDefined();
      await userEvent.click(moreErrorBtn!);
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("DETAIL: Activation failed in ZCL_ORDER");
      });

      // Filter feed to "Ошибки (1)".
      const errorsToggle = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-publications-errors-toggle"]',
      );
      expect(errorsToggle).not.toBeNull();
      await userEvent.click(errorsToggle!);
      await vi.waitFor(() => {
        const entries = screen.container.querySelectorAll('[data-slot="sap-publication-entry"]');
        expect(entries.length).toBe(1);
        expect(entries[0]?.textContent).toContain("Проверка активации ZTAB_FAIL");
      });

      // Toggle back to all confirmed entries and test local file + Diff.
      await userEvent.click(errorsToggle!);
      await vi.waitFor(() => {
        expect(
          screen.container.querySelectorAll('[data-slot="sap-publication-entry"]').length,
        ).toBe(2);
      });

      const fileBtn = Array.from(screen.container.querySelectorAll("button")).find(
        (btn) => btn.textContent?.trim() === "Код",
      );
      await userEvent.click(fileBtn!);
      expect(openedFiles).toContain("src/zcl_order.clas.abap");

      // Auto-reload on sap.operations.changed WS event.
      emitWsEvent("sap.operations.changed", { workspaceId });
      await vi.waitFor(() => {
        expect(historyFetches).toBeGreaterThanOrEqual(2);
      });
      useSapStore.getState().navigateWorktreeTab(workspaceId, "summary");
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Объектов: 1 · Публикаций: 3");
      });

      // Open Diff from confirmed history entry.
      useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");
      const diffBtn = await vi.waitFor(() => {
        const feed = screen.container.querySelector('[data-slot="sap-publications-feed"]');
        expect(feed).not.toBeNull();
        const btn = Array.from(feed!.querySelectorAll("button")).find(
          (candidate) => candidate.innerText.trim() === "Diff",
        );
        expect(btn).toBeDefined();
        return btn!;
      });
      await userEvent.click(diffBtn);
      await vi.waitFor(() => {
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
      });
    } finally {
      if (originalClipboardDescriptor) {
        Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
      } else {
        delete (navigator as unknown as { clipboard?: unknown }).clipboard;
      }
    }
  });

  it("Issue #29: falls back gracefully from sap.operations.list without error alert when sidecar returns 404 for sap.publications.history", async () => {
    using _env = createDxTestEnv((method) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "DEV", client: "100" },
              transports: ["DEVK900909"],
            },
            attachable: null,
            canOperate: true,
            pendingApprovals: 0,
            unresolvedPlans: [],
          },
        };
      }
      if (method === "sap.publications.history") {
        return {
          ok: false,
          status: 404,
          code: "not_found",
          error: "Unknown SAP ADE RPC method: sap.publications.history",
        };
      }
      if (method === "sap.operations.list") {
        return {
          ok: true,
          data: [
            {
              id: "plan-fallback-1",
              name: "sap_write_source",
              state: "confirmed",
              createdAt: "2026-12-10T09:00:00.000Z",
              preview: {
                target: { type: "CLAS", name: "ZCL_V09_FALLBACK" },
                transport: "DEVK900909",
              },
              diffStats: { added: 5, deleted: 1 },
            },
          ],
        };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(<SapRightPanelWithViewTabs onOpenFile={() => {}} />);

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    useSapStore.getState().navigateWorktreeTab(workspaceId, "summary");

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("CLAS ZCL_V09_FALLBACK");
      expect(screen.container.textContent).toContain("DEVK900909");
    });

    // Must not render any danger/warning error alert for unsupported v0.9.0 RPC.
    expect(screen.container.querySelector('[data-slot="sap-alert"]')).toBeNull();
  });

  it("Issue #31: renders STMS DEV->TEST->PRD badge, expands import steps, caches 5 min, refreshes on demand, hides $TMP, and degrades gracefully on 404/unavailable", async () => {
    const stmsCalls: Array<{ readonly transport: string; readonly refresh?: boolean }> = [];
    let prdFailed = false;
    using _env = createDxTestEnv((method, params) => {
      const record = (params ?? {}) as Record<string, unknown>;
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "RD0", client: "100" },
              transports: ["RD0K931001"],
            },
            attachable: null,
            canOperate: true,
            pendingApprovals: 0,
            unresolvedPlans: [],
          },
        };
      }
      if (method === "sap.publications.history") {
        return {
          ok: true,
          data: {
            workspaceId,
            worktreeName: "wt-dx",
            branch: "feat/stms",
            system: "RD0",
            client: "100",
            summary: {
              publishedCount: 2,
              errorCount: 0,
              rejectedCount: 0,
              objectCount: 2,
              objects: [
                {
                  objectType: "CLAS",
                  objectName: "ZCL_ORDER",
                  label: "CLAS ZCL_ORDER",
                  lastOperation: "sap_write_source",
                  actionLabel: "Обновление",
                  sourceState: "ACTIVE",
                  activationIssues: false,
                  methods: [],
                  transport: "RD0K931001",
                  task: "RD0K931002",
                  localPath: "src/zcl_order.clas.abap",
                  updatedAt: "2026-12-10T10:00:00.000Z",
                  publishCount: 1,
                },
              ],
              transports: [
                { transport: "RD0K931001", tasks: ["RD0K931002"], objectCount: 1 },
                { transport: "RD0K931404", tasks: [], objectCount: 1 },
                { transport: "RD0K931500", tasks: [], objectCount: 1 },
                { transport: "$TMP", tasks: [], objectCount: 1 },
              ],
              markdown: "## Summary",
            },
            entries: [],
          },
        };
      }
      if (method === "sap.transport.importHistory") {
        const transport = String(record.transport ?? "");
        const refresh = record.refresh === true;
        stmsCalls.push({ transport, ...(refresh ? { refresh } : {}) });
        if (transport === "RD0K931404") {
          return {
            ok: false,
            status: 404,
            code: "not_found",
            error: "Unknown SAP ADE RPC method: sap.transport.importHistory",
          };
        }
        if (transport === "RD0K931500") {
          return {
            ok: true,
            data: {
              transport,
              available: false,
              cachedAt: "2026-12-10T10:00:00.000Z",
              error: "TMS не настроен",
              systems: [],
            },
          };
        }
        if (refresh) prdFailed = true;
        return {
          ok: true,
          data: {
            transport,
            available: true,
            cachedAt: "2026-12-10T10:05:00.000Z",
            systems: [
              {
                system: "DEV",
                role: "Разработка",
                status: "ok",
                maxRc: 0,
                lastImportedAt: "2026-12-10T09:00:00.000Z",
                steps: [
                  {
                    step: "E",
                    description: "Экспорт из DEV",
                    rc: 0,
                    timestamp: "2026-12-10T09:00:00.000Z",
                  },
                ],
              },
              {
                system: "TEST",
                role: "QAS",
                status: "warning",
                maxRc: 4,
                lastImportedAt: "2026-12-10T09:30:00.000Z",
                steps: [
                  {
                    step: "I",
                    description: "Основной импорт в TEST",
                    rc: 4,
                    timestamp: "2026-12-10T09:30:00.000Z",
                  },
                ],
              },
              {
                system: "PRD",
                role: "Прод",
                status: prdFailed ? "error" : "pending",
                maxRc: prdFailed ? 8 : null,
                lastImportedAt: prdFailed ? "2026-12-10T10:05:00.000Z" : null,
                steps: prdFailed
                  ? [
                      {
                        step: "I",
                        description: "Ошибка активации в PRD",
                        rc: 8,
                        timestamp: "2026-12-10T10:05:00.000Z",
                      },
                    ]
                  : [],
              },
            ],
          },
        };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(<SapRightPanelWithViewTabs onOpenFile={() => {}} />);

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    useSapStore.getState().navigateWorktreeTab(workspaceId, "summary");

    await vi.waitFor(() => {
      const badge = screen.container.querySelector<HTMLButtonElement>(
        '[data-transport="RD0K931001"] [data-slot="sap-stms-badge"]',
      );
      expect(badge).not.toBeNull();
      expect(badge?.getAttribute("data-stms-state")).toBe("available");
    });

    // $TMP has no STMS badge; 404 and available:false show calm neutral STMS - with no red alert
    expect(screen.container.querySelector('[data-transport="$TMP"]')).toBeNull();
    expect(
      screen.container
        .querySelector('[data-transport="RD0K931404"] [data-slot="sap-stms-badge"]')
        ?.textContent?.trim(),
    ).toBe("STMS -");
    expect(
      screen.container
        .querySelector('[data-transport="RD0K931500"] [data-slot="sap-stms-badge"]')
        ?.textContent?.trim(),
    ).toBe("STMS -");
    expect(screen.container.querySelector('[data-slot="sap-alert"]')).toBeNull();

    // Verify per-system tones (DEV=ok, TEST=warning, PRD=pending)
    expect(
      screen.container
        .querySelector('[data-transport="RD0K931001"] [data-stms-system="DEV"]')
        ?.getAttribute("data-stms-tone"),
    ).toBe("ok");
    expect(
      screen.container
        .querySelector('[data-transport="RD0K931001"] [data-stms-system="TEST"]')
        ?.getAttribute("data-stms-tone"),
    ).toBe("warning");
    expect(
      screen.container
        .querySelector('[data-transport="RD0K931001"] [data-stms-system="PRD"]')
        ?.getAttribute("data-stms-tone"),
    ).toBe("pending");

    // Expand STMS details card on click
    const stmsBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-transport="RD0K931001"] [data-slot="sap-stms-badge"]',
    )!;
    await userEvent.click(stmsBtn);
    await vi.waitFor(() => {
      const details = screen.container.querySelector('[data-slot="sap-stms-details"]');
      expect(details?.textContent).toContain("Основной импорт в TEST");
      expect(details?.textContent).toContain("RC=4");
      expect(details?.textContent).not.toContain("QAS");
    });

    // Switching away and back hits 5-minute client cache (no extra RPC for RD0K931001)
    const callsBeforeSwitch = stmsCalls.filter((c) => c.transport === "RD0K931001").length;
    useSapStore.getState().navigateWorktreeTab(workspaceId, "pending");
    useSapStore.getState().navigateWorktreeTab(workspaceId, "summary");
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-transport="RD0K931001"] [data-stms-system="DEV"]'),
      ).not.toBeNull();
    });
    expect(stmsCalls.filter((c) => c.transport === "RD0K931001").length).toBe(callsBeforeSwitch);

    // Manual refresh sends refresh: true and updates PRD to RC=8 error tone
    const refreshBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Обновить статус STMS для RD0K931001"]',
    )!;
    await userEvent.click(refreshBtn);
    await vi.waitFor(() => {
      expect(stmsCalls.some((c) => c.transport === "RD0K931001" && c.refresh === true)).toBe(true);
      expect(
        screen.container
          .querySelector('[data-transport="RD0K931001"] [data-stms-system="PRD"]')
          ?.getAttribute("data-stms-tone"),
      ).toBe("error");
    });
  });

  it("Issue #31: supports multi-file inline Diff SAP comments (add, edit, delete), insert to composer, and 1-click send to active thread", async () => {
    const twoFilePatch = [
      "diff --git a/zcl_order.clas.abap b/zcl_order.clas.abap",
      "--- a/zcl_order.clas.abap",
      "+++ b/zcl_order.clas.abap",
      "@@ -2,3 +2,3 @@",
      " DATA lv_a TYPE i.",
      "-lv_total = 1.",
      "+lv_total = 2.",
      " RETURN.",
      "diff --git a/zcl_helper.clas.abap b/zcl_helper.clas.abap",
      "--- a/zcl_helper.clas.abap",
      "+++ b/zcl_helper.clas.abap",
      "@@ -9,3 +9,3 @@",
      " DATA lv_b TYPE i.",
      "-lv_check = abap_true.",
      "+lv_check = abap_false.",
      " ENDMETHOD.",
      "",
    ].join("\n");

    using _env = createDxTestEnv((method) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      return defaultRpcData(method);
    });

    testState.threadShell = {
      environmentId: envId,
      id: threadRef.threadId,
      projectId,
      title: "SAP task",
      runtimeMode: "full-access",
      interactionMode: "default",
      modelSelection: { instanceId: "devReplay", model: "default" },
    };

    await using screen = await render(<SapRightPanelWithViewTabs onOpenFile={() => {}} />);

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    const header = {
      version: 1 as const,
      files: [
        {
          added: 1,
          deleted: 1,
          object: { name: "ZCL_ORDER", type: "CLAS" },
          block: "CALC_TOTAL",
          path: "zcl_order.clas.abap",
          status: "modified" as const,
        },
        {
          added: 1,
          deleted: 1,
          object: { name: "ZCL_HELPER", type: "CLAS" },
          block: "VALIDATE",
          path: "zcl_helper.clas.abap",
          status: "modified" as const,
        },
      ],
      warnings: [],
      approval: {
        canApprove: true,
        environmentTone: "dev" as const,
        id: "plan-comments-1",
        kind: "operation" as const,
        systemLabel: "DEV/100",
        transport: "DEVK900123",
      },
      path: "src/zcl_order.clas.abap",
      reviewDigest,
      target: { name: "ZCL_ORDER", type: "CLAS" },
      title: "CLAS ZCL_ORDER",
      token: "tok-comments-1",
      workspaceId,
    };
    useSapStore.getState().openDiff(workspaceId, {
      ...header,
      rawText: `${JSON.stringify(header, null, 2)}\n\n${twoFilePatch}`,
      state: "confirmed",
    });

    const clickLineInFile = async (
      fileIndex: number,
      lineNumber: number,
      lineType: "change-addition" | "change-deletion",
    ) => {
      const targetEl = await vi.waitFor(() => {
        const section = screen.container.querySelector(`#sap-diff-file-${fileIndex}`);
        const root = section?.querySelector("diffs-container")?.shadowRoot;
        expect(root).toBeTruthy();
        const row = root!.querySelector<HTMLElement>(
          `[data-line="${lineNumber}"][data-line-type="${lineType}"]`,
        );
        const gutterNum =
          root!.querySelector<HTMLElement>(
            `[data-column-number="${lineNumber}"][data-line-type="${lineType}"]`,
          ) ??
          row?.querySelector<HTMLElement>("[data-column-number]") ??
          row;
        expect(gutterNum).toBeTruthy();
        return gutterNum!;
      });
      await userEvent.click(targetEl);
    };

    // Add comment 1 on file 0 (zcl_order.clas.abap:3 new)
    await clickLineInFile(0, 3, "change-addition");
    const textarea1 = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLTextAreaElement>(
        '[data-slot="sap-diff-comment-form"] textarea',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    await userEvent.fill(textarea1, "Проверь сумму");
    const addBtn1 = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-diff-comment-form"] button'),
    ).find((btn) => btn.textContent?.trim() === "Добавить")!;
    await userEvent.click(addBtn1);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Комментариев: 1");
      expect(screen.container.textContent).toContain("Проверь сумму");
    });

    // Edit comment 1
    const editBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Редактировать комментарий"]',
    )!;
    await userEvent.click(editBtn);
    const editArea = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLTextAreaElement>(
        'textarea[aria-label="Редактировать текст комментария"]',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    await userEvent.fill(editArea, "Проверь переполнение суммы");
    const saveEditBtn = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-diff-comment-card"] button'),
    ).find((btn) => btn.textContent?.includes("Сохранить"))!;
    await userEvent.click(saveEditBtn);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Проверь переполнение суммы");
    });

    // Add comment 2 on file 1 (zcl_helper.clas.abap:10 old)
    await clickLineInFile(1, 10, "change-deletion");
    const textarea2 = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLTextAreaElement>(
        '[data-slot="sap-diff-comment-form"] textarea',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    await userEvent.fill(textarea2, "Оставь проверку abap_true");
    const addBtn2 = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-diff-comment-form"] button'),
    ).find((btn) => btn.textContent?.trim() === "Добавить")!;
    await userEvent.click(addBtn2);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Комментариев: 2");
    });

    // Add temporary comment 3 on file 1 line 10 new, then delete it -> count returns to 2
    await clickLineInFile(1, 10, "change-addition");
    const textarea3 = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLTextAreaElement>(
        '[data-slot="sap-diff-comment-form"] textarea',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    await userEvent.fill(textarea3, "Временный комментарий");
    const addBtn3 = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-diff-comment-form"] button'),
    ).find((btn) => btn.textContent?.trim() === "Добавить")!;
    await userEvent.click(addBtn3);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Комментариев: 3");
    });
    const deleteBtns = screen.container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label="Удалить комментарий"]',
    );
    await userEvent.click(deleteBtns[deleteBtns.length - 1]!);
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Комментариев: 2");
    });

    // Secondary action: Вставить в поле ввода
    const insertBtn = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-diff-comments-bar"] button'),
    ).find((btn) => btn.textContent?.includes("Вставить в поле ввода"))!;
    await userEvent.click(insertBtn);

    await vi.waitFor(() => {
      const prompt = useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
      expect(prompt).toContain("Замечания по Diff SAP");
      expect(prompt).toContain("CLAS ZCL_ORDER");
      expect(prompt).toContain("CALC_TOTAL");
      expect(prompt).toContain("zcl_order.clas.abap:3");
      expect(prompt).toContain("Проверь переполнение суммы");
      expect(prompt).toContain("CLAS ZCL_HELPER");
      expect(prompt).toContain("zcl_helper.clas.abap:10");
      expect(prompt).toContain("Оставь проверку abap_true");
      expect(screen.container.querySelector('[data-slot="sap-diff-comments-bar"]')).toBeNull();
    });

    // Primary 1-click action: На доработку агенту -> sends directly via startTurn
    await clickLineInFile(0, 3, "change-addition");
    const textarea4 = await vi.waitFor(() => {
      const el = screen.container.querySelector<HTMLTextAreaElement>(
        '[data-slot="sap-diff-comment-form"] textarea',
      );
      expect(el).not.toBeNull();
      return el!;
    });
    await userEvent.fill(textarea4, "Исправь расчёт немедленно");
    const addBtn4 = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-diff-comment-form"] button'),
    ).find((btn) => btn.textContent?.trim() === "Добавить")!;
    await userEvent.click(addBtn4);

    const sendToAgentBtn = await vi.waitFor(() => {
      const btn = Array.from(
        screen.container.querySelectorAll<HTMLButtonElement>(
          '[data-slot="sap-diff-comments-bar"] button',
        ),
      ).find((candidate) => candidate.textContent?.includes("На доработку агенту"));
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(sendToAgentBtn);

    await vi.waitFor(() => {
      expect(testState.startTurnMock).toHaveBeenCalledTimes(1);
      const arg = testState.startTurnMock.mock.calls[0]?.[0] as {
        readonly input: { readonly threadId: string; readonly message: { readonly text: string } };
      };
      expect(arg.input.threadId).toBe(threadRef.threadId);
      expect(arg.input.message.text).toContain("Исправь расчёт немедленно");
      expect(arg.input.message.text).toContain("zcl_order.clas.abap:3");
      expect(screen.container.querySelector('[data-slot="sap-diff-comments-bar"]')).toBeNull();
      expect(testState.notifyMock).not.toHaveBeenCalled();
    });
  });

  it("Issue #31: opens ST22 dumps from SAP header, ABAP Unit failures, and Publications History errors; jumps stack frame to exact line and sends dump to agent", async () => {
    const openedFiles: Array<{ readonly path: string; readonly line: number | undefined }> = [];
    const dumpListCalls: Array<Record<string, unknown>> = [];
    using _env = createDxTestEnv((method, params) => {
      const record = (params ?? {}) as Record<string, unknown>;
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "RD0", client: "100" },
              transports: ["RD0K900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.dumps.list") {
        dumpListCalls.push(record);
        return {
          ok: true,
          data: {
            available: true,
            system: "RD0",
            client: "100",
            defaultUser: "GSHULGA",
            date: "20261210",
            items: [
              {
                id: "dump-1",
                date: "20261210",
                time: "143025",
                user: "GSHULGA",
                runtimeError: "CX_SY_ZERODIVIDE",
                exception: "CX_SY_ZERODIVIDE",
                program: "ZCL_ORDER=====================CP",
                objectType: "CLAS",
                objectName: "ZCL_ORDER",
                title: "Division by zero in ZCL_ORDER",
                summary: "Деление на ноль при расчёте итога",
              },
            ],
          },
        };
      }
      if (method === "sap.dumps.read") {
        return {
          ok: true,
          data: {
            id: "dump-1",
            available: true,
            system: "RD0",
            client: "100",
            date: "20261210",
            time: "143025",
            user: "GSHULGA",
            runtimeError: "CX_SY_ZERODIVIDE",
            exception: "CX_SY_ZERODIVIDE",
            program: "ZCL_ORDER=====================CP",
            objectType: "CLAS",
            objectName: "ZCL_ORDER",
            whatHappened: "Произошло деление на ноль в методе CALC_TOTAL.",
            errorAnalysis: "Значение делителя LV_QTY равно 0.",
            sourceExtract: [
              { line: 41, text: "DATA lv_res TYPE p DECIMALS 2.", highlight: false },
              { line: 42, text: "lv_res = lv_sum / lv_qty.", highlight: true },
              { line: 43, text: "rv_total = lv_res.", highlight: false },
            ],
            stack: [
              {
                index: 1,
                eventType: "METHOD",
                eventName: "CALC_TOTAL",
                program: "ZCL_ORDER=====================CP",
                include: "ZCL_ORDER=====================CM001",
                objectType: "CLAS",
                objectName: "ZCL_ORDER",
                method: "CALC_TOTAL",
                line: 42,
                isCustom: true,
              },
              {
                index: 2,
                eventType: "EVENT",
                eventName: "START-OF-SELECTION",
                program: "SAPLSTANDARD",
                include: "LSTANDARD01",
                objectType: null,
                objectName: null,
                method: null,
                line: 100,
                isCustom: false,
              },
            ],
            variables: [
              { name: "LV_QTY", type: "I", value: "0", truncated: false },
              { name: "LV_PAYLOAD", value: "ABCDEF...", truncated: true },
            ],
            spillPath: ".sap-ade/context/st22-20261210-143025.md",
            agentMarkdown:
              "## ST22 CX_SY_ZERODIVIDE\nФайл: `.sap-ade/context/st22-20261210-143025.md`\nИсправь деление на ноль в ZCL_ORDER=>CALC_TOTAL:42.",
          },
        };
      }
      if (method === "sap.openLocal") {
        return { ok: true, data: { path: "src/zcl_order.clas.abap" } };
      }
      if (method === "sap.publications.history") {
        return {
          ok: true,
          data: {
            workspaceId,
            worktreeName: "wt-dx",
            branch: "feat/st22",
            system: "RD0",
            client: "100",
            summary: {
              publishedCount: 0,
              errorCount: 1,
              rejectedCount: 0,
              objectCount: 0,
              objects: [],
              transports: [],
              markdown: "",
            },
            entries: [
              {
                id: "err-1",
                kind: "operation",
                status: "error",
                timestamp: "2026-12-10T12:00:00.000Z",
                title: "Публикация ZCL_BROKEN",
                description: "Ошибка активации",
                operation: "sap_write_source",
                objectType: "CLAS",
                objectName: "ZCL_BROKEN",
                method: null,
                blocks: [],
                transport: "RD0K900123",
                task: null,
                localPath: null,
                diffPlanId: null,
                diffAvailable: false,
                diffStats: null,
                errorMessage: "Short dump occurred",
                steps: [],
              },
            ],
          },
        };
      }
      return defaultRpcData(method);
    });

    testState.threadShell = {
      environmentId: envId,
      id: threadRef.threadId,
      projectId,
      title: "SAP ST22 task",
      runtimeMode: "full-access",
      interactionMode: "default",
      modelSelection: { instanceId: "devReplay", model: "default" },
    };

    await using screen = await render(
      <SapRightPanelWithViewTabs
        onOpenFile={(path, line) => {
          openedFiles.push({ path, line });
        }}
      />,
    );

    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.workspace).not.toBeNull();
    });

    // 1. Entry point: SAP header button "Дампы"
    const headerDumpsBtn = await vi.waitFor(() => {
      const btn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-header-dumps-button"]',
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(headerDumpsBtn);

    const dumpRow = await vi.waitFor(() => {
      const row = screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-dump-row"]');
      expect(row).not.toBeNull();
      return row!;
    });
    expect(dumpRow.textContent).toContain("CX_SY_ZERODIVIDE");
    expect(dumpRow.textContent).toContain("ZCL_ORDER");

    // 1b. Issue #41: defaults to all users ("Все пользователи"), omits user param, and toggles "Все" / "Мои"
    expect(dumpListCalls[0]?.user).toBeUndefined();
    const userFilterInput = screen.container.querySelector<HTMLInputElement>(
      'input[aria-label="Фильтр по пользователю"]',
    )!;
    expect(userFilterInput.placeholder).toBe("Все пользователи");
    expect(userFilterInput.value).toBe("");
    const toggleButtons = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="sap-dumps-user-toggle"] button',
      ),
    );
    const allUsersBtn = toggleButtons.find(
      (btn) => btn.querySelector(":scope > span:first-child")?.textContent?.trim() === "Все",
    )!;
    const myUsersBtn = toggleButtons.find(
      (btn) => btn.querySelector(":scope > span:first-child")?.textContent?.trim() === "Мои",
    )!;
    expect(allUsersBtn.getAttribute("aria-pressed")).toBe("true");
    expect(myUsersBtn.getAttribute("aria-pressed")).toBe("false");
    expect(myUsersBtn.getAttribute("aria-label")).toContain("GSHULGA");

    await userEvent.click(myUsersBtn);
    await vi.waitFor(() => {
      expect(userFilterInput.value).toBe("GSHULGA");
      expect(myUsersBtn.getAttribute("aria-pressed")).toBe("true");
      expect(allUsersBtn.getAttribute("aria-pressed")).toBe("false");
      expect(dumpListCalls.at(-1)?.user).toBe("GSHULGA");
    });

    await userEvent.click(allUsersBtn);
    await vi.waitFor(() => {
      expect(userFilterInput.value).toBe("");
      expect(allUsersBtn.getAttribute("aria-pressed")).toBe("true");
      expect(myUsersBtn.getAttribute("aria-pressed")).toBe("false");
      expect(dumpListCalls.at(-1)?.user).toBeUndefined();
    });

    // Entering "*" normalizes to empty (omits user param) on submit.
    await userEvent.fill(userFilterInput, "*");
    const searchDumpsBtn = Array.from(
      screen.container.querySelectorAll<HTMLButtonElement>(
        '[data-slot="sap-dumps-list-pane"] form button[type="submit"]',
      ),
    )[0]!;
    await userEvent.click(searchDumpsBtn);
    await vi.waitFor(() => {
      expect(userFilterInput.value).toBe("");
      expect(dumpListCalls.at(-1)?.user).toBeUndefined();
    });

    // 2. Open detailed ST22 dump tab
    await userEvent.click(dumpRow);
    await vi.waitFor(() => {
      const pane = screen.container.querySelector('[data-slot="sap-dump-pane"]');
      expect(pane).not.toBeNull();
      expect(pane?.textContent).toContain("Произошло деление на ноль");
      expect(pane?.textContent).toContain("lv_res = lv_sum / lv_qty.");
      expect(pane?.textContent).toContain("LV_QTY");
      expect(pane?.textContent).toContain("усечено");
      expect(pane?.textContent).toContain(".sap-ade/context/st22-20261210-143025.md");
    });

    // 3. 1-click "Разобрать с агентом" from clean ST22 footer
    const sendDumpBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-dump-send-agent"]',
    );
    expect(sendDumpBtn).not.toBeNull();
    await userEvent.click(sendDumpBtn!);
    await vi.waitFor(() => {
      expect(testState.startTurnMock).toHaveBeenCalledTimes(1);
      const arg = testState.startTurnMock.mock.calls[0]?.[0] as {
        readonly input: { readonly message: { readonly text: string } };
      };
      expect(arg.input.message.text).toContain("ST22 CX_SY_ZERODIVIDE");
      expect(arg.input.message.text).toContain(".sap-ade/context/st22-20261210-143025.md");
    });

    // 4. Click custom stack frame -> jumps to exact line 42 in editor
    const customFrame = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-dump-stack-frame"][data-custom="true"]',
    )!;
    expect(customFrame).not.toBeNull();
    await userEvent.click(customFrame);
    await vi.waitFor(() => {
      expect(openedFiles).toContainEqual({ path: "src/zcl_order.clas.abap", line: 42 });
    });

    // 5. Entry point: ABAP Unit failure -> "Проверить ST22" pre-filters by program ZCL_ORDER
    useSapStore.getState().openInspector(workspaceId, {
      viewKind: "unit",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      unit: {
        passed: false,
        testsFound: true,
        failureCount: 1,
        tests: [{ name: "LCL_TEST=>TEST_DIV", status: "FAILED", message: "Runtime error" }],
      },
    });
    const unitSt22Btn = await vi.waitFor(() => {
      const btn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-unit-check-st22"]',
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(unitSt22Btn);
    await vi.waitFor(() => {
      expect(dumpListCalls.some((call) => call.program === "ZCL_ORDER")).toBe(true);
    });

    // 6. Entry point: Publications History error card -> "ST22" pre-filters by date & program ZCL_BROKEN
    useRightPanelStore.getState().open(threadRef, "sap");
    useSapStore.getState().navigateWorktreeTab(workspaceId, "confirmed");
    const pubSt22Btn = await vi.waitFor(() => {
      const btn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-publication-check-st22"]',
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(pubSt22Btn);
    await vi.waitFor(() => {
      expect(
        dumpListCalls.some((call) => call.program === "ZCL_BROKEN" && call.date === "20261210"),
      ).toBe(true);
    });
  });

  it("Issue #34: slow whereUsed hydration survives rerenders, visibility flips, and tab unmount/remount without aborting or duplicating RPC", async () => {
    let whereUsedRpcCount = 0;
    let resolveWhereUsed!: (body: RpcResponseBody) => void;
    const whereUsedDeferred = new Promise<RpcResponseBody>((resolve) => {
      resolveWhereUsed = resolve;
    });
    let closedWhereUsedRpcCount = 0;
    let resolveClosedWhereUsed!: (body: RpcResponseBody) => void;
    const closedWhereUsedDeferred = new Promise<RpcResponseBody>((resolve) => {
      resolveClosedWhereUsed = resolve;
    });

    using _env = createDxTestEnv((method, params) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "DEV", client: "100" },
              transports: [],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.view.openInspector") {
        const name = (params as { readonly name?: string }).name;
        if (name === "ZCL_CLOSED") {
          closedWhereUsedRpcCount += 1;
          return closedWhereUsedDeferred;
        }
        whereUsedRpcCount += 1;
        return whereUsedDeferred;
      }
      return { ok: true, data: {} };
    });

    // Seed shell-only whereUsed view in store (same as clicking "Где используется" in ClassOverview)
    useSapStore.getState().openInspector(workspaceId, {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_EXCEL",
    });

    const onOpenFile = vi.fn();
    await using screen = await render(
      <div className="flex h-[720px] w-[640px] flex-col">
        <SapViewPanelHost
          environmentId={envId}
          onOpenFile={onOpenFile}
          projectId={projectId}
          surfaceId="sap-view:whereUsed:CLAS:ZCL_EXCEL"
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    // 1. Visible subheader and spinner status message are rendered while RPC is in flight
    await vi.waitFor(
      () => {
        expect(whereUsedRpcCount).toBe(1);
        expect(screen.container.querySelector("[data-surface-subheader]")).not.toBeNull();
        expect(screen.container.textContent).toContain("Ищем использования ZCL_EXCEL в SAP…");
      },
      { timeout: 2000 },
    );

    // 2. Visibility flips true -> false -> true do not abort or duplicate the RPC
    await screen.rerender(
      <div className="flex h-[720px] w-[640px] flex-col">
        <SapViewPanelHost
          environmentId={envId}
          onOpenFile={onOpenFile}
          projectId={projectId}
          surfaceId="sap-view:whereUsed:CLAS:ZCL_EXCEL"
          threadRef={threadRef}
          visible={false}
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );
    await screen.rerender(
      <div className="flex h-[720px] w-[640px] flex-col">
        <SapViewPanelHost
          environmentId={envId}
          onOpenFile={onOpenFile}
          projectId={projectId}
          surfaceId="sap-view:whereUsed:CLAS:ZCL_EXCEL"
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );
    expect(whereUsedRpcCount).toBe(1);

    // 3. Unmounting the tab (switching to another right-panel tab) and remounting does not abort or duplicate the RPC
    await screen.rerender(<div className="flex h-[720px] w-[640px] flex-col" />);
    await screen.rerender(
      <div className="flex h-[720px] w-[640px] flex-col">
        <SapViewPanelHost
          environmentId={envId}
          onOpenFile={onOpenFile}
          projectId={projectId}
          surfaceId="sap-view:whereUsed:CLAS:ZCL_EXCEL"
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );
    expect(whereUsedRpcCount).toBe(1);

    // 4. Resolve while temporarily unmounted (switched tab), then remount -> hydrated hits are rendered immediately
    await screen.rerender(<div className="flex h-[720px] w-[640px] flex-col" />);
    resolveWhereUsed({
      ok: true,
      data: {
        viewId: "view-wu-excel",
        document: {
          viewKind: "whereUsed",
          objectType: "CLAS",
          objectName: "ZCL_EXCEL",
          whereUsed: {
            hits: [
              {
                objectType: "PROG",
                objectName: "ZREP_EXCEL_EXPORT",
                include: "ZREP_EXCEL_EXPORT",
                evidenceStatus: "verified",
                snippets: [
                  {
                    snippet: "DATA(lo_excel) = NEW zcl_excel( ).",
                    snippetStartLine: 40,
                    lineNumber: 41,
                  },
                ],
              },
            ],
          },
        },
      },
    });

    await vi.waitFor(
      () => {
        const view =
          useSapStore.getState().byWorkspaceId[workspaceId]?.openViews["whereUsed:CLAS:ZCL_EXCEL"];
        expect(view?.kind).toBe("inspector");
        if (view?.kind === "inspector") {
          expect(view.document.whereUsed?.hits.length).toBe(1);
        }
      },
      { timeout: 2000 },
    );

    await screen.rerender(
      <div className="flex h-[720px] w-[640px] flex-col">
        <SapViewPanelHost
          environmentId={envId}
          onOpenFile={onOpenFile}
          projectId={projectId}
          surfaceId="sap-view:whereUsed:CLAS:ZCL_EXCEL"
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(
      () => {
        expect(screen.container.textContent).toContain("ZREP_EXCEL_EXPORT");
        expect(screen.container.textContent).toContain("NEW zcl_excel");
      },
      { timeout: 2000 },
    );
    expect(whereUsedRpcCount).toBe(1);

    // 5. Closing a tab (closeSapView + unmount) while its deferred RPC is in flight does not resurrect it in openViews
    useSapStore.getState().openInspector(workspaceId, {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_CLOSED",
    });
    await screen.rerender(
      <div className="flex h-[720px] w-[640px] flex-col">
        <SapViewPanelHost
          environmentId={envId}
          onOpenFile={onOpenFile}
          projectId={projectId}
          surfaceId="sap-view:whereUsed:CLAS:ZCL_CLOSED"
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );
    await vi.waitFor(
      () => {
        expect(closedWhereUsedRpcCount).toBe(1);
      },
      { timeout: 2000 },
    );
    useSapStore.getState().closeSapView(workspaceId, "whereUsed:CLAS:ZCL_CLOSED");
    await screen.rerender(<div className="flex h-[720px] w-[640px] flex-col" />);
    resolveClosedWhereUsed({
      ok: true,
      data: {
        viewId: "view-wu-closed",
        document: {
          viewKind: "whereUsed",
          objectType: "CLAS",
          objectName: "ZCL_CLOSED",
          whereUsed: { hits: [] },
        },
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(
      useSapStore.getState().byWorkspaceId[workspaceId]?.openViews["whereUsed:CLAS:ZCL_CLOSED"],
    ).toBeUndefined();
  });

  it("Issue #34: ObjectHistoryPane defers ResizeObserver width updates to requestAnimationFrame without ResizeObserver loop errors", async () => {
    const windowErrors: string[] = [];
    const onError = (event: ErrorEvent) => {
      windowErrors.push(event.message);
    };
    window.addEventListener("error", onError);

    const OriginalResizeObserver = globalThis.ResizeObserver;
    const originalRaf = globalThis.requestAnimationFrame;
    const originalCancelRaf = globalThis.cancelAnimationFrame;

    const observedCallbacks: ResizeObserverCallback[] = [];
    const queuedRafs = new Map<number, FrameRequestCallback>();
    let nextRafId = 1;

    class CapturingResizeObserver implements ResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        observedCallbacks.push(cb);
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }

    globalThis.ResizeObserver = CapturingResizeObserver;
    globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      queuedRafs.set(id, cb);
      return id;
    }) as typeof requestAnimationFrame;
    globalThis.cancelAnimationFrame = ((id: number) => {
      queuedRafs.delete(id);
    }) as typeof cancelAnimationFrame;

    try {
      using _env = createDxTestEnv((method) => {
        if (method === "sap.context") {
          return {
            ok: true,
            data: {
              workspace: {
                workspaceId,
                profile: { id: "dev", label: "DEV", system: "DEV", client: "100" },
                transports: [],
              },
              attachable: null,
              canOperate: true,
            },
          };
        }
        if (method === "sap.history.list") {
          return {
            ok: true,
            data: {
              total: 1,
              moments: [
                {
                  at: "20260415143000",
                  trkorr: "DEVK900120",
                  text: "Update excel export",
                  author: "DEV1",
                  wholeObject: true,
                },
              ],
            },
          };
        }
        return { ok: true, data: {} };
      });

      useSapStore.getState().openSapView(workspaceId, {
        kind: "history",
        target: { type: "CLAS", name: "ZCL_EXCEL" },
      });

      await using screen = await render(
        <div className="flex h-[720px] w-[1000px] flex-col">
          <SapViewPanelHost
            environmentId={envId}
            onOpenFile={vi.fn()}
            projectId={projectId}
            surfaceId="sap-view:history:CLAS:ZCL_EXCEL"
            threadRef={threadRef}
            visible
            workspaceRoot="/tmp/wt-dx"
          />
        </div>,
      );

      await vi.waitFor(() => {
        expect(observedCallbacks.length).toBeGreaterThan(0);
        expect(screen.container.querySelector(".flex-row")).not.toBeNull();
      });

      const historyObserverCb = observedCallbacks[observedCallbacks.length - 1]!;
      const beforeRafCount = queuedRafs.size;

      // Deliver a narrow ResizeObserver notification: must NOT mutate layout synchronously
      historyObserverCb(
        [{ contentRect: { width: 520 } } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );

      expect(queuedRafs.size).toBeGreaterThan(beforeRafCount);
      expect(screen.container.querySelector(".flex-row")).not.toBeNull();

      // Flush scheduled rAF callbacks -> layout switches to narrow stacked mode cleanly
      const pending = Array.from(queuedRafs.values());
      queuedRafs.clear();
      for (const cb of pending) {
        cb(16);
      }

      await vi.waitFor(() => {
        expect(screen.container.querySelector(".flex-row")).toBeNull();
      });
      expect(windowErrors.filter((msg) => msg.includes("ResizeObserver"))).toEqual([]);
    } finally {
      globalThis.ResizeObserver = OriginalResizeObserver;
      globalThis.requestAnimationFrame = originalRaf;
      globalThis.cancelAnimationFrame = originalCancelRaf;
      window.removeEventListener("error", onError);
    }
  });

  it("Issue #38: renders 3-tab SAP panel with Поиск header button, compact cards without transport numbers, and Summary intermediate state chain with sap.publications.objectDiff & 404 fallback", async () => {
    const objectDiffCalls: Array<Record<string, unknown>> = [];
    const fallbackOpsDiffCalls: Array<Record<string, unknown>> = [];
    const fallbackLocalDiffCalls: Array<Record<string, unknown>> = [];
    let simulateOldSidecar404 = false;

    const fakeSnapshot = {
      version: 1,
      workspaceId,
      title: "CLAS ZCL_MOB_PICK_MATERIAL_SERVICE",
      canApprove: false,
      files: [
        {
          path: "src/zcl_mob_pick_material_service.clas.abap",
          patch:
            '--- a/src/zcl_mob_pick_material_service.clas.abap\n+++ b/src/zcl_mob_pick_material_service.clas.abap\n@@ -1,1 +1,2 @@\n CLASS zcl_mob_pick_material_service IMPLEMENTATION.\n+  " updated\n',
        },
      ],
      warnings: [],
      rawText: "diff",
    };

    using _env = createDxTestEnv((method, params) => {
      const record = (params ?? {}) as Record<string, unknown>;
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "RD0 100", system: "RD0", client: "100" },
              transports: ["RD0K9A4XPT"],
            },
            attachable: null,
            canOperate: true,
            pendingApprovals: 0,
            unresolvedPlans: [],
          },
        };
      }
      if (method === "sap.publications.history") {
        return {
          ok: true,
          data: {
            workspaceId,
            worktreeName: "wt-dx",
            branch: "feat/lt-1495",
            system: "RD0",
            client: "100",
            summary: {
              publishedCount: 2,
              errorCount: 1,
              rejectedCount: 0,
              objectCount: 1,
              objects: [
                {
                  objectType: "CLAS",
                  objectName: "ZCL_MOB_PICK_MATERIAL_SERVICE",
                  label: "CLAS ZCL_MOB_PICK_MATERIAL_SERVICE",
                  lastOperation: "sap_write_class_blocks",
                  actionLabel: "Обновление класса",
                  sourceState: "ACTIVE",
                  activationIssues: false,
                  methods: ["GET_MATERIALS"],
                  blocks: ["CINC", "CCAU"],
                  transport: "RD0K9A4XPT",
                  task: "RD0K9A4XPU",
                  localPath: "src/zcl_mob_pick_material_service.clas.abap",
                  updatedAt: "2026-12-10T10:00:00.000Z",
                  publishCount: 2,
                  hasLocalChanges: true,
                  diffStats: { added: 224, deleted: 204, fileCount: 2 },
                  cumulativeDiffAvailable: true,
                  states: [
                    {
                      id: "baseline",
                      kind: "baseline",
                      stepNumber: 0,
                      label: "Исходная версия",
                      diffAvailable: false,
                    },
                    {
                      id: "rev:1",
                      kind: "publication",
                      stepNumber: 1,
                      label: "Публикация #1",
                      operation: "sap_write_class_blocks",
                      entryId: "entry-pub-1",
                      timestamp: "2026-12-10T09:30:00.000Z",
                      blocks: ["CINC"],
                      diffAvailable: true,
                      diffStats: { added: 120, deleted: 90 },
                    },
                    {
                      id: "rev:2",
                      kind: "publication",
                      stepNumber: 2,
                      label: "Публикация #2",
                      operation: "sap_write_class_blocks",
                      entryId: "entry-pub-2",
                      timestamp: "2026-12-10T09:50:00.000Z",
                      blocks: ["CINC", "CCAU"],
                      diffAvailable: true,
                      diffStats: { added: 94, deleted: 110 },
                    },
                    {
                      id: "current",
                      kind: "current",
                      stepNumber: 3,
                      label: "Текущие правки",
                      isCurrent: true,
                      diffAvailable: true,
                      diffStats: { added: 10, deleted: 4 },
                    },
                  ],
                },
              ],
              transports: [{ transport: "RD0K9A4XPT", tasks: ["RD0K9A4XPU"], objectCount: 1 }],
              markdown: "## Сводка\n- CLAS ZCL_MOB_PICK_MATERIAL_SERVICE",
            },
            entries: [
              {
                id: "entry-pub-2",
                kind: "batch",
                status: "published",
                timestamp: "2026-12-10T09:50:00.000Z",
                title: "LT-1495: Опубликовать ZCL_MOB_PICK_MATERIAL_SERVICE и тесты",
                description: "Обновление реализации и unit-тестов подбора материалов",
                operation: "sap_propose_publish_batch",
                objectType: "CLAS",
                objectName: "ZCL_MOB_PICK_MATERIAL_SERVICE",
                method: null,
                blocks: ["CINC", "CCAU"],
                transport: "RD0K9A4XPT",
                task: "RD0K9A4XPU",
                localPath: "src/zcl_mob_pick_material_service.clas.abap",
                diffPlanId: "entry-pub-2",
                diffAvailable: true,
                diffStats: { added: 224, deleted: 204, fileCount: 2 },
                errorMessage: null,
                steps: [],
              },
              {
                id: "entry-err-1",
                kind: "batch",
                status: "error",
                timestamp: "2026-12-10T09:40:00.000Z",
                title: "LT-1495: Добавить image_url (1600x1600) в список товаров",
                description: "",
                operation: "sap_propose_publish_batch",
                objectType: "CLAS",
                objectName: "ZCL_MOB_PICK_MATERIAL_SERVICE",
                method: null,
                blocks: [],
                transport: "RD0K9A4XPT",
                task: "RD0K9A4XPU",
                localPath: null,
                diffPlanId: null,
                diffAvailable: false,
                diffStats: { added: 208, deleted: 187, fileCount: 4 },
                errorMessage: "The previous SAP submission could not be verified.",
                steps: [],
              },
            ],
          },
        };
      }
      if (method === "sap.publications.objectDiff") {
        objectDiffCalls.push(record);
        if (simulateOldSidecar404) {
          return {
            ok: false,
            status: 404,
            code: "not_found",
            error: "Unknown SAP ADE RPC method: sap.publications.objectDiff",
          };
        }
        return {
          ok: true,
          data: {
            path: "/tmp/obj-diff.json",
            token: "tok-obj-diff",
            reviewDigest: "digest-obj",
            canApprove: false,
          },
        };
      }
      if (method === "sap.operations.diff") {
        fallbackOpsDiffCalls.push(record);
        return {
          ok: true,
          data: {
            path: "/tmp/ops-diff.json",
            token: "tok-ops-diff",
            reviewDigest: "digest-ops",
            canApprove: false,
          },
        };
      }
      if (method === "sap.local.objectDiff") {
        fallbackLocalDiffCalls.push(record);
        return { ok: true, data: { path: "/tmp/local-diff.json" } };
      }
      if (method === "sap.diff.readSnapshot") {
        return { ok: true, data: fakeSnapshot };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(<SapRightPanelWithViewTabs onOpenFile={() => {}} />);

    await vi.waitFor(() => {
      const topTablist = screen.container.querySelector('[aria-label="Разделы SAP"]');
      expect(topTablist).not.toBeNull();
      const tabLabels = Array.from(topTablist!.querySelectorAll('[role="tab"]')).map((el) =>
        el.textContent?.replace(/\d+$/, "").trim(),
      );
      expect(tabLabels).toEqual(["Ожидающие", "Подтверждённые", "Сводка"]);
    });

    // Deleted tabs & second-floor WorktreeHeader must not exist.
    expect(screen.container.querySelector('[aria-label="Разделы SAP Worktree"]')).toBeNull();
    expect(screen.container.textContent).not.toContain("Запросы");

    // Compact Поиск button next to Дампы opens repository surface, and clicking a main tab returns to worktree.
    const repoBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-header-repository-button"]',
    );
    expect(repoBtn).not.toBeNull();
    await userEvent.click(repoBtn!);
    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("repository");
      expect(
        screen.container.querySelector('[data-slot="sap-repository-back-button"]'),
      ).not.toBeNull();
    });

    // Click Подтверждённые tab -> returns immediately to worktree/confirmed; no transport numbers on cards.
    const confirmedTab = Array.from(
      screen.container.querySelectorAll('[aria-label="Разделы SAP"] [role="tab"]'),
    ).find((el) => el.textContent?.includes("Подтверждённые")) as HTMLButtonElement;
    await userEvent.click(confirmedTab);
    await vi.waitFor(() => {
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("worktree");
      expect(screen.container.querySelectorAll('[data-slot="sap-publication-entry"]').length).toBe(
        2,
      );
    });
    const confirmedFeed = screen.container.querySelector('[data-slot="sap-publications-feed"]')!;
    expect(confirmedFeed.textContent).not.toContain("RD0K9A4XPT");
    expect(confirmedFeed.textContent).not.toContain("RD0K9A4XPU");

    // Switch to Сводка, expand state chain, and invoke sap.publications.objectDiff for step #2 and baseline->#2.
    const summaryTab = Array.from(
      screen.container.querySelectorAll('[aria-label="Разделы SAP"] [role="tab"]'),
    ).find((el) => el.textContent?.includes("Сводка")) as HTMLButtonElement;
    await userEvent.click(summaryTab);
    const chainToggle = await vi.waitFor(() => {
      const btn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-object-chain-toggle"]',
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(chainToggle);

    await vi.waitFor(() => {
      const chain = screen.container.querySelector('[data-slot="sap-object-state-chain"]');
      expect(chain).not.toBeNull();
      expect(chain!.textContent).toContain("Исходная версия");
      expect(chain!.textContent).toContain("Публикация #1");
      expect(chain!.textContent).toContain("Публикация #2");
      expect(chain!.textContent).toContain("Текущие правки");
    });

    // Click "Diff шага" on Публикация #2 -> calls sap.publications.objectDiff with toStateId="rev:2" & entryId="entry-pub-2".
    const rev2Node = screen.container.querySelector('[data-state-id="rev:2"]')!;
    const rev2StepBtn = rev2Node.querySelector<HTMLButtonElement>(
      '[data-slot="sap-state-step-diff"]',
    )!;
    await userEvent.click(rev2StepBtn);
    await vi.waitFor(() => {
      expect(objectDiffCalls.length).toBe(1);
      expect(objectDiffCalls[0]).toMatchObject({
        workspaceId,
        objectType: "CLAS",
        objectName: "ZCL_MOB_PICK_MATERIAL_SERVICE",
        toStateId: "rev:2",
        entryId: "entry-pub-2",
      });
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
    });

    // Return to Сводка and test "С начала" (fromStateId="baseline", toStateId="rev:2").
    useSapStore.getState().goBack(workspaceId);
    const rev2BaselineBtn = await vi.waitFor(() => {
      const btn = screen.container
        .querySelector('[data-state-id="rev:2"]')
        ?.querySelector<HTMLButtonElement>('[data-slot="sap-state-baseline-diff"]');
      expect(btn).not.toBeNull();
      expect(btn!.offsetParent).not.toBeNull();
      return btn!;
    });
    await userEvent.click(rev2BaselineBtn);
    await vi.waitFor(() => {
      expect(objectDiffCalls.length).toBe(2);
      expect(objectDiffCalls[1]).toMatchObject({
        fromStateId: "baseline",
        toStateId: "rev:2",
      });
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
    });

    // Simulate old v0.10.x sidecar returning 404 for sap.publications.objectDiff -> graceful fallback to sap.operations.diff & sap.local.objectDiff.
    simulateOldSidecar404 = true;
    useSapStore.getState().goBack(workspaceId);
    const rev1StepBtn = await vi.waitFor(() => {
      const btn = screen.container
        .querySelector('[data-state-id="rev:1"]')
        ?.querySelector<HTMLButtonElement>('[data-slot="sap-state-step-diff"]');
      expect(btn).not.toBeNull();
      expect(btn!.offsetParent).not.toBeNull();
      return btn!;
    });
    await userEvent.click(rev1StepBtn);
    await vi.waitFor(() => {
      expect(fallbackOpsDiffCalls.some((call) => call.id === "entry-pub-1")).toBe(true);
      expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
    });

    useSapStore.getState().goBack(workspaceId);
    const currentStepBtn = await vi.waitFor(() => {
      const btn = screen.container
        .querySelector('[data-state-id="current"]')
        ?.querySelector<HTMLButtonElement>('[data-slot="sap-state-step-diff"]');
      expect(btn).not.toBeNull();
      expect(btn!.offsetParent).not.toBeNull();
      return btn!;
    });
    await userEvent.click(currentStepBtn);
    await vi.waitFor(() => {
      expect(
        fallbackLocalDiffCalls.some((call) => call.object === "CLAS:ZCL_MOB_PICK_MATERIAL_SERVICE"),
      ).toBe(true);
    });
  });

  it("Issue #39: renders deferred-upstream indicator, defaults autoNotifyChat to true with persistence, and resumes batch from step K+1 after reconciliation", async () => {
    const consoleErrorSpy = vi.spyOn(console, "error");
    document.documentElement.classList.add("dark");

    const prepareRemainingCalls: Array<Record<string, unknown>> = [];
    let resumedCreated = false;

    const batchDiffPatch = [
      "diff --git a/src/ztask_document_item_s.tabl.xml b/src/ztask_document_item_s.tabl.xml",
      "--- a/src/ztask_document_item_s.tabl.xml",
      "+++ b/src/ztask_document_item_s.tabl.xml",
      "@@ -1,2 +1,3 @@",
      " <DD02V>",
      "+ <FIELDNAME>DOC_ID</FIELDNAME>",
      " </DD02V>",
      "diff --git a/src/zif_task_document.intf.abap b/src/zif_task_document.intf.abap",
      "--- a/src/zif_task_document.intf.abap",
      "+++ b/src/zif_task_document.intf.abap",
      "@@ -1,2 +1,3 @@",
      " INTERFACE zif_task_document PUBLIC.",
      "+  TYPES ty_item TYPE ztask_document_item_s.",
      " ENDINTERFACE.",
      "",
    ].join("\n");

    const buildBatchDiffRaw = (planId: string, token: string) => {
      const header = {
        version: 1 as const,
        files: [
          {
            added: 1,
            deleted: 0,
            object: { name: "ZTASK_DOCUMENT_ITEM_S", type: "STRUCTURE" },
            path: "src/ztask_document_item_s.tabl.xml",
            status: "modified",
            stepIndex: 1,
            syntaxMode: "backend_post_write",
          },
          {
            added: 1,
            deleted: 0,
            after: "После #1",
            dependsOn: ["STRUCTURE:ZTASK_DOCUMENT_ITEM_S"],
            object: { name: "ZIF_TASK_DOCUMENT", type: "INTF" },
            path: "src/zif_task_document.intf.abap",
            status: "modified",
            stepIndex: 2,
            syntaxMode: "deferred_upstream",
          },
        ],
        warnings: [],
        approval: {
          canApprove: true,
          environmentTone: "dev" as const,
          id: planId,
          kind: "operation" as const,
          systemLabel: "DEV/100",
          transport: "DEVK900123",
        },
        reviewDigest,
        target: { name: "ZIF_TASK_DOCUMENT", type: "INTF" },
        title: "Пакетная загрузка (2)",
        token,
        workspaceId,
      };
      return `${JSON.stringify(header, null, 2)}\n\n${batchDiffPatch}`;
    };

    const pendingBatchPlan = {
      id: "plan-deferred-39",
      kind: "batch",
      name: "sap_publish_batch",
      state: "pending",
      createdAt: "2026-12-10T10:00:00Z",
      preview: {},
      summary: { title: "DDIC + Интерфейс задачи", transport: "DEVK900123" },
      steps: [
        {
          index: 0,
          name: "sap_write_ddic",
          state: "pending",
          target: { type: "STRUCTURE", name: "ZTASK_DOCUMENT_ITEM_S" },
          transport: "DEVK900123",
          syntaxMode: "backend_post_write",
        },
        {
          index: 1,
          name: "sap_write_source",
          state: "pending",
          target: { type: "INTF", name: "ZIF_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "deferred_upstream",
          dependsOn: ["STRUCTURE:ZTASK_DOCUMENT_ITEM_S"],
        },
      ],
    };

    const unknownBatchPlan = {
      id: "plan-unknown-39",
      kind: "batch",
      name: "sap_publish_batch",
      state: "unknown",
      createdAt: "2026-12-10T09:50:00Z",
      preview: {},
      summary: { title: "Батч на сверке", transport: "DEVK900123" },
      uncertainStepIndex: 1,
      steps: [
        {
          index: 0,
          name: "sap_write_ddic",
          state: "confirmed",
          target: { type: "STRUCTURE", name: "ZTASK_DOCUMENT_ITEM_S" },
          transport: "DEVK900123",
          syntaxMode: "backend_post_write",
        },
        {
          index: 1,
          name: "sap_write_source",
          state: "unknown",
          target: { type: "INTF", name: "ZIF_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "deferred_upstream",
          dependsOn: ["STRUCTURE:ZTASK_DOCUMENT_ITEM_S"],
        },
        {
          index: 2,
          name: "sap_write_source",
          state: "unattempted",
          target: { type: "CLAS", name: "ZCL_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "deferred_upstream",
          dependsOn: ["INTF:ZIF_TASK_DOCUMENT"],
        },
        {
          index: 3,
          name: "sap_activate",
          state: "unattempted",
          target: { type: "CLAS", name: "ZCL_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "verified_at_preflight",
        },
      ],
    };

    const resumedBatchPlan = {
      id: "plan-resumed-39",
      kind: "batch",
      name: "sap_publish_batch",
      state: "pending",
      createdAt: "2026-12-10T10:05:00Z",
      preview: {},
      summary: { title: "Продолжение батча с шага 3", transport: "DEVK900123" },
      steps: [
        {
          index: 0,
          name: "sap_write_source",
          state: "pending",
          target: { type: "CLAS", name: "ZCL_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "verified_at_preflight",
        },
        {
          index: 1,
          name: "sap_activate",
          state: "pending",
          target: { type: "CLAS", name: "ZCL_TASK_DOCUMENT" },
          transport: "DEVK900123",
          syntaxMode: "verified_at_preflight",
        },
      ],
    };

    using _env = createDxTestEnv((method, params) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.operations.list") {
        return {
          ok: true,
          data: resumedCreated
            ? [resumedBatchPlan, pendingBatchPlan]
            : [pendingBatchPlan, unknownBatchPlan],
        };
      }
      if (method === "sap.operations.diff") {
        const record = (params ?? {}) as Record<string, unknown>;
        const planId = String(record.id ?? "plan-deferred-39");
        return {
          ok: true,
          data: {
            canApprove: true,
            path: `${planId}.sap-review.diff`,
            reviewDigest,
            token: `tok-${planId}`,
          },
        };
      }
      if (method === "sap.diff.readSnapshot") {
        const record = (params ?? {}) as Record<string, unknown>;
        const tok = String(record.token ?? "tok-plan-deferred-39");
        const planId = tok.startsWith("tok-") ? tok.slice(4) : "plan-deferred-39";
        return {
          ok: true,
          data: {
            rawText: buildBatchDiffRaw(planId, tok),
          },
        };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      if (method === "sap.operations.recovery.inspect") {
        return {
          ok: true,
          data: {
            token: "rec-tok-39",
            complete: true,
            reconciledApplied: true,
            canResumeAfterReconcile: true,
            resumeFromStepIndex: 2,
            resumeStepCount: 2,
            reads: [
              {
                name: "sap_get_transport",
                args: { transport: "DEVK900123" },
                result: {
                  header: { trkorr: "DEVK900123", status: "D", strkorr: "" },
                  objectCount: 2,
                  matchingObjects: [{ type: "INTF", name: "ZIF_TASK_DOCUMENT" }],
                },
              },
            ],
          },
        };
      }
      if (method === "sap.operations.prepareRemaining") {
        prepareRemainingCalls.push((params ?? {}) as Record<string, unknown>);
        resumedCreated = true;
        return { ok: true, data: resumedBatchPlan };
      }
      return defaultRpcData(method);
    });

    try {
      // Simulate fresh localStorage after createDxTestEnv setup and verify Zero Human Proxying defaults to immediate.
      globalThis.localStorage.removeItem("sap-ade:auto-notify-chat");
      globalThis.localStorage.removeItem("sap-ade:agent-delivery-mode");
      const freshStore = createSapStore().getState();
      useSapStore.setState({
        agentDeliveryMode: freshStore.agentDeliveryMode,
        autoNotifyChat: freshStore.autoNotifyChat,
      });
      expect(useSapStore.getState().agentDeliveryMode).toBe("immediate");
      expect(useSapStore.getState().autoNotifyChat).toBe(true);

      await using screen = await render(
        <div className="h-[760px] w-[720px]">
          <SapRightPanelHost
            environmentId={envId}
            onOpenFile={() => {}}
            projectId={projectId}
            threadRef={threadRef}
            visible
            workspaceRoot="/tmp/wt-dx"
          />
        </div>,
      );

      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("DDIC + Интерфейс задачи");
        expect(screen.container.querySelector('[data-slot="sap-batch-steps-trigger"]')).toBeNull();
        expect(screen.container.querySelector('[data-slot="sap-batch-step-card"]')).toBeNull();
        expect(screen.container.querySelector('ol[aria-label="Шаги пакета"]')).toBeNull();
      });

      // Verify legacy "Авто-сообщать агенту в чат" footer checkbox was removed (moved to #47 workflow settings)
      // while agentDeliveryMode still persists across store recreation.
      expect(screen.container.textContent).not.toContain("Авто-сообщать агенту в чат");
      useSapStore.getState().setAgentDeliveryMode("errors_only");
      expect(globalThis.localStorage.getItem("sap-ade:agent-delivery-mode")).toBe("errors_only");
      expect(createSapStore().getState().agentDeliveryMode).toBe("errors_only");
      useSapStore.getState().setAgentDeliveryMode("immediate");
      expect(globalThis.localStorage.getItem("sap-ade:agent-delivery-mode")).toBe("immediate");

      // Open Diff SAP for the deferred-upstream batch and verify bottom banner, unified default, collapsed sidebar, and sidebar badge.
      const reviewBtn = Array.from(screen.container.querySelectorAll("button")).find(
        (btn) => btn.innerText.trim() === "Diff",
      );
      expect(reviewBtn).toBeDefined();
      await userEvent.click(reviewBtn!);

      await vi.waitFor(() => {
        const approvalBar = screen.container.querySelector('[data-slot="sap-diff-approval-bar"]');
        expect(approvalBar).not.toBeNull();
        expect(approvalBar!.querySelector('[data-slot="sap-diff-deferred-banner"]')).toBeNull();
        const unifiedBtn = screen.container.querySelector<HTMLButtonElement>(
          'button[aria-label="Строкой"]',
        );
        expect(unifiedBtn?.getAttribute("aria-pressed")).toBe("true");
        expect(screen.container.querySelector('[data-slot="sap-diff-file-sidebar"]')).toBeNull();
      });

      const toggleSidebarBtn = screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Показать дерево файлов"]',
      );
      expect(toggleSidebarBtn).not.toBeNull();
      await userEvent.click(toggleSidebarBtn!);

      await vi.waitFor(() => {
        const sidebar = screen.container.querySelector('[data-slot="sap-diff-file-sidebar"]');
        expect(sidebar).not.toBeNull();
        const sidebarBadges = sidebar!.querySelectorAll('[data-slot="sap-deferred-syntax-badge"]');
        expect(sidebarBadges.length).toBeGreaterThan(0);
      });

      // Return to Pending approvals and inspect the unknown batch to verify resume from step K+1.
      useSapStore.getState().goBack(workspaceId);
      const reconcileBtn = await vi.waitFor(() => {
        const btn = Array.from(screen.container.querySelectorAll("button")).find(
          (candidate) =>
            candidate.textContent?.includes("Сверить с SAP и CTS") &&
            candidate.offsetParent !== null,
        );
        expect(btn).toBeDefined();
        return btn!;
      });
      await userEvent.click(reconcileBtn);

      const resumeBtn = await vi.waitFor(() => {
        const btn = Array.from(document.querySelectorAll("button")).find((candidate) =>
          candidate.textContent?.includes("Продолжить батч с шага 3"),
        );
        expect(btn).toBeDefined();
        return btn!;
      });
      expect(resumeBtn.disabled).toBe(true);

      const modalCheckbox = Array.from(
        document.querySelectorAll<HTMLInputElement>(
          '[data-slot="sap-checkbox"] input[type="checkbox"]',
        ),
      ).find((el) => el.closest("label")?.textContent?.includes("Результат сверен в SAP и CTS"));
      expect(modalCheckbox).toBeDefined();
      await userEvent.click(modalCheckbox!);

      await vi.waitFor(() => {
        expect(resumeBtn.disabled).toBe(false);
      });

      await userEvent.click(resumeBtn);

      await vi.waitFor(() => {
        expect(prepareRemainingCalls).toEqual([
          {
            workspaceId,
            id: "plan-unknown-39",
            recoveryToken: "rec-tok-39",
          },
        ]);
        expect(useSapStore.getState().byWorkspaceId[workspaceId]?.activeSurface).toBe("diff");
      });

      expect(consoleErrorSpy).not.toHaveBeenCalled();
    } finally {
      document.documentElement.classList.remove("dark");
      consoleErrorSpy.mockRestore();
    }
  });

  it("Issue #41 Item 5: enables 'Раскрыть контекст' and expands unchanged lines in Pending Diff, Confirmed publication Diff, and Summary object Diff", async () => {
    const build30LineSource = (changedLine: string) =>
      [
        "CLASS zcl_context_demo DEFINITION PUBLIC.",
        "  DATA lv_hidden_header TYPE string.",
        "  DATA lv_line_03 TYPE i.",
        "  DATA lv_line_04 TYPE i.",
        "  DATA lv_line_05 TYPE i.",
        "  DATA lv_line_06 TYPE i.",
        "  DATA lv_line_07 TYPE i.",
        "  DATA lv_line_08 TYPE i.",
        "  DATA lv_line_09 TYPE i.",
        "  DATA lv_line_10 TYPE i.",
        "  DATA lv_line_11 TYPE i.",
        "  DATA lv_line_12 TYPE i.",
        "  DATA lv_line_13 TYPE i.",
        "  DATA lv_line_14 TYPE i.",
        changedLine,
        "  DATA lv_line_16 TYPE i.",
        "  DATA lv_line_17 TYPE i.",
        "  DATA lv_line_18 TYPE i.",
        "  DATA lv_line_19 TYPE i.",
        "  DATA lv_line_20 TYPE i.",
        "  DATA lv_line_21 TYPE i.",
        "  DATA lv_line_22 TYPE i.",
        "  DATA lv_line_23 TYPE i.",
        "  DATA lv_line_24 TYPE i.",
        "  DATA lv_line_25 TYPE i.",
        "  DATA lv_line_26 TYPE i.",
        "  DATA lv_line_27 TYPE i.",
        "  DATA lv_line_28 TYPE i.",
        "  DATA lv_hidden_footer TYPE string.",
        "ENDCLASS.",
      ].join("\n") + "\n";

    const beforeSrc = build30LineSource("  DATA lv_amount TYPE i VALUE 10.");
    const afterSrc = build30LineSource("  DATA lv_amount TYPE i VALUE 20.");
    const contextPatch = [
      "diff --git a/src/zcl_context_demo.clas.abap b/src/zcl_context_demo.clas.abap",
      "--- a/src/zcl_context_demo.clas.abap",
      "+++ b/src/zcl_context_demo.clas.abap",
      "@@ -13,5 +13,5 @@",
      "   DATA lv_line_13 TYPE i.",
      "   DATA lv_line_14 TYPE i.",
      "-  DATA lv_amount TYPE i VALUE 10.",
      "+  DATA lv_amount TYPE i VALUE 20.",
      "   DATA lv_line_16 TYPE i.",
      "   DATA lv_line_17 TYPE i.",
      "",
    ].join("\n");

    const buildHydratedRawText = (mode: "pending" | "confirmed" | "summary") => {
      const header: Record<string, unknown> = {
        version: 1,
        workspaceId,
        token: `tok-ctx-${mode}`,
        reviewDigest,
        target: { type: "CLAS", name: "ZCL_CONTEXT_DEMO" },
        title: `CLAS ZCL_CONTEXT_DEMO (${mode})`,
        files: [
          {
            added: 1,
            deleted: 1,
            object: { type: "CLAS", name: "ZCL_CONTEXT_DEMO" },
            path: "src/zcl_context_demo.clas.abap",
            status: "modified",
          },
        ],
        warnings: [],
        sources: [["b/src/zcl_context_demo.clas.abap", beforeSrc, afterSrc]],
      };
      if (mode !== "summary") {
        header.approval = {
          kind: "operation",
          id: `plan-ctx-${mode}`,
          systemLabel: "RD0/100",
          transport: "RD0K900141",
          canApprove: mode === "pending",
          environmentTone: "dev",
        };
      }
      return `${JSON.stringify(header, null, 2)}\n\n${contextPatch}`;
    };

    using _env = createDxTestEnv((method, params) => {
      const record = (params ?? {}) as Record<string, unknown>;
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "RD0", client: "100" },
              transports: ["RD0K900141"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.operations.list") {
        return {
          ok: true,
          data: [
            {
              id: "plan-ctx-pending",
              name: "sap_write_source",
              state: "pending",
              summary: {
                title: "CLAS ZCL_CONTEXT_DEMO",
                target: { type: "CLAS", name: "ZCL_CONTEXT_DEMO" },
                transport: "RD0K900141",
              },
            },
          ],
        };
      }
      if (method === "sap.publications.history") {
        return {
          ok: true,
          data: {
            workspaceId,
            summary: {
              objects: [
                {
                  objectType: "CLAS",
                  objectName: "ZCL_CONTEXT_DEMO",
                  methods: [],
                  blocks: [],
                  transports: ["RD0K900141"],
                  lastOperation: "sap_write_source",
                  localPath: "src/zcl_context_demo.clas.abap",
                  updatedAt: "2026-12-11T08:01:00.000Z",
                  publishCount: 1,
                  hasLocalChanges: false,
                  diffStats: { added: 1, deleted: 1, fileCount: 1 },
                  cumulativeDiffAvailable: true,
                  states: [
                    {
                      id: "baseline",
                      kind: "baseline",
                      stepNumber: 0,
                      label: "Исходная версия",
                      diffAvailable: false,
                    },
                    {
                      id: "rev:1",
                      kind: "publication",
                      stepNumber: 1,
                      label: "Публикация #1",
                      operation: "sap_write_source",
                      entryId: "plan-ctx-confirmed",
                      timestamp: "2026-12-11T08:01:00.000Z",
                      diffAvailable: true,
                      diffStats: { added: 1, deleted: 1 },
                    },
                  ],
                },
              ],
              transports: [{ transport: "RD0K900141", tasks: [], objectCount: 1 }],
              markdown: "## Сводка\n- CLAS ZCL_CONTEXT_DEMO",
            },
            entries: [
              {
                id: "plan-ctx-confirmed",
                kind: "single",
                status: "published",
                timestamp: "2026-12-11T08:01:00.000Z",
                title: "CLAS ZCL_CONTEXT_DEMO",
                description: "Публикация ZCL_CONTEXT_DEMO",
                operation: "sap_write_source",
                objectType: "CLAS",
                objectName: "ZCL_CONTEXT_DEMO",
                method: null,
                blocks: [],
                transport: "RD0K900141",
                task: null,
                localPath: "src/zcl_context_demo.clas.abap",
                diffPlanId: "plan-ctx-confirmed",
                diffAvailable: true,
                diffStats: { added: 1, deleted: 1, fileCount: 1 },
                errorCode: null,
                errorMessage: null,
                steps: [],
              },
            ],
          },
        };
      }
      if (method === "sap.operations.diff") {
        const planId = String(record.id ?? "plan-ctx-pending");
        const mode = planId.includes("confirmed") ? "confirmed" : "pending";
        return {
          ok: true,
          data: {
            canApprove: mode === "pending",
            path: `${planId}.sap-review.diff`,
            reviewDigest,
            token: `tok-ctx-${mode}`,
          },
        };
      }
      if (method === "sap.publications.objectDiff") {
        return {
          ok: true,
          data: {
            path: "summary.sap-review.diff",
            reviewDigest,
            token: "tok-ctx-summary",
          },
        };
      }
      if (method === "sap.diff.readSnapshot") {
        const tok = String(record.token ?? "tok-ctx-pending");
        const mode = tok.includes("summary")
          ? "summary"
          : tok.includes("confirmed")
            ? "confirmed"
            : "pending";
        return { ok: true, data: { rawText: buildHydratedRawText(mode) } };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      return defaultRpcData(method);
    });

    await using screen = await render(
      <SapRightPanelHost
        environmentId={envId}
        onOpenFile={() => {}}
        projectId={projectId}
        threadRef={threadRef}
        visible
        workspaceRoot="/repo/wt-sap"
      />,
    );

    const assertExpandContextWorks = async () => {
      await vi.waitFor(() => {
        const root = screen.container.querySelector("#sap-diff-file-0 diffs-container")?.shadowRoot;
        expect(root).toBeTruthy();
        const text = root!.textContent ?? "";
        expect(text).toContain("lv_amount");
        expect(text).not.toContain("lv_hidden_header");
        expect(text).not.toContain("lv_hidden_footer");
      });

      const overflowBtn = await vi.waitFor(() => {
        const btn = screen.container.querySelector<HTMLButtonElement>(
          '[data-slot="sap-diff-toolbar-overflow-trigger"]',
        );
        expect(btn).not.toBeNull();
        return btn!;
      });
      await userEvent.click(overflowBtn);

      const expandBtn = await vi.waitFor(() => {
        const btn = document.querySelector<HTMLButtonElement>(
          '[data-slot="sap-diff-toolbar-overflow-menu"] button[aria-label="Раскрыть контекст"]',
        );
        expect(btn).not.toBeNull();
        expect(btn!.disabled).toBe(false);
        return btn!;
      });
      await userEvent.click(expandBtn);

      await vi.waitFor(() => {
        const root = screen.container.querySelector("#sap-diff-file-0 diffs-container")?.shadowRoot;
        const text = root?.textContent ?? "";
        expect(text).toContain("lv_hidden_header");
        expect(text).toContain("lv_hidden_footer");
      });

      await userEvent.click(overflowBtn);
      await vi.waitFor(() => {
        const collapseBtn = document.querySelector<HTMLButtonElement>(
          '[data-slot="sap-diff-toolbar-overflow-menu"] button[aria-label="Свернуть контекст"]',
        );
        expect(collapseBtn).not.toBeNull();
        expect(collapseBtn!.getAttribute("aria-checked")).toBe("true");
      });
      await userEvent.keyboard("{Escape}");
    };

    // 1. Pending Diff (canApprove: true + sources)
    const pendingReviewBtn = await vi.waitFor(() => {
      const btn = Array.from(screen.container.querySelectorAll("button")).find(
        (candidate) => candidate.textContent?.trim() === "Проверить",
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(pendingReviewBtn);
    await assertExpandContextWorks();

    // 2. Confirmed publication Diff (canApprove: false + sources)
    useSapStore.getState().goBack(workspaceId);
    const confirmedTab = Array.from(
      screen.container.querySelectorAll('[aria-label="Разделы SAP"] [role="tab"]'),
    ).find((el) => el.textContent?.includes("Подтверждённые")) as HTMLButtonElement;
    await userEvent.click(confirmedTab);
    const confirmedDiffBtn = await vi.waitFor(() => {
      const entry = screen.container.querySelector('[data-slot="sap-publication-entry"]');
      const btn = Array.from(entry?.querySelectorAll("button") ?? []).find(
        (candidate) => candidate.innerText.trim() === "Diff",
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(confirmedDiffBtn);
    await assertExpandContextWorks();

    // 3. Summary ("Сводка") object Diff (sources, no approval)
    useSapStore.getState().goBack(workspaceId);
    const summaryTab = Array.from(
      screen.container.querySelectorAll('[aria-label="Разделы SAP"] [role="tab"]'),
    ).find((el) => el.textContent?.includes("Сводка")) as HTMLButtonElement;
    await userEvent.click(summaryTab);
    const chainToggle = await vi.waitFor(() => {
      const btn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-object-chain-toggle"]',
      );
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(chainToggle);
    const rev1StepBtn = await vi.waitFor(() => {
      const btn = screen.container
        .querySelector('[data-state-id="rev:1"]')
        ?.querySelector<HTMLButtonElement>('[data-slot="sap-state-step-diff"]');
      expect(btn).not.toBeNull();
      return btn!;
    });
    await userEvent.click(rev1StepBtn);
    await assertExpandContextWorks();
  });

  it("Issue #46: dispatches collision radar warnings directly to agent via startTurn and syncs silent sap.uiContext.set without auto-notify checkboxes", async () => {
    const uiContextPayloads: Array<Record<string, unknown>> = [];
    using _env = createDxTestEnv((method, params) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev", label: "DEV", system: "DEV", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.uiContext.set") {
        uiContextPayloads.push((params ?? {}) as Record<string, unknown>);
        return { ok: true, data: { ok: true, updatedAt: "2026-12-13T12:00:00.000Z" } };
      }
      if (method === "sap.collisions") {
        return {
          ok: true,
          data: {
            collisions: [
              {
                objectType: "CLAS",
                objectName: "ZCL_ORDER",
                methods: ["CHECK_STOCK"],
                paths: ["src/zcl_order.clas.abap"],
                siblingWorkspaceId: "ws-other-1",
                siblingName: "wt-other",
                siblingBranch: "feat/other-branch",
              },
            ],
          },
        };
      }
      return defaultRpcData(method);
    });

    testState.threadShell = {
      id: threadRef.threadId,
      environmentId: envId,
      status: "idle",
      runtimeMode: "full-access",
      interactionMode: "default",
    };
    useSapStore.getState().setAgentDeliveryMode("immediate");

    await using screen = await render(
      <div className="h-[760px] w-[720px]">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    const warnBtn = await vi.waitFor(() => {
      const btn = screen.container.querySelector<HTMLButtonElement>(
        '[data-slot="sap-collision-warn-agent"]',
      );
      expect(btn).not.toBeNull();
      expect(btn?.textContent).toContain("Предупредить агента");
      return btn!;
    });

    expect(screen.container.textContent).not.toContain("Авто-сообщать агенту в чат");
    expect(screen.container.innerHTML).not.toMatch(/border-l-[234]/);

    await userEvent.click(warnBtn);

    await vi.waitFor(() => {
      expect(testState.startTurnMock).toHaveBeenCalledTimes(1);
    });
    const callArg = testState.startTurnMock.mock.calls[0]?.[0] as {
      readonly input: {
        readonly message: { readonly text: string };
        readonly dispatchMode: string;
      };
    };
    expect(callArg.input.dispatchMode).toBe("auto");
    expect(callArg.input.message.text).toContain("ZCL_ORDER");
    expect(callArg.input.message.text).toContain("feat/other-branch");
    expect(useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "").toBe("");

    // Silent debounced UI context sync fires without triggering an extra agent turn
    await vi.waitFor(
      () => {
        expect(uiContextPayloads.length).toBeGreaterThanOrEqual(1);
      },
      { timeout: 2_000 },
    );
    const lastCtx = uiContextPayloads.at(-1)!;
    expect(lastCtx.workspaceId).toBe(workspaceId);
    expect(lastCtx.threadId).toBe(threadRef.threadId);
    expect(lastCtx.environment).toBe("DEV");
    expect(JSON.stringify(lastCtx)).not.toContain("QAS");
    expect(testState.startTurnMock).toHaveBeenCalledTimes(1);
  });

  it("renders open SAP PRs in Pending tab (PR-only without section headers, mixed with headers, error retry, Diff & Open PR actions, narrow Light/Dark)", async () => {
    let mode: "pr-only" | "mixed" | "error" | "empty" = "pr-only";
    const openPrs = [
      {
        id: "pr-42",
        number: 42,
        repository: "sap-pr/dev-erp",
        workspaceId,
        profileId: "dev-erp",
        baseEnv: "DEV" as const,
        title: "Проверка кредитного лимита в заказах",
        body: "Скорректирована проверка доступного лимита при сохранении документа и обновлены модульные тесты.",
        state: "open" as const,
        resolvedTransport: "DEVK900123",
        additions: 88,
        deletions: 12,
        commits: [],
        createdAt: "2026-12-17T09:50:00.000Z",
        updatedAt: "2026-12-17T10:01:00.000Z",
      },
      {
        id: "pr-41",
        number: 41,
        repository: "sap-pr/dev-erp",
        workspaceId,
        profileId: "dev-erp",
        baseEnv: "DEV" as const,
        title: "Синхронизация статусов отгрузки со складом",
        body: "Добавлена обработка повторной отправки подтверждений и защита от дублирования событий.",
        state: "open" as const,
        transport: "$NEW_TRANSPORT",
        additions: 54,
        deletions: 9,
        commits: [],
        createdAt: "2026-12-17T09:55:00.000Z",
        updatedAt: "2026-12-17T10:05:00.000Z",
      },
    ];

    using _env = createDxTestEnv((method) => {
      if (method === "sap.context") {
        return {
          ok: true,
          data: {
            workspace: {
              workspaceId,
              profile: { id: "dev-erp", label: "DEV", system: "S4D", client: "100" },
              transports: ["DEVK900123"],
            },
            attachable: null,
            canOperate: true,
          },
        };
      }
      if (method === "sap.pr.list") {
        if (mode === "error") {
          return { ok: false, code: "INTERNAL_ERROR", error: "SAP PR backend unavailable" };
        }
        return {
          ok: true,
          data: { prs: mode === "empty" ? [] : openPrs },
        };
      }
      if (method === "sap.operations.list") {
        return {
          ok: true,
          data:
            mode === "mixed"
              ? [
                  {
                    id: "plan-standalone-1",
                    name: "sap_write_source",
                    state: "pending",
                    summary: { title: "Обновить расчёт скидки в заказах" },
                    preview: null,
                  },
                ]
              : [],
        };
      }
      if (method === "sap.operations.recovery.list") {
        return { ok: true, data: [] };
      }
      if (method === "sap.publications.history") {
        return { ok: true, data: { entries: [] } };
      }
      if (method === "sap.bridge.status") {
        return { ok: true, data: { modules: [] } };
      }
      return defaultRpcData(method);
    });

    const openPullRequestSpy = vi.spyOn(useRightPanelStore.getState(), "openPullRequest");
    try {
      // 1. PR-only mode at narrow 390px width: no section headers, no middots, no border-l-[234], no $NEW_TRANSPORT
      await using screen = await render(
        <div className="h-[760px] w-[390px] bg-background text-foreground">
          <SapRightPanelHost
            environmentId={envId}
            onOpenFile={() => {}}
            projectId={projectId}
            threadRef={threadRef}
            visible
            workspaceRoot="/tmp/wt-dx"
          />
        </div>,
      );

      await vi.waitFor(() => {
        const cards = screen.container.querySelectorAll('[data-slot="sap-pr-pending-card"]');
        expect(cards).toHaveLength(2);
      });

      expect(
        screen.container.querySelector('[data-slot="sap-pending-section-heading"]'),
      ).toBeNull();
      expect(screen.container.textContent).toContain("Ожидающие");
      expect(screen.container.textContent).toContain("2");
      expect(screen.container.textContent).toContain("Проверка кредитного лимита в заказах");
      expect(screen.container.textContent).toContain("DEVK900123");
      expect(screen.container.textContent).toContain("Новый транспорт");
      expect(screen.container.textContent).not.toContain("$NEW_TRANSPORT");
      expect(screen.container.textContent).not.toContain("DEV/100");
      expect(screen.container.textContent).not.toContain("QAS");
      expect(screen.container.innerHTML).not.toMatch(/border-l-[234]/);
      const firstCard = screen.container.querySelector<HTMLElement>(
        '[data-slot="sap-pr-pending-card"]',
      )!;
      expect(firstCard.textContent).not.toMatch(/[·•]/);
      expect(firstCard.scrollWidth).toBeLessThanOrEqual(firstCard.clientWidth + 1);

      // Clicking Diff opens native PR tab on "code" without double-triggering card click
      const diffBtn = firstCard.querySelector<HTMLButtonElement>(
        '[data-slot="sap-pr-pending-diff-button"]',
      )!;
      await userEvent.click(diffBtn);
      expect(openPullRequestSpy).toHaveBeenCalledTimes(1);
      expect(openPullRequestSpy).toHaveBeenLastCalledWith(
        threadRef,
        expect.objectContaining({
          host: "sap-pr.local",
          repository: "sap-pr/dev-erp",
          number: 42,
          detailTab: "code",
        }),
      );

      // Clicking "Открыть PR" opens native PR tab without double-triggering card click
      openPullRequestSpy.mockClear();
      const openBtn = firstCard.querySelector<HTMLButtonElement>(
        '[data-slot="sap-pr-pending-open-button"]',
      )!;
      await userEvent.click(openBtn);
      expect(openPullRequestSpy).toHaveBeenCalledTimes(1);
      expect(openPullRequestSpy).toHaveBeenLastCalledWith(
        threadRef,
        expect.objectContaining({
          host: "sap-pr.local",
          repository: "sap-pr/dev-erp",
          number: 42,
        }),
      );
    } finally {
      openPullRequestSpy.mockRestore();
      useSapStore.getState().disposeWorkspace(workspaceId);
    }

    // 2. Mixed mode (PRs + standalone operation): both section headers appear in Dark theme
    mode = "mixed";
    await using mixedScreen = await render(
      <div className="dark h-[760px] w-[390px] bg-background text-foreground">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(() => {
      const headings = mixedScreen.container.querySelectorAll(
        '[data-slot="sap-pending-section-heading"]',
      );
      expect(headings).toHaveLength(2);
    });
    expect(mixedScreen.container.textContent).toContain("Запросы на публикацию");
    expect(mixedScreen.container.textContent).toContain("Операции публикации");
    expect(mixedScreen.container.textContent).toContain("Обновить расчёт скидки в заказах");
    useSapStore.getState().disposeWorkspace(workspaceId);

    // 3. Error mode: shows danger alert with retry button
    mode = "error";
    await using errorScreen = await render(
      <div className="h-[760px] w-[390px] bg-background text-foreground">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={() => {}}
          projectId={projectId}
          threadRef={threadRef}
          visible
          workspaceRoot="/tmp/wt-dx"
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(errorScreen.container.textContent).toContain(
        "Не удалось загрузить запросы на публикацию",
      );
      expect(errorScreen.container.textContent).toContain("SAP PR backend unavailable");
    });
    useSapStore.getState().disposeWorkspace(workspaceId);
  });
});
