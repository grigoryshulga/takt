// @effect-diagnostics nodeBuiltinImport:off globalErrorInEffectFailure:off globalFetchInEffect:off -- Integration tests spawn a mock NDJSON Go host daemon and test HTTP/WS/MCP routes.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import type { SapAdeCoreInstance } from "@sap-ade/core";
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
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  SapAdeHostServices,
  type SapAdeHostServicesShape,
  type SapAdeThreadRecord,
  type SapAdeWorkspaceDomainEvent,
} from "./hostServices.ts";
import {
  getActiveSapAdeMcpBridge,
  isSapAdeMcpEnabled,
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
} from "./mcpSeam.ts";
import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";
import {
  makeSapAdeHttpLayer,
  resolveSapAdeEngineMode,
  type SapAdeCoreFactory,
  type SapAdeGoHostLaunchOverride,
  type SapAdeHttpLayerOptions,
} from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const MOCK_GO_DAEMON_SOURCE = `
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const receivedRpcMethods = [];
const receivedRpcCalls = [];
const receivedWorkspaceEvents = [];
const receivedMcpCalls = [];
const receiptsById = new Map();
const boundWorkspaces = new Map();
const availableProfiles = [
  {
    id: "prof-dev-100",
    label: "DEV",
    system: "dev-100",
    client: "100",
    baseUrl: "https://sap-dev.example",
    verification: "verified",
  },
];
const attachCalls = [];
const rejectedAttachCalls = [];
const boundProfiles = new Map();
const detachedWorkspaces = new Set();
const deletedProfiles = new Set(["prof-deleted"]);

const dynamicTools = [
  {
    name: "sap_dynamic_read",
    description: "Dynamic read-only Go tool",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: true, destructiveHint: false },
  },
  {
    name: "sap_dynamic_write",
    description: "Dynamic mutating Go tool",
    inputSchema: { type: "object", properties: {} },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
];

const send = (obj) => {
  process.stdout.write(JSON.stringify(obj) + "\\n");
};

const handleRpcCall = (params) => {
  const method = params.method;
  const rpcParams = params.params ?? {};
  const caller = params.caller ?? {};
  receivedRpcMethods.push(method);
  receivedRpcCalls.push({ method, params: rpcParams, caller });

  if (method === "sap.custom.read") {
    return { ok: true, data: { custom: true, echo: rpcParams } };
  }
  if (method === "sap.attachmentOptions") {
    const wsId = rpcParams.workspaceId ?? caller.workspaceId ?? "";
    if (!wsId || caller.workspaceId !== wsId) {
      return { ok: false, code: "rpc_error", error: "Откройте нужное worktree и повторите действие." };
    }
    return { ok: true, data: availableProfiles };
  }
  if (method === "sap.attach") {
    const wsId = rpcParams.workspaceId ?? caller.workspaceId ?? "";
    const profileId = rpcParams.profileId ?? "";
    if (profileId && deletedProfiles.has(profileId)) {
      rejectedAttachCalls.push({ workspaceId: wsId, profileId });
      return { ok: false, code: "rpc_error", error: "Выберите профиль SAP." };
    }
    if (profileId) {
      if (!wsId || caller.workspaceId !== wsId) {
        return { ok: false, code: "rpc_error", error: "Откройте нужное worktree и повторите действие." };
      }
      attachCalls.push({ workspaceId: wsId, profileId });
      boundProfiles.set(wsId, profileId);
      detachedWorkspaces.delete(wsId);
      const profile = availableProfiles.find((p) => p.id === profileId) ?? {
        id: profileId,
        label: profileId,
        system: "dev-100",
        client: "100",
      };
      const binding = {
        attached: true,
        workspaceId: wsId,
        profile: { id: profile.id, label: profile.label, system: profile.system, client: profile.client },
        transports: [],
        baselines: {},
      };
      boundWorkspaces.set(wsId, binding);
      return { ok: true, data: binding };
    }
    attachCalls.push({ workspaceId: wsId, profileId });
    return { ok: true, data: { attached: true } };
  }
  if (method === "sap.settingsDetach") {
    const wsId = rpcParams.workspaceId ?? caller.workspaceId ?? "";
    if (wsId) {
      boundProfiles.delete(wsId);
      boundWorkspaces.delete(wsId);
      detachedWorkspaces.add(wsId);
    }
    return { ok: true, data: { detached: true } };
  }
  if (method === "sap.diff.refresh") {
    return { ok: true, data: { state: "unknown", message: "Uncertain SAP state" } };
  }
  if (method === "sap.context") {
    const wsId =
      typeof caller.workspaceId === "string" && caller.workspaceId.startsWith("wt:")
        ? caller.workspaceId
        : typeof rpcParams.workspaceId === "string" && rpcParams.workspaceId.startsWith("wt:")
          ? rpcParams.workspaceId
          : null;
    if (!wsId) {
      return { ok: true, data: null };
    }
    const binding = boundWorkspaces.get(wsId);
    const isDetached = detachedWorkspaces.has(wsId);
    const rawPath = rpcParams.workspaceRoot ?? rpcParams.worktreePath ?? "";
    const name = rawPath ? rawPath.split("/").pop() : "Worktree";
    const branch = rawPath.includes("wt-") ? "feat/sap" : "main";
    if (binding) {
      return {
        ok: true,
        data: {
          workspaceId: wsId,
          name,
          branch,
          profile: binding.profile,
          transports: binding.transports,
          baselines: binding.baselines,
        },
      };
    }
    if (isDetached) {
      return {
        ok: true,
        data: {
          workspaceId: wsId,
          name,
          branch,
          detached: true,
        },
      };
    }
    return {
      ok: true,
      data: {
        workspaceId: wsId,
        name,
        branch,
      },
    };
  }
  if (method === "sap.bindTransport") {
    return {
      ok: true,
      data: {
        number: rpcParams.number ?? "DEVK900123",
        text: rpcParams.text ?? "LT-42 Fix billing",
        status: "D",
        total: 3,
      },
    };
  }
  if (method === "sap.taskClose.seedReceipt") {
    receiptsById.set(rpcParams.id, rpcParams.markdown);
    return { ok: true, data: { seeded: true } };
  }
  if (method === "sap.taskClose.get") {
    const markdown = receiptsById.get(rpcParams.id);
    if (!markdown) {
      return { ok: false, code: "rpc_error", error: "Receipt not found" };
    }
    return { ok: true, data: { id: rpcParams.id, markdown } };
  }
  if (method === "sap.taskClose.prepare") {
    return { ok: true, data: { summary: "Prepared" } };
  }
  if (method === "sap.test.emitEvents") {
    const wsId = rpcParams.workspaceId ?? "wt-1";
    send({
      jsonrpc: "2.0",
      method: "ui.event",
      params: {
        topic: "sap.operations.progress",
        payload: {
          workspaceId: wsId,
          planId: "plan-1",
          kind: "operation",
          phase: "step_running",
          state: "submitting",
          stepIndex: 1,
          totalSteps: 2,
          pct: 50,
          objectName: "ZCL_DEMO",
          objectType: "CLAS",
          stepStates: ["confirmed", "running"],
        },
      },
    });
    send({
      jsonrpc: "2.0",
      method: "ui.notify",
      params: { title: "SAP Notice", body: "Activated cleanly", tone: "success" },
    });
    send({
      jsonrpc: "2.0",
      method: "ui.statusBar",
      params: {
        items: [
          {
            id: "sap-target",
            visible: true,
            text: "DEV (100)",
            tooltip: "Bound to DEV",
            tone: "success",
            workspaceId: wsId,
          },
          { id: "sap-approvals", visible: true, text: "3", workspaceId: wsId },
          {
            id: "agent-mcp",
            visible: false,
            text: "1",
            command: "sap.openSettings",
            workspaceId: wsId,
          },
        ],
      },
    });
    send({
      jsonrpc: "2.0",
      method: "ui.openPanel",
      params: { panel: "operations", workspaceId: wsId, threadId: "thread-1" },
    });
    send({
      jsonrpc: "2.0",
      method: "editor.openLocalFile",
      params: { workspaceId: wsId, relativePath: "src/zcl_demo.clas.abap", readonly: true },
    });
    send({
      jsonrpc: "2.0",
      method: "editor.openSapView",
      params: {
        workspaceId: wsId,
        viewKind: "diff",
        snapshotPath: "/nonexistent/snapshot.diff",
        viewId: "view-1",
        token: "tok-1",
        document: { title: "Diff Preview" },
      },
    });
    return { ok: true, data: { emitted: true } };
  }
  if (method === "sap.test.emitSettingsChanged") {
    send({
      jsonrpc: "2.0",
      method: "ui.event",
      params: {
        topic: "sap.settings.changed",
        payload: {
          key: rpcParams.key ?? "mcpRoleProfile",
          ...(typeof rpcParams.agentMcp === "boolean" ? { agentMcp: rpcParams.agentMcp } : {}),
          ...(typeof rpcParams.mcpRoleProfile === "string"
            ? { mcpRoleProfile: rpcParams.mcpRoleProfile }
            : {}),
        },
      },
    });
    return { ok: true, data: { emitted: true } };
  }
  if (method === "sap.test.openViewDeferred") {
    const wsId = rpcParams.workspaceId ?? caller.workspaceId ?? "wt-1";
    send({
      jsonrpc: "2.0",
      method: "editor.openSapView",
      params: {
        workspaceId: wsId,
        viewKind: rpcParams.viewKind ?? "diff",
        snapshotPath: rpcParams.snapshotPath ?? "/nonexistent/deferred.diff",
        viewId: rpcParams.viewId ?? "view-deferred",
        token: rpcParams.token ?? "tok-deferred",
        document: { title: "Deferred Diff", token: rpcParams.token ?? "tok-deferred" },
      },
    });
    if (rpcParams.fail === true) {
      return { ok: false, code: "rpc_error", error: "Deferred RPC failed" };
    }
    return { ok: true, data: { token: rpcParams.token ?? "tok-deferred", registered: true } };
  }
  if (method === "sap.test.oversizedResponse") {
    return { ok: true, data: { blob: "z".repeat(4096) } };
  }
  if (method === "sap.test.getState") {
    return {
      ok: true,
      data: {
        receivedRpcMethods: [...receivedRpcMethods],
        receivedRpcCalls: [...receivedRpcCalls],
        receivedWorkspaceEvents: [...receivedWorkspaceEvents],
        receivedMcpCalls: [...receivedMcpCalls],
        attachCalls: [...attachCalls],
        rejectedAttachCalls: [...rejectedAttachCalls],
      },
    };
  }
  return { ok: false, code: "not_found", error: "Unhandled RPC: " + method };
};

const handleMcpRequest = (params) => {
  const { identity, message } = params;
  receivedMcpCalls.push({ identity, method: message.method, params: message.params });
  if (message.id === undefined) {
    return { response: null };
  }
  if (message.method === "tools/list") {
    return {
      response: {
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: dynamicTools },
      },
    };
  }
  if (message.method === "tools/call") {
    return {
      response: {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          content: [{ type: "text", text: JSON.stringify({ ok: true, tool: message.params?.name, identity }) }],
        },
      },
    };
  }
  return {
    response: {
      jsonrpc: "2.0",
      id: message.id,
      result: { ok: true },
    },
  };
};

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);

  if (msg.id === undefined && typeof msg.method === "string") {
    if (msg.method === "workspace.changed" || msg.method === "workspace.removed") {
      receivedWorkspaceEvents.push({ method: msg.method, params: msg.params });
    }
    return;
  }

  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: "1.0",
        coreVersion: "0.6.0-mock",
        rpcManifest: [
          { method: "sap.context", access: "read-only", stateful: false },
          { method: "sap.attachmentOptions", access: "read-only", stateful: false },
          { method: "sap.custom.read", access: "read-only", stateful: false },
          { method: "sap.attach", access: "operate", stateful: false },
          { method: "sap.settingsDetach", access: "operate", stateful: false },
          { method: "sap.diff.refresh", access: "operate", stateful: true },
          { method: "sap.bindTransport", access: "operate", stateful: false },
          { method: "sap.taskClose.seedReceipt", access: "operate", stateful: false },
          { method: "sap.taskClose.get", access: "read-only", stateful: false },
          { method: "sap.taskClose.prepare", access: "operate", stateful: false },
          { method: "sap.test.emitEvents", access: "operate", stateful: false },
          { method: "sap.test.emitSettingsChanged", access: "operate", stateful: false },
          { method: "sap.test.openViewDeferred", access: "operate", stateful: false },
          { method: "sap.test.oversizedResponse", access: "read-only", stateful: false },
          { method: "sap.test.getState", access: "read-only", stateful: false },
        ],
        mcpTools: dynamicTools,
      },
    });
    return;
  }

  if (msg.method === "shutdown") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    process.stdin.once("end", () => process.exit(0));
    return;
  }

  if (msg.method === "settings.getAll") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: { values: { agentMcp: true, mcpRoleProfile: "full" } },
    });
    return;
  }

  if (msg.method === "rpc.call") {
    send({ jsonrpc: "2.0", id: msg.id, result: handleRpcCall(msg.params ?? {}) });
    return;
  }

  if (msg.method === "mcp.request") {
    send({ jsonrpc: "2.0", id: msg.id, result: handleMcpRequest(msg.params ?? {}) });
    return;
  }

  send({
    jsonrpc: "2.0",
    id: msg.id,
    error: { code: -32601, message: "Method not found: " + msg.method },
  });
});
`;

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-server-go-");
  tempDirs.push(directory);
  return directory;
};

