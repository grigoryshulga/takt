import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProviderSessionId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { EMPTY_MCP_PROVIDER_SESSION_TOOLS } from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { OpenCodeAdapterDriver } from "@t3tools/provider-opencode/server";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Adapter from "@t3tools/provider-opencode/server/v2/adapter";
import * as OpenCode2Client from "@t3tools/provider-opencode/server/v2/OpenCode2Client";
import * as OpenCode2Server from "@t3tools/provider-opencode/server/v2/OpenCode2Server";
import { OpenCodeSettings } from "@t3tools/provider-opencode/settings";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const testLayer = Layer.mergeAll(
  AdapterHarness.testLayer(),
  NodeServices.layer,
  NodeCrypto.layer,
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(HostProcess.Environment, {}),
);
const TEST_SETTINGS = Schema.decodeSync(OpenCodeSettings)({ serverUrl: "http://test.invalid" });
const WORKSPACE_CWD = "/workspace/opencode-mcp-thread-id";
const LAUNCH_V1_THREAD_ID = ThreadId.make("mcp:launch:opencode-v1-test");
const LAUNCH_V2_THREAD_ID = ThreadId.make("mcp:launch:opencode-v2-test");

const sapAdeStdioServer = {
  name: "sap-ade",
  transport: {
    type: "stdio" as const,
    command: "node",
    args: ["mcp-stdio-bridge.mjs"],
    env: [
      { name: "SAP_ADE_CLIENT", value: "100", sensitive: false },
      { name: "T3CODE_THREAD_ID", value: "stale-thread-id", sensitive: false },
    ],
  },
};

const makePolicy = () =>
  ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd: WORKSPACE_CWD,
  });

const setSapAdeMcpSession = (
  threadId: ThreadId,
  instanceId: ProviderInstanceId,
  providerSessionId: string,
) =>
  Effect.gen(function* () {
    yield* (yield* McpProviderSessions.McpProviderSessions).set({
      environmentId: EnvironmentId.make("environment-opencode-thread-id-test"),
      threadId,
      providerSessionId,
      providerInstanceId: instanceId,
      endpoint: "http://t3.invalid/mcp",
      authorizationHeader: "Bearer test",
      browserToolsAvailable: false,
      tools: {
        ...EMPTY_MCP_PROVIDER_SESSION_TOOLS,
        servers: [sapAdeStdioServer],
      },
    });
  });

const emptyEventStream = () => ({
  [Symbol.asyncIterator]: () => ({
    next: () => new Promise<IteratorResult<unknown>>(() => {}),
  }),
});

