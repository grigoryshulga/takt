import { mcpServerVariableRecord } from "@t3tools/contracts/agentTools";
import type { ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderThread,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  extractMcpAppResourceUriFromPayload,
  isMcpAppWidgetSuppressed,
  makeMcpUserClient,
  removeMcpAppAttachment,
  shouldSkipMcpAppToolListFallback,
  snapshotMcpApp,
  withoutForgedMcpApp,
  type McpAppsClientServices,
  type McpUserClientHandle,
} from "@t3tools/provider-core/server/mcpApps";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { MCP_APP_OUTPUT_KEY, mcpAppToolResourceUri } from "@t3tools/shared/mcpApp";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import * as Cause from "effect/Cause";
import type * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";

const MCP_APP_CAPTURE_TIMEOUT: Duration.Input = "10 seconds";
const MAX_DIRECT_CAPTURES = 512;
const MAX_APP_RESOURCE_URI_LENGTH = 4096;

type ParsedMcpAppMetadata = Readonly<Record<string, unknown>>;

interface RegisteredServer {
  readonly canonical: string;
  readonly registered: string;
}

interface ToolIdentity {
  readonly canonical: string;
  readonly registered: string;
  readonly tool: string;
}

export interface DirectToolCaptureInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly ownerThreadId: ThreadId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly output: string | undefined;
  readonly content?: ReadonlyArray<unknown> | undefined;
  readonly metadata: unknown;
}

export interface DirectToolCaptureResult {
  readonly toolName: string;
  readonly output: Record<string, unknown>;
}

export interface CodeModeCaptureInput {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly ownerThreadId: ThreadId;
  readonly threadId: ThreadId;
  readonly nativeId: string;
  readonly output: string | undefined;
  readonly content?: ReadonlyArray<unknown> | undefined;
  readonly metadata: unknown;
  readonly isIndexTaken?: ((index: number) => boolean) | undefined;
}

export interface CodeModeCaptureResult {
  readonly index: number;
  readonly toolName: string;
  readonly input: Record<string, unknown>;
  readonly output: Record<string, unknown>;
}

export interface DirectTurnItemEnrichInput extends Omit<DirectToolCaptureInput, "itemId"> {
  readonly turnItem: OrchestrationV2TurnItem;
}

export interface OpenCode2McpAppsHandle {
  readonly mcpApps: ProviderAdapter.ProviderAdapterMcpApps;
  readonly listToolsCached: McpUserClientHandle["listToolsCached"];
  readonly sanitizeTurnItem: <T extends OrchestrationV2TurnItem>(item: T) => T;
  readonly captureDirectTurnItem: (
    input: DirectTurnItemEnrichInput,
  ) => Effect.Effect<OrchestrationV2TurnItem>;
  readonly captureCodeMode: (
    input: CodeModeCaptureInput,
  ) => Effect.Effect<ReadonlyArray<CodeModeCaptureResult>>;
}

export interface OpenCode2McpThreadState {
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly directory: string;
}

export interface OpenCode2McpTurnState {
  readonly input: { readonly threadId: ThreadId };
}

export type OpenCode2McpDynamicToolItemBase = Omit<
  Extract<OrchestrationV2TurnItem, { readonly type: "dynamic_tool" }>,
  "type" | "toolName" | "input" | "output"
>;

export interface OpenCode2McpAppsSessionInput<
  State extends OpenCode2McpThreadState,
  Turn extends OpenCode2McpTurnState,
> {
  readonly threads: ReadonlyMap<string, State>;
  readonly defaultCwd?: string | null | undefined;
  readonly captureTimeout?: Duration.Input | undefined;
  readonly emit: (event: ProviderAdapter.ProviderAdapterEvent) => Effect.Effect<void>;
  readonly emitNode: (
    state: State,
    turn: Turn,
    nativeId: string,
    kind: OrchestrationV2ExecutionNode["kind"],
    status: OrchestrationV2ExecutionNode["status"],
    startedAt: DateTime.Utc,
    completedAt: DateTime.Utc | null,
  ) => Effect.Effect<void>;
  readonly itemBase: (
    state: State,
    turn: Turn,
    nativeId: string,
    status: OrchestrationV2TurnItem["status"],
    startedAt: DateTime.Utc,
    completedAt: DateTime.Utc | null,
    updatedAt: DateTime.Utc,
  ) => OpenCode2McpDynamicToolItemBase;
}

