// oxlint-disable effecttsgo/node-builtin-import -- Test fixture creates synthetic Windows layout paths.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, describe, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import {
  formatOpenCodeManualUpdateMessage,
  isDefaultOpenCodeBinaryPath,
  isOpenCodeDesktopCommandPath,
  makeLazyOpenCodeBinarySelection,
  openCodeDesktopCliCandidates,
  resolveOpenCodeBinarySelection,
} from "./binaryDiscovery.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";
import type { ProbedOpenCode } from "./versionProbe.ts";

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const makeTempWindowsLayout = () => {
  const root = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-opencode-discovery-")),
  );
  tempDirs.push(root);
  const standalone = NodePath.join(root, "Programs", "opencode", "bin", "opencode.exe");
  const desktop = NodePath.join(root, "Programs", "ai.opencode.desktop", "opencode-cli.exe");
  NodeFS.mkdirSync(NodePath.dirname(standalone), { recursive: true });
  NodeFS.mkdirSync(NodePath.dirname(desktop), { recursive: true });
  NodeFS.writeFileSync(standalone, "standalone");
  NodeFS.writeFileSync(desktop, "desktop");
  return { root, standalone, desktop };
};

const winLayer = Layer.mergeAll(NodeServices.layer, Layer.succeed(HostProcess.Platform, "win32"));

const probeFromMap = (
  versions: Readonly<Record<string, ProbedOpenCode | OpenCodeRuntime.OpenCodeRuntimeError>>,
) => {
  return (
    binaryPath: string,
  ): Effect.Effect<ProbedOpenCode, OpenCodeRuntime.OpenCodeRuntimeError> => {
    const entry = versions[binaryPath];
    if (!entry) {
      return Effect.fail(
        new OpenCodeRuntime.OpenCodeRuntimeError({
          operation: "probeOpenCodeBinary",
          detail: `unexpected probe: ${binaryPath}`,
        }),
      );
    }
    return OpenCodeRuntime.isOpenCodeRuntimeError(entry)
      ? Effect.fail(entry)
      : Effect.succeed(entry);
  };
};

