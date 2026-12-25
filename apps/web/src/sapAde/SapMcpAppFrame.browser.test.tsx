/* oxlint-disable t3code/no-mock-soup-in-tests -- Browser test isolates iframe host bridge commands, asset URLs, confirm dialogs, and sap:// dispatch without a live SAP server */
import {
  EnvironmentId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { injectMcpAppDocumentBootstrap, MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

function makeProjectedMcpApp(
  sourceItemId: string,
  attachmentId: string,
  resourceUri: string,
  tool = "sap_table_data",
): OrchestrationV2ProjectedTurnItem {
  return {
    sourceThreadId: "thread-1",
    sourceItemId,
    item: {
      id: sourceItemId,
      type: "dynamic_tool",
      toolName: `sap-ade.${tool}`,
      status: "completed",
      ordinal: 1,
      runId: "run-1",
      createdAt: "2026-01-01T00:00:00.000Z",
      output: {
        [MCP_APP_OUTPUT_KEY]: {
          attachmentId,
          server: "sap-ade",
          tool,
          resourceUri,
        },
      },
    },
  } as unknown as OrchestrationV2ProjectedTurnItem;
}

import "~/index.css";
import { render } from "../../test/render";
import { sapMcpAppCollapseStore } from "./sapMcpAppCollapseStore";
import { clearHydratedSapToolResultCache } from "./useHydratedSapToolResult";

const DOCUMENT_PROOF = "sap-document-proof";

const mocks = vi.hoisted(() => ({
  html: "",
  proof: undefined as string | undefined,
  confirmResult: true,
  confirmCalls: [] as Array<string>,
  toolCalls: [] as Array<{ readonly name: string; readonly arguments: unknown }>,
  updateModelContextCalls: [] as Array<unknown>,
  dispatchedLinks: [] as Array<unknown>,
  dispatchedLinkOptions: [] as Array<unknown>,
  assetUrlCalls: [] as Array<{
    readonly environmentId: string | null;
    readonly attachmentId: string;
  }>,
  visibleTurnItems: [] as Array<OrchestrationV2ProjectedTurnItem>,
  visibleTurnListeners: new Set<() => void>(),
  setVisibleTurnItems(next: Array<OrchestrationV2ProjectedTurnItem>) {
    this.visibleTurnItems = next;
    for (const listener of this.visibleTurnListeners) listener();
  },
  turnItemDetailById: {} as Record<
    string,
    {
      readonly isPending?: boolean;
      readonly item?: {
        readonly type: "dynamic_tool";
        readonly status?: string;
        readonly input?: unknown;
        readonly output?: { readonly result?: unknown };
      };
    }
  >,
  readOnlyByTool: {
    sap_ui_dataset_page: true,
    sap_ui_dataset_export: true,
    sap_ui_benchmark_rerun: true,
    sap_ui_context_read: true,
    sap_ui_confirm_publish_batch: false,
  } as Record<string, boolean>,
  callToolResponder: null as ((name: string, args: unknown) => Promise<unknown> | unknown) | null,
  sapConnection: null as {
    readonly environmentId: string;
    readonly httpBaseUrl: string;
    readonly credentials?: RequestCredentials;
    readonly getAuthHeaders?: (req: {
      readonly method: "GET" | "POST";
      readonly url: string;
      readonly rejectedAccessToken?: string;
    }) => Promise<Record<string, string>>;
  } | null,
}));

const setup = (html: string, proof: string | null = DOCUMENT_PROOF) => {
  sapMcpAppCollapseStore.clear();
  clearHydratedSapToolResultCache();
  mocks.html = html;
  mocks.proof = proof ?? undefined;
  mocks.confirmResult = true;
  mocks.confirmCalls = [];
  mocks.toolCalls = [];
  mocks.updateModelContextCalls = [];
  mocks.dispatchedLinks = [];
  mocks.dispatchedLinkOptions = [];
  mocks.assetUrlCalls = [];
  mocks.visibleTurnItems = [];
  mocks.turnItemDetailById = {};
  mocks.callToolResponder = null;
  mocks.sapConnection = null;
};

vi.mock(import("~/confirmDialog"), () => ({
  isConfirmDialogActive: () => false,
  requestConfirmDialog: async (message: string) => {
    mocks.confirmCalls.push(message);
    return mocks.confirmResult;
  },
}));

vi.mock(import("~/sapAde/sapRuntime"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    readSapAdeConnection: () => mocks.sapConnection as never,
    readSapActiveWorkspaceId: () => "ws-hydration-1",
  };
});

vi.mock(import("~/sapAde/sapLinks"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    dispatchSapLink: async (parsed: unknown, _context?: unknown, options?: unknown) => {
      mocks.dispatchedLinks.push(parsed);
      mocks.dispatchedLinkOptions.push(options);
    },
  };
});

vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { readonly label: string }) =>
    async (payload: { readonly input?: Record<string, unknown> }) => {
      if (command.label === "environment-command:mcp-apps:tool-info") {
        const name = String(payload?.input?.name ?? "");
        return {
          _tag: "Success",
          value: {
            callable: true,
            readOnly: mocks.readOnlyByTool[name] ?? true,
            title: name,
          },
        };
      }
      if (command.label === "environment-command:mcp-apps:call-tool") {
        const name = String(payload?.input?.name ?? "");
        const args = payload?.input?.arguments;
        mocks.toolCalls.push({ name, arguments: args });
        if (mocks.callToolResponder) {
          const custom = await mocks.callToolResponder(name, args);
          return custom as never;
        }
        return {
          _tag: "Success",
          value: { content: [{ type: "text", text: "{}" }], structuredContent: { ok: true } },
        };
      }
      if (command.label === "environment-command:mcp-apps:update-model-context") {
        mocks.updateModelContextCalls.push(payload?.input);
        return { _tag: "Success", value: {} };
      }
      return {
        _tag: "Success",
        value: { contents: [] },
      };
    }) as never,
}));

vi.mock(import("~/state/entities"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useTimelineVisibleTurnItems: () =>
      useSyncExternalStore(
        (listener) => {
          mocks.visibleTurnListeners.add(listener);
          return () => {
            mocks.visibleTurnListeners.delete(listener);
          };
        },
        () => mocks.visibleTurnItems,
        () => mocks.visibleTurnItems,
      ),
  };
});

vi.mock(import("~/state/queries"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    useTurnItemDetail: (params) => {
      const entry = params ? mocks.turnItemDetailById[params.itemId] : undefined;
      if (!entry) {
        return { data: undefined, isPending: false } as never;
      }
      return {
        data: entry.item ? { item: entry.item } : undefined,
        isPending: Boolean(entry.isPending),
      } as never;
    },
  };
});

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: ((
    environmentId: string | null,
    resource: { readonly attachmentId?: string },
  ) => {
    mocks.assetUrlCalls.push({
      environmentId,
      attachmentId: resource.attachmentId ?? "",
    });
    if (environmentId === null) {
      return { _tag: "Idle" };
    }
    return {
      _tag: "Success",
      url: `data:text/html,${encodeURIComponent(mocks.html)}`,
      ...(mocks.proof === undefined ? {} : { mcpAppDocumentProof: mocks.proof }),
      expiresAt: Date.now() + 60 * 60_000,
    };
  }) as never,
}));

import { parseSapUri } from "./sapLinks";
import { SapMcpAppFrame } from "./SapMcpAppFrame";
import { McpAppFrameMinimal, SapMcpAppTableView } from "./SapMcpAppMinimal";

function withUserActivation(frame: HTMLIFrameElement) {
  frame.focus();
  Object.defineProperty(navigator, "userActivation", {
    configurable: true,
    value: { isActive: true, hasBeenActive: true },
  });
  return () => {
    Reflect.deleteProperty(navigator, "userActivation");
  };
}

function createIframeMessageTracker() {
  let isReady = false;
  let resolveReady: (() => void) | undefined;
  const readyPromise = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });
  const replies = new Map<string, Record<string, unknown>>();
  const waiters = new Map<string, (reply: Record<string, unknown>) => void>();

  const onMessage = (event: MessageEvent) => {
    if (event.data?.ready && !isReady) {
      isReady = true;
      resolveReady?.();
    }
    const reply = event.data?.rpcReply as { id?: string } | undefined;
    if (!reply?.id) return;
    replies.set(reply.id, reply as Record<string, unknown>);
    const waiter = waiters.get(reply.id);
    if (waiter) {
      waiters.delete(reply.id);
      waiter(reply as Record<string, unknown>);
    }
  };
  addEventListener("message", onMessage);

  return {
    waitReady: () => readyPromise,
    clearReply: (id: string) => {
      replies.delete(id);
    },
    waitReply: (id: string) =>
      replies.has(id)
        ? Promise.resolve(replies.get(id)!)
        : new Promise<Record<string, unknown>>((resolve) => {
            waiters.set(id, resolve);
          }),
    [Symbol.dispose]() {
      removeEventListener("message", onMessage);
    },
  };
}

const WIDGET_LINK_CASES = [
  {
    button: "Open Table",
    replyId: "click-table",
    expected: { kind: "table", table: "MARA", maxRows: 100, mode: "data", profile: "TEST" },
  },
  {
    button: "Open Transport",
    replyId: "click-transport",
    expected: { kind: "transport", trkorr: "DEVK900123", tab: "transports" },
  },
  {
    button: "Open Diff",
    replyId: "click-diff",
    expected: { kind: "diff", id: "rev-1234-uuid" },
  },
  {
    button: "Open Approvals",
    replyId: "click-approvals",
    expected: { kind: "worktree", tab: "approvals" },
  },
] as const;

