import {
  extractMcpAppResourceUriFromPayload,
  isMcpAppWidgetSuppressed,
  shouldSkipMcpAppToolListFallback,
} from "@t3tools/provider-core/server/mcpApps";
import type * as McpProviderSession from "@t3tools/provider-core/server/mcpSession";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export interface CodexThreadLoadMeta {
  readonly hasRuntimePolicy: boolean;
  readonly cwd?: string | null | undefined;
  readonly envKey?: string | undefined;
  readonly mcpFingerprint: string;
}

export interface CodexLoadedThreadConfig extends CodexThreadLoadMeta {
  readonly servers: ReadonlySet<string>;
  readonly backgroundCompaction: boolean;
  readonly hasT3Mcp: boolean;
}

export interface CodexLoadedThreadOptions<A> {
  readonly serverName?: string;
  readonly onMissingServer?: A;
}

export interface ReloadCodexThreadIfStaleInput<E, R> {
  readonly nativeThreadId: string;
  readonly mcpSession: McpProviderSession.McpProviderSessionConfig | undefined;
  readonly runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy | undefined;
  readonly asyncCompaction: boolean;
  readonly unsubscribe: (nativeThreadId: string) => Effect.Effect<unknown, E, R>;
}

export const EMPTY_CODEX_THREAD_LOAD_META: CodexThreadLoadMeta = {
  hasRuntimePolicy: false,
  cwd: undefined,
  envKey: undefined,
  mcpFingerprint: "",
};

// WeakMap associates load metadata with the config object without mutating JSON-RPC payloads.
const runtimeConfigLoadMeta = new WeakMap<object, CodexThreadLoadMeta>();

class MissingCodexMcpServerShortCircuit extends Schema.TaggedError<MissingCodexMcpServerShortCircuit>()(
  "MissingCodexMcpServerShortCircuit",
  {},
) {}

export function buildLoadMeta(
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy,
): CodexThreadLoadMeta {
  return {
    hasRuntimePolicy: runtimePolicy !== undefined,
    cwd: runtimePolicy?.cwd,
    envKey:
      runtimePolicy === undefined
        ? undefined
        : ProviderAdapter.runtimePolicyEnvironmentKey(runtimePolicy),
    mcpFingerprint: mcpSession?.tools?.fingerprint ?? "",
  };
}

export function attachLoadMeta<T extends { readonly config: object }>(
  params: T,
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy,
): T {
  runtimeConfigLoadMeta.set(params.config, buildLoadMeta(mcpSession, runtimePolicy));
  return params;
}

export function readLoadMeta(config: object): CodexThreadLoadMeta {
  return runtimeConfigLoadMeta.get(config) ?? EMPTY_CODEX_THREAD_LOAD_META;
}

export function mergeLoadMeta(
  previous: CodexLoadedThreadConfig | undefined,
  meta: CodexThreadLoadMeta = EMPTY_CODEX_THREAD_LOAD_META,
): CodexThreadLoadMeta {
  // An in-place resume cannot change config overrides or MCP session bindings.
  return {
    hasRuntimePolicy: previous?.hasRuntimePolicy ?? meta.hasRuntimePolicy,
    cwd: previous === undefined ? meta.cwd : previous.cwd,
    envKey: previous === undefined ? meta.envKey : previous.envKey,
    mcpFingerprint: previous === undefined ? meta.mcpFingerprint : previous.mcpFingerprint,
  };
}

export function shouldReloadOnResume(
  pinned: CodexLoadedThreadConfig | undefined,
  loadMeta: CodexThreadLoadMeta,
  hasMcpSession: boolean,
  asyncCompaction: boolean,
): boolean {
  if (pinned === undefined) return false;
  // Codex ignores config/MCP additions on an in-place resume; reload degraded or stale loads.
  // Removed-server reloads stay in prepareNativeTurn, which distinguishes config/read failure from [].
  return (
    (loadMeta.hasRuntimePolicy &&
      (!pinned.hasRuntimePolicy ||
        pinned.cwd !== loadMeta.cwd ||
        pinned.envKey !== loadMeta.envKey)) ||
    (hasMcpSession && (!pinned.hasT3Mcp || pinned.mcpFingerprint !== loadMeta.mcpFingerprint)) ||
    pinned.backgroundCompaction !== asyncCompaction
  );
}

export const reloadIfStale = Effect.fn("sap.codexThreadLifecycle.reloadIfStale")(function* <E, R>(
  loadedConfig: Map<string, CodexLoadedThreadConfig>,
  input: ReloadCodexThreadIfStaleInput<E, R>,
) {
  const loadMeta = buildLoadMeta(input.mcpSession, input.runtimePolicy);
  const pinned = loadedConfig.get(input.nativeThreadId);
  if (
    !shouldReloadOnResume(pinned, loadMeta, input.mcpSession !== undefined, input.asyncCompaction)
  ) {
    return;
  }
  yield* input.unsubscribe(input.nativeThreadId);
  loadedConfig.delete(input.nativeThreadId);
});

export function shouldSkipUnloadedMcpResume<A>(
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  mcpServerNames: { readonly all: ReadonlyArray<string> },
  options?: CodexLoadedThreadOptions<A>,
): options is CodexLoadedThreadOptions<A> & {
  readonly serverName: string;
  readonly onMissingServer: A;
} {
  // Avoid loading an unloaded thread without MCP session when the server isn't in project config.
  return (
    mcpSession === undefined &&
    options?.serverName !== undefined &&
    !mcpServerNames.all.includes(options.serverName) &&
    options.onMissingServer !== undefined
  );
}

export function skipMissingMcpServer<A>(options?: CodexLoadedThreadOptions<A>) {
  return <
    T extends readonly [
      McpProviderSession.McpProviderSessionConfig | undefined,
      { readonly all: ReadonlyArray<string> },
      ...ReadonlyArray<unknown>,
    ],
    E,
    R,
  >(
    effect: Effect.Effect<T, E, R>,
  ) =>
    Effect.filterOrFail(
      effect,
      (loaded) => !shouldSkipUnloadedMcpResume(loaded[0], loaded[1], options),
      () => new MissingCodexMcpServerShortCircuit(),
    );
}

export function recoverMissingMcpServer<A>(options?: CodexLoadedThreadOptions<A>) {
  return <E, R>(effect: Effect.Effect<A, E | MissingCodexMcpServerShortCircuit, R>) =>
    Effect.catchTags(effect, {
      MissingCodexMcpServerShortCircuit: () =>
        options?.onMissingServer !== undefined
          ? Effect.succeed(options.onMissingServer)
          : Effect.die("MissingCodexMcpServerShortCircuit raised without onMissingServer"),
    });
}

export function shouldSkipCodexMcpApp(item: {
  readonly tool?: string | undefined;
  readonly arguments?: unknown;
  readonly result?: unknown;
}): boolean {
  if (isMcpAppWidgetSuppressed(item.arguments)) return true;
  if (extractMcpAppResourceUriFromPayload(item.result) !== undefined) return false;
  return shouldSkipMcpAppToolListFallback(item.tool, item.arguments);
}
