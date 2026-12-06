// @effect-diagnostics nodeBuiltinImport:off -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
import type { SapAdeCoreInstance, SapAdeCoreOptions } from "@sap-ade/core";
import { createSapAdeCore } from "@sap-ade/core";
import type { SecretStorePort } from "@sap-ade/core/ports";
import type { RpcCaller } from "@sap-ade/core/ports";
import { AuthOrchestrationOperateScope, type ThreadId } from "@t3tools/contracts";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as NetAddress from "effect/net/NetAddress";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  SapAdeHostServices,
  type SapAdeAuthenticatedClient,
  type SapAdeHostServicesShape,
} from "./hostServices.ts";
import {
  SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME,
  renderSapAdeMcpStdioBridge,
} from "./mcpStdioBridgeSource.ts";
import {
  registerActiveSapAdeMcpBridge,
  setSapAdeMcpEnabled,
  type SapAdeMcpBridgeDescriptor,
} from "./mcpSeam.ts";
import {
  SAP_ADE_API_WS_PATH,
  SAP_ADE_HEALTH_PATH,
  SAP_ADE_MCP_PATH,
  SAP_ADE_RPC_BODY_MAX_BYTES,
  SAP_ADE_RPC_PREFIX,
  SAP_ADE_WS_PATH,
  SAP_ADE_WS_PING_INTERVAL_MS,
  type SapAdeHealthResponse,
  type SapAdePushTopic,
  type SapAdeRpcRequest,
  type SapAdeRpcResponse,
  type SapAdeWsServerFrame,
} from "./protocol.ts";
import {
  SAP_ADE_READ_ONLY_RPC_METHODS,
  SAP_ADE_REQUIRED_OPERATE_SCOPE,
  classifySapAdeRpc,
} from "./rpcPolicy.ts";
import { resolveSapAdeSidecar, type SapAdeSidecarResolution } from "./sidecarPath.ts";
import { createSapAdeEditorHostPort, type SapAdeEditorHost } from "./ports/editorHost.ts";
import { createSapAdeEventBus, redactSapSecrets, type SapAdeEventBus } from "./ports/eventBus.ts";
import { createSapAdeSecretStore } from "./ports/secretStore.ts";
import { createSapAdeSettingsPort, type SapAdeSettingsPort } from "./ports/settingsJson.ts";
import { createSapAdeSqliteStorage, type SapAdeSqliteStorage } from "./ports/storageSqlite.ts";
import {
  canonicalWorkspacePath,
  createSapAdeWorkspacePort,
  runWithSapAdeRpcCaller,
  workspaceIdForPath,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import { createSapAdeUiBridge, type SapAdeUiBridge } from "./ports/uiBridge.ts";

export const SAP_ADE_VERSION = "0.5.0";

const decodeJsonBody = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

export type SapAdeCoreFactory = (options: SapAdeCoreOptions) => SapAdeCoreInstance;

interface SapAdePushEvent {
  readonly topic: SapAdePushTopic;
  readonly payload: Record<string, unknown>;
  readonly timestamp: number;
}

export interface SapAdeRuntime {
  readonly core: SapAdeCoreInstance;
  readonly host: SapAdeHostServicesShape;
  readonly bridge: SapAdeMcpBridgeDescriptor;
  readonly bridgeToken: string;
  readonly pubsub: PubSub.PubSub<SapAdePushEvent>;
  readonly ui: SapAdeUiBridge;
  readonly editor: SapAdeEditorHost;
  readonly events: SapAdeEventBus;
  readonly settings: SapAdeSettingsPort;
  readonly secrets: SecretStorePort;
  readonly storage: SapAdeSqliteStorage;
  readonly workspace: SapAdeWorkspacePort;
  readonly sidecar: SapAdeSidecarResolution;
}

const isSapAdeEnabled = (flags: FeatureFlags.FeatureFlagValues): boolean =>
  (flags as FeatureFlags.FeatureFlagValues & { readonly sapAde?: boolean }).sapAde === true;

// @effect-diagnostics-next-line globalDate:off -- WebSocket event and ping frames carry wall-clock timestamps by contract.
const nowMs = (): number => Date.now();

const chmodQuietly = (path: string, mode: number): void => {
  try {
    NodeFS.chmodSync(path, mode);
  } catch {
    // The write mode already applied on a fresh file.
  }
};

const publishTo = (
  pubsub: PubSub.PubSub<SapAdePushEvent>,
  topic: SapAdePushTopic,
  payload: Record<string, unknown>,
): void => {
  void Effect.runFork(PubSub.publish(pubsub, { topic, payload, timestamp: nowMs() }));
};

const toThreadRecord = (record: {
  readonly id: ThreadId;
  readonly projectId: string;
  readonly title: string;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly archivedAt: string | null;
  readonly deletedAt: string | null;
}) => ({
  id: record.id,
  projectId: record.projectId,
  title: record.title,
  branch: record.branch,
  worktreePath: record.worktreePath,
  archivedAt: record.archivedAt,
  deletedAt: record.deletedAt,
});

const makeWorkspacePort = (host: SapAdeHostServicesShape, stateDir: string) =>
  createSapAdeWorkspacePort({
    projectStore: {
      list: async () =>
        (await Effect.runPromise(host.listProjects())).map((project) => ({
          id: project.id,
          title: project.title,
          workspaceRoot: project.workspaceRoot,
          deletedAt: project.deletedAt,
        })),
    },
    projectionStore: {
      listActiveThreads: async () =>
        (await Effect.runPromise(host.listActiveThreads())).map(toThreadRecord),
    },
    git: {
      createWorktree: async (input) =>
        Effect.runPromise(
          host.createGitWorktree({
            projectCwd: input.projectCwd,
            branch: input.branch,
            ...(input.newBranch === undefined ? {} : { newBranch: input.newBranch }),
            ...(input.path === undefined ? {} : { path: input.path }),
          }),
        ),
    },
    worktreesDir: NodePath.join(stateDir, "sap-ade", "worktrees"),
  });

const makeSecretStore = (
  host: SapAdeHostServicesShape,
  settings: SapAdeSettingsPort,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): SecretStorePort =>
  createSapAdeSecretStore({
    platform,
    env,
    fileStore: {
      get: (name) => Effect.runPromise(host.serverSecretStore.get(name)),
      set: (name, bytes) => Effect.runPromise(host.serverSecretStore.set(name, bytes)),
      remove: (name) => Effect.runPromise(host.serverSecretStore.remove(name)),
    },
    allowUnprotectedFileSecrets: () => settings.values.allowUnprotectedFileSecrets,
  });

const makeRuntime = Effect.fn("SapAde.makeRuntime")(function* (factory: SapAdeCoreFactory) {
  const host = yield* SapAdeHostServices;
  const platform = yield* HostProcess.Platform;
  const arch = yield* HostProcess.Architecture;
  const executablePath = yield* HostProcess.ExecutablePath;
  const env = yield* HostProcess.Environment;
  const httpServer = yield* Effect.serviceOption(HttpServer.HttpServer);
  const effectContext = yield* Effect.context<never>();

  const sapDirectory = NodePath.join(host.stateDir, "sap-ade");
  NodeFS.mkdirSync(sapDirectory, { recursive: true, mode: 0o700 });

  const pubsub = yield* PubSub.unbounded<SapAdePushEvent>();
  const storage = createSapAdeSqliteStorage({
    dbPath: NodePath.join(sapDirectory, "state.sqlite"),
  });
  const settings = createSapAdeSettingsPort({
    settingsPath: NodePath.join(sapDirectory, "settings.json"),
  });
  const secrets = makeSecretStore(host, settings, platform, env);
  const events = createSapAdeEventBus({
    log: (message, meta) => {
      Effect.runForkWith(effectContext)(Effect.logInfo(message, meta));
    },
  });
  const publish = (topic: SapAdePushTopic, payload: Record<string, unknown>) => {
    publishTo(pubsub, topic, payload);
  };
  const ui = createSapAdeUiBridge({ publish });
  const editor = createSapAdeEditorHostPort({ publish });
  const workspace = makeWorkspacePort(host, host.stateDir);

  yield* host
    .subscribeWorkspaceEvents((event) => {
      const workspaceId =
        event.path === undefined
          ? undefined
          : workspaceIdForPath(canonicalWorkspacePath(event.path));
      if (event.type === "workspace.changed") {
        workspace.emitWorkspaceChanged(workspaceId === undefined ? undefined : { workspaceId });
        return;
      }
      const removed: { workspaceId?: string; workspaceListId?: string } = {};
      if (workspaceId !== undefined) removed.workspaceId = workspaceId;
      if (event.threadId !== undefined) removed.workspaceListId = event.threadId;
      workspace.emitWorkspaceRemoved(removed);
    })
    .pipe(Effect.forkScoped);

  setSapAdeMcpEnabled(settings.values.agentMcp);
  const unsubscribeSettings = settings.onDidChange(({ key }) => {
    if (key === "agentMcp") setSapAdeMcpEnabled(settings.values.agentMcp);
  });

  const core = factory({
    ports: { storage, secrets, settings, workspace, ui: ui.port, events, editor },
  });
  yield* Effect.promise(() => Promise.resolve(core.ready));

  const bridgeToken = NodeCrypto.randomBytes(32).toString("base64url");
  const bridgeScriptPath = NodePath.join(sapDirectory, SAP_ADE_MCP_STDIO_BRIDGE_FILE_NAME);
  NodeFS.writeFileSync(bridgeScriptPath, renderSapAdeMcpStdioBridge(), { mode: 0o600 });
  chmodQuietly(bridgeScriptPath, 0o600);

  const port =
    Option.isSome(httpServer) && NetAddress.isInetAddress(httpServer.value.address)
      ? httpServer.value.address.port
      : undefined;
  const bridge: SapAdeMcpBridgeDescriptor = {
    url: `http://127.0.0.1:${port ?? 0}${SAP_ADE_MCP_PATH}`,
    token: bridgeToken,
    nodeCommand: executablePath,
    scriptPath: bridgeScriptPath,
  };
  registerActiveSapAdeMcpBridge(bridge);

  const sidecar = resolveSapAdeSidecar({
    platform,
    arch,
    env,
    configuredPath: settings.values.executable,
    ...(host.resourcesPath === undefined ? {} : { resourcesPath: host.resourcesPath }),
  });

  const runtime: SapAdeRuntime = {
    core,
    host,
    bridge,
    bridgeToken,
    pubsub,
    ui,
    editor,
    events,
    settings,
    secrets,
    storage,
    workspace,
    sidecar,
  };

  yield* Effect.addFinalizer(() =>
    Effect.promise(async () => {
      registerActiveSapAdeMcpBridge(undefined);
      unsubscribeSettings();
      await core.dispose();
      storage.close();
    }),
  );

  return runtime;
});

const unauthorized = (): SapAdeRpcResponse<never> => ({
  ok: false,
  code: "auth_invalid",
  error: "Authentication required.",
});

const insufficientScope = (): SapAdeRpcResponse<never> => ({
  ok: false,
  code: "insufficient_scope",
  error: "Insufficient permissions to modify SAP or worktree state.",
  requiredScope: SAP_ADE_REQUIRED_OPERATE_SCOPE,
});

const rpcEnvelope = (envelope: {
  readonly data?: unknown;
  readonly error?: string;
}): SapAdeRpcResponse =>
  envelope.error === undefined
    ? { ok: true, data: envelope.data }
    : { ok: false, code: "rpc_error", error: redactSapSecrets(envelope.error) };

const readBearer = (request: HttpServerRequest.HttpServerRequest): string | undefined => {
  const header = request.headers["authorization"];
  if (typeof header !== "string") return undefined;
  return /^Bearer\s+(.+)$/i.exec(header)?.[1]?.trim();
};

const tokensMatch = (candidate: string, expected: string): boolean => {
  const left = Buffer.from(candidate, "utf8");
  const right = Buffer.from(expected, "utf8");
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
};

const jsonResponse = (body: unknown, status = 200): HttpServerResponse.HttpServerResponse =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: { "cache-control": "no-store", "content-type": "application/json" },
  });

