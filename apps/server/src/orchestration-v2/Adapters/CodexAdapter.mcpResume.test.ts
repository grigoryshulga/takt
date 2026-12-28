import { assert, describe, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
} from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { CodexSettings } from "@t3tools/contracts/settings";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import { MCP_APP_MIME_TYPE, MCP_APP_OUTPUT_KEY, readMcpAppReference } from "@t3tools/shared/mcpApp";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";

import { ServerConfig } from "../../config.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as CodexSampleUsage from "../../usage/CodexSampleUsage.ts";
import * as CodexAdapter from "./CodexAdapter.ts";
import { CODEX_DEFAULT_INSTANCE_ID, CODEX_DRIVER_KIND } from "./CodexAdapterSupport.ts";
import { codexRpcError, makeFakeCodexClient } from "./CodexFakeClient.ts";

const layerAdapterTest = Layer.merge(AdapterHarness.testLayer(), ServerSettings.layerTest());
const DEFAULT_CODEX_SETTINGS = Schema.decodeSync(CodexSettings)({});
const MODEL_SELECTION: ModelSelection = {
  instanceId: CODEX_DEFAULT_INSTANCE_ID,
  model: "gpt-5.4",
};

const makePolicy = (cwd: string, projectTag: string) =>
  ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd,
    environment: {
      PROJECT_TAG: Redacted.make(projectTag),
    },
  });

