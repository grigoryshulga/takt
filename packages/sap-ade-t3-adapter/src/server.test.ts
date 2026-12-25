// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Adapter tests drive HTTP/WS/MCP routes against a mock Go host daemon.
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
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "@effect/vitest";

import {
  SapAdeHostServices,
  type SapAdeHostServicesShape,
  type SapAdeThreadRecord,
} from "./hostServices.ts";
import { getActiveSapAdeMcpBridge, registerActiveSapAdeMcpBridge } from "./mcpSeam.ts";
import { getActiveSapPrBridge, type SapPrBridgeEvent } from "./prBridge.ts";
import {
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS,
} from "./mcpToolCatalog.ts";
import { canonicalWorkspacePath } from "./ports/workspaceT3.ts";
import {
  SAP_ADE_VERSION,
  makeSapAdeHttpLayer,
  type SapAdeGoHostLaunchOverride,
  type SapAdeHttpLayerOptions,
} from "./server.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const MOCK_HTTP_DAEMON_SOURCE = `
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const tools = JSON.parse(process.env.MOCK_SAP_TOOLS || "[]");
const listTools = JSON.parse(process.env.MOCK_SAP_LIST_TOOLS || "[]");
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "1.0",
        coreVersion: "0.8.0-mock",
        rpcManifest: [
          { method: "sap.context", access: "read-only", stateful: false },
          { method: "sap.create", access: "operate", stateful: false },
          { method: "sap.diff.refresh", access: "operate", stateful: true },
          { method: "sap.diff.approve", access: "operate", stateful: true },
          { method: "sap.agent.dismiss", access: "operate", stateful: true },
          { method: "sap.agent.prepareReview", access: "operate", stateful: false },
          { method: "sap.agent.reconcileReview", access: "operate", stateful: false },
          { method: "sap.agent.submitReview", access: "operate", stateful: true },
          { method: "sap.settings", access: "read-only", stateful: false },
          { method: "sap.settingsSetPrWritingStyle", access: "operate", stateful: false },
          { method: "sap.pr.merge", access: "operate", stateful: false },
          { method: "sap.test.emitProgress", access: "operate", stateful: false },
          { method: "sap.test.emitPrEvents", access: "operate", stateful: false },
        ],
        mcpTools: tools,
      },
    });
    return;
  }
  if (msg.method === "settings.getAll") {
    send({ jsonrpc: "2.0", id: msg.id, result: { agentMcp: true, mcpRoleProfile: "full" } });
    return;
  }
  if (msg.method === "shutdown") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    process.exit(0);
    return;
  }
  if (msg.method === "rpc.call") {
    const method = msg.params?.method;
    const rpcParams = msg.params?.params ?? {};
    if (method === "sap.context") {
      if (rpcParams.threadId === "draft-first-thread-1") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            ok: true,
            data: {
              bound: false,
              receivedWorkspaceId: rpcParams.workspaceId ?? null,
              receivedWorkspaceRoot: rpcParams.workspaceRoot ?? null,
            },
          },
        });
        return;
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { bound: false } } });
      return;
    }
    if (method === "sap.create") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { created: true } } });
      return;
    }
    if (method === "sap.diff.refresh") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { ok: true, data: { state: "unknown", message: "Uncertain SAP state." } },
      });
      return;
    }
    if (method === "sap.diff.approve") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            state: "partial_stopped",
            message: "Step 2 failed preflight.",
            failedStepIndex: 1,
            task: "DEVK900123",
          },
        },
      });
      return;
    }
    if (method === "sap.agent.dismiss") {
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { ok: true } } });
      return;
    }
    if (method === "sap.agent.prepareReview") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: false,
          code: "SAP_OPERATION_UNRESOLVED",
          error: "Есть незавершённая заявка #42: сначала выполните сверку.",
          data: {
            blocker: {
              kind: "operation_plan",
              id: "plan-blocker-42",
              workspaceId: "ws-other",
              title: "Обновление класса",
              displayRef: "#42",
              state: "unknown",
              diagnostic: "Запрос не подтверждён в CTS.",
              uncertainStepIndex: 1,
            },
          },
        },
      });
      return;
    }
    if (method === "sap.agent.submitReview") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            state: "unknown",
            diagnostic: "Таймаут активации в DEV: требуется сверка.",
          },
        },
      });
      return;
    }
    if (method === "sap.agent.reconcileReview") {
      if (rpcParams.id === "rev-unknown") {
        send({
          jsonrpc: "2.0",
          id: msg.id,
          result: {
            ok: true,
            data: {
              state: "unknown",
              diagnostic: "Состояние метода в SAP не подтверждено.",
            },
          },
        });
        return;
      }
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            state: "pending",
            notSubmitted: true,
            canPrepare: true,
            requestId: rpcParams.id,
            diagnostic: "Изменение не отправлялось в SAP, можно выполнить проверку.",
          },
        },
      });
      return;
    }
    if (method === "sap.settings") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            revision: 3,
            prWritingStyle: { mode: "inherit", customInstructions: "" },
            profiles: [],
          },
        },
      });
      return;
    }
    if (method === "sap.settingsSetPrWritingStyle") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          ok: true,
          data: {
            revision: 4,
            prWritingStyle: {
              mode: rpcParams.mode,
              customInstructions: rpcParams.customInstructions ?? "",
            },
          },
        },
      });
      return;
    }
    if (method === "sap.pr.merge") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { ok: true, data: { jobId: "job-merge-1" } },
      });
      return;
    }
    if (method === "sap.test.emitPrEvents") {
      for (const ev of rpcParams.events ?? []) {
        send({
          jsonrpc: "2.0",
          method: "ui.event",
          params: { topic: ev.topic, payload: ev.payload ?? {} },
        });
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { emitted: true } } });
      return;
    }
    if (method === "sap.test.emitProgress") {
      for (const ev of rpcParams.events ?? []) {
        send({
          jsonrpc: "2.0",
          method: "ui.event",
          params: { topic: "sap.operations.progress", payload: ev },
        });
      }
      send({ jsonrpc: "2.0", id: msg.id, result: { ok: true, data: { emitted: true } } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: false, code: "not_found", error: "Unknown" } });
    return;
  }
  if (msg.method === "mcp.request") {
    const inner = msg.params?.message ?? {};
    const isNotification = inner.id === undefined;
    if (isNotification) {
      send({ jsonrpc: "2.0", id: msg.id, result: { response: null } });
      return;
    }
    if (inner.method === "initialize") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          response: {
            jsonrpc: "2.0",
            id: inner.id,
            result: {
              protocolVersion: inner.params?.protocolVersion ?? "2025-06-18",
              capabilities: { tools: {} },
              serverInfo: { name: "sap-ade", version: "0.8.0" },
            },
          },
        },
      });
      return;
    }
    if (inner.method === "tools/list") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { response: { jsonrpc: "2.0", id: inner.id, result: { tools: listTools } } },
      });
      return;
    }
    if (inner.method === "tools/call") {
      const name = inner.params?.name;
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: {
          response: {
            jsonrpc: "2.0",
            id: inner.id,
            result: {
              content: [{ type: "text", text: JSON.stringify({ tool: name, ok: true }) }],
              structuredContent: { tool: name, ok: true },
            },
          },
        },
      });
      return;
    }
    if (inner.method === "ping") {
      send({
        jsonrpc: "2.0",
        id: msg.id,
        result: { response: { jsonrpc: "2.0", id: inner.id, result: {} } },
      });
      return;
    }
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        response: { jsonrpc: "2.0", id: inner.id, error: { code: -32601, message: "Unsupported" } },
      },
    });
  }
});
`;

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-server-");
  tempDirs.push(directory);
  return directory;
};

const writeMockDaemon = (
  directory: string,
  tools: ReadonlyArray<unknown> = SAP_ADE_AGENT_TOOLS,
  listTools: ReadonlyArray<unknown> = tools,
): SapAdeGoHostLaunchOverride => {
  const scriptPath = NodePath.join(directory, "mock-http-go-host.mjs");
  const toolsJson = JSON.stringify(tools);
  const listToolsJson = JSON.stringify(listTools);
  NodeFS.writeFileSync(
    scriptPath,
    MOCK_HTTP_DAEMON_SOURCE.replace(
      'JSON.parse(process.env.MOCK_SAP_TOOLS || "[]")',
      toolsJson,
    ).replace('JSON.parse(process.env.MOCK_SAP_LIST_TOOLS || "[]")', listToolsJson),
    "utf8",
  );
  return {
    executable: process.execPath,
    args: [scriptPath],
    initializeTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
    shutdownGraceMs: 1_000,
  };
};

const makeHost = (options: {
  readonly authenticated: boolean;
  readonly canOperate: boolean;
  readonly projectRoot: string;
  readonly secretStoreAvailable?: boolean;
  readonly thread?: SapAdeThreadRecord;
}): SapAdeHostServicesShape => {
  const thread: SapAdeThreadRecord = options.thread ?? {
    id: "thread-1" as ThreadId,
    projectId: "project-1" as ProjectId,
    title: "SAP thread",
    worktreePath: options.projectRoot,
    branch: "feat/sap",
    archivedAt: null,
    deletedAt: null,
  };
  const scopes = new Set<AuthEnvironmentScope>(
    options.canOperate ? [AuthOrchestrationOperateScope] : [],
  );
  const secrets = new Map<string, Uint8Array>();
  return {
    mode: "web",
    stateDir: options.projectRoot,
    secretsDir: options.projectRoot,
    authenticateHttp: () =>
      Effect.succeed(options.authenticated ? { sessionId: "session-1", scopes } : null),
    authenticateWsUpgrade: () =>
      Effect.succeed(options.authenticated ? { sessionId: "session-1", scopes } : null),
    resolveMcpSessionToken: (token) =>
      Effect.succeed(
        token === "provider-token"
          ? { threadId: thread.id, providerSessionId: "provider-session-1" }
          : null,
      ),
    serverSecretStore: {
      get: (name) => Effect.succeed(secrets.get(name) ?? null),
      set: (name, bytes) =>
        Effect.sync(() => {
          secrets.set(name, bytes);
          return true;
        }),
      remove: (name) =>
        Effect.sync(() => {
          secrets.delete(name);
          return true;
        }),
      isAvailable: () => Effect.succeed(options.secretStoreAvailable ?? true),
    },
    listProjects: () =>
      Effect.succeed([
        {
          id: thread.projectId,
          title: "SAP Repo",
          workspaceRoot: options.projectRoot,
          deletedAt: null,
        },
      ]),
    listActiveThreads: () => Effect.succeed([thread]),
    findThread: (id) => Effect.succeed(id === thread.id ? thread : null),
    createGitWorktree: () =>
      Effect.succeed({ worktreePath: options.projectRoot, branch: "feat/sap" }),
    subscribeWorkspaceEvents: () => Effect.void,
  };
};

const flagsLayer = (sapAde: boolean) => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    homeWidgets: false,
    githubAppClientId: Option.none(),
    sapAde,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

const makeHandler = (input: {
  readonly enabled: boolean;
  readonly host: SapAdeHostServicesShape;
  readonly options?: SapAdeHttpLayerOptions;
}) => {
  const goHost = input.options?.goHost ?? writeMockDaemon(input.host.stateDir);
  const built = HttpRouter.toWebHandler(
    makeSapAdeHttpLayer({ ...input.options, goHost }).pipe(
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

afterEach(async () => {
  const hadDisposers = disposers.length > 0;
  for (const dispose of disposers.splice(0)) await dispose();
  if (hadDisposers) {
    registerActiveSapAdeMcpBridge(undefined);
  }
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE HTTP layer", () => {
  let sharedRoot = "";
  let sharedBuilt!: ReturnType<typeof makeHandler>;
  let sharedBridge: ReturnType<typeof getActiveSapAdeMcpBridge>;
  let sharedAuthenticated = true;
  let sharedCanOperate = true;
  let sharedSecretStoreAvailable = true;
  let sharedThreadArchivedAt: string | null = null;

  beforeAll(async () => {
    sharedRoot = makeTestTempDir("sap-ade-server-shared-");
    const makeSharedThread = (): SapAdeThreadRecord => ({
      id: "thread-1" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: sharedThreadArchivedAt ? "Archived SAP thread" : "SAP thread",
      worktreePath: sharedRoot,
      branch: "feat/sap",
      archivedAt: sharedThreadArchivedAt,
      deletedAt: null,
    });
    const secrets = new Map<string, Uint8Array>();
    const sharedHost: SapAdeHostServicesShape = {
      mode: "web",
      stateDir: sharedRoot,
      secretsDir: sharedRoot,
      authenticateHttp: () =>
        Effect.sync(() =>
          sharedAuthenticated
            ? {
                sessionId: "session-1",
                scopes: new Set<AuthEnvironmentScope>(
                  sharedCanOperate ? [AuthOrchestrationOperateScope] : [],
                ),
              }
            : null,
        ),
      authenticateWsUpgrade: () =>
        Effect.sync(() =>
          sharedAuthenticated
            ? {
                sessionId: "session-1",
                scopes: new Set<AuthEnvironmentScope>(
                  sharedCanOperate ? [AuthOrchestrationOperateScope] : [],
                ),
              }
            : null,
        ),
      resolveMcpSessionToken: (token) =>
        Effect.succeed(
          token === "provider-token"
            ? { threadId: "thread-1" as ThreadId, providerSessionId: "provider-session-1" }
            : null,
        ),
      serverSecretStore: {
        get: (name) => Effect.succeed(secrets.get(name) ?? null),
        set: (name, bytes) =>
          Effect.sync(() => {
            secrets.set(name, bytes);
            return true;
          }),
        remove: (name) =>
          Effect.sync(() => {
            secrets.delete(name);
            return true;
          }),
        isAvailable: () => Effect.sync(() => sharedSecretStoreAvailable),
      },
      listProjects: () =>
        Effect.succeed([
          {
            id: "project-1" as ProjectId,
            title: "SAP Repo",
            workspaceRoot: sharedRoot,
            deletedAt: null,
          },
        ]),
      listActiveThreads: () => Effect.sync(() => [makeSharedThread()]),
      findThread: (id) =>
        Effect.sync(() => (id === ("thread-1" as ThreadId) ? makeSharedThread() : null)),
      createGitWorktree: () => Effect.succeed({ worktreePath: sharedRoot, branch: "feat/sap" }),
      subscribeWorkspaceEvents: () => Effect.void,
    };
    const goHost = writeMockDaemon(sharedRoot);
    sharedBuilt = HttpRouter.toWebHandler(
      makeSapAdeHttpLayer({ goHost }).pipe(
        Layer.provide(flagsLayer(true)),
        Layer.provide(Layer.succeed(SapAdeHostServices, sharedHost)),
      ),
      { disableLogger: true },
    );
    await sharedBuilt.ready();
    sharedBridge = getActiveSapAdeMcpBridge();
  });

  beforeEach(() => {
    sharedAuthenticated = true;
    sharedCanOperate = true;
    sharedSecretStoreAvailable = true;
    sharedThreadArchivedAt = null;
    registerActiveSapAdeMcpBridge(sharedBridge);
  });

  afterAll(async () => {
    await sharedBuilt.dispose();
    registerActiveSapAdeMcpBridge(undefined);
    if (sharedRoot) {
      NodeFS.rmSync(sharedRoot, { recursive: true, force: true });
    }
  });

  it("mounts nothing while the feature flag is off", async () => {
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: makeRoot() });
    const built = makeHandler({ enabled: false, host });
    await built.ready();
    const response = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(404);
  });

  it("answers health with capability and sidecar details", async () => {
    sharedCanOperate = false;
    const response = await sharedBuilt.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      ok: true,
      enabled: true,
      version: SAP_ADE_VERSION,
      canOperate: false,
      secretProtection: { protected: true, backend: "safeStorage" },
      goSidecar: { available: true },
    });
  });

  it("reports secretProtection as unprotected when T3Code secret storage is unavailable", async () => {
    sharedSecretStoreAvailable = false;
    const response = await sharedBuilt.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      secretProtection: { protected: false, backend: "none" },
    });
  });

  it("requires authentication for health and RPC", async () => {
    sharedAuthenticated = false;
    sharedCanOperate = false;
    expect(
      (await sharedBuilt.handler(new Request("http://localhost/api/sap-ade/health"))).status,
    ).toBe(401);
    expect((await sharedBuilt.handler(rpcRequest("sap.context", {}))).status).toBe(401);
  });

  it("allows read-only RPCs without the operate scope", async () => {
    sharedCanOperate = false;
    const response = await sharedBuilt.handler(rpcRequest("sap.context", { params: {} }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { bound: false } });
  });

  it("collects anonymized sap.diagnostics.collect without a worktree under read-only scope", async () => {
    const legacyTier = ["Q", "A", "S"].join("");
    const root = sharedRoot;
    const auditDir = NodePath.join(root, "sap-ade");
    const auditPath = NodePath.join(auditDir, "audit.jsonl");
    NodeFS.mkdirSync(auditDir, { recursive: true });
    NodeFS.writeFileSync(
      auditPath,
      [
        JSON.stringify({ timestamp: "2026-12-17T09:00:00Z", kind: "read", outcome: "ok" }),
        JSON.stringify({
          timestamp: "2026-12-17T09:10:00Z",
          kind: "publish",
          outcome: "error",
          errorCode: "ERR_TIMEOUT",
          errorMessage: `Timeout https://s4d.corp.example.com sap-client=800 ${legacyTier} /home/ivanov/x`,
          system: "S4D",
          client: "800",
        }),
      ].join("\n"),
    );
    sharedCanOperate = false;
    try {
      const response = await sharedBuilt.handler(
        rpcRequest("sap.diagnostics.collect", { params: {} }),
      );
      expect(response.status).toBe(200);
      const body = (await response.json()) as {
        ok: boolean;
        data: {
          app: { appVersion: string | null };
          sidecar: unknown;
          profiles: unknown;
          recentErrors: unknown;
          markdown: string;
        };
      };
      expect(body.ok).toBe(true);
      expect(body.data.app.appVersion).toMatch(/^\d+\.\d+\.\d+/);
      expect(body.data.sidecar).toEqual({ available: true, version: "0.8.0-mock" });
      expect(body.data.profiles).toEqual({
        available: true,
        total: 0,
        byEnvironment: { DEV: 0, TEST: 0, PRD: 0 },
      });
      expect(body.data.recentErrors).toEqual([
        {
          timestamp: "2026-12-17T09:10:00Z",
          kind: "publish",
          code: "ERR_TIMEOUT",
          message: "Timeout [url] [client] TEST [path]",
        },
      ]);
      expect(JSON.stringify(body)).not.toMatch(
        new RegExp(`example\\.com|800|${legacyTier}|ivanov|S4D|mock-http-go-host`),
      );
      expect(JSON.stringify(body)).not.toContain(root);
    } finally {
      NodeFS.rmSync(auditPath, { force: true });
    }
  });

  it("degrades sap.diagnostics.collect when the sidecar exits", async () => {
    const root = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: false, projectRoot: root });
    const scriptPath = NodePath.join(root, "mock-exiting-go-host.mjs");
    NodeFS.writeFileSync(
      scriptPath,
      MOCK_HTTP_DAEMON_SOURCE.replace(
        'if (method === "sap.settings") {',
        'if (method === "sap.settings") { process.exit(1);',
      ),
      "utf8",
    );
    const built = makeHandler({
      enabled: true,
      host,
      options: {
        goHost: {
          executable: process.execPath,
          args: [scriptPath],
          initializeTimeoutMs: 5_000,
          requestTimeoutMs: 5_000,
          shutdownGraceMs: 1_000,
        },
      },
    });
    await built.ready();
    const response = await built.handler(rpcRequest("sap.diagnostics.collect", { params: {} }));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      ok: boolean;
      data: { sidecar: unknown; profiles: { available: boolean }; markdown: string };
    };
    expect(body.ok).toBe(true);
    expect(body.data.sidecar).toEqual({ available: false, version: null });
    expect(body.data.profiles.available).toBe(false);
    expect(body.data.markdown).toContain("Sidecar: недоступен");
    expect(body.data.markdown).toContain("Последние ошибки: нет");
  });

  it("forbids mutating RPCs without orchestration:operate", async () => {
    sharedCanOperate = false;
    const response = await sharedBuilt.handler(rpcRequest("sap.create", { params: {} }));
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "insufficient_scope",
      requiredScope: AuthOrchestrationOperateScope,
    });
  });

  it("runs mutating RPCs for an operate session", async () => {
    const response = await sharedBuilt.handler(rpcRequest("sap.create", { params: {} }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: { created: true } });
  });

  it("preserves reviewState for an uncertain diff outcome", async () => {
    const response = await sharedBuilt.handler(rpcRequest("sap.diff.refresh", { params: {} }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: false,
      code: "rpc_error",
      error: "Uncertain SAP state.",
      reviewState: "unknown",
    });
  });

  it("forwards structured error details from Go host data on ok:false responses", async () => {
    const response = await sharedBuilt.handler(
      rpcRequest("sap.agent.prepareReview", { params: { id: "rev-1" } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: false,
      code: "SAP_OPERATION_UNRESOLVED",
      error: "Есть незавершённая заявка #42: сначала выполните сверку.",
      details: {
        blocker: {
          kind: "operation_plan",
          id: "plan-blocker-42",
          workspaceId: "ws-other",
          title: "Обновление класса",
          displayRef: "#42",
          state: "unknown",
          diagnostic: "Запрос не подтверждён в CTS.",
          uncertainStepIndex: 1,
        },
      },
    });
  });

  it("preserves diagnostic text when a stateful RPC settles in state unknown", async () => {
    const response = await sharedBuilt.handler(
      rpcRequest("sap.agent.submitReview", { params: { id: "rev-1" } }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      ok: false,
      code: "rpc_error",
      error: "Таймаут активации в DEV: требуется сверка.",
      reviewState: "unknown",
    });
  });

  it("keeps valid ok:true reconcileReview responses with state unknown or pending as ok:true", async () => {
    const unknownResp = await sharedBuilt.handler(
      rpcRequest("sap.agent.reconcileReview", { params: { id: "rev-unknown" } }),
    );
    expect(unknownResp.status).toBe(200);
    expect(await unknownResp.json()).toEqual({
      ok: true,
      data: {
        state: "unknown",
        diagnostic: "Состояние метода в SAP не подтверждено.",
      },
    });

    const pendingResp = await sharedBuilt.handler(
      rpcRequest("sap.agent.reconcileReview", { params: { id: "rev-pending" } }),
    );
    expect(pendingResp.status).toBe(200);
    expect(await pendingResp.json()).toEqual({
      ok: true,
      data: {
        state: "pending",
        notSubmitted: true,
        canPrepare: true,
        requestId: "rev-pending",
        diagnostic: "Изменение не отправлялось в SAP, можно выполнить проверку.",
      },
    });
  });

  it("rejects unknown methods with 404", async () => {
    const response = await sharedBuilt.handler(rpcRequest("sap.notReal", {}));
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ ok: false, code: "not_found" });
  });

  it("rejects oversized RPC bodies with 413", async () => {
    const response = await sharedBuilt.handler(
      new Request("http://localhost/api/sap-ade/rpc/sap.context", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ params: { huge: "x".repeat(2_200_000) } }),
      }),
    );
    expect(response.status).toBe(413);
  });

  it("rejects a non-object RPC body with 400", async () => {
    const response = await sharedBuilt.handler(rpcRequest("sap.context", ["not", "an", "object"]));
    expect(response.status).toBe(400);
  });

  it("refuses browser origins on the MCP route", async () => {
    const response = await sharedBuilt.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("dispatches MCP initialize for the auto-injected stdio bridge", async () => {
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();
    const response = await sharedBuilt.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": sharedRoot,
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
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: { serverInfo: { name: "sap-ade" } },
    });
  });

  it("returns 202 for MCP notifications", async () => {
    const response = await sharedBuilt.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: "Bearer provider-token",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      }),
    );
    expect(response.status).toBe(202);
  });

  it("returns 403 for an authenticated but unregistered worktree", async () => {
    const bridge = getActiveSapAdeMcpBridge();
    const response = await sharedBuilt.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": "/tmp/not-registered-worktree",
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("filters MCP tools/list and enforces tools/call for session and adapter role profiles", async () => {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({
      enabled: true,
      host,
      options: { mcpRoleProfile: "read-only" },
    });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge?.roleProfile).toBe("read-only");

    const listResponse = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": projectRoot,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
      }),
    );
    expect(listResponse.status).toBe(200);
    const listBody = (await listResponse.json()) as {
      readonly result: { readonly tools: ReadonlyArray<{ readonly name: string }> };
    };
    const names = listBody.result.tools.map((entry) => entry.name);
    expect(names).toContain("sap_task_context");
    expect(names).toContain("sap_read_source");
    expect(names).not.toContain("sap_checkout");
    expect(names).not.toContain("sap_propose_publish_batch");

    const blocked = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": projectRoot,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "sap_checkout", arguments: { type: "CLASS", name: "ZCL_DEMO" } },
        }),
      }),
    );
    expect(blocked.status).toBe(200);
    expect(await blocked.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32602 },
    });

    const invalidProfile = await built.handler(
      new Request("http://localhost/mcp/sap-ade?profile=unknown-role", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": projectRoot,
          "content-type": "application/json",
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list" }),
      }),
    );
    expect(invalidProfile.status).toBe(400);
  });

  it("filters and routes the 20 dynamic passthrough tools across all role profiles even when startup mcpTools has only the 26 static tools", async () => {
    const projectRoot = makeRoot();
    const passthroughTools = SAP_ADE_PASSTHROUGH_TOOLS.map((name) => ({
      name,
      description: `Dynamic passthrough tool ${name}`,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      annotations: SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[name],
    }));
    const goHost = writeMockDaemon(projectRoot, SAP_ADE_AGENT_TOOLS, [
      ...SAP_ADE_AGENT_TOOLS,
      ...passthroughTools,
    ]);
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({
      enabled: true,
      host,
      options: { goHost },
    });
    await built.ready();
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();

    const callMcp = async (body: Record<string, unknown>, profile?: string) => {
      const response = await built.handler(
        new Request("http://localhost/mcp/sap-ade", {
          method: "POST",
          headers: {
            authorization: `Bearer ${bridge!.token}`,
            "x-sap-ade-worktree-root": projectRoot,
            "content-type": "application/json",
            ...(profile === undefined ? {} : { "x-sap-ade-mcp-profile": profile }),
          },
          body: JSON.stringify(body),
        }),
      );
      expect(response.status).toBe(200);
      return (await response.json()) as {
        readonly result?: {
          readonly tools?: ReadonlyArray<{ readonly name: string }>;
          readonly structuredContent?: { readonly tool?: string; readonly ok?: boolean };
        };
        readonly error?: { readonly code?: number; readonly message?: string };
      };
    };

    // tools/list across all 4 profiles
    const fullList = await callMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "full");
    expect(fullList.result?.tools).toHaveLength(59);

    const readOnlyList = await callMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      "read-only",
    );
    const readOnlyNames = new Set(readOnlyList.result?.tools?.map((entry) => entry.name) ?? []);
    expect(readOnlyNames.size).toBe(50);
    expect(readOnlyNames.has("sap_context_pack")).toBe(true);
    expect(readOnlyNames.has("sap_report_bug")).toBe(true);
    expect(readOnlyNames.has("sap_list_dumps")).toBe(true);
    expect(readOnlyNames.has("sap_get_rfc_interface")).toBe(true);
    expect(readOnlyNames.has("state_get")).toBe(true);
    expect(readOnlyNames.has("state_history")).toBe(true);
    expect(readOnlyNames.has("state_cas")).toBe(false);
    expect(readOnlyNames.has("sap_execute_function_module")).toBe(false);
    expect(readOnlyNames.has("sap_call_abap")).toBe(false);

    const authorList = await callMcp(
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
      "abap-author",
    );
    const authorNames = new Set(authorList.result?.tools?.map((entry) => entry.name) ?? []);
    expect(authorNames.size).toBe(54);
    for (const name of SAP_ADE_PASSTHROUGH_TOOLS) {
      expect(authorNames.has(name)).toBe(true);
    }

    const ctsList = await callMcp({ jsonrpc: "2.0", id: 4, method: "tools/list" }, "cts-ops");
    const ctsNames = new Set(ctsList.result?.tools?.map((entry) => entry.name) ?? []);
    expect(ctsNames.size).toBe(21);
    expect(ctsNames.has("sap_system_info")).toBe(true);
    expect(ctsNames.has("sap_transport_import_history")).toBe(true);
    expect(ctsNames.has("sap_get_object_versions")).toBe(true);
    expect(ctsNames.has("sap_get_object_diff")).toBe(true);
    expect(ctsNames.has("sap_list_dumps")).toBe(false);
    expect(ctsNames.has("sap_execute_function_module")).toBe(false);
    expect(ctsNames.has("sap_call_abap")).toBe(false);

    // tools/call: allowed passthrough calls pass through despite startup catalog having only 26 static tools
    const readOnlyDumpCall = await callMcp(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "sap_list_dumps", arguments: {} },
      },
      "read-only",
    );
    expect(readOnlyDumpCall.result?.structuredContent).toEqual({
      tool: "sap_list_dumps",
      ok: true,
    });

    const authorCallAbap = await callMcp(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "sap_call_abap", arguments: {} },
      },
      "abap-author",
    );
    expect(authorCallAbap.result?.structuredContent).toEqual({ tool: "sap_call_abap", ok: true });

    const ctsImportHistory = await callMcp(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "sap_transport_import_history", arguments: {} },
      },
      "cts-ops",
    );
    expect(ctsImportHistory.result?.structuredContent).toEqual({
      tool: "sap_transport_import_history",
      ok: true,
    });

    // tools/call: forbidden passthrough calls are blocked immediately by the adapter
    for (const [profile, toolName] of [
      ["read-only", "sap_call_abap"],
      ["read-only", "sap_execute_function_module"],
      ["cts-ops", "sap_call_abap"],
      ["cts-ops", "sap_execute_function_module"],
      ["cts-ops", "sap_list_dumps"],
    ] as const) {
      const blocked = await callMcp(
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: toolName, arguments: {} },
        },
        profile,
      );
      expect(blocked.error, `${profile} should block ${toolName}`).toMatchObject({
        code: -32602,
      });
    }
  });

  it("returns 403 when a provider session's thread is archived", async () => {
    sharedThreadArchivedAt = "2026-01-01T00:00:00.000Z";
    const response = await sharedBuilt.handler(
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
    const goHost = writeMockDaemon(projectRoot);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer({ goHost, wsPingIntervalMs: 20 }).pipe(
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

it.live("forwards sap.operations.progress over WebSocket with workspace scoping", () =>
  Effect.gen(function* () {
    const projectRoot = makeRoot();
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const goHost = writeMockDaemon(projectRoot);
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer({ goHost, wsPingIntervalMs: 60_000 }).pipe(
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
        expect((yield* Effect.promise(allClient.next).pipe(Effect.timeout("5 seconds"))).type).toBe(
          "ready",
        );
        expect(
          (yield* Effect.promise(scopedClient.next).pipe(Effect.timeout("5 seconds"))).type,
        ).toBe("ready");

        const emitRes = yield* Effect.promise(() =>
          fetch(`${baseUrl}/api/sap-ade/rpc/sap.test.emitProgress`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              params: {
                events: [
                  { workspaceId: "wt:other", planId: "plan-other", pct: 10 },
                  {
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
                ],
              },
            }),
          }),
        );
        expect(emitRes.status).toBe(200);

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

        allClient.socket.close();
        scopedClient.socket.close();
      }),
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

describe("SAP ADE RPC envelopes & projectSettings", () => {
  let sharedRoot = "";
  let sharedBuilt!: ReturnType<typeof makeHandler>;
  let sharedBridge: ReturnType<typeof getActiveSapAdeMcpBridge>;

  beforeAll(async () => {
    sharedRoot = makeTestTempDir("sap-ade-server-rpc-shared-");
    const host = makeHost({ authenticated: true, canOperate: true, projectRoot: sharedRoot });
    const goHost = writeMockDaemon(sharedRoot);
    sharedBuilt = HttpRouter.toWebHandler(
      makeSapAdeHttpLayer({ goHost }).pipe(
        Layer.provide(flagsLayer(true)),
        Layer.provide(Layer.succeed(SapAdeHostServices, host)),
      ),
      { disableLogger: true },
    );
    await sharedBuilt.ready();
    sharedBridge = getActiveSapAdeMcpBridge();
  });

  beforeEach(() => {
    registerActiveSapAdeMcpBridge(sharedBridge);
  });

  afterAll(async () => {
    await sharedBuilt.dispose();
    registerActiveSapAdeMcpBridge(undefined);
    if (sharedRoot) {
      NodeFS.rmSync(sharedRoot, { recursive: true, force: true });
    }
  });

  it("preserves failedStepIndex and task on sap.diff.approve and { ok: true } on sap.agent.dismiss", async () => {
    const approveRes = await sharedBuilt.handler(rpcRequest("sap.diff.approve", { params: {} }));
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

    const dismissRes = await sharedBuilt.handler(rpcRequest("sap.agent.dismiss", { params: {} }));
    expect(dismissRes.status).toBe(200);
    expect(await dismissRes.json()).toEqual({
      ok: true,
      data: { ok: true },
    });
  });

  it("reads and persists sap.projectSettings with read-only vs operate scope enforcement", async () => {
    const projectRoot = makeRoot();
    const readOnlyHost = makeHost({ authenticated: true, canOperate: false, projectRoot });
    const readOnlyBuilt = makeHandler({ enabled: true, host: readOnlyHost });
    await readOnlyBuilt.ready();

    const initialGet = await readOnlyBuilt.handler(
      rpcRequest("sap.projectSettings.get", { params: { projectId: "project-1" } }),
    );
    expect(initialGet.status).toBe(200);
    expect(await initialGet.json()).toEqual({
      ok: true,
      data: {
        projectId: "project-1",
        workspaceRoot: canonicalWorkspacePath(projectRoot),
        isSapRepository: false,
        defaultProfileId: null,
        autoAttachWorktrees: false,
        updatedAt: null,
      },
    });

    const forbiddenSet = await readOnlyBuilt.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-dev",
          autoAttachWorktrees: true,
        },
      }),
    );
    expect(forbiddenSet.status).toBe(403);

    const operateHost = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const operateBuilt = makeHandler({ enabled: true, host: operateHost });
    await operateBuilt.ready();

    const savedRes = await operateBuilt.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-dev",
          autoAttachWorktrees: true,
        },
      }),
    );
    expect(savedRes.status).toBe(200);
    const savedBody = (await savedRes.json()) as { ok: boolean; data: Record<string, unknown> };
    expect(savedBody.ok).toBe(true);
    expect(savedBody.data).toMatchObject({
      projectId: "project-1",
      workspaceRoot: canonicalWorkspacePath(projectRoot),
      isSapRepository: true,
      defaultProfileId: "prof-dev",
      autoAttachWorktrees: true,
    });

    const reloaded = makeHandler({ enabled: true, host: operateHost });
    await reloaded.ready();
    const afterReload = await reloaded.handler(
      rpcRequest("sap.projectSettings.get", { params: { workspaceRoot: projectRoot } }),
    );
    expect(afterReload.status).toBe(200);
    expect(await afterReload.json()).toMatchObject({
      ok: true,
      data: {
        projectId: "project-1",
        isSapRepository: true,
        defaultProfileId: "prof-dev",
        autoAttachWorktrees: true,
      },
    });
  });

  it("syncs silent sap.uiContext.{set,get} and enriches sap_task_context MCP responses", async () => {
    const projectRoot = sharedRoot;
    const built = sharedBuilt;
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();

    const setRes = await built.handler(
      rpcRequest("sap.uiContext.set", {
        params: {
          workspaceId: projectRoot,
          threadId: "thread-ctx-1",
          environment: "QAS",
          transport: "DEVK900321",
          activeSurface: "view",
          activeTable: { tableName: "MARA", mode: "data", where: "MTART = 'FERT'" },
        },
      }),
    );
    expect(setRes.status).toBe(200);
    expect(await setRes.json()).toMatchObject({
      ok: true,
      data: { ok: true },
    });

    const getRes = await built.handler(
      rpcRequest("sap.uiContext.get", {
        params: { workspaceId: projectRoot, threadId: "thread-ctx-1" },
      }),
    );
    expect(getRes.status).toBe(200);
    const getBody = (await getRes.json()) as {
      readonly ok: boolean;
      readonly data: { readonly uiContext: Record<string, unknown> | null };
    };
    expect(getBody.ok).toBe(true);
    expect(getBody.data.uiContext).toMatchObject({
      threadId: "thread-ctx-1",
      environment: "TEST",
      transport: "DEVK900321",
      activeSurface: "view",
      activeTable: { tableName: "MARA", mode: "data", where: "MTART = 'FERT'" },
    });

    const mcpRes = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": projectRoot,
          "x-sap-ade-thread-id": "thread-ctx-1",
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 9,
          method: "tools/call",
          params: { name: "sap_task_context", arguments: {} },
        }),
      }),
    );
    expect(mcpRes.status).toBe(200);
    const mcpBody = (await mcpRes.json()) as {
      readonly result: {
        readonly content: ReadonlyArray<{ readonly type: string; readonly text: string }>;
        readonly structuredContent?: Record<string, unknown>;
      };
    };
    const parsedText = JSON.parse(mcpBody.result.content[0]!.text) as Record<string, unknown>;
    expect(parsedText.uiContext).toMatchObject({
      threadId: "thread-ctx-1",
      environment: "TEST",
      transport: "DEVK900321",
      activeTable: { tableName: "MARA" },
    });
  });

  it("persists workflow and ui preferences in sap.projectSettings across reloads", async () => {
    const projectRoot = makeRoot();
    const operateHost = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const built = makeHandler({ enabled: true, host: operateHost });
    await built.ready();

    const saveRes = await built.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          workflow: {
            atcGateMode: "block",
            atcCheckVariant: "Z_CUSTOM_ATC",
            architectureRulesEnabled: false,
            architectureRulesPath: "sap-architecture.json",
            abapUnitGateMode: "warn",
            autoGroupMode: "jira",
            autoGroupEnabled: true,
            autoSettleTrigger: "after_test",
            autoSettleAction: "settle_archive",
            agentSyncEnabled: false,
            concurrentEditMode: "warn_only",
          },
          ui: {
            diffLayout: "split",
            se16RowLimit: 200,
            collapsePublicationSteps: false,
          },
        },
      }),
    );
    expect(saveRes.status).toBe(200);
    const savedBody = (await saveRes.json()) as { ok: boolean; data: Record<string, unknown> };
    expect(savedBody.ok).toBe(true);
    expect(savedBody.data.workflow).toEqual({
      atcGateMode: "block",
      atcGateThreshold: "p1",
      atcGateAction: "block",
      atcCheckVariant: "Z_CUSTOM_ATC",
      architectureRulesEnabled: false,
      architectureRulesPath: "sap-architecture.json",
      abapUnitGateMode: "warn",
      autoGroupMode: "jira",
      autoGroupEnabled: true,
      autoSettleTrigger: "after_test",
      autoSettleAction: "settle_archive",
      agentSyncEnabled: false,
      concurrentEditMode: "warn_only",
    });
    expect(savedBody.data.ui).toEqual({
      diffLayout: "split",
      se16RowLimit: 200,
      collapsePublicationSteps: false,
    });

    const reloaded = makeHandler({ enabled: true, host: operateHost });
    await reloaded.ready();
    const getRes = await reloaded.handler(
      rpcRequest("sap.projectSettings.get", { params: { projectId: "project-1" } }),
    );
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toMatchObject({
      ok: true,
      data: {
        workflow: {
          atcGateMode: "block",
          atcCheckVariant: "Z_CUSTOM_ATC",
          autoSettleTrigger: "after_test",
          autoSettleAction: "settle_archive",
        },
        ui: {
          diffLayout: "split",
          se16RowLimit: 200,
          collapsePublicationSteps: false,
        },
      },
    });
  });

  it("resolves sap.context for an unpersisted first/draft threadId when workspaceRoot is valid", async () => {
    const projectRoot = sharedRoot;
    const built = sharedBuilt;

    // Draft threadId is not yet in ProjectionStore, so sap.context falls back to workspaceRoot
    const draftContextRes = await built.handler(
      rpcRequest("sap.context", {
        params: {
          workspaceRoot: projectRoot,
          threadId: "draft-first-thread-1",
          projectId: "project-1",
        },
      }),
    );
    expect(draftContextRes.status).toBe(200);
    const draftBody = (await draftContextRes.json()) as {
      ok: boolean;
      data: { receivedWorkspaceId?: string | null; receivedWorkspaceRoot?: string | null };
    };
    expect(draftBody.ok).toBe(true);
    expect(draftBody.data.receivedWorkspaceId).toMatch(/^wt:/u);
    expect(draftBody.data.receivedWorkspaceRoot).toBe(canonicalWorkspacePath(projectRoot));
  });

  it("validates sap.settingsSetPrWritingStyle, enriches effectivePrWritingStyle, enforces ADR-0003 on sap.pr.merge, and forwards PR/Job push topics to SapPrBridge", async () => {
    const projectRoot = makeRoot();
    const baseHost = makeHost({ authenticated: true, canOperate: true, projectRoot });
    const hostWithWritingStyle: SapAdeHostServicesShape = {
      ...baseHost,
      getSourceControlWritingStyle: () =>
        Effect.succeed({
          mode: "custom",
          customInstructions: "Inherited T3 Code PR writing style.",
          followChangeRequestTemplates: true,
        }),
    };
    const built = makeHandler({ enabled: true, host: hostWithWritingStyle });
    await built.ready();

    // 1. sap.settings enriches effectivePrWritingStyle from host.getSourceControlWritingStyle
    const settingsRes = await built.handler(rpcRequest("sap.settings", { params: {} }));
    expect(settingsRes.status).toBe(200);
    expect(await settingsRes.json()).toMatchObject({
      ok: true,
      data: {
        effectivePrWritingStyle: {
          mode: "inherit",
          source: "inherited",
          instructions: "Inherited T3 Code PR writing style.",
          inheritedMode: "custom",
        },
      },
    });

    // 2. sap.context enriches effectivePrWritingStyle without injecting workspace/profile keys on unbound payload
    const ctxRes = await built.handler(rpcRequest("sap.context", { params: {} }));
    const ctxBody = (await ctxRes.json()) as { ok: boolean; data: Record<string, unknown> };
    expect(ctxBody.ok).toBe(true);
    expect(ctxBody.data.bound).toBe(false);
    expect(ctxBody.data.workspace).toBeUndefined();
    expect(ctxBody.data.profile).toBeUndefined();
    expect(ctxBody.data.effectivePrWritingStyle).toMatchObject({
      mode: "inherit",
      source: "inherited",
      instructions: "Inherited T3 Code PR writing style.",
    });

    // 3. sap.settingsSetPrWritingStyle rejects secrets deterministically at adapter boundary
    const badStyleRes = await built.handler(
      rpcRequest("sap.settingsSetPrWritingStyle", {
        params: {
          mode: "custom",
          customInstructions: "Authorization: Bearer secret_token_12345",
        },
      }),
    );
    expect(badStyleRes.status).toBe(200);
    expect(await badStyleRes.json()).toMatchObject({
      ok: false,
      code: "rpc_error",
    });

    // 4. sap.settingsSetPrWritingStyle succeeds for valid custom style and returns effectivePrWritingStyle
    const okStyleRes = await built.handler(
      rpcRequest("sap.settingsSetPrWritingStyle", {
        params: {
          revision: 3,
          mode: "custom",
          customInstructions: "SAP PR custom instructions.",
        },
      }),
    );
    expect(okStyleRes.status).toBe(200);
    expect(await okStyleRes.json()).toMatchObject({
      ok: true,
      data: {
        revision: 4,
        prWritingStyle: { mode: "custom", customInstructions: "SAP PR custom instructions." },
        effectivePrWritingStyle: {
          mode: "custom",
          source: "custom",
          instructions: "SAP PR custom instructions.",
        },
      },
    });

    // 5. ADR-0003: agent surface caller is blocked on sap.pr.merge, human panel caller succeeds
    const blockedMergeRes = await built.handler(
      rpcRequest("sap.pr.merge", {
        params: { prNumber: 9 },
        caller: { surface: "agent" as unknown as "panel", contributionId: "sap" },
      }),
    );
    expect(blockedMergeRes.status).toBe(200);
    expect(await blockedMergeRes.json()).toMatchObject({
      ok: false,
      code: "ADR_0003_HUMAN_APPROVAL_REQUIRED",
    });

    const allowedMergeRes = await built.handler(
      rpcRequest("sap.pr.merge", {
        params: { prNumber: 9 },
        caller: { surface: "panel", contributionId: "sap" },
      }),
    );
    expect(allowedMergeRes.status).toBe(200);
    expect(await allowedMergeRes.json()).toMatchObject({
      ok: true,
      data: { jobId: "job-merge-1" },
    });

    // 6. Active SapPrBridge receives all 4 PR/Job push topics emitted by Go sidecar
    const prBridge = getActiveSapPrBridge();
    expect(prBridge).not.toBeNull();
    const receivedEvents: SapPrBridgeEvent[] = [];
    const unsubscribe = prBridge!.subscribePrEvents((event) => {
      receivedEvents.push(event);
    });
    const emitRes = await built.handler(
      rpcRequest("sap.test.emitPrEvents", {
        params: {
          events: [
            { topic: "sap.pr.changed", payload: { prId: "pr-9", prNumber: 9 } },
            { topic: "sap.job.changed", payload: { prId: "pr-9", job: { id: "j-1" } } },
            { topic: "sap.pr.mergeProgress", payload: { prId: "pr-9", jobId: "j-1" } },
            { topic: "sap.pr.reviewSubmitted", payload: { prId: "pr-9", prNumber: 9 } },
          ],
        },
      }),
    );
    expect(emitRes.status).toBe(200);
    expect(receivedEvents.map((entry) => entry.topic)).toEqual([
      "sap.pr.changed",
      "sap.job.changed",
      "sap.pr.mergeProgress",
      "sap.pr.reviewSubmitted",
    ]);
    unsubscribe();

    // 7. ADR-0003: MCP tools/call rejects sap_pr_merge even in the "full" profile
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();
    const forbiddenMcpRes = await built.handler(
      new Request("http://localhost/mcp/sap-ade", {
        method: "POST",
        headers: {
          authorization: `Bearer ${bridge!.token}`,
          "x-sap-ade-worktree-root": projectRoot,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 99,
          method: "tools/call",
          params: { name: "sap_pr_merge", arguments: { prNumber: 9 } },
        }),
      }),
    );
    expect(forbiddenMcpRes.status).toBe(200);
    expect(await forbiddenMcpRes.json()).toMatchObject({
      error: {
        code: -32602,
        message: expect.stringContaining("ADR-0003"),
      },
    });
  });

  it("rejects removed legacy tools, validates sap_pr_commit arguments, and returns 9-section unbound sap_pr_status", async () => {
    const projectRoot = sharedRoot;
    const built = sharedBuilt;
    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();

    const postMcp = async (id: number, name: string, args: Record<string, unknown>) => {
      const response = await built.handler(
        new Request("http://localhost/mcp/sap-ade", {
          method: "POST",
          headers: {
            authorization: `Bearer ${bridge!.token}`,
            "x-sap-ade-worktree-root": projectRoot,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            method: "tools/call",
            params: { name, arguments: args },
          }),
        }),
      );
      return (await response.json()) as {
        readonly error?: { readonly code?: number; readonly message?: string };
        readonly result?: { readonly structuredContent?: Record<string, unknown> };
      };
    };

    for (const removed of [
      "sap_pr_reply",
      "sap_pr_close",
      "sap_propose_publish_batch",
      "sap_ui_confirm_publish_batch",
    ]) {
      expect(await postMcp(1, removed, {})).toMatchObject({
        error: { code: -32602, message: `Unknown tool "${removed}".` },
      });
    }

    expect(
      await postMcp(2, "sap_pr_commit", {
        commitTitle: "Bad combo",
        transport: "DEVK900001",
        createTransport: true,
      }),
    ).toMatchObject({ error: { code: -32602 } });

    expect(
      await postMcp(3, "sap_pr_commit", {
        commitTitle: "Bad target",
        prNumber: 1,
        createNew: true,
      }),
    ).toMatchObject({ error: { code: -32602 } });

    expect(
      await postMcp(30, "sap_pr_commit", {
        commitTitle: "Bad stacked target",
        prNumber: 1,
        dependsOn: 2,
      }),
    ).toMatchObject({ error: { code: -32602 } });

    expect(
      await postMcp(31, "sap_pr_commit", {
        commitTitle: "Empty steps",
        steps: [],
      }),
    ).toMatchObject({ error: { code: -32602 } });

    expect(
      await postMcp(4, "sap_pr_commit", {
        commitTitle: "Too many steps",
        steps: Array.from({ length: 26 }, (_, index) => ({ name: `sap_step_${index}` })),
      }),
    ).toMatchObject({ error: { code: -32602 } });

    const unboundStatus = await postMcp(5, "sap_pr_status", {});
    expect(unboundStatus.result?.structuredContent).toMatchObject({
      pr: null,
      binding: null,
      content: { commits: [], objects: [], changedPaths: [], steps: null },
      transport: { trkorr: null, createTransport: false, status: "unassigned" },
      checks: { entries: [], blocking: [] },
      comments: { threads: [], general: [] },
      jobs: [],
      errors: [{ code: "PROFILE_NOT_FOUND" }],
    });
    expect(
      (unboundStatus.result?.structuredContent as { readonly content?: Record<string, unknown> })
        ?.content,
    ).not.toHaveProperty("sandboxActions");

    for (const toolName of ["sap_call_abap", "sap_execute_function_module"] as const) {
      const denied = await postMcp(6, toolName, { commit: true });
      expect(denied.result).toMatchObject({
        isError: true,
        structuredContent: {
          code: "SANDBOX_COMMIT_UNSUPPORTED",
        },
      });
      const text = JSON.stringify(denied.result);
      expect(text).not.toContain("approvals");
      expect(text).not.toContain("PR_SANDBOX");
    }
  });
});
