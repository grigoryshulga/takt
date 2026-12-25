import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Redacted from "effect/Redacted";

import * as CodexThreadLifecycle from "./codexThreadLifecycle.ts";

const makePolicy = (cwd: string, projectTag: string) =>
  ProviderAdapter.ProviderAdapterRuntimePolicy.make({
    runtimeMode: "full-access",
    interactionMode: "default",
    cwd,
    environment: {
      PROJECT_TAG: Redacted.make(projectTag),
    },
  });

const makeMcpSession = (fingerprint: string): McpProviderSession.McpProviderSessionConfig => ({
  environmentId: EnvironmentId.make("env-codex-lifecycle"),
  threadId: ThreadId.make("thread-codex-lifecycle"),
  providerSessionId: "provider-session-1",
  providerInstanceId: ProviderInstanceId.make("codex"),
  endpoint: "http://127.0.0.1:43123/mcp",
  authorizationHeader: `Bearer token-${fingerprint}`,
  browserToolsAvailable: true,
  tools: {
    servers: [],
    disabledSkills: [],
    fingerprint,
  },
});

const makePinned = (
  overrides?: Partial<CodexThreadLifecycle.CodexLoadedThreadConfig>,
): CodexThreadLifecycle.CodexLoadedThreadConfig => ({
  servers: new Set(["sap-ade"]),
  backgroundCompaction: false,
  hasT3Mcp: true,
  hasRuntimePolicy: true,
  cwd: "/repo-a",
  envKey: ProviderAdapter.runtimePolicyEnvironmentKey(makePolicy("/repo-a", "project-a")),
  mcpFingerprint: "fp-a",
  ...overrides,
});

