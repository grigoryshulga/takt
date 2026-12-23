import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as EffectAcpErrors from "effect-acp/errors";

import {
  copyAntigravitySessionArtifacts,
  withAntigravityForkArtifacts,
} from "./antigravityForkArtifacts.ts";

const SOURCE_SESSION_ID = "047c62f6-607b-44db-bfbe-f83b67e9e8b1";
const TARGET_SESSION_ID = "11111111-2222-4333-8444-555555555555";

const makeBrainFixture = Effect.fn("makeBrainFixture")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-fork-artifacts-" });
  const profileDirectory = path.join(root, "profile");
  const brainRoot = path.join(profileDirectory, "antigravity-acp", "brain");
  const sourceBrain = path.join(brainRoot, SOURCE_SESSION_ID);
  const targetBrain = path.join(brainRoot, TARGET_SESSION_ID);
  yield* fs.makeDirectory(sourceBrain, { recursive: true });
  return { root, profileDirectory, brainRoot, sourceBrain, targetBrain };
});

const captureWarnings = () => {
  const messages: Array<string> = [];
  const layer = Logger.layer([
    Logger.make(({ logLevel, message }) => {
      if (logLevel === "Warn") {
        messages.push(String(Array.isArray(message) ? message[0] : message));
      }
    }),
  ]);
  return { messages, layer };
};

const makeForkResult = (sessionId: string): AcpSessionRuntime.AcpSessionRuntimeStartResult =>
  ({ sessionId }) as AcpSessionRuntime.AcpSessionRuntimeStartResult;

