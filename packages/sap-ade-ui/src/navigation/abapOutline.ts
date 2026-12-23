import type {
  AbapOutlineNode,
  AbaplintSymbolKind,
  AbaplintVisibility,
} from "../abaplint/abaplintTypes";
import { isEditableShortcutTarget } from "./navigationHistory";

export type AbapOutlineSectionId =
  | "public"
  | "protected"
  | "private"
  | "types_constants"
  | "forms"
  | "functions"
  | "events"
  | "interfaces"
  | "other";

export type AbapOutlineKindBadge = "I" | "M" | "A" | "T" | "C" | "F" | "E" | "K";

export interface AbapOutlineEntry {
  readonly id: string;
  readonly name: string;
  readonly kind: AbaplintSymbolKind;
  readonly badge: AbapOutlineKindBadge;
  readonly visibility?: AbaplintVisibility | undefined;
  readonly sectionId: AbapOutlineSectionId;
  readonly sectionLabel: string;
  /** 1-based primary jump line (prefers implementation line when available). */
  readonly line: number;
  readonly col: number;
  readonly endLine?: number | undefined;
  readonly definitionLine?: number | undefined;
  readonly definitionEndLine?: number | undefined;
  readonly implementationLine?: number | undefined;
  readonly implementationEndLine?: number | undefined;
  readonly parentName?: string | undefined;
  readonly parentKind?: AbaplintSymbolKind | undefined;
  readonly isInterfaceMethod: boolean;
  readonly hasDefAndImpl: boolean;
}

export interface AbapOutlineGroup {
  readonly id: AbapOutlineSectionId;
  readonly label: string;
  readonly entries: readonly AbapOutlineEntry[];
}

export interface AbapBreadcrumbSegment {
  readonly id: string;
  readonly label: string;
  readonly kind: "object" | "section" | "symbol";
  readonly objectType?: string | undefined;
  readonly line?: number | undefined;
  readonly entry?: AbapOutlineEntry | undefined;
}

export interface AbapOutlineRootMeta {
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
}

export interface OutlineShortcutEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly target: EventTarget | null;
}

const SECTION_LABELS: Readonly<Record<AbapOutlineSectionId, string>> = {
  public: "Public section",
  protected: "Protected section",
  private: "Private section",
  types_constants: "Types & constants",
  forms: "Forms",
  functions: "Functions",
  events: "Events",
  interfaces: "Interfaces",
  other: "Other",
};

const COMPACT_SECTION_LABELS: Readonly<Record<AbapOutlineSectionId, string | undefined>> = {
  public: "Public",
  protected: "Protected",
  private: "Private",
  types_constants: "Types",
  forms: undefined,
  functions: undefined,
  events: undefined,
  interfaces: undefined,
  other: undefined,
};

const SECTION_ORDER: readonly AbapOutlineSectionId[] = [
  "public",
  "protected",
  "private",
  "types_constants",
  "forms",
  "functions",
  "events",
  "interfaces",
  "other",
];

export function getOutlineKindBadge(
  node: Pick<AbapOutlineNode, "kind" | "name">,
): AbapOutlineKindBadge {
  if (node.kind === "method") {
    return node.name.includes("~") ? "I" : "M";
  }
  if (node.kind === "alias") return "I";
  if (node.kind === "attribute" || node.kind === "variable") return "A";
  if (node.kind === "type") return "T";
  if (node.kind === "constant") return "C";
  if (node.kind === "form" || node.kind === "function") return "F";
  if (node.kind === "event") return "E";
  return "K";
}

function resolveSectionId(node: AbapOutlineNode): AbapOutlineSectionId {
  if (node.kind === "type" || node.kind === "constant") return "types_constants";
  if (node.kind === "form") return "forms";
  if (node.kind === "function") return "functions";
  if (node.kind === "event") return "events";
  if (node.kind === "interface") return "interfaces";
  if (node.visibility === "PUBLIC") return "public";
  if (node.visibility === "PROTECTED") return "protected";
  if (node.visibility === "PRIVATE") return "private";
  return "other";
}

function toOutlineEntry(
  node: AbapOutlineNode,
  index: number,
  parent?: Pick<AbapOutlineNode, "name" | "kind"> | undefined,
): AbapOutlineEntry {
  const sectionId = resolveSectionId(node);
  const primaryLine = node.implementationLine ?? node.line;
  const isInterfaceMethod = node.kind === "method" && node.name.includes("~");
  const hasDefAndImpl =
    node.definitionLine !== undefined &&
    node.implementationLine !== undefined &&
    node.definitionLine !== node.implementationLine;
  return {
    id: `${parent?.name ?? "root"}:${node.kind}:${node.name}:${primaryLine}:${index}`,
    name: node.name.toUpperCase(),
    kind: node.kind,
    badge: getOutlineKindBadge(node),
    ...(node.visibility ? { visibility: node.visibility } : {}),
    sectionId,
    sectionLabel: SECTION_LABELS[sectionId],
    line: primaryLine,
    col: node.col,
    ...(node.endLine !== undefined ? { endLine: node.endLine } : {}),
    ...(node.definitionLine !== undefined ? { definitionLine: node.definitionLine } : {}),
    ...(node.definitionEndLine !== undefined ? { definitionEndLine: node.definitionEndLine } : {}),
    ...(node.implementationLine !== undefined
      ? { implementationLine: node.implementationLine }
      : {}),
    ...(node.implementationEndLine !== undefined
      ? { implementationEndLine: node.implementationEndLine }
      : {}),
    ...(parent ? { parentName: parent.name.toUpperCase(), parentKind: parent.kind } : {}),
    isInterfaceMethod,
    hasDefAndImpl,
  };
}

