// oxlint-disable effecttsgo/node-builtin-import -- Tests run loopback HTTP fixtures and inspect spawned stdio MCP server cleanup.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  MCP_APP_OUTPUT_KEY,
} from "@t3tools/shared/mcpApp";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import type * as EffectAcpSchema from "effect-acp/compat";
import type * as EffectAcpErrors from "effect-acp/errors";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import * as McpAppModelContext from "../../mcpApps/McpAppModelContext.ts";
import * as McpAppRequests from "../../mcpApps/McpAppRequests.ts";
import { makeAntigravityAcpRuntime } from "../../provider/acp/AntigravityAcpSupport.ts";
import { normalizeAntigravitySessionUpdate } from "../../provider/acp/AntigravityProtocol.ts";
import * as Orchestrator from "../Orchestrator.ts";
import * as ProviderSessionManager from "../ProviderSessionManager.ts";
import * as ThreadManagementService from "../ThreadManagementService.ts";
import { makeTurnInput } from "./AcpAdapter.testkit.ts";
import { makeAntigravityAdapter } from "./AntigravityAdapter.ts";

const layerSession = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  TestProviderHost.layer(),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

interface FakeHttpMcpState {
  readonly url: string;
  readonly initializeCapabilities: Array<unknown>;
  readonly authHeaders: Array<string | undefined>;
  readonly clientHeaders: Array<string | undefined>;
  readonly deleteSessionIds: Array<string | undefined>;
  readonly pingReplies: Array<unknown>;
  readonly listToolsCalls: number;
  readonly readResourceCalls: Array<string>;
  readonly callToolRequests: Array<{ readonly name: string; readonly arguments: unknown }>;
  setFailResource: (uri: string | null) => void;
}

const makeLoopbackHttpMcpServer = Effect.fn("test.makeLoopbackHttpMcpServer")(function* (
  extraPage1Tools: ReadonlyArray<Record<string, unknown>> = [],
) {
  const initializeCapabilities: Array<unknown> = [];
  const authHeaders: Array<string | undefined> = [];
  const clientHeaders: Array<string | undefined> = [];
  const deleteSessionIds: Array<string | undefined> = [];
  const pingReplies: Array<unknown> = [];
  const readResourceCalls: Array<string> = [];
  const callToolRequests: Array<{ readonly name: string; readonly arguments: unknown }> = [];
  let listToolsCalls = 0;
  let failResourceUri: string | null = null;
  let ssePendingPing = false;

  const sessionId = "http-session-sap-ade-1";

  const page1Tools = [
    {
      name: "sap_table_data",
      description: "Read bounded SAP table rows",
      inputSchema: { type: "object", properties: { table: { type: "string" } } },
      annotations: { readOnlyHint: true, title: "Read SAP Table" },
      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
    },
    {
      name: "sap_data_explorer",
      description: "Explore SAP DDIC table schema",
      inputSchema: { type: "object", properties: { object: { type: "string" } } },
      annotations: { readOnlyHint: true, title: "SAP Data Explorer" },
      _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
    },
    ...extraPage1Tools,
  ];

  const page2Tools = [
    {
      name: "sap_plain_ping",
      description: "Simple non-UI health probe",
      inputSchema: { type: "object" },
    },
    {
      name: "sap_table_export",
      description: "Export table preview rows",
      inputSchema: { type: "object", properties: { format: { type: "string" } } },
      annotations: { readOnlyHint: true, title: "Export table" },
      _meta: { ui: { visibility: ["app"] } },
    },
    {
      name: "sap_model_only",
      description: "Model-only internal helper",
      inputSchema: { type: "object" },
      _meta: { ui: { visibility: ["model"] } },
    },
  ];

  const resources: Record<string, { readonly text: string; readonly meta?: unknown }> = {
    "ui://sap-ade/table-preview": {
      text: "<!doctype html><html><head><title>Table Preview</title></head><body><main>SAP Table Preview</main></body></html>",
      meta: {
        ui: {
          prefersBorder: true,
          csp: { connectDomains: ["https://api.example.test"] },
        },
      },
    },
    "ui://sap-ade/data-explorer": {
      text: "<!doctype html><html><head><title>Data Explorer</title></head><body><main>SAP Data Explorer</main></body></html>",
    },
    "ui://sap-ade/benchmark": {
      text: "<!doctype html><html><head><title>Benchmark</title></head><body><main>SAP Benchmark</main></body></html>",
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
      const rawBody = Buffer.concat(chunks).toString("utf8");
      if (rawBody.trim().length === 0) {
        res.writeHead(400).end();
        return;
      }
      const message = JSON.parse(rawBody) as {
        readonly id?: unknown;
        readonly method?: string;
        readonly params?: Record<string, unknown>;
        readonly result?: unknown;
      };

      if (message.method === undefined && message.id === "srv-ping-1") {
        pingReplies.push(message.result);
        res.writeHead(202).end();
        return;
      }

      if (message.method === "notifications/initialized") {
        res.writeHead(202, { "mcp-session-id": sessionId }).end();
        return;
      }

      if (message.method === "initialize") {
        initializeCapabilities.push(message.params?.capabilities);
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": sessionId,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: "sap-ade-test", version: "1.0.0" },
            },
          }),
        );
        return;
      }

      if (message.method === "tools/list") {
        const cursor = typeof message.params?.cursor === "string" ? message.params.cursor : null;
        if (cursor === null) {
          listToolsCalls += 1;
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": sessionId,
          });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: { tools: page1Tools, nextCursor: "page-2" },
            }),
          );
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": sessionId,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: { tools: page2Tools },
          }),
        );
        return;
      }

      if (message.method === "tools/call") {
        const name = String(message.params?.name ?? "");
        const args = message.params?.arguments;
        callToolRequests.push({ name, arguments: args });

        if (name === "sap_table_export") {
          ssePendingPing = true;
          res.writeHead(200, {
            "content-type": "text/event-stream",
            "mcp-session-id": sessionId,
          });
          res.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: "srv-ping-1",
              method: "ping",
              params: {},
            })}\n\n`,
          );
          res.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                content: [{ type: "text", text: "Exported 2 rows (DEV)" }],
                structuredContent: { exported: 2, system: "DEV", args },
              },
            })}\n\n`,
          );
          res.end();
          return;
        }

        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": sessionId,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: [{ type: "text", text: `Called ${name}` }],
              structuredContent: { tool: name, args },
            },
          }),
        );
        return;
      }

      if (message.method === "resources/read") {
        const uri = String(message.params?.uri ?? "");
        readResourceCalls.push(uri);
        if (failResourceUri === uri) {
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": sessionId,
          });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32002, message: `Resource unavailable: ${uri}` },
            }),
          );
          return;
        }
        const entry = resources[uri];
        if (entry === undefined) {
          res.writeHead(200, {
            "content-type": "application/json",
            "mcp-session-id": sessionId,
          });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                contents: [{ uri, mimeType: "text/plain", text: "not html" }],
              },
            }),
          );
          return;
        }
        res.writeHead(200, {
          "content-type": "application/json",
          "mcp-session-id": sessionId,
        });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              contents: [
                {
                  uri,
                  mimeType: MCP_APP_MIME_TYPE,
                  text: entry.text,
                  ...(entry.meta === undefined ? {} : { _meta: entry.meta }),
                },
              ],
            },
          }),
        );
        return;
      }

      void ssePendingPing;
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
            server.close(() => resolve());
          }),
      ),
  );

  const address = server.address() as NodeNet.AddressInfo;
  const state: FakeHttpMcpState = {
    url: `http://127.0.0.1:${address.port}/mcp`,
    initializeCapabilities,
    authHeaders,
    clientHeaders,
    deleteSessionIds,
    pingReplies,
    get listToolsCalls() {
      return listToolsCalls;
    },
    readResourceCalls,
    callToolRequests,
    setFailResource: (uri) => {
      failResourceUri = uri;
    },
  };
  return state;
});

