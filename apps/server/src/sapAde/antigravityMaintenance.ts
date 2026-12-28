import { ProviderDriverKind, type ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider, ServerProviderUpdateState } from "@t3tools/contracts/server";
import type { ProviderMaintenanceCommandAction } from "@t3tools/provider-core/server/maintenanceResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
// oxlint-disable effecttsgo/node-builtin-import -- Needs win32/posix path rules when platform differs from host.
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { resolveAntigravityUserHome } from "../provider/Drivers/AntigravitySkills.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";

export const DEFAULT_STALE_LOCK_MAX_AGE_MS = 20 * 60 * 1000;
const MAX_SMALL_FILE_BYTES = 16_384;
const OPENCODE = ProviderDriverKind.make("opencode");
const ANTIGRAVITY = ProviderDriverKind.make("antigravity");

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

const decodeStatus = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      success: Schema.optional(Schema.NullOr(Schema.Boolean)),
      message: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
);
const decodePid = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ pid: Schema.optional(Schema.NullOr(Schema.Number)) })),
);

export const resolveAntigravityUpdaterDir = (i: {
  readonly platform: NodeJS.Platform;
  readonly env: NodeJS.ProcessEnv;
  readonly home: string;
}) =>
  (i.platform === "win32" ? NodePath.win32 : NodePath.posix).join(
    resolveAntigravityUserHome(i.platform, i.env, i.home),
    ".gemini",
    "antigravity-cli",
    "updater",
  );

const isPosInt = (v: number) => Number.isInteger(v) && v > 0;

export function parseAntigravityLockPid(contents: string): number | null {
  const t = contents.trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) return isPosInt(Number(t)) ? Number(t) : null;
  const json = decodePid(t);
  if (Option.isSome(json) && typeof json.value.pid === "number")
    return isPosInt(json.value.pid) ? json.value.pid : null;
  const m = /\bpid\s*[:=]\s*(\d+)\b/i.exec(t);
  return m && isPosInt(Number(m[1])) ? Number(m[1]) : null;
}

function defaultAlive(pid: number): boolean {
  if (!isPosInt(pid)) return false;
  try {
    NodeProcess.kill(pid, 0);
    return true;
  } catch (e) {
    return typeof e === "object" && e !== null && "code" in e && e.code === "EPERM";
  }
}

function isLockReadBusyError(error: PlatformError.PlatformError): boolean {
  if (error.reason._tag === "Busy" || error.reason._tag === "PermissionDenied") return true;
  const cause = error.reason.cause;
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    (cause.code === "EBUSY" || cause.code === "EACCES")
  );
}

const readSmall = Effect.fn("antigravityMaintenance.readSmall")(function* (
  fs: FileSystem.FileSystem,
  p: string,
) {
  const info = yield* fs.stat(p).pipe(Effect.option);
  if (Option.isNone(info) || info.value.type !== "File") return null;
  const mtime = Option.getOrUndefined(info.value.mtime);
  const size = Number(info.value.size);
  let locked = false;
  const content =
    size <= MAX_SMALL_FILE_BYTES
      ? yield* fs.readFileString(p).pipe(
          Effect.catch((error) => {
            if (isLockReadBusyError(error)) locked = true;
            return Effect.succeed("");
          }),
        )
      : "";
  return { content, size, locked, mtime, mtimeMs: mtime ? mtime.getTime() : null };
});

