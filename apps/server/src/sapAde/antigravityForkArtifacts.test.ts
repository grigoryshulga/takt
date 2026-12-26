import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";

import {
  copyAntigravitySessionArtifacts,
  withAntigravityForkArtifacts,
} from "./antigravityForkArtifacts.ts";

const SRC_ID = "11111111-1111-4111-8111-111111111111";
const DST_ID = "22222222-2222-4222-8222-222222222222";

describe("antigravityForkArtifacts", () => {
  it.effect(
    "copies user artifacts into forked session brain, skipping .system_generated and symlinks",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const p = yield* Path.Path;
          const profile = yield* fs.makeTempDirectoryScoped();
          const srcBrain = p.join(profile, "antigravity-acp", "brain", SRC_ID);
          yield* fs.makeDirectory(p.join(srcBrain, ".system_generated"), { recursive: true });
          yield* fs.makeDirectory(p.join(srcBrain, "nested"), { recursive: true });
          yield* fs.writeFileString(p.join(srcBrain, "plan.md"), "# Plan");
          yield* fs.writeFileString(p.join(srcBrain, "nested", "notes.md"), "notes");
          yield* fs.writeFileString(p.join(srcBrain, ".system_generated", "internal.txt"), "skip");
          yield* fs.symlink(p.join(srcBrain, "plan.md"), p.join(srcBrain, "link.md"));

          yield* copyAntigravitySessionArtifacts({
            profileDirectory: profile,
            sourceSessionId: SRC_ID,
            targetSessionId: DST_ID,
          });

          const dstBrain = p.join(profile, "antigravity-acp", "brain", DST_ID);
          expect(yield* fs.readFileString(p.join(dstBrain, "plan.md"))).toBe("# Plan");
          expect(yield* fs.readFileString(p.join(dstBrain, "nested", "notes.md"))).toBe("notes");
          expect(yield* fs.exists(p.join(dstBrain, ".system_generated"))).toBe(false);
          expect(yield* fs.exists(p.join(dstBrain, "link.md"))).toBe(false);

          // Decorated forkSession runs copy transparently.
          const forked = yield* withAntigravityForkArtifacts(
            { forkSession: () => Effect.succeed({ sessionId: DST_ID } as never) },
            { profileDirectory: profile, fileSystem: fs, path: p },
          )(SRC_ID, {} as never, {} as never);
          expect(forked.sessionId).toBe(DST_ID);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});
