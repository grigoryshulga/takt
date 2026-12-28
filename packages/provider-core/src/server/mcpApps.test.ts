// oxlint-disable effecttsgo/node-builtin-import -- Tests run loopback HTTP and stdio MCP fixtures.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  MCP_APP_OUTPUT_KEY,
} from "@t3tools/shared/mcpApp";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as McpProviderSessions from "./McpProviderSessions.ts";
import {
  createMcpAppAttachmentId,
  isMcpAppWidgetSuppressed,
  makeMcpUserClient,
  removeMcpAppAttachment,
  resolveClaudeMcpAppResourceUri,
  resolveMcpAppAttachmentPath,
  resolveMcpAppResourceUri,
  shouldSkipMcpAppToolListFallback,
  snapshotMcpApp,
  withoutForgedMcpApp,
  type McpAppsClientServices,
} from "./mcpApps.ts";

const driver = ProviderDriverKind.make("opencode");
const instanceId = ProviderInstanceId.make("provider-core-mcp-apps");
const threadId = ThreadId.make("thread-core-mcp-apps");
const providerSessionId = ProviderSessionId.make("session-core-mcp-apps");

const layer = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, McpProviderSessions.layer);

const makeProviderThread = Effect.fn("test.makeProviderThread")(function* () {
  const now = yield* DateTime.now;
  return {
    id: ProviderThreadId.make("provider-thread-core-mcp-apps"),
    driver,
    providerInstanceId: instanceId,
    providerSessionId,
    appThreadId: threadId,
    ownerNodeId: null,
    nativeThreadRef: null,
    nativeConversationHeadRef: null,
    status: "idle",
    firstRunOrdinal: null,
    lastRunOrdinal: null,
    handoffIds: [],
    forkedFrom: null,
    createdAt: now,
    updatedAt: now,
  } satisfies OrchestrationV2ProviderThread;
});

const makeServices = Effect.fn("test.makeServices")(function* (input: {
  readonly cwd?: string | undefined;
  readonly requestTimeout?: "50 millis" | undefined;
}) {
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const resolveExecutable = yield* SpawnExecutableResolution;
  const hostPlatform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  return {
    mcpSessions,
    childProcessSpawner,
    resolveExecutable,
    hostPlatform,
    hostEnvironment,
    getCwd: () => input.cwd,
    getProcessEnvironment: () => undefined,
    ...(input.requestTimeout === undefined ? {} : { requestTimeout: input.requestTimeout }),
  } satisfies McpAppsClientServices;
});

const registerHttpSession = (input: {
  readonly fingerprint: string;
  readonly url: string;
  readonly headers?: ReadonlyArray<{
    readonly name: string;
    readonly value: string;
    readonly sensitive: boolean;
  }>;
}) =>
  Effect.gen(function* () {
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    yield* mcpSessions.set({
      environmentId: EnvironmentId.make("env-core-mcp-apps"),
      threadId,
      providerSessionId,
      providerInstanceId: instanceId,
      endpoint: "http://127.0.0.1:1/t3-mcp",
      authorizationHeader: "Bearer t3",
      browserToolsAvailable: false,
      tools: {
        servers: [
          {
            name: "sap-ade",
            transport: {
              type: "http",
              url: input.url,
              headers: input.headers ?? [],
            },
          },
        ],
        disabledSkills: [],
        fingerprint: input.fingerprint,
      },
    });
  });

