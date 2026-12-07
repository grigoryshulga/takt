// @effect-diagnostics nodeBuiltinImport:off globalErrorInEffectFailure:off globalFetch:off globalFetchInEffect:off -- End-to-end integration test against the real vendored @sap-ade/core runtime.
import { createSapAdeCore, isSapAdeCoreVendored } from "@sap-ade/core";
import {
  approvalItemTitle,
  computePartialStoppedBoundary,
  computeSubmittingPipeline,
  extractConfirmedTask,
  hasRouteBlocker,
  isRouteBlocking,
  sortApprovalQueue,
  type OperationProgressEvent,
  type TransportCreation,
  type UnifiedApprovalItem,
} from "@sap-ade/core/ui-models";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-realcore-");
  tempDirs.push(directory);
  return directory;
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("Real vendored @sap-ade/core integration", () => {
  it("boots real vendored core through SapAdeHttp with 106 core RPCs, real sap.context, real sap.settings, 25 real MCP tools, and ADR-0004 fail-closed diff approval", async () => {
    expect(isSapAdeCoreVendored()).toBe(true);

    const projectRoot = makeRoot();
    const stateDir = makeRoot();
    const secretsDir = makeRoot();
    const thread: SapAdeThreadRecord = {
      id: "thread-real-1" as ThreadId,
      projectId: "project-real-1" as ProjectId,
      title: "SAP Integration Thread",
      worktreePath: projectRoot,
      branch: "feat/sap-test",
      archivedAt: null,
      deletedAt: null,
    };

    const secretEntries = new Map<string, Uint8Array>();
    const host: SapAdeHostServicesShape = {
      mode: "web",
      stateDir,
      secretsDir,
      authenticateHttp: () =>
        Effect.succeed({
          sessionId: "session-real-1",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      authenticateWsUpgrade: () =>
        Effect.succeed({
          sessionId: "session-real-1",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      resolveMcpSessionToken: (token) =>
        Effect.succeed(
          token === "real-provider-token"
            ? {
                threadId: thread.id,
                providerSessionId: "provider-session-real-1",
              }
            : null,
        ),
      serverSecretStore: {
        get: (name) => Effect.succeed(secretEntries.get(name) ?? null),
        set: (name, bytes) =>
          Effect.sync(() => {
            secretEntries.set(name, bytes);
            return true;
          }),
        remove: (name) =>
          Effect.sync(() => {
            secretEntries.delete(name);
            return true;
          }),
        isAvailable: () => Effect.succeed(true),
      },
      listProjects: () =>
        Effect.succeed([
          {
            id: thread.projectId,
            title: "SAP Real Integration",
            workspaceRoot: projectRoot,
            deletedAt: null,
          },
        ]),
      listActiveThreads: () => Effect.succeed([thread]),
      findThread: (threadId) => Effect.succeed(threadId === thread.id ? thread : null),
      createGitWorktree: () => Effect.fail(new Error("not used")),
      subscribeWorkspaceEvents: () => Effect.void,
    };

    const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
      secretProviders: false,
      tanstackSource: false,
      githubAppClientId: Option.none(),
      sapAde: true,
    };

    const built = HttpRouter.toWebHandler(
      makeSapAdeHttpLayer(createSapAdeCore).pipe(
        Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
        Layer.provide(Layer.succeed(SapAdeHostServices, host)),
      ),
      { disableLogger: true },
    );
    disposers.push(built.dispose);
    await built.ready();

    // 1. Health endpoint shows Go sidecar available and SAP ADE enabled
    const healthRes = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as {
      readonly ok: boolean;
      readonly enabled: boolean;
      readonly canOperate: boolean;
      readonly secretProtection: { readonly protected: boolean; readonly backend: string };
      readonly goSidecar: { readonly available: boolean };
    };
    expect(health.ok).toBe(true);
    expect(health.enabled).toBe(true);
    expect(health.canOperate).toBe(true);
    expect(health.secretProtection).toMatchObject({ protected: true, backend: "safeStorage" });
    expect(health.goSidecar.available).toBe(true);

    // 2. Real sap.context resolves canonical wt:<sha256> from raw projectRoot
    const ctxRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {},
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: projectRoot,
            threadId: thread.id,
          },
        }),
      }),
    );
    expect(ctxRes.status).toBe(200);
    const ctxBody = (await ctxRes.json()) as {
      readonly ok: boolean;
      readonly data: { readonly workspaceId: string; readonly name: string };
    };
    expect(ctxBody.ok).toBe(true);
    expect(ctxBody.data.workspaceId).toMatch(/^wt:[a-f0-9]{24}$/);
    const canonicalWorkspaceId = ctxBody.data.workspaceId;

    // 3. Real sap.settings returns settings object with revision
    const settingsRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {},
          caller: {
            surface: "panel",
            contributionId: "sap",
            workspaceId: canonicalWorkspaceId,
            threadId: thread.id,
          },
        }),
      }),
    );
    expect(settingsRes.status).toBe(200);
    const settingsBody = (await settingsRes.json()) as {
      readonly ok: boolean;
      readonly data: {
        readonly revision?: number;
        readonly profiles?: unknown;
        readonly keyringAvailable?: boolean;
      };
    };
    expect(settingsBody.ok).toBe(true);
    expect(Array.isArray(settingsBody.data.profiles)).toBe(true);
    expect(settingsBody.data.keyringAvailable).toBe(true);

    // 3b. Saving a profile stores credentials in T3Code's native ServerSecretStore and never returns plaintext
    const saveRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settingsSaveProfile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {
            revision: settingsBody.data.revision,
            verify: false,
            profile: {
              label: "ERP DEV 100",
              system: "erp-dev-100",
              client: "100",
              baseUrl: "https://sap-gateway.example.com",
              credentials: { user: "DEVUSER", password: "sap-top-secret-password" },
            },
          },
          caller: {
            surface: "settings",
            contributionId: "sap",
            workspaceId: canonicalWorkspaceId,
            threadId: thread.id,
          },
        }),
      }),
    );
    expect(saveRes.status).toBe(200);
    const saveRaw = await saveRes.text();
    expect(saveRaw).not.toContain("sap-top-secret-password");
    const saveBody = JSON.parse(saveRaw) as {
      readonly ok: boolean;
      readonly data?: { readonly profiles?: ReadonlyArray<{ readonly credentialMode?: string }> };
    };
    expect(saveBody.ok).toBe(true);
    expect(saveBody.data?.profiles?.[0]?.credentialMode).toBe("stored");
    expect(secretEntries.size).toBe(1);

    // 4. Real POST /mcp/sap-ade tools/list returns all 25 vendored tools from core
    const mcpRes = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: "Bearer real-provider-token",
          "content-type": "application/json",
          "x-sap-ade-worktree-root": projectRoot,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      }),
    );
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as {
      readonly result: {
        readonly tools: ReadonlyArray<{
          readonly name: string;
          readonly description: string;
          readonly inputSchema: Record<string, unknown>;
        }>;
      };
    };
    expect(mcpBody.result.tools.length).toBe(25);
    expect(mcpBody.result.tools.map((tool) => tool.name)).toContain("sap_task_context");
    expect(mcpBody.result.tools.map((tool) => tool.name)).toContain("sap_propose_publish_batch");
    for (const tool of mcpBody.result.tools) {
      const wireBytes = Buffer.byteLength(
        JSON.stringify({
          name: tool.name,
          description: tool.description,
          parameters: tool.inputSchema,
        }),
        "utf8",
      );
      expect(wireBytes, `${tool.name} (${wireBytes}B)`).toBeLessThanOrEqual(600);
    }

    // 5. ADR-0004 fail-closed: sap.diff.approve without prior rendered review token is rejected
    const approveRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.diff.approve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {
            workspaceId: canonicalWorkspaceId,
            token: "nonexistent-token",
            confirmed: true,
          },
          caller: {
            surface: "editor",
            contributionId: "sap-diff",
            workspaceId: canonicalWorkspaceId,
            threadId: thread.id,
          },
        }),
      }),
    );
    const approveBody = (await approveRes.json()) as {
      readonly ok: boolean;
      readonly reviewState?: string;
      readonly data?: { readonly state?: string; readonly message?: string };
    };
    const rejected =
      approveBody.ok === false ||
      (approveBody.data?.state !== undefined && approveBody.data.state !== "confirmed");
    expect(rejected).toBe(true);
    expect(approveBody.data?.state).not.toBe("confirmed");
  });

  it("fails closed on PRD profile saves when T3Code ServerSecretStore is unavailable", async () => {
    const projectRoot = makeRoot();
    const stateDir = makeRoot();
    const secretsDir = makeRoot();
    const host: SapAdeHostServicesShape = {
      mode: "desktop",
      stateDir,
      secretsDir,
      authenticateHttp: () =>
        Effect.succeed({
          sessionId: "session-prd-closed",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      authenticateWsUpgrade: () =>
        Effect.succeed({
          sessionId: "session-prd-closed",
          scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
        }),
      resolveMcpSessionToken: () => Effect.succeed(null),
      serverSecretStore: {
        get: () => Effect.succeed(null),
        set: () => Effect.succeed(false),
        remove: () => Effect.succeed(true),
        isAvailable: () => Effect.succeed(false),
      },
      hasExternalSecretProviders: () => Effect.succeed(false),
      listProjects: () => Effect.succeed([]),
      listActiveThreads: () => Effect.succeed([]),
      findThread: () => Effect.succeed(null),
      createGitWorktree: () => Effect.fail(new Error("not used")),
      subscribeWorkspaceEvents: () => Effect.void,
    };

    const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
      secretProviders: false,
      tanstackSource: false,
      githubAppClientId: Option.none(),
      sapAde: true,
    };

    const built = HttpRouter.toWebHandler(
      makeSapAdeHttpLayer(createSapAdeCore).pipe(
        Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
        Layer.provide(Layer.succeed(SapAdeHostServices, host)),
      ),
      { disableLogger: true },
    );
    disposers.push(built.dispose);
    await built.ready();

    const health = (await (
      await built.handler(new Request("http://localhost/api/sap-ade/health"))
    ).json()) as {
      readonly secretProtection: { readonly protected: boolean; readonly backend: string };
    };
    expect(health.secretProtection).toMatchObject({ protected: false, backend: "none" });

    const settingsRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settings", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ params: {} }),
      }),
    );
    const settingsBody = (await settingsRes.json()) as {
      readonly ok: boolean;
      readonly data: { readonly revision: number; readonly keyringAvailable: boolean };
    };
    expect(settingsBody.ok).toBe(true);
    expect(settingsBody.data.keyringAvailable).toBe(false);

    const prdSaveRes = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.settingsSaveProfile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          params: {
            revision: settingsBody.data.revision,
            verify: false,
            profile: {
              label: "ERP PRD 100",
              system: "erp-prd-100",
              client: "100",
              baseUrl: "https://sap-gateway.example.com",
              credentials: { user: "PRDUSER", password: "prd-never-stored-password" },
            },
          },
          caller: { surface: "settings", contributionId: "sap", workspaceId: projectRoot },
        }),
      }),
    );
    const prdSaveRaw = await prdSaveRes.text();
    expect(prdSaveRaw).not.toContain("prd-never-stored-password");
    const prdSaveBody = JSON.parse(prdSaveRaw) as { readonly ok: boolean; readonly error?: string };
    expect(prdSaveBody.ok).toBe(false);
    expect(prdSaveBody.error).toBeDefined();
  });

  it("re-exports v0.5.0 ui-models approval helpers and types", () => {
    const attempt: TransportCreation = { text: "Create transport", number: "DEVK900123" };
    const batchPlan = {
      id: "batch-1",
      kind: "batch" as const,
      name: "sap_publish_batch",
      state: "unknown" as const,
      preview: null,
      steps: [
        {
          index: 0,
          name: "sap_write_source",
          state: "confirmed" as const,
          target: { type: "CLAS", name: "ZCL_ONE" },
          transport: "DEVK900123",
          syntaxMode: "verified_at_preflight" as const,
          result: { task: "DEVK900124" },
        },
        {
          index: 1,
          name: "sap_write_source",
          state: "failed_preflight" as const,
          target: { type: "CLAS", name: "ZCL_TWO" },
          transport: "DEVK900123",
          syntaxMode: "verified_at_preflight" as const,
          error: { message: "Syntax error" },
        },
      ],
      failedStepIndex: 1,
    };
    const items: UnifiedApprovalItem[] = [
      { kind: "transport_recovery", id: "transport-creation", attempt },
      { kind: "batch", id: "batch-1", plan: batchPlan },
    ];
    expect(hasRouteBlocker(items)).toBe(true);
    const sorted = sortApprovalQueue(items);
    expect(sorted[0]?.id).toBe("batch-1");
    expect(isRouteBlocking(sorted[0]!)).toBe(true);
    expect(approvalItemTitle(sorted[1]!).subtitle).toContain("DEVK900123");

    const progress: OperationProgressEvent = {
      workspaceId: "wt:test",
      planId: "batch-1",
      kind: "batch",
      phase: "step_running",
      state: "submitting",
      stepIndex: 1,
      totalSteps: 2,
      objectName: "ZCL_TWO",
      objectType: "CLAS",
      stepStates: ["confirmed", "running"],
      pct: 55,
    };
    const pipeline = computeSubmittingPipeline(batchPlan, progress);
    expect(pipeline).toMatchObject({ doneCount: 1, total: 2, activeIndex: 1, pct: 55 });
    const boundary = computePartialStoppedBoundary(batchPlan);
    expect(boundary).toMatchObject({ failedIndex: 1, remainingCount: 1 });
    expect(extractConfirmedTask(batchPlan)).toBe("DEVK900124");
  });

  it.live(
    "exercises real v0.5.0 local-cache force refresh, sap.agent.dismiss { ok: true }, and direct sap.agent.submitReview sap.operations.progress WS events",
    () =>
      Effect.gen(function* () {
        const projectRoot = makeRoot();
        const stateDir = makeRoot();
        const secretsDir = makeRoot();

        // Initialize a real git worktree so v0.5.0 local-cache and git local-change RPCs execute end-to-end.
        const runGit = (args: ReadonlyArray<string>) => {
          const result = NodeChildProcess.spawnSync("git", args, {
            cwd: projectRoot,
            encoding: "utf8",
            env: {
              ...process.env,
              GIT_AUTHOR_NAME: "SAP ADE Test",
              GIT_AUTHOR_EMAIL: "sap-ade-test@example.com",
              GIT_COMMITTER_NAME: "SAP ADE Test",
              GIT_COMMITTER_EMAIL: "sap-ade-test@example.com",
            },
          });
          if (result.status !== 0) {
            throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
          }
        };
        runGit(["init", "-b", "main"]);
        NodeFS.mkdirSync(NodePath.join(projectRoot, "src"), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(projectRoot, "src", "zcl_demo.clas.abap"),
          "CLASS zcl_demo DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_demo IMPLEMENTATION.\nENDCLASS.\n",
        );
        runGit(["add", "."]);
        runGit(["commit", "-m", "initial"]);

        const thread: SapAdeThreadRecord = {
          id: "thread-v050-1" as ThreadId,
          projectId: "project-v050-1" as ProjectId,
          title: "SAP v0.5.0 Thread",
          worktreePath: projectRoot,
          branch: "main",
          archivedAt: null,
          deletedAt: null,
        };
        const secretEntries = new Map<string, Uint8Array>();
        const host: SapAdeHostServicesShape = {
          mode: "web",
          stateDir,
          secretsDir,
          authenticateHttp: () =>
            Effect.succeed({
              sessionId: "session-v050",
              scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
            }),
          authenticateWsUpgrade: () =>
            Effect.succeed({
              sessionId: "session-v050",
              scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
            }),
          resolveMcpSessionToken: (token) =>
            Effect.succeed(
              token === "v050-mcp-token"
                ? { threadId: thread.id, providerSessionId: "provider-v050" }
                : null,
            ),
          serverSecretStore: {
            get: (name) => Effect.succeed(secretEntries.get(name) ?? null),
            set: (name, bytes) =>
              Effect.sync(() => {
                secretEntries.set(name, bytes);
                return true;
              }),
            remove: (name) =>
              Effect.sync(() => {
                secretEntries.delete(name);
                return true;
              }),
            isAvailable: () => Effect.succeed(true),
          },
          listProjects: () =>
            Effect.succeed([
              {
                id: thread.projectId,
                title: "SAP v0.5.0 Integration",
                workspaceRoot: projectRoot,
                deletedAt: null,
              },
            ]),
          listActiveThreads: () => Effect.succeed([thread]),
          findThread: (threadId) => Effect.succeed(threadId === thread.id ? thread : null),
          createGitWorktree: () => Effect.fail(new Error("not used")),
          subscribeWorkspaceEvents: () => Effect.void,
        };
        const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
          secretProviders: false,
          tanstackSource: false,
          githubAppClientId: Option.none(),
          sapAde: true,
        };

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              HttpRouter.serve(
                makeSapAdeHttpLayer(createSapAdeCore, { wsPingIntervalMs: 60_000 }).pipe(
                  Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
                  Layer.provide(Layer.succeed(SapAdeHostServices, host)),
                ),
                { disableLogger: true, disableListenLog: true },
              ),
            );
            const server = yield* HttpServer.HttpServer;
            const address = server.address as NetAddress.InetAddress;
            const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
            const baseUrl = `http://${socketHost}:${address.port}`;

            const callRpc = async <T = unknown>(
              method: string,
              params: Record<string, unknown>,
              workspaceId?: string,
            ): Promise<{ readonly ok: boolean; readonly data?: T; readonly error?: string }> => {
              const res = await fetch(`${baseUrl}/api/sap-ade/rpc/${method}`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  params,
                  caller: {
                    surface: "panel",
                    contributionId: "sap",
                    workspaceId: workspaceId ?? projectRoot,
                    threadId: thread.id,
                  },
                }),
              });
              return (await res.json()) as {
                readonly ok: boolean;
                readonly data?: T;
                readonly error?: string;
              };
            };

            // 1. Resolve canonical workspaceId, save profile, and attach worktree
            const ctx = yield* Effect.promise(() =>
              callRpc<{ readonly workspaceId: string }>("sap.context", {}),
            );
            expect(ctx.ok).toBe(true);
            const workspaceId = ctx.data!.workspaceId;

            const settings = yield* Effect.promise(() =>
              callRpc<{ readonly revision: number }>("sap.settings", {}, workspaceId),
            );
            const savedSettings = yield* Effect.promise(() =>
              callRpc<{
                readonly profiles: ReadonlyArray<{
                  readonly id: string;
                  readonly system: string;
                  readonly client: string;
                  readonly baseUrl: string;
                }>;
              }>(
                "sap.settingsSaveProfile",
                {
                  revision: settings.data!.revision,
                  verify: false,
                  profile: {
                    label: "ERP DEV 100",
                    system: "erp-dev-100",
                    client: "100",
                    baseUrl: "https://sap-gateway.example.com",
                    credentials: { user: "DEVUSER", password: "v050-top-secret-password" },
                  },
                },
                workspaceId,
              ),
            );
            expect(savedSettings.ok).toBe(true);
            const profile = savedSettings.data!.profiles[0]!;

            // Mark the saved profile verified locally so sap.attach can bind without a live SAP server.
            const verifyDb = new NodeSqlite.DatabaseSync(
              NodePath.join(stateDir, "sap-ade", "state.sqlite"),
            );
            try {
              const row = verifyDb
                .prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?")
                .get("sap-settings") as { readonly value_json: string } | undefined;
              expect(row).toBeDefined();
              const registry = JSON.parse(row!.value_json) as {
                profiles: Array<Record<string, unknown>>;
              };
              registry.profiles = registry.profiles.map((entry) => ({
                ...entry,
                verification: "verified",
              }));
              verifyDb
                .prepare("UPDATE sap_ade_kv SET value_json = ? WHERE key = ?")
                .run(JSON.stringify(registry), "sap-settings");
            } finally {
              verifyDb.close();
            }

            const attached = yield* Effect.promise(() =>
              callRpc(
                "sap.attach",
                {
                  workspaceId,
                  profileId: profile.id,
                  expectedRoute: {
                    system: profile.system,
                    client: profile.client,
                    baseUrl: profile.baseUrl,
                  },
                },
                workspaceId,
              ),
            );
            expect(attached.ok).toBe(true);

            // 2. Real v0.5.0 local-cache + force parameter on sap.local.list, sap.local.objectChanges, sap.collisions
            const initialList = yield* Effect.promise(() =>
              callRpc<{ readonly files: ReadonlyArray<{ readonly path: string }> }>(
                "sap.local.list",
                { workspaceId },
                workspaceId,
              ),
            );
            expect(initialList.ok).toBe(true);
            expect(initialList.data?.files ?? []).toEqual([]);

            NodeFS.writeFileSync(
              NodePath.join(projectRoot, "src", "zcl_demo.clas.abap"),
              "CLASS zcl_demo DEFINITION PUBLIC.\n  PUBLIC SECTION.\nENDCLASS.\nCLASS zcl_demo IMPLEMENTATION.\nENDCLASS.\n",
            );

            const forcedList = yield* Effect.promise(() =>
              callRpc<{
                readonly files: ReadonlyArray<{ readonly path: string }>;
                readonly other?: { readonly files: ReadonlyArray<{ readonly path: string }> };
              }>("sap.local.list", { workspaceId, force: true }, workspaceId),
            );
            expect(forcedList.ok).toBe(true);
            const allPaths = [
              ...(forcedList.data?.files ?? []),
              ...(forcedList.data?.other?.files ?? []),
            ].map((entry) => entry.path);
            expect(allPaths).toContain("src/zcl_demo.clas.abap");

            const forcedChanges = yield* Effect.promise(() =>
              callRpc("sap.local.objectChanges", { workspaceId, force: true }, workspaceId),
            );
            expect(forcedChanges.ok).toBe(true);

            const forcedCollisions = yield* Effect.promise(() =>
              callRpc<{ readonly scannedWorktrees: number }>(
                "sap.collisions",
                { workspaceId, force: true },
                workspaceId,
              ),
            );
            expect(forcedCollisions.ok).toBe(true);
            expect(forcedCollisions.data?.scannedWorktrees).toBeGreaterThanOrEqual(0);

            // 3. Open real WebSocket before agent RPCs to verify sap.agent.changed & sap.operations.progress delivery
            const wsFrames: Array<Record<string, unknown>> = [];
            const wsWaiters: Array<(frame: Record<string, unknown>) => void> = [];
            const socket = new WebSocket(
              `ws://${socketHost}:${address.port}/ws/sap-ade?workspaceId=${encodeURIComponent(workspaceId)}`,
            );
            socket.addEventListener("message", (event) => {
              const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
              const waiter = wsWaiters.shift();
              if (waiter === undefined) wsFrames.push(frame);
              else waiter(frame);
            });
            const nextFrame = () => {
              const frame = wsFrames.shift();
              if (frame !== undefined) return Promise.resolve(frame);
              return new Promise<Record<string, unknown>>((resolve) => wsWaiters.push(resolve));
            };
            const opened = Promise.withResolvers<void>();
            socket.addEventListener("open", () => opened.resolve());
            socket.addEventListener("error", () => opened.reject(new Error("WebSocket failed.")));
            yield* Effect.promise(() => opened.promise).pipe(Effect.timeout("5 seconds"));
            expect((yield* Effect.promise(nextFrame).pipe(Effect.timeout("5 seconds"))).type).toBe(
              "ready",
            );

            // 4. Create agent transport proposal via MCP and dismiss via sap.agent.dismiss -> { ok: true }
            const proposeRes = yield* Effect.promise(async () => {
              const res = await fetch(`${baseUrl}/mcp/sap-ade`, {
                method: "POST",
                headers: {
                  authorization: "Bearer v050-mcp-token",
                  "content-type": "application/json",
                },
                body: JSON.stringify({
                  jsonrpc: "2.0",
                  id: 10,
                  method: "tools/call",
                  params: {
                    name: "sap_request_transport",
                    arguments: { text: "v0.5.0 transport request", packageName: "ZTEST" },
                  },
                }),
              });
              return (await res.json()) as {
                readonly result: { readonly structuredContent?: { readonly id?: string } };
              };
            });
            const transportReqId = proposeRes.result.structuredContent?.id;
            expect(typeof transportReqId).toBe("string");

            const dismissRes = yield* Effect.promise(() =>
              callRpc<{ readonly ok: boolean }>(
                "sap.agent.dismiss",
                { workspaceId, kind: "transport", id: transportReqId },
                workspaceId,
              ),
            );
            expect(dismissRes).toEqual({ ok: true, data: { ok: true } });

            // 5. Seed a pending review request on the workspace binding and invoke direct panel confirm
            //    sap.agent.submitReview (confirmed: true, no previewId/token/reviewDigest) to trigger
            //    real v0.5.0 core sap.operations.progress WS events!
            const db = new NodeSqlite.DatabaseSync(
              NodePath.join(stateDir, "sap-ade", "state.sqlite"),
            );
            try {
              const row = db
                .prepare("SELECT key, value_json FROM sap_ade_kv WHERE key LIKE 'workspace-%'")
                .get() as { readonly key: string; readonly value_json: string } | undefined;
              expect(row).toBeDefined();
              const binding = JSON.parse(row!.value_json) as Record<string, unknown>;
              const existingRequests = Array.isArray(binding.agentRequests)
                ? binding.agentRequests
                : [];
              binding.agentRequests = [
                ...existingRequests,
                {
                  id: "review-v050-1",
                  kind: "review",
                  state: "pending",
                  name: "ZCL_DEMO",
                  description: "Direct panel confirm progress test",
                  transport: "DEVK900001",
                  method: "RUN",
                },
              ];
              db.prepare("UPDATE sap_ade_kv SET value_json = ? WHERE key = ?").run(
                JSON.stringify(binding),
                row!.key,
              );
            } finally {
              db.close();
            }

            const submitRes = yield* Effect.promise(() =>
              callRpc(
                "sap.agent.submitReview",
                {
                  workspaceId,
                  id: "review-v050-1",
                  confirmed: true,
                  transport: "DEVK900001",
                },
                workspaceId,
              ),
            );
            // Without a checked-out baseline / live SAP, prepareAgentReview rejects AFTER core emits
            // starting -> settled(error) sap.operations.progress frames.
            expect(submitRes.ok).toBe(false);

            // Drain WS frames until we see both starting and settled sap.operations.progress events
            const progressFrames: Array<Record<string, unknown>> = [];
            for (let attempt = 0; attempt < 20 && progressFrames.length < 2; attempt += 1) {
              const frame = yield* Effect.promise(nextFrame).pipe(Effect.timeout("5 seconds"));
              if (frame.type === "event" && frame.topic === "sap.operations.progress") {
                progressFrames.push(frame);
              }
            }
            expect(progressFrames).toHaveLength(2);
            expect(progressFrames[0]).toMatchObject({
              type: "event",
              topic: "sap.operations.progress",
              payload: {
                workspaceId,
                planId: "review-v050-1",
                kind: "method",
                phase: "starting",
                state: "submitting",
                objectName: "ZCL_DEMO",
                objectType: "CLASS",
                pct: 25,
              },
            });
            expect(progressFrames[1]).toMatchObject({
              type: "event",
              topic: "sap.operations.progress",
              payload: {
                workspaceId,
                planId: "review-v050-1",
                kind: "method",
                phase: "settled",
                state: "error",
                objectName: "ZCL_DEMO",
                objectType: "CLASS",
              },
            });
            expect(JSON.stringify(progressFrames)).not.toContain("v050-top-secret-password");

            socket.close();
          }),
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
