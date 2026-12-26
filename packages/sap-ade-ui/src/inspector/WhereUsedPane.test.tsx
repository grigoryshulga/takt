import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapApiClient } from "../core/sapApiClient";
import type { InspectorViewDocument, WhereUsedResult } from "../core/models";
import { TestSapHostProvider } from "../host/testHost.test-util";
import {
  WHERE_USED_DEFAULT_CONTEXT_LINES,
  buildWhereUsedFeedGroups,
  computeVirtualWindow,
  filterWhereUsedGroups,
  formatAllGroupsCollapsed,
  formatGroupForAgent,
  formatWhereUsedCalls,
  formatWhereUsedSummaryCompact,
  formatWhereUsedSummaryFull,
  splitHighlightedText,
} from "./WhereUsedModel";
import { WhereUsedPane } from "./WhereUsedPane";

const SAMPLE_SNIPPET_1 = [
  "METHOD validate_order_items.",
  "  DATA(lo_val) = NEW zcl_order_validator( ).",
  "  LOOP AT it_items ASSIGNING FIELD-SYMBOL(<ls_item>).",
  "    DATA(lv_ok) = lo_val->check_limit( iv_matnr = <ls_item>-matnr ).",
  "    IF lv_ok = abap_false.",
  "      APPEND VALUE #( matnr = <ls_item>-matnr ) TO et_rejected.",
  "    ENDIF.",
].join("\n");

const SAMPLE_SNIPPET_2 = [
  "METHOD release_order.",
  "  IF is_header-netwr > gc_auto_threshold.",
  '    " Повторная проверка лимитов перед проводкой',
  "    zcl_order_validator=>check_limit( iv_vbeln = is_header-vbeln ).",
  "    me->log_release_check( is_header-vbeln ).",
  "  ENDIF.",
  "ENDMETHOD.",
].join("\n");

const SAMPLE_SNIPPET_REPORT = [
  "START-OF-SELECTION.",
  "  SELECT vbeln, vkorg, netwr FROM vbak INTO TABLE @lt_orders.",
  "  LOOP AT lt_orders INTO DATA(ls_ord).",
  "    IF zcl_order_validator=>check_limit( ls_ord-vbeln ) = abap_true.",
  "      PERFORM output_approved USING ls_ord.",
  "    ENDIF.",
  "  ENDLOOP.",
].join("\n");

const SAMPLE_RESULT: WhereUsedResult = {
  hits: [
    {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      evidenceStatus: "verified",
      sourceLineCount: 240,
      snippets: [
        { snippet: SAMPLE_SNIPPET_1, snippetStartLine: 115, lineNumber: 118 },
        { snippet: SAMPLE_SNIPPET_2, snippetStartLine: 204, lineNumber: 207 },
      ],
    },
    {
      objectType: "PROG",
      objectName: "Z_ORDER_REPORT",
      snippets: [{ snippet: SAMPLE_SNIPPET_REPORT, snippetStartLine: 42, lineNumber: 45 }],
    },
    {
      objectType: "FUGR",
      objectName: "ZFM_CHECK_STOCK",
      evidenceStatus: "source_unavailable",
      sourceReadError: "Исходный код недоступен (объект защищён или неактивен)",
      snippets: [{ snippet: null, lineNumber: 88, snippetStartLine: null }],
    },
  ],
};

function stubClient(
  onRequest?: (method: string, params: Record<string, unknown>) => unknown,
): SapApiClient {
  return {
    environmentId: "env-1",
    getHealth: vi.fn(),
    subscribeEvents: vi.fn(() => () => {}),
    request: vi.fn((method: string, params?: Record<string, unknown>) =>
      Promise.resolve(onRequest ? onRequest(method, params ?? {}) : { hits: [] }),
    ) as unknown as SapApiClient["request"],
  };
}