const writeMockDaemon = (directory: string): SapAdeGoHostLaunchOverride => {
  const scriptPath = NodePath.join(directory, "mock-go-host.mjs");
  NodeFS.writeFileSync(scriptPath, MOCK_GO_DAEMON_SOURCE, "utf8");
  return {
    executable: process.execPath,
    args: [scriptPath],
    initializeTimeoutMs: 5_000,
    shutdownGraceMs: 1_000,
  };
};

const client = (canOperate: boolean) => ({
  sessionId: "session-go-1",
  scopes: new Set<AuthEnvironmentScope>(canOperate ? [AuthOrchestrationOperateScope] : []),
});

interface TestHostOptions {
  readonly authenticated?: boolean;
  readonly canOperate?: boolean;
  readonly projectRoot: string;
  readonly threads?: ReadonlyArray<SapAdeThreadRecord>;
  readonly onLinkTransportJira?: (input: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly worktreePath?: string | undefined;
    readonly transportNumber: string;
    readonly transportText: string;
  }) => void;
  readonly onPostTaskCloseToJira?: (input: {
    readonly threadId?: ThreadId | undefined;
    readonly projectId?: ProjectId | undefined;
    readonly worktreePath?: string | undefined;
    readonly jiraKey: string;
    readonly markdown: string;
  }) => void;
  readonly workspaceEventListeners?: Array<(event: SapAdeWorkspaceDomainEvent) => void>;
}

