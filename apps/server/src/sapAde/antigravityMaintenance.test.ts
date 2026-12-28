import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Scope from "effect/Scope";
import { describe, expect } from "vite-plus/test";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  DEFAULT_STALE_LOCK_MAX_AGE_MS,
  formatAntigravityLockMessage,
  formatProviderUpdateFailureMessage,
  inspectAntigravityUpdaterStatus,
  makeAntigravityMaintenanceHooks,
  makeAntigravityVersionRefresh,
  parseAntigravityLockPid,
  resolveAntigravityUpdaterDir,
} from "./antigravityMaintenance.ts";

const AG = ProviderDriverKind.make("antigravity");
const OC = ProviderDriverKind.make("opencode");
const DUMMY_CMD = {
  command: "agy update",
  executable: "agy",
  args: ["update"],
  lockKey: "antigravity:test",
} as const;

function makeWinLockFs(input: {
  readonly lockPath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly readLock: () => Effect.Effect<string, PlatformError.PlatformError>;
}) {
  const reads: Array<string> = [];
  const fileSystem = FileSystem.makeNoop({
    stat: (target) =>
      target === input.lockPath
        ? Effect.succeed({
            type: "File",
            mtime: Option.some(DateTime.toDateUtc(DateTime.makeUnsafe(input.mtimeMs))),
            atime: Option.none(),
            birthtime: Option.none(),
            dev: 0n,
            ino: Option.none(),
            mode: 0o600,
            nlink: Option.none(),
            uid: Option.none(),
            gid: Option.none(),
            rdev: Option.none(),
            size: BigInt(input.size) as FileSystem.File.Info["size"],
            blksize: Option.none(),
            blocks: Option.none(),
          })
        : Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "stat",
              pathOrDescriptor: target,
            }),
          ),
    readFileString: (target) => {
      reads.push(target);
      return target === input.lockPath
        ? input.readLock()
        : Effect.fail(
            PlatformError.systemError({
              _tag: "NotFound",
              module: "FileSystem",
              method: "readFileString",
              pathOrDescriptor: target,
            }),
          );
    },
  });
  return { fileSystem, reads };
}

function makeHooksLayer(input: {
  readonly fileSystem: FileSystem.FileSystem;
  readonly platform: NodeJS.Platform;
  readonly home: string;
}) {
  return Layer.mergeAll(
    Layer.succeed(ProviderRegistry.ProviderRegistry, {} as never),
    Layer.succeed(FileSystem.FileSystem, input.fileSystem),
    Layer.succeed(HostProcess.Platform, input.platform),
    Layer.succeed(HostProcess.Environment, {}),
    Layer.succeed(HostProcess.HomeDirectory, input.home),
  );
}

