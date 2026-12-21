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