const makeHost = (options: TestHostOptions): SapAdeHostServicesShape => ({
  mode: "web",
  stateDir: options.projectRoot,
  secretsDir: options.projectRoot,
  authenticateHttp: () =>
    Effect.succeed((options.authenticated ?? true) ? client(options.canOperate ?? true) : null),
  authenticateWsUpgrade: () =>
    Effect.succeed((options.authenticated ?? true) ? client(options.canOperate ?? true) : null),
  resolveMcpSessionToken: () => Effect.succeed(null),
  serverSecretStore: {
    get: () => Effect.succeed(null),
    set: () => Effect.succeed(true),
    remove: () => Effect.succeed(true),
    isAvailable: () => Effect.succeed(true),
  },
  listProjects: () =>
    Effect.succeed([
      {
        id: "project-1" as ProjectId,
        title: "Orders",
        workspaceRoot: options.projectRoot,
        deletedAt: null,
      },
    ]),
  listActiveThreads: () => Effect.succeed(options.threads ?? []),
  findThread: (id) =>
    Effect.succeed((options.threads ?? []).find((candidate) => candidate.id === id) ?? null),
  createGitWorktree: () => Effect.fail(new Error("not used in test")),
  subscribeWorkspaceEvents: (listener) =>
    Effect.sync(() => {
      options.workspaceEventListeners?.push(listener);
    }),
  ...(options.onLinkTransportJira === undefined
    ? {}
    : {
        linkTransportJiraIssue: (input) =>
          Effect.sync(() => {
            options.onLinkTransportJira?.(input);
            return null;
          }),
      }),
  ...(options.onPostTaskCloseToJira === undefined
    ? {}
    : {
        postTaskCloseToJira: (input) =>
          Effect.sync(() => {
            options.onPostTaskCloseToJira?.(input);
            return { posted: true as const, jiraKey: input.jiraKey, commentId: "c-101" };
          }),
      }),
});

const flagsLayer = () => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    tanstackSource: false,
    githubAppClientId: Option.none(),
    sapAde: true,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

