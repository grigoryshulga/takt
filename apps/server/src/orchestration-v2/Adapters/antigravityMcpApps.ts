import type { ProviderThreadId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ProviderThread } from "@t3tools/contracts/orchestrationV2";
import type { makeAcpAdapter } from "@t3tools/provider-acp/server/adapter";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { MCP_APP_OUTPUT_KEY, mcpAppToolResourceUri } from "@t3tools/shared/mcpApp";
import { SpawnExecutableResolution } from "@t3tools/shared/shell";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import * as Cause from "effect/Cause";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Predicate from "effect/Predicate";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import type * as EffectAcpSchema from "effect-acp/compat";

import { resolveAttachmentPathById } from "../../attachmentStore.ts";
import { snapshotMcpApp } from "../../mcpApps/McpAppSnapshot.ts";
import {
  makeAntigravityMcpApps,
  type AntigravityMcpClientServices,
} from "./antigravityMcpClient.ts";
import {
  isMcpAppWidgetSuppressed,
  shouldSkipMcpAppToolListFallback,
} from "./sapMcpAppSuppression.ts";

const MCP_APP_CAPTURE_TIMEOUT: Duration.Input = "10 seconds";
const MAX_RAW_TOOL_CAPTURES = 512;
const MAX_ENRICHED_ITEMS_PER_SESSION = 512;
const INTERNAL_T3_MCP_SERVERS = new Set(["t3-code", "t3-code-direct"]);

interface RawAcpToolCapture {
  readonly rawInput?: unknown;
  readonly rawOutput?: unknown;
  readonly content?: unknown;
  readonly meta?: unknown;
}

interface McpToolIdentity {
  readonly server: string;
  readonly tool: string;
}

function splitMcpToolName(toolName: string | null | undefined): McpToolIdentity | undefined {
  if (typeof toolName !== "string") return undefined;
  const dot = toolName.indexOf(".");
  if (dot <= 0 || dot >= toolName.length - 1) return undefined;
  const server = toolName.slice(0, dot);
  const tool = toolName.slice(dot + 1);
  if (server.trim() === "" || tool.trim() === "") return undefined;
  if (INTERNAL_T3_MCP_SERVERS.has(server)) return undefined;
  return { server, tool };
}

