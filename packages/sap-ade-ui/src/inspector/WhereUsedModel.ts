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
export const WHERE_USED_WIDE_BREAKPOINT_PX = 460;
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

interface LegacyFlatHitFields {
  readonly snippet?: string | null | undefined;
  readonly snippetStartLine?: number | null | undefined;
  readonly lineNumber?: number | null | undefined;
}

export function pluralizeRu(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count);
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

export function formatWhereUsedCalls(count: number): string {
  return `${count} ${pluralizeRu(count, "вызов", "вызова", "вызовов")}`;
}

export function formatWhereUsedSummaryFull(occurrences: number, objects: number): string {
  const occWord = pluralizeRu(occurrences, "вхождение", "вхождения", "вхождений");
  const absObj = Math.abs(objects);
  const objWord = absObj % 100 !== 11 && absObj % 10 === 1 ? "объекте" : "объектах";
  return `${occurrences} ${occWord} в ${objects} ${objWord}`;
}

export function formatWhereUsedSummaryCompact(
  matchedOccurrences: number,
  matchedObjects: number,
  totalOccurrences: number,
  hasFilter: boolean,
): string {
  if (hasFilter && matchedOccurrences === 0) {
    return `0 из ${totalOccurrences}`;
  }
  if (matchedOccurrences === 0 && matchedObjects === 0) {
    return "0";
  }
  return `${matchedOccurrences} в ${matchedObjects}`;
}

export function formatAllGroupsCollapsed(groupCount: number): string {
  return `Все ${groupCount} ${pluralizeRu(groupCount, "группа свёрнута", "группы свёрнуты", "групп свёрнуто")}`;
}

function normalizeSnippetsForHit(
  snippets: readonly WhereUsedSnippet[],
  legacy: LegacyFlatHitFields,
): readonly WhereUsedSnippet[] {
  if (snippets.length > 0) return snippets;
  if (
    legacy.snippet !== undefined ||
    legacy.lineNumber !== undefined ||
    legacy.snippetStartLine !== undefined
  ) {
    return [
      {
        snippet: legacy.snippet ?? null,
        snippetStartLine: legacy.snippetStartLine ?? null,
        lineNumber: legacy.lineNumber ?? null,
      },
    ];
  }
  return [];
}