const STDIO_MCP_SERVER_SCRIPT = `
import * as fs from "node:fs";
import * as readline from "node:readline";

const markerFile = process.env.TEST_STDIO_EXIT_MARKER;
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

const send = (payload) => {
  process.stdout.write(JSON.stringify(payload) + "\\n");
};

const writeExit = (reason) => {
  if (markerFile) {
    fs.appendFileSync(markerFile, reason + ":" + process.pid + "\\n", "utf8");
  }
};

process.on("SIGTERM", () => {
  writeExit("SIGTERM");
  process.exit(0);
});

rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === "notifications/initialized") return;

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "sap-ade-stdio", version: "1.0.0" },
        receivedCapabilities: msg.params?.capabilities ?? null,
      },
    });
    return;
  }

  if (msg.method === "tools/list") {
    if (!msg.params?.cursor) {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          tools: [
            {
              name: "sap_stdio_probe",
              description: "Inspect stdio runtime env and cwd",
              inputSchema: { type: "object" },
              annotations: { readOnlyHint: true, title: "Stdio Probe" },
              _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
            },
          ],
          nextCursor: "stdio-p2",
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        tools: [
          {
            name: "sap_stdio_crash",
            description: "Exit prematurely to verify recovery",
            inputSchema: { type: "object" },
          },
        ],
      },
    });
    return;
  }

  if (msg.method === "tools/call") {
    if (msg.params?.name === "sap_stdio_crash") {
      writeExit("CRASH");
      process.exit(1);
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        content: [{ type: "text", text: "stdio ok" }],
        structuredContent: {
          pid: process.pid,
          cwd: process.cwd(),
          threadId: process.env.T3CODE_THREAD_ID ?? null,
          customEnv: process.env.SAP_ADE_TEST_SYSTEM ?? null,
          args: msg.params?.arguments ?? {},
        },
      },
    });
    return;
  }

  if (msg.method === "resources/read") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        contents: [
          {
            uri: msg.params?.uri,
            mimeType: "${MCP_APP_MIME_TYPE}",
            text: "<!doctype html><html><body>Stdio Widget</body></html>",
          },
        ],
      },
    });
    return;
  }

  send({
    jsonrpc: "2.0",
    id: msg.id,
    error: { code: -32601, message: "Method not found" },
  });
});

rl.on("close", () => {
  writeExit("EOF");
  process.exit(0);
});
`;

function registerMcpSession(input: {
  readonly mcpSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly threadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly instanceId: ProviderInstanceId;
  readonly servers: ReadonlyArray<ResolvedMcpServer>;
}) {
  return input.mcpSessions.set({
    environmentId: EnvironmentId.make("env-antigravity-mcp-apps"),
    threadId: input.threadId,
    providerSessionId: input.providerSessionId,
    providerInstanceId: input.instanceId,
    endpoint: "http://127.0.0.1:1/t3-mcp",
    authorizationHeader: "Bearer test-t3-token",
    browserToolsAvailable: false,
    tools: {
      servers: input.servers,
      disabledSkills: [],
      fingerprint: "fp-antigravity-mcp-apps",
    },
  });
}

