// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch, effecttsgo/global-fetch-in-effect -- End-to-end integration test against the real bundled Go sap-ade-sidecar binary.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import type * as NetAddress from "effect/net/NetAddress";
import * as NodeFS from "node:fs";
import { expect, it } from "@effect/vitest";

import { SapAdeHostServices, type SapAdeThreadRecord } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import {
  createGitTemplate,
  makeTestHost,
  openTestWs,
  sapFlagsLayer,
  type TestHostState,
} from "./testing/serverTestHarness.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
const makeRoot = () => {
  const dir = makeTestTempDir("sap-ade-real-go-");
  tempDirs.push(dir);
  return dir;
};

interface SharedGoServerShape {
  readonly projectRoot: string;
  readonly thread: SapAdeThreadRecord;
  readonly baseUrl: string;
  readonly wsUrl: string;
  readonly state: TestHostState;
}
class SharedGoServer extends Context.Service<SharedGoServer, SharedGoServerShape | null>()(
  "@sap-ade/t3-adapter/realCoreIntegration.test/SharedGoServer",
) {}

const SharedGoServerLayer = Layer.effect(
  SharedGoServer,
  Effect.gen(function* () {
    const sidecar = resolveSapAdeSidecar({
      platform: yield* HostProcess.Platform,
      arch: yield* HostProcess.Architecture,
      env: yield* HostProcess.Environment,
    });
    if (skipWhenSidecarUnavailable(sidecar.available)) return null;

    const projectRoot = createGitTemplate("sap-ade-real-go-repo-");
    tempDirs.push(projectRoot);
    const [stateDir, secretsDir] = [makeRoot(), makeRoot()];
    const thread: SapAdeThreadRecord = {
      id: "thread-real-go-1" as ThreadId,
      projectId: "project-real-go-1" as ProjectId,
      title: "Real Go Core Thread",
      worktreePath: projectRoot,
      branch: "feat/sap-go",
      archivedAt: null,
      deletedAt: null,
    };
    const state: TestHostState = {
      authenticated: true,
      canOperate: true,
      secretStoreAvailable: true,
      threadArchivedAt: null,
    };
    const host = makeTestHost({ projectRoot, stateDir, secretsDir, state, threads: [thread] });

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        registerActiveSapAdeMcpBridge(undefined);
        for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
      }),
    );

    yield* Layer.build(
      HttpRouter.serve(
        makeSapAdeHttpLayer({ wsPingIntervalMs: 60_000 }).pipe(
          Layer.provide(sapFlagsLayer(true)),
          Layer.provide(Layer.succeed(SapAdeHostServices, host)),
        ),
        { disableLogger: true, disableListenLog: true },
      ),
    );
    const addr = (yield* HttpServer.HttpServer).address as NetAddress.InetAddress;
    const h = addr._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
    return {
      projectRoot,
      thread,
      baseUrl: `http://${h}:${addr.port}`,
      wsUrl: `ws://${h}:${addr.port}`,
      state,
    };
  }),
).pipe(Layer.provide(NodeHttpServer.layerTest));

const postJson = async (url: string, body: unknown, headers: Record<string, string> = {}) => {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", connection: "close", ...headers },
    body: JSON.stringify(body),
  });
  return { status: res.status, raw: await res.text() };
};

