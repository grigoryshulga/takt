import {
  objectTypeCode,
  snippetLines,
  whereUsedGroups,
  type SnippetLine,
  type WhereUsedResult,
  type WhereUsedSnippet,
} from "../core/models";

export const WHERE_USED_DEFAULT_CONTEXT_LINES = 3;
export const WHERE_USED_DEFAULT_MAX_RESULTS = 200;
export const WHERE_USED_WIDE_BREAKPOINT_PX = 680;
export const WHERE_USED_VIRTUALIZE_THRESHOLD = 100;
export const WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP = 40;

export interface WhereUsedSnippetItem {
  readonly id: string;
  readonly include: string;
  readonly lineNumber: number | null;
  readonly snippetStartLine: number | null;
  readonly snippet: string | null;
  readonly lines: readonly SnippetLine[];
}

export interface WhereUsedObjectGroup {
  readonly id: string;
  readonly objectType: string;
  readonly typeCode: string;
  readonly objectName: string;
  readonly include: string;
  readonly includes: readonly string[];
  readonly evidenceStatus: string | null;
  readonly sourceReadError: string | null;
  readonly sourceLineCount: number | null;
  readonly snippets: readonly WhereUsedSnippetItem[];
  readonly occurrenceCount: number;
  readonly fallbackLineNumber: number | null;
}

export interface WhereUsedFilterResult {
  readonly groups: readonly WhereUsedObjectGroup[];
  readonly totalOccurrences: number;
  readonly totalGroups: number;
  readonly matchedOccurrences: number;
  readonly matchedGroups: number;
}

export interface TextHighlightSegment {
  readonly offset: number;
  readonly text: string;
  readonly match: boolean;
}

export interface WhereUsedVirtualWindow {
  readonly virtualized: boolean;
  readonly startIndex: number;
  readonly endIndex: number;
  readonly topSpacerHeight: number;
  readonly bottomSpacerHeight: number;
  readonly totalHeight: number;
  readonly firstOccurrence: number;
  readonly lastOccurrence: number;
  readonly totalOccurrences: number;
}

export function pluralizeRu(count: number, one: string, few: string, many: string): string {
  const n = Math.abs(count);
  return n % 100 >= 11 && n % 100 <= 14
    ? many
    : n % 10 === 1
      ? one
      : n % 10 >= 2 && n % 10 <= 4
        ? few
        : many;
}

export const formatWhereUsedCalls = (c: number): string =>
  `${c} ${pluralizeRu(c, "вызов", "вызова", "вызовов")}`;

export const formatWhereUsedSummaryFull = (occ: number, obj: number): string =>
  `${occ} ${pluralizeRu(occ, "вхождение", "вхождения", "вхождений")} в ${obj} ${Math.abs(obj) % 100 !== 11 && Math.abs(obj) % 10 === 1 ? "объекте" : "объектах"}`;

export const formatWhereUsedSummaryCompact = (
  mOcc: number,
  mObj: number,
  total: number,
  hasFilter: boolean,
): string =>
  hasFilter && mOcc === 0 ? `0 из ${total}` : mOcc === 0 && mObj === 0 ? "0" : `${mOcc} в ${mObj}`;

export const formatAllGroupsCollapsed = (n: number): string =>
  `Все ${n} ${pluralizeRu(n, "группа свёрнута", "группы свёрнуты", "групп свёрнуто")}`;

const validLine = (v: number | null | undefined): number | null =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null;

