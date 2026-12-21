// oxlint-disable effecttsgo/node-builtin-import -- Temporary git repository fixture for synchronous baseline commit tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { applySapCheckpointBaselines } from "./sapCheckpointBaseline.ts";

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

function initTempRepo(): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-git-baseline-"));
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "commit.gpgsign", "false"]);
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "init\n");
  runGit(dir, ["add", "README.md"]);
  runGit(dir, ["commit", "-m", "initial"]);
  return dir;
}

function writeFile(root: string, relPath: string, content: string): void {
  const fullPath = NodePath.join(root, relPath);
  NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
  NodeFS.writeFileSync(fullPath, content);
}

describe("sapCheckpointBaseline", () => {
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
});
