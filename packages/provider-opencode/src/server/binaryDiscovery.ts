import {
  normalizeCommandPath,
  resolveProviderMaintenanceCapabilitiesEffect,
  type ProviderMaintenanceCapabilitiesResolver,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { providerProbeEnvironment } from "@t3tools/provider-core/server/snapshotProbe";
import { compareSemverVersions } from "@t3tools/shared/semver";
import { resolveCommandPaths } from "@t3tools/shared/shell";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as HttpClient from "effect/http/HttpClient";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import { probeOpenCodeBinary, probeOpenCodeRuntime, type ProbedOpenCode } from "./versionProbe.ts";

export interface OpenCodeAlternateBinary {
  readonly path: string;
  readonly version: string;
  readonly label: string;
}

export type OpenCodeBinarySource = "configured" | "path" | "desktop";

export interface OpenCodeBinarySelection {
  readonly binaryPath: string;
  readonly activeBinaryPath: string | undefined;
  readonly source: OpenCodeBinarySource;
  readonly probed: ProbedOpenCode | undefined;
  readonly alternateBinary: OpenCodeAlternateBinary | undefined;
}

function readEnvIgnoreCase(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const upper = key.toUpperCase();
  const value = Object.entries(env).findLast(([name]) => name.toUpperCase() === upper)?.[1];
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

export function isDefaultOpenCodeBinaryPath(binaryPath: string): boolean {
  const trimmed = binaryPath.trim();
  return trimmed.length === 0 || trimmed.toLowerCase() === "opencode";
}

export function isOpenCodeDesktopCommandPath(commandPath: string): boolean {
  const normalized = normalizeCommandPath(commandPath);
  return normalized.endsWith("/programs/ai.opencode.desktop/opencode-cli.exe");
}

export function openCodeDesktopCliCandidates(input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly path: Pick<Path.Path, "join">;
}): ReadonlyArray<string> {
  if (input.platform !== "win32") return [];
  const localAppData = readEnvIgnoreCase(input.env, "LOCALAPPDATA");
  const userProfile = readEnvIgnoreCase(input.env, "USERPROFILE");
  const root =
    localAppData ?? (userProfile ? input.path.join(userProfile, "AppData", "Local") : null);
  if (!root) return [];
  return [input.path.join(root, "Programs", "ai.opencode.desktop", "opencode-cli.exe")];
}

export function formatOpenCodeManualUpdateMessage(input: {
  readonly latestVersion: string | null;
  readonly installPath: string | undefined;
  readonly source: OpenCodeBinarySource;
  readonly alternateBinary: OpenCodeAlternateBinary | undefined;
  readonly platform: NodeJS.Platform;
}): string {
  const installPath = input.installPath;
  const isDesktop =
    input.source === "desktop" ||
    (installPath !== undefined && isOpenCodeDesktopCommandPath(installPath));

  if (isDesktop) {
    const versionPrefix = input.latestVersion ? `Version ${input.latestVersion} is out. ` : "";
    return installPath
      ? `${versionPrefix}Takt runs OpenCode Desktop CLI (${installPath}). Update OpenCode Desktop to get newer versions.`
      : `${versionPrefix}Takt runs OpenCode Desktop CLI. Update OpenCode Desktop to get newer versions.`;
  }

  if (input.alternateBinary) {
    const runningLabel = installPath ? ` (${installPath})` : "";
    const versionPrefix = input.latestVersion ? `Version ${input.latestVersion} is out. ` : "";
    return `${versionPrefix}Takt runs ${runningLabel ? `the binary at${runningLabel}` : "this OpenCode binary"}, which cannot be updated automatically because the installation method could not be detected. Switch Binary path in Settings to ${input.alternateBinary.label} v${input.alternateBinary.version} (${input.alternateBinary.path}).`;
  }

  if (input.platform === "win32") {
    const versionPrefix = input.latestVersion ? `Version ${input.latestVersion} is out. ` : "";
    const target = installPath ? `Takt runs ${installPath}, which` : "This OpenCode binary";
    return `${versionPrefix}${target} cannot be updated automatically because the installation method could not be detected. Update it with the installer that provided it, pass --method manually (e.g. \`opencode upgrade --method curl\`), or switch Binary path in Settings to the OpenCode Desktop CLI (opencode-cli.exe).`;
  }

  return installPath
    ? `Version ${input.latestVersion ?? "update"} is out. Takt runs ${installPath}; update it with the app or tool that installed it.`
    : `Version ${input.latestVersion ?? "update"} is out. Update it with the app or tool that installed it.`;
}

interface ProbedCandidate {
  readonly path: string;
  readonly realKey: string;
  readonly source: "path" | "desktop";
  readonly probed: ProbedOpenCode | undefined;
}

export const resolveOpenCodeBinarySelection = Effect.fn(
  "OpenCodeBinaryDiscovery.resolveOpenCodeBinarySelection",
)(function* (input: {
  readonly configuredBinaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly probeBinary: (
    binaryPath: string,
  ) => Effect.Effect<ProbedOpenCode, OpenCodeRuntime.OpenCodeRuntimeError>;
  readonly pathCandidates?: ReadonlyArray<string>;
  readonly desktopCandidates?: ReadonlyArray<string>;
}): Effect.fn.Return<OpenCodeBinarySelection, never, FileSystem.FileSystem | Path.Path> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = input.platform ?? (yield* HostProcess.Platform);

  const isDefault = isDefaultOpenCodeBinaryPath(input.configuredBinaryPath);

  const rawDesktopCandidates =
    input.desktopCandidates ?? openCodeDesktopCliCandidates({ platform, env: input.env, path });

  const existingDesktop: Array<string> = [];
  for (const candidate of rawDesktopCandidates) {
    if (yield* fileSystem.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
      existingDesktop.push(candidate);
    }
  }

  // Skip walking PATH or probing extra binaries when no OpenCode Desktop CLI is installed.
  if (existingDesktop.length === 0 && !input.pathCandidates) {
    return {
      binaryPath: input.configuredBinaryPath,
      activeBinaryPath: undefined,
      source: isDefault ? "path" : "configured",
      probed: undefined,
      alternateBinary: undefined,
    };
  }

  const rawPathCandidates =
    input.pathCandidates ??
    (isDefault
      ? yield* resolveCommandPaths("opencode", {
          env: input.env,
          until: () => false,
        }).pipe(
          Effect.provideService(HostProcess.Platform, platform),
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.provideService(Path.Path, path),
          Effect.orElseSucceed(() => [] as ReadonlyArray<string>),
        )
      : []);

  const realKeyFor = (candidatePath: string) =>
    fileSystem.realPath(candidatePath).pipe(
      Effect.map(normalizeCommandPath),
      Effect.orElseSucceed(() => normalizeCommandPath(candidatePath)),
    );

  const probeSafely = (binaryPath: string) =>
    input.probeBinary(binaryPath).pipe(Effect.orElseSucceed(() => undefined));

  if (!isDefault) {
    const configuredKey = yield* realKeyFor(input.configuredBinaryPath);
    const configuredProbed = yield* probeSafely(input.configuredBinaryPath);
    let alternateBinary: OpenCodeAlternateBinary | undefined;
    for (const desktopPath of existingDesktop) {
      const desktopKey = yield* realKeyFor(desktopPath);
      if (desktopKey === configuredKey) continue;
      const desktopProbed = yield* probeSafely(desktopPath);
      if (!desktopProbed) continue;
      if (
        !configuredProbed ||
        compareSemverVersions(desktopProbed.version, configuredProbed.version) > 0
      ) {
        if (
          !alternateBinary ||
          compareSemverVersions(desktopProbed.version, alternateBinary.version) > 0
        ) {
          alternateBinary = {
            path: desktopPath,
            version: desktopProbed.version,
            label: "OpenCode Desktop CLI",
          };
        }
      }
    }
    return {
      binaryPath: input.configuredBinaryPath,
      activeBinaryPath: input.configuredBinaryPath,
      source: "configured",
      probed: configuredProbed,
      alternateBinary,
    };
  }

  const seen = new Set<string>();
  const uniqueCandidates: Array<{ readonly path: string; readonly source: "path" | "desktop" }> =
    [];
  const addCandidate = Effect.fn("OpenCodeBinaryDiscovery.addCandidate")(function* (
    candidatePath: string,
    source: "path" | "desktop",
  ) {
    const realKey = yield* realKeyFor(candidatePath);
    if (seen.has(realKey)) return;
    seen.add(realKey);
    uniqueCandidates.push({ path: candidatePath, source });
    return realKey;
  });

  const resolvedKeys = new Map<string, string>();
  for (const candidate of rawPathCandidates) {
    const key = yield* addCandidate(candidate, "path");
    if (key) resolvedKeys.set(candidate, key);
  }
  for (const candidate of existingDesktop) {
    const key = yield* addCandidate(candidate, "desktop");
    if (key) resolvedKeys.set(candidate, key);
  }

  if (uniqueCandidates.length === 0) {
    return {
      binaryPath: input.configuredBinaryPath,
      activeBinaryPath: undefined,
      source: "path",
      probed: undefined,
      alternateBinary: undefined,
    };
  }

  // Only compare versions when a Desktop CLI candidate exists alongside PATH;
  // probing extra PATH entries (such as mise shims) can trigger unwanted work.
  if (uniqueCandidates.length === 1 || existingDesktop.length === 0) {
    const only = uniqueCandidates[0]!;
    return {
      binaryPath: only.source === "desktop" ? only.path : input.configuredBinaryPath,
      activeBinaryPath: only.path,
      source: only.source,
      probed: undefined,
      alternateBinary: undefined,
    };
  }

  const probedCandidates: Array<ProbedCandidate> = yield* Effect.forEach(
    uniqueCandidates,
    (candidate) =>
      probeSafely(candidate.path).pipe(
        Effect.map((probed) => ({
          path: candidate.path,
          realKey: resolvedKeys.get(candidate.path) ?? normalizeCommandPath(candidate.path),
          source: candidate.source,
          probed,
        })),
      ),
    { concurrency: "unbounded" },
  );

  let selected = probedCandidates[0]!;
  for (let i = 1; i < probedCandidates.length; i += 1) {
    const candidate = probedCandidates[i]!;
    if (!candidate.probed) continue;
    if (
      !selected.probed ||
      compareSemverVersions(candidate.probed.version, selected.probed.version) > 0
    ) {
      selected = candidate;
    }
  }

  return {
    binaryPath: selected.path,
    activeBinaryPath: selected.path,
    source: selected.source,
    probed: selected.probed,
    alternateBinary: undefined,
  };
});

