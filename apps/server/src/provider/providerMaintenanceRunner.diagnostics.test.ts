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
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";

import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";

const ANTIGRAVITY_DRIVER = ProviderDriverKind.make("antigravity");
const ANTIGRAVITY_INSTANCE_ID = ProviderInstanceId.make("antigravity");
const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const OPENCODE_INSTANCE_ID = ProviderInstanceId.make("opencode");
const encoder = new TextEncoder();
const STALE_LOCK_EPOCH_MS = Date.UTC(2020, 0, 1, 0, 0, 0);

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempHome() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-maint-diag-"));
  tempDirs.push(dir);
  return dir;
}

function makeHarness(input: {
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

describe("ProviderMaintenanceRunner diagnostics", () => {
  it.effect("does not spawn agy update when an active background update.lock exists", () =>
    Effect.gen(function* () {
      const homeDir = makeTempHome();
      const updaterDir = NodePath.join(homeDir, ".gemini", "antigravity-cli", "updater");
      NodeFS.mkdirSync(updaterDir, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(updaterDir, "update.lock"), `${process.pid}\n`);

      const harness = yield* makeHarness({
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
      const homeDir = makeTempHome();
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

      const harness = yield* makeHarness({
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
      const homeDir = makeTempHome();

      const agy = yield* makeHarness({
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

      const opencode = yield* makeHarness({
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
    "refreshes models when precheck detects a completed background Antigravity update",
    () =>
      Effect.gen(function* () {
        const homeDir = makeTempHome();
        const harness = yield* makeHarness({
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

        const payload = yield* harness.runner.updateProvider({
          provider: ANTIGRAVITY_DRIVER,
          instanceId: ANTIGRAVITY_INSTANCE_ID,
        });
        assert.strictEqual(harness.getSpawnCount(), 0);
        assert.strictEqual(harness.getRefreshAfterUpdateCount(), 1);
        assert.strictEqual(payload.providers[0]?.updateState?.status, "succeeded");
      }),
  );
});
