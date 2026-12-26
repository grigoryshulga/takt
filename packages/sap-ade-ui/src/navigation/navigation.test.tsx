import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { createSapStore, selectCanNavigateBack, selectCanNavigateForward } from "../core/sapStore";
import { SapDiffToolbar } from "../diff/SapDiffToolbar";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { SapInspectorPane } from "../inspector/SapInspectorPane";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import { AbapBreadcrumbsBar, AbapOutlineHeader } from "./AbapBreadcrumbsBar";
import { AbapOutlinePopover } from "./AbapOutlinePopover";
import * as o from "./abapOutline";
import type { AbapOutlineNode } from "./abapOutlineTypes";
import {
  executeCodeNavigationAction,
  extractAbapTokenAtColumn,
  resolveHybridCodeNavigation,
} from "./codeNavigation";
import * as h from "./navigationHistory";
import { SapCodeNavigationTooltip } from "./SapCodeNavigationTooltip";
import { SapNavigationHistoryControls } from "./SapNavigationHistoryControls";
import { clearAbapOutlineCache, fetchAbapOutline, isOutlineObjectType } from "./useAbapOutline";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = vi.fn();
const stubClient = (request?: SapApiClient["request"]) =>
  ({
    environmentId: "test",
    request: request ?? (() => Promise.resolve({ engine: "tree-sitter", nodes: [] })),
    getHealth: vi.fn(),
    subscribeEvents: () => () => {},
  }) as unknown as SapApiClient;
const stubNav = () => {
  const openLocalFile = vi.fn(),
    openInspector = vi.fn(),
    openObjectDefinition = vi.fn(),
    recordNavigationEntry = vi.fn(),
    notify = vi.fn();
  return Object.assign(
    {
      ...Object.fromEntries(
        "openDiff openTable openHistory openWorktreeTab openOperations openRepository openSettings insertChatReference requestMaximize"
          .split(" ")
          .map((k) => [k, noop]),
      ),
      openLocalFile,
      openInspector,
      openObjectDefinition,
      recordNavigationEntry,
      notify,
      refreshShellMetrics: () => Promise.resolve(),
      canNavigateBack: true,
      canNavigateForward: false,
      backHistoryLabel: "ZCL_ORDER_PROCESSOR",
      navigateHistoryBack: noop,
      navigateHistoryForward: noop,
    } as unknown as SapLaneNavigation,
    { openLocalFile, openInspector, openObjectDefinition, recordNavigationEntry, notify },
  );
};
const nd = (
  name: string,
  kind: AbapOutlineNode["kind"],
  line: number,
  extra: Partial<AbapOutlineNode> = {},
): AbapOutlineNode => ({ name, kind, line, col: 3, children: [], ...extra });
const SAMPLE: readonly AbapOutlineNode[] = [
  nd("ZCL_ORDER_PROCESSOR", "class", 1, {
    definitionLine: 1,
    implementationLine: 19,
    endLine: 50,
    children: [
      nd("TY_ORDER_LINE", "type", 4, { visibility: "PUBLIC", definitionLine: 4, endLine: 4 }),
      nd("GC_MAX_ITEMS", "constant", 8, { visibility: "PUBLIC", definitionLine: 8, endLine: 8 }),
      nd("ORDER_PROCESSED", "event", 9, { visibility: "PUBLIC", definitionLine: 9, endLine: 9 }),
      nd("MV_CURRENCY", "attribute", 15, {
        visibility: "PRIVATE",
        definitionLine: 15,
        endLine: 15,
      }),
      nd("CONSTRUCTOR", "method", 20, {
        visibility: "PUBLIC",
        definitionLine: 10,
        implementationLine: 20,
        implementationEndLine: 22,
        endLine: 22,
      }),
      nd("ZIF_PROCESSOR~EXECUTE", "method", 23, {
        visibility: "PUBLIC",
        definitionLine: 23,
        implementationLine: 23,
        implementationEndLine: 26,
        endLine: 26,
      }),
      nd("VALIDATE_HEADER", "method", 30, {
        visibility: "PROTECTED",
        definitionLine: 13,
        implementationLine: 30,
        implementationEndLine: 34,
        endLine: 34,
      }),
    ],
  }),
];

