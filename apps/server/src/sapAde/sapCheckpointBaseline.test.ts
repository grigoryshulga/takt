// oxlint-disable effecttsgo/node-builtin-import -- Temporary git repository fixture for synchronous baseline commit tests.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import {
  applySapCheckpointBaselines,
  hasSapAdeDir,
  isSapAdeInternalPath,
  resolveRetainedFiles,
  summarizeDiff,
} from "./sapCheckpointBaseline.ts";

const runGit = (cwd: string, args: ReadonlyArray<string>) => {
  const r = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
};

describe("sapCheckpointBaseline", () => {
  it("detects .sap-ade directory and internal paths", () => {
    expect(isSapAdeInternalPath(".sap-ade/state.json")).toBe(true);
    expect(isSapAdeInternalPath("./.sap-ade/refs/a.abap")).toBe(true);
    expect(isSapAdeInternalPath("src/zcl.abap")).toBe(false);
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-sapdir-"));
    try {
      expect(hasSapAdeDir(dir)).toBe(false);
      NodeFS.mkdirSync(NodePath.join(dir, ".sap-ade"));
      expect(hasSapAdeDir(dir)).toBe(true);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("re-baselines checked-out ABAP files, hides unchanged checkouts, and keeps summarizeDiff/resolveRetainedFiles in parity", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-base-"));
    try {
      runGit(dir, ["init", "-b", "main"]);
      runGit(dir, ["config", "user.name", "Test"]);
      runGit(dir, ["config", "user.email", "t@e.com"]);
      runGit(dir, ["config", "commit.gpgsign", "false"]);
      NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "init\n");
      runGit(dir, ["add", "."]);
      runGit(dir, ["commit", "-m", "init"]);
      const startHead = runGit(dir, ["rev-parse", "HEAD"]);

      NodeFS.mkdirSync(NodePath.join(dir, "src"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(dir, "src/edited.abap"), "a\nb\nc\n");
      NodeFS.writeFileSync(NodePath.join(dir, "src/untouched.abap"), "x\ny\n");
      runGit(dir, ["add", "."]);
      runGit(dir, ["commit", "-m", "Выгружено из SAP: ZCL_DEMO"]);

      NodeFS.writeFileSync(NodePath.join(dir, "src/edited.abap"), "a\nb2\nc\n");
      runGit(dir, ["add", "."]);
      runGit(dir, ["commit", "-m", "edit"]);
      const endHead = runGit(dir, ["rev-parse", "HEAD"]);

      const input = [
        { path: ".sap-ade/meta.json", additions: 5, deletions: 0 },
        { path: "src/edited.abap", additions: 3, deletions: 0 },
        { path: "src/untouched.abap", additions: 2, deletions: 0 },
      ];
      const out = applySapCheckpointBaselines(dir, input, {
        startHead,
        endHead,
        toCheckpointRef: endHead,
      });
      expect(out).toEqual([{ path: "src/edited.abap", additions: 1, deletions: 1 }]);

      const comp = { cwd: dir, startHead, endHead, toCheckpointRef: endHead };
      expect(resolveRetainedFiles(comp, input, null)).toEqual(out);
      expect(
        summarizeDiff(
          comp,
          "5\t0\t.sap-ade/meta.json\x003\t0\tsrc/edited.abap\x002\t0\tsrc/untouched.abap\x00",
          null,
        ),
      ).toEqual([{ path: "src/edited.abap", kind: "modified", additions: 1, deletions: 1 }]);
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
