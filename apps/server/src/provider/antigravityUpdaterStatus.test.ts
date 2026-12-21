// oxlint-disable effecttsgo/node-builtin-import -- Test fixture manages temporary updater files and mtimes.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { afterEach, assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import {
  DEFAULT_STALE_LOCK_MAX_AGE_MS,
  inspectAntigravityUpdaterStatus,
  parseAntigravityLockPid,
  resolveAntigravityUpdaterDir,
} from "./antigravityUpdaterStatus.ts";

const FIXED_NOW_MS = Date.UTC(2026, 11, 21, 10, 0, 0);
const FIXED_OLD_MS = FIXED_NOW_MS - DEFAULT_STALE_LOCK_MAX_AGE_MS - 60_000;
const FIXED_FRESH_MS = FIXED_NOW_MS - 60_000;

const tempDirs: Array<string> = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const makeUpdaterDir = () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-agy-updater-"));
  tempDirs.push(dir);
  return dir;
};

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
      const missingDir = NodePath.join(makeUpdaterDir(), "missing");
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
      const updaterDir = makeUpdaterDir();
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
      const updaterDir = makeUpdaterDir();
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
