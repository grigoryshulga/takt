/* oxlint-disable t3code/no-mock-soup-in-tests -- Browser test isolates iframe host bridge commands, asset URLs, confirm dialogs, and sap:// dispatch without a live SAP server */
import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { injectMcpAppDocumentBootstrap } from "@t3tools/shared/mcpApp";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";

const DOCUMENT_PROOF = "sap-document-proof";

const mocks = vi.hoisted(() => ({
  html: "",
  proof: undefined as string | undefined,
  confirmResult: true,
  confirmCalls: [] as Array<string>,
  toolCalls: [] as Array<{ readonly name: string; readonly arguments: unknown }>,
  updateModelContextCalls: [] as Array<unknown>,
  dispatchedLinks: [] as Array<unknown>,
  readOnlyByTool: {
    sap_ui_dataset_page: true,
    sap_ui_dataset_export: true,
    sap_ui_benchmark_rerun: true,
    sap_ui_confirm_publish_batch: false,
  } as Record<string, boolean>,
}));

const setup = (html: string, proof: string | null = DOCUMENT_PROOF) => {
  mocks.html = html;
  mocks.proof = proof ?? undefined;
  mocks.confirmResult = true;
  mocks.confirmCalls = [];
  mocks.toolCalls = [];
  mocks.updateModelContextCalls = [];
  mocks.dispatchedLinks = [];
};

vi.mock(import("~/confirmDialog"), () => ({
  isConfirmDialogActive: () => false,
  requestConfirmDialog: async (message: string) => {
    mocks.confirmCalls.push(message);
    return mocks.confirmResult;
  },
}));

vi.mock(import("~/sapAde/sapLinks"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    dispatchSapLink: async (parsed: unknown) => {
      mocks.dispatchedLinks.push(parsed);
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
        mocks.toolCalls.push({
          name: String(payload?.input?.name ?? ""),
          arguments: payload?.input?.arguments,
        });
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

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: `data:text/html,${encodeURIComponent(mocks.html)}`,
    ...(mocks.proof === undefined ? {} : { mcpAppDocumentProof: mocks.proof }),
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));

import { SapMcpAppFrame } from "./SapMcpAppFrame";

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
    const container = frame.parentElement!.parentElement!;
    await expect.element(container).toHaveStyle({
      height: "420px",
      borderTopWidth: "1px",
      borderLeftWidth: "1px",
    });

    const initResult = await finished;
    expect(initResult?.hostContext?.styles?.variables).toMatchObject({
      "--color-background-primary": expect.any(String),
      "--color-background-success": expect.any(String),
      "--color-text-primary": expect.any(String),
      "--font-mono": expect.any(String),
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
});
