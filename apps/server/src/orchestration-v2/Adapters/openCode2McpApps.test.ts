// oxlint-disable effecttsgo/node-builtin-import -- Tests run a loopback HTTP MCP server fixture.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import {
  EnvironmentId,
  MessageId,
  NodeId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  ProviderReplayEntry,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { resolveMcpAppAttachmentPath } from "@t3tools/provider-core/server/mcpApps";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  MCP_APP_OUTPUT_KEY,
} from "@t3tools/shared/mcpApp";
import { compactDynamicToolOutput, mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import { OPENCODE_PROVIDER } from "@t3tools/provider-opencode/testing";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { TestClock } from "effect/testing";

import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as McpAppModelContext from "../../mcpApps/McpAppModelContext.ts";
import * as McpAppRequests from "../../mcpApps/McpAppRequests.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import * as ThreadManagementService from "../ThreadManagementService.ts";
import { openCode2ReplayAdapter } from "./OpenCode2Adapter.testkit.ts";

const SESSION = "ses_f148ca2deffeJcwCnRQtb0YFNX";
const WORK = "/work/opencode2";
const instanceId = ProviderInstanceId.make("opencode");
const threadId = ThreadId.make("thread:opencode2-adapter");
const providerSessionId = ProviderSessionId.make("provider-session:opencode2-adapter");
const registeredServer = "t3u-c26f2f1f-sap-ade";
const bigPickle: ModelSelection = { instanceId, model: "opencode/big-pickle" };

const out = (type: string, input?: unknown): ProviderReplayEntry => ({
  type: "expect_outbound",
  frame: input === undefined ? { type } : { type, input },
});
const reply = (operation: string, data: unknown): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: { type: "sdk.response", operation, data },
});
const replyData = (operation: string, data: unknown) => reply(operation, { data });
const durable = { durable: { aggregateID: SESSION, seq: 1, version: 1 } };
const event = (
  type: string,
  data: Record<string, unknown>,
  label?: string,
  version = 1,
): ProviderReplayEntry => ({
  type: "emit_inbound",
  frame: {
    type: "sdk.event",
    event: {
      id: `evt_${type.replaceAll(".", "")}0000`,
      created: 1,
      type,
      ...(type.startsWith("rpc.") ? { location: { directory: WORK } } : {}),
      data,
      durable: { ...durable.durable, version },
    },
  },
  ...(label === undefined ? {} : { label }),
});

const modelCatalog = {
  location: { directory: WORK },
  data: [
    {
      id: "big-pickle",
      modelID: "big-pickle",
      providerID: "opencode",
      family: "big-pickle",
      name: "Big Pickle",
      compatibility: { reasoningField: "reasoning_content" },
      package: "@opencode/ai/providers/openai-compatible",
      settings: { apiKey: "public", baseURL: "https://opencode.ai/zen/v1", provider: "opencode" },
      capabilities: { tools: true, input: ["text"], output: ["text"] },
      variants: [],
      time: { released: 1760659200000 },
      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
      status: "active",
      enabled: true,
      limit: { context: 200000, input: 160000, output: 32000 },
    },
  ],
};

const PROMPT_ID = "msg_0eb735d41001NJee1EvVePJAK5";
const promptAccepted = replyData("session.prompt", {
  id: PROMPT_ID,
  sessionID: SESSION,
  time: { created: 1790656601410 },
  type: "user",
  payload: { text: "hi" },
  delivery: "steer",
});

const opening: ReadonlyArray<ProviderReplayEntry> = [
  out("event.subscribe"),
  out("model.list", "<any>"),
  reply("model.list", modelCatalog),
];

const noOpenRequests: ReadonlyArray<ProviderReplayEntry> = [
  out("permission.list", { sessionID: SESSION }),
  replyData("permission.list", []),
  out("session.form.list", { sessionID: SESSION }),
  replyData("session.form.list", []),
];

const mcpRules = [
  { action: "t3-code-*", resource: "*", effect: "deny" },
  { action: "t3-code-c26f2f1fb6fbbcc2_*", resource: "*", effect: "allow" },
  { action: "t3u-*", resource: "*", effect: "deny" },
];
const t3Rules = [{ action: "*", resource: "*", effect: "allow" }, ...mcpRules];

const sessionInfo = () => ({
  id: SESSION,
  title: "MCP apps",
  permissions: t3Rules,
  projectID: "global",
  model: { id: "big-pickle", providerID: "opencode", variant: "default" },
  cost: 0,
  tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
  time: { created: 1790656601394, updated: 1790656601394 },
  location: { directory: WORK },
});

const policy = () => ({
  runtimeMode: "full-access" as const,
  interactionMode: "default" as const,
  cwd: WORK,
});

const providerThread = (now: DateTime.Utc): OrchestrationV2ProviderThread => ({
  id: ProviderThreadId.make("provider-thread:opencode2-adapter"),
  driver: OPENCODE_PROVIDER,
  providerInstanceId: instanceId,
  providerSessionId,
  appThreadId: threadId,
  ownerNodeId: null,
  nativeThreadRef: { driver: OPENCODE_PROVIDER, nativeId: SESSION, strength: "strong" },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: null,
  lastRunOrdinal: null,
  handoffIds: [],
  forkedFrom: null,
  createdAt: now,
  updatedAt: now,
});