export const inspectAntigravityUpdaterStatus = Effect.fn(
  "antigravityMaintenance.inspectAntigravityUpdaterStatus",
)(function* (i: {
  readonly updaterDir: string;
  readonly platform?: NodeJS.Platform;
  readonly staleLockMaxAgeMs?: number;
  readonly nowMs?: number;
  readonly isProcessAlive?: (pid: number) => boolean;
}): Effect.fn.Return<AntigravityUpdaterStatus, never, FileSystem.FileSystem> {
  const fs = yield* FileSystem.FileSystem;
  const p = i.platform === "win32" ? NodePath.win32 : NodePath.posix;
  // oxlint-disable-next-line effecttsgo/global-date-in-effect -- Filesystem mtime is wall-clock time.
  const nowMs = i.nowMs ?? Date.now();
  const lockPath = p.join(i.updaterDir, "update.lock");
  const [lockFile, statusFile] = yield* Effect.all(
    [readSmall(fs, lockPath), readSmall(fs, p.join(i.updaterDir, "update_status.json"))],
    { concurrency: "unbounded" },
  );
  let lock: AntigravityUpdaterLockStatus = {
    state: "none",
    path: lockPath,
    pid: null,
    ageMs: null,
  };
  if (lockFile) {
    const pid = parseAntigravityLockPid(lockFile.content);
    const ageMs = lockFile.mtimeMs !== null ? Math.max(0, nowMs - lockFile.mtimeMs) : null;
    const alive = i.isProcessAlive ?? defaultAlive;
    // Windows agy leaves a persistent 0-byte LockFileEx sentinel behind after updates finish;
    // only treat it as active when reading hits an OS lock error (EBUSY/EACCES).
    if (lockFile.locked) {
      lock = { state: "active", path: lockPath, pid: null, ageMs };
    } else if (pid !== null) {
      lock = { state: alive(pid) ? "active" : "stale", path: lockPath, pid, ageMs };
    } else if (
      lockFile.size > 0 &&
      (lockFile.size > MAX_SMALL_FILE_BYTES || lockFile.content.trim() !== "")
    ) {
      const state =
        ageMs !== null && ageMs >= (i.staleLockMaxAgeMs ?? DEFAULT_STALE_LOCK_MAX_AGE_MS)
          ? "stale"
          : "active";
      lock = { state, path: lockPath, pid: null, ageMs };
    }
  }
  const decoded = statusFile?.content.trim() ? decodeStatus(statusFile.content) : Option.none();
  const lastStatus = Option.isSome(decoded)
    ? {
        success: typeof decoded.value.success === "boolean" ? decoded.value.success : null,
        message: decoded.value.message?.trim() || null,
        updatedAt: statusFile?.mtime?.toISOString() ?? null,
      }
    : null;
  return { updaterDir: i.updaterDir, lock, lastStatus };
});

const appendLastFail = (msg: string, st?: AntigravityUpdaterStatus | null) => {
  const sm = st?.lastStatus?.success === false ? st.lastStatus.message : null;
  return !sm || msg.toLowerCase().includes(sm.toLowerCase())
    ? msg
    : `${msg} Antigravity updater status: ${sm}.`;
};

export function formatAntigravityLockMessage(st: AntigravityUpdaterStatus): string | null {
  const { lock } = st;
  if (lock.state === "none") return null;
  const pid = lock.pid !== null ? ` (PID ${lock.pid})` : "";
  if (lock.state === "active") {
    return appendLastFail(
      `Antigravity update is already running in the background${pid} (lock: ${lock.path}). Takt did not start another update. Wait for it to finish, then refresh provider settings to load the new version and models.`,
      st,
    );
  }
  const age =
    lock.ageMs !== null && Number.isFinite(lock.ageMs)
      ? ` (${Math.max(1, Math.round(lock.ageMs / 60_000))} min old)`
      : "";
  return appendLastFail(
    `Found a stale Antigravity update lock${pid}${age} at ${lock.path}. Takt did not start another update to avoid hanging. Remove the stale lock file and retry, or install the latest Antigravity release from the website.`,
    st,
  );
}

