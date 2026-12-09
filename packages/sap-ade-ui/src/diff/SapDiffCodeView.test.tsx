import {
  FileDiff as CoreFileDiff,
  parseDiffFromFile,
  parsePatchFiles,
  type FileDiffMetadata,
} from "@pierre/diffs";
import type { FileDiffOptions } from "@pierre/diffs/react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { writeDiffDocument, type DiffDocumentMetadata } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { SapDiffApprovalBar } from "./SapDiffApprovalBar";
import { SapDiffCodeView, createDiffRenderTracker } from "./SapDiffCodeView";
import { SapDiffPane } from "./SapDiffPane";
import { SapDiffToolbar, expandContextUnavailableMessage } from "./SapDiffToolbar";

const capturedFileDiffs: Array<{
  readonly fileDiff: FileDiffMetadata;
  readonly options: FileDiffOptions<undefined, undefined> | undefined;
}> = [];

vi.mock("@pierre/diffs/react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@pierre/diffs/react")>();
  return {
    ...actual,
    FileDiff: (props: Parameters<typeof actual.FileDiff>[0]) => {
      capturedFileDiffs.push({
        fileDiff: props.fileDiff,
        options: props.options as FileDiffOptions<undefined, undefined> | undefined,
      });
      return actual.FileDiff(props);
    },
  };
});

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
      expect(rendered.options?.hunkSeparators).toBe("metadata");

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
      expect(fullOptions?.hunkSeparators).toBe("line-info");

      expect(partialOptions?.diffStyle).toBe(layout);
      expect(partialOptions?.expandUnchanged).toBe(false);
      expect(partialOptions?.hunkSeparators).toBe("metadata");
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

  it("disables expand context button with explanation when canExpandContext is false", () => {
    const html = renderToStaticMarkup(
      <SapDiffToolbar {...baseToolbarProps} canExpandContext={false} expandContext />,
    );
    expect(html).toContain(expandContextUnavailableMessage);
    expect(html).toMatch(
      new RegExp(
        `<button[^>]*aria-label="${expandContextUnavailableMessage}"[^>]*disabled=""`,
        "u",
      ),
    );
    expect(html).not.toContain('aria-label="Свернуть неизменённые строки"');
    expect(html).not.toContain('aria-label="Раскрыть контекст"');
  });

  it("enables expand context button when canExpandContext is true", () => {
    const collapsedHtml = renderToStaticMarkup(
      <SapDiffToolbar {...baseToolbarProps} canExpandContext expandContext={false} />,
    );
    expect(collapsedHtml).toContain('aria-label="Раскрыть контекст"');
    expect(collapsedHtml).not.toContain(expandContextUnavailableMessage);

    const expandedHtml = renderToStaticMarkup(
      <SapDiffToolbar {...baseToolbarProps} canExpandContext expandContext />,
    );
    expect(expandedHtml).toContain('aria-label="Свернуть неизменённые строки"');
    expect(expandedHtml).toContain('aria-pressed="true"');
  });

  it("disables expand button in SapDiffPane for all-partial snapshot and enables it for mixed snapshot", () => {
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
    expect(partialHtml).toContain(expandContextUnavailableMessage);
    expect(partialHtml).not.toContain('aria-label="Раскрыть контекст"');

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
    expect(mixedHtml).toContain('aria-label="Раскрыть контекст"');
    expect(mixedHtml).not.toContain(expandContextUnavailableMessage);
  });
});
