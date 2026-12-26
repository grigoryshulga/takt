import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { SapDiffToolbar } from "../diff/SapDiffToolbar";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { SapInspectorPane } from "../inspector/SapInspectorPane";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import { AbapBreadcrumbsBar, AbapOutlineHeader } from "./AbapBreadcrumbsBar";
import { AbapOutlinePopover } from "./AbapOutlinePopover";
import { SapCodeNavigationTooltip } from "./SapCodeNavigationTooltip";
import { SapNavigationHistoryControls } from "./SapNavigationHistoryControls";
import { resolveOutlineBreadcrumbs } from "./abapOutline";
import type { AbapOutlineNode } from "./abapOutlineTypes";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = vi.fn();
const stubClient = () =>
  ({
    environmentId: "test",
    request: () => Promise.resolve({ engine: "tree-sitter", nodes: [] }),
    getHealth: () => Promise.reject(new Error("mock")),
    subscribeEvents: () => () => {},
  }) as unknown as SapApiClient;
const stubNav = (): SapLaneNavigation => ({
  openDiff: noop,
  openInspector: noop,
  openTable: noop,
  openHistory: noop,
  openObjectDefinition: noop,
  openWorktreeTab: noop,
  openOperations: noop,
  openRepository: noop,
  openLocalFile: noop,
  openSettings: noop,
  insertChatReference: noop,
  requestMaximize: noop,
  refreshShellMetrics: () => Promise.resolve(),
  canNavigateBack: true,
  canNavigateForward: false,
  backHistoryLabel: "ZCL_ORDER_PROCESSOR",
  navigateHistoryBack: noop,
  navigateHistoryForward: noop,
});

const SAMPLE: readonly AbapOutlineNode[] = [
  {
    name: "ZCL_ORDER_PROCESSOR",
    kind: "class",
    line: 1,
    col: 1,
    definitionLine: 1,
    implementationLine: 18,
    endLine: 50,
    children: [
      {
        name: "ZIF_PROCESSOR~EXECUTE",
        kind: "method",
        visibility: "PUBLIC",
        line: 22,
        col: 3,
        implementationLine: 22,
        endLine: 30,
        children: [],
      },
      {
        name: "CONSTRUCTOR",
        kind: "method",
        visibility: "PUBLIC",
        line: 19,
        col: 3,
        definitionLine: 5,
        implementationLine: 19,
        endLine: 21,
        children: [],
      },
      {
        name: "VALIDATE_HEADER",
        kind: "method",
        visibility: "PROTECTED",
        line: 32,
        col: 3,
        definitionLine: 8,
        implementationLine: 32,
        endLine: 38,
        children: [],
      },
      {
        name: "MV_CURRENCY",
        kind: "attribute",
        visibility: "PRIVATE",
        line: 11,
        col: 5,
        definitionLine: 11,
        endLine: 11,
        children: [],
      },
      {
        name: "TY_ORDER_LINE",
        kind: "type",
        visibility: "PUBLIC",
        line: 3,
        col: 5,
        definitionLine: 3,
        endLine: 4,
        children: [],
      },
    ],
  },
];

describe("Navigation UI components & Outline", () => {
  it("renders history controls, tooltip, and embeds controls in panes", () => {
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
    ]) {
      expect(ctrl).toContain(s);
    }
    expect(ctrl).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);

    const tip = render(
      <SapCodeNavigationTooltip
        anchorRect={{ left: 120, top: 200, width: 88, height: 18 }}
        preview={{ badge: "CLAS", title: "ZCL_VAL=>CHECK", subtitle: "Local · ⌘Click / F12" }}
      />,
    );
    expect(tip).toContain('data-slot="sap-code-nav-tooltip"');
    expect(tip).toContain("ZCL_VAL=&gt;CHECK");

    const nav = stubNav();
    expect(
      render(
        <SapInspectorPane
          client={stubClient()}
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
          client={stubClient()}
          nav={nav}
          view={null}
          viewKey="class:CLAS:ZCL_ORDER"
          workspaceId="ws-1"
        />,
      ),
    ).toContain('data-slot="sap-nav-history-controls"');
  });

  it("renders AbapOutlinePopover, AbapBreadcrumbsBar, and AbapOutlineHeader", () => {
    const html = render(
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
      "L22",
      'data-outline-badge="I"',
      'data-outline-badge="M"',
      "Def+Impl",
    ]) {
      expect(html).toContain(s);
    }
    expect(
      render(<AbapOutlinePopover loading nodes={[]} onClose={noop} onSelectSymbol={noop} open />),
    ).toContain('data-slot="abap-outline-loading"');
    expect(
      render(<AbapOutlinePopover nodes={[]} onClose={noop} onSelectSymbol={noop} open />),
    ).toContain("Символы не найдены");

    const crumbs = resolveOutlineBreadcrumbs(SAMPLE, 24, {
      objectType: "CLAS",
      objectName: "ZCL_ORDER_PROCESSOR",
    });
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
    ]) {
      expect(bar).toContain(s);
    }
    expect(bar).not.toMatch(/\b100\b|\b800\b|border-l-[234]|\bQAS\b/);

    for (const [objectType, objectName] of [
      ["CLAS", "ZCL_DEMO"],
      ["INTF", "ZIF_DEMO"],
      ["PROG", "ZDEMO"],
      ["INCL", "ZTOP"],
      ["FUNC", "Z_FM"],
    ] as const) {
      expect(
        render(
          <AbapOutlineHeader
            client={stubClient()}
            env="DEV"
            objectName={objectName}
            objectType={objectType}
            source={`* ${objectName}`}
          />,
        ),
      ).toContain(objectName);
    }
    const fb = render(
      <AbapOutlineHeader
        client={stubClient()}
        env="DEV"
        fallbackSymbol="CALC_ITEM"
        objectName="ZCL_DEMO"
        objectType="CLAS"
        source="METHOD calc_item."
      />,
    );
    expect(fb).toContain("CALC_ITEM");
    expect(fb).not.toContain("Outline");
  });
});
