// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-error-in-effect-failure, effecttsgo/global-fetch-in-effect -- Integration tests spawn a mock NDJSON Go host daemon and test HTTP/WS/MCP routes.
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
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import { HttpRouter, HttpServer } from "effect/http";
import type * as NetAddress from "effect/net/NetAddress";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";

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
import {
  SAP_ADE_AGENT_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOLS,
  SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS,
} from "./mcpToolCatalog.ts";
import { canonicalWorkspacePath, workspaceIdForPath } from "./ports/workspaceT3.ts";
import {
  isMaterializableSapContextWorkspace,
  isMaterializableWorkspace,
  makeSapAdeHttpLayer,
  resolveSapAdeEngineMode,
  type SapAdeGoHostLaunchOverride,
  type SapAdeHttpLayerOptions,
} from "./server.ts";
import { resolveSapAdeSidecar } from "./sidecarPath.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";
import { skipWhenSidecarUnavailable } from "./testing/sidecarRequirement.ts";

const MOCK_GO_DAEMON_SOURCE = `
import * as readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const receivedRpcMethods = [];
const receivedRpcCalls = [];
const receivedWorkspaceEvents = [];
const receivedMcpCalls = [];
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
const initMcpTools = __MOCK_GO_INIT_MCP_TOOLS__;
const listMcpTools = __MOCK_GO_LIST_MCP_TOOLS__;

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
    if (rpcParams.mockBoundWorkspace && typeof rpcParams.mockBoundWorkspace === "object") {
      return { ok: true, data: rpcParams.mockBoundWorkspace };
    }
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
  if (method === "sap.publications.history") {
    return {
      ok: true,
      data: {
        workspaceId: rpcParams.workspaceId ?? "wt-1",
        worktreeName: "wt-jira",
        branch: "feat/lt-42",
        system: "DEV",
        client: "100",
        summary: {
          publishedCount: 1,
          errorCount: 0,
          rejectedCount: 0,
          objectCount: 1,
          objects: [],
          transports: [],
          markdown: "## Summary",
        },
        entries: [],
      },
    };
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
        result: { tools: listMcpTools },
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
          { method: "sap.publications.history", access: "read-only", stateful: false },
          { method: "sap.taskClose.prepare", access: "operate", stateful: false },
          { method: "sap.taskClose.get", access: "read-only", stateful: false },
          { method: "sap.test.emitEvents", access: "operate", stateful: false },
          { method: "sap.test.emitSettingsChanged", access: "operate", stateful: false },
          { method: "sap.test.openViewDeferred", access: "operate", stateful: false },
          { method: "sap.test.oversizedResponse", access: "read-only", stateful: false },
          { method: "sap.test.getState", access: "read-only", stateful: false },
        ],
        mcpTools: initMcpTools,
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

const runGit = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

let gitTemplateDir = "";

beforeAll(() => {
  gitTemplateDir = makeTestTempDir("sap-ade-server-go-git-template-");
  runGit(gitTemplateDir, ["init", "-b", "main"]);
  runGit(gitTemplateDir, ["config", "user.email", "test@example.com"]);
  runGit(gitTemplateDir, ["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(gitTemplateDir, ".gitignore"), "node_modules/\n", "utf8");
  NodeFS.writeFileSync(NodePath.join(gitTemplateDir, "README.md"), "# Test Repo\n", "utf8");
  runGit(gitTemplateDir, ["add", "."]);
  runGit(gitTemplateDir, ["commit", "-m", "initial"]);
});

afterAll(() => {
  if (gitTemplateDir) {
    NodeFS.rmSync(gitTemplateDir, { recursive: true, force: true });
  }
});

const initGitRepo = (dir: string): void => {
  NodeFS.cpSync(gitTemplateDir, dir, { recursive: true, force: true });
};

const tempDirs: string[] = [];
const disposers: Array<() => Promise<void>> = [];

const makeRoot = (): string => {
  const directory = makeTestTempDir("sap-ade-server-go-");
  tempDirs.push(directory);
  return directory;
};

const writeMockDaemon = (
  directory: string,
  mcpOverride?: {
    readonly initTools?: ReadonlyArray<unknown>;
    readonly listTools?: ReadonlyArray<unknown>;
  },
): SapAdeGoHostLaunchOverride => {
  const scriptPath = NodePath.join(directory, "mock-go-host.mjs");
  const source = MOCK_GO_DAEMON_SOURCE.replace(
    "__MOCK_GO_INIT_MCP_TOOLS__",
    mcpOverride?.initTools === undefined ? "dynamicTools" : JSON.stringify(mcpOverride.initTools),
  ).replace(
    "__MOCK_GO_LIST_MCP_TOOLS__",
    mcpOverride?.listTools === undefined ? "dynamicTools" : JSON.stringify(mcpOverride.listTools),
  );
  NodeFS.writeFileSync(scriptPath, source, "utf8");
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
});

const flagsLayer = () => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    homeWidgets: false,
    githubAppClientId: Option.none(),
    sapAde: true,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

const makeGoHandler = (input: {
  readonly host: SapAdeHostServicesShape;
  readonly options?: SapAdeHttpLayerOptions;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly logger?: Logger.Logger<unknown, void>;
}) => {
  const baseLayer = makeSapAdeHttpLayer(input.options).pipe(
    Layer.provide(flagsLayer()),
    Layer.provide(Layer.succeed(SapAdeHostServices, input.host)),
  );
  const envLayer =
    input.env === undefined
      ? baseLayer
      : baseLayer.pipe(Layer.provide(Layer.succeed(HostProcess.Environment, input.env)));
  const fullLayer =
    input.logger === undefined
      ? envLayer
      : envLayer.pipe(Layer.provide(Logger.layer([input.logger])));
  const built = HttpRouter.toWebHandler(fullLayer, { disableLogger: input.logger === undefined });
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
  it("always runs on the Go engine and never creates legacy state.sqlite or settings.json", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({
      host,
      options: { goHost },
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
    expect(NodeFS.existsSync(NodePath.join(projectRoot, "sap-ade", "state.sqlite"))).toBe(false);
    expect(NodeFS.existsSync(NodePath.join(projectRoot, "sap-ade", "settings.json"))).toBe(false);
  });

  it("enforces dynamic rpcManifest access, 404 unknown methods, and stateful review envelopes", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);

    const readOnlyHost = makeHost({ projectRoot, canOperate: false });
    const readOnlyBuilt = makeGoHandler({
      host: readOnlyHost,
      options: { goHost },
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
      options: { goHost },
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

  it("runs host post-hooks for sap.context and sap.bindTransport, serves sap.publications.history, and rejects legacy sap.taskClose.* with 404", async () => {
    const projectRoot = makeRoot();
    const worktreeDir = NodePath.join(projectRoot, "wt-jira");
    NodeFS.mkdirSync(worktreeDir, { recursive: true });
    const canonicalWt = canonicalWorkspacePath(worktreeDir);
    const wsId = workspaceIdForPath(canonicalWt);
    const goHost = writeMockDaemon(projectRoot);

    const linkedTransports: Array<{ transportNumber: string; transportText: string }> = [];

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
    });
    const built = makeGoHandler({
      host,
      options: { goHost },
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
        NodePath.join(worktreeDir, ".agents", "skills", "takt-worktree", "SKILL.md"),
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

    const historyRes = await built.handler(
      rpcRequest("sap.publications.history", {
        params: { workspaceId: wsId },
        caller: {
          surface: "panel",
          contributionId: "sap",
          workspaceId: wsId,
          threadId: "thread-1",
        },
      }),
    );
    expect(historyRes.status).toBe(200);
    const historyBody = (await historyRes.json()) as {
      ok: boolean;
      data?: { workspaceId: string; summary: { publishedCount: number } };
    };
    expect(historyBody.ok).toBe(true);
    expect(historyBody.data?.summary.publishedCount).toBe(1);

    for (const removedMethod of [
      "sap.taskClose.prepare",
      "sap.taskClose.confirm",
      "sap.taskClose.list",
      "sap.taskClose.get",
      "sap.taskClose.postToJira",
    ]) {
      const removedRes = await built.handler(
        rpcRequest(removedMethod, {
          params: { workspaceId: wsId },
        }),
      );
      expect(removedRes.status).toBe(404);
    }

    const stateRes = await built.handler(rpcRequest("sap.test.getState", {}));
    const stateBody = (await stateRes.json()) as {
      ok: boolean;
      data: { receivedRpcMethods: string[] };
    };
    expect(stateBody.data.receivedRpcMethods).toContain("sap.publications.history");
    expect(stateBody.data.receivedRpcMethods).not.toContain("sap.taskClose.prepare");
    expect(stateBody.data.receivedRpcMethods).not.toContain("sap.taskClose.get");
    expect(stateBody.data.receivedRpcMethods).not.toContain("sap.taskClose.postToJira");
  });

  it("proxies MCP requests, returns 202 on notifications, and enforces dynamic mcpTools profiles", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({
      host,
      options: { goHost },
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

  it("enforces all 4 role profiles for dynamic passthrough tools when Go initialize.mcpTools only reports the 26 static tools", async () => {
    const projectRoot = makeRoot();
    const passthroughTools = SAP_ADE_PASSTHROUGH_TOOLS.map((name) => ({
      name,
      description: `Dynamic passthrough tool ${name}`,
      inputSchema: { type: "object", properties: {} },
      annotations: SAP_ADE_PASSTHROUGH_TOOL_ANNOTATIONS[name],
    }));
    const goHost = writeMockDaemon(projectRoot, {
      initTools: SAP_ADE_AGENT_TOOLS,
      listTools: [...SAP_ADE_AGENT_TOOLS, ...passthroughTools],
    });
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({
      host,
      options: { goHost },
    });
    await built.ready();

    const bridge = getActiveSapAdeMcpBridge();
    expect(bridge).toBeDefined();
    const token = bridge?.token ?? "";

    const postMcp = async (body: Record<string, unknown>, profile?: string) => {
      const response = await built.handler(
        mcpRequest(
          token,
          projectRoot,
          body,
          profile === undefined ? {} : { "x-sap-ade-mcp-profile": profile },
        ),
      );
      expect(response.status).toBe(200);
      return (await response.json()) as {
        readonly result?: {
          readonly tools?: ReadonlyArray<{ readonly name: string }>;
          readonly content?: ReadonlyArray<{ readonly text: string }>;
        };
        readonly error?: { readonly code?: number; readonly message?: string };
      };
    };

    // tools/list filtering across full, read-only, abap-author, cts-ops
    const fullList = await postMcp({ jsonrpc: "2.0", id: 1, method: "tools/list" }, "full");
    expect(fullList.result?.tools).toHaveLength(63);

    const readOnlyList = await postMcp(
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      "read-only",
    );
    const readOnlyNames = new Set(readOnlyList.result?.tools?.map((entry) => entry.name) ?? []);
    expect(readOnlyNames.size).toBe(51);
    expect(readOnlyNames.has("sap_context_pack")).toBe(true);
    expect(readOnlyNames.has("sap_report_bug")).toBe(true);
    expect(readOnlyNames.has("sap_list_dumps")).toBe(true);
    expect(readOnlyNames.has("state_get")).toBe(true);
    expect(readOnlyNames.has("state_history")).toBe(true);
    expect(readOnlyNames.has("state_cas")).toBe(false);
    expect(readOnlyNames.has("sap_call_abap")).toBe(false);
    expect(readOnlyNames.has("sap_execute_function_module")).toBe(false);

    const authorList = await postMcp(
      { jsonrpc: "2.0", id: 3, method: "tools/list" },
      "abap-author",
    );
    expect(authorList.result?.tools).toHaveLength(58);

    const ctsList = await postMcp({ jsonrpc: "2.0", id: 4, method: "tools/list" }, "cts-ops");
    const ctsNames = new Set(ctsList.result?.tools?.map((entry) => entry.name) ?? []);
    expect(ctsNames.size).toBe(22);
    expect(ctsNames.has("sap_system_info")).toBe(true);
    expect(ctsNames.has("sap_transport_import_history")).toBe(true);
    expect(ctsNames.has("sap_get_object_versions")).toBe(true);
    expect(ctsNames.has("sap_get_object_diff")).toBe(true);
    expect(ctsNames.has("sap_list_dumps")).toBe(false);
    expect(ctsNames.has("sap_call_abap")).toBe(false);
    expect(ctsNames.has("sap_execute_function_module")).toBe(false);

    // Allowed passthrough tools/call forwards to Go sidecar with roleProfile
    const readOnlyDumps = await postMcp(
      {
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "sap_list_dumps", arguments: {} },
      },
      "read-only",
    );
    expect(JSON.parse(readOnlyDumps.result?.content?.[0]?.text ?? "{}")).toMatchObject({
      ok: true,
      tool: "sap_list_dumps",
      identity: { roleProfile: "read-only" },
    });

    const authorCallAbap = await postMcp(
      {
        jsonrpc: "2.0",
        id: 6,
        method: "tools/call",
        params: { name: "sap_call_abap", arguments: {} },
      },
      "abap-author",
    );
    expect(JSON.parse(authorCallAbap.result?.content?.[0]?.text ?? "{}")).toMatchObject({
      ok: true,
      tool: "sap_call_abap",
      identity: { roleProfile: "abap-author" },
    });

    const ctsImportHistory = await postMcp(
      {
        jsonrpc: "2.0",
        id: 7,
        method: "tools/call",
        params: { name: "sap_transport_import_history", arguments: {} },
      },
      "cts-ops",
    );
    expect(JSON.parse(ctsImportHistory.result?.content?.[0]?.text ?? "{}")).toMatchObject({
      ok: true,
      tool: "sap_transport_import_history",
      identity: { roleProfile: "cts-ops" },
    });

    // Disallowed passthrough tools/call is rejected before reaching Go sidecar
    for (const [profile, toolName] of [
      ["read-only", "sap_call_abap"],
      ["read-only", "sap_execute_function_module"],
      ["cts-ops", "sap_call_abap"],
      ["cts-ops", "sap_execute_function_module"],
      ["cts-ops", "sap_list_dumps"],
    ] as const) {
      const denied = await postMcp(
        {
          jsonrpc: "2.0",
          id: 8,
          method: "tools/call",
          params: { name: toolName, arguments: {} },
        },
        profile,
      );
      expect(denied.error?.code, `${profile} should block ${toolName}`).toBe(-32602);
      expect(denied.error?.message).toContain(toolName);
    }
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
      options: { goHost },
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

  it("always resolves go mode, ignores SAP_ADE_ENGINE=go without warnings, and warns on legacy SAP_ADE_ENGINE=js while still running Go", async () => {
    expect(resolveSapAdeEngineMode()).toBe("go");
    expect(resolveSapAdeEngineMode({})).toBe("go");
    expect(resolveSapAdeEngineMode({ SAP_ADE_ENGINE: "go" })).toBe("go");
    expect(resolveSapAdeEngineMode({ SAP_ADE_ENGINE: " GO " })).toBe("go");
    expect(resolveSapAdeEngineMode({ SAP_ADE_ENGINE: "js" })).toBe("go");

    const goWarnings: string[] = [];
    const goRoot = makeRoot();
    const goHost = writeMockDaemon(goRoot);
    const goBuilt = makeGoHandler({
      host: makeHost({ projectRoot: goRoot }),
      options: { goHost },
      env: { SAP_ADE_ENGINE: "go" },
      logger: Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") goWarnings.push(String(message));
      }),
    });
    await goBuilt.ready();
    expect(goWarnings.filter((msg) => msg.includes("SAP_ADE_ENGINE"))).toEqual([]);
    const goRes = await goBuilt.handler(rpcRequest("sap.custom.read", {}));
    expect(goRes.status).toBe(200);

    const legacyWarnings: string[] = [];
    const legacyRoot = makeRoot();
    const legacyGoHost = writeMockDaemon(legacyRoot);
    const legacyBuilt = makeGoHandler({
      host: makeHost({ projectRoot: legacyRoot }),
      options: { goHost: legacyGoHost },
      env: { SAP_ADE_ENGINE: "js" },
      logger: Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") legacyWarnings.push(String(message));
      }),
    });
    await legacyBuilt.ready();
    expect(
      legacyWarnings.some((msg) => msg.includes("SAP_ADE_ENGINE=js") && msg.includes("v0.8.0")),
    ).toBe(true);
    const legacyRes = await legacyBuilt.handler(rpcRequest("sap.custom.read", {}));
    expect(legacyRes.status).toBe(200);
    expect(await legacyRes.json()).toEqual({ ok: true, data: { custom: true, echo: {} } });
  });

  it("materializes the Antigravity subagent MCP plugin on startup and follows agentMcp toggles", async () => {
    const projectRoot = makeRoot();
    const profile = NodePath.join(projectRoot, "providers", "antigravity", "profile-hash");
    NodeFS.mkdirSync(NodePath.join(profile, "config"), { recursive: true, mode: 0o700 });
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({ host, options: { goHost } });
    await built.ready();

    const pluginConfigPath = NodePath.join(
      profile,
      "config",
      "plugins",
      "sap-ade",
      "mcp_config.json",
    );
    const readToken = (): unknown =>
      (
        JSON.parse(NodeFS.readFileSync(pluginConfigPath, "utf8")) as {
          mcpServers?: Record<string, { env?: Record<string, string> }>;
        }
      ).mcpServers?.["sap-ade"]?.env?.SAP_ADE_MCP_TOKEN;
    expect(readToken()).toBe(getActiveSapAdeMcpBridge()?.token);

    const disableRes = await built.handler(
      rpcRequest("sap.test.emitSettingsChanged", {
        params: { key: "agentMcp", agentMcp: false },
      }),
    );
    expect(disableRes.status).toBe(200);
    expect(isSapAdeMcpEnabled()).toBe(false);
    expect(NodeFS.existsSync(pluginConfigPath)).toBe(false);

    const enableRes = await built.handler(
      rpcRequest("sap.test.emitSettingsChanged", {
        params: { key: "agentMcp", agentMcp: true },
      }),
    );
    expect(enableRes.status).toBe(200);
    expect(isSapAdeMcpEnabled()).toBe(true);
    expect(readToken()).toBe(getActiveSapAdeMcpBridge()?.token);
  });

  it("updates cached agentMcp and mcpRoleProfile dynamically on sap.settings.changed", async () => {
    const projectRoot = makeRoot();
    const goHost = writeMockDaemon(projectRoot);
    const host = makeHost({ projectRoot });
    const built = makeGoHandler({ host, options: { goHost } });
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
    const built = makeGoHandler({ host, options: { goHost } });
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
    // Unbound context must not materialize managed skills prematurely.
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "takt-worktree", "SKILL.md"),
      ),
    ).toBe(false);
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "takt-abap-coding", "SKILL.md"),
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
    const abapSkillPath = NodePath.join(
      worktreeDir,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    expect(
      NodeFS.existsSync(
        NodePath.join(worktreeDir, ".agents", "skills", "takt-worktree", "SKILL.md"),
      ),
    ).toBe(true);
    expect(NodeFS.existsSync(abapSkillPath)).toBe(true);
    expect(
      NodeFS.existsSync(
        NodePath.join(
          worktreeDir,
          ".agents",
          "skills",
          "takt-abap-coding",
          "references",
          "naming.md",
        ),
      ),
    ).toBe(true);

    // 4. Subsequent sap.context with exact web payload returns bound context, linked Jira issues,
    //    and heals missing managed skills on already-bound worktrees.
    NodeFS.unlinkSync(abapSkillPath);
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
    expect(NodeFS.existsSync(abapSkillPath)).toBe(true);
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
        if (skipWhenSidecarUnavailable(realSidecar.available)) return;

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
      options: { goHost },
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
    const skillPath = NodePath.join(
      canonicalAuto,
      ".agents",
      "skills",
      "takt-worktree",
      "SKILL.md",
    );
    const abapAutoSkillPath = NodePath.join(
      canonicalAuto,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    await expect.poll(() => NodeFS.existsSync(skillPath), { timeout: 3000 }).toBe(true);
    await expect.poll(() => NodeFS.existsSync(abapAutoSkillPath), { timeout: 3000 }).toBe(true);

    // 2. Repeated workspace.changed on already-bound worktree -> inspects sap.context, skips sap.attach,
    //    and migrates/restores missing takt-abap-coding managed skill.
    NodeFS.unlinkSync(abapAutoSkillPath);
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
    await expect.poll(() => NodeFS.existsSync(abapAutoSkillPath), { timeout: 3000 }).toBe(true);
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
      options: { goHost },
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

  it("materializes managed skills on manual attach and bound context for local repo threads without auto-attaching or leaking on unbound/detached/non-local workspaces", async () => {
    const stateDir = makeRoot();
    const projectRoot = makeRoot();
    initGitRepo(projectRoot);
    const canonicalProject = canonicalWorkspacePath(projectRoot);
    const projectWsId = workspaceIdForPath(canonicalProject);
    const goHost = writeMockDaemon(stateDir);

    const threads: SapAdeThreadRecord[] = [
      {
        id: "thread-local-repo" as ThreadId,
        projectId: "project-1" as ProjectId,
        title: "Local repo thread",
        branch: "main",
        worktreePath: null,
        archivedAt: null,
        deletedAt: null,
      },
    ];

    const host: SapAdeHostServicesShape = {
      ...makeHost({ projectRoot, threads }),
      stateDir,
      secretsDir: stateDir,
    };
    const built = makeGoHandler({ host, options: { goHost } });
    await built.ready();

    const worktreeSkillPath = NodePath.join(
      canonicalProject,
      ".agents",
      "skills",
      "takt-worktree",
      "SKILL.md",
    );
    const abapSkillPath = NodePath.join(
      canonicalProject,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    const abapNamingPath = NodePath.join(
      canonicalProject,
      ".agents",
      "skills",
      "takt-abap-coding",
      "references",
      "naming.md",
    );
    const repoCaller = {
      surface: "panel",
      contributionId: "sap",
      workspaceId: projectRoot,
      threadId: "thread-local-repo",
    };

    // 1. Even with autoAttachWorktrees enabled, repo workspaces (kind: "repo") are not auto-attached
    //    and unbound sap.context does not materialize skills.
    const setRes = await built.handler(
      rpcRequest("sap.projectSettings.set", {
        params: {
          projectId: "project-1",
          isSapRepository: true,
          defaultProfileId: "prof-dev-100",
          autoAttachWorktrees: true,
        },
      }),
    );
    expect(setRes.status).toBe(200);

    const unboundRes = await built.handler(
      rpcRequest("sap.context", {
        params: {
          workspaceRoot: projectRoot,
          projectId: "project-1",
          threadId: "thread-local-repo",
        },
        caller: repoCaller,
      }),
    );
    expect(unboundRes.status).toBe(200);
    expect(await unboundRes.json()).toMatchObject({
      ok: true,
      data: { workspaceId: projectWsId },
    });
    expect(NodeFS.existsSync(worktreeSkillPath)).toBe(false);
    expect(NodeFS.existsSync(abapSkillPath)).toBe(false);
    const stateAfterUnbound = (await (
      await built.handler(rpcRequest("sap.test.getState", {}))
    ).json()) as { data: { attachCalls: Array<unknown> } };
    expect(stateAfterUnbound.data.attachCalls).toHaveLength(0);
    expect(runGit(canonicalProject, ["status", "--porcelain"])).toBe("");

    // 2. Manual sap.attach on kind: "repo" materializes both managed skills cleanly without dirtying git status.
    const attachRes = await built.handler(
      rpcRequest("sap.attach", {
        params: { workspaceId: projectWsId, profileId: "prof-dev-100" },
        caller: repoCaller,
      }),
    );
    expect(attachRes.status).toBe(200);
    expect(await attachRes.json()).toMatchObject({
      ok: true,
      data: {
        attached: true,
        workspaceId: projectWsId,
        profile: { id: "prof-dev-100" },
      },
    });
    expect(NodeFS.existsSync(worktreeSkillPath)).toBe(true);
    expect(NodeFS.existsSync(abapSkillPath)).toBe(true);
    expect(NodeFS.existsSync(abapNamingPath)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(canonicalProject, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(canonicalProject, ["status", "--porcelain"])).toBe("");

    // 3. Bound sap.context on kind: "repo" heals deleted managed skill files.
    NodeFS.unlinkSync(worktreeSkillPath);
    NodeFS.unlinkSync(abapSkillPath);
    NodeFS.unlinkSync(abapNamingPath);
    const boundRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-local-repo" },
        caller: repoCaller,
      }),
    );
    expect(boundRes.status).toBe(200);
    expect(NodeFS.existsSync(worktreeSkillPath)).toBe(true);
    expect(NodeFS.existsSync(abapSkillPath)).toBe(true);
    expect(NodeFS.existsSync(abapNamingPath)).toBe(true);
    expect(runGit(canonicalProject, ["status", "--porcelain"])).toBe("");

    // 4. Detached sap.context (after sap.settingsDetach or detached: true) does not re-materialize deleted skills.
    NodeFS.unlinkSync(worktreeSkillPath);
    NodeFS.unlinkSync(abapSkillPath);
    NodeFS.unlinkSync(abapNamingPath);
    const detachRes = await built.handler(
      rpcRequest("sap.settingsDetach", {
        params: { workspaceId: projectWsId, profileId: "prof-dev-100", confirmed: true },
        caller: repoCaller,
      }),
    );
    expect(detachRes.status).toBe(200);
    const detachedRes = await built.handler(
      rpcRequest("sap.context", {
        params: { workspaceRoot: projectRoot, threadId: "thread-local-repo" },
        caller: repoCaller,
      }),
    );
    expect(detachedRes.status).toBe(200);
    expect(await detachedRes.json()).toMatchObject({
      ok: true,
      data: { workspaceId: projectWsId, detached: true },
    });
    expect(NodeFS.existsSync(worktreeSkillPath)).toBe(false);
    expect(NodeFS.existsSync(abapSkillPath)).toBe(false);
    expect(NodeFS.existsSync(abapNamingPath)).toBe(false);

    const explicitDetachedRes = await built.handler(
      rpcRequest("sap.context", {
        params: {
          mockBoundWorkspace: {
            workspaceId: projectWsId,
            detached: true,
            profile: { id: "prof-dev-100", system: "dev-100", client: "100" },
            workspace: {
              id: projectWsId,
              path: canonicalProject,
              kind: "repo",
              hostId: "local",
            },
          },
        },
        caller: repoCaller,
      }),
    );
    expect(explicitDetachedRes.status).toBe(200);
    expect(NodeFS.existsSync(worktreeSkillPath)).toBe(false);
    expect(NodeFS.existsSync(abapSkillPath)).toBe(false);
    expect(NodeFS.existsSync(abapNamingPath)).toBe(false);

    // 5. Non-materializable workspace payloads in sap.context never materialize skills on disk,
    //    while a local repo control payload via the same path does materialize cleanly.
    const positiveControlDir = makeRoot();
    initGitRepo(positiveControlDir);
    const positiveRes = await built.handler(
      rpcRequest("sap.context", {
        params: {
          mockBoundWorkspace: {
            workspaceId: "wt:local-repo-control",
            bound: true,
            profile: { id: "prof-dev-100", system: "dev-100", client: "100" },
            workspace: {
              id: "wt:local-repo-control",
              path: positiveControlDir,
              kind: "repo",
              hostId: "local",
            },
          },
        },
      }),
    );
    expect(positiveRes.status).toBe(200);
    expect(
      NodeFS.existsSync(
        NodePath.join(positiveControlDir, ".agents", "skills", "takt-worktree", "SKILL.md"),
      ),
    ).toBe(true);
    expect(
      NodeFS.existsSync(
        NodePath.join(positiveControlDir, ".agents", "skills", "takt-abap-coding", "SKILL.md"),
      ),
    ).toBe(true);
    expect(runGit(positiveControlDir, ["status", "--porcelain"])).toBe("");

    const nonMaterializableCases = [
      { kind: "remote", hostId: "local" },
      { kind: "folder", hostId: "local" },
      { kind: "repo", hostId: "ssh-host" },
      { kind: "worktree", hostId: "ssh-host" },
    ] as const;

    for (const [index, entry] of nonMaterializableCases.entries()) {
      const targetDir = makeRoot();
      initGitRepo(targetDir);
      const mockWsId = `wt:non-materializable-${index}`;
      const res = await built.handler(
        rpcRequest("sap.context", {
          params: {
            mockBoundWorkspace: {
              workspaceId: mockWsId,
              bound: true,
              profile: { id: "prof-dev-100", system: "dev-100", client: "100" },
              workspace: {
                id: mockWsId,
                path: targetDir,
                kind: entry.kind,
                hostId: entry.hostId,
              },
            },
          },
        }),
      );
      expect(res.status).toBe(200);
      expect(NodeFS.existsSync(NodePath.join(targetDir, ".agents"))).toBe(false);
    }
  });

  it("enforces local worktree/repo guard and prioritizes host catalog ws over workspaceData", () => {
    expect(isMaterializableWorkspace({ kind: "worktree", hostId: "local" })).toBe(true);
    expect(isMaterializableWorkspace({ kind: "repo", hostId: "local" })).toBe(true);
    expect(isMaterializableWorkspace({ kind: "worktree" })).toBe(true);
    expect(isMaterializableWorkspace({ kind: "repo" })).toBe(true);

    expect(isMaterializableWorkspace({ kind: "remote", hostId: "local" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "folder", hostId: "local" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "unknown", hostId: "local" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "repo", hostId: "ssh-host" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "worktree", hostId: "ssh-host" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "worktree", hostId: "wsl" })).toBe(false);
    expect(isMaterializableWorkspace({ kind: "repo", hostId: "" })).toBe(false);
    expect(isMaterializableWorkspace(null)).toBe(false);
    expect(isMaterializableWorkspace(undefined)).toBe(false);

    // When host catalog ws is non-materializable, workspaceData.kind === "worktree" cannot bypass it.
    expect(
      isMaterializableSapContextWorkspace(
        { kind: "remote", hostId: "local" },
        { kind: "worktree", hostId: "local" },
      ),
    ).toBe(false);
    expect(
      isMaterializableSapContextWorkspace(
        { kind: "worktree", hostId: "ssh-host" },
        { kind: "worktree", hostId: "local" },
      ),
    ).toBe(false);
    expect(
      isMaterializableSapContextWorkspace(
        { kind: "folder", hostId: "local" },
        { kind: "worktree", hostId: "local" },
      ),
    ).toBe(false);

    // Local host catalog ws succeeds; null ws falls back to workspaceData validation.
    expect(
      isMaterializableSapContextWorkspace(
        { kind: "repo", hostId: "local" },
        { kind: "remote", hostId: "ssh-host" },
      ),
    ).toBe(true);
    expect(isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: "local" })).toBe(true);
    expect(isMaterializableSapContextWorkspace(null, { kind: "remote", hostId: "local" })).toBe(
      false,
    );
    expect(isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: "ssh-host" })).toBe(
      false,
    );
    expect(isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: null })).toBe(false);
    expect(isMaterializableSapContextWorkspace(null, { kind: "repo", hostId: 123 })).toBe(false);
    expect(isMaterializableSapContextWorkspace(null, null)).toBe(false);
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
            makeSapAdeHttpLayer({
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
    const built = makeGoHandler({ host, options: { goHost } });
    await built.ready();

    const oversizedRes = await built.handler(rpcRequest("sap.test.oversizedResponse", {}));
    expect(oversizedRes.status).toBe(200);
    const oversizedBody = (await oversizedRes.json()) as { ok: boolean; error?: string };
    expect(oversizedBody.ok).toBe(false);
    expect(oversizedBody.error).toContain("FRAME_TOO_LARGE");
  });
});
