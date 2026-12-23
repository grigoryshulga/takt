import { inferSapObjectFromPath } from "../worktree/unifiedObjectsModel";

export type SapDiffClassPart = "TESTCLASSES" | "LOCALS_DEF" | "LOCALS_IMP" | "MACROS";

export interface SapDiffObjectLabel {
  readonly kind: "sap-object";
  readonly objectType: string;
  readonly name: string;
  readonly part: SapDiffClassPart | null;
  readonly isRename: boolean;
  readonly previousName: string | null;
  readonly previousPart: SapDiffClassPart | null;
  readonly rawPath: string;
  readonly cleanPath: string;
  readonly previousCleanPath: string | null;
  readonly tooltip: string;
}

export interface SapDiffFileLabel {
  readonly kind: "file";
  readonly path: string;
  readonly isRename: boolean;
  readonly previousPath: string | null;
  readonly rawPath: string;
  readonly cleanPath: string;
  readonly previousCleanPath: string | null;
  readonly tooltip: string;
}

export type ParsedSapDiffObjectLabel = SapDiffObjectLabel | SapDiffFileLabel;

const CLASS_PART_SUFFIX_PATTERNS: ReadonlyArray<{
  readonly suffix: string;
  readonly part: SapDiffClassPart;
}> = [
  { suffix: ".clas.testclasses.abap", part: "TESTCLASSES" },
  { suffix: ".clas.locals_def.abap", part: "LOCALS_DEF" },
  { suffix: ".clas.locals_imp.abap", part: "LOCALS_IMP" },
  { suffix: ".clas.macros.abap", part: "MACROS" },
];

const INCLUDE_FILE_PATTERN = /^([a-z0-9_#]+)\.incl\.(?:abap|xml)$/;
const UNIFIED_HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/**
 * Reconciles the trailing-newline off-by-one hunk header emitted by the Go sidecar
 * when both old/new counts include an unemitted EOF split element.
 */
export function normalizeSapUnifiedDiffHunks(patch: string): string {
  if (!patch.includes("@@ -")) return patch;
  const lines = patch.split("\n");
  let changed = false;
  let i = 0;

  const isFileHeaderAt = (index: number): boolean => {
    const cur = (lines[index] ?? "").replace(/\r$/, "");
    if (cur.startsWith("diff --git ")) return true;
    if (!cur.startsWith("--- ")) return false;
    const next = (lines[index + 1] ?? "").replace(/\r$/, "");
    const afterNext = (lines[index + 2] ?? "").replace(/\r$/, "");
    return next.startsWith("+++ ") && UNIFIED_HUNK_HEADER_RE.test(afterNext);
  };

  while (i < lines.length) {
    const line = lines[i]!;
    const hasCr = line.endsWith("\r");
    const stripped = hasCr ? line.slice(0, -1) : line;
    const match = UNIFIED_HUNK_HEADER_RE.exec(stripped);
    if (!match) {
      i += 1;
      continue;
    }

    const oldStart = match[1]!;
    const declaredOld = match[2] === undefined ? 1 : Number.parseInt(match[2], 10);
    const newStart = match[3]!;
    const declaredNew = match[4] === undefined ? 1 : Number.parseInt(match[4], 10);
    const suffix = match[5] ?? "";

    let actualOld = 0;
    let actualNew = 0;
    let intact = true;
    let j = i + 1;
    while (j < lines.length) {
      const bodyRaw = lines[j]!;
      const body = bodyRaw.endsWith("\r") ? bodyRaw.slice(0, -1) : bodyRaw;
      if (body.startsWith("@@ ") || isFileHeaderAt(j)) {
        break;
      }
      if (body.startsWith(" ")) {
        actualOld += 1;
        actualNew += 1;
      } else if (body.startsWith("-")) {
        actualOld += 1;
      } else if (body.startsWith("+")) {
        actualNew += 1;
      } else if (body.startsWith("\\")) {
        // "\ No newline at end of file" does not affect line counts.
      } else if (body.length === 0) {
        let k = j + 1;
        while (k < lines.length && lines[k]!.replace(/\r$/, "").length === 0) k += 1;
        const nextLine = k < lines.length ? lines[k]!.replace(/\r$/, "") : "";
        if (k < lines.length && !nextLine.startsWith("@@ ") && !isFileHeaderAt(k)) {
          intact = false;
        }
        break;
      } else {
        intact = false;
        break;
      }
      j += 1;
    }

    if (
      intact &&
      (actualOld > 0 || actualNew > 0) &&
      declaredOld - actualOld === 1 &&
      declaredNew - actualNew === 1
    ) {
      lines[i] =
        `@@ -${oldStart},${actualOld} +${newStart},${actualNew} @@${suffix}${hasCr ? "\r" : ""}`;
      changed = true;
    }

    i = j;
  }

  return changed ? lines.join("\n") : patch;
}

export function stripGitDiffPrefix(path: string): string {
  const trimmed = path.trim();
  return trimmed.replace(/^(?:a|b)\//, "");
}

export function isSapTestClassPath(path: string): boolean {
  const clean = stripGitDiffPrefix(path).toLowerCase();
  return clean.endsWith(".clas.testclasses.abap");
}

function detectClassPart(cleanPath: string): SapDiffClassPart | null {
  const lower = cleanPath.toLowerCase();
  for (const { suffix, part } of CLASS_PART_SUFFIX_PATTERNS) {
    if (lower.endsWith(suffix)) return part;
  }
  return null;
}

function parseSingleSapObject(
  cleanPath: string,
): { readonly type: string; readonly name: string; readonly part: SapDiffClassPart | null } | null {
  const inferred = inferSapObjectFromPath(cleanPath);
  if (inferred) {
    return {
      type: inferred.type.toUpperCase(),
      name: inferred.name.toUpperCase(),
      part: inferred.type.toUpperCase() === "CLAS" ? detectClassPart(cleanPath) : null,
    };
  }
  const fileName = (cleanPath.split(/[\\/]/).pop() ?? "").toLowerCase();
  const inclMatch = INCLUDE_FILE_PATTERN.exec(fileName);
  if (inclMatch?.[1]) {
    return {
      type: "INCL",
      name: inclMatch[1].replaceAll("#", "/").toUpperCase(),
      part: null,
    };
  }
  return null;
}

export function parseSapDiffObjectLabel(
  path: string,
  previousPath?: string | null,
): ParsedSapDiffObjectLabel {
  const rawPath = path.trim();
  const cleanPath = stripGitDiffPrefix(rawPath);
  const previousClean =
    typeof previousPath === "string" && previousPath.trim().length > 0
      ? stripGitDiffPrefix(previousPath)
      : null;
  const isRename = previousClean !== null && previousClean !== cleanPath;
  const tooltip = isRename ? `${previousClean} → ${cleanPath}` : rawPath || cleanPath;

  const currentObj = parseSingleSapObject(cleanPath);
  const previousObj = isRename && previousClean ? parseSingleSapObject(previousClean) : null;

  if (currentObj && (!isRename || previousObj)) {
    return {
      kind: "sap-object",
      objectType: currentObj.type,
      name: currentObj.name,
      part: currentObj.part,
      isRename,
      previousName: isRename ? (previousObj?.name ?? null) : null,
      previousPart: isRename ? (previousObj?.part ?? null) : null,
      rawPath,
      cleanPath,
      previousCleanPath: isRename ? previousClean : null,
      tooltip,
    };
  }

  return {
    kind: "file",
    path: cleanPath,
    isRename,
    previousPath: isRename ? previousClean : null,
    rawPath,
    cleanPath,
    previousCleanPath: isRename ? previousClean : null,
    tooltip,
  };
}