const readJsonBody = (
  request: HttpServerRequest.HttpServerRequest,
): Effect.Effect<
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly status: 400 | 413 },
  never
> => {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > SAP_ADE_RPC_BODY_MAX_BYTES) {
    return Effect.succeed({ ok: false as const, status: 413 as const });
  }
  return Effect.suspend(() => {
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    return request.stream.pipe(
      Stream.runForEach((chunk) =>
        Effect.suspend(() => {
          size += chunk.byteLength;
          if (size > SAP_ADE_RPC_BODY_MAX_BYTES) {
            return Effect.fail("too_large" as const);
          }
          chunks.push(chunk);
          return Effect.void;
        }),
      ),
      Effect.flatMap(() => {
        const body = new Uint8Array(size);
        let offset = 0;
        for (const chunk of chunks) {
          body.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return decodeJsonBody(new TextDecoder().decode(body)).pipe(
          Effect.mapError(() => "invalid" as const),
        );
      }),
      Effect.match({
        onFailure: (reason) => ({
          ok: false as const,
          status: reason === "too_large" ? (413 as const) : (400 as const),
        }),
        onSuccess: (value) => ({ ok: true as const, value }),
      }),
    );
  });
};

const authenticate = (
  host: SapAdeHostServicesShape,
  request: HttpServerRequest.HttpServerRequest,
) => host.authenticateHttp(request).pipe(Effect.option);