export function flattenOutlineEntries(
  nodes: readonly AbapOutlineNode[],
): readonly AbapOutlineEntry[] {
  const entries: AbapOutlineEntry[] = [];
  let seq = 0;

  for (const node of nodes) {
    if (
      (node.kind === "class" ||
        node.kind === "interface" ||
        node.kind === "program" ||
        node.kind === "function") &&
      node.children.length > 0
    ) {
      for (const child of node.children) {
        entries.push(toOutlineEntry(child, seq, node));
        seq += 1;
      }
      continue;
    }
    entries.push(toOutlineEntry(node, seq));
    seq += 1;
  }

  return entries;
}

export function groupOutlineEntries(
  entries: readonly AbapOutlineEntry[],
): readonly AbapOutlineGroup[] {
  const buckets = new Map<AbapOutlineSectionId, AbapOutlineEntry[]>();
  for (const entry of entries) {
    const existing = buckets.get(entry.sectionId);
    if (existing) {
      existing.push(entry);
    } else {
      buckets.set(entry.sectionId, [entry]);
    }
  }

  const groups: AbapOutlineGroup[] = [];
  for (const sectionId of SECTION_ORDER) {
    const sectionEntries = buckets.get(sectionId);
    if (!sectionEntries || sectionEntries.length === 0) continue;
    groups.push({
      id: sectionId,
      label: SECTION_LABELS[sectionId],
      entries: sectionEntries,
    });
  }
  return groups;
}

function isOutlineEntryList(
  input: readonly AbapOutlineNode[] | readonly AbapOutlineEntry[],
): input is readonly AbapOutlineEntry[] {
  if (input.length === 0) return false;
  return "sectionId" in input[0]!;
}

function fuzzySubsequenceScore(haystack: string, needle: string): number {
  let hIdx = 0;
  let consecutive = 0;
  let maxConsecutive = 0;
  for (let nIdx = 0; nIdx < needle.length; nIdx += 1) {
    const ch = needle[nIdx]!;
    const found = haystack.indexOf(ch, hIdx);
    if (found < 0) return -1;
    if (found === hIdx) {
      consecutive += 1;
      if (consecutive > maxConsecutive) maxConsecutive = consecutive;
    } else {
      consecutive = 1;
    }
    hIdx = found + 1;
  }
  return 10 + maxConsecutive * 5 - Math.min(20, haystack.length - needle.length);
}

function scoreEntryMatch(entry: AbapOutlineEntry, normalizedQuery: string): number {
  const nameLower = entry.name.toLowerCase();
  if (nameLower === normalizedQuery) return 1000;
  if (nameLower.startsWith(normalizedQuery)) return 800;

  const tildeIdx = nameLower.indexOf("~");
  if (tildeIdx >= 0) {
    const methodPart = nameLower.slice(tildeIdx + 1);
    if (methodPart.startsWith(normalizedQuery)) return 750;
  }

  const substrIdx = nameLower.indexOf(normalizedQuery);
  if (substrIdx >= 0) return 600 - Math.min(100, substrIdx);

  const searchableMeta =
    `${entry.sectionLabel} ${entry.kind} ${entry.parentName ?? ""}`.toLowerCase();
  if (searchableMeta.includes(normalizedQuery)) return 400;

  const fuzzy = fuzzySubsequenceScore(nameLower, normalizedQuery);
  if (fuzzy >= 0) return 200 + fuzzy;

  return -1;
}

export function filterOutlineEntries(
  nodesOrEntries: readonly AbapOutlineNode[] | readonly AbapOutlineEntry[],
  query: string,
): readonly AbapOutlineEntry[] {
  const entries = isOutlineEntryList(nodesOrEntries)
    ? nodesOrEntries
    : flattenOutlineEntries(nodesOrEntries);
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return entries;

  const scored: Array<{
    readonly entry: AbapOutlineEntry;
    readonly score: number;
    readonly index: number;
  }> = [];
  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index]!;
    const score = scoreEntryMatch(entry, trimmed);
    if (score >= 0) {
      scored.push({ entry, score, index });
    }
  }
  scored.sort((left, right) => right.score - left.score || left.index - right.index);
  return scored.map((item) => item.entry);
}