describe("OpenCode binary discovery", () => {
  it("recognizes default vs explicit binary paths", () => {
    assert.isTrue(isDefaultOpenCodeBinaryPath(""));
    assert.isTrue(isDefaultOpenCodeBinaryPath("   "));
    assert.isTrue(isDefaultOpenCodeBinaryPath("opencode"));
    assert.isTrue(isDefaultOpenCodeBinaryPath("OpenCode"));
    assert.isFalse(isDefaultOpenCodeBinaryPath("C:\\OpenCode\\opencode.exe"));
    assert.isFalse(isDefaultOpenCodeBinaryPath("/usr/local/bin/opencode"));
  });

  it("identifies Windows OpenCode Desktop CLI paths", () => {
    assert.isTrue(
      isOpenCodeDesktopCommandPath(
        "C:\\Users\\user\\AppData\\Local\\Programs\\ai.opencode.desktop\\opencode-cli.exe",
      ),
    );
    assert.isFalse(
      isOpenCodeDesktopCommandPath(
        "C:\\Users\\user\\AppData\\Local\\Programs\\opencode\\bin\\opencode.exe",
      ),
    );
    assert.deepStrictEqual(
      openCodeDesktopCliCandidates({
        platform: "win32",
        env: { localappdata: "C:\\Users\\user\\AppData\\Local" },
        path: NodePath.win32,
      }),
      ["C:\\Users\\user\\AppData\\Local\\Programs\\ai.opencode.desktop\\opencode-cli.exe"],
    );
    assert.deepStrictEqual(
      openCodeDesktopCliCandidates({
        platform: "linux",
        env: { LOCALAPPDATA: "/tmp/local" },
        path: NodePath.posix,
      }),
      [],
    );
  });

  it.effect("selects newer OpenCode Desktop CLI 2.6.6 over standalone PATH 2.5.1", () =>
    Effect.gen(function* () {
      const { root, standalone, desktop } = makeTempWindowsLayout();
      const selection = yield* resolveOpenCodeBinarySelection({
        configuredBinaryPath: "opencode",
        env: { LOCALAPPDATA: root },
        pathCandidates: [standalone],
        probeBinary: probeFromMap({
          [standalone]: { generation: "v2", version: "2.5.1" },
          [desktop]: { generation: "v2", version: "2.6.6" },
        }),
      });
      assert.strictEqual(selection.binaryPath, desktop);
      assert.strictEqual(selection.activeBinaryPath, desktop);
      assert.strictEqual(selection.source, "desktop");
      assert.deepStrictEqual(selection.probed, { generation: "v2", version: "2.6.6" });
      assert.isUndefined(selection.alternateBinary);
    }).pipe(Effect.provide(winLayer)),
  );

  it.effect("keeps standalone PATH binary when versions match or PATH is newer", () =>
    Effect.gen(function* () {
      const { root, standalone, desktop } = makeTempWindowsLayout();
      const tied = yield* resolveOpenCodeBinarySelection({
        configuredBinaryPath: "opencode",
        env: { LOCALAPPDATA: root },
        pathCandidates: [standalone],
        probeBinary: probeFromMap({
          [standalone]: { generation: "v2", version: "2.6.6" },
          [desktop]: { generation: "v2", version: "2.6.6" },
        }),
      });
      assert.strictEqual(tied.binaryPath, standalone);
      assert.strictEqual(tied.source, "path");

      const pathNewer = yield* resolveOpenCodeBinarySelection({
        configuredBinaryPath: "opencode",
        env: { LOCALAPPDATA: root },
        pathCandidates: [standalone],
        probeBinary: probeFromMap({
          [standalone]: { generation: "v2", version: "2.7.0" },
          [desktop]: { generation: "v2", version: "2.6.6" },
        }),
      });
      assert.strictEqual(pathNewer.binaryPath, standalone);
      assert.strictEqual(pathNewer.source, "path");
    }).pipe(Effect.provide(winLayer)),
  );

  it.effect(
    "respects explicit binaryPath and advertises newer OpenCode Desktop CLI as alternate",
    () =>
      Effect.gen(function* () {
        const { root, standalone, desktop } = makeTempWindowsLayout();
        const selection = yield* resolveOpenCodeBinarySelection({
          configuredBinaryPath: standalone,
          env: { LOCALAPPDATA: root },
          probeBinary: probeFromMap({
            [standalone]: { generation: "v2", version: "2.5.1" },
            [desktop]: { generation: "v2", version: "2.6.6" },
          }),
        });
        assert.strictEqual(selection.binaryPath, standalone);
        assert.strictEqual(selection.activeBinaryPath, standalone);
        assert.strictEqual(selection.source, "configured");
        assert.deepStrictEqual(selection.alternateBinary, {
          path: desktop,
          version: "2.6.6",
          label: "OpenCode Desktop CLI",
        });

        const message = formatOpenCodeManualUpdateMessage({
          latestVersion: "2.6.6",
          installPath: selection.activeBinaryPath,
          source: selection.source,
          alternateBinary: selection.alternateBinary,
          platform: "win32",
        });
        assert.include(message, standalone);
        assert.include(message, "installation method could not be detected");
        assert.include(message, desktop);
        assert.include(message, "v2.6.6");
      }).pipe(Effect.provide(winLayer)),
  );

  it.effect("falls back to PATH binary when Desktop CLI version probe fails", () =>
    Effect.gen(function* () {
      const { root, standalone, desktop } = makeTempWindowsLayout();
      const selection = yield* resolveOpenCodeBinarySelection({
        configuredBinaryPath: "opencode",
        env: { LOCALAPPDATA: root },
        pathCandidates: [standalone],
        probeBinary: probeFromMap({
          [standalone]: { generation: "v2", version: "2.5.1" },
          [desktop]: new OpenCodeRuntime.OpenCodeRuntimeError({
            operation: "probeOpenCodeBinary",
            detail: "timed out",
          }),
        }),
      });
      assert.strictEqual(selection.binaryPath, standalone);
      assert.strictEqual(selection.source, "path");
      assert.deepStrictEqual(selection.probed, { generation: "v2", version: "2.5.1" });
    }).pipe(Effect.provide(winLayer)),
  );

  it("explains Desktop-managed updates", () => {
    const desktopMessage = formatOpenCodeManualUpdateMessage({
      latestVersion: "2.7.0",
      installPath: "C:\\Users\\me\\AppData\\Local\\Programs\\ai.opencode.desktop\\opencode-cli.exe",
      source: "desktop",
      alternateBinary: undefined,
      platform: "win32",
    });
    assert.include(desktopMessage, "OpenCode Desktop CLI");
    assert.include(desktopMessage, "Update OpenCode Desktop");
  });

  it.effect("re-resolves OpenCode Desktop CLI after invalidating binary selection cache", () =>
    Effect.gen(function* () {
      const { root, standalone, desktop } = makeTempWindowsLayout();
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      let desktopVersion = "2.5.0";
      const selector = yield* makeLazyOpenCodeBinarySelection({
        enabled: true,
        serverUrl: "",
        configuredBinaryPath: standalone,
        env: { LOCALAPPDATA: root },
        platform: "win32",
        path,
        fileSystem,
        probeBinary: (candidate) =>
          Effect.succeed({
            generation: "v2",
            version: candidate === desktop ? desktopVersion : "2.5.1",
          }),
      });
      const first = yield* selector.get;
      assert.isUndefined(first?.alternateBinary);

      desktopVersion = "2.6.6";
      yield* selector.invalidate;
      const second = yield* selector.get;
      assert.strictEqual(second?.alternateBinary?.version, "2.6.6");
    }).pipe(Effect.provide(winLayer)),
  );
});