function extractResourceUriFromPayload(value: unknown): string | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const direct = mcpAppToolResourceUri(value._meta);
  if (direct !== undefined) return direct;
  if (Predicate.isObject(value.result)) {
    const nested = mcpAppToolResourceUri(value.result._meta);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function extractResourceUriFromCapture(
  capture: RawAcpToolCapture | undefined,
  turnItemOutput: unknown,
): string | undefined {
  return (
    extractResourceUriFromPayload(capture?.rawOutput) ??
    mcpAppToolResourceUri(capture?.meta) ??
    extractResourceUriFromPayload(turnItemOutput)
  );
}

function payloadIndicatesError(value: unknown): boolean {
  if (!Predicate.isObject(value)) return false;
  if (value.isError === true || value.is_error === true || value.error != null) return true;
  if (Predicate.isObject(value.result)) {
    if (
      value.result.isError === true ||
      value.result.is_error === true ||
      value.result.error != null
    ) {
      return true;
    }
  }
  return false;
}

function extractContentBlocksFromAcpContent(content: unknown): ReadonlyArray<unknown> | undefined {
  if (!Array.isArray(content) || content.length === 0) return undefined;
  const blocks: Array<unknown> = [];
  for (const item of content) {
    if (!Predicate.isObject(item)) continue;
    if (item.type === "content" && Predicate.isObject(item.content)) {
      blocks.push(item.content);
    } else if (typeof item.type === "string") {
      blocks.push(item);
    }
  }
  return blocks.length > 0 ? blocks : undefined;
}

function toMcpCallToolResult(
  capture: RawAcpToolCapture | undefined,
  turnItemOutput: unknown,
): ProviderAdapter.ProviderAdapterMcpCallToolResult {
  const rawOutput = capture?.rawOutput;
  if (Predicate.isObject(rawOutput)) {
    const candidate =
      "result" in rawOutput && Predicate.isObject(rawOutput.result) ? rawOutput.result : rawOutput;
    if (Array.isArray(candidate.content) || candidate.structuredContent !== undefined) {
      return {
        content: Array.isArray(candidate.content)
          ? candidate.content
          : (extractContentBlocksFromAcpContent(capture?.content) ?? []),
        ...(candidate.structuredContent === undefined
          ? {}
          : { structuredContent: candidate.structuredContent }),
        ...(typeof candidate.isError === "boolean" ? { isError: candidate.isError } : {}),
        ...(candidate._meta === undefined ? {} : { _meta: candidate._meta }),
      };
    }
  }

  if (Predicate.isObject(turnItemOutput)) {
    if (Array.isArray(turnItemOutput.content) || turnItemOutput.structuredContent !== undefined) {
      return {
        content: Array.isArray(turnItemOutput.content) ? turnItemOutput.content : [],
        ...(turnItemOutput.structuredContent === undefined
          ? {}
          : { structuredContent: turnItemOutput.structuredContent }),
        ...(typeof turnItemOutput.isError === "boolean" ? { isError: turnItemOutput.isError } : {}),
        ...(turnItemOutput._meta === undefined ? {} : { _meta: turnItemOutput._meta }),
      };
    }
    return {
      content: extractContentBlocksFromAcpContent(capture?.content) ?? [],
      structuredContent: turnItemOutput,
    };
  }

  if (Array.isArray(turnItemOutput)) {
    return { content: turnItemOutput };
  }

  const acpContent = extractContentBlocksFromAcpContent(capture?.content);
  if (acpContent !== undefined) {
    return { content: acpContent };
  }

  return {
    content: turnItemOutput === undefined ? [] : [{ type: "text", text: String(turnItemOutput) }],
  };
}

// Only this adapter writes app references; raw MCP tool output must not forge one.
function withoutForgedMcpApp(output: unknown): unknown {
  if (output === undefined) return undefined;
  return compactDynamicToolOutput(output)?.[MCP_APP_OUTPUT_KEY] === undefined
    ? output
    : { result: output };
}

function recordBoundedEntry<K, V>(map: Map<K, V>, key: K, value: V, limit: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > limit) {
    const oldest = map.keys().next();
    if (oldest.done) break;
    map.delete(oldest.value);
  }
}

function stringEnvRecord(
  env: NodeJS.ProcessEnv | undefined,
): Readonly<Record<string, string>> | undefined {
  if (env === undefined) return undefined;
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === "string") result[key] = value;
  }
  return result;
}

function captureKey(sessionId: string, toolCallId: string): string {
  return `${sessionId}\0${toolCallId}`;
}

