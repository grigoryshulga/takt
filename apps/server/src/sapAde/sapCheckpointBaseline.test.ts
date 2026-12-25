// oxlint-disable effecttsgo/node-builtin-import -- Temporary git repository fixture for synchronous baseline commit tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { CheckpointRef, CheckpointScopeId, RunId, ThreadId } from "@t3tools/contracts";
import { it } from "@effect/vitest";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { afterAll, beforeAll, describe, expect } from "vite-plus/test";

import {
  checkpointCapturedEvent,
  checkpointScopeCreatedEvent,
  checkpointStoreTestLayer,
  makeCheckpoint,
  makeCheckpointScope,
} from "../../testkit/CheckpointFixtures.ts";
import {
  makeRun,
  makeThread,
  runEvent,
  threadCreatedEvent,
} from "../../testkit/PersistenceFixtures.ts";
import * as ProviderReplayHarness from "../../testkit/ProviderReplayHarness.ts";
import * as CheckpointDiffQuery from "../checkpointing/CheckpointDiffQuery.ts";
import type * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  applySapCheckpointBaselines,
  hasSapAdeDir,
  resolveRetainedFiles,
  summarizeDiff,
} from "./sapCheckpointBaseline.ts";

function runGit(cwd: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv): string {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    env: env === undefined ? process.env : { ...process.env, ...env },
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

let baseRepoTemplateDir: string | undefined;

function createBaseRepoTemplate(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-git-baseline-tpl-"));
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "commit.gpgsign", "false"]);
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "init\n");
  runGit(dir, ["add", "README.md"]);
  runGit(dir, ["commit", "-m", "initial"]);
  return dir;
}

function initTempRepo(): string {
  if (baseRepoTemplateDir === undefined) {
    baseRepoTemplateDir = createBaseRepoTemplate();
  }
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-git-baseline-"));
  NodeFS.cpSync(baseRepoTemplateDir, dir, { recursive: true });
  return dir;
}

function writeFile(root: string, relPath: string, content: string): void {
  const fullPath = NodePath.join(root, relPath);
  NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
  NodeFS.writeFileSync(fullPath, content);
}