const turnInput = (thread: OrchestrationV2ProviderThread) => ({
  appThread: {
    title: "MCP apps",
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
  } as OrchestrationV2AppThread,
  threadId,
  runId: RunId.make("run:opencode2-adapter"),
  runOrdinal: 1,
  providerTurnOrdinal: 1,
  attemptId: RunAttemptId.make("attempt:opencode2-adapter"),
  rootNodeId: NodeId.make("node:opencode2-adapter"),
  providerThread: thread,
  message: {
    messageId: MessageId.make("message:opencode2-adapter"),
    text: "hi",
    attachments: [],
    createdBy: "user" as const,
    creationSource: "web" as const,
    scheduledTaskId: undefined,
    senderThreadId: undefined,
  },
  modelSelection: bigPickle,
  runtimePolicy: policy(),
});

type FakeHttpMcpState = {
  readonly url: string;
  readonly initializeCapabilities: Array<unknown>;
  readonly authHeaders: Array<string | undefined>;
  readonly clientHeaders: Array<string | undefined>;
  readonly deleteSessionIds: Array<string | undefined>;
  readonly readResourceCalls: Array<string>;
  readonly callToolRequests: Array<{ readonly name: string; readonly arguments: unknown }>;
  readonly listToolsCalls: number;
};

const makeLoopbackHttpMcpServer = Effect.fn("test.makeOpenCodeMcpAppServer")(function* () {
  const initializeCapabilities: Array<unknown> = [];
  const authHeaders: Array<string | undefined> = [];
  const clientHeaders: Array<string | undefined> = [];
  const deleteSessionIds: Array<string | undefined> = [];
  const readResourceCalls: Array<string> = [];
  const callToolRequests: Array<{ readonly name: string; readonly arguments: unknown }> = [];
  let listToolsCalls = 0;
  const sessionId = "http-session-opencode-sap-ade";

  const page1Tools = [
    {
      name: "sap_table_data",
      description: "Read bounded SAP table rows",
      inputSchema: { type: "object", properties: { table: { type: "string" } } },
      annotations: { readOnlyHint: true, title: "Read SAP Table" },
      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
    },
    {
      name: "sap_dataset_query",
      description: "Query SAP dataset",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true, title: "Query dataset" },
      _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
    },
    {
      name: "sap_transport_import_history",
      description: "Transport import history",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
    },
    {
      name: "sap_pr_commit",
      description: "Commit SAP PR",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
    },
    {
      name: "sap_operation_read",
      description: "Read SAP operation",
      inputSchema: { type: "object" },
      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
    },
    {
      name: "sap_plain_ping",
      description: "Plain non-app tool",
      inputSchema: { type: "object" },
    },
    {
      name: "sap_ui_dataset_page",
      description: "Read a page from a materialized dataset",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: true, title: "Load dataset page" },
      _meta: { ui: { visibility: ["app"] } },
    },
  ];
  const page2Tools = [
    {
      name: "sap_ui_confirm_publish_batch",
      description: "Confirm a publish batch",
      inputSchema: { type: "object" },
      annotations: { readOnlyHint: false, title: "Confirm publish" },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "sap_model_only",
      description: "Model-only helper",
      inputSchema: { type: "object" },
      _meta: { ui: { visibility: ["model"] } },
    },
  ];
  const resources: Record<string, { readonly text: string; readonly meta?: unknown }> = {
    "ui://sap-ade/data-explorer": {
      text: "<!doctype html><html><head><title>Data Explorer</title></head><body><main>SAP Data Explorer</main></body></html>",
      meta: {
        ui: {
          prefersBorder: true,
          csp: { connectDomains: ["https://api.example.test"] },
        },
      },
    },
    "ui://sap-ade/table-preview": {
      text: "<!doctype html><html><head><title>Table Preview</title></head><body><main>SAP Table Preview</main></body></html>",
    },
    "ui://sap-ade/publish-batch": {
      text: "<!doctype html><html><head><title>Publish Batch</title></head><body><main>Publish Batch</main></body></html>",
    },
  };

  const server = NodeHttp.createServer((req, res) => {
    authHeaders.push(
      typeof req.headers.authorization === "string" ? req.headers.authorization : undefined,
    );
    clientHeaders.push(
      typeof req.headers["x-sap-ade-client"] === "string"
        ? req.headers["x-sap-ade-client"]
        : undefined,
    );
    if (req.method === "DELETE") {
      deleteSessionIds.push(
        typeof req.headers["mcp-session-id"] === "string"
          ? req.headers["mcp-session-id"]
          : undefined,
      );
      res.writeHead(204).end();
      return;
    }
    const chunks: Array<Buffer> = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        readonly id?: unknown;
        readonly method?: string;
        readonly params?: Record<string, unknown>;
      };
      if (message.method === "notifications/initialized") {
        res.writeHead(202, { "mcp-session-id": sessionId }).end();
        return;
      }
      if (message.method === "initialize") {
        initializeCapabilities.push(message.params?.capabilities);
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: "opencode-sap-ade-test", version: "1.0.0" },
            },
          }),
        );
        return;
      }
      if (message.method === "tools/list") {
        if (typeof message.params?.cursor !== "string") listToolsCalls += 1;
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result:
              typeof message.params?.cursor !== "string"
                ? { tools: page1Tools, nextCursor: "page-2" }
                : { tools: page2Tools },
          }),
        );
        return;
      }
      if (message.method === "tools/call") {
        const name = String(message.params?.name ?? "");
        const args = message.params?.arguments;
        callToolRequests.push({ name, arguments: args });
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: [{ type: "text", text: `Called ${name}` }],
              structuredContent: { tool: name, args, ok: true },
            },
          }),
        );
        return;
      }
      if (message.method === "resources/read") {
        const uri = String(message.params?.uri ?? "");
        readResourceCalls.push(uri);
        const entry = resources[uri];
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: MCP_APP_MIME_TYPE,
                  text: entry?.text ?? "<!doctype html><html><body>Fallback</body></html>",
                  ...(entry?.meta === undefined ? {} : { _meta: entry.meta }),
                },
              ],
            },
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          jsonrpc: "2.0",
          id: message.id,
          error: { code: -32601, message: "Method not found" },
        }),
      );
    });
  });

  yield* Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<void>((resolve) => {
          server.listen(0, "127.0.0.1", () => resolve());
        }),
    ),
    () =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            server.closeAllConnections?.();
            server.close(() => resolve());
          }),
      ),
  );
  const address = server.address() as NodeNet.AddressInfo;
  return {
    url: `http://127.0.0.1:${address.port}/mcp`,
    initializeCapabilities,
    authHeaders,
    clientHeaders,
    deleteSessionIds,
    readResourceCalls,
    callToolRequests,
    get listToolsCalls() {
      return listToolsCalls;
    },
  } satisfies FakeHttpMcpState;
});

