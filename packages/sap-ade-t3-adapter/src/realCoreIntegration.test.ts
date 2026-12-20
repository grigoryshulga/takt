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
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const dir = makeTestTempDir("sap-ade-real-go-");
  tempDirs.push(dir);
  return dir;
};

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  registerActiveSapAdeMcpBridge(undefined);
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const isSidecarAvailable = Effect.gen(function* () {
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const env = yield* HostProcess.Environment;
  return resolveSapAdeSidecar({ platform, arch, env }).available;
});

const makeHost = (options: {
  readonly projectRoot: string;
  readonly stateDir: string;
  readonly secretsDir: string;
  readonly thread: SapAdeThreadRecord;
  readonly secretStoreAvailable?: boolean;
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
      isAvailable: () => Effect.succeed(options.secretStoreAvailable ?? true),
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

describe("Real bundled Go sap-ade-sidecar integration", () => {
  it.live(
    "boots the real Go sidecar through SapAdeHttp with real sap.context, sap.settings, 25 real MCP tools, and fail-closed diff approval",
    () =>
      Effect.gen(function* () {
        if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;
        yield* Effect.promise(async () => {
          const projectRoot = makeRoot();
          const stateDir = makeRoot();
          const secretsDir = makeRoot();
          const thread: SapAdeThreadRecord = {
            id: "thread-real-go-1" as ThreadId,
            projectId: "project-real-go-1" as ProjectId,
            title: "Real Go Core Thread",
            worktreePath: projectRoot,
            branch: "feat/sap-go",
            archivedAt: null,
            deletedAt: null,
          };

          const host = makeHost({ projectRoot, stateDir, secretsDir, thread });
          const built = HttpRouter.toWebHandler(
            makeSapAdeHttpLayer().pipe(
              Layer.provide(flagsLayer()),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true },
          );
          disposers.push(built.dispose);
          await built.ready();

          // 1. Health reports bundled Go sidecar as available
          const healthRes = await built.handler(new Request("http://localhost/api/sap-ade/health"));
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
          const ctxRes = await built.handler(
            new Request("http://localhost/api/sap-ade/rpc/sap.context", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                params: { workspaceId: projectRoot },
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
            readonly data?: Record<string, unknown>;
          };
          expect(ctxBody.ok).toBe(true);
          expect(ctxBody.data).toBeDefined();

          // 3. Real sap.settings RPC against Go sidecar
          const settingsRes = await built.handler(
            new Request("http://localhost/api/sap-ade/rpc/sap.settings", {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                params: {},
                caller: { surface: "panel", contributionId: "sap" },
              }),
            }),
          );
          expect(settingsRes.status).toBe(200);
          const settingsBody = (await settingsRes.json()) as {
            readonly ok: boolean;
            readonly data?: { readonly profiles?: readonly unknown[]; readonly revision?: number };
          };
          expect(settingsBody.ok).toBe(true);
          expect(Array.isArray(settingsBody.data?.profiles)).toBe(true);

          // 4. Real POST /mcp/sap-ade initialize & tools/list return all 25 real Go MCP tools
          const bridge = getActiveSapAdeMcpBridge();
          expect(bridge).toBeDefined();

          const initRes = await built.handler(
            new Request("http://localhost/mcp/sap-ade", {
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge!.token}`,
                "x-sap-ade-worktree-root": projectRoot,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: { protocolVersion: "2025-06-18" },
              }),
            }),
          );
          expect(initRes.status).toBe(200);
          expect(await initRes.json()).toMatchObject({
            jsonrpc: "2.0",
            id: 1,
            result: {
              serverInfo: { name: "sap-ade" },
              instructions: expect.stringContaining("Submit SAP changes with sap_pr_commit"),
            },
          });

          const listRes = await built.handler(
            new Request("http://localhost/mcp/sap-ade", {
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge!.token}`,
                "x-sap-ade-worktree-root": projectRoot,
                "content-type": "application/json",
              },
              body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
            }),
          );
          expect(listRes.status).toBe(200);
          const listBody = (await listRes.json()) as {
            readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
          };
          expect(listBody.result.tools.length).toBeGreaterThanOrEqual(25);
          const toolNames = listBody.result.tools.map((entry) => entry.name);
          expect(toolNames).toContain("sap_task_context");
          expect(toolNames).toContain("sap_pr_commit");
          expect(toolNames).toContain("sap_pr_status");
          expect(toolNames).not.toContain("sap_propose_publish_batch");
          expect(toolNames).not.toContain("sap_pr_update");
          expect(toolNames).not.toContain("sap_pr_reply");
          expect(toolNames).not.toContain("sap_pr_close");
          expect(toolNames).toContain("sap_format");

          const removedCall = await built.handler(
            new Request("http://localhost/mcp/sap-ade", {
              method: "POST",
              headers: {
                authorization: `Bearer ${bridge!.token}`,
                "x-sap-ade-worktree-root": projectRoot,
                "content-type": "application/json",
              },
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: 3,
                method: "tools/call",
                params: { name: "sap_request_transport", arguments: { text: "Obsolete flow" } },
              }),
            }),
          );
          expect(await removedCall.json()).toMatchObject({
            id: 3,
            error: { code: -32602, message: 'Unknown tool "sap_request_transport".' },
          });

          // 5. ADR-0004 fail-closed diff approval without a registered review token
          const approveRes = await built.handler(
            new Request("http://localhost/api/sap-ade/rpc/sap.diff.approve", {
              method: "POST",
              headers: { "content-type": "application/json" },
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
            }),
          );
          expect(approveRes.status).toBe(200);
          const approveBody = (await approveRes.json()) as { readonly ok: boolean };
          expect(approveBody.ok).toBe(false);
        });
      }),
  );

  it.live("fails closed on PRD profile saves when T3Code ServerSecretStore is unavailable", () =>
    Effect.gen(function* () {
      if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;
      yield* Effect.promise(async () => {
        const projectRoot = makeRoot();
        const stateDir = makeRoot();
        const secretsDir = makeRoot();
        const thread: SapAdeThreadRecord = {
          id: "thread-real-go-prd" as ThreadId,
          projectId: "project-real-go-prd" as ProjectId,
          title: "PRD Fail-Closed Thread",
          worktreePath: projectRoot,
          branch: "feat/prd",
          archivedAt: null,
          deletedAt: null,
        };

        const host = makeHost({
          projectRoot,
          stateDir,
          secretsDir,
          thread,
          secretStoreAvailable: false,
        });
        const built = HttpRouter.toWebHandler(
          makeSapAdeHttpLayer().pipe(
            Layer.provide(flagsLayer()),
            Layer.provide(Layer.succeed(SapAdeHostServices, host)),
          ),
          { disableLogger: true },
        );
        disposers.push(built.dispose);
        await built.ready();

        const settingsRes = await built.handler(
          new Request("http://localhost/api/sap-ade/rpc/sap.settings", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              params: {},
              caller: { surface: "panel", contributionId: "sap" },
            }),
          }),
        );
        const settingsBody = (await settingsRes.json()) as {
          readonly ok: boolean;
          readonly data: { readonly revision: number };
        };
        expect(settingsBody.ok).toBe(true);

        const prdSaveRes = await built.handler(
          new Request("http://localhost/api/sap-ade/rpc/sap.settingsSaveProfile", {
            method: "POST",
            headers: { "content-type": "application/json" },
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
          }),
        );
        const prdSaveRaw = await prdSaveRes.text();
        expect(prdSaveRaw).not.toContain("prd-never-stored-password");
        const prdSaveBody = JSON.parse(prdSaveRaw) as {
          readonly ok: boolean;
          readonly error?: string;
        };
        expect(prdSaveBody.ok).toBe(false);
        expect(prdSaveBody.error).toBeDefined();
      });
    }),
  );

  it.live("opens a real WebSocket and serves git-backed local-cache RPCs from the Go sidecar", () =>
    Effect.gen(function* () {
      if (skipWhenSidecarUnavailable(yield* isSidecarAvailable)) return;

      const projectRoot = makeRoot();
      const stateDir = makeRoot();
      const secretsDir = makeRoot();
      const runGit = (args: ReadonlyArray<string>) => {
        const result = NodeChildProcess.spawnSync("git", args, {
          cwd: projectRoot,
          encoding: "utf8",
        });
        if (result.status !== 0) {
          throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
        }
      };
      runGit(["init", "-q"]);
      runGit(["config", "user.email", "test@example.invalid"]);
      runGit(["config", "user.name", "Test User"]);
      NodeFS.writeFileSync(NodePath.join(projectRoot, "README.md"), "# SAP ADE Go Test\n", "utf8");
      runGit(["add", "."]);
      runGit(["commit", "-q", "-m", "init"]);

      const thread: SapAdeThreadRecord = {
        id: "thread-real-go-ws" as ThreadId,
        projectId: "project-real-go-ws" as ProjectId,
        title: "Real Go WS Thread",
        worktreePath: projectRoot,
        branch: "main",
        archivedAt: null,
        deletedAt: null,
      };
      const host = makeHost({ projectRoot, stateDir, secretsDir, thread });

      yield* Effect.scoped(
        Effect.gen(function* () {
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
          const baseUrl = `http://${socketHost}:${address.port}`;

          const socket = new WebSocket(`ws://${socketHost}:${address.port}/ws/sap-ade`);
          const firstFrame = Promise.withResolvers<Record<string, unknown>>();
          socket.addEventListener("message", (event) => {
            firstFrame.resolve(JSON.parse(String(event.data)) as Record<string, unknown>);
          });
          const ready = yield* Effect.promise(() => firstFrame.promise).pipe(
            Effect.timeout("5 seconds"),
          );
          expect(ready).toMatchObject({ type: "ready", canOperate: true });

          const listRes = yield* Effect.promise(() =>
            fetch(`${baseUrl}/api/sap-ade/rpc/sap.settings`, {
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
          expect(listRes.status).toBe(200);
          const listBody = (yield* Effect.promise(() => listRes.json())) as {
            readonly ok: boolean;
          };
          expect(listBody.ok).toBe(true);

          socket.close();
        }),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
