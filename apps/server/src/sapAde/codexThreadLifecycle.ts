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
const loadMetaByConfig = new WeakMap<object, CodexThreadLoadMeta>();

class MissingCodexMcpServerShortCircuit extends Schema.TaggedError<MissingCodexMcpServerShortCircuit>()(
  "MissingCodexMcpServerShortCircuit",
  {},
) {}

export const buildLoadMeta = (
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy,
): CodexThreadLoadMeta => ({
  hasRuntimePolicy: runtimePolicy !== undefined,
  cwd: runtimePolicy?.cwd,
  envKey: runtimePolicy ? ProviderAdapter.runtimePolicyEnvironmentKey(runtimePolicy) : undefined,
  mcpFingerprint: mcpSession?.tools?.fingerprint ?? "",
});

export function attachLoadMeta<T extends { readonly config: object }>(
  params: T,
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  runtimePolicy?: ProviderAdapter.ProviderAdapterRuntimePolicy,
): T {
  loadMetaByConfig.set(params.config, buildLoadMeta(mcpSession, runtimePolicy));
  return params;
}

export const readLoadMeta = (config: object) =>
  loadMetaByConfig.get(config) ?? EMPTY_CODEX_THREAD_LOAD_META;

export const mergeLoadMeta = (
  prev: CodexLoadedThreadConfig | undefined,
  meta: CodexThreadLoadMeta = EMPTY_CODEX_THREAD_LOAD_META,
): CodexThreadLoadMeta => ({
  hasRuntimePolicy: prev?.hasRuntimePolicy ?? meta.hasRuntimePolicy,
  cwd: prev === undefined ? meta.cwd : prev.cwd,
  envKey: prev === undefined ? meta.envKey : prev.envKey,
  mcpFingerprint: prev === undefined ? meta.mcpFingerprint : prev.mcpFingerprint,
});

export const shouldReloadOnResume = (
  pinned: CodexLoadedThreadConfig | undefined,
  meta: CodexThreadLoadMeta,
  hasMcp: boolean,
  asyncCompaction: boolean,
) =>
  Boolean(
    pinned &&
    ((meta.hasRuntimePolicy &&
      (!pinned.hasRuntimePolicy || pinned.cwd !== meta.cwd || pinned.envKey !== meta.envKey)) ||
      (hasMcp && (!pinned.hasT3Mcp || pinned.mcpFingerprint !== meta.mcpFingerprint)) ||
      pinned.backgroundCompaction !== asyncCompaction),
  );

export const reloadIfStale = Effect.fn("sap.codexThreadLifecycle.reloadIfStale")(function* <E, R>(
  loadedConfig: Map<string, CodexLoadedThreadConfig>,
  i: ReloadCodexThreadIfStaleInput<E, R>,
) {
  if (
    !shouldReloadOnResume(
      loadedConfig.get(i.nativeThreadId),
      buildLoadMeta(i.mcpSession, i.runtimePolicy),
      i.mcpSession !== undefined,
      i.asyncCompaction,
    )
  )
    return;
  yield* i.unsubscribe(i.nativeThreadId);
  loadedConfig.delete(i.nativeThreadId);
});

export const shouldSkipUnloadedMcpResume = <A>(
  mcpSession: McpProviderSession.McpProviderSessionConfig | undefined,
  servers: { readonly all: ReadonlyArray<string> },
  opts?: CodexLoadedThreadOptions<A>,
): opts is CodexLoadedThreadOptions<A> & {
  readonly serverName: string;
  readonly onMissingServer: A;
} =>
  mcpSession === undefined &&
  opts?.serverName !== undefined &&
  !servers.all.includes(opts.serverName) &&
  opts.onMissingServer !== undefined;

type McpSessionAndServers = readonly [
  McpProviderSession.McpProviderSessionConfig | undefined,
  { readonly all: ReadonlyArray<string> },
];

export const skipMissingMcpServer =
  <A>(opts?: CodexLoadedThreadOptions<A>) =>
  <
    T extends
      | readonly [...McpSessionAndServers, ...ReadonlyArray<unknown>]
      | readonly [McpSessionAndServers, ...ReadonlyArray<unknown>],
    E,
    R,
  >(
    effect: Effect.Effect<T, E, R>,
  ) =>
    Effect.filterOrFail(
      effect,
      (l) => {
        const [session, servers] = Array.isArray(l[0])
          ? (l[0] as McpSessionAndServers)
          : ([l[0], l[1]] as McpSessionAndServers);
        return !shouldSkipUnloadedMcpResume(session, servers, opts);
      },
      () => new MissingCodexMcpServerShortCircuit(),
    );

export const recoverMissingMcpServer =
  <A>(opts?: CodexLoadedThreadOptions<A>) =>
  <E, R>(effect: Effect.Effect<A, E | MissingCodexMcpServerShortCircuit, R>) =>
    Effect.catchTags(effect, {
      MissingCodexMcpServerShortCircuit: () =>
        opts?.onMissingServer !== undefined
          ? Effect.succeed(opts.onMissingServer)
          : Effect.die("MissingCodexMcpServerShortCircuit raised without onMissingServer"),
    });

export const shouldSkipCodexMcpApp = (item: {
  readonly tool?: string | undefined;
  readonly arguments?: unknown;
  readonly result?: unknown;
}) =>
  isMcpAppWidgetSuppressed(item.arguments) ||
  (extractMcpAppResourceUriFromPayload(item.result) === undefined &&
    shouldSkipMcpAppToolListFallback(item.tool, item.arguments));
