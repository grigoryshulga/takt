import { isValidElement, type ReactElement, type ReactNode } from "react";
import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import { writeDiffDocument, type DiffDocumentMetadata } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapHistoryVersion } from "../core/sapRpcTypes";
import {
  ACTIVE_VERSION_ID,
  ObjectHistoryHeader,
  ObjectHistoryPane,
  compareHistoryVersions,
  formatHistoryTimestamp,
  loadHistoryPage,
  mergeHistoryVersions,
  selectBaseVersion,
  selectInitialComparisonPair,
  selectRowComparisonPair,
  selectTargetVersion,
  swapComparisonPair,
} from "./ObjectHistoryPane";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const sampleVersions: readonly SapHistoryVersion[] = [
  {
    at: "20260415143000",
    trkorr: "DEVK900120",
    text: "Fix pricing condition rounding",
    author: "DEVELOPER1",
    wholeObject: true,
  },
  {
    at: "20260410101500",
    trkorr: "DEVK900110",
    text: "Add discount validation",
    author: "DEVELOPER2",
    parts: ["METHOD CALCULATE"],
    wholeObject: false,
  },
  {
    at: "20260401090000",
    trkorr: "DEVK900100",
    text: "Initial implementation",
    author: "DEVELOPER1",
    wholeObject: true,
  },
];

function stubNav(): SapLaneNavigation {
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
    openLocalFile: noop,
    openSettings: noop,
    insertChatReference: noop,
    requestMaximize: noop,
    refreshShellMetrics: () => Promise.resolve(),
  };
}

