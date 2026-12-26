import { parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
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

const CLASS_PARTS: readonly [string, SapDiffClassPart][] = [
  [".clas.testclasses.abap", "TESTCLASSES"],
  [".clas.locals_def.abap", "LOCALS_DEF"],
  [".clas.locals_imp.abap", "LOCALS_IMP"],
  [".clas.macros.abap", "MACROS"],
];
const INCL_RE = /^([a-z0-9_#]+)\.incl\.(?:abap|xml)$/;
const HUNK_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

/** Reconciles Go sidecar off-by-one EOF hunk headers when both counts exceed actual lines by 1. */
export function normalizeSapUnifiedDiffHunks(patch: string): string {
  if (!patch.includes("@@ -")) return patch;
  const lines = patch.split("\n");
  let changed = false;
  const stripCr = (s: string | undefined) => (s ?? "").replace(/\r$/, "");
  const isFileHdr = (idx: number) => {
    const cur = stripCr(lines[idx]);
    return (
      cur.startsWith("diff --git ") ||
      (cur.startsWith("--- ") &&
        stripCr(lines[idx + 1]).startsWith("+++ ") &&
        HUNK_RE.test(stripCr(lines[idx + 2])))
    );
  };

  for (let i = 0; i < lines.length;) {
    const raw = lines[i]!;
    const hasCr = raw.endsWith("\r");
    const m = HUNK_RE.exec(hasCr ? raw.slice(0, -1) : raw);
    if (!m) {
      i += 1;
      continue;
    }
    const declOld = m[2] === undefined ? 1 : Number.parseInt(m[2], 10);
    const declNew = m[4] === undefined ? 1 : Number.parseInt(m[4], 10);
    let actOld = 0;
    let actNew = 0;
    let intact = true;
    let j = i + 1;
    while (j < lines.length) {
      const b = stripCr(lines[j]);
      if (b.startsWith("@@ ") || isFileHdr(j)) break;
      if (b.startsWith(" ")) {
        actOld += 1;
        actNew += 1;
      } else if (b.startsWith("-")) actOld += 1;
      else if (b.startsWith("+")) actNew += 1;
      else if (b.startsWith("\\")) {
        // "\ No newline at end of file"
      } else if (b.length === 0) {
        let k = j + 1;
        while (k < lines.length && stripCr(lines[k]).length === 0) k += 1;
        if (k < lines.length && !stripCr(lines[k]).startsWith("@@ ") && !isFileHdr(k))
          intact = false;
        break;
      } else {
        intact = false;
        break;
      }
      j += 1;
    }
    if (intact && (actOld > 0 || actNew > 0) && declOld - actOld === 1 && declNew - actNew === 1) {
      lines[i] = `@@ -${m[1]},${actOld} +${m[3]},${actNew} @@${m[5] ?? ""}${hasCr ? "\r" : ""}`;
      changed = true;
    }
    i = j;
  }
  return changed ? lines.join("\n") : patch;
}

export function parseSapPatchFiles(patch: string): readonly FileDiffMetadata[] {
  const trimmed = patch.trim();
  if (!trimmed) return [];
  try {
    return parsePatchFiles(normalizeSapUnifiedDiffHunks(trimmed)).flatMap((g) => g.files);
  } catch {
    return [];
  }
}

export const stripGitDiffPrefix = (path: string): string => path.trim().replace(/^(?:a|b)\//, "");
export const isSapTestClassPath = (path: string): boolean =>
  stripGitDiffPrefix(path).toLowerCase().endsWith(".clas.testclasses.abap");

function parseSingle(clean: string) {
  const inf = inferSapObjectFromPath(clean);
  if (inf) {
    const type = inf.type.toUpperCase();
    const lower = clean.toLowerCase();
    const part =
      type === "CLAS" ? (CLASS_PARTS.find(([s]) => lower.endsWith(s))?.[1] ?? null) : null;
    return { type, name: inf.name.toUpperCase(), part };
  }
  const m = INCL_RE.exec((clean.split(/[\\/]/).pop() ?? "").toLowerCase());
  return m?.[1]
    ? { type: "INCL", name: m[1].replaceAll("#", "/").toUpperCase(), part: null }
    : null;
}

export function parseSapDiffObjectLabel(
  path: string,
  previousPath?: string | null,
): ParsedSapDiffObjectLabel {
  const rawPath = path.trim();
  const cleanPath = stripGitDiffPrefix(rawPath);
  const prevClean =
    typeof previousPath === "string" && previousPath.trim()
      ? stripGitDiffPrefix(previousPath)
      : null;
  const isRename = prevClean !== null && prevClean !== cleanPath;
  const tooltip = isRename ? `${prevClean} → ${cleanPath}` : rawPath || cleanPath;
  const cur = parseSingle(cleanPath);
  const prev = isRename && prevClean ? parseSingle(prevClean) : null;

  if (cur && (!isRename || prev)) {
    return {
      kind: "sap-object",
      objectType: cur.type,
      name: cur.name,
      part: cur.part,
      isRename,
      previousName: isRename ? (prev?.name ?? null) : null,
      previousPart: isRename ? (prev?.part ?? null) : null,
      rawPath,
      cleanPath,
      previousCleanPath: isRename ? prevClean : null,
      tooltip,
    };
  }
  return {
    kind: "file",
    path: cleanPath,
    isRename,
    previousPath: isRename ? prevClean : null,
    rawPath,
    cleanPath,
    previousCleanPath: isRename ? prevClean : null,
    tooltip,
  };
}
