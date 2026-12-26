import {
  FileDiff as CoreFileDiff,
  parseDiffFromFile,
  parsePatchFiles,
  type FileDiffMetadata,
} from "@pierre/diffs";
import { FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { beforeEach, describe, expect, it } from "vite-plus/test";
import {
  formatSapLandscapeError,
  writeDiffDocument,
  type DiffDocumentMetadata,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { SapDiffApprovalBar } from "./SapDiffApprovalBar";
import { SapCodeThemeProvider } from "../core/SapCodeThemeContext";
import { SapDiffCodeView, createDiffRenderTracker } from "./SapDiffCodeView";
import { SapDiffFileSidebar } from "./SapDiffFileSidebar";
import { SapDiffPane } from "./SapDiffPane";
import {
  SapDiffToolbar,
  buildDiffToolbarOverflowItems,
  expandContextUnavailableMessage,
} from "./SapDiffToolbar";
import {
  canSubmitDiffComments,
  formatTerminalDiffBanner,
  parseDiffPayload,
  resolveTerminalDiffBatchState,
} from "./useDiffProvenance";
import {
  buildDiffCommentAnchor,
  extractDiffLineQuote,
  formatSapDiffCommentsMarkdown,
} from "./diffComments";
import {
  applyDiffSearchHighlights,
  buildDiffHunkTargets,
  clearDiffSearchHighlights,
  collectDiffSearchMatches,
  scrollToDiffHunk,
} from "./diffNavigation";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const capturedFileDiffs: Array<{
  readonly fileDiff: FileDiffMetadata;
  readonly options: FileDiffOptions<unknown, undefined> | undefined;
  readonly lineAnnotations: unknown;
  readonly renderAnnotation: ((annotation: unknown) => unknown) | undefined;
}> = [];

const CapturingFileDiff: typeof FileDiff = (props) => {
  capturedFileDiffs.push({
    fileDiff: props.fileDiff,
    options: props.options as FileDiffOptions<unknown, undefined> | undefined,
    lineAnnotations: props.lineAnnotations,
    renderAnnotation: props.renderAnnotation as ((annotation: unknown) => unknown) | undefined,
  });
  return FileDiff(props);
};

const noop = () => {};

function partialFileDiff(name = "zcl_partial.abap"): FileDiffMetadata {
  const patch = [
    `diff --git a/${name} b/${name}`,
    `--- a/${name}`,
    `+++ b/${name}`,
    "@@ -10,2 +10,2 @@",
    "-  lv_old = 1.",
    "+  lv_new = 2.",
    "   RETURN.",
    "",
  ].join("\n");
  const fileDiff = parsePatchFiles(patch, { throwOnError: true })[0]?.files[0];
  if (!fileDiff) throw new Error("Expected parsed partial FileDiffMetadata");
  expect(fileDiff.isPartial).toBe(true);
  return fileDiff;
}

function fullFileDiff(name = "zcl_full.abap"): FileDiffMetadata {
  const fileDiff = parseDiffFromFile(
    { contents: "LINE 1\nLINE 2\nOLD\nLINE 4\n", name },
    { contents: "LINE 1\nLINE 2\nNEW\nLINE 4\n", name },
  );
  expect(fileDiff.isPartial).toBe(false);
  return fileDiff;
}

describe("diff render tracker", () => {
  it("requires every unique required path before reporting completion", () => {
    const tracker = createDiffRenderTracker(["a.abap", "b.abap"]);
    expect(tracker.complete).toBe(false);
    expect(tracker.add("a.abap")).toBe(false);
    expect(tracker.add("a.abap")).toBe(false);
    expect(tracker.renderedPaths.has("a.abap")).toBe(true);
    expect(tracker.complete).toBe(false);
    expect(tracker.add("b.abap")).toBe(true);
    expect(tracker.complete).toBe(true);
    expect(tracker.add("b.abap")).toBe(false);
  });

  it("treats a zero-file metadata snapshot as ready", () => {
    const tracker = createDiffRenderTracker([]);
    expect(tracker.complete).toBe(true);
    expect(tracker.add("a.abap")).toBe(false);
  });
});

describe("zero-file diff view", () => {
  it("renders review details and the read-only fallback without files", () => {
    const html = renderToStaticMarkup(
      <SapDiffCodeView
        expandContext={false}
        files={[]}
        hiddenPaths={new Set()}
        layout="unified"
        lineNumbers
        onRendered={noop}
        requiredPaths={[]}
        reviewDetails="Transport DEVK900001 создан"
        wrap={false}
      />,
    );
    expect(html).toContain("Transport DEVK900001 создан");
  });
});

describe("SapDiffApprovalBar stale vs error rendering", () => {
  const approval = {
    canApprove: true,
    environmentTone: "dev" as const,
    id: "plan-1",
    kind: "operation" as const,
    systemLabel: "ERP/100",
    transport: "RD0K9A4WZV",
  };

  it("keeps reject enabled and approve disabled for a stale or missing proposal", () => {
    const staleHtml = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        gate={{
          canApprove: false,
          canReject: true,
          reason: "Снимок сравнения устарел.",
        }}
        message="Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP."
        onApprove={noop}
        onRefresh={noop}
        onReject={noop}
        outcome={null}
        stale
        status="stale"
        uncertain={false}
      />,
    );
    expect(staleHtml).toContain("Обновить снимок");
    expect(staleHtml.match(/<button[^>]*>Отклонить<\/button>/u)?.[0]).not.toContain('disabled=""');
    expect(
      staleHtml.slice(
        staleHtml.lastIndexOf("<button", staleHtml.indexOf("Опубликовать в SAP")),
        staleHtml.indexOf("Опубликовать в SAP"),
      ),
    ).toContain('disabled=""');

    const missingHtml = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        gate={{ canApprove: true, canReject: true, reason: "Заявка больше не существует." }}
        message="Заявка на публикацию больше не существует на сервере. Карточка удалена."
        missing
        onApprove={noop}
        onRefresh={noop}
        onReject={noop}
        outcome={null}
        stale
        status="missing"
        uncertain={false}
      />,
    );
    expect(missingHtml).toContain("Нет на сервере");
    expect(missingHtml).not.toContain("Обновить снимок");
    expect(missingHtml).not.toContain("Устарело</span>");
    expect(missingHtml.match(/<button[^>]*>Отклонить<\/button>/u)?.[0]).not.toContain(
      'disabled=""',
    );
    expect(
      missingHtml.slice(
        missingHtml.lastIndexOf("<button", missingHtml.indexOf("Опубликовать в SAP")),
        missingHtml.indexOf("Опубликовать в SAP"),
      ),
    ).toContain('disabled=""');
  });

  it("renders stale state with warning badge and refresh action without red error bar", () => {
    const html = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        gate={{
          canApprove: false,
          canReject: false,
          reason: "Снимок сравнения устарел.",
        }}
        message="Снимок сравнения устарел. Откройте новый предпросмотр в Diff SAP."
        onApprove={noop}
        onRefresh={noop}
        onReject={noop}
        outcome={null}
        stale
        status="stale"
        uncertain={false}
      />,
    );
    expect(html).toContain("Устарело");
    expect(html).toContain("Обновить снимок");
    expect(html).not.toContain('data-progress-tone="danger"');
  });

  it("renders red danger bar for non-stale errors without stale badge or refresh button", () => {
    const html = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="Откройте нужное SAP-worktree и повторите действие."
        onApprove={noop}
        onRefresh={noop}
        onReject={noop}
        outcome={null}
        stale={false}
        status="error"
        uncertain={false}
      />,
    );
    expect(html).toContain('data-progress-tone="danger"');
    expect(html).not.toContain("Устарело");
    expect(html).not.toContain("Обновить снимок");
  });
});

describe("partial diff expansion protection", () => {
  beforeEach(() => {
    capturedFileDiffs.length = 0;
  });

  it.each(["split", "unified"] as const)(
    "disables expandUnchanged and interactive hunkSeparators for partial files in %s layout",
    (layout) => {
      const partial = partialFileDiff("zcl_partial.abap");

      expect(() =>
        renderToStaticMarkup(
          <SapDiffCodeView
            FileDiffComponent={CapturingFileDiff}
            expandContext
            files={[{ fileDiff: partial, path: "zcl_partial.abap" }]}
            hiddenPaths={new Set()}
            layout={layout}
            lineNumbers
            onRendered={noop}
            requiredPaths={["zcl_partial.abap"]}
            wrap={false}
          />,
        ),
      ).not.toThrow();

      expect(capturedFileDiffs).toHaveLength(1);
      const rendered = capturedFileDiffs[0]!;
      expect(rendered.options?.diffStyle).toBe(layout);
      expect(rendered.options?.expandUnchanged).toBe(false);
      expect(rendered.options?.hunkSeparators).toBe("simple");

      // Prove the options never trip @pierre/diffs's partial-diff loadDiffFiles guard.
      const instance = new CoreFileDiff(rendered.options);
      expect(() => {
        try {
          instance.render({ fileDiff: partial });
        } catch (error) {
          if (error instanceof Error && error.message.includes("loadDiffFiles")) {
            throw error;
          }
        }
      }).not.toThrow();
    },
  );

  it.each(["split", "unified"] as const)(
    "enables expandUnchanged only for hydrated files on mixed diffs in %s layout",
    (layout) => {
      const full = fullFileDiff("zcl_full.abap");
      const partial = partialFileDiff("zcl_partial.abap");

      renderToStaticMarkup(
        <SapDiffCodeView
          FileDiffComponent={CapturingFileDiff}
          expandContext
          files={[
            { fileDiff: full, path: "zcl_full.abap" },
            { fileDiff: partial, path: "zcl_partial.abap" },
          ]}
          hiddenPaths={new Set()}
          layout={layout}
          lineNumbers
          onRendered={noop}
          requiredPaths={["zcl_full.abap", "zcl_partial.abap"]}
          wrap={false}
        />,
      );

      expect(capturedFileDiffs).toHaveLength(2);
      const fullOptions = capturedFileDiffs[0]!.options;
      const partialOptions = capturedFileDiffs[1]!.options;

      expect(fullOptions?.diffStyle).toBe(layout);
      expect(fullOptions?.expandUnchanged).toBe(true);
      expect(fullOptions?.hunkSeparators).toBe("line-info-basic");

      expect(partialOptions?.diffStyle).toBe(layout);
      expect(partialOptions?.expandUnchanged).toBe(false);
      expect(partialOptions?.hunkSeparators).toBe("simple");
    },
  );
});