export function formatProviderUpdateFailureMessage(i: {
  readonly provider: ProviderDriverKind;
  readonly stdout: string;
  readonly stderr: string;
  readonly fallbackMessage: string;
  readonly updaterStatus?: AntigravityUpdaterStatus | null;
}): string {
  const combined = `${i.stderr}\n${i.stdout}`;
  if (i.provider === OPENCODE && /could not detect the installation method/i.test(combined)) {
    return "OpenCode could not detect how this binary was installed (pass --method to upgrade manually, e.g. `opencode upgrade --method curl`). Update it with the tool that installed it, or switch Binary path in Settings to the OpenCode Desktop CLI (opencode-cli.exe) if installed.";
  }
  if (i.provider !== ANTIGRAVITY) return i.fallbackMessage;
  if (/download interrupted|context deadline exceeded|client\.timeout/i.test(combined)) {
    return appendLastFail(
      "Antigravity update download timed out or was interrupted before completing. Check your network, VPN, or proxy connection and retry later, or install the latest release from the Antigravity website.",
      i.updaterStatus,
    );
  }
  if (/update already in progress/i.test(combined)) {
    const lock = i.updaterStatus?.lock;
    if (lock?.state === "stale") return formatAntigravityLockMessage(i.updaterStatus!)!;
    const pid = lock?.pid != null ? ` (PID ${lock.pid})` : "";
    const lp = lock?.state === "active" ? ` (lock: ${lock.path})` : "";
    return appendLastFail(
      `Antigravity reported an update is already in progress${pid}${lp}. Wait for the background updater to finish instead of retrying, then refresh provider settings to load the new version and models.`,
      i.updaterStatus,
    );
  }
  return appendLastFail(i.fallbackMessage, i.updaterStatus);
}

export function makeAntigravityVersionRefresh(driverScope: Scope.Scope) {
  let lastVersion: string | undefined;
  let onChange: Effect.Effect<void> | undefined;
  return {
    observe: (version: string | undefined): Effect.Effect<void> => {
      if (version === undefined) return Effect.void;
      const prev = lastVersion;
      lastVersion = version;
      return prev && prev !== version && onChange
        ? Effect.forkIn(onChange, driverScope).pipe(Effect.asVoid)
        : Effect.void;
    },
    bind: <E>(
      getSnapshot: Effect.Effect<{ readonly auth: { readonly status: string } }>,
      refreshModels: () => Effect.Effect<void, E>,
    ) => {
      onChange = getSnapshot.pipe(
        Effect.flatMap((s) => (s.auth.status === "authenticated" ? refreshModels() : Effect.void)),
        Effect.ignore({ log: true }),
      );
      return { afterUpdate: refreshModels().pipe(Effect.ignore({ log: true })) };
    },
  };
}

export const makeAntigravityMaintenanceHooks = Effect.fn(
  "antigravityMaintenance.makeAntigravityMaintenanceHooks",
)(function* () {
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const fs = yield* FileSystem.FileSystem;
  const platform = yield* HostProcess.Platform;
  const env = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const inspectLock = (p: ProviderDriverKind, cmd: ProviderMaintenanceCommandAction | null) =>
    p === ANTIGRAVITY && cmd
      ? inspectAntigravityUpdaterStatus({
          updaterDir: resolveAntigravityUpdaterDir({ platform, env: { ...env, ...cmd.env }, home }),
          platform,
        }).pipe(Effect.provideService(FileSystem.FileSystem, fs))
      : Effect.succeed(null);

  return {
    onAlreadyCurrent: (
      p: ProviderDriverKind,
      id: ProviderInstanceId,
      prior: ServerProvider | undefined,
      pre: { readonly verifiedProviders: ReadonlyArray<ServerProvider> },
    ) =>
      pre.verifiedProviders.some((v) => prior && v.version !== null && v.version !== prior.version)
        ? registry.refreshAfterUpdate(p, id).pipe(Effect.asVoid)
        : Effect.void,
    preflight: Effect.fn("antigravityMaintenance.preflight")(function* (
      p: ProviderDriverKind,
      cmd: ProviderMaintenanceCommandAction | null,
      startedAt: string,
    ): Effect.fn.Return<ServerProviderUpdateState | null> {
      const st = yield* inspectLock(p, cmd);
      const message = st ? formatAntigravityLockMessage(st) : null;
      return message
        ? {
            status: "failed",
            startedAt,
            finishedAt: DateTime.formatIso(yield* DateTime.now),
            message,
            output: null,
          }
        : null;
    }),
    formatFailure: Effect.fn("antigravityMaintenance.formatFailure")(function* (
      p: ProviderDriverKind,
      cmd: ProviderMaintenanceCommandAction | null,
      res: { readonly stdout: string; readonly stderr: string },
      fallbackMessage: string,
    ) {
      return formatProviderUpdateFailureMessage({
        provider: p,
        stdout: res.stdout,
        stderr: res.stderr,
        fallbackMessage,
        updaterStatus: yield* inspectLock(p, cmd),
      });
    }),
  };
});
