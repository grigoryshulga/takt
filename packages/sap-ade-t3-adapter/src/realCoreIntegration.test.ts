// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-error-in-effect-failure, effecttsgo/global-fetch-in-effect -- End-to-end integration test against the real bundled Go sap-ade-sidecar binary.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import {
  AuthOrchestrationOperateScope,
  type AuthEnvironmentScope,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";

const tempDirs: string[] = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-real-go-");
  tempDirs.push(dir);
  return dir;
};

const isSidecarAvailable = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;
  return resolveSapAdeSidecar({ platform, arch, env }).available;
});

const initGitRepo = (directory: string): void => {
  const runGit = (args: ReadonlyArray<string>) => {
    const result = NodeChildProcess.spawnSync("git", args, {
      cwd: directory,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "Test User",
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test User",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
      },
    });
    if (result.status !== 0) {
      throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
    }
  };
  runGit(["init", "-q"]);
  NodeFS.writeFileSync(NodePath.join(directory, "README.md"), "# SAP ADE Go Test\n", "utf8");
  runGit(["add", "."]);
  runGit(["commit", "-q", "-m", "init"]);
};

const makeHost = (options: {
  readonly projectRoot: string;
  readonly stateDir: string;
  readonly secretsDir: string;
  readonly thread: SapAdeThreadRecord;
  readonly isSecretStoreAvailable: () => boolean;
}): SapAdeHostServicesShape => {
  const secretEntries = new Map<string, Uint8Array>();
  return {
    mode: "web",
    stateDir: options.stateDir,
    secretsDir: options.secretsDir,
    authenticateHttp: () =>
      Effect.succeed({
        sessionId: "session-real-go",
        scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
      }),
    authenticateWsUpgrade: () =>
      Effect.succeed({
        sessionId: "session-real-go",
        scopes: new Set<AuthEnvironmentScope>([AuthOrchestrationOperateScope]),
      }),
    resolveMcpSessionToken: () => Effect.succeed(null),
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
      isAvailable: () => Effect.sync(() => options.isSecretStoreAvailable()),
    },
    listProjects: () =>
      Effect.succeed([
        {
          id: options.thread.projectId,
          title: "SAP Real Go Project",
          workspaceRoot: options.projectRoot,
          deletedAt: null,
        },
      ]),
    listActiveThreads: () => Effect.succeed([options.thread]),
    findThread: (id) => Effect.succeed(id === options.thread.id ? options.thread : null),
    createGitWorktree: () => Effect.fail(new Error("not used")),
    subscribeWorkspaceEvents: () => Effect.void,
  };
};

const flagsLayer = () => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    homeWidgets: false,
    githubAppClientId: Option.none(),
    sapAde: true,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

interface SharedGoServerShape {
  readonly projectRoot: string;
  readonly thread: SapAdeThreadRecord;
  readonly baseUrl: string;
  readonly wsUrl: string;
  setSecretStoreAvailable(available: boolean): void;
}

class SharedGoServer extends Context.Service<SharedGoServer, SharedGoServerShape | null>()(
  "@sap-ade/t3-adapter/realCoreIntegration.test/SharedGoServer",
) {}

const SharedGoServerLayer = Layer.effect(
  SharedGoServer,
  Effect.gen(function* () {
    if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) {
      return null;
    }

    const projectRoot = makeRoot();
    const stateDir = makeRoot();
    const secretsDir = makeRoot();
    initGitRepo(projectRoot);
    const thread: SapAdeThreadRecord = {
      id: "thread-real-go-1" as ThreadId,
      projectId: "project-real-go-1" as ProjectId,
      title: "Real Go Core Thread",
      worktreePath: projectRoot,
      branch: "feat/sap-go",
      archivedAt: null,
      deletedAt: null,
    };

    let secretStoreAvailable = true;
    const host = makeHost({
      projectRoot,
      stateDir,
      secretsDir,
      thread,
      isSecretStoreAvailable: () => secretStoreAvailable,
    });

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        registerActiveSapAdeMcpBridge(undefined);
        for (const dir of tempDirs.splice(0)) {
          NodeFS.rmSync(dir, { recursive: true, force: true });
        }
      }),
    );

    yield* Layer.build(
      HttpRouter.serve(
        makeSapAdeHttpLayer({ wsPingIntervalMs: 60_000 }).pipe(
          Layer.provide(flagsLayer()),
          Layer.provide(Layer.succeed(SapAdeHostServices, host)),
        ),
        { disableLogger: true, disableListenLog: true },
      ),
    );
    const server = yield* HttpServer.HttpServer;
    const address = server.address as NetAddress.InetAddress;
    const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";

    return {
      projectRoot,
      thread,
      baseUrl: `http://${socketHost}:${address.port}`,
      wsUrl: `ws://${socketHost}:${address.port}`,
      setSecretStoreAvailable(next: boolean) {
        secretStoreAvailable = next;
      },
    };
  }),
).pipe(Layer.provide(NodeHttpServer.layerTest));