const makeMcpSession = (input: {
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly sapUrl: string;
  readonly confluenceUrl: string;
  readonly fingerprint: string;
}) => ({
  environmentId: EnvironmentId.make("env-codex-mcp-resume"),
  threadId: input.threadId,
  providerSessionId: input.providerSessionId,
  providerInstanceId: ProviderInstanceId.make("codex"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: `Bearer token-${input.fingerprint}`,
  browserToolsAvailable: true,
  tools: {
    servers: [
      {
        name: "sap-ade",
        transport: { type: "http" as const, url: input.sapUrl, headers: [] },
      },
      {
        name: "confluence",
        transport: { type: "http" as const, url: input.confluenceUrl, headers: [] },
      },
    ],
    disabledSkills: [],
    fingerprint: input.fingerprint,
  },
});

const makeProviderThread = (input: {
  readonly id: string;
  readonly appThreadId: ThreadId;
  readonly providerSessionId: ProviderSessionId;
  readonly nativeThreadId: string;
}): OrchestrationV2ProviderThread => ({
  id: ProviderThreadId.make(input.id),
  driver: CODEX_DRIVER_KIND,
  providerInstanceId: CODEX_DEFAULT_INSTANCE_ID,
  providerSessionId: input.providerSessionId,
  appThreadId: input.appThreadId,
  ownerNodeId: null,
  nativeThreadRef: {
    driver: CODEX_DRIVER_KIND,
    nativeId: input.nativeThreadId,
    strength: "strong",
  },
  nativeConversationHeadRef: null,
  status: "idle",
  firstRunOrdinal: 1,
  lastRunOrdinal: 1,
  handoffIds: [],
  forkedFrom: null,
  createdAt: DateTime.makeUnsafe(0),
  updatedAt: DateTime.makeUnsafe(0),
});

interface LoadedThreadState {
  readonly cwd: string | undefined;
  readonly config: Record<string, unknown>;
}

const openStatefulCodexHarness = Effect.fn("CodexAdapter.mcpResume.open")(function* (input: {
  readonly scenario: string;
  readonly openerPolicy: ProviderAdapter.ProviderAdapterRuntimePolicy;
  readonly projectConfigs: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly threadCwds: Readonly<Record<string, string>>;
}) {
  const loadedThreads = new Map<string, LoadedThreadState>();
  const events: Array<string> = [];
  const resumeParams: Array<Record<string, unknown>> = [];
  let failConfigRead = false;

  const fake = yield* makeFakeCodexClient({
    onRequest: (method, params, _ctrl, fallback) => {
      const record = (params ?? {}) as Record<string, unknown>;
      if (method === "config/read") {
        if (failConfigRead) {
          return Effect.fail(codexRpcError(method, -32603, "transient config read failure"));
        }
        const cwd = typeof record.cwd === "string" ? record.cwd : undefined;
        return Effect.succeed({
          config: {
            mcp_servers: (cwd === undefined ? undefined : input.projectConfigs[cwd]) ?? {},
          },
          origins: {},
        });
      }
      if (method === "thread/read") {
        const threadId = String(record.threadId ?? "");
        return Effect.succeed({
          thread: {
            id: threadId,
            preview: "",
            cwd: input.threadCwds[threadId],
            status: { type: loadedThreads.has(threadId) ? "idle" : "notLoaded" },
            historyMode: "paginated",
            createdAt: 1,
            updatedAt: 1,
            turns: [],
          },
        });
      }
      if (method === "thread/start") {
        const id = `native-${input.scenario}-start`;
        const cwd =
          typeof record.cwd === "string" ? record.cwd : (input.openerPolicy.cwd ?? undefined);
        const config = { ...(record.config as Record<string, unknown> | undefined) };
        loadedThreads.set(id, { cwd, config });
        events.push(`thread/start:${id}`);
        return Effect.succeed({
          thread: { id, preview: "", cwd, createdAt: 1, updatedAt: 1, turns: [] },
        });
      }
      if (method === "thread/unsubscribe") {
        const threadId = String(record.threadId ?? "");
        loadedThreads.delete(threadId);
        events.push(`thread/unsubscribe:${threadId}`);
        return Effect.succeed({ status: "notLoaded" });
      }
      if (method === "thread/resume") {
        const threadId = String(record.threadId ?? "");
        resumeParams.push({ ...record });
        events.push(`thread/resume:${threadId}`);
        // Real Codex ignores config/MCP additions on an in-place resume of an already-loaded thread.
        if (!loadedThreads.has(threadId)) {
          loadedThreads.set(threadId, {
            cwd: typeof record.cwd === "string" ? record.cwd : input.threadCwds[threadId],
            config: { ...(record.config as Record<string, unknown> | undefined) },
          });
        }
        return Effect.succeed({
          thread: {
            id: threadId,
            preview: "",
            cwd: loadedThreads.get(threadId)?.cwd,
            createdAt: 1,
            updatedAt: 1,
            turns: [],
          },
        });
      }
      if (method === "mcpServerStatus/list") {
        const threadId = String(record.threadId ?? "");
        const serverName = String(record.serverName ?? "");
        const loaded = loadedThreads.get(threadId);
        if (loaded === undefined) {
          return Effect.fail(codexRpcError(method, -32600, `thread not found: ${threadId}`));
        }
        const hasInjectedServer = Object.hasOwn(loaded.config, `mcp_servers.${serverName}`);
        const projectServers =
          loaded.cwd === undefined ? {} : (input.projectConfigs[loaded.cwd] ?? {});
        const hasProjectServer = Object.hasOwn(projectServers, serverName);
        if (!hasInjectedServer && !hasProjectServer) {
          return Effect.succeed({ data: [] });
        }
        return Effect.succeed({
          data: [
            {
              name: serverName,
              runtimeStatus: "connected",
              authStatus: "bearerToken",
              tools: {
                sap_table_data: {
                  name: "sap_table_data",
                  inputSchema: { type: "object" },
                },
              },
              resources: [],
              resourceTemplates: [],
            },
          ],
        });
      }
      return fallback();
    },
  });

  const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(input.scenario).pipe(
    Effect.orDie,
  );
  const continuationSignal = yield* Queue.unbounded<never>();
  const adapter = yield* CodexAdapter.makeCodexAdapter({
    instanceId: CODEX_DEFAULT_INSTANCE_ID,
    settings: DEFAULT_CODEX_SETTINGS,
    environment: {},
    clientFactory: { open: () => Effect.succeed(fake.client) },
    digest: yield* Digest.Digest,
    fileSystem: yield* FileSystem.FileSystem,
    idAllocator: yield* IdAllocator.IdAllocatorV2,
    serverConfig,
    sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
      Effect.provide(CodexSampleUsage.layer),
      Effect.provideService(ServerConfig, serverConfig),
    ),
    continuationRequests: {
      offer: () => Queue.offer(continuationSignal, undefined as never).pipe(Effect.asVoid),
    },
    watchCommandStops: () => Effect.void,
  });

  const providerSessionId = ProviderSessionId.make(`provider-session-${input.scenario}`);
  const openerThreadId = ThreadId.make(`thread-${input.scenario}-opener`);
  const harness = yield* AdapterHarness.open(adapter, {
    threadId: openerThreadId,
    providerSessionId,
    modelSelection: MODEL_SELECTION,
    runtimePolicy: input.openerPolicy,
    promptSuggestions: Effect.succeed(false),
    backgroundCompaction: Effect.succeed(false),
  });

  return {
    harness,
    controller: fake.controller,
    providerSessionId,
    loadedThreads,
    events,
    resumeParams,
    setFailConfigRead: (value: boolean) => {
      failConfigRead = value;
    },
    emitThreadClosed: (threadId: string) => {
      loadedThreads.delete(threadId);
      return fake.controller.emitNotification("thread/closed", { threadId });
    },
  };
});

