// oxlint-disable effecttsgo/node-builtin-import -- Uses real git repositories and linked git worktrees to verify exclude hygiene.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterEach, describe, expect, it } from "@effect/vitest";

import {
  ABAP_CODING_SKILL_BUNDLE_SHA256,
  ABAP_CODING_SKILL_FILES,
  ABAP_CODING_SKILL_VERSION,
  SAP_WORKTREE_SKILL_CONTENT,
  SAP_WORKTREE_SKILL_MARKER,
  isManagedSkillFile,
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

const listRelativeFiles = (rootDir: string): Array<string> => {
  const results: Array<string> = [];
  const walk = (currentDir: string): void => {
    for (const entry of NodeFS.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = NodePath.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(NodePath.relative(rootDir, fullPath).split(NodePath.sep).join("/"));
      }
    }
  };
  walk(rootDir);
  return results.sort();
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      NodeFS.chmodSync(dir, 0o755);
    } catch {
      // Ignore chmod cleanup errors.
    }
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

describe("SAP ADE managed skills materializer", () => {
  it("stays in sync with skills/sap-worktree/SKILL.md and abap-coding SSOT bundle", () => {
    const sourcePath = NodeURL.fileURLToPath(
      new URL("../skills/sap-worktree/SKILL.md", import.meta.url),
    );
    const sourceMarkdown = NodeFS.readFileSync(sourcePath, "utf8").replace(/\r\n/g, "\n");
    expect(SAP_WORKTREE_SKILL_CONTENT).toBe(sourceMarkdown);
    expect(sourceMarkdown).toContain(SAP_WORKTREE_SKILL_MARKER);
    expect(SAP_WORKTREE_SKILL_MARKER).toBe("<!-- sap-ade-managed-skill: v8 -->");
    expect(sourceMarkdown).toContain(
      "[`.agents/skills/abap-coding/SKILL.md`](../abap-coding/SKILL.md)",
    );
    expect(sourceMarkdown).not.toContain("](.agents/skills/abap-coding/SKILL.md)");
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
    expect(sourceMarkdown).toContain("SAP Worktree -> Publication -> Pending");
    expect(sourceMarkdown).toContain("link_pull_request");
    expect(sourceMarkdown).toContain(
      "Never call `sap_propose_publish_batch` on top of an open SAP PR",
    );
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
    expect(sourceMarkdown).not.toMatch(new RegExp(`\\b${["Q", "AS"].join("")}\\b`));

    expect(ABAP_CODING_SKILL_VERSION.length).toBeGreaterThan(0);
    expect(ABAP_CODING_SKILL_BUNDLE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    const abapKeys = Object.keys(ABAP_CODING_SKILL_FILES);
    expect(abapKeys).toHaveLength(9);
    expect(abapKeys[0]).toBe("SKILL.md");
    const skillMd = ABAP_CODING_SKILL_FILES["SKILL.md"]!;
    expect(skillMd.startsWith("---\n")).toBe(true);
    expect(isManagedSkillFile(skillMd)).toBe(true);
    const closingIdx = skillMd.indexOf("\n---\n");
    expect(closingIdx).toBeGreaterThan(0);
    const afterClosing = skillMd.slice(closingIdx + "\n---\n".length);
    expect(afterClosing).toMatch(
      /^\n<!-- sap-ade-managed-skill: abap-coding sha256=[0-9a-f]{12} -->\n\n/,
    );
    for (const refKey of abapKeys.slice(1)) {
      expect(refKey).toMatch(/^references\/[^/]+\.md$/);
      const refContent = ABAP_CODING_SKILL_FILES[refKey]!;
      expect(refContent).toMatch(
        /^<!-- sap-ade-managed-skill: abap-coding sha256=[0-9a-f]{12} -->\n\n/,
      );
      expect(isManagedSkillFile(refContent)).toBe(true);
    }
  });

  it("materializes both managed skills in a standard git repo while keeping git status empty and .gitignore untouched", async () => {
    const repoDir = makeDir("sap-ade-skill-repo-");
    initGitRepo(repoDir);

    const first = await materializeSapWorktreeSkill(repoDir);
    const expectedWorktreePath = NodePath.join(
      repoDir,
      ".agents",
      "skills",
      "sap-worktree",
      "SKILL.md",
    );
    const expectedAbapPath = NodePath.join(repoDir, ".agents", "skills", "abap-coding", "SKILL.md");

    expect(first).toEqual({
      materialized: true,
      skillPath: expectedWorktreePath,
      skills: {
        "sap-worktree": { status: "created", path: expectedWorktreePath },
        "abap-coding": { status: "created", path: expectedAbapPath },
      },
    });
    expect(NodeFS.readFileSync(expectedWorktreePath, "utf8")).toBe(SAP_WORKTREE_SKILL_CONTENT);
    expect(NodeFS.readFileSync(expectedAbapPath, "utf8")).toBe(ABAP_CODING_SKILL_FILES["SKILL.md"]);

    const abapDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding");
    expect(listRelativeFiles(abapDir)).toEqual(Object.keys(ABAP_CODING_SKILL_FILES).sort());

    expect(NodeFS.readFileSync(NodePath.join(repoDir, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

    // Idempotent on second run: 0 writes (same inode + mtimeMs) and no duplicate exclude entries.
    const statWorktreeBefore = NodeFS.statSync(expectedWorktreePath);
    const statAbapBefore = NodeFS.statSync(expectedAbapPath);
    const statNamingBefore = NodeFS.statSync(NodePath.join(abapDir, "references", "naming.md"));

    const second = await materializeSapWorktreeSkill(repoDir);
    expect(second).toEqual({
      materialized: false,
      skillPath: expectedWorktreePath,
      skills: {
        "sap-worktree": { status: "unchanged", path: expectedWorktreePath },
        "abap-coding": { status: "unchanged", path: expectedAbapPath },
      },
    });
    expect(NodeFS.statSync(expectedWorktreePath).ino).toBe(statWorktreeBefore.ino);
    expect(NodeFS.statSync(expectedWorktreePath).mtimeMs).toBe(statWorktreeBefore.mtimeMs);
    expect(NodeFS.statSync(expectedAbapPath).ino).toBe(statAbapBefore.ino);
    expect(NodeFS.statSync(expectedAbapPath).mtimeMs).toBe(statAbapBefore.mtimeMs);
    expect(NodeFS.statSync(NodePath.join(abapDir, "references", "naming.md")).ino).toBe(
      statNamingBefore.ino,
    );

    const excludeLines = NodeFS.readFileSync(
      NodePath.join(repoDir, ".git", "info", "exclude"),
      "utf8",
    )
      .split(/\r?\n/)
      .map((line) => line.trim());
    expect(excludeLines.filter((line) => line === ".agents/skills/sap-worktree/")).toHaveLength(1);
    expect(excludeLines.filter((line) => line === ".agents/skills/abap-coding/")).toHaveLength(1);
  });

  it("keeps git status empty in a linked git worktree via $GIT_COMMON_DIR/info/exclude", async () => {
    const repoDir = makeDir("sap-ade-skill-main-");
    initGitRepo(repoDir);
    const worktreeDir = NodePath.join(makeDir("sap-ade-skill-wt-parent-"), "wt-feature");
    runGit(repoDir, ["worktree", "add", "-b", "sap/lt-1234", worktreeDir]);

    const result = await materializeSapWorktreeSkill(worktreeDir);
    expect(result.materialized).toBe(true);
    expect(result.skills["sap-worktree"].status).toBe("created");
    expect(result.skills["abap-coding"].status).toBe("created");
    expect(NodeFS.existsSync(result.skillPath)).toBe(true);
    expect(NodeFS.existsSync(result.skills["abap-coding"].path)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(worktreeDir, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(worktreeDir, ["status", "--porcelain"])).toBe("");
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
  });

  it("upgrades older managed sap-worktree v1/v7 SKILL.md versions in place to v8", async () => {
    for (const oldVersion of ["v1", "v7"]) {
      const repoDir = makeDir(`sap-ade-skill-upgrade-${oldVersion}-`);
      initGitRepo(repoDir);
      const skillPath = NodePath.join(repoDir, ".agents", "skills", "sap-worktree", "SKILL.md");
      NodeFS.mkdirSync(NodePath.dirname(skillPath), { recursive: true });
      NodeFS.writeFileSync(
        skillPath,
        `---\nname: sap-worktree\n---\n<!-- sap-ade-managed-skill: ${oldVersion} -->\n# Old\n`,
        "utf8",
      );

      const result = await materializeSapWorktreeSkill(repoDir);
      expect(result.materialized).toBe(true);
      expect(result.skills["sap-worktree"].status).toBe("updated");
      expect(result.skills["abap-coding"].status).toBe("created");
      expect(NodeFS.readFileSync(skillPath, "utf8")).toBe(SAP_WORKTREE_SKILL_CONTENT);
      expect(NodeFS.readFileSync(skillPath, "utf8")).toContain(
        "<!-- sap-ade-managed-skill: v8 -->",
      );
      expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
    }
  });

  it("preserves user-customized sap-worktree SKILL.md and still materializes abap-coding", async () => {
    const repoDir = makeDir("sap-ade-skill-custom-");
    initGitRepo(repoDir);
    const skillPath = NodePath.join(repoDir, ".agents", "skills", "sap-worktree", "SKILL.md");
    NodeFS.mkdirSync(NodePath.dirname(skillPath), { recursive: true });
    const customContent = "---\nname: sap-worktree\n---\n# Custom team instructions\n";
    NodeFS.writeFileSync(skillPath, customContent, "utf8");

    const result = await materializeSapWorktreeSkill(repoDir);
    expect(result.materialized).toBe(true);
    expect(result.skills["sap-worktree"].status).toBe("skipped_custom");
    expect(result.skills["abap-coding"].status).toBe("created");
    expect(NodeFS.readFileSync(skillPath, "utf8")).toBe(customContent);
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

    // Second run is a clean no-op.
    const second = await materializeSapWorktreeSkill(repoDir);
    expect(second.materialized).toBe(false);
    expect(second.skills["sap-worktree"].status).toBe("skipped_custom");
    expect(second.skills["abap-coding"].status).toBe("unchanged");
  });

  it("skips the entire abap-coding directory when abap-coding/SKILL.md is user-customized", async () => {
    const repoDir = makeDir("sap-ade-abap-custom-");
    initGitRepo(repoDir);
    const abapDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding");
    const refsDir = NodePath.join(abapDir, "references");
    NodeFS.mkdirSync(refsDir, { recursive: true });
    const customSkillMd = "---\nname: abap-coding\n---\n\n# Team custom ABAP rules\n";
    const staleManagedRef = NodePath.join(refsDir, "formatting.md");
    NodeFS.writeFileSync(NodePath.join(abapDir, "SKILL.md"), customSkillMd, "utf8");
    NodeFS.writeFileSync(
      staleManagedRef,
      "<!-- sap-ade-managed-skill: abap-coding sha256=deadbeefcafe -->\n\n# Old formatting\n",
      "utf8",
    );

    const result = await materializeSapWorktreeSkill(repoDir);
    expect(result.skills["abap-coding"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(NodePath.join(abapDir, "SKILL.md"), "utf8")).toBe(customSkillMd);
    // Must not create new references or delete existing ones when SKILL.md is custom.
    expect(NodeFS.existsSync(staleManagedRef)).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(refsDir, "naming.md"))).toBe(false);
  });

  it("preserves custom reference files while cleaning up stale managed references", async () => {
    const repoDir = makeDir("sap-ade-abap-refs-");
    initGitRepo(repoDir);

    await materializeSapWorktreeSkill(repoDir);

    const abapDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding");
    const refsDir = NodePath.join(abapDir, "references");
    const customRefPath = NodePath.join(refsDir, "custom.md");
    const customNamingPath = NodePath.join(refsDir, "naming.md");
    const staleFormattingPath = NodePath.join(refsDir, "formatting.md");
    const staleLintingPath = NodePath.join(refsDir, "linting.md");
    const staleNestedPath = NodePath.join(refsDir, "legacy", "old.md");

    const customRefContent = "# Team custom reference\n";
    const customNamingContent = "# Team custom naming rules\n";
    NodeFS.writeFileSync(customRefPath, customRefContent, "utf8");
    NodeFS.writeFileSync(customNamingPath, customNamingContent, "utf8");
    NodeFS.writeFileSync(
      staleFormattingPath,
      "<!-- sap-ade-managed-skill: abap-coding sha256=111111111111 -->\n\n# Old formatting\n",
      "utf8",
    );
    NodeFS.writeFileSync(
      staleLintingPath,
      "<!-- sap-ade-managed-skill: abap-coding sha256=222222222222 -->\n\n# Old linting\n",
      "utf8",
    );
    NodeFS.mkdirSync(NodePath.dirname(staleNestedPath), { recursive: true });
    NodeFS.writeFileSync(
      staleNestedPath,
      "<!-- sap-ade-managed-skill: abap-coding sha256=333333333333 -->\n\n# Old nested\n",
      "utf8",
    );

    const result = await materializeSapWorktreeSkill(repoDir);
    expect(result.materialized).toBe(true);
    expect(result.skills["abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(customRefPath, "utf8")).toBe(customRefContent);
    expect(NodeFS.readFileSync(customNamingPath, "utf8")).toBe(customNamingContent);
    expect(NodeFS.existsSync(staleFormattingPath)).toBe(false);
    expect(NodeFS.existsSync(staleLintingPath)).toBe(false);
    expect(NodeFS.existsSync(staleNestedPath)).toBe(false);
  });

  it("does not treat markers quoted inside fenced code blocks or body text as managed files", async () => {
    const repoDir = makeDir("sap-ade-fenced-marker-");
    initGitRepo(repoDir);
    const abapSkillPath = NodePath.join(repoDir, ".agents", "skills", "abap-coding", "SKILL.md");
    NodeFS.mkdirSync(NodePath.dirname(abapSkillPath), { recursive: true });
    const fencedCustom = [
      "---",
      "name: abap-coding",
      "---",
      "",
      "# Custom Guide",
      "",
      "```markdown",
      "<!-- sap-ade-managed-skill: abap-coding sha256=1234567890ab -->",
      "```",
      "",
    ].join("\n");
    NodeFS.writeFileSync(abapSkillPath, fencedCustom, "utf8");

    expect(isManagedSkillFile(fencedCustom)).toBe(false);
    expect(isManagedSkillFile("# Body first\n<!-- sap-ade-managed-skill: v8 -->\n")).toBe(false);
    expect(isManagedSkillFile("<!-- sap-ade-managed-skill: v8 --> extra -->\n")).toBe(false);
    expect(isManagedSkillFile("")).toBe(false);

    const result = await materializeSapWorktreeSkill(repoDir);
    expect(result.skills["abap-coding"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(abapSkillPath, "utf8")).toBe(fencedCustom);
  });

  it("restores deleted references, self-heals truncated managed files, and preserves empty files", async () => {
    const repoDir = makeDir("sap-ade-heal-");
    initGitRepo(repoDir);
    await materializeSapWorktreeSkill(repoDir);

    const abapDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding");
    const namingPath = NodePath.join(abapDir, "references", "naming.md");
    const controlFlowPath = NodePath.join(abapDir, "references", "control-flow.md");

    // 1. Delete one reference file -> restored with status "updated".
    NodeFS.unlinkSync(namingPath);
    const afterDelete = await materializeSapWorktreeSkill(repoDir);
    expect(afterDelete.materialized).toBe(true);
    expect(afterDelete.skills["abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(namingPath, "utf8")).toBe(
      ABAP_CODING_SKILL_FILES["references/naming.md"],
    );

    // 2. Delete entire references/ directory -> restored with status "updated".
    NodeFS.rmSync(NodePath.join(abapDir, "references"), { recursive: true, force: true });
    const afterDirDelete = await materializeSapWorktreeSkill(repoDir);
    expect(afterDirDelete.materialized).toBe(true);
    expect(afterDirDelete.skills["abap-coding"].status).toBe("updated");
    expect(listRelativeFiles(abapDir)).toEqual(Object.keys(ABAP_CODING_SKILL_FILES).sort());

    // 3. Truncated managed file (marker preserved) -> self-heals.
    NodeFS.writeFileSync(
      controlFlowPath,
      "<!-- sap-ade-managed-skill: abap-coding sha256=000000000000 -->\n\n# Truncated",
      "utf8",
    );
    const afterTruncate = await materializeSapWorktreeSkill(repoDir);
    expect(afterTruncate.materialized).toBe(true);
    expect(afterTruncate.skills["abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(controlFlowPath, "utf8")).toBe(
      ABAP_CODING_SKILL_FILES["references/control-flow.md"],
    );

    // 4. Empty SKILL.md ("") has no marker -> skipped_custom, never overwritten.
    NodeFS.writeFileSync(NodePath.join(abapDir, "SKILL.md"), "", "utf8");
    const afterEmpty = await materializeSapWorktreeSkill(repoDir);
    expect(afterEmpty.skills["abap-coding"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(NodePath.join(abapDir, "SKILL.md"), "utf8")).toBe("");
  });

  it("refuses live and dangling symlinks at every segment without modifying targets outside worktree", async () => {
    const outsideDir = makeDir("sap-ade-outside-");
    const outsideFile = NodePath.join(outsideDir, "secret.md");
    NodeFS.writeFileSync(outsideFile, "DO NOT TOUCH\n", "utf8");
    const danglingTarget = NodePath.join(outsideDir, "does-not-exist.md");

    // Case 1: .agents is a symlink to outsideDir.
    {
      const repoDir = makeDir("sap-ade-symlink-agents-");
      NodeFS.symlinkSync(outsideDir, NodePath.join(repoDir, ".agents"));
      const result = await materializeSapWorktreeSkill(repoDir);
      expect(result.materialized).toBe(false);
      expect(result.skills["sap-worktree"].status).toBe("skipped_unsafe");
      expect(result.skills["abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(outsideDir, "skills"))).toBe(false);
    }

    // Case 2: abap-coding dir is a dangling symlink -> sap-worktree still succeeds.
    {
      const repoDir = makeDir("sap-ade-symlink-abap-dir-");
      NodeFS.mkdirSync(NodePath.join(repoDir, ".agents", "skills"), { recursive: true });
      NodeFS.symlinkSync(
        NodePath.join(outsideDir, "nonexistent-dir"),
        NodePath.join(repoDir, ".agents", "skills", "abap-coding"),
      );
      const result = await materializeSapWorktreeSkill(repoDir);
      expect(result.skills["sap-worktree"].status).toBe("created");
      expect(result.skills["abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(outsideDir, "nonexistent-dir"))).toBe(false);
    }

    // Case 3: abap-coding/SKILL.md is a live symlink to outsideFile.
    {
      const repoDir = makeDir("sap-ade-symlink-skill-file-");
      const abapDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding");
      NodeFS.mkdirSync(abapDir, { recursive: true });
      NodeFS.symlinkSync(outsideFile, NodePath.join(abapDir, "SKILL.md"));
      const result = await materializeSapWorktreeSkill(repoDir);
      expect(result.skills["abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.readFileSync(outsideFile, "utf8")).toBe("DO NOT TOUCH\n");
    }

    // Case 4: abap-coding/references is a live symlink to outsideDir.
    {
      const repoDir = makeDir("sap-ade-symlink-refs-dir-");
      const abapDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding");
      NodeFS.mkdirSync(abapDir, { recursive: true });
      NodeFS.symlinkSync(outsideDir, NodePath.join(abapDir, "references"));
      const result = await materializeSapWorktreeSkill(repoDir);
      expect(result.skills["abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(outsideDir, "naming.md"))).toBe(false);
    }

    // Case 5: abap-coding/references/naming.md is a dangling symlink.
    {
      const repoDir = makeDir("sap-ade-symlink-naming-dangling-");
      const refsDir = NodePath.join(repoDir, ".agents", "skills", "abap-coding", "references");
      NodeFS.mkdirSync(refsDir, { recursive: true });
      NodeFS.symlinkSync(danglingTarget, NodePath.join(refsDir, "naming.md"));
      const result = await materializeSapWorktreeSkill(repoDir);
      expect(result.skills["abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(danglingTarget)).toBe(false);
    }
  });

  it("isolates abap-coding filesystem errors from sap-worktree and handles non-git & WSL UNC paths", async () => {
    // Directory instead of abap-coding/SKILL.md -> abap-coding errors, sap-worktree succeeds.
    const errDir = makeDir("sap-ade-isolated-error-");
    NodeFS.mkdirSync(NodePath.join(errDir, ".agents", "skills", "abap-coding", "SKILL.md"), {
      recursive: true,
    });
    const isolated = await materializeSapWorktreeSkill(errDir);
    expect(isolated.materialized).toBe(true);
    expect(isolated.skills["sap-worktree"].status).toBe("created");
    expect(isolated.skills["abap-coding"].status).toBe("error");

    // Precedence: error > skipped_unsafe when both occur in abap-coding/references/.
    const precDir = makeDir("sap-ade-precedence-");
    const precRefsDir = NodePath.join(precDir, ".agents", "skills", "abap-coding", "references");
    NodeFS.mkdirSync(NodePath.join(precRefsDir, "control-flow.md"), { recursive: true });
    NodeFS.symlinkSync(
      NodePath.join(makeDir("sap-ade-prec-out-"), "missing.md"),
      NodePath.join(precRefsDir, "naming.md"),
    );
    const precResult = await materializeSapWorktreeSkill(precDir);
    expect(precResult.skills["sap-worktree"].status).toBe("created");
    expect(precResult.skills["abap-coding"].status).toBe("error");

    // Non-git directory still materializes both skills cleanly.
    const nonGitDir = makeDir("sap-ade-non-git-");
    const nonGitResult = await materializeSapWorktreeSkill(nonGitDir);
    expect(nonGitResult.materialized).toBe(true);
    expect(nonGitResult.skills["sap-worktree"].status).toBe("created");
    expect(nonGitResult.skills["abap-coding"].status).toBe("created");

    // WSL UNC path is a clean early no-op.
    const wslResult = await materializeSapWorktreeSkill("\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt");
    expect(wslResult.materialized).toBe(false);
    expect(wslResult.skills["sap-worktree"].status).toBe("unchanged");
    expect(wslResult.skills["abap-coding"].status).toBe("unchanged");
  });
});
