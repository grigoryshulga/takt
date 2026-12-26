// oxlint-disable effecttsgo/node-builtin-import -- Shared test harness for adapter HTTP/WS/MCP integration tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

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
import { HttpRouter } from "effect/http";

import {
  SapAdeHostServices,
  type SapAdeHostServicesShape,
  type SapAdeThreadRecord,
  type SapAdeWorkspaceDomainEvent,
} from "../hostServices.ts";
import { SAP_ADE_AGENT_TOOLS } from "../mcpToolCatalog.ts";
import {
  makeSapAdeHttpLayer,
  type SapAdeGoHostLaunchOverride,
  type SapAdeHttpLayerOptions,
} from "../server.ts";
import { makeTestTempDir } from "./tempDir.ts";

const MOCK_GO_HOST_SOURCE = `
import * as readline from "node:readline";
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
const cfg = __MOCK_CONFIG__;
const state = {
  receivedRpcMethods: [],
  receivedRpcCalls: [],
  receivedWorkspaceEvents: [],
  receivedMcpCalls: [],
  attachCalls: [],
  rejectedAttachCalls: [],
};
const boundWorkspaces = new Map();
const detachedWorkspaces = new Set();
const deletedProfiles = new Set(["prof-deleted"]);
const availableProfiles = [
  { id: "prof-dev-100", label: "DEV", system: "dev-100", client: "100", baseUrl: "https://sap-dev.example", verification: "verified" },
];
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

const handleRpc = (params) => {
  const method = params.method;
  const p = params.params ?? {};
  const caller = params.caller ?? {};
  state.receivedRpcMethods.push(method);
  state.receivedRpcCalls.push({ method, params: p, caller });
  if (cfg.exitOnMethod && method === cfg.exitOnMethod) process.exit(1);
  if (method === "sap.custom.read") return { ok: true, data: { custom: true, echo: p } };
  if (method === "sap.create") return { ok: true, data: { created: true } };
  if (method === "sap.attachmentOptions") {
    const wsId = p.workspaceId ?? caller.workspaceId ?? "";
    if (!wsId || caller.workspaceId !== wsId) return { ok: false, code: "rpc_error", error: "Open target worktree." };
    return { ok: true, data: availableProfiles };
  }
  if (method === "sap.attach") {
    const wsId = p.workspaceId ?? caller.workspaceId ?? "";
    const profileId = p.profileId ?? "";
    if (profileId && deletedProfiles.has(profileId)) {
      state.rejectedAttachCalls.push({ workspaceId: wsId, profileId });
      return { ok: false, code: "rpc_error", error: "Select SAP profile." };
    }
    if (profileId) {
      if (!wsId || caller.workspaceId !== wsId) return { ok: false, code: "rpc_error", error: "Open target worktree." };
      state.attachCalls.push({ workspaceId: wsId, profileId });
      detachedWorkspaces.delete(wsId);
      const prof = availableProfiles.find((x) => x.id === profileId) ?? { id: profileId, label: profileId, system: "dev-100", client: "100" };
      const binding = { attached: true, workspaceId: wsId, profile: { id: prof.id, label: prof.label, system: prof.system, client: prof.client }, transports: [], baselines: {} };
      boundWorkspaces.set(wsId, binding);
      return { ok: true, data: binding };
    }
    state.attachCalls.push({ workspaceId: wsId, profileId });
    return { ok: true, data: { attached: true } };
  }
  if (method === "sap.settingsDetach") {
    const wsId = p.workspaceId ?? caller.workspaceId ?? "";
    if (wsId) { boundWorkspaces.delete(wsId); detachedWorkspaces.add(wsId); }
    return { ok: true, data: { detached: true } };
  }
  if (method === "sap.context") {
    if (p.mockBoundWorkspace && typeof p.mockBoundWorkspace === "object") return { ok: true, data: p.mockBoundWorkspace };
    if (p.threadId === "draft-first-thread-1") {
      return { ok: true, data: { bound: false, receivedWorkspaceId: p.workspaceId ?? null, receivedWorkspaceRoot: p.workspaceRoot ?? null } };
    }
    if (cfg.contextReturnsBoundFalse) return { ok: true, data: { bound: false } };
    const wsId = typeof caller.workspaceId === "string" && caller.workspaceId.startsWith("wt:") ? caller.workspaceId : typeof p.workspaceId === "string" && p.workspaceId.startsWith("wt:") ? p.workspaceId : null;
    if (!wsId) return { ok: true, data: null };
    const binding = boundWorkspaces.get(wsId);
    const rawPath = p.workspaceRoot ?? p.worktreePath ?? "";
    const name = rawPath ? rawPath.split("/").pop() : "Worktree";
    const branch = rawPath.includes("wt-") ? "feat/sap" : "main";
    if (binding) return { ok: true, data: { workspaceId: wsId, name, branch, profile: binding.profile, transports: binding.transports, baselines: binding.baselines } };
    if (detachedWorkspaces.has(wsId)) return { ok: true, data: { workspaceId: wsId, name, branch, detached: true } };
    return { ok: true, data: { workspaceId: wsId, name, branch } };
  }
  if (method === "sap.diff.refresh") return { ok: true, data: { state: "unknown", message: "Uncertain SAP state." } };
  if (method === "sap.diff.approve") return { ok: true, data: { state: "partial_stopped", message: "Step 2 failed preflight.", failedStepIndex: 1, task: "DEVK900123" } };
  if (method === "sap.agent.dismiss") return { ok: true, data: { ok: true } };
  if (method === "sap.agent.prepareReview") {
    return { ok: false, code: "SAP_OPERATION_UNRESOLVED", error: "Pending review #42.", data: { blocker: { kind: "operation_plan", id: "plan-blocker-42", workspaceId: "ws-other", displayRef: "#42", state: "unknown", uncertainStepIndex: 1 } } };
  }
  if (method === "sap.agent.submitReview") return { ok: true, data: { state: "unknown", diagnostic: "Activation timeout in DEV." } };
  if (method === "sap.agent.reconcileReview") {
    return p.id === "rev-unknown"
      ? { ok: true, data: { state: "unknown", diagnostic: "Unconfirmed state." } }
      : { ok: true, data: { state: "pending", notSubmitted: true, canPrepare: true, requestId: p.id, diagnostic: "Not submitted." } };
  }
  if (method === "sap.settings") return { ok: true, data: { revision: 3, prWritingStyle: { mode: "inherit", customInstructions: "" }, profiles: [] } };
  if (method === "sap.settingsSetPrWritingStyle") return { ok: true, data: { revision: 4, prWritingStyle: { mode: p.mode, customInstructions: p.customInstructions ?? "" } } };
  if (method === "sap.pr.merge") return { ok: true, data: { jobId: "job-merge-1" } };
  if (method === "sap.bindTransport") return { ok: true, data: { number: p.number ?? "DEVK900123", text: p.text ?? "LT-42 Fix", status: "D", total: 3 } };
  if (method === "sap.publications.history") return { ok: true, data: { workspaceId: p.workspaceId ?? "wt-1", system: "DEV", client: "100", summary: { publishedCount: 1, errorCount: 0, rejectedCount: 0, objectCount: 1, objects: [], transports: [], markdown: "## Summary" }, entries: [] } };
  if (method === "sap.test.emitPrEvents") {
    for (const ev of p.events ?? []) send({ jsonrpc: "2.0", method: "ui.event", params: { topic: ev.topic, payload: ev.payload ?? {} } });
    return { ok: true, data: { emitted: true } };
  }
  if (method === "sap.test.emitProgress") {
    for (const ev of p.events ?? []) send({ jsonrpc: "2.0", method: "ui.event", params: { topic: "sap.operations.progress", payload: ev } });
    return { ok: true, data: { emitted: true } };
  }
  if (method === "sap.test.emitEvents") {
    const wsId = p.workspaceId ?? "wt-1";
    send({ jsonrpc: "2.0", method: "ui.event", params: { topic: "sap.operations.progress", payload: { workspaceId: wsId, planId: "plan-1", kind: "operation", phase: "step_running", state: "submitting", stepIndex: 1, totalSteps: 2, pct: 50, objectName: "ZCL_DEMO", objectType: "CLAS" } } });
    send({ jsonrpc: "2.0", method: "ui.notify", params: { title: "SAP Notice", body: "Activated cleanly", tone: "success" } });
    send({ jsonrpc: "2.0", method: "ui.statusBar", params: { items: [{ id: "sap-target", visible: true, text: "DEV (100)", tone: "success", workspaceId: wsId }, { id: "sap-approvals", visible: true, text: "3", workspaceId: wsId }, { id: "agent-mcp", visible: false, text: "1", command: "sap.openSettings", workspaceId: wsId }] } });
    send({ jsonrpc: "2.0", method: "ui.openPanel", params: { panel: "operations", workspaceId: wsId, threadId: "thread-1" } });
    send({ jsonrpc: "2.0", method: "editor.openLocalFile", params: { workspaceId: wsId, relativePath: "src/zcl_demo.clas.abap", readonly: true } });
    send({ jsonrpc: "2.0", method: "editor.openSapView", params: { workspaceId: wsId, viewKind: "diff", snapshotPath: "/nonexistent/snapshot.diff", viewId: "view-1", token: "tok-1", document: { title: "Diff Preview" } } });
    return { ok: true, data: { emitted: true } };
  }
  if (method === "sap.test.emitSettingsChanged") {
    send({ jsonrpc: "2.0", method: "ui.event", params: { topic: "sap.settings.changed", payload: { key: p.key ?? "mcpRoleProfile", ...(typeof p.agentMcp === "boolean" ? { agentMcp: p.agentMcp } : {}), ...(typeof p.mcpRoleProfile === "string" ? { mcpRoleProfile: p.mcpRoleProfile } : {}) } } });
    return { ok: true, data: { emitted: true } };
  }
  if (method === "sap.test.openViewDeferred") {
    const wsId = p.workspaceId ?? caller.workspaceId ?? "wt-1";
    send({ jsonrpc: "2.0", method: "editor.openSapView", params: { workspaceId: wsId, viewKind: "diff", snapshotPath: "/nonexistent/deferred.diff", viewId: "view-deferred", token: p.token ?? "tok-deferred", document: { title: "Deferred Diff" } } });
    return p.fail === true ? { ok: false, code: "rpc_error", error: "Deferred RPC failed" } : { ok: true, data: { token: p.token ?? "tok-deferred", registered: true } };
  }
  if (method === "sap.test.oversizedResponse") return { ok: true, data: { blob: "z".repeat(8192) } };
  if (method === "sap.test.getState") return { ok: true, data: state };
  return { ok: false, code: "not_found", error: "Unhandled RPC: " + method };
};

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.id === undefined && typeof msg.method === "string") {
    if (msg.method === "workspace.changed" || msg.method === "workspace.removed") {
      state.receivedWorkspaceEvents.push({ method: msg.method, params: msg.params });
    }
    return;
  }
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "1.0", coreVersion: "0.8.0-mock", rpcManifest: cfg.rpcManifest, mcpTools: cfg.initTools } });
    return;
  }
  if (msg.method === "settings.getAll") {
    send({ jsonrpc: "2.0", id: msg.id, result: { values: { agentMcp: true, mcpRoleProfile: "full" } } });
    return;
  }
  if (msg.method === "shutdown") {
    send({ jsonrpc: "2.0", id: msg.id, result: { ok: true } });
    process.stdin.once("end", () => process.exit(0));
    return;
  }
  if (msg.method === "rpc.call") {
    send({ jsonrpc: "2.0", id: msg.id, result: handleRpc(msg.params ?? {}) });
    return;
  }
  if (msg.method === "mcp.request") {
    const { identity, message: inner } = msg.params ?? {};
    state.receivedMcpCalls.push({ identity, method: inner?.method, params: inner?.params });
    if (inner?.id === undefined) { send({ jsonrpc: "2.0", id: msg.id, result: { response: null } }); return; }
    if (inner.method === "initialize") {
      send({ jsonrpc: "2.0", id: msg.id, result: { response: { jsonrpc: "2.0", id: inner.id, result: { protocolVersion: inner.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "sap-ade", version: "0.8.0" } } } } });
      return;
    }
    if (inner.method === "tools/list") {
      send({ jsonrpc: "2.0", id: msg.id, result: { response: { jsonrpc: "2.0", id: inner.id, result: { tools: cfg.listTools } } } });
      return;
    }
    if (inner.method === "tools/call") {
      const name = inner.params?.name;
      const args = inner.params?.arguments;
      const payload = { ok: true, tool: name, identity, ...(args && typeof args === "object" && Object.keys(args).length > 0 ? { arguments: args } : {}) };
      send({ jsonrpc: "2.0", id: msg.id, result: { response: { jsonrpc: "2.0", id: inner.id, result: { content: [{ type: "text", text: JSON.stringify(payload) }], structuredContent: payload } } } });
      return;
    }
    if (inner.method === "ping") {
      send({ jsonrpc: "2.0", id: msg.id, result: { response: { jsonrpc: "2.0", id: inner.id, result: {} } } });
      return;
    }
    send({ jsonrpc: "2.0", id: msg.id, result: { response: { jsonrpc: "2.0", id: inner.id, error: { code: -32601, message: "Unsupported" } } } });
  }
});
`;

