// oxlint-disable effecttsgo/node-builtin-import -- Materializes managed local SAP ADE skills and updates .git/info/exclude.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ABAP_CODING_SKILL_BUNDLE_SHA256,
  ABAP_CODING_SKILL_FILES,
  ABAP_CODING_SKILL_VERSION,
} from "./abapCodingSkill.generated.ts";
import { defaultIsWslUncPath } from "./ports/workspaceT3.ts";
import {
  SAP_WORKTREE_SKILL_CONTENT,
  SAP_WORKTREE_SKILL_MARKER,
} from "./sapWorktreeSkill.generated.ts";

export {
  ABAP_CODING_SKILL_BUNDLE_SHA256,
  ABAP_CODING_SKILL_FILES,
  ABAP_CODING_SKILL_VERSION,
  SAP_WORKTREE_SKILL_CONTENT,
  SAP_WORKTREE_SKILL_MARKER,
};

export const SAP_WORKTREE_SKILL_MARKER_PREFIX = "<!-- sap-ade-managed-skill:";

const MANAGED_SKILL_MARKER_LINE_RE = /^<!-- sap-ade-managed-skill:(?:(?!-->)[^\r\n])+-->$/;

const EXCLUDE_ENTRIES = [
  ".agents/skills/sap-worktree/",
  ".agents/skills/abap-coding/",
  ".sap-ade/",
] as const;

export type ManagedSkillSlug = "sap-worktree" | "abap-coding";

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

export interface MaterializeSapWorktreeSkillResult {
  readonly materialized: boolean;
  readonly skillPath: string;
  readonly skills: Readonly<Record<ManagedSkillSlug, ManagedSkillMaterializationOutcome>>;
}

interface InternalSkillOutcome extends ManagedSkillMaterializationOutcome {
  readonly changed: boolean;
}

const isErrorCode = (error: unknown, code: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  (error as { code?: unknown }).code === code;

const isNotFoundError = (error: unknown): boolean => isErrorCode(error, "ENOENT");

const isWithin = (parent: string, child: string): boolean => {
  const prefix = parent.endsWith(NodePath.sep) ? parent : `${parent}${NodePath.sep}`;
  return child === parent || child.startsWith(prefix);
};

const isTempArtifactFileName = (fileName: string): boolean =>
  fileName.startsWith(".") && fileName.endsWith(".tmp");

/**
 * Checks whether a Markdown file begins with a managed-skill HTML comment marker as its
 * first non-empty line (or first non-empty line immediately following YAML frontmatter).
 * Never matches markers quoted inside fenced code blocks or later body paragraphs.
 */
export const isManagedSkillFile = (content: string): boolean => {
  const lines = content.split("\n");
  let startIndex = 0;

  if (lines.length > 0 && (lines[0] ?? "").replace(/\r$/, "") === "---") {
    let closingIndex = -1;
    for (let index = 1; index < lines.length; index += 1) {
      const line = (lines[index] ?? "").replace(/\r$/, "");
      if (line === "---") {
        closingIndex = index;
        break;
      }
      if (line.startsWith("```") || line.startsWith("# ")) {
        break;
      }
    }
    if (closingIndex !== -1) {
      startIndex = closingIndex + 1;
    }
  }

  for (let index = startIndex; index < lines.length; index += 1) {
    const line = (lines[index] ?? "").replace(/\r$/, "");
    if (line.trim().length === 0) continue;
    return MANAGED_SKILL_MARKER_LINE_RE.test(line);
  }

  return false;
};

const writeFileAtomic = (targetPath: string, content: string, ensureParentDir = false): void => {
  const dir = NodePath.dirname(targetPath);
  if (ensureParentDir) {
    NodeFS.mkdirSync(dir, { recursive: true });
  }
  const tempPath = NodePath.join(
    dir,
    `.${NodePath.basename(targetPath)}.${NodeCrypto.randomUUID()}.tmp`,
  );
  try {
    NodeFS.writeFileSync(tempPath, content, { encoding: "utf8", flag: "wx" });
    NodeFS.renameSync(tempPath, targetPath);
  } catch (error) {
    try {
      NodeFS.unlinkSync(tempPath);
    } catch {
      // Ignore cleanup errors when removing a partial temp file.
    }
    throw error;
  }
};

type DirChainCheckResult = "ok" | "missing" | "unsafe" | "error";

const ensureSafeDirectoryChain = (
  rootDir: string,
  rootRealPath: string,
  segments: ReadonlyArray<string>,
  create: boolean,
): DirChainCheckResult => {
  let current = rootDir;
  for (const segment of segments) {
    current = NodePath.join(current, segment);
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.lstatSync(current);
    } catch (error) {
      if (!isNotFoundError(error)) return "error";
      if (!create) return "missing";
      try {
        NodeFS.mkdirSync(current);
      } catch (mkdirError) {
        if (!isErrorCode(mkdirError, "EEXIST")) {
          return "error";
        }
      }
      try {
        stat = NodeFS.lstatSync(current);
      } catch {
        return "error";
      }
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      return stat.isSymbolicLink() ? "unsafe" : "error";
    }
    try {
      if (!isWithin(rootRealPath, NodeFS.realpathSync(current))) {
        return "unsafe";
      }
    } catch {
      return "unsafe";
    }
  }
  return "ok";
};