it.layer(NodeServices.layer)("copyAntigravitySessionArtifacts", (it) => {
  it.effect("copies user artifacts including nested directories and skips .system_generated", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* fs.makeDirectory(path.join(fixture.sourceBrain, ".system_generated"), {
        recursive: true,
      });
      yield* fs.makeDirectory(path.join(fixture.sourceBrain, "notes"), { recursive: true });
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "plan.md"), "# inherited plan");
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "notes", "spec.md"), "details");
      yield* fs.writeFileString(
        path.join(fixture.sourceBrain, ".system_generated", "log.txt"),
        "skip",
      );

      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: TARGET_SESSION_ID,
      });

      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "plan.md"))).toBe(
        "# inherited plan",
      );
      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "notes", "spec.md"))).toBe(
        "details",
      );
      expect(yield* fs.exists(path.join(fixture.targetBrain, ".system_generated"))).toBe(false);
    }),
  );

  it.effect("does not create the target directory when only .system_generated exists", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* fs.makeDirectory(path.join(fixture.sourceBrain, ".system_generated"), {
        recursive: true,
      });
      yield* fs.writeFileString(
        path.join(fixture.sourceBrain, ".system_generated", "trace.jsonl"),
        "{}",
      );

      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: TARGET_SESSION_ID,
      });

      expect(yield* fs.exists(fixture.targetBrain)).toBe(false);
    }),
  );

  it.effect("rejects identical, non-UUIDv4, and path-traversal session IDs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "plan.md"), "# plan");
      const escapedTarget = path.join(fixture.root, "escaped-target");

      for (const [sourceSessionId, targetSessionId] of [
        [SOURCE_SESSION_ID, SOURCE_SESSION_ID],
        ["../escaped-source", TARGET_SESSION_ID],
        [SOURCE_SESSION_ID, "../../../escaped-target"],
        ["not-a-uuid", TARGET_SESSION_ID],
        [SOURCE_SESSION_ID, "047c62f6-607b-14db-8fbe-f83b67e9e8b1"],
      ] as const) {
        yield* copyAntigravitySessionArtifacts({
          profileDirectory: fixture.profileDirectory,
          sourceSessionId,
          targetSessionId,
        });
      }

      expect(yield* fs.exists(fixture.targetBrain)).toBe(false);
      expect(yield* fs.exists(escapedTarget)).toBe(false);
    }),
  );

  it.effect("skips missing profiles and symlinked source, entry, or target directories", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      const outside = path.join(fixture.root, "outside");
      const outsideSecret = path.join(outside, "secret.txt");
      yield* fs.makeDirectory(outside, { recursive: true });
      yield* fs.writeFileString(outsideSecret, "do not copy");

      yield* copyAntigravitySessionArtifacts({
        profileDirectory: path.join(fixture.root, "does-not-exist"),
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: TARGET_SESSION_ID,
      });
      expect(yield* fs.exists(fixture.targetBrain)).toBe(false);

      // Symlinked source session directory must be rejected.
      const linkedSourceId = "22222222-3333-4444-8555-666666666666";
      yield* fs.symlink(outside, path.join(fixture.brainRoot, linkedSourceId));
      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: linkedSourceId,
        targetSessionId: TARGET_SESSION_ID,
      });
      expect(yield* fs.exists(fixture.targetBrain)).toBe(false);

      // Top-level, in-session, and nested symlinks must all be skipped while regular files copy.
      const warnings = captureWarnings();
      const planFile = path.join(fixture.sourceBrain, "plan.md");
      yield* fs.makeDirectory(path.join(fixture.sourceBrain, "notes"), { recursive: true });
      yield* fs.writeFileString(planFile, "# safe");
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "notes", "spec.md"), "details");
      yield* fs.symlink(outsideSecret, path.join(fixture.sourceBrain, "escape.txt"));
      yield* fs.symlink(planFile, path.join(fixture.sourceBrain, "alias.md"));
      yield* fs.symlink(
        outsideSecret,
        path.join(fixture.sourceBrain, "notes", "nested-escape.txt"),
      );
      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: TARGET_SESSION_ID,
      }).pipe(Effect.provide(warnings.layer));
      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "plan.md"))).toBe("# safe");
      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "notes", "spec.md"))).toBe(
        "details",
      );
      expect(yield* fs.exists(path.join(fixture.targetBrain, "escape.txt"))).toBe(false);
      expect(yield* fs.exists(path.join(fixture.targetBrain, "alias.md"))).toBe(false);
      expect(yield* fs.exists(path.join(fixture.targetBrain, "notes", "nested-escape.txt"))).toBe(
        false,
      );
      expect(
        warnings.messages.filter((msg) => msg === "Skipping Antigravity symlink artifact."),
      ).toHaveLength(3);

      // Symlinked target session directory must not receive copied artifacts.
      const linkedTargetId = "33333333-4444-4555-8666-777777777777";
      const outsideTarget = path.join(fixture.root, "outside-target");
      yield* fs.makeDirectory(outsideTarget, { recursive: true });
      yield* fs.symlink(outsideTarget, path.join(fixture.brainRoot, linkedTargetId));
      const targetWarnings = captureWarnings();
      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: linkedTargetId,
      }).pipe(Effect.provide(targetWarnings.layer));
      expect(yield* fs.exists(path.join(outsideTarget, "plan.md"))).toBe(false);
      expect(targetWarnings.messages).toContain(
        "Skipping Antigravity artifact copy into unmanaged target session directory.",
      );
    }),
  );

  it.effect("preserves existing destination files and symlinks and still copies missing ones", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "plan.md"), "# parent plan");
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "dangling.md"), "# parent");
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "cyclic.md"), "# parent");
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "notes.md"), "# parent notes");
      yield* fs.makeDirectory(fixture.targetBrain, { recursive: true });
      yield* fs.writeFileString(path.join(fixture.targetBrain, "plan.md"), "# child override");
      yield* fs.symlink(
        path.join(fixture.root, "missing-target.md"),
        path.join(fixture.targetBrain, "dangling.md"),
      );
      const cyclicPath = path.join(fixture.targetBrain, "cyclic.md");
      yield* fs.symlink(cyclicPath, cyclicPath);

      const warnings = captureWarnings();
      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: TARGET_SESSION_ID,
      }).pipe(Effect.provide(warnings.layer));

      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "plan.md"))).toBe(
        "# child override",
      );
      expect((yield* fs.lstat(path.join(fixture.targetBrain, "dangling.md"))).type).toBe(
        "SymbolicLink",
      );
      expect((yield* fs.lstat(cyclicPath)).type).toBe("SymbolicLink");
      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "notes.md"))).toBe(
        "# parent notes",
      );
      expect(warnings.messages).toEqual([]);
    }),
  );

  it.effect(
    "isolates per-entry copy and destination lstat failures and copies remaining artifacts",
    () =>
      Effect.gen(function* () {
        const baseFs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const fixture = yield* makeBrainFixture();
        yield* baseFs.writeFileString(path.join(fixture.sourceBrain, "broken.md"), "boom");
        yield* baseFs.writeFileString(path.join(fixture.sourceBrain, "unreadable-dest.md"), "skip");
        yield* baseFs.writeFileString(path.join(fixture.sourceBrain, "ok.md"), "kept");

        const failingFs = FileSystem.make({
          ...baseFs,
          lstat: (targetPath) =>
            targetPath === path.join(fixture.targetBrain, "unreadable-dest.md")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "lstat",
                    description: "cannot stat destination",
                  }),
                )
              : baseFs.lstat(targetPath),
          copyFile: (from, to) =>
            from.endsWith("broken.md")
              ? Effect.fail(
                  PlatformError.systemError({
                    _tag: "PermissionDenied",
                    module: "FileSystem",
                    method: "copyFile",
                    description: "copy denied",
                  }),
                )
              : baseFs.copyFile(from, to),
        });

        const warnings = captureWarnings();
        yield* copyAntigravitySessionArtifacts({
          profileDirectory: fixture.profileDirectory,
          sourceSessionId: SOURCE_SESSION_ID,
          targetSessionId: TARGET_SESSION_ID,
        }).pipe(
          Effect.provide(
            Layer.merge(Layer.succeed(FileSystem.FileSystem, failingFs), warnings.layer),
          ),
        );

        expect(yield* baseFs.exists(path.join(fixture.targetBrain, "broken.md"))).toBe(false);
        expect(yield* baseFs.exists(path.join(fixture.targetBrain, "unreadable-dest.md"))).toBe(
          false,
        );
        expect(yield* baseFs.readFileString(path.join(fixture.targetBrain, "ok.md"))).toBe("kept");
        expect(
          warnings.messages.filter(
            (msg) => msg === "Could not copy Antigravity artifact into forked session.",
          ),
        ).toHaveLength(2);
      }),
  );

  it.effect("logs top-level directory errors without failing the effect", () =>
    Effect.gen(function* () {
      const baseFs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* baseFs.writeFileString(path.join(fixture.sourceBrain, "plan.md"), "# plan");

      const failingFs = FileSystem.make({
        ...baseFs,
        readDirectory: () =>
          Effect.fail(
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "readDirectory",
              description: "cannot list directory",
            }),
          ),
      });

      const warnings = captureWarnings();
      yield* copyAntigravitySessionArtifacts({
        profileDirectory: fixture.profileDirectory,
        sourceSessionId: SOURCE_SESSION_ID,
        targetSessionId: TARGET_SESSION_ID,
      }).pipe(
        Effect.provide(
          Layer.merge(Layer.succeed(FileSystem.FileSystem, failingFs), warnings.layer),
        ),
      );

      expect(yield* baseFs.exists(fixture.targetBrain)).toBe(false);
      expect(warnings.messages).toContain(
        "Could not copy Antigravity artifacts into forked session.",
      );
    }),
  );
});