export const DEFAULT_MOCK_MANIFEST = [
  { method: "sap.context", access: "read-only", stateful: false },
  { method: "sap.attachmentOptions", access: "read-only", stateful: false },
  { method: "sap.custom.read", access: "read-only", stateful: false },
  { method: "sap.create", access: "operate", stateful: false },
  { method: "sap.attach", access: "operate", stateful: false },
  { method: "sap.settingsDetach", access: "operate", stateful: false },
  { method: "sap.diff.refresh", access: "operate", stateful: true },
  { method: "sap.diff.approve", access: "operate", stateful: true },
  { method: "sap.agent.dismiss", access: "operate", stateful: true },
  { method: "sap.agent.prepareReview", access: "operate", stateful: false },
  { method: "sap.agent.reconcileReview", access: "operate", stateful: false },
  { method: "sap.agent.submitReview", access: "operate", stateful: true },
  { method: "sap.settings", access: "read-only", stateful: false },
  { method: "sap.settingsSetPrWritingStyle", access: "operate", stateful: false },
  { method: "sap.pr.merge", access: "operate", stateful: false },
  { method: "sap.bindTransport", access: "operate", stateful: false },
  { method: "sap.publications.history", access: "read-only", stateful: false },
  { method: "sap.taskClose.prepare", access: "operate", stateful: false },
  { method: "sap.taskClose.get", access: "read-only", stateful: false },
  { method: "sap.test.emitEvents", access: "operate", stateful: false },
  { method: "sap.test.emitProgress", access: "operate", stateful: false },
  { method: "sap.test.emitPrEvents", access: "operate", stateful: false },
  { method: "sap.test.emitSettingsChanged", access: "operate", stateful: false },
  { method: "sap.test.openViewDeferred", access: "operate", stateful: false },
  { method: "sap.test.oversizedResponse", access: "read-only", stateful: false },
  { method: "sap.test.getState", access: "read-only", stateful: false },
] as const;