describe("CodexAdapter MCP resume lifecycle (#168)", () => {
  it.effect(
    "does not load an unloaded thread stripped during listTools when mcpSession is absent",
    () =>
      Effect.gen(function* () {
        const scenario = "missing-mcp-session";
        const projectCwd = "/repo-a";
        const threadId = ThreadId.make(`thread-${scenario}`);
        const nativeThreadId = "native-thread-missing-mcp";
        const state = yield* openStatefulCodexHarness({
          scenario,
          openerPolicy: makePolicy(projectCwd, "project-a"),
          projectConfigs: { [projectCwd]: {} },
          threadCwds: { [nativeThreadId]: projectCwd },
        });
        const providerThread = makeProviderThread({
          id: "pt-missing-mcp",
          appThreadId: threadId,
          providerSessionId: state.providerSessionId,
          nativeThreadId,
        });

        const tools = yield* state.harness.session.mcpApps!.listTools({
          providerThread,
          server: "sap-ade",
        });
        assert.deepEqual(tools, []);
        assert.isFalse(
          state.loadedThreads.has(nativeThreadId),
          "listTools without mcpSession or project server must not leave thread loaded stripped",
        );

        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set(
          makeMcpSession({
            threadId,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:10001/mcp",
            confluenceUrl: "http://127.0.0.1:10002/mcp",
            fingerprint: "fp-a",
          }),
        );
        yield* state.harness.session.resumeThread({
          providerThread,
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy(projectCwd, "project-a"),
        });

        const loaded = state.loadedThreads.get(nativeThreadId);
        assert.isDefined(loaded);
        assert.equal(loaded?.cwd, projectCwd);
        assert.equal(loaded?.config["shell_environment_policy.set.PROJECT_TAG"], "project-a");
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.sap-ade"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.confluence"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code-direct"));
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "reloads a thread with full runtimePolicy and MCP servers when listTools resumed it from project config without mcpSession",
    () =>
      Effect.gen(function* () {
        const scenario = "project-config-then-resume";
        const projectCwd = "/repo-a";
        const threadId = ThreadId.make(`thread-${scenario}`);
        const nativeThreadId = "native-thread-project-config";
        const state = yield* openStatefulCodexHarness({
          scenario,
          openerPolicy: makePolicy(projectCwd, "project-a"),
          projectConfigs: {
            [projectCwd]: {
              "sap-ade": { url: "http://127.0.0.1:10000/mcp" },
            },
          },
          threadCwds: { [nativeThreadId]: projectCwd },
        });
        const providerThread = makeProviderThread({
          id: "pt-project-config",
          appThreadId: threadId,
          providerSessionId: state.providerSessionId,
          nativeThreadId,
        });

        const tools = yield* state.harness.session.mcpApps!.listTools({
          providerThread,
          server: "sap-ade",
        });
        assert.deepEqual(
          tools.map((t) => t.name),
          ["sap_table_data"],
        );

        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set(
          makeMcpSession({
            threadId,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:10001/mcp",
            confluenceUrl: "http://127.0.0.1:10002/mcp",
            fingerprint: "fp-project-config",
          }),
        );
        yield* state.harness.session.resumeThread({
          providerThread,
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy(projectCwd, "project-a"),
        });

        assert.isTrue(state.events.includes(`thread/unsubscribe:${nativeThreadId}`));
        const loaded = state.loadedThreads.get(nativeThreadId);
        assert.equal(loaded?.cwd, projectCwd);
        assert.equal(loaded?.config["shell_environment_policy.set.PROJECT_TAG"], "project-a");
        assert.deepEqual(loaded?.config["mcp_servers.sap-ade"], {
          url: "http://127.0.0.1:10001/mcp",
          http_headers: {},
        });
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.confluence"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code-direct"));
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "isolates project settings across a shared session when listTools precedes resumeThread",
    () =>
      Effect.gen(function* () {
        const scenario = "project-isolation";
        const cwdA = "/repo-a";
        const cwdB = "/repo-b";
        const threadB = ThreadId.make(`thread-${scenario}-b`);
        const nativeThreadB = "native-thread-project-b";
        const state = yield* openStatefulCodexHarness({
          scenario,
          openerPolicy: makePolicy(cwdA, "project-a"),
          projectConfigs: {
            [cwdA]: { "only-a": { url: "http://127.0.0.1:20001/mcp" } },
            [cwdB]: { "only-b": { url: "http://127.0.0.1:20002/mcp" } },
          },
          threadCwds: { [nativeThreadB]: cwdB },
        });
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set(
          makeMcpSession({
            threadId: threadB,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:30001/mcp",
            confluenceUrl: "http://127.0.0.1:30002/mcp",
            fingerprint: "fp-b-1",
          }),
        );
        const providerThreadB = makeProviderThread({
          id: "pt-project-b",
          appThreadId: threadB,
          providerSessionId: state.providerSessionId,
          nativeThreadId: nativeThreadB,
        });

        const tools = yield* state.harness.session.mcpApps!.listTools({
          providerThread: providerThreadB,
          server: "sap-ade",
        });
        assert.deepEqual(
          tools.map((t) => t.name),
          ["sap_table_data"],
        );

        const firstResume = state.resumeParams[0] as {
          readonly cwd?: string;
          readonly config?: Record<string, unknown>;
        };
        assert.isUndefined(firstResume.cwd);
        assert.isUndefined(firstResume.config?.["shell_environment_policy.set.PROJECT_TAG"]);
        assert.isFalse(Object.hasOwn(firstResume.config ?? {}, "mcp_servers.only-a"));

        yield* mcpSessions.set(
          makeMcpSession({
            threadId: threadB,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:30011/mcp",
            confluenceUrl: "http://127.0.0.1:30012/mcp",
            fingerprint: "fp-b-2",
          }),
        );
        yield* state.harness.session.resumeThread({
          providerThread: providerThreadB,
          threadId: threadB,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy(cwdB, "project-b"),
        });

        assert.isTrue(state.events.includes(`thread/unsubscribe:${nativeThreadB}`));
        const loadedB = state.loadedThreads.get(nativeThreadB);
        assert.equal(loadedB?.cwd, cwdB);
        assert.equal(loadedB?.config["shell_environment_policy.set.PROJECT_TAG"], "project-b");
        assert.deepEqual(loadedB?.config["mcp_servers.sap-ade"], {
          url: "http://127.0.0.1:30011/mcp",
          http_headers: {},
        });
        assert.isTrue(Object.hasOwn(loadedB?.config ?? {}, "mcp_servers.confluence"));
        assert.isTrue(Object.hasOwn(loadedB?.config ?? {}, "mcp_servers.t3-code"));
        assert.isTrue(Object.hasOwn(loadedB?.config ?? {}, "mcp_servers.t3-code-direct"));
        assert.isFalse(Object.hasOwn(loadedB?.config ?? {}, "mcp_servers.only-a"));
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "reloads a thread when listTools loaded mcpSession with the same fingerprint but without runtimePolicy",
    () =>
      Effect.gen(function* () {
        const scenario = "same-fp-missing-policy";
        const cwd = "/repo-a";
        const threadId = ThreadId.make(`thread-${scenario}`);
        const nativeThreadId = "native-thread-same-fp";
        const state = yield* openStatefulCodexHarness({
          scenario,
          openerPolicy: makePolicy(cwd, "project-a"),
          projectConfigs: { [cwd]: {} },
          threadCwds: { [nativeThreadId]: cwd },
        });
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set(
          makeMcpSession({
            threadId,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:50001/mcp",
            confluenceUrl: "http://127.0.0.1:50002/mcp",
            fingerprint: "fp-same",
          }),
        );
        const providerThread = makeProviderThread({
          id: "pt-same-fp",
          appThreadId: threadId,
          providerSessionId: state.providerSessionId,
          nativeThreadId,
        });

        const tools = yield* state.harness.session.mcpApps!.listTools({
          providerThread,
          server: "sap-ade",
        });
        assert.deepEqual(
          tools.map((t) => t.name),
          ["sap_table_data"],
        );
        assert.isUndefined(
          state.loadedThreads.get(nativeThreadId)?.config[
            "shell_environment_policy.set.PROJECT_TAG"
          ],
        );

        yield* state.harness.session.resumeThread({
          providerThread,
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy(cwd, "project-a"),
        });

        assert.isTrue(state.events.includes(`thread/unsubscribe:${nativeThreadId}`));
        const loaded = state.loadedThreads.get(nativeThreadId);
        assert.equal(loaded?.cwd, cwd);
        assert.equal(loaded?.config["shell_environment_policy.set.PROJECT_TAG"], "project-a");
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.sap-ade"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.confluence"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code-direct"));
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "resumes directly without an extra unsubscribe when no prior listTools loaded the thread",
    () =>
      Effect.gen(function* () {
        const scenario = "direct-resume-after-close";
        const projectCwd = "/repo-a";
        const threadId = ThreadId.make(`thread-${scenario}`);
        const nativeThreadId = "native-thread-direct";
        const state = yield* openStatefulCodexHarness({
          scenario,
          openerPolicy: makePolicy(projectCwd, "project-a"),
          projectConfigs: { [projectCwd]: {} },
          threadCwds: { [nativeThreadId]: projectCwd },
        });
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set(
          makeMcpSession({
            threadId,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:40001/mcp",
            confluenceUrl: "http://127.0.0.1:40002/mcp",
            fingerprint: "fp-direct",
          }),
        );
        const providerThread = makeProviderThread({
          id: "pt-direct",
          appThreadId: threadId,
          providerSessionId: state.providerSessionId,
          nativeThreadId,
        });

        yield* state.harness.session.resumeThread({
          providerThread,
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy(projectCwd, "project-a"),
        });

        assert.isFalse(state.events.includes(`thread/unsubscribe:${nativeThreadId}`));
        const loaded = state.loadedThreads.get(nativeThreadId);
        assert.equal(loaded?.cwd, projectCwd);
        assert.equal(loaded?.config["shell_environment_policy.set.PROJECT_TAG"], "project-a");
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.sap-ade"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.confluence"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code"));
        assert.isTrue(Object.hasOwn(loaded?.config ?? {}, "mcp_servers.t3-code-direct"));
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "does not falsely reload a healthy loaded thread when config/read fails transiently during resumeThread",
    () =>
      Effect.gen(function* () {
        const scenario = "transient-config-read-failure";
        const cwd = "/repo-a";
        const threadId = ThreadId.make(`thread-${scenario}`);
        const nativeThreadId = "native-thread-config-fail";
        const state = yield* openStatefulCodexHarness({
          scenario,
          openerPolicy: makePolicy(cwd, "project-a"),
          projectConfigs: {
            [cwd]: { "project-stdio": { command: "node", args: ["server.js"] } },
          },
          threadCwds: { [nativeThreadId]: cwd },
        });
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set(
          makeMcpSession({
            threadId,
            providerSessionId: state.providerSessionId,
            sapUrl: "http://127.0.0.1:60001/mcp",
            confluenceUrl: "http://127.0.0.1:60002/mcp",
            fingerprint: "fp-healthy",
          }),
        );
        const providerThread = makeProviderThread({
          id: "pt-config-fail",
          appThreadId: threadId,
          providerSessionId: state.providerSessionId,
          nativeThreadId,
        });
        const policy = makePolicy(cwd, "project-a");

        yield* state.harness.session.resumeThread({
          providerThread,
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: policy,
        });
        assert.isFalse(state.events.includes(`thread/unsubscribe:${nativeThreadId}`));

        state.setFailConfigRead(true);
        yield* state.harness.session.resumeThread({
          providerThread,
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: policy,
        });
        assert.isFalse(
          state.events.includes(`thread/unsubscribe:${nativeThreadId}`),
          "transient config/read failure must not trigger false thread/unsubscribe reload",
        );

        // After an explicit thread/closed notification, listTools without mcpSession still avoids stripped load.
        state.setFailConfigRead(false);
        yield* mcpSessions.clear(threadId);
        yield* state.emitThreadClosed(nativeThreadId);
        const tools = yield* state.harness.session.mcpApps!.listTools({
          providerThread,
          server: "sap-ade",
        });
        assert.deepEqual(tools, []);
        assert.isFalse(state.loadedThreads.has(nativeThreadId));
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );

  it.effect(
    "filters Codex MCP App widget capture by sap_* opt-in, sap_pr_commit exception, and suppressWidget",
    () =>
      Effect.gen(function* () {
        const scenario = "codex-sap-mcp-apps-opt-in";
        const resourceReads: Array<string> = [];
        const fake = yield* makeFakeCodexClient({
          onTurnStart: ({ threadId, turnId, controller }) =>
            Effect.gen(function* () {
              const calls = [
                {
                  id: "call-table-omitted",
                  tool: "sap_table_data",
                  arguments: { table: "VBAK" },
                  uri: "ui://sap-ade/table-preview",
                },
                {
                  id: "call-table-false",
                  tool: "sap_table_data",
                  arguments: { table: "VBAK", showWidget: false },
                  uri: "ui://sap-ade/table-preview",
                },
                {
                  id: "call-table-show",
                  tool: "sap_table_data",
                  arguments: { table: "VBAK", showWidget: true },
                  uri: "ui://sap-ade/table-preview",
                },
                {
                  id: "call-table-suppressed",
                  tool: "sap_table_data",
                  arguments: { table: "VBAK", showWidget: true, suppressWidget: true },
                  uri: "ui://sap-ade/table-preview",
                },
                {
                  id: "call-op-nested-show",
                  tool: "sap_operation_read",
                  arguments: { operation: "table_data", args: { table: "VBAK", showWidget: true } },
                  uri: "ui://sap-ade/table-preview",
                },
                {
                  id: "call-pr-commit-auto",
                  tool: "sap_pr_commit",
                  arguments: { transport: "DEVK900001" },
                  uri: "ui://sap-ade/publish-batch",
                },
                {
                  id: "call-pr-commit-dry-run",
                  tool: "sap_pr_commit",
                  arguments: { transport: "DEVK900001", dryRun: true },
                  uri: "ui://sap-ade/publish-batch",
                },
              ] as const;

              for (const call of calls) {
                const base = {
                  type: "mcpToolCall",
                  id: call.id,
                  server: "sap-ade",
                  tool: call.tool,
                  arguments: call.arguments,
                  mcpAppResourceUri: call.uri,
                };
                yield* controller.emitItem({
                  phase: "started",
                  threadId,
                  turnId,
                  item: { ...base, status: "inProgress" },
                });
                yield* controller.emitItem({
                  phase: "completed",
                  threadId,
                  turnId,
                  item: {
                    ...base,
                    status: "completed",
                    result: {
                      content: [{ type: "text", text: `ok:${call.id}` }],
                    },
                  },
                });
              }
              yield* controller.completeTurn({ threadId, turnId, status: "completed" });
            }),
          onRequest: (method, params, _ctrl, fallback) => {
            if (method === "mcpServer/resource/read") {
              const uri = String((params as { readonly uri?: string } | undefined)?.uri ?? "");
              resourceReads.push(uri);
              return Effect.succeed({
                contents: [
                  {
                    uri,
                    mimeType: MCP_APP_MIME_TYPE,
                    text: "<!doctype html><html><body>Widget</body></html>",
                  },
                ],
              });
            }
            return fallback();
          },
        });

        const serverConfig = yield* ProviderReplayHarness.makeReplayServerConfig(scenario).pipe(
          Effect.orDie,
        );
        const continuationSignal = yield* Queue.unbounded<never>();
        const adapter = yield* CodexAdapter.makeCodexAdapter({
          instanceId: CODEX_DEFAULT_INSTANCE_ID,
          settings: DEFAULT_CODEX_SETTINGS,
          environment: {},
          clientFactory: { open: () => Effect.succeed(fake.client) },
          digest: yield* Digest.Digest,
          fileSystem: yield* FileSystem.FileSystem,
          idAllocator: yield* IdAllocator.IdAllocatorV2,
          serverConfig,
          sampleUsage: yield* CodexSampleUsage.CodexSampleUsage.pipe(
            Effect.provide(CodexSampleUsage.layer),
            Effect.provideService(ServerConfig, serverConfig),
          ),
          continuationRequests: {
            offer: () => Queue.offer(continuationSignal, undefined as never).pipe(Effect.asVoid),
          },
          watchCommandStops: () => Effect.void,
        });

        const threadId = ThreadId.make(`thread-${scenario}`);
        const providerSessionId = ProviderSessionId.make(`provider-session-${scenario}`);
        const harness = yield* AdapterHarness.open(adapter, {
          threadId,
          providerSessionId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy("/repo-a", "project-a"),
          promptSuggestions: Effect.succeed(false),
          backgroundCompaction: Effect.succeed(false),
        });
        const thread = yield* harness.ensureThread({
          threadId,
          modelSelection: MODEL_SELECTION,
          runtimePolicy: makePolicy("/repo-a", "project-a"),
        });

        yield* thread.turn("Run SAP MCP App tools");
        yield* harness.awaitEventOf("turn.terminal");
        for (const capturedId of [
          "call-table-show",
          "call-op-nested-show",
          "call-pr-commit-auto",
        ]) {
          yield* harness.awaitEventOf(
            "turn_item.updated",
            (event) =>
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.status === "completed" &&
              event.turnItem.nativeItemRef?.nativeId === capturedId,
          );
        }

        const completedById = new Map(
          harness
            .eventsOf("turn_item.updated")
            .flatMap((event) =>
              event.turnItem.type === "dynamic_tool" &&
              event.turnItem.status === "completed" &&
              event.turnItem.nativeItemRef !== null
                ? [[event.turnItem.nativeItemRef.nativeId, event.turnItem] as const]
                : [],
            ),
        );
        const appUriFor = (id: string) => {
          const item = completedById.get(id);
          assert.isDefined(item, `Missing completed item for ${id}`);
          const output = item!.output as Record<string, unknown> | undefined;
          return readMcpAppReference(output?.[MCP_APP_OUTPUT_KEY])?.resourceUri;
        };

        assert.isUndefined(appUriFor("call-table-omitted"));
        assert.isUndefined(appUriFor("call-table-false"));
        assert.equal(appUriFor("call-table-show"), "ui://sap-ade/table-preview");
        assert.isUndefined(appUriFor("call-table-suppressed"));
        assert.equal(appUriFor("call-op-nested-show"), "ui://sap-ade/table-preview");
        assert.equal(appUriFor("call-pr-commit-auto"), "ui://sap-ade/publish-batch");
        assert.isUndefined(appUriFor("call-pr-commit-dry-run"));
        assert.deepEqual(resourceReads.toSorted(), [
          "ui://sap-ade/publish-batch",
          "ui://sap-ade/table-preview",
          "ui://sap-ade/table-preview",
        ]);
      }).pipe(Effect.scoped, Effect.provide(layerAdapterTest)),
  );
});