describe("antigravityMaintenance", () => {
  it("parses lock PIDs, resolves updater dir, and formats failure/lock diagnostics", () => {
    expect(parseAntigravityLockPid("1234")).toBe(1234);
    expect(parseAntigravityLockPid('{"pid": 5678}')).toBe(5678);
    expect(parseAntigravityLockPid("pid=99")).toBe(99);
    expect(parseAntigravityLockPid("not-a-pid")).toBeNull();

    expect(resolveAntigravityUpdaterDir({ platform: "linux", env: {}, home: "/home/u" })).toBe(
      "/home/u/.gemini/antigravity-cli/updater",
    );

    expect(
      formatProviderUpdateFailureMessage({
        provider: OC,
        stdout: "",
        stderr: "could not detect the installation method",
        fallbackMessage: "fail",
      }),
    ).toContain("--method");
    expect(
      formatProviderUpdateFailureMessage({
        provider: AG,
        stdout: "",
        stderr: "download interrupted",
        fallbackMessage: "fail",
      }),
    ).toContain("timed out or was interrupted");

    const stale = {
      updaterDir: "/u",
      lock: { state: "stale" as const, path: "/u/update.lock", pid: 42, ageMs: 1_800_000 },
      lastStatus: { success: false, message: "timeout", updatedAt: null },
    };
    expect(formatAntigravityLockMessage(stale)).toContain("stale Antigravity update lock (PID 42)");
    expect(formatAntigravityLockMessage(stale)).toContain("timeout");
    expect(
      formatProviderUpdateFailureMessage({
        provider: AG,
        stdout: "",
        stderr: "update already in progress",
        fallbackMessage: "fail",
        updaterStatus: stale,
      }),
    ).toContain("stale");
  });

  it.effect("inspects active vs stale update.lock and update_status.json on disk", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const p = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped();
        yield* fs.writeFileString(p.join(dir, "update.lock"), '{"pid":4242}');
        yield* fs.writeFileString(
          p.join(dir, "update_status.json"),
          '{"success":false,"message":"net err"}',
        );

        const active = yield* inspectAntigravityUpdaterStatus({
          updaterDir: dir,
          isProcessAlive: () => true,
        });
        expect(active.lock).toMatchObject({ state: "active", pid: 4242 });
        expect(active.lastStatus).toMatchObject({ success: false, message: "net err" });

        const stale = yield* inspectAntigravityUpdaterStatus({
          updaterDir: dir,
          isProcessAlive: () => false,
        });
        expect(stale.lock.state).toBe("stale");
      }),
    ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("refreshes models when observed Antigravity version changes while authenticated", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      let refreshes = 0;
      const tracker = makeAntigravityVersionRefresh(scope);
      const { afterUpdate } = tracker.bind(
        Effect.succeed({ auth: { status: "authenticated" } }),
        () =>
          Effect.sync(() => {
            refreshes += 1;
          }),
      );
      yield* tracker.observe("1.0.0");
      yield* tracker.observe("1.0.0");
      yield* tracker.observe("1.1.0");
      yield* Effect.yieldNow;
      yield* Scope.close(scope, { _tag: "Success", value: undefined } as never);
      expect(refreshes).toBe(1);
      yield* afterUpdate;
      expect(refreshes).toBe(2);
    }),
  );

  it.effect(
    "treats unlocked 0-byte update.lock as none on POSIX and Windows regardless of age",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const p = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const lockPath = p.join(dir, "update.lock");
          yield* fs.writeFileString(lockPath, "");
          const stat = yield* fs.stat(lockPath);
          const mtimeMs = Option.getOrUndefined(stat.mtime)?.getTime() ?? 1_000_000;

          const freshPosix = yield* inspectAntigravityUpdaterStatus({
            updaterDir: dir,
            platform: "linux",
            nowMs: mtimeMs + 5_000,
          });
          expect(freshPosix.lock).toMatchObject({ state: "none", pid: null });

          const oldPosix = yield* inspectAntigravityUpdaterStatus({
            updaterDir: dir,
            platform: "linux",
            nowMs: mtimeMs + DEFAULT_STALE_LOCK_MAX_AGE_MS + 60_000,
          });
          expect(oldPosix.lock).toMatchObject({ state: "none", pid: null });

          const winHome = "C:\\Users\\dev";
          const winDir = resolveAntigravityUpdaterDir({
            platform: "win32",
            env: {},
            home: winHome,
          });
          const winLockPath = `${winDir}\\update.lock`;
          const { fileSystem: winFs, reads } = makeWinLockFs({
            lockPath: winLockPath,
            size: 0,
            mtimeMs: 1_000_000,
            readLock: () => Effect.succeed(""),
          });

          const freshWin = yield* inspectAntigravityUpdaterStatus({
            updaterDir: winDir,
            platform: "win32",
            nowMs: 1_005_000,
          }).pipe(Effect.provideService(FileSystem.FileSystem, winFs));
          expect(freshWin.lock).toMatchObject({ state: "none", pid: null });

          const oldWin = yield* inspectAntigravityUpdaterStatus({
            updaterDir: winDir,
            platform: "win32",
            nowMs: 1_000_000 + DEFAULT_STALE_LOCK_MAX_AGE_MS + 60_000,
          }).pipe(Effect.provideService(FileSystem.FileSystem, winFs));
          expect(oldWin.lock).toMatchObject({ state: "none", pid: null });

          const preflightResult = yield* makeAntigravityMaintenanceHooks().pipe(
            Effect.flatMap((hooks) => hooks.preflight(AG, DUMMY_CMD, "2026-12-26T10:00:00.000Z")),
            Effect.provide(makeHooksLayer({ fileSystem: winFs, platform: "win32", home: winHome })),
          );
          expect(preflightResult).toBeNull();
          expect(reads).toContain(winLockPath);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "treats EBUSY and EACCES read errors on update.lock as active and blocks preflight",
    () =>
      Effect.gen(function* () {
        const winHome = "C:\\Users\\dev";
        const winDir = resolveAntigravityUpdaterDir({
          platform: "win32",
          env: {},
          home: winHome,
        });
        const winLockPath = `${winDir}\\update.lock`;

        for (const errCase of [
          { tag: "Busy" as const, code: "EBUSY" },
          { tag: "PermissionDenied" as const, code: "EACCES" },
        ]) {
          const { fileSystem } = makeWinLockFs({
            lockPath: winLockPath,
            size: 0,
            mtimeMs: 1_000_000,
            readLock: () =>
              Effect.fail(
                PlatformError.systemError({
                  _tag: errCase.tag,
                  module: "FileSystem",
                  method: "readFileString",
                  pathOrDescriptor: winLockPath,
                  cause: { code: errCase.code },
                }),
              ),
          });

          const status = yield* inspectAntigravityUpdaterStatus({
            updaterDir: winDir,
            platform: "win32",
            nowMs: 1_000_000 + DEFAULT_STALE_LOCK_MAX_AGE_MS + 60_000,
          }).pipe(Effect.provideService(FileSystem.FileSystem, fileSystem));
          expect(status.lock).toMatchObject({ state: "active", pid: null, path: winLockPath });

          const blocked = yield* makeAntigravityMaintenanceHooks().pipe(
            Effect.flatMap((hooks) => hooks.preflight(AG, DUMMY_CMD, "2026-12-26T10:00:00.000Z")),
            Effect.provide(makeHooksLayer({ fileSystem, platform: "win32", home: winHome })),
          );
          expect(blocked).not.toBeNull();
          expect(blocked?.status).toBe("failed");
          expect(blocked?.message).toContain("already running in the background");
          expect(blocked?.message).toContain(winLockPath);
        }
      }),
  );

  it.effect(
    "preserves non-empty non-PID lock age heuristic and surfaces stale PID lock message in preflight",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const p = yield* Path.Path;
          const dir = yield* fs.makeTempDirectoryScoped();
          const lockPath = p.join(dir, "update.lock");
          yield* fs.writeFileString(lockPath, "updating-without-pid");
          const stat = yield* fs.stat(lockPath);
          const mtimeMs = Option.getOrUndefined(stat.mtime)?.getTime() ?? 1_000_000;

          const freshUnknown = yield* inspectAntigravityUpdaterStatus({
            updaterDir: dir,
            platform: "linux",
            nowMs: mtimeMs + 5_000,
          });
          expect(freshUnknown.lock).toMatchObject({ state: "active", pid: null });

          const staleUnknown = yield* inspectAntigravityUpdaterStatus({
            updaterDir: dir,
            platform: "linux",
            nowMs: mtimeMs + DEFAULT_STALE_LOCK_MAX_AGE_MS + 60_000,
          });
          expect(staleUnknown.lock).toMatchObject({ state: "stale", pid: null });

          const home = yield* fs.makeTempDirectoryScoped();
          const updaterDir = resolveAntigravityUpdaterDir({
            platform: "linux",
            env: {},
            home,
          });
          yield* fs.makeDirectory(updaterDir, { recursive: true });
          yield* fs.writeFileString(p.join(updaterDir, "update.lock"), '{"pid":99999999}');

          const blocked = yield* makeAntigravityMaintenanceHooks().pipe(
            Effect.flatMap((hooks) => hooks.preflight(AG, DUMMY_CMD, "2026-12-26T10:00:00.000Z")),
            Effect.provide(makeHooksLayer({ fileSystem: fs, platform: "linux", home })),
          );
          expect(blocked).not.toBeNull();
          expect(blocked?.status).toBe("failed");
          expect(blocked?.message).toContain("stale Antigravity update lock (PID 99999999)");
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