const healthRoute = (runtime: SapAdeRuntime) =>
  HttpRouter.add("GET", SAP_ADE_HEALTH_PATH, (request) =>
    Effect.gen(function* () {
      const host = runtime.host;
      const auth = yield* authenticate(host, request);
      if (Option.isNone(auth) || auth.value === null) {
        return HttpServerResponse.jsonUnsafe(unauthorized(), {
          status: 401,
          headers: { "cache-control": "no-store" },
        });
      }
      const client = auth.value;
      const secretProtection = yield* Effect.promise(() => runtime.secrets.protectionStatus());
      const body: SapAdeHealthResponse = {
        ok: true,
        enabled: true,
        version: SAP_ADE_VERSION,
        canOperate: client.scopes.has(AuthOrchestrationOperateScope),
        secretProtection,
        goSidecar: {
          available: runtime.sidecar.available,
          executable: runtime.sidecar.executable,
        },
      };
      return jsonResponse(body);
    }),
  );

const rpcRoute = (runtime: SapAdeRuntime) =>
  HttpRouter.add("POST", `${SAP_ADE_RPC_PREFIX}:method`, (request) =>
    Effect.gen(function* () {
      const host = runtime.host;
      const params = yield* HttpRouter.params;
      const method = params["method"] ?? "";

      const auth = yield* authenticate(host, request);
      if (Option.isNone(auth) || auth.value === null) {
        return HttpServerResponse.jsonUnsafe(unauthorized(), {
          status: 401,
          headers: { "cache-control": "no-store" },
        });
      }
      const client = auth.value;
      const canOperate = client.scopes.has(AuthOrchestrationOperateScope);
      const access = classifySapAdeRpc(method);
      if (access === "unknown") {
        return jsonResponse(
          {
            ok: false,
            code: "not_found",
            error: `Unknown SAP ADE RPC: ${method}`,
          } satisfies SapAdeRpcResponse,
          404,
        );
      }
      if (access === "operate" && !canOperate && !SAP_ADE_READ_ONLY_RPC_METHODS.has(method)) {
        return HttpServerResponse.jsonUnsafe(insufficientScope(), {
          status: 403,
          headers: { "cache-control": "no-store" },
        });
      }

      const body = yield* readJsonBody(request);
      if (!body.ok) {
        return jsonResponse(
          {
            ok: false,
            code: "rpc_error",
            error:
              body.status === 413
                ? "The SAP ADE request body is too large."
                : "The SAP ADE request body could not be read.",
          } satisfies SapAdeRpcResponse,
          body.status,
        );
      }
      const parsed = (body.value ?? {}) as SapAdeRpcRequest;

      const caller: RpcCaller = {
        surface: parsed.caller?.surface ?? "panel",
        ...(parsed.caller?.contributionId === undefined
          ? {}
          : { contributionId: parsed.caller.contributionId }),
        ...(parsed.caller?.workspaceId === undefined
          ? {}
          : { workspaceId: parsed.caller.workspaceId }),
      };

      const result = yield* Effect.promise(() =>
        runWithSapAdeRpcCaller(
          {
            sessionId: client.sessionId,
            canOperate,
            caller: {
              ...(parsed.caller?.workspaceId === undefined
                ? {}
                : { workspaceId: parsed.caller.workspaceId }),
              ...(parsed.caller?.threadId === undefined
                ? {}
                : { threadId: parsed.caller.threadId }),
            },
          },
          () =>
            runtime.ui.invoke(method, parsed.params ?? {}, {
              caller,
            }),
        ),
      );

      return jsonResponse(rpcEnvelope(result));
    }),
  );

