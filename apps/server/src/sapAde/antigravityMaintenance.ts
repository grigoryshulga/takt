import {
  ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@t3tools/contracts";
import type { ProviderMaintenanceCommandAction } from "@t3tools/provider-core/server/maintenanceResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
// oxlint-disable effecttsgo/node-builtin-import -- Needs win32/posix path rules when platform differs from host.
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { resolveAntigravityUserHome } from "../provider/Drivers/AntigravitySkills.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

export const DEFAULT_STALE_LOCK_MAX_AGE_MS = 20 * 60 * 1000;
const MAX_UPDATER_FILE_BYTES = 16 * 1024;

const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");

const OPENCODE_METHOD_DETECTION_RE = /could not detect the installation method/i;
const ANTIGRAVITY_DOWNLOAD_TIMEOUT_RE =
  /download interrupted|context deadline exceeded|client\.timeout/i;
const ANTIGRAVITY_ALREADY_IN_PROGRESS_RE = /update already in progress/i;

export interface AntigravityUpdaterLockStatus {
  readonly state: "none" | "active" | "stale";
  readonly path: string;
  readonly pid: number | null;
  readonly ageMs: number | null;
}

export interface AntigravityUpdaterLastStatus {
  readonly success: boolean | null;
  readonly message: string | null;
  readonly updatedAt: string | null;
}

export interface AntigravityUpdaterStatus {
  readonly updaterDir: string;
  readonly lock: AntigravityUpdaterLockStatus;
  readonly lastStatus: AntigravityUpdaterLastStatus | null;
}

const UpdateStatusJson = Schema.fromJsonString(
  Schema.Struct({
    success: Schema.optional(Schema.NullOr(Schema.Boolean)),
    message: Schema.optional(Schema.NullOr(Schema.String)),
  }),
);
const decodeUpdateStatusJson = Schema.decodeUnknownOption(UpdateStatusJson);

const LockPidJson = Schema.fromJsonString(
  Schema.Struct({
    pid: Schema.optional(Schema.NullOr(Schema.Number)),
  }),
);
const decodeLockPidJson = Schema.decodeUnknownOption(LockPidJson);

export function resolveAntigravityUpdaterDir(input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
}): string {
  const path = input.platform === "win32" ? NodePath.win32 : NodePath.posix;
  const userHome = resolveAntigravityUserHome(input.platform, input.env, input.home);
  return path.join(userHome, ".gemini", "antigravity-cli", "updater");
}

function isPositiveIntegerPid(value: number): boolean {
  return Number.isInteger(value) && value > 0;
}

export function parseAntigravityLockPid(contents: string): number | null {
  const trimmed = contents.trim();
  if (trimmed.length === 0) return null;

  if (/^\d+$/.test(trimmed)) {
    const pid = Number(trimmed);
    return isPositiveIntegerPid(pid) ? pid : null;
  }

  const parsedJson = decodeLockPidJson(trimmed);
  if (Option.isSome(parsedJson) && typeof parsedJson.value.pid === "number") {
    return isPositiveIntegerPid(parsedJson.value.pid) ? parsedJson.value.pid : null;
  }

  const match = /\bpid\s*[:=]\s*(\d+)\b/i.exec(trimmed);
  if (match) {
    const pid = Number(match[1]);
    return isPositiveIntegerPid(pid) ? pid : null;
  }

  return null;
}

function defaultIsProcessAlive(pid: number): boolean {
  if (!isPositiveIntegerPid(pid)) return false;
  try {
    NodeProcess.kill(pid, 0);
    return true;
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    // EPERM means the process exists under another user or elevated token.
    return code === "EPERM";
  }
}

const readSmallFile = Effect.fn("antigravityMaintenance.readSmallFile")(function* (
  fileSystem: FileSystem.FileSystem,
  filePath: string,
) {
  const info = yield* fileSystem.stat(filePath).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") {
    return null;
  }
  const mtime = Option.getOrUndefined(info.value.mtime);
  const mtimeMs = mtime ? mtime.getTime() : null;
  const content =
    Number(info.value.size) <= MAX_UPDATER_FILE_BYTES
      ? yield* fileSystem.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""))
      : "";
  return { content, mtime, mtimeMs };
});