const makeGoHandler = (input: {
  readonly host: SapAdeHostServicesShape;
  readonly factory?: SapAdeCoreFactory;
  readonly options?: SapAdeHttpLayerOptions;
  readonly env?: Readonly<Record<string, string | undefined>>;
}) => {
  const baseLayer = makeSapAdeHttpLayer(input.factory, input.options).pipe(
    Layer.provide(flagsLayer()),
    Layer.provide(Layer.succeed(SapAdeHostServices, input.host)),
  );
  const fullLayer =
    input.env === undefined
      ? baseLayer
      : baseLayer.pipe(Layer.provide(Layer.succeed(HostProcess.Environment, input.env)));
  const built = HttpRouter.toWebHandler(fullLayer, { disableLogger: true });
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
): Request =>
  new Request("http://localhost/mcp/sap-ade", {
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
  registerActiveSapAdeMcpBridge(undefined);
  setSapAdeMcpEnabled(true);
  for (const directory of tempDirs.splice(0)) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

describe("SAP ADE HTTP layer (Go host engine)", () => {
  it("never calls JS core factory and never creates state.sqlite or settings.json in go mode", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    let factoryCalls = 0;
    const throwingFactory: SapAdeCoreFactory = () => {
      factoryCalls += 1;
      throw new Error("JS core factory must not be called in go mode");
    };
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({
      host,
      factory: throwingFactory,
      options: { engine: "go", goHost },
    });
    await built.ready();

    const response = await built.handler(new Request("http://localhost/api/sap-ade/health"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toMatchObject({
      ok: true,
      enabled: true,
      goSidecar: { available: true, executable: process.execPath },
    });
    expect(factoryCalls).toBe(0);
    expect(NodeFS.existsSync(NodePath.join(projectRoot, "sap-ade", "state.sqlite"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(projectRoot, "sap-ade", "settings.json"))).toBe(false);
  });

  it("enforces dynamic rpcManifest access, 404 unknown methods, and stateful review envelopes", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);

    const readOnlyHost = makeHost({ projectRoot, canOperate: false });
    const readOnlyBuilt = makeGoHandler({
      host: readOnlyHost,
      options: { engine: "go", goHost },
    });
    await readOnlyBuilt.ready();

    const customRead = await readOnlyBuilt.handler(
      rpcRequest("sap.custom.read", { params: { ping: 1 } }),
    );
    expect(customRead.status).toBe(200);
    expect(await customRead.json()).toEqual({
      ok: true,
      data: { custom: true, echo: { ping: 1 } },
    });

    const forbiddenAttach = await readOnlyBuilt.handler(rpcRequest("sap.attach", {}));
    expect(forbiddenAttach.status).toBe(403);
    expect(await forbiddenAttach.json()).toMatchObject({
      ok: false,
      code: "insufficient_scope",
      requiredScope: AuthOrchestrationOperateScope,
    });

    const omittedCompare = await readOnlyBuilt.handler(rpcRequest("sap.compare", {}));
    expect(omittedCompare.status).toBe(404);
    expect(await omittedCompare.json()).toMatchObject({
      ok: false,
      code: "not_found",
    });

    const operateHost = makeHost({ projectRoot, canOperate: true });
    const operateBuilt = makeGoHandler({
      host: operateHost,
      options: { engine: "go", goHost },
    });
    await operateBuilt.ready();

    const allowedAttach = await operateBuilt.handler(rpcRequest("sap.attach", {}));
    expect(allowedAttach.status).toBe(200);
    expect(await allowedAttach.json()).toEqual({ ok: true, data: { attached: true } });

    const uncertainDiff = await operateBuilt.handler(rpcRequest("sap.diff.refresh", {}));
    expect(uncertainDiff.status).toBe(200);
    expect(await uncertainDiff.json()).toEqual({
      ok: false,
      code: "rpc_error",
      error: "Uncertain SAP state",
      reviewState: "unknown",
    });
  });

  it("runs host post-hooks for sap.context, sap.bindTransport, and host-owned sap.taskClose.postToJira", async () => {
    const projectRoot = makeRoot();
    const worktreeDir = NodePath.join(projectRoot, "wt-jira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = canonicalWorkspacePath(worktreeDir);
    const wsId = workspaceIdForPath(canonicalWt);
    const goHost = writeMockDaemon(projectRoot);

    const linkedTransports: Array<{ transportNumber: string; transportText: string }> = [];
    const postedJira: Array<{ jiraKey: string; markdown: string; threadId?: string }> = [];

    const thread: SapAdeThreadRecord = {
      id: "thread-1" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: "Fix billing",
      branch: "feat/lt-42",
      worktreePath: worktreeDir,
      archivedAt: null,
      deletedAt: null,
      issues: [{ tracker: "jira", displayKey: "LT-42", title: "Billing fix" }],
    };

    const host = makeHost({
      projectRoot,
      threads: [thread],
      onLinkTransportJira: (input) => {
        linkedTransports.push({
          transportNumber: input.transportNumber,
          transportText: input.transportText,
        });
      },
      onPostTaskCloseToJira: (input) => {
        postedJira.push({
          jiraKey: input.jiraKey,
          markdown: input.markdown,
          ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
        });
      },
    });
    const built = makeGoHandler({
      host,
      options: { engine: "go", goHost },
    });
    await built.ready();

    const attachRes = await built.handler(
      rpcRequest("sap.attach", {
        params: { workspaceId: wsId, profileId: "prof-dev-100" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsId,
          threadId: "thread-1",
        },
      }),
    );
    expect(attachRes.status).toBe(200);

    const contextRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceId: wsId, worktreePath: worktreeDir },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsId,
          threadId: "thread-1",
        },
      }),
    );
    expect(contextRes.status).toBe(200);
    const contextBody = (await contextRes.json()) as {
      ok: boolean;
      data?: { issues?: ReadonlyArray<{ displayKey: string }> };
    };
    expect(contextBody.ok).toBe(true);
    expect(contextBody.data?.issues).toEqual([
      { tracker: "jira", displayKey: "LT-42", title: "Billing fix" },
    ]);
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "sap-worktree", "SKILL.md"),
      ),
    ).toBe(true);

    const bindRes = await built.handler(
      rpcRequest("sap.bindTransport", {
        params: { workspaceId: wsId, number: "DEVK900777", text: "LT-42 Billing transport" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsId,
          threadId: "thread-1",
        },
      }),
    );
    expect(bindRes.status).toBe(200);
    expect(linkedTransports).toEqual([
      { transportNumber: "DEVK900777", transportText: "LT-42 Billing transport" },
    ]);

    const outcomeId = NodeCrypto.createHash("sha256").update(JSON.stringify(wsId)).digest("hex");
    const markdown = "## Summary\nTransport DEVK900777 verified.";
    await built.handler(
      rpcRequest("sap.taskClose.seedReceipt", {
        params: { id: outcomeId, markdown },
      }),
    );

    const postJiraRes = await built.handler(
      rpcRequest("sap.taskClose.postToJira", {
        params: { workspaceId: wsId, jiraKey: "LT-42", markdown, confirmed: true },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsId,
          threadId: "thread-1",
        },
      }),
    );
    expect(postJiraRes.status).toBe(200);
    expect(await postJiraRes.json()).toEqual({
      ok: true,
      data: { posted: true, jiraKey: "LT-42", commentId: "c-101" },
    });
    expect(postedJira).toEqual([{ jiraKey: "LT-42", markdown, threadId: "thread-1" }]);

    const stateRes = await built.handler(rpcRequest("sap.test.getState", {}));
    const stateBody = (await stateRes.json()) as {
      ok: boolean;
      data: { receivedRpcMethods: string[] };
    };
    expect(stateBody.data.receivedRpcMethods).toContain("sap.taskClose.get");
    expect(stateBody.data.receivedRpcMethods).not.toContain("sap.taskClose.postToJira");
  });

  it("proxies MCP requests, returns 202 on notifications, and enforces dynamic mcpTools profiles", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({
      host,
      options: { engine: "go", goHost },
    });
    await built.ready();

    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();
    const token = bridge?.token ?? "";

    const fullListRes = await built.handler(
      mcpRequest(token, projectRoot, { jsonrpc: "2.0", id: 1, method: "tools/list" }),
    );
    expect(fullListRes.status).toBe(200);
    const fullList = (await fullListRes.json()) as {
      result?: { tools?: ReadonlyArray<{ name: string }> };
    };
    expect(fullList.result?.tools?.map((entry) => entry.name)).toEqual([
      "sap_dynamic_read",
      "sap_dynamic_write",
    ]);

    const readOnlyListRes = await built.handler(
      mcpRequest(
        token,
        projectRoot,
        { jsonrpc: "2.0", id: 2, method: "tools/list" },
        { "x-sap-ade-mcp-profile": "read-only" },
      ),
    );
    expect(readOnlyListRes.status).toBe(200);
    const readOnlyList = (await readOnlyListRes.json()) as {
      result?: { tools?: ReadonlyArray<{ name: string }> };
    };
    expect(readOnlyList.result?.tools?.map((entry) => entry.name)).toEqual(["sap_dynamic_read"]);

    const allowedReadCall = await built.handler(
      mcpRequest(
        token,
        projectRoot,
        {
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "sap_dynamic_read", arguments: {} },
        },
        { "x-sap-ade-mcp-profile": "read-only", "x-sap-ade-thread-id": "thread-mcp" },
      ),
    );
    expect(allowedReadCall.status).toBe(200);
    const allowedReadBody = (await allowedReadCall.json()) as {
      result?: { content?: ReadonlyArray<{ text: string }> };
    };
    const parsedCall = JSON.parse(allowedReadBody.result?.content?.[0]?.text ?? "{}") as {
      ok?: boolean;
      tool?: string;
      identity?: { worktreeRoot?: string; threadId?: string; roleProfile?: string };
    };
    expect(parsedCall).toMatchObject({
      ok: true,
      tool: "sap_dynamic_read",
      identity: {
        worktreeRoot: canonicalWorkspacePath(projectRoot),
        threadId: "thread-mcp",
        roleProfile: "read-only",
      },
    });

    const deniedWriteCall = await built.handler(
      mcpRequest(
        token,
        projectRoot,
        {
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "sap_dynamic_write", arguments: {} },
        },
        { "x-sap-ade-mcp-profile": "read-only" },
      ),
    );
    expect(deniedWriteCall.status).toBe(200);
    const deniedWriteBody = (await deniedWriteCall.json()) as {
      error?: { code?: number; message?: string };
    };
    expect(deniedWriteBody.error?.code).toBe(-32602);
    expect(deniedWriteBody.error?.message).toContain("sap_dynamic_write");

    const notificationRes = await built.handler(
      mcpRequest(token, projectRoot, { jsonrpc: "2.0", method: "notifications/initialized" }),
    );
    expect(notificationRes.status).toBe(202);
  });

  it("forwards host workspace.changed and workspace.removed events to the Go daemon", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const subscribed = Promise.withResolvers<(event: SapAdeWorkspaceDomainEvent) => void>();
    const host: SapAdeHostServicesShape = {
      ...makeHost({ projectRoot }),
      subscribeWorkspaceEvents: (listener) =>
        Effect.sync(() => {
          subscribed.resolve(listener);
        }),
    };
    const built = makeGoHandler({
      host,
      options: { engine: "go", goHost },
    });
    await built.ready();
    const listener = await subscribed.promise;

    const wtPath = NodePath.join(projectRoot, "wt-events");
    const expectedWsId = workspaceIdForPath(canonicalWorkspacePath(wtPath));
    listener({ type: "workspace.changed", path: wtPath, threadId: "thread-evt" });
    listener({ type: "workspace.removed", path: wtPath, threadId: "thread-evt" });

    const stateRes = await built.handler(rpcRequest("sap.test.getState", {}));
    const stateBody = (await stateRes.json()) as {
      ok: boolean;
      data: {
        receivedWorkspaceEvents: ReadonlyArray<{
          method: string;
          params: Record<string, unknown>;
        }>;
      };
    };
    expect(stateBody.data.receivedWorkspaceEvents).toEqual([
      { method: "workspace.changed", params: { workspaceId: expectedWsId } },
      {
        method: "workspace.removed",
        params: { workspaceId: expectedWsId, workspaceListId: "thread-evt" },
      },
    ]);
  });

  it("selects go mode via SAP_ADE_ENGINE=go env and defaults to js mode when unset", async () => {
    expect(resolveSapAdeEngineMode(undefined, {})).toBe("js");
    expect(resolveSapAdeEngineMode(undefined, { SAP_ADE_ENGINE: "go" })).toBe("go");
    expect(resolveSapAdeEngineMode(undefined, { SAP_ADE_ENGINE: " GO " })).toBe("go");
    expect(resolveSapAdeEngineMode("js", { SAP_ADE_ENGINE: "go" })).toBe("js");
    expect(resolveSapAdeEngineMode("go", { SAP_ADE_ENGINE: "js" })).toBe("go");

    const goRoot = makeRoot();
    const goHost = writeMockDaemon(goRoot);
    let goFactoryCalls = 0;
    const goBuilt = makeGoHandler({
      host: makeHost({ projectRoot: goRoot }),
      factory: () => {
        goFactoryCalls += 1;
        throw new Error("JS core factory should not run when SAP_ADE_ENGINE=go");
      },
      options: { goHost },
      env: { SAP_ADE_ENGINE: "go" },
    });
    await goBuilt.ready();
    expect(goFactoryCalls).toBe(0);
    const goRes = await goBuilt.handler(rpcRequest("sap.custom.read", {}));
    expect(goRes.status).toBe(200);

    const jsRoot = makeRoot();
    let jsFactoryCalls = 0;
    const jsFactory: SapAdeCoreFactory = (coreOptions) => {
      jsFactoryCalls += 1;
      coreOptions.ports.ui.handleRpc("sap.context", async () => ({ data: { engine: "js" } }));
      const instance: SapAdeCoreInstance = {
        ready: Promise.resolve(),
        rpcMethods: ["sap.context"],
        agentMcp: {
          open: async (worktreeRoot) => ({ path: worktreeRoot, workspaceId: "wt", profile: null }),
          call: async () => ({ ok: true }),
          timeoutMs: async () => 50,
        },
        dispose: async () => undefined,
      };
      return instance;
    };
    const jsBuilt = makeGoHandler({
      host: makeHost({ projectRoot: jsRoot }),
      factory: jsFactory,
      env: {},
    });
    await jsBuilt.ready();
    expect(jsFactoryCalls).toBe(1);
    const jsRes = await jsBuilt.handler(rpcRequest("sap.context", {}));
    expect(jsRes.status).toBe(200);
    expect(await jsRes.json()).toEqual({ ok: true, data: { engine: "js" } });
  });

  it("updates cached agentMcp and mcpRoleProfile dynamically on sap.settings.changed", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({ host, options: { engine: "go", goHost } });
    await built.ready();

    expect(isSapAdeMcpEnabled()).toBe(true);
    expect(getActiveSapAdeMcpBridge()?.roleProfile).toBeUndefined();

    const changeRes = await built.handler(
      rpcRequest("sap.test.emitSettingsChanged", {
        params: { key: "mcpRoleProfile", agentMcp: false, mcpRoleProfile: "read-only" },
      }),
    );
    expect(changeRes.status).toBe(200);

    expect(isSapAdeMcpEnabled()).toBe(false);
    expect(getActiveSapAdeMcpBridge()?.roleProfile).toBe("read-only");

    const bridge = getActiveSapAdeMcpBridge();
    const deniedWrite = await built.handler(
      mcpRequest(bridge?.token ?? "", projectRoot, {
        jsonrpc: "2.0",
        id: 50,
        method: "tools/call",
        params: { name: "sap_dynamic_write", arguments: {} },
      }),
    );
    expect(deniedWrite.status).toBe(200);
    expect(await deniedWrite.json()).toMatchObject({
      jsonrpc: "2.0",
      id: 50,
      error: { code: -32602 },
    });

    const restoreRes = await built.handler(
      rpcRequest("sap.test.emitSettingsChanged", {
        params: { key: "agentMcp", agentMcp: true, mcpRoleProfile: "full" },
      }),
    );
    expect(restoreRes.status).toBe(200);
    expect(isSapAdeMcpEnabled()).toBe(true);
    expect(getActiveSapAdeMcpBridge()?.roleProfile).toBeUndefined();
  });

  it("normalizes web workspaceRoot payloads to canonical wt:<hash> for sap.context, sap.attachmentOptions, sap.attach, and repo threads", async () => {
    const projectRoot = makeRoot();
    const worktreeDir = NodePath.join(projectRoot, "wt-sales");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalProject = canonicalWorkspacePath(projectRoot);
    const canonicalWt = canonicalWorkspacePath(worktreeDir);
    const projectWsId = workspaceIdForPath(canonicalProject);
    const wtWsId = workspaceIdForPath(canonicalWt);
    const goHost = writeMockDaemon(projectRoot);

    const threads: SapAdeThreadRecord[] = [
      {
        id: "thread-wt" as ThreadId,
        projectId: "project-1" as ProjectId,
        title: "Sales order fix",
        branch: "feat/sap",
        worktreePath: worktreeDir,
        archivedAt: null,
        deletedAt: null,
        issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales order" }],
      },
      {
        id: "thread-repo" as ThreadId,
        projectId: "project-1" as ProjectId,
        title: "Repo root thread",
        branch: "main",
        worktreePath: null,
        archivedAt: null,
        deletedAt: null,
      },
    ];

    const host = makeHost({ projectRoot, threads });
    const built = makeGoHandler({ host, options: { engine: "go", goHost } });
    await built.ready();

    // 1. Exact web payload for unbound worktree: workspaceRoot path in both params and caller.
    const unboundRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: worktreeDir,
          threadId: "thread-wt",
        },
      }),
    );
    expect(unboundRes.status).toBe(200);
    expect(await unboundRes.json()).toMatchObject({
      ok: true,
      data: {
        workspaceId: wtWsId,
        name: "wt-sales",
        branch: "feat/sap",
      },
    });
    // Unbound context must not materialize SKILL.md prematurely.
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "sap-worktree", "SKILL.md"),
      ),
    ).toBe(false);

    // 2. sap.attachmentOptions accepts raw path or canonical ID once focus matches.
    const optionsRes = await built.handler(
      rpcRequest("sap.attachmentOptions", {
        params: { workspaceId: worktreeDir },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: worktreeDir,
          threadId: "thread-wt",
        },
      }),
    );
    expect(optionsRes.status).toBe(200);
    expect(await optionsRes.json()).toMatchObject({
      ok: true,
      data: [{ id: "prof-dev-100", system: "dev-100", client: "100" }],
    });

    // 3. sap.attach binds the worktree and materializes SKILL.md.
    const attachRes = await built.handler(
      rpcRequest("sap.attach", {
        params: { workspaceId: wtWsId, profileId: "prof-dev-100" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: worktreeDir,
          threadId: "thread-wt",
        },
      }),
    );
    expect(attachRes.status).toBe(200);
    expect(await attachRes.json()).toMatchObject({
      ok: true,
      data: {
        workspaceId: wtWsId,
        profile: { id: "prof-dev-100", system: "dev-100", client: "100" },
        transports: [],
      },
    });
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "sap-worktree", "SKILL.md"),
      ),
    ).toBe(true);

    // 4. Subsequent sap.context with exact web payload returns bound context and linked Jira issues.
    const boundRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-wt" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: worktreeDir,
          threadId: "thread-wt",
        },
      }),
    );
    expect(boundRes.status).toBe(200);
    expect(await boundRes.json()).toMatchObject({
      ok: true,
      data: {
        workspaceId: wtWsId,
        profile: { id: "prof-dev-100", system: "dev-100", client: "100" },
        transports: [],
        issues: [{ tracker: "jira", displayKey: "LT-100", title: "Sales order" }],
      },
    });

    // 5. Thread without separate git-worktree (worktreePath === null) resolves project.workspaceRoot.
    const repoRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-repo" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: projectRoot,
          threadId: "thread-repo",
        },
      }),
    );
    expect(repoRes.status).toBe(200);
    expect(await repoRes.json()).toMatchObject({
      ok: true,
      data: {
        workspaceId: projectWsId,
      },
    });

    // 6. sap.context with params.workspaceRoot only (omitted caller.workspaceId) also resolves.
    const paramsOnlyRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-repo" },
      }),
    );
    expect(paramsOnlyRes.status).toBe(200);
    expect(await paramsOnlyRes.json()).toMatchObject({
      ok: true,
      data: { workspaceId: projectWsId },
    });

    // 7. Mismatched threadId fails closed: caller.workspaceId is stripped before Go sees it.
    const mismatchedContextRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: worktreeDir, threadId: "thread-repo" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: worktreeDir,
          threadId: "thread-repo",
        },
      }),
    );
    expect(mismatchedContextRes.status).toBe(200);
    expect(await mismatchedContextRes.json()).toEqual({
      ok: true,
      data: null,
    });

    const mismatchedAttachRes = await built.handler(
      rpcRequest("sap.attach", {
        params: { workspaceId: wtWsId, profileId: "prof-dev-100" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wtWsId,
          threadId: "thread-repo",
        },
      }),
    );
    expect(mismatchedAttachRes.status).toBe(200);
    expect(await mismatchedAttachRes.json()).toMatchObject({
      ok: false,
      code: "rpc_error",
    });
  });

  it.live(
    "resolves real v0.7.0 sap-ade-sidecar sap.context and sap.attachmentOptions from web workspaceRoot payloads",
    () =>
      Effect.gen(function* () {
        const hostPlatform = yield* HostProcess.Platform;
        const hostArch = yield* HostProcess.Architecture;
        const hostEnv = yield* HostProcess.Environment;
        const realSidecar = resolveSapAdeSidecar({
          platform: hostPlatform,
          arch: hostArch,
          env: hostEnv,
        });
        if (!realSidecar.available) return;

        const projectRoot = makeRoot();
        const worktreeDir = NodePath.join(projectRoot, "wt-real");
        NodeFS.mkdirSync(worktreeDir, { recursive: true });
        const canonicalProject = canonicalWorkspacePath(projectRoot);
        const canonicalWt = canonicalWorkspacePath(worktreeDir);
        const projectWsId = workspaceIdForPath(canonicalProject);
        const wtWsId = workspaceIdForPath(canonicalWt);

        const threads: SapAdeThreadRecord[] = [
          {
            id: "thread-real-wt" as ThreadId,
            projectId: "project-1" as ProjectId,
            title: "Real WT",
            branch: "feat/real",
            worktreePath: worktreeDir,
            archivedAt: null,
            deletedAt: null,
          },
          {
            id: "thread-real-repo" as ThreadId,
            projectId: "project-1" as ProjectId,
            title: "Real Repo",
            branch: "main",
            worktreePath: null,
            archivedAt: null,
            deletedAt: null,
          },
        ];

        const host = makeHost({ projectRoot, threads });
        const built = makeGoHandler({
          host,
          options: {
            engine: "go",
            goHost: { executable: realSidecar.executable },
          },
        });
        yield* Effect.promise(() => built.ready());

        const wtCtxRes = yield* Effect.promise(() =>
          built.handler(
            rpcRequest("sap.context", {
              params: { workspaceRoot: worktreeDir, threadId: "thread-real-wt" },
              caller: {
                surface: "panel",
                contributionId: "sap",
                workspaceId: worktreeDir,
                threadId: "thread-real-wt",
              },
            }),
          ),
        );
        expect(wtCtxRes.status).toBe(200);
        expect(yield* Effect.promise(() => wtCtxRes.json())).toMatchObject({
          ok: true,
          data: {
            workspaceId: wtWsId,
            name: "Real WT",
            branch: "feat/real",
          },
        });

        const repoCtxRes = yield* Effect.promise(() =>
          built.handler(
            rpcRequest("sap.context", {
              params: { workspaceRoot: projectRoot, threadId: "thread-real-repo" },
              caller: {
                surface: "panel",
                contributionId: "sap",
                workspaceId: projectRoot,
                threadId: "thread-real-repo",
              },
            }),
          ),
        );
        expect(repoCtxRes.status).toBe(200);
        expect(yield* Effect.promise(() => repoCtxRes.json())).toMatchObject({
          ok: true,
          data: {
            workspaceId: projectWsId,
            name: "Orders",
          },
        });

        const optionsRes = yield* Effect.promise(() =>
          built.handler(
            rpcRequest("sap.attachmentOptions", {
              params: { workspaceId: wtWsId },
              caller: {
                surface: "panel",
                contributionId: "sap",
                workspaceId: wtWsId,
                threadId: "thread-real-wt",
              },
            }),
          ),
        );
        expect(optionsRes.status).toBe(200);
        expect(yield* Effect.promise(() => optionsRes.json())).toEqual({
          ok: true,
          data: [],
        });

        const mismatchedRes = yield* Effect.promise(() =>
          built.handler(
            rpcRequest("sap.context", {
              params: { workspaceRoot: worktreeDir, threadId: "thread-real-repo" },
              caller: {
                surface: "panel",
                contributionId: "sap",
                workspaceId: worktreeDir,
                threadId: "thread-real-repo",
              },
            }),
          ),
        );
        expect(mismatchedRes.status).toBe(200);
        expect(yield* Effect.promise(() => mismatchedRes.json())).toEqual({
          ok: true,
          data: null,
        });
      }),
  );

  it("reads/saves sap.projectSettings and auto-attaches new worktrees in Go mode with idempotency and detach protection", async () => {
    const projectRoot = makeRoot();
    const wtAuto = NodePath.join(projectRoot, "wt-go-auto");
    const wtDeletedProfile = NodePath.join(projectRoot, "wt-go-missing");
    NodeFS.mkdirSync(wtAuto, { recursive: true });
    NodeFS.mkdirSync(wtDeletedProfile, { recursive: true });

    const canonicalAuto = canonicalWorkspacePath(wtAuto);
    const canonicalMissing = canonicalWorkspacePath(wtDeletedProfile);
    const wsAutoId = workspaceIdForPath(canonicalAuto);

    const goHost = writeMockDaemon(projectRoot);
    const subscribed = Promise.withResolvers<(event: SapAdeWorkspaceDomainEvent) => void>();

    const threads: SapAdeThreadRecord[] = [
      {
        id: "thread-go-auto" as ThreadId,
        projectId: "project-1" as ProjectId,
        title: "Go Auto WT",
        branch: "feat/go-auto",
        worktreePath: canonicalAuto,
        archivedAt: null,
        deletedAt: null,
      },
    ];

    const host: SapAdeHostServicesShape = {
      ...makeHost({
        projectRoot,
        threads,
      }),
      subscribeWorkspaceEvents: (listener) =>
        Effect.sync(() => {
          subscribed.resolve(listener);
        }),
    };
    const built = makeGoHandler({
      host,
      options: { engine: "go", goHost },
    });
    await built.ready();
    const emitWorkspaceEvent = await subscribed.promise;

    // Save project SAP settings via host-owned RPC.
    const setRes = await built.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-go-dev",
          autoAttachWorktrees: true,
        },
      }),
    );
    expect(setRes.status).toBe(200);
    expect(await setRes.json()).toMatchObject({
      ok: true,
      data: {
        projectId: "project-1",
        isSapRepository: true,
        defaultProfileId: "prof-go-dev",
        autoAttachWorktrees: true,
      },
    });
    expect(NodeFS.existsSync(NodePath.join(projectRoot, "sap-ade", "state.sqlite"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(projectRoot, "sap-ade", "settings.json"))).toBe(false);

    const readGoState = async () => {
      const res = await built.handler(rpcRequest("sap.test.getState", {}));
      const json = (await res.json()) as {
        data: {
          receivedRpcMethods: Array<string>;
          attachCalls: Array<{ workspaceId: string; profileId: string }>;
          rejectedAttachCalls: Array<{ workspaceId: string; profileId: string }>;
        };
      };
      return json.data;
    };

    // 1. Enabling auto-attach immediately scans existing unbound worktrees, attaches in Go host, and materializes skill.
    await expect
      .poll(async () => (await readGoState()).attachCalls.length, { timeout: 3000 })
      .toBe(1);
    expect((await readGoState()).attachCalls[0]).toEqual({
      workspaceId: wsAutoId,
      profileId: "prof-go-dev",
    });
    const skillPath = NodePath.join(canonicalAuto, ".agents", "skills", "sap-worktree", "SKILL.md");
    await expect.poll(() => NodeFS.existsSync(skillPath), { timeout: 3000 }).toBe(true);

    // 2. Repeated workspace.changed on already-bound worktree -> inspects sap.context and skips sap.attach.
    const contextCountBeforeRepeat = (await readGoState()).receivedRpcMethods.filter(
      (method) => method === "sap.context",
    ).length;
    emitWorkspaceEvent({
      type: "workspace.changed",
      path: canonicalAuto,
      threadId: "thread-go-auto",
      projectId: "project-1",
    });
    await expect
      .poll(
        async () =>
          (await readGoState()).receivedRpcMethods.filter((method) => method === "sap.context")
            .length,
        { timeout: 3000 },
      )
      .toBeGreaterThan(contextCountBeforeRepeat);
    expect((await readGoState()).attachCalls).toHaveLength(1);

    // 3. Manual detach via sap.settingsDetach -> subsequent workspace.changed must NOT re-attach.
    const detachRes = await built.handler(
      rpcRequest("sap.settingsDetach", {
        params: { workspaceId: wsAutoId, profileId: "prof-go-dev", confirmed: true },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsAutoId,
          threadId: "thread-go-auto",
        },
      }),
    );
    expect(detachRes.status).toBe(200);
    emitWorkspaceEvent({
      type: "workspace.changed",
      path: canonicalAuto,
      threadId: "thread-go-auto",
      projectId: "project-1",
    });

    // 4. Deleted/unavailable profile on a newly created worktree -> attempts attach, receives error cleanly without crashing or recording binding.
    const setDeletedRes = await built.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-deleted",
          autoAttachWorktrees: true,
        },
      }),
    );
    expect(setDeletedRes.status).toBe(200);
    threads.push({
      id: "thread-go-missing" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: "Go Missing WT",
      branch: "feat/go-missing",
      worktreePath: canonicalMissing,
      archivedAt: null,
      deletedAt: null,
    });
    emitWorkspaceEvent({
      type: "workspace.changed",
      path: canonicalMissing,
      threadId: "thread-go-missing",
      projectId: "project-1",
    });
    await expect
      .poll(async () => (await readGoState()).rejectedAttachCalls.length, { timeout: 3000 })
      .toBe(1);
    expect((await readGoState()).attachCalls).toHaveLength(1);
  });

  it("auto-attaches in Go mode via sap.context lazy fallback, ProjectionStore lag retry, symlink root, and passes canonical caller for focusViaCaller", async () => {
    const outer = makeRoot();
    const realProjectRoot = NodePath.join(outer, "archive", "go-sap-repo");
    const linkParent = NodePath.join(outer, "work");
    const symlinkProjectRoot = NodePath.join(linkParent, "go-sap-repo");
    const wtLazy = NodePath.join(outer, "wt-go-lazy");
    const wtDelayed = NodePath.join(outer, "wt-go-delayed");
    NodeFS.mkdirSync(realProjectRoot, { recursive: true });
    NodeFS.mkdirSync(linkParent, { recursive: true });
    NodeFS.symlinkSync(realProjectRoot, symlinkProjectRoot, "dir");
    NodeFS.mkdirSync(wtLazy, { recursive: true });
    NodeFS.mkdirSync(wtDelayed, { recursive: true });

    const canonicalLazy = canonicalWorkspacePath(wtLazy);
    const canonicalDelayed = canonicalWorkspacePath(wtDelayed);
    const wsLazyId = workspaceIdForPath(canonicalLazy);
    const wsDelayedId = workspaceIdForPath(canonicalDelayed);

    const goHost = writeMockDaemon(outer);
    const subscribed = Promise.withResolvers<(event: SapAdeWorkspaceDomainEvent) => void>();
    const threads: SapAdeThreadRecord[] = [];
    let waitingForDelayedProjection = false;
    let delayedSeeded = false;

    const host: SapAdeHostServicesShape = {
      ...makeHost({
        projectRoot: symlinkProjectRoot,
        threads,
      }),
      listActiveThreads: () =>
        Effect.sync(() => {
          const snapshot = [...threads];
          if (waitingForDelayedProjection && !delayedSeeded) {
            delayedSeeded = true;
            threads.push({
              id: "thread-go-delayed" as ThreadId,
              projectId: "project-1" as ProjectId,
              title: "Go Delayed WT",
              branch: "feat/go-delayed",
              worktreePath: canonicalDelayed,
              archivedAt: null,
              deletedAt: null,
            });
          }
          return snapshot;
        }),
      findThread: (id) => Effect.succeed(threads.find((t) => t.id === id) ?? null),
      subscribeWorkspaceEvents: (listener) =>
        Effect.sync(() => {
          subscribed.resolve(listener);
        }),
    };
    const built = makeGoHandler({
      host,
      options: { engine: "go", goHost },
    });
    await built.ready();
    const emitWorkspaceEvent = await subscribed.promise;

    // Save project settings via real canonical path while project uses symlink path.
    const setRes = await built.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          workspaceRoot: realProjectRoot,
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: true,
        },
      }),
    );
    expect(setRes.status).toBe(200);

    const readGoState = async () => {
      const res = await built.handler(rpcRequest("sap.test.getState", {}));
      const json = (await res.json()) as {
        data: {
          receivedRpcCalls: Array<{
            method: string;
            params: Record<string, unknown>;
            caller: Record<string, unknown>;
          }>;
          attachCalls: Array<{ workspaceId: string; profileId: string }>;
        };
      };
      return json.data;
    };

    // 1. sap.context lazy fallback attaches unbound worktree and returns bound context immediately.
    threads.push({
      id: "thread-go-lazy" as ThreadId,
      projectId: "project-1" as ProjectId,
      title: "Go Lazy WT",
      branch: "feat/go-lazy",
      worktreePath: canonicalLazy,
      archivedAt: null,
      deletedAt: null,
    });
    const ctxRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: canonicalLazy, threadId: "thread-go-lazy" },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: canonicalLazy,
          threadId: "thread-go-lazy",
        },
      }),
    );
    expect(ctxRes.status).toBe(200);
    expect(await ctxRes.json()).toMatchObject({
      ok: true,
      data: {
        workspaceId: wsLazyId,
        profile: { id: "prof-dev-100" },
      },
    });
    const lazyAttachRpc = (await readGoState()).receivedRpcCalls.find(
      (call) => call.method === "sap.attach" && call.params.workspaceId === wsLazyId,
    );
    expect(lazyAttachRpc?.caller).toEqual({
      surface: "panel",
      contributionId: "sap",
      workspaceId: wsLazyId,
      threadId: "thread-go-lazy",
    });

    // 2. workspace.changed arrives before ProjectionStore catches up -> retry attaches with canonical caller.
    waitingForDelayedProjection = true;
    emitWorkspaceEvent({
      type: "workspace.changed",
      path: canonicalDelayed,
      threadId: "thread-go-delayed",
      projectId: "project-1",
    });
    await expect
      .poll(async () => (await readGoState()).attachCalls.length, { timeout: 3000 })
      .toBe(2);
    const delayedAttachRpc = (await readGoState()).receivedRpcCalls.find(
      (call) => call.method === "sap.attach" && call.params.workspaceId === wsDelayedId,
    );
    expect(delayedAttachRpc?.caller).toEqual({
      surface: "panel",
      contributionId: "sap",
      workspaceId: wsDelayedId,
      threadId: "thread-go-delayed",
    });
  });
});

