// oxlint-disable effecttsgo/node-builtin-import -- Uses real git repositories and linked git worktrees to verify exclude hygiene.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "@effect/vitest";

import {
  TAKT_ABAP_CODING_SKILL_BUNDLE_SHA256,
  TAKT_ABAP_CODING_SKILL_FILES,
  TAKT_ABAP_CODING_SKILL_VERSION,
  TAKT_WORKTREE_SKILL_CONTENT,
  TAKT_WORKTREE_SKILL_MARKER,
  isManagedSkillFile,
  materializeTaktWorktreeSkills,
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

let gitTemplateDir = "";

beforeAll(() => {
  gitTemplateDir = makeTestTempDir("takt-skill-git-template-");
  runGit(gitTemplateDir, ["init", "-b", "main"]);
  runGit(gitTemplateDir, ["config", "user.email", "test@example.com"]);
  runGit(gitTemplateDir, ["config", "user.name", "Test User"]);
  NodeFS.writeFileSync(NodePath.join(gitTemplateDir, ".gitignore"), "node_modules/\n", "utf8");
  NodeFS.writeFileSync(NodePath.join(gitTemplateDir, "README.md"), "# Test Repo\n", "utf8");
  runGit(gitTemplateDir, ["add", "."]);
  runGit(gitTemplateDir, ["commit", "-m", "initial"]);
});

afterAll(() => {
  if (gitTemplateDir) {
    NodeFS.rmSync(gitTemplateDir, { recursive: true, force: true });
  }
});

const initGitRepo = (dir: string): void => {
  NodeFS.cpSync(gitTemplateDir, dir, { recursive: true, force: true });
};

const writeFileAt = (filePath: string, content: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, content, "utf8");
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

const createLegacySapWorktreeSkill = (rootDir: string, version = "v8"): string => {
  const dir = NodePath.join(rootDir, ".agents", "skills", "sap-worktree");
  writeFileAt(
    NodePath.join(dir, "SKILL.md"),
    `---\nname: sap-worktree\n---\n\n<!-- sap-ade-managed-skill: ${version} -->\n\n# Old sap-worktree ${version}\n`,
  );
  return dir;
};

const createLegacyAbapCodingSkill = (rootDir: string): string => {
  const dir = NodePath.join(rootDir, ".agents", "skills", "abap-coding");
  writeFileAt(
    NodePath.join(dir, "SKILL.md"),
    "---\nname: abap-coding\n---\n\n<!-- sap-ade-managed-skill: abap-coding sha256=111111111111 -->\n\n# Old abap-coding\n",
  );
  for (const relPath of Object.keys(TAKT_ABAP_CODING_SKILL_FILES)) {
    if (relPath === "SKILL.md") continue;
    writeFileAt(
      NodePath.join(dir, ...relPath.split("/")),
      `<!-- sap-ade-managed-skill: abap-coding sha256=222222222222 -->\n\n# Old ${relPath}\n`,
    );
  }
  return dir;
};

const readExcludeLines = (excludePath: string): Array<string> =>
  NodeFS.readFileSync(excludePath, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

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

describe("Takt managed skills materializer", () => {
  it("stays in sync with skills/takt-worktree/SKILL.md and takt-abap-coding SSOT bundle", () => {
    const sourcePath = NodeURL.fileURLToPath(
      new URL("../skills/takt-worktree/SKILL.md", import.meta.url),
    );
    const sourceMarkdown = NodeFS.readFileSync(sourcePath, "utf8").replace(/\r\n/g, "\n");
    expect(TAKT_WORKTREE_SKILL_CONTENT).toBe(sourceMarkdown);
    expect(sourceMarkdown).toContain(TAKT_WORKTREE_SKILL_MARKER);
    expect(TAKT_WORKTREE_SKILL_MARKER).toBe("<!-- sap-ade-managed-skill: v11 -->");
    expect(sourceMarkdown).toContain("name: takt-worktree");
    expect(sourceMarkdown).toContain("1 task / 1 cohesive batch = 1 SAP PR");
    expect(sourceMarkdown).toContain("DEVC + DDIC + INTF + CLAS + CCAU + PROG");
    expect(sourceMarkdown).toContain("sap_pr_update");
    expect(sourceMarkdown).toContain("replaceSteps: true");
    expect(sourceMarkdown).toContain("{ tool, args, sourceFile }");
    expect(sourceMarkdown).not.toContain("DDIC -> classes -> report/tests");
    expect(sourceMarkdown).toContain(
      "[`.agents/skills/takt-abap-coding/SKILL.md`](../takt-abap-coding/SKILL.md)",
    );
    expect(sourceMarkdown).toContain("`skill://takt/takt-investigation`");
    expect(sourceMarkdown).not.toContain("](.agents/skills/abap-coding/SKILL.md)");
    expect(sourceMarkdown).not.toContain("skill://sap-ade/");
    expect(sourceMarkdown).toContain("sap_context_pack");
    expect(sourceMarkdown).toContain(".sap-ade/refs/");
    expect(sourceMarkdown).toContain("commit: false");
    expect(sourceMarkdown).toContain("sap_pr_commit");
    expect(sourceMarkdown).toContain("sap_pr_status");
    expect(sourceMarkdown).toContain("pull_request_respond");
    expect(sourceMarkdown).toContain("pull_request_update");
    expect(sourceMarkdown).toContain("createNew");
    expect(sourceMarkdown).toContain("dependsOn");
    expect(sourceMarkdown).toContain("$INHERIT_PARENT_TRANSPORT");
    expect(sourceMarkdown).toContain("prWritingStyle");
    expect(sourceMarkdown).toContain("sap://pr/");
    expect(sourceMarkdown).toContain("link_pull_request");
    expect(sourceMarkdown).toContain("ADR-0003");
    expect(sourceMarkdown).toContain("sap_pr_merge` does not exist");
    expect(sourceMarkdown).toContain("createTransport");
    expect(sourceMarkdown).toContain("Partial resume");
    expect(sourceMarkdown).not.toMatch(new RegExp(`\\b${["Q", "AS"].join("")}\\b`));

    expect(TAKT_ABAP_CODING_SKILL_VERSION.length).toBeGreaterThan(0);
    expect(TAKT_ABAP_CODING_SKILL_BUNDLE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    const abapKeys = Object.keys(TAKT_ABAP_CODING_SKILL_FILES);
    expect(abapKeys).toHaveLength(9);
    expect(abapKeys[0]).toBe("SKILL.md");
    const skillMd = TAKT_ABAP_CODING_SKILL_FILES["SKILL.md"]!;
    expect(skillMd.startsWith("---\nname: takt-abap-coding\n")).toBe(true);
    expect(isManagedSkillFile(skillMd)).toBe(true);
    const closingIdx = skillMd.indexOf("\n---\n");
    expect(closingIdx).toBeGreaterThan(0);
    const afterClosing = skillMd.slice(closingIdx + "\n---\n".length);
    expect(afterClosing).toMatch(
      /^\n<!-- sap-ade-managed-skill: takt-abap-coding sha256=[0-9a-f]{12} -->\n\n/,
    );
    for (const refKey of abapKeys.slice(1)) {
      expect(refKey).toMatch(/^references\/[^/]+\.md$/);
      const refContent = TAKT_ABAP_CODING_SKILL_FILES[refKey]!;
      expect(refContent).toMatch(
        /^<!-- sap-ade-managed-skill: takt-abap-coding sha256=[0-9a-f]{12} -->\n\n/,
      );
      expect(isManagedSkillFile(refContent)).toBe(true);
    }
  });

  it("case 1: materializes both managed takt skills in a clean main repo with absent legacy and clean git status", async () => {
    const repoDir = makeDir("takt-skill-repo-");
    initGitRepo(repoDir);

    const first = await materializeTaktWorktreeSkills(repoDir);
    const expectedWorktreePath = NodePath.join(
      repoDir,
      ".agents",
      "skills",
      "takt-worktree",
      "SKILL.md",
    );
    const expectedAbapPath = NodePath.join(
      repoDir,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );

    expect(first).toEqual({
      materialized: true,
      skillPath: expectedWorktreePath,
      skills: {
        "takt-worktree": { status: "created", path: expectedWorktreePath },
        "takt-abap-coding": { status: "created", path: expectedAbapPath },
      },
      migratedLegacy: { "sap-worktree": "absent", "abap-coding": "absent" },
    });
    expect(NodeFS.readFileSync(expectedWorktreePath, "utf8")).toBe(TAKT_WORKTREE_SKILL_CONTENT);
    expect(NodeFS.readFileSync(expectedAbapPath, "utf8")).toBe(
      TAKT_ABAP_CODING_SKILL_FILES["SKILL.md"],
    );

    const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
    expect(listRelativeFiles(abapDir)).toEqual(Object.keys(TAKT_ABAP_CODING_SKILL_FILES).sort());

    expect(NodeFS.readFileSync(NodePath.join(repoDir, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

    const excludeLines = readExcludeLines(NodePath.join(repoDir, ".git", "info", "exclude"));
    for (const entry of [
      ".agents/skills/takt-worktree/",
      ".agents/skills/takt-abap-coding/",
      ".agents/skills/sap-worktree/",
      ".agents/skills/abap-coding/",
    ]) {
      expect(excludeLines.filter((line) => line === entry)).toHaveLength(1);
    }
  });

  it("case 1b: keeps git status empty in a clean linked git worktree via $GIT_COMMON_DIR/info/exclude", async () => {
    const repoDir = makeDir("takt-skill-main-");
    initGitRepo(repoDir);
    const worktreeDir = NodePath.join(makeDir("takt-skill-wt-parent-"), "wt-feature");
    runGit(repoDir, ["worktree", "add", "-b", "sap/lt-1234", worktreeDir]);

    const result = await materializeTaktWorktreeSkills(worktreeDir);
    expect(result.materialized).toBe(true);
    expect(result.skills["takt-worktree"].status).toBe("created");
    expect(result.skills["takt-abap-coding"].status).toBe("created");
    expect(result.migratedLegacy).toEqual({
      "sap-worktree": "absent",
      "abap-coding": "absent",
    });
    expect(NodeFS.existsSync(result.skillPath)).toBe(true);
    expect(NodeFS.existsSync(result.skills["takt-abap-coding"].path)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(worktreeDir, ".gitignore"), "utf8")).toBe(
      "node_modules/\n",
    );
    expect(runGit(worktreeDir, ["status", "--porcelain"])).toBe("");
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
  });

  it("case 2: migrates legacy v1.3.2 sap-worktree v1/v7/v8 and abap-coding managed files and removes old dirs", async () => {
    for (const oldVersion of ["v1", "v7", "v8"]) {
      const repoDir = makeDir(`takt-skill-migrate-${oldVersion}-`);
      initGitRepo(repoDir);
      const legacyWorktreeDir = createLegacySapWorktreeSkill(repoDir, oldVersion);
      const legacyAbapDir = createLegacyAbapCodingSkill(repoDir);

      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.materialized).toBe(true);
      expect(result.skills["takt-worktree"].status).toBe("created");
      expect(result.skills["takt-abap-coding"].status).toBe("created");
      expect(result.migratedLegacy).toEqual({
        "sap-worktree": "migrated",
        "abap-coding": "migrated",
      });

      const newWorktreePath = NodePath.join(
        repoDir,
        ".agents",
        "skills",
        "takt-worktree",
        "SKILL.md",
      );
      const newAbapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
      expect(NodeFS.readFileSync(newWorktreePath, "utf8")).toBe(TAKT_WORKTREE_SKILL_CONTENT);
      expect(NodeFS.readFileSync(newWorktreePath, "utf8")).toContain(
        "<!-- sap-ade-managed-skill: v11 -->",
      );
      expect(listRelativeFiles(newAbapDir)).toEqual(
        Object.keys(TAKT_ABAP_CODING_SKILL_FILES).sort(),
      );

      expect(NodeFS.existsSync(legacyWorktreeDir)).toBe(false);
      expect(NodeFS.existsSync(legacyAbapDir)).toBe(false);
      expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");
    }
  });

  it("case 3: repeated run is idempotent without writes and reports absent legacy", async () => {
    const repoDir = makeDir("takt-skill-idempotent-");
    initGitRepo(repoDir);

    await materializeTaktWorktreeSkills(repoDir);

    const expectedWorktreePath = NodePath.join(
      repoDir,
      ".agents",
      "skills",
      "takt-worktree",
      "SKILL.md",
    );
    const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
    const expectedAbapPath = NodePath.join(abapDir, "SKILL.md");
    const statWorktreeBefore = NodeFS.statSync(expectedWorktreePath);
    const statAbapBefore = NodeFS.statSync(expectedAbapPath);
    const statNamingBefore = NodeFS.statSync(NodePath.join(abapDir, "references", "naming.md"));

    const second = await materializeTaktWorktreeSkills(repoDir);
    expect(second).toEqual({
      materialized: false,
      skillPath: expectedWorktreePath,
      skills: {
        "takt-worktree": { status: "unchanged", path: expectedWorktreePath },
        "takt-abap-coding": { status: "unchanged", path: expectedAbapPath },
      },
      migratedLegacy: { "sap-worktree": "absent", "abap-coding": "absent" },
    });
    expect(NodeFS.statSync(expectedWorktreePath).ino).toBe(statWorktreeBefore.ino);
    expect(NodeFS.statSync(expectedWorktreePath).mtimeMs).toBe(statWorktreeBefore.mtimeMs);
    expect(NodeFS.statSync(expectedAbapPath).ino).toBe(statAbapBefore.ino);
    expect(NodeFS.statSync(expectedAbapPath).mtimeMs).toBe(statAbapBefore.mtimeMs);
    expect(NodeFS.statSync(NodePath.join(abapDir, "references", "naming.md")).ino).toBe(
      statNamingBefore.ino,
    );
  });

  it("case 4: preserves custom legacy sap-worktree SKILL.md (no marker or marker only in body/code block)", async () => {
    const customContents = [
      "---\nname: sap-worktree\n---\n\n# Custom team instructions\n",
      "---\nname: sap-worktree\n---\n\n# Custom team instructions\n\n<!-- sap-ade-managed-skill: v8 -->\n",
      [
        "---",
        "name: sap-worktree",
        "---",
        "",
        "# Custom team instructions",
        "",
        "```markdown",
        "<!-- sap-ade-managed-skill: v8 -->",
        "```",
        "",
      ].join("\n"),
    ];

    for (const [index, customContent] of customContents.entries()) {
      const repoDir = makeDir(`takt-skill-custom-legacy-${index}-`);
      initGitRepo(repoDir);
      const legacyDir = NodePath.join(repoDir, ".agents", "skills", "sap-worktree");
      const legacySkillPath = NodePath.join(legacyDir, "SKILL.md");
      writeFileAt(legacySkillPath, customContent);

      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.materialized).toBe(true);
      expect(result.skills["takt-worktree"].status).toBe("created");
      expect(result.skills["takt-abap-coding"].status).toBe("created");
      expect(result.migratedLegacy["sap-worktree"]).toBe("preserved_custom");
      expect(result.migratedLegacy["abap-coding"]).toBe("absent");
      expect(NodeFS.readFileSync(legacySkillPath, "utf8")).toBe(customContent);
      expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

      const second = await materializeTaktWorktreeSkills(repoDir);
      expect(second.materialized).toBe(false);
      expect(second.migratedLegacy["sap-worktree"]).toBe("preserved_custom");
    }
  });

  it("case 5: partially migrates mixed legacy abap-coding dir, preserves custom files, then reports preserved_custom", async () => {
    const repoDir = makeDir("takt-skill-partial-legacy-");
    initGitRepo(repoDir);
    const legacyAbapDir = createLegacyAbapCodingSkill(repoDir);
    const customRulesPath = NodePath.join(legacyAbapDir, "references", "team-rules.md");
    const customNotesPath = NodePath.join(legacyAbapDir, "notes.txt");
    const tempArtifactPath = NodePath.join(
      legacyAbapDir,
      ".SKILL.md.123e4567-e89b-12d3-a456-426614174000.tmp",
    );
    const customRulesContent = "# Team custom rules\n";
    const customNotesContent = "team notes\n";
    writeFileAt(customRulesPath, customRulesContent);
    writeFileAt(customNotesPath, customNotesContent);
    writeFileAt(tempArtifactPath, "partial write");

    const result = await materializeTaktWorktreeSkills(repoDir);
    expect(result.materialized).toBe(true);
    expect(result.skills["takt-worktree"].status).toBe("created");
    expect(result.skills["takt-abap-coding"].status).toBe("created");
    expect(result.migratedLegacy).toEqual({
      "sap-worktree": "absent",
      "abap-coding": "partially_migrated",
    });

    expect(NodeFS.existsSync(NodePath.join(legacyAbapDir, "SKILL.md"))).toBe(false);
    for (const relPath of Object.keys(TAKT_ABAP_CODING_SKILL_FILES)) {
      if (relPath === "SKILL.md") continue;
      expect(NodeFS.existsSync(NodePath.join(legacyAbapDir, ...relPath.split("/")))).toBe(false);
    }
    expect(NodeFS.readFileSync(customRulesPath, "utf8")).toBe(customRulesContent);
    expect(NodeFS.readFileSync(customNotesPath, "utf8")).toBe(customNotesContent);
    expect(NodeFS.existsSync(tempArtifactPath)).toBe(false);
    expect(NodeFS.statSync(NodePath.dirname(customRulesPath)).isDirectory()).toBe(true);
    expect(runGit(repoDir, ["status", "--porcelain"])).toBe("");

    const second = await materializeTaktWorktreeSkills(repoDir);
    expect(second.materialized).toBe(false);
    expect(second.migratedLegacy).toEqual({
      "sap-worktree": "absent",
      "abap-coding": "preserved_custom",
    });
    expect(NodeFS.readFileSync(customRulesPath, "utf8")).toBe(customRulesContent);
    expect(NodeFS.readFileSync(customNotesPath, "utf8")).toBe(customNotesContent);
  });

  it("case 6: skips unsafe legacy symlinks without deleting anything or touching symlink targets", async () => {
    const outsideDir = makeDir("takt-skill-outside-");
    const outsideFile = NodePath.join(outsideDir, "secret.md");
    NodeFS.writeFileSync(outsideFile, "DO NOT TOUCH\n", "utf8");

    // Legacy sap-worktree directory itself is a symlink.
    {
      const repoDir = makeDir("takt-skill-unsafe-legacy-worktree-");
      initGitRepo(repoDir);
      NodeFS.mkdirSync(NodePath.join(repoDir, ".agents", "skills"), { recursive: true });
      const symlinkPath = NodePath.join(repoDir, ".agents", "skills", "sap-worktree");
      NodeFS.symlinkSync(outsideDir, symlinkPath);

      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.skills["takt-worktree"].status).toBe("created");
      expect(result.skills["takt-abap-coding"].status).toBe("created");
      expect(result.migratedLegacy["sap-worktree"]).toBe("skipped_unsafe");
      expect(NodeFS.lstatSync(symlinkPath).isSymbolicLink()).toBe(true);
      expect(NodeFS.readFileSync(outsideFile, "utf8")).toBe("DO NOT TOUCH\n");
    }

    // Symlink inside legacy abap-coding/references prevents all legacy deletions.
    {
      const repoDir = makeDir("takt-skill-unsafe-legacy-abap-");
      initGitRepo(repoDir);
      const legacyAbapDir = createLegacyAbapCodingSkill(repoDir);
      const evilSymlinkPath = NodePath.join(legacyAbapDir, "references", "evil.md");
      NodeFS.symlinkSync(outsideFile, evilSymlinkPath);

      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.skills["takt-worktree"].status).toBe("created");
      expect(result.skills["takt-abap-coding"].status).toBe("created");
      expect(result.migratedLegacy["abap-coding"]).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(legacyAbapDir, "SKILL.md"))).toBe(true);
      for (const relPath of Object.keys(TAKT_ABAP_CODING_SKILL_FILES)) {
        if (relPath === "SKILL.md") continue;
        expect(NodeFS.existsSync(NodePath.join(legacyAbapDir, ...relPath.split("/")))).toBe(true);
      }
      expect(NodeFS.lstatSync(evilSymlinkPath).isSymbolicLink()).toBe(true);
      expect(NodeFS.readFileSync(outsideFile, "utf8")).toBe("DO NOT TOUCH\n");
    }
  });

  it("case 7: keeps legacy dirs when new takt-worktree materialization is skipped_unsafe", async () => {
    const outsideDir = makeDir("takt-skill-unsafe-new-outside-");
    const repoDir = makeDir("takt-skill-unsafe-new-");
    initGitRepo(repoDir);
    NodeFS.mkdirSync(NodePath.join(repoDir, ".agents", "skills"), { recursive: true });
    NodeFS.symlinkSync(outsideDir, NodePath.join(repoDir, ".agents", "skills", "takt-worktree"));
    const legacyWorktreeDir = createLegacySapWorktreeSkill(repoDir, "v8");
    const legacyAbapDir = createLegacyAbapCodingSkill(repoDir);
    const legacySkillContent = NodeFS.readFileSync(
      NodePath.join(legacyWorktreeDir, "SKILL.md"),
      "utf8",
    );

    const result = await materializeTaktWorktreeSkills(repoDir);
    expect(result.skills["takt-worktree"].status).toBe("skipped_unsafe");
    expect(result.migratedLegacy["sap-worktree"]).toBe("skipped_unsafe");
    expect(result.migratedLegacy["abap-coding"]).toBe("skipped_unsafe");
    expect(NodeFS.existsSync(legacyWorktreeDir)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(legacyWorktreeDir, "SKILL.md"), "utf8")).toBe(
      legacySkillContent,
    );
    expect(NodeFS.existsSync(legacyAbapDir)).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(legacyAbapDir, "SKILL.md"))).toBe(true);
    expect(NodeFS.readdirSync(outsideDir)).toEqual([]);
  });

  it("case 8: migration in linked worktree A leaves legacy path excluded for neighbor worktree B", async () => {
    const repoDir = makeDir("takt-skill-isolation-main-");
    initGitRepo(repoDir);
    const parentDir = makeDir("takt-skill-isolation-wt-");
    const worktreeA = NodePath.join(parentDir, "wt-a");
    const worktreeB = NodePath.join(parentDir, "wt-b");
    runGit(repoDir, ["worktree", "add", "-b", "sap/wt-a", worktreeA]);
    runGit(repoDir, ["worktree", "add", "-b", "sap/wt-b", worktreeB]);

    const legacyA = createLegacySapWorktreeSkill(worktreeA, "v8");
    const legacyB = createLegacySapWorktreeSkill(worktreeB, "v8");
    const legacyBContent = NodeFS.readFileSync(NodePath.join(legacyB, "SKILL.md"), "utf8");

    const result = await materializeTaktWorktreeSkills(worktreeA);
    expect(result.migratedLegacy["sap-worktree"]).toBe("migrated");
    expect(NodeFS.existsSync(legacyA)).toBe(false);

    const commonExcludePath = NodePath.join(repoDir, ".git", "info", "exclude");
    const excludeLines = readExcludeLines(commonExcludePath);
    for (const entry of [
      ".agents/skills/sap-worktree/",
      ".agents/skills/abap-coding/",
      ".agents/skills/takt-worktree/",
      ".agents/skills/takt-abap-coding/",
    ]) {
      expect(excludeLines.filter((line) => line === entry)).toHaveLength(1);
    }

    expect(NodeFS.readFileSync(NodePath.join(legacyB, "SKILL.md"), "utf8")).toBe(legacyBContent);
    expect(runGit(worktreeB, ["status", "--porcelain"])).toBe("");
    expect(runGit(worktreeA, ["status", "--porcelain"])).toBe("");
  });

  it("preserves custom reference files while cleaning up stale managed references", async () => {
    const repoDir = makeDir("takt-abap-refs-");
    initGitRepo(repoDir);

    await materializeTaktWorktreeSkills(repoDir);

    const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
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
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=111111111111 -->\n\n# Old formatting\n",
      "utf8",
    );
    NodeFS.writeFileSync(
      staleLintingPath,
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=222222222222 -->\n\n# Old linting\n",
      "utf8",
    );
    NodeFS.mkdirSync(NodePath.dirname(staleNestedPath), { recursive: true });
    NodeFS.writeFileSync(
      staleNestedPath,
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=333333333333 -->\n\n# Old nested\n",
      "utf8",
    );

    const result = await materializeTaktWorktreeSkills(repoDir);
    expect(result.materialized).toBe(true);
    expect(result.skills["takt-abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(customRefPath, "utf8")).toBe(customRefContent);
    expect(NodeFS.readFileSync(customNamingPath, "utf8")).toBe(customNamingContent);
    expect(NodeFS.existsSync(staleFormattingPath)).toBe(false);
    expect(NodeFS.existsSync(staleLintingPath)).toBe(false);
    expect(NodeFS.existsSync(staleNestedPath)).toBe(false);
  });

  it("does not treat markers quoted inside fenced code blocks or body text as managed files", async () => {
    const repoDir = makeDir("takt-fenced-marker-");
    initGitRepo(repoDir);
    const abapSkillPath = NodePath.join(
      repoDir,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    NodeFS.mkdirSync(NodePath.dirname(abapSkillPath), { recursive: true });
    const fencedCustom = [
      "---",
      "name: takt-abap-coding",
      "---",
      "",
      "# Custom Guide",
      "",
      "```markdown",
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=1234567890ab -->",
      "```",
      "",
    ].join("\n");
    NodeFS.writeFileSync(abapSkillPath, fencedCustom, "utf8");

    expect(isManagedSkillFile(fencedCustom)).toBe(false);
    expect(isManagedSkillFile("# Body first\n<!-- sap-ade-managed-skill: v9 -->\n")).toBe(false);
    expect(isManagedSkillFile("<!-- sap-ade-managed-skill: v9 --> extra -->\n")).toBe(false);
    expect(isManagedSkillFile("")).toBe(false);

    const result = await materializeTaktWorktreeSkills(repoDir);
    expect(result.skills["takt-abap-coding"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(abapSkillPath, "utf8")).toBe(fencedCustom);
  });

  it("skips the entire takt-abap-coding directory when its SKILL.md is user-customized", async () => {
    const repoDir = makeDir("takt-abap-custom-");
    initGitRepo(repoDir);
    const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
    const refsDir = NodePath.join(abapDir, "references");
    NodeFS.mkdirSync(refsDir, { recursive: true });
    const customSkillMd = "---\nname: takt-abap-coding\n---\n\n# Team custom ABAP rules\n";
    const staleManagedRef = NodePath.join(refsDir, "formatting.md");
    NodeFS.writeFileSync(NodePath.join(abapDir, "SKILL.md"), customSkillMd, "utf8");
    NodeFS.writeFileSync(
      staleManagedRef,
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=deadbeefcafe -->\n\n# Old formatting\n",
      "utf8",
    );

    const result = await materializeTaktWorktreeSkills(repoDir);
    expect(result.skills["takt-abap-coding"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(NodePath.join(abapDir, "SKILL.md"), "utf8")).toBe(customSkillMd);
    expect(NodeFS.existsSync(staleManagedRef)).toBe(true);
    expect(NodeFS.existsSync(NodePath.join(refsDir, "naming.md"))).toBe(false);
  });

  it("restores deleted references, self-heals truncated managed files, and preserves empty files", async () => {
    const repoDir = makeDir("takt-heal-");
    initGitRepo(repoDir);
    await materializeTaktWorktreeSkills(repoDir);

    const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
    const namingPath = NodePath.join(abapDir, "references", "naming.md");
    const controlFlowPath = NodePath.join(abapDir, "references", "control-flow.md");

    NodeFS.unlinkSync(namingPath);
    const afterDelete = await materializeTaktWorktreeSkills(repoDir);
    expect(afterDelete.materialized).toBe(true);
    expect(afterDelete.skills["takt-abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(namingPath, "utf8")).toBe(
      TAKT_ABAP_CODING_SKILL_FILES["references/naming.md"],
    );

    NodeFS.rmSync(NodePath.join(abapDir, "references"), { recursive: true, force: true });
    const afterDirDelete = await materializeTaktWorktreeSkills(repoDir);
    expect(afterDirDelete.materialized).toBe(true);
    expect(afterDirDelete.skills["takt-abap-coding"].status).toBe("updated");
    expect(listRelativeFiles(abapDir)).toEqual(Object.keys(TAKT_ABAP_CODING_SKILL_FILES).sort());

    NodeFS.writeFileSync(
      controlFlowPath,
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=000000000000 -->\n\n# Truncated",
      "utf8",
    );
    const afterTruncate = await materializeTaktWorktreeSkills(repoDir);
    expect(afterTruncate.materialized).toBe(true);
    expect(afterTruncate.skills["takt-abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(controlFlowPath, "utf8")).toBe(
      TAKT_ABAP_CODING_SKILL_FILES["references/control-flow.md"],
    );

    NodeFS.writeFileSync(NodePath.join(abapDir, "SKILL.md"), "", "utf8");
    const afterEmpty = await materializeTaktWorktreeSkills(repoDir);
    expect(afterEmpty.skills["takt-abap-coding"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(NodePath.join(abapDir, "SKILL.md"), "utf8")).toBe("");
  });

  it("refuses live and dangling symlinks at every new takt-* segment without modifying targets outside worktree", async () => {
    const outsideDir = makeDir("takt-outside-");
    const outsideFile = NodePath.join(outsideDir, "secret.md");
    NodeFS.writeFileSync(outsideFile, "DO NOT TOUCH\n", "utf8");
    const danglingTarget = NodePath.join(outsideDir, "does-not-exist.md");

    {
      const repoDir = makeDir("takt-symlink-agents-");
      NodeFS.symlinkSync(outsideDir, NodePath.join(repoDir, ".agents"));
      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.materialized).toBe(false);
      expect(result.skills["takt-worktree"].status).toBe("skipped_unsafe");
      expect(result.skills["takt-abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(outsideDir, "skills"))).toBe(false);
    }

    {
      const repoDir = makeDir("takt-symlink-abap-dir-");
      NodeFS.mkdirSync(NodePath.join(repoDir, ".agents", "skills"), { recursive: true });
      NodeFS.symlinkSync(
        NodePath.join(outsideDir, "nonexistent-dir"),
        NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding"),
      );
      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.skills["takt-worktree"].status).toBe("created");
      expect(result.skills["takt-abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(outsideDir, "nonexistent-dir"))).toBe(false);
    }

    {
      const repoDir = makeDir("takt-symlink-skill-file-");
      const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
      NodeFS.mkdirSync(abapDir, { recursive: true });
      NodeFS.symlinkSync(outsideFile, NodePath.join(abapDir, "SKILL.md"));
      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.skills["takt-abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.readFileSync(outsideFile, "utf8")).toBe("DO NOT TOUCH\n");
    }

    {
      const repoDir = makeDir("takt-symlink-refs-dir-");
      const abapDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding");
      NodeFS.mkdirSync(abapDir, { recursive: true });
      NodeFS.symlinkSync(outsideDir, NodePath.join(abapDir, "references"));
      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.skills["takt-abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(NodePath.join(outsideDir, "naming.md"))).toBe(false);
    }

    {
      const repoDir = makeDir("takt-symlink-naming-dangling-");
      const refsDir = NodePath.join(repoDir, ".agents", "skills", "takt-abap-coding", "references");
      NodeFS.mkdirSync(refsDir, { recursive: true });
      NodeFS.symlinkSync(danglingTarget, NodePath.join(refsDir, "naming.md"));
      const result = await materializeTaktWorktreeSkills(repoDir);
      expect(result.skills["takt-abap-coding"].status).toBe("skipped_unsafe");
      expect(NodeFS.existsSync(danglingTarget)).toBe(false);
    }
  });

  it("isolates takt-abap-coding filesystem errors from takt-worktree and handles non-git & WSL UNC paths", async () => {
    const errDir = makeDir("takt-isolated-error-");
    NodeFS.mkdirSync(NodePath.join(errDir, ".agents", "skills", "takt-abap-coding", "SKILL.md"), {
      recursive: true,
    });
    const isolated = await materializeTaktWorktreeSkills(errDir);
    expect(isolated.materialized).toBe(true);
    expect(isolated.skills["takt-worktree"].status).toBe("created");
    expect(isolated.skills["takt-abap-coding"].status).toBe("error");

    const precDir = makeDir("takt-precedence-");
    const precRefsDir = NodePath.join(
      precDir,
      ".agents",
      "skills",
      "takt-abap-coding",
      "references",
    );
    NodeFS.mkdirSync(NodePath.join(precRefsDir, "control-flow.md"), { recursive: true });
    NodeFS.symlinkSync(
      NodePath.join(makeDir("takt-prec-out-"), "missing.md"),
      NodePath.join(precRefsDir, "naming.md"),
    );
    const precResult = await materializeTaktWorktreeSkills(precDir);
    expect(precResult.skills["takt-worktree"].status).toBe("created");
    expect(precResult.skills["takt-abap-coding"].status).toBe("error");

    const nonGitDir = makeDir("takt-non-git-");
    const nonGitResult = await materializeTaktWorktreeSkills(nonGitDir);
    expect(nonGitResult.materialized).toBe(true);
    expect(nonGitResult.skills["takt-worktree"].status).toBe("created");
    expect(nonGitResult.skills["takt-abap-coding"].status).toBe("created");

    const wslResult = await materializeTaktWorktreeSkills(
      "\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt",
    );
    expect(wslResult.materialized).toBe(false);
    expect(wslResult.skills["takt-worktree"].status).toBe("unchanged");
    expect(wslResult.skills["takt-abap-coding"].status).toBe("unchanged");
    expect(wslResult.migratedLegacy).toEqual({
      "sap-worktree": "absent",
      "abap-coding": "absent",
    });
  });
});
