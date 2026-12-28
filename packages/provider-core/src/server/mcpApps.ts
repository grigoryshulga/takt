// oxlint-disable effecttsgo/node-builtin-import -- Attachment ids stay byte-compatible with the server attachment store.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import { mcpServerVariableRecord, type ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import {
  injectMcpAppCsp,
  MCP_APP_EXTENSION_ID,
  MCP_APP_MAX_HTML_BYTES,
  MCP_APP_MIME_TYPE,
  MCP_APP_OUTPUT_KEY,
  MCP_APP_RESOURCE_SCHEME,
  mcpAppToolResourceUri,
  readMcpAppCsp,
  readMcpAppPermissions,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import {
  resolveSpawnCommand,
  SpawnExecutableResolution,
  type SpawnExecutableResolver,
} from "@t3tools/shared/shell";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as ChildProcess from "effect/process/ChildProcess";
import type * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Deferred from "effect/Deferred";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import type * as McpProviderSessions from "./McpProviderSessions.ts";
import * as ProviderAdapter from "./ProviderAdapter.ts";

export type { McpAppReference };

const MCP_PROTOCOL_VERSION = "2025-06-18";
const MCP_CLIENT_INFO = { name: "t3-code-mcp-apps", version: "0.0.0" } as const;
const MCP_REQUEST_TIMEOUT: Duration.Input = "30 seconds";
const STDIO_FORCE_KILL_AFTER: Duration.Input = "2 seconds";
const STDIO_EXIT_FLUSH_TIMEOUT: Duration.Input = "250 millis";
const MCP_MAX_TOOL_PAGES = 32;

const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

interface JsonRpcEnvelope {
  readonly jsonrpc?: unknown;
  readonly id?: unknown;
  readonly method?: unknown;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: unknown;
}

export type McpUserClientTarget =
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

export interface McpAppsClientServices {
  readonly mcpSessions: McpProviderSessions.McpProviderSessions["Service"];
  readonly childProcessSpawner: ChildProcessSpawner.ChildProcessSpawner["Service"];
  readonly resolveExecutable: SpawnExecutableResolver;
  readonly hostPlatform: NodeJS.Platform;
  readonly hostEnvironment: NodeJS.ProcessEnv;
  readonly getCwd: (appThreadId: ThreadId) => string | undefined;
  readonly getProcessEnvironment: () =>
    | NodeJS.ProcessEnv
    | Readonly<Record<string, string>>
    | undefined;
  readonly requestTimeout?: Duration.Input | undefined;
}

export interface McpUserClient {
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
  readonly isAlive: () => boolean;
}

export interface McpUserClientHandle {
  readonly mcpApps: ProviderAdapter.ProviderAdapterMcpApps;
  readonly listToolsCached: (input: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly server: string;
  }) => Effect.Effect<
    ReadonlyArray<ProviderAdapter.ProviderAdapterMcpTool>,
    ProviderAdapter.ProviderAdapterError
  >;
}