export const inspectAntigravityUpdaterStatus = Effect.fn(
  "antigravityMaintenance.inspectAntigravityUpdaterStatus",
)(function* (input: {
  readonly updaterDir: string;
  readonly platform?: NodeJS.Platform;
  readonly staleLockMaxAgeMs?: number;
  readonly nowMs?: number;
  readonly isProcessAlive?: (pid: number) => boolean;
}): Effect.fn.Return<AntigravityUpdaterStatus, never, FileSystem.FileSystem> {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = input.platform === "win32" ? NodePath.win32 : NodePath.posix;
  // Filesystem mtime is wall-clock time, so avoid comparing it with TestClock.
  // oxlint-disable-next-line effecttsgo/global-date-in-effect
  const nowMs = input.nowMs ?? Date.now();
  const staleLockMaxAgeMs = input.staleLockMaxAgeMs ?? DEFAULT_STALE_LOCK_MAX_AGE_MS;
  const isProcessAlive = input.isProcessAlive ?? defaultIsProcessAlive;

  const lockPath = path.join(input.updaterDir, "update.lock");
  const statusPath = path.join(input.updaterDir, "update_status.json");

  const [lockFile, statusFile] = yield* Effect.all(
    [readSmallFile(fileSystem, lockPath), readSmallFile(fileSystem, statusPath)],
    { concurrency: "unbounded" },
  );

  let lock: AntigravityUpdaterLockStatus;
  if (lockFile === null) {
    lock = { state: "none", path: lockPath, pid: null, ageMs: null };
  } else {
    const pid = parseAntigravityLockPid(lockFile.content);
    const ageMs = lockFile.mtimeMs !== null ? Math.max(0, nowMs - lockFile.mtimeMs) : null;
    const state: AntigravityUpdaterLockStatus["state"] =
      pid !== null
        ? isProcessAlive(pid)
          ? "active"
          : "stale"
        : ageMs !== null && ageMs >= staleLockMaxAgeMs
          ? "stale"
          : "active";
    lock = { state, path: lockPath, pid, ageMs };
  }

  let lastStatus: AntigravityUpdaterLastStatus | null = null;
  if (statusFile !== null && statusFile.content.trim().length > 0) {
    const decoded = decodeUpdateStatusJson(statusFile.content);
    if (Option.isSome(decoded)) {
      const message = decoded.value.message?.trim() || null;
      lastStatus = {
        success: typeof decoded.value.success === "boolean" ? decoded.value.success : null,
        message,
        updatedAt: statusFile.mtime ? statusFile.mtime.toISOString() : null,
      };
    }
  }

  return { updaterDir: input.updaterDir, lock, lastStatus };
});

const inspectAntigravityUpdaterForEnv = Effect.fn(
  "antigravityMaintenance.inspectAntigravityUpdaterForEnv",
)(function* (input: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
  readonly fileSystem: FileSystem.FileSystem;
}): Effect.fn.Return<AntigravityUpdaterStatus> {
  const updaterDir = resolveAntigravityUpdaterDir(input);
  return yield* inspectAntigravityUpdaterStatus({ updaterDir, platform: input.platform }).pipe(
    Effect.provideService(FileSystem.FileSystem, input.fileSystem),
  );
});

function formatAgeMinutes(ageMs: number | null): string | null {
  if (ageMs === null || !Number.isFinite(ageMs)) return null;
  const minutes = Math.max(1, Math.round(ageMs / 60_000));
  return `${minutes} min`;
}

function appendLastFailureStatus(
  message: string,
  updaterStatus: AntigravityUpdaterStatus | null | undefined,
): string {
  const statusMessage =
    updaterStatus?.lastStatus?.success === false ? updaterStatus.lastStatus.message : null;
  if (!statusMessage || message.toLowerCase().includes(statusMessage.toLowerCase())) {
    return message;
  }
  return `${message} Antigravity updater status: ${statusMessage}.`;
}

export function formatAntigravityLockMessage(
  updaterStatus: AntigravityUpdaterStatus,
): string | null {
  const { lock } = updaterStatus;
  if (lock.state === "none") return null;

  const pidDetail = lock.pid !== null ? ` (PID ${lock.pid})` : "";
  const ageDetail = formatAgeMinutes(lock.ageMs);
  if (lock.state === "active") {
    return appendLastFailureStatus(
      `Antigravity update is already running in the background${pidDetail} (lock: ${lock.path}). Takt did not start another update. Wait for it to finish, then refresh provider settings to load the new version and models.`,
      updaterStatus,
    );
  }

  const staleAge = ageDetail ? ` (${ageDetail} old)` : "";
  return appendLastFailureStatus(
    `Found a stale Antigravity update lock${pidDetail}${staleAge} at ${lock.path}. Takt did not start another update to avoid hanging. Remove the stale lock file and retry, or install the latest Antigravity release from the website.`,
    updaterStatus,
  );
}

export function formatProviderUpdateFailureMessage(input: {
  readonly provider: ProviderDriverKind;
  readonly stdout: string;
  readonly stderr: string;
  readonly fallbackMessage: string;
  readonly updaterStatus?: AntigravityUpdaterStatus | null;
}): string {
  const combined = `${input.stderr}\n${input.stdout}`;

  if (input.provider === OPENCODE_DRIVER && OPENCODE_METHOD_DETECTION_RE.test(combined)) {
    return "OpenCode could not detect how this binary was installed (pass --method to upgrade manually, e.g. `opencode upgrade --method curl`). Update it with the tool that installed it, or switch Binary path in Settings to the OpenCode Desktop CLI (opencode-cli.exe) if installed.";
  }

  if (input.provider === ANTIGRAVITY_DRIVER) {
    if (ANTIGRAVITY_DOWNLOAD_TIMEOUT_RE.test(combined)) {
      return appendLastFailureStatus(
        "Antigravity update download timed out or was interrupted before completing. Check your network, VPN, or proxy connection and retry later, or install the latest release from the Antigravity website.",
        input.updaterStatus,
      );
    }

    if (ANTIGRAVITY_ALREADY_IN_PROGRESS_RE.test(combined)) {
      const lock = input.updaterStatus?.lock;
      if (lock && lock.state === "stale") {
        return formatAntigravityLockMessage(input.updaterStatus!)!;
      }
      const pidDetail = lock?.pid !== null && lock?.pid !== undefined ? ` (PID ${lock.pid})` : "";
      const lockDetail = lock && lock.state === "active" ? ` (lock: ${lock.path})` : "";
      return appendLastFailureStatus(
        `Antigravity reported an update is already in progress${pidDetail}${lockDetail}. Wait for the background updater to finish instead of retrying, then refresh provider settings to load the new version and models.`,
        input.updaterStatus,
      );
    }

    return appendLastFailureStatus(input.fallbackMessage, input.updaterStatus);
  }

  return input.fallbackMessage;
}