describe("SapMcpAppFrame", () => {
  it("renders Data Explorer with uniform 1px border, syncs theme tokens, and runs read-only vs write tools correctly", async () => {
    setup(
      injectMcpAppDocumentBootstrap(
        `<script>
addEventListener("message", (event) => {
  if (event.data?.id === "init") {
    parent.postMessage({ initResult: event.data.result }, "*");
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 420 } }, "*");
    parent.postMessage({ jsonrpc: "2.0", id: "ro", method: "tools/call", params: { name: "sap_ui_dataset_page", arguments: { datasetId: "ds_0123456789abcdef" } } }, "*");
    parent.postMessage({ jsonrpc: "2.0", id: "ctx", method: "ui/update-model-context", params: { content: [{ type: "text", text: "filtered=10/100" }] } }, "*");
  } else if (event.data?.id === "ro") {
    parent.postMessage({ jsonrpc: "2.0", id: "wr", method: "tools/call", params: { name: "sap_ui_confirm_publish_batch", arguments: { id: "a".repeat(64) } } }, "*");
  } else if (event.data?.id === "wr") {
    parent.postMessage({ done: true }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    type InitResultShape = {
      readonly hostContext?: {
        readonly styles?: { readonly variables?: Record<string, string> };
      };
    };
    const finished = new Promise<InitResultShape | null>((resolve) => {
      let capturedInit: InitResultShape | null = null;
      const listener = (event: MessageEvent) => {
        if (event.data?.initResult) capturedInit = event.data.initResult as InitResultShape;
        if (event.data?.done) {
          removeEventListener("message", listener);
          resolve(capturedInit);
        }
      };
      addEventListener("message", listener);
    });

    await using screen = await render(
      <SapMcpAppFrame
        environmentId={EnvironmentId.make("env-1")}
        threadId={ThreadId.make("thread-1")}
        conversationThreadId={ThreadId.make("conv-1")}
        itemId={TurnItemId.make("item-1")}
        revision="1"
        app={{
          attachmentId: "att-1",
          server: "sap-ade",
          tool: "sap_dataset_fetch",
          resourceUri: "ui://sap-ade/data-explorer",
        }}
        onSendMessage={undefined}
      />,
    );

    const frame = screen.getByTitle("SAP Data Explorer").element() as HTMLIFrameElement;
    const bodyContainer = frame.parentElement!.parentElement!;
    const outerCard = bodyContainer.parentElement!;
    await expect.element(bodyContainer).toHaveStyle({
      height: "420px",
    });
    await expect.element(outerCard).toHaveStyle({
      borderTopWidth: "1px",
      borderLeftWidth: "1px",
    });

    const initResult = await finished;
    expect(initResult?.hostContext?.styles?.variables).toMatchObject({
      "--color-background-primary": expect.any(String),
      "--color-background-success": expect.any(String),
      "--color-text-primary": expect.any(String),
      "--font-mono": expect.any(String),
      "--sap-host-app-padding": "0px",
      "--sap-host-card-border": "0",
      "--sap-host-card-radius": "0px",
      "--sap-host-chrome": "1",
    });
    expect(mocks.toolCalls.map((call) => call.name)).toEqual([
      "sap_ui_dataset_page",
      "sap_ui_confirm_publish_batch",
    ]);
    // Only the write tool prompted confirmation; read-only sap_ui_dataset_page ran directly.
    expect(mocks.confirmCalls).toHaveLength(1);
    expect(mocks.confirmCalls[0]).toContain("sap_ui_confirm_publish_batch");
    expect(mocks.updateModelContextCalls).toEqual([
      expect.objectContaining({ conversationThreadId: "conv-1" }),
    ]);
  });

  it("handles >256 KiB ui/download-file exports directly after sap_ui_dataset_export without confirm modal", async () => {
    const largeCsv = "VBELN,NETWR\n" + "0010482910,4285120.00\n".repeat(14_000);
    const largeBase64 = btoa(largeCsv);
    expect(largeBase64.length).toBeGreaterThan(256 * 1024);

    setup(
      injectMcpAppDocumentBootstrap(
        `<script>
const LARGE_B64 = ${JSON.stringify(largeBase64)};
addEventListener("message", (event) => {
  if (event.data?.id === "init") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    parent.postMessage({ jsonrpc: "2.0", id: "exp", method: "tools/call", params: { name: "sap_ui_dataset_export", arguments: { datasetId: "ds_0123456789abcdef", format: "csv" } } }, "*");
  } else if (event.data?.id === "exp") {
    parent.postMessage({
      jsonrpc: "2.0",
      id: "dl",
      method: "ui/download-file",
      params: {
        contents: [{
          type: "resource",
          resource: {
            uri: "file:///vbak.csv",
            name: "vbak.csv",
            mimeType: "text/csv;charset=utf-8",
            blob: LARGE_B64
          }
        }]
      }
    }, "*");
  } else if (event.data?.id === "dl") {
    parent.postMessage({ downloadReply: event.data }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test-export");
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const reply = new Promise<Record<string, unknown>>((resolve) => {
      const listener = (event: MessageEvent) => {
        if (event.data?.downloadReply) {
          removeEventListener("message", listener);
          resolve(event.data.downloadReply);
        }
      };
      addEventListener("message", listener);
    });

    try {
      await using _screen = await render(
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-1")}
          revision="1"
          app={{
            attachmentId: "att-dl",
            server: "sap-ade",
            tool: "sap_dataset_fetch",
            resourceUri: "ui://sap-ade/data-explorer",
          }}
          onSendMessage={undefined}
        />,
      );

      expect(await reply).toEqual({ jsonrpc: "2.0", id: "dl", result: {} });
      expect(mocks.confirmCalls).toEqual([]);
      expect(createObjectURL).toHaveBeenCalledOnce();
      expect(clickSpy).toHaveBeenCalledOnce();
    } finally {
      createObjectURL.mockRestore();
      clickSpy.mockRestore();
    }
  });

  it("downloads binary .xlsx exports without UTF-8 corruption or confirm modal", async () => {
    const xlsxBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x80, 0xff, 0x00, 0xfe]);
    const xlsxBase64 = btoa(String.fromCharCode(...xlsxBytes));
    const xlsxMime = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

    setup(
      injectMcpAppDocumentBootstrap(
        `<script>
const XLSX_B64 = ${JSON.stringify(xlsxBase64)};
const XLSX_MIME = ${JSON.stringify(xlsxMime)};
addEventListener("message", (event) => {
  if (event.data?.id === "init") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    parent.postMessage({ jsonrpc: "2.0", id: "exp", method: "tools/call", params: { name: "sap_ui_dataset_export", arguments: { datasetId: "ds_0123456789abcdef", format: "xlsx" } } }, "*");
  } else if (event.data?.id === "exp") {
    parent.postMessage({
      jsonrpc: "2.0",
      id: "dl-xlsx",
      method: "ui/download-file",
      params: {
        contents: [{
          type: "resource",
          resource: {
            uri: "file:///vbak.xlsx",
            name: "vbak.xlsx",
            mimeType: XLSX_MIME,
            blob: XLSX_B64
          }
        }]
      }
    }, "*");
  } else if (event.data?.id === "dl-xlsx") {
    parent.postMessage({ downloadReply: event.data }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    let capturedBlob: Blob | undefined;
    const createObjectURL = vi.spyOn(URL, "createObjectURL").mockImplementation((obj) => {
      if (obj instanceof Blob) capturedBlob = obj;
      return "blob:test-xlsx";
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const reply = new Promise<Record<string, unknown>>((resolve) => {
      const listener = (event: MessageEvent) => {
        if (event.data?.downloadReply) {
          removeEventListener("message", listener);
          resolve(event.data.downloadReply);
        }
      };
      addEventListener("message", listener);
    });

    try {
      await using _screen = await render(
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-1")}
          revision="1"
          app={{
            attachmentId: "att-xlsx",
            server: "sap-ade",
            tool: "sap_dataset_fetch",
            resourceUri: "ui://sap-ade/data-explorer",
          }}
          onSendMessage={undefined}
        />,
      );

      expect(await reply).toEqual({ jsonrpc: "2.0", id: "dl-xlsx", result: {} });
      expect(mocks.confirmCalls).toEqual([]);
      expect(createObjectURL).toHaveBeenCalledOnce();
      expect(clickSpy).toHaveBeenCalledOnce();
      expect(capturedBlob?.type).toBe(xlsxMime);
      const actualBytes = new Uint8Array(await capturedBlob!.arrayBuffer());
      expect(Array.from(actualBytes)).toEqual(Array.from(xlsxBytes));
    } finally {
      createObjectURL.mockRestore();
      clickSpy.mockRestore();
    }
  });

  it("dispatches sap:// links via ui/open-link and delivers user-activated ui/message directly (Zero Human Proxying)", async () => {
    setup(
      injectMcpAppDocumentBootstrap(
        `<script>
addEventListener("message", (event) => {
  if (event.data === "open-sap") {
    parent.postMessage({ jsonrpc: "2.0", id: "sap-link", method: "ui/open-link", params: { url: "sap://object/CLAS/ZCL_ORDER_PROCESSOR" } }, "*");
  } else if (event.data === "send-msg") {
    parent.postMessage({ jsonrpc: "2.0", id: "msg-1", method: "ui/message", params: { role: "user", content: [{ type: "text", text: "Use winning variant A" }] } }, "*");
  } else if (event.data?.id === "sap-link") {
    parent.postMessage({ sapLinkReply: event.data }, "*");
  } else if (event.data?.id === "msg-1") {
    parent.postMessage({ msgReply: event.data }, "*");
  } else if (event.data?.id === "init") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    parent.postMessage({ ready: true }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    const onSendMessage = vi.fn(async () => {});
    const ready = new Promise<void>((resolve) => {
      const listener = (event: MessageEvent) => {
        if (event.data?.ready) {
          removeEventListener("message", listener);
          resolve();
        }
      };
      addEventListener("message", listener);
    });

    await using screen = await render(
      <SapMcpAppFrame
        environmentId={EnvironmentId.make("env-1")}
        threadId={ThreadId.make("thread-1")}
        conversationThreadId={ThreadId.make("thread-1")}
        itemId={TurnItemId.make("item-1")}
        revision="1"
        app={{
          attachmentId: "att-bm",
          server: "sap-ade",
          tool: "sap_query_benchmark",
          resourceUri: "ui://sap-ade/benchmark",
        }}
        onSendMessage={onSendMessage}
      />,
    );

    await ready;
    const frame = screen.getByTitle("SAP Query Benchmark").element() as HTMLIFrameElement;
    const restoreActivation = withUserActivation(frame);

    try {
      const sapLinkReply = new Promise<Record<string, unknown>>((resolve) => {
        const listener = (event: MessageEvent) => {
          if (event.data?.sapLinkReply) {
            removeEventListener("message", listener);
            resolve(event.data.sapLinkReply);
          }
        };
        addEventListener("message", listener);
      });
      frame.contentWindow!.postMessage("open-sap", "*");
      expect(await sapLinkReply).toEqual({ jsonrpc: "2.0", id: "sap-link", result: {} });
      expect(mocks.dispatchedLinks).toEqual([
        { kind: "object", objectType: "CLAS", objectName: "ZCL_ORDER_PROCESSOR" },
      ]);

      const msgReply = new Promise<Record<string, unknown>>((resolve) => {
        const listener = (event: MessageEvent) => {
          if (event.data?.msgReply) {
            removeEventListener("message", listener);
            resolve(event.data.msgReply);
          }
        };
        addEventListener("message", listener);
      });
      frame.contentWindow!.postMessage("send-msg", "*");
      expect(await msgReply).toEqual({ jsonrpc: "2.0", id: "msg-1", result: {} });
      expect(onSendMessage).toHaveBeenCalledExactlyOnceWith("Use winning variant A");
      expect(mocks.confirmCalls).toEqual([]);
    } finally {
      restoreActivation();
    }
  });

  it("opens sap:// links on real Chromium button clicks in inline and fullscreen modes and rejects uninitiated background postMessage", async () => {
    setup(
      injectMcpAppDocumentBootstrap(
        `<button id="btn-table" type="button">Open Table</button>
<button id="btn-transport" type="button">Open Transport</button>
<button id="btn-diff" type="button">Open Diff</button>
<button id="btn-approvals" type="button">Open Approvals</button>
<button id="btn-fullscreen" type="button">Go Fullscreen</button>
<script>
const openLink = (id, url) => {
  parent.postMessage({ jsonrpc: "2.0", id, method: "ui/open-link", params: { url } }, "*");
};
document.getElementById("btn-table").addEventListener("click", () => {
  openLink("click-table", "sap://table/MARA?mode=data&env=TEST");
});
document.getElementById("btn-transport").addEventListener("click", () => {
  openLink("click-transport", "sap://transport/DEVK900123");
});
document.getElementById("btn-diff").addEventListener("click", () => {
  openLink("click-diff", "sap://diff/rev-1234-uuid");
});
document.getElementById("btn-approvals").addEventListener("click", () => {
  openLink("click-approvals", "sap://worktree/approvals");
});
document.getElementById("btn-fullscreen").addEventListener("click", () => {
  parent.postMessage({ jsonrpc: "2.0", id: "enter-fs", method: "ui/request-display-mode", params: { mode: "fullscreen" } }, "*");
});
addEventListener("message", (event) => {
  if (event.data?.id === "init") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    openLink("bg-link", "sap://table/MARA?mode=data&env=TEST");
  } else if (event.data?.id) {
    parent.postMessage({ rpcReply: event.data }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    using tracker = createIframeMessageTracker();
    await using screen = await render(
      <SapMcpAppFrame
        environmentId={EnvironmentId.make("env-1")}
        threadId={ThreadId.make("thread-1")}
        conversationThreadId={ThreadId.make("thread-1")}
        itemId={TurnItemId.make("item-1")}
        revision="1"
        app={{
          attachmentId: "att-real-click",
          server: "sap-ade",
          tool: "sap_dataset_fetch",
          resourceUri: "ui://sap-ade/data-explorer",
        }}
        onSendMessage={undefined}
      />,
    );

    // 1. Uninitiated background postMessage without user click must be rejected.
    expect(await tracker.waitReply("bg-link")).toEqual({
      jsonrpc: "2.0",
      id: "bg-link",
      error: {
        code: -32000,
        message: "Links open only from a click in the app.",
      },
    });
    expect(mocks.dispatchedLinks).toEqual([]);

    const frameLocator = page.frameLocator(screen.getByTitle("SAP Data Explorer"));

    // 2. Real pointer clicks in inline mode for all 4 widget link kinds.
    for (const testCase of WIDGET_LINK_CASES) {
      await frameLocator.getByRole("button", { name: testCase.button }).click();
      expect(await tracker.waitReply(testCase.replyId)).toEqual({
        jsonrpc: "2.0",
        id: testCase.replyId,
        result: {},
      });
    }
    expect(mocks.dispatchedLinks).toEqual(WIDGET_LINK_CASES.map((testCase) => testCase.expected));

    // 3. Enter fullscreen via real click inside iframe, then click all 4 sap:// links in fullscreen mode.
    for (const testCase of WIDGET_LINK_CASES) {
      mocks.dispatchedLinks = [];
      mocks.dispatchedLinkOptions = [];
      tracker.clearReply("enter-fs");
      tracker.clearReply(testCase.replyId);

      await frameLocator.getByRole("button", { name: "Go Fullscreen" }).click();
      expect(await tracker.waitReply("enter-fs")).toEqual({
        jsonrpc: "2.0",
        id: "enter-fs",
        result: { mode: "fullscreen" },
      });
      expect(document.querySelector("[data-mcp-app-fullscreen]")).not.toBeNull();

      await frameLocator.getByRole("button", { name: testCase.button }).click();
      expect(await tracker.waitReply(testCase.replyId)).toEqual({
        jsonrpc: "2.0",
        id: testCase.replyId,
        result: {},
      });
      expect(document.querySelector("[data-mcp-app-fullscreen]")).toBeNull();
      expect(mocks.dispatchedLinks).toEqual([testCase.expected]);
    }
  });

  it("shrinks below default height, grows and shrinks on filtering, and applies immediate size-changed after fullscreen -> inline exit", async () => {
    setup(
      injectMcpAppDocumentBootstrap(
        `<button id="btn-fs" type="button">Fullscreen</button>
<button id="btn-exit-fs" type="button">Exit Fullscreen</button>
<script>
document.getElementById("btn-fs").addEventListener("click", () => {
  parent.postMessage({ jsonrpc: "2.0", id: "enter-fs", method: "ui/request-display-mode", params: { mode: "fullscreen" } }, "*");
});
document.getElementById("btn-exit-fs").addEventListener("click", () => {
  parent.postMessage({ jsonrpc: "2.0", id: "exit-fs", method: "ui/request-display-mode", params: { mode: "inline" } }, "*");
});
addEventListener("message", (event) => {
  if (event.data?.id === "init") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    parent.postMessage({ ready: true }, "*");
  } else if (event.data?.setHeight !== undefined) {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: event.data.setHeight } }, "*");
  } else if (event.data?.id === "enter-fs") {
    parent.postMessage({ rpcReply: event.data }, "*");
  } else if (event.data?.id === "exit-fs") {
    // Immediately emit size-changed right on the inline display-mode reply (same turn).
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 210 } }, "*");
    parent.postMessage({ rpcReply: event.data }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    using tracker = createIframeMessageTracker();
    await using screen = await render(
      <SapMcpAppFrame
        environmentId={EnvironmentId.make("env-1")}
        threadId={ThreadId.make("thread-1")}
        conversationThreadId={ThreadId.make("thread-1")}
        itemId={TurnItemId.make("item-1")}
        revision="1"
        app={{
          attachmentId: "att-height",
          server: "sap-ade",
          tool: "sap_dataset_fetch",
          resourceUri: "ui://sap-ade/data-explorer",
        }}
        onSendMessage={undefined}
      />,
    );

    await tracker.waitReady();
    const frame = screen.getByTitle("SAP Data Explorer").element() as HTMLIFrameElement;
    const container = frame.parentElement!.parentElement!;

    // Starts at default height (320px), then shrinks below default for a short result.
    await expect.element(container).toHaveStyle({ height: "320px" });
    frame.contentWindow!.postMessage({ setHeight: 184 }, "*");
    await expect.element(container).toHaveStyle({ height: "184px" });

    // Grows on expansion and shrinks back on filtering.
    frame.contentWindow!.postMessage({ setHeight: 460 }, "*");
    await expect.element(container).toHaveStyle({ height: "460px" });
    frame.contentWindow!.postMessage({ setHeight: 192 }, "*");
    await expect.element(container).toHaveStyle({ height: "192px" });

    // Enter fullscreen via real click, then exit fullscreen -> inline with immediate size-changed (210px).
    const frameLocator = page.frameLocator(screen.getByTitle("SAP Data Explorer"));
    await frameLocator.getByRole("button", { name: "Fullscreen" }).click();
    expect(await tracker.waitReply("enter-fs")).toEqual({
      jsonrpc: "2.0",
      id: "enter-fs",
      result: { mode: "fullscreen" },
    });
    expect(document.querySelector("[data-mcp-app-fullscreen]")).not.toBeNull();

    await frameLocator.getByRole("button", { name: "Exit Fullscreen" }).click();
    expect(await tracker.waitReply("exit-fs")).toEqual({
      jsonrpc: "2.0",
      id: "exit-fs",
      result: { mode: "inline" },
    });
    expect(document.querySelector("[data-mcp-app-fullscreen]")).toBeNull();
    await expect.element(container).toHaveStyle({ height: "210px" });
  });

  it("collapses earlier SAP MCP App cards by default with lazy asset loading and preserves iframe state across toggle", async () => {
    setup(
      injectMcpAppDocumentBootstrap(
        `<div id="alive" data-alive="initial">alive</div>
<script>
window.__loadCounter = (window.__loadCounter || 0) + 1;
parent.postMessage({ booted: window.__loadCounter }, "*");
addEventListener("message", (event) => {
  if (event.data === "mark-alive") {
    document.getElementById("alive").dataset.alive = "preserved";
    parent.postMessage({ marked: true }, "*");
  } else if (event.data === "read-alive") {
    parent.postMessage({ aliveValue: document.getElementById("alive").dataset.alive }, "*");
  } else if (event.data?.setHeight !== undefined) {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: event.data.setHeight } }, "*");
    parent.postMessage({ resizedSent: true }, "*");
  } else if (event.data?.id === "init") {
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
  }
});
parent.postMessage({ jsonrpc: "2.0", id: "init", method: "ui/initialize", params: {} }, "*");
</script>`,
        DOCUMENT_PROOF,
      ),
    );

    mocks.visibleTurnItems = [
      makeProjectedMcpApp("item-old", "att-old", "ui://sap-ade/table-preview", "sap_table_data"),
      makeProjectedMcpApp(
        "item-latest",
        "att-latest",
        "ui://sap-ade/benchmark",
        "sap_query_benchmark",
      ),
    ];
    mocks.turnItemDetailById["item-old"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        input: { table: "ZT_WM_PICK", targetEnv: "DEV" },
        output: {
          result: {
            content: [],
            structuredContent: { name: "ZT_WM_PICK", rows: Array.from({ length: 42 }, () => ({})) },
          },
        },
      },
    };

    let bootCount = 0;
    const onBoot = (event: MessageEvent) => {
      if (event.data?.booted) bootCount += 1;
    };
    addEventListener("message", onBoot);

    try {
      await using screen = await render(
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-old")}
          revision="1"
          app={{
            attachmentId: "att-old",
            server: "sap-ade",
            tool: "sap_table_data",
            resourceUri: "ui://sap-ade/table-preview",
          }}
          onSendMessage={undefined}
        />,
      );

      // Earlier card is collapsed by default: 36px header, no iframe, no asset fetch.
      const headerEl = screen.container.querySelector<HTMLElement>("[data-sap-mcp-app-header]")!;
      await expect.element(headerEl).toHaveStyle({ height: "36px" });
      const toggleBtn = screen.container.querySelector(
        '[data-slot="sap-mcp-app-toggle"]',
      ) as HTMLButtonElement;
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("false");
      expect(screen.container.querySelector("iframe")).toBeNull();
      expect(
        mocks.assetUrlCalls.filter(
          (call) => call.attachmentId === "att-old" && call.environmentId !== null,
        ),
      ).toHaveLength(0);
      expect(screen.container.textContent).toContain("Таблица ZT_WM_PICK");
      expect(screen.container.textContent).toContain("42 строки");

      // No nested <button> inside <button>.
      expect(screen.container.querySelector("button button")).toBeNull();

      // Expand -> mounts iframe once.
      const booted = new Promise<void>((resolve) => {
        const l = (ev: MessageEvent) => {
          if (ev.data?.booted) {
            removeEventListener("message", l);
            resolve();
          }
        };
        addEventListener("message", l);
      });
      toggleBtn.click();
      await booted;
      expect(bootCount).toBe(1);

      const frame = screen.container.querySelector("iframe") as HTMLIFrameElement;
      expect(frame).not.toBeNull();
      expect(toggleBtn.getAttribute("aria-expanded")).toBe("true");

      // Mark JS/DOM state inside iframe.
      const marked = new Promise<void>((resolve) => {
        const l = (ev: MessageEvent) => {
          if (ev.data?.marked) {
            removeEventListener("message", l);
            resolve();
          }
        };
        addEventListener("message", l);
      });
      frame.contentWindow!.postMessage("mark-alive", "*");
      await marked;

      // Collapse via keyboard Enter, send size-changed while collapsed (must be ignored), then re-expand via Space.
      toggleBtn.focus();
      await userEvent.keyboard("{Enter}");
      await expect.element(toggleBtn).toHaveAttribute("aria-expanded", "false");

      const bodyWrapper = screen.container.querySelector<HTMLElement>("[data-sap-mcp-app-body]")!;
      const heightBeforeCollapsedResize = bodyWrapper.style.height;
      const resizedSent = new Promise<void>((resolve) => {
        const l = (ev: MessageEvent) => {
          if (ev.data?.resizedSent) {
            removeEventListener("message", l);
            resolve();
          }
        };
        addEventListener("message", l);
      });
      frame.contentWindow!.postMessage({ setHeight: 555 }, "*");
      await resizedSent;
      expect(bodyWrapper.style.height).toBe(heightBeforeCollapsedResize);

      await userEvent.keyboard(" ");
      await expect.element(toggleBtn).toHaveAttribute("aria-expanded", "true");

      const frameAfter = screen.container.querySelector("iframe") as HTMLIFrameElement;
      expect(frameAfter).toBe(frame);
      expect(bootCount).toBe(1);

      const aliveValue = new Promise<string>((resolve) => {
        const l = (ev: MessageEvent) => {
          if (ev.data?.aliveValue) {
            removeEventListener("message", l);
            resolve(ev.data.aliveValue as string);
          }
        };
        addEventListener("message", l);
      });
      frameAfter.contentWindow!.postMessage("read-alive", "*");
      expect(await aliveValue).toBe("preserved");
    } finally {
      removeEventListener("message", onBoot);
    }
  });

  it("auto-collapses previous widget on new arrival unless manually pinned, and persists manual toggle across remount", async () => {
    setup(injectMcpAppDocumentBootstrap("<div>ok</div>", DOCUMENT_PROOF));
    const itemA = makeProjectedMcpApp("item-a", "att-a", "ui://sap-ade/table-preview");
    const itemB = makeProjectedMcpApp("item-b", "att-b", "ui://sap-ade/table-preview");
    const itemC = makeProjectedMcpApp("item-c", "att-c", "ui://sap-ade/table-preview");
    mocks.visibleTurnItems = [itemA];

    const elementA = (
      <SapMcpAppFrame
        environmentId={EnvironmentId.make("env-1")}
        threadId={ThreadId.make("thread-1")}
        conversationThreadId={ThreadId.make("thread-1")}
        itemId={TurnItemId.make("item-a")}
        revision="1"
        app={{
          attachmentId: "att-a",
          server: "sap-ade",
          tool: "sap_table_data",
          resourceUri: "ui://sap-ade/table-preview",
        }}
        onSendMessage={undefined}
      />
    );

    const screen1 = await render(elementA);
    const toggle1 = screen1.container.querySelector(
      '[data-slot="sap-mcp-app-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle1.getAttribute("aria-expanded")).toBe("true");

    // New widget arrives -> itemA auto-collapses because user did not manually pin it.
    mocks.setVisibleTurnItems([itemA, itemB]);
    await expect.element(toggle1).toHaveAttribute("aria-expanded", "false");

    // User manually expands itemA -> stays expanded when itemC arrives.
    toggle1.click();
    await expect.element(toggle1).toHaveAttribute("aria-expanded", "true");
    mocks.setVisibleTurnItems([itemA, itemB, itemC]);
    await expect.element(toggle1).toHaveAttribute("aria-expanded", "true");

    // Simulate LegendList virtualization: unmount and remount preserves manual override.
    await screen1.unmount();
    await using screen2 = await render(elementA);
    const toggle2 = screen2.container.querySelector(
      '[data-slot="sap-mcp-app-toggle"]',
    ) as HTMLButtonElement;
    expect(toggle2.getAttribute("aria-expanded")).toBe("true");
  });

  it("renders error, warning/truncated, loading, and STMS header states accurately and opens fullscreen from collapsed state", async () => {
    setup(injectMcpAppDocumentBootstrap("<div>widget</div>", DOCUMENT_PROOF));
    mocks.visibleTurnItems = [
      makeProjectedMcpApp("item-atc", "att-atc", "ui://sap-ade/atc-report", "sap_atc_check"),
      makeProjectedMcpApp(
        "item-trunc",
        "att-trunc",
        "ui://sap-ade/table-preview",
        "sap_table_data",
      ),
      makeProjectedMcpApp(
        "item-load",
        "att-load",
        "ui://sap-ade/data-explorer",
        "sap_dataset_fetch",
      ),
      makeProjectedMcpApp(
        "item-stms",
        "att-stms",
        "ui://sap-ade/transport-status",
        "sap_transport_status",
      ),
      makeProjectedMcpApp("item-tail", "att-tail", "ui://sap-ade/benchmark", "sap_query_benchmark"),
    ];

    mocks.turnItemDetailById["item-atc"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: { env: "DEV", summary: { p1: 2, p2: 1, p3: 0 } },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-trunc"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              name: "MARA",
              env: "DEV",
              shownRows: 200,
              totalRows: 14820,
              truncated: true,
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-load"] = {
      isPending: true,
      item: {
        type: "dynamic_tool",
        status: "running",
        input: { title: "Сверка данных с TEST", targetEnv: "TEST" },
      },
    };
    mocks.turnItemDetailById["item-stms"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              transport: "DEVK904812",
              env: "DEV",
              result: { objectCount: 3 },
              stms: {
                systems: [
                  { role: "DEV", maxRc: 0, status: "ok" },
                  { role: "TEST", maxRc: 4, status: "warning" },
                  { role: "PRD", maxRc: null, status: "pending" },
                ],
              },
            },
          },
        },
      },
    };

    await using screen = await render(
      <div className="flex flex-col gap-2">
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-atc")}
          revision="1"
          app={{
            attachmentId: "att-atc",
            server: "sap-ade",
            tool: "sap_atc_check",
            resourceUri: "ui://sap-ade/atc-report",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-trunc")}
          revision="1"
          app={{
            attachmentId: "att-trunc",
            server: "sap-ade",
            tool: "sap_table_data",
            resourceUri: "ui://sap-ade/table-preview",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-load")}
          revision="1"
          app={{
            attachmentId: "att-load",
            server: "sap-ade",
            tool: "sap_dataset_fetch",
            resourceUri: "ui://sap-ade/data-explorer",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-stms")}
          revision="1"
          app={{
            attachmentId: "att-stms",
            server: "sap-ade",
            tool: "sap_transport_status",
            resourceUri: "ui://sap-ade/transport-status",
          }}
          onSendMessage={undefined}
        />
      </div>,
    );

    // 1. Error card (ATC Gate): uniform 1px border, error tone.
    const atcCard = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="atc-report"]',
    )!;
    await expect.element(atcCard).toHaveStyle({ borderLeftWidth: "1px", borderTopWidth: "1px" });
    expect(atcCard.querySelector('[data-sap-mcp-app-tone="error"]')).not.toBeNull();
    expect(atcCard.textContent).toContain("2 ошибки P1, 1 P2");

    // 2. Warning/truncated card.
    const truncCard = screen.container.querySelector('[data-sap-mcp-app-kind="table-preview"]')!;
    expect(truncCard.querySelector('[data-sap-mcp-app-tone="warning"]')).not.toBeNull();
    expect(truncCard.textContent).toContain("Таблица MARA (выборка)");
    expect(truncCard.textContent).toContain("200 из 14\u00A0820");
    expect(truncCard.textContent).toContain("Обрезано");

    // 3. Loading card: bottom progress bar, colored dot on TEST badge, NO fullscreen button.
    const loadCard = screen.container.querySelector('[data-sap-mcp-app-kind="data-explorer"]')!;
    expect(loadCard.querySelector('[data-sap-mcp-app-tone="loading"]')).not.toBeNull();
    expect(loadCard.querySelector('[data-slot="sap-mcp-app-loading-bar"]')).not.toBeNull();
    expect(loadCard.querySelector('[data-slot="sap-mcp-app-env-dot"]')).not.toBeNull();
    expect(loadCard.querySelector('[data-slot="sap-mcp-app-fullscreen"]')).toBeNull();

    // 4. STMS transport card: DEV/TEST/PRD pills with NO RC digits in text, RC in title, no duplicate env badge.
    const stmsCard = screen.container.querySelector('[data-sap-mcp-app-kind="transport-status"]')!;
    expect(stmsCard.querySelector('[data-slot="sap-mcp-app-env-badge"]')).toBeNull();
    const stages = Array.from(stmsCard.querySelectorAll('[data-slot="sap-mcp-app-stms-stage"]'));
    expect(stages.map((el) => el.textContent?.trim())).toEqual(["DEV", "TEST", "PRD"]);
    expect(stages[0]?.getAttribute("title")).toContain("RC 0");
    expect(stages[1]?.getAttribute("title")).toContain("RC 4");

    // 5. Fullscreen directly from collapsed state -> mounts iframe, opens fullscreen, exit keeps card collapsed with live iframe.
    const fsBtn = atcCard.querySelector(
      '[data-slot="sap-mcp-app-fullscreen"]',
    ) as HTMLButtonElement;
    expect(atcCard.querySelector("iframe")).toBeNull();
    fsBtn.click();
    await expect.poll(() => atcCard.querySelector("iframe")).not.toBeNull();
    await expect.poll(() => document.querySelector("[data-mcp-app-fullscreen]")).not.toBeNull();

    const exitBtn = atcCard.querySelector(
      'button[aria-label="Exit full screen"]',
    ) as HTMLButtonElement;
    exitBtn.click();
    await expect.poll(() => document.querySelector("[data-mcp-app-fullscreen]")).toBeNull();
    expect(
      atcCard.querySelector('[data-slot="sap-mcp-app-toggle"]')?.getAttribute("aria-expanded"),
    ).toBe("false");
    expect(atcCard.querySelector("iframe")).not.toBeNull();
  });

  it("keeps SapPrCardNativeFrame uncollapsible and does not let it displace the latest iframe widget", async () => {
    setup(injectMcpAppDocumentBootstrap("<div>table</div>", DOCUMENT_PROOF));
    mocks.visibleTurnItems = [
      makeProjectedMcpApp("item-tbl", "att-tbl", "ui://sap-ade/table-preview", "sap_table_data"),
      makeProjectedMcpApp("item-pr", "att-pr", "ui://sap-ade/sap-pr-card", "sap_pr_create"),
    ];

    await using screen = await render(
      <div className="flex flex-col gap-2">
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-tbl")}
          revision="1"
          app={{
            attachmentId: "att-tbl",
            server: "sap-ade",
            tool: "sap_table_data",
            resourceUri: "ui://sap-ade/table-preview",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-pr")}
          revision="1"
          app={{
            attachmentId: "att-pr",
            server: "sap-ade",
            tool: "sap_pr_create",
            resourceUri: "ui://sap-ade/sap-pr-card",
          }}
          onSendMessage={undefined}
        />
      </div>,
    );

    const tableCard = screen.container.querySelector('[data-sap-mcp-app-kind="table-preview"]')!;
    const prCard = screen.container.querySelector('[data-sap-mcp-app-kind="sap-pr-card"]')!;
    expect(tableCard.getAttribute("data-sap-mcp-app-expanded")).toBe("true");
    expect(prCard.querySelector("[data-sap-mcp-app-header]")).toBeNull();
  });

  it("renders minimal interactive table frame with search, sort, CSV export, pagination, 380px responsive columns, and valid sap:// links", async () => {
    setup("");
    const exported: Array<{ readonly csv: string; readonly fileName: string }> = [];
    const openedLinks: Array<string> = [];
    // Deliberately unsorted input order to confirm no auto-sort on mount.
    const rows = [
      {
        CONTRACT: "40000182",
        KUNNR: "0000104522",
        DISCOUNT: "15.00 %",
        WAERS: "RUB",
        VALID_TO: "2026-12-31",
      },
      {
        CONTRACT: "40000180",
        KUNNR: "0000104520",
        DISCOUNT: "5.00 %",
        WAERS: "RUB",
        VALID_TO: "2026-12-31",
      },
      {
        CONTRACT: "40000183",
        KUNNR: "0000104523",
        DISCOUNT: "20.00 %",
        WAERS: "RUB",
        VALID_TO: "2026-12-31",
      },
      {
        CONTRACT: "40000181",
        KUNNR: "0000104521",
        DISCOUNT: "10.00 %",
        WAERS: "RUB",
        VALID_TO: "2026-12-31",
      },
    ];

    await using screen = await render(
      <div className="w-[380px]">
        <SapMcpAppTableView
          onExportCsv={(csv, fileName) => {
            exported.push({ csv, fileName });
          }}
          onOpenLink={(href) => {
            openedLinks.push(href);
          }}
          pageSize={2}
          payload={{
            tableName: "ZSD_CONTRACT_DISC",
            env: "DEV",
            totalRows: 10,
            filters: [{ key: "ACTIVE", value: "X" }],
            columns: [
              { key: "CONTRACT", label: "CONTRACT", link: true },
              { key: "KUNNR", label: "KUNNR" },
              { key: "DISCOUNT", label: "DISCOUNT", numeric: true },
              { key: "WAERS", label: "WAERS" },
              { key: "VALID_TO", label: "VALID_TO" },
            ],
            rows,
          }}
        />
      </div>,
    );

    const frame = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-frame="minimal"]',
    )!;
    await expect.element(frame).toHaveStyle({ borderLeftWidth: "1px", borderTopWidth: "1px" });
    expect(frame.textContent).toContain("ZSD_CONTRACT_DISC");
    expect(frame.textContent).toContain("ACTIVE = X");
    expect(frame.textContent).toContain("Показано 2 из 10");

    // Initial order preserved (no auto-sort on mount).
    expect(frame.querySelector("tbody tr td")?.textContent?.trim()).toBe("40000182");

    // At 380px, 5th column (VALID_TO) is hidden and Export button collapses to "CSV".
    const headerCells = Array.from(frame.querySelectorAll<HTMLElement>("thead th"));
    expect(getComputedStyle(headerCells[4]!).display).toBe("none");
    const exportBtn = frame.querySelector(
      '[data-slot="sap-mcp-table-export"]',
    ) as HTMLButtonElement;
    const exportSpans = Array.from(exportBtn.querySelectorAll("span"));
    expect(getComputedStyle(exportSpans[0]!).display).toBe("none");
    expect(getComputedStyle(exportSpans[1]!).display).not.toBe("none");

    // Clicking a key cell produces a valid sap://table/... URI parsed by parseSapUri.
    const cellLinkBtn = frame.querySelector(
      '[data-slot="sap-mcp-table-cell-link-CONTRACT"]',
    ) as HTMLButtonElement;
    cellLinkBtn.click();
    expect(openedLinks).toHaveLength(1);
    expect(parseSapUri(openedLinks[0]!)).toEqual({
      kind: "table",
      table: "ZSD_CONTRACT_DISC",
      where: "CONTRACT = '40000182'",
      maxRows: 100,
      mode: "data",
      profile: "DEV",
    });

    // Pagination: «Показать ещё» reveals remaining local rows, then disappears since onLoadMore is omitted.
    const loadMoreBtn = frame.querySelector(
      '[data-slot="sap-mcp-table-load-more"]',
    ) as HTMLButtonElement;
    loadMoreBtn.click();
    await expect.poll(() => frame.textContent).toContain("Показано 4 из 10");
    expect(frame.querySelector('[data-slot="sap-mcp-table-load-more"]')).toBeNull();

    // Sort ascending on first click, descending on second click.
    const sortBtn = frame.querySelector(
      '[data-slot="sap-mcp-table-sort-CONTRACT"]',
    ) as HTMLButtonElement;
    sortBtn.click();
    await expect
      .poll(() => frame.querySelector("tbody tr td")?.textContent?.trim())
      .toBe("40000180");
    sortBtn.click();
    await expect
      .poll(() => frame.querySelector("tbody tr td")?.textContent?.trim())
      .toBe("40000183");

    // Search filters rows.
    const searchInput = page.getByLabelText("Поиск по таблице");
    await userEvent.fill(searchInput, "40000182");
    await expect.poll(() => frame.querySelectorAll("tbody tr").length).toBe(1);

    // Export CSV exports the filtered rows.
    exportBtn.click();
    expect(exported).toHaveLength(1);
    expect(exported[0]?.fileName).toBe("zsd_contract_disc.csv");
    expect(exported[0]?.csv).toContain("40000182");
    expect(exported[0]?.csv).not.toContain("40000180");
  });

  it("renders separate compact ABAP Unit and ST22 Dump cards, dispatches sap:// links, avoids iframe fetch during loading, and renders loading/empty/error states", async () => {
    setup("");
    let retried = false;
    mocks.turnItemDetailById["item-unit"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              objectName: "ZCL_DISCOUNT_CALC",
              env: "DEV",
              passedCount: 11,
              failedCount: 1,
              tests: [
                {
                  name: "test_apply_cap_overflow",
                  status: "failed",
                  detail: "Ожидалось 15.00, получено 20.00 %",
                  target: "ZCL_DISCOUNT_CALC",
                  line: 142,
                },
              ],
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-dump"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              program: "ZREPORT_DISCOUNT",
              env: "DEV",
              dumps: [
                {
                  exception: "CX_SY_ZERODIVIDE",
                  detail: "APPLY_CAP — нулевой знаменатель скидки",
                  target: "APPLY_CAP",
                },
              ],
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-unit-pending"] = {
      isPending: true,
    };
    mocks.turnItemDetailById["item-table-pending"] = {
      isPending: true,
    };

    await using screen = await render(
      <div className="flex flex-col gap-2">
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-unit")}
          revision="1"
          app={{
            attachmentId: "att-unit",
            server: "sap-ade",
            tool: "sap_run_unit_tests",
            resourceUri: "ui://sap-ade/abap-unit",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-dump")}
          revision="1"
          app={{
            attachmentId: "att-dump",
            server: "sap-ade",
            tool: "sap_st22_dump",
            resourceUri: "ui://sap-ade/st22-dump",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-unit-pending")}
          revision="1"
          app={{
            attachmentId: "att-unit-pending",
            server: "sap-ade",
            tool: "sap_run_unit_tests",
            resourceUri: "ui://sap-ade/abap-unit",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-table-pending")}
          revision="1"
          app={{
            attachmentId: "att-table-pending",
            server: "sap-ade",
            tool: "sap_table_data",
            resourceUri: "ui://sap-ade/table-preview",
          }}
          onSendMessage={undefined}
        />
        <McpAppFrameMinimal
          env="DEV"
          kind="table-preview"
          state="loading"
          title="ZSD_CONTRACT_DISC"
        />
        <McpAppFrameMinimal
          env="DEV"
          kind="table-preview"
          state="empty"
          title="ZSD_CONTRACT_DISC"
        />
        <McpAppFrameMinimal
          env="DEV"
          errorMessage="Нет доступа к таблице ZSD_CONTRACT_DISC в DEV (S_TABU_DIS)."
          kind="table-preview"
          onRetry={() => {
            retried = true;
          }}
          state="error"
          title="ZSD_CONTRACT_DISC"
        />
      </div>,
    );

    const unitCards = Array.from(
      screen.container.querySelectorAll('[data-sap-mcp-app-kind="abap-unit"]'),
    );
    const unitCard = unitCards[0]!;
    const unitPendingCard = unitCards[1]!;
    const tablePendingCard = screen.container.querySelector(
      '[data-sap-mcp-app-kind="table-preview"]',
    )!;
    const dumpCard = screen.container.querySelector('[data-sap-mcp-app-kind="st22-dump"]')!;

    expect(unitCard.textContent).toContain("ABAP Unit");
    expect(unitCard.textContent).toContain("11 ok");
    expect(unitCard.textContent).toContain("1 ошибка");
    expect(unitCard.textContent).toContain("test_apply_cap_overflow");
    expect(unitPendingCard.getAttribute("data-sap-mcp-app-state")).toBe("loading");
    expect(unitPendingCard.querySelector("iframe")).toBeNull();
    expect(tablePendingCard.getAttribute("data-sap-mcp-app-state")).toBe("loading");
    expect(tablePendingCard.querySelector("iframe")).toBeNull();
    expect(mocks.assetUrlCalls.filter((call) => call.environmentId !== null)).toEqual([]);

    expect(dumpCard.textContent).toContain("Дамп ST22");
    expect(dumpCard.textContent).toContain("1 дамп");
    expect(dumpCard.textContent).toContain("CX_SY_ZERODIVIDE");

    // Clicking sap:// links in both cards dispatches parsed SAP links (including PROG dump without line).
    (unitCard.querySelector('[data-slot="sap-abap-unit-link"]') as HTMLButtonElement).click();
    (dumpCard.querySelector('[data-slot="sap-st22-dump-link"]') as HTMLButtonElement).click();
    expect(mocks.dispatchedLinks).toEqual([
      { kind: "object", objectType: "CLAS", objectName: "ZCL_DISCOUNT_CALC" },
      { kind: "object", objectType: "PROG", objectName: "ZREPORT_DISCOUNT" },
    ]);

    expect(screen.container.querySelector('[data-sap-mcp-app-state="loading"]')).not.toBeNull();
    expect(
      screen.container.querySelector('[data-sap-mcp-app-state="empty"]')?.textContent,
    ).toContain("Записей по текущему фильтру нет.");

    const errorCard = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-state="error"]',
    )!;
    await expect.element(errorCard).toHaveStyle({ borderLeftWidth: "1px", borderTopWidth: "1px" });
    const retryBtn = errorCard.querySelector(
      '[data-slot="sap-mcp-app-retry"]',
    ) as HTMLButtonElement;
    retryBtn.click();
    expect(retried).toBe(true);
  });

  it("renders SapPrChatAnchorCard from spilled PR envelope metadata without live store entry", async () => {
    setup("");
    mocks.turnItemDetailById = {
      "item-pr-flat": {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: {},
          output: {
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    spilled: true,
                    sapUri: "sap://pr/dev-main/42",
                    metadata: {
                      prId: "pr-42",
                      prNumber: 42,
                      profileId: "dev-main",
                      title: "Fix spilled PR card parsing",
                      state: "merged",
                      baseEnv: "TEST",
                      sapUri: "sap://pr/dev-main/42",
                      transport: "DEVK900123",
                    },
                  }),
                },
              ],
            },
          },
        },
      },
      "item-pr-nested": {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: {},
          output: {
            result: {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    spilled: true,
                    sapUri: "sap://pr/prd-main/77",
                    metadata: {
                      pr: {
                        id: "pr-77",
                        title: "Nested spilled PR metadata",
                        state: "open",
                        baseEnv: "PRD",
                      },
                    },
                  }),
                },
              ],
            },
          },
        },
      },
      "item-pr-empty": {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: {},
          output: {
            result: {
              content: [{ type: "text", text: JSON.stringify({ spilled: true }) }],
            },
          },
        },
      },
    };

    await using screen = await render(
      <div className="flex flex-col gap-2">
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-pr-flat")}
          revision="1"
          app={{
            attachmentId: "att-pr-flat",
            server: "sap-ade",
            tool: "sap_pr_commit",
            resourceUri: "ui://sap-ade/sap-pr-card",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-pr-nested")}
          revision="1"
          app={{
            attachmentId: "att-pr-nested",
            server: "sap-ade",
            tool: "sap_pr_commit",
            resourceUri: "ui://sap-ade/sap-pr-card",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-pr-empty")}
          revision="1"
          app={{
            attachmentId: "att-pr-empty",
            server: "sap-ade",
            tool: "sap_pr_commit",
            resourceUri: "ui://sap-ade/sap-pr-card",
          }}
          onSendMessage={undefined}
        />
      </div>,
    );

    const cards = Array.from(
      screen.container.querySelectorAll('[data-sap-mcp-app-kind="sap-pr-card"]'),
    );
    expect(cards).toHaveLength(3);

    const flatCard = cards[0]!;
    expect(flatCard.textContent).not.toContain("SAP Pull Request details are unavailable.");
    expect(flatCard.textContent).toContain("Fix spilled PR card parsing");
    expect(flatCard.textContent).toContain("#42");
    expect(flatCard.textContent).toContain("TEST");
    expect(flatCard.textContent).toContain("DEVK900123");
    (flatCard.querySelector("button") as HTMLButtonElement).click();

    const nestedCard = cards[1]!;
    expect(nestedCard.textContent).not.toContain("SAP Pull Request details are unavailable.");
    expect(nestedCard.textContent).toContain("Nested spilled PR metadata");
    expect(nestedCard.textContent).toContain("#77");
    expect(nestedCard.textContent).toContain("PRD");
    (nestedCard.querySelector("button") as HTMLButtonElement).click();

    expect(mocks.dispatchedLinks).toEqual([
      { kind: "pr", prNumber: 42, profileId: "dev-main" },
      { kind: "pr", prNumber: 77, profileId: "prd-main" },
    ]);

    const emptyCard = cards[2]!;
    expect(emptyCard.textContent).toContain("SAP Pull Request details are unavailable.");
  });

  it("suppresses sap-pr-card for sap_pr_commit dryRun: true and renders batch transport-status table (#181)", async () => {
    mocks.turnItemDetailById = {
      "item-pr-dry-run": {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { Arguments: { dryRun: true, title: "Preview only" } },
          output: {
            result: {
              content: [{ type: "text", text: JSON.stringify({ dryRun: true, ok: true }) }],
            },
          },
        },
      },
      "item-pr-null": {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { title: "No PR object" },
          output: {
            result: {
              content: [{ type: "text", text: JSON.stringify({ ok: true, pr: null }) }],
            },
          },
        },
      },
      "item-tr-batch": {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { transportRequests: ["DEVK900100", "DEVK900101"] },
          output: {
            result: {
              content: [],
              structuredContent: {
                transports: [
                  {
                    trkorr: "DEVK900100",
                    description: "Picking login fix",
                    objectCount: 2,
                    exported: true,
                    systems: [
                      { system: "XD0", imported: false, lastImport: "2023-12-24 18:00:00" },
                      { system: "XT0", imported: true, rc: 4, lastImport: "2023-12-24 20:15:10" },
                      { system: "XP0", imported: false, rc: 0 },
                    ],
                  },
                  {
                    trkorr: "DEVK900101",
                    description: "Unit tests",
                    objectCount: 1,
                    systems: [
                      { system: "ED1", step: "E" },
                      { system: "ET1", imported: true, rc: 8 },
                      { system: "EP1", imported: true, rc: 0 },
                    ],
                  },
                ],
              },
            },
          },
        },
      },
    };

    await using screen = await render(
      <div className="flex flex-col gap-2">
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-pr-dry-run")}
          revision="1"
          app={{
            attachmentId: "att-pr-dry-run",
            server: "sap-ade",
            tool: "sap_pr_commit",
            resourceUri: "ui://sap-ade/sap-pr-card",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-pr-null")}
          revision="1"
          app={{
            attachmentId: "att-pr-null",
            server: "sap-ade",
            tool: "sap_pr_commit",
            resourceUri: "ui://sap-ade/sap-pr-card",
          }}
          onSendMessage={undefined}
        />
        <SapMcpAppFrame
          environmentId={EnvironmentId.make("env-1")}
          threadId={ThreadId.make("thread-1")}
          conversationThreadId={ThreadId.make("thread-1")}
          itemId={TurnItemId.make("item-tr-batch")}
          revision="1"
          app={{
            attachmentId: "att-tr-batch",
            server: "sap-ade",
            tool: "sap_transport_import_history",
            resourceUri: "ui://sap-ade/transport-status",
          }}
          onSendMessage={undefined}
        />
      </div>,
    );

    expect(screen.container.querySelectorAll('[data-sap-mcp-app-kind="sap-pr-card"]')).toHaveLength(
      0,
    );

    const batchRows = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-transport-batch-row"]'),
    );
    expect(batchRows).toHaveLength(2);
    expect(screen.container.textContent).toContain("DEVK900100");
    expect(screen.container.textContent).toContain("DEVK900101");
    expect(screen.container.textContent).not.toContain("·");
    expect(screen.container.innerHTML).not.toMatch(/border-l-[234]/);
    const stageBadges = Array.from(
      screen.container.querySelectorAll('[data-slot="sap-transport-batch-stms"] [data-stms-env]'),
    );
    expect(stageBadges.length).toBe(6);
    expect(stageBadges.every((badge) => !/\d/.test(badge.textContent ?? ""))).toBe(true);
    expect(stageBadges[0]?.getAttribute("title")).toContain("Экспортирован");
    expect(stageBadges[0]?.getAttribute("title")).toContain("2023-12-24 18:00:00");
    expect(stageBadges[1]?.getAttribute("title")).toContain("RC 4");
    expect(stageBadges[2]?.getAttribute("title")).toContain("Ожидает импорта");
    expect(stageBadges[2]?.getAttribute("title")).not.toContain("RC 0");
    expect(stageBadges[4]?.getAttribute("title")).toContain("RC 8");
    expect(stageBadges[5]?.getAttribute("title")).toContain("RC 0");
  });

  it("routes the 4 v1.5.0 native MCP App URIs and falls back to iframe on unrecognized payloads", async () => {
    setup("<html><body>fallback-widget</body></html>");
    const sent: string[] = [];
    mocks.turnItemDetailById["item-wu"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        input: { name: "ZCL_ORDER_VALIDATOR" },
        output: {
          result: {
            content: [],
            structuredContent: {
              objectName: "ZCL_ORDER_VALIDATOR",
              env: "DEV",
              hits: [
                {
                  objectType: "CLAS",
                  objectName: "ZCL_ORDER_SERVICE",
                  method: "validate_order()",
                  snippets: [{ lineNumber: 42, snippet: "mo_val->validate_order( )." }],
                },
              ],
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-enh"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              spotName: "ES_ORDER_PROCESSING",
              env: "DEV",
              badis: [
                {
                  name: "BADI_ORDER_VALIDATE",
                  implementations: [
                    { name: "ZIMPL_ORDER_CREDIT", active: true, objectType: "ENHO" },
                  ],
                },
              ],
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-ver"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              objectName: "ZCL_ORDER_VALIDATOR",
              env: "DEV",
              versions: [
                { version: 2, status: "active", trkorr: "DEVK904182" },
                { version: 1, status: "historical", trkorr: "DEVK904012" },
              ],
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-lock"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: {
              env: "DEV",
              locks: { type: "CLAS", name: "ZCL_ORDER_VALIDATOR", locked: true, owner: "Участник" },
              occupancy: {
                type: "CLAS",
                name: "ZCL_ORDER_VALIDATOR",
                entries: [
                  {
                    trkorr: "DEVK904182",
                    statusCode: "D",
                    owner: "Участник",
                    route: [{ env: "DEV", status: "ok", rc: 0 }],
                  },
                ],
              },
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-wu-fallback"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        output: {
          result: {
            content: [],
            structuredContent: { unknownWidgetPayload: true },
          },
        },
      },
    };

    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-1");
    await using screen = await render(
      <div className="flex flex-col gap-3">
        <SapMcpAppFrame
          app={{
            attachmentId: "att-wu",
            server: "sap-ade",
            tool: "sap_where_used",
            resourceUri: "ui://sap-ade/where-used",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-wu")}
          onSendMessage={async (text) => {
            sent.push(text);
          }}
          revision="1"
          threadId={threadId}
        />
        <SapMcpAppFrame
          app={{
            attachmentId: "att-enh",
            server: "sap-ade",
            tool: "sap_get_object_enhancements",
            resourceUri: "ui://sap-ade/enhancements",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-enh")}
          onSendMessage={async (text) => {
            sent.push(text);
          }}
          revision="1"
          threadId={threadId}
        />
        <SapMcpAppFrame
          app={{
            attachmentId: "att-ver",
            server: "sap-ade",
            tool: "sap_get_object_versions",
            resourceUri: "ui://sap-ade/version-timeline",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-ver")}
          onSendMessage={async (text) => {
            sent.push(text);
          }}
          revision="1"
          threadId={threadId}
        />
        <SapMcpAppFrame
          app={{
            attachmentId: "att-lock",
            server: "sap-ade",
            tool: "sap_object_status",
            resourceUri: "ui://sap-ade/locks-queue",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-lock")}
          onSendMessage={async (text) => {
            sent.push(text);
          }}
          revision="1"
          threadId={threadId}
        />
        <SapMcpAppFrame
          app={{
            attachmentId: "att-wu-fb",
            server: "sap-ade",
            tool: "sap_where_used",
            resourceUri: "ui://sap-ade/where-used",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-wu-fallback")}
          onSendMessage={undefined}
          revision="1"
          threadId={threadId}
        />
      </div>,
    );

    expect(
      screen.container.querySelector(
        '[data-sap-mcp-app-frame="v150"][data-sap-mcp-app-kind="where-used"]',
      ),
    ).not.toBeNull();
    expect(
      screen.container.querySelector(
        '[data-sap-mcp-app-frame="v150"][data-sap-mcp-app-kind="enhancements"]',
      ),
    ).not.toBeNull();
    expect(
      screen.container.querySelector(
        '[data-sap-mcp-app-frame="v150"][data-sap-mcp-app-kind="version-timeline"]',
      ),
    ).not.toBeNull();
    expect(
      screen.container.querySelector(
        '[data-sap-mcp-app-frame="v150"][data-sap-mcp-app-kind="locks-queue"]',
      ),
    ).not.toBeNull();
    expect(screen.container.querySelector("iframe")).not.toBeNull();

    await userEvent.click(
      screen.container.querySelector<HTMLButtonElement>('[data-slot="sap-version-open-diff"]')!,
    );
    expect(sent[0]).toContain("v0001");
    expect(sent[0]).toContain("v0002");
  });

  it("prefers _meta.ui.env, unwraps sap_operation_read without leaking sap_* names, and reads enhancementName", async () => {
    setup("<html><body>fallback-widget</body></html>");
    mocks.turnItemDetailById["item-meta-lock"] = {
      item: {
        type: "dynamic_tool",
        status: "running",
        input: {
          name: "sap_object_status",
          targetEnv: "TEST",
          arguments: { type: "CLASS", name: "ZCL_META_DEMO" },
        },
        output: {
          result: {
            content: [],
            _meta: { ui: { resourceUri: "ui://sap-ade/locks-queue", env: "PRD" } },
            structuredContent: {
              env: "DEV",
              locks: { name: "ZCL_META_DEMO", locked: false },
              occupancy: {
                entries: [],
                transports: [{ trkorr: "DEVK900501", modifiable: false }],
              },
            },
          },
        },
      },
    };
    mocks.turnItemDetailById["item-meta-enh"] = {
      item: {
        type: "dynamic_tool",
        status: "running",
        input: {
          name: "sap_read_enhancement_implementation",
          targetEnv: "TEST",
          arguments: { enhancementName: "ZENH_FRAME_DEMO" },
        },
      },
    };

    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-1");
    await using screen = await render(
      <div className="flex flex-col gap-3">
        <SapMcpAppFrame
          app={{
            attachmentId: "att-meta-lock",
            server: "sap-ade",
            tool: "sap_operation_read",
            resourceUri: "ui://sap-ade/locks-queue",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-meta-lock")}
          onSendMessage={undefined}
          revision="1"
          threadId={threadId}
        />
        <SapMcpAppFrame
          app={{
            attachmentId: "att-meta-enh",
            server: "sap-ade",
            tool: "sap_read_enhancement_implementation",
            resourceUri: "ui://sap-ade/enhancements",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-meta-enh")}
          onSendMessage={undefined}
          revision="1"
          threadId={threadId}
        />
      </div>,
    );

    const lockFrame = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="locks-queue"]',
    )!;
    expect(lockFrame.textContent).toContain("ZCL_META_DEMO");
    expect(lockFrame.textContent).not.toContain("SAP_OBJECT_STATUS");
    expect(lockFrame.querySelector('[data-sap-env="prd"]')).not.toBeNull();

    const enhFrame = screen.container.querySelector<HTMLElement>(
      '[data-sap-mcp-app-kind="enhancements"]',
    )!;
    expect(enhFrame.textContent).toContain("ZENH_FRAME_DEMO");
    expect(enhFrame.textContent).not.toContain("SAP_READ_ENHANCEMENT_IMPLEMENTATION");
    expect(enhFrame.querySelector('[data-sap-env="test"]')).not.toBeNull();
  });

  it("hydrates spilled sap_inspect_transport and table-preview via sap.context.read RPC with skeleton and never falls back to legacy iframe", async () => {
    setup("<html><body>legacy-yellow-stub</body></html>");
    mocks.sapConnection = {
      environmentId: "env-1",
      httpBaseUrl: "http://sap-hydration.test",
    };

    let resolveInspectFetch: ((res: Response) => void) | undefined;
    const inspectFetchPromise = new Promise<Response>((resolve) => {
      resolveInspectFetch = resolve;
    });
    const rpcCalls: Array<{ readonly url: string; readonly body: Record<string, unknown> }> = [];
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : ({} as Record<string, unknown>);
      rpcCalls.push({ url, body });
      const filePath = (body.params as { readonly filePath?: string } | undefined)?.filePath;
      if (filePath === ".sap-ade/context/inspect_s4dk900123.json") {
        return inspectFetchPromise;
      }
      if (filePath === ".sap-ade/context/table_mara.json") {
        return new Response(
          JSON.stringify({
            ok: true,
            data: {
              found: true,
              filePath,
              format: "json",
              data: {
                table: "MARA",
                env: "DEV",
                columns: [
                  { key: "MATNR", label: "MATNR", link: true },
                  { key: "MTART", label: "MTART" },
                ],
                rows: [
                  { MATNR: "000000000000100001", MTART: "FERT" },
                  { MATNR: "000000000000100002", MTART: "ROH" },
                ],
                totalRows: 2,
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("not found", { status: 404 });
    });

    try {
      mocks.turnItemDetailById["item-spilled-inspect"] = {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { trkorr: "S4DK900123" },
          output: {
            result: {
              content: [],
              _meta: { ui: { resourceUri: "ui://sap-ade/locks-queue", env: "DEV" } },
              structuredContent: {
                spilled: true,
                filePath: ".sap-ade/context/inspect_s4dk900123.json",
                metadata: { trkorr: "S4DK900123", env: "DEV" },
              },
            },
          },
        },
      };
      mocks.turnItemDetailById["item-spilled-table"] = {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { table: "MARA" },
          output: {
            result: {
              content: [],
              structuredContent: {
                spilled: true,
                filePath: ".sap-ade/context/table_mara.json",
                metadata: { table: "MARA", env: "DEV" },
              },
            },
          },
        },
      };

      const envId = EnvironmentId.make("env-1");
      const threadId = ThreadId.make("thread-1");
      await using screen = await render(
        <div className="flex w-[720px] flex-col gap-3">
          <SapMcpAppFrame
            app={{
              attachmentId: "att-spilled-inspect",
              server: "sap-ade",
              tool: "sap_inspect_transport",
              resourceUri: "ui://sap-ade/locks-queue",
            }}
            conversationThreadId={threadId}
            cwd="/workspace/sap"
            environmentId={envId}
            itemId={TurnItemId.make("item-spilled-inspect")}
            onSendMessage={undefined}
            revision="1"
            threadId={threadId}
          />
          <SapMcpAppFrame
            app={{
              attachmentId: "att-spilled-table",
              server: "sap-ade",
              tool: "sap_table_data",
              resourceUri: "ui://sap-ade/table-preview",
            }}
            conversationThreadId={threadId}
            cwd="/workspace/sap"
            environmentId={envId}
            itemId={TurnItemId.make("item-spilled-table")}
            onSendMessage={undefined}
            revision="1"
            threadId={threadId}
          />
        </div>,
      );

      // While sap.context.read is pending, native v1.5.0 skeleton is rendered and zero legacy iframes are created.
      const lockFrame = screen.container.querySelector<HTMLElement>(
        '[data-sap-mcp-app-kind="locks-queue"]',
      )!;
      expect(lockFrame.getAttribute("data-sap-mcp-app-state")).toBe("loading");
      expect(lockFrame.querySelector('[data-slot="sap-mcp-app-skeleton"]')).not.toBeNull();
      expect(screen.container.querySelector("iframe")).toBeNull();

      // Table preview hydrates cleanly into SapMcpAppTableView.
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("000000000000100001");
      });
      expect(screen.container.querySelector("iframe")).toBeNull();

      // Resolve sap_inspect_transport with 1000 objects + full STMS route (DEV -> TEST -> PRD).
      resolveInspectFetch?.(
        new Response(
          JSON.stringify({
            ok: true,
            data: {
              found: true,
              filePath: ".sap-ade/context/inspect_s4dk900123.json",
              format: "json",
              data: {
                env: "DEV",
                trkorr: "S4DK900123",
                owner: "OTHERDEV",
                status: "Released",
                statusCode: "R",
                requestTypeLabel: "Workbench",
                objectCount: 1000,
                objects: Array.from({ length: 1000 }, (_, idx) => ({
                  objectType: "CLAS",
                  objectName: `ZCL_OBJ_${idx}`,
                  lockFlag: false,
                })),
                route: [
                  { env: "DEV", state: "ok", rc: 0, importedAt: "2026-12-10T09:00:00Z" },
                  { env: "TEST", state: "warning", rc: 4, importedAt: "2026-12-10T10:00:00Z" },
                  { env: "PRD", state: "pending", rc: null, importedAt: null },
                ],
              },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );

      await vi.waitFor(() => {
        const updated = screen.container.querySelector<HTMLElement>(
          '[data-sap-mcp-app-kind="locks-queue"]',
        );
        expect(updated?.getAttribute("data-sap-mcp-app-state")).toBe("ready");
      });

      const hydratedLock = screen.container.querySelector<HTMLElement>(
        '[data-sap-mcp-app-kind="locks-queue"]',
      )!;
      expect(hydratedLock.textContent).toContain("S4DK900123");
      expect(hydratedLock.textContent).toContain("Деблокирован");
      expect(hydratedLock.textContent).not.toContain("ZCL_OBJ_999");
      expect(
        hydratedLock
          .querySelector('[data-trkorr="S4DK900123"] [data-stms-env="DEV"]')
          ?.getAttribute("data-stms-status"),
      ).toBe("ok");
      expect(
        hydratedLock
          .querySelector('[data-trkorr="S4DK900123"] [data-stms-env="TEST"]')
          ?.getAttribute("data-stms-status"),
      ).toBe("warning");
      expect(
        hydratedLock
          .querySelector('[data-trkorr="S4DK900123"] [data-stms-env="PRD"]')
          ?.getAttribute("data-stms-status"),
      ).toBe("pending");
      expect(screen.container.querySelector("iframe")).toBeNull();
      expect(mocks.toolCalls.filter((c) => c.name === "sap_ui_context_read")).toHaveLength(0);
      expect(
        rpcCalls.some(
          (c) => c.url === "http://sap-hydration.test/api/sap-ade/rpc/sap.context.read",
        ),
      ).toBe(true);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("falls back to sap_ui_context_read when sap.context.read is unavailable and paginates large hydrated lists", async () => {
    setup("<html><body>legacy-yellow-stub</body></html>");
    mocks.sapConnection = null;
    mocks.callToolResponder = async (name) => {
      if (name === "sap_ui_context_read") {
        return {
          _tag: "Success",
          value: {
            content: [],
            structuredContent: {
              found: true,
              filePath: ".sap-ade/context/where_used_big.json",
              format: "json",
              data: {
                objectName: "ZCL_BIG_TARGET",
                env: "DEV",
                hits: Array.from({ length: 30 }, (_, idx) => ({
                  objectType: "CLAS",
                  objectName: `ZCL_CALLER_${String(idx + 1).padStart(2, "0")}`,
                  line: idx + 10,
                  snippet: `CALL METHOD zcl_big_target=>run( iv_idx = ${idx + 1} ).`,
                })),
              },
            },
          },
        };
      }
      return { _tag: "Success", value: { content: [], structuredContent: {} } };
    };

    mocks.turnItemDetailById["item-spilled-wu"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        input: { objectName: "ZCL_BIG_TARGET" },
        output: {
          result: {
            content: [],
            structuredContent: {
              spilled: true,
              filePath: ".sap-ade/context/where_used_big.json",
              metadata: { objectName: "ZCL_BIG_TARGET", env: "DEV" },
            },
          },
        },
      },
    };

    const envId = EnvironmentId.make("env-1");
    const threadId = ThreadId.make("thread-1");
    await using screen = await render(
      <div className="w-[720px]">
        <SapMcpAppFrame
          app={{
            attachmentId: "att-spilled-wu",
            server: "sap-ade",
            tool: "sap_where_used",
            resourceUri: "ui://sap-ade/where-used",
          }}
          conversationThreadId={threadId}
          environmentId={envId}
          itemId={TurnItemId.make("item-spilled-wu")}
          onSendMessage={undefined}
          revision="1"
          threadId={threadId}
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[data-slot="sap-where-used-row"]')).toHaveLength(
        25,
      );
    });
    expect(screen.container.querySelector("iframe")).toBeNull();
    expect(mocks.toolCalls).toContainEqual({
      name: "sap_ui_context_read",
      arguments: { filePath: ".sap-ade/context/where_used_big.json" },
    });

    const loadMoreBtn = screen.container.querySelector<HTMLButtonElement>(
      '[data-slot="sap-mcp-app-load-more"]',
    )!;
    expect(loadMoreBtn.textContent).toContain("Показать ещё 5");
    await userEvent.click(loadMoreBtn);
    expect(screen.container.querySelectorAll('[data-slot="sap-where-used-row"]')).toHaveLength(30);
  });

  it("renders a compact 1-line notice inside native cards when a spilled artifact is expired (>24h) without falling back to legacy iframe", async () => {
    setup("<html><body>legacy-yellow-stub</body></html>");
    mocks.sapConnection = {
      environmentId: "env-1",
      httpBaseUrl: "http://sap-hydration.test",
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          ok: true,
          data: {
            found: false,
            expired: true,
            filePath: ".sap-ade/context/expired_artifact.json",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    mocks.callToolResponder = async () => ({
      _tag: "Success",
      value: {
        content: [],
        structuredContent: {
          found: false,
          expired: true,
          filePath: ".sap-ade/context/expired_artifact.json",
        },
      },
    });

    try {
      mocks.turnItemDetailById["item-expired-lock"] = {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { trkorr: "S4DK900999" },
          output: {
            result: {
              content: [],
              structuredContent: {
                spilled: true,
                filePath: ".sap-ade/context/expired_artifact.json",
                metadata: { trkorr: "S4DK900999", env: "DEV" },
              },
            },
          },
        },
      };
      mocks.turnItemDetailById["item-expired-table"] = {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { table: "KNA1" },
          output: {
            result: {
              content: [],
              structuredContent: {
                spilled: true,
                filePath: ".sap-ade/context/expired_artifact.json",
                metadata: { table: "KNA1", env: "DEV" },
              },
            },
          },
        },
      };

      const envId = EnvironmentId.make("env-1");
      const threadId = ThreadId.make("thread-1");
      await using screen = await render(
        <div className="flex w-[720px] flex-col gap-3">
          <SapMcpAppFrame
            app={{
              attachmentId: "att-expired-lock",
              server: "sap-ade",
              tool: "sap_inspect_transport",
              resourceUri: "ui://sap-ade/locks-queue",
            }}
            conversationThreadId={threadId}
            environmentId={envId}
            itemId={TurnItemId.make("item-expired-lock")}
            onSendMessage={undefined}
            revision="1"
            threadId={threadId}
          />
          <SapMcpAppFrame
            app={{
              attachmentId: "att-expired-table",
              server: "sap-ade",
              tool: "sap_table_data",
              resourceUri: "ui://sap-ade/table-preview",
            }}
            conversationThreadId={threadId}
            environmentId={envId}
            itemId={TurnItemId.make("item-expired-table")}
            onSendMessage={undefined}
            revision="1"
            threadId={threadId}
          />
        </div>,
      );

      await vi.waitFor(() => {
        expect(
          screen.container.querySelectorAll(
            '[data-slot="sap-mcp-app-spillover-notice"][data-spillover-state="expired"]',
          ),
        ).toHaveLength(2);
      });
      expect(screen.container.querySelector("iframe")).toBeNull();
      expect(screen.container.textContent).toContain(".sap-ade/context");
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("preloads lazy SAP panels chunk and passes complete card hydration (with #283 snippets) on Open in Panel click", async () => {
    setup("");
    const { resetSapPanelsPreloadForTests } = await import("./sapViewRightPanelBridge");
    const preloadLoader = vi.fn(async () => ({}));
    resetSapPanelsPreloadForTests(preloadLoader);

    try {
      const envId = EnvironmentId.make("env-1");
      const threadId = ThreadId.make("thread-1");

      mocks.turnItemDetailById["item-hydrate-wu"] = {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { objectType: "CLAS", objectName: "ZCL_ORDER_VALIDATOR", env: "DEV" },
          output: {
            result: {
              content: [],
              structuredContent: {
                objectType: "CLAS",
                objectName: "ZCL_ORDER_VALIDATOR",
                env: "DEV",
                totalCount: 1,
                truncated: false,
                hits: [
                  {
                    objectType: "CLAS",
                    objectName: "ZCL_ORDER_SERVICE",
                    include: "ZCL_ORDER_SERVICE=============CM001",
                    evidenceStatus: "verified",
                    sourceLineCount: 240,
                    snippets: [
                      {
                        snippet: "lo_val->check_limit( ).",
                        snippetStartLine: 117,
                        lineNumber: 118,
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      };

      mocks.turnItemDetailById["item-hydrate-table"] = {
        item: {
          type: "dynamic_tool",
          status: "completed",
          input: { table: "T000", env: "DEV" },
          output: {
            result: {
              content: [],
              structuredContent: {
                table: "T000",
                env: "DEV",
                totalRows: 1,
                columns: [
                  { key: "MANDT", label: "MANDT" },
                  { key: "MTEXT", label: "MTEXT" },
                ],
                rows: [{ MANDT: "100", MTEXT: "DEV" }],
              },
            },
          },
        },
      };

      await using screen = await render(
        <div className="flex w-[720px] flex-col gap-3">
          <SapMcpAppFrame
            app={{
              attachmentId: "att-hydrate-wu",
              server: "sap-ade",
              tool: "sap_where_used",
              resourceUri: "ui://sap-ade/where-used",
            }}
            conversationThreadId={threadId}
            environmentId={envId}
            itemId={TurnItemId.make("item-hydrate-wu")}
            onSendMessage={undefined}
            revision="1"
            threadId={threadId}
          />
          <SapMcpAppFrame
            app={{
              attachmentId: "att-hydrate-table",
              server: "sap-ade",
              tool: "sap_table_data",
              resourceUri: "ui://sap-ade/table-preview",
            }}
            conversationThreadId={threadId}
            environmentId={envId}
            itemId={TurnItemId.make("item-hydrate-table")}
            onSendMessage={undefined}
            revision="1"
            threadId={threadId}
          />
        </div>,
      );

      // Chunk preloader was triggered on mount (deduplicated to 1 call).
      await vi.waitFor(() => {
        expect(preloadLoader).toHaveBeenCalledTimes(1);
      });

      const wuOpenBtn = screen.container.querySelector(
        '[data-slot="sap-where-used-open-panel"]',
      ) as HTMLButtonElement | null;
      expect(wuOpenBtn).not.toBeNull();
      await userEvent.click(wuOpenBtn!);

      expect(mocks.dispatchedLinks[0]).toMatchObject({
        kind: "where-used",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_VALIDATOR",
      });
      expect(mocks.dispatchedLinkOptions[0]).toEqual({
        hydration: {
          kind: "where-used",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_VALIDATOR",
          complete: true,
          whereUsed: {
            hits: [
              {
                objectType: "CLAS",
                objectName: "ZCL_ORDER_SERVICE",
                include: "ZCL_ORDER_SERVICE=============CM001",
                evidenceStatus: "verified",
                sourceLineCount: 240,
                snippets: [
                  {
                    snippet: "lo_val->check_limit( ).",
                    snippetStartLine: 117,
                    lineNumber: 118,
                  },
                ],
              },
            ],
          },
        },
      });

      const tableOpenBtn = screen.container.querySelector(
        '[data-slot="sap-mcp-app-open-panel"]',
      ) as HTMLButtonElement | null;
      expect(tableOpenBtn).not.toBeNull();
      await userEvent.click(tableOpenBtn!);

      expect(mocks.dispatchedLinks[1]).toMatchObject({
        kind: "table",
        table: "T000",
        mode: "data",
      });
      expect(mocks.dispatchedLinkOptions[1]).toEqual({
        hydration: {
          kind: "table",
          tableName: "T000",
          complete: true,
          document: {
            tableName: "T000",
            kind: "table",
            mode: "data",
            maxRows: 100,
            data: {
              fields: ["MANDT", "MTEXT"],
              rows: [{ MANDT: "100", MTEXT: "DEV" }],
            },
          },
        },
      });
    } finally {
      resetSapPanelsPreloadForTests();
    }
  });

  it("renders native <SapDataExplorer surface='card' /> in SapMcpAppFrame with zero DuckDB/SQLite leaks and Open-First panel handoff", async () => {
    setup("");
    const datasetId = "ds_a1b2c3d4e5f60789";
    mocks.turnItemDetailById["item-dataset-card"] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        input: { table: "MARA", env: "DEV" },
        output: {
          result: {
            structuredContent: {
              datasetId,
              tableName: "MARA",
              title: "Материалы MARA",
              env: "DEV",
              rowCount: 2,
              schema: [
                {
                  name: "MATNR",
                  label: "Материал",
                  sapType: "CHAR",
                  sqliteType: "TEXT",
                  length: 18,
                  key: true,
                },
                {
                  name: "MTART",
                  label: "Тип",
                  sapType: "CHAR",
                  sqliteType: "TEXT",
                  length: 4,
                  key: false,
                },
              ],
              rows: [
                { MATNR: "100-4820", MTART: "FERT" },
                { MATNR: "100-4825", MTART: "HALB" },
              ],
            },
          },
        },
      },
    };

    await using screen = await render(
      <SapMcpAppFrame
        app={{
          attachmentId: "att-dataset-card",
          server: "sap-ade",
          tool: "sap_dataset_query",
          resourceUri: "ui://sap-ade/data-explorer",
        }}
        conversationThreadId={ThreadId.make("thread-1")}
        environmentId={EnvironmentId.make("env-1")}
        itemId={TurnItemId.make("item-dataset-card")}
        onSendMessage={undefined}
        revision="1"
        threadId={ThreadId.make("thread-1")}
      />,
    );

    const explorerRoot = screen.container.querySelector(
      '[data-slot="sap-data-explorer"]',
    ) as HTMLElement | null;
    expect(explorerRoot).not.toBeNull();
    expect(explorerRoot?.getAttribute("data-surface")).toBe("card");
    expect(explorerRoot?.getAttribute("data-dataset-id")).toBe(datasetId);
    expect(mocks.assetUrlCalls).toHaveLength(0);

    // Zero DuckDB/SQLite mentions in visible UI and uniform 1px border
    expect(explorerRoot?.textContent ?? "").not.toMatch(/duckdb|sqlite/i);
    expect(getComputedStyle(explorerRoot!).borderLeftWidth).toBe("1px");
    expect(screen.container.querySelectorAll('[data-slot="dataset-grid-row"]').length).toBe(2);

    // Open-First handoff to right panel via sap://dataset/<id>
    const openPanelBtn = screen.container.querySelector(
      '[data-slot="dataset-open-panel"]',
    ) as HTMLButtonElement | null;
    expect(openPanelBtn).not.toBeNull();
    await userEvent.click(openPanelBtn!);

    expect(mocks.dispatchedLinks).toHaveLength(1);
    expect(mocks.dispatchedLinks[0]).toEqual({
      kind: "dataset",
      datasetId,
      title: "Материалы MARA",
      profile: "DEV",
    });
  });
});