const websocketRoute = <const Path extends `/${string}`>(runtime: SapAdeRuntime, path: Path) =>
  HttpRouter.add("GET", path, (request) =>
    Effect.gen(function* () {
      const host = runtime.host;
      const auth = yield* host.authenticateWsUpgrade(request).pipe(Effect.option);
      if (Option.isNone(auth) || auth.value === null) {
        return HttpServerResponse.empty({ status: 401 });
      }
      const canOperate = auth.value.scopes.has(AuthOrchestrationOperateScope);
      const socket = yield* request.upgrade;
      const writer = yield* socket.writer;
      const write = (frame: SapAdeWsServerFrame) => writer.write(JSON.stringify(frame));

      yield* write({ type: "ready", canOperate, timestamp: nowMs() });
      yield* Effect.raceFirst(
        Stream.runForEach(Stream.fromPubSub(runtime.pubsub), (event) =>
          write({
            type: "event",
            topic: event.topic,
            payload: event.payload,
            timestamp: event.timestamp,
          }),
        ),
        Effect.forever(
          Effect.sleep(`${SAP_ADE_WS_PING_INTERVAL_MS} millis`).pipe(
            Effect.andThen(write({ type: "ping", timestamp: nowMs() })),
          ),
        ),
      ).pipe(Effect.scoped, Effect.ignore);
      return HttpServerResponse.empty();
    }),
  );