describe("SapDiffToolbar and SapDiffPane expand context UX", () => {
  const baseToolbarProps = {
    activeHunk: 0,
    busy: false,
    canOpenSource: false,
    canRefresh: false,
    canToggleSidebar: false,
    environmentTone: "dev" as const,
    fileCount: 1,
    findOpen: false,
    hunkCount: 1,
    layout: "split" as const,
    lineNumbers: true,
    matchCount: 0,
    onExpandContextChange: noop,
    onExportPatch: noop,
    onFindOpenChange: noop,
    onLayoutChange: noop,
    onLineNumbersChange: noop,
    onNextHunk: noop,
    onOpenSource: noop,
    onPreviousHunk: noop,
    onQueryChange: noop,
    onRefresh: noop,
    onSidebarOpenChange: noop,
    onWrapChange: noop,
    query: "",
    sidebarOpen: false,
    title: "ZCL_PARTIAL",
    totalAdded: 1,
    totalDeleted: 1,
    wrap: false,
  };

  it("exposes expand context disabled with explanation in overflow items when canExpandContext is false", () => {
    const html = renderToStaticMarkup(
      <SapDiffToolbar
        {...baseToolbarProps}
        canExpandContext={false}
        expandContext
        transport="E01K900142"
      />,
    );
    expect(html).toContain('data-slot="sap-diff-toolbar-overflow-trigger"');
    expect(html).toContain('data-slot="sap-diff-toolbar-transport"');
    expect(html).toContain("E01K900142");
    expect(html).toContain('aria-label="Строкой"');
    expect(html).toContain('aria-label="Сплит"');

    const items = buildDiffToolbarOverflowItems({
      busy: false,
      canExpandContext: false,
      canOpenSource: false,
      canRefresh: false,
      expandContext: true,
      lineNumbers: true,
      onExpandContextChange: noop,
      onExportPatch: noop,
      onLineNumbersChange: noop,
      onOpenSource: noop,
      onRefresh: noop,
      onToggleFind: noop,
      onWrapChange: noop,
      showFind: false,
      wrap: false,
    });
    const expandItem = items.find((item) => item.id === "expand-context");
    expect(expandItem).toMatchObject({
      checked: false,
      disabled: true,
      disabledReason: expandContextUnavailableMessage,
      label: "Раскрыть контекст",
    });
  });

  it("enables expand context overflow item when canExpandContext is true", () => {
    const collapsedItems = buildDiffToolbarOverflowItems({
      busy: false,
      canExpandContext: true,
      canOpenSource: true,
      canRefresh: true,
      expandContext: false,
      lineNumbers: true,
      onExpandContextChange: noop,
      onExportPatch: noop,
      onLineNumbersChange: noop,
      onOpenSource: noop,
      onRefresh: noop,
      onToggleFind: noop,
      onWrapChange: noop,
      showFind: false,
      wrap: false,
    });
    expect(collapsedItems.find((item) => item.id === "expand-context")).toMatchObject({
      checked: false,
      disabled: false,
      disabledReason: undefined,
      label: "Раскрыть контекст",
    });

    const expandedItems = buildDiffToolbarOverflowItems({
      busy: false,
      canExpandContext: true,
      canOpenSource: true,
      canRefresh: true,
      expandContext: true,
      lineNumbers: true,
      onExpandContextChange: noop,
      onExportPatch: noop,
      onLineNumbersChange: noop,
      onOpenSource: noop,
      onRefresh: noop,
      onToggleFind: noop,
      onWrapChange: noop,
      showFind: false,
      wrap: false,
    });
    expect(expandedItems.find((item) => item.id === "expand-context")).toMatchObject({
      checked: true,
      disabled: false,
      label: "Свернуть контекст",
    });
  });

  it("renders clean SapDiffPane toolbar with overflow menu and simple/line-info-basic separators", () => {
    const patch = [
      "diff --git a/zcl_one.abap b/zcl_one.abap",
      "--- a/zcl_one.abap",
      "+++ b/zcl_one.abap",
      "@@ -1,1 +1,1 @@",
      "-old one",
      "+new one",
      "diff --git a/zcl_two.abap b/zcl_two.abap",
      "--- a/zcl_two.abap",
      "+++ b/zcl_two.abap",
      "@@ -1,1 +1,1 @@",
      "-old two",
      "+new two",
      "",
    ].join("\n");
    const docMeta: DiffDocumentMetadata = {
      files: [
        { added: 1, deleted: 1, path: "zcl_one.abap", status: "modified" },
        { added: 1, deleted: 1, path: "zcl_two.abap", status: "modified" },
      ],
      title: "ZCL_MIXED",
      version: 1,
      warnings: [],
    };
    const client = {
      request: async () => ({ state: "confirmed" }),
      subscribeEvents: () => noop,
    } as unknown as SapApiClient;
    const nav = { openLocalFile: noop } as unknown as Parameters<typeof SapDiffPane>[0]["nav"];

    const partialHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...docMeta, rawText: writeDiffDocument(docMeta, patch) }}
        visible
        workspaceId="ws-1"
      />,
    );
    expect(partialHtml).toContain('data-slot="sap-diff-toolbar-overflow-trigger"');
    expect(partialHtml).not.toContain("@@ -1,1 +1,1 @@");

    const mixedHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{
          ...docMeta,
          rawText: writeDiffDocument(docMeta, patch, [["zcl_one.abap", "old one\n", "new one\n"]]),
        }}
        visible
        workspaceId="ws-1"
      />,
    );
    expect(mixedHtml).toContain('data-slot="sap-diff-toolbar-overflow-trigger"');
    expect(mixedHtml).not.toContain("@@ -1,1 +1,1 @@");
  });
});

describe("SapDiffApprovalBar error code, in-diff reconciliation, and post-deploy loop", () => {
  const approval = {
    canApprove: true,
    environmentTone: "dev" as const,
    id: "plan-99",
    kind: "operation" as const,
    systemLabel: "ERP/100",
    transport: "RD0K900123",
  };

  it("shows real SAP error code badge and direct reconcile button when uncertain", () => {
    const html = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        errorCode="READBACK_MISMATCH"
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="SAP сохранил исходник, но обратное чтение отличается."
        onApprove={noop}
        onReconcile={noop}
        onReject={noop}
        outcome={null}
        stale={false}
        status="uncertain"
        uncertain
      />,
    );
    expect(html).toContain("Требуется сверка");
    expect(html).toContain("READBACK_MISMATCH");
    expect(html).toContain("SAP сохранил исходник, но обратное чтение отличается.");
    expect(html).toContain("Сверить с SAP и CTS");
    expect(html).not.toContain("Опубликовать в SAP");
  });

  it("renders post-deploy action strip after successful approval and hides deploy actions after reject", () => {
    const approvedHtml = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        decisionAction="approve"
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="Подтверждено в SAP."
        nextApprovalCount={2}
        onApprove={noop}
        onNextApproval={noop}
        onNotifyAgent={noop}
        onOpenPostDeploySource={noop}
        onReject={noop}
        onRunUnit={noop}
        outcome={{ message: "Подтверждено в SAP.", tone: "success" }}
        stale={false}
        status="decided"
        uncertain={false}
      />,
    );
    expect(approvedHtml).toContain("Запустить ABAP Unit");
    expect(approvedHtml).toContain("Открыть исходник");
    expect(approvedHtml).toContain("Следующая публикация (2) →");
    expect(approvedHtml).toContain("Сообщить агенту →");
    expect(approvedHtml).not.toContain("Авто-сообщать в чат");

    const rejectedHtml = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={approval}
        busy={false}
        decisionAction="reject"
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="План отклонён."
        nextApprovalCount={2}
        onApprove={noop}
        onNextApproval={noop}
        onNotifyAgent={noop}
        onOpenPostDeploySource={noop}
        onReject={noop}
        onRunUnit={noop}
        outcome={{ message: "План отклонён.", tone: "success" }}
        stale={false}
        status="decided"
        uncertain={false}
      />,
    );
    expect(rejectedHtml).toContain("Сообщить агенту →");
    expect(rejectedHtml).not.toContain("Запустить ABAP Unit");
    expect(rejectedHtml).not.toContain("Следующая публикация");
  });

  it("shows notified indicator in approval bar once agent has been notified via Zero Human Proxying", () => {
    const html = renderToStaticMarkup(
      <SapDiffApprovalBar
        agentNotified
        approval={approval}
        busy={false}
        decisionAction="approve"
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="Подтверждено в SAP."
        onApprove={noop}
        onNotifyAgent={noop}
        onReject={noop}
        outcome={{ message: "Подтверждено в SAP.", tone: "success" }}
        stale={false}
        status="decided"
        uncertain={false}
      />,
    );
    expect(html).toContain("В чате");
    expect(html).not.toContain("Авто-сообщать в чат");
  });

  it("renders deferred-upstream syntax badge and dependencies in SapDiffFileSidebar", () => {
    const html = renderToStaticMarkup(
      <SapDiffFileSidebar
        collapsedPaths={new Set()}
        files={[
          {
            added: 12,
            deleted: 0,
            object: { name: "ZTASK_DOCUMENT_ITEM_S", type: "STRUCTURE" },
            path: "src/ztask_document_item_s.tabl.xml",
            status: "added",
            stepIndex: 1,
            syntaxMode: "backend_post_write",
          },
          {
            added: 20,
            deleted: 2,
            after: "После #1",
            dependsOn: ["STRUCTURE:ZTASK_DOCUMENT_ITEM_S"],
            object: { name: "ZIF_TASK_DOCUMENT", type: "INTF" },
            path: "src/zif_task_document.intf.abap",
            status: "modified",
            stepIndex: 2,
            syntaxMode: "deferred_upstream",
          },
        ]}
        filter=""
        onCollapseAll={noop}
        onFilterChange={noop}
        onSelect={noop}
        onToggleCollapse={noop}
        selectedPath="src/zif_task_document.intf.abap"
        total={2}
      />,
    );
    expect(html).toContain('data-slot="sap-deferred-syntax-badge"');
    expect(html).toContain("Отложенная проверка");
    expect(html).toContain("STRUCTURE:ZTASK_DOCUMENT_ITEM_S");
  });
});

