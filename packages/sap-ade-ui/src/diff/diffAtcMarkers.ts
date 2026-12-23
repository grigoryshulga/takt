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

const PRIORITY_ORDER: Readonly<Record<SapAtcPriority, number>> = {
  P1: 1,
  P2: 2,
  P3: 3,
};

function findingMatchesFilePart(finding: SapAtcFinding, filePath: string): boolean {
  const label = parseSapDiffObjectLabel(filePath);
  if (label.kind !== "sap-object") return false;
  if (label.name.toUpperCase() !== finding.objectName.trim().toUpperCase()) return false;
  const include = (finding.include ?? "").trim().toUpperCase();
  if (label.part === "TESTCLASSES") {
    return include.includes("TEST") || include.endsWith("CCAU");
  }
  if (label.part === "LOCALS_DEF") {
    return include.includes("LOCALS_DEF") || include.endsWith("CCDEF");
  }
  if (label.part === "LOCALS_IMP") {
    return include.includes("LOCALS_IMP") || include.endsWith("CCIMP");
  }
  if (label.part === "MACROS") {
    return include.includes("MACRO") || include.endsWith("CCMAC");
  }
  return true;
}

function resolveFileIndexForFinding(
  files: readonly { readonly path: string }[],
  finding: SapAtcFinding,
): number {
  const objectName = finding.objectName.trim().toUpperCase();
  if (objectName) {
    const exactPartIdx = files.findIndex((file) => findingMatchesFilePart(finding, file.path));
    if (exactPartIdx >= 0) return exactPartIdx;

    const sameNameIdx = files.findIndex((file) => {
      const parsed = parseSapDiffObjectLabel(file.path);
      return (
        parsed.kind === "sap-object" && parsed.name.toUpperCase() === objectName && !parsed.part
      );
    });
    if (sameNameIdx >= 0) return sameNameIdx;
  }

  return files.length > 0 ? 0 : -1;
}

export function buildAtcFindingKey(finding: SapAtcFinding, index: number): string {
  return `${finding.priority}:${finding.objectName}:${finding.line}:${finding.checkId ?? finding.checkTitle}:${index}`;
}

export function mapAtcFindingsToDiffFiles(input: {
  readonly files: readonly { readonly path: string }[];
  readonly findings: readonly SapAtcFinding[];
  readonly declaredSummary?: Partial<SapAtcSummary> | null | undefined;
}): DiffAtcFileMap {
  const sorted = sortAtcFindings(input.findings);
  const summary = summarizeAtcFindings(sorted, input.declaredSummary);
  const orderedFindings: MappedDiffAtcFinding[] = [];
  const markersByFileIndex = new Map<number, Map<number, LineAtcMarker>>();

  sorted.forEach((finding, index) => {
    const fileIndex = resolveFileIndexForFinding(input.files, finding);
    if (fileIndex < 0) return;
    const file = input.files[fileIndex];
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

    let fileMarkers = markersByFileIndex.get(fileIndex);
    if (!fileMarkers) {
      fileMarkers = new Map();
      markersByFileIndex.set(fileIndex, fileMarkers);
    }
    const existing = fileMarkers.get(line);
    if (existing) {
      const highestPriority =
        PRIORITY_ORDER[finding.priority] < PRIORITY_ORDER[existing.highestPriority]
          ? finding.priority
          : existing.highestPriority;
      fileMarkers.set(line, {
        line,
        highestPriority,
        findings: [...existing.findings, mapped],
      });
    } else {
      fileMarkers.set(line, {
        line,
        highestPriority: finding.priority,
        findings: [mapped],
      });
    }
  });

  return {
    orderedFindings,
    markersByFileIndex,
    summary,
  };
}

export function resolveNextAtcIndex(currentIndex: number, total: number, delta: 1 | -1): number {
  if (total <= 0) return 0;
  const normalized = currentIndex < 0 ? 0 : currentIndex % total;
  return (normalized + delta + total) % total;
}

export function findDiffFileIndexForUnitTarget(
  files: readonly { readonly path: string }[],
  objectName: string | undefined,
): number {
  if (files.length === 0) return -1;
  const normalized = (objectName ?? "").trim().toUpperCase();
  if (!normalized) return 0;
  const exactMain = files.findIndex((file) => {
    const parsed = parseSapDiffObjectLabel(file.path);
    return parsed.kind === "sap-object" && parsed.name.toUpperCase() === normalized && !parsed.part;
  });
  if (exactMain >= 0) return exactMain;
  const anyMatch = files.findIndex((file) => {
    const parsed = parseSapDiffObjectLabel(file.path);
    return parsed.kind === "sap-object" && parsed.name.toUpperCase() === normalized;
  });
  return anyMatch >= 0 ? anyMatch : 0;
}

export function formatAtcSummaryChipDesktop(summary: SapAtcSummary): string {
  return `ATC P1 ${summary.p1} P2 ${summary.p2} P3 ${summary.p3}`;
}

export function formatAtcSummaryChipNarrow(summary: SapAtcSummary): string {
  return `ATC ${summary.total}`;
}