it.live("forwards all Go host push notifications over /ws/sap-ade", () =>
  Effect.gen(function* () {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(
            makeSapAdeHttpLayer(undefined, {
              engine: "go",
              goHost,
              wsPingIntervalMs: 60_000,
            }).pipe(
              Layer.provide(flagsLayer()),
              Layer.provide(Layer.succeed(SapAdeHostServices, host)),
            ),
            { disableLogger: true, disableListenLog: true },
          ),
        );
        const server = yield* HttpServer.HttpServer;
        const address = server.address as NetAddress.InetAddress;
        const socketHost = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
        const wsUrl = `ws://${socketHost}:${address.port}/ws/sap-ade`;
        const rpcUrl = `http://${socketHost}:${address.port}/api/sap-ade/rpc/sap.test.emitEvents`;

        const frames: Array<Record<string, unknown>> = [];
        const waiters: Array<(frame: Record<string, unknown>) => void> = [];
        const socket = new WebSocket(wsUrl);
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

        const emitRes = yield* Effect.promise(() =>
          fetch(rpcUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ params: { workspaceId: "wt-ws" } }),
          }),
        );
        expect(emitRes.status).toBe(200);

        const received = new Map<string, Array<Record<string, unknown>>>();
        for (let i = 0; i < 8; i += 1) {
          const frame = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
          expect(frame.type).toBe("event");
          const topic = String(frame.topic);
          const list = received.get(topic) ?? [];
          list.push(frame.payload as Record<string, unknown>);
          received.set(topic, list);
        }

        expect(received.get("sap.operations.progress")?.[0]).toMatchObject({
          workspaceId: "wt-ws",
          planId: "plan-1",
          kind: "operation",
          phase: "step_running",
          state: "submitting",
          stepIndex: 1,
          totalSteps: 2,
          pct: 50,
          objectName: "ZCL_DEMO",
          objectType: "CLAS",
        });
        expect(received.get("sap.notification")?.[0]).toMatchObject({
          title: "SAP Notice",
          body: "Activated cleanly",
          message: "Activated cleanly",
          tone: "success",
        });
        const statusPayloads = received.get("sap.status.changed") ?? [];
        expect(statusPayloads).toHaveLength(3);
        expect(statusPayloads[0]).toMatchObject({
          workspaceId: "wt-ws",
          id: "sap-target",
          visible: true,
          item: { id: "sap-target", visible: true, text: "DEV (100)", tone: "success" },
        });
        expect(statusPayloads[1]).toMatchObject({
          workspaceId: "wt-ws",
          pendingApprovals: 3,
          activeAgentRequests: 1,
          id: "sap-approvals",
          visible: true,
        });
        expect(statusPayloads[2]).toMatchObject({
          workspaceId: "wt-ws",
          id: "agent-mcp",
          visible: false,
          item: { id: "agent-mcp", visible: false, command: "sap.openSettings" },
        });
        expect(received.get("sap.panel.open")?.[0]).toMatchObject({
          panel: "operations",
          workspaceId: "wt-ws",
          threadId: "thread-1",
        });
        expect(received.get("sap.openLocalFile")?.[0]).toMatchObject({
          workspaceId: "wt-ws",
          relativePath: "src/zcl_demo.clas.abap",
          readonly: true,
        });
        expect(received.get("sap.view.opened")?.[0]).toMatchObject({
          workspaceId: "wt-ws",
          viewKind: "diff",
          viewId: "view-1",
          token: "tok-1",
          snapshotPath: "/nonexistent/snapshot.diff",
          document: { title: "Diff Preview" },
        });

        // Deferred editor.openSapView: failed RPC must NOT publish sap.view.opened;
        // successful RPC publishes sap.view.opened only after the RPC settles.
        const deferredUrl = `http://${socketHost}:${address.port}/api/sap-ade/rpc/sap.test.openViewDeferred`;
        const failedViewRes = yield* Effect.promise(() =>
          fetch(deferredUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              params: { workspaceId: "wt-ws", token: "tok-should-not-emit", fail: true },
            }),
          }),
        );
        expect(failedViewRes.status).toBe(200);
        expect(yield* Effect.promise(() => failedViewRes.json())).toMatchObject({
          ok: false,
          code: "rpc_error",
        });

        const okViewRes = yield* Effect.promise(() =>
          fetch(deferredUrl, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              params: { workspaceId: "wt-ws", token: "tok-deferred-ok" },
            }),
          }),
        );
        expect(okViewRes.status).toBe(200);
        expect(yield* Effect.promise(() => okViewRes.json())).toMatchObject({
          ok: true,
          data: { token: "tok-deferred-ok", registered: true },
        });
        const deferredFrame = yield* Effect.promise(next).pipe(Effect.timeout("5 seconds"));
        expect(deferredFrame).toMatchObject({
          type: "event",
          topic: "sap.view.opened",
          payload: {
            workspaceId: "wt-ws",
            viewKind: "diff",
            token: "tok-deferred-ok",
          },
        });

        const closed = Promise.withResolvers<void>();
        socket.addEventListener("close", () => closed.resolve());
        socket.close();
        yield* Effect.promise(() => closed.promise).pipe(Effect.timeout("5 seconds"));
      }),
    );
  }).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

describe("SAP ADE Go host oversized response handling over HTTP", () => {
  it("returns an rpc_error envelope instead of hanging when Go sidecar replies with an oversized frame", async () => {
    const projectRoot = makeRoot();
    const goHost: SapAdeGoHostLaunchOverride = {
      ...writeMockDaemon(projectRoot),
      maxFrameBytes: 2048,
    };
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({ host, options: { engine: "go", goHost } });
    await built.ready();

    const oversizedRes = await built.handler(rpcRequest("sap.test.oversizedResponse", {}));
    expect(oversizedRes.status).toBe(200);
    const oversizedBody = (await oversizedRes.json()) as { ok: boolean; error?: string };
    expect(oversizedBody.ok).toBe(false);
    expect(oversizedBody.error).toContain("FRAME_TOO_LARGE");
  });
});