describe("WhereUsedModel", () => {
  it("groups hits by calling object, deduplicates snippets, and preserves fallback metadata", () => {
    const duplicateResult: WhereUsedResult = {
      hits: [
        ...SAMPLE_RESULT.hits,
        {
          objectType: "CLAS",
          objectName: "ZCL_ORDER_SERVICE",
          include: "ZCL_ORDER_SERVICE=============CM002",
          snippets: [
            { snippet: SAMPLE_SNIPPET_1, snippetStartLine: 115, lineNumber: 118 },
            { snippet: "  lo_val->check_limit( ).", snippetStartLine: 300, lineNumber: 300 },
          ],
        },
      ],
    };

    const groups = buildWhereUsedFeedGroups(duplicateResult);
    expect(groups).toHaveLength(3);

    const service = groups[0]!;
    expect(service.typeCode).toBe("CLAS");
    expect(service.objectName).toBe("ZCL_ORDER_SERVICE");
    expect(service.occurrenceCount).toBe(3);
    expect(service.snippets).toHaveLength(3);
    expect(service.snippets[0]?.lines).toHaveLength(7);
    expect(service.snippets[0]?.lines.find((line) => line.highlight)?.number).toBe(118);

    const fallbackGroup = groups[2]!;
    expect(fallbackGroup.typeCode).toBe("FUGR");
    expect(fallbackGroup.objectName).toBe("ZFM_CHECK_STOCK");
    expect(fallbackGroup.occurrenceCount).toBe(1);
    expect(fallbackGroup.snippets).toHaveLength(0);
    expect(fallbackGroup.fallbackLineNumber).toBe(88);
    expect(fallbackGroup.sourceReadError).toContain("Исходный код недоступен");
  });

  it("filters instantaneously by both object/include names and snippet code text", () => {
    const groups = buildWhereUsedFeedGroups(SAMPLE_RESULT);

    const byName = filterWhereUsedGroups(groups, "z_order_report");
    expect(byName.matchedGroups).toBe(1);
    expect(byName.matchedOccurrences).toBe(1);
    expect(byName.groups[0]?.objectName).toBe("Z_ORDER_REPORT");

    const byCode = filterWhereUsedGroups(groups, "gc_auto_threshold");
    expect(byCode.matchedGroups).toBe(1);
    expect(byCode.matchedOccurrences).toBe(1);
    expect(byCode.groups[0]?.objectName).toBe("ZCL_ORDER_SERVICE");
    expect(byCode.groups[0]?.snippets).toHaveLength(1);
    expect(byCode.groups[0]?.snippets[0]?.lineNumber).toBe(207);

    const byFallbackText = filterWhereUsedGroups(groups, "защищён");
    expect(byFallbackText.matchedGroups).toBe(1);
    expect(byFallbackText.groups[0]?.objectName).toBe("ZFM_CHECK_STOCK");

    const emptyMatch = filterWhereUsedGroups(groups, "Z_NONEXISTENT");
    expect(emptyMatch.matchedGroups).toBe(0);
    expect(emptyMatch.matchedOccurrences).toBe(0);
    expect(emptyMatch.totalOccurrences).toBe(4);
  });

  it("splits highlighted text case-insensitively without mutating original casing", () => {
    const segments = splitHighlightedText(
      "lo_val->CHECK_LIMIT( iv_x ) + check_limit",
      "check_limit",
    );
    expect(segments).toEqual([
      { offset: 0, text: "lo_val->", match: false },
      { offset: 8, text: "CHECK_LIMIT", match: true },
      { offset: 19, text: "( iv_x ) + ", match: false },
      { offset: 30, text: "check_limit", match: true },
    ]);
  });

  it("virtualizes feeds with more than 100 occurrences and tracks visible occurrence ranges", () => {
    const manyHits = Array.from({ length: 19 }, (_, groupIdx) => ({
      objectType: groupIdx % 2 === 0 ? "CLAS" : "PROG",
      objectName: `ZCL_CALLER_${String(groupIdx + 1).padStart(2, "0")}`,
      snippets: Array.from({ length: groupIdx < 9 ? 8 : 7 }, (_, snipIdx) => ({
        snippet: SAMPLE_SNIPPET_1,
        snippetStartLine: 100 + snipIdx * 20,
        lineNumber: 103 + snipIdx * 20,
      })),
    }));
    const groups = buildWhereUsedFeedGroups({ hits: manyHits });
    const totalOcc = groups.reduce((acc, g) => acc + g.occurrenceCount, 0);
    expect(totalOcc).toBe(142);

    const topWindow = computeVirtualWindow({
      groups,
      collapsedIds: new Set(),
      measuredHeights: new Map(),
      expandedSnippetGroups: new Set(),
      scrollTop: 0,
      viewportHeight: 600,
    });
    expect(topWindow.virtualized).toBe(true);
    expect(topWindow.startIndex).toBe(0);
    expect(topWindow.endIndex).toBeLessThan(groups.length - 1);
    expect(topWindow.firstOccurrence).toBe(1);
    expect(topWindow.lastOccurrence).toBeLessThan(totalOcc);
    expect(topWindow.bottomSpacerHeight).toBeGreaterThan(0);

    const midWindow = computeVirtualWindow({
      groups,
      collapsedIds: new Set(),
      measuredHeights: new Map(),
      expandedSnippetGroups: new Set(),
      scrollTop: Math.floor(topWindow.totalHeight / 2),
      viewportHeight: 600,
    });
    expect(midWindow.startIndex).toBeGreaterThan(0);
    expect(midWindow.topSpacerHeight).toBeGreaterThan(0);
    expect(midWindow.firstOccurrence).toBeGreaterThan(1);
  });

  it("formats Russian counters and agent payloads cleanly without middot separators", () => {
    expect(WHERE_USED_DEFAULT_CONTEXT_LINES).toBe(3);
    expect(formatWhereUsedCalls(1)).toBe("1 вызов");
    expect(formatWhereUsedCalls(2)).toBe("2 вызова");
    expect(formatWhereUsedCalls(5)).toBe("5 вызовов");
    expect(formatWhereUsedSummaryFull(5, 2)).toBe("5 вхождений в 2 объектах");
    expect(formatWhereUsedSummaryFull(1, 1)).toBe("1 вхождение в 1 объекте");
    expect(formatWhereUsedSummaryCompact(5, 2, 5, false)).toBe("5 в 2");
    expect(formatWhereUsedSummaryCompact(0, 0, 5, true)).toBe("0 из 5");
    expect(formatAllGroupsCollapsed(4)).toBe("Все 4 группы свёрнуты");

    const groups = buildWhereUsedFeedGroups(SAMPLE_RESULT);
    const agentText = formatGroupForAgent("ZCL_ORDER_VALIDATOR", groups[0]!, "DEV");
    expect(agentText).toContain("[DEV]");
    expect(agentText).toContain("ZCL_ORDER_SERVICE");
    expect(agentText).toContain(">118:");
    expect(agentText).not.toContain("·");
  });
});