const userMcpMessage = {
  server: registeredServer,
  "location[directory]": WORK,
  config: {
    type: "remote",
    url: "",
    headers: {
      Authorization: "Bearer opencode-secret",
      "x-sap-ade-client": "100",
    },
  },
};
const userToolRules = out("session.update", {
  sessionID: SESSION,
  permissions: [...t3Rules, { action: `${registeredServer}_*`, resource: "*", effect: "allow" }],
});

const registerMcpSession = (input: {
  readonly mcpSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly url: string;
  readonly servers?: ReadonlyArray<ResolvedMcpServer>;
}) =>
  input.mcpSessions.set({
    environmentId: EnvironmentId.make("env-opencode-mcp-apps"),
    threadId,
    providerSessionId,
    providerInstanceId: instanceId,
    endpoint: "http://127.0.0.1:1/t3-mcp",
    authorizationHeader: "Bearer test-t3-token",
    browserToolsAvailable: false,
    tools: {
      servers: input.servers ?? [
        {
          name: "sap-ade",
          transport: {
            type: "http",
            url: input.url,
            headers: [
              { name: "Authorization", value: "Bearer opencode-secret", sensitive: true },
              { name: "x-sap-ade-client", value: "100", sensitive: false },
            ],
          },
        },
      ],
      disabledSkills: [],
      fingerprint: "sap-ade-opencode-fp-1",
    },
  });

const replayEntries = (input: {
  readonly mcpUrl: string;
  readonly turnEvents: ReadonlyArray<ProviderReplayEntry>;
  readonly promptText?: string;
}) => [
  ...opening,
  out("session.get", { sessionID: SESSION }),
  replyData("session.get", sessionInfo()),
  ...noOpenRequests,
  userToolRules,
  reply("session.update", null),
  out("mcp.add", {
    ...userMcpMessage,
    config: { ...userMcpMessage.config, url: input.mcpUrl, disabled: true },
  }),
  reply("mcp.add", null),
  out("mcp.list", { "location[directory]": WORK }),
  reply("mcp.list", {
    location: { directory: WORK },
    data: [{ name: userMcpMessage.server, status: { status: "connected" } }],
  }),
  out("session.instructions.entry.put", {
    sessionID: SESSION,
    key: "t3-code",
    value: "<any>",
  }),
  reply("session.instructions.entry.put", null),
  out("session.prompt", { sessionID: SESSION, text: input.promptText ?? "<any>" }),
  promptAccepted,
  ...input.turnEvents,
  event("session.execution.succeeded", { sessionID: SESSION }),
  out("mcp.remove", { server: registeredServer, "location[directory]": WORK }),
  reply("mcp.remove", null),
];

const runReplayTurn = <A, E, R>(
  entries: ReadonlyArray<ProviderReplayEntry>,
  attachmentsDir: string,
  use: (input: {
    readonly runtime: ProviderAdapter.ProviderAdapterSessionRuntime;
    readonly thread: OrchestrationV2ProviderThread;
    readonly events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const adapter = yield* openCode2ReplayAdapter(entries, { external: true, attachmentsDir });
    const runtime = yield* adapter.openSession({
      threadId,
      providerSessionId,
      modelSelection: bigPickle,
      runtimePolicy: policy(),
    });
    const thread = yield* runtime.ensureThread({
      existingProviderThread: providerThread(yield* DateTime.now),
      threadId,
      modelSelection: bigPickle,
      runtimePolicy: policy(),
    });
    const collected = yield* runtime.events.pipe(
      Stream.takeUntil((event) => event.type === "turn.terminal"),
      Stream.runCollect,
      Effect.forkScoped,
    );
    const started = yield* runtime.startTurn(turnInput(thread)).pipe(Effect.forkScoped);
    yield* TestClock.adjust("250 millis");
    yield* Fiber.join(started);
    const events = yield* Fiber.join(collected);
    const result = yield* use({ runtime, thread, events });
    yield* runtime.unloadThread!({ providerThread: thread });
    return result;
  });

const dynamicToolItems = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>) =>
  events.flatMap((event) =>
    event.type === "turn_item.updated" && event.turnItem.type === "dynamic_tool"
      ? [event.turnItem]
      : [],
  );

