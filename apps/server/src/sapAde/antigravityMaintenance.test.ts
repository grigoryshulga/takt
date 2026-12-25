// oxlint-disable effecttsgo/node-builtin-import -- Test fixture manages temporary updater lock files and mtimes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@t3tools/contracts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import { ProviderDriverError } from "../provider/Errors.ts";
import * as ModelManifest from "../provider/ModelManifest.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderMaintenanceRunner from "../provider/providerMaintenanceRunner.ts";
import {
  DEFAULT_STALE_LOCK_MAX_AGE_MS,
  formatAntigravityLockMessage,
  formatProviderUpdateFailureMessage,
  inspectAntigravityUpdaterStatus,
  makeAntigravityVersionRefresh,
  parseAntigravityLockPid,
  resolveAntigravityUpdaterDir,
} from "./antigravityMaintenance.ts";

const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const ANTIGRAVITY_INSTANCE_ID = ProviderInstanceId.make("antigravity");
const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const OPENCODE_INSTANCE_ID = ProviderInstanceId.make("opencode");

const FIXED_NOW_MS = Date.UTC(2026, 11, 21, 10, 0, 0);
const FIXED_OLD_MS = FIXED_NOW_MS - DEFAULT_STALE_LOCK_MAX_AGE_MS - 60_000;
const FIXED_FRESH_MS = FIXED_NOW_MS - 60_000;
const STALE_LOCK_EPOCH_MS = Date.UTC(2020, 0, 1, 0, 0, 0);
const encoder = new TextEncoder();

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeMaintenanceRunnerHarness(input: {
  readonly driver: ProviderDriverKind;
  readonly instanceId: ProviderInstanceId;
  readonly currentVersion: string;
  readonly refreshedVersion?: string;
  readonly capabilities: ProviderMaintenanceCapabilities;
  readonly homeDir: string;
  readonly spawn: (command: unknown) => {
    readonly stdout: string;
    readonly stderr: string;
    readonly exitCode: number;
  };
}) {
  return Effect.gen(function* () {
    let spawnCount = 0;
    let refreshAfterUpdateCount = 0;
    const providerRef = yield* Ref.make<ServerProvider>({
      instanceId: input.instanceId,
      driver: input.driver,
      enabled: true,
      installed: true,
      version: input.currentVersion,
      status: "ready",
      auth: { status: "authenticated" },
      checkedAt: "2026-12-21T03:00:00.000Z",
      models: [],
      slashCommands: [],
      skills: [],
    });

    const registry = ProviderRegistry.ProviderRegistry.of({
      getProviders: Ref.get(providerRef).pipe(Effect.map((p) => [p])),
      refresh: Ref.get(providerRef).pipe(Effect.map((p) => [p])),
      refreshInstance: () =>
        Ref.updateAndGet(providerRef, (current) => ({
          ...current,
          version: input.refreshedVersion ?? current.version,
          checkedAt: "2026-12-21T03:05:00.000Z",
        })).pipe(Effect.map((p) => [p])),
      prepareUpdate: () => Effect.void,
      refreshAfterUpdate: () =>
        Effect.sync(() => {
          refreshAfterUpdateCount += 1;
        }).pipe(Effect.andThen(Ref.get(providerRef).pipe(Effect.map((p) => [p])))),
      setProviderMaintenanceActionState: ({
        state,
      }: Parameters<
        ProviderRegistry.ProviderRegistry["Service"]["setProviderMaintenanceActionState"]
      >[0]) =>
        Ref.updateAndGet(providerRef, (current): ServerProvider => {
          const nextUpdateState: ServerProviderUpdateState | undefined = state ?? undefined;
          return {
            ...current,
            ...(nextUpdateState ? { updateState: nextUpdateState } : {}),
          };
        }).pipe(Effect.map((p) => [p])),
      getProviderMaintenanceCapabilitiesForInstance: () => Effect.succeed(input.capabilities),
      streamChanges: Stream.empty,
      getProviderSnapshot: () => Ref.get(providerRef),
      getProviderSnapshotForCwd: () => Ref.get(providerRef),
      invalidate: () => Effect.void,
    } as unknown as ProviderRegistry.ProviderRegistry["Service"]);

    const spawner = ChildProcessSpawner.make((command) => {
      spawnCount += 1;
      const result = input.spawn(command);
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(4242),
          exitCode: Effect.succeed(ChildProcessSpawner.ExitCode(result.exitCode)),
          exitStatus: Effect.succeed({
            _tag: "Exited",
            code: ChildProcessSpawner.ExitCode(result.exitCode),
          }),
          unref: Effect.succeed(Effect.void),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          stdin: Sink.drain,
          stdout: Stream.make(encoder.encode(result.stdout)),
          stderr: Stream.make(encoder.encode(result.stderr)),
          all: Stream.make(encoder.encode(`${result.stderr}${result.stdout}`)),
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    });

    const manifestLayer = Layer.succeed(ModelManifest.ModelManifest, {
      current: Effect.succeed({
        version: 1,
        updatedAt: "2026-12-21T00:00:00.000Z",
        providers: {},
      }),
      forceRefresh: Effect.void,
      changes: Stream.empty,
    } as unknown as ModelManifest.ModelManifest["Service"]);

    const httpLayer = Layer.succeed(
      HttpClient.HttpClient,
      HttpClient.make((request) =>
        Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ version: "2.6.6" }))),
      ),
    );

    const layer = Layer.mergeAll(
      Layer.succeed(ProviderRegistry.ProviderRegistry, registry),
      Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Layer.succeed(HostProcess.Platform, "linux"),
      Layer.succeed(HostProcess.HomeDirectory, input.homeDir),
      Layer.succeed(HostProcess.Environment, { HOME: input.homeDir }),
      ProviderInstallationGate.layer,
      ProviderLatestVersions.layer,
      manifestLayer,
      httpLayer,
    ).pipe(Layer.provideMerge(NodeServices.layer));

    const runner = yield* ProviderMaintenanceRunner.make().pipe(Effect.provide(layer));
    return {
      runner,
      getSpawnCount: () => spawnCount,
      getRefreshAfterUpdateCount: () => refreshAfterUpdateCount,
    };
  });
}