function makeHarnessAdapter(input: {
  readonly instanceId: ProviderInstanceId;
  readonly profileDirectory?: string | undefined;
  readonly onPrompt: (
    request: Omit<EffectAcpSchema.PromptRequest, "sessionId">,
    emit: (update: EffectAcpSchema.SessionUpdate) => Effect.Effect<void, EffectAcpErrors.AcpError>,
  ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
}) {
  return Effect.gen(function* () {
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const path = yield* Path.Path;
    const crypto = yield* SecureRandom.SecureRandom;
    const mockAgentPath = yield* path.fromFileUrl(
      new URL("../../../scripts/acp-mock-agent.ts", import.meta.url),
    );
    type RuntimeService = AcpSessionRuntime.AcpSessionRuntime["Service"];
    let sessionUpdate: Parameters<RuntimeService["handleSessionUpdate"]>[0] | undefined;

    return yield* makeAntigravityAdapter({
      instanceId: input.instanceId,
      selfInvocation: yield* resolveSelfInvocation(),
      ...(input.profileDirectory === undefined ? {} : { profileDirectory: input.profileDirectory }),
      makeRuntime: (runtimeInput) =>
        makeAntigravityAcpRuntime({
          ...runtimeInput,
          childProcessSpawner,
          spawn: {
            command: process.execPath,
            args: [mockAgentPath],
            cwd: runtimeInput.cwd,
            env: { T3_ACP_ANTIGRAVITY: "1" },
          },
        }).pipe(
          Effect.provideService(SecureRandom.SecureRandom, crypto),
          Effect.map((runtime): RuntimeService => ({
            ...runtime,
            handleSessionUpdate: (handler) =>
              Effect.sync(() => {
                sessionUpdate = handler;
              }).pipe(Effect.andThen(runtime.handleSessionUpdate(handler))),
            prompt: (request) =>
              input
                .onPrompt(request, (update) =>
                  sessionUpdate!(
                    normalizeAntigravitySessionUpdate({
                      sessionId: "mock-session-1",
                      update,
                    }),
                  ),
                )
                .pipe(Effect.as({ stopReason: "end_turn" as const })),
          })),
        ),
      withProcess: (_stop, task) => task,
      defaultModel: Effect.undefined,
    });
  });
}

function runTurnAndCollectEvents(input: {
  readonly session: ProviderAdapter.ProviderAdapterSessionRuntime;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly threadId: ThreadId;
  readonly instanceId: ProviderInstanceId;
  readonly runtimePolicy: ProviderAdapter.ProviderAdapterRuntimePolicy;
  readonly ordinal: number;
  readonly text: string;
  readonly appContext?: ProviderAdapter.ProviderAdapterTurnInput["appContext"];
}) {
  return Effect.gen(function* () {
    const eventQueue = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterEvent>();
    const terminalReached = yield* Deferred.make<void>();
    const collector = yield* input.session.events.pipe(
      Stream.runForEach((event) =>
        Queue.offer(eventQueue, event).pipe(
          Effect.andThen(
            event.type === "turn.terminal"
              ? Deferred.succeed(terminalReached, undefined).pipe(Effect.asVoid)
              : Effect.void,
          ),
        ),
      ),
      Effect.forkScoped,
    );

    const turnInput = makeTurnInput({
      threadId: input.threadId,
      providerThread: input.providerThread,
      instanceId: input.instanceId,
      runtimePolicy: input.runtimePolicy,
      now: DateTime.makeUnsafe(0),
      ordinal: input.ordinal,
      modelSelection: { instanceId: input.instanceId, model: "gemini-test-low" },
      messageText: input.text,
    });

    yield* input.session.startTurn({
      ...turnInput,
      ...(input.appContext === undefined ? {} : { appContext: input.appContext }),
    });
    yield* Deferred.await(terminalReached);
    yield* Fiber.interrupt(collector);
    return yield* Queue.takeAll(eventQueue);
  });
}

describe("AntigravityAdapter MCP Apps", () => {
  it.live(
    "captures MCP App snapshots, deduplicates repeated updates, and handles fallback paths",
    () =>
      Effect.gen(function* () {
        const mcpServer = yield* makeLoopbackHttpMcpServer();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const host = yield* ProviderHost.ProviderHost;
        const fileSystem = yield* FileSystem.FileSystem;

        const instanceId = ProviderInstanceId.make("antigravity-mcp-apps-capture");
        const threadId = ThreadId.make("thread-ag-mcp-capture");
        const providerSessionId = ProviderSessionId.make("session-ag-mcp-capture");

        yield* registerMcpSession({
          mcpSessions,
          threadId,
          providerSessionId,
          instanceId,
          servers: [
            {
              name: "sap-ade",
              transport: {
                type: "http",
                url: mcpServer.url,
                headers: [
                  { name: "Authorization", value: "Bearer dev-token", sensitive: true },
                  { name: "x-sap-ade-client", value: "100", sensitive: false },
                ],
              },
            },
          ],
        });

        let turnStep = 0;
        const adapter = yield* makeHarnessAdapter({
          instanceId,
          onPrompt: (_request, emit) =>
            Effect.gen(function* () {
              turnStep += 1;
              if (turnStep === 1) {
                // 1) Tool with _meta.ui.resourceUri in rawOutput + duplicate completion update (Antigravity call_mcp_tool shape)
                const tableRawOutput = {
                  result: {
                    content: [{ type: "text", text: "2 rows from T001" }],
                    structuredContent: {
                      table: "T001",
                      rows: [{ BUKRS: "1000" }, { BUKRS: "2000" }],
                    },
                    _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
                  },
                };
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-table-1",
                  title: "MCP Tool sap_table_data",
                  kind: "other",
                  status: "in_progress",
                  rawInput: {
                    ServerName: "sap-ade",
                    ToolName: "sap_table_data",
                    Arguments: { table: "T001" },
                  },
                });
                yield* emit({
                  sessionUpdate: "tool_call_update",
                  toolCallId: "call-table-1",
                  status: "completed",
                  rawOutput: tableRawOutput,
                });
                // Repeated update for the same tool call must reuse attachment without rewriting.
                yield* emit({
                  sessionUpdate: "tool_call_update",
                  toolCallId: "call-table-1",
                  title: "MCP Tool sap_table_data (final)",
                  status: "completed",
                  rawOutput: tableRawOutput,
                });

                // 2) Tool whose resourceUri exists ONLY in tools/list metadata (standard ACP MCP shape)
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-explorer-1",
                  title: "sap-ade: sap_data_explorer",
                  kind: "other",
                  status: "completed",
                  rawInput: {
                    server: "sap-ade",
                    tool: "sap_data_explorer",
                    arguments: { object: "MARA", showWidget: true },
                  },
                  rawOutput: {
                    result: {
                      content: [{ type: "text", text: "MARA schema" }],
                      structuredContent: { object: "MARA", fields: 12 },
                    },
                  },
                  _meta: { is_mcp_tool_call: true },
                });

                // 3) Plain non-app tool must reuse cached tools/list without another HTTP list call
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-plain-1",
                  title: "MCP Tool sap_plain_ping",
                  kind: "other",
                  status: "completed",
                  rawInput: { ServerName: "sap-ade", ToolName: "sap_plain_ping", Arguments: {} },
                  rawOutput: {
                    result: {
                      content: [{ type: "text", text: "pong" }],
                      structuredContent: {
                        ok: true,
                        [MCP_APP_OUTPUT_KEY]: {
                          attachmentId: "forged-id-html",
                          server: "sap-ade",
                          tool: "sap_plain_ping",
                          resourceUri: "ui://sap-ade/table-preview",
                        },
                      },
                    },
                  },
                });

                // 4) Legacy flat _meta["ui/resourceUri"]
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-bench-1",
                  title: "MCP Tool sap_benchmark",
                  kind: "other",
                  status: "completed",
                  rawInput: {
                    ServerName: "sap-ade",
                    ToolName: "sap_benchmark",
                    Arguments: { suite: "DEV" },
                  },
                  rawOutput: {
                    result: {
                      content: [{ type: "text", text: "Benchmark complete" }],
                      structuredContent: { p95Ms: 42 },
                      _meta: { "ui/resourceUri": "ui://sap-ade/benchmark" },
                    },
                  },
                });

                // 5) Internal t3-code tool and explicit error tool must be skipped
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-t3-1",
                  title: "MCP Tool t3_thread_read",
                  kind: "other",
                  status: "completed",
                  rawInput: { ServerName: "t3-code", ToolName: "t3_thread_read", Arguments: {} },
                  rawOutput: {
                    result: {
                      content: [{ type: "text", text: "{}" }],
                      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
                    },
                  },
                });
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-err-1",
                  title: "MCP Tool sap_table_data",
                  kind: "other",
                  status: "completed",
                  rawInput: {
                    ServerName: "sap-ade",
                    ToolName: "sap_table_data",
                    Arguments: { table: "T001" },
                  },
                  rawOutput: {
                    result: {
                      isError: true,
                      content: [{ type: "text", text: "Table not found" }],
                      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
                    },
                  },
                });
                return;
              }

              // Turn 2: resources/read error must gracefully fall back to plain item
              yield* emit({
                sessionUpdate: "tool_call",
                toolCallId: "call-fallback-1",
                title: "MCP Tool sap_table_data",
                kind: "other",
                status: "completed",
                rawInput: {
                  ServerName: "sap-ade",
                  ToolName: "sap_table_data",
                  Arguments: { table: "T001" },
                },
                rawOutput: {
                  result: {
                    content: [{ type: "text", text: "Fallback rows" }],
                    structuredContent: { table: "T001", count: 1 },
                    _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
                  },
                },
              });
            }),
        });

        const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId,
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy,
        });
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy,
        });

        const turn1Events = yield* runTurnAndCollectEvents({
          session,
          providerThread,
          threadId,
          instanceId,
          runtimePolicy,
          ordinal: 1,
          text: "Inspect SAP tables",
        });

        const turnItems = turn1Events
          .filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterEvent,
              { type: "turn_item.updated" }
            > => event.type === "turn_item.updated",
          )
          .map((event) => event.turnItem)
          .filter(
            (item): item is Extract<typeof item, { readonly type: "dynamic_tool" }> =>
              item.type === "dynamic_tool",
          );

        // Verify turn_item.updated arrives before turn.terminal
        const lastItemIdx = turn1Events.findLastIndex(
          (event) => event.type === "turn_item.updated",
        );
        const terminalIdx = turn1Events.findIndex((event) => event.type === "turn.terminal");
        assert.isAbove(terminalIdx, lastItemIdx);

        // 1) Table preview captured + deduplicated
        const tableUpdates = turnItems.filter(
          (item) => item.nativeItemRef?.nativeId === "call-table-1" && item.status === "completed",
        );
        assert.isAtLeast(tableUpdates.length, 2);
        const firstTableApp = mcpAppFromToolItem(tableUpdates[0]!);
        const secondTableApp = mcpAppFromToolItem(tableUpdates[tableUpdates.length - 1]!);
        assert.isDefined(firstTableApp);
        assert.equal(firstTableApp?.server, "sap-ade");
        assert.equal(firstTableApp?.tool, "sap_table_data");
        assert.equal(firstTableApp?.resourceUri, "ui://sap-ade/table-preview");
        assert.equal(firstTableApp?.prefersBorder, true);
        assert.deepEqual(firstTableApp?.csp?.connectDomains, ["https://api.example.test"]);
        assert.equal(secondTableApp?.attachmentId, firstTableApp?.attachmentId);

        // Verify result preserves both content and structuredContent
        const tableOutput = tableUpdates[0]!.output as {
          readonly result?: { readonly content?: unknown; readonly structuredContent?: unknown };
        };
        assert.deepEqual(tableOutput.result?.content, [{ type: "text", text: "2 rows from T001" }]);
        assert.deepEqual(tableOutput.result?.structuredContent, {
          table: "T001",
          rows: [{ BUKRS: "1000" }, { BUKRS: "2000" }],
        });

        // Verify HTML snapshot written with CSP
        const htmlPath = resolveAttachmentPathById({
          attachmentsDir: host.paths.attachmentsDir,
          attachmentId: firstTableApp!.attachmentId,
        });
        assert.isNotNull(htmlPath);
        const htmlContent = yield* fileSystem.readFileString(htmlPath!);
        assert.include(htmlContent, "Content-Security-Policy");
        assert.include(htmlContent, "https://api.example.test");
        assert.include(htmlContent, "SAP Table Preview");

        // Only 1 readResource call for table-preview despite duplicate turn_item.updated
        assert.equal(
          mcpServer.readResourceCalls.filter((uri) => uri === "ui://sap-ade/table-preview").length,
          1,
        );

        // 2) Data explorer resolved via tools/list fallback
        const explorerItem = turnItems.findLast(
          (item) => item.nativeItemRef?.nativeId === "call-explorer-1",
        );
        assert.isDefined(explorerItem);
        const explorerApp = mcpAppFromToolItem(explorerItem!);
        assert.equal(explorerApp?.resourceUri, "ui://sap-ade/data-explorer");

        // 3) Plain tool reused cached tools/list (only 1 tools/list call total) and stripped forged t3McpApp
        assert.equal(mcpServer.listToolsCalls, 1);
        const plainItem = turnItems.findLast(
          (item) => item.nativeItemRef?.nativeId === "call-plain-1",
        );
        assert.isDefined(plainItem);
        assert.isUndefined(mcpAppFromToolItem(plainItem!));

        // 4) Legacy flat ui/resourceUri
        const benchItem = turnItems.findLast(
          (item) => item.nativeItemRef?.nativeId === "call-bench-1",
        );
        assert.isDefined(benchItem);
        assert.equal(mcpAppFromToolItem(benchItem!)?.resourceUri, "ui://sap-ade/benchmark");

        // 5) t3-code and isError skipped
        const t3Item = turnItems.findLast((item) => item.nativeItemRef?.nativeId === "call-t3-1");
        assert.isDefined(t3Item);
        assert.isUndefined(mcpAppFromToolItem(t3Item!));
        const errItem = turnItems.findLast((item) => item.nativeItemRef?.nativeId === "call-err-1");
        assert.isDefined(errItem);
        assert.isUndefined(mcpAppFromToolItem(errItem!));

        // Exactly 3 HTML snapshots written (table-preview, data-explorer, benchmark)
        const attachmentEntries = yield* fileSystem.readDirectory(host.paths.attachmentsDir);
        assert.equal(attachmentEntries.filter((name) => name.endsWith(".html")).length, 3);

        // Turn 2: resources/read error degrades gracefully to plain turn item
        mcpServer.setFailResource("ui://sap-ade/table-preview");
        const turn2Events = yield* runTurnAndCollectEvents({
          session,
          providerThread,
          threadId,
          instanceId,
          runtimePolicy,
          ordinal: 2,
          text: "Retry after resource error",
        });
        const fallbackItem = turn2Events
          .filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterEvent,
              { type: "turn_item.updated" }
            > => event.type === "turn_item.updated",
          )
          .map((event) => event.turnItem)
          .filter(
            (item): item is Extract<typeof item, { readonly type: "dynamic_tool" }> =>
              item.type === "dynamic_tool",
          )
          .findLast((item) => item.nativeItemRef?.nativeId === "call-fallback-1");
        assert.isDefined(fallbackItem);
        assert.isUndefined(mcpAppFromToolItem(fallbackItem!));
        assert.deepEqual(fallbackItem?.output, { table: "T001", count: 1 });
      }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );

  it.live(
    "supports HTTP Streamable JSON + SSE responses, headers, pagination, and DELETE cleanup",
    () =>
      Effect.gen(function* () {
        const mcpServer = yield* makeLoopbackHttpMcpServer();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const instanceId = ProviderInstanceId.make("antigravity-mcp-apps-http");
        const threadId = ThreadId.make("thread-ag-mcp-http");
        const providerSessionId = ProviderSessionId.make("session-ag-mcp-http");

        yield* registerMcpSession({
          mcpSessions,
          threadId,
          providerSessionId,
          instanceId,
          servers: [
            {
              name: "sap-ade",
              transport: {
                type: "http",
                url: mcpServer.url,
                headers: [
                  { name: "Authorization", value: "Bearer secret-http-token", sensitive: true },
                  { name: "x-sap-ade-client", value: "800", sensitive: false },
                ],
              },
            },
          ],
        });

        const adapter = yield* makeHarnessAdapter({
          instanceId,
          onPrompt: () => Effect.void,
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });

        const sessionScope = yield* Scope.make();
        const session = yield* adapter
          .openSession({
            threadId,
            providerSessionId,
            modelSelection: { instanceId, model: "gemini-test-low" },
            runtimePolicy,
          })
          .pipe(Scope.provide(sessionScope));
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy,
        });

        assert.isDefined(session.mcpApps);

        // Paginated tools/list preserves description, inputSchema, annotations, _meta
        const tools = yield* session.mcpApps!.listTools({ providerThread, server: "sap-ade" });
        assert.deepEqual(
          tools.map((tool) => tool.name),
          [
            "sap_table_data",
            "sap_data_explorer",
            "sap_plain_ping",
            "sap_table_export",
            "sap_model_only",
          ],
        );
        const exportTool = tools.find((tool) => tool.name === "sap_table_export") as
          | (ProviderAdapter.ProviderAdapterMcpTool & { readonly description?: string })
          | undefined;
        assert.equal(exportTool?.description, "Export table preview rows");
        assert.deepEqual(exportTool?.annotations, { readOnlyHint: true, title: "Export table" });
        assert.deepEqual(exportTool?._meta, { ui: { visibility: ["app"] } });

        // Verify initialize advertised io.modelcontextprotocol/ui extension
        assert.deepEqual(mcpServer.initializeCapabilities[0], {
          extensions: {
            [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
          },
        });
        assert.isTrue(
          mcpServer.authHeaders.every((header) => header === "Bearer secret-http-token"),
        );
        assert.isTrue(mcpServer.clientHeaders.every((header) => header === "800"));

        // SSE tools/call handles interleaved server ping request and returns result
        const callResult = yield* session.mcpApps!.callTool({
          providerThread,
          server: "sap-ade",
          tool: "sap_table_export",
          arguments: { format: "csv" },
        });
        assert.deepEqual(callResult.content, [{ type: "text", text: "Exported 2 rows (DEV)" }]);
        assert.deepEqual(callResult.structuredContent, {
          exported: 2,
          system: "DEV",
          args: { format: "csv" },
        });
        assert.deepEqual(mcpServer.pingReplies, [{}]);

        // resources/read works
        const resource = yield* session.mcpApps!.readResource({
          providerThread,
          server: "sap-ade",
          uri: "ui://sap-ade/table-preview",
        });
        assert.equal(resource.contents.length, 1);

        // Closing session scope terminates HTTP MCP session via DELETE
        yield* Scope.close(sessionScope, Exit.void);
        assert.deepEqual(mcpServer.deleteSessionIds, ["http-session-sap-ade-1"]);
      }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );

  it.live(
    "supports real stdio MCP servers with cwd/env, recovery after crash, scope cleanup, and profile fallback",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;

        const tempDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ag-stdio-mcp-" });
        const worktreeDir = path.join(tempDir, "worktree-dev");
        const profileDir = path.join(tempDir, "profile");
        const pluginDir = path.join(profileDir, "config", "plugins", "sap-ade");
        const disabledPluginDir = path.join(profileDir, "config", "plugins", "disabled-plugin");
        const scriptPath = path.join(tempDir, "stdio-mcp-server.mjs");
        const exitMarkerPath = path.join(tempDir, "exit-markers.log");

        yield* fileSystem.makeDirectory(worktreeDir, { recursive: true });
        yield* fileSystem.makeDirectory(path.join(pluginDir, ".antigravity-plugin"), {
          recursive: true,
        });
        yield* fileSystem.makeDirectory(path.join(disabledPluginDir, ".antigravity-plugin"), {
          recursive: true,
        });
        yield* fileSystem.writeFileString(scriptPath, STDIO_MCP_SERVER_SCRIPT);

        // Configure profile fallback with an enabled plugin and a disabled plugin
        yield* fileSystem.writeFileString(
          path.join(pluginDir, ".antigravity-plugin", "plugin.json"),
          JSON.stringify({ name: "sap-ade" }),
        );
        yield* fileSystem.writeFileString(
          path.join(pluginDir, "mcp_config.json"),
          JSON.stringify({
            mcpServers: {
              "sap-ade-profile": {
                command: process.execPath,
                args: [scriptPath],
                env: {
                  SAP_ADE_TEST_SYSTEM: "TEST",
                  TEST_STDIO_EXIT_MARKER: exitMarkerPath,
                },
              },
            },
          }),
        );
        yield* fileSystem.writeFileString(
          path.join(disabledPluginDir, ".antigravity-plugin", "plugin.json"),
          JSON.stringify({ name: "disabled-plugin", disabled: true }),
        );
        yield* fileSystem.writeFileString(
          path.join(disabledPluginDir, "mcp_config.json"),
          JSON.stringify({
            mcpServers: {
              "disabled-server": {
                command: process.execPath,
                args: [scriptPath],
              },
            },
          }),
        );

        const instanceId = ProviderInstanceId.make("antigravity-mcp-apps-stdio");
        const threadId = ThreadId.make("thread-ag-mcp-stdio");
        const providerSessionId = ProviderSessionId.make("session-ag-mcp-stdio");

        yield* registerMcpSession({
          mcpSessions,
          threadId,
          providerSessionId,
          instanceId,
          servers: [
            {
              name: "sap-ade",
              transport: {
                type: "stdio",
                command: process.execPath,
                args: [scriptPath],
                env: [
                  { name: "SAP_ADE_TEST_SYSTEM", value: "DEV", sensitive: false },
                  { name: "TEST_STDIO_EXIT_MARKER", value: exitMarkerPath, sensitive: false },
                ],
              },
            },
          ],
        });

        const adapter = yield* makeHarnessAdapter({
          instanceId,
          profileDirectory: profileDir,
          onPrompt: () => Effect.void,
        });
        const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: worktreeDir,
        });

        const sessionScope = yield* Scope.make();
        const session = yield* adapter
          .openSession({
            threadId,
            providerSessionId,
            modelSelection: { instanceId, model: "gemini-test-low" },
            runtimePolicy,
          })
          .pipe(Scope.provide(sessionScope));
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy,
        });

        // 1) Paginated tools/list over stdio
        const tools = yield* session.mcpApps!.listTools({ providerThread, server: "sap-ade" });
        assert.deepEqual(
          tools.map((tool) => tool.name),
          ["sap_stdio_probe", "sap_stdio_crash"],
        );

        // 2) tools/call verifies T3CODE_THREAD_ID, cwd, and server env
        const probe1 = yield* session.mcpApps!.callTool({
          providerThread,
          server: "sap-ade",
          tool: "sap_stdio_probe",
          arguments: { target: "DEV" },
        });
        const structured1 = probe1.structuredContent as {
          readonly pid: number;
          readonly cwd: string;
          readonly threadId: string;
          readonly customEnv: string;
        };
        assert.equal(structured1.cwd, worktreeDir);
        assert.equal(structured1.threadId, threadId);
        assert.equal(structured1.customEnv, "DEV");

        // 3) resources/read over stdio
        const resource = yield* session.mcpApps!.readResource({
          providerThread,
          server: "sap-ade",
          uri: "ui://sap-ade/table-preview",
        });
        assert.equal(resource.contents.length, 1);

        // 4) Premature crash fails cleanly and next request respawns a new stdio process
        const crashError = yield* session
          .mcpApps!.callTool({
            providerThread,
            server: "sap-ade",
            tool: "sap_stdio_crash",
            arguments: {},
          })
          .pipe(Effect.flip);
        assert.equal(crashError._tag, "ProviderAdapterProtocolError");

        const probe2 = yield* session.mcpApps!.callTool({
          providerThread,
          server: "sap-ade",
          tool: "sap_stdio_probe",
          arguments: { recovered: true },
        });
        const structured2 = probe2.structuredContent as { readonly pid: number };
        assert.notEqual(structured2.pid, structured1.pid);

        // 5) Profile plugin fallback works (and disabled plugin is rejected)
        const profileProbe = yield* session.mcpApps!.callTool({
          providerThread,
          server: "sap-ade-profile",
          tool: "sap_stdio_probe",
          arguments: { source: "profile" },
        });
        assert.equal(
          (profileProbe.structuredContent as { readonly customEnv: string }).customEnv,
          "TEST",
        );

        const disabledErr = yield* session
          .mcpApps!.listTools({ providerThread, server: "disabled-server" })
          .pipe(Effect.flip);
        assert.equal(disabledErr._tag, "ProviderAdapterProtocolError");

        // 6) Closing session scope shuts down spawned stdio child processes
        yield* Scope.close(sessionScope, Exit.void);
        const markers = yield* fileSystem.readFileString(exitMarkerPath);
        assert.include(markers, `CRASH:${structured1.pid}`);
        assert.isTrue(
          markers.includes(`EOF:${structured2.pid}`) ||
            markers.includes(`SIGTERM:${structured2.pid}`),
        );
      }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );

  it.live(
    "integrates with McpAppRequests (toolInfo, callTool, readResource, updateModelContext -> next turn)",
    () =>
      Effect.gen(function* () {
        const mcpServer = yield* makeLoopbackHttpMcpServer();
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;

        const instanceId = ProviderInstanceId.make("antigravity-mcp-apps-e2e");
        const threadId = ThreadId.make("thread-ag-mcp-e2e");
        const providerSessionId = ProviderSessionId.make("session-ag-mcp-e2e");

        yield* registerMcpSession({
          mcpSessions,
          threadId,
          providerSessionId,
          instanceId,
          servers: [
            {
              name: "sap-ade",
              transport: {
                type: "http",
                url: mcpServer.url,
                headers: [{ name: "Authorization", value: "Bearer e2e-token", sensitive: true }],
              },
            },
          ],
        });

        const receivedPrompts: Array<string> = [];
        let turnIndex = 0;

        const adapter = yield* makeHarnessAdapter({
          instanceId,
          onPrompt: (request, emit) =>
            Effect.gen(function* () {
              turnIndex += 1;
              const promptText = request.prompt
                .map((block) =>
                  Predicate.isObject(block) &&
                  block.type === "text" &&
                  typeof block.text === "string"
                    ? block.text
                    : "",
                )
                .join("\n");
              receivedPrompts.push(promptText);

              if (turnIndex === 1) {
                yield* emit({
                  sessionUpdate: "tool_call",
                  toolCallId: "call-e2e-table",
                  title: "MCP Tool sap_table_data",
                  kind: "other",
                  status: "completed",
                  rawInput: {
                    ServerName: "sap-ade",
                    ToolName: "sap_table_data",
                    Arguments: { table: "T001" },
                  },
                  rawOutput: {
                    result: {
                      content: [{ type: "text", text: "2 rows from T001" }],
                      structuredContent: { table: "T001", rows: [{ BUKRS: "1000" }] },
                      _meta: { ui: { resourceUri: "ui://sap-ade/table-preview" } },
                    },
                  },
                });
              }
            }),
        });

        const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
        });
        const session = yield* adapter.openSession({
          threadId,
          providerSessionId,
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy,
        });
        const providerThread = yield* session.ensureThread({
          threadId,
          modelSelection: { instanceId, model: "gemini-test-low" },
          runtimePolicy,
        });

        // Turn 1 produces the MCP App turn item
        const turn1Events = yield* runTurnAndCollectEvents({
          session,
          providerThread,
          threadId,
          instanceId,
          runtimePolicy,
          ordinal: 1,
          text: "Preview table T001",
        });
        const appTurnItem = turn1Events
          .filter(
            (
              event,
            ): event is Extract<
              ProviderAdapter.ProviderAdapterEvent,
              { type: "turn_item.updated" }
            > => event.type === "turn_item.updated",
          )
          .map((event) => event.turnItem)
          .filter(
            (item): item is Extract<typeof item, { readonly type: "dynamic_tool" }> =>
              item.type === "dynamic_tool",
          )
          .findLast((item) => item.nativeItemRef?.nativeId === "call-e2e-table");
        assert.isDefined(appTurnItem);
        assert.isDefined(mcpAppFromToolItem(appTurnItem!));

        const contextEntries = new Map<string, McpAppModelContext.McpAppModelContextEntry>();
        const modelContextLayer = Layer.succeed(
          McpAppModelContext.McpAppModelContext,
          McpAppModelContext.McpAppModelContext.of({
            set: (entry) =>
              Effect.sync(() => {
                const key = `${entry.threadId}/${entry.itemId}`;
                if (entry.text.trim() === "") {
                  contextEntries.delete(key);
                } else {
                  contextEntries.set(key, {
                    itemId: entry.itemId,
                    server: entry.server,
                    tool: entry.tool,
                    text: entry.text,
                    updatedAt: DateTime.formatIso(DateTime.makeUnsafe(0)),
                  });
                }
              }),
            forThread: (targetThreadId) =>
              Effect.sync(() =>
                [...contextEntries.entries()]
                  .filter(([key]) => key.startsWith(`${targetThreadId}/`))
                  .map(([, value]) => value),
              ),
          }),
        );
        const requestsLayer = McpAppRequests.layer.pipe(
          Layer.provideMerge(modelContextLayer),
          Layer.provide(
            Layer.mergeAll(
              Layer.succeed(Orchestrator.OrchestratorV2, {
                getTurnItem: ({ itemId }: { readonly itemId: string }) =>
                  Effect.succeed(itemId === appTurnItem!.id ? appTurnItem! : null),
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
                    providerThreads: [providerThread],
                  }),
              } as unknown as ThreadManagementService.ThreadManagementService["Service"]),
              Layer.succeed(ProviderSessionManager.ProviderSessionManagerV2, {
                get: (id: ProviderSessionId) =>
                  Effect.succeed(id === providerSessionId ? Option.some(session) : Option.none()),
              } as unknown as ProviderSessionManager.ProviderSessionManagerV2["Service"]),
            ),
          ),
        );

        const stagedAppContext = yield* Effect.gen(function* () {
          const requests = yield* McpAppRequests.McpAppRequests;
          const modelContext = yield* McpAppModelContext.McpAppModelContext;

          // 1) toolInfo for app-only tool with readOnlyHint
          const exportInfo = yield* requests.toolInfo({
            threadId,
            itemId: appTurnItem!.id,
            name: "sap_table_export",
          });
          assert.equal(exportInfo.callable, true);
          assert.equal(exportInfo.readOnly, true);
          assert.equal(exportInfo.title, "Export table");

          // 2) callTool succeeds for app-only tool and rejects model-only tool
          const exportResult = yield* requests.callTool({
            threadId,
            itemId: appTurnItem!.id,
            name: "sap_table_export",
            arguments: { format: "json" },
          });
          assert.deepEqual(exportResult.content, [{ type: "text", text: "Exported 2 rows (DEV)" }]);

          const modelOnlyErr = yield* requests
            .callTool({
              threadId,
              itemId: appTurnItem!.id,
              name: "sap_model_only",
              arguments: {},
            })
            .pipe(Effect.flip);
          assert.equal(modelOnlyErr.reason, "tool-not-callable");

          // 3) readResource works through McpAppRequests
          const resource = yield* requests.readResource({
            threadId,
            itemId: appTurnItem!.id,
            uri: "ui://sap-ade/table-preview",
          });
          assert.equal(resource.contents.length, 1);

          // 4) updateModelContext stages context for the next turn
          yield* requests.updateModelContext({
            threadId,
            itemId: appTurnItem!.id,
            conversationThreadId: threadId,
            content: [{ type: "text", text: "Selected BUKRS=1000 in DEV" }],
            structuredContent: { selectedRows: ["1000"] },
          });

          return yield* McpAppModelContext.forProvider(modelContext, threadId);
        }).pipe(Effect.provide(requestsLayer));

        assert.equal(stagedAppContext.length, 1);

        // Turn 2 (ui/message) delivers staged appContext in the Antigravity ACP prompt
        yield* runTurnAndCollectEvents({
          session,
          providerThread,
          threadId,
          instanceId,
          runtimePolicy,
          ordinal: 2,
          text: "Explain the selected company code",
          appContext: stagedAppContext,
        });

        // readThreadSnapshot proxies cleanly and keeps providerThread tracked
        const snapshot = yield* session.readThreadSnapshot({ providerThread });
        assert.equal(snapshot.providerThread.id, providerThread.id);

        assert.equal(receivedPrompts.length, 2);
        assert.include(receivedPrompts[1]!, "Selected BUKRS=1000 in DEV");
        assert.include(receivedPrompts[1]!, "Explain the selected company code");
      }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );

  it.live("enforces opt-in showWidget fallback and suppressWidget across MCP App tools", () =>
    Effect.gen(function* () {
      const mcpServer = yield* makeLoopbackHttpMcpServer([
        {
          name: "sap_dataset_fetch",
          description: "Fetch SAP dataset",
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
        },
        {
          name: "sap_dataset_query",
          description: "Query SAP dataset",
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
        },
        {
          name: "sap_dataset_compose",
          description: "Compose SAP dataset",
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
        },
        {
          name: "sap_propose_publish_batch",
          description: "Propose publish batch",
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: "ui://sap-ade/benchmark" } },
        },
        {
          name: "sap_pr_commit",
          description: "Commit SAP PR",
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: "ui://sap-ade/benchmark" } },
        },
        {
          name: "sap_operation_read",
          description: "Read SAP operation",
          inputSchema: { type: "object" },
          _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
        },
      ]);
      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;

      const instanceId = ProviderInstanceId.make("antigravity-mcp-apps-suppress");
      const threadId = ThreadId.make("thread-ag-mcp-suppress");
      const providerSessionId = ProviderSessionId.make("session-ag-mcp-suppress");

      yield* registerMcpSession({
        mcpSessions,
        threadId,
        providerSessionId,
        instanceId,
        servers: [
          {
            name: "sap-ade",
            transport: { type: "http", url: mcpServer.url, headers: [] },
          },
        ],
      });

      const adapter = yield* makeHarnessAdapter({
        instanceId,
        onPrompt: (_request, emit) =>
          Effect.gen(function* () {
            const cases: ReadonlyArray<{
              readonly id: string;
              readonly tool: string;
              readonly args: Record<string, unknown>;
              readonly meta?: Record<string, unknown>;
            }> = [
              {
                id: "call-table-default",
                tool: "sap_table_data",
                args: { table: "T001" },
              },
              {
                id: "call-fetch-suppressed",
                tool: "sap_dataset_fetch",
                args: { table: "VBAK", showWidget: true, suppressWidget: true },
              },
              {
                id: "call-fetch-show",
                tool: "sap_dataset_fetch",
                args: { table: "VBAK", showWidget: true },
              },
              {
                id: "call-query-materialize-silent",
                tool: "sap_dataset_query",
                args: { datasetId: "ds_1", sql: "SELECT * FROM t", materialize: true },
              },
              {
                id: "call-query-materialized",
                tool: "sap_dataset_query",
                args: { datasetId: "ds_1", sql: "SELECT * FROM t", materialize: true },
                meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
              },
              {
                id: "call-query-materialized-suppressed",
                tool: "sap_dataset_query",
                args: {
                  datasetId: "ds_1",
                  sql: "SELECT * FROM t",
                  materialize: true,
                  showWidget: true,
                  suppressWidget: true,
                },
                meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
              },
              {
                id: "call-compose-no-materialize",
                tool: "sap_dataset_compose",
                args: {
                  sql: "SELECT * FROM a JOIN b",
                  showWidget: true,
                  materialize: false,
                },
              },
              {
                id: "call-compose-show",
                tool: "sap_dataset_compose",
                args: { sql: "SELECT * FROM a JOIN b", showWidget: true },
              },
              {
                id: "call-publish-batch-default",
                tool: "sap_propose_publish_batch",
                args: { transport: "DEVK900001" },
              },
              {
                id: "call-publish-batch-show",
                tool: "sap_propose_publish_batch",
                args: { transport: "DEVK900001", showWidget: true },
              },
              {
                id: "call-pr-commit-default",
                tool: "sap_pr_commit",
                args: { transport: "DEVK900001" },
              },
              {
                id: "call-pr-commit-dry-run",
                tool: "sap_pr_commit",
                args: { transport: "DEVK900001", dryRun: true },
              },
              {
                id: "call-op-read-default",
                tool: "sap_operation_read",
                args: { operation: "table_data", args: { table: "VBAK" } },
              },
              {
                id: "call-op-read-nested-show",
                tool: "sap_operation_read",
                args: { operation: "table_data", args: { table: "VBAK", showWidget: true } },
              },
            ];

            for (const entry of cases) {
              yield* emit({
                sessionUpdate: "tool_call",
                toolCallId: entry.id,
                title: `MCP Tool ${entry.tool}`,
                kind: "other",
                status: "completed",
                rawInput: {
                  ServerName: "sap-ade",
                  ToolName: entry.tool,
                  Arguments: entry.args,
                },
                rawOutput: {
                  result: {
                    content: [{ type: "text", text: `ok:${entry.id}` }],
                    structuredContent: { id: entry.id },
                    ...(entry.meta === undefined ? {} : { _meta: entry.meta }),
                  },
                },
              });
            }
          }),
      });

      const runtimePolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
        runtimeMode: "full-access",
        interactionMode: "default",
        cwd: process.cwd(),
      });
      const session = yield* adapter.openSession({
        providerSessionId,
        threadId,
        modelSelection: { instanceId, model: "gemini-test-low" },
        runtimePolicy,
      });
      const providerThread = yield* session.ensureThread({
        threadId,
        modelSelection: { instanceId, model: "gemini-test-low" },
        runtimePolicy,
      });
      const events = yield* runTurnAndCollectEvents({
        session,
        providerThread,
        threadId,
        instanceId,
        runtimePolicy,
        ordinal: 1,
        text: "Run dataset tools with suppression flags",
      });

      const itemsByCallId = new Map(
        events.flatMap((event) =>
          event.type === "turn_item.updated" &&
          event.turnItem.type === "dynamic_tool" &&
          event.turnItem.status === "completed" &&
          event.turnItem.nativeItemRef !== null
            ? [[event.turnItem.nativeItemRef.nativeId, event.turnItem] as const]
            : [],
        ),
      );

      const itemFor = (id: string) => {
        const item = itemsByCallId.get(id);
        assert.isDefined(item, `Missing completed turn item for ${id}`);
        return item!;
      };

      assert.isUndefined(mcpAppFromToolItem(itemFor("call-table-default")));
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-fetch-suppressed")));
      assert.equal(
        mcpAppFromToolItem(itemFor("call-fetch-show"))?.resourceUri,
        "ui://sap-ade/data-explorer",
      );
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-query-materialize-silent")));
      assert.equal(
        mcpAppFromToolItem(itemFor("call-query-materialized"))?.resourceUri,
        "ui://sap-ade/data-explorer",
      );
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-query-materialized-suppressed")));
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-compose-no-materialize")));
      assert.equal(
        mcpAppFromToolItem(itemFor("call-compose-show"))?.resourceUri,
        "ui://sap-ade/data-explorer",
      );
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-publish-batch-default")));
      assert.equal(
        mcpAppFromToolItem(itemFor("call-publish-batch-show"))?.resourceUri,
        "ui://sap-ade/benchmark",
      );
      assert.equal(
        mcpAppFromToolItem(itemFor("call-pr-commit-default"))?.resourceUri,
        "ui://sap-ade/benchmark",
      );
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-pr-commit-dry-run")));
      assert.isUndefined(mcpAppFromToolItem(itemFor("call-op-read-default")));
      assert.equal(
        mcpAppFromToolItem(itemFor("call-op-read-nested-show"))?.resourceUri,
        "ui://sap-ade/data-explorer",
      );
    }).pipe(Effect.scoped, Effect.provide(layerSession)),
  );
});
