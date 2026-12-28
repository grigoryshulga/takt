import { mcpServerVariableRecord, type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import type * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { MCP_APP_EXTENSION_ID, MCP_APP_MIME_TYPE } from "@t3tools/shared/mcpApp";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  resolveSpawnCommand,
  SpawnExecutableResolution,
  type SpawnExecutableResolver,
} from "@t3tools/shared/shell";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import type * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { ANTIGRAVITY_PLUGIN_MANIFEST_PATHS } from "../../provider/Drivers/AntigravitySkills.ts";

const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_CLIENT_INFO = { name: "t3-code-antigravity-mcp-apps", version: "0.0.0" } as const;
const MCP_REQUEST_TIMEOUT: Duration.Input = "30 seconds";
const STDIO_FORCE_KILL_AFTER: Duration.Input = "2 seconds";
const STDIO_EXIT_FLUSH_TIMEOUT: Duration.Input = "250 millis";
const MCP_MAX_TOOL_PAGES = 32;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const decodePluginPreferences = Schema.decodeEffect(
  Schema.fromJsonString(
    Schema.Struct({
      plugins: Schema.optional(
        Schema.Record(Schema.String, Schema.Struct({ enabled: Schema.optional(Schema.Boolean) })),
      ),
    }),
  ),
);

const decodePluginManifest = Schema.decodeEffect(
  Schema.fromJsonString(Schema.Struct({ disabled: Schema.optional(Schema.Boolean) })),
);