it.layer(NodeServices.layer)("withAntigravityForkArtifacts", (it) => {
  it.effect("forwards args, preserves receiver, copies artifacts, and skips without profile", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "plan.md"), "# forked");

      const received: Array<{
        readonly sessionId: string;
        readonly forkOptions: unknown;
        readonly meta: unknown;
      }> = [];
      const runtime = {
        prefix: "forked:",
        forkSession(
          this: { prefix: string },
          sessionId: string,
          forkOptions?: Parameters<
            AcpSessionRuntime.AcpSessionRuntime["Service"]["forkSession"]
          >[1],
          meta?: Parameters<AcpSessionRuntime.AcpSessionRuntime["Service"]["forkSession"]>[2],
        ) {
          received.push({ sessionId, forkOptions, meta });
          return Effect.succeed(
            makeForkResult(this.prefix === "forked:" ? TARGET_SESSION_ID : "wrong"),
          );
        },
      };

      const forkOptions = { mcpServers: [] };
      const meta = { trace: "yes" };
      const decorated = withAntigravityForkArtifacts(runtime, {
        profileDirectory: fixture.profileDirectory,
        fileSystem: fs,
        path,
      });
      const result = yield* decorated(SOURCE_SESSION_ID, forkOptions, meta);
      expect(result.sessionId).toBe(TARGET_SESSION_ID);
      expect(received).toEqual([{ sessionId: SOURCE_SESSION_ID, forkOptions, meta }]);
      expect(yield* fs.readFileString(path.join(fixture.targetBrain, "plan.md"))).toBe("# forked");

      const noProfileId = "44444444-5555-4666-8777-888888888888";
      const withoutProfile = withAntigravityForkArtifacts(
        { forkSession: () => Effect.succeed(makeForkResult(noProfileId)) },
        { profileDirectory: undefined, fileSystem: fs, path },
      );
      expect((yield* withoutProfile(SOURCE_SESSION_ID)).sessionId).toBe(noProfileId);
      expect(yield* fs.exists(path.join(fixture.brainRoot, noProfileId))).toBe(false);
    }),
  );

  it.effect("propagates forkSession failures without copying artifacts", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const fixture = yield* makeBrainFixture();
      yield* fs.writeFileString(path.join(fixture.sourceBrain, "plan.md"), "# stay put");

      const failure = new EffectAcpErrors.AcpRequestError({
        code: -32603,
        method: "session/fork",
        errorMessage: "fork failed",
      });
      const decorated = withAntigravityForkArtifacts(
        { forkSession: () => Effect.fail(failure) },
        { profileDirectory: fixture.profileDirectory, fileSystem: fs, path },
      );

      const exit = yield* Effect.exit(decorated(SOURCE_SESSION_ID));
      expect(Exit.isFailure(exit)).toBe(true);
      expect(yield* fs.exists(fixture.targetBrain)).toBe(false);
    }),
  );
});