function validLineNumber(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function buildWhereUsedFeedGroups(
  result: WhereUsedResult | null | undefined,
): readonly WhereUsedObjectGroup[] {
  const rawHits = Array.isArray(result?.hits) ? result.hits : [];
  const normalizedGroups = whereUsedGroups(result);

  interface MutableGroup {
    readonly id: string;
    readonly objectType: string;
    readonly typeCode: string;
    readonly objectName: string;
    include: string;
    readonly includeSet: Set<string>;
    evidenceStatus: string | null;
    sourceReadError: string | null;
    sourceLineCount: number | null;
    readonly snippets: WhereUsedSnippetItem[];
    readonly snippetKeys: Set<string>;
    fallbackLineNumber: number | null;
  }

  const byId = new Map<string, MutableGroup>();
  const ordered: MutableGroup[] = [];

  for (let index = 0; index < normalizedGroups.length; index += 1) {
    const raw = normalizedGroups[index]!;
    const rawHit = (rawHits[index] ?? {}) as LegacyFlatHitFields;
    const typeCode = raw.objectType ? objectTypeCode(raw.objectType) : "";
    const objectName = raw.objectName.trim();
    const id = objectName
      ? `${typeCode}:${objectName.toUpperCase()}`
      : `${typeCode}:__hit_${String(index)}`;

    let target = byId.get(id);
    if (!target) {
      target = {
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
        snippetKeys: new Set<string>(),
        fallbackLineNumber: null,
      };
      byId.set(id, target);
      ordered.push(target);
    } else {
      if (raw.include) {
        if (!target.include) target.include = raw.include;
        target.includeSet.add(raw.include);
      }
      if (!target.evidenceStatus && raw.evidenceStatus) {
        target.evidenceStatus = raw.evidenceStatus;
      }
      if (!target.sourceReadError && raw.sourceReadError) {
        target.sourceReadError = raw.sourceReadError;
      }
      if (target.sourceLineCount === null && raw.sourceLineCount !== null) {
        target.sourceLineCount = raw.sourceLineCount;
      }
    }

    const hitSnippets = normalizeSnippetsForHit(raw.snippets, rawHit);
    for (let sIndex = 0; sIndex < hitSnippets.length; sIndex += 1) {
      const snippet = hitSnippets[sIndex]!;
      const text =
        typeof snippet.snippet === "string" && snippet.snippet.length > 0 ? snippet.snippet : null;
      const lineNumber = validLineNumber(snippet.lineNumber);
      const snippetStartLine = validLineNumber(snippet.snippetStartLine);
      if (text === null) {
        if (target.fallbackLineNumber === null && lineNumber !== null) {
          target.fallbackLineNumber = lineNumber;
        }
        continue;
      }
      const dedupeKey = `${String(lineNumber ?? "")}\0${String(snippetStartLine ?? "")}\0${text}`;
      if (target.snippetKeys.has(dedupeKey)) continue;
      target.snippetKeys.add(dedupeKey);

      const resolvedStart =
        snippetStartLine ??
        (lineNumber !== null
          ? Math.max(1, lineNumber - Math.floor(text.split(/\r\n?|\n/).length / 2))
          : 1);
      const lines = snippetLines(
        {
          snippet: text,
          snippetStartLine: resolvedStart,
          lineNumber,
        },
        lineNumber,
      );
      target.snippets.push({
        id: `${id}:${raw.include}:${String(lineNumber ?? sIndex)}:${String(target.snippets.length)}`,
        include: raw.include,
        lineNumber,
        snippetStartLine: resolvedStart,
        snippet: text,
        lines,
      });
    }
  }

  return ordered.map((group) => ({
    id: group.id,
    objectType: group.objectType,
    typeCode: group.typeCode,
    objectName: group.objectName,
    include: group.include,
    includes: [...group.includeSet],
    evidenceStatus: group.evidenceStatus,
    sourceReadError: group.sourceReadError,
    sourceLineCount: group.sourceLineCount,
    snippets: group.snippets,
    occurrenceCount: group.snippets.length > 0 ? group.snippets.length : 1,
    fallbackLineNumber: group.fallbackLineNumber,
  }));
}

export function filterWhereUsedGroups(
  groups: readonly WhereUsedObjectGroup[],
  query: string,
): WhereUsedFilterResult {
  const totalGroups = groups.length;
  const totalOccurrences = groups.reduce((acc, group) => acc + group.occurrenceCount, 0);
  const needle = query.trim().toLocaleLowerCase();

  if (!needle) {
    return {
      groups,
      totalOccurrences,
      totalGroups,
      matchedOccurrences: totalOccurrences,
      matchedGroups: totalGroups,
    };
  }

  const filtered: WhereUsedObjectGroup[] = [];
  for (const group of groups) {
    const headerHaystack = [
      group.objectName,
      group.objectType,
      group.typeCode,
      ...group.includes,
      group.evidenceStatus ?? "",
      group.sourceReadError ?? "",
      group.fallbackLineNumber !== null ? String(group.fallbackLineNumber) : "",
    ]
      .join(" ")
      .toLocaleLowerCase();

    if (headerHaystack.includes(needle)) {
      filtered.push(group);
      continue;
    }

    const matchingSnippets = group.snippets.filter((snippet) => {
      const codeHaystack = [
        snippet.snippet ?? "",
        snippet.include,
        snippet.lineNumber !== null ? String(snippet.lineNumber) : "",
      ]
        .join("\n")
        .toLocaleLowerCase();
      return codeHaystack.includes(needle);
    });

    if (matchingSnippets.length > 0) {
      filtered.push({
        ...group,
        snippets: matchingSnippets,
        occurrenceCount: matchingSnippets.length,
      });
    }
  }

  return {
    groups: filtered,
    totalOccurrences,
    totalGroups,
    matchedOccurrences: filtered.reduce((acc, group) => acc + group.occurrenceCount, 0),
    matchedGroups: filtered.length,
  };
}

export function splitHighlightedText(text: string, query: string): readonly TextHighlightSegment[] {
  const needle = query.trim();
  if (!needle || !text) {
    return [{ offset: 0, text, match: false }];
  }
  const lowerText = text.toLocaleLowerCase();
  const lowerNeedle = needle.toLocaleLowerCase();
  const segments: TextHighlightSegment[] = [];
  let cursor = 0;
  let matchIndex = lowerText.indexOf(lowerNeedle, cursor);
  while (matchIndex !== -1) {
    if (matchIndex > cursor) {
      segments.push({ offset: cursor, text: text.slice(cursor, matchIndex), match: false });
    }
    const matchEnd = matchIndex + needle.length;
    segments.push({ offset: matchIndex, text: text.slice(matchIndex, matchEnd), match: true });
    cursor = matchEnd;
    matchIndex = lowerText.indexOf(lowerNeedle, cursor);
  }
  if (cursor < text.length) {
    segments.push({ offset: cursor, text: text.slice(cursor), match: false });
  }
  return segments.length > 0 ? segments : [{ offset: 0, text, match: false }];
}

export function estimateGroupHeight(
  group: WhereUsedObjectGroup,
  collapsed: boolean,
  snippetLimit = WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP,
): number {
  const headerHeight = 36;
  const cardGap = 8;
  if (collapsed) {
    return headerHeight + cardGap;
  }
  let bodyHeight = 0;
  if (group.snippets.length > 0) {
    const visibleCount = Math.min(group.snippets.length, snippetLimit);
    for (let i = 0; i < visibleCount; i += 1) {
      const snippet = group.snippets[i]!;
      bodyHeight += Math.max(1, snippet.lines.length) * 20 + 8;
    }
    if (group.snippets.length > visibleCount) {
      bodyHeight += 32;
    }
  }
  if (group.sourceReadError || group.snippets.length === 0) {
    bodyHeight += 36;
  }
  return headerHeight + bodyHeight + cardGap;
}

export function computeVirtualWindow(args: {
  readonly groups: readonly WhereUsedObjectGroup[];
  readonly collapsedIds: ReadonlySet<string>;
  readonly measuredHeights: ReadonlyMap<string, number>;
  readonly expandedSnippetGroups: ReadonlySet<string>;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscanPx?: number | undefined;
}): WhereUsedVirtualWindow {
  const {
    groups,
    collapsedIds,
    measuredHeights,
    expandedSnippetGroups,
    scrollTop,
    viewportHeight,
    overscanPx = 420,
  } = args;

  const totalOccurrences = groups.reduce((acc, group) => acc + group.occurrenceCount, 0);
  if (totalOccurrences <= WHERE_USED_VIRTUALIZE_THRESHOLD || groups.length === 0) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: Math.max(0, groups.length - 1),
      topSpacerHeight: 0,
      bottomSpacerHeight: 0,
      totalHeight: 0,
      firstOccurrence: totalOccurrences > 0 ? 1 : 0,
      lastOccurrence: totalOccurrences,
      totalOccurrences,
    };
  }

  const heights = groups.map((group) => {
    const measured = measuredHeights.get(group.id);
    if (measured !== undefined && measured > 0) return measured;
    const limit = expandedSnippetGroups.has(group.id)
      ? group.snippets.length
      : WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP;
    return estimateGroupHeight(group, collapsedIds.has(group.id), limit);
  });

  const offsets: number[] = [];
  const occPrefix: number[] = [];
  let runningY = 0;
  let runningOcc = 0;
  for (let i = 0; i < groups.length; i += 1) {
    offsets.push(runningY);
    occPrefix.push(runningOcc);
    runningY += heights[i]!;
    runningOcc += groups[i]!.occurrenceCount;
  }
  const totalHeight = runningY;

  const effectiveViewport = viewportHeight > 0 ? viewportHeight : 640;
  const windowTop = Math.max(0, scrollTop - overscanPx);
  const windowBottom = scrollTop + effectiveViewport + overscanPx;

  let startIndex = 0;
  while (
    startIndex < groups.length - 1 &&
    offsets[startIndex]! + heights[startIndex]! < windowTop
  ) {
    startIndex += 1;
  }

  let endIndex = startIndex;
  while (endIndex < groups.length - 1 && offsets[endIndex]! < windowBottom) {
    endIndex += 1;
  }

  // Visible range without overscan for accurate footer counter ("Показано 1–25 из 142 вхождений").
  let visibleStart = startIndex;
  while (visibleStart < endIndex && offsets[visibleStart]! + heights[visibleStart]! <= scrollTop) {
    visibleStart += 1;
  }
  let visibleEnd = visibleStart;
  while (visibleEnd < endIndex && offsets[visibleEnd]! < scrollTop + effectiveViewport) {
    visibleEnd += 1;
  }

  const topSpacerHeight = offsets[startIndex] ?? 0;
  const renderedBottom = (offsets[endIndex] ?? 0) + (heights[endIndex] ?? 0);
  const bottomSpacerHeight = Math.max(0, totalHeight - renderedBottom);

  const firstOccurrence = Math.min(totalOccurrences, (occPrefix[visibleStart] ?? 0) + 1);
  const lastOccurrence = Math.min(
    totalOccurrences,
    (occPrefix[visibleEnd] ?? 0) + (groups[visibleEnd]?.occurrenceCount ?? 0),
  );

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerHeight,
    bottomSpacerHeight,
    totalHeight,
    firstOccurrence,
    lastOccurrence,
    totalOccurrences,
  };
}

export function formatGroupForAgent(
  targetObjectName: string,
  group: WhereUsedObjectGroup,
  targetEnv?: string | undefined,
): string {
  const envPrefix = targetEnv ? `[${targetEnv}] ` : "";
  const typePrefix = group.typeCode ? `${group.typeCode} ` : "";
  const header = `${envPrefix}Использование ${targetObjectName} в ${typePrefix}${group.objectName} (${formatWhereUsedCalls(group.occurrenceCount)})`;
  const parts: string[] = [header];
  if (group.include && group.include !== group.objectName) {
    parts.push(`Инклюд: ${group.include}`);
  }
  if (group.evidenceStatus) {
    parts.push(`Доказательство: ${group.evidenceStatus}`);
  }
  if (group.sourceReadError) {
    parts.push(`Ошибка чтения: ${group.sourceReadError}`);
  }
  for (const snippet of group.snippets) {
    if (snippet.lineNumber !== null) {
      parts.push(`--- строка ${snippet.lineNumber} ---`);
    }
    for (const line of snippet.lines) {
      const marker = line.highlight ? ">" : " ";
      parts.push(`${marker}${line.number}: ${line.text}`);
    }
  }
  return parts.join("\n");
}