describe("Antigravity updater status", () => {
  it("resolves updater directory under USERPROFILE on Windows", () => {
    assert.strictEqual(
      resolveAntigravityUpdaterDir({
        platform: "win32",
        env: { USERPROFILE: "C:\\Users\\dev" },
        home: "/fallback",
      }),
      "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
    );
  });

  it("parses plain, JSON, and labeled PID formats from update.lock", () => {
    assert.strictEqual(parseAntigravityLockPid("14032\n"), 14032);
    assert.strictEqual(parseAntigravityLockPid('{"pid": 14032}'), 14032);
    assert.strictEqual(parseAntigravityLockPid("PID=14032"), 14032);
    assert.isNull(parseAntigravityLockPid(""));
    assert.isNull(parseAntigravityLockPid("not-a-pid"));
    assert.isNull(parseAntigravityLockPid("-5"));
  });

  it.effect("reports no lock when updater directory does not exist", () =>
    Effect.gen(function* () {
      const missingDir = NodePath.join(makeTempDir("t3-agy-updater-"), "missing");
      const status = yield* inspectAntigravityUpdaterStatus({
        updaterDir: missingDir,
        nowMs: FIXED_NOW_MS,
      });
      assert.strictEqual(status.lock.state, "none");
      assert.isNull(status.lastStatus);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("classifies live PID lock as active and dead PID lock as stale", () =>
    Effect.gen(function* () {
      const updaterDir = makeTempDir("t3-agy-updater-");
      const lockPath = NodePath.join(updaterDir, "update.lock");
      NodeFS.writeFileSync(lockPath, "14032\n");
      NodeFS.writeFileSync(
        NodePath.join(updaterDir, "update_status.json"),
        JSON.stringify({
          success: false,
          message: "Update failed, please install from website",
        }),
      );

      const active = yield* inspectAntigravityUpdaterStatus({
        updaterDir,
        nowMs: FIXED_NOW_MS,
        isProcessAlive: (pid) => pid === 14032,
      });
      assert.strictEqual(active.lock.state, "active");
      assert.strictEqual(active.lock.pid, 14032);
      assert.strictEqual(active.lastStatus?.success, false);
      assert.strictEqual(active.lastStatus?.message, "Update failed, please install from website");

      const stale = yield* inspectAntigravityUpdaterStatus({
        updaterDir,
        nowMs: FIXED_NOW_MS,
        isProcessAlive: () => false,
      });
      assert.strictEqual(stale.lock.state, "stale");
      assert.strictEqual(stale.lock.pid, 14032);
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("classifies empty lock by mtime age and ignores malformed update_status.json", () =>
    Effect.gen(function* () {
      const updaterDir = makeTempDir("t3-agy-updater-");
      const lockPath = NodePath.join(updaterDir, "update.lock");
      NodeFS.writeFileSync(lockPath, "");
      const freshTime = DateTime.toDate(DateTime.makeUnsafe(FIXED_FRESH_MS));
      NodeFS.utimesSync(lockPath, freshTime, freshTime);
      NodeFS.writeFileSync(NodePath.join(updaterDir, "update_status.json"), "{broken json");

      const fresh = yield* inspectAntigravityUpdaterStatus({
        updaterDir,
        nowMs: FIXED_NOW_MS,
        staleLockMaxAgeMs: DEFAULT_STALE_LOCK_MAX_AGE_MS,
      });
      assert.strictEqual(fresh.lock.state, "active");
      assert.isNull(fresh.lock.pid);
      assert.isNull(fresh.lastStatus);

      const oldTime = DateTime.toDate(DateTime.makeUnsafe(FIXED_OLD_MS));
      NodeFS.utimesSync(lockPath, oldTime, oldTime);

      const stale = yield* inspectAntigravityUpdaterStatus({
        updaterDir,
        nowMs: FIXED_NOW_MS,
        staleLockMaxAgeMs: DEFAULT_STALE_LOCK_MAX_AGE_MS,
      });
      assert.strictEqual(stale.lock.state, "stale");
      assert.isNotNull(stale.lock.ageMs);
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});

describe("provider update diagnostics", () => {
  it("explains OpenCode installation method detection failures", () => {
    const message = formatProviderUpdateFailureMessage({
      provider: OPENCODE_DRIVER,
      stderr:
        "Could not detect the installation method. Pass --method to choose how to upgrade OpenCode.",
      stdout: "",
      fallbackMessage: "Update command exited with code 1.",
    });
    assert.include(message, "--method");
    assert.include(message, "opencode-cli.exe");
    assert.include(message, "Binary path");
  });

  it("explains Antigravity download timeouts and includes update_status.json detail", () => {
    const message = formatProviderUpdateFailureMessage({
      provider: ANTIGRAVITY_DRIVER,
      stderr:
        "ERROR: logging before google.Init: E1221 08:38:27.635026 1 auto_updater.go:607] Download interrupted: context deadline exceeded (Client.Timeout or context cancellation while reading body)\nError: download interrupted",
      stdout: "Downloading update...",
      fallbackMessage: "Update command exited with code 1: Error: download interrupted",
      updaterStatus: {
        updaterDir: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
        lock: {
          state: "none",
          path: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater\\update.lock",
          pid: null,
          ageMs: null,
        },
        lastStatus: {
          success: false,
          message: "Update failed, please install from website",
          updatedAt: "2026-12-21T03:38:27.000Z",
        },
      },
    });
    assert.include(message, "timed out or was interrupted");
    assert.include(message, "network, VPN, or proxy");
    assert.include(message, "Update failed, please install from website");
  });

  it("explains Antigravity update already in progress with active and stale locks", () => {
    const activeMessage = formatProviderUpdateFailureMessage({
      provider: ANTIGRAVITY_DRIVER,
      stderr: "Error: update already in progress",
      stdout: "Checking for updates... (current version 1.5.32)",
      fallbackMessage: "Update command exited with code 1: Error: update already in progress",
      updaterStatus: {
        updaterDir: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
        lock: {
          state: "active",
          path: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater\\update.lock",
          pid: 14032,
          ageMs: 30_000,
        },
        lastStatus: null,
      },
    });
    assert.include(activeMessage, "already in progress");
    assert.include(activeMessage, "14032");
    assert.include(activeMessage, "refresh provider settings");

    const staleMessage = formatProviderUpdateFailureMessage({
      provider: ANTIGRAVITY_DRIVER,
      stderr: "Error: update already in progress",
      stdout: "",
      fallbackMessage: "Update command exited with code 1",
      updaterStatus: {
        updaterDir: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater",
        lock: {
          state: "stale",
          path: "C:\\Users\\dev\\.gemini\\antigravity-cli\\updater\\update.lock",
          pid: 14032,
          ageMs: 35 * 60_000,
        },
        lastStatus: {
          success: false,
          message: "Update failed, please install from website",
          updatedAt: null,
        },
      },
    });
    assert.include(staleMessage, "stale Antigravity update lock");
    assert.include(staleMessage, "35 min old");
    assert.include(staleMessage, "Update failed, please install from website");
  });

  it("formats pre-flight active and stale lock messages and preserves unrelated failures", () => {
    assert.isNull(
      formatAntigravityLockMessage({
        updaterDir: "/tmp/updater",
        lock: { state: "none", path: "/tmp/updater/update.lock", pid: null, ageMs: null },
        lastStatus: null,
      }),
    );

    const activeLock = formatAntigravityLockMessage({
      updaterDir: "/tmp/updater",
      lock: { state: "active", path: "/tmp/updater/update.lock", pid: 14032, ageMs: 5_000 },
      lastStatus: null,
    });
    assert.isNotNull(activeLock);
    assert.include(activeLock!, "background");
    assert.include(activeLock!, "Takt did not start another update");

    assert.strictEqual(
      formatProviderUpdateFailureMessage({
        provider: OPENCODE_DRIVER,
        stderr: "permission denied",
        stdout: "",
        fallbackMessage: "Update command exited with code 1: permission denied",
      }),
      "Update command exited with code 1: permission denied",
    );
  });
});

describe("Antigravity driver version refresh", () => {
  it.effect("refreshes models only when observed version changes while authenticated", () =>
    Effect.gen(function* () {
      const driverScope = yield* Scope.Scope;
      const tracker = makeAntigravityVersionRefresh(driverScope);
      let refreshCalls = 0;
      let authStatus = "authenticated";
      const refreshed = yield* Deferred.make<void>();

      const bound = tracker.bind(
        Effect.sync(() => ({ auth: { status: authStatus } })),
        () =>
          Effect.sync(() => {
            refreshCalls += 1;
          }).pipe(Effect.andThen(Deferred.succeed(refreshed, undefined)), Effect.asVoid),
      );

      yield* tracker.observe(undefined);
      yield* tracker.observe("1.5.32");
      yield* tracker.observe("1.5.32");
      yield* tracker.observe(undefined);
      assert.strictEqual(refreshCalls, 0);

      // Unauthenticated version change must not trigger refreshModels.
      authStatus = "unauthenticated";
      yield* tracker.observe("1.6.0");
      yield* Effect.yieldNow;
      assert.strictEqual(refreshCalls, 0);

      // Authenticated version change forks refreshModels in driverScope.
      authStatus = "authenticated";
      yield* tracker.observe("1.6.1");
      yield* Deferred.await(refreshed);
      assert.strictEqual(refreshCalls, 1);

      // Explicit afterUpdate invokes refreshModels directly.
      yield* bound.afterUpdate;
      assert.strictEqual(refreshCalls, 2);
    }).pipe(Effect.scoped),
  );

  it.effect("swallows refreshModels errors in version-change refresh and afterUpdate", () =>
    Effect.gen(function* () {
      const driverScope = yield* Scope.Scope;
      const tracker = makeAntigravityVersionRefresh(driverScope);
      const attempted = yield* Deferred.make<void>();
      let attempts = 0;

      const bound = tracker.bind(Effect.succeed({ auth: { status: "authenticated" } }), () =>
        Effect.sync(() => {
          attempts += 1;
        }).pipe(
          Effect.andThen(Deferred.succeed(attempted, undefined)),
          Effect.andThen(
            Effect.fail(
              new ProviderDriverError({
                driver: ANTIGRAVITY_DRIVER,
                instanceId: ANTIGRAVITY_INSTANCE_ID,
                detail: "refresh failed",
              }),
            ),
          ),
        ),
      );

      yield* tracker.observe("1.5.32");
      yield* tracker.observe("1.6.1");
      yield* Deferred.await(attempted);
      yield* bound.afterUpdate;
      assert.strictEqual(attempts, 2);
    }).pipe(Effect.scoped),
  );
});

describe("ProviderMaintenanceRunner Antigravity hooks", () => {
  it.effect("does not spawn agy update when an active background update.lock exists", () =>
    Effect.gen(function* () {
      const homeDir = makeTempDir("t3-maint-diag-");
      const updaterDir = NodePath.join(homeDir, ".gemini", "antigravity-cli", "updater");
      NodeFS.mkdirSync(updaterDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(updaterDir, "update.lock"), `${process.pid}\n`);

      const harness = yield* makeMaintenanceRunnerHarness({
        driver: ANTIGRAVITY_DRIVER,
        instanceId: ANTIGRAVITY_INSTANCE_ID,
        currentVersion: "1.5.32",
        homeDir,
        capabilities: {
          ...makeProviderMaintenanceCapabilities({
            provider: ANTIGRAVITY_DRIVER,
            packageName: null,
            updateExecutable: "agy",
            updateArgs: ["update"],
            updateLockKey: "antigravity-path:/local/agy",
            env: { HOME: homeDir },
          }),
          latestVersion: "1.6.1",
        },
        spawn: () => ({ stdout: "", stderr: "", exitCode: 0 }),
      });

      const payload = yield* harness.runner.updateProvider({
        provider: ANTIGRAVITY_DRIVER,
        instanceId: ANTIGRAVITY_INSTANCE_ID,
      });
      const updateState = payload.providers[0]?.updateState;
      assert.strictEqual(harness.getSpawnCount(), 0);
      assert.strictEqual(updateState?.status, "unchanged");
      assert.include(updateState?.message ?? "", "background");
      assert.include(updateState?.message ?? "", `${process.pid}`);
    }),
  );

  it.effect("reports stale Antigravity update.lock without spawning agy update", () =>
    Effect.gen(function* () {
      const homeDir = makeTempDir("t3-maint-diag-");
      const updaterDir = NodePath.join(homeDir, ".gemini", "antigravity-cli", "updater");
      NodeFS.mkdirSync(updaterDir, { recursive: true });
      const lockPath = NodePath.join(updaterDir, "update.lock");
      NodeFS.writeFileSync(lockPath, "");
      const oldTime = DateTime.toDate(DateTime.makeUnsafe(STALE_LOCK_EPOCH_MS));
      NodeFS.utimesSync(lockPath, oldTime, oldTime);
      NodeFS.writeFileSync(
        NodePath.join(updaterDir, "update_status.json"),
        JSON.stringify({ success: false, message: "Update failed, please install from website" }),
      );

      const harness = yield* makeMaintenanceRunnerHarness({
        driver: ANTIGRAVITY_DRIVER,
        instanceId: ANTIGRAVITY_INSTANCE_ID,
        currentVersion: "1.5.32",
        homeDir,
        capabilities: {
          ...makeProviderMaintenanceCapabilities({
            provider: ANTIGRAVITY_DRIVER,
            packageName: null,
            updateExecutable: "agy",
            updateArgs: ["update"],
            updateLockKey: "antigravity-path:/local/agy",
            env: { HOME: homeDir },
          }),
          latestVersion: "1.6.1",
        },
        spawn: () => ({ stdout: "", stderr: "", exitCode: 0 }),
      });

      const payload = yield* harness.runner.updateProvider({
        provider: ANTIGRAVITY_DRIVER,
        instanceId: ANTIGRAVITY_INSTANCE_ID,
      });
      const updateState = payload.providers[0]?.updateState;
      assert.strictEqual(harness.getSpawnCount(), 0);
      assert.strictEqual(updateState?.status, "unchanged");
      assert.include(updateState?.message ?? "", "stale Antigravity update lock");
      assert.include(updateState?.message ?? "", "Update failed, please install from website");
    }),
  );

  it.effect("formats Antigravity download timeout and OpenCode method-detection failures", () =>
    Effect.gen(function* () {
      const homeDir = makeTempDir("t3-maint-diag-");

      const agy = yield* makeMaintenanceRunnerHarness({
        driver: ANTIGRAVITY_DRIVER,
        instanceId: ANTIGRAVITY_INSTANCE_ID,
        currentVersion: "1.5.32",
        homeDir,
        capabilities: {
          ...makeProviderMaintenanceCapabilities({
            provider: ANTIGRAVITY_DRIVER,
            packageName: null,
            updateExecutable: "agy",
            updateArgs: ["update"],
            updateLockKey: "antigravity-path:/local/agy",
            env: { HOME: homeDir },
          }),
          latestVersion: "1.6.1",
        },
        spawn: () => ({
          stdout: "Downloading update...",
          stderr:
            "ERROR: auto_updater.go:607] Download interrupted: context deadline exceeded\nError: download interrupted",
          exitCode: 1,
        }),
      });
      const agyResult = yield* agy.runner.updateProvider({
        provider: ANTIGRAVITY_DRIVER,
        instanceId: ANTIGRAVITY_INSTANCE_ID,
      });
      assert.strictEqual(agyResult.providers[0]?.updateState?.status, "failed");
      assert.include(
        agyResult.providers[0]?.updateState?.message ?? "",
        "timed out or was interrupted",
      );
      assert.include(
        agyResult.providers[0]?.updateState?.output ?? "",
        "context deadline exceeded",
      );

      const opencode = yield* makeMaintenanceRunnerHarness({
        driver: OPENCODE_DRIVER,
        instanceId: OPENCODE_INSTANCE_ID,
        currentVersion: "2.5.1",
        homeDir,
        capabilities: {
          ...makeProviderMaintenanceCapabilities({
            provider: OPENCODE_DRIVER,
            packageName: "@opencode/cli",
            updateExecutable: "opencode",
            updateArgs: ["upgrade"],
            updateLockKey: "opencode-native",
          }),
          latestVersion: "2.6.6",
        },
        spawn: () => ({
          stdout: "",
          stderr:
            "Could not detect the installation method. Pass --method to choose how to upgrade OpenCode.",
          exitCode: 1,
        }),
      });
      const ocResult = yield* opencode.runner.updateProvider({
        provider: OPENCODE_DRIVER,
        instanceId: OPENCODE_INSTANCE_ID,
      });
      assert.strictEqual(ocResult.providers[0]?.updateState?.status, "failed");
      assert.include(ocResult.providers[0]?.updateState?.message ?? "", "opencode-cli.exe");
    }),
  );

  it.effect(
    "refreshes models when precheck detects a completed background Antigravity update, and skips when version is unchanged",
    () =>
      Effect.gen(function* () {
        const homeDir = makeTempDir("t3-maint-diag-");
        const updated = yield* makeMaintenanceRunnerHarness({
          driver: ANTIGRAVITY_DRIVER,
          instanceId: ANTIGRAVITY_INSTANCE_ID,
          currentVersion: "1.5.32",
          refreshedVersion: "1.6.1",
          homeDir,
          capabilities: {
            ...makeProviderMaintenanceCapabilities({
              provider: ANTIGRAVITY_DRIVER,
              packageName: null,
              updateExecutable: "agy",
              updateArgs: ["update"],
              updateLockKey: "antigravity-path:/local/agy",
              env: { HOME: homeDir },
            }),
            latestVersion: "1.6.1",
          },
          spawn: () => ({ stdout: "", stderr: "", exitCode: 0 }),
        });

        const updatedPayload = yield* updated.runner.updateProvider({
          provider: ANTIGRAVITY_DRIVER,
          instanceId: ANTIGRAVITY_INSTANCE_ID,
        });
        assert.strictEqual(updated.getSpawnCount(), 0);
        assert.strictEqual(updated.getRefreshAfterUpdateCount(), 1);
        assert.strictEqual(updatedPayload.providers[0]?.updateState?.status, "succeeded");

        const unchanged = yield* makeMaintenanceRunnerHarness({
          driver: ANTIGRAVITY_DRIVER,
          instanceId: ANTIGRAVITY_INSTANCE_ID,
          currentVersion: "1.6.1",
          refreshedVersion: "1.6.1",
          homeDir,
          capabilities: {
            ...makeProviderMaintenanceCapabilities({
              provider: ANTIGRAVITY_DRIVER,
              packageName: null,
              updateExecutable: "agy",
              updateArgs: ["update"],
              updateLockKey: "antigravity-path:/local/agy",
              env: { HOME: homeDir },
            }),
            latestVersion: "1.6.1",
          },
          spawn: () => ({ stdout: "", stderr: "", exitCode: 0 }),
        });

        const unchangedPayload = yield* unchanged.runner.updateProvider({
          provider: ANTIGRAVITY_DRIVER,
          instanceId: ANTIGRAVITY_INSTANCE_ID,
        });
        assert.strictEqual(unchanged.getSpawnCount(), 0);
        assert.strictEqual(unchanged.getRefreshAfterUpdateCount(), 0);
        assert.strictEqual(unchangedPayload.providers[0]?.updateState?.status, "succeeded");
      }),
  );
});