export const makeLazyOpenCodeBinarySelection = Effect.fn(
  "OpenCodeBinaryDiscovery.makeLazyOpenCodeBinarySelection",
)(function* (input: {
  readonly enabled: boolean;
  readonly serverUrl: string;
  readonly configuredBinaryPath: string;
  readonly env: NodeJS.ProcessEnv;
  readonly platform: NodeJS.Platform;
  readonly path: Path.Path;
  readonly fileSystem: FileSystem.FileSystem;
  readonly probeBinary: (
    binaryPath: string,
  ) => Effect.Effect<ProbedOpenCode, OpenCodeRuntime.OpenCodeRuntimeError>;
}) {
  const shouldResolve =
    input.enabled &&
    input.serverUrl.trim().length === 0 &&
    openCodeDesktopCliCandidates({
      platform: input.platform,
      env: input.env,
      path: input.path,
    }).length > 0;
  const lock = yield* Semaphore.make(1);
  let cached: OpenCodeBinarySelection | undefined;
  const resolveOnce: Effect.Effect<OpenCodeBinarySelection | undefined> = shouldResolve
    ? lock.withPermit(
        Effect.gen(function* () {
          if (cached !== undefined) return cached;
          cached = yield* resolveOpenCodeBinarySelection({
            configuredBinaryPath: input.configuredBinaryPath,
            env: input.env,
            platform: input.platform,
            probeBinary: input.probeBinary,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, input.fileSystem),
            Effect.provideService(Path.Path, input.path),
          );
          return cached;
        }),
      )
    : Effect.undefined;
  return {
    get: resolveOnce,
    peek: () => cached,
    invalidate: Effect.sync(() => {
      cached = undefined;
    }),
    wrapRuntime: (
      runtime: OpenCodeRuntime.OpenCodeRuntime["Service"],
    ): OpenCodeRuntime.OpenCodeRuntime["Service"] => ({
      ...runtime,
      runOpenCodeCommand: (args) =>
        args.binaryPath === input.configuredBinaryPath && shouldResolve
          ? Effect.flatMap(resolveOnce, (selection) =>
              runtime.runOpenCodeCommand({
                ...args,
                binaryPath: selection?.binaryPath ?? args.binaryPath,
              }),
            )
          : runtime.runOpenCodeCommand(args),
      startOpenCodeServerProcess: (args) =>
        args.binaryPath === input.configuredBinaryPath && shouldResolve
          ? Effect.flatMap(resolveOnce, (selection) =>
              runtime.startOpenCodeServerProcess({
                ...args,
                binaryPath: selection?.binaryPath ?? args.binaryPath,
              }),
            )
          : runtime.startOpenCodeServerProcess(args),
    }),
    applyAdvisory: <
      T extends {
        readonly versionAdvisory?: {
          readonly canUpdate: boolean;
          readonly status: string;
          readonly latestVersion: string | null;
          readonly message: string | null;
        };
      },
    >(
      snapshot: T,
    ): T => {
      const advisory = snapshot.versionAdvisory;
      if (!advisory || advisory.canUpdate || advisory.status !== "behind_latest" || !cached) {
        return snapshot;
      }
      return {
        ...snapshot,
        versionAdvisory: {
          ...advisory,
          message: formatOpenCodeManualUpdateMessage({
            latestVersion: advisory.latestVersion,
            installPath: cached.activeBinaryPath,
            source: cached.source,
            alternateBinary: cached.alternateBinary,
            platform: input.platform,
          }),
        },
      };
    },
  };
});