type FileInspectionResult = "missing" | "file" | "unsafe" | "error";

const inspectSafeTargetFile = (targetPath: string, rootRealPath: string): FileInspectionResult => {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.lstatSync(targetPath);
  } catch (error) {
    return isNotFoundError(error) ? "missing" : "error";
  }
  if (stat.isSymbolicLink()) return "unsafe";
  if (!stat.isFile()) return "error";
  try {
    return isWithin(rootRealPath, NodeFS.realpathSync(targetPath)) ? "file" : "unsafe";
  } catch {
    return "unsafe";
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
  writeFileAtomic(excludePath, `${prefix}${missing.join("\n")}\n`, true);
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

const materializeSingleFileSkill = (
  worktreePath: string,
  worktreeRealPath: string,
  slug: ManagedSkillSlug,
  expectedContent: string,
): InternalSkillOutcome => {
  const skillDirSegments = [".agents", "skills", slug];
  const skillPath = NodePath.join(worktreePath, ...skillDirSegments, "SKILL.md");

  try {
    const dirCheck = ensureSafeDirectoryChain(
      worktreePath,
      worktreeRealPath,
      skillDirSegments,
      false,
    );
    if (dirCheck === "unsafe") {
      return { status: "skipped_unsafe", path: skillPath, changed: false };
    }
    if (dirCheck === "error") {
      return { status: "error", path: skillPath, changed: false };
    }

    let existed = false;
    if (dirCheck === "ok") {
      const fileState = inspectSafeTargetFile(skillPath, worktreeRealPath);
      if (fileState === "unsafe") {
        return { status: "skipped_unsafe", path: skillPath, changed: false };
      }
      if (fileState === "error") {
        return { status: "error", path: skillPath, changed: false };
      }
      if (fileState === "file") {
        existed = true;
        const current = NodeFS.readFileSync(skillPath, "utf8");
        if (!isManagedSkillFile(current)) {
          return { status: "skipped_custom", path: skillPath, changed: false };
        }
        if (current === expectedContent) {
          return { status: "unchanged", path: skillPath, changed: false };
        }
      }
    } else {
      const createdDir = ensureSafeDirectoryChain(
        worktreePath,
        worktreeRealPath,
        skillDirSegments,
        true,
      );
      if (createdDir === "unsafe") {
        return { status: "skipped_unsafe", path: skillPath, changed: false };
      }
      if (createdDir !== "ok") {
        return { status: "error", path: skillPath, changed: false };
      }
    }

    writeFileAtomic(skillPath, expectedContent);
    return {
      status: existed ? "updated" : "created",
      path: skillPath,
      changed: true,
    };
  } catch {
    return { status: "error", path: skillPath, changed: false };
  }
};

const cleanupStaleManagedReferences = (
  referencesDir: string,
  worktreeRealPath: string,
  expectedRelPaths: ReadonlySet<string>,
): { readonly removedAny: boolean; readonly hadUnsafe: boolean; readonly hadError: boolean } => {
  let removedAny = false;
  let hadUnsafe = false;
  let hadError = false;

  const walk = (currentDir: string, subSegments: ReadonlyArray<string>): void => {
    let entries: ReadonlyArray<NodeFS.Dirent>;
    try {
      entries = NodeFS.readdirSync(currentDir, { withFileTypes: true });
    } catch (error) {
      if (!isNotFoundError(error)) {
        hadError = true;
      }
      return;
    }

    for (const entry of entries) {
      const fullPath = NodePath.join(currentDir, entry.name);
      let stat: NodeFS.Stats;
      try {
        stat = NodeFS.lstatSync(fullPath);
      } catch (error) {
        if (!isNotFoundError(error)) {
          hadError = true;
        }
        continue;
      }

      if (stat.isSymbolicLink()) {
        hadUnsafe = true;
        continue;
      }

      let realPath: string;
      try {
        realPath = NodeFS.realpathSync(fullPath);
      } catch {
        hadUnsafe = true;
        continue;
      }
      if (!isWithin(worktreeRealPath, realPath)) {
        hadUnsafe = true;
        continue;
      }

      if (stat.isDirectory()) {
        walk(fullPath, [...subSegments, entry.name]);
        continue;
      }

      if (!stat.isFile() || isTempArtifactFileName(entry.name)) {
        continue;
      }

      const relPosix = NodePath.posix.join("references", ...subSegments, entry.name);
      if (expectedRelPaths.has(relPosix)) {
        continue;
      }

      let content: string;
      try {
        content = NodeFS.readFileSync(fullPath, "utf8");
      } catch (error) {
        if (!isNotFoundError(error)) {
          hadError = true;
        }
        continue;
      }
      if (!isManagedSkillFile(content)) {
        continue;
      }

      try {
        NodeFS.unlinkSync(fullPath);
        removedAny = true;
      } catch (error) {
        if (!isNotFoundError(error)) {
          hadError = true;
        }
      }
    }
  };

  walk(referencesDir, []);
  return { removedAny, hadUnsafe, hadError };
};

const materializeAbapCodingSkill = (
  worktreePath: string,
  worktreeRealPath: string,
): InternalSkillOutcome => {
  const skillDirSegments = [".agents", "skills", "abap-coding"];
  const skillRootDir = NodePath.join(worktreePath, ...skillDirSegments);
  const skillMdPath = NodePath.join(skillRootDir, "SKILL.md");
  const expectedSkillMd = ABAP_CODING_SKILL_FILES["SKILL.md"];
  if (expectedSkillMd === undefined) {
    return { status: "error", path: skillMdPath, changed: false };
  }

  let hadError = false;
  let hadUnsafe = false;
  let skillMdCreated = false;
  let anyChanged = false;

  try {
    const dirCheck = ensureSafeDirectoryChain(
      worktreePath,
      worktreeRealPath,
      skillDirSegments,
      false,
    );
    if (dirCheck === "unsafe") {
      return { status: "skipped_unsafe", path: skillMdPath, changed: false };
    }
    if (dirCheck === "error") {
      return { status: "error", path: skillMdPath, changed: false };
    }

    let skillMdState: FileInspectionResult = "missing";
    let currentSkillMd: string | undefined;
    if (dirCheck === "ok") {
      skillMdState = inspectSafeTargetFile(skillMdPath, worktreeRealPath);
      if (skillMdState === "unsafe") {
        return { status: "skipped_unsafe", path: skillMdPath, changed: false };
      }
      if (skillMdState === "error") {
        return { status: "error", path: skillMdPath, changed: false };
      }
      if (skillMdState === "file") {
        currentSkillMd = NodeFS.readFileSync(skillMdPath, "utf8");
        if (!isManagedSkillFile(currentSkillMd)) {
          return { status: "skipped_custom", path: skillMdPath, changed: false };
        }
      }
    } else {
      const createdDir = ensureSafeDirectoryChain(
        worktreePath,
        worktreeRealPath,
        skillDirSegments,
        true,
      );
      if (createdDir === "unsafe") {
        return { status: "skipped_unsafe", path: skillMdPath, changed: false };
      }
      if (createdDir !== "ok") {
        return { status: "error", path: skillMdPath, changed: false };
      }
    }

    if (skillMdState === "missing") {
      writeFileAtomic(skillMdPath, expectedSkillMd);
      skillMdCreated = true;
      anyChanged = true;
    } else if (currentSkillMd !== expectedSkillMd) {
      writeFileAtomic(skillMdPath, expectedSkillMd);
      anyChanged = true;
    }

    const referencesSegments = [...skillDirSegments, "references"];
    const referencesDirCheck = ensureSafeDirectoryChain(
      worktreePath,
      worktreeRealPath,
      referencesSegments,
      true,
    );
    if (referencesDirCheck === "unsafe") {
      hadUnsafe = true;
    } else if (referencesDirCheck !== "ok") {
      hadError = true;
    } else {
      const expectedRelPaths = new Set(Object.keys(ABAP_CODING_SKILL_FILES));

      for (const [relPath, expectedContent] of Object.entries(ABAP_CODING_SKILL_FILES)) {
        if (relPath === "SKILL.md") continue;
        const targetPath = NodePath.join(skillRootDir, ...relPath.split("/"));
        const fileState = inspectSafeTargetFile(targetPath, worktreeRealPath);
        if (fileState === "unsafe") {
          hadUnsafe = true;
          continue;
        }
        if (fileState === "error") {
          hadError = true;
          continue;
        }
        try {
          if (fileState === "file") {
            const current = NodeFS.readFileSync(targetPath, "utf8");
            if (!isManagedSkillFile(current)) {
              continue;
            }
            if (current === expectedContent) {
              continue;
            }
          }
          writeFileAtomic(targetPath, expectedContent);
          anyChanged = true;
        } catch {
          hadError = true;
        }
      }

      const cleanup = cleanupStaleManagedReferences(
        NodePath.join(worktreePath, ...referencesSegments),
        worktreeRealPath,
        expectedRelPaths,
      );
      if (cleanup.removedAny) {
        anyChanged = true;
      }
      if (cleanup.hadUnsafe) {
        hadUnsafe = true;
      }
      if (cleanup.hadError) {
        hadError = true;
      }
    }
  } catch {
    hadError = true;
  }

  let status: ManagedSkillStatus;
  if (hadError) {
    status = "error";
  } else if (hadUnsafe) {
    status = "skipped_unsafe";
  } else if (skillMdCreated) {
    status = "created";
  } else if (anyChanged) {
    status = "updated";
  } else {
    status = "unchanged";
  }

  return { status, path: skillMdPath, changed: anyChanged };
};

/**
 * Materializes managed SAP ADE skills (`sap-worktree` and `abap-coding` with references)
 * idempotently inside `<worktreePath>/.agents/skills/` and keeps `git status` clean via
 * `.git/info/exclude` (never modifying `.gitignore`).
 */
export async function materializeSapWorktreeSkill(
  worktreePath: string,
): Promise<MaterializeSapWorktreeSkillResult> {
  const skillPath = NodePath.join(worktreePath, ".agents", "skills", "sap-worktree", "SKILL.md");
  const abapCodingSkillPath = NodePath.join(
    worktreePath,
    ".agents",
    "skills",
    "abap-coding",
    "SKILL.md",
  );

  const unchangedResult = (): MaterializeSapWorktreeSkillResult => ({
    materialized: false,
    skillPath,
    skills: {
      "sap-worktree": { status: "unchanged", path: skillPath },
      "abap-coding": { status: "unchanged", path: abapCodingSkillPath },
    },
  });

  if (!worktreePath || defaultIsWslUncPath(worktreePath)) {
    return unchangedResult();
  }

  let stat: NodeFS.Stats;
  let worktreeRealPath: string;
  try {
    stat = NodeFS.statSync(worktreePath);
    if (!stat.isDirectory()) {
      return unchangedResult();
    }
    worktreeRealPath = NodeFS.realpathSync(worktreePath);
  } catch {
    return unchangedResult();
  }

  for (const excludePath of resolveGitExcludeFiles(worktreePath)) {
    try {
      ensureExcludeEntries(excludePath);
    } catch {
      // Non-fatal: keep skill materialization resilient if git metadata is read-only.
    }
  }

  const sapWorktreeOutcome = materializeSingleFileSkill(
    worktreePath,
    worktreeRealPath,
    "sap-worktree",
    SAP_WORKTREE_SKILL_CONTENT,
  );
  const abapCodingOutcome = materializeAbapCodingSkill(worktreePath, worktreeRealPath);

  return {
    materialized: sapWorktreeOutcome.changed || abapCodingOutcome.changed,
    skillPath,
    skills: {
      "sap-worktree": {
        status: sapWorktreeOutcome.status,
        path: sapWorktreeOutcome.path,
      },
      "abap-coding": {
        status: abapCodingOutcome.status,
        path: abapCodingOutcome.path,
      },
    },
  };
}
