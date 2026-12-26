// oxlint-disable effecttsgo/node-builtin-import -- Materializes managed local SAP ADE skills and updates .git/info/exclude.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { defaultIsWslUncPath } from "./ports/workspaceT3.ts";
import {
  TAKT_ABAP_CODING_SKILL_BUNDLE_SHA256,
  TAKT_ABAP_CODING_SKILL_FILES,
  TAKT_ABAP_CODING_SKILL_VERSION,
} from "./taktAbapCodingSkill.generated.ts";
import {
  TAKT_WORKTREE_SKILL_CONTENT,
  TAKT_WORKTREE_SKILL_MARKER,
} from "./taktWorktreeSkill.generated.ts";

export {
  TAKT_ABAP_CODING_SKILL_BUNDLE_SHA256,
  TAKT_ABAP_CODING_SKILL_FILES,
  TAKT_ABAP_CODING_SKILL_VERSION,
  TAKT_WORKTREE_SKILL_CONTENT,
  TAKT_WORKTREE_SKILL_MARKER,
};

export const TAKT_WORKTREE_SKILL_MARKER_PREFIX = "<!-- sap-ade-managed-skill:";
const MARKER_LINE_RE = /^<!-- sap-ade-managed-skill:(?:(?!-->)[^\r\n])+-->$/;
const EXCLUDE_ENTRIES = [
  ".agents/skills/takt-worktree/",
  ".agents/skills/takt-abap-coding/",
  ".sap-ade/",
] as const;

export type ManagedSkillSlug = "takt-worktree" | "takt-abap-coding";
export type ManagedSkillStatus =
  | "created"
  | "updated"
  | "unchanged"
  | "skipped_custom"
  | "skipped_unsafe"
  | "error";
export interface ManagedSkillMaterializationOutcome {
  readonly status: ManagedSkillStatus;
  readonly path: string;
}
export interface MaterializeTaktWorktreeSkillsResult {
  readonly materialized: boolean;
  readonly skillPath: string;
  readonly skills: Readonly<Record<ManagedSkillSlug, ManagedSkillMaterializationOutcome>>;
}

const isErr = (e: unknown, code: string) =>
  typeof e === "object" && e !== null && (e as { code?: unknown }).code === code;
const isWithin = (parent: string, child: string) =>
  child === parent ||
  child.startsWith(parent.endsWith(NodePath.sep) ? parent : `${parent}${NodePath.sep}`);

export const isManagedSkillFile = (content: string): boolean => {
  const lines = content.split("\n");
  let start = 0;
  if ((lines[0] ?? "").replace(/\r$/, "") === "---") {
    for (let i = 1; i < lines.length; i += 1) {
      const l = (lines[i] ?? "").replace(/\r$/, "");
      if (l === "---") {
        start = i + 1;
        break;
      }
      if (l.startsWith("```") || l.startsWith("# ")) break;
    }
  }
  for (let i = start; i < lines.length; i += 1) {
    const l = (lines[i] ?? "").replace(/\r$/, "");
    if (l.trim()) return MARKER_LINE_RE.test(l);
  }
  return false;
};

const writeAtomic = (target: string, content: string): void => {
  const tmp = NodePath.join(
    NodePath.dirname(target),
    `.${NodePath.basename(target)}.${NodeCrypto.randomUUID()}.tmp`,
  );
  try {
    NodeFS.writeFileSync(tmp, content, { encoding: "utf8", flag: "wx" });
    NodeFS.renameSync(tmp, target);
  } catch (err) {
    try {
      NodeFS.unlinkSync(tmp);
    } catch {}
    throw err;
  }
};

const ensureDirChain = (
  root: string,
  realRoot: string,
  segments: readonly string[],
): "ok" | "unsafe" | "error" => {
  let cur = root;
  for (const seg of segments) {
    cur = NodePath.join(cur, seg);
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.lstatSync(cur);
    } catch (err) {
      if (!isErr(err, "ENOENT")) return "error";
      try {
        NodeFS.mkdirSync(cur);
        stat = NodeFS.lstatSync(cur);
      } catch (e) {
        return isErr(e, "EEXIST") ? "unsafe" : "error";
      }
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) return "unsafe";
    try {
      if (!isWithin(realRoot, NodeFS.realpathSync(cur))) return "unsafe";
    } catch {
      return "unsafe";
    }
  }
  return "ok";
};