const protocolError = (driver: ProviderDriverKind, detail: string, cause?: unknown) =>
  new ProviderAdapter.ProviderAdapterProtocolError({
    driver,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

// ── SAP ADE widget suppression rules ─────────────────────────────────

const MATERIALIZABLE_SAP_WIDGET_TOOLS = new Set(["sap_dataset_compose", "sap_dataset_query"]);

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return Predicate.isObject(value) && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function unwrapTaggedValue(value: unknown): unknown {
  const record = asRecord(value);
  return record !== undefined && typeof record.type === "string" && "value" in record
    ? record.value
    : value;
}

export function extractMcpToolArguments(
  input: unknown,
): Readonly<Record<string, unknown>> | undefined {
  const record = asRecord(input);
  if (record === undefined) return undefined;
  return asRecord(record.Arguments) ?? asRecord(record.arguments) ?? record;
}

export function isMcpAppWidgetSuppressed(toolInput: unknown): boolean {
  const args = extractMcpToolArguments(toolInput);
  if (args?.suppressWidget === true) return true;
  return asRecord(args?.args)?.suppressWidget === true;
}

function hasSapShowWidgetOptIn(
  toolName: string,
  args: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (args?.showWidget === true) return true;
  if (toolName === "sap_operation_read") {
    return asRecord(args?.args)?.showWidget === true;
  }
  return false;
}

export function shouldSkipMcpAppToolListFallback(
  toolName: string | undefined,
  toolInput: unknown,
): boolean {
  if (isMcpAppWidgetSuppressed(toolInput)) return true;
  if (toolName === undefined || !toolName.startsWith("sap_")) return false;
  const args = extractMcpToolArguments(toolInput);
  if (toolName === "sap_pr_commit") {
    return args?.dryRun === true && args?.showWidget !== true;
  }
  if (!hasSapShowWidgetOptIn(toolName, args)) {
    return true;
  }
  if (MATERIALIZABLE_SAP_WIDGET_TOOLS.has(toolName) && args?.materialize === false) {
    return true;
  }
  return false;
}

export function extractMcpAppResourceUriFromPayload(value: unknown): string | undefined {
  const record = asRecord(value);
  if (record === undefined) return undefined;
  const direct = mcpAppToolResourceUri(record._meta);
  if (direct !== undefined) return direct;
  const nestedResult = asRecord(record.result);
  const fromResult =
    nestedResult === undefined ? undefined : mcpAppToolResourceUri(nestedResult._meta);
  if (fromResult !== undefined) return fromResult;
  const nestedStructured = asRecord(record.structuredContent);
  return nestedStructured === undefined ? undefined : mcpAppToolResourceUri(nestedStructured._meta);
}

export function resolveMcpAppResourceUri(input: {
  readonly toolName: string | undefined;
  readonly toolInput: unknown;
  readonly callResult?: unknown;
  readonly listedToolMeta?: unknown;
}): string | undefined {
  if (isMcpAppWidgetSuppressed(input.toolInput)) return undefined;
  const fromResult = extractMcpAppResourceUriFromPayload(input.callResult);
  if (fromResult !== undefined) return fromResult;
  if (shouldSkipMcpAppToolListFallback(input.toolName, input.toolInput)) return undefined;
  return mcpAppToolResourceUri(input.listedToolMeta);
}

export function resolveClaudeMcpAppResourceUri(
  tool: { readonly name?: string; readonly _meta?: unknown } | undefined,
  toolInput: { readonly type?: string; readonly value?: unknown } | unknown,
  callOutput: { readonly type?: string; readonly value?: unknown } | unknown,
): string | undefined {
  return resolveMcpAppResourceUri({
    toolName: tool?.name,
    toolInput: unwrapTaggedValue(toolInput),
    callResult: unwrapTaggedValue(callOutput),
    listedToolMeta: tool?._meta,
  });
}

// Only an MCP tool row may carry an app reference; raw tool output must not forge one.
export function withoutForgedMcpApp(output: unknown): unknown {
  if (output === undefined) return undefined;
  return compactDynamicToolOutput(output)?.[MCP_APP_OUTPUT_KEY] === undefined
    ? output
    : { result: output };
}

// ── MCP app HTML snapshot ────────────────────────────────────────────

const ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS = 80;
const PENDING_ATTACHMENT_THREAD_SEGMENT = "pending";
const encoder = new TextEncoder();

function safeThreadSegment(threadId: string): string | null {
  const segment = threadId
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/gi, "-")
    .replace(/-+/g, "-")
    .replace(/^[-_]+|[-_]+$/g, "")
    .slice(0, ATTACHMENT_ID_THREAD_SEGMENT_MAX_CHARS)
    .replace(/[-_]+$/g, "");
  if (segment.length === 0) return null;
  return segment === PENDING_ATTACHMENT_THREAD_SEGMENT ? "_pending" : segment;
}

export function createMcpAppAttachmentId(threadId: ThreadId | string): string | null {
  const segment = safeThreadSegment(threadId);
  if (segment === null) return null;
  return `${segment}-${NodeCrypto.randomUUID()}-html`;
}

export function resolveMcpAppAttachmentPath(input: {
  readonly attachmentsDir: string;
  readonly attachmentId: string;
}): string | null {
  const normalized = NodePath.normalize(input.attachmentId).replace(/^[/\\]+/, "");
  if (
    normalized.length === 0 ||
    normalized.startsWith("..") ||
    normalized.includes("\0") ||
    normalized.includes("/") ||
    normalized.includes("\\") ||
    normalized.includes(".")
  ) {
    return null;
  }
  const root = NodePath.resolve(input.attachmentsDir);
  const filePath = NodePath.resolve(NodePath.join(root, `${normalized}.html`));
  const relative = NodePath.relative(root, filePath);
  return relative !== "" && !relative.startsWith("..") && !NodePath.isAbsolute(relative)
    ? filePath
    : null;
}

export const removeMcpAppAttachment = Effect.fn("McpApps.removeAttachment")(function* (input: {
  readonly attachmentsDir: string;
  readonly attachmentId: string;
}) {
  const filePath = resolveMcpAppAttachmentPath(input);
  if (filePath === null) return;
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore);
});