interface SapAdeMcpIdentity {
  readonly worktreeRoot: string;
  readonly threadId?: string | undefined;
}

const resolveMcpIdentity = Effect.fn("SapAde.resolveMcpIdentity")(function* (
  runtime: SapAdeRuntime,
  host: SapAdeHostServicesShape,
  request: HttpServerRequest.HttpServerRequest,
  bearer: string,
) {
  if (tokensMatch(bearer, runtime.bridgeToken)) {
    const rawRoot = request.headers["x-sap-ade-worktree-root"];
    if (typeof rawRoot !== "string" || rawRoot.length === 0) return null;
    const root = canonicalWorkspacePath(rawRoot);
    const { workspaces } = yield* Effect.promise(() => runtime.workspace.listWorkspaces());
    if (!workspaces.some((workspace) => workspace.path === root)) return null;
    const threadHeader = request.headers["x-sap-ade-thread-id"];
    return {
      worktreeRoot: root,
      ...(typeof threadHeader === "string" && threadHeader.length > 0
        ? { threadId: threadHeader }
        : {}),
    };
  }

  const scope = yield* host.resolveMcpSessionToken(bearer).pipe(Effect.option);
  if (Option.isNone(scope) || scope.value === null) return null;
  const thread = yield* host.findThread(scope.value.threadId).pipe(Effect.option);
  if (Option.isNone(thread) || thread.value === null) return null;
  const threadRecord = thread.value;
  if (threadRecord.deletedAt !== null) return null;
  const project = (yield* host.listProjects()).find(
    (candidate) => candidate.id === threadRecord.projectId,
  );
  if (project === undefined) return null;
  return {
    worktreeRoot: canonicalWorkspacePath(threadRecord.worktreePath ?? project.workspaceRoot),
    threadId: threadRecord.id,
  };
});

interface SapAdeJsonRpcMessage {
  readonly jsonrpc?: string;
  readonly id?: string | number | null;
  readonly method?: string;
  readonly params?: unknown;
}

const jsonRpcResult = (id: string | number | null | undefined, result: unknown) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  result,
});

const jsonRpcError = (id: string | number | null | undefined, code: number, message: string) => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

interface SapAdeMcpCoreExtension {
  readonly agentMcp?: {
    readonly listTools?: (scope: unknown) => Promise<ReadonlyArray<unknown>>;
    readonly handleJsonRpc?: (
      scope: unknown,
      message: SapAdeJsonRpcMessage,
      signal: AbortSignal,
    ) => Promise<unknown>;
  };
}

