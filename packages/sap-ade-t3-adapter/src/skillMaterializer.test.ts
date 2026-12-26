// oxlint-disable effecttsgo/node-builtin-import -- Uses real git repositories and linked git worktrees to verify exclude hygiene.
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
import { createGitTemplate, runGit } from "./testing/serverTestHarness.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const tempDirs: string[] = [];
let gitTemplateDir = "";

const makeDir = (prefix: string): string => {
  const dir = makeTestTempDir(prefix);
  tempDirs.push(dir);
  return dir;
};

const initRepo = (prefix: string): string => {
  const dir = makeDir(prefix);
  NodeFS.cpSync(gitTemplateDir, dir, { recursive: true, force: true });
  return dir;
};

const writeAt = (filePath: string, content: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, content, "utf8");
};

const listRelFiles = (root: string): string[] => {
  const out: string[] = [];
  const walk = (d: string) => {
    for (const e of NodeFS.readdirSync(d, { withFileTypes: true })) {
      const p = NodePath.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.push(NodePath.relative(root, p).split(NodePath.sep).join("/"));
    }
  };
  walk(root);
  return out.sort();
};

const createLegacySkills = (root: string, version = "v8") => {
  const wtDir = NodePath.join(root, ".agents", "skills", "sap-worktree");
  const abapDir = NodePath.join(root, ".agents", "skills", "abap-coding");
  writeAt(
    NodePath.join(wtDir, "SKILL.md"),
    `---\nname: sap-worktree\n---\n\n<!-- sap-ade-managed-skill: ${version} -->\n\n# Old ${version}\n`,
  );
  writeAt(
    NodePath.join(abapDir, "SKILL.md"),
    "---\nname: abap-coding\n---\n\n<!-- sap-ade-managed-skill: abap-coding sha256=111111111111 -->\n\n# Old\n",
  );
  for (const rel of Object.keys(TAKT_ABAP_CODING_SKILL_FILES)) {
    if (rel !== "SKILL.md") {
      writeAt(
        NodePath.join(abapDir, ...rel.split("/")),
        `<!-- sap-ade-managed-skill: abap-coding sha256=222222222222 -->\n\n# Old ${rel}\n`,
      );
    }
  }
  return { wtDir, abapDir };
};