describe("WhereUsedPane SSR rendering", () => {
  it("renders all expanded groups, 7-line snippets, highlighted target lines, fallback row, and zero thick left borders", () => {
    const document: InspectorViewDocument = {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_VALIDATOR",
      whereUsed: SAMPLE_RESULT,
    };

    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <WhereUsedPane
          client={stubClient()}
          document={document}
          reloadToken={0}
          targetEnv="DEV"
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );

    expect(html).toContain('data-slot="where-used-pane"');
    expect(html).toContain("ZCL_ORDER_SERVICE");
    expect(html).toContain("Z_ORDER_REPORT");
    expect(html).toContain("ZFM_CHECK_STOCK");
    expect(html).toContain("METHOD validate_order_items.");
    expect(html).toContain("METHOD release_order.");
    expect(html).toContain("START-OF-SELECTION.");
    expect(html).toContain('data-highlighted="true"');
    expect(html).toContain("bg-accent");
    expect(html).toContain("Исходный код недоступен (объект защищён или неактивен)");
    expect(html).toContain("стр. 88");
    expect(html).toContain("Открыть в редакторе");
    expect(html).toContain("Для агента");
    expect(html).toContain("±3");
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toContain("w-[38%]");
  });

  it("renders loading skeleton and 2px progress track when fetching without preloaded whereUsed", () => {
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <WhereUsedPane
          client={stubClient()}
          document={{
            viewKind: "whereUsed",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_VALIDATOR",
          }}
          reloadToken={0}
          targetEnv="DEV"
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );

    expect(html).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(html).toContain('data-where-used-skeleton="true"');
    expect(html).toContain('data-slot="where-used-progress-track"');
    expect(html).toContain("Обновление…");
  });

  it("renders empty state when zero usages are returned", () => {
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <WhereUsedPane
          client={stubClient()}
          document={{
            viewKind: "whereUsed",
            objectType: "CLAS",
            objectName: "ZCL_ORDER_VALIDATOR",
            whereUsed: { hits: [] },
          }}
          reloadToken={0}
          targetEnv="DEV"
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );

    expect(html).toContain('data-slot="where-used-empty"');
    expect(html).toContain("Использования не найдены");
    expect(html).toContain("ZCL_ORDER_VALIDATOR");
  });
});