const makeLoopbackHttpMcpServer = Effect.fn("test.makeLoopbackHttpMcpServer")(function* () {
  const initializeCapabilities: Array<unknown> = [];
  const authHeaders: Array<string | undefined> = [];
  const clientHeaders: Array<string | undefined> = [];
  const deleteSessionIds: Array<string | undefined> = [];
  const readResourceCalls: Array<string> = [];
  const callToolRequests: Array<{ readonly name: string; readonly arguments: unknown }> = [];
  const pingReplies: Array<unknown> = [];
  let listToolsCalls = 0;
  let failResource = false;
  const sessionId = "core-http-session-1";

  const page1 = [
    {
      name: "sap_tool_one",
      description: "First tool",
      inputSchema: { type: "object", properties: { id: { type: "string" } } },
      annotations: { readOnlyHint: true, title: "First" },
      _meta: { ui: { resourceUri: "ui://sap-ade/one" } },
    },
  ];
  const page2 = [
    {
      name: "sap_tool_two",
      description: "Second tool",
      inputSchema: { type: "object" },
    },
  ];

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
        readonly result?: unknown;
      };
      if (message.method === undefined && message.id === "srv-ping") {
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
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              protocolVersion: "2025-06-18",
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: "core-test", version: "1.0.0" },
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
                ? { tools: page1, nextCursor: "page-2" }
                : { tools: page2 },
          }),
        );
        return;
      }
      if (message.method === "tools/call") {
        const name = String(message.params?.name ?? "");
        const args = message.params?.arguments;
        callToolRequests.push({ name, arguments: args });
        if (name === "sap_tool_two") {
          res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": sessionId });
          res.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: "srv-ping",
              method: "ping",
              params: {},
            })}\n\n`,
          );
          res.write(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              result: {
                content: [{ type: "text", text: "called second" }],
                structuredContent: { ok: true, args },
              },
            })}\n\n`,
          );
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              content: [{ type: "text", text: `called ${name}` }],
              structuredContent: { tool: name, args },
            },
          }),
        );
        return;
      }
      if (message.method === "resources/read") {
        const uri = String(message.params?.uri ?? "");
        readResourceCalls.push(uri);
        if (failResource) {
          res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
          res.end(
            JSON.stringify({
              jsonrpc: "2.0",
              id: message.id,
              error: { code: -32002, message: "unavailable" },
            }),
          );
          return;
        }
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": sessionId });
        res.end(
          JSON.stringify({
            jsonrpc: "2.0",
            id: message.id,
            result: {
              contents: [{ uri, mimeType: "text/plain", text: "resource text" }],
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
  const url = `http://127.0.0.1:${address.port}/mcp`;
  return {
    url,
    initializeCapabilities,
    authHeaders,
    clientHeaders,
    deleteSessionIds,
    readResourceCalls,
    callToolRequests,
    pingReplies,
    get listToolsCalls() {
      return listToolsCalls;
    },
    failNextResource: () => {
      failResource = true;
    },
    recoverResource: () => {
      failResource = false;
    },
  };
});

const STARDDIO_MCP_SCRIPT = `
import * as fs from "node:fs";
import * as readline from "node:readline";

const marker = process.env.TEST_STDIO_EXIT_MARKER;
const writeExit = (reason) => {
  if (marker) fs.appendFileSync(marker, reason + ":" + process.pid + "\\n", "utf8");
};
process.on("SIGTERM", () => {
  writeExit("SIGTERM");
  process.exit(0);
});
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const send = (payload) => process.stdout.write(JSON.stringify(payload) + "\\n");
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
        serverInfo: { name: "stdio-test", version: "1.0.0" },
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
          tools: [{ name: "stdio_probe", inputSchema: { type: "object" } }],
          nextCursor: "stdio-page-2",
        },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { tools: [{ name: "stdio_second", inputSchema: { type: "object" } }] },
    });
    return;
  }
  if (msg.method === "tools/call") {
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
  send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
});
rl.on("close", () => {
  writeExit("EOF");
  process.exit(0);
});
`;

describe("provider-core mcpApps", () => {
  it.effect("applies SAP suppression rules and rejects forged app references", () =>
    Effect.sync(() => {
      assert.isTrue(isMcpAppWidgetSuppressed({ Arguments: { suppressWidget: true } }));
      assert.isTrue(isMcpAppWidgetSuppressed({ args: { suppressWidget: true } }));
      assert.isFalse(isMcpAppWidgetSuppressed({ suppressWidget: false }));
      assert.isTrue(
        shouldSkipMcpAppToolListFallback("sap_dataset_query", {
          showWidget: true,
          materialize: false,
        }),
      );
      assert.isFalse(
        shouldSkipMcpAppToolListFallback("sap_dataset_query", {
          showWidget: true,
          materialize: true,
        }),
      );
      // Universal default-opt-in for all sap_* tools except sap_pr_commit (when dryRun !== true).
      assert.isTrue(shouldSkipMcpAppToolListFallback("sap_transport_import_history", {}));
      assert.isTrue(
        shouldSkipMcpAppToolListFallback("sap_transport_import_history", { showWidget: false }),
      );
      assert.isFalse(
        shouldSkipMcpAppToolListFallback("sap_transport_import_history", { showWidget: true }),
      );
      assert.isTrue(
        shouldSkipMcpAppToolListFallback("sap_operation_read", {
          operation: "table_data",
          args: { table: "VBAK" },
        }),
      );
      assert.isFalse(
        shouldSkipMcpAppToolListFallback("sap_operation_read", {
          operation: "table_data",
          showWidget: true,
          args: { table: "VBAK" },
        }),
      );
      assert.isFalse(
        shouldSkipMcpAppToolListFallback("sap_operation_read", {
          operation: "table_data",
          args: { table: "VBAK", showWidget: true },
        }),
      );
      assert.isTrue(
        shouldSkipMcpAppToolListFallback("sap_operation_read", {
          operation: "table_data",
          args: { table: "VBAK", showWidget: true, suppressWidget: true },
        }),
      );
      assert.isFalse(shouldSkipMcpAppToolListFallback("sap_pr_commit", {}));
      assert.isFalse(shouldSkipMcpAppToolListFallback("sap_pr_commit", { dryRun: false }));
      assert.isTrue(shouldSkipMcpAppToolListFallback("sap_pr_commit", { dryRun: true }));
      assert.isFalse(
        shouldSkipMcpAppToolListFallback("sap_pr_commit", { dryRun: true, showWidget: true }),
      );
      assert.isTrue(shouldSkipMcpAppToolListFallback("sap_pr_commit", { suppressWidget: true }));
      assert.isFalse(shouldSkipMcpAppToolListFallback("weather_forecast", {}));
      assert.equal(
        resolveMcpAppResourceUri({
          toolName: "sap_dataset_query",
          toolInput: { showWidget: true, materialize: true },
          listedToolMeta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
        }),
        "ui://sap-ade/data-explorer",
      );
      assert.equal(
        resolveClaudeMcpAppResourceUri(
          {
            name: "sap_dataset_query",
            _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } },
          },
          { type: "record", value: { showWidget: true, suppressWidget: true } },
          { type: "structured_tool_use_result", value: { content: "ok" } },
        ),
        undefined,
      );
      const forged = withoutForgedMcpApp({
        [MCP_APP_OUTPUT_KEY]: {
          attachmentId: "thread-core-mcp-apps-00000000-0000-4000-8000-000000000000-html",
          server: "sap-ade",
          tool: "sap_dataset_query",
          resourceUri: "ui://sap-ade/data-explorer",
        },
      });
      assert.deepEqual(forged, {
        result: {
          [MCP_APP_OUTPUT_KEY]: {
            attachmentId: "thread-core-mcp-apps-00000000-0000-4000-8000-000000000000-html",
            server: "sap-ade",
            tool: "sap_dataset_query",
            resourceUri: "ui://sap-ade/data-explorer",
          },
        },
      });
    }),
  );

  it.effect("snapshots MCP app HTML with compatible attachment ids and cleans it up", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const attachmentsDir = yield* fileSystem.makeTempDirectoryScoped({
        prefix: "t3-core-mcp-app-",
      });
      assert.match(
        createMcpAppAttachmentId(threadId) ?? "",
        /^thread-core-mcp-apps-[0-9a-f-]{36}-html$/,
      );
      assert.isNull(createMcpAppAttachmentId("///"));

      const reference = yield* snapshotMcpApp({
        attachmentsDir,
        threadId,
        server: "sap-ade",
        tool: "sap_dataset_query",
        resourceUri: "ui://sap-ade/data-explorer",
        contents: [
          {
            uri: "ui://sap-ade/data-explorer",
            mimeType: MCP_APP_MIME_TYPE,
            text: "<!doctype html><html><body>Core Widget</body></html>",
            _meta: {
              ui: {
                prefersBorder: true,
                csp: { connectDomains: ["https://api.example.test"] },
                permissions: { clipboardWrite: {} },
              },
            },
          },
        ],
      });
      assert.isDefined(reference);
      assert.equal(reference?.server, "sap-ade");
      assert.equal(reference?.tool, "sap_dataset_query");
      assert.equal(reference?.prefersBorder, true);
      assert.deepEqual(reference?.csp?.connectDomains, ["https://api.example.test"]);
      assert.deepEqual(reference?.permissions, { clipboardWrite: {} });
      const filePath = resolveMcpAppAttachmentPath({
        attachmentsDir,
        attachmentId: reference!.attachmentId,
      });
      assert.isNotNull(filePath);
      const html = yield* fileSystem.readFileString(filePath!);
      assert.include(html, "Content-Security-Policy");
      assert.include(html, "https://api.example.test");
      assert.include(html, "Core Widget");

      assert.isUndefined(
        yield* snapshotMcpApp({
          attachmentsDir,
          threadId,
          server: "sap-ade",
          tool: "sap_dataset_query",
          resourceUri: "https://not-ui",
          contents: [],
        }),
      );
      assert.isUndefined(
        yield* snapshotMcpApp({
          attachmentsDir,
          threadId,
          server: "sap-ade",
          tool: "sap_dataset_query",
          resourceUri: "ui://sap-ade/data-explorer",
          contents: [
            {
              uri: "ui://sap-ade/data-explorer",
              mimeType: "text/plain",
              text: "not an app",
            },
          ],
        }),
      );

      yield* removeMcpAppAttachment({
        attachmentsDir,
        attachmentId: reference!.attachmentId,
      });
      assert.isFalse(yield* fileSystem.exists(filePath!));
    }).pipe(Effect.provide(layer)),
  );

  it.live("supports HTTP MCP pagination, caching, config reset, actions, and session cleanup", () =>
    Effect.gen(function* () {
      const mcpServer = yield* makeLoopbackHttpMcpServer();
      yield* registerHttpSession({
        fingerprint: "fp-1",
        url: mcpServer.url,
        headers: [
          { name: "Authorization", value: "Bearer core-secret", sensitive: true },
          { name: "x-sap-ade-client", value: "100", sensitive: false },
        ],
      });
      const services = yield* makeServices({});
      const providerThread = yield* makeProviderThread();
      const sessionScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(sessionScope, Exit.void));

      const client = yield* makeMcpUserClient({
        sessionScope,
        driver,
        services,
      });

      const tools = yield* client.mcpApps.listTools({ providerThread, server: "sap-ade" });
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ["sap_tool_one", "sap_tool_two"],
      );
      assert.equal((tools[0] as { readonly description?: string }).description, "First tool");
      assert.deepEqual(tools[0]?.annotations, { readOnlyHint: true, title: "First" });
      assert.deepEqual(tools[0]?._meta, { ui: { resourceUri: "ui://sap-ade/one" } });
      assert.equal(mcpServer.listToolsCalls, 1);
      assert.deepEqual(mcpServer.initializeCapabilities[0], {
        extensions: {
          [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
        },
      });
      assert.isTrue(mcpServer.authHeaders.every((header) => header === "Bearer core-secret"));
      assert.isTrue(mcpServer.clientHeaders.every((header) => header === "100"));

      const cached = yield* client.listToolsCached({ providerThread, server: "sap-ade" });
      assert.deepEqual(
        cached.map((tool) => tool.name),
        ["sap_tool_one", "sap_tool_two"],
      );
      assert.equal(mcpServer.listToolsCalls, 1);

      // A changed session fingerprint drops the cached client and tools.
      yield* registerHttpSession({
        fingerprint: "fp-2",
        url: mcpServer.url,
        headers: [{ name: "x-sap-ade-client", value: "800", sensitive: false }],
      });
      const refreshed = yield* client.listToolsCached({ providerThread, server: "sap-ade" });
      assert.deepEqual(
        refreshed.map((tool) => tool.name),
        ["sap_tool_one", "sap_tool_two"],
      );
      assert.equal(mcpServer.listToolsCalls, 2);
      assert.equal(mcpServer.initializeCapabilities.length, 2);
      assert.isTrue(mcpServer.deleteSessionIds.includes("core-http-session-1"));

      const callResult = yield* client.mcpApps.callTool({
        providerThread,
        server: "sap-ade",
        tool: "sap_tool_two",
        arguments: { format: "csv" },
      });
      assert.deepEqual(callResult.content, [{ type: "text", text: "called second" }]);
      assert.deepEqual(callResult.structuredContent, {
        ok: true,
        args: { format: "csv" },
      });
      assert.deepEqual(mcpServer.pingReplies, [{}]);
      assert.deepEqual(mcpServer.callToolRequests.at(-1), {
        name: "sap_tool_two",
        arguments: { format: "csv" },
      });

      const resource = yield* client.mcpApps.readResource({
        providerThread,
        server: "sap-ade",
        uri: "ui://sap-ade/one",
      });
      assert.equal(resource.contents.length, 1);
      assert.deepEqual(mcpServer.readResourceCalls, ["ui://sap-ade/one"]);

      mcpServer.failNextResource();
      const failedResource = yield* client.mcpApps
        .readResource({ providerThread, server: "sap-ade", uri: "ui://sap-ade/one" })
        .pipe(Effect.flip);
      assert.equal(failedResource._tag, "ProviderAdapterProtocolError");
      mcpServer.recoverResource();

      yield* Scope.close(sessionScope, Exit.void);
      assert.isTrue(mcpServer.deleteSessionIds.length >= 2);
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("times out a hanging MCP request and reports it as a protocol error", () =>
    Effect.gen(function* () {
      const server = NodeHttp.createServer((req, res) => {
        const chunks: Array<Buffer> = [];
        req.on("data", (chunk: Buffer) => chunks.push(chunk));
        req.on("end", () => {
          const message = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
            readonly id?: unknown;
            readonly method?: string;
          };
          if (message.method === "initialize") {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                id: message.id,
                result: {
                  protocolVersion: "2025-06-18",
                  capabilities: { tools: {} },
                  serverInfo: { name: "hang", version: "1.0.0" },
                },
              }),
            );
            return;
          }
          if (message.method === "notifications/initialized") {
            res.writeHead(202).end();
            return;
          }
          // Leave tools/list unanswered.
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
      yield* registerHttpSession({
        fingerprint: "fp-timeout",
        url: `http://127.0.0.1:${address.port}/mcp`,
      });
      const services = yield* makeServices({ requestTimeout: "50 millis" });
      const providerThread = yield* makeProviderThread();
      const sessionScope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(sessionScope, Exit.void));
      const client = yield* makeMcpUserClient({ sessionScope, driver, services });
      const error = yield* client.mcpApps
        .listTools({ providerThread, server: "sap-ade" })
        .pipe(Effect.flip);
      if (error._tag === "ProviderAdapterProtocolError") {
        assert.include(error.detail, "timed out");
      } else {
        assert.fail(`Unexpected error: ${error._tag}`);
      }
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );

  it.live("supports stdio MCP servers with cwd/env, thread identity, and scope cleanup", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-core-stdio-mcp-" });
      const workDir = path.join(tempDir, "work");
      const scriptPath = path.join(tempDir, "stdio-mcp-server.mjs");
      const markerPath = path.join(tempDir, "exit-markers.log");
      yield* fileSystem.makeDirectory(workDir, { recursive: true });
      yield* fileSystem.writeFileString(scriptPath, STARDDIO_MCP_SCRIPT);

      const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
      yield* mcpSessions.set({
        environmentId: EnvironmentId.make("env-core-stdio"),
        threadId,
        providerSessionId,
        providerInstanceId: instanceId,
        endpoint: "http://127.0.0.1:1/t3-mcp",
        authorizationHeader: "Bearer t3",
        browserToolsAvailable: false,
        tools: {
          servers: [
            {
              name: "sap-ade",
              transport: {
                type: "stdio",
                command: process.execPath,
                args: [scriptPath],
                env: [
                  { name: "SAP_ADE_TEST_SYSTEM", value: "DEV", sensitive: false },
                  { name: "TEST_STDIO_EXIT_MARKER", value: markerPath, sensitive: false },
                ],
              },
            },
          ],
          disabledSkills: [],
          fingerprint: "stdio-fp-1",
        },
      });
      const services = yield* makeServices({ cwd: workDir });
      const providerThread = yield* makeProviderThread();
      const sessionScope = yield* Scope.make();
      const client = yield* makeMcpUserClient({ sessionScope, driver, services });

      const tools = yield* client.mcpApps.listTools({ providerThread, server: "sap-ade" });
      assert.deepEqual(
        tools.map((tool) => tool.name),
        ["stdio_probe", "stdio_second"],
      );
      const result = yield* client.mcpApps.callTool({
        providerThread,
        server: "sap-ade",
        tool: "stdio_probe",
        arguments: { target: "DEV" },
      });
      const structured = result.structuredContent as {
        readonly pid: number;
        readonly cwd: string;
        readonly threadId: string;
        readonly customEnv: string;
      };
      assert.equal(structured.cwd, workDir);
      assert.equal(structured.threadId, threadId);
      assert.equal(structured.customEnv, "DEV");
      const resource = yield* client.mcpApps.readResource({
        providerThread,
        server: "sap-ade",
        uri: "ui://sap-ade/one",
      });
      assert.equal(resource.contents.length, 1);

      yield* Scope.close(sessionScope, Exit.void);
      const markers = yield* fileSystem.readFileString(markerPath);
      assert.isTrue(
        markers.includes(`EOF:${structured.pid}`) || markers.includes(`SIGTERM:${structured.pid}`),
      );
    }).pipe(Effect.scoped, Effect.provide(layer)),
  );
});
