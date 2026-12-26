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

const isCopyable = (e: string, p: Path.Path) =>
  Boolean(
    e &&
    e !== ".system_generated" &&
    e !== "." &&
    e !== ".." &&
    !/[\\/\0]/.test(e) &&
    p.basename(e) === e,
  );

const existsNoFollow = (fs: FileSystem.FileSystem, target: string) =>
  fs.lstat(target).pipe(
    Effect.as(true),
    Effect.catchTags({
      PlatformError: (e) => (e.reason._tag === "NotFound" ? Effect.succeed(false) : Effect.fail(e)),
    }),
  );

// Walk with lstat + copyFile instead of fs.copy so symlinks are skipped at every depth.
const copyTree = Effect.fnUntraced(function* (
  fs: FileSystem.FileSystem,
  p: Path.Path,
  src: string,
  dst: string,
  label: string,
): Effect.fn.Return<void, PlatformError.PlatformError> {
  const info = yield* fs.lstat(src);
  if (info.type === "File") {
    yield* fs.copyFile(src, dst);
    return;
  }
  if (info.type !== "Directory") {
    yield* Effect.logWarning(
      info.type === "SymbolicLink"
        ? "Skipping Antigravity symlink artifact."
        : "Skipping unsupported Antigravity artifact entry.",
      { entry: label, type: info.type },
    );
    return;
  }
  const children = yield* fs.readDirectory(src);
  yield* fs.makeDirectory(dst, { recursive: false });
  for (const child of children) {
    if (!isCopyable(child, p)) continue;
    const cl = p.join(label, child);
    yield* copyTree(fs, p, p.join(src, child), p.join(dst, child), cl).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not copy Antigravity artifact into forked session.", {
          entry: cl,
          cause,
        }),
      ),
    );
  }
});

export const copyAntigravitySessionArtifacts = Effect.fn("copyAntigravitySessionArtifacts")(
  function* (i: CopyAntigravitySessionArtifactsInput) {
    if (
      i.sourceSessionId === i.targetSessionId ||
      !isNativeSessionId(i.sourceSessionId) ||
      !isNativeSessionId(i.targetSessionId)
    )
      return;
    const root = yield* Effect.promise(() => antigravityProfileRoot(i.profileDirectory));
    if (!root) return;
    const src = yield* Effect.promise(() =>
      antigravityManagedPath(root, ["antigravity-acp", "brain", i.sourceSessionId], "directory"),
    );
    if (!src) return;
    const fs = yield* FileSystem.FileSystem;
    const p = yield* Path.Path;
    const entries = (yield* fs.readDirectory(src.path)).filter((e) => isCopyable(e, p));
    if (!entries.length) return;
    yield* fs.makeDirectory(p.join(root, "antigravity-acp", "brain", i.targetSessionId), {
      recursive: true,
    });
    const dst = yield* Effect.promise(() =>
      antigravityManagedPath(root, ["antigravity-acp", "brain", i.targetSessionId], "directory"),
    );
    if (!dst) {
      yield* Effect.logWarning(
        "Skipping Antigravity artifact copy into unmanaged target session directory.",
        { targetSessionId: i.targetSessionId },
      );
      return;
    }
    for (const entry of entries) {
      const target = p.join(dst.path, entry);
      yield* existsNoFollow(fs, target).pipe(
        Effect.flatMap((ex) =>
          ex ? Effect.void : copyTree(fs, p, p.join(src.path, entry), target, entry),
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

export const withAntigravityForkArtifacts =
  (
    runtime: Pick<AcpSessionRuntime.AcpSessionRuntime["Service"], "forkSession">,
    opts: AntigravityForkArtifactsOptions,
  ): AcpSessionRuntime.AcpSessionRuntime["Service"]["forkSession"] =>
  (sessionId, forkOptions, meta) =>
    runtime.forkSession(sessionId, forkOptions, meta).pipe(
      Effect.tap((forked) =>
        opts.profileDirectory === undefined
          ? Effect.void
          : copyAntigravitySessionArtifacts({
              profileDirectory: opts.profileDirectory,
              sourceSessionId: sessionId,
              targetSessionId: forked.sessionId,
            }).pipe(
              Effect.provideService(FileSystem.FileSystem, opts.fileSystem),
              Effect.provideService(Path.Path, opts.path),
            ),
      ),
    );