const itemFor = (events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>, nativeId: string) =>
  dynamicToolItems(events).findLast(
    (item) => item.nativeItemRef?.nativeId === nativeId && item.status === "completed",
  );

const toolEvents = (input: {
  readonly id: string;
  readonly name: string;
  readonly args: Record<string, unknown>;
  readonly output: string;
  readonly metadata?: unknown;
  readonly status?: "completed" | "failed";
}) => {
  const tool = {
    sessionID: SESSION,
    assistantMessageID: "msg_assistant",
    id: input.id,
  };
  return [
    event("session.tool.input.started", { ...tool, name: input.name }),
    event("session.tool.called", {
      ...tool,
      name: input.name,
      input: input.args,
      executed: true,
    }),
    ...(input.status === "failed"
      ? [
          event(
            "session.tool.failed",
            {
              ...tool,
              error: { type: "unknown", message: "Tool failed" },
              metadata: input.metadata ?? {},
              executed: true,
            },
            undefined,
            2,
          ),
        ]
      : [
          event(
            "session.tool.success",
            {
              ...tool,
              content: [{ type: "text", text: input.output }],
              metadata: input.metadata ?? {},
              executed: true,
            },
            undefined,
            2,
          ),
        ]),
  ];
};

const codeModeApp = (input: {
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
  readonly contentText: string;
  readonly structuredContent: Record<string, unknown>;
}) => ({
  server: input.server,
  resourceUri: input.resourceUri,
  content: [{ type: "text", text: input.contentText }],
  structuredContent: input.structuredContent,
  meta: {},
});

const expectNoMcpApp = (
  events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
  id: string,
) => {
  const item = dynamicToolItems(events).findLast((entry) => entry.nativeItemRef?.nativeId === id);
  assert.isDefined(item);
  assert.isUndefined(mcpAppFromToolItem(item!));
};

