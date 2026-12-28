// oxlint-disable effecttsgo/node-builtin-import -- Test fixture hosts a loopback HTTP MCP server.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { resolveMcpAppAttachmentPath } from "@t3tools/provider-core/server/mcpApps";
import { EMPTY_MCP_PROVIDER_SESSION_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { MCP_APP_MIME_TYPE, MCP_APP_OUTPUT_KEY } from "@t3tools/shared/mcpApp";
import { compactDynamicToolOutput, mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { OPENCODE_PROVIDER } from "../adapter.ts";
import {
  makeOpenCode2McpAppsFactory,
  openCodeMcpLocalEnvironment,
  withOpenCode2McpAppsFlag,
  type OpenCode2McpDynamicToolItemBase,
  type OpenCode2McpThreadState,
  type OpenCode2McpTurnState,
} from "./mcpApps.ts";

const OWNER_THREAD_ID = ThreadId.make("thread:owner-mcp-apps");
const CHILD_THREAD_ID = ThreadId.make("thread:child-mcp-apps");
const PROVIDER_SESSION_ID = ProviderSessionId.make("session:opencode2-mcp-apps");
const INSTANCE_ID = ProviderInstanceId.make("opencode");
const REGISTERED_PREFIX = "t3u-deadbeef";
const REGISTERED_SERVER = `${REGISTERED_PREFIX}-sap-ade`;

const makeLoopbackMcpServer = Effect.fn("test.makeOpenCode2McpAppsServer")(function* () {
  const readResourceCalls: Array<string> = [];
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Array<Buffer> = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      if (req.method === "DELETE") {
        res.writeHead(200);
        res.end();
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        readonly id?: string | number;
        readonly method?: string;
        readonly params?: Record<string, unknown>;
      };
      if (body.method === "notifications/initialized") {
        res.writeHead(202);
        res.end();
        return;
      }
      let result: unknown = {};
      if (body.method === "initialize") {
        result = {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: "sap-ade-test", version: "1.0.0" },
        };
      } else if (body.method === "tools/list") {
        result = {
          tools: [
            {
              name: "sap_dataset_query",
              description: "Query dataset",
              inputSchema: { type: "object" },
              _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
            },
            {
              name: "sap_table_data",
              description: "Preview table",
              inputSchema: { type: "object" },
              _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
            },
          ],
        };
      } else if (body.method === "resources/read") {
        const uri = String(body.params?.uri ?? "");
        readResourceCalls.push(uri);
        result = {
          contents: [
            {
              uri,
              mimeType: MCP_APP_MIME_TYPE,
              text: `<!doctype html><html><body><h1>${uri}</h1></body></html>`,
            },
          ],
        };
      }
      res.writeHead(200, {
        "content-type": "application/json",
        "mcp-session-id": "test-session",
      });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
    });
  });

  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(0, "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );

  const address = server.address() as NodeNet.AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    readResourceCalls,
  };
});

const makeProviderThread = (
  appThreadId: ThreadId,
  now: DateTime.Utc,
): OrchestrationV2ProviderThread => ({
  id: ProviderThreadId.make(`provider-thread:${appThreadId}`),
  driver: OPENCODE_PROVIDER,
  providerInstanceId: INSTANCE_ID,
  providerSessionId: PROVIDER_SESSION_ID,
  appThreadId,
  ownerNodeId: null,
  nativeThreadRef: {
    driver: OPENCODE_PROVIDER,
    nativeId: `ses_${appThreadId}`,
    strength: "strong",
  },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
});

const makeItemBase = (
  state: OpenCode2McpThreadState,
  turn: OpenCode2McpTurnState,
  nativeId: string,
  status: OrchestrationV2TurnItem["status"],
  startedAt: DateTime.Utc,
  completedAt: DateTime.Utc | null,
  updatedAt: DateTime.Utc,
): OpenCode2McpDynamicToolItemBase => ({
  id: TurnItemId.make(`item:${nativeId}`),
  threadId: turn.input.threadId,
  runId: RunId.make("run:test"),
  nodeId: NodeId.make(`node:${nativeId}`),
  providerThreadId: state.providerThread.id,
  providerTurnId: ProviderTurnId.make("turn:test"),
  nativeItemRef: { driver: OPENCODE_PROVIDER, nativeId, strength: "strong" },
  parentItemId: null,
  ordinal: 1,
  status,
  title: null,
  startedAt,
  completedAt,
  updatedAt,
});

