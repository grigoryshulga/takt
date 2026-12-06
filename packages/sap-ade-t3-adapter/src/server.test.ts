// @effect-diagnostics nodeBuiltinImport:off globalErrorInEffectFailure:off -- Tests use real files to verify modes, worktree paths, and SQLite WAL behavior.
import type { SapAdeCoreInstance } from "@sap-ade/core";
import { AuthOrchestrationOperateScope, type AuthEnvironmentScope } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpRouter } from "effect/http";
import * as NodeFS from "node:fs";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "./testing/tempDir.ts";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { makeSapAdeHttpLayer } from "./server.ts";
import type { SapAdeCoreFactory } from "./server.ts";

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-server-");
  tempDirs.push(directory);
  return directory;
};

const client = (canOperate: boolean) => ({
  sessionId: "session-1",
  scopes: new Set<AuthEnvironmentScope>(canOperate ? [AuthOrchestrationOperateScope] : []),
});

interface HostOptions {
  readonly authenticated: boolean;
  readonly canOperate: boolean;
  readonly projectRoot: string;
}

const makeHost = (options: HostOptions): SapAdeHostServicesShape => ({
  mode: "web",
  stateDir: options.projectRoot,
  secretsDir: options.projectRoot,
  authenticateHttp: () => Effect.succeed(options.authenticated ? client(options.canOperate) : null),
  authenticateWsUpgrade: () =>
    Effect.succeed(options.authenticated ? client(options.canOperate) : null),
  resolveMcpSessionToken: () => Effect.succeed(null),
  serverSecretStore: {
    get: () => Effect.succeed(null),
    set: () => Effect.succeed(true),
    remove: () => Effect.succeed(true),
  },
  listProjects: () =>
    Effect.succeed([
      {
        id: "project-1" as never,
        title: "Orders",
        workspaceRoot: options.projectRoot,
        deletedAt: null,
      },
    ]),
  listActiveThreads: () => Effect.succeed([]),
  findThread: () => Effect.succeed(null),
  createGitWorktree: () => Effect.fail(new Error("not available in this test")),
  subscribeWorkspaceEvents: () => Effect.void,
});

const fakeCore: SapAdeCoreFactory = (options) => {
  options.ports.ui.handleRpc("sap.context", async (input) => ({ data: { context: true, input } }));
  options.ports.ui.handleRpc("sap.attach", async () => ({ data: { attached: true } }));
  const instance: SapAdeCoreInstance = {
    ready: Promise.resolve(undefined),
    rpcMethods: ["sap.context", "sap.attach"],
    agentMcp: {
      open: async (worktreeRoot) => ({ path: worktreeRoot, workspaceId: "wt", profile: null }),
      call: async () => ({ content: [] }),
      timeoutMs: async () => 0,
    },
    dispose: async () => undefined,
  };
  return instance;
};

const makeHandler = (input: {
  readonly enabled: boolean;
  readonly host: SapAdeHostServicesShape;
}) => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    tanstackSource: false,
    githubAppClientId: Option.none(),
    sapAde: input.enabled,
  };
  const built = HttpRouter.toWebHandler(
    makeSapAdeHttpLayer(fakeCore).pipe(
      Layer.provide(Layer.succeed(FeatureFlags.FeatureFlags, flags)),
      Layer.provide(Layer.succeed(SapAdeHostServices, input.host)),
    ),
    { disableLogger: true },
  );
  disposers.push(built.dispose);
  return built;
};

const rpcRequest = (method: string, body: unknown): Request =>
  new Request(`http://localhost/api/sap-ade/rpc/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

afterEach(async () => {
  for (const dispose of disposers.splice(0)) await dispose();
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE HTTP layer", () => {
  it("mounts nothing while the feature flag is off", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: false, host });
    await built.ready();
    const response = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(404);
  });

  it("answers health with capability and sidecar details", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({ ok: true, enabled: true, version: "0.5.0", canOperate: true });
    expect(body.goSidecar).toMatchObject({ executable: expect.any(String) });
  });

  it("requires authentication for health and RPC", async () => {
    const host = makeHost({ authenticated: false, canOperate: false, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    expect((await built.handler(new Request("http://localhost/api/sap-ade/health"))).status).toBe(
      401,
    );
    const rpc = await built.handler(rpcRequest("sap.context", {}));
    expect(rpc.status).toBe(401);
    expect(await rpc.json()).toMatchObject({ ok: false, code: "auth_invalid" });
  });

  it("allows read-only RPCs without the operate scope", async () => {
    const host = makeHost({ authenticated: true, canOperate: false, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(
      rpcRequest("sap.context", { params: { workspaceId: "wt-1" } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: true,
      data: { context: true, input: { workspaceId: "wt-1" } },
    });
  });

  it("forbids mutating RPCs without orchestration:operate", async () => {
    const host = makeHost({ authenticated: true, canOperate: false, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(rpcRequest("sap.attach", {}));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      ok: false,
      code: "insufficient_scope",
      error: "Insufficient permissions to modify SAP or worktree state.",
      requiredScope: AuthOrchestrationOperateScope,
    });
  });

  it("runs mutating RPCs for an operate session", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(rpcRequest("sap.attach", {}));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { attached: true } });
  });

  it("rejects unknown methods with 404", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(rpcRequest("sap.nope", {}));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, code: "not_found" });
  });

  it("rejects oversized RPC bodies with 413", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.context", {
        method: "POST",
        body: "x".repeat(2 * 1024 * 1024 + 1),
      }),
    );
    expect(response.status).toBe(413);
  });

  it("refuses browser origins on the MCP route", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: { origin: "https://example.com" },
        body: "{}",
      }),
    );
    expect(response.status).toBe(403);
  });

  it("dispatches MCP initialize for the auto-injected stdio bridge", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();
    const response = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge?.token ?? ""}`,
          "content-type": "application/json",
          "x-sap-ade-worktree-root": projectRoot,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: { protocolVersion: "2025-06-18" },
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { serverInfo: { name: "sap-ade", version: "0.5.0" } },
    });
  });

  it("returns 202 for MCP notifications", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge?.token ?? ""}`,
          "x-sap-ade-worktree-root": projectRoot,
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
    );
    expect(response.status).toBe(202);
  });
});
