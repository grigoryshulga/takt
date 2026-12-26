import { parseDiffFromFile } from "@pierre/diffs";
import type { FileDiff } from "@pierre/diffs/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { SapDiffCodeView, canExpandDiffFile, createDiffRenderTracker } from "./SapDiffCodeView";
import {
  SapDiffToolbar,
  buildDiffToolbarOverflowItems,
  expandContextUnavailableMessage,
} from "./SapDiffToolbar";
import { formatSapDiffCommentsMarkdown } from "./diffComments";
import { buildDiffHunkTargets, collectDiffSearchMatches } from "./diffNavigation";

const StubFileDiff = (({ fileDiff }: { fileDiff: { name: string } }) => (
  <div data-file={fileDiff.name} data-slot="stub-file-diff" />
)) as unknown as typeof FileDiff;

describe("True SAP Diff components and navigation", () => {
  const sampleDiff = parseDiffFromFile(
    { name: "src/zcl_order.clas.abap", contents: "METHOD calc.\n  lv_x = 1.\nENDMETHOD.\n" },
    {
      name: "src/zcl_order.clas.abap",
      contents: "METHOD calc.\n  lv_x = 2.\n  lv_y = 3.\nENDMETHOD.\n",
    },
  );

  it("tracks required rendered diff paths deterministically", () => {
    const tracker = createDiffRenderTracker(["a.abap", "b.abap"]);
    expect(tracker.complete).toBe(false);
    expect(tracker.add("a.abap")).toBe(false);
    expect(tracker.add("b.abap")).toBe(true);
    expect(tracker.complete).toBe(true);
  });

  it("detects expandable full diffs and builds hunk/search targets", () => {
    expect(canExpandDiffFile(sampleDiff)).toBe(true);
    const files = [{ path: "src/zcl_order.clas.abap", fileDiff: sampleDiff }];
    const hunks = buildDiffHunkTargets(files, new Set());
    expect(hunks.length).toBeGreaterThan(0);
    const matches = collectDiffSearchMatches(files, new Set(), "lv_x");
    expect(matches.length).toBeGreaterThanOrEqual(2);
  });

  it("renders SapDiffCodeView with FileDiffComponent stub", () => {
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapDiffCodeView
          FileDiffComponent={StubFileDiff}
          expandContext={false}
          files={[{ path: "src/zcl_order.clas.abap", fileDiff: sampleDiff }]}
          hiddenPaths={new Set()}
          layout="unified"
          lineNumbers
          onRendered={vi.fn()}
          requiredPaths={["src/zcl_order.clas.abap"]}
          wrap={false}
        />
      </TestSapHostProvider>,
    );
    expect(html).toContain('data-slot="sap-diff-code-view"');
    expect(html).toContain('data-file="src/zcl_order.clas.abap"');
  });

  it("renders SapDiffToolbar with displayRef, stats, hunk stepper, and overflow items", () => {
    const overflow = buildDiffToolbarOverflowItems({
      wrap: false,
      onWrapChange: vi.fn(),
      lineNumbers: true,
      onLineNumbersChange: vi.fn(),
      canExpandContext: false,
      expandContext: false,
      onExpandContextChange: vi.fn(),
      showFind: false,
      onToggleFind: vi.fn(),
      canOpenSource: true,
      onOpenSource: vi.fn(),
      canRefresh: true,
      onRefresh: vi.fn(),
      busy: false,
      onExportPatch: vi.fn(),
    });
    const expandItem = overflow.find((i) => i.id === "expand-context");
    expect(expandItem?.disabled).toBe(true);
    expect(expandItem?.disabledReason).toBe(expandContextUnavailableMessage);

    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapDiffToolbar
          activeHunk={0}
          busy={false}
          canExpandContext
          canOpenSource
          canRefresh
          canToggleSidebar={false}
          displayRef="PR#1"
          environmentTone="dev"
          expandContext={false}
          fileCount={1}
          findOpen={false}
          hunkCount={2}
          layout="unified"
          lineNumbers
          matchCount={0}
          onExpandContextChange={vi.fn()}
          onExportPatch={vi.fn()}
          onFindOpenChange={vi.fn()}
          onLayoutChange={vi.fn()}
          onLineNumbersChange={vi.fn()}
          onNextHunk={vi.fn()}
          onOpenSource={vi.fn()}
          onPreviousHunk={vi.fn()}
          onQueryChange={vi.fn()}
          onRefresh={vi.fn()}
          onSidebarOpenChange={vi.fn()}
          onWrapChange={vi.fn()}
          query=""
          sidebarOpen={false}
          title="CLAS ZCL_ORDER"
          totalAdded={2}
          totalDeleted={1}
          transport="DEVK900123"
          wrap={false}
        />
      </TestSapHostProvider>,
    );
    expect(html).toContain("PR#1");
    expect(html).toContain("CLAS ZCL_ORDER");
    expect(html).toContain("+2");
    expect(html).toContain("-1");
  });

  it("formats diff comments markdown for agent bridge", () => {
    const md = formatSapDiffCommentsMarkdown({
      title: "CLAS ZCL_ORDER",
      transport: "DEVK900123",
      comments: [
        {
          id: "c1",
          path: "src/zcl_order.clas.abap",
          lineNumber: 12,
          side: "new",
          codeQuote: "lv_x = 2.",
          text: "Use constant instead",
        },
      ],
    });
    expect(md).toContain("src/zcl_order.clas.abap:12");
    expect(md).toContain("Use constant instead");
  });
});
