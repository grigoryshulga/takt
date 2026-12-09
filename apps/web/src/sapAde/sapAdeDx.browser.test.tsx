import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useSapStore, type DiffSnapshotPayload, type SapConnectionConfig } from "@sap-ade/ui";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { useComposerDraftStore } from "../composerDraftStore";
import { SapRightPanelHost } from "../sapAdePanels";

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
  connection: {
    environmentId: "env-dx",
    httpBaseUrl: "http://sap-dx.test",
  } satisfies SapConnectionConfig,
}));

vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => testState.navigateMock,
}));

vi.mock(import("../sapAde"), async (original) => ({
  ...(await original()),
  useSapAdeConnection: () => testState.connection,
  readSapWorkspaceId: async () => workspaceId,
  recordSapActiveWorkspace: () => {},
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

class SilentWebSocket {
  onopen: ((event: Event) => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  onclose: ((event: CloseEvent) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  close() {}
}

describe("SAP ADE DX browser integration (Blocks 1-4)", () => {
  const createDxTestEnv = (
    handler: (method: string, params: unknown) => RpcResponseBody | Promise<RpcResponseBody>,
  ): Disposable => {
    const originalFetch = globalThis.fetch;
    const originalWebSocket = globalThis.WebSocket;
    useComposerDraftStore.getState().clearComposerContent(threadRef);
    useSapStore.getState().setAutoNotifyChat(false);
    useSapStore.getState().disposeWorkspace(workspaceId);
    testState.notifyMock.mockReset();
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
        testState.rpcHandler = null;
        useSapStore.getState().disposeWorkspace(workspaceId);
        useSapStore.getState().setAutoNotifyChat(false);
      },
    };
  };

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

    // Block 4: Ctrl+F opens search bar, finds 4 matches for lv_total, navigates 1/4 -> 2/4
    const findBtn = screen.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Найти в сравнении"]',
    );
    expect(findBtn).not.toBeNull();
    await userEvent.click(findBtn!);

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
        (candidate) => candidate.textContent?.includes("Подтвердить в SAP") && !candidate.disabled,
      );
      expect(btn).toBeDefined();
      return btn!;
    });

    await userEvent.click(approveBtn);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("READBACK_MISMATCH");
      expect(screen.container.textContent).toContain("Сверить с SAP и CTS");
    });

    const reconcileBtn = Array.from(screen.container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Сверить с SAP и CTS"),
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

  it("shows post-deploy loop after approval, bridges 'Сообщить агенту →' to chat, and runs smart AbapUnitPane", async () => {
    const openedFiles: Array<{ readonly path: string; readonly line: number | undefined }> = [];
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
            unresolvedPlans: [
              {
                id: "plan-dx-2",
                name: "sap_write_source",
                state: "pending",
                preview: { target: { type: "CLAS", name: "ZCL_SECOND" } },
              },
            ],
          },
        };
      }
      if (method === "sap.diff.rendered") return { ok: true, data: { state: "confirmed" } };
      if (method === "sap.diff.approve") {
        return { ok: true, data: { state: "confirmed", message: "Подтверждено в SAP." } };
      }
      if (method === "sap.view.openInspector") {
        return {
          ok: true,
          data: {
            viewId: "unit-v1",
            document: {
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
            },
          },
        };
      }
      if (method === "sap.openLocal") {
        return { ok: true, data: { path: "src/zcl_order.clas.testclasses.abap" } };
      }
      return defaultRpcData(method);
    });

    await using screen = await render(
      <div className="h-[720px] w-[640px]">
        <SapRightPanelHost
          environmentId={envId}
          onOpenFile={(path) => {
            openedFiles.push({ path, line: undefined });
          }}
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
        (candidate) => candidate.textContent?.includes("Подтвердить в SAP") && !candidate.disabled,
      );
      expect(btn).toBeDefined();
      return btn!;
    });
    await userEvent.click(approveBtn);

    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Запустить ABAP Unit");
      expect(screen.container.textContent).toContain("Открыть исходник");
      expect(screen.container.textContent).toContain("Следующее подтверждение →");
      expect(screen.container.textContent).toContain("Сообщить агенту →");
    });

    // Block 1: click "Сообщить агенту →" -> populates active thread composer
    const notifyBtn = Array.from(screen.container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Сообщить агенту →"),
    );
    await userEvent.click(notifyBtn!);
    await vi.waitFor(() => {
      const prompt = useComposerDraftStore.getState().getComposerDraft(threadRef)?.prompt ?? "";
      expect(prompt).toContain("Подтверждено в SAP");
      expect(prompt).toContain("sap://object/CLAS/ZCL_ORDER");
      expect(prompt).toContain("sap://transport/DEVK900123");
    });

    // Block 3: click "Запустить ABAP Unit" -> opens smart AbapUnitPane
    const unitBtn = Array.from(screen.container.querySelectorAll("button")).find((btn) =>
      btn.textContent?.includes("Запустить ABAP Unit"),
    );
    await userEvent.click(unitBtn!);

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("LCL_TEST=>TEST_PASS");
      expect(document.body.textContent).toContain("LCL_TEST=>TEST_FAIL");
      expect(document.body.textContent).toContain("Только упавшие (1)");
      expect(document.body.textContent).toContain("Все тесты (A)");
    });

    // Toggle "Только упавшие" -> hides TEST_PASS
    const onlyFailedBtn = document.body.querySelector<HTMLButtonElement>(
      "[data-slot='sap-unit-only-failed']",
    );
    expect(onlyFailedBtn).not.toBeNull();
    await userEvent.click(onlyFailedBtn!);
    await vi.waitFor(() => {
      expect(document.body.textContent).not.toContain("LCL_TEST=>TEST_PASS");
      expect(document.body.textContent).toContain("LCL_TEST=>TEST_FAIL");
      expect(document.body.textContent).toContain("Перейти к строке :42");
    });

    // Click "Отправить упавшие в чат" -> appends sap://unit/... summary to composer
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

    // Click "Перейти к строке :42" -> opens local source file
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
});