export const writeMockGoDaemon = (
  directory: string,
  options?: {
    readonly initTools?: ReadonlyArray<unknown>;
    readonly listTools?: ReadonlyArray<unknown>;
    readonly contextReturnsBoundFalse?: boolean;
    readonly exitOnMethod?: string;
    readonly maxFrameBytes?: number;
  },
): SapAdeGoHostLaunchOverride => {
  const scriptPath = NodePath.join(directory, "mock-go-host.mjs");
  const initTools = options?.initTools ?? SAP_ADE_AGENT_TOOLS;
  const listTools = options?.listTools ?? initTools;
  const cfg = {
    initTools,
    listTools,
    rpcManifest: DEFAULT_MOCK_MANIFEST,
    contextReturnsBoundFalse: options?.contextReturnsBoundFalse ?? false,
    exitOnMethod: options?.exitOnMethod ?? null,
  };
  NodeFS.writeFileSync(
    scriptPath,
    MOCK_GO_HOST_SOURCE.replace("__MOCK_CONFIG__", JSON.stringify(cfg)),
    "utf8",
  );
  return {
    executable: process.execPath,
    args: [scriptPath],
    initializeTimeoutMs: 5_000,
    requestTimeoutMs: 5_000,
    shutdownGraceMs: 1_000,
    ...(options?.maxFrameBytes === undefined ? {} : { maxFrameBytes: options.maxFrameBytes }),
  };
};