export function buildWhereUsedFeedGroups(
  result: WhereUsedResult | null | undefined,
): readonly WhereUsedObjectGroup[] {
  const rawHits = Array.isArray(result?.hits) ? result.hits : [];
  type Mut = Omit<WhereUsedObjectGroup, "includes" | "snippets" | "occurrenceCount"> & {
    include: string;
    includeSet: Set<string>;
    evidenceStatus: string | null;
    sourceReadError: string | null;
    sourceLineCount: number | null;
    snippets: WhereUsedSnippetItem[];
    keys: Set<string>;
    fallbackLineNumber: number | null;
  };
  const byId = new Map<string, Mut>();
  const ordered: Mut[] = [];

  whereUsedGroups(result).forEach((raw, index) => {
    const legacy = (rawHits[index] ?? {}) as Partial<WhereUsedSnippet>;
    const typeCode = raw.objectType ? objectTypeCode(raw.objectType) : "";
    const objectName = raw.objectName.trim();
    const id = objectName
      ? `${typeCode}:${objectName.toUpperCase()}`
      : `${typeCode}:__hit_${index}`;
    let g = byId.get(id);
    if (!g) {
      g = {
        id,
        objectType: raw.objectType,
        typeCode,
        objectName,
        include: raw.include,
        includeSet: new Set(raw.include ? [raw.include] : []),
        evidenceStatus: raw.evidenceStatus,
        sourceReadError: raw.sourceReadError,
        sourceLineCount: raw.sourceLineCount,
        snippets: [],
        keys: new Set(),
        fallbackLineNumber: null,
      };
      byId.set(id, g);
      ordered.push(g);
    } else {
      if (raw.include) {
        g.include ||= raw.include;
        g.includeSet.add(raw.include);
      }
      g.evidenceStatus ??= raw.evidenceStatus;
      g.sourceReadError ??= raw.sourceReadError;
      g.sourceLineCount ??= raw.sourceLineCount;
    }

    const hitSnippets: readonly WhereUsedSnippet[] = raw.snippets.length
      ? raw.snippets
      : legacy.snippet !== undefined ||
          legacy.lineNumber !== undefined ||
          legacy.snippetStartLine !== undefined
        ? [
            {
              snippet: legacy.snippet ?? null,
              snippetStartLine: legacy.snippetStartLine ?? null,
              lineNumber: legacy.lineNumber ?? null,
            },
          ]
        : [];

    hitSnippets.forEach((s, sIdx) => {
      const text = typeof s.snippet === "string" && s.snippet.length > 0 ? s.snippet : null;
      const lineNumber = validLine(s.lineNumber);
      const start = validLine(s.snippetStartLine);
      if (text === null) {
        g!.fallbackLineNumber ??= lineNumber;
        return;
      }
      const dk = `${lineNumber ?? ""}\0${start ?? ""}\0${text}`;
      if (g!.keys.has(dk)) return;
      g!.keys.add(dk);
      const resolvedStart =
        start ??
        (lineNumber !== null
          ? Math.max(1, lineNumber - Math.floor(text.split(/\r\n?|\n/).length / 2))
          : 1);
      g!.snippets.push({
        id: `${id}:${raw.include}:${lineNumber ?? sIdx}:${g!.snippets.length}`,
        include: raw.include,
        lineNumber,
        snippetStartLine: resolvedStart,
        snippet: text,
        lines: snippetLines(
          { snippet: text, snippetStartLine: resolvedStart, lineNumber },
          lineNumber,
        ),
      });
    });
  });

  return ordered.map(({ includeSet, keys: _k, ...g }) => ({
    ...g,
    includes: [...includeSet],
    occurrenceCount: g.snippets.length || 1,
  }));
}

export function filterWhereUsedGroups(
  groups: readonly WhereUsedObjectGroup[],
  query: string,
): WhereUsedFilterResult {
  const totalOccurrences = groups.reduce((a, g) => a + g.occurrenceCount, 0);
  const needle = query.trim().toLocaleLowerCase();
  if (!needle)
    return {
      groups,
      totalOccurrences,
      totalGroups: groups.length,
      matchedOccurrences: totalOccurrences,
      matchedGroups: groups.length,
    };
  const filtered: WhereUsedObjectGroup[] = [];
  for (const g of groups) {
    if (
      [
        g.objectName,
        g.objectType,
        g.typeCode,
        ...g.includes,
        g.evidenceStatus ?? "",
        g.sourceReadError ?? "",
        g.fallbackLineNumber ?? "",
      ]
        .join(" ")
        .toLocaleLowerCase()
        .includes(needle)
    ) {
      filtered.push(g);
      continue;
    }
    const matched = g.snippets.filter((s) =>
      `${s.snippet ?? ""}\n${s.include}\n${s.lineNumber ?? ""}`
        .toLocaleLowerCase()
        .includes(needle),
    );
    if (matched.length) filtered.push({ ...g, snippets: matched, occurrenceCount: matched.length });
  }
  return {
    groups: filtered,
    totalOccurrences,
    totalGroups: groups.length,
    matchedOccurrences: filtered.reduce((a, g) => a + g.occurrenceCount, 0),
    matchedGroups: filtered.length,
  };
}

export function splitHighlightedText(text: string, query: string): readonly TextHighlightSegment[] {
  const needle = query.trim();
  if (!needle || !text) return [{ offset: 0, text, match: false }];
  const lower = text.toLocaleLowerCase();
  const q = needle.toLocaleLowerCase();
  const out: TextHighlightSegment[] = [];
  for (let cur = 0, idx = lower.indexOf(q); idx !== -1; idx = lower.indexOf(q, cur)) {
    if (idx > cur) out.push({ offset: cur, text: text.slice(cur, idx), match: false });
    out.push({ offset: idx, text: text.slice(idx, idx + needle.length), match: true });
    cur = idx + needle.length;
    if (lower.indexOf(q, cur) === -1 && cur < text.length)
      out.push({ offset: cur, text: text.slice(cur), match: false });
  }
  return out.length ? out : [{ offset: 0, text, match: false }];
}

