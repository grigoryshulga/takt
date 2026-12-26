import { sortAtcFindings, summarizeAtcFindings } from "../atc/atcModel";
import type { SapAtcFinding, SapAtcPriority, SapAtcSummary } from "../core/sapRpcTypes";
import { parseSapDiffObjectLabel } from "../pr/sapDiffObjectLabel";

export interface MappedDiffAtcFinding {
  readonly key: string;
  readonly finding: SapAtcFinding;
  readonly fileIndex: number;
  readonly path: string;
  readonly line: number;
}

export interface LineAtcMarker {
  readonly line: number;
  readonly highestPriority: SapAtcPriority;
  readonly findings: readonly MappedDiffAtcFinding[];
}

export interface DiffAtcFileMap {
  readonly orderedFindings: readonly MappedDiffAtcFinding[];
  readonly markersByFileIndex: ReadonlyMap<number, ReadonlyMap<number, LineAtcMarker>>;
  readonly summary: SapAtcSummary;
}

const PRI_ORD: Record<SapAtcPriority, number> = { P1: 1, P2: 2, P3: 3 };
const PART_HINT: Record<string, [string, string]> = {
  TESTCLASSES: ["TEST", "CCAU"],
  LOCALS_DEF: ["LOCALS_DEF", "CCDEF"],
  LOCALS_IMP: ["LOCALS_IMP", "CCIMP"],
  MACROS: ["MACRO", "CCMAC"],
};

function findFileByObject(
  files: readonly { readonly path: string }[],
  objectName: string | undefined,
  include?: string | null,
): number {
  if (!files.length) return -1;
  const name = (objectName ?? "").trim().toUpperCase();
  if (!name) return 0;
  const inc = (include ?? "").trim().toUpperCase();
  const parsed = files.map((f) => parseSapDiffObjectLabel(f.path));
  const matchPart = parsed.findIndex((p) => {
    if (p.kind !== "sap-object" || p.name.toUpperCase() !== name) return false;
    const hint = p.part ? PART_HINT[p.part] : undefined;
    return !hint || inc.includes(hint[0]) || inc.endsWith(hint[1]);
  });
  if (matchPart >= 0) return matchPart;
  const main = parsed.findIndex(
    (p) => p.kind === "sap-object" && p.name.toUpperCase() === name && !p.part,
  );
  if (main >= 0) return main;
  const any = parsed.findIndex((p) => p.kind === "sap-object" && p.name.toUpperCase() === name);
  return any >= 0 ? any : 0;
}

export const buildAtcFindingKey = (f: SapAtcFinding, index: number): string =>
  `${f.priority}:${f.objectName}:${f.line}:${f.checkId ?? f.checkTitle}:${index}`;

export function mapAtcFindingsToDiffFiles(input: {
  readonly files: readonly { readonly path: string }[];
  readonly findings: readonly SapAtcFinding[];
  readonly declaredSummary?: Partial<SapAtcSummary> | null | undefined;
}): DiffAtcFileMap {
  const sorted = sortAtcFindings(input.findings);
  const orderedFindings: MappedDiffAtcFinding[] = [];
  const markersByFileIndex = new Map<number, Map<number, LineAtcMarker>>();
  sorted.forEach((finding, index) => {
    const fileIndex = findFileByObject(input.files, finding.objectName, finding.include);
    const file = fileIndex >= 0 ? input.files[fileIndex] : undefined;
    if (!file) return;
    const line = finding.line > 0 ? Math.trunc(finding.line) : 1;
    const mapped: MappedDiffAtcFinding = {
      key: buildAtcFindingKey(finding, index),
      finding,
      fileIndex,
      path: file.path,
      line,
    };
    orderedFindings.push(mapped);
    const fm = markersByFileIndex.get(fileIndex) ?? new Map<number, LineAtcMarker>();
    markersByFileIndex.set(fileIndex, fm);
    const prev = fm.get(line);
    fm.set(
      line,
      prev
        ? {
            line,
            highestPriority:
              PRI_ORD[finding.priority] < PRI_ORD[prev.highestPriority]
                ? finding.priority
                : prev.highestPriority,
            findings: [...prev.findings, mapped],
          }
        : { line, highestPriority: finding.priority, findings: [mapped] },
    );
  });
  return {
    orderedFindings,
    markersByFileIndex,
    summary: summarizeAtcFindings(sorted, input.declaredSummary),
  };
}

export const resolveNextAtcIndex = (cur: number, total: number, delta: 1 | -1): number =>
  total <= 0 ? 0 : ((cur < 0 ? 0 : cur % total) + delta + total) % total;

export const findDiffFileIndexForUnitTarget = (
  files: readonly { readonly path: string }[],
  objectName: string | undefined,
): number => findFileByObject(files, objectName);

export const formatAtcSummaryChipDesktop = (s: SapAtcSummary): string =>
  `ATC P1 ${s.p1} P2 ${s.p2} P3 ${s.p3}`;
export const formatAtcSummaryChipNarrow = (s: SapAtcSummary): string => `ATC ${s.total}`;