interface JsonRpcEnvelope {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

type ResolvedAntigravityMcpTarget =
  | {
      readonly type: "http";
      readonly url: string;
      readonly headers: Record<string, string>;
    }
  | {
      readonly type: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Record<string, string>;
    };

export interface AntigravityMcpClientServices {
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly mcpSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly resolveExecutable: SpawnExecutableResolver;
  readonly hostPlatform: NodeJS.Platform;
  readonly hostEnvironment: NodeJS.ProcessEnv;
  readonly profileDirectory?: string | undefined;
}

export interface AntigravityMcpAppsHandle {
  readonly mcpApps: ProviderAdapter.ProviderAdapterMcpApps;
  readonly listToolsCached: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<
    ReadonlyArray<ProviderAdapter.ProviderAdapterMcpTool>,
    ProviderAdapter.ProviderAdapterError
  >;
}

interface AntigravityMcpClient {
  readonly scope: Scope.Closeable;
  readonly isAlive: () => boolean;
  readonly listTools: () => Effect.Effect<
    ReadonlyArray<ProviderAdapter.ProviderAdapterMcpTool>,
    ProviderAdapter.ProviderAdapterProtocolError
  >;
  readonly callTool: (
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) => Effect.Effect<
    ProviderAdapter.ProviderAdapterMcpCallToolResult,
    ProviderAdapter.ProviderAdapterProtocolError
  >;
  readonly readResource: (
    uri: string,
  ) => Effect.Effect<
    { readonly contents: ReadonlyArray<unknown> },
    ProviderAdapter.ProviderAdapterProtocolError
  >;
}

const protocolError = (detail: string, cause?: unknown) =>
  new ProviderAdapter.ProviderAdapterProtocolError({
    driver: ANTIGRAVITY_DRIVER,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const mcpAppClientCapabilities = {
  extensions: {
    [MCP_APP_EXTENSION_ID]: {
      mimeTypes: [MCP_APP_MIME_TYPE],
    },
  },
} as const;

function asEnvelope(value: unknown): JsonRpcEnvelope | null {
  return Predicate.isObject(value) ? (value as JsonRpcEnvelope) : null;
}

function protocolVersionOf(payload: unknown): string | null {
  const envelope = asEnvelope(payload);
  return Predicate.isObject(envelope?.result) && typeof envelope.result.protocolVersion === "string"
    ? envelope.result.protocolVersion
    : null;
}

function replyToServerRequest(envelope: JsonRpcEnvelope) {
  return envelope.method === "ping"
    ? { jsonrpc: "2.0", id: envelope.id, result: {} }
    : { jsonrpc: "2.0", id: envelope.id, error: { code: -32601, message: "Method not found" } };
}

function formatRpcError(error: unknown): string {
  if (Predicate.isObject(error) && typeof error.message === "string") {
    const code = typeof error.code === "number" ? ` (${error.code})` : "";
    return `${error.message}${code}`;
  }
  try {
    return encodeJson(error);
  } catch {
    return String(error);
  }
}

function normalizeMcpTool(value: unknown): ProviderAdapter.ProviderAdapterMcpTool | undefined {
  if (!Predicate.isObject(value) || typeof value.name !== "string" || value.name.trim() === "") {
    return undefined;
  }
  const tool: ProviderAdapter.ProviderAdapterMcpTool & { readonly description?: string } = {
    name: value.name,
    ...(typeof value.description === "string" ? { description: value.description } : {}),
    inputSchema: Predicate.isObject(value.inputSchema) ? value.inputSchema : { type: "object" },
    ...(value.annotations === undefined ? {} : { annotations: value.annotations }),
    ...(value._meta === undefined ? {} : { _meta: value._meta }),
  };
  return tool;
}

function normalizeCallToolResult(value: unknown): ProviderAdapter.ProviderAdapterMcpCallToolResult {
  if (!Predicate.isObject(value)) {
    return { content: value === undefined ? [] : [{ type: "text", text: String(value) }] };
  }
  const content = Array.isArray(value.content) ? value.content : [];
  const isError = value.isError === true ? true : value.isError === false ? false : undefined;
  return {
    content,
    ...(value.structuredContent === undefined
      ? {}
      : { structuredContent: value.structuredContent }),
    ...(isError === undefined ? {} : { isError }),
    ...(value._meta === undefined ? {} : { _meta: value._meta }),
  };
}

function normalizeReadResourceResult(value: unknown): {
  readonly contents: ReadonlyArray<unknown>;
} {
  if (Predicate.isObject(value) && Array.isArray(value.contents)) {
    return { contents: value.contents };
  }
  return { contents: [] };
}

function stringRecord(value: unknown): Record<string, string> {
  if (!Predicate.isObject(value)) return {};
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") result[key] = entry;
  }
  return result;
}

function parseProfileMcpEntry(entry: unknown): ResolvedAntigravityMcpTarget | undefined {
  if (!Predicate.isObject(entry)) return undefined;
  if (entry.disabled === true || entry.enabled === false) return undefined;
  const type = typeof entry.type === "string" ? entry.type.toLowerCase() : undefined;
  if (type === "sse") return undefined;

  const url =
    typeof entry.url === "string" && entry.url.trim() !== ""
      ? entry.url.trim()
      : typeof entry.serverUrl === "string" && entry.serverUrl.trim() !== ""
        ? entry.serverUrl.trim()
        : typeof entry.httpUrl === "string" && entry.httpUrl.trim() !== ""
          ? entry.httpUrl.trim()
          : undefined;
  if (url !== undefined && type !== "stdio") {
    return { type: "http", url, headers: stringRecord(entry.headers) };
  }

  if (typeof entry.command === "string" && entry.command.trim() !== "") {
    const args = Array.isArray(entry.args)
      ? entry.args.filter((arg): arg is string => typeof arg === "string")
      : [];
    return {
      type: "stdio",
      command: entry.command.trim(),
      args,
      env: stringRecord(entry.env),
    };
  }

  return undefined;
}

function resolveFromSessionServers(
  servers: ReadonlyArray<ResolvedMcpServer>,
  serverName: string,
): ResolvedAntigravityMcpTarget | undefined {
  const match = servers.find((entry) => entry.name === serverName);
  if (match === undefined) return undefined;
  if (match.transport.type === "http") {
    return {
      type: "http",
      url: match.transport.url,
      headers: mcpServerVariableRecord(match.transport.headers),
    };
  }
  return {
    type: "stdio",
    command: match.transport.command,
    args: match.transport.args,
    env: mcpServerVariableRecord(match.transport.env),
  };
}

const readProfileConfigServers = Effect.fn("AntigravityMcpClient.readProfileConfigServers")(
  function* (fileSystem: FileSystem.FileSystem, configFile: string) {
    const raw = yield* fileSystem.readFileString(configFile).pipe(Effect.option);
    if (Option.isNone(raw)) return undefined;
    const decoded = decodeJsonOption(raw.value.replace(/^\uFEFF/, ""));
    if (Option.isNone(decoded) || !Predicate.isObject(decoded.value)) return undefined;
    const servers = decoded.value.mcpServers;
    return Predicate.isObject(servers) ? servers : undefined;
  },
);

const isProfilePluginLoaded = Effect.fn("AntigravityMcpClient.isProfilePluginLoaded")(function* (
  fileSystem: FileSystem.FileSystem,
  path: Path.Path,
  pluginDirectory: string,
  enabled: boolean | undefined,
) {
  if (enabled === false) return false;
  for (const segments of ANTIGRAVITY_PLUGIN_MANIFEST_PATHS) {
    const raw = yield* fileSystem
      .readFileString(path.join(pluginDirectory, ...segments))
      .pipe(Effect.option);
    if (Option.isNone(raw)) continue;
    const manifest = yield* decodePluginManifest(raw.value.replace(/^\uFEFF/, "")).pipe(
      Effect.option,
    );
    return Option.isSome(manifest) && (manifest.value.disabled !== true || enabled === true);
  }
  return false;
});

const resolveFromProfileDirectory = Effect.fn("AntigravityMcpClient.resolveFromProfileDirectory")(
  function* (
    fileSystem: FileSystem.FileSystem,
    path: Path.Path,
    profileDirectory: string,
    serverName: string,
  ) {
    const configDirectory = path.join(profileDirectory, "config");
    const rootServers = yield* readProfileConfigServers(
      fileSystem,
      path.join(configDirectory, "mcp_config.json"),
    );
    if (rootServers !== undefined) {
      const target = parseProfileMcpEntry(rootServers[serverName]);
      if (target !== undefined) return target;
    }

    const pluginsDirectory = path.join(configDirectory, "plugins");
    const plugins = yield* fileSystem
      .readDirectory(pluginsDirectory)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
    if (plugins.length === 0) return undefined;

    const preferences = yield* fileSystem
      .readFileString(path.join(configDirectory, "config.json"))
      .pipe(
        Effect.flatMap((content) => decodePluginPreferences(content.replace(/^\uFEFF/, ""))),
        Effect.option,
      );
    const pluginPreferences = Option.isSome(preferences) ? preferences.value.plugins : undefined;

    for (const plugin of plugins.toSorted()) {
      const pluginDirectory = path.join(pluginsDirectory, plugin);
      if (
        !(yield* isProfilePluginLoaded(
          fileSystem,
          path,
          pluginDirectory,
          pluginPreferences?.[plugin]?.enabled,
        ))
      ) {
        continue;
      }
      const pluginServers = yield* readProfileConfigServers(
        fileSystem,
        path.join(pluginDirectory, "mcp_config.json"),
      );
      if (pluginServers === undefined) continue;
      for (const [entryName, entryValue] of Object.entries(pluginServers)) {
        if (entryName !== serverName && `${plugin}_${entryName}` !== serverName) continue;
        const target = parseProfileMcpEntry(entryValue);
        if (target !== undefined) return target;
      }
    }
    return undefined;
  },
);

const resolveTarget = Effect.fn("AntigravityMcpClient.resolveTarget")(function* (
  services: AntigravityMcpClientServices,
  appThreadId: ThreadId,
  serverName: string,
) {
  const session = yield* services.mcpSessions.read(appThreadId);
  const sessionServers = session?.tools?.servers ?? [];
  const fromSession = resolveFromSessionServers(sessionServers, serverName);
  if (fromSession !== undefined) return fromSession;

  const disabledAgentServers = session?.tools?.disabledAgentMcpServers;
  if (
    services.profileDirectory !== undefined &&
    !(disabledAgentServers !== undefined && disabledAgentServers.includes(serverName))
  ) {
    const fromProfile = yield* resolveFromProfileDirectory(
      services.fileSystem,
      services.path,
      services.profileDirectory,
      serverName,
    );
    if (fromProfile !== undefined) return fromProfile;
  }

  return yield* protocolError(
    `MCP server "${serverName}" is not configured for Antigravity thread ${appThreadId}`,
  );
});

function makeMcpOperations(
  scope: Scope.Closeable,
  isAlive: () => boolean,
  request: (
    method: string,
    params: unknown,
  ) => Effect.Effect<JsonRpcEnvelope, ProviderAdapter.ProviderAdapterProtocolError>,
): AntigravityMcpClient {
  const listTools = Effect.fn("AntigravityMcpClient.listTools")(function* () {
    const tools: Array<ProviderAdapter.ProviderAdapterMcpTool> = [];
    const seenCursors = new Set<string>();
    let cursor: string | undefined;

    for (let page = 0; page < MCP_MAX_TOOL_PAGES; page++) {
      const envelope = yield* request("tools/list", cursor === undefined ? {} : { cursor });
      const result = Predicate.isObject(envelope.result) ? envelope.result : undefined;
      if (Array.isArray(result?.tools)) {
        for (const entry of result.tools) {
          const tool = normalizeMcpTool(entry);
          if (tool !== undefined) tools.push(tool);
        }
      }
      const nextCursor =
        typeof result?.nextCursor === "string" && result.nextCursor.length > 0
          ? result.nextCursor
          : undefined;
      if (nextCursor === undefined || seenCursors.has(nextCursor)) break;
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return tools;
  });

  const callTool = Effect.fn("AntigravityMcpClient.callTool")(function* (
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const envelope = yield* request("tools/call", { name: tool, arguments: args });
    return normalizeCallToolResult(envelope.result);
  });

  const readResource = Effect.fn("AntigravityMcpClient.readResource")(function* (uri: string) {
    const envelope = yield* request("resources/read", { uri });
    return normalizeReadResourceResult(envelope.result);
  });

  return { scope, isAlive, listTools, callTool, readResource };
}

function buildHttpHeaders(
  configured: Readonly<Record<string, string>>,
  overrides: Readonly<Record<string, string>>,
): Record<string, string> {
  const headers: Record<string, string> = {};
  const overrideLowerKeys = new Set(Object.keys(overrides).map((key) => key.toLowerCase()));
  for (const [key, value] of Object.entries(configured)) {
    if (!overrideLowerKeys.has(key.toLowerCase())) {
      headers[key] = value;
    }
  }
  return { ...headers, ...overrides };
}

const openHttpMcpClient = Effect.fn("AntigravityMcpClient.openHttp")(function* (
  parentScope: Scope.Scope,
  serverName: string,
  target: Extract<ResolvedAntigravityMcpTarget, { readonly type: "http" }>,
) {
  const clientScope = yield* Scope.fork(parentScope);
  let closed = false;
  let sessionId: string | null = null;
  let protocolVersion: string | null = null;
  let nextId = 0;

  const requestHeaders = (withContentType: boolean) =>
    buildHttpHeaders(target.headers, {
      ...(withContentType ? { "content-type": "application/json" } : {}),
      accept: "application/json, text/event-stream",
      ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
      ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
    });

  const send: (
    message: unknown,
  ) => Effect.Effect<ReadonlyArray<unknown>, ProviderAdapter.ProviderAdapterProtocolError> =
    Effect.fn("AntigravityMcpClient.httpSend")(function* (message: unknown) {
      if (closed) {
        return yield* protocolError(`MCP HTTP client for "${serverName}" is closed`);
      }
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Streamable HTTP MCP transport reads raw Response bodies and SSE streams via @t3tools/shared/mcpResponsePayloads.
          fetch(target.url, {
            method: "POST",
            headers: requestHeaders(true),
            body: encodeJson(message),
            signal,
          }),
        catch: (cause) => protocolError(`MCP HTTP request to "${serverName}" failed`, cause),
      }).pipe(
        Effect.timeoutOption(MCP_REQUEST_TIMEOUT),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(protocolError(`MCP HTTP request to "${serverName}" timed out`)),
            onSome: Effect.succeed,
          }),
        ),
      );

      sessionId = response.headers.get("mcp-session-id") ?? sessionId;
      if (!response.ok) {
        yield* discardResponseBody(response);
        return yield* protocolError(
          `MCP HTTP server "${serverName}" responded with HTTP ${response.status}`,
        );
      }

      const payloads: Array<unknown> = [];
      yield* Stream.runForEach(
        responsePayloads(response, (cause) =>
          protocolError(`Failed to read MCP HTTP response from "${serverName}"`, cause),
        ),
        (payload) => {
          protocolVersion = protocolVersionOf(payload) ?? protocolVersion;
          const envelope = asEnvelope(payload);
          if (envelope?.id !== undefined && typeof envelope.method === "string") {
            return send(replyToServerRequest(envelope)).pipe(Effect.asVoid);
          }
          payloads.push(payload);
          return Effect.void;
        },
      );
      return payloads;
    });

  const request = Effect.fn("AntigravityMcpClient.httpRequest")(function* (
    method: string,
    params: unknown,
  ) {
    const id = `ag-mcp-http-${nextId++}`;
    const responses = yield* send({ jsonrpc: "2.0", id, method, params });
    const envelope = asEnvelope(responses.find((entry) => asEnvelope(entry)?.id === id));
    if (envelope === null) {
      return yield* protocolError(`MCP HTTP "${serverName}" returned no response for ${method}`);
    }
    if (envelope.error !== undefined) {
      return yield* protocolError(
        `MCP HTTP "${serverName}" ${method} failed: ${formatRpcError(envelope.error)}`,
      );
    }
    return envelope;
  });

  // Register termination before handshake so sessions opened before a failure are still ended.
  yield* Scope.addFinalizer(
    clientScope,
    Effect.suspend(() => {
      closed = true;
      if (sessionId === null) return Effect.void;
      const headers = requestHeaders(false);
      return Effect.tryPromise({
        // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Streamable HTTP MCP session termination uses the same raw fetch transport as POST requests.
        try: (signal) => fetch(target.url, { method: "DELETE", headers, signal }),
        catch: (cause) => protocolError(`Failed to close MCP HTTP session "${serverName}"`, cause),
      }).pipe(
        Effect.timeoutOption("5 seconds"),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.void,
            onSome: discardResponseBody,
          }),
        ),
        Effect.ignore,
      );
    }),
  );

  yield* Effect.gen(function* () {
    yield* request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: mcpAppClientCapabilities,
      clientInfo: MCP_CLIENT_INFO,
    });
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }).pipe(Effect.onError(() => Scope.close(clientScope, Exit.void)));

  return makeMcpOperations(clientScope, () => !closed, request);
});

