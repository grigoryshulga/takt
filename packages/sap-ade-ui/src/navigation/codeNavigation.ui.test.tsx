import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { SapDiffToolbar } from "../diff/SapDiffToolbar";
import { SapInspectorPane } from "../inspector/SapInspectorPane";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import { SapCodeNavigationTooltip } from "./SapCodeNavigationTooltip";
import { SapNavigationHistoryControls } from "./SapNavigationHistoryControls";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

function stubClient(): SapApiClient {
  const reject = () => Promise.reject(new Error("RPC mocked"));
  return {
    environmentId: "test",
    request: reject as SapApiClient["request"],
    getHealth: reject as SapApiClient["getHealth"],
    subscribeEvents: () => () => {},
  };
}

function stubNav(overrides: Partial<SapLaneNavigation> = {}): SapLaneNavigation {
  const noop = vi.fn();
  return {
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
    ...overrides,
  };
}

describe("Navigation UI components & Takt invariants", () => {
  it("renders SapNavigationHistoryControls with disabled states, tooltips, and shortcut hint", () => {
    const html = renderToStaticMarkup(
      <SapNavigationHistoryControls
        backLabel="ZCL_ORDER_PROCESSOR"
        canBack
        canForward={false}
        onBack={() => {}}
        onForward={() => {}}
        showShortcutHint
      />,
    );
    expect(html).toContain('data-slot="sap-nav-history-controls"');
    expect(html).toContain('data-slot="sap-nav-history-back"');
    expect(html).toContain('data-slot="sap-nav-history-forward"');
    expect(html).toContain("Назад: ZCL_ORDER_PROCESSOR (Alt+←)");
    expect(html).toContain("Вперёд (Alt+→)");
    expect(html).toContain("Alt+←/→");
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("renders SapCodeNavigationTooltip matching the 2-line badge + monospace + subtitle layout", () => {
    const html = renderToStaticMarkup(
      <SapCodeNavigationTooltip
        anchorRect={{ left: 120, top: 200, width: 88, height: 18 }}
        preview={{
          badge: "CLAS",
          title: "ZCL_ORDER_VALIDATOR=>CHECK_ITEMS",
          subtitle: "Public method · Local worktree · ⌘Click / F12",
        }}
      />,
    );
    expect(html).toContain('data-slot="sap-code-nav-token-pill"');
    expect(html).toContain('data-slot="sap-code-nav-tooltip"');
    expect(html).toContain("CLAS");
    expect(html).toContain("ZCL_ORDER_VALIDATOR=&gt;CHECK_ITEMS");
    expect(html).toContain("Public method · Local worktree · ⌘Click / F12");
    expect(html).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);
  });

  it("embeds Back/Forward controls in SapInspectorPane, SapDiffToolbar, and SapViewSurfacePane", () => {
    const nav = stubNav();
    const inspectorHtml = renderToStaticMarkup(
      <SapInspectorPane
        client={stubClient()}
        document={{
          viewKind: "class",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_PROCESSOR",
          overview: {
            name: "ZCL_ORDER_PROCESSOR",
            objectType: "CLAS",
            methods: [],
          },
        }}
        nav={nav}
        workspaceId="ws-1"
      />,
    );
    expect(inspectorHtml).toContain('data-slot="sap-nav-history-controls"');
    expect(inspectorHtml).not.toContain("Alt+←/→");

    const diffToolbarHtml = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        backHistoryLabel="ZCL_ORDER_PROCESSOR"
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
        onExpandContextChange={() => {}}
        onExportPatch={() => {}}
        onFindOpenChange={() => {}}
        onLayoutChange={() => {}}
        onLineNumbersChange={() => {}}
        onNavigateBack={() => {}}
        onNavigateForward={() => {}}
        onNextHunk={() => {}}
        onOpenSource={() => {}}
        onPreviousHunk={() => {}}
        onQueryChange={() => {}}
        onRefresh={() => {}}
        onSidebarOpenChange={() => {}}
        onWrapChange={() => {}}
        query=""
        sidebarOpen={false}
        title="CLAS ZCL_ORDER_PROCESSOR"
        totalAdded={14}
        totalDeleted={3}
        wrap={false}
      />,
    );
    expect(diffToolbarHtml).toContain('data-slot="sap-nav-history-controls"');

    const loadingViewHtml = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={nav}
        view={null}
        viewKey="class:CLAS:ZCL_ORDER_PROCESSOR"
        workspaceId="ws-1"
      />,
    );
    expect(loadingViewHtml).toContain('data-slot="sap-nav-history-controls"');
  });
});