function readMcpAppDocument(
  contents: ReadonlyArray<unknown>,
  uri: string,
): { readonly html: string | null; readonly meta: unknown } | undefined {
  for (const content of contents) {
    if (!Predicate.isObject(content)) continue;
    if (content.uri !== undefined && content.uri !== uri) continue;
    const mimeType = typeof content.mimeType === "string" ? content.mimeType : "";
    if (mimeType.replace(/\s+/g, "").toLowerCase() !== MCP_APP_MIME_TYPE) continue;
    // Bound before decoding to avoid oversized copies; UTF-8 is at least string length, base64 decodes to 3/4.
    const html =
      typeof content.text === "string"
        ? content.text.length > MCP_APP_MAX_HTML_BYTES
          ? null
          : content.text
        : typeof content.blob === "string"
          ? content.blob.length > Math.ceil(MCP_APP_MAX_HTML_BYTES / 3) * 4
            ? null
            : Buffer.from(content.blob, "base64").toString("utf8")
          : undefined;
    if (html === null) return { html: null, meta: undefined };
    if (html === undefined || html.trim() === "") continue;
    const meta = Predicate.isObject(content._meta) ? content._meta.ui : undefined;
    return { html, meta };
  }
  return undefined;
}

export const snapshotMcpApp = Effect.fn("McpApps.snapshot")(function* (input: {
  readonly attachmentsDir: string;
  readonly threadId: ThreadId;
  readonly server: string;
  readonly tool: string;
  readonly resourceUri: string;
  readonly contents: ReadonlyArray<unknown>;
}) {
  if (!input.resourceUri.startsWith(MCP_APP_RESOURCE_SCHEME)) return undefined;
  const document = readMcpAppDocument(input.contents, input.resourceUri);
  if (document === undefined) return undefined;
  if (document.html === null || encoder.encode(document.html).byteLength > MCP_APP_MAX_HTML_BYTES) {
    yield* Effect.logWarning("MCP app document exceeds the size limit.", {
      server: input.server,
      resourceUri: input.resourceUri,
    });
    return undefined;
  }
  const attachmentId = createMcpAppAttachmentId(input.threadId);
  const filePath =
    attachmentId === null
      ? null
      : resolveMcpAppAttachmentPath({ attachmentsDir: input.attachmentsDir, attachmentId });
  if (attachmentId === null || filePath === null) return undefined;
  const html = document.html;
  const ui = Predicate.isObject(document.meta) ? document.meta : {};
  const csp = readMcpAppCsp(ui.csp);
  const fileSystem = yield* FileSystem.FileSystem;
  // Failed or interrupted writes remove documents that thread deletion cannot yet find.
  yield* fileSystem
    .writeFileString(filePath, injectMcpAppCsp(html, csp))
    .pipe(Effect.onError(() => fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore)));
  const permissions = readMcpAppPermissions(ui.permissions);
  return {
    attachmentId,
    server: input.server,
    tool: input.tool,
    resourceUri: input.resourceUri,
    ...(csp === undefined ? {} : { csp }),
    ...(permissions === undefined ? {} : { permissions }),
    ...(typeof ui.prefersBorder === "boolean" ? { prefersBorder: ui.prefersBorder } : {}),
  } satisfies McpAppReference;
});

// ── Shared MCP user-server client ────────────────────────────────────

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