const dispatchMcp = async (
  runtime: SapAdeRuntime,
  identity: SapAdeMcpIdentity,
  message: SapAdeJsonRpcMessage,
): Promise<unknown> => {
  const isNotification = message.id === undefined;
  if (typeof message.method !== "string") {
    return isNotification ? null : jsonRpcError(message.id, -32600, "Invalid Request");
  }
  if (isNotification) return null;

  const scope = await runtime.core.agentMcp.open(identity.worktreeRoot);
  const extension = runtime.core as SapAdeCoreInstance & SapAdeMcpCoreExtension;
  const signal = new AbortController().signal;
  if (extension.agentMcp?.handleJsonRpc !== undefined) {
    return extension.agentMcp.handleJsonRpc(scope, message, signal);
  }

  switch (message.method) {
    case "initialize": {
      const params = (message.params ?? {}) as { readonly protocolVersion?: unknown };
      return jsonRpcResult(message.id, {
        protocolVersion:
          typeof params.protocolVersion === "string" ? params.protocolVersion : "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "sap-ade", version: SAP_ADE_VERSION },
      });
    }
    case "ping":
      return jsonRpcResult(message.id, {});
    case "tools/list": {
      const tools = (await extension.agentMcp?.listTools?.(scope)) ?? [];
      return jsonRpcResult(message.id, { tools });
    }
    case "tools/call": {
      const params = (message.params ?? {}) as {
        readonly name?: unknown;
        readonly arguments?: unknown;
      };
      if (typeof params.name !== "string") {
        return jsonRpcError(message.id, -32602, "tools/call requires a tool name.");
      }
      const input =
        typeof params.arguments === "object" && params.arguments !== null
          ? (params.arguments as Record<string, unknown>)
          : {};
      return jsonRpcResult(
        message.id,
        await runtime.core.agentMcp.call(scope, params.name, input, signal),
      );
    }
    default:
      return jsonRpcError(message.id, -32601, `Unsupported MCP method: ${message.method}`);
  }
};

const mcpRoute = (runtime: SapAdeRuntime) =>
  HttpRouter.add("POST", SAP_ADE_MCP_PATH, (request) =>
    Effect.gen(function* () {
      if (request.headers.origin !== undefined) {
        return HttpServerResponse.empty({ status: 403 });
      }
      const bearer = readBearer(request);
      if (bearer === undefined) {
        return jsonResponse(
          { ok: false, code: "auth_invalid", error: "Authentication required." },
          401,
        );
      }
      const identity = yield* resolveMcpIdentity(runtime, runtime.host, request, bearer).pipe(
        Effect.option,
      );
      if (Option.isNone(identity) || identity.value === null) {
        return jsonResponse(
          { ok: false, code: "auth_invalid", error: "Authentication required." },
          401,
        );
      }
      const mcpIdentity = identity.value;

      const body = yield* readJsonBody(request);
      if (!body.ok) {
        return jsonResponse(
          {
            ok: false,
            code: "rpc_error",
            error:
              body.status === 413
                ? "The MCP request body is too large."
                : "The MCP request body could not be read.",
          },
          body.status,
        );
      }
      const message = (body.value ?? {}) as SapAdeJsonRpcMessage;
      const response = yield* Effect.promise(async () => {
        try {
          return await dispatchMcp(runtime, mcpIdentity, message);
        } catch (error) {
          return jsonRpcError(
            message.id,
            -32603,
            redactSapSecrets(error instanceof Error ? error.message : "SAP ADE MCP call failed."),
          );
        }
      });
      if (response === null) return HttpServerResponse.empty({ status: 202 });
      return jsonResponse(response);
    }),
  );

export const makeSapAdeHttpLayer = (factory: SapAdeCoreFactory = createSapAdeCore) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const flags = yield* FeatureFlags.FeatureFlags;
      if (!isSapAdeEnabled(flags)) return Layer.empty as Layer.Layer<never>;
      const runtime = yield* Effect.acquireRelease(makeRuntime(factory), () => Effect.void);
      return Layer.mergeAll(
        healthRoute(runtime),
        rpcRoute(runtime),
        websocketRoute(runtime, SAP_ADE_WS_PATH),
        websocketRoute(runtime, SAP_ADE_API_WS_PATH),
        mcpRoute(runtime),
      );
    }),
  );

export const layer = makeSapAdeHttpLayer();

export type SapAdeClient = SapAdeAuthenticatedClient;
