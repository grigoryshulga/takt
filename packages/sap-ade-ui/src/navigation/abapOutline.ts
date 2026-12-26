import type { AbapOutlineNode, AbapSymbolKind, AbapSymbolVisibility } from "./abapOutlineTypes";
import { isEditableShortcutTarget } from "./navigationHistory";

type Opt<T> = T | undefined;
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
  readonly visibility?: Opt<AbapSymbolVisibility>;
  readonly sectionId: AbapOutlineSectionId;
  readonly sectionLabel: string;
  readonly line: number;
  readonly col: number;
  readonly endLine?: Opt<number>;
  readonly definitionLine?: Opt<number>;
  readonly definitionEndLine?: Opt<number>;
  readonly implementationLine?: Opt<number>;
  readonly implementationEndLine?: Opt<number>;
  readonly parentName?: Opt<string>;
  readonly parentKind?: Opt<AbapSymbolKind>;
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
  readonly objectType?: Opt<string>;
  readonly line?: Opt<number>;
  readonly entry?: Opt<AbapOutlineEntry>;
}
export interface AbapOutlineRootMeta {
  readonly objectType?: Opt<string>;
  readonly objectName?: Opt<string>;
}
export interface OutlineShortcutEventLike {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly target: EventTarget | null;
}

const SECTIONS: readonly (readonly [AbapOutlineSectionId, string, string?])[] = [
  ["public", "Public section", "Public"],
  ["protected", "Protected section", "Protected"],
  ["private", "Private section", "Private"],
  ["types_constants", "Types & constants", "Types"],
  ["forms", "Forms"],
  ["functions", "Functions"],
  ["events", "Events"],
  ["interfaces", "Interfaces"],
  ["other", "Other"],
];
const SEC_LABEL = Object.fromEntries(SECTIONS.map(([id, l]) => [id, l])) as Record<
  AbapOutlineSectionId,
  string
>;
const SEC_SHORT = Object.fromEntries(
  SECTIONS.filter((s) => s[2]).map(([id, , s]) => [id, s]),
) as Partial<Record<AbapOutlineSectionId, string>>;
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
const KIND_SEC: Partial<Record<AbapSymbolKind, AbapOutlineSectionId>> = {
  type: "types_constants",
  constant: "types_constants",
  form: "forms",
  function: "functions",
  event: "events",
  interface: "interfaces",
};
const VIS_SEC: Record<AbapSymbolVisibility, AbapOutlineSectionId> = {
  PUBLIC: "public",
  PROTECTED: "protected",
  PRIVATE: "private",
};
const CONTAINERS = new Set<AbapSymbolKind>(["class", "interface", "program", "function"]);

export const getOutlineKindBadge = (
  n: Pick<AbapOutlineNode, "kind" | "name">,
): AbapOutlineKindBadge =>
  n.kind === "method" ? (n.name.includes("~") ? "I" : "M") : (KIND_BADGE[n.kind] ?? "K");

function toEntry(
  n: AbapOutlineNode,
  i: number,
  parent?: Pick<AbapOutlineNode, "name" | "kind">,
): AbapOutlineEntry {
  const sectionId = KIND_SEC[n.kind] ?? (n.visibility ? VIS_SEC[n.visibility] : "other");
  const line = n.implementationLine ?? n.line;
  return {
    id: `${parent?.name ?? "root"}:${n.kind}:${n.name}:${line}:${i}`,
    name: n.name.toUpperCase(),
    kind: n.kind,
    badge: getOutlineKindBadge(n),
    ...(n.visibility ? { visibility: n.visibility } : {}),
    sectionId,
    sectionLabel: SEC_LABEL[sectionId],
    line,
    col: n.col,
    ...(n.endLine !== undefined ? { endLine: n.endLine } : {}),
    ...(n.definitionLine !== undefined ? { definitionLine: n.definitionLine } : {}),
    ...(n.definitionEndLine !== undefined ? { definitionEndLine: n.definitionEndLine } : {}),
    ...(n.implementationLine !== undefined ? { implementationLine: n.implementationLine } : {}),
    ...(n.implementationEndLine !== undefined
      ? { implementationEndLine: n.implementationEndLine }
      : {}),
    ...(parent ? { parentName: parent.name.toUpperCase(), parentKind: parent.kind } : {}),
    isInterfaceMethod: n.kind === "method" && n.name.includes("~"),
    hasDefAndImpl:
      n.definitionLine !== undefined &&
      n.implementationLine !== undefined &&
      n.definitionLine !== n.implementationLine,
  };
}

export function flattenOutlineEntries(
  nodes: readonly AbapOutlineNode[],
): readonly AbapOutlineEntry[] {
  const out: AbapOutlineEntry[] = [];
  for (const n of nodes) {
    if (CONTAINERS.has(n.kind) && n.children.length)
      for (const c of n.children) out.push(toEntry(c, out.length, n));
    else out.push(toEntry(n, out.length));
  }
  return out;
}