beforeAll(() => {
  gitTemplateDir = createGitTemplate("takt-skill-git-");
});
afterAll(() => {
  if (gitTemplateDir) NodeFS.rmSync(gitTemplateDir, { recursive: true, force: true });
});
afterEach(() => {
  for (const dir of tempDirs.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

describe("Takt managed skills materializer", () => {
  it("stays in sync with skills/takt-worktree/SKILL.md and takt-abap-coding SSOT bundle", () => {
    const src = NodeFS.readFileSync(
      NodeURL.fileURLToPath(new URL("../skills/takt-worktree/SKILL.md", import.meta.url)),
      "utf8",
    ).replace(/\r\n/g, "\n");
    expect(TAKT_WORKTREE_SKILL_CONTENT).toBe(src);
    expect(TAKT_WORKTREE_SKILL_MARKER).toBe("<!-- sap-ade-managed-skill: v11 -->");
    for (const token of [
      "name: takt-worktree",
      "1 task / 1 cohesive batch = 1 SAP PR",
      "DEVC + DDIC + INTF + CLAS + CCAU + PROG",
      "sap_pr_update",
      "replaceSteps: true",
      "sap_pr_commit",
      "sap_pr_status",
      "ADR-0003",
      "sap_pr_merge` does not exist",
      "skill://takt/takt-investigation",
    ]) {
      expect(src).toContain(token);
    }
    expect(src).not.toContain("skill://sap-ade/");
    expect(src).not.toMatch(new RegExp(`\\b${["Q", "AS"].join("")}\\b`));

    expect(TAKT_ABAP_CODING_SKILL_VERSION.length).toBeGreaterThan(0);
    expect(TAKT_ABAP_CODING_SKILL_BUNDLE_SHA256).toMatch(/^[0-9a-f]{64}$/);
    const keys = Object.keys(TAKT_ABAP_CODING_SKILL_FILES);
    expect(keys).toHaveLength(9);
    expect(isManagedSkillFile(TAKT_ABAP_CODING_SKILL_FILES["SKILL.md"]!)).toBe(true);
    for (const k of keys.slice(1)) {
      expect(k).toMatch(/^references\/[^/]+\.md$/);
      expect(isManagedSkillFile(TAKT_ABAP_CODING_SKILL_FILES[k]!)).toBe(true);
    }
  });

  it("materializes cleanly in main repo and linked worktree, is idempotent, and self-heals deleted/truncated files", async () => {
    const repo = initRepo("takt-skill-main-");
    const first = await materializeTaktWorktreeSkills(repo);
    const abapDir = NodePath.join(repo, ".agents", "skills", "takt-abap-coding");
    expect(first.materialized).toBe(true);
    expect(first.skills["takt-worktree"].status).toBe("created");
    expect(first.skills["takt-abap-coding"].status).toBe("created");
    expect(listRelFiles(abapDir)).toEqual(Object.keys(TAKT_ABAP_CODING_SKILL_FILES).sort());
    expect(runGit(repo, ["status", "--porcelain"])).toBe("");

    const statBefore = NodeFS.statSync(first.skillPath);
    const second = await materializeTaktWorktreeSkills(repo);
    expect(second.materialized).toBe(false);
    expect(NodeFS.statSync(first.skillPath).ino).toBe(statBefore.ino);

    // Self-heal deleted ref & truncated managed ref; preserve custom ref while cleaning stale managed ref
    const namingPath = NodePath.join(abapDir, "references", "naming.md");
    const staleRef = NodePath.join(abapDir, "references", "formatting.md");
    const customRef = NodePath.join(abapDir, "references", "custom.md");
    NodeFS.unlinkSync(namingPath);
    writeAt(
      staleRef,
      "<!-- sap-ade-managed-skill: takt-abap-coding sha256=111111111111 -->\n\n# Old\n",
    );
    writeAt(customRef, "# Custom\n");
    const healed = await materializeTaktWorktreeSkills(repo);
    expect(healed.skills["takt-abap-coding"].status).toBe("updated");
    expect(NodeFS.readFileSync(namingPath, "utf8")).toBe(
      TAKT_ABAP_CODING_SKILL_FILES["references/naming.md"],
    );
    expect(NodeFS.existsSync(staleRef)).toBe(false);
    expect(NodeFS.readFileSync(customRef, "utf8")).toBe("# Custom\n");

    // Linked git worktree stays git-clean via $GIT_COMMON_DIR/info/exclude
    const wt = NodePath.join(makeDir("takt-skill-wt-"), "wt-feat");
    runGit(repo, ["worktree", "add", "-b", "sap/lt-1", wt]);
    const wtRes = await materializeTaktWorktreeSkills(wt);
    expect(wtRes.materialized).toBe(true);
    expect(runGit(wt, ["status", "--porcelain"])).toBe("");
    expect(runGit(repo, ["status", "--porcelain"])).toBe("");
  });

  it("migrates legacy skills, preserves custom files/markers, and isolates neighbor linked worktrees", async () => {
    // Full migration across legacy versions
    for (const ver of ["v1", "v8"]) {
      const repo = initRepo(`takt-mig-${ver}-`);
      const { wtDir, abapDir } = createLegacySkills(repo, ver);
      const res = await materializeTaktWorktreeSkills(repo);
      expect(res.migratedLegacy).toEqual({ "sap-worktree": "migrated", "abap-coding": "migrated" });
      expect(NodeFS.existsSync(wtDir)).toBe(false);
      expect(NodeFS.existsSync(abapDir)).toBe(false);
      expect(runGit(repo, ["status", "--porcelain"])).toBe("");
    }

    // Partial migration preserves custom files in legacy abap-coding dir
    const partialRepo = initRepo("takt-partial-");
    const { abapDir: legacyAbap } = createLegacySkills(partialRepo);
    const customNotes = NodePath.join(legacyAbap, "notes.txt");
    writeAt(customNotes, "team notes\n");
    const p1 = await materializeTaktWorktreeSkills(partialRepo);
    expect(p1.migratedLegacy["abap-coding"]).toBe("partially_migrated");
    expect(NodeFS.readFileSync(customNotes, "utf8")).toBe("team notes\n");
    expect((await materializeTaktWorktreeSkills(partialRepo)).migratedLegacy["abap-coding"]).toBe(
      "preserved_custom",
    );

    // Custom/fenced/empty SKILL.md files are never treated as managed
    const fenced =
      "---\nname: takt-abap-coding\n---\n\n```md\n<!-- sap-ade-managed-skill: takt-abap-coding sha256=1234567890ab -->\n```\n";
    expect(isManagedSkillFile(fenced)).toBe(false);
    expect(isManagedSkillFile("")).toBe(false);
    const customRepo = initRepo("takt-custom-");
    const customAbapSkill = NodePath.join(
      customRepo,
      ".agents",
      "skills",
      "takt-abap-coding",
      "SKILL.md",
    );
    writeAt(customAbapSkill, fenced);
    expect(
      (await materializeTaktWorktreeSkills(customRepo)).skills["takt-abap-coding"].status,
    ).toBe("skipped_custom");
    expect(NodeFS.readFileSync(customAbapSkill, "utf8")).toBe(fenced);

    // Neighbor worktree B keeps its legacy dir excluded when worktree A migrates
    const main = initRepo("takt-iso-main-");
    const wtParent = makeDir("takt-iso-wt-");
    const wtA = NodePath.join(wtParent, "wt-a");
    const wtB = NodePath.join(wtParent, "wt-b");
    runGit(main, ["worktree", "add", "-b", "sap/a", wtA]);
    runGit(main, ["worktree", "add", "-b", "sap/b", wtB]);
    createLegacySkills(wtA);
    createLegacySkills(wtB);
    expect((await materializeTaktWorktreeSkills(wtA)).migratedLegacy["sap-worktree"]).toBe(
      "migrated",
    );
    expect(runGit(wtB, ["status", "--porcelain"])).toBe("");
  });

  it("refuses unsafe symlinks, isolates fs errors, and handles non-git & WSL UNC paths", async () => {
    const outside = makeDir("takt-outside-");
    const secretFile = NodePath.join(outside, "secret.md");
    NodeFS.writeFileSync(secretFile, "DO NOT TOUCH\n", "utf8");

    // Symlink at .agents blocks both skills without touching outside
    const symAgents = makeDir("takt-sym-agents-");
    NodeFS.symlinkSync(outside, NodePath.join(symAgents, ".agents"));
    const r1 = await materializeTaktWorktreeSkills(symAgents);
    expect(r1.skills["takt-worktree"].status).toBe("skipped_unsafe");
    expect(r1.skills["takt-abap-coding"].status).toBe("skipped_unsafe");
    expect(NodeFS.existsSync(NodePath.join(outside, "skills"))).toBe(false);

    // Symlink at legacy dir skips legacy deletion without touching secretFile
    const symLegacy = initRepo("takt-sym-legacy-");
    const { abapDir } = createLegacySkills(symLegacy);
    NodeFS.symlinkSync(secretFile, NodePath.join(abapDir, "references", "evil.md"));
    const r2 = await materializeTaktWorktreeSkills(symLegacy);
    expect(r2.migratedLegacy["abap-coding"]).toBe("skipped_unsafe");
    expect(NodeFS.readFileSync(secretFile, "utf8")).toBe("DO NOT TOUCH\n");

    // Symlink on new takt-worktree preserves legacy dirs
    const symNew = initRepo("takt-sym-new-");
    NodeFS.mkdirSync(NodePath.join(symNew, ".agents", "skills"), { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(symNew, ".agents", "skills", "takt-worktree"));
    const { wtDir } = createLegacySkills(symNew);
    const r3 = await materializeTaktWorktreeSkills(symNew);
    expect(r3.skills["takt-worktree"].status).toBe("skipped_unsafe");
    expect(NodeFS.existsSync(wtDir)).toBe(true);

    // Isolated FS error, non-git dir, and WSL UNC path
    const errDir = makeDir("takt-err-");
    NodeFS.mkdirSync(NodePath.join(errDir, ".agents", "skills", "takt-abap-coding", "SKILL.md"), {
      recursive: true,
    });
    const rErr = await materializeTaktWorktreeSkills(errDir);
    expect(rErr.skills["takt-worktree"].status).toBe("created");
    expect(rErr.skills["takt-abap-coding"].status).toBe("error");

    expect((await materializeTaktWorktreeSkills(makeDir("takt-nongit-"))).materialized).toBe(true);
    expect(
      (await materializeTaktWorktreeSkills("\\\\wsl.localhost\\Ubuntu\\home\\dev\\wt"))
        .materialized,
    ).toBe(false);
  });
});