describe("navigation: tokens, resolution, history, outline & UI", () => {
  it("extracts ABAP tokens and resolves DDIC, classMethod, and notFound", async () => {
    const cases: readonly [string, number, Record<string, unknown> | null][] = [
      ["  lv = zcl_rule=>apply( ).", 15, { symbol: "zcl_rule=>apply", kindHint: "static_call" }],
      [
        "  lo_val->check_items( ).",
        15,
        { symbol: "lo_val->check_items", rawToken: "check_items", kindHint: "instance_call" },
      ],
      ["  lo_val->check_items( ).", 5, { symbol: "lo_val", kindHint: "identifier" }],
      ["  me->validate( ).", 4, { symbol: "me->validate", rawToken: "validate" }],
      ["  METHOD zif_p~exec.", 14, { symbol: "zif_p~exec", kindHint: "interface_call" }],
      [
        "  DATA lv TYPE mara-matnr.",
        20,
        { symbol: "mara-matnr", kindHint: "ddic_field", preferDdic: true },
      ],
      ["  CALL FUNCTION 'ZFM_TAX'.", 20, { symbol: "ZFM_TAX", kindHint: "function" }],
      ["  PERFORM calc_tot.", 13, { symbol: "calc_tot", kindHint: "form" }],
      ["  INCLUDE z_top.", 12, { symbol: "Z_TOP", kindHint: "include" }],
      ["* comment zcl=>m", 12, null],
      ['DATA x. " zcl=>m', 12, null],
      ["lv = 'ZCL_STR'.", 9, null],
      ["  RETURN.", 4, null],
    ];
    for (const [line, col, exp] of cases) {
      const got = extractAbapTokenAtColumn(line, col);
      if (exp) expect(got).toMatchObject(exp);
      else expect(got).toBeNull();
    }
    const request = vi.fn(async (_m: string, p: { symbol?: string }) =>
      p.symbol === "mara-matnr"
        ? {
            found: true,
            source: "ddic",
            env: "DEV",
            system: "DEV",
            client: "100",
            targetType: "TABL",
            targetName: "MARA",
            field: "MATNR",
          }
        : p.symbol === "zcl_rule=>apply"
          ? {
              found: true,
              source: "definition",
              env: "DEV",
              system: "DEV",
              client: "100",
              targetType: "CLASS",
              targetName: "ZCL_RULE",
              method: "APPLY",
              line: 42,
            }
          : {
              found: false,
              source: "none",
              env: "DEV",
              system: "DEV",
              client: "100",
              reason: "Not found",
            },
    );
    const apiClient = stubClient(request as unknown as SapApiClient["request"]),
      nav = stubNav();

    const ddic = await resolveHybridCodeNavigation({
      filename: "a.abap",
      line: 1,
      lineText: "DATA lv TYPE mara-matnr.",
      token: extractAbapTokenAtColumn("DATA lv TYPE mara-matnr.", 18)!,
      apiClient,
      workspaceId: "ws-1",
    });
    expect(await executeCodeNavigationAction(ddic, { workspaceId: "ws-1", apiClient, nav })).toBe(
      true,
    );
    expect(nav.openObjectDefinition).toHaveBeenCalledWith({ type: "TABL", name: "MARA" });

    const diff = await resolveHybridCodeNavigation({
      filename: "a.abap",
      line: 2,
      lineText: "lv = zcl_rule=>apply( ).",
      token: extractAbapTokenAtColumn("lv = zcl_rule=>apply( ).", 10)!,
      apiClient,
      workspaceId: "ws-1",
      inDiff: true,
    });
    expect(diff.kind).toBe("classMethod");
    await executeCodeNavigationAction(diff, {
      workspaceId: "ws-1",
      apiClient,
      nav,
      inDiff: true,
      originEntry: { kind: "diff", label: "A" },
    });
    expect(nav.openInspector).toHaveBeenCalledWith(
      expect.objectContaining({
        objectName: "ZCL_RULE",
        initialMethod: "APPLY",
        highlightLine: 42,
      }),
    );

    const miss = await resolveHybridCodeNavigation({
      filename: "a.abap",
      line: 3,
      lineText: "DATA x TYPE z_missing.",
      token: extractAbapTokenAtColumn("DATA x TYPE z_missing.", 15)!,
      apiClient,
      workspaceId: "ws-1",
    });
    expect(await executeCodeNavigationAction(miss, { workspaceId: "ws-1", apiClient, nav })).toBe(
      false,
    );
    expect(nav.notify).toHaveBeenCalledWith(expect.objectContaining({ tone: "info" }));
  });

  it("manages navigation history, shortcuts, restore handlers, and sapStore integration", () => {
    let s = h.createEmptyNavigationHistory();
    expect([h.canNavigateBack(s), h.currentNavigationEntry(s)]).toEqual([false, null]);
    s = h.pushNavigationEntry(s, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_A",
      objectType: "CLAS",
      objectName: "ZCL_A",
      method: "EXECUTE",
      line: 12,
      label: "ZCL_A=>EXECUTE",
      timestamp: 100,
    });
    s = h.pushNavigationEntry(s, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_A",
      objectType: "clas",
      objectName: "zcl_a",
      method: "execute",
      line: 12,
      scrollTop: 140,
      label: "ZCL_A=>EXECUTE",
      timestamp: 200,
    });
    expect(s.entries).toHaveLength(1);
    s = h.pushNavigationEntry(s, {
      kind: "view",
      viewKey: "class:CLAS:ZCL_B",
      objectType: "CLAS",
      objectName: "ZCL_B",
      label: "ZCL_B",
      timestamp: 300,
    });
    s = h.pushNavigationEntry(s, {
      kind: "ddic",
      objectType: "TABL",
      objectName: "MARA",
      label: "MARA",
      timestamp: 400,
    });
    const b1 = h.navigateHistoryBack(s);
    expect([
      b1.entry?.label,
      h.nextNavigationEntry(b1.state)?.label,
      h.previousNavigationEntry(b1.state)?.label,
    ]).toEqual(["ZCL_B", "MARA", "ZCL_A=>EXECUTE"]);
    const b2 = h.navigateHistoryBack(b1.state);
    expect(b2.entry?.scrollTop).toBe(140);
    const branched = h.pushNavigationEntry(h.navigateHistoryForward(b2.state).state, {
      kind: "file",
      file: "src/zcl_c.clas.abap",
      line: 7,
      label: "zcl_c.clas.abap:7",
      timestamp: 500,
    });
    expect(branched.entries.map((e) => e.label)).toEqual([
      "ZCL_A=>EXECUTE",
      "ZCL_B",
      "zcl_c.clas.abap:7",
    ]);
    expect(h.canNavigateForward(branched)).toBe(false);

    let capped = h.createEmptyNavigationHistory();
    for (let i = 1; i <= h.MAX_NAVIGATION_HISTORY + 5; i++)
      capped = h.pushNavigationEntry(capped, {
        kind: "file",
        file: `f${i}.abap`,
        label: `f${i}`,
        timestamp: i,
      });
    expect(capped.entries).toHaveLength(h.MAX_NAVIGATION_HISTORY);
    expect(
      h.currentNavigationEntry(h.updateCurrentNavigationScroll(branched, 240.6))?.scrollTop,
    ).toBe(241);

    const k = { key: "ArrowLeft", altKey: true, ctrlKey: false, metaKey: false, shiftKey: false };
    expect([
      h.resolveNavigationHistoryKeyEvent(k),
      h.resolveNavigationHistoryKeyEvent({ ...k, key: "ArrowRight" }),
      h.resolveNavigationHistoryKeyEvent({ ...k, altKey: false }),
    ]).toEqual(["back", "forward", null]);
    expect([
      h.isEditableShortcutTarget({ tagName: "INPUT" } as unknown as EventTarget),
      h.isEditableShortcutTarget({
        tagName: "DIV",
        isContentEditable: true,
      } as unknown as EventTarget),
      h.isEditableShortcutTarget({ tagName: "DIV" } as unknown as EventTarget),
    ]).toEqual([true, true, false]);

    const rh = {
      openSurface: vi.fn(),
      openLocalFile: vi.fn(),
      openDiffSurface: vi.fn(),
      openViewByKey: vi.fn(),
      openObjectDefinition: vi.fn(),
    };
    const mk = (
      kind: "surface" | "file" | "diff" | "view" | "ddic",
      extra: Record<string, unknown>,
    ) =>
      ({ id: "1", kind, label: "L", timestamp: 1, ...extra }) as Parameters<
        typeof h.restoreSapNavigationEntry
      >[0];
    h.restoreSapNavigationEntry(
      mk("surface", { surface: { surface: "worktree", worktreeTab: "objects" } }),
      rh,
    );
    h.restoreSapNavigationEntry(mk("file", { file: "src/a.abap", line: 9 }), rh);
    h.restoreSapNavigationEntry(mk("diff", { diffKey: "d1" }), rh);
    h.restoreSapNavigationEntry(
      mk("view", { viewKey: "class:CLAS:ZCL_A", method: "RUN", line: 5, scrollTop: 80 }),
      rh,
    );
    h.restoreSapNavigationEntry(mk("ddic", { objectType: "TABL", objectName: "MARA" }), rh);
    expect(rh.openSurface).toHaveBeenCalled();
    expect(rh.openLocalFile).toHaveBeenCalledWith("src/a.abap", 9);
    expect(rh.openDiffSurface).toHaveBeenCalledWith({ diffKey: "d1" });
    expect(rh.openViewByKey).toHaveBeenCalledWith("class:CLAS:ZCL_A", {
      method: "RUN",
      line: 5,
      scrollTop: 80,
    });
    expect(rh.openObjectDefinition).toHaveBeenCalledWith({ type: "TABL", name: "MARA" });

    const store = createSapStore();
    store.getState().pushNavigationHistory("ws-1", {
      kind: "surface",
      surface: { surface: "worktree", worktreeTab: "objects", worktreeObjectFilter: "ZCL" },
      label: "Объекты",
    });
    store.getState().pushNavigationHistory("ws-1", {
      kind: "diff",
      diffKey: "diff-1",
      objectType: "CLAS",
      objectName: "ZCL_A",
      label: "ZCL_A",
    });
    store.getState().pushNavigationHistory("ws-1", {
      kind: "diff",
      objectType: "CLAS",
      objectName: "ZCL_A",
      label: "ZCL_A",
    });
    expect(store.getState().byWorkspaceId["ws-1"]?.navigationHistory.entries).toHaveLength(2);
    expect(selectCanNavigateBack(store.getState(), "ws-1")).toBe(true);
    expect(store.getState().navigateHistoryBack("ws-1")?.surface?.worktreeObjectFilter).toBe("ZCL");
    expect(selectCanNavigateForward(store.getState(), "ws-1")).toBe(true);
    expect(store.getState().navigateHistoryForward("ws-1")?.diffKey).toBe("diff-1");
  });

  it("handles ABAP outline grouping, caching, breadcrumbs, and UI components", async () => {
    expect(o.groupOutlineEntries(o.flattenOutlineEntries(SAMPLE)).map((g) => g.id)).toEqual([
      "public",
      "protected",
      "private",
      "types_constants",
      "events",
    ]);
    expect(o.hasMergedDefAndImpl(SAMPLE)).toBe(true);
    expect(
      [
        ["method", "ZIF_PROCESSOR~EXECUTE"],
        ["method", "CONSTRUCTOR"],
        ["attribute", "MV_CURRENCY"],
        ["type", "TY_ORDER_LINE"],
        ["constant", "GC_MAX_ITEMS"],
        ["form", "CALC"],
        ["event", "ORDER_PROCESSED"],
      ].map(([kind, name]) =>
        o.getOutlineKindBadge({ kind: kind as AbapOutlineNode["kind"], name: name! }),
      ),
    ).toEqual(["I", "M", "A", "T", "C", "F", "E"]);
    expect(
      o
        .groupOutlineEntries(
          o.flattenOutlineEntries([
            nd("CALC_TOTALS", "form", 12, { endLine: 20 }),
            nd("Z_FM_CALC", "function", 1, { endLine: 10 }),
          ]),
        )
        .map((g) => g.id),
    ).toEqual(["forms", "functions"]);
    expect([
      isOutlineObjectType("CLAS"),
      isOutlineObjectType("INTF"),
      isOutlineObjectType("PROG"),
      isOutlineObjectType("FUNC"),
      isOutlineObjectType(undefined, "zcl_demo.clas.abap"),
      isOutlineObjectType("TABL"),
    ]).toEqual([true, true, true, true, true, false]);

    clearAbapOutlineCache();
    const request = vi.fn(async () => ({ engine: "tree-sitter" as const, nodes: SAMPLE }));
    const client = stubClient(request as unknown as SapApiClient["request"]);
    const req = {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
      source: "CLASS zcl DEFINITION.",
    };
    await fetchAbapOutline(client, req);
    await fetchAbapOutline(client, req);
    expect(request).toHaveBeenCalledTimes(1);
    await fetchAbapOutline(client, { ...req, source: "CLASS zcl DEFINITION. ENDCLASS." });
    expect(request).toHaveBeenCalledTimes(2);

    expect(o.filterOutlineEntries(SAMPLE, "execute").map((e) => e.name)).toContain(
      "ZIF_PROCESSOR~EXECUTE",
    );
    expect(o.filterOutlineEntries(SAMPLE, "vhdr").map((e) => e.name)).toContain("VALIDATE_HEADER");
    const crumbs = o.resolveOutlineBreadcrumbs(SAMPLE, 24, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });
    expect(crumbs.map((c) => c.label)).toEqual([
      "ZCL_ORDER_PROCESSOR",
      "Public",
      "ZIF_PROCESSOR~EXECUTE",
    ]);
    const ev = {
      key: "O",
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      altKey: false,
      target: null,
    };
    expect([
      o.isOutlineShortcutEvent(ev),
      o.isOutlineShortcutEvent({ ...ev, metaKey: false, ctrlKey: true }),
      o.isOutlineShortcutEvent({ ...ev, shiftKey: false }),
      o.isOutlineShortcutEvent({ ...ev, target: { tagName: "INPUT" } as unknown as EventTarget }),
    ]).toEqual([true, true, false, false]);

    const ctrl = render(
      <SapNavigationHistoryControls
        backLabel="ZCL_ORDER_PROCESSOR"
        canBack
        canForward={false}
        onBack={noop}
        onForward={noop}
        showShortcutHint
      />,
    );
    for (const s of [
      'data-slot="sap-nav-history-controls"',
      "Назад: ZCL_ORDER_PROCESSOR (Alt+←)",
      "Вперёд (Alt+→)",
      "Alt+←/→",
    ])
      expect(ctrl).toContain(s);
    expect(ctrl).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);

    expect(
      render(
        <SapCodeNavigationTooltip
          anchorRect={{ left: 120, top: 200, width: 88, height: 18 }}
          preview={{ badge: "CLAS", title: "ZCL_VAL=>CHECK", subtitle: "Local" }}
        />,
      ),
    ).toContain("ZCL_VAL=&gt;CHECK");
    const nav = stubNav();
    expect(
      render(
        <SapInspectorPane
          client={client}
          document={{
            viewKind: "class",
            objectType: "CLAS",
            objectName: "ZCL_ORDER",
            overview: { name: "ZCL_ORDER", objectType: "CLAS", methods: [] },
          }}
          nav={nav}
          workspaceId="ws-1"
        />,
      ),
    ).toContain('data-slot="sap-nav-history-controls"');
    expect(
      render(
        <SapDiffToolbar
          activeHunk={0}
          backHistoryLabel="ZCL_ORDER"
          busy={false}
          canExpandContext={false}
          canNavigateBack
          canNavigateForward={false}
          canOpenSource={false}
          canRefresh={false}
          canToggleSidebar={false}
          environmentTone="dev"
          expandContext={false}
          fileCount={1}
          findOpen={false}
          hunkCount={1}
          layout="unified"
          lineNumbers
          matchCount={0}
          onExpandContextChange={noop}
          onExportPatch={noop}
          onFindOpenChange={noop}
          onLayoutChange={noop}
          onLineNumbersChange={noop}
          onNavigateBack={noop}
          onNavigateForward={noop}
          onNextHunk={noop}
          onOpenSource={noop}
          onPreviousHunk={noop}
          onQueryChange={noop}
          onRefresh={noop}
          onSidebarOpenChange={noop}
          onWrapChange={noop}
          query=""
          sidebarOpen={false}
          title="CLAS ZCL_ORDER"
          totalAdded={14}
          totalDeleted={3}
          wrap={false}
        />,
      ),
    ).toContain('data-slot="sap-nav-history-controls"');
    expect(
      render(
        <SapViewSurfacePane
          client={client}
          nav={nav}
          view={null}
          viewKey="class:CLAS:ZCL_ORDER"
          workspaceId="ws-1"
        />,
      ),
    ).toContain('data-slot="sap-nav-history-controls"');

    const pop = render(
      <AbapOutlinePopover
        activeLine={24}
        nodes={SAMPLE}
        onClose={noop}
        onSelectSymbol={noop}
        open
      />,
    );
    for (const s of [
      'data-slot="abap-outline-popover"',
      "Public section",
      "Protected section",
      "Private section",
      "Types &amp; constants",
      "ZIF_PROCESSOR~EXECUTE",
      "L23",
      'data-outline-badge="I"',
      "Def+Impl",
    ])
      expect(pop).toContain(s);
    expect(
      render(<AbapOutlinePopover loading nodes={[]} onClose={noop} onSelectSymbol={noop} open />),
    ).toContain('data-slot="abap-outline-loading"');
    expect(
      render(<AbapOutlinePopover nodes={[]} onClose={noop} onSelectSymbol={noop} open />),
    ).toContain("Символы не найдены");

    const bar = render(
      <AbapBreadcrumbsBar env="DEV" objectType="CLAS" onToggleOutline={noop} segments={crumbs} />,
    );
    for (const s of [
      'data-slot="abap-breadcrumbs-bar"',
      "CLAS",
      "ZCL_ORDER_PROCESSOR",
      "Public",
      "ZIF_PROCESSOR~EXECUTE",
      "⌘⇧O",
      "DEV",
    ])
      expect(bar).toContain(s);
    expect(bar).not.toMatch(/\b100\b|\b800\b|border-l-[234]|\bQAS\b/);
    const fb = render(
      <AbapOutlineHeader
        client={client}
        env="DEV"
        fallbackSymbol="CALC_ITEM"
        objectName="ZCL_DEMO"
        objectType="CLAS"
        source="METHOD calc_item."
      />,
    );
    expect(fb.includes("CALC_ITEM") && !fb.includes("Outline")).toBe(true);
  });
});