export const makeAntigravityMcpAppsAdapterV2 = Effect.fn("makeAntigravityMcpAppsAdapterV2")(
  function* (
    makeAcpAdapterFn: typeof makeAcpAdapter,
    antigravityOptions: { readonly profileDirectory?: string | undefined },
    acpOptions: Parameters<typeof makeAcpAdapter>[0],
  ) {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const host = yield* ProviderHost.ProviderHost;
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const resolveExecutable = yield* SpawnExecutableResolution;
    const hostPlatform = yield* HostProcess.Platform;
    const hostEnvironment = yield* HostProcess.Environment;

    const clientServices: AntigravityMcpClientServices = {
      fileSystem,
      path,
      mcpSessions,
      childProcessSpawner,
      resolveExecutable,
      hostPlatform,
      hostEnvironment,
      profileDirectory: antigravityOptions.profileDirectory,
    };

    const rawCaptures = new Map<string, RawAcpToolCapture>();
    const envByCwd = new Map<string, Readonly<Record<string, string>>>();
    let lastRuntimeCwd: string | undefined;
    let lastRuntimeEnv: Readonly<Record<string, string>> | undefined;

    const recordRawSessionUpdate = (notification: EffectAcpSchema.SessionNotification): void => {
      const update = notification.update;
      if (update.sessionUpdate !== "tool_call" && update.sessionUpdate !== "tool_call_update") {
        return;
      }
      if (typeof update.toolCallId !== "string" || update.toolCallId.length === 0) return;
      const key = captureKey(notification.sessionId, update.toolCallId);
      const previous = rawCaptures.get(key);
      const next: RawAcpToolCapture = {
        ...(update.rawInput !== undefined
          ? { rawInput: update.rawInput }
          : previous?.rawInput !== undefined
            ? { rawInput: previous.rawInput }
            : {}),
        ...(update.rawOutput !== undefined
          ? { rawOutput: update.rawOutput }
          : previous?.rawOutput !== undefined
            ? { rawOutput: previous.rawOutput }
            : {}),
        ...(update.content !== undefined
          ? { content: update.content }
          : previous?.content !== undefined
            ? { content: previous.content }
            : {}),
        ...(update._meta !== undefined
          ? { meta: update._meta }
          : previous?.meta !== undefined
            ? { meta: previous.meta }
            : {}),
      };
      recordBoundedEntry(rawCaptures, key, next, MAX_RAW_TOOL_CAPTURES);
    };

    const deleteSessionCaptures = (sessionIds: ReadonlySet<string>): void => {
      if (sessionIds.size === 0) return;
      for (const key of rawCaptures.keys()) {
        const separator = key.indexOf("\0");
        if (separator > 0 && sessionIds.has(key.slice(0, separator))) {
          rawCaptures.delete(key);
        }
      }
    };

    const baseMakeRuntime = acpOptions.flavor.makeRuntime;
    const wrappedFlavor: typeof acpOptions.flavor = {
      ...acpOptions.flavor,
      makeRuntime: (runtimeInput) => {
        const runtimeEnv = stringEnvRecord(runtimeInput.processEnvironment);
        lastRuntimeCwd = runtimeInput.cwd;
        lastRuntimeEnv = runtimeEnv;
        if (runtimeEnv !== undefined) {
          envByCwd.set(runtimeInput.cwd, runtimeEnv);
        }
        return baseMakeRuntime(runtimeInput).pipe(
          Effect.map((acpRuntime) => ({
            ...acpRuntime,
            handleSessionUpdate: (handler) =>
              acpRuntime.handleSessionUpdate((notification) =>
                Effect.sync(() => {
                  recordRawSessionUpdate(notification);
                }).pipe(Effect.andThen(handler(notification))),
              ),
          })),
        );
      },
    };

    const baseAdapter = yield* makeAcpAdapterFn({
      ...acpOptions,
      flavor: wrappedFlavor,
    });

    const cleanupAttachment = (attachmentId: string) =>
      Effect.suspend(() => {
        const filePath = resolveAttachmentPathById({
          attachmentsDir: host.paths.attachmentsDir,
          attachmentId,
        });
        return filePath === null
          ? Effect.void
          : fileSystem.remove(filePath, { force: true }).pipe(Effect.ignore);
      });

    return {
      ...baseAdapter,
      openSession: Effect.fn("AntigravityMcpAppsAdapterV2.openSession")(function* (openInput) {
        const sessionScope = yield* Effect.scope;
        const baseRuntime = yield* baseAdapter.openSession(openInput);

        const providerThreadById = new Map<ProviderThreadId, OrchestrationV2ProviderThread>();
        const providerThreadByAppThreadId = new Map<ThreadId, OrchestrationV2ProviderThread>();
        const cwdByAppThreadId = new Map<ThreadId, string>();
        const observedSessionIds = new Set<string>();
        const enrichedOutputByItemId = new Map<TurnItemId, Record<string, unknown>>();

        if (typeof openInput.runtimePolicy?.cwd === "string") {
          cwdByAppThreadId.set(openInput.threadId, openInput.runtimePolicy.cwd);
        }

        const trackProviderThread = (providerThread: OrchestrationV2ProviderThread): void => {
          providerThreadById.set(providerThread.id, providerThread);
          if (providerThread.appThreadId !== null) {
            providerThreadByAppThreadId.set(providerThread.appThreadId, providerThread);
          }
          const nativeId = providerThread.nativeThreadRef?.nativeId;
          if (typeof nativeId === "string" && nativeId.length > 0) {
            observedSessionIds.add(nativeId);
          }
        };

        const trackCwd = (
          threadId: ThreadId | null | undefined,
          cwd: string | null | undefined,
        ): void => {
          if (threadId != null && typeof cwd === "string") {
            cwdByAppThreadId.set(threadId, cwd);
          }
        };

        yield* Scope.addFinalizer(
          sessionScope,
          Effect.sync(() => {
            deleteSessionCaptures(observedSessionIds);
            enrichedOutputByItemId.clear();
          }),
        );

        const mcpAppsHandle = yield* makeAntigravityMcpApps({
          sessionScope,
          services: clientServices,
          getCwd: (appThreadId) =>
            cwdByAppThreadId.get(appThreadId) ??
            (typeof openInput.runtimePolicy?.cwd === "string"
              ? openInput.runtimePolicy.cwd
              : undefined) ??
            lastRuntimeCwd,
          getProcessEnvironment: () => {
            const cwd =
              (typeof openInput.runtimePolicy?.cwd === "string"
                ? openInput.runtimePolicy.cwd
                : undefined) ?? lastRuntimeCwd;
            return (cwd !== undefined ? envByCwd.get(cwd) : undefined) ?? lastRuntimeEnv;
          },
        });

        const enrichTurnItemEvent = Effect.fn("AntigravityMcpAppsAdapterV2.enrichEvent")(function* (
          event: ProviderAdapter.ProviderAdapterEvent,
        ): Effect.fn.Return<ProviderAdapter.ProviderAdapterEvent> {
          if (event.type === "provider_thread.updated") {
            trackProviderThread(event.providerThread);
            return event;
          }
          if (event.type !== "turn_item.updated") return event;

          const { turnItem } = event;
          if (turnItem.type !== "dynamic_tool" || turnItem.status !== "completed") {
            return event;
          }

          const cachedOutput = enrichedOutputByItemId.get(turnItem.id);
          if (cachedOutput !== undefined) {
            return { ...event, turnItem: { ...turnItem, output: cachedOutput } };
          }

          const sanitizedOutput = withoutForgedMcpApp(turnItem.output);
          const plainEvent: ProviderAdapter.ProviderAdapterEvent =
            sanitizedOutput === turnItem.output
              ? event
              : { ...event, turnItem: { ...turnItem, output: sanitizedOutput } };

          const identity = splitMcpToolName(turnItem.toolName);
          if (identity === undefined) return plainEvent;

          const providerThread =
            (turnItem.providerThreadId === null
              ? undefined
              : providerThreadById.get(turnItem.providerThreadId)) ??
            providerThreadByAppThreadId.get(turnItem.threadId);
          if (providerThread === undefined) return plainEvent;

          const sessionId = providerThread.nativeThreadRef?.nativeId;
          const toolCallId = turnItem.nativeItemRef?.nativeId;
          const rawCapture =
            typeof sessionId === "string" && typeof toolCallId === "string"
              ? rawCaptures.get(captureKey(sessionId, toolCallId))
              : undefined;

          if (
            payloadIndicatesError(rawCapture?.rawOutput) ||
            payloadIndicatesError(turnItem.output)
          ) {
            return plainEvent;
          }

          const toolInput = rawCapture?.rawInput ?? turnItem.input;
          if (isMcpAppWidgetSuppressed(toolInput)) {
            return plainEvent;
          }

          const captureResult = yield* Effect.gen(function* () {
            let resourceUri = extractResourceUriFromCapture(rawCapture, turnItem.output);
            if (
              resourceUri === undefined &&
              !shouldSkipMcpAppToolListFallback(identity.tool, toolInput)
            ) {
              const tools = yield* mcpAppsHandle.listToolsCached({
                providerThread,
                server: identity.server,
              });
              const toolInfo = tools.find((entry) => entry.name === identity.tool);
              resourceUri = mcpAppToolResourceUri(toolInfo?._meta);
            }
            if (resourceUri === undefined) return undefined;

            const { contents } = yield* mcpAppsHandle.mcpApps.readResource({
              providerThread,
              server: identity.server,
              uri: resourceUri,
            });
            const reference = yield* snapshotMcpApp({
              attachmentsDir: host.paths.attachmentsDir,
              threadId: turnItem.threadId,
              server: identity.server,
              tool: identity.tool,
              resourceUri,
              contents,
            }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));

            if (reference === undefined) return undefined;

            return yield* Effect.sync(() => ({
              [MCP_APP_OUTPUT_KEY]: reference,
              result: toMcpCallToolResult(rawCapture, turnItem.output),
            })).pipe(Effect.onInterrupt(() => cleanupAttachment(reference.attachmentId)));
          }).pipe(
            Effect.timeoutOption(MCP_APP_CAPTURE_TIMEOUT),
            Effect.flatMap(
              Option.match({
                onNone: () =>
                  Effect.logWarning("Timed out capturing MCP app for Antigravity tool call.", {
                    server: identity.server,
                    tool: identity.tool,
                    itemId: turnItem.id,
                  }).pipe(Effect.as(undefined)),
                onSome: Effect.succeed,
              }),
            ),
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logWarning("Failed to capture MCP app for Antigravity tool call.", {
                  server: identity.server,
                  tool: identity.tool,
                  itemId: turnItem.id,
                  cause: Cause.pretty(cause),
                }).pipe(Effect.as(undefined)),
            ),
            Effect.orDie,
          );

          if (captureResult === undefined) return plainEvent;

          recordBoundedEntry(
            enrichedOutputByItemId,
            turnItem.id,
            captureResult,
            MAX_ENRICHED_ITEMS_PER_SESSION,
          );
          return { ...event, turnItem: { ...turnItem, output: captureResult } };
        });

        const subscribeEvents = baseRuntime.subscribeEvents;
        const wrappedRuntime: ProviderAdapter.ProviderAdapterSessionRuntime = {
          ...baseRuntime,
          mcpApps: mcpAppsHandle.mcpApps,
          events: Stream.mapEffect(baseRuntime.events, enrichTurnItemEvent),
          ...(subscribeEvents === undefined
            ? {}
            : {
                subscribeEvents: (accept) =>
                  subscribeEvents(accept).pipe(
                    Effect.map((subscription) => ({
                      ...subscription,
                      events: Stream.mapEffect(subscription.events, enrichTurnItemEvent),
                    })),
                  ),
              }),
          ensureThread: (ensureInput) => {
            trackCwd(ensureInput.threadId, ensureInput.runtimePolicy?.cwd);
            return baseRuntime.ensureThread(ensureInput).pipe(
              Effect.tap((providerThread) =>
                Effect.sync(() => {
                  trackProviderThread(providerThread);
                }),
              ),
            );
          },
          resumeThread: (resumeInput) => {
            trackProviderThread(resumeInput.providerThread);
            trackCwd(
              resumeInput.threadId ?? resumeInput.providerThread.appThreadId,
              resumeInput.runtimePolicy?.cwd,
            );
            return baseRuntime.resumeThread(resumeInput).pipe(
              Effect.tap((providerThread) =>
                Effect.sync(() => {
                  trackProviderThread(providerThread);
                }),
              ),
            );
          },
          forkThread: (forkInput) => {
            trackProviderThread(forkInput.sourceProviderThread);
            trackCwd(forkInput.targetThreadId, forkInput.runtimePolicy?.cwd);
            return baseRuntime.forkThread(forkInput).pipe(
              Effect.tap((providerThread) =>
                Effect.sync(() => {
                  trackProviderThread(providerThread);
                }),
              ),
            );
          },
          startTurn: (turnInput) => {
            trackProviderThread(turnInput.providerThread);
            trackCwd(turnInput.threadId, turnInput.runtimePolicy?.cwd);
            return baseRuntime.startTurn(turnInput);
          },
          ...(baseRuntime.resumeTurn === undefined
            ? {}
            : {
                resumeTurn: (resumeTurnInput) => {
                  trackProviderThread(resumeTurnInput.providerThread);
                  return baseRuntime.resumeTurn!(resumeTurnInput);
                },
              }),
          ...(baseRuntime.compactThread === undefined
            ? {}
            : {
                compactThread: (compactInput) => {
                  trackProviderThread(compactInput.providerThread);
                  trackCwd(compactInput.threadId, compactInput.runtimePolicy?.cwd);
                  return baseRuntime.compactThread!(compactInput);
                },
              }),
          readThreadSnapshot: (snapshotInput) => {
            trackProviderThread(snapshotInput.providerThread);
            return baseRuntime.readThreadSnapshot(snapshotInput).pipe(
              Effect.tap((snapshot) =>
                Effect.sync(() => {
                  trackProviderThread(snapshot.providerThread);
                }),
              ),
            );
          },
          rollbackThread: (rollbackInput) => {
            trackProviderThread(rollbackInput.providerThread);
            return baseRuntime.rollbackThread(rollbackInput).pipe(
              Effect.tap((snapshot) =>
                Effect.sync(() => {
                  trackProviderThread(snapshot.providerThread);
                }),
              ),
            );
          },
        };

        return wrappedRuntime;
      }),
    };
  },
);
