// oxlint-disable effecttsgo/node-builtin-import -- Uses real git repositories and linked git worktrees to verify exclude hygiene.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  SAP_WORKTREE_SKILL_CONTENT,
  SAP_WORKTREE_SKILL_MARKER,
  materializeSapWorktreeSkill,
} from "./skillMaterializer.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];

const makeDir = (prefix: string): string => {
  const dir = makeTestTempDir(prefix);
  tempDirs.push(dir);
  return dir;
};

const runGit = (cwd: string, args: ReadonlyArray<string>): string =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const initGitRepo = (dir: string): void => {
  runGit(dir, ["init", "-b", "main"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(dir, ".gitignore"), "node_modules/\n", "utf8");
  NodeFS.writeFileSync(NodePath.join(dir, "README.md"), "# Test Repo\n", "utf8");
  runGit(dir, ["add", "."]);
  runGit(dir, ["commit", "-m", "initial"]);
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SAP ADE $sap-worktree skill materializer", () => {
  it("stays in sync with skills/sap-worktree/SKILL.md and encodes the batch-first policy", () => {
    const sourcePath = NodeURL.fileURLToPath(
      new URL("../skills/sap-worktree/SKILL.md", import.meta.url),
    );
    const sourceMarkdown = NodeFS.readFileSync(sourcePath, "utf8").replace(/\r\n/g, "\n");
    expect(SAP_WORKTREE_SKILL_CONTENT).toBe(sourceMarkdown);
    expect(sourceMarkdown).toContain(SAP_WORKTREE_SKILL_MARKER);
    expect(SAP_WORKTREE_SKILL_MARKER).toBe("<!-- sap-ade-managed-skill: v7 -->");
    expect(sourceMarkdown).toContain("sap_context_pack");
    expect(sourceMarkdown).toContain(".sap-ade/refs/");
    expect(sourceMarkdown).toContain("commit: false");
    expect(sourceMarkdown).toContain("Batch-first");
    expect(sourceMarkdown).toContain("sap_pr_commit");
    expect(sourceMarkdown).toContain("sap_pr_status");
    expect(sourceMarkdown).toContain("sap_pr_update");
    expect(sourceMarkdown).toContain("sap_pr_reply");
    expect(sourceMarkdown).toContain("sap_pr_close");
    expect(sourceMarkdown).toContain("createNew");
    expect(sourceMarkdown).toContain("dependsOn");
    expect(sourceMarkdown).toContain("$INHERIT_PARENT_TRANSPORT");
    expect(sourceMarkdown).toContain("prWritingStyle");
    expect(sourceMarkdown).toContain("sap://pr/");
    expect(sourceMarkdown).toContain("ADR-0003");
    expect(sourceMarkdown).toContain("sap_pr_merge` does not exist");
    expect(sourceMarkdown).toContain("deprecated alias");
    expect(sourceMarkdown).toContain("sap_propose_publish_batch");
    expect(sourceMarkdown).toContain("createTransport");
    expect(sourceMarkdown).toContain("$NEW_TRANSPORT");
    expect(sourceMarkdown).toContain("sap_create_transport");
    expect(sourceMarkdown).toContain("sap_write_class_part");
    expect(sourceMarkdown).toContain("sap_activate");
    expect(sourceMarkdown).toContain("Partial resume");
    expect(sourceMarkdown).not.toMatch(/\bQAS\b/);
  });

  it("materializes SKILL.md in a standard git repo while keeping git status empty and .gitignore untouched", async () => {
    const repoDir = makeDir("sap-ade-skill-repo-");
    initGitRepo(repoDir);

    const first = await materializeSapWorktreeSkill(repoDir);
    expect(first.materialized).toBe(true);
    expect(first.skillPath).toBe(
      NodePath.join(repoDir, ".agents", "skills", "sap-worktree", "SKILL.md"),
    );
    expect(NodeFS.readFileSync(first.skillPath, "utf8")).toBe(SAP_WORKTREE_SKILL_CONTENT);
    expect(NodeFS.readFileSync(first.skillPath, "utf8")).toContain(SAP_WORKTREE_SKILL_MARKER);

    // .gitignore must remain untouched and git status must stay 100% clean.
    expect(NodeFS.readFileSync(NodePath.join(repoDir, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

    // Idempotent on second run and does not duplicate info/exclude entries.
    const second = await materializeSapWorktreeSkill(repoDir);
    expect(second.materialized).toBe(false);
    const excludeLines = NodeFS.readFileSync(
      NodePath.join(repoDir, ".git", "info", "exclude"),
      "utf8",
    )
      .split(/\r?\n/)
      .filter((line) => line.trim() === ".agents/skills/sap-worktree/");
    expect(excludeLines).toHaveLength(1);
  });

  it("keeps git status empty in a linked git worktree via $GIT_COMMON_DIR/info/exclude", async () => {
    const repoDir = makeDir("sap-ade-skill-main-");
    initGitRepo(repoDir);
    const worktreeDir = NodePath.join(makeDir("sap-ade-skill-wt-parent-"), "wt-feature");
    runGit(repoDir, ["worktree", "add", "-b", "sap/lt-1234", worktreeDir]);

    const result = await materializeSapWorktreeSkill(worktreeDir);
    expect(result.materialized).toBe(true);
    expect(NodeFS.existsSync(result.skillPath)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(worktreeDir, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(worktreeDir, ["status", "--porcelain"])).toBe("");
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
  });

  it("upgrades an older managed SKILL.md version in place", async () => {
    const repoDir = makeDir("sap-ade-skill-upgrade-");
    initGitRepo(repoDir);
    const skillPath = NodePath.join(repoDir, ".agents", "skills", "sap-worktree", "SKILL.md");
    NodeFS.mkdirSync(NodePath.dirname(skillPath), { recursive: true });
    NodeFS.writeFileSync(
      skillPath,
      "---\nname: sap-worktree\n---\n<!-- sap-ade-managed-skill: v1 -->\n# Old\n",
      "utf8",
    );

    const result = await materializeSapWorktreeSkill(repoDir);
    expect(result.materialized).toBe(true);
    expect(NodeFS.readFileSync(skillPath, "utf8")).toBe(SAP_WORKTREE_SKILL_CONTENT);
    expect(NodeFS.readFileSync(skillPath, "utf8")).toContain(SAP_WORKTREE_SKILL_MARKER);
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
  });

  it("preserves user-customized SKILL.md files that lack the managed marker", async () => {
    const repoDir = makeDir("sap-ade-skill-custom-");
    initGitRepo(repoDir);
    const skillPath = NodePath.join(repoDir, ".agents", "skills", "sap-worktree", "SKILL.md");
    NodeFS.mkdirSync(NodePath.dirname(skillPath), { recursive: true });
    const customContent = "---\nname: sap-worktree\n---\n# Custom team instructions\n";
    NodeFS.writeFileSync(skillPath, customContent, "utf8");

    const result = await materializeSapWorktreeSkill(repoDir);
    expect(result.materialized).toBe(false);
    expect(NodeFS.readFileSync(skillPath, "utf8")).toBe(customContent);
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
  });
});