describe("Diff Ctrl+F search, highlight, and j/k hunk navigation", () => {
  const multiHunkPatch = [
    "diff --git a/zcl_order.clas.abap b/zcl_order.clas.abap",
    "--- a/zcl_order.clas.abap",
    "+++ b/zcl_order.clas.abap",
    "@@ -2,3 +2,3 @@",
    " DATA lv_a TYPE i.",
    "-lv_total = 1.",
    "+lv_total = 2.",
    " RETURN.",
    "@@ -40,3 +40,3 @@",
    " DATA lv_b TYPE i.",
    "-lv_total = 10.",
    "+lv_total = 20.",
    " ENDMETHOD.",
    "",
  ].join("\n");

  function createFakeNode(attrs: Record<string, string>) {
    const map = new Map(Object.entries(attrs));
    const scrolled: Array<unknown> = [];
    return {
      attrs: map,
      scrolled,
      getAttribute: (key: string) => map.get(key) ?? null,
      setAttribute: (key: string, value: string) => {
        map.set(key, value);
      },
      removeAttribute: (key: string) => {
        map.delete(key);
      },
      closest: () => null,
      scrollIntoView: (opts?: unknown) => {
        scrolled.push(opts);
      },
    };
  }

  it("collects matches only from visible diff hunks and renders Prev/Next controls in toolbar", () => {
    const fileDiff = parsePatchFiles(multiHunkPatch, { throwOnError: true })[0]!.files[0]!;
    const matches = collectDiffSearchMatches(
      [{ fileDiff, path: "zcl_order.clas.abap" }],
      new Set(),
      "lv_total",
    );
    expect(matches).toHaveLength(4);
    expect(matches.map((m) => [m.side, m.lineNumber])).toEqual([
      ["deletions", 3],
      ["additions", 3],
      ["deletions", 41],
      ["additions", 41],
    ]);

    const hiddenMatches = collectDiffSearchMatches(
      [{ fileDiff, path: "zcl_order.clas.abap" }],
      new Set(["zcl_order.clas.abap"]),
      "lv_total",
    );
    expect(hiddenMatches).toHaveLength(0);

    const toolbarHtml = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        activeMatch={1}
        busy={false}
        canExpandContext={false}
        canOpenSource={false}
        canRefresh={false}
        canToggleSidebar={false}
        environmentTone="dev"
        expandContext={false}
        fileCount={1}
        findOpen
        hunkCount={2}
        layout="split"
        lineNumbers
        matchCount={4}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onNextMatch={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onPreviousMatch={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query="lv_total"
        sidebarOpen={false}
        title="ZCL_ORDER"
        totalAdded={2}
        totalDeleted={2}
        wrap={false}
      />,
    );
    expect(toolbarHtml).toContain("2/4");
    expect(toolbarHtml).toContain('aria-label="Предыдущее совпадение"');
    expect(toolbarHtml).toContain('aria-label="Следующее совпадение"');

    const detailsHtml = renderToStaticMarkup(
      <SapDiffCodeView
        expandContext={false}
        files={[]}
        hiddenPaths={new Set()}
        layout="unified"
        lineNumbers
        onRendered={noop}
        query="DEVK900001"
        requiredPaths={[]}
        reviewDetails="Transport DEVK900001 создан"
        wrap={false}
      />,
    );
    expect(detailsHtml).toContain("<mark");
    expect(detailsHtml).toContain("DEVK900001");
  });

  it("scrolls j/k to distinct hunk DOM nodes inside shadowRoot instead of file top and highlights active match", () => {
    const fileDiff = parsePatchFiles(multiHunkPatch, { throwOnError: true })[0]!.files[0]!;
    const targets = buildDiffHunkTargets([{ fileDiff, path: "zcl_order.clas.abap" }], new Set());
    expect(targets).toHaveLength(2);
    expect(targets[0]).toMatchObject({
      additionLine: 3,
      deletionLine: 3,
      fileIndex: 0,
      hunkIndex: 0,
    });
    expect(targets[1]).toMatchObject({
      additionLine: 41,
      deletionLine: 41,
      fileIndex: 0,
      hunkIndex: 1,
    });

    const row3Add = createFakeNode({ "data-line": "3", "data-line-type": "change-addition" });
    const row41Del = createFakeNode({ "data-line": "41", "data-line-type": "change-deletion" });
    const row41Add = createFakeNode({ "data-line": "41", "data-line-type": "change-addition" });
    const rows = [row3Add, row41Del, row41Add];

    const shadowRoot = {
      querySelector: (selector: string) =>
        rows.find((row) => {
          const lineMatch = /\[data-line="(\d+)"\]/.exec(selector);
          const typeMatch = /\[data-line-type="([^"]+)"\]/.exec(selector);
          if (lineMatch && row.getAttribute("data-line") !== lineMatch[1]) return false;
          if (typeMatch && row.getAttribute("data-line-type") !== typeMatch[1]) return false;
          return true;
        }) ?? null,
      querySelectorAll: (selector: string) => {
        if (selector === "[data-line][data-line-type]") return rows;
        if (selector.includes("data-sap-find")) {
          return rows.filter(
            (row) =>
              row.getAttribute("data-sap-find-match") || row.getAttribute("data-sap-find-current"),
          );
        }
        if (selector.includes("data-sap-active-hunk")) {
          return rows.filter((row) => row.getAttribute("data-sap-active-hunk"));
        }
        return [];
      },
    };
    const section = {
      scrolled: [] as unknown[],
      querySelector: (selector: string) => (selector === "diffs-container" ? { shadowRoot } : null),
      setAttribute: noop,
      scrollIntoView: (opts?: unknown) => {
        section.scrolled.push(opts);
      },
    };
    const container = {
      querySelector: (selector: string) => (selector === "#sap-diff-file-0" ? section : null),
      querySelectorAll: (selector: string) =>
        selector === "section[id^='sap-diff-file-']" ? [section] : [],
    } as unknown as ParentNode;

    const firstTarget = scrollToDiffHunk(container, targets[0]!);
    expect(firstTarget).toBe(row3Add);
    expect(row3Add.getAttribute("data-sap-active-hunk")).toBe("true");
    expect(row3Add.scrolled).toEqual([{ block: "center" }]);
    expect(section.scrolled).toHaveLength(0);

    const secondTarget = scrollToDiffHunk(container, targets[1]!);
    expect(secondTarget).toBe(row41Add);
    expect(row3Add.getAttribute("data-sap-active-hunk")).toBeNull();
    expect(row41Add.getAttribute("data-sap-active-hunk")).toBe("true");
    expect(row41Add.scrolled).toEqual([{ block: "center" }]);

    const matches = collectDiffSearchMatches(
      [{ fileDiff, path: "zcl_order.clas.abap" }],
      new Set(),
      "lv_total",
    );
    const activeMatchNode = applyDiffSearchHighlights(container, matches, 3);
    expect(activeMatchNode).toBe(row41Add);
    expect(row3Add.getAttribute("data-sap-find-match")).toBe("true");
    expect(row41Add.getAttribute("data-sap-find-current")).toBe("true");

    clearDiffSearchHighlights(container);
    expect(row41Add.getAttribute("data-sap-find-current")).toBeNull();
    expect(row3Add.getAttribute("data-sap-find-match")).toBeNull();
  });

  it("renders stale/unavailable diff fallback with 'Открыть исходник' and 'История версий' actions", () => {
    const stubClient = {
      environmentId: "test",
      getHealth: () => Promise.reject(new Error("unused")),
      request: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
    } as never;
    const stubNav = {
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
    };
    const html = renderToStaticMarkup(
      <SapDiffPane
        client={stubClient}
        fallback={{
          id: "expired-diff-1",
          message: "Снимок сравнения устарел.",
          target: { type: "CLAS", name: "ZCL_ORDER" },
        }}
        nav={stubNav}
        payload={null}
        visible
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain("Снимок сравнения устарел или недоступен");
    expect(html).toContain("Открыть исходник");
    expect(html).toContain("История версий");
    expect(html).toContain("Публикация");
  });

  it("Issue #31: builds inline diff comment anchors, formats multi-file Markdown, wires @pierre/diffs annotations, and renders toolbar actions", () => {
    capturedFileDiffs.length = 0;
    const fileDiff = parsePatchFiles(multiHunkPatch, { throwOnError: true })[0]!.files[0]!;

    expect(extractDiffLineQuote(fileDiff, "new", 3)).toBe("lv_total = 2.");
    expect(extractDiffLineQuote(fileDiff, "old", 41)).toBe("lv_total = 10.");

    const anchorNew = buildDiffCommentAnchor({
      path: "zcl_order.clas.abap",
      fileDiff,
      range: { start: 3, end: 3, side: "additions", endSide: "additions" },
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      methodOrPart: "CALC_TOTAL",
    });
    expect(anchorNew).toMatchObject({
      path: "zcl_order.clas.abap",
      lineNumber: 3,
      side: "new",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      methodOrPart: "CALC_TOTAL",
      codeQuote: "lv_total = 2.",
    });

    const anchorOld = buildDiffCommentAnchor({
      path: "zcl_helper.clas.abap",
      fileDiff,
      range: { start: 41, end: 41, side: "deletions", endSide: "deletions" },
      objectType: "CLAS",
      objectName: "ZCL_HELPER",
    });
    expect(anchorOld).toMatchObject({
      path: "zcl_helper.clas.abap",
      lineNumber: 41,
      side: "old",
      codeQuote: "lv_total = 10.",
    });

    const markdown = formatSapDiffCommentsMarkdown({
      title: "CLAS ZCL_ORDER",
      target: { type: "CLAS", name: "ZCL_ORDER" },
      transport: "RD0K900123",
      comments: [
        { ...anchorNew, id: "c1", text: "Проверь переполнение суммы." },
        { ...anchorOld, id: "c2", text: "Верни старую проверку авторизации." },
      ],
    });
    expect(markdown).toContain("## Замечания по Diff SAP (CLAS ZCL_ORDER · запрос RD0K900123)");
    expect(markdown).toContain("1. **CLAS ZCL_ORDER** (CALC_TOTAL): `zcl_order.clas.abap:3` (new)");
    expect(markdown).toContain("> `lv_total = 2.`");
    expect(markdown).toContain("Проверь переполнение суммы.");
    expect(markdown).toContain("2. **CLAS ZCL_HELPER**: `zcl_helper.clas.abap:41` (old)");
    expect(markdown).toContain("> `lv_total = 10.`");
    expect(markdown).toContain("Верни старую проверку авторизации.");

    renderToStaticMarkup(
      <SapDiffCodeView
        FileDiffComponent={CapturingFileDiff}
        activeDraftAnchor={anchorNew}
        comments={[{ ...anchorNew, id: "c1", text: "Уточни условие" }]}
        enableComments
        expandContext={false}
        files={[
          {
            fileDiff,
            path: "zcl_order.clas.abap",
            object: { type: "CLAS", name: "ZCL_ORDER" },
            block: "CALC_TOTAL",
          },
        ]}
        hiddenPaths={new Set()}
        layout="unified"
        lineNumbers
        onCancelDraft={noop}
        onDeleteComment={noop}
        onRendered={noop}
        onSaveComment={noop}
        onStartComment={noop}
        onUpdateComment={noop}
        requiredPaths={["zcl_order.clas.abap"]}
        wrap={false}
      />,
    );

    expect(capturedFileDiffs).toHaveLength(1);
    const captured = capturedFileDiffs[0]!;
    expect(captured.options?.enableLineSelection).toBe(true);
    expect(captured.options?.enableGutterUtility).toBe(true);
    expect(typeof captured.options?.onGutterUtilityClick).toBe("function");
    expect(Array.isArray(captured.lineAnnotations)).toBe(true);
    expect((captured.lineAnnotations as unknown[]).length).toBe(1);
    const annotationHtml = renderToStaticMarkup(
      captured.renderAnnotation?.((captured.lineAnnotations as unknown[])[0]) as never,
    );
    expect(annotationHtml).toContain('data-slot="sap-diff-comment-card"');
    expect(annotationHtml).toContain("Уточни условие");
    expect(annotationHtml).toContain('data-slot="sap-diff-comment-form"');
    expect(annotationHtml).toContain("zcl_order.clas.abap:3 (new)");
    expect(annotationHtml).toContain('placeholder="Комментарий к строке 3…"');
    expect(annotationHtml).not.toContain("Замечание к zcl_order.clas.abap:3");
    expect(annotationHtml).not.toContain("lv_total = 2.");

    const toolbarHtml = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        busy={false}
        canExpandContext={false}
        canOpenSource={false}
        canRefresh={false}
        canToggleSidebar={false}
        commentCount={2}
        environmentTone="dev"
        expandContext={false}
        fileCount={2}
        findOpen={false}
        hunkCount={2}
        layout="split"
        lineNumbers
        matchCount={0}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onInsertCommentsToComposer={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSendCommentsToAgent={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen={false}
        title="ZCL_ORDER"
        totalAdded={2}
        totalDeleted={2}
        wrap={false}
      />,
    );
    expect(toolbarHtml).toContain("Комментариев: 2");
    expect(toolbarHtml).toContain("На доработку агенту");
    expect(toolbarHtml).toContain("Вставить в поле ввода");
  });

  it("Issue #41/#45: defaults SapDiffPane to unified icon toggle + collapsed sidebar, moves CTS pill to toolbar, omits deferred banner and duplicate env row from approval footer", () => {
    const patch = [
      "diff --git a/zcl_one.abap b/zcl_one.abap",
      "--- a/zcl_one.abap",
      "+++ b/zcl_one.abap",
      "@@ -1,1 +1,1 @@",
      "-old one",
      "+new one",
      "diff --git a/zcl_two.abap b/zcl_two.abap",
      "--- a/zcl_two.abap",
      "+++ b/zcl_two.abap",
      "@@ -1,1 +1,1 @@",
      "-old two",
      "+new two",
      "",
    ].join("\n");
    const docMeta: DiffDocumentMetadata = {
      approval: {
        canApprove: true,
        environmentTone: "dev",
        id: "plan-41",
        kind: "operation",
        systemLabel: "DEV/100",
        transport: "E01K900141",
      },
      files: [
        { added: 1, deleted: 1, path: "zcl_one.abap", status: "modified" },
        {
          added: 1,
          deleted: 1,
          dependsOn: ["STRUCTURE:ZSTR_ITEM"],
          path: "zcl_two.abap",
          status: "modified",
          syntaxMode: "deferred_upstream",
        },
      ],
      title: "ZCL_DEFERRED_41",
      reviewDigest: "a".repeat(64),
      target: { type: "CLAS", name: "ZCL_DEFERRED_41" },
      token: "tok-plan-41",
      version: 1,
      warnings: [],
      workspaceId: "ws-41",
    };
    const client = {
      request: async () => ({ state: "pending" }),
      subscribeEvents: () => noop,
    } as unknown as SapApiClient;
    const nav = { openLocalFile: noop } as unknown as Parameters<typeof SapDiffPane>[0]["nav"];

    const html = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...docMeta, rawText: writeDiffDocument(docMeta, patch) }}
        visible
        workspaceId="ws-41"
      />,
    );

    // Defaults: unified layout icon toggle pressed and collapsed file sidebar.
    expect(html).toMatch(/aria-label="Строкой"[^>]*aria-pressed="true"/u);
    expect(html).toMatch(/aria-label="Сплит"[^>]*aria-pressed="false"/u);
    expect(html).toContain('aria-label="Показать дерево файлов"');
    expect(html).not.toContain('data-slot="sap-diff-file-sidebar"');

    // CTS transport pill is shown in toolbar, not duplicated in approval footer, and deferred banner is removed.
    const approvalIdx = html.indexOf('data-slot="sap-diff-approval-bar"');
    const transportIdx = html.indexOf('data-slot="sap-diff-toolbar-transport"');
    expect(approvalIdx).toBeGreaterThan(0);
    expect(transportIdx).toBeGreaterThan(0);
    expect(transportIdx).toBeLessThan(approvalIdx);
    expect(html).toContain("E01K900141");
    expect(html).not.toContain('data-slot="sap-diff-deferred-banner"');
    const approvalSection = html.slice(approvalIdx);
    expect(approvalSection).not.toContain("DEV/100");
    expect(approvalSection).not.toContain("E01K900141");

    // Read-only diff without approval also omits the deferred banner.
    const readOnlyMeta: DiffDocumentMetadata = {
      ...docMeta,
      approval: undefined,
    };
    const readOnlyHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...readOnlyMeta, rawText: writeDiffDocument(readOnlyMeta, patch) }}
        visible
        workspaceId="ws-41"
      />,
    );
    expect(readOnlyHtml).not.toContain('data-slot="sap-diff-deferred-banner"');

    // SapDiffToolbar keeps data-surface-subheader on the single top header row, outside comments/find rows.
    const toolbarHtml = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        busy={false}
        canExpandContext={false}
        canOpenSource={false}
        canRefresh={false}
        canToggleSidebar
        commentCount={1}
        environmentTone="dev"
        expandContext={false}
        fileCount={2}
        findOpen
        hunkCount={2}
        layout="unified"
        lineNumbers
        matchCount={0}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onInsertCommentsToComposer={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSendCommentsToAgent={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen={false}
        title="ZCL_DEFERRED_41"
        totalAdded={2}
        totalDeleted={2}
        wrap={false}
      />,
    );
    const subheaderIdx = toolbarHtml.indexOf("data-surface-subheader");
    const commentsIdx = toolbarHtml.indexOf('data-slot="sap-diff-comments-bar"');
    const findIdx = toolbarHtml.indexOf('id="sap-diff-find"');
    expect(subheaderIdx).toBeGreaterThan(0);
    expect(commentsIdx).toBeGreaterThan(subheaderIdx);
    expect(findIdx).toBeGreaterThan(commentsIdx);
    // Ensure the outer wrapper itself does not carry data-surface-subheader.
    expect(toolbarHtml.startsWith("<div class=")).toBe(true);
    expect(toolbarHtml.slice(0, toolbarHtml.indexOf(">"))).not.toContain("data-surface-subheader");
  });

  it("Issue #41 Item 5: parseDiffPayload hydrates modified/added/deleted/renamed files with sources (including a/b prefix & case normalization) and reconstructs single-hunk new/deleted files without sources", () => {
    const modOld =
      Array.from({ length: 20 }, (_, i) =>
        i === 11 ? "  lv_old = 1." : `  lv_line_${i + 1} = ${i + 1}.`,
      ).join("\n") + "\n";
    const modNew =
      Array.from({ length: 20 }, (_, i) =>
        i === 11 ? "  lv_new = 2." : `  lv_line_${i + 1} = ${i + 1}.`,
      ).join("\n") + "\n";

    const multiStatusPatch = [
      "diff --git a/src/zcl_mod.clas.abap b/src/zcl_mod.clas.abap",
      "--- a/src/zcl_mod.clas.abap",
      "+++ b/src/zcl_mod.clas.abap",
      "@@ -11,3 +11,3 @@",
      "   lv_line_11 = 11.",
      "-  lv_old = 1.",
      "+  lv_new = 2.",
      "   lv_line_13 = 13.",
      "diff --git a/src/zcl_added.clas.abap b/src/zcl_added.clas.abap",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/zcl_added.clas.abap",
      "@@ -0,0 +1,2 @@",
      "+CLASS zcl_added DEFINITION PUBLIC.",
      "+ENDCLASS.",
      "diff --git a/src/zcl_deleted.clas.abap b/src/zcl_deleted.clas.abap",
      "deleted file mode 100644",
      "--- a/src/zcl_deleted.clas.abap",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-CLASS zcl_deleted DEFINITION PUBLIC.",
      "-ENDCLASS.",
      "diff --git a/src/zcl_old_name.clas.abap b/src/zcl_new_name.clas.abap",
      "similarity index 100%",
      "rename from src/zcl_old_name.clas.abap",
      "rename to src/zcl_new_name.clas.abap",
      "",
    ].join("\n");

    const docMeta: DiffDocumentMetadata = {
      files: [
        { added: 1, deleted: 1, path: "a/src\\zcl_mod.clas.abap", status: "modified" },
        { added: 2, deleted: 0, path: "b/src/zcl_added.clas.abap", status: "added" },
        { added: 0, deleted: 2, path: "./src/zcl_deleted.clas.abap", status: "deleted" },
        { added: 0, deleted: 0, path: "src/zcl_new_name.clas.abap", status: "renamed" },
      ],
      version: 1,
      warnings: [],
    };

    const hydrated = parseDiffPayload({
      ...docMeta,
      rawText: writeDiffDocument(docMeta, multiStatusPatch, [
        ["b/SRC\\ZCL_MOD.CLAS.ABAP", modOld, modNew],
        ["a/src/zcl_added.clas.abap", "", "CLASS zcl_added DEFINITION PUBLIC.\nENDCLASS.\n"],
        ["./src/zcl_deleted.clas.abap", "CLASS zcl_deleted DEFINITION PUBLIC.\nENDCLASS.\n", ""],
        ["a/src/zcl_old_name.clas.abap", "SAME\n", "SAME\n"],
      ]),
    });

    expect(hydrated.files).toHaveLength(4);
    expect(hydrated.files.every((file) => file.metadata.isPartial === false)).toBe(true);
    expect(hydrated.files[0]?.metadata.additionLines).toHaveLength(20);
    expect(hydrated.files[0]?.metadata.deletionLines).toHaveLength(20);

    // Belt-and-suspenders fallback: single-hunk new & deleted files without sources still become isPartial: false.
    const noSourcesNewDelPatch = [
      "diff --git a/src/zcl_brand_new.clas.abap b/src/zcl_brand_new.clas.abap",
      "new file mode 100644",
      "--- /dev/null",
      "+++ b/src/zcl_brand_new.clas.abap",
      "@@ -0,0 +1,3 @@",
      "+CLASS zcl_brand_new DEFINITION PUBLIC.",
      "+  PUBLIC SECTION.",
      "+ENDCLASS.",
      "diff --git a/src/zcl_removed.clas.abap b/src/zcl_removed.clas.abap",
      "deleted file mode 100644",
      "--- a/src/zcl_removed.clas.abap",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-REPORT zcl_removed.",
      "-WRITE / 'BYE'.",
      "diff --git a/src/zcl_partial_mod.clas.abap b/src/zcl_partial_mod.clas.abap",
      "--- a/src/zcl_partial_mod.clas.abap",
      "+++ b/src/zcl_partial_mod.clas.abap",
      "@@ -10,2 +10,2 @@",
      "-  lv_old = 1.",
      "+  lv_new = 2.",
      "   RETURN.",
      "",
    ].join("\n");

    const noSourcesMeta: DiffDocumentMetadata = {
      files: [
        { added: 3, deleted: 0, path: "src/zcl_brand_new.clas.abap", status: "added" },
        { added: 0, deleted: 2, path: "src/zcl_removed.clas.abap", status: "deleted" },
        { added: 1, deleted: 1, path: "src/zcl_partial_mod.clas.abap", status: "modified" },
      ],
      version: 1,
      warnings: [],
    };

    const reconstructed = parseDiffPayload({
      ...noSourcesMeta,
      rawText: writeDiffDocument(noSourcesMeta, noSourcesNewDelPatch),
    });

    expect(reconstructed.files).toHaveLength(3);
    expect(reconstructed.files[0]?.metadata.isPartial).toBe(false);
    expect(reconstructed.files[0]?.metadata.type).toBe("new");
    expect(reconstructed.files[1]?.metadata.isPartial).toBe(false);
    expect(reconstructed.files[1]?.metadata.type).toBe("deleted");
    // Partial modified file without sources stays partial to avoid falsely claiming full context.
    expect(reconstructed.files[2]?.metadata.isPartial).toBe(true);

    // Also handles a plain unified new-file patch without `diff --git` or `new file mode`.
    const plainNewPatch = [
      "--- /dev/null",
      "+++ b/src/zcl_new_nomode.clas.abap",
      "@@ -0,0 +1,2 @@",
      "+REPORT zcl_new_nomode.",
      "+WRITE / 'OK'.",
      "",
    ].join("\n");
    const plainNewMeta: DiffDocumentMetadata = {
      files: [{ added: 2, deleted: 0, path: "src/zcl_new_nomode.clas.abap", status: "added" }],
      version: 1,
      warnings: [],
    };
    const plainNewParsed = parseDiffPayload({
      ...plainNewMeta,
      rawText: writeDiffDocument(plainNewMeta, plainNewPatch),
    });
    expect(plainNewParsed.files).toHaveLength(1);
    expect(plainNewParsed.files[0]?.metadata.isPartial).toBe(false);
    expect(plainNewParsed.files[0]?.metadata.type).toBe("new");
  });

  it("forwards custom syntax themes from SapCodeThemeProvider to FileDiff", () => {
    const fileDiff = partialFileDiff("zcl_takt.clas.abap");
    const observedThemes: Array<unknown> = [];
    const SpyFileDiff = ((props: { options?: { theme?: unknown } }) => {
      observedThemes.push(props.options?.theme);
      return <div data-testid="spy-diff" />;
    }) as unknown as typeof FileDiff;

    renderToStaticMarkup(
      <SapCodeThemeProvider value={{ light: "t3-syntax-light-takt", dark: "t3-syntax-dark-takt" }}>
        <SapDiffCodeView
          FileDiffComponent={SpyFileDiff}
          expandContext={false}
          files={[{ fileDiff, path: "zcl_takt.clas.abap" }]}
          hiddenPaths={new Set()}
          layout="unified"
          lineNumbers
          onRendered={() => {}}
          requiredPaths={["zcl_takt.clas.abap"]}
          wrap={false}
        />
      </SapCodeThemeProvider>,
    );

    expect(observedThemes).toEqual([
      { light: "t3-syntax-light-takt", dark: "t3-syntax-dark-takt" },
    ]);
  });

  it("Issue #44: isolates hunk stepper (1/9) and diff stats (+30 -22) into separate responsive toolbar slots", () => {
    const toolbarHtml = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        activeMatch={0}
        busy={false}
        canExpandContext
        canOpenSource
        canRefresh
        canToggleSidebar
        environmentTone="dev"
        expandContext={false}
        fileCount={3}
        findOpen={false}
        hunkCount={9}
        layout="split"
        lineNumbers
        matchCount={0}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onNextMatch={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onPreviousMatch={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen
        title="CLAS ZCL_ORDER_PRICING"
        totalAdded={30}
        totalDeleted={22}
        wrap={false}
      />,
    );

    expect(toolbarHtml).toContain("@container/diff-toolbar");
    expect(toolbarHtml).toContain('data-slot="sap-diff-toolbar-identity"');
    expect(toolbarHtml).toContain('data-slot="sap-diff-hunk-stepper"');
    expect(toolbarHtml).toContain('data-slot="sap-diff-toolbar-secondary"');
    expect(toolbarHtml).toContain('data-slot="sap-diff-toolbar-stats"');
    expect(toolbarHtml).toContain('data-slot="sap-diff-toolbar-tools"');
    expect(toolbarHtml).toContain("1/9");
    expect(toolbarHtml).toContain("+30");
    expect(toolbarHtml).toContain("-22");
    expect(toolbarHtml).toContain("Файлы (3)");
    expect(toolbarHtml).toContain('data-slot="sap-diff-toolbar-overflow-trigger"');
    expect(toolbarHtml.indexOf('data-slot="sap-diff-toolbar-stats"')).toBeLessThan(
      toolbarHtml.indexOf('data-slot="sap-diff-hunk-stepper"'),
    );
  });

  it("takt #47: renders comparison base switcher (база: Git | TEST | PROD) in SapDiffToolbar and formats landscape errors in Russian", () => {
    const html = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        activeMatch={0}
        busy={false}
        canExpandContext={false}
        canOpenSource
        canRefresh
        canToggleSidebar={false}
        compareBase="TEST"
        compareEnvironments={{
          DEV: {
            env: "DEV",
            system: "DEV",
            client: "110",
            baseUrl: "https://sap-dev.local",
            enabled: true,
            accessMode: "read-write",
            writable: true,
            credentialMode: "stored",
            capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
          },
          TEST: {
            env: "TEST",
            system: "TEST",
            client: "220",
            baseUrl: "https://sap-test.local",
            enabled: true,
            accessMode: "read-only",
            writable: false,
            credentialMode: "stored",
            capabilities: { st22Dumps: true, stmsStatus: true, se16Read: true, readSource: true },
          },
          PRD: {
            env: "PRD",
            system: "PRD",
            client: "330",
            baseUrl: "https://sap-prd.local",
            enabled: true,
            accessMode: "restricted",
            writable: false,
            credentialMode: "stored",
            capabilities: {
              st22Dumps: true,
              stmsStatus: true,
              se16Read: false,
              readSource: false,
            },
          },
        }}
        environmentTone="dev"
        expandContext={false}
        fileCount={1}
        findOpen={false}
        hunkCount={2}
        layout="unified"
        lineNumbers
        matchCount={0}
        onCompareBaseChange={noop}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onNextMatch={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onPreviousMatch={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen={false}
        title="CLAS ZCL_ORDER_SERVICE"
        totalAdded={12}
        totalDeleted={3}
        wrap={false}
      />,
    );
    const visibleText = html.replace(/<[^>]+>/g, " ");
    expect(html).toContain('data-slot="sap-env-switcher"');
    expect(visibleText).toContain("база:");
    expect(visibleText).toContain("Git");
    expect(visibleText).toContain("TEST");
    expect(visibleText).toContain("PRD");
    expect(html).toContain('data-env-option="PRD" data-locked="true" disabled=""');
    expect(visibleText).not.toContain("110");
    expect(visibleText).not.toContain("220");
    expect(visibleText).not.toContain("330");
    expect(html).not.toContain("QAS");

    expect(formatSapLandscapeError({ code: "LANDSCAPE_CAPABILITY_DENIED" }, "PRD")).toContain(
      "Операция в контуре PRD отключена",
    );
    expect(formatSapLandscapeError({ code: "LANDSCAPE_ENV_NOT_CONFIGURED" }, "TEST")).toContain(
      "Контур TEST не настроен",
    );
  });

  it("takt #70: switches SapDiffCodeView and SapDiffToolbar into read-only mode when readOnly is true", () => {
    capturedFileDiffs.length = 0;
    const fileDiff = parsePatchFiles(multiHunkPatch, { throwOnError: true })[0]!.files[0]!;
    const anchor = buildDiffCommentAnchor({
      path: "zcl_order.clas.abap",
      fileDiff,
      range: { start: 3, end: 3, side: "additions", endSide: "additions" },
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
    });

    renderToStaticMarkup(
      <SapDiffCodeView
        FileDiffComponent={CapturingFileDiff}
        activeDraftAnchor={anchor}
        comments={[{ ...anchor, id: "c-ro-1", text: "Существующее замечание" }]}
        enableComments
        expandContext={false}
        files={[
          {
            fileDiff,
            path: "zcl_order.clas.abap",
            object: { type: "CLAS", name: "ZCL_ORDER" },
          },
        ]}
        hiddenPaths={new Set()}
        layout="unified"
        lineNumbers
        onCancelDraft={noop}
        onDeleteComment={noop}
        onRendered={noop}
        onSaveComment={noop}
        onStartComment={noop}
        onUpdateComment={noop}
        readOnly
        requiredPaths={["zcl_order.clas.abap"]}
        wrap={false}
      />,
    );

    expect(capturedFileDiffs).toHaveLength(1);
    const captured = capturedFileDiffs[0]!;
    expect(captured.options?.enableLineSelection).toBeUndefined();
    expect(captured.options?.enableGutterUtility).toBeUndefined();
    expect(captured.options?.onGutterUtilityClick).toBeUndefined();
    expect(captured.options?.onLineSelectionEnd).toBeUndefined();

    const annotationHtml = renderToStaticMarkup(
      captured.renderAnnotation?.((captured.lineAnnotations as unknown[])[0]) as never,
    );
    expect(annotationHtml).toContain("Существующее замечание");
    expect(annotationHtml).not.toContain('data-slot="sap-diff-comment-form"');
    expect(annotationHtml).not.toContain("Редактировать комментарий");
    expect(annotationHtml).not.toContain("Удалить комментарий");

    const toolbarHtml = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        busy={false}
        canExpandContext={false}
        canOpenSource={false}
        canRefresh={false}
        canToggleSidebar={false}
        commentCount={2}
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
        onInsertCommentsToComposer={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSendCommentsToAgent={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        readOnly
        sidebarOpen={false}
        title="ZCL_ORDER"
        totalAdded={1}
        totalDeleted={1}
        wrap={false}
      />,
    );
    expect(toolbarHtml).not.toContain('data-slot="sap-diff-comments-bar"');
    expect(toolbarHtml).not.toContain("На доработку агенту");
    expect(toolbarHtml).not.toContain("Вставить в поле ввода");
  });

  it("takt #70: renders compact 1px read-only banner in SapDiffPane for terminal batch states and blocks comment submission", () => {
    const patch = [
      "diff --git a/zcl_order.abap b/zcl_order.abap",
      "--- a/zcl_order.abap",
      "+++ b/zcl_order.abap",
      "@@ -1,1 +1,1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const client = {
      request: async () => ({ state: "pending" }),
      subscribeEvents: () => noop,
    } as unknown as SapApiClient;
    const nav = { openLocalFile: noop } as unknown as Parameters<typeof SapDiffPane>[0]["nav"];

    const workspaceId = "ws-terminal-ro";
    const buildMeta = (id: string, canApprove = true): DiffDocumentMetadata => ({
      version: 1,
      files: [{ added: 1, deleted: 1, path: "zcl_order.abap", status: "modified" }],
      warnings: [],
      title: "CLAS ZCL_ORDER",
      reviewDigest: "b".repeat(64),
      target: { type: "CLAS", name: "ZCL_ORDER" },
      token: `tok-${id}`,
      workspaceId,
      approval: {
        id,
        kind: "operation",
        environmentTone: "dev",
        systemLabel: "DEV/100",
        transport: "DEVK900123",
        canApprove,
      },
    });
    useSapStore.getState().disposeWorkspace(workspaceId);
    useSapStore.getState().applyStatusPatch(workspaceId, { pendingApprovals: 2 });

    // Active (non-terminal) batch renders no read-only banner.
    const activeMeta = buildMeta("plan-active", true);
    const activeHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...activeMeta, rawText: writeDiffDocument(activeMeta, patch) }}
        visible
        workspaceId={workspaceId}
      />,
    );
    expect(activeHtml).not.toContain('data-slot="sap-diff-readonly-banner"');

    // Rejected payload state switches Diff SAP to read-only with uniform 1px border banner.
    const rejectedMeta = buildMeta("plan-rejected", false);
    const rejectedHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{
          ...rejectedMeta,
          rawText: writeDiffDocument(rejectedMeta, patch),
          state: "rejected",
        }}
        visible
        workspaceId={workspaceId}
      />,
    );
    expect(rejectedHtml).toContain('data-slot="sap-diff-readonly-banner"');
    expect(rejectedHtml).toContain('data-terminal-state="rejected"');
    expect(rejectedHtml).toContain("Батч отклонён: просмотр только для чтения");
    expect(rejectedHtml).toContain("rounded-md border ");
    expect(rejectedHtml).not.toMatch(/border-l-[234]/);

    // Confirmed payload state (with canApprove: false) renders published read-only banner.
    const confirmedMeta = buildMeta("plan-confirmed", false);
    const confirmedHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{
          ...confirmedMeta,
          rawText: writeDiffDocument(confirmedMeta, patch),
          state: "confirmed",
        }}
        visible
        workspaceId={workspaceId}
      />,
    );
    expect(confirmedHtml).toContain('data-slot="sap-diff-readonly-banner"');
    expect(confirmedHtml).toContain('data-terminal-state="confirmed"');
    expect(confirmedHtml).toContain("Батч опубликован: просмотр только для чтения");
    expect(confirmedHtml).not.toMatch(/border-l-[234]/);

    // Dismissed payload state renders closed read-only banner.
    const dismissedMeta = buildMeta("plan-dismissed", false);
    const dismissedHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{
          ...dismissedMeta,
          rawText: writeDiffDocument(dismissedMeta, patch),
          state: "dismissed",
        }}
        visible
        workspaceId={workspaceId}
      />,
    );
    expect(dismissedHtml).toContain('data-slot="sap-diff-readonly-banner"');
    expect(dismissedHtml).toContain('data-terminal-state="dismissed"');
    expect(dismissedHtml).toContain("Батч закрыт: просмотр только для чтения");
    expect(dismissedHtml).not.toMatch(/border-l-[234]/);

    // sapStore records terminal approval states on markApprovalSettled.
    useSapStore.getState().markApprovalSettled(workspaceId, "plan-rejected", "rejected");
    useSapStore.getState().markApprovalSettled(workspaceId, "plan-confirmed", "confirmed");
    useSapStore.getState().markApprovalSettled(workspaceId, "plan-dismissed", "dismissed");
    const settledSlice = useSapStore.getState().byWorkspaceId[workspaceId];
    expect(settledSlice?.settledApprovalStates["plan-rejected"]).toBe("rejected");
    expect(settledSlice?.settledApprovalStates["plan-confirmed"]).toBe("confirmed");
    expect(settledSlice?.settledApprovalStates["plan-dismissed"]).toBe("dismissed");
    expect(
      resolveTerminalDiffBatchState({
        settledApprovalState: settledSlice?.settledApprovalStates["plan-rejected"],
      }),
    ).toBe("rejected");

    // Pure guards block sending comments in any terminal or settled state.
    expect(
      resolveTerminalDiffBatchState({ payloadState: "confirmed", canApprove: true }),
    ).toBeNull();
    expect(resolveTerminalDiffBatchState({ payloadState: "confirmed", canApprove: false })).toBe(
      "confirmed",
    );
    expect(
      resolveTerminalDiffBatchState({
        provenanceStatus: "decided",
        decisionAction: "reject",
      }),
    ).toBe("rejected");
    expect(resolveTerminalDiffBatchState({ isSettledInStore: true })).toBe("dismissed");
    expect(formatTerminalDiffBanner("rejected").label).toContain("только для чтения");
    expect(
      canSubmitDiffComments({
        terminalState: "rejected",
        sending: false,
        commentCount: 2,
      }),
    ).toBe(false);
    expect(
      canSubmitDiffComments({
        terminalState: null,
        sending: false,
        commentCount: 2,
        approvalSettledInStore: true,
      }),
    ).toBe(false);
    expect(
      canSubmitDiffComments({
        terminalState: null,
        sending: false,
        commentCount: 2,
        approvalSettledInStore: false,
      }),
    ).toBe(true);

    useSapStore.getState().disposeWorkspace(workspaceId);
  });

  it("renders mutually exclusive history controls vs standalone back button in SapDiffToolbar", () => {
    // 1. Active history mode: renders ONLY [ ← | → ] controls, never duplicate sap-diff-toolbar-back.
    const htmlWithHistory = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        backHistoryLabel="Сводка"
        backLabel="Ожидающие"
        busy={false}
        canExpandContext={false}
        canNavigateBack
        canNavigateForward={false}
        canOpenSource
        canRefresh
        canToggleSidebar
        compareBase="GIT"
        environmentTone="dev"
        expandContext={false}
        fileCount={3}
        findOpen={false}
        hunkCount={9}
        layout="unified"
        lineNumbers
        matchCount={0}
        onBack={noop}
        onCompareBaseChange={noop}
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
        title="CLAS ZCL_VERY_LONG_OBJECT_NAME_FOR_NARROW_TOOLBAR"
        totalAdded={30}
        totalDeleted={22}
        transport="S4DK900142"
        wrap={false}
      />,
    );

    expect(htmlWithHistory).toContain('data-slot="sap-nav-history-controls"');
    expect(htmlWithHistory).toContain('aria-label="Назад: Сводка (Alt+←)"');
    expect(htmlWithHistory).not.toContain('data-slot="sap-diff-toolbar-back"');

    const subheaderMatch = htmlWithHistory.match(/<div[^>]*data-surface-subheader[^>]*>/u);
    expect(subheaderMatch?.[0]).toContain("min-w-0");
    expect(subheaderMatch?.[0]).toContain("overflow-hidden");

    const identityMatch = htmlWithHistory.match(
      /<div[^>]*data-slot="sap-diff-toolbar-identity"[^>]*>/u,
    );
    expect(identityMatch?.[0]).toContain("min-w-0");
    expect(identityMatch?.[0]).toContain("overflow-hidden");

    expect(htmlWithHistory).toContain('data-slot="sap-diff-toolbar-transport"');
    expect(htmlWithHistory).toContain("S4DK900142");
    expect(htmlWithHistory).toContain("Файлы (3)");
    expect(htmlWithHistory).toContain("база:");

    // 2. Empty history mode: renders neither [ ← | → ] nor sap-diff-toolbar-back.
    const htmlEmptyHistory = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        backLabel="Ожидающие"
        busy={false}
        canExpandContext={false}
        canNavigateBack={false}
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
        onBack={noop}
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
        title="ZCL_EMPTY_HISTORY"
        totalAdded={1}
        totalDeleted={0}
        wrap={false}
      />,
    );
    expect(htmlEmptyHistory).not.toContain('data-slot="sap-nav-history-controls"');
    expect(htmlEmptyHistory).not.toContain('data-slot="sap-diff-toolbar-back"');

    const overflowWithSidebar = buildDiffToolbarOverflowItems({
      busy: false,
      canExpandContext: true,
      canOpenSource: true,
      canRefresh: true,
      canToggleSidebar: true,
      expandContext: false,
      fileCount: 3,
      lineNumbers: true,
      onExpandContextChange: noop,
      onExportPatch: noop,
      onLineNumbersChange: noop,
      onOpenSource: noop,
      onRefresh: noop,
      onToggleFind: noop,
      onToggleSidebar: noop,
      onWrapChange: noop,
      showFind: false,
      sidebarOpen: true,
      wrap: false,
    });
    expect(overflowWithSidebar.find((item) => item.id === "toggle-sidebar")).toMatchObject({
      checked: true,
      group: "view",
      label: "Дерево файлов (3)",
    });

    // 3. Standalone onBack mode (without history handlers): renders single icon-only back button.
    const htmlStandaloneLabeled = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        backLabel="Ожидающие"
        busy={false}
        canExpandContext={false}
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
        onBack={noop}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen={false}
        title="ZCL_STANDALONE_BACK"
        totalAdded={1}
        totalDeleted={0}
        wrap={false}
      />,
    );
    const standaloneBackMatch = htmlStandaloneLabeled.match(
      /<button[^>]*data-slot="sap-diff-toolbar-back"[^>]*>.*?<\/button>/u,
    );
    expect(standaloneBackMatch).not.toBeNull();
    expect(standaloneBackMatch![0]).toContain('aria-label="Назад: Ожидающие"');
    expect(standaloneBackMatch![0].replace(/<[^>]+>/g, "").trim()).toBe("");
    expect(htmlStandaloneLabeled).not.toContain('data-slot="sap-nav-history-controls"');

    // Cyrillic "Назад" / "Назад: Сводка" must not be double-prefixed.
    const htmlAlreadyPrefixedBack = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        backLabel="Назад: Сводка"
        busy={false}
        canExpandContext={false}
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
        onBack={noop}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen={false}
        title="ZCL_PREFIXED_BACK"
        totalAdded={1}
        totalDeleted={0}
        wrap={false}
      />,
    );
    expect(htmlAlreadyPrefixedBack).toContain('aria-label="Назад: Сводка"');
    expect(htmlAlreadyPrefixedBack).not.toContain("Назад: Назад");

    const htmlDefaultBack = renderToStaticMarkup(
      <SapDiffToolbar
        activeHunk={0}
        busy={false}
        canExpandContext={false}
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
        onBack={noop}
        onExpandContextChange={noop}
        onExportPatch={noop}
        onFindOpenChange={noop}
        onLayoutChange={noop}
        onLineNumbersChange={noop}
        onNextHunk={noop}
        onOpenSource={noop}
        onPreviousHunk={noop}
        onQueryChange={noop}
        onRefresh={noop}
        onSidebarOpenChange={noop}
        onWrapChange={noop}
        query=""
        sidebarOpen={false}
        title="ZCL_DEFAULT_BACK"
        totalAdded={1}
        totalDeleted={0}
        wrap={false}
      />,
    );
    const defaultBackMatch = htmlDefaultBack.match(
      /<button[^>]*data-slot="sap-diff-toolbar-back"[^>]*>.*?<\/button>/u,
    );
    expect(defaultBackMatch?.[0]).toContain('aria-label="Назад"');
    expect(defaultBackMatch?.[0].replace(/<[^>]+>/g, "").trim()).toBe("");
    expect(htmlDefaultBack.replace(/<[^>]+>/g, " ")).not.toContain("Назад");
  });

  it("v1.2.4: renders PR#N in toolbar, superseded/withdrawn 1px banners, hides approval bar, and renders safe Markdown body", () => {
    const patch = [
      "diff --git a/zcl_order.abap b/zcl_order.abap",
      "--- a/zcl_order.abap",
      "+++ b/zcl_order.abap",
      "@@ -1,1 +1,1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const client = {
      request: async () => ({ state: "pending" }),
      subscribeEvents: () => noop,
    } as unknown as SapApiClient;
    const nav = { openLocalFile: noop } as unknown as Parameters<typeof SapDiffPane>[0]["nav"];
    const workspaceId = "ws-v124-diff";
    useSapStore.getState().disposeWorkspace(workspaceId);

    const activePendingMeta: DiffDocumentMetadata = {
      version: 1,
      files: [{ added: 1, deleted: 1, path: "zcl_order.abap", status: "modified" }],
      warnings: [],
      title: "CLAS ZCL_ORDER",
      reviewDigest: "d".repeat(64),
      target: { type: "CLAS", name: "ZCL_ORDER" },
      token: "tok-active-pr1",
      workspaceId,
      displayRef: "PR#1",
      body: [
        "## Что изменено",
        "- Добавлена проверка `lv_discount`",
        "- Ссылка [Документация](https://example.com/docs) и [XSS](javascript:alert(1))",
        "",
        "```abap",
        "IF lv_discount < 0.",
        "ENDIF.",
        "```",
      ].join("\n"),
      approval: {
        id: "a".repeat(64),
        kind: "operation",
        environmentTone: "dev",
        systemLabel: "DEV",
        transport: "DEVK900777",
        canApprove: true,
        displayRef: "PR#1",
      },
    };

    const activeHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...activePendingMeta, rawText: writeDiffDocument(activePendingMeta, patch) }}
        visible
        workspaceId={workspaceId}
      />,
    );

    expect(activeHtml).toContain('data-slot="sap-diff-toolbar-display-ref"');
    expect(activeHtml).toContain("PR#1");
    expect(activeHtml).toContain('data-slot="sap-diff-body-section"');
    expect(activeHtml).toContain('data-expanded="true"');
    expect(activeHtml).toContain("Описание изменений");
    expect(activeHtml).toContain("Свернуть");
    expect(activeHtml).toContain('data-slot="sap-diff-body-content"');
    expect(activeHtml).toContain("Что изменено");
    expect(activeHtml).toContain("lv_discount");
    expect(activeHtml).toContain('href="https://example.com/docs"');
    expect(activeHtml).not.toContain("javascript:alert");
    expect(activeHtml).toContain("IF lv_discount &lt; 0.");
    expect(activeHtml).not.toMatch(/border-l-[234]/);

    const supersededMeta: DiffDocumentMetadata = {
      ...activePendingMeta,
      token: "tok-superseded",
      supersededBy: "e".repeat(64),
      supersededByRef: "PR#2",
      withdrawReason: "Пересобрано с учётом замечаний ревью",
      approval: {
        id: "a".repeat(64),
        kind: "operation",
        environmentTone: "dev",
        systemLabel: "DEV",
        transport: "DEVK900777",
        canApprove: false,
        displayRef: "PR#1",
        supersededBy: "e".repeat(64),
        supersededByRef: "PR#2",
        withdrawReason: "Пересобрано с учётом замечаний ревью",
      },
    };

    const supersededHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...supersededMeta, rawText: writeDiffDocument(supersededMeta, patch) }}
        visible
        workspaceId={workspaceId}
      />,
    );

    expect(supersededHtml).toContain('data-slot="sap-diff-toolbar-display-ref"');
    expect(supersededHtml).toContain("PR#1");
    expect(supersededHtml).toContain('data-slot="sap-diff-readonly-banner"');
    expect(supersededHtml).toContain('data-terminal-state="superseded"');
    expect(supersededHtml).toContain("Заменено на PR#2");
    expect(supersededHtml).toContain("Пересобрано с учётом замечаний ревью");
    expect(supersededHtml).toContain('data-slot="sap-diff-open-superseded"');
    expect(supersededHtml).toContain("Открыть PR#2 →");
    expect(supersededHtml).not.toContain('data-slot="sap-diff-approval-bar"');
    expect(supersededHtml).toContain('data-slot="sap-diff-body-section"');
    expect(supersededHtml).toContain('data-expanded="false"');
    expect(supersededHtml).toContain("Описание изменений");
    expect(supersededHtml).toContain('data-slot="sap-diff-body-excerpt"');
    expect(supersededHtml).toContain("Что изменено");
    expect(supersededHtml).toContain("Развернуть");
    expect(supersededHtml).not.toContain('data-slot="sap-diff-body-content"');
    expect(supersededHtml).not.toMatch(/border-l-[234]/);

    const withdrawnMeta: DiffDocumentMetadata = {
      ...supersededMeta,
      supersededBy: undefined,
      supersededByRef: undefined,
      withdrawnByAgent: true,
      dismissedBy: "agent",
      withdrawReason: "Конфликт с параллельным коммитом",
      body: "",
      approval: {
        id: "f".repeat(64),
        kind: "operation",
        environmentTone: "dev",
        systemLabel: "DEV",
        transport: "DEVK900777",
        canApprove: false,
        displayRef: "PR#3",
        withdrawnByAgent: true,
        dismissedBy: "agent",
        withdrawReason: "Конфликт с параллельным коммитом",
      },
    };

    const withdrawnHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{ ...withdrawnMeta, rawText: writeDiffDocument(withdrawnMeta, patch) }}
        visible
        workspaceId={workspaceId}
      />,
    );

    expect(withdrawnHtml).toContain('data-terminal-state="withdrawn"');
    expect(withdrawnHtml).toContain("PR#3 отозван агентом");
    expect(withdrawnHtml).toContain("Конфликт с параллельным коммитом");
    expect(withdrawnHtml).toContain('data-slot="sap-diff-readonly-badge"');
    expect(withdrawnHtml).toContain("Только чтение");
    expect(withdrawnHtml).not.toContain('data-slot="sap-diff-body-section"');
    expect(withdrawnHtml).not.toContain('data-slot="sap-diff-approval-bar"');
    expect(withdrawnHtml).not.toMatch(/border-l-[234]/);

    expect(
      resolveTerminalDiffBatchState({
        supersededBy: "e".repeat(64),
        matchedPlanState: "pending",
      }),
    ).toBe("superseded");
    expect(
      resolveTerminalDiffBatchState({
        withdrawnByAgent: true,
        matchedPlanState: "pending",
      }),
    ).toBe("withdrawn");
    expect(
      canSubmitDiffComments({
        terminalState: "superseded",
        sending: false,
        commentCount: 2,
      }),
    ).toBe(false);
    expect(
      canSubmitDiffComments({
        terminalState: "withdrawn",
        sending: false,
        commentCount: 1,
      }),
    ).toBe(false);
  });

  it("Issue #74: blocks approve, omits sap.diff.refresh, and guides back to Публикация for stale method diffs", () => {
    const methodApproval = {
      canApprove: true,
      environmentTone: "dev" as const,
      id: "rev-74",
      kind: "method" as const,
      systemLabel: "DEV",
      transport: "DEVK900740",
    };
    const patch = [
      "--- a/src/zcl_demo_calc.clas.abap",
      "+++ b/src/zcl_demo_calc.clas.abap",
      "@@ -1,1 +1,1 @@",
      "-lv_a = 1.",
      "+lv_a = 2.",
      "",
    ].join("\n");
    const methodMeta: DiffDocumentMetadata = {
      version: 1,
      title: "Изменение метода",
      target: { type: "CLAS", name: "ZCL_DEMO_CALC" },
      files: [
        {
          path: "src/zcl_demo_calc.clas.abap",
          status: "modified",
          added: 1,
          deleted: 1,
          object: { type: "CLAS", name: "ZCL_DEMO_CALC" },
        },
      ],
      warnings: [],
      token: "tok-method-74",
      reviewDigest: "c".repeat(64),
      workspaceId: "ws-74",
      stale: true,
      approval: methodApproval,
    };
    const client = {
      environmentId: "env-1",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: (() => Promise.reject(new Error("unexpected RPC"))) as Parameters<
        typeof SapDiffPane
      >[0]["client"]["request"],
    };
    const nav = { openLocalFile: noop } as unknown as Parameters<typeof SapDiffPane>[0]["nav"];

    const paneHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{
          ...methodMeta,
          rawText: writeDiffDocument(methodMeta, patch),
        }}
        visible
        workspaceId="ws-74"
      />,
    );

    expect(paneHtml).toContain("Устарело");
    expect(paneHtml).not.toContain("Обновить снимок");
    expect(paneHtml).toContain("Публикация");
    expect(paneHtml).toContain("Проверить");
    expect(paneHtml).not.toContain("Обновите его из SAP");
    expect(
      paneHtml.slice(
        paneHtml.lastIndexOf("<button", paneHtml.indexOf("Опубликовать в SAP")),
        paneHtml.indexOf("Опубликовать в SAP"),
      ),
    ).toContain('disabled=""');
  });

  it("renders failed_preflight terminal banner in danger tone without Confirm button when settled or matched in store (#76)", () => {
    const patch = [
      "diff --git a/zcl_order.abap b/zcl_order.abap",
      "--- a/zcl_order.abap",
      "+++ b/zcl_order.abap",
      "@@ -1,1 +1,1 @@",
      "-old line",
      "+new line",
      "",
    ].join("\n");
    const workspaceId = "ws-fp-diff";
    useSapStore.getState().disposeWorkspace(workspaceId);
    useSapStore.getState().applyStatusPatch(workspaceId, { pendingApprovals: 1 });
    useSapStore.getState().markApprovalSettled(workspaceId, "plan-fp-reopen", "failed_preflight");

    const fpMeta: DiffDocumentMetadata = {
      version: 1,
      files: [{ added: 1, deleted: 1, path: "zcl_order.abap", status: "modified" }],
      warnings: [],
      title: "Создание задачи",
      reviewDigest: "d".repeat(64),
      target: { type: "CLAS", name: "ZCL_ORDER" },
      token: "tok-fp-reopen",
      workspaceId,
      approval: {
        id: "plan-fp-reopen",
        kind: "operation",
        environmentTone: "dev",
        systemLabel: "DEV/100",
        transport: "DEVK900100",
        canApprove: true,
      },
    };
    const client = {
      environmentId: "env-1",
      getHealth: () => Promise.reject(new Error("unused")),
      subscribeEvents: () => () => {},
      request: async () => ({ state: "pending" }),
    } as unknown as SapApiClient;
    const nav = { openLocalFile: noop } as unknown as Parameters<typeof SapDiffPane>[0]["nav"];

    const reopenedHtml = renderToStaticMarkup(
      <SapDiffPane
        client={client}
        nav={nav}
        payload={{
          ...fpMeta,
          rawText: writeDiffDocument(fpMeta, patch),
          state: "failed_preflight",
        }}
        visible
        workspaceId={workspaceId}
      />,
    );

    expect(reopenedHtml).toContain('data-slot="sap-diff-readonly-banner"');
    expect(reopenedHtml).toContain('data-terminal-state="failed_preflight"');
    expect(reopenedHtml).toContain("Ошибка проверки до записи в SAP");
    expect(reopenedHtml).toContain("bg-error-surface");
    expect(reopenedHtml).not.toContain("Батч опубликован");
    expect(reopenedHtml).not.toContain("Опубликовать в SAP");
    expect(reopenedHtml).not.toMatch(/border-l-[234]/);

    const settledSlice = useSapStore.getState().byWorkspaceId[workspaceId];
    expect(settledSlice?.settledApprovalStates["plan-fp-reopen"]).toBe("failed_preflight");
    expect(
      resolveTerminalDiffBatchState({
        settledApprovalState: settledSlice?.settledApprovalStates["plan-fp-reopen"],
      }),
    ).toBe("failed_preflight");
    expect(
      resolveTerminalDiffBatchState({
        matchedPlanState: "failed_preflight",
      }),
    ).toBe("failed_preflight");
    expect(formatTerminalDiffBanner("failed_preflight")).toMatchObject({
      state: "failed_preflight",
      tone: "danger",
    });

    const settledBarHtml = renderToStaticMarkup(
      <SapDiffApprovalBar
        approval={fpMeta.approval}
        busy={false}
        decisionAction="approve"
        errorCode="OPERATION_UNSUPPORTED"
        gate={{ canApprove: false, canReject: false, reason: "" }}
        message="Создание задачи не поддерживается."
        onApprove={noop}
        onReject={noop}
        outcome={{ message: "Создание задачи не поддерживается.", tone: "danger" }}
        stale={false}
        status="decided"
        uncertain={false}
      />,
    );
    expect(settledBarHtml).toContain("OPERATION_UNSUPPORTED");
    expect(settledBarHtml).not.toContain("Опубликовать в SAP");
  });
});