describe("codexThreadLifecycle", () => {
  it("builds load metadata from mcpSession and runtimePolicy", () => {
    const policy = makePolicy("/repo-a", "project-a");
    const session = makeMcpSession("fp-1");

    const full = CodexThreadLifecycle.buildLoadMeta(session, policy);
    assert.deepEqual(full, {
      hasRuntimePolicy: true,
      cwd: "/repo-a",
      envKey: ProviderAdapter.runtimePolicyEnvironmentKey(policy),
      mcpFingerprint: "fp-1",
    });

    const empty = CodexThreadLifecycle.buildLoadMeta(undefined);
    assert.deepEqual(empty, CodexThreadLifecycle.EMPTY_CODEX_THREAD_LOAD_META);
  });

  it("attaches and reads load metadata via config object identity without mutating payload", () => {
    const policy = makePolicy("/repo-a", "project-a");
    const session = makeMcpSession("fp-attach");
    const params = {
      cwd: "/repo-a",
      config: { "mcp_servers.t3-code": { url: "http://127.0.0.1:43123/mcp" } },
    };

    const returned = CodexThreadLifecycle.attachLoadMeta(params, session, policy);
    assert.strictEqual(returned, params);
    assert.deepEqual(Object.keys(returned), ["cwd", "config"]);
    assert.deepEqual(Object.keys(returned.config), ["mcp_servers.t3-code"]);
    assert.deepEqual(CodexThreadLifecycle.readLoadMeta(returned.config), {
      hasRuntimePolicy: true,
      cwd: "/repo-a",
      envKey: ProviderAdapter.runtimePolicyEnvironmentKey(policy),
      mcpFingerprint: "fp-attach",
    });
    assert.deepEqual(
      CodexThreadLifecycle.readLoadMeta({}),
      CodexThreadLifecycle.EMPTY_CODEX_THREAD_LOAD_META,
    );
  });

  it("merges load metadata on initial load and preserves pinned metadata on in-place resume", () => {
    const initial = CodexThreadLifecycle.buildLoadMeta(
      makeMcpSession("fp-1"),
      makePolicy("/repo-a", "project-a"),
    );
    const updated = CodexThreadLifecycle.buildLoadMeta(
      makeMcpSession("fp-2"),
      makePolicy("/repo-b", "project-b"),
    );

    assert.deepEqual(CodexThreadLifecycle.mergeLoadMeta(undefined, initial), initial);
    assert.deepEqual(
      CodexThreadLifecycle.mergeLoadMeta(undefined),
      CodexThreadLifecycle.EMPTY_CODEX_THREAD_LOAD_META,
    );

    const pinned = makePinned(initial);
    assert.deepEqual(CodexThreadLifecycle.mergeLoadMeta(pinned, updated), initial);
  });

  it("detects stale or degraded loads on resume across policy, cwd, env, MCP, and compaction", () => {
    const policyA = makePolicy("/repo-a", "project-a");
    const policyAEnvB = makePolicy("/repo-a", "project-b");
    const policyB = makePolicy("/repo-b", "project-a");
    const metaA = CodexThreadLifecycle.buildLoadMeta(makeMcpSession("fp-a"), policyA);
    const healthy = makePinned(metaA);

    assert.isFalse(CodexThreadLifecycle.shouldReloadOnResume(undefined, metaA, true, false));
    assert.isFalse(CodexThreadLifecycle.shouldReloadOnResume(healthy, metaA, true, false));

    // Degraded load without runtimePolicy must reload once runtimePolicy is supplied.
    assert.isTrue(
      CodexThreadLifecycle.shouldReloadOnResume(
        makePinned({ hasRuntimePolicy: false, cwd: undefined, envKey: undefined }),
        metaA,
        true,
        false,
      ),
    );
    // Project cwd change must reload.
    assert.isTrue(
      CodexThreadLifecycle.shouldReloadOnResume(
        healthy,
        CodexThreadLifecycle.buildLoadMeta(makeMcpSession("fp-a"), policyB),
        true,
        false,
      ),
    );
    // Environment change must reload.
    assert.isTrue(
      CodexThreadLifecycle.shouldReloadOnResume(
        healthy,
        CodexThreadLifecycle.buildLoadMeta(makeMcpSession("fp-a"), policyAEnvB),
        true,
        false,
      ),
    );
    // Missing T3 MCP on initial load must reload once mcpSession exists.
    assert.isTrue(
      CodexThreadLifecycle.shouldReloadOnResume(
        makePinned({ hasT3Mcp: false }),
        metaA,
        true,
        false,
      ),
    );
    // MCP fingerprint drift must reload.
    assert.isTrue(
      CodexThreadLifecycle.shouldReloadOnResume(
        healthy,
        CodexThreadLifecycle.buildLoadMeta(makeMcpSession("fp-b"), policyA),
        true,
        false,
      ),
    );
    // Async compaction toggle must reload.
    assert.isTrue(CodexThreadLifecycle.shouldReloadOnResume(healthy, metaA, true, true));
    // Resume without policy or mcpSession and same compaction does not trigger reload.
    assert.isFalse(
      CodexThreadLifecycle.shouldReloadOnResume(
        healthy,
        CodexThreadLifecycle.EMPTY_CODEX_THREAD_LOAD_META,
        false,
        false,
      ),
    );
  });

  it.effect(
    "reloadIfStale unsubscribes and clears loadedConfig only when pinned state is stale",
    () =>
      Effect.gen(function* () {
        const policyA = makePolicy("/repo-a", "project-a");
        const sessionA = makeMcpSession("fp-a");
        const loadedConfig = new Map<string, CodexThreadLifecycle.CodexLoadedThreadConfig>();
        const unsubscribed: Array<string> = [];
        const unsubscribe = (id: string) =>
          Effect.sync(() => {
            unsubscribed.push(id);
          });

        // Unloaded thread: no-op.
        yield* CodexThreadLifecycle.reloadIfStale(loadedConfig, {
          nativeThreadId: "native-1",
          mcpSession: sessionA,
          runtimePolicy: policyA,
          asyncCompaction: false,
          unsubscribe,
        });
        assert.deepEqual(unsubscribed, []);

        // Healthy thread: no-op.
        loadedConfig.set("native-1", makePinned());
        yield* CodexThreadLifecycle.reloadIfStale(loadedConfig, {
          nativeThreadId: "native-1",
          mcpSession: sessionA,
          runtimePolicy: policyA,
          asyncCompaction: false,
          unsubscribe,
        });
        assert.deepEqual(unsubscribed, []);
        assert.isTrue(loadedConfig.has("native-1"));

        // Stale fingerprint: unsubscribes and deletes entry.
        yield* CodexThreadLifecycle.reloadIfStale(loadedConfig, {
          nativeThreadId: "native-1",
          mcpSession: makeMcpSession("fp-updated"),
          runtimePolicy: policyA,
          asyncCompaction: false,
          unsubscribe,
        });
        assert.deepEqual(unsubscribed, ["native-1"]);
        assert.isFalse(loadedConfig.has("native-1"));
      }),
  );

  it.effect("reloadIfStale preserves loadedConfig if unsubscribe fails", () =>
    Effect.gen(function* () {
      const loadedConfig = new Map<string, CodexThreadLifecycle.CodexLoadedThreadConfig>([
        ["native-fail", makePinned({ hasRuntimePolicy: false })],
      ]);
      const exit = yield* Effect.exit(
        CodexThreadLifecycle.reloadIfStale(loadedConfig, {
          nativeThreadId: "native-fail",
          mcpSession: makeMcpSession("fp-a"),
          runtimePolicy: makePolicy("/repo-a", "project-a"),
          asyncCompaction: false,
          unsubscribe: () => Effect.fail("unsubscribe-failed"),
        }),
      );
      assert.isTrue(Exit.isFailure(exit));
      assert.isTrue(loadedConfig.has("native-fail"));
    }),
  );

  it.effect("short-circuits missing MCP server without resuming and preserves real errors", () =>
    Effect.gen(function* () {
      let resumedCount = 0;
      let requestCount = 0;
      const runWithFallback = (
        mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
        serverNames: ReadonlyArray<string>,
        options?: CodexThreadLifecycle.CodexLoadedThreadOptions<{
          readonly data: ReadonlyArray<string>;
        }>,
        failRequest?: boolean,
      ) =>
        Effect.succeed([mcpSession, { all: serverNames }, false] as const).pipe(
          CodexThreadLifecycle.skipMissingMcpServer(options),
          Effect.flatMap(() =>
            Effect.sync(() => {
              resumedCount += 1;
            }),
          ),
          Effect.andThen(
            failRequest === true
              ? Effect.fail("rpc-error" as const)
              : Effect.sync(() => {
                  requestCount += 1;
                  return { data: ["sap_table_data"] as ReadonlyArray<string> };
                }),
          ),
          CodexThreadLifecycle.recoverMissingMcpServer(options),
        );

      // Missing mcpSession and server absent from project config -> short-circuits cleanly.
      const skipped = yield* runWithFallback(undefined, ["other-server"], {
        serverName: "sap-ade",
        onMissingServer: { data: [] },
      });
      assert.deepEqual(skipped, { data: [] });
      assert.equal(resumedCount, 0);
      assert.equal(requestCount, 0);

      // Missing mcpSession but server exists in project config -> resumes and runs request.
      const fromProject = yield* runWithFallback(undefined, ["sap-ade"], {
        serverName: "sap-ade",
        onMissingServer: { data: [] },
      });
      assert.deepEqual(fromProject, { data: ["sap_table_data"] });
      assert.equal(resumedCount, 1);
      assert.equal(requestCount, 1);

      // Active mcpSession -> resumes even when server is not in project config.
      const fromSession = yield* runWithFallback(makeMcpSession("fp-a"), [], {
        serverName: "sap-ade",
        onMissingServer: { data: [] },
      });
      assert.deepEqual(fromSession, { data: ["sap_table_data"] });
      assert.equal(resumedCount, 2);
      assert.equal(requestCount, 2);

      // Real request errors still propagate through recoverMissingMcpServer.
      const failed = yield* Effect.exit(
        runWithFallback(
          makeMcpSession("fp-a"),
          [],
          {
            serverName: "sap-ade",
            onMissingServer: { data: [] },
          },
          true,
        ),
      );
      assert.isTrue(Exit.isFailure(failed));
    }),
  );

  it("filters Codex MCP App capture by universal sap_* default-opt-in, sap_pr_commit exception, and suppressWidget", () => {
    // sap_* without showWidget or with showWidget: false -> skipped.
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_table_data",
        arguments: { table: "VBAK" },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_transport_import_history",
        arguments: { showWidget: false },
      }),
    );

    // sap_* with showWidget: true -> allowed; suppressWidget: true still overrides.
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_table_data",
        arguments: { table: "VBAK", showWidget: true },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_table_data",
        arguments: { table: "VBAK", showWidget: true, suppressWidget: true },
      }),
    );

    // sap_operation_read supports both top-level and nested args.showWidget / args.suppressWidget.
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_operation_read",
        arguments: { operation: "table_data", args: { table: "VBAK" } },
      }),
    );
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_operation_read",
        arguments: { operation: "table_data", showWidget: true, args: { table: "VBAK" } },
      }),
    );
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_operation_read",
        arguments: { operation: "table_data", args: { table: "VBAK", showWidget: true } },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_operation_read",
        arguments: {
          operation: "table_data",
          args: { table: "VBAK", showWidget: true, suppressWidget: true },
        },
      }),
    );

    // sap_pr_commit stays automatic when dryRun !== true.
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_pr_commit",
        arguments: { transport: "DEVK900001" },
      }),
    );
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_pr_commit",
        arguments: { transport: "DEVK900001", dryRun: false },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_pr_commit",
        arguments: { transport: "DEVK900001", dryRun: true },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_pr_commit",
        arguments: { transport: "DEVK900001", suppressWidget: true },
      }),
    );

    // Explicit result._meta.ui.resourceUri is allowed unless suppressWidget: true.
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_dataset_query",
        arguments: { datasetId: "ds_1" },
        result: { _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } } },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "sap_dataset_query",
        arguments: { datasetId: "ds_1", suppressWidget: true },
        result: { _meta: { ui: { resourceUri: "ui://sap-ade/data-explorer" } } },
      }),
    );

    // Non-SAP MCP tools remain allowed unless suppressWidget: true.
    assert.isFalse(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "get_weather",
        arguments: { city: "Oslo" },
      }),
    );
    assert.isTrue(
      CodexThreadLifecycle.shouldSkipCodexMcpApp({
        tool: "get_weather",
        arguments: { city: "Oslo", suppressWidget: true },
      }),
    );
  });
});