export interface OpenCode2McpEmitToolContext {
  readonly tool: { readonly name: string; readonly input: Record<string, unknown> };
  readonly nativeId: string;
  readonly ownerThreadId: ThreadId;
  readonly result?:
    | {
        readonly output: string | undefined;
        readonly content?: ReadonlyArray<unknown> | undefined;
        readonly metadata: unknown;
      }
    | undefined;
}

export interface OpenCode2McpAppsSessionHandle<
  State extends OpenCode2McpThreadState,
  Turn extends OpenCode2McpTurnState,
> extends OpenCode2McpAppsHandle {
  readonly emitToolItems: (
    state: State,
    turn: Turn,
    turnItem: OrchestrationV2TurnItem,
    context: OpenCode2McpEmitToolContext,
  ) => Effect.Effect<void>;
}

export function withOpenCode2McpAppsFlag(existingFlags: string | undefined): string {
  const trimmed = existingFlags?.trim() ?? "";
  if (trimmed.length === 0) return "mcp_apps";
  return trimmed.split(",").at(-1)?.trim() === "mcp_apps" ? trimmed : `${trimmed},mcp_apps`;
}

export function openCodeMcpLocalEnvironment(
  env: Parameters<typeof mcpServerVariableRecord>[0],
  threadId: string,
): Record<string, string> {
  return {
    ...mcpServerVariableRecord(env),
    T3CODE_THREAD_ID: threadId,
  };
}

export const makeOpenCode2McpAppsFactory = Effect.fn("OpenCode2McpApps.makeFactory")(function* (
  driver: ProviderDriverKind,
  userMcpPrefixFor: (threadId: string) => Effect.Effect<string>,
) {
  const host = yield* ProviderHost.ProviderHost;
  const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fileSystem = yield* FileSystem.FileSystem;

  return {
    openSession: Effect.fn("OpenCode2McpApps.openSession")(function* <
      State extends OpenCode2McpThreadState,
      Turn extends OpenCode2McpTurnState,
    >(sessionInput: OpenCode2McpAppsSessionInput<State, Turn>) {
      const sessionScope = yield* Effect.scope;
      const hostPlatform = yield* HostProcess.Platform;
      const hostEnvironment = yield* HostProcess.Environment;
      const resolveExecutable = yield* SpawnExecutableResolution;
      const handle = yield* makeOpenCode2McpApps({
        sessionScope,
        driver,
        fileSystem,
        attachmentsDir: host.paths.attachmentsDir,
        services: {
          mcpSessions,
          childProcessSpawner,
          resolveExecutable,
          hostPlatform,
          hostEnvironment,
        },
        getCwd: (appThreadId) =>
          [...sessionInput.threads.values()].find(
            (state) => state.providerThread.appThreadId === appThreadId,
          )?.directory ??
          sessionInput.defaultCwd ??
          host.paths.cwd,
        getProcessEnvironment: () => hostEnvironment,
        userMcpPrefixFor,
        captureTimeout: sessionInput.captureTimeout,
      });
      const takenByTurn = new WeakMap<object, Set<string>>();
      const takenForTurn = (turn: Turn): Set<string> => {
        let taken = takenByTurn.get(turn);
        if (taken === undefined) {
          taken = new Set<string>();
          takenByTurn.set(turn, taken);
        }
        return taken;
      };

      const emitToolItems = Effect.fn("OpenCode2McpApps.emitToolItems")(function* (
        state: State,
        turn: Turn,
        turnItem: OrchestrationV2TurnItem,
        context: OpenCode2McpEmitToolContext,
      ) {
        const mcpProviderThread =
          state.providerThread.appThreadId === context.ownerThreadId
            ? state.providerThread
            : { ...state.providerThread, appThreadId: context.ownerThreadId };
        const emittedTurnItem = yield* handle.captureDirectTurnItem({
          turnItem,
          providerThread: mcpProviderThread,
          ownerThreadId: context.ownerThreadId,
          threadId: turn.input.threadId,
          toolName: context.tool.name,
          input: context.tool.input,
          output: context.result?.output,
          content: context.result?.content,
          metadata: context.result?.metadata,
        });
        yield* sessionInput.emit({
          type: "turn_item.updated",
          driver,
          turnItem: emittedTurnItem,
        });
        if (turnItem.status !== "completed" || context.tool.name !== "execute") return;
        const takenMcpApps = takenForTurn(turn);
        const nestedApps = yield* handle.captureCodeMode({
          providerThread: mcpProviderThread,
          ownerThreadId: context.ownerThreadId,
          threadId: turn.input.threadId,
          nativeId: context.nativeId,
          output: context.result?.output,
          content: context.result?.content,
          metadata: context.result?.metadata,
          isIndexTaken: (index) => takenMcpApps.has(`${context.nativeId}:mcpApp:${index}`),
        });
        const startedAt = turnItem.startedAt ?? turnItem.updatedAt;
        for (const app of nestedApps) {
          const itemId = `${context.nativeId}:mcpApp:${app.index}`;
          if (takenMcpApps.has(itemId)) continue;
          takenMcpApps.add(itemId);
          yield* sessionInput.emitNode(
            state,
            turn,
            itemId,
            "tool_call",
            "completed",
            startedAt,
            turnItem.updatedAt,
          );
          yield* sessionInput.emit({
            type: "turn_item.updated",
            driver,
            turnItem: {
              ...sessionInput.itemBase(
                state,
                turn,
                itemId,
                "completed",
                startedAt,
                turnItem.updatedAt,
                turnItem.updatedAt,
              ),
              type: "dynamic_tool",
              toolName: app.toolName,
              input: app.input,
              output: app.output,
            },
          });
        }
      });

      return {
        ...handle,
        emitToolItems,
      } satisfies OpenCode2McpAppsSessionHandle<State, Turn>;
    }),
  };
});

