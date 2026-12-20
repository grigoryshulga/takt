/* oxlint-disable t3code/no-mock-soup-in-tests -- Browser test isolates iframe host bridge commands, asset URLs, confirm dialogs, and sap:// dispatch without a live SAP server */
import {
  EnvironmentId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ProjectedTurnItem,
} from "@t3tools/contracts";
import { injectMcpAppDocumentBootstrap, MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import { useSyncExternalStore } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { sapMcpAppCollapseStore } from "./sapMcpAppCollapseStore";
import { SapMcpAppFrame } from "./SapMcpAppFrame";

const DOCUMENT_PROOF = "open-code-document-proof";

const mocks = vi.hoisted(() => ({
  html: "",
  proof: undefined as string | undefined,
  confirmResult: true,
  confirmCalls: [] as Array<string>,
  toolCalls: [] as Array<{ readonly name: string; readonly arguments: unknown }>,
  updateModelContextCalls: [] as Array<unknown>,
  dispatchedLinks: [] as Array<unknown>,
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
    sap_ui_confirm_publish_batch: false,
  } as Record<string, boolean>,
}));

const setup = (html: string, proof: string | null = DOCUMENT_PROOF) => {
  sapMcpAppCollapseStore.clear();
  mocks.html = html;
  mocks.proof = proof ?? undefined;
  mocks.confirmResult = true;
  mocks.confirmCalls = [];
  mocks.toolCalls = [];
  mocks.updateModelContextCalls = [];
  mocks.dispatchedLinks = [];
  mocks.assetUrlCalls = [];
  mocks.visibleTurnItems = [];
  mocks.turnItemDetailById = {};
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

describe("OpenCode 2 MCP App browser integration", () => {
  it("renders an OpenCode-shaped dynamic_tool item and runs widget tool calls with confirmation", async () => {
    setup(
      injectMcpAppDocumentBootstrap(
        `<script>
addEventListener("message", (event) => {
  if (event.data?.id === "init") {
    parent.postMessage({ initResult: event.data.result }, "*");
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }, "*");
    parent.postMessage({ jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height: 420 } }, "*");
    parent.postMessage({ jsonrpc: "2.0", id: "ro", method: "tools/call", params: { name: "sap_ui_dataset_page", arguments: { datasetId: "ds_opencode_1", page: 1, filter: "BUKRS=1000", sort: { field: "BUKRS", direction: "desc" } } } }, "*");
    parent.postMessage({ jsonrpc: "2.0", id: "ctx", method: "ui/update-model-context", params: { content: [{ type: "text", text: "filtered=10/100; sorted=BUKRS desc" }] } }, "*");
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

    const itemId = TurnItemId.make("item-opencode-mcp-app");
    const appReference = {
      attachmentId: "thread-1-11111111-1111-4111-8111-111111111111-html",
      server: "sap-ade",
      tool: "sap_dataset_query",
      resourceUri: "ui://sap-ade/data-explorer",
    } as const;
    const turnItem = {
      id: itemId,
      type: "dynamic_tool",
      toolName: "sap-ade.sap_dataset_query",
      status: "completed",
      input: { datasetId: "ds_opencode_1", showWidget: true, materialize: true },
      output: {
        [MCP_APP_OUTPUT_KEY]: appReference,
        result: {
          content: [{ type: "text", text: "ds_opencode_1 rows" }],
          // Omit inline rows so SapMcpAppFrame uses the iframe bridge instead of the native table view.
          structuredContent: { datasetId: "ds_opencode_1", rowCount: 100 },
        },
      },
    } as const;
    expect(mcpAppFromToolItem(turnItem)).toEqual(appReference);

    mocks.turnItemDetailById[itemId] = {
      item: {
        type: "dynamic_tool",
        status: "completed",
        input: turnItem.input,
        output: turnItem.output,
      },
    };

    const finished = new Promise<void>((resolve) => {
      const listener = (event: MessageEvent) => {
        if (event.data?.done) {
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
        itemId={itemId}
        revision="1"
        app={appReference}
        onSendMessage={undefined}
      />,
    );

    const frame = screen.getByTitle("SAP Data Explorer").element() as HTMLIFrameElement;
    const bodyContainer = frame.parentElement!.parentElement!;
    const outerCard = bodyContainer.parentElement!;
    await expect.element(bodyContainer).toHaveStyle({ height: "420px" });
    await expect.element(outerCard).toHaveStyle({
      borderTopWidth: "1px",
      borderLeftWidth: "1px",
    });

    await finished;
    expect(mocks.toolCalls).toEqual([
      {
        name: "sap_ui_dataset_page",
        arguments: {
          datasetId: "ds_opencode_1",
          page: 1,
          filter: "BUKRS=1000",
          sort: { field: "BUKRS", direction: "desc" },
        },
      },
      {
        name: "sap_ui_confirm_publish_batch",
        arguments: { id: "a".repeat(64) },
      },
    ]);
    expect(mocks.confirmCalls).toHaveLength(1);
    expect(mocks.confirmCalls[0]).toContain("sap_ui_confirm_publish_batch");
    expect(mocks.updateModelContextCalls).toEqual([
      expect.objectContaining({ conversationThreadId: "thread-1" }),
    ]);
  });
});