it.layer(SharedGoServerLayer, { excludeTestServices: true })(
  "Real bundled Go sap-ade-sidecar integration",
  (it) => {
    it.effect(
      "boots the real Go sidecar through SapAdeHttp with real sap.context, sap.settings, 25 real MCP tools, and fail-closed diff approval",
      () =>
        Effect.gen(function* () {
          const shared = yield* SharedGoServer;
          if (!shared) return;
          const { baseUrl, projectRoot, thread } = shared;

          yield* Effect.promise(async () => {
            // 1. Health reports bundled Go sidecar as available
            const healthRes = await fetch(`${baseUrl}/api/sap-ade/health`, {
              headers: { connection: "close" },
            });
            expect(healthRes.status).toBe(200);
            const health = (await healthRes.json()) as {
              readonly ok: boolean;
              readonly enabled: boolean;
              readonly canOperate: boolean;
              readonly goSidecar: { readonly available: boolean; readonly executable: string };
            };
            expect(health).toMatchObject({
              ok: true,
              enabled: true,
              canOperate: true,
              goSidecar: { available: true },
            });
            expect(health.goSidecar.executable.length).toBeGreaterThan(0);

            // 2. Real sap.context RPC against Go sidecar
            const ctxRes = await fetch(`${baseUrl}/api/sap-ade/rpc/sap.context`, {
              method: "POST",
              headers: { "content-type": "application/json", connection: "close" },
              body: JSON.stringify({
                params: { workspaceId: projectRoot },
                caller: {
                  surface: "panel",
                  contributionId: "sap",
                  workspaceId: projectRoot,
                  threadId: thread.id,
                },
              }),
            });
            expect(ctxRes.status).toBe(200);
            const ctxBody = (await ctxRes.json()) as {
              readonly ok: boolean;
              readonly data?: Record<string, unknown>;
            };
            expect(ctxBody.ok).toBe(true);
            expect(ctxBody.data).toBeDefined();

            // 3. Real sap.settings RPC against Go sidecar
            const settingsRes = await fetch(`${baseUrl}/api/sap-ade/rpc/sap.settings`, {
              method: "POST",
              headers: { "content-type": "application/json", connection: "close" },
              body: JSON.stringify({
                params: {},
                caller: { surface: "panel", contributionId: "sap" },
              }),
            });
            expect(settingsRes.status).toBe(200);
            const settingsBody = (await settingsRes.json()) as {
              readonly ok: boolean;
              readonly data?: {
                readonly profiles?: readonly unknown[];
                readonly revision?: number;
              };
            };
            expect(settingsBody.ok).toBe(true);
            expect(Array.isArray(settingsBody.data?.profiles)).toBe(true);

            // 4. Real POST /mcp/sap-ade initialize & tools/list return all 25 real Go MCP tools
            const bridge = getActiveSapAdeMcpBridge();
            expect(bridge).toBeDefined();

            const initRes = await fetch(`${baseUrl}/mcp/sap-ade`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge!.token}`,
                "x-sap-ade-worktree-root": projectRoot,
                "content-type": "application/json",
                connection: "close",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: { protocolVersion: "2025-06-18" },
              }),
            });
            expect(initRes.status).toBe(200);
            expect(await initRes.json()).toMatchObject({
              jsonrpc: "2.0",
              id: 1,
              result: {
                serverInfo: { name: "sap-ade" },
                instructions: expect.stringContaining("Submit SAP changes with sap_pr_commit"),
              },
            });

            const listRes = await fetch(`${baseUrl}/mcp/sap-ade`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge!.token}`,
                "x-sap-ade-worktree-root": projectRoot,
                "content-type": "application/json",
                connection: "close",
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
            });
            expect(listRes.status).toBe(200);
            const listBody = (await listRes.json()) as {
              readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
            };
            expect(listBody.result.tools.length).toBeGreaterThanOrEqual(25);
            const toolNames = listBody.result.tools.map((entry) => entry.name);
            expect(toolNames).toContain("sap_task_context");
            expect(toolNames).toContain("sap_pr_commit");
            expect(toolNames).toContain("sap_pr_update");
            expect(toolNames).toContain("sap_pr_status");
            expect(toolNames).not.toContain("sap_propose_publish_batch");
            expect(toolNames).not.toContain("sap_pr_reply");
            expect(toolNames).not.toContain("sap_pr_close");
            expect(toolNames).toContain("sap_format");

            const removedCall = await fetch(`${baseUrl}/mcp/sap-ade`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge!.token}`,
                "x-sap-ade-worktree-root": projectRoot,
                "content-type": "application/json",
                connection: "close",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: { name: "sap_request_transport", arguments: { text: "Obsolete flow" } },
              }),
            });
            expect(await removedCall.json()).toMatchObject({
              id: 3,
              error: { code: -32602, message: 'Unknown tool "sap_request_transport".' },
            });

            // 5. ADR-0004 fail-closed diff approval without a registered review token
            const approveRes = await fetch(`${baseUrl}/api/sap-ade/rpc/sap.diff.approve`, {
              method: "POST",
              headers: { "content-type": "application/json", connection: "close" },
              body: JSON.stringify({
                params: {
                  workspaceId: projectRoot,
                  token: "forged-token",
                  reviewDigest: "0".repeat(64),
                },
                caller: {
                  surface: "editor",
                  contributionId: "sap-diff",
                  workspaceId: projectRoot,
                  threadId: thread.id,
                },
              }),
            });
            expect(approveRes.status).toBe(200);
            const approveBody = (await approveRes.json()) as { readonly ok: boolean };
            expect(approveBody.ok).toBe(false);
          });
        }),
    );

    it.effect(
      "fails closed on PRD profile saves when T3Code ServerSecretStore is unavailable",
      () =>
        Effect.gen(function* () {
          const shared = yield* SharedGoServer;
          if (!shared) return;
          const { baseUrl } = shared;
          yield* Effect.promise(async () => {
            shared.setSecretStoreAvailable(false);
            try {
              const settingsRes = await fetch(`${baseUrl}/api/sap-ade/rpc/sap.settings`, {
                method: "POST",
                headers: { "content-type": "application/json", connection: "close" },
                body: JSON.stringify({
                  params: {},
                  caller: { surface: "panel", contributionId: "sap" },
                }),
              });
              const settingsBody = (await settingsRes.json()) as {
                readonly ok: boolean;
                readonly data: { readonly revision: number };
              };
              expect(settingsBody.ok).toBe(true);

              const prdSaveRes = await fetch(`${baseUrl}/api/sap-ade/rpc/sap.settingsSaveProfile`, {
                method: "POST",
                headers: { "content-type": "application/json", connection: "close" },
                body: JSON.stringify({
                  params: {
                    revision: settingsBody.data.revision,
                    verify: false,
                    profile: {
                      label: "PRD 100",
                      system: "erp-prd-100",
                      client: "100",
                      baseUrl: "https://sap-prd.example.com",
                      credentials: { user: "PRDUSER", password: "prd-never-stored-password" },
                    },
                  },
                  caller: { surface: "panel", contributionId: "sap" },
                }),
              });
              const prdSaveRaw = await prdSaveRes.text();
              expect(prdSaveRaw).not.toContain("prd-never-stored-password");
              const prdSaveBody = JSON.parse(prdSaveRaw) as {
                readonly ok: boolean;
                readonly error?: string;
              };
              expect(prdSaveBody.ok).toBe(false);
              expect(prdSaveBody.error).toBeDefined();
            } finally {
              shared.setSecretStoreAvailable(true);
            }
          });
        }),
    );

    it.effect(
      "opens a real WebSocket and serves git-backed local-cache RPCs from the Go sidecar",
      () =>
        Effect.gen(function* () {
          const shared = yield* SharedGoServer;
          if (!shared) return;
          const { baseUrl, wsUrl, projectRoot, thread } = shared;

          const socket = new WebSocket(`${wsUrl}/ws/sap-ade`);
          const firstFrame = Promise.withResolvers<Record<string, unknown>>();
          socket.addEventListener("message", (event) => {
            firstFrame.resolve(JSON.parse(String(event.data)) as Record<string, unknown>);
          });
          yield* Effect.ensuring(
            Effect.gen(function* () {
              const ready = yield* Effect.promise(() => firstFrame.promise).pipe(
                Effect.timeout("5 seconds"),
              );
              expect(ready).toMatchObject({ type: "ready", canOperate: true });

              const listRes = yield* Effect.promise(() =>
                fetch(`${baseUrl}/api/sap-ade/rpc/sap.settings`, {
                  method: "POST",
                  headers: { "content-type": "application/json", connection: "close" },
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
              expect(listRes.status).toBe(200);
              const listBody = (yield* Effect.promise(() => listRes.json())) as {
                readonly ok: boolean;
              };
              expect(listBody.ok).toBe(true);
            }),
            Effect.sync(() => {
              socket.close();
            }),
          );
        }),
    );
  },
);
