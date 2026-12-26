import type { AbapOutlineNode, AbapSymbolKind, AbapSymbolVisibility } from "./abapOutlineTypes";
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
  readonly kind: AbapSymbolKind;
  readonly badge: AbapOutlineKindBadge;
  readonly visibility?: AbapSymbolVisibility | undefined;
  readonly sectionId: AbapOutlineSectionId;
  readonly sectionLabel: string;
  readonly line: number;
  readonly col: number;
  readonly endLine?: number | undefined;
  readonly definitionLine?: number | undefined;
  readonly definitionEndLine?: number | undefined;
  readonly implementationLine?: number | undefined;
  readonly implementationEndLine?: number | undefined;
  readonly parentName?: string | undefined;
  readonly parentKind?: AbapSymbolKind | undefined;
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

const SECTION_LABELS: Record<AbapOutlineSectionId, string> = {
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

const COMPACT_SECTIONS: Partial<Record<AbapOutlineSectionId, string>> = {
  public: "Public",
  protected: "Protected",
  private: "Private",
  types_constants: "Types",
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

const KIND_BADGE: Partial<Record<AbapSymbolKind, AbapOutlineKindBadge>> = {
  alias: "I",
  attribute: "A",
  variable: "A",
  type: "T",
  constant: "C",
  form: "F",
  function: "F",
  event: "E",
};

const CONTAINER_KINDS = new Set<AbapSymbolKind>(["class", "interface", "program", "function"]);

export function getOutlineKindBadge(
  node: Pick<AbapOutlineNode, "kind" | "name">,
): AbapOutlineKindBadge {
  if (node.kind === "method") return node.name.includes("~") ? "I" : "M";
  return KIND_BADGE[node.kind] ?? "K";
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

function toEntry(
  node: AbapOutlineNode,
  index: number,
  parent?: Pick<AbapOutlineNode, "name" | "kind">,
): AbapOutlineEntry {
  const sectionId = resolveSectionId(node);
  const line = node.implementationLine ?? node.line;
  return {
    id: `${parent?.name ?? "root"}:${node.kind}:${node.name}:${line}:${index}`,
    name: node.name.toUpperCase(),
    kind: node.kind,
    badge: getOutlineKindBadge(node),
    ...(node.visibility ? { visibility: node.visibility } : {}),
    sectionId,
    sectionLabel: SECTION_LABELS[sectionId],
    line,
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
    isInterfaceMethod: node.kind === "method" && node.name.includes("~"),
    hasDefAndImpl:
      node.definitionLine !== undefined &&
      node.implementationLine !== undefined &&
      node.definitionLine !== node.implementationLine,
  };
}

export function flattenOutlineEntries(
  nodes: readonly AbapOutlineNode[],
): readonly AbapOutlineEntry[] {
  const entries: AbapOutlineEntry[] = [];
  for (const node of nodes) {
    if (CONTAINER_KINDS.has(node.kind) && node.children.length > 0) {
      for (const child of node.children) entries.push(toEntry(child, entries.length, node));
    } else {
      entries.push(toEntry(node, entries.length));
    }
  }
  return entries;
}

export function groupOutlineEntries(
  entries: readonly AbapOutlineEntry[],
): readonly AbapOutlineGroup[] {
  const buckets = new Map<AbapOutlineSectionId, AbapOutlineEntry[]>();
  for (const entry of entries) {
    const list = buckets.get(entry.sectionId);
    if (list) list.push(entry);
    else buckets.set(entry.sectionId, [entry]);
  }
  return SECTION_ORDER.flatMap((id) => {
    const list = buckets.get(id);
    return list?.length ? [{ id, label: SECTION_LABELS[id], entries: list }] : [];
  });
}

function scoreMatch(entry: AbapOutlineEntry, q: string): number {
  const name = entry.name.toLowerCase();
  if (name === q) return 1000;
  if (name.startsWith(q)) return 800;
  const tilde = name.indexOf("~");
  if (tilde >= 0 && name.slice(tilde + 1).startsWith(q)) return 750;
  const sub = name.indexOf(q);
  if (sub >= 0) return 600 - Math.min(100, sub);
  if (`${entry.sectionLabel} ${entry.kind} ${entry.parentName ?? ""}`.toLowerCase().includes(q)) {
    return 400;
  }
  let pos = 0;
  let run = 0;
  let maxRun = 0;
  for (const ch of q) {
    const found = name.indexOf(ch, pos);
    if (found < 0) return -1;
    run = found === pos ? run + 1 : 1;
    if (run > maxRun) maxRun = run;
    pos = found + 1;
  }
  return 210 + maxRun * 5 - Math.min(20, name.length - q.length);
}

export function filterOutlineEntries(
  input: readonly AbapOutlineNode[] | readonly AbapOutlineEntry[],
  query: string,
): readonly AbapOutlineEntry[] {
  const entries =
    input.length > 0 && "sectionId" in input[0]!
      ? (input as readonly AbapOutlineEntry[])
      : flattenOutlineEntries(input as readonly AbapOutlineNode[]);
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries
    .map((entry, index) => ({ entry, score: scoreMatch(entry, q), index }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((item) => item.entry);
}

export function hasMergedDefAndImpl(nodes: readonly AbapOutlineNode[]): boolean {
  return nodes.some(
    (n) =>
      (n.definitionLine !== undefined &&
        n.implementationLine !== undefined &&
        n.definitionLine !== n.implementationLine) ||
      hasMergedDefAndImpl(n.children),
  );
}

function entryMatchesLine(e: AbapOutlineEntry, line: number): boolean {
  const implEnd = e.implementationEndLine ?? e.endLine;
  if (
    e.implementationLine !== undefined &&
    implEnd !== undefined &&
    line >= e.implementationLine &&
    line <= implEnd
  ) {
    return true;
  }
  const defEnd = e.definitionEndLine ?? e.definitionLine;
  if (
    e.definitionLine !== undefined &&
    defEnd !== undefined &&
    line >= e.definitionLine &&
    line <= defEnd
  ) {
    return true;
  }
  return e.endLine !== undefined && line >= e.line && line <= e.endLine;
}

function findActiveEntry(
  entries: readonly AbapOutlineEntry[],
  line: number,
): AbapOutlineEntry | undefined {
  if (!entries.length || line < 1) return undefined;
  let best: AbapOutlineEntry | undefined;
  let bestSpan = Number.POSITIVE_INFINITY;
  for (const e of entries) {
    if (!entryMatchesLine(e, line)) continue;
    const span =
      e.implementationLine !== undefined && e.implementationEndLine !== undefined
        ? e.implementationEndLine - e.implementationLine
        : e.endLine !== undefined
          ? e.endLine - e.line
          : 0;
    if (span < bestSpan) {
      bestSpan = span;
      best = e;
    }
  }
  if (best) return best;

  let nearest: AbapOutlineEntry | undefined;
  let nearestLine = -1;
  for (const e of entries) {
    for (const c of [e.implementationLine, e.definitionLine, e.line]) {
      if (c !== undefined && c <= line && c > nearestLine) {
        nearestLine = c;
        nearest = e;
      }
    }
  }
  return nearest;
}

export function resolveOutlineBreadcrumbs(
  nodes: readonly AbapOutlineNode[],
  currentLine: number,
  rootMeta?: AbapOutlineRootMeta,
): readonly AbapBreadcrumbSegment[] {
  const entries = flattenOutlineEntries(nodes);
  const active = findActiveEntry(entries, currentLine);
  const container = nodes.find((n) => n.kind === "class" || n.kind === "interface");
  const inferred =
    nodes[0]?.kind === "class"
      ? "CLAS"
      : nodes[0]?.kind === "interface"
        ? "INTF"
        : nodes[0]?.kind === "function"
          ? "FUNC"
          : nodes[0]
            ? "PROG"
            : "ABAP";
  const rootType = (rootMeta?.objectType ?? inferred).trim().toUpperCase();
  const rootName = (rootMeta?.objectName ?? active?.parentName ?? container?.name ?? "")
    .trim()
    .toUpperCase();

  const segments: AbapBreadcrumbSegment[] = [];
  if (rootName) {
    segments.push({
      id: `object:${rootType}:${rootName}`,
      label: rootName,
      kind: "object",
      objectType: rootType,
      line: container?.line ?? 1,
    });
  }
  if (active) {
    const compact = COMPACT_SECTIONS[active.sectionId];
    if (compact) {
      segments.push({
        id: `section:${active.sectionId}`,
        label: compact,
        kind: "section",
        line: active.definitionLine ?? active.line,
      });
    }
    segments.push({
      id: `symbol:${active.id}`,
      label: active.name,
      kind: "symbol",
      line: active.line,
      entry: active,
    });
  }
  return segments;
}

export function isOutlineShortcutEvent(
  event: OutlineShortcutEventLike,
  opts?: { readonly allowInEditable?: boolean | undefined },
): boolean {
  return (
    !event.altKey &&
    event.shiftKey &&
    (event.metaKey || event.ctrlKey) &&
    event.key.toLowerCase() === "o" &&
    (Boolean(opts?.allowInEditable) || !isEditableShortcutTarget(event.target))
  );
}