export function hasMergedDefAndImpl(nodes: readonly AbapOutlineNode[]): boolean {
  for (const node of nodes) {
    if (
      node.definitionLine !== undefined &&
      node.implementationLine !== undefined &&
      node.definitionLine !== node.implementationLine
    ) {
      return true;
    }
    if (node.children.length > 0 && hasMergedDefAndImpl(node.children)) {
      return true;
    }
  }
  return false;
}

function lineMatchesEntryRange(entry: AbapOutlineEntry, currentLine: number): boolean {
  if (entry.implementationLine !== undefined) {
    const implEnd = entry.implementationEndLine ?? entry.endLine;
    if (
      implEnd !== undefined &&
      currentLine >= entry.implementationLine &&
      currentLine <= implEnd
    ) {
      return true;
    }
  }
  if (entry.definitionLine !== undefined) {
    const defEnd = entry.definitionEndLine ?? entry.definitionLine;
    if (currentLine >= entry.definitionLine && currentLine <= defEnd) {
      return true;
    }
  }
  if (entry.endLine !== undefined && currentLine >= entry.line && currentLine <= entry.endLine) {
    return true;
  }
  return false;
}

function findActiveEntryForLine(
  entries: readonly AbapOutlineEntry[],
  currentLine: number,
): AbapOutlineEntry | undefined {
  if (entries.length === 0 || currentLine < 1) return undefined;

  // 1. Prefer exact range match (narrowest span wins).
  let bestRangeMatch: AbapOutlineEntry | undefined;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const entry of entries) {
    if (!lineMatchesEntryRange(entry, currentLine)) continue;
    const span =
      entry.implementationLine !== undefined && entry.implementationEndLine !== undefined
        ? entry.implementationEndLine - entry.implementationLine
        : entry.endLine !== undefined
          ? entry.endLine - entry.line
          : 0;
    if (span < bestSpan) {
      bestSpan = span;
      bestRangeMatch = entry;
    }
  }
  if (bestRangeMatch) return bestRangeMatch;

  // 2. Fallback: nearest preceding entry whose line <= currentLine.
  let nearest: AbapOutlineEntry | undefined;
  let nearestLine = -1;
  for (const entry of entries) {
    const candidates = [entry.implementationLine, entry.definitionLine, entry.line].filter(
      (value): value is number => value !== undefined && value <= currentLine,
    );
    for (const candidate of candidates) {
      if (candidate > nearestLine) {
        nearestLine = candidate;
        nearest = entry;
      }
    }
  }
  return nearest;
}

function inferRootObjectType(nodes: readonly AbapOutlineNode[]): string {
  const first = nodes[0];
  if (!first) return "ABAP";
  if (first.kind === "class") return "CLAS";
  if (first.kind === "interface") return "INTF";
  if (first.kind === "function") return "FUNC";
  return "PROG";
}

export function resolveOutlineBreadcrumbs(
  nodes: readonly AbapOutlineNode[],
  currentLine: number,
  rootMeta?: AbapOutlineRootMeta | undefined,
): readonly AbapBreadcrumbSegment[] {
  const entries = flattenOutlineEntries(nodes);
  const activeEntry = findActiveEntryForLine(entries, currentLine);
  const firstContainer = nodes.find((node) => node.kind === "class" || node.kind === "interface");

  const rootObjectType = (rootMeta?.objectType ?? inferRootObjectType(nodes)).trim().toUpperCase();
  const rootObjectName = (
    rootMeta?.objectName ??
    activeEntry?.parentName ??
    firstContainer?.name ??
    ""
  )
    .trim()
    .toUpperCase();

  const segments: AbapBreadcrumbSegment[] = [];
  if (rootObjectName) {
    segments.push({
      id: `object:${rootObjectType}:${rootObjectName}`,
      label: rootObjectName,
      kind: "object",
      objectType: rootObjectType,
      line: firstContainer?.line ?? 1,
    });
  }

  if (activeEntry) {
    const compactSection = COMPACT_SECTION_LABELS[activeEntry.sectionId];
    if (compactSection) {
      segments.push({
        id: `section:${activeEntry.sectionId}`,
        label: compactSection,
        kind: "section",
        line: activeEntry.definitionLine ?? activeEntry.line,
      });
    }
    segments.push({
      id: `symbol:${activeEntry.id}`,
      label: activeEntry.name,
      kind: "symbol",
      line: activeEntry.line,
      entry: activeEntry,
    });
  }

  return segments;
}

export function isOutlineShortcutEvent(
  event: OutlineShortcutEventLike,
  opts?: { readonly allowInEditable?: boolean | undefined },
): boolean {
  if (event.altKey || !event.shiftKey) return false;
  if (!event.metaKey && !event.ctrlKey) return false;
  if (event.key.toLowerCase() !== "o") return false;
  if (!opts?.allowInEditable && isEditableShortcutTarget(event.target)) {
    return false;
  }
  return true;
}
