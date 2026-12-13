// oxlint-disable effecttsgo/node-builtin-import -- Materializes the local $sap-worktree skill and updates .git/info/exclude.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defaultIsWslUncPath } from "./ports/workspaceT3.ts";
import {
  SAP_WORKTREE_SKILL_CONTENT,
  SAP_WORKTREE_SKILL_MARKER,
} from "./sapWorktreeSkill.generated.ts";

export { SAP_WORKTREE_SKILL_CONTENT, SAP_WORKTREE_SKILL_MARKER };

export const SAP_WORKTREE_SKILL_MARKER_PREFIX = "<!-- sap-ade-managed-skill:";

const EXCLUDE_ENTRIES = [".agents/skills/sap-worktree/", ".sap-ade/"] as const;

export interface MaterializeSapWorktreeSkillResult {
  readonly materialized: boolean;
  readonly skillPath: string;
}

const writeFileAtomic = (targetPath: string, content: string): void => {
  const dir = NodePath.dirname(targetPath);
  NodeFS.mkdirSync(dir, { recursive: true });
  const tempPath = `${targetPath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(tempPath, content, "utf8");
  try {
    NodeFS.renameSync(tempPath, targetPath);
  } catch (error) {
    try {
      NodeFS.unlinkSync(tempPath);
    } catch {
      // Temp file already removed.
    }
    throw error;
  }
};

const ensureExcludeEntries = (excludePath: string): void => {
  NodeFS.mkdirSync(NodePath.dirname(excludePath), { recursive: true });
  let existing = "";
  try {
    existing = NodeFS.readFileSync(excludePath, "utf8");
  } catch {
    existing = "";
  }
  const existingLines = new Set(
    existing
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0),
  );
  const missing = EXCLUDE_ENTRIES.filter((entry) => !existingLines.has(entry));
  if (missing.length === 0) return;

  const prefix = existing.length === 0 || existing.endsWith("\n") ? existing : `${existing}\n`;
  writeFileAtomic(excludePath, `${prefix}${missing.join("\n")}\n`);
};

const resolveGitExcludeFiles = (worktreePath: string): ReadonlyArray<string> => {
  const dotGitPath = NodePath.join(worktreePath, ".git");
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.lstatSync(dotGitPath);
  } catch {
    return [];
  }

  if (stat.isDirectory()) {
    return [NodePath.join(dotGitPath, "info", "exclude")];
  }

  if (!stat.isFile()) return [];
  let pointerText: string;
  try {
    pointerText = NodeFS.readFileSync(dotGitPath, "utf8");
  } catch {
    return [];
  }
  const match = /^gitdir:\s*(.+)$/im.exec(pointerText);
  const rawGitDir = match?.[1]?.trim();
  if (!rawGitDir) return [];

  const gitDir = NodePath.resolve(worktreePath, rawGitDir);
  const targets: Array<string> = [];

  // Git reads $GIT_COMMON_DIR/info/exclude in linked worktrees.
  const commonDirFile = NodePath.join(gitDir, "commondir");
  if (NodeFS.existsSync(commonDirFile)) {
    try {
      const rawCommonDir = NodeFS.readFileSync(commonDirFile, "utf8").trim();
      if (rawCommonDir.length > 0) {
        const commonDir = NodePath.resolve(gitDir, rawCommonDir);
        targets.push(NodePath.join(commonDir, "info", "exclude"));
      }
    } catch {
      // Ignore unreadable commondir and fall back to gitDir.
    }
  }

  if (targets.length === 0 || NodeFS.existsSync(NodePath.join(gitDir, "info"))) {
    const localExclude = NodePath.join(gitDir, "info", "exclude");
    if (!targets.includes(localExclude)) {
      targets.push(localExclude);
    }
  }

  return targets;
};

/**
 * Materializes `<worktreePath>/.agents/skills/sap-worktree/SKILL.md` idempotently and keeps
 * `git status` clean via `.git/info/exclude` (never modifying `.gitignore`).
 */
export async function materializeSapWorktreeSkill(
  worktreePath: string,
): Promise<MaterializeSapWorktreeSkillResult> {
  const skillPath = NodePath.join(worktreePath, ".agents", "skills", "sap-worktree", "SKILL.md");
  if (!worktreePath || defaultIsWslUncPath(worktreePath)) {
    return { materialized: false, skillPath };
  }

  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.statSync(worktreePath);
  } catch {
    return { materialized: false, skillPath };
  }
  if (!stat.isDirectory()) {
    return { materialized: false, skillPath };
  }

  for (const excludePath of resolveGitExcludeFiles(worktreePath)) {
    try {
      ensureExcludeEntries(excludePath);
    } catch {
      // Non-fatal: keep skill materialization resilient if git metadata is read-only.
    }
  }

  if (NodeFS.existsSync(skillPath)) {
    let current = "";
    try {
      current = NodeFS.readFileSync(skillPath, "utf8");
    } catch {
      return { materialized: false, skillPath };
    }
    if (!current.includes(SAP_WORKTREE_SKILL_MARKER_PREFIX)) {
      return { materialized: false, skillPath };
    }
    if (current === SAP_WORKTREE_SKILL_CONTENT) {
      return { materialized: false, skillPath };
    }
  }

  writeFileAtomic(skillPath, SAP_WORKTREE_SKILL_CONTENT);
  return { materialized: true, skillPath };
}
