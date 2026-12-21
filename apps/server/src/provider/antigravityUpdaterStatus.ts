import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
// oxlint-disable effecttsgo/node-builtin-import -- Needs win32/posix path rules when platform differs from host.
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";

import { resolveAntigravityUserHome } from "./Drivers/AntigravitySkills.ts";

export const DEFAULT_STALE_LOCK_MAX_AGE_MS = 20 * 60 * 1000;
const MAX_UPDATER_FILE_BYTES = 16 * 1024;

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

export function defaultIsProcessAlive(pid: number): boolean {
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

const readSmallFile = Effect.fn("antigravityUpdaterStatus.readSmallFile")(function* (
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
  "antigravityUpdaterStatus.inspectAntigravityUpdaterStatus",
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

export const inspectAntigravityUpdaterForEnv = Effect.fn(
  "antigravityUpdaterStatus.inspectAntigravityUpdaterForEnv",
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