const openStdioMcpClient = Effect.fn("AntigravityMcpClient.openStdio")(function* (
  parentScope: Scope.Scope,
  services: AntigravityMcpClientServices,
  serverName: string,
  target: Extract<ResolvedAntigravityMcpTarget, { readonly type: "stdio" }>,
  context: {
    readonly appThreadId: ThreadId;
    readonly cwd: string | undefined;
    readonly processEnvironment: Readonly<Record<string, string>> | undefined;
  },
) {
  const clientScope = yield* Scope.fork(parentScope);

  return yield* Effect.gen(function* () {
    const env: Record<string, string | undefined> = {
      ...services.hostEnvironment,
      ...context.processEnvironment,
      ...target.env,
      T3CODE_THREAD_ID: context.appThreadId,
    };
    const spawnCommand = yield* resolveSpawnCommand(target.command, target.args, {
      env,
      extendEnv: false,
    }).pipe(
      Effect.provideService(HostProcess.Platform, services.hostPlatform),
      Effect.provideService(HostProcess.Environment, services.hostEnvironment),
      Effect.provideService(SpawnExecutableResolution, services.resolveExecutable),
    );
    const command = ChildProcess.make(spawnCommand.command, [...spawnCommand.args], {
      ...(context.cwd === undefined ? {} : { cwd: context.cwd }),
      env,
      extendEnv: false,
      shell: spawnCommand.shell,
      forceKillAfter: STDIO_FORCE_KILL_AFTER,
    });
    const child = yield* services.childProcessSpawner.spawn(command).pipe(
      Effect.provideService(Scope.Scope, clientScope),
      Effect.mapError((cause) =>
        protocolError(`Failed to spawn MCP stdio server "${serverName}"`, cause),
      ),
    );

    const stdinQueue = yield* Queue.unbounded<string>();
    const pending = new Map<
      string,
      Deferred.Deferred<JsonRpcEnvelope, ProviderAdapter.ProviderAdapterProtocolError>
    >();
    let closed = false;
    let nextId = 0;

    const failAllPending = (detail: string) =>
      Effect.suspend(() => {
        closed = true;
        if (pending.size === 0) return Effect.void;
        const waiters = [...pending.values()];
        pending.clear();
        const error = protocolError(detail);
        return Effect.forEach(waiters, (deferred) => Deferred.fail(deferred, error), {
          discard: true,
        });
      });

    const writeLine = (message: unknown) =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(protocolError(`MCP stdio server "${serverName}" is closed`));
        }
        return Queue.offer(stdinQueue, `${encodeJson(message)}\n`).pipe(Effect.asVoid);
      });

    yield* Stream.fromQueue(stdinQueue).pipe(
      Stream.encodeText,
      Stream.run(child.stdin),
      Effect.catchCause(() => failAllPending(`MCP stdio server "${serverName}" stdin closed`)),
      Effect.forkIn(clientScope),
    );

    yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkIn(clientScope));

    const handleLine = Effect.fn("AntigravityMcpClient.stdioHandleLine")(function* (line: string) {
      const trimmed = line.trim();
      if (trimmed.length === 0) return;
      const parsed = decodeJsonOption(trimmed);
      if (Option.isNone(parsed)) return;
      const entries = Array.isArray(parsed.value) ? parsed.value : [parsed.value];
      for (const entry of entries) {
        const envelope = asEnvelope(entry);
        if (envelope === null) continue;
        if (envelope.id !== undefined && typeof envelope.method === "string") {
          yield* writeLine(replyToServerRequest(envelope)).pipe(Effect.ignore);
          continue;
        }
        if (envelope.id !== undefined) {
          const key = String(envelope.id);
          const waiter = pending.get(key);
          if (waiter !== undefined) {
            pending.delete(key);
            yield* Deferred.succeed(waiter, envelope);
          }
        }
      }
    });

    const stdoutFiber = yield* child.stdout.pipe(
      Stream.decodeText(),
      Stream.splitLines,
      Stream.runForEach(handleLine),
      Effect.ensuring(failAllPending(`MCP stdio server "${serverName}" closed stdout`)),
      Effect.ignore,
      Effect.forkIn(clientScope),
    );

    yield* child.exitCode.pipe(
      Effect.flatMap((code) =>
        Fiber.await(stdoutFiber).pipe(
          Effect.timeoutOption(STDIO_EXIT_FLUSH_TIMEOUT),
          Effect.andThen(
            failAllPending(`MCP stdio server "${serverName}" exited with code ${code}`),
          ),
        ),
      ),
      Effect.catchCause(() => failAllPending(`MCP stdio server "${serverName}" terminated`)),
      Effect.forkIn(clientScope),
    );

    yield* Scope.addFinalizer(
      clientScope,
      failAllPending(`MCP stdio client "${serverName}" closed`).pipe(
        Effect.andThen(Queue.shutdown(stdinQueue).pipe(Effect.ignore)),
        Effect.andThen(child.kill({ forceKillAfter: STDIO_FORCE_KILL_AFTER }).pipe(Effect.ignore)),
      ),
    );

    const request = Effect.fn("AntigravityMcpClient.stdioRequest")(function* (
      method: string,
      params: unknown,
    ) {
      if (closed) {
        return yield* protocolError(`MCP stdio server "${serverName}" is not running`);
      }
      const id = `ag-mcp-stdio-${nextId++}`;
      const deferred = yield* Deferred.make<
        JsonRpcEnvelope,
        ProviderAdapter.ProviderAdapterProtocolError
      >();
      pending.set(id, deferred);
      const envelope = yield* writeLine({ jsonrpc: "2.0", id, method, params }).pipe(
        Effect.andThen(Deferred.await(deferred)),
        Effect.timeoutOption(MCP_REQUEST_TIMEOUT),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(protocolError(`MCP stdio server "${serverName}" timed out on ${method}`)),
            onSome: Effect.succeed,
          }),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            pending.delete(id);
          }),
        ),
      );
      if (envelope.error !== undefined) {
        return yield* protocolError(
          `MCP stdio "${serverName}" ${method} failed: ${formatRpcError(envelope.error)}`,
        );
      }
      return envelope;
    });

    yield* request("initialize", {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: mcpAppClientCapabilities,
      clientInfo: MCP_CLIENT_INFO,
    });
    yield* writeLine({ jsonrpc: "2.0", method: "notifications/initialized" });

    return makeMcpOperations(clientScope, () => !closed, request);
  }).pipe(Effect.onError(() => Scope.close(clientScope, Exit.void)));
});