describe("OpenCode2 MCP Apps isolated adapter helpers", () => {
  it("normalizes OPENCODE_FLAGS with mcp_apps without duplicating trailing flag", () => {
    assert.equal(withOpenCode2McpAppsFlag(undefined), "mcp_apps");
    assert.equal(withOpenCode2McpAppsFlag(""), "mcp_apps");
    assert.equal(withOpenCode2McpAppsFlag("   "), "mcp_apps");
    assert.equal(withOpenCode2McpAppsFlag("experimental.foo"), "experimental.foo,mcp_apps");
    assert.equal(withOpenCode2McpAppsFlag("mcp_apps"), "mcp_apps");
    assert.equal(
      withOpenCode2McpAppsFlag("experimental.foo,mcp_apps"),
      "experimental.foo,mcp_apps",
    );
    assert.equal(
      withOpenCode2McpAppsFlag("experimental.foo, mcp_apps "),
      "experimental.foo, mcp_apps",
    );
  });

  it("builds local stdio MCP environment with current T3CODE_THREAD_ID override", () => {
    const env = openCodeMcpLocalEnvironment(
      [
        { name: "SAP_ADE_CLIENT", value: "100", sensitive: false },
        { name: "T3CODE_THREAD_ID", value: "stale-thread", sensitive: false },
      ],
      OWNER_THREAD_ID,
    );
    assert.deepEqual(env, {
      SAP_ADE_CLIENT: "100",
      T3CODE_THREAD_ID: OWNER_THREAD_ID,
    });
  });

  it.effect(
    "isolates direct capture, subagent owner routing, Code Mode nesting, and per-turn dedupe",
    () =>
      Effect.gen(function* () {
        const host = yield* ProviderHost.ProviderHost;
        const attachmentsDir = host.paths.attachmentsDir;
        const mcpServer = yield* makeLoopbackMcpServer();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* Effect.addFinalizer(() => mcpSessions.clear(OWNER_THREAD_ID));
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make("env:test"),
          threadId: OWNER_THREAD_ID,
          providerSessionId: PROVIDER_SESSION_ID,
          providerInstanceId: INSTANCE_ID,
          endpoint: "http://t3.invalid/mcp",
          authorizationHeader: "Bearer t3",
          browserToolsAvailable: false,
          tools: {
            ...EMPTY_MCP_PROVIDER_SESSION_TOOLS,
            servers: [
              {
                name: "sap-ade",
                transport: { type: "http", url: mcpServer.url, headers: [] },
              },
            ],
          },
        });

        const now = yield* DateTime.now;
        const ownerState: OpenCode2McpThreadState = {
          providerThread: makeProviderThread(OWNER_THREAD_ID, now),
          directory: "/work/owner",
        };
        const childState: OpenCode2McpThreadState = {
          providerThread: makeProviderThread(CHILD_THREAD_ID, now),
          directory: "/work/child",
        };
        const threads = new Map<string, OpenCode2McpThreadState>([
          ["ses_owner", ownerState],
          ["ses_child", childState],
        ]);
        const emittedEvents: Array<ProviderAdapter.ProviderAdapterEvent> = [];
        const emittedNodes: Array<{
          readonly nativeId: string;
          readonly kind: OrchestrationV2ExecutionNode["kind"];
          readonly status: OrchestrationV2ExecutionNode["status"];
        }> = [];

        const factory = yield* makeOpenCode2McpAppsFactory(OPENCODE_PROVIDER, () =>
          Effect.succeed(REGISTERED_PREFIX),
        );

        const sessionHandle = yield* factory.openSession({
          threads,
          defaultCwd: "/work/fallback",
          emit: (event) =>
            Effect.sync(() => {
              emittedEvents.push(event);
            }),
          emitNode: (_state, _turn, nativeId, kind, status) =>
            Effect.sync(() => {
              emittedNodes.push({ nativeId, kind, status });
            }),
          itemBase: makeItemBase,
        });

        // 1. Subagent direct tool call resolves MCP session via ownerThreadId.
        const childTurn: OpenCode2McpTurnState = { input: { threadId: CHILD_THREAD_ID } };
        const directItem: OrchestrationV2TurnItem = {
          ...makeItemBase(childState, childTurn, "call-subagent", "completed", now, now, now),
          type: "dynamic_tool",
          toolName: `${REGISTERED_SERVER}_sap_dataset_query`,
          input: { showWidget: true, materialize: true },
          output: "rows",
        };
        yield* sessionHandle.emitToolItems(childState, childTurn, directItem, {
          tool: {
            name: `${REGISTERED_SERVER}_sap_dataset_query`,
            input: { showWidget: true, materialize: true },
          },
          nativeId: "call-subagent",
          ownerThreadId: OWNER_THREAD_ID,
          result: {
            output: "rows",
            metadata: {
              mcpApp: {
                server: REGISTERED_SERVER,
                resourceUri: "ui://sap-ade/data-explorer",
                content: [{ type: "text", text: "rows" }],
                structuredContent: { datasetId: "ds_1" },
                meta: {},
              },
            },
          },
        });

        assert.equal(emittedEvents.length, 1);
        const directEvent = emittedEvents[0]!;
        assert.equal(directEvent.type, "turn_item.updated");
        if (
          directEvent.type === "turn_item.updated" &&
          directEvent.turnItem.type === "dynamic_tool"
        ) {
          const appRef = mcpAppFromToolItem(directEvent.turnItem);
          assert.equal(appRef?.server, "sap-ade");
          assert.equal(appRef?.tool, "sap_dataset_query");
          assert.equal(appRef?.resourceUri, "ui://sap-ade/data-explorer");
          assert.isNotNull(
            resolveMcpAppAttachmentPath({ attachmentsDir, attachmentId: appRef!.attachmentId }),
          );
        } else {
          assert.fail("Expected dynamic_tool turn_item.updated event");
        }

        // 2. Running or failed execute does not emit nested Code Mode apps.
        const ownerTurn: OpenCode2McpTurnState = { input: { threadId: OWNER_THREAD_ID } };
        const failedExecuteItem: OrchestrationV2TurnItem = {
          ...makeItemBase(ownerState, ownerTurn, "call-exec-fail", "failed", now, now, now),
          type: "dynamic_tool",
          toolName: "execute",
          input: { code: "run()" },
          output: JSON.stringify({
            [MCP_APP_OUTPUT_KEY]: {
              attachmentId: "forged",
              server: "sap-ade",
              tool: "sap_table_data",
              resourceUri: "ui://sap-ade/table-preview",
            },
          }),
        };
        yield* sessionHandle.emitToolItems(ownerState, ownerTurn, failedExecuteItem, {
          tool: { name: "execute", input: { code: "run()" } },
          nativeId: "call-exec-fail",
          ownerThreadId: OWNER_THREAD_ID,
          result: {
            output: "err",
            metadata: {
              toolCalls: [
                {
                  tool: `${REGISTERED_SERVER}.sap_table_data`,
                  status: "completed",
                  input: { showWidget: true },
                },
              ],
            },
          },
        });
        assert.equal(emittedNodes.length, 0);
        const failedEvent = emittedEvents[1]!;
        assert.equal(failedEvent.type, "turn_item.updated");
        if (
          failedEvent.type === "turn_item.updated" &&
          failedEvent.turnItem.type === "dynamic_tool"
        ) {
          assert.isUndefined(
            compactDynamicToolOutput(failedEvent.turnItem.output)?.[MCP_APP_OUTPUT_KEY],
          );
        }

        // 3. Completed execute emits nested apps and deduplicates replay within the same turn,
        // while a fresh turn object captures independently.
        const executeItem: OrchestrationV2TurnItem = {
          ...makeItemBase(ownerState, ownerTurn, "call-exec", "completed", now, now, now),
          type: "dynamic_tool",
          toolName: "execute",
          input: { code: "run()" },
          output: "ok",
        };
        const executeContext = {
          tool: { name: "execute", input: { code: "run()" } },
          nativeId: "call-exec",
          ownerThreadId: OWNER_THREAD_ID,
          result: {
            output: "ok",
            metadata: {
              toolCalls: [
                {
                  tool: `${REGISTERED_SERVER}.sap_table_data`,
                  status: "completed",
                  input: { showWidget: true },
                },
              ],
            },
          },
        };
        yield* sessionHandle.emitToolItems(ownerState, ownerTurn, executeItem, executeContext);
        yield* sessionHandle.emitToolItems(ownerState, ownerTurn, executeItem, executeContext);
        assert.deepEqual(emittedNodes, [
          { nativeId: "call-exec:mcpApp:0", kind: "tool_call", status: "completed" },
        ]);

        const nextTurn: OpenCode2McpTurnState = { input: { threadId: OWNER_THREAD_ID } };
        yield* sessionHandle.emitToolItems(ownerState, nextTurn, executeItem, executeContext);
        assert.equal(emittedNodes.length, 2);
        assert.equal(mcpServer.readResourceCalls.length, 3);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            McpProviderSessions.layer,
            TestProviderHost.layer({ cwd: "/work/default" }).pipe(
              Layer.provide(NodeServices.layer),
            ),
            NodeServices.layer,
          ),
        ),
      ),
  );
});