const makeOpenCode2McpApps = Effect.fn("OpenCode2McpApps.make")(function* (input: {
  readonly sessionScope: Scope.Scope;
  readonly driver: ProviderDriverKind;
  readonly fileSystem: FileSystem.FileSystem;
  readonly attachmentsDir: string;
  readonly services: Omit<McpAppsClientServices, "getCwd" | "getProcessEnvironment">;
  readonly getCwd: (appThreadId: ThreadId) => string | undefined;
  readonly getProcessEnvironment: () =>
    | NodeJS.ProcessEnv
    | Readonly<Record<string, string>>
    | undefined;
  readonly userMcpPrefixFor: (threadId: string) => Effect.Effect<string>;
  readonly captureTimeout?: Duration.Input | undefined;
}) {
  const client = yield* makeMcpUserClient({
    sessionScope: input.sessionScope,
    driver: input.driver,
    services: {
      ...input.services,
      getCwd: input.getCwd,
      getProcessEnvironment: input.getProcessEnvironment,
    },
  });
  const captureTimeout = input.captureTimeout ?? MCP_APP_CAPTURE_TIMEOUT;
  const directCache = new Map<string, DirectToolCaptureResult>();

  const rememberDirect = (itemId: TurnItemId, result: DirectToolCaptureResult) => {
    if (directCache.has(itemId)) directCache.delete(itemId);
    directCache.set(itemId, result);
    while (directCache.size > MAX_DIRECT_CAPTURES) {
      const oldest = directCache.keys().next();
      if (oldest.done) break;
      directCache.delete(oldest.value);
    }
  };

  const asRecord = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
    Predicate.isObject(value) && !Array.isArray(value)
      ? (value as Readonly<Record<string, unknown>>)
      : undefined;

  const registeredServers = Effect.fn("OpenCode2McpApps.registeredServers")(function* (
    ownerThreadId: ThreadId,
  ) {
    const session = yield* input.services.mcpSessions.read(ownerThreadId);
    const servers = session?.tools?.servers ?? [];
    if (servers.length === 0) return [] as ReadonlyArray<RegisteredServer>;
    const prefix = yield* input.userMcpPrefixFor(ownerThreadId);
    return servers.map((server) => ({
      canonical: server.name,
      registered: `${prefix}-${server.name}`,
    }));
  });

  const matchDirectToolName = (
    toolName: string,
    servers: ReadonlyArray<RegisteredServer>,
  ): ToolIdentity | undefined => {
    const matches: Array<{ readonly entry: RegisteredServer; readonly tool: string }> = [];
    for (const entry of servers) {
      if (toolName.startsWith(`${entry.registered}_`)) {
        const tool = toolName.slice(entry.registered.length + 1);
        if (tool.trim() !== "") matches.push({ entry, tool });
        continue;
      }
      if (toolName.startsWith(`mcp__${entry.registered}__`)) {
        const tool = toolName.slice(`mcp__${entry.registered}__`.length);
        if (tool.trim() !== "") matches.push({ entry, tool });
      }
    }
    if (matches.length === 0) return undefined;
    const longest = Math.max(...matches.map((match) => match.entry.registered.length));
    const best = matches.filter((match) => match.entry.registered.length === longest);
    if (best.length !== 1) return undefined;
    const match = best[0]!;
    return {
      canonical: match.entry.canonical,
      registered: match.entry.registered,
      tool: match.tool,
    };
  };

  const matchNestedToolName = (
    toolName: string,
    servers: ReadonlyArray<RegisteredServer>,
  ): ToolIdentity | undefined => {
    const matches: Array<{ readonly entry: RegisteredServer; readonly tool: string }> = [];
    for (const entry of servers) {
      if (toolName.startsWith(`${entry.registered}.`)) {
        const tool = toolName.slice(entry.registered.length + 1);
        if (tool.trim() !== "") matches.push({ entry, tool });
      }
    }
    if (matches.length === 0) return undefined;
    const longest = Math.max(...matches.map((match) => match.entry.registered.length));
    const best = matches.filter((match) => match.entry.registered.length === longest);
    if (best.length !== 1) return undefined;
    const match = best[0]!;
    return {
      canonical: match.entry.canonical,
      registered: match.entry.registered,
      tool: match.tool,
    };
  };

  const hasErrorValue = (value: unknown): boolean =>
    value !== undefined && value !== null && value !== false && value !== "";

  const payloadIndicatesError = (value: unknown): boolean => {
    const record = asRecord(value);
    if (record === undefined) return false;
    if (record.isError === true || record.is_error === true || hasErrorValue(record.error)) {
      return true;
    }
    const result = asRecord(record.result);
    return (
      result !== undefined &&
      (result.isError === true || result.is_error === true || hasErrorValue(result.error))
    );
  };

  const parseJsonOutput = (output: string | undefined): unknown => {
    if (typeof output !== "string") return undefined;
    const trimmed = output.trim();
    if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return undefined;
    }
  };

  const readMcpAppMetadata = (metadata: unknown): ParsedMcpAppMetadata | undefined => {
    const record = asRecord(metadata);
    return record === undefined ? undefined : asRecord(record.mcpApp);
  };

  const appMatchesServer = (app: ParsedMcpAppMetadata, identity: ToolIdentity): boolean => {
    const server = app.server;
    return (
      typeof server === "string" &&
      (server === identity.registered || server === identity.canonical)
    );
  };

  const validResourceUri = (value: unknown): string | undefined =>
    typeof value === "string" &&
    value.length <= MAX_APP_RESOURCE_URI_LENGTH &&
    value.startsWith("ui://")
      ? value
      : undefined;

  const explicitUriFromMetadataApp = (app: ParsedMcpAppMetadata): string | undefined => {
    const meta = app.meta ?? app._meta;
    const direct = mcpAppToolResourceUri(meta);
    if (direct !== undefined) return direct;
    const record = asRecord(meta);
    return record === undefined ? undefined : mcpAppToolResourceUri(record._meta);
  };

  const resultFromMetadataApp = (
    app: ParsedMcpAppMetadata,
  ): ProviderAdapter.ProviderAdapterMcpCallToolResult => {
    const content = Array.isArray(app.content) ? app.content : [];
    const meta = app.meta ?? app._meta;
    const isError = typeof app.isError === "boolean" ? { isError: app.isError } : {};
    return {
      content,
      ...(app.structuredContent === undefined ? {} : { structuredContent: app.structuredContent }),
      ...isError,
      ...(meta === undefined ? {} : { _meta: meta }),
    };
  };

  const resultFromSessionOutput = (output: {
    readonly content?: ReadonlyArray<unknown> | undefined;
    readonly output: string | undefined;
  }): ProviderAdapter.ProviderAdapterMcpCallToolResult => {
    const blocks: Array<unknown> = [];
    if (Array.isArray(output.content)) {
      for (const block of output.content) {
        const record = asRecord(block);
        if (record === undefined) continue;
        if (record.type === "file") continue;
        if (record.type === "text" && typeof record.text === "string") {
          blocks.push({ ...record });
        } else {
          blocks.push(block);
        }
      }
    }
    if (blocks.length === 0 && output.output !== undefined) {
      blocks.push({ type: "text", text: output.output });
    }
    return { content: blocks };
  };

  const bestEffortCodeModeResult = (
    output: string | undefined,
  ): ProviderAdapter.ProviderAdapterMcpCallToolResult | undefined => {
    const parsed = parseJsonOutput(output);
    if (parsed === undefined) return undefined;
    if (Array.isArray(parsed)) return { content: parsed };
    const record = asRecord(parsed);
    if (record === undefined) return { content: [{ type: "text", text: output! }] };
    if (
      Array.isArray(record.content) ||
      record.structuredContent !== undefined ||
      record._meta !== undefined
    ) {
      const content = Array.isArray(record.content) ? record.content : [];
      const meta = record._meta ?? record.meta;
      return {
        content,
        ...(record.structuredContent === undefined
          ? {}
          : { structuredContent: record.structuredContent }),
        ...(typeof record.isError === "boolean" ? { isError: record.isError } : {}),
        ...(meta === undefined ? {} : { _meta: meta }),
      };
    }
    return {
      content: [{ type: "text", text: output! }],
      structuredContent: parsed,
    };
  };

  const explicitUriFromContent = (content: ReadonlyArray<unknown> | undefined) => {
    if (!Array.isArray(content)) return undefined;
    for (const block of content) {
      const record = asRecord(block);
      if (record?.type !== "text" || typeof record.text !== "string") continue;
      const parsed = parseJsonOutput(record.text);
      const uri = extractMcpAppResourceUriFromPayload(parsed);
      if (uri !== undefined) return uri;
    }
    return undefined;
  };

  const cleanupCreated = (created: Ref.Ref<string | undefined>) =>
    Ref.get(created).pipe(
      Effect.flatMap((attachmentId) =>
        attachmentId === undefined
          ? Effect.void
          : removeMcpAppAttachment({
              attachmentsDir: input.attachmentsDir,
              attachmentId,
            }).pipe(Effect.provideService(FileSystem.FileSystem, input.fileSystem)),
      ),
      Effect.ignore,
    );

  const withCaptureGuard = <A, E>(
    label: string,
    logFields: Readonly<Record<string, unknown>>,
    created: Ref.Ref<string | undefined>,
    program: Effect.Effect<A, E, FileSystem.FileSystem>,
  ): Effect.Effect<A | undefined> =>
    program.pipe(
      Effect.provideService(FileSystem.FileSystem, input.fileSystem),
      Effect.onInterrupt(() => cleanupCreated(created)),
      Effect.timeoutOption(captureTimeout),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            Effect.logWarning(`Timed out capturing MCP app for OpenCode ${label}.`, logFields).pipe(
              Effect.as(undefined),
            ),
          onSome: Effect.succeed,
        }),
      ),
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning(`Failed to capture MCP app for OpenCode ${label}.`, {
            ...logFields,
            cause: Cause.pretty(cause),
          }).pipe(Effect.as(undefined)),
      ),
      Effect.orDie,
    );

  const resolveResourceUri = Effect.fn("OpenCode2McpApps.resolveResourceUri")(function* (args: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly identity: ToolIdentity;
    readonly toolInput: unknown;
    readonly explicitUri: string | undefined;
    readonly fallbackUri: string | undefined;
  }) {
    if (args.explicitUri !== undefined) return args.explicitUri;
    if (shouldSkipMcpAppToolListFallback(args.identity.tool, args.toolInput)) {
      return undefined;
    }
    if (args.fallbackUri !== undefined) return args.fallbackUri;
    const tools = yield* client.listToolsCached({
      providerThread: args.providerThread,
      server: args.identity.canonical,
    });
    const toolInfo = tools.find((tool) => tool.name === args.identity.tool);
    return mcpAppToolResourceUri(toolInfo?._meta);
  });

  const captureReference = Effect.fn("OpenCode2McpApps.captureReference")(function* (args: {
    readonly providerThread: OrchestrationV2ProviderThread;
    readonly identity: ToolIdentity;
    readonly toolInput: unknown;
    readonly explicitUri: string | undefined;
    readonly fallbackUri: string | undefined;
    readonly threadId: ThreadId;
    readonly created: Ref.Ref<string | undefined>;
  }) {
    const resourceUri = yield* resolveResourceUri({
      providerThread: args.providerThread,
      identity: args.identity,
      toolInput: args.toolInput,
      explicitUri: args.explicitUri,
      fallbackUri: args.fallbackUri,
    });
    if (resourceUri === undefined) return undefined;
    const { contents } = yield* client.mcpApps.readResource({
      providerThread: args.providerThread,
      server: args.identity.canonical,
      uri: resourceUri,
    });
    const reference = yield* snapshotMcpApp({
      attachmentsDir: input.attachmentsDir,
      threadId: args.threadId,
      server: args.identity.canonical,
      tool: args.identity.tool,
      resourceUri,
      contents,
    });
    if (reference === undefined) return undefined;
    yield* Ref.set(args.created, reference.attachmentId);
    return reference;
  });

  const captureDirect = Effect.fn("OpenCode2McpApps.captureDirect")(function* (
    captureInput: DirectToolCaptureInput,
  ) {
    const cached = directCache.get(captureInput.itemId);
    if (cached !== undefined) return cached;
    if (isMcpAppWidgetSuppressed(captureInput.input)) return undefined;

    const servers = yield* registeredServers(captureInput.ownerThreadId);
    if (servers.length === 0) return undefined;
    const identity = matchDirectToolName(captureInput.toolName, servers);
    if (identity === undefined) return undefined;

    if (payloadIndicatesError(captureInput.metadata)) return undefined;
    const metadataApp = readMcpAppMetadata(captureInput.metadata);
    const acceptedApp =
      metadataApp !== undefined && appMatchesServer(metadataApp, identity)
        ? metadataApp
        : undefined;
    if (acceptedApp !== undefined && payloadIndicatesError(acceptedApp)) return undefined;
    const parsedOutput = parseJsonOutput(captureInput.output);
    if (payloadIndicatesError(parsedOutput)) return undefined;

    const explicitUri =
      (acceptedApp === undefined ? undefined : explicitUriFromMetadataApp(acceptedApp)) ??
      extractMcpAppResourceUriFromPayload(parsedOutput) ??
      explicitUriFromContent(captureInput.content);
    // OpenCode 2.5.1 populates metadata.mcpApp.resourceUri from static tool metadata,
    // so apply opt-in rules (showWidget/materialize) before accepting it.
    const fallbackUri =
      acceptedApp === undefined ? undefined : validResourceUri(acceptedApp.resourceUri);

    const created = yield* Ref.make<string | undefined>(undefined);
    const captured = yield* withCaptureGuard(
      "tool call",
      {
        server: identity.canonical,
        tool: identity.tool,
        itemId: captureInput.itemId,
      },
      created,
      Effect.gen(function* () {
        const reference = yield* captureReference({
          providerThread: captureInput.providerThread,
          identity,
          toolInput: captureInput.input,
          explicitUri,
          fallbackUri,
          threadId: captureInput.threadId,
          created,
        });
        if (reference === undefined) return undefined;
        const result =
          acceptedApp !== undefined
            ? resultFromMetadataApp(acceptedApp)
            : resultFromSessionOutput({
                content: captureInput.content,
                output: captureInput.output,
              });
        return {
          toolName: `${identity.canonical}.${identity.tool}`,
          output: { [MCP_APP_OUTPUT_KEY]: reference, result },
        } satisfies DirectToolCaptureResult;
      }),
    );
    if (captured === undefined) return undefined;
    rememberDirect(captureInput.itemId, captured);
    return captured;
  });

  const sanitizeTurnItem = <T extends OrchestrationV2TurnItem>(item: T): T =>
    item.type === "dynamic_tool"
      ? ({ ...item, output: withoutForgedMcpApp(item.output) } as T)
      : item;

  const captureDirectTurnItem = Effect.fn("OpenCode2McpApps.captureDirectTurnItem")(function* (
    enrichInput: DirectTurnItemEnrichInput,
  ) {
    const sanitized = sanitizeTurnItem(enrichInput.turnItem);
    if (
      sanitized.type !== "dynamic_tool" ||
      sanitized.status !== "completed" ||
      enrichInput.toolName === "execute"
    ) {
      return sanitized;
    }
    const captured = yield* captureDirect({
      providerThread: enrichInput.providerThread,
      ownerThreadId: enrichInput.ownerThreadId,
      threadId: enrichInput.threadId,
      itemId: enrichInput.turnItem.id,
      toolName: enrichInput.toolName,
      input: enrichInput.input,
      output: enrichInput.output,
      content: enrichInput.content,
      metadata: enrichInput.metadata,
    });
    return captured === undefined
      ? sanitized
      : { ...sanitized, toolName: captured.toolName, output: captured.output };
  });

  const captureCodeMode = Effect.fn("OpenCode2McpApps.captureCodeMode")(function* (
    captureInput: CodeModeCaptureInput,
  ) {
    const servers = yield* registeredServers(captureInput.ownerThreadId);
    if (servers.length === 0) return [];
    const metadataRecord = asRecord(captureInput.metadata);
    const toolCalls = Array.isArray(metadataRecord?.toolCalls) ? metadataRecord.toolCalls : [];
    if (toolCalls.length === 0) return [];
    if (payloadIndicatesError(captureInput.metadata)) return [];
    const parsedOuterOutput = parseJsonOutput(captureInput.output);
    if (payloadIndicatesError(parsedOuterOutput)) return [];

    const matchedCalls = toolCalls.flatMap((entry, index) => {
      const record = asRecord(entry);
      if (record === undefined || typeof record.tool !== "string") return [];
      const identity = matchNestedToolName(record.tool, servers);
      if (identity === undefined) return [];
      const callInput = asRecord(record.input) ?? {};
      return [
        {
          index,
          identity,
          input: callInput,
          status: record.status,
          metadata: record.metadata,
          entry: record,
        },
      ];
    });
    const singleAppCall = matchedCalls.length === 1;
    const results: Array<CodeModeCaptureResult> = [];

    for (const call of matchedCalls) {
      if (call.status !== "completed") continue;
      if (captureInput.isIndexTaken?.(call.index) === true) continue;
      if (isMcpAppWidgetSuppressed(call.input)) continue;
      if (payloadIndicatesError(call.metadata) || payloadIndicatesError(call.entry)) continue;
      const metadataApp = readMcpAppMetadata(call.metadata);
      const acceptedApp =
        metadataApp !== undefined && appMatchesServer(metadataApp, call.identity)
          ? metadataApp
          : undefined;
      if (acceptedApp !== undefined && payloadIndicatesError(acceptedApp)) continue;

      const explicitUri =
        acceptedApp === undefined ? undefined : explicitUriFromMetadataApp(acceptedApp);
      const fallbackUri =
        acceptedApp === undefined ? undefined : validResourceUri(acceptedApp.resourceUri);
      const created = yield* Ref.make<string | undefined>(undefined);
      const captured = yield* withCaptureGuard(
        "Code Mode call",
        {
          server: call.identity.canonical,
          tool: call.identity.tool,
          itemId: captureInput.nativeId,
        },
        created,
        Effect.gen(function* () {
          const reference = yield* captureReference({
            providerThread: captureInput.providerThread,
            identity: call.identity,
            toolInput: call.input,
            explicitUri,
            fallbackUri,
            threadId: captureInput.threadId,
            created,
          });
          if (reference === undefined) return undefined;
          const result =
            acceptedApp !== undefined
              ? resultFromMetadataApp(acceptedApp)
              : singleAppCall
                ? bestEffortCodeModeResult(captureInput.output)
                : undefined;
          return {
            index: call.index,
            toolName: `${call.identity.canonical}.${call.identity.tool}`,
            input: call.input,
            output: {
              [MCP_APP_OUTPUT_KEY]: reference,
              ...(result === undefined ? {} : { result }),
            },
          } satisfies CodeModeCaptureResult;
        }),
      );
      if (captured !== undefined) results.push(captured);
    }
    return results.toSorted((left, right) => left.index - right.index);
  });

  return {
    mcpApps: client.mcpApps,
    listToolsCached: client.listToolsCached,
    sanitizeTurnItem,
    captureDirectTurnItem,
    captureCodeMode,
  } satisfies OpenCode2McpAppsHandle;
});