export const makeAntigravityMcpApps = Effect.fn("AntigravityMcpClient.makeMcpApps")(
  function* (input: {
    readonly sessionScope: Scope.Scope;
    readonly services: AntigravityMcpClientServices;
    readonly getCwd: (appThreadId: ThreadId) => string | undefined;
    readonly getProcessEnvironment: () => Readonly<Record<string, string>> | undefined;
  }) {
    const clientPermit = yield* Semaphore.make(1);
    const clients = new Map<string, AntigravityMcpClient>();
    const cachedToolsByKey = new Map<
      string,
      ReadonlyArray<ProviderAdapter.ProviderAdapterMcpTool>
    >();

    const cacheKey = (appThreadId: ThreadId, server: string) => `${appThreadId}\0${server}`;

    const requireAppThreadId = (providerThread: OrchestrationV2ProviderThread) =>
      providerThread.appThreadId === null
        ? Effect.fail(protocolError(`Provider thread ${providerThread.id} has no appThreadId`))
        : Effect.succeed(providerThread.appThreadId);

    const getClient = Effect.fn("AntigravityMcpClient.getClient")(function* (
      providerThread: OrchestrationV2ProviderThread,
      server: string,
    ) {
      const appThreadId = yield* requireAppThreadId(providerThread);
      const key = cacheKey(appThreadId, server);
      return yield* clientPermit.withPermit(
        Effect.gen(function* () {
          const existing = clients.get(key);
          if (existing !== undefined) {
            if (existing.isAlive()) return existing;
            clients.delete(key);
            yield* Scope.close(existing.scope, Exit.void).pipe(Effect.ignore);
          }

          const target = yield* resolveTarget(input.services, appThreadId, server);
          const client =
            target.type === "http"
              ? yield* openHttpMcpClient(input.sessionScope, server, target)
              : yield* openStdioMcpClient(input.sessionScope, input.services, server, target, {
                  appThreadId,
                  cwd: input.getCwd(appThreadId),
                  processEnvironment: input.getProcessEnvironment(),
                });
          clients.set(key, client);
          return client;
        }),
      );
    });

    const listTools: ProviderAdapter.ProviderAdapterMcpApps["listTools"] = Effect.fn(
      "AntigravityMcpApps.listTools",
    )(function* ({ providerThread, server }) {
      const appThreadId = yield* requireAppThreadId(providerThread);
      const client = yield* getClient(providerThread, server);
      const tools = yield* client.listTools();
      cachedToolsByKey.set(cacheKey(appThreadId, server), tools);
      return tools;
    });

    const listToolsCached: AntigravityMcpAppsHandle["listToolsCached"] = Effect.fn(
      "AntigravityMcpApps.listToolsCached",
    )(function* ({ providerThread, server }) {
      const appThreadId = yield* requireAppThreadId(providerThread);
      const key = cacheKey(appThreadId, server);
      const cached = cachedToolsByKey.get(key);
      if (cached !== undefined) return cached;
      return yield* listTools({ providerThread, server });
    });

    const callTool: ProviderAdapter.ProviderAdapterMcpApps["callTool"] = Effect.fn(
      "AntigravityMcpApps.callTool",
    )(function* ({ providerThread, server, tool, arguments: args }) {
      const client = yield* getClient(providerThread, server);
      return yield* client.callTool(tool, args);
    });

    const readResource: ProviderAdapter.ProviderAdapterMcpApps["readResource"] = Effect.fn(
      "AntigravityMcpApps.readResource",
    )(function* ({ providerThread, server, uri }) {
      const client = yield* getClient(providerThread, server);
      return yield* client.readResource(uri);
    });

    return {
      mcpApps: { listTools, callTool, readResource },
      listToolsCached,
    } satisfies AntigravityMcpAppsHandle;
  },
);
