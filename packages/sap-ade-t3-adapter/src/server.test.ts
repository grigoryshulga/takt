// @effect-diagnostics nodeBuiltinImport:off globalErrorInEffectFailure:off globalFetchInEffect:off abortControllerInEffect:off -- Tests use real files, sockets, fetch, and AbortController to verify the HTTP/WS seam.
import type { SapAdeCoreInstance, SapAdeCoreOptions } from "@sap-ade/core";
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
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { makeTestTempDir } from "./testing/tempDir.ts";

import { SapAdeHostServices } from "./hostServices.ts";
import type { SapAdeHostServicesShape, SapAdeThreadRecord } from "./hostServices.ts";
import { getActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import {
  makeSapAdeHttpLayer,
  SAP_ADE_MCP_INSTRUCTIONS,
  type SapAdeHttpLayerOptions,
} from "./server.ts";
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
  readonly providerToken?: string;
  readonly thread?: SapAdeThreadRecord;
  readonly secretStoreAvailable?: boolean;
}

const makeHost = (options: HostOptions): SapAdeHostServicesShape => ({
  mode: "web",
  stateDir: options.projectRoot,
  secretsDir: options.projectRoot,
  authenticateHttp: () => Effect.succeed(options.authenticated ? client(options.canOperate) : null),
  authenticateWsUpgrade: () =>
    Effect.succeed(options.authenticated ? client(options.canOperate) : null),
  resolveMcpSessionToken: (token) =>
    Effect.succeed(
      options.providerToken === undefined || token !== options.providerToken
        ? null
        : {
            threadId: (options.thread?.id ?? "thread-1") as ThreadId,
            providerSessionId: "provider-session-1",
          },
    ),
  serverSecretStore: {
    get: () => Effect.succeed(null),
    set: () => Effect.succeed(true),
    remove: () => Effect.succeed(true),
    isAvailable: () => Effect.succeed(options.secretStoreAvailable ?? true),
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
  findThread: () => Effect.succeed(options.thread ?? null),
  createGitWorktree: () => Effect.fail(new Error("not available in this test")),
  subscribeWorkspaceEvents: () => Effect.void,
});

interface FakeCoreBehavior {
  readonly onPorts?: (options: SapAdeCoreOptions) => void;
  readonly onReady?: (options: SapAdeCoreOptions) => Promise<void>;
  readonly listTools?: (scope: unknown) => Promise<ReadonlyArray<unknown>>;
  readonly call?: (
    scope: unknown,
    tool: string,
    input: Record<string, unknown>,
    signal: AbortSignal,
  ) => Promise<unknown>;
  readonly timeoutMs?: number;
}

const makeFakeCore =
  (behavior: FakeCoreBehavior = {}): SapAdeCoreFactory =>
  (options) => {
    behavior.onPorts?.(options);
    options.ports.ui.handleRpc("sap.context", async (input) => ({
      data: { context: true, input },
    }));
    options.ports.ui.handleRpc("sap.attach", async () => ({ data: { attached: true } }));
    const instance: SapAdeCoreInstance = {
      ready: Promise.resolve(undefined).then(async () => {
        await behavior.onReady?.(options);
      }),
      rpcMethods: ["sap.context", "sap.attach"],
      agentMcp: {
        open: async (worktreeRoot) => ({ path: worktreeRoot, workspaceId: "wt", profile: null }),
        call: behavior.call ?? (async () => ({ ok: true })),
        timeoutMs: async () => behavior.timeoutMs ?? 50,
        ...(behavior.listTools === undefined ? {} : { listTools: behavior.listTools }),
      },
      dispose: async () => undefined,
    };
    return instance;
  };

const flagsLayer = (enabled: boolean) => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    tanstackSource: false,
    githubAppClientId: Option.none(),
    sapAde: enabled,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

const makeHandler = (input: {
  readonly enabled: boolean;
  readonly host: SapAdeHostServicesShape;
  readonly core?: SapAdeCoreFactory;
  readonly options?: SapAdeHttpLayerOptions;
}) => {
  const built = HttpRouter.toWebHandler(
    makeSapAdeHttpLayer(input.core ?? makeFakeCore(), input.options).pipe(
      Layer.provide(flagsLayer(input.enabled)),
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

const mcpRequest = (
  token: string,
  worktreeRoot: string,
  body: unknown,
  extraHeaders: Record<string, string> = {},
  query = "",
): Request =>
  new Request(`http://localhost/mcp/sap-ade${query}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      "x-sap-ade-worktree-root": worktreeRoot,
      ...extraHeaders,
    },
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
    expect(body).toMatchObject({
      ok: true,
      enabled: true,
      version: "0.5.0",
      canOperate: true,
      secretProtection: { protected: true, backend: "safeStorage" },
    });
    expect(body.goSidecar).toMatchObject({ executable: expect.any(String) });
  });

  it("reports secretProtection as unprotected when T3Code secret storage is unavailable", async () => {
    const host = makeHost({
      authenticated: true,
      canOperate: true,
      projectRoot: makeRoot(),
      secretStoreAvailable: false,
    });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      secretProtection: { protected: false, backend: "none" },
    });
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

  it("preserves reviewState for an uncertain diff outcome", async () => {
    const core = makeFakeCore({
      onPorts: (options) => {
        options.ports.ui.handleRpc("sap.diff.refresh", async () => ({
          data: { state: "unknown", message: "SAP did not confirm the outcome." },
        }));
      },
    });
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host, core });
    await built.ready();
    const response = await built.handler(rpcRequest("sap.diff.refresh", {}));
    expect(await response.json()).toEqual({
      ok: false,
      code: "rpc_error",
      error: "SAP did not confirm the outcome.",
      reviewState: "unknown",
    });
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

  it("rejects a non-object RPC body with 400", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(rpcRequest("sap.context", []));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, code: "rpc_error" });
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
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18" },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        serverInfo: { name: "sap-ade", version: "0.5.0" },
        instructions: SAP_ADE_MCP_INSTRUCTIONS,
      },
    });
  });

  it("returns 202 for MCP notifications", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    );
    expect(response.status).toBe(202);
  });

  it("returns 403 for an authenticated but unregistered worktree", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", NodePath.join(projectRoot, "unknown"), {
        jsonrpc: "2.0",
        id: 2,
        method: "ping",
      }),
    );
    expect(response.status).toBe(403);
  });

  it("lists the standard 25-tool catalog when the core exports none", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/list",
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: { tools?: ReadonlyArray<{ name: string; inputSchema?: unknown }> };
    };
    expect(body.result?.tools).toHaveLength(25);
    expect(body.result?.tools?.map((tool) => tool.name)).toContain("sap_task_context");
    expect(body.result?.tools?.every((tool) => tool.inputSchema !== undefined)).toBe(true);
  });

  it("uses the core's own tool list when it provides one", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const core = makeFakeCore({
      listTools: async () => [
        { name: "core_tool", description: "From the core", inputSchema: { type: "object" } },
      ],
    });
    const built = makeHandler({ enabled: true, host, core });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/list",
      }),
    );
    const body = (await response.json()) as { result?: { tools?: ReadonlyArray<unknown> } };
    expect(body.result?.tools).toEqual([
      { name: "core_tool", description: "From the core", inputSchema: { type: "object" } },
    ]);
  });

  it("wraps tool results in the MCP content envelope", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const core = makeFakeCore({ call: async () => ({ path: "/repo", profile: "DEV" }) });
    const built = makeHandler({ enabled: true, host, core });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "sap_task_context", arguments: {} },
      }),
    );
    const body = (await response.json()) as {
      result?: {
        content?: ReadonlyArray<{ type: string; text: string }>;
        structuredContent?: unknown;
      };
    };
    expect(body.result?.content?.[0]).toEqual({
      type: "text",
      text: JSON.stringify({ path: "/repo", profile: "DEV" }),
    });
    expect(body.result?.structuredContent).toEqual({ path: "/repo", profile: "DEV" });
  });

  it("enforces the core tool timeout and returns an MCP error envelope", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const core = makeFakeCore({
      timeoutMs: 5,
      call: (_scope, _tool, _input, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("tool timed out")), {
            once: true,
          });
        }),
    });
    const built = makeHandler({ enabled: true, host, core });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "sap_search", arguments: { query: "ZCL" } },
      }),
    );
    const body = (await response.json()) as {
      result?: { isError?: boolean; content?: ReadonlyArray<{ text: string }> };
    };
    expect(body.result?.isError).toBe(true);
    expect(body.result?.content?.[0]?.text).toContain("timed out");
  });

  it("spills heavy MCP tool responses to .sap-ade/context and returns a compact preview", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const rows = Array.from({ length: 160 }, (_, i) => ({
      MATNR: `MAT-${String(i).padStart(5, "0")}`,
      MAKTX: `Material payload ${i} ${"x".repeat(40)}`,
    }));
    const core = makeFakeCore({
      call: async () => ({ table: "MARA", rows, truncated: false }),
    });
    const built = makeHandler({
      enabled: true,
      host,
      core,
      options: { mcpSpillThresholdBytes: 2048 },
    });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    const response = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "sap_table_data", arguments: { table: "MARA", maxRows: 160 } },
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      result?: {
        content?: ReadonlyArray<{ type: string; text: string }>;
        structuredContent?: Record<string, unknown>;
      };
    };
    const preview = JSON.parse(body.result?.content?.[0]?.text ?? "{}") as {
      spilled?: boolean;
      filePath?: string;
      sapUri?: string;
      sizeBytes?: number;
      metadata?: { table?: string; rowCount?: number };
      preview?: string;
    };
    expect(preview.spilled).toBe(true);
    expect(preview.filePath).toMatch(/^\.sap-ade\/context\/sap_table_data-\d+-[a-f0-9]{8}\.json$/);
    expect(preview.sapUri).toBe("sap://table/MARA?mode=data&maxRows=160");
    expect(preview.sizeBytes).toBeGreaterThan(2048);
    expect(preview.metadata).toMatchObject({ table: "MARA", rowCount: 160 });
    expect(preview.preview).toContain("... [truncated]");

    const saved = JSON.parse(
      NodeFS.readFileSync(NodePath.join(projectRoot, preview.filePath ?? ""), "utf8"),
    ) as { table: string; rows: unknown[] };
    expect(saved.table).toBe("MARA");
    expect(saved.rows).toHaveLength(160);
  });

  it("filters MCP tools/list and enforces tools/call for session and adapter role profiles", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    let called = 0;
    const core = makeFakeCore({
      call: async () => {
        called += 1;
        return { ok: true };
      },
    });
    const built = makeHandler({
      enabled: true,
      host,
      core,
      options: { mcpRoleProfile: "abap-author" },
    });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge?.roleProfile).toBe("abap-author");

    // Adapter-level profile filters tools/list.
    const authorListRes = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 30,
        method: "tools/list",
      }),
    );
    const authorList = (await authorListRes.json()) as {
      result?: { tools?: ReadonlyArray<{ name: string }> };
    };
    const authorNames = authorList.result?.tools?.map((entry) => entry.name) ?? [];
    expect(authorNames).toContain("sap_checkout");
    expect(authorNames).not.toContain("sap_bind_transport");

    // Session-level header overrides adapter default to read-only.
    const readOnlyListRes = await built.handler(
      mcpRequest(
        bridge?.token ?? "",
        projectRoot,
        { jsonrpc: "2.0", id: 31, method: "tools/list" },
        { "x-sap-ade-mcp-profile": "read-only" },
      ),
    );
    const readOnlyList = (await readOnlyListRes.json()) as {
      result?: { tools?: ReadonlyArray<{ name: string }> };
    };
    expect(readOnlyList.result?.tools).toHaveLength(17);

    // Calling a mutating tool under read-only fails closed without hitting core.
    const deniedRes = await built.handler(
      mcpRequest(
        bridge?.token ?? "",
        projectRoot,
        {
          jsonrpc: "2.0",
          id: 32,
          method: "tools/call",
          params: { name: "sap_checkout", arguments: { type: "CLASS", name: "ZCL_DEMO" } },
        },
        { "x-sap-ade-mcp-profile": "read-only" },
      ),
    );
    const denied = (await deniedRes.json()) as { error?: { code?: number; message?: string } };
    expect(denied.error?.code).toBe(-32602);
    expect(denied.error?.message).toContain("read-only");
    expect(called).toBe(0);

    // Query parameter profile also works (cts-ops).
    const ctsListRes = await built.handler(
      mcpRequest(
        bridge?.token ?? "",
        projectRoot,
        { jsonrpc: "2.0", id: 33, method: "tools/list" },
        {},
        "?profile=cts-ops",
      ),
    );
    const ctsList = (await ctsListRes.json()) as {
      result?: { tools?: ReadonlyArray<{ name: string }> };
    };
    const ctsNames = ctsList.result?.tools?.map((entry) => entry.name) ?? [];
    expect(ctsNames).toContain("sap_bind_transport");
    expect(ctsNames).not.toContain("sap_checkout");

    // Unknown session profile fails closed with HTTP 400.
    const badProfileRes = await built.handler(
      mcpRequest(
        bridge?.token ?? "",
        projectRoot,
        { jsonrpc: "2.0", id: 34, method: "tools/list" },
        { "x-sap-ade-mcp-profile": "invalid-role" },
      ),
    );
    expect(badProfileRes.status).toBe(400);
  });

  it("serves a diff snapshot read back from the opened view registry", async () => {
    const projectRoot = makeRoot();
    const snapshotPath = NodePath.join(projectRoot, "zcl_test.sap-review.diff");
    const header = JSON.stringify({
      version: 1,
      workspaceId: "wt-1",
      token: "token-1",
      reviewDigest: "a".repeat(64),
      target: { type: "CLAS", name: "ZCL_TEST" },
      files: [],
      warnings: [],
    });
    NodeFS.writeFileSync(snapshotPath, `${header}\n\n@@ -1 +1 @@\n-old\n+new`);
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const core = makeFakeCore({
      onReady: async (options) => {
        await options.ports.editor.openSapView({
          workspaceId: "wt-1",
          viewKind: "diff",
          token: "token-1",
          snapshotPath,
        });
      },
    });
    const built = makeHandler({ enabled: true, host, core });
    await built.ready();
    const response = await built.handler(
      rpcRequest("sap.diff.readSnapshot", {
        params: { workspaceId: "wt-1", token: "token-1" },
      }),
    );
    const body = (await response.json()) as {
      ok?: boolean;
      data?: { rawText?: string; contentDigest?: string; document?: { patch?: string } };
    };
    expect(body.ok).toBe(true);
    expect(body.data?.rawText).toContain("ZCL_TEST");
    expect(body.data?.contentDigest).toMatch(/^[a-f0-9]{64}$/);
    expect(body.data?.document?.patch).toContain("+new");
  });

  it("returns 403 when a provider session's thread is archived", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({
      authenticated: true,
      canOperate: true,
      projectRoot,
      providerToken: "provider-token",
      thread: {
        id: "thread-1" as ThreadId,
        projectId: "project-1" as ProjectId,
        title: "Archived",
        branch: "main",
        worktreePath: projectRoot,
        archivedAt: "2026-01-01T00:00:00.000Z",
        deletedAt: null,
      },
    });
    const built = makeHandler({ enabled: true, host });
    await built.ready();
    const response = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: "Bearer provider-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping" }),
      }),
    );
    expect(response.status).toBe(403);
  });
});

it.live("keeps a real WebSocket alive with fresh pings and tears it down on close", () =>
  Effect.gen(function* () {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer(makeFakeCore(), { wsPingIntervalMs: 20 }).pipe(
              Layer.provide(flagsLayer(true)),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true, disableListenLog: true },
          ),
        );
        const server = yield* HttpServer.HttpServer;
        const address = server.address as NetAddress.InetAddress;
        const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
        const url = `ws://${socketHost}:${address.port}/ws/sap-ade`;

        const frames: Array<Record<string, unknown>> = [];
        const waiters: Array<(frame: Record<string, unknown>) => void> = [];
        const socket = new WebSocket(url);
        socket.addEventListener("message", (event) => {
          const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
          const waiter = waiters.shift();
          if (waiter === undefined) frames.push(frame);
          else waiter(frame);
        });
        const next = () => {
          const frame = frames.shift();
          if (frame !== undefined) return Promise.resolve(frame);
          return new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
        };
        const opened = Promise.withResolvers<void>();
        socket.addEventListener("open", () => opened.resolve());
        socket.addEventListener("error", () => opened.reject(new Error("WebSocket failed.")));

        yield* Effect.promise(() => opened.promise).pipe(Effect.timeout("5 seconds"));
        const ready = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
        expect(ready).toMatchObject({ type: "ready", canOperate: true });

        const first = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
        const second = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
        expect(first.type).toBe("ping");
        expect(second.type).toBe("ping");
        expect(first.timestamp).not.toBe(second.timestamp);

        const closed = Promise.withResolvers<void>();
        socket.addEventListener("close", () => closed.resolve());
        socket.close();
        yield* Effect.promise(() => closed.promise).pipe(Effect.timeout("5 seconds"));
      }),
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.live(
  "forwards sap.operations.progress over WebSocket with workspace scoping and secret redaction",
  () =>
    Effect.gen(function* () {
      const projectRoot = makeRoot();
      const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
      let postEvent:
        | ((topic: "sap.operations.progress", payload: Record<string, unknown>) => void)
        | undefined;
      const core = makeFakeCore({
        onPorts: (options) => {
          postEvent = (topic, payload) => options.ports.ui.postEvent(topic, payload);
        },
      });
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Layer.build(
            HttpRouter.serve(
              makeSapAdeHttpLayer(core, { wsPingIntervalMs: 60_000 }).pipe(
                Layer.provide(flagsLayer(true)),
                Layer.provide(Layer.succeed(SapAdeHostServices, host)),
              ),
              { disableLogger: true, disableListenLog: true },
            ),
          );
          const server = yield* HttpServer.HttpServer;
          const address = server.address as NetAddress.InetAddress;
          const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";

          const openSocket = (path: string) => {
            const frames: Array<Record<string, unknown>> = [];
            const waiters: Array<(frame: Record<string, unknown>) => void> = [];
            const socket = new WebSocket(`ws://${socketHost}:${address.port}${path}`);
            socket.addEventListener("message", (event) => {
              const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
              const waiter = waiters.shift();
              if (waiter === undefined) frames.push(frame);
              else waiter(frame);
            });
            const next = () => {
              const frame = frames.shift();
              if (frame !== undefined) return Promise.resolve(frame);
              return new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
            };
            const opened = Promise.withResolvers<void>();
            socket.addEventListener("open", () => opened.resolve());
            socket.addEventListener("error", () => opened.reject(new Error("WebSocket failed.")));
            return { socket, next, opened: opened.promise };
          };

          const allClient = openSocket("/ws/sap-ade");
          const scopedClient = openSocket("/api/sap-ade/ws?workspaceId=wt:alpha");

          yield* Effect.promise(() => Promise.all([allClient.opened, scopedClient.opened])).pipe(
            Effect.timeout("5 seconds"),
          );
          expect(
            (yield* Effect.promise(allClient.next).pipe(Effect.timeout("5 seconds"))).type,
          ).toBe("ready");
          expect(
            (yield* Effect.promise(scopedClient.next).pipe(Effect.timeout("5 seconds"))).type,
          ).toBe("ready");

          postEvent?.("sap.operations.progress", {
            workspaceId: "wt:other",
            planId: "plan-other",
            kind: "operation",
            phase: "starting",
            state: "submitting",
            stepIndex: 0,
            totalSteps: 1,
            pct: 10,
          });
          postEvent?.("sap.operations.progress", {
            workspaceId: "wt:alpha",
            planId: "plan-alpha",
            kind: "batch",
            phase: "settled",
            state: "error",
            stepIndex: 0,
            totalSteps: 2,
            objectName: "ZCL_ALPHA",
            objectType: "CLAS",
            stepStates: ["failed_preflight", "unattempted"],
            pct: 50,
            errorMessage: "Failed with Bearer leaked.token password=verysecret",
          });

          const allFirst = yield* Effect.promise(allClient.next).pipe(Effect.timeout("5 seconds"));
          const allSecond = yield* Effect.promise(allClient.next).pipe(Effect.timeout("5 seconds"));
          const scopedFirst = yield* Effect.promise(scopedClient.next).pipe(
            Effect.timeout("5 seconds"),
          );

          expect(allFirst).toMatchObject({
            type: "event",
            topic: "sap.operations.progress",
            payload: { workspaceId: "wt:other", planId: "plan-other", pct: 10 },
          });
          expect(allSecond).toMatchObject({
            type: "event",
            topic: "sap.operations.progress",
            payload: { workspaceId: "wt:alpha", planId: "plan-alpha", pct: 50 },
          });
          expect(scopedFirst).toMatchObject({
            type: "event",
            topic: "sap.operations.progress",
            payload: {
              workspaceId: "wt:alpha",
              planId: "plan-alpha",
              kind: "batch",
              phase: "settled",
              state: "error",
              objectName: "ZCL_ALPHA",
              objectType: "CLAS",
              stepStates: ["failed_preflight", "unattempted"],
              pct: 50,
            },
          });
          const serialized = JSON.stringify(scopedFirst);
          expect(serialized).not.toContain("leaked.token");
          expect(serialized).not.toContain("verysecret");

          allClient.socket.close();
          scopedClient.socket.close();
        }),
      );
    }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

describe("SAP ADE v0.5.0 RPC envelopes", () => {
  it("preserves failedStepIndex and task on sap.diff.approve and { ok: true } on sap.agent.dismiss", async () => {
    const core = makeFakeCore({
      onPorts: (options) => {
        options.ports.ui.handleRpc("sap.diff.approve", async () => ({
          data: {
            state: "partial_stopped",
            message: "Step 2 failed preflight.",
            failedStepIndex: 1,
            task: "DEVK900123",
          },
        }));
        options.ports.ui.handleRpc("sap.agent.dismiss", async () => ({
          data: { ok: true },
        }));
      },
    });
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: true, host, core });
    await built.ready();

    const approveRes = await built.handler(rpcRequest("sap.diff.approve", { params: {} }));
    expect(approveRes.status).toBe(200);
    expect(await approveRes.json()).toEqual({
      ok: true,
      data: {
        state: "partial_stopped",
        message: "Step 2 failed preflight.",
        failedStepIndex: 1,
        task: "DEVK900123",
      },
    });

    const dismissRes = await built.handler(rpcRequest("sap.agent.dismiss", { params: {} }));
    expect(dismissRes.status).toBe(200);
    expect(await dismissRes.json()).toEqual({
      ok: true,
      data: { ok: true },
    });
  });

  it.effect(
    "defers sap.view.opened until sap.operations.diff registers provenance so unmount-abort cannot cause a false stale error",
    () =>
      Effect.gen(function* () {
        const projectRoot = makeRoot();
        const snapshotPath = NodePath.join(projectRoot, "zcl_issue2.sap-review.diff");
        const reviewDigest = "b".repeat(64);
        const token = "tok-issue-2";
        const header = JSON.stringify({
          version: 1,
          workspaceId: "wt:issue2",
          token,
          reviewDigest,
          target: { type: "CLAS", name: "ZCL_ISSUE2" },
          files: [],
          warnings: [],
        });
        NodeFS.writeFileSync(snapshotPath, `${header}\n\n@@ -1 +1 @@\n-old\n+new`);

        const registeredReviews = new Map<string, { readonly reviewDigest: string }>();
        let failAfterOpen = false;
        let postEvent:
          | ((topic: "sap.operations.changed", payload: Record<string, unknown>) => void)
          | undefined;
        let afterOpenEditor = Promise.withResolvers<void>();
        let postOpenGate = Promise.withResolvers<void>();
        const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
        const core = makeFakeCore({
          onPorts: (options) => {
            postEvent = (topic, payload) => options.ports.ui.postEvent(topic, payload);
            options.ports.ui.handleRpc("sap.operations.diff", async (_input, context) => {
              await options.ports.editor.openSapView({
                workspaceId: "wt:issue2",
                viewKind: "diff",
                token,
                snapshotPath,
              });
              afterOpenEditor.resolve();
              // Mirrors review-provenance.mjs: async requireBoundFocus runs after openEditor and before reviews.set.
              await Promise.race([
                postOpenGate.promise,
                new Promise<void>((resolve) => {
                  context?.signal?.addEventListener("abort", () => resolve(), { once: true });
                }),
              ]);
              context?.signal?.throwIfAborted();
              if (failAfterOpen) {
                return { error: "Привязка SAP изменилась. Откройте новый предпросмотр." };
              }
              registeredReviews.set(token, { reviewDigest });
              return { data: { path: snapshotPath, token, reviewDigest, canApprove: true } };
            });
            options.ports.ui.handleRpc("sap.diff.rendered", async (input) => {
              const params = (input ?? {}) as { token?: string; reviewDigest?: string };
              const review = params.token ? registeredReviews.get(params.token) : undefined;
              if (!review || review.reviewDigest !== params.reviewDigest) {
                return {
                  data: {
                    state: "stale",
                    message: "Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP.",
                  },
                };
              }
              return { data: { state: "confirmed" } };
            });
          },
        });

        yield* Effect.scoped(
          Effect.gen(function* () {
            yield* Layer.build(
              HttpRouter.serve(
                makeSapAdeHttpLayer(core, { wsPingIntervalMs: 60_000 }).pipe(
                  Layer.provide(flagsLayer(true)),
                  Layer.provide(Layer.succeed(SapAdeHostServices, host)),
                ),
                { disableLogger: true, disableListenLog: true },
              ),
            );
            const server = yield* HttpServer.HttpServer;
            const address = server.address as NetAddress.InetAddress;
            const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
            const baseUrl = `http://${socketHost}:${address.port}`;

            const frames: Array<Record<string, unknown>> = [];
            const waiters: Array<(frame: Record<string, unknown>) => void> = [];
            const socket = new WebSocket(`ws://${socketHost}:${address.port}/api/sap-ade/ws`);
            socket.addEventListener("message", (event) => {
              const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
              const waiter = waiters.shift();
              if (waiter === undefined) frames.push(frame);
              else waiter(frame);
            });
            const next = () => {
              const frame = frames.shift();
              if (frame !== undefined) return Promise.resolve(frame);
              return new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
            };
            const opened = Promise.withResolvers<void>();
            socket.addEventListener("open", () => opened.resolve());
            socket.addEventListener("error", () => opened.reject(new Error("WebSocket failed.")));

            yield* Effect.promise(() => opened.promise).pipe(Effect.timeout("5 seconds"));
            expect((yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"))).type).toBe(
              "ready",
            );

            // Simulate WorktreeApprovalsTab: openSapView has run, but post-open requireBoundFocus has not yet registered provenance.
            const approvalsController = new AbortController();
            const diffPromise = fetch(`${baseUrl}/api/sap-ade/rpc/sap.operations.diff`, {
              method: "POST",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({
                params: { workspaceId: "wt:issue2", id: "plan-1" },
                caller: { surface: "panel", contributionId: "sap", workspaceId: "wt:issue2" },
              }),
              signal: approvalsController.signal,
            }).catch(() => null);

            yield* Effect.promise(() => afterOpenEditor.promise).pipe(Effect.timeout("5 seconds"));
            // Verify sap.view.opened is NOT flushed mid-RPC before provenance registration.
            postEvent?.("sap.operations.changed", { workspaceId: "wt:issue2" });
            expect(yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"))).toMatchObject({
              type: "event",
              topic: "sap.operations.changed",
            });

            postOpenGate.resolve();
            const viewEvent = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
            expect(viewEvent).toMatchObject({
              type: "event",
              topic: "sap.view.opened",
              payload: { workspaceId: "wt:issue2", viewKind: "diff", token },
            });
            approvalsController.abort();

            const renderedRes = yield* Effect.promise(() =>
              fetch(`${baseUrl}/api/sap-ade/rpc/sap.diff.rendered`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  params: { workspaceId: "wt:issue2", token, reviewDigest },
                  caller: {
                    surface: "editor",
                    contributionId: "sap-diff",
                    workspaceId: "wt:issue2",
                  },
                }),
              }),
            );
            const renderedBody = (yield* Effect.promise(() => renderedRes.json())) as {
              ok?: boolean;
              reviewState?: string;
              data?: { state?: string };
            };
            expect(renderedBody).toEqual({ ok: true, data: { state: "confirmed" } });
            yield* Effect.promise(() => diffPromise);

            // Also verify failed post-open checks discard the buffered sap.view.opened event.
            failAfterOpen = true;
            afterOpenEditor = Promise.withResolvers<void>();
            postOpenGate = Promise.withResolvers<void>();
            postOpenGate.resolve();
            const failedRes = yield* Effect.promise(() =>
              fetch(`${baseUrl}/api/sap-ade/rpc/sap.operations.diff`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({
                  params: { workspaceId: "wt:issue2", id: "plan-1" },
                  caller: { surface: "panel", contributionId: "sap", workspaceId: "wt:issue2" },
                }),
              }),
            );
            expect(
              (yield* Effect.promise(() => failedRes.json())) as { ok?: boolean },
            ).toMatchObject({ ok: false });
            postEvent?.("sap.operations.changed", { workspaceId: "wt:issue2" });
            const nextAfterFailure = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
            expect(nextAfterFailure).toMatchObject({
              type: "event",
              topic: "sap.operations.changed",
            });

            socket.close();
          }),
        );
      }).pipe(Effect.provide(NodeHttpServer.layerTest)),
  );
});
