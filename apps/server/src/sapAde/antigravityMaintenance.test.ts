import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Scope from "effect/Scope";
import { describe, expect } from "vite-plus/test";

import {
  formatAntigravityLockMessage,
  formatProviderUpdateFailureMessage,
  inspectAntigravityUpdaterStatus,
  makeAntigravityVersionRefresh,
  parseAntigravityLockPid,
  resolveAntigravityUpdaterDir,
} from "./antigravityMaintenance.ts";

const AG = ProviderDriverKind.make("antigravity");
const OC = ProviderDriverKind.make("opencode");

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
});
