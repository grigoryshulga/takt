import type { SapApiClient } from "@sap-ade/ui/api-client";
import { SapInspectorPane } from "@sap-ade/ui/inspector";
import type { SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import type { InspectorViewDocument, WhereUsedResult } from "@sap-ade/ui/models";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { applyThemePalette } from "~/themePalette";
import { TooltipProvider } from "../components/ui/tooltip";
import { render as renderRaw } from "../../test/render";
import { T3SapHostProvider } from "./host/T3SapHostProvider";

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

const FEED_RESULT: WhereUsedResult = {
  hits: [
    {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      evidenceStatus: "verified",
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

function makeClient(handlers?: {
  readonly onWhereUsed?: (params: Record<string, unknown>) => Promise<unknown> | unknown;
  readonly onOpenSource?: (params: Record<string, unknown>) => Promise<unknown> | unknown;
}): SapApiClient {
  return {
    environmentId: "env-1",
    getHealth: vi.fn(),
    subscribeEvents: vi.fn(() => () => {}),
    request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "sap.whereUsed" || method === "sap.view.whereUsed") {
        if (handlers?.onWhereUsed) {
          return await handlers.onWhereUsed(params ?? {});
        }
        return FEED_RESULT;
      }
      if (
        method === "sap.openLocal" ||
        method === "sap.repository.openSource" ||
        method === "sap.view.openSource"
      ) {
        if (handlers?.onOpenSource) {
          return await handlers.onOpenSource(params ?? {});
        }
        return { path: "src/zcl_order_service.clas.abap" };
      }
      return {};
    }) as unknown as SapApiClient["request"],
  };
}

function makeNav(
  openLocalFile?: (relativePath: string, line?: number | undefined) => void,
): SapLaneNavigation {
  const noop = () => {};
  return {
    openDiff: noop,
    openInspector: noop,
    openTable: noop,
    openHistory: noop,
    openObjectDefinition: noop,
    openWorktreeTab: noop,
    openOperations: noop,
    openRepository: noop,
    openLocalFile: openLocalFile ?? noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
    canNavigateBack: false,
    canNavigateForward: false,
    navigateHistoryBack: noop,
    navigateHistoryForward: noop,
  };
}

function useTheme(themeId: "takt-classic" | "system", dark: boolean): Disposable {
  applyThemePalette(themeId, dark ? "dark" : "light");
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  return {
    [Symbol.dispose]() {
      applyThemePalette("system", "light");
      document.documentElement.classList.remove("dark");
      document.documentElement.style.colorScheme = "light";
    },
  };
}

describe("WhereUsedPane v2 (Chromium browser)", () => {
  it("renders narrow 400px feed in Takt Classic Dark & Light with compact 22px icons, zero overflow, clickable lines, and direct agent dispatch", async () => {
    await page.viewport(440, 820);
    const openedFiles: Array<{ path: string; line?: number | undefined }> = [];
    const agentMessages: string[] = [];
    const doc: InspectorViewDocument = {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_VALIDATOR",
      whereUsed: FEED_RESULT,
    };

    for (const dark of [true, false]) {
      using _theme = useTheme("takt-classic", dark);
      await using screen = await renderRaw(
        <TooltipProvider>
          <T3SapHostProvider
            agent={{
              insertComposerText: (text) => {
                agentMessages.push(text);
              },
            }}
          >
            <div className="flex h-[740px] w-[400px] flex-col bg-background text-foreground">
              <SapInspectorPane
                client={makeClient()}
                document={doc}
                nav={makeNav((relativePath, line) => {
                  openedFiles.push({ path: relativePath, line });
                })}
                workspaceId="ws-1"
              />
            </div>
          </T3SapHostProvider>
        </TooltipProvider>,
      );

      await vi.waitFor(() => {
        const pane = screen.container.querySelector('[data-slot="where-used-pane"]');
        expect(pane?.getAttribute("data-layout")).toBe("narrow");
      });

      const pane = screen.container.querySelector<HTMLElement>('[data-slot="where-used-pane"]')!;
      expect(pane.scrollWidth).toBeLessThanOrEqual(pane.clientWidth + 1);

      const toolbar = pane.querySelector<HTMLElement>('[data-slot="where-used-toolbar"]')!;
      expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth + 1);

      const groups = pane.querySelectorAll<HTMLElement>('[data-slot="where-used-group"]');
      expect(groups).toHaveLength(3);
      expect(groups[0]?.getAttribute("data-expanded")).toBe("true");
      expect(
        groups[0]?.querySelector('[data-slot="where-used-group-actions-narrow"]'),
      ).not.toBeNull();
      expect(groups[0]?.querySelector('[data-slot="where-used-group-actions-wide"]')).toBeNull();

      // Compact 22x22 icon buttons keep ZCL_ORDER_SERVICE full name unclipped.
      const openBtn = groups[0]!.querySelector<HTMLElement>(
        '[data-slot="where-used-open-button"]',
      )!;
      const agentBtn = groups[0]!.querySelector<HTMLElement>(
        '[data-slot="where-used-agent-button"]',
      )!;
      expect(Math.round(openBtn.getBoundingClientRect().width)).toBe(22);
      expect(Math.round(agentBtn.getBoundingClientRect().width)).toBe(22);

      // Highlighted target line has zero thick left border.
      const highlightedLine = pane.querySelector<HTMLElement>(
        '[data-slot="where-used-snippet-line"][data-highlighted="true"]',
      )!;
      expect(highlightedLine).not.toBeNull();
      expect(
        Number.parseFloat(getComputedStyle(highlightedLine).borderLeftWidth),
      ).toBeLessThanOrEqual(1);

      // Graceful fallback row renders inside ZFM_CHECK_STOCK without blanking out other groups.
      const fallback = pane.querySelector<HTMLElement>('[data-slot="where-used-fallback"]');
      expect(fallback?.textContent).toContain("Исходный код недоступен");
      expect(fallback?.textContent).toContain("стр. 88");

      if (dark) {
        // Click any line (e.g. line 119) -> opens editor at exact line 119.
        const line119 = pane.querySelector<HTMLElement>(
          '[data-slot="where-used-snippet-line"][data-line-number="119"]',
        )!;
        await userEvent.click(line119);
        await vi.waitFor(() => {
          expect(openedFiles.at(-1)).toEqual({
            path: "src/zcl_order_service.clas.abap",
            line: 119,
          });
        });

        // Click "Для агента" -> dispatches directly to agent composer (Zero Human Proxying).
        await userEvent.click(agentBtn);
        expect(agentMessages.length).toBeGreaterThanOrEqual(1);
        expect(agentMessages.at(-1)).toContain("ZCL_ORDER_SERVICE");
        expect(agentMessages.at(-1)).toContain(">118:");

        // Bulk collapse all -> collapses all 3 groups and updates footer.
        const toggleAll = pane.querySelector<HTMLElement>('[data-slot="where-used-toggle-all"]')!;
        await userEvent.click(toggleAll);
        expect(
          pane.querySelectorAll('[data-slot="where-used-group"][data-expanded="false"]'),
        ).toHaveLength(3);
        expect(pane.querySelector('[data-slot="where-used-footer"]')?.textContent).toContain(
          "Все 3 группы свёрнуты",
        );

        // Expand all restores expanded snippets.
        await userEvent.click(toggleAll);
        expect(
          pane.querySelectorAll('[data-slot="where-used-group"][data-expanded="true"]'),
        ).toHaveLength(3);
      }
    }
  });

  it("renders wide 720px feed with full action buttons, live search across code & names, match highlighting, and reset empty search", async () => {
    await page.viewport(780, 820);
    using _theme = useTheme("takt-classic", true);

    await using screen = await renderRaw(
      <TooltipProvider>
        <T3SapHostProvider>
          <div className="flex h-[740px] w-[720px] flex-col bg-background text-foreground">
            <SapInspectorPane
              client={makeClient()}
              document={{
                viewKind: "whereUsed",
                objectType: "CLAS",
                objectName: "ZCL_ORDER_VALIDATOR",
                whereUsed: FEED_RESULT,
              }}
              nav={makeNav()}
              workspaceId="ws-1"
            />
          </div>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    await vi.waitFor(() => {
      const pane = screen.container.querySelector('[data-slot="where-used-pane"]');
      expect(pane?.getAttribute("data-layout")).toBe("wide");
    });

    const pane = screen.container.querySelector<HTMLElement>('[data-slot="where-used-pane"]')!;
    expect(pane.querySelector('[data-slot="where-used-group-actions-wide"]')).not.toBeNull();
    expect(pane.querySelector('[data-slot="where-used-summary-badge"]')?.textContent).toContain(
      "4 вхождения в 3 объектах",
    );
    expect(pane.querySelector('[data-slot="where-used-group-count"]')?.textContent).toBe(
      "2 вызова",
    );
    expect(pane.querySelector('[data-slot="where-used-open-button"]')?.textContent).toContain(
      "Открыть",
    );
    expect(pane.querySelector('[data-slot="where-used-agent-button"]')?.textContent).toContain(
      "Для агента",
    );

    // Search by code token -> filters down and highlights matches in <mark>.
    const searchInput = pane.querySelector<HTMLInputElement>(
      'input[aria-label="Поиск объекта и кода"]',
    )!;
    await userEvent.fill(searchInput, "check_limit");

    await vi.waitFor(() => {
      expect(pane.querySelectorAll('[data-slot="where-used-group"]')).toHaveLength(2);
      expect(pane.querySelectorAll('mark[data-slot="where-used-match"]').length).toBeGreaterThan(0);
    });

    // Search by object name -> filters down to Z_ORDER_REPORT.
    await userEvent.fill(searchInput, "Z_ORDER_REPORT");
    await vi.waitFor(() => {
      const matched = pane.querySelectorAll('[data-slot="where-used-group"]');
      expect(matched).toHaveLength(1);
      expect(matched[0]?.getAttribute("data-object-name")).toBe("Z_ORDER_REPORT");
    });

    // Search by unmatched query -> shows empty search state with reset button.
    await userEvent.fill(searchInput, "Z_NONEXISTENT");
    await vi.waitFor(() => {
      expect(pane.querySelector('[data-slot="where-used-search-empty"]')).not.toBeNull();
    });
    const resetBtn = pane.querySelector<HTMLElement>('[data-slot="where-used-reset-search"]')!;
    await userEvent.click(resetBtn);

    await vi.waitFor(() => {
      expect(pane.querySelectorAll('[data-slot="where-used-group"]')).toHaveLength(3);
    });
  });

  it("virtualizes >100 occurrences and handles RPC error retry with default contextLines=3", async () => {
    await page.viewport(440, 820);
    using _theme = useTheme("takt-classic", false);

    const manyHits = Array.from({ length: 19 }, (_, groupIdx) => ({
      objectType: groupIdx % 2 === 0 ? "CLAS" : "PROG",
      objectName: `ZCL_CALLER_${String(groupIdx + 1).padStart(2, "0")}`,
      snippets: Array.from({ length: groupIdx < 9 ? 8 : 7 }, (_, snipIdx) => ({
        snippet: SAMPLE_SNIPPET_1,
        snippetStartLine: 100 + snipIdx * 20,
        lineNumber: 103 + snipIdx * 20,
      })),
    }));

    const calls: Array<Record<string, unknown>> = [];
    let shouldFail = true;
    const client = makeClient({
      onWhereUsed: (params) => {
        calls.push(params);
        if (shouldFail) {
          shouldFail = false;
          throw new Error("ADT timeout");
        }
        return { hits: manyHits };
      },
    });

    await using screen = await renderRaw(
      <TooltipProvider>
        <T3SapHostProvider>
          <div className="flex h-[700px] w-[400px] flex-col bg-background text-foreground">
            <SapInspectorPane
              client={client}
              document={{
                viewKind: "whereUsed",
                objectType: "CLAS",
                objectName: "ZCL_ORDER_VALIDATOR",
              }}
              nav={makeNav()}
              workspaceId="ws-1"
            />
          </div>
        </T3SapHostProvider>
      </TooltipProvider>,
    );

    // First call fails and renders uniform 1px error banner with retry button.
    await vi.waitFor(() => {
      expect(screen.container.textContent).toContain("Не удалось загрузить Where Used");
    });
    expect(calls[0]?.contextLines).toBe(3);

    // Retry succeeds and loads 142 virtualized hits.
    const retryBtn = page.getByRole("button", { name: "Повторить" });
    await retryBtn.click();

    await vi.waitFor(() => {
      const feed = screen.container.querySelector('[data-slot="where-used-feed"]');
      expect(feed?.getAttribute("data-virtualized")).toBe("true");
    });

    expect(
      screen.container.querySelector('[data-slot="where-used-virtualized-badge"]')?.textContent,
    ).toBe("Виртуализация");
    expect(
      screen.container.querySelector('[data-slot="where-used-footer"]')?.textContent,
    ).toContain("из 142 вхождений");
    // Virtualized feed renders fewer DOM groups than all 19 groups at initial scrollTop=0.
    const renderedGroups = screen.container.querySelectorAll('[data-slot="where-used-group"]');
    expect(renderedGroups.length).toBeGreaterThan(0);
    expect(renderedGroups.length).toBeLessThan(19);
  });

  it("keeps WhereUsed toolbar unclipped with zero overlap at 380px and 510px in Dark & Light even with 80 hits across 50 objects", async () => {
    const denseHits = Array.from({ length: 50 }, (_, idx) => ({
      objectType: idx % 2 === 0 ? "CLAS" : "PROG",
      objectName: `ZCL_DENSE_${String(idx + 1).padStart(2, "0")}`,
      snippets:
        idx < 30
          ? [
              { snippet: SAMPLE_SNIPPET_1, snippetStartLine: 100, lineNumber: 103 },
              { snippet: SAMPLE_SNIPPET_2, snippetStartLine: 200, lineNumber: 203 },
            ]
          : [{ snippet: SAMPLE_SNIPPET_REPORT, snippetStartLine: 40, lineNumber: 43 }],
    }));

    const doc: InspectorViewDocument = {
      viewKind: "whereUsed",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_VALIDATOR",
      whereUsed: { hits: denseHits },
    };

    for (const width of [380, 510] as const) {
      await page.viewport(Math.max(width + 40, 560), 820);
      for (const dark of [true, false]) {
        using _theme = useTheme("takt-classic", dark);
        await using screen = await renderRaw(
          <TooltipProvider>
            <T3SapHostProvider>
              <div
                className="flex h-[740px] flex-col bg-background text-foreground"
                style={{ width: `${width}px` }}
              >
                <SapInspectorPane
                  client={makeClient()}
                  document={doc}
                  nav={makeNav()}
                  workspaceId="ws-1"
                />
              </div>
            </T3SapHostProvider>
          </TooltipProvider>,
        );

        await vi.waitFor(() => {
          const pane = screen.container.querySelector('[data-slot="where-used-pane"]');
          expect(pane?.getAttribute("data-layout")).toBe("narrow");
        });

        const pane = screen.container.querySelector<HTMLElement>('[data-slot="where-used-pane"]')!;
        const toolbar = pane.querySelector<HTMLElement>('[data-slot="where-used-toolbar"]')!;
        const searchInput = toolbar.querySelector<HTMLInputElement>(
          'input[aria-label="Поиск объекта и кода"]',
        )!;
        const searchIcon = searchInput.closest("div")?.querySelector<SVGElement>("svg") ?? null;
        const contextSelect = toolbar.querySelector<HTMLElement>('[aria-label="Строк контекста"]')!;
        const refreshButton = toolbar.querySelector<HTMLElement>(
          '[data-slot="where-used-refresh"]',
        )!;

        expect(searchIcon).not.toBeNull();
        const paneRect = pane.getBoundingClientRect();
        const toolbarRect = toolbar.getBoundingClientRect();
        const inputRect = searchInput.getBoundingClientRect();
        const iconRect = searchIcon!.getBoundingClientRect();
        const selectRect = contextSelect.getBoundingClientRect();
        const refreshRect = refreshButton.getBoundingClientRect();

        expect(inputRect.width).toBeGreaterThanOrEqual(140);
        const onDifferentRows =
          iconRect.bottom <= selectRect.top + 1 || selectRect.bottom <= iconRect.top + 1;
        if (!onDifferentRows) {
          expect(iconRect.right).toBeLessThanOrEqual(selectRect.left + 1);
        }
        expect(refreshRect.right).toBeLessThanOrEqual(toolbarRect.right + 1);
        expect(refreshRect.right).toBeLessThanOrEqual(paneRect.right + 1);
        expect(toolbar.scrollWidth).toBeLessThanOrEqual(toolbar.clientWidth + 1);
      }
    }
  });
});