export function estimateGroupHeight(
  group: WhereUsedObjectGroup,
  collapsed: boolean,
  snippetLimit = WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP,
): number {
  if (collapsed) return 44;
  const visible = Math.min(group.snippets.length, snippetLimit);
  let body = 0;
  for (let i = 0; i < visible; i += 1)
    body += Math.max(1, group.snippets[i]!.lines.length) * 20 + 8;
  return (
    44 +
    body +
    (group.snippets.length > visible ? 32 : 0) +
    (group.sourceReadError || !group.snippets.length ? 36 : 0)
  );
}

export function computeVirtualWindow({
  groups,
  collapsedIds,
  measuredHeights,
  expandedSnippetGroups,
  scrollTop,
  viewportHeight,
  overscanPx = 420,
}: {
  readonly groups: readonly WhereUsedObjectGroup[];
  readonly collapsedIds: ReadonlySet<string>;
  readonly measuredHeights: ReadonlyMap<string, number>;
  readonly expandedSnippetGroups: ReadonlySet<string>;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscanPx?: number | undefined;
}): WhereUsedVirtualWindow {
  const totalOccurrences = groups.reduce((a, g) => a + g.occurrenceCount, 0);
  if (totalOccurrences <= WHERE_USED_VIRTUALIZE_THRESHOLD || !groups.length) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: Math.max(0, groups.length - 1),
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0,
      firstOccurrence: totalOccurrences ? 1 : 0,
      lastOccurrence: totalOccurrences,
      totalOccurrences,
    };
  }
  const heights = groups.map((g) => {
    const m = measuredHeights.get(g.id);
    return m !== undefined && m > 0
      ? m
      : estimateGroupHeight(
          g,
          collapsedIds.has(g.id),
          expandedSnippetGroups.has(g.id)
            ? g.snippets.length
            : WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP,
        );
  });
  const offsets: number[] = [];
  const occPrefix: number[] = [];
  let y = 0;
  let occ = 0;
  for (let i = 0; i < groups.length; i += 1) {
    offsets.push(y);
    occPrefix.push(occ);
    y += heights[i]!;
    occ += groups[i]!.occurrenceCount;
  }
  const vp = viewportHeight > 0 ? viewportHeight : 640;
  let start = 0;
  while (
    start < groups.length - 1 &&
    offsets[start]! + heights[start]! < Math.max(0, scrollTop - overscanPx)
  )
    start += 1;
  let end = start;
  while (end < groups.length - 1 && offsets[end]! < scrollTop + vp + overscanPx) end += 1;
  let visStart = start;
  while (visStart < end && offsets[visStart]! + heights[visStart]! <= scrollTop) visStart += 1;
  let visEnd = visStart;
  while (visEnd < end && offsets[visEnd]! < scrollTop + vp) visEnd += 1;
  return {
    virtualized: true,
    startIndex: start,
    endIndex: end,
    topSpacerHeight: offsets[start] ?? 0,
    bottomSpacerHeight: Math.max(0, y - ((offsets[end] ?? 0) + (heights[end] ?? 0))),
    totalHeight: y,
    firstOccurrence: Math.min(totalOccurrences, (occPrefix[visStart] ?? 0) + 1),
    lastOccurrence: Math.min(
      totalOccurrences,
      (occPrefix[visEnd] ?? 0) + (groups[visEnd]?.occurrenceCount ?? 0),
    ),
    totalOccurrences,
  };
}

export function formatGroupForAgent(
  targetObjectName: string,
  group: WhereUsedObjectGroup,
  targetEnv?: string | undefined,
): string {
  const parts = [
    `${targetEnv ? `[${targetEnv}] ` : ""}Использование ${targetObjectName} в ${group.typeCode ? `${group.typeCode} ` : ""}${group.objectName} (${formatWhereUsedCalls(group.occurrenceCount)})`,
    ...(group.include && group.include !== group.objectName ? [`Инклюд: ${group.include}`] : []),
    ...(group.evidenceStatus ? [`Доказательство: ${group.evidenceStatus}`] : []),
    ...(group.sourceReadError ? [`Ошибка чтения: ${group.sourceReadError}`] : []),
  ];
  for (const s of group.snippets) {
    if (s.lineNumber !== null) parts.push(`--- строка ${s.lineNumber} ---`);
    for (const l of s.lines) parts.push(`${l.highlight ? ">" : " "}${l.number}: ${l.text}`);
  }
  return parts.join("\n");
}