const updateGitExcludes = (worktreePath: string): void => {
  const gitEntry = NodePath.join(worktreePath, ".git");
  const targets = new Set<string>();
  try {
    const st = NodeFS.lstatSync(gitEntry);
    if (st.isDirectory()) targets.add(NodePath.join(gitEntry, "info", "exclude"));
    else if (st.isFile()) {
      const m = /^gitdir:\s*(.+)$/im.exec(NodeFS.readFileSync(gitEntry, "utf8"));
      if (m?.[1]) {
        const gitDir = NodePath.resolve(worktreePath, m[1].trim());
        targets.add(NodePath.join(gitDir, "info", "exclude"));
        const cdPath = NodePath.join(gitDir, "commondir");
        if (NodeFS.existsSync(cdPath))
          targets.add(
            NodePath.join(
              NodePath.resolve(gitDir, NodeFS.readFileSync(cdPath, "utf8").trim()),
              "info",
              "exclude",
            ),
          );
      }
    }
  } catch {}
  for (const excludePath of targets) {
    try {
      let existing = "";
      try {
        existing = NodeFS.readFileSync(excludePath, "utf8");
      } catch (e) {
        if (!isErr(e, "ENOENT")) continue;
      }
      const lines = new Set(existing.split(/\r?\n/).map((l) => l.trim()));
      const missing = EXCLUDE_ENTRIES.filter((entry) => !lines.has(entry));
      if (missing.length === 0) continue;
      NodeFS.mkdirSync(NodePath.dirname(excludePath), { recursive: true });
      writeAtomic(
        excludePath,
        `${existing}${existing && !existing.endsWith("\n") ? "\n" : ""}${missing.join("\n")}\n`,
      );
    } catch {}
  }
};

const materializeFiles = (
  root: string,
  realRoot: string,
  slug: ManagedSkillSlug,
  files: Readonly<Record<string, string>>,
) => {
  const skillPath = NodePath.join(root, ".agents", "skills", slug, "SKILL.md");
  const baseCheck = ensureDirChain(root, realRoot, [".agents", "skills", slug]);
  if (baseCheck !== "ok")
    return {
      status: baseCheck === "unsafe" ? ("skipped_unsafe" as const) : ("error" as const),
      path: skillPath,
      changed: false,
    };
  let anyCreated = false;
  let anyUpdated = false;
  let anyCustom = false;
  for (const [relPath, content] of Object.entries(files)) {
    const parts = relPath.split("/").filter(Boolean);
    if (parts.length > 1) {
      const pCheck = ensureDirChain(root, realRoot, [
        ".agents",
        "skills",
        slug,
        ...parts.slice(0, -1),
      ]);
      if (pCheck !== "ok")
        return {
          status: pCheck === "unsafe" ? ("skipped_unsafe" as const) : ("error" as const),
          path: skillPath,
          changed: anyCreated || anyUpdated,
        };
    }
    const target = NodePath.join(root, ".agents", "skills", slug, ...parts);
    try {
      const st = NodeFS.lstatSync(target);
      if (st.isSymbolicLink() || !st.isFile() || !isWithin(realRoot, NodeFS.realpathSync(target)))
        return {
          status: "skipped_unsafe" as const,
          path: skillPath,
          changed: anyCreated || anyUpdated,
        };
      const existing = NodeFS.readFileSync(target, "utf8");
      if (!isManagedSkillFile(existing)) {
        anyCustom = true;
        continue;
      }
      if (existing !== content) {
        writeAtomic(target, content);
        anyUpdated = true;
      }
    } catch (err) {
      if (!isErr(err, "ENOENT"))
        return { status: "error" as const, path: skillPath, changed: anyCreated || anyUpdated };
      try {
        writeAtomic(target, content);
        anyCreated = true;
      } catch {
        return { status: "error" as const, path: skillPath, changed: anyCreated || anyUpdated };
      }
    }
  }
  const status: ManagedSkillStatus =
    anyCustom && !anyCreated && !anyUpdated
      ? "skipped_custom"
      : anyUpdated
        ? "updated"
        : anyCreated
          ? "created"
          : "unchanged";
  return { status, path: skillPath, changed: anyCreated || anyUpdated };
};

export async function materializeTaktWorktreeSkills(
  worktreePath: string,
): Promise<MaterializeTaktWorktreeSkillsResult> {
  const skillPath = NodePath.join(worktreePath, ".agents", "skills", "takt-worktree", "SKILL.md");
  const abapPath = NodePath.join(worktreePath, ".agents", "skills", "takt-abap-coding", "SKILL.md");
  const unchanged = (): MaterializeTaktWorktreeSkillsResult => ({
    materialized: false,
    skillPath,
    skills: {
      "takt-worktree": { status: "unchanged", path: skillPath },
      "takt-abap-coding": { status: "unchanged", path: abapPath },
    },
  });
  if (!worktreePath || defaultIsWslUncPath(worktreePath)) return unchanged();
  let realRoot: string;
  try {
    if (!NodeFS.statSync(worktreePath).isDirectory()) return unchanged();
    realRoot = NodeFS.realpathSync(worktreePath);
  } catch {
    return unchanged();
  }
  updateGitExcludes(worktreePath);
  const wt = materializeFiles(worktreePath, realRoot, "takt-worktree", {
    "SKILL.md": TAKT_WORKTREE_SKILL_CONTENT,
  });
  const abap = materializeFiles(
    worktreePath,
    realRoot,
    "takt-abap-coding",
    TAKT_ABAP_CODING_SKILL_FILES,
  );
  return {
    materialized: wt.changed || abap.changed,
    skillPath,
    skills: {
      "takt-worktree": { status: wt.status, path: wt.path },
      "takt-abap-coding": { status: abap.status, path: abap.path },
    },
  };
}