export interface OpenCodeDriverBinaryConfig {
  readonly enabled: boolean;
  readonly binaryPath: string;
  readonly serverUrl: string;
  readonly serverPassword: string;
}

export const makeOpenCodeDriverBinarySelector = Effect.fn(
  "OpenCodeBinaryDiscovery.makeDriverSelector",
)(function* (effectiveConfig: OpenCodeDriverBinaryConfig, processEnv: NodeJS.ProcessEnv) {
  const openCodeRuntime = yield* OpenCodeRuntime.OpenCodeRuntime;
  const httpClient = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const host = yield* ProviderHost.ProviderHost;
  const probeEnv = providerProbeEnvironment(processEnv);
  const selector = yield* makeLazyOpenCodeBinarySelection({
    enabled: effectiveConfig.enabled,
    serverUrl: effectiveConfig.serverUrl,
    configuredBinaryPath: effectiveConfig.binaryPath,
    env: probeEnv,
    platform,
    path,
    fileSystem,
    probeBinary: (candidate) =>
      probeOpenCodeBinary(candidate, probeEnv).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, openCodeRuntime),
      ),
  });
  const runtime = selector.wrapRuntime(openCodeRuntime);
  const npmCacheDir = path.join(host.paths.providerStatusCacheDir, "npm");
  return {
    get: selector.get,
    peek: selector.peek,
    invalidate: selector.invalidate,
    runtime,
    probeRuntime: (env: NodeJS.ProcessEnv) =>
      selector.get.pipe(
        Effect.flatMap((selection) =>
          probeOpenCodeRuntime(
            {
              ...effectiveConfig,
              binaryPath: selection?.binaryPath ?? effectiveConfig.binaryPath,
            },
            env,
          ),
        ),
        Effect.provideService(HttpClient.HttpClient, httpClient),
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, openCodeRuntime),
      ),
    resolveMaintenance: (resolver: ProviderMaintenanceCapabilitiesResolver) =>
      selector.get.pipe(
        Effect.flatMap((selection) =>
          resolveProviderMaintenanceCapabilitiesEffect(resolver, {
            binaryPath: selection?.binaryPath ?? effectiveConfig.binaryPath,
            env: processEnv,
            npmCacheDir,
          }),
        ),
      ),
    applySnapshot: <T extends object>(snapshot: T) => {
      const selected = selector.peek();
      return {
        ...snapshot,
        ...(selected?.activeBinaryPath ? { activeBinaryPath: selected.activeBinaryPath } : {}),
        ...(selected?.alternateBinary ? { alternateBinary: selected.alternateBinary } : {}),
      };
    },
    applyAdvisory: selector.applyAdvisory,
  };
});