describe("OpenCode stdio MCP T3CODE_THREAD_ID injection", () => {
  it.effect("v1 passes current mcp:launch threadId and overrides stale T3CODE_THREAD_ID", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("opencode-v1-thread-id");
      const providerSessionId = ProviderSessionId.make("session-opencode-v1-thread-id");
      const addedMcp: Array<{ readonly name: string; readonly config: Record<string, unknown> }> =
        [];

      yield* setSapAdeMcpSession(LAUNCH_V1_THREAD_ID, instanceId, providerSessionId);

      const client = {
        mcp: {
          add: async (input: { name: string; config: Record<string, unknown> }) => {
            addedMcp.push(input);
            return { data: { [input.name]: { status: "connected" } } };
          },
        },
        event: {
          subscribe: async () => ({ stream: emptyEventStream() }),
        },
        session: {
          create: async () => ({ data: { id: "root", time: { created: 1, updated: 1 } } }),
          get: async ({ sessionID }: { sessionID: string }) => ({
            data: { id: sessionID, directory: WORKSPACE_CWD, time: { created: 1, updated: 1 } },
          }),
          update: async ({ sessionID }: { sessionID: string }) => ({
            data: { id: sessionID, time: { created: 1, updated: 1 } },
          }),
          messages: async () => ({ data: [] }),
          promptAsync: async () => ({ data: true }),
          abort: async () => ({ data: true }),
          children: async () => ({ data: [] }),
        },
      };

      const baseHost = yield* ProviderHost.ProviderHost;
      const adapter = yield* OpenCodeAdapterDriver.create({
        instanceId,
        displayName: "OpenCode",
        enabled: true,
        config: TEST_SETTINGS,
        environment: [],
      }).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
          connectToOpenCodeServer: () =>
            Effect.succeed({
              url: "http://test.invalid",
              version: "1.14.19",
              external: false,
              exitCode: Effect.never,
            }),
          createOpenCodeSdkClient: () => Effect.succeed(client),
        } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
        Effect.provideService(ProviderHost.ProviderHost, {
          ...baseHost,
          paths: { ...baseHost.paths, cwd: WORKSPACE_CWD },
        }),
        Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
          offer: () => Effect.void,
          take: Effect.never,
        }),
      );

      yield* AdapterHarness.open(adapter, {
        threadId: LAUNCH_V1_THREAD_ID,
        providerSessionId,
        modelSelection: { instanceId, model: "anthropic/claude-sonnet", options: [] },
        runtimePolicy: makePolicy(),
      });

      const sapEntry = addedMcp.find((entry) => entry.name === "sap-ade");
      assert.isDefined(sapEntry);
      assert.deepStrictEqual(sapEntry!.config, {
        type: "local",
        command: ["node", "mcp-stdio-bridge.mjs"],
        environment: {
          SAP_ADE_CLIENT: "100",
          T3CODE_THREAD_ID: LAUNCH_V1_THREAD_ID,
        },
      });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("v2 passes current mcp:launch threadId and overrides stale T3CODE_THREAD_ID", () =>
    Effect.gen(function* () {
      const instanceId = ProviderInstanceId.make("opencode-v2-thread-id");
      const providerSessionId = ProviderSessionId.make("session-opencode-v2-thread-id");
      const addedMcp: Array<{ readonly server: string; readonly body: Record<string, unknown> }> =
        [];

      yield* setSapAdeMcpSession(LAUNCH_V2_THREAD_ID, instanceId, providerSessionId);

      const sessionInfo = {
        id: "ses_opencode_v2_thread_id",
        title: "test",
        permissions: [],
        projectID: "global",
        model: { id: "big-pickle", providerID: "opencode", variant: "default" },
        cost: 0,
        tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
        time: { created: 1790656601394, updated: 1790656601394 },
        location: { directory: WORKSPACE_CWD },
      };

      const stubHttp = HttpClient.make((request) =>
        Effect.sync(() => {
          const url = new URL(request.url);
          const mcpMatch = /^\/api\/experimental\/mcp\/([^/]+)$/.exec(url.pathname);
          if (mcpMatch !== null && request.method === "PUT") {
            const raw = request.body._tag === "Uint8Array" ? request.body.body : undefined;
            const text = raw === undefined ? "{}" : new TextDecoder().decode(raw);
            addedMcp.push({
              server: decodeURIComponent(mcpMatch[1]!),
              body: JSON.parse(text) as Record<string, unknown>,
            });
            return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
          }
          if (request.method === "GET" && url.pathname === "/api/event") {
            const stream = new ReadableStream<Uint8Array>({
              start() {
                // Keep SSE stream open without emitting events.
              },
            });
            return HttpClientResponse.fromWeb(
              request,
              new Response(stream, { headers: { "content-type": "text/event-stream" } }),
            );
          }
          if (request.method === "GET" && url.pathname === "/api/model") {
            return HttpClientResponse.fromWeb(
              request,
              new Response(
                JSON.stringify({
                  location: { directory: WORKSPACE_CWD },
                  data: [
                    {
                      id: "big-pickle",
                      modelID: "big-pickle",
                      providerID: "opencode",
                      family: "big-pickle",
                      name: "Big Pickle",
                      compatibility: { reasoningField: "reasoning_content" },
                      package: "@opencode/ai/providers/openai-compatible",
                      settings: {
                        apiKey: "public",
                        baseURL: "https://opencode.ai/zen/v1",
                        provider: "opencode",
                      },
                      capabilities: { tools: true, input: ["text"], output: ["text"] },
                      variants: [],
                      time: { released: 1760659200000 },
                      cost: [{ input: 0, output: 0, cache: { read: 0, write: 0 } }],
                      status: "active",
                      enabled: true,
                      limit: { context: 200000, input: 160000, output: 32000 },
                    },
                  ],
                }),
                { headers: { "content-type": "application/json" } },
              ),
            );
          }
          if (request.method === "GET" && url.pathname === "/api/agent") {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ data: [] }), {
                headers: { "content-type": "application/json" },
              }),
            );
          }
          if (request.method === "GET" && url.pathname === "/api/command") {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ data: [] }), {
                headers: { "content-type": "application/json" },
              }),
            );
          }
          if (request.method === "POST" && url.pathname === "/api/session") {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ data: sessionInfo }), {
                headers: { "content-type": "application/json" },
              }),
            );
          }
          if (request.method === "GET" && url.pathname === `/api/session/${sessionInfo.id}`) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ data: sessionInfo }), {
                headers: { "content-type": "application/json" },
              }),
            );
          }
          if (request.method === "POST" && url.pathname.endsWith("/prompt")) {
            return HttpClientResponse.fromWeb(
              request,
              new Response(JSON.stringify({ message: "stop-after-mcp-add" }), {
                status: 500,
                headers: { "content-type": "application/json" },
              }),
            );
          }
          return HttpClientResponse.fromWeb(request, new Response(null, { status: 204 }));
        }),
      );

      const baseHost = yield* ProviderHost.ProviderHost;
      const opencode = yield* OpenCode2Client.make.pipe(
        Effect.provideService(HttpClient.HttpClient, stubHttp),
      );
      const connection = {
        ...(yield* opencode.connect({ baseUrl: "http://opencode2.test", password: "test" })),
        url: "http://opencode2.test",
        version: "2.3.0",
        external: true,
        environment: {},
      };
      const server = OpenCode2Server.OpenCode2Server.of({
        withConnection: (use) => use(connection),
        forget: Effect.void,
        closeIdle: Effect.void,
        isRunning: Effect.succeed(true),
        connections: Stream.never,
      });

      const adapter = yield* OpenCode2Adapter.make(instanceId).pipe(
        Effect.provideService(OpenCode2Server.OpenCode2Server, server),
        Effect.provideService(ProviderHost.ProviderHost, {
          ...baseHost,
          paths: { ...baseHost.paths, cwd: WORKSPACE_CWD },
        }),
      );

      const harness = yield* AdapterHarness.open(adapter, {
        threadId: LAUNCH_V2_THREAD_ID,
        providerSessionId,
        modelSelection: { instanceId, model: "opencode/big-pickle", options: [] },
        runtimePolicy: makePolicy(),
      });
      const thread = yield* harness.ensureThread({
        threadId: LAUNCH_V2_THREAD_ID,
        title: "v2-mcp-thread-id",
        modelSelection: { instanceId, model: "opencode/big-pickle", options: [] },
        runtimePolicy: makePolicy(),
      });
      const turnExit = yield* Effect.exit(thread.startTurn("hello"));
      assert.isTrue(Exit.isFailure(turnExit) || Exit.isSuccess(turnExit));

      const sapEntry = addedMcp.find((entry) => entry.server.endsWith("-sap-ade"));
      assert.isDefined(sapEntry);
      assert.deepStrictEqual(sapEntry!.body.config, {
        type: "local",
        command: ["node", "mcp-stdio-bridge.mjs"],
        environment: {
          SAP_ADE_CLIENT: "100",
          T3CODE_THREAD_ID: LAUNCH_V2_THREAD_ID,
        },
        disabled: true,
      });
    }).pipe(Effect.provide(testLayer)),
  );
});