it.layer(SharedGoServerLayer, { excludeTestServices: true })(
  "Real bundled Go sap-ade-sidecar integration",
  (it) => {
    it.effect(
      "boots real Go sidecar with health, sap.context, sap.settings, 25+ MCP tools, ADR-0004 fail-closed diff approval, PRD fail-closed save, and WebSocket",
      () =>
        Effect.gen(function* () {
          const shared = yield* SharedGoServer;
          if (!shared) return;
          const { baseUrl, wsUrl, projectRoot, thread, state } = shared;
          const caller = {
            surface: "panel",
            contributionId: "sap",
            workspaceId: projectRoot,
            threadId: thread.id,
          };

          yield* Effect.promise(async () => {
            const health = (await (
              await fetch(`${baseUrl}/api/sap-ade/health`, { headers: { connection: "close" } })
            ).json()) as { goSidecar: { available: boolean; executable: string } };
            expect(health).toMatchObject({
              ok: true,
              enabled: true,
              canOperate: true,
              goSidecar: { available: true },
            });
            expect(health.goSidecar.executable.length).toBeGreaterThan(0);

            const ctx = JSON.parse(
              (
                await postJson(`${baseUrl}/api/sap-ade/rpc/sap.context`, {
                  params: { workspaceId: projectRoot },
                  caller,
                })
              ).raw,
            ) as { ok: boolean; data?: unknown };
            expect(ctx.ok).toBe(true);
            expect(ctx.data).toBeDefined();

            const settings = JSON.parse(
              (await postJson(`${baseUrl}/api/sap-ade/rpc/sap.settings`, { params: {}, caller }))
                .raw,
            ) as { ok: boolean; data: { profiles: unknown[]; revision: number } };
            expect(settings.ok).toBe(true);
            expect(Array.isArray(settings.data.profiles)).toBe(true);

            const bridge = getActiveSapAdeMcpBridge()!;
            const mcpHdrs = {
              authorization: `Bearer ${bridge.token}`,
              "x-sap-ade-worktree-root": projectRoot,
            };
            const init = JSON.parse(
              (
                await postJson(
                  `${baseUrl}/mcp/sap-ade`,
                  {
                    jsonrpc: "2.0",
                    id: 1,
                    method: "initialize",
                    params: { protocolVersion: "2025-06-18" },
                  },
                  mcpHdrs,
                )
              ).raw,
            );
            expect(init).toMatchObject({
              result: {
                serverInfo: { name: "sap-ade" },
                instructions: expect.stringContaining("Submit SAP changes with sap_pr_commit"),
              },
            });

            const list = JSON.parse(
              (
                await postJson(
                  `${baseUrl}/mcp/sap-ade`,
                  { jsonrpc: "2.0", id: 2, method: "tools/list" },
                  mcpHdrs,
                )
              ).raw,
            ) as { result: { tools: Array<{ name: string }> } };
            const names = list.result.tools.map((e) => e.name);
            expect(names.length).toBeGreaterThanOrEqual(25);
            for (const has of [
              "sap_task_context",
              "sap_pr_commit",
              "sap_pr_update",
              "sap_pr_status",
              "sap_format",
            ])
              expect(names).toContain(has);
            for (const lack of ["sap_propose_publish_batch", "sap_pr_reply", "sap_pr_close"])
              expect(names).not.toContain(lack);

            const removed = JSON.parse(
              (
                await postJson(
                  `${baseUrl}/mcp/sap-ade`,
                  {
                    jsonrpc: "2.0",
                    id: 3,
                    method: "tools/call",
                    params: { name: "sap_request_transport", arguments: { text: "Obsolete" } },
                  },
                  mcpHdrs,
                )
              ).raw,
            );
            expect(removed).toMatchObject({
              error: { code: -32602, message: 'Unknown tool "sap_request_transport".' },
            });

            // ADR-0004 fail-closed diff approval without registered review token
            const approve = JSON.parse(
              (
                await postJson(`${baseUrl}/api/sap-ade/rpc/sap.diff.approve`, {
                  params: {
                    workspaceId: projectRoot,
                    token: "forged-token",
                    reviewDigest: "0".repeat(64),
                  },
                  caller: { ...caller, surface: "editor", contributionId: "sap-diff" },
                })
              ).raw,
            ) as { ok: boolean };
            expect(approve.ok).toBe(false);

            // PRD fail-closed when ServerSecretStore is unavailable
            state.secretStoreAvailable = false;
            try {
              const prd = await postJson(`${baseUrl}/api/sap-ade/rpc/sap.settingsSaveProfile`, {
                params: {
                  revision: settings.data.revision,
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
              });
              expect(prd.raw).not.toContain("prd-never-stored-password");
              expect(JSON.parse(prd.raw)).toMatchObject({ ok: false, error: expect.any(String) });
            } finally {
              state.secretStoreAvailable = true;
            }
          });

          const ws = openTestWs(`${wsUrl}/ws/sap-ade`);
          yield* Effect.ensuring(
            Effect.gen(function* () {
              yield* Effect.promise(() => ws.opened).pipe(Effect.timeout("5 seconds"));
              expect(
                yield* Effect.promise(ws.next).pipe(Effect.timeout("5 seconds")),
              ).toMatchObject({
                type: "ready",
                canOperate: true,
              });
            }),
            Effect.promise(() => ws.close()).pipe(Effect.ignore),
          );
        }),
    );
  },
);