function createMockClient(
  handler: (method: string, params: unknown, options?: unknown) => Promise<unknown>,
): SapApiClient {
  return {
    environmentId: "test-env",
    getHealth: () => Promise.reject(new Error("Unexpected getHealth")),
    request: handler as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

function makeRawDiff(): string {
  const metadata: DiffDocumentMetadata = {
    version: 1,
    files: [
      {
        added: 1,
        deleted: 1,
        object: { type: "CLAS", name: "ZCL_PRICING" },
        path: "src/zcl_pricing.clas.abap",
        status: "modified",
      },
    ],
    warnings: [],
    target: { type: "CLAS", name: "ZCL_PRICING" },
    workspaceId: "ws-1",
  };
  const patch = [
    "--- a/src/zcl_pricing.clas.abap",
    "+++ b/src/zcl_pricing.clas.abap",
    "@@ -1,1 +1,1 @@",
    "-rv_amount = iv_base.",
    "+rv_amount = round( val = iv_base dec = 2 ).",
    "",
  ].join("\n");
  return writeDiffDocument(metadata, patch);
}

function findElement(
  node: ReactNode,
  predicate: (el: ReactElement<Record<string, unknown>>) => boolean,
): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const item of node) {
      const match = findElement(item, predicate);
      if (match) return match;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (predicate(node)) return node;
  if ("children" in node.props) {
    return findElement(node.props.children as ReactNode, predicate);
  }
  return null;
}

describe("ObjectHistoryPane", () => {
  it("loads versions and compares the latest version against ACTIVE with openInEditor: false", async () => {
    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const rawText = makeRawDiff();
    const client = createMockClient(async (method, params) => {
      calls.push({ method, params });
      if (method === "sap.history.list") {
        return {
          offset: 0,
          pageSize: 20,
          total: sampleVersions.length,
          moments: sampleVersions,
        };
      }
      if (method === "sap.history.compare") {
        return { path: ".sap-ade/diffs/history-1.sap-review.diff" };
      }
      if (method === "sap.diff.readSnapshot") {
        return {
          rawText,
          contentBytes: rawText.length,
          contentDigest: "digest-1",
          document: { version: 1, files: [], warnings: [] },
        };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    });

    const listed = await loadHistoryPage(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_PRICING",
    });
    expect(listed.moments).toHaveLength(3);

    const initialPair = selectInitialComparisonPair(listed.moments);
    expect(initialPair).toEqual({
      baseId: "20260415143000",
      targetId: ACTIVE_VERSION_ID,
    });

    const payload = await compareHistoryVersions(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_PRICING",
      pair: initialPair!,
    });
    expect(payload?.rawText).toBe(rawText);
    expect(calls[1]).toEqual({
      method: "sap.history.compare",
      params: {
        workspaceId: "ws-1",
        object: { type: "CLAS", name: "ZCL_PRICING" },
        at: "20260415143000",
        toAt: "ACTIVE",
        openInEditor: false,
      },
    });
    expect(calls[2]).toEqual({
      method: "sap.diff.readSnapshot",
      params: {
        workspaceId: "ws-1",
        token: ".sap-ade/diffs/history-1.sap-review.diff",
      },
    });
  });

  it("sends { at: A, toAt: B, openInEditor: false } when selecting arbitrary A and B versions", async () => {
    const compareParams: unknown[] = [];
    const rawText = makeRawDiff();
    const client = createMockClient(async (method, params) => {
      if (method === "sap.history.compare") {
        compareParams.push(params);
        return { path: ".sap-ade/diffs/history-ab.sap-review.diff" };
      }
      if (method === "sap.diff.readSnapshot") {
        return { rawText, document: { version: 1, files: [], warnings: [] } };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    });

    const initial = selectInitialComparisonPair(sampleVersions);
    const withBase = selectBaseVersion(initial, "20260401090000", sampleVersions);
    const arbitraryPair = selectTargetVersion(withBase, "20260410101500", sampleVersions);
    expect(arbitraryPair).toEqual({
      baseId: "20260401090000",
      targetId: "20260410101500",
    });

    await compareHistoryVersions(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_PRICING",
      pair: arbitraryPair!,
    });

    const swapped = swapComparisonPair(arbitraryPair);
    expect(swapped).toEqual({
      baseId: "20260410101500",
      targetId: "20260401090000",
    });

    await compareHistoryVersions(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_PRICING",
      pair: swapped!,
    });

    expect(compareParams).toEqual([
      {
        workspaceId: "ws-1",
        object: { type: "CLAS", name: "ZCL_PRICING" },
        at: "20260401090000",
        toAt: "20260410101500",
        openInEditor: false,
      },
      {
        workspaceId: "ws-1",
        object: { type: "CLAS", name: "ZCL_PRICING" },
        at: "20260410101500",
        toAt: "20260401090000",
        openInEditor: false,
      },
    ]);
  });

  it("consumes inline rawText from sap.history.compare without calling sap.diff.readSnapshot", async () => {
    const calls: string[] = [];
    const rawText = makeRawDiff();
    const client = createMockClient(async (method) => {
      calls.push(method);
      if (method === "sap.history.compare") {
        return {
          path: ".sap-ade/diffs/history-inline.sap-review.diff",
          rawText,
          contentBytes: rawText.length,
          contentDigest: "inline-digest",
        };
      }
      throw new Error(`Unexpected RPC: ${method}`);
    });

    const payload = await compareHistoryVersions(client, {
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_PRICING",
      pair: { baseId: "20260401090000", targetId: "20260410101500" },
    });

    expect(calls).toEqual(["sap.history.compare"]);
    expect(payload?.rawText).toBe(rawText);
    expect(payload?.path).toBe(".sap-ade/diffs/history-inline.sap-review.diff");
    expect(payload?.contentDigest).toBe("inline-digest");
    expect(payload?.files).toHaveLength(1);
  });

  it("supports commit-diff mode, active mode, and pagination deduplication", () => {
    expect(selectRowComparisonPair(sampleVersions, 0, "commit")).toEqual({
      baseId: "20260410101500",
      targetId: "20260415143000",
    });
    expect(selectRowComparisonPair(sampleVersions, 2, "commit")).toEqual({
      baseId: "20260401090000",
      targetId: ACTIVE_VERSION_ID,
    });
    expect(selectRowComparisonPair(sampleVersions, 1, "active")).toEqual({
      baseId: "20260410101500",
      targetId: ACTIVE_VERSION_ID,
    });

    const merged = mergeHistoryVersions(sampleVersions.slice(0, 2), [
      sampleVersions[1]!,
      sampleVersions[2]!,
    ]);
    expect(merged.map((v) => v.at)).toEqual(["20260415143000", "20260410101500", "20260401090000"]);
    expect(formatHistoryTimestamp("20260415143022")).toBe("15.04.2026 14:30");
  });

  it("renders the history header and calls onBack when the Back button is clicked", () => {
    const onBack = vi.fn();
    const headerElement = ObjectHistoryHeader({
      target: { type: "CLAS", name: "ZCL_PRICING" },
      profile: { label: "DEV", system: "S4D", client: "100" },
      backLabel: "К репозиторию",
      onBack,
      mode: "commit",
      onModeChange: () => {},
      onRefresh: () => {},
    });

    const backButton = findElement(headerElement, (el) => Boolean(el.props["data-history-back"]));
    expect(backButton).not.toBeNull();
    (backButton?.props.onClick as (() => void) | undefined)?.();
    expect(onBack).toHaveBeenCalledTimes(1);

    const html = renderToStaticMarkup(
      <ObjectHistoryPane
        backLabel="К репозиторию"
        client={createMockClient(() => Promise.reject(new Error("unused in SSR")))}
        nav={stubNav()}
        onBack={onBack}
        profile={{ label: "DEV", system: "S4D", client: "100" }}
        target={{ type: "CLAS", name: "ZCL_PRICING" }}
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain("К репозиторию");
    expect(html).toContain("ZCL_PRICING");
    expect(html).toContain("CLAS");
    expect(html).toContain("Изменения в версии");
    expect(html).toContain("С активным SAP");
    expect(html).toContain("Открыть в Diff SAP");
    expect(html).toMatch(/aria-pressed="true"[^>]*>Строкой<\/button>/u);
    expect(html).toMatch(/aria-pressed="false"[^>]*>Сплит<\/button>/u);

    const emptyHtml = renderToStaticMarkup(
      <ObjectHistoryPane
        client={createMockClient(() => Promise.reject(new Error("unused in SSR")))}
        nav={stubNav()}
        onBack={onBack}
        target={null}
        workspaceId="ws-1"
      />,
    );
    expect(emptyHtml).toContain("Объект не выбран");
    expect(emptyHtml).toContain("Назад");
    expect(html).toContain('data-slot="sap-inspector-tab-skeleton"');
    expect(html).not.toContain("animate-spin");
    expect(html).not.toContain("rounded-xl");
    expect(html).not.toMatch(
      /border-l-[234]|(?:emerald|amber|rose|green|red|yellow)-\d{2,3}|\bQAS\b/,
    );
  });
});