export interface TestHostState {
  authenticated: boolean;
  canOperate: boolean;
  secretStoreAvailable: boolean;
  threadArchivedAt: string | null;
}

export const makeTestHost = (options: {
  readonly projectRoot: string;
  readonly stateDir?: string;
  readonly secretsDir?: string;
  readonly authenticated?: boolean;
  readonly canOperate?: boolean;
  readonly secretStoreAvailable?: boolean;
  readonly state?: TestHostState;
  readonly threads?: ReadonlyArray<SapAdeThreadRecord>;
  readonly overrides?: Partial<SapAdeHostServicesShape>;
}): SapAdeHostServicesShape => {
  const secrets = new Map<string, Uint8Array>();
  const defaultThread = (): SapAdeThreadRecord => ({
    id: "thread-1" as ThreadId,
    projectId: "project-1" as ProjectId,
    title: "SAP thread",
    worktreePath: options.projectRoot,
    branch: "feat/sap",
    archivedAt: options.state?.threadArchivedAt ?? null,
    deletedAt: null,
  });
  const auth = () => {
    const ok = options.state ? options.state.authenticated : (options.authenticated ?? true);
    const operate = options.state ? options.state.canOperate : (options.canOperate ?? true);
    return ok
      ? {
          sessionId: "session-1",
          scopes: new Set<AuthEnvironmentScope>(operate ? [AuthOrchestrationOperateScope] : []),
        }
      : null;
  };
  const threadsList = () => (options.threads ? [...options.threads] : [defaultThread()]);
  return {
    mode: "web",
    stateDir: options.stateDir ?? options.projectRoot,
    secretsDir: options.secretsDir ?? options.projectRoot,
    authenticateHttp: () => Effect.sync(auth),
    authenticateWsUpgrade: () => Effect.sync(auth),
    resolveMcpSessionToken: (token) =>
      Effect.succeed(
        token === "provider-token"
          ? { threadId: "thread-1" as ThreadId, providerSessionId: "provider-session-1" }
          : null,
      ),
    serverSecretStore: {
      get: (name) => Effect.succeed(secrets.get(name) ?? null),
      set: (name, bytes) => Effect.sync(() => (secrets.set(name, bytes), true)),
      remove: (name) => Effect.sync(() => (secrets.delete(name), true)),
      isAvailable: () =>
        Effect.sync(() =>
          options.state
            ? options.state.secretStoreAvailable
            : (options.secretStoreAvailable ?? true),
        ),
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
    listActiveThreads: () => Effect.sync(threadsList),
    findThread: (id) => Effect.sync(() => threadsList().find((t) => t.id === id) ?? null),
    createGitWorktree: () =>
      Effect.succeed({ worktreePath: options.projectRoot, branch: "feat/sap" }),
    subscribeWorkspaceEvents: (_listener: (event: SapAdeWorkspaceDomainEvent) => void) =>
      Effect.void,
    ...options.overrides,
  };
};

export const sapFlagsLayer = (sapAde = true) => {
  const flags: FeatureFlags.FeatureFlagValues & { readonly sapAde: boolean } = {
    secretProviders: false,
    homeWidgets: false,
    githubAppClientId: Option.none(),
    sapAde,
  };
  return Layer.succeed(FeatureFlags.FeatureFlags, flags);
};

export const buildSapTestHandler = (input: {
  readonly enabled?: boolean;
  readonly host: SapAdeHostServicesShape;
  readonly options?: SapAdeHttpLayerOptions;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly logger?: Logger.Logger<unknown, void>;
  readonly disposers?: Array<() => Promise<void>>;
}) => {
  const goHost =
    input.options?.goHost ??
    writeMockGoDaemon(input.host.stateDir, { contextReturnsBoundFalse: false });
  const base = makeSapAdeHttpLayer({ ...input.options, goHost }).pipe(
    Layer.provide(sapFlagsLayer(input.enabled ?? true)),
    Layer.provide(Layer.succeed(SapAdeHostServices, input.host)),
  );
  const withEnv =
    input.env === undefined
      ? base
      : base.pipe(Layer.provide(Layer.succeed(HostProcess.Environment, input.env)));
  const full =
    input.logger === undefined
      ? withEnv
      : withEnv.pipe(Layer.provide(Logger.layer([input.logger])));
  const built = HttpRouter.toWebHandler(full, { disableLogger: input.logger === undefined });
  input.disposers?.push(built.dispose);
  return built;
};

export const rpcReq = (method: string, body: unknown): Request =>
  new Request(`http://localhost/api/sap-ade/rpc/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

export const mcpReq = (
  token: string,
  worktreeRoot: string | undefined,
  body: unknown,
  extraHeaders: Record<string, string> = {},
  url = "http://localhost/mcp/sap-ade",
): Request =>
  new Request(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(worktreeRoot === undefined ? {} : { "x-sap-ade-worktree-root": worktreeRoot }),
      ...extraHeaders,
    },
    body: JSON.stringify(body),
  });

export const openTestWs = (url: string) => {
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
    return frame !== undefined
      ? Promise.resolve(frame)
      : new Promise<Record<string, unknown>>((resolve) => waiters.push(resolve));
  };
  const opened = Promise.withResolvers<void>();
  socket.addEventListener("open", () => opened.resolve());
  socket.addEventListener("error", () => opened.reject(new Error("WebSocket failed.")));
  const close = () => {
    const closed = Promise.withResolvers<void>();
    socket.addEventListener("close", () => closed.resolve());
    socket.close();
    return closed.promise;
  };
  return { socket, next, opened: opened.promise, close };
};

export const runGit = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

export const createGitTemplate = (prefix: string): string => {
  const dir = makeTestTempDir(prefix);
  runGit(dir, ["init", "-q", "-b", "main"]);
  runGit(dir, ["config", "user.email", "test@example.invalid"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(dir, ".gitignore"), "node_modules/\n", "utf8");
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "# Test Repo\n", "utf8");
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-q", "-m", "init"]);
  return dir;
};