function makeMcpOperations(
  isAlive: () => boolean,
  request: (
    method: string,
    params: unknown,
  ) => Effect.Effect<JsonRpcEnvelope, ProviderAdapter.ProviderAdapterProtocolError>,
): McpUserClient {
  const listTools = Effect.fn("McpAppsClient.listTools")(function* () {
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

  const callTool = Effect.fn("McpAppsClient.callTool")(function* (
    tool: string,
    args: Readonly<Record<string, unknown>>,
  ) {
    const envelope = yield* request("tools/call", { name: tool, arguments: args });
    return normalizeCallToolResult(envelope.result);
  });

  const readResource = Effect.fn("McpAppsClient.readResource")(function* (uri: string) {
    const envelope = yield* request("resources/read", { uri });
    return normalizeReadResourceResult(envelope.result);
  });

  return { isAlive, listTools, callTool, readResource };
}

const openHttpMcpClient = Effect.fn("McpAppsClient.openHttp")(function* (input: {
  readonly parentScope: Scope.Scope;
  readonly driver: ProviderDriverKind;
  readonly serverName: string;
  readonly target: Extract<McpUserClientTarget, { readonly type: "http" }>;
  readonly requestTimeout: Duration.Input;
  readonly clientInfo: typeof MCP_CLIENT_INFO;
}) {
  const clientScope = yield* Scope.fork(input.parentScope);
  let closed = false;
  let sessionId: string | null = null;
  let protocolVersion: string | null = null;
  let nextId = 0;
  const fail = (detail: string, cause?: unknown) => protocolError(input.driver, detail, cause);

  const requestHeaders = (withContentType: boolean) =>
    buildHttpHeaders(input.target.headers, {
      ...(withContentType ? { "content-type": "application/json" } : {}),
      accept: "application/json, text/event-stream",
      ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
      ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
    });

  const send: (
    message: unknown,
  ) => Effect.Effect<ReadonlyArray<unknown>, ProviderAdapter.ProviderAdapterProtocolError> =
    Effect.fn("McpAppsClient.httpSend")(function* (message: unknown) {
      if (closed) {
        return yield* fail(`MCP HTTP client for "${input.serverName}" is closed`);
      }
      const response = yield* Effect.tryPromise({
        try: (signal) =>
          // oxlint-disable-next-line effecttsgo/global-fetch-in-effect -- Streamable HTTP MCP transport reads raw Response bodies and SSE streams via @t3tools/shared/mcpResponsePayloads.
          fetch(input.target.url, {
            method: "POST",
            headers: requestHeaders(true),
            body: encodeJson(message),
            signal,
          }),
        catch: (cause) => fail(`MCP HTTP request to "${input.serverName}" failed`, cause),
      }).pipe(
        Effect.timeoutOption(input.requestTimeout),
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(fail(`MCP HTTP request to "${input.serverName}" timed out`)),
            onSome: Effect.succeed,
          }),
        ),
      );

      sessionId = response.headers.get("mcp-session-id") ?? sessionId;
      if (!response.ok) {
        yield* discardResponseBody(response);
        return yield* fail(
          `MCP HTTP server "${input.serverName}" responded with HTTP ${response.status}`,
        );
      }

      const payloads: Array<unknown> = [];
      yield* Stream.runForEach(
        responsePayloads(response, (cause) =>
          fail(`Failed to read MCP HTTP response from "${input.serverName}"`, cause),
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

  const request = Effect.fn("McpAppsClient.httpRequest")(function* (
    method: string,
    params: unknown,
  ) {
    const id = `t3-mcp-http-${nextId++}`;
    const responses = yield* send({ jsonrpc: "2.0", id, method, params });
    const envelope = asEnvelope(responses.find((entry) => asEnvelope(entry)?.id === id));
    if (envelope === null) {
      return yield* fail(`MCP HTTP "${input.serverName}" returned no response for ${method}`);
    }
    if (envelope.error !== undefined) {
      return yield* fail(
        `MCP HTTP "${input.serverName}" ${method} failed: ${formatRpcError(envelope.error)}`,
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
        try: (signal) => fetch(input.target.url, { method: "DELETE", headers, signal }),
        catch: (cause) => fail(`Failed to close MCP HTTP session "${input.serverName}"`, cause),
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
      clientInfo: input.clientInfo,
    });
    yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
  }).pipe(Effect.onError(() => Scope.close(clientScope, Exit.void)));

  return { client: makeMcpOperations(() => !closed, request), scope: clientScope };
});

const openStdioMcpClient = Effect.fn("McpAppsClient.openStdio")(function* (input: {
  readonly parentScope: Scope.Scope;
  readonly driver: ProviderDriverKind;
  readonly services: McpAppsClientServices;
  readonly serverName: string;
  readonly target: Extract<McpUserClientTarget, { readonly type: "stdio" }>;
  readonly context: {
    readonly appThreadId: ThreadId;
    readonly cwd: string | undefined;
    readonly processEnvironment: NodeJS.ProcessEnv | Readonly<Record<string, string>> | undefined;
  };
}) {
  const clientScope = yield* Scope.fork(input.parentScope);
  const fail = (detail: string, cause?: unknown) => protocolError(input.driver, detail, cause);

  return yield* Effect.gen(function* () {
    const env: Record<string, string | undefined> = {
      ...input.services.hostEnvironment,
      ...input.context.processEnvironment,
      ...input.target.env,
      T3CODE_THREAD_ID: input.context.appThreadId,
    };
    const spawnCommand = yield* resolveSpawnCommand(input.target.command, input.target.args, {
      env,
      extendEnv: false,
    }).pipe(
      Effect.provideService(HostProcess.Platform, input.services.hostPlatform),
      Effect.provideService(HostProcess.Environment, input.services.hostEnvironment),
      Effect.provideService(SpawnExecutableResolution, input.services.resolveExecutable),
    );
    const command = ChildProcess.make(spawnCommand.command, [...spawnCommand.args], {
      ...(input.context.cwd === undefined ? {} : { cwd: input.context.cwd }),
      env,
      extendEnv: false,
      shell: spawnCommand.shell,
      forceKillAfter: STDIO_FORCE_KILL_AFTER,
    });
    const child = yield* input.services.childProcessSpawner.spawn(command).pipe(
      Effect.provideService(Scope.Scope, clientScope),
      Effect.mapError((cause) =>
        fail(`Failed to spawn MCP stdio server "${input.serverName}"`, cause),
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
        const error = fail(detail);
        return Effect.forEach(waiters, (deferred) => Deferred.fail(deferred, error), {
          discard: true,
        });
      });

    const writeLine = (message: unknown) =>
      Effect.suspend(() => {
        if (closed) {
          return Effect.fail(fail(`MCP stdio server "${input.serverName}" is closed`));
        }
        return Queue.offer(stdinQueue, `${encodeJson(message)}\n`).pipe(Effect.asVoid);
      });

    yield* Stream.fromQueue(stdinQueue).pipe(
      Stream.encodeText,
      Stream.run(child.stdin),
      Effect.catchCause(() =>
        failAllPending(`MCP stdio server "${input.serverName}" stdin closed`),
      ),
      Effect.forkIn(clientScope),
    );

    yield* Stream.runDrain(child.stderr).pipe(Effect.ignore, Effect.forkIn(clientScope));

    const handleLine = Effect.fn("McpAppsClient.stdioHandleLine")(function* (line: string) {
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
      Effect.ensuring(failAllPending(`MCP stdio server "${input.serverName}" closed stdout`)),
      Effect.ignore,
      Effect.forkIn(clientScope),
    );

    yield* child.exitCode.pipe(
      Effect.flatMap((code) =>
        Fiber.await(stdoutFiber).pipe(
          Effect.timeoutOption(STDIO_EXIT_FLUSH_TIMEOUT),
          Effect.andThen(
            failAllPending(`MCP stdio server "${input.serverName}" exited with code ${code}`),
          ),
        ),
      ),
      Effect.catchCause(() => failAllPending(`MCP stdio server "${input.serverName}" terminated`)),
      Effect.forkIn(clientScope),
    );

    yield* Scope.addFinalizer(
      clientScope,
      failAllPending(`MCP stdio client "${input.serverName}" closed`).pipe(
        Effect.andThen(Queue.shutdown(stdinQueue).pipe(Effect.ignore)),
        Effect.andThen(child.kill({ forceKillAfter: STDIO_FORCE_KILL_AFTER }).pipe(Effect.ignore)),
      ),
    );

    const request = Effect.fn("McpAppsClient.stdioRequest")(function* (
      method: string,
      params: unknown,
    ) {
      if (closed) {
        return yield* fail(`MCP stdio server "${input.serverName}" is not running`);
      }
      const id = `t3-mcp-stdio-${nextId++}`;
      const deferred = yield* Deferred.make<
        JsonRpcEnvelope,
        ProviderAdapter.ProviderAdapterProtocolError
      >();
      pending.set(id, deferred);
      const envelope = yield* writeLine({ jsonrpc: "2.0", id, method, params }).pipe(
        Effect.andThen(Deferred.await(deferred)),
        Effect.timeoutOption(input.services.requestTimeout ?? MCP_REQUEST_TIMEOUT),
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(fail(`MCP stdio server "${input.serverName}" timed out on ${method}`)),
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
        return yield* fail(
          `MCP stdio "${input.serverName}" ${method} failed: ${formatRpcError(envelope.error)}`,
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

    return { client: makeMcpOperations(() => !closed, request), scope: clientScope };
  }).pipe(Effect.onError(() => Scope.close(clientScope, Exit.void)));
});

const recordKey = (record: Readonly<Record<string, string>>) =>
  JSON.stringify(Object.entries(record).toSorted(([left], [right]) => left.localeCompare(right)));

function targetKey(target: McpUserClientTarget): string {
  return target.type === "http"
    ? `http|${target.url}|${recordKey(target.headers)}`
    : `stdio|${target.command}|${JSON.stringify(target.args)}|${recordKey(target.env)}`;
}

function resolveMcpServerEntry(
  driver: ProviderDriverKind,
  match: ResolvedMcpServer | undefined,
  appThreadId: ThreadId,
  serverName: string,
): Effect.Effect<McpUserClientTarget, ProviderAdapter.ProviderAdapterProtocolError> {
  if (match === undefined) {
    return Effect.fail(
      protocolError(
        driver,
        `MCP server "${serverName}" is not configured for thread ${appThreadId}`,
      ),
    );
  }
  if (match.transport.type === "http") {
    return Effect.succeed({
      type: "http",
      url: match.transport.url,
      headers: mcpServerVariableRecord(match.transport.headers),
    });
  }
  if (match.transport.type === "stdio") {
    return Effect.succeed({
      type: "stdio",
      command: match.transport.command,
      args: match.transport.args,
      env: mcpServerVariableRecord(match.transport.env),
    });
  }
  return Effect.fail(
    protocolError(
      driver,
      `MCP server "${serverName}" uses an unsupported transport for thread ${appThreadId}`,
    ),
  );
}

export const makeMcpUserClient = Effect.fn("McpAppsClient.make")(function* (input: {
  readonly sessionScope: Scope.Scope;
  readonly driver: ProviderDriverKind;
  readonly services: McpAppsClientServices;
  readonly clientInfo?: typeof MCP_CLIENT_INFO;
}) {
  const permit = yield* Semaphore.make(1);
  const clients = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly client: McpUserClient;
      readonly scope: Scope.Closeable;
    }
  >();
  const cachedTools = new Map<
    string,
    {
      readonly fingerprint: string;
      readonly tools: ReadonlyArray<ProviderAdapter.ProviderAdapterMcpTool>;
    }
  >();
  const requestTimeout = input.services.requestTimeout ?? MCP_REQUEST_TIMEOUT;
  const clientInfo = input.clientInfo ?? MCP_CLIENT_INFO;

  const cacheKey = (appThreadId: ThreadId, server: string) => `${appThreadId}\0${server}`;
  const requireAppThreadId = (providerThread: OrchestrationV2ProviderThread) =>
    providerThread.appThreadId === null
      ? Effect.fail(
          protocolError(input.driver, `Provider thread ${providerThread.id} has no appThreadId`),
        )
      : Effect.succeed(providerThread.appThreadId);

  const resolveContext = Effect.fn("McpAppsClient.resolveContext")(function* (
    providerThread: OrchestrationV2ProviderThread,
    server: string,
  ) {
    const appThreadId = yield* requireAppThreadId(providerThread);
    const session = yield* input.services.mcpSessions.read(appThreadId);
    const match = session?.tools?.servers.find((entry) => entry.name === server);
    const target = yield* resolveMcpServerEntry(input.driver, match, appThreadId, server);
    const fingerprint = `${session?.tools?.fingerprint ?? ""}\0${targetKey(target)}`;
    return { appThreadId, target, fingerprint, key: cacheKey(appThreadId, server) };
  });

  const openClient = (
    appThreadId: ThreadId,
    server: string,
    target: McpUserClientTarget,
  ): Effect.Effect<
    { readonly client: McpUserClient; readonly scope: Scope.Closeable },
    ProviderAdapter.ProviderAdapterProtocolError
  > =>
    target.type === "http"
      ? openHttpMcpClient({
          parentScope: input.sessionScope,
          driver: input.driver,
          serverName: server,
          target,
          requestTimeout,
          clientInfo,
        })
      : openStdioMcpClient({
          parentScope: input.sessionScope,
          driver: input.driver,
          services: input.services,
          serverName: server,
          target,
          context: {
            appThreadId,
            cwd: input.services.getCwd(appThreadId),
            processEnvironment: input.services.getProcessEnvironment(),
          },
        });

  const getResolvedClient = Effect.fn("McpAppsClient.getClient")(function* (
    providerThread: OrchestrationV2ProviderThread,
    server: string,
  ) {
    const context = yield* resolveContext(providerThread, server);
    const client = yield* permit.withPermit(
      Effect.gen(function* () {
        const existing = clients.get(context.key);
        if (existing !== undefined) {
          if (existing.fingerprint === context.fingerprint && existing.client.isAlive()) {
            return existing.client;
          }
          clients.delete(context.key);
          cachedTools.delete(context.key);
          yield* Scope.close(existing.scope, Exit.void).pipe(Effect.ignore);
        }
        const opened = yield* openClient(context.appThreadId, server, context.target);
        clients.set(context.key, {
          fingerprint: context.fingerprint,
          client: opened.client,
          scope: opened.scope,
        });
        return opened.client;
      }),
    );
    return { ...context, client };
  });

  const listTools: ProviderAdapter.ProviderAdapterMcpApps["listTools"] = Effect.fn(
    "McpAppsClient.mcpListTools",
  )(function* ({ providerThread, server }) {
    const resolved = yield* getResolvedClient(providerThread, server);
    const tools = yield* resolved.client.listTools();
    cachedTools.set(resolved.key, { fingerprint: resolved.fingerprint, tools });
    return tools;
  });

  const listToolsCached: McpUserClientHandle["listToolsCached"] = Effect.fn(
    "McpAppsClient.listToolsCached",
  )(function* ({ providerThread, server }) {
    const resolved = yield* getResolvedClient(providerThread, server);
    const cached = cachedTools.get(resolved.key);
    if (cached !== undefined && cached.fingerprint === resolved.fingerprint) {
      return cached.tools;
    }
    const tools = yield* resolved.client.listTools();
    cachedTools.set(resolved.key, { fingerprint: resolved.fingerprint, tools });
    return tools;
  });

  const callTool: ProviderAdapter.ProviderAdapterMcpApps["callTool"] = Effect.fn(
    "McpAppsClient.callTool",
  )(function* ({ providerThread, server, tool, arguments: args }) {
    const resolved = yield* getResolvedClient(providerThread, server);
    return yield* resolved.client.callTool(tool, args);
  });

  const readResource: ProviderAdapter.ProviderAdapterMcpApps["readResource"] = Effect.fn(
    "McpAppsClient.readResource",
  )(function* ({ providerThread, server, uri }) {
    const resolved = yield* getResolvedClient(providerThread, server);
    return yield* resolved.client.readResource(uri);
  });

  return {
    mcpApps: { listTools, callTool, readResource },
    listToolsCached,
  } satisfies McpUserClientHandle;
});