/**
 * Tracks observed Antigravity binary versions in `AntigravityDriver` so background upgrades refresh
 * the authenticated model catalog and `afterUpdate` refreshes models after an explicit update.
 */
export function makeAntigravityVersionRefresh(driverScope: Scope.Scope) {
  let lastObservedVersion: string | undefined;
  let refreshOnVersionChange: Effect.Effect<void> | undefined;

  return {
    observe: (version: string | undefined): Effect.Effect<void> => {
      if (version === undefined) return Effect.void;
      const previousVersion = lastObservedVersion;
      lastObservedVersion = version;
      if (previousVersion === undefined || previousVersion === version || !refreshOnVersionChange) {
        return Effect.void;
      }
      return Effect.forkIn(refreshOnVersionChange, driverScope).pipe(Effect.asVoid);
    },
    bind: <E>(
      getSnapshot: Effect.Effect<{ readonly auth: { readonly status: string } }>,
      refreshModels: () => Effect.Effect<void, E>,
    ): { readonly afterUpdate: Effect.Effect<void> } => {
      refreshOnVersionChange = getSnapshot.pipe(
        Effect.flatMap((snapshot) =>
          snapshot.auth.status === "authenticated" ? refreshModels() : Effect.void,
        ),
        Effect.ignore({ log: true }),
      );
      return { afterUpdate: refreshModels().pipe(Effect.ignore({ log: true })) };
    },
  };
}

/**
 * Encapsulates Takt-specific provider maintenance hooks (Antigravity updater lock preflight,
 * background-update model refresh on `alreadyCurrent`, and enhanced update failure diagnostics)
 * so upstream `providerMaintenanceRunner.ts` keeps minimal call sites.
 */
export const makeAntigravityMaintenanceHooks = Effect.fn(
  "antigravityMaintenance.makeAntigravityMaintenanceHooks",
)(function* () {
  const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
  const fileSystem = yield* FileSystem.FileSystem;
  const hostPlatform = yield* HostProcess.Platform;
  const hostEnvironment = yield* HostProcess.Environment;
  const hostHome = yield* HostProcess.HomeDirectory;

  const inspectLock = (
    provider: ProviderDriverKind,
    command: ProviderMaintenanceCommandAction | null,
  ) =>
    provider === ANTIGRAVITY_DRIVER && command !== null
      ? inspectAntigravityUpdaterForEnv({
          platform: hostPlatform,
          env: { ...hostEnvironment, ...command.env },
          home: hostHome,
          fileSystem,
        })
      : Effect.succeed(null);

  return {
    onAlreadyCurrent: (
      provider: ProviderDriverKind,
      instanceId: ProviderInstanceId,
      prior: ServerProvider | undefined,
      precheck: { readonly verifiedProviders: ReadonlyArray<ServerProvider> },
    ): Effect.Effect<void> => {
      const versionChanged = precheck.verifiedProviders.some(
        (verified) =>
          prior !== undefined && verified.version !== null && verified.version !== prior.version,
      );
      return versionChanged
        ? providerRegistry.refreshAfterUpdate(provider, instanceId).pipe(Effect.asVoid)
        : Effect.void;
    },
    preflight: Effect.fn("antigravityMaintenance.preflight")(function* (
      provider: ProviderDriverKind,
      command: ProviderMaintenanceCommandAction | null,
      startedAt: string,
    ): Effect.fn.Return<ServerProviderUpdateState | null> {
      const status = yield* inspectLock(provider, command);
      const message = status ? formatAntigravityLockMessage(status) : null;
      if (message === null) return null;
      return {
        status: "unchanged",
        startedAt,
        finishedAt: DateTime.formatIso(yield* DateTime.now),
        message,
        output: null,
      };
    }),
    formatFailure: Effect.fn("antigravityMaintenance.formatFailure")(function* (
      provider: ProviderDriverKind,
      command: ProviderMaintenanceCommandAction | null,
      result: { readonly stdout: string; readonly stderr: string },
      fallbackMessage: string,
    ): Effect.fn.Return<string> {
      const updaterStatus = yield* inspectLock(provider, command);
      return formatProviderUpdateFailureMessage({
        provider,
        stdout: result.stdout,
        stderr: result.stderr,
        fallbackMessage,
        updaterStatus,
      });
    }),
  };
});
