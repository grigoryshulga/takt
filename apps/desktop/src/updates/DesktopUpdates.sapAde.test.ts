import { assert, describe, it } from "@effect/vitest";
import { DesktopUpdateStateSchema } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as DesktopUpdates from "./DesktopUpdates.ts";
import { flushCallbacks, makeHarness } from "./updatesTestHarness.ts";

const encodeUpdateState = Schema.encodeEffect(DesktopUpdateStateSchema);

describe("DesktopUpdates releaseTag propagation (SAP ADE #83)", () => {
  it.effect(
    "propagates info.releaseTag to state and matching releaseNotes entry and preserves on download",
    () => {
      const harness = makeHarness();

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          harness.emit("update-available", {
            version: "1.3.1",
            releaseTag: "refs/tags/sap-ade-v1.3.1-t3.0.1.16",
            releaseNotes: "## What's changed\n- fix: release tag URL",
          });
          yield* flushCallbacks;

          const available = yield* updates.getState;
          assert.equal(available.status, "available");
          assert.equal(available.releaseTag, "sap-ade-v1.3.1-t3.0.1.16");
          assert.deepEqual(available.releaseNotes, [
            {
              version: "1.3.1",
              items: ["fix: release tag URL"],
              totalItems: 1,
              releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
            },
          ]);
          yield* encodeUpdateState(available);

          harness.emit("update-downloaded", { version: "1.3.1" });
          yield* flushCallbacks;

          const downloaded = yield* updates.getState;
          assert.equal(downloaded.status, "downloaded");
          assert.equal(downloaded.releaseTag, "sap-ade-v1.3.1-t3.0.1.16");
          assert.equal(downloaded.releaseNotes[0]?.releaseTag, "sap-ade-v1.3.1-t3.0.1.16");
          yield* encodeUpdateState(downloaded);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect(
    "accepts info.tag from GitHubProvider and updates releaseTag on update-downloaded",
    () => {
      const harness = makeHarness();

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          harness.emit("update-available", {
            version: "1.3.1",
            tag: "sap-ade-v1.3.1-t3.0.1.16",
            releaseNotes: "## What's changed\n- feat: github tag",
          });
          yield* flushCallbacks;

          const available = yield* updates.getState;
          assert.equal(available.releaseTag, "sap-ade-v1.3.1-t3.0.1.16");
          assert.equal(available.releaseNotes[0]?.releaseTag, "sap-ade-v1.3.1-t3.0.1.16");

          harness.emit("update-downloaded", {
            version: "1.3.1",
            releaseTag: "sap-ade-v1.3.1-t3.0.1.17",
          });
          yield* flushCallbacks;

          const downloaded = yield* updates.getState;
          assert.equal(downloaded.releaseTag, "sap-ade-v1.3.1-t3.0.1.17");
          assert.equal(downloaded.releaseNotes[0]?.releaseTag, "sap-ade-v1.3.1-t3.0.1.17");
          yield* encodeUpdateState(downloaded);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect(
    "clears releaseTag on update-not-available and on a fresh check without a downloaded update",
    () => {
      const harness = makeHarness();

      return Effect.scoped(
        Effect.gen(function* () {
          const updates = yield* DesktopUpdates.DesktopUpdates;
          yield* updates.configure;

          harness.emit("update-available", {
            version: "1.3.1",
            releaseTag: "sap-ade-v1.3.1-t3.0.1.16",
          });
          yield* flushCallbacks;

          const offered = yield* updates.getState;
          assert.equal(offered.releaseTag, "sap-ade-v1.3.1-t3.0.1.16");
          assert.deepEqual(offered.releaseNotes, []);

          harness.emit("update-not-available", { version: "1.0.0" });
          yield* flushCallbacks;

          const upToDate = yield* updates.getState;
          assert.equal(upToDate.status, "up-to-date");
          assert.isFalse("releaseTag" in upToDate);
          yield* encodeUpdateState(upToDate);

          // Fresh check when no update is downloaded must not leak a previous releaseTag.
          yield* updates.check("manual");
          const checking = yield* updates.getState;
          assert.equal(checking.status, "checking");
          assert.isFalse("releaseTag" in checking);
          yield* encodeUpdateState(checking);
        }),
      ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
    },
  );

  it.effect("omits releaseTag when absent or malformed for backwards compatibility", () => {
    const harness = makeHarness();

    return Effect.scoped(
      Effect.gen(function* () {
        const updates = yield* DesktopUpdates.DesktopUpdates;
        yield* updates.configure;

        harness.emit("update-available", {
          version: "1.3.1",
          releaseTag: "bad tag?query",
          releaseNotes: "## What's changed\n- fix: legacy feed",
        });
        yield* flushCallbacks;

        const state = yield* updates.getState;
        assert.equal(state.status, "available");
        assert.isFalse("releaseTag" in state);
        assert.isFalse("releaseTag" in (state.releaseNotes[0] ?? {}));
        yield* encodeUpdateState(state);
      }),
    ).pipe(Effect.provide(Layer.merge(TestClock.layer(), harness.layer)));
  });
});