export function groupOutlineEntries(
  entries: readonly AbapOutlineEntry[],
): readonly AbapOutlineGroup[] {
  const buckets = new Map<AbapOutlineSectionId, AbapOutlineEntry[]>();
  for (const e of entries) {
    const l = buckets.get(e.sectionId);
    if (l) l.push(e);
    else buckets.set(e.sectionId, [e]);
  }
  return SECTIONS.flatMap(([id, label]) => {
    const l = buckets.get(id);
    return l?.length ? [{ id, label, entries: l }] : [];
  });
}

function score(e: AbapOutlineEntry, q: string): number {
  const name = e.name.toLowerCase();
  if (name === q) return 1000;
  if (name.startsWith(q)) return 800;
  const tilde = name.indexOf("~");
  if (tilde >= 0 && name.slice(tilde + 1).startsWith(q)) return 750;
  const sub = name.indexOf(q);
  if (sub >= 0) return 600 - Math.min(100, sub);
  if (`${e.sectionLabel} ${e.kind} ${e.parentName ?? ""}`.toLowerCase().includes(q)) return 400;
  let pos = 0,
    run = 0,
    maxRun = 0;
  for (const ch of q) {
    const f = name.indexOf(ch, pos);
    if (f < 0) return -1;
    run = f === pos ? run + 1 : 1;
    if (run > maxRun) maxRun = run;
    pos = f + 1;
  }
  return 210 + maxRun * 5 - Math.min(20, name.length - q.length);
}

export function filterOutlineEntries(
  input: readonly AbapOutlineNode[] | readonly AbapOutlineEntry[],
  query: string,
): readonly AbapOutlineEntry[] {
  const entries =
    input.length && "sectionId" in input[0]!
      ? (input as readonly AbapOutlineEntry[])
      : flattenOutlineEntries(input as readonly AbapOutlineNode[]);
  const q = query.trim().toLowerCase();
  if (!q) return entries;
  return entries
    .map((e, i) => ({ e, s: score(e, q), i }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.e);
}

export const hasMergedDefAndImpl = (nodes: readonly AbapOutlineNode[]): boolean =>
  nodes.some(
    (n) =>
      (n.definitionLine !== undefined &&
        n.implementationLine !== undefined &&
        n.definitionLine !== n.implementationLine) ||
      hasMergedDefAndImpl(n.children),
  );

const inRange = (l: number, a?: number, b?: number) =>
  a !== undefined && b !== undefined && l >= a && l <= b;

function findActive(entries: readonly AbapOutlineEntry[], line: number): Opt<AbapOutlineEntry> {
  if (!entries.length || line < 1) return undefined;
  let best: Opt<AbapOutlineEntry>,
    bestSpan = Infinity;
  for (const e of entries) {
    const matches =
      inRange(line, e.implementationLine, e.implementationEndLine ?? e.endLine) ||
      inRange(line, e.definitionLine, e.definitionEndLine ?? e.definitionLine) ||
      inRange(line, e.line, e.endLine);
    if (!matches) continue;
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
  let nearest: Opt<AbapOutlineEntry>,
    nearLine = -1;
  for (const e of entries)
    for (const c of [e.implementationLine, e.definitionLine, e.line])
      if (c !== undefined && c <= line && c > nearLine) {
        nearLine = c;
        nearest = e;
      }
  return nearest;
}

export function resolveOutlineBreadcrumbs(
  nodes: readonly AbapOutlineNode[],
  currentLine: number,
  rootMeta?: AbapOutlineRootMeta,
): readonly AbapBreadcrumbSegment[] {
  const active = findActive(flattenOutlineEntries(nodes), currentLine);
  const container = nodes.find((n) => n.kind === "class" || n.kind === "interface");
  const k = nodes[0]?.kind;
  const inferred =
    k === "class"
      ? "CLAS"
      : k === "interface"
        ? "INTF"
        : k === "function"
          ? "FUNC"
          : nodes[0]
            ? "PROG"
            : "ABAP";
  const rootType = (rootMeta?.objectType ?? inferred).trim().toUpperCase();
  const rootName = (rootMeta?.objectName ?? active?.parentName ?? container?.name ?? "")
    .trim()
    .toUpperCase();
  const out: AbapBreadcrumbSegment[] = [];
  if (rootName)
    out.push({
      id: `object:${rootType}:${rootName}`,
      label: rootName,
      kind: "object",
      objectType: rootType,
      line: container?.line ?? 1,
    });
  if (active) {
    const short = SEC_SHORT[active.sectionId];
    if (short)
      out.push({
        id: `section:${active.sectionId}`,
        label: short,
        kind: "section",
        line: active.definitionLine ?? active.line,
      });
    out.push({
      id: `symbol:${active.id}`,
      label: active.name,
      kind: "symbol",
      line: active.line,
      entry: active,
    });
  }
  return out;
}

export const isOutlineShortcutEvent = (
  e: OutlineShortcutEventLike,
  opts?: { readonly allowInEditable?: Opt<boolean> },
) =>
  !e.altKey &&
  e.shiftKey &&
  (e.metaKey || e.ctrlKey) &&
  e.key.toLowerCase() === "o" &&
  (Boolean(opts?.allowInEditable) || !isEditableShortcutTarget(e.target));