describe("sapCheckpointBaseline", () => {
  beforeAll(() => {
    baseRepoTemplateDir = createBaseRepoTemplate();
  });

  afterAll(() => {
    if (baseRepoTemplateDir !== undefined) {
      NodeFS.rmSync(baseRepoTemplateDir, { recursive: true, force: true });
      baseRepoTemplateDir = undefined;
    }
  });
  it("re-baselines large sap_checkout commits so only agent edits remain", () => {
    const repo = initTempRepo();
    try {
      const h0 = runGit(repo, ["rev-parse", "HEAD"]);
      const largeLines = Array.from({ length: 8_000 }, (_, i) => `DATA lv_${i} TYPE i VALUE ${i}.`);
      const untouchedLines = Array.from({ length: 500 }, (_, i) => `CONSTANTS c_${i} VALUE ${i}.`);
      writeFile(repo, "src/zcl_demo.clas.abap", `${largeLines.join("\n")}\n`);
      writeFile(repo, "src/zcl_untouched.clas.abap", `${untouchedLines.join("\n")}\n`);
      runGit(repo, ["add", "src/zcl_demo.clas.abap", "src/zcl_untouched.clas.abap"]);
      runGit(repo, ["commit", "-m", "Выгружено из SAP: ZCL_DEMO"]);

      const editedLines = [...largeLines];
      editedLines[10] = "DATA lv_10 TYPE i VALUE 99999.";
      editedLines[4_000] = "DATA lv_4000 TYPE i VALUE 88888.";
      writeFile(repo, "src/zcl_demo.clas.abap", `${editedLines.join("\n")}\n`);
      writeFile(repo, "src/zcl_new.clas.abap", "CLASS zcl_new DEFINITION.\nENDCLASS.\n");
      runGit(repo, ["add", "src/zcl_demo.clas.abap", "src/zcl_new.clas.abap"]);
      runGit(repo, ["commit", "-m", "agent edits"]);
      const h2 = runGit(repo, ["rev-parse", "HEAD"]);

      const adjusted = applySapCheckpointBaselines(
        repo,
        [
          { path: ".sap-ade/context/spilled.json", additions: 500, deletions: 0 },
          { path: "src/zcl_demo.clas.abap", additions: 8_000, deletions: 0 },
          { path: "src/zcl_untouched.clas.abap", additions: 500, deletions: 0 },
          { path: "src/zcl_new.clas.abap", additions: 2, deletions: 0 },
        ],
        { fromCheckpointRef: h0, toCheckpointRef: h2 },
      );

      expect(adjusted).toEqual([
        { path: "src/zcl_demo.clas.abap", additions: 2, deletions: 2 },
        { path: "src/zcl_new.clas.abap", additions: 2, deletions: 0 },
      ]);
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("supports T3 checkpoint commits with uncommitted edits and ignores later live worktree edits", () => {
    const repo = initTempRepo();
    try {
      const h0 = runGit(repo, ["rev-parse", "HEAD"]);
      const fromTree = runGit(repo, ["rev-parse", `${h0}^{tree}`]);
      const fromCheckpoint = runGit(repo, [
        "commit-tree",
        fromTree,
        "-p",
        h0,
        "-m",
        "t3 checkpoint ref=refs/t3/checkpoints/from",
      ]);

      const largeLines = Array.from({ length: 1_000 }, (_, i) => `lv_${i} = ${i}.`);
      writeFile(repo, "src/zcl_demo.clas.abap", `${largeLines.join("\n")}\n`);
      runGit(repo, ["add", "src/zcl_demo.clas.abap"]);
      runGit(repo, ["commit", "-m", "Выгружено из SAP: ZCL_DEMO"]);
      const h1 = runGit(repo, ["rev-parse", "HEAD"]);

      // Agent edits 2 lines without committing, captured inside the checkpoint tree.
      const editedLines = [...largeLines];
      editedLines[0] = "lv_0 = 123.";
      editedLines[1] = "lv_1 = 456.";
      writeFile(repo, "src/zcl_demo.clas.abap", `${editedLines.join("\n")}\n`);
      const tempIndex = NodePath.join(repo, ".git", "temp-checkpoint-index");
      const indexEnv = { GIT_INDEX_FILE: tempIndex };
      runGit(repo, ["read-tree", h1], indexEnv);
      runGit(repo, ["add", "src/zcl_demo.clas.abap"], indexEnv);
      const toTree = runGit(repo, ["write-tree"], indexEnv);
      const toCheckpoint = runGit(repo, [
        "commit-tree",
        toTree,
        "-p",
        h1,
        "-m",
        "t3 checkpoint ref=refs/t3/checkpoints/to",
      ]);

      // Later unrelated edits in the live worktree must not affect historical diffing.
      writeFile(repo, "src/zcl_demo.clas.abap", "live worktree override\n");

      const adjusted = applySapCheckpointBaselines(
        repo,
        [{ path: "src/zcl_demo.clas.abap", additions: 1_000, deletions: 0 }],
        {
          fromCheckpointRef: fromCheckpoint,
          toCheckpointRef: toCheckpoint,
          historical: true,
        },
      );

      expect(adjusted).toEqual([{ path: "src/zcl_demo.clas.abap", additions: 2, deletions: 2 }]);
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("uses the latest SAP checkout commit when refreshed and fails open without checkout commits or unsafe refs", () => {
    const repo = initTempRepo();
    try {
      const h0 = runGit(repo, ["rev-parse", "HEAD"]);
      writeFile(repo, "src/plain.abap", "REPORT zplain.\n");
      runGit(repo, ["add", "src/plain.abap"]);
      runGit(repo, ["commit", "-m", "regular commit"]);
      const hPlain = runGit(repo, ["rev-parse", "HEAD"]);

      expect(
        applySapCheckpointBaselines(
          repo,
          [
            { path: ".sap-ade/state.json", additions: 10, deletions: 0 },
            { path: "src/plain.abap", additions: 1, deletions: 0 },
          ],
          { fromCheckpointRef: h0, toCheckpointRef: hPlain },
        ),
      ).toEqual([{ path: "src/plain.abap", additions: 1, deletions: 0 }]);

      writeFile(repo, "src/zcl_refreshed.clas.abap", "v1_a\nv1_b\nv1_c\n");
      runGit(repo, ["add", "src/zcl_refreshed.clas.abap"]);
      runGit(repo, ["commit", "-m", "Выгружено из SAP: ZCL_REFRESHED"]);

      writeFile(repo, "src/zcl_refreshed.clas.abap", "v2_a\nv2_b\nv2_c\nv2_d\n");
      runGit(repo, ["add", "src/zcl_refreshed.clas.abap"]);
      runGit(repo, ["commit", "-m", "Выгружено из SAP: ZCL_REFRESHED"]);

      writeFile(repo, "src/zcl_refreshed.clas.abap", "v2_a\nv2_b\nv2_c\nv2_d\nv2_agent\n");
      runGit(repo, ["add", "src/zcl_refreshed.clas.abap"]);
      runGit(repo, ["commit", "-m", "agent adds one line"]);
      const hEnd = runGit(repo, ["rev-parse", "HEAD"]);

      expect(
        applySapCheckpointBaselines(
          repo,
          [{ path: "src/zcl_refreshed.clas.abap", additions: 5, deletions: 0 }],
          { fromCheckpointRef: hPlain, toCheckpointRef: hEnd },
        ),
      ).toEqual([{ path: "src/zcl_refreshed.clas.abap", additions: 1, deletions: 0 }]);

      expect(
        applySapCheckpointBaselines(
          repo,
          [{ path: "src/zcl_refreshed.clas.abap", additions: 5, deletions: 0 }],
          { fromCheckpointRef: "--all", toCheckpointRef: hEnd },
        ),
      ).toEqual([{ path: "src/zcl_refreshed.clas.abap", additions: 5, deletions: 0 }]);

      // Subdirectory cwd and glob-like filename still match via :(top,literal) pathspecs.
      const subCwd = NodePath.join(repo, "apps", "nested");
      NodeFS.mkdirSync(subCwd, { recursive: true });
      const baseGlob = "a\nb\nc\n";
      writeFile(repo, "src/zcl_[demo].clas.abap", baseGlob);
      runGit(repo, ["add", "src/zcl_[demo].clas.abap"]);
      runGit(repo, ["commit", "-m", "Выгружено из SAP: ZCL_GLOB"]);
      writeFile(repo, "src/zcl_[demo].clas.abap", "a\nb-edited\nc\nd\n");
      runGit(repo, ["add", "src/zcl_[demo].clas.abap"]);
      runGit(repo, ["commit", "-m", "edit glob filename"]);
      const hGlobEnd = runGit(repo, ["rev-parse", "HEAD"]);

      expect(
        applySapCheckpointBaselines(
          subCwd,
          [{ path: "src/zcl_[demo].clas.abap", additions: 4, deletions: 0 }],
          { fromCheckpointRef: hEnd, toCheckpointRef: hGlobEnd },
        ),
      ).toEqual([{ path: "src/zcl_[demo].clas.abap", additions: 2, deletions: 1 }]);
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("keeps online query retained files and persisted summaries in parity", () => {
    const repo = initTempRepo();
    try {
      const h0 = runGit(repo, ["rev-parse", "HEAD"]);
      const largeLines = Array.from({ length: 1_000 }, (_, i) => `DATA lv_${i} TYPE i VALUE ${i}.`);
      const untouchedLines = Array.from({ length: 500 }, (_, i) => `CONSTANTS c_${i} VALUE ${i}.`);
      writeFile(repo, "src/zcl_demo.clas.abap", `${largeLines.join("\n")}\n`);
      writeFile(repo, "src/zcl_untouched.clas.abap", `${untouchedLines.join("\n")}\n`);
      runGit(repo, ["add", "src/zcl_demo.clas.abap", "src/zcl_untouched.clas.abap"]);
      runGit(repo, ["commit", "-m", "Выгружено из SAP: ZCL_DEMO"]);

      const editedLines = [...largeLines];
      editedLines[10] = "DATA lv_10 TYPE i VALUE 99999.";
      editedLines[400] = "DATA lv_400 TYPE i VALUE 88888.";
      writeFile(repo, "src/zcl_demo.clas.abap", `${editedLines.join("\n")}\n`);
      writeFile(repo, "src/zcl_new.clas.abap", "CLASS zcl_new DEFINITION.\nENDCLASS.\n");
      runGit(repo, ["add", "src/zcl_demo.clas.abap", "src/zcl_new.clas.abap"]);
      runGit(repo, ["commit", "-m", "agent edits"]);
      const h2 = runGit(repo, ["rev-parse", "HEAD"]);

      const files = [
        { path: ".sap-ade/context/spilled.json", additions: 500, deletions: 0 },
        { path: "src/zcl_demo.clas.abap", additions: 1_000, deletions: 0 },
        { path: "src/zcl_new.clas.abap", additions: 2, deletions: 0 },
        { path: "src/zcl_untouched.clas.abap", additions: 500, deletions: 0 },
        { path: "upstream.ts", additions: 10, deletions: 0 },
      ];
      const numstat = files
        .map((file) => `${file.additions}\t${file.deletions}\t${file.path}\0`)
        .join("");
      const authoredPaths = new Set([
        ".sap-ade/context/spilled.json",
        "src/zcl_demo.clas.abap",
        "src/zcl_new.clas.abap",
        "src/zcl_untouched.clas.abap",
      ]);
      const comparison = { cwd: repo, fromCheckpointRef: h0, toCheckpointRef: h2 };

      const retained = resolveRetainedFiles(comparison, files, authoredPaths);
      const summary = summarizeDiff(comparison, numstat, authoredPaths);
      expect(retained).toEqual([
        { path: "src/zcl_demo.clas.abap", additions: 2, deletions: 2 },
        { path: "src/zcl_new.clas.abap", additions: 2, deletions: 0 },
      ]);
      expect(summary).toEqual(
        (retained ?? []).map((file) => ({
          path: file.path,
          kind: "modified",
          additions: file.additions,
          deletions: file.deletions,
        })),
      );

      // Equal-length re-baseline must return adjusted counts instead of null.
      const singleFile = [{ path: "src/zcl_demo.clas.abap", additions: 1_000, deletions: 0 }];
      const singleNumstat = "1000\t0\tsrc/zcl_demo.clas.abap\0";
      expect(
        resolveRetainedFiles(comparison, singleFile, new Set(["src/zcl_demo.clas.abap"])),
      ).toEqual([{ path: "src/zcl_demo.clas.abap", additions: 2, deletions: 2 }]);
      expect(summarizeDiff(comparison, singleNumstat, new Set(["src/zcl_demo.clas.abap"]))).toEqual(
        [{ path: "src/zcl_demo.clas.abap", kind: "modified", additions: 2, deletions: 2 }],
      );

      // Invalid ref / missing baseline fails open with parity.
      const invalidComparison = { cwd: repo, fromCheckpointRef: "--all", toCheckpointRef: h2 };
      expect(resolveRetainedFiles(invalidComparison, singleFile, null)).toBeNull();
      expect(summarizeDiff(invalidComparison, singleNumstat, null)).toEqual([
        { path: "src/zcl_demo.clas.abap", kind: "modified", additions: 1_000, deletions: 0 },
      ]);

      // Without SAP checkout commits: no imports -> null vs unchanged summary; with import -> filtered parity.
      writeFile(repo, "src/plain.abap", "REPORT zplain.\n");
      runGit(repo, ["add", "src/plain.abap"]);
      runGit(repo, ["commit", "-m", "plain commit"]);
      const hPlain = runGit(repo, ["rev-parse", "HEAD"]);
      const plainComparison = { cwd: repo, fromCheckpointRef: h2, toCheckpointRef: hPlain };
      const plainFiles = [{ path: "src/plain.abap", additions: 1, deletions: 0 }];
      const plainNumstat = "1\t0\tsrc/plain.abap\0";
      expect(
        resolveRetainedFiles(plainComparison, plainFiles, new Set(["src/plain.abap"])),
      ).toBeNull();
      expect(summarizeDiff(plainComparison, plainNumstat, new Set(["src/plain.abap"]))).toEqual([
        { path: "src/plain.abap", kind: "modified", additions: 1, deletions: 0 },
      ]);

      const withImport = [...plainFiles, { path: "upstream.ts", additions: 3, deletions: 0 }];
      const withImportNumstat = withImport
        .map((file) => `${file.additions}\t${file.deletions}\t${file.path}\0`)
        .join("");
      expect(
        resolveRetainedFiles(plainComparison, withImport, new Set(["src/plain.abap"])),
      ).toEqual(plainFiles);
      expect(
        summarizeDiff(plainComparison, withImportNumstat, new Set(["src/plain.abap"])),
      ).toEqual([{ path: "src/plain.abap", kind: "modified", additions: 1, deletions: 0 }]);
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });

  it.live(
    "makes zero extra git queries for non-SAP projects and still strips .sap-ade for SAP workspaces",
    () => {
      const nonSapDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-non-sap-"));
      const sapDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-sap-ws-"));
      const fakeBin = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-fake-git-"));
      const gitLogPath = NodePath.join(fakeBin, "git-calls.log");
      NodeFS.mkdirSync(NodePath.join(sapDir, ".sap-ade"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(fakeBin, "git"),
        `#!/bin/sh\necho "$*" >> "${gitLogPath}"\nexit 1\n`,
        { mode: 0o755 },
      );
      const originalPath = process.env.PATH ?? "";
      const prependFakeGitToPath = () => {
        process.env.PATH = `${fakeBin}${NodePath.delimiter}${originalPath}`;
      };
      const restorePath = () => {
        process.env.PATH = originalPath;
      };

      const readGitCalls = () =>
        NodeFS.existsSync(gitLogPath)
          ? NodeFS.readFileSync(gitLogPath, "utf8").split("\n").filter(Boolean)
          : [];

      const runQueryForCwd = (cwd: string, numstatOutput: string, interceptGit = false) =>
        Effect.gen(function* () {
          const now = DateTime.makeUnsafe("2026-09-08T12:00:00.000Z");
          const threadId = ThreadId.make("thread:sap-baseline-query");
          const runId = RunId.make("run:sap-baseline-query:1");
          const scopeId = CheckpointScopeId.make("scope:sap-baseline-query:1");
          const calls: Array<CheckpointStore.DiffCheckpointsInput> = [];

          const databaseLayer = SqlitePersistence.layerMemory;
          const runtimeLayer = ProviderReplayHarness.layerWithRegistry(
            { name: "sap-baseline-query" },
            ProviderAdapterRegistry.layerFromAdapters([]),
            { databaseLayer, runEffectWorker: false },
          );
          const baseLayer = Layer.mergeAll(
            databaseLayer,
            runtimeLayer,
            IdAllocator.layer,
            ThreadManagement.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  runtimeLayer,
                  CommandReceiptStore.layer,
                  ServerSettings.layerTest({}),
                ),
              ),
              Layer.provide(databaseLayer),
            ),
          ).pipe(Layer.provideMerge(Layer.mergeAll(NodeCrypto.layer, NodeServices.layer)));
          const layer = Layer.merge(
            baseLayer,
            CheckpointDiffQuery.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  baseLayer,
                  checkpointStoreTestLayer({
                    listAuthoredPaths: () => Effect.succeed(null),
                    diffCheckpoints: (input) =>
                      Effect.sync(() => {
                        calls.push(input);
                        return input.format === "numstat" ? numstatOutput : "patch";
                      }),
                  }),
                ),
              ),
            ),
          );

          yield* Effect.gen(function* () {
            const projections = yield* ProjectionStore.ProjectionStoreV2;
            yield* projections.apply(threadCreatedEvent("seed:thread", makeThread(threadId, now)));
            yield* projections.apply(
              runEvent("seed:run", "run.updated", makeRun(threadId, runId, now, { ordinal: 1 })),
            );
            yield* projections.apply(
              checkpointScopeCreatedEvent(
                "seed:scope",
                makeCheckpointScope(threadId, scopeId, now, { runId, cwd }),
              ),
            );
            yield* projections.apply(
              checkpointCapturedEvent(
                "seed:checkpoint",
                makeCheckpoint(threadId, scopeId, 1, now, {
                  runId,
                  appRunOrdinal: 1,
                  ref: CheckpointRef.make("refs/t3/test/to"),
                }),
              ),
            );

            const query = yield* CheckpointDiffQuery.CheckpointDiffQuery;
            if (interceptGit) {
              prependFakeGitToPath();
            }
            yield* query
              .getTurnDiff({ threadId, fromTurnCount: 0, toTurnCount: 1 })
              .pipe(Effect.ensuring(Effect.sync(restorePath)));
          }).pipe(Effect.provide(layer));

          return calls;
        });

      return Effect.gen(function* () {
        expect(hasSapAdeDir(nonSapDir)).toBe(false);
        expect(hasSapAdeDir(sapDir)).toBe(true);

        prependFakeGitToPath();
        // Confirm the fake git binary intercepts baseline lookups so 0 calls below is not vacuous.
        resolveRetainedFiles(
          { cwd: sapDir, fromCheckpointRef: "refs/a", toCheckpointRef: "refs/b" },
          [{ path: "src/zcl_demo.clas.abap", additions: 1, deletions: 0 }],
          null,
        );
        expect(readGitCalls().length).toBeGreaterThan(0);
        NodeFS.rmSync(gitLogPath, { force: true });

        expect(
          resolveRetainedFiles(
            { cwd: nonSapDir, fromCheckpointRef: "refs/a", toCheckpointRef: "refs/b" },
            [],
            null,
          ),
        ).toBeNull();
        restorePath();
        const nonSapCalls = yield* runQueryForCwd(nonSapDir, "5\t0\tsrc/app.ts\0", true);
        expect(nonSapCalls.filter((call) => call.format === "numstat")).toHaveLength(0);
        expect(nonSapCalls).toHaveLength(1);
        expect(nonSapCalls[0]?.filePaths).toBeUndefined();
        expect(readGitCalls()).toHaveLength(0);

        const sapCalls = yield* runQueryForCwd(
          sapDir,
          ["500\t0\t.sap-ade/context/spilled.json", "2\t0\tsrc/zcl_demo.clas.abap", ""].join("\0"),
        );
        expect(sapCalls.filter((call) => call.format === "numstat")).toHaveLength(1);
        const patchCall = sapCalls.find((call) => call.format !== "numstat");
        expect(patchCall?.filePaths).toEqual(["src/zcl_demo.clas.abap"]);
      }).pipe(
        Effect.ensuring(
          Effect.sync(() => {
            restorePath();
            NodeFS.rmSync(nonSapDir, { recursive: true, force: true });
            NodeFS.rmSync(sapDir, { recursive: true, force: true });
            NodeFS.rmSync(fakeBin, { recursive: true, force: true });
          }),
        ),
      );
    },
  );
});
