import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import {
  antigravityManagedPath,
  antigravityProfileRoot,
} from "../provider/acp/AntigravityProfilePaths.ts";

const isNativeSessionId = Schema.is(Schema.String.check(Schema.isUUID(4)));

export interface CopyAntigravitySessionArtifactsInput {
  readonly profileDirectory: string;
  readonly sourceSessionId: string;
  readonly targetSessionId: string;
}

export interface AntigravityForkArtifactsOptions {
  readonly profileDirectory?: string | undefined;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
}

function isCopyableArtifactEntry(entry: string, path: Path.Path): boolean {
  if (
    entry.length === 0 ||
    entry === ".system_generated" ||
    entry === "." ||
    entry === ".." ||
    entry.includes("/") ||
    entry.includes("\\") ||
    entry.includes("\0")
  ) {
    return false;
  }
  return path.basename(entry) === entry;
}

const entryExistsWithoutFollowing = (fs: FileSystem.FileSystem, targetPath: string) =>
  fs.lstat(targetPath).pipe(
    Effect.as(true),
    Effect.catchTags({
      PlatformError: (error) =>
        error.reason._tag === "NotFound" ? Effect.succeed(false) : Effect.fail(error),
    }),
  );

// Walk with lstat + copyFile instead of fs.copy so symlinks are skipped at every depth (never copied verbatim).
const copyArtifactTree = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  path: Path.Path,
  sourcePath: string,
  destinationPath: string,
  entryLabel: string,
): Effect.fn.Return<void, PlatformError.PlatformError> {
  const info = yield* fs.lstat(sourcePath);
  if (info.type === "SymbolicLink") {
    yield* Effect.logWarning("Skipping Antigravity symlink artifact.", { entry: entryLabel });
    return;
  }
  if (info.type === "File") {
    yield* fs.copyFile(sourcePath, destinationPath);
    return;
  }
  if (info.type !== "Directory") {
    yield* Effect.logWarning("Skipping unsupported Antigravity artifact entry.", {
      entry: entryLabel,
      type: info.type,
    });
    return;
  }
  const childEntries = yield* fs.readDirectory(sourcePath);
  yield* fs.makeDirectory(destinationPath, { recursive: false });
  for (const child of childEntries) {
    if (!isCopyableArtifactEntry(child, path)) {
      continue;
    }
    const childLabel = path.join(entryLabel, child);
    yield* copyArtifactTree(
      fs,
      path,
      path.join(sourcePath, child),
      path.join(destinationPath, child),
      childLabel,
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not copy Antigravity artifact into forked session.", {
          entry: childLabel,
          cause,
        }),
      ),
    );
  }
});

/**
 * Copies user-facing artifacts from a forked parent session's brain directory into the child
 * session's brain directory so editing inherited artifacts does not fail directory checks.
 */
export const copyAntigravitySessionArtifacts = Effect.fn("copyAntigravitySessionArtifacts")(
  function* (input: CopyAntigravitySessionArtifactsInput) {
    if (
      input.sourceSessionId === input.targetSessionId ||
      !isNativeSessionId(input.sourceSessionId) ||
      !isNativeSessionId(input.targetSessionId)
    ) {
      return;
    }
    const profileRoot = yield* Effect.promise(() => antigravityProfileRoot(input.profileDirectory));
    if (profileRoot === undefined) {
      return;
    }
    const sourceManaged = yield* Effect.promise(() =>
      antigravityManagedPath(
        profileRoot,
        ["antigravity-acp", "brain", input.sourceSessionId],
        "directory",
      ),
    );
    if (sourceManaged === undefined) {
      return;
    }
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const entries = yield* fs.readDirectory(sourceManaged.path);
    const artifactEntries = entries.filter((entry) => isCopyableArtifactEntry(entry, path));
    if (artifactEntries.length === 0) {
      return;
    }
    const targetDir = path.join(profileRoot, "antigravity-acp", "brain", input.targetSessionId);
    yield* fs.makeDirectory(targetDir, { recursive: true });
    // Re-check target after mkdir so an existing symlink directory cannot redirect writes outside the profile.
    const targetManaged = yield* Effect.promise(() =>
      antigravityManagedPath(
        profileRoot,
        ["antigravity-acp", "brain", input.targetSessionId],
        "directory",
      ),
    );
    if (targetManaged === undefined) {
      yield* Effect.logWarning(
        "Skipping Antigravity artifact copy into unmanaged target session directory.",
        { targetSessionId: input.targetSessionId },
      );
      return;
    }
    for (const entry of artifactEntries) {
      const sourceEntry = path.join(sourceManaged.path, entry);
      const destination = path.join(targetManaged.path, entry);
      yield* entryExistsWithoutFollowing(fs, destination).pipe(
        Effect.flatMap((exists) =>
          exists ? Effect.void : copyArtifactTree(fs, path, sourceEntry, destination, entry),
        ),
        Effect.catch((cause) =>
          Effect.logWarning("Could not copy Antigravity artifact into forked session.", {
            entry,
            cause,
          }),
        ),
      );
    }
  },
  Effect.catch((cause) =>
    Effect.logWarning("Could not copy Antigravity artifacts into forked session.", { cause }),
  ),
);

/** Decorates `runtime.forkSession` so user artifacts follow forks without failing on copy errors. */
export const withAntigravityForkArtifacts =
  (
    runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "forkSession">,
    options: AntigravityForkArtifactsOptions,
  ): AcpSessionRuntime.AcpSessionRuntime["Service"]["forkSession"] =>
  (sessionId, forkOptions, meta) =>
    runtime.forkSession(sessionId, forkOptions, meta).pipe(
      Effect.tap((forked) =>
        options.profileDirectory === undefined
          ? Effect.void
          : copyAntigravitySessionArtifacts({
              profileDirectory: options.profileDirectory,
              sourceSessionId: sessionId,
              targetSessionId: forked.sessionId,
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, options.fileSystem),
              Effect.provideService(Path.Path, options.path),
            ),
      ),
    );