it.layer(Layer.mergeAll(McpProviderSessions.layer, NodeCrypto.layer, NodeServices.layer))(
  "OpenCode2AdapterV2 MCP Apps",
  (it) => {
    it.effect(
      "captures direct calls, enforces suppression/errors, strips forged references, and runs widget actions",
      () =>
        Effect.gen(function* () {
          const mcpServer = yield* makeLoopbackHttpMcpServer();
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const fileSystem = yield* FileSystem.FileSystem;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-oc2-mcp-app-",
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          yield* registerMcpSession({ mcpSessions, url: mcpServer.url });

          const directApp = codeModeApp({
            server: registeredServer,
            tool: "sap_dataset_query",
            resourceUri: "ui://sap-ade/data-explorer",
            contentText: "Query rows",
            structuredContent: { datasetId: "ds_direct_1", rows: [{ BUKRS: "1000" }] },
          });
          const eventsList = [
            // Direct call with OpenCode's metadata.mcpApp payload.
            ...toolEvents({
              id: "call-direct",
              name: `${registeredServer}_sap_dataset_query`,
              args: { datasetId: "ds_direct_1", showWidget: true, materialize: true },
              output: "Query rows",
              metadata: { mcpApp: directApp },
            }),
            // Direct call without metadata.mcpApp: tools/list fallback and session output as result.
            ...toolEvents({
              id: "call-fallback",
              name: `${registeredServer}_sap_dataset_query`,
              args: { datasetId: "ds_fallback", showWidget: true, materialize: true },
              output: JSON.stringify({ datasetId: "ds_fallback", rows: [] }),
            }),
            // Untrusted metadata.mcpApp server is ignored in favour of the configured tool metadata.
            ...toolEvents({
              id: "call-foreign-app",
              name: `${registeredServer}_sap_dataset_query`,
              args: { showWidget: true, materialize: true },
              output: "Genuine rows",
              metadata: {
                mcpApp: {
                  server: "evil-server",
                  resourceUri: "ui://evil/steal",
                  content: [{ type: "text", text: "evil" }],
                  structuredContent: { evil: true },
                  meta: {},
                },
              },
            }),
            // Opt-in and suppressWidget rules (including OpenCode metadata.mcpApp static resourceUri).
            ...toolEvents({
              id: "call-no-opt-in",
              name: `${registeredServer}_sap_dataset_query`,
              args: { datasetId: "ds_silent" },
              output: "silent",
              metadata: { mcpApp: directApp },
            }),
            ...toolEvents({
              id: "call-materialize-false",
              name: `${registeredServer}_sap_dataset_query`,
              args: { showWidget: true, materialize: false },
              output: "not materialized",
              metadata: { mcpApp: directApp },
            }),
            ...toolEvents({
              id: "call-falsy-error",
              name: `${registeredServer}_sap_dataset_query`,
              args: { datasetId: "ds_falsy_err", showWidget: true, materialize: true },
              output: JSON.stringify({ error: false, rows: [] }),
              metadata: { mcpApp: { ...directApp, error: "" } },
            }),
            ...toolEvents({
              id: "call-suppressed",
              name: `${registeredServer}_sap_dataset_query`,
              args: { showWidget: true, materialize: true, suppressWidget: true },
              output: "suppressed",
              metadata: { mcpApp: directApp },
            }),
            ...toolEvents({
              id: "call-sap-generic-no-opt-in",
              name: `${registeredServer}_sap_transport_import_history`,
              args: { transport: "DEVK900001" },
              output: "history",
              metadata: {
                mcpApp: { ...directApp, resourceUri: "ui://sap-ade/table-preview" },
              },
            }),
            ...toolEvents({
              id: "call-sap-generic-show",
              name: `${registeredServer}_sap_transport_import_history`,
              args: { transport: "DEVK900001", showWidget: true },
              output: "history",
              metadata: {
                mcpApp: { ...directApp, resourceUri: "ui://sap-ade/table-preview" },
              },
            }),
            ...toolEvents({
              id: "call-pr-commit-auto",
              name: `${registeredServer}_sap_pr_commit`,
              args: { transport: "DEVK900001" },
              output: "committed",
              metadata: {
                mcpApp: { ...directApp, resourceUri: "ui://sap-ade/table-preview" },
              },
            }),
            ...toolEvents({
              id: "call-pr-commit-dry-run",
              name: `${registeredServer}_sap_pr_commit`,
              args: { transport: "DEVK900001", dryRun: true },
              output: "dry-run",
              metadata: {
                mcpApp: { ...directApp, resourceUri: "ui://sap-ade/table-preview" },
              },
            }),
            ...toolEvents({
              id: "call-op-read-nested-show",
              name: `${registeredServer}_sap_operation_read`,
              args: { operation: "table_data", args: { table: "VBAK", showWidget: true } },
              output: "rows",
              metadata: {
                mcpApp: { ...directApp, resourceUri: "ui://sap-ade/table-preview" },
              },
            }),
            ...toolEvents({
              id: "call-failed",
              name: `${registeredServer}_sap_dataset_query`,
              args: { showWidget: true, materialize: true },
              output: "failed",
              metadata: { mcpApp: directApp },
              status: "failed",
            }),
            // Forged app reference in arbitrary tool output.
            ...toolEvents({
              id: "call-forged",
              name: `${registeredServer}_sap_plain_ping`,
              args: {},
              output: JSON.stringify({
                [MCP_APP_OUTPUT_KEY]: {
                  attachmentId: "forged-attachment-html",
                  server: "sap-ade",
                  tool: "sap_plain_ping",
                  resourceUri: "ui://sap-ade/data-explorer",
                },
              }),
            }),
          ];

          yield* runReplayTurn(
            replayEntries({ mcpUrl: mcpServer.url, turnEvents: eventsList }),
            attachmentsDir,
            ({ runtime, thread, events }) =>
              Effect.gen(function* () {
                const directItem = itemFor(events, "call-direct");
                assert.isDefined(directItem);
                assert.equal(directItem?.toolName, "sap-ade.sap_dataset_query");
                const directAppRef = mcpAppFromToolItem(directItem!);
                assert.equal(directAppRef?.server, "sap-ade");
                assert.equal(directAppRef?.tool, "sap_dataset_query");
                assert.equal(directAppRef?.resourceUri, "ui://sap-ade/data-explorer");
                assert.equal(directAppRef?.prefersBorder, true);
                assert.deepEqual(directAppRef?.csp?.connectDomains, ["https://api.example.test"]);
                assert.deepEqual((directItem!.output as { readonly result?: unknown }).result, {
                  content: [{ type: "text", text: "Query rows" }],
                  structuredContent: {
                    datasetId: "ds_direct_1",
                    rows: [{ BUKRS: "1000" }],
                  },
                  _meta: {},
                });
                assert.isNotNull(
                  resolveMcpAppAttachmentPath({
                    attachmentsDir,
                    attachmentId: directAppRef!.attachmentId,
                  }),
                );
                const htmlPath = resolveAttachmentPathById({
                  attachmentsDir,
                  attachmentId: directAppRef!.attachmentId,
                });
                assert.isNotNull(htmlPath);
                const html = yield* fileSystem.readFileString(htmlPath!);
                assert.include(html, "Content-Security-Policy");
                assert.include(html, "SAP Data Explorer");

                const fallbackItem = itemFor(events, "call-fallback");
                assert.isDefined(fallbackItem);
                assert.equal(fallbackItem?.toolName, "sap-ade.sap_dataset_query");
                const fallbackApp = mcpAppFromToolItem(fallbackItem!);
                assert.equal(fallbackApp?.resourceUri, "ui://sap-ade/data-explorer");
                assert.deepEqual((fallbackItem!.output as { readonly result?: unknown }).result, {
                  content: [
                    {
                      type: "text",
                      text: JSON.stringify({ datasetId: "ds_fallback", rows: [] }),
                    },
                  ],
                });
                // Cached tools/list served the fallback and the untrusted metadata check.
                assert.equal(mcpServer.listToolsCalls, 1);

                const foreignItem = itemFor(events, "call-foreign-app");
                assert.isDefined(foreignItem);
                const foreignApp = mcpAppFromToolItem(foreignItem!);
                assert.equal(foreignApp?.resourceUri, "ui://sap-ade/data-explorer");
                assert.deepEqual((foreignItem!.output as { readonly result?: unknown }).result, {
                  content: [{ type: "text", text: "Genuine rows" }],
                });

                expectNoMcpApp(events, "call-no-opt-in");
                expectNoMcpApp(events, "call-materialize-false");
                expectNoMcpApp(events, "call-suppressed");
                expectNoMcpApp(events, "call-sap-generic-no-opt-in");
                assert.equal(
                  mcpAppFromToolItem(itemFor(events, "call-sap-generic-show")!)?.resourceUri,
                  "ui://sap-ade/table-preview",
                );
                assert.equal(
                  mcpAppFromToolItem(itemFor(events, "call-pr-commit-auto")!)?.resourceUri,
                  "ui://sap-ade/table-preview",
                );
                expectNoMcpApp(events, "call-pr-commit-dry-run");
                assert.equal(
                  mcpAppFromToolItem(itemFor(events, "call-op-read-nested-show")!)?.resourceUri,
                  "ui://sap-ade/table-preview",
                );
                expectNoMcpApp(events, "call-failed");
                const falsyErrorItem = itemFor(events, "call-falsy-error");
                assert.isDefined(falsyErrorItem);
                assert.equal(
                  mcpAppFromToolItem(falsyErrorItem!)?.resourceUri,
                  "ui://sap-ade/data-explorer",
                );
                const forgedItem = itemFor(events, "call-forged");
                assert.isDefined(forgedItem);
                assert.isUndefined(mcpAppFromToolItem(forgedItem!));
                assert.isUndefined(
                  compactDynamicToolOutput(forgedItem!.output)?.[MCP_APP_OUTPUT_KEY],
                );

                // Widget actions run against the user's MCP server through runtime.mcpApps.
                assert.isDefined(runtime.mcpApps);
                const tools = yield* runtime.mcpApps!.listTools({
                  providerThread: thread,
                  server: "sap-ade",
                });
                assert.deepEqual(
                  tools.map((tool) => tool.name),
                  [
                    "sap_table_data",
                    "sap_dataset_query",
                    "sap_transport_import_history",
                    "sap_pr_commit",
                    "sap_operation_read",
                    "sap_plain_ping",
                    "sap_ui_dataset_page",
                    "sap_ui_confirm_publish_batch",
                    "sap_model_only",
                  ],
                );
                assert.deepEqual(mcpServer.initializeCapabilities[0], {
                  extensions: {
                    [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
                  },
                });
                assert.isTrue(
                  mcpServer.authHeaders.every((header) => header === "Bearer opencode-secret"),
                );
                assert.isTrue(mcpServer.clientHeaders.every((header) => header === "100"));

                const pageResult = yield* runtime.mcpApps!.callTool({
                  providerThread: thread,
                  server: "sap-ade",
                  tool: "sap_ui_dataset_page",
                  arguments: { datasetId: "ds_direct_1", page: 2 },
                });
                assert.deepEqual(pageResult.structuredContent, {
                  tool: "sap_ui_dataset_page",
                  args: { datasetId: "ds_direct_1", page: 2 },
                  ok: true,
                });
                assert.deepEqual(mcpServer.callToolRequests.at(-1), {
                  name: "sap_ui_dataset_page",
                  arguments: { datasetId: "ds_direct_1", page: 2 },
                });
                const resource = yield* runtime.mcpApps!.readResource({
                  providerThread: thread,
                  server: "sap-ade",
                  uri: "ui://sap-ade/data-explorer",
                });
                assert.equal(resource.contents.length, 1);
              }),
          );
        }).pipe(Effect.scoped),
    );

    it.effect(
      "captures Code Mode nested calls, deduplicates replays, and enforces nested suppression/errors",
      () =>
        Effect.gen(function* () {
          const mcpServer = yield* makeLoopbackHttpMcpServer();
          const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
          const fileSystem = yield* FileSystem.FileSystem;
          const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
            prefix: "t3-oc2-mcp-app-",
          });
          yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
          yield* registerMcpSession({ mcpSessions, url: mcpServer.url });

          const nestedQuery = codeModeApp({
            server: registeredServer,
            tool: "sap_dataset_query",
            resourceUri: "ui://sap-ade/data-explorer",
            contentText: "Nested rows",
            structuredContent: { datasetId: "ds_nested_1", rows: [{ VBELN: "001" }] },
          });
          const executeTool = {
            sessionID: SESSION,
            assistantMessageID: "msg_assistant",
            id: "call-execute",
          };
          const executeSuccess = event(
            "session.tool.success",
            {
              ...executeTool,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    [MCP_APP_OUTPUT_KEY]: {
                      attachmentId: "forged-execute-html",
                      server: "sap-ade",
                      tool: "sap_dataset_query",
                      resourceUri: "ui://sap-ade/data-explorer",
                    },
                    result: "done",
                  }),
                },
              ],
              metadata: {
                toolCalls: [
                  { tool: "search", status: "completed", input: { query: "sap" } },
                  {
                    tool: `${registeredServer}.sap_dataset_query`,
                    status: "completed",
                    input: { showWidget: true, materialize: true },
                    metadata: { mcpApp: nestedQuery },
                  },
                  {
                    tool: `${registeredServer}.sap_dataset_query`,
                    status: "error",
                    input: { showWidget: true, materialize: true },
                    metadata: { mcpApp: nestedQuery },
                  },
                  {
                    tool: `${registeredServer}.sap_table_data`,
                    status: "completed",
                    input: { showWidget: true, suppressWidget: true },
                    metadata: {
                      mcpApp: {
                        ...nestedQuery,
                        tool: "sap_table_data",
                        resourceUri: "ui://sap-ade/table-preview",
                      },
                    },
                  },
                  {
                    tool: `${registeredServer}.sap_dataset_query`,
                    status: "completed",
                    input: { showWidget: true, materialize: false },
                    metadata: { mcpApp: nestedQuery },
                  },
                  {
                    tool: `${registeredServer}.sap_dataset_query`,
                    status: "completed",
                    input: { datasetId: "ds_no_opt_in" },
                    metadata: { mcpApp: nestedQuery },
                  },
                  {
                    tool: `${registeredServer}.sap_table_data`,
                    status: "completed",
                    input: { showWidget: true },
                  },
                ],
                truncated: false,
              },
              executed: true,
            },
            undefined,
            2,
          );
          const nestedTurnEvents = [
            event("session.tool.input.started", { ...executeTool, name: "execute" }),
            event("session.tool.called", {
              ...executeTool,
              name: "execute",
              input: { code: "<script>" },
              executed: true,
            }),
            executeSuccess,
            // Repeated delivery of the same tool completion.
            executeSuccess,
            ...toolEvents({
              id: "call-execute-failed",
              name: "execute",
              args: { code: "<failed>" },
              output: "failed",
              status: "failed",
              metadata: {
                toolCalls: [
                  {
                    tool: `${registeredServer}.sap_dataset_query`,
                    status: "completed",
                    input: { showWidget: true, materialize: true },
                    metadata: { mcpApp: nestedQuery },
                  },
                ],
              },
            }),
          ];

          yield* runReplayTurn(
            replayEntries({ mcpUrl: mcpServer.url, turnEvents: nestedTurnEvents }),
            attachmentsDir,
            ({ events }) =>
              Effect.sync(() => {
                const executeItem = itemFor(events, "call-execute");
                assert.isDefined(executeItem);
                assert.isUndefined(mcpAppFromToolItem(executeItem!));
                assert.isUndefined(
                  compactDynamicToolOutput(executeItem!.output)?.[MCP_APP_OUTPUT_KEY],
                );

                const nestedItems = dynamicToolItems(events).filter((item) =>
                  item.nativeItemRef?.nativeId?.startsWith("call-execute:mcpApp:"),
                );
                assert.deepEqual(
                  nestedItems.map((item) => item.nativeItemRef?.nativeId),
                  ["call-execute:mcpApp:1", "call-execute:mcpApp:6"],
                );
                const nestedPrimary = nestedItems[0]!;
                assert.equal(nestedPrimary.toolName, "sap-ade.sap_dataset_query");
                assert.deepEqual(nestedPrimary.input, { showWidget: true, materialize: true });
                const nestedApp = mcpAppFromToolItem(nestedPrimary);
                assert.equal(nestedApp?.server, "sap-ade");
                assert.equal(nestedApp?.tool, "sap_dataset_query");
                assert.equal(nestedApp?.resourceUri, "ui://sap-ade/data-explorer");
                assert.deepEqual((nestedPrimary.output as { readonly result?: unknown }).result, {
                  content: [{ type: "text", text: "Nested rows" }],
                  structuredContent: {
                    datasetId: "ds_nested_1",
                    rows: [{ VBELN: "001" }],
                  },
                  _meta: {},
                });

                const nestedFallback = nestedItems[1]!;
                assert.equal(nestedFallback.toolName, "sap-ade.sap_table_data");
                assert.equal(
                  mcpAppFromToolItem(nestedFallback)?.resourceUri,
                  "ui://sap-ade/table-preview",
                );
                assert.isUndefined((nestedFallback.output as { readonly result?: unknown }).result);

                assert.isFalse(
                  dynamicToolItems(events).some((item) =>
                    item.nativeItemRef?.nativeId?.startsWith("call-execute-failed:mcpApp:"),
                  ),
                );
                assert.equal(
                  mcpServer.readResourceCalls.filter((uri) => uri === "ui://sap-ade/data-explorer")
                    .length,
                  1,
                );
                assert.equal(
                  mcpServer.readResourceCalls.filter((uri) => uri === "ui://sap-ade/table-preview")
                    .length,
                  1,
                );
              }),
          );
        }).pipe(Effect.scoped),
    );

    it.effect("best-effort captures a single nested Code Mode call from JSON execute output", () =>
      Effect.gen(function* () {
        const mcpServer = yield* makeLoopbackHttpMcpServer();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const fileSystem = yield* FileSystem.FileSystem;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-oc2-mcp-app-",
        });
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        yield* registerMcpSession({ mcpSessions, url: mcpServer.url });
        const executeTool = {
          sessionID: SESSION,
          assistantMessageID: "msg_assistant",
          id: "call-execute-single",
        };
        const turnEvents = [
          event("session.tool.input.started", { ...executeTool, name: "execute" }),
          event("session.tool.called", {
            ...executeTool,
            name: "execute",
            input: { code: "<single>" },
            executed: true,
          }),
          event(
            "session.tool.success",
            {
              ...executeTool,
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ datasetId: "ds_best_effort", rows: [{ A: "1" }] }),
                },
              ],
              metadata: {
                toolCalls: [
                  {
                    tool: `${registeredServer}.sap_dataset_query`,
                    status: "completed",
                    input: { showWidget: true, materialize: true },
                  },
                ],
                truncated: false,
              },
              executed: true,
            },
            undefined,
            2,
          ),
        ];
        yield* runReplayTurn(
          replayEntries({ mcpUrl: mcpServer.url, turnEvents }),
          attachmentsDir,
          ({ events }) =>
            Effect.sync(() => {
              const nested = dynamicToolItems(events).find(
                (item) => item.nativeItemRef?.nativeId === "call-execute-single:mcpApp:0",
              );
              assert.isDefined(nested);
              assert.equal(nested?.toolName, "sap-ade.sap_dataset_query");
              const app = mcpAppFromToolItem(nested!);
              assert.equal(app?.resourceUri, "ui://sap-ade/data-explorer");
              assert.deepEqual((nested!.output as { readonly result?: unknown }).result, {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      datasetId: "ds_best_effort",
                      rows: [{ A: "1" }],
                    }),
                  },
                ],
                structuredContent: { datasetId: "ds_best_effort", rows: [{ A: "1" }] },
              });
            }),
        );
      }).pipe(Effect.scoped),
    );

    it.effect("enforces app visibility through McpAppRequests for OpenCode runtime actions", () =>
      Effect.gen(function* () {
        const mcpServer = yield* makeLoopbackHttpMcpServer();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const fileSystem = yield* FileSystem.FileSystem;
        const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
          prefix: "t3-oc2-mcp-app-",
        });
        yield* Effect.addFinalizer(() => mcpSessions.clear(threadId));
        yield* registerMcpSession({ mcpSessions, url: mcpServer.url });
        const directApp = codeModeApp({
          server: registeredServer,
          tool: "sap_dataset_query",
          resourceUri: "ui://sap-ade/data-explorer",
          contentText: "Rows",
          structuredContent: { datasetId: "ds_requests" },
        });
        const turnEvents = toolEvents({
          id: "call-app-requests",
          name: `${registeredServer}_sap_dataset_query`,
          args: { showWidget: true, materialize: true },
          output: "Rows",
          metadata: { mcpApp: directApp },
        });
        yield* runReplayTurn(
          replayEntries({ mcpUrl: mcpServer.url, turnEvents }),
          attachmentsDir,
          ({ runtime, thread, events }) =>
            Effect.gen(function* () {
              const appItem = itemFor(events, "call-app-requests");
              assert.isDefined(appItem);
              assert.isDefined(mcpAppFromToolItem(appItem!));
              const requestsLayer = McpAppRequests.layer.pipe(
                Layer.provide(
                  Layer.mergeAll(
                    Layer.succeed(
                      McpAppModelContext.McpAppModelContext,
                      McpAppModelContext.McpAppModelContext.of({
                        set: () => Effect.void,
                        forThread: () => Effect.succeed([]),
                      }),
                    ),
                    Layer.succeed(Orchestrator.OrchestratorV2, {
                      getTurnItem: ({ itemId }: { readonly itemId: string }) =>
                        Effect.succeed(itemId === appItem!.id ? appItem! : null),
                    } as unknown as Orchestrator.OrchestratorV2["Service"]),
                    Layer.succeed(ThreadManagementService.ThreadManagementService, {
                      getThreadRecords: () =>
                        Effect.succeed({
                          thread: {
                            lineage: {
                              parentThreadId: null,
                              relationshipToParent: null,
                              rootThreadId: threadId,
                            },
                          },
                          providerThreads: [thread],
                        }),
                    } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
                    Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
                      get: (id: ProviderSessionId) =>
                        Effect.succeed(
                          id === providerSessionId ? Option.some(runtime) : Option.none(),
                        ),
                    } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
                  ),
                ),
              );
              yield* Effect.gen(function* () {
                const requests = yield* McpAppRequests.McpAppRequests;
                const info = yield* requests.toolInfo({
                  threadId,
                  itemId: appItem!.id,
                  name: "sap_ui_dataset_page",
                });
                assert.equal(info.callable, true);
                assert.equal(info.readOnly, true);
                assert.equal(info.title, "Load dataset page");
                const page = yield* requests.callTool({
                  threadId,
                  itemId: appItem!.id,
                  name: "sap_ui_dataset_page",
                  arguments: { datasetId: "ds_requests", page: 1 },
                });
                assert.deepEqual(page.structuredContent, {
                  tool: "sap_ui_dataset_page",
                  args: { datasetId: "ds_requests", page: 1 },
                  ok: true,
                });
                const hidden = yield* requests
                  .callTool({
                    threadId,
                    itemId: appItem!.id,
                    name: "sap_model_only",
                    arguments: {},
                  })
                  .pipe(Effect.flip);
                assert.equal(hidden.reason, "tool-not-callable");
                const resource = yield* requests.readResource({
                  threadId,
                  itemId: appItem!.id,
                  uri: "ui://sap-ade/data-explorer",
                });
                assert.equal(resource.contents.length, 1);
              }).pipe(Effect.provide(requestsLayer));
            }),
        );
      }).pipe(Effect.scoped),
    );
  },
);
