// oxlint-disable effecttsgo/node-builtin-import -- temp skill directories in skill materializer tests
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  TAKT_WORKTREE_SKILL_CONTENT,
  isManagedSkillFile,
  materializeTaktWorktreeSkills,
} from "./skillMaterializer.ts";
import { makeTestTempDir } from "./testing/tempDir.ts";

const dirs: string[] = [];
const tmpDir = () => {
  const d = makeTestTempDir("sap-skill-");
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) NodeFS.rmSync(d, { recursive: true, force: true });
});

describe("skillMaterializer", () => {
  it("materializes managed skills idempotently, updates .git/info/exclude, and preserves custom files", async () => {
    const dir = tmpDir();
    NodeFS.mkdirSync(NodePath.join(dir, ".git", "info"), { recursive: true });

    const first = await materializeTaktWorktreeSkills(dir);
    expect(first.materialized).toBe(true);
    expect(first.skills["takt-worktree"].status).toBe("created");
    expect(first.skills["takt-abap-coding"].status).toBe("created");
    expect(isManagedSkillFile(TAKT_WORKTREE_SKILL_CONTENT)).toBe(true);
    expect(NodeFS.readFileSync(NodePath.join(dir, ".git", "info", "exclude"), "utf8")).toContain(
      ".agents/skills/takt-worktree/",
    );

    const second = await materializeTaktWorktreeSkills(dir);
    expect(second.materialized).toBe(false);
    expect(second.skills["takt-worktree"].status).toBe("unchanged");

    NodeFS.writeFileSync(first.skillPath, "# Custom user skill\n", "utf8");
    const third = await materializeTaktWorktreeSkills(dir);
    expect(third.skills["takt-worktree"].status).toBe("skipped_custom");
    expect(NodeFS.readFileSync(first.skillPath, "utf8")).toBe("# Custom user skill\n");
  });

  it("refuses symlinked skill directories safely", async () => {
    const dir = tmpDir();
    const outside = tmpDir();
    NodeFS.mkdirSync(NodePath.join(dir, ".agents", "skills"), { recursive: true });
    NodeFS.symlinkSync(outside, NodePath.join(dir, ".agents", "skills", "takt-worktree"));

    const res = await materializeTaktWorktreeSkills(dir);
    expect(res.skills["takt-worktree"].status).toBe("skipped_unsafe");
  });
});
