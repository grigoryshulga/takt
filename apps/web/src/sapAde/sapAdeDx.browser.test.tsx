// oxlint-disable t3code/no-mock-soup-in-tests -- SAP ADE browser DX suite stubs host router/store/connection hooks to isolate right-panel flows without booting a backend.
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import type { DiffSnapshotPayload } from "@sap-ade/ui/models";
import { useSapStore } from "@sap-ade/ui/store";
import { clearSapViewHydrationCache } from "@sap-ade/ui/views";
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
    const diffRoot =
      screen.container.querySelector<HTMLElement>('[data-slot="sap-diff-toolbar"]')
        ?.parentElement ?? null;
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
});
