import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapDumpDetailResult, SapDumpListItem } from "../core/sapRpcTypes";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { AbapUnitPane } from "./AbapUnitPane";
import {
  formatCleanRunBannerText,
  normalizeAbapUnitResult,
  unitObjectRpcType,
} from "./abapUnitModel";
import { ClassOverviewPane, formatClassChatReference } from "./ClassOverviewPane";
import {
  SapDumpPane,
  buildDumpAgentContext,
  pluralizeStackFrames,
  resolveDumpFrameTarget,
  resolveEffectiveDumpStack,
} from "./SapDumpPane";
import {
  SapDumpsListPane,
  buildSapDumpRowKey,
  isoDateToSap,
  sapDateToIso,
} from "./SapDumpsListPane";
import { SapInspectorPane } from "./SapInspectorPane";
import { createMethodSourceController } from "./methodSourceLoader";

function stubClient(): SapApiClient {
  return {
    environmentId: "test",
    getHealth: vi.fn(),
    request: vi.fn().mockResolvedValue({}),
    subscribeEvents: () => () => {},
  } as unknown as SapApiClient;
}

function stubNav(): SapLaneNavigation {
  return {
    openLocalFile: vi.fn(),
    openDiff: vi.fn(),
    openInspector: vi.fn(),
    openTable: vi.fn(),
    openObjectDefinition: vi.fn(),
    openHistory: vi.fn(),
    openRepository: vi.fn(),
    insertChatReference: vi.fn(),
    refreshShellMetrics: vi.fn().mockResolvedValue(undefined),
  } as unknown as SapLaneNavigation;
}

describe("inspector ST22, Class Overview, ABAP Unit, and methodSourceLoader", () => {
  it("generates unique ST22 row keys even for duplicate timestamps and formats dates", () => {
    const item: SapDumpListItem = {
      id: "d1",
      date: "20261226",
      time: "101500",
      user: "DEVUSER",
      program: "ZCL_ORDER",
      runtimeError: "RAISE_EXCEPTION",
      exception: "CX_SY_ZERODIVIDE",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      title: "RAISE_EXCEPTION",
      summary: "Division by zero",
    };
    expect(buildSapDumpRowKey(item, 0)).not.toBe(buildSapDumpRowKey(item, 1));
    expect(sapDateToIso("20261226")).toBe("2026-12-26");
    expect(isoDateToSap("2026-12-26")).toBe("20261226");
  });

  it("resolves ST22 stack frames, builds agent markdown, and renders ST22 panes", () => {
    expect(pluralizeStackFrames(1)).toBe("1 кадр");
    expect(pluralizeStackFrames(5)).toBe("5 кадров");
    expect(
      resolveDumpFrameTarget({
        program: "ZCL_ORDER=====CP",
        include: "",
        method: "RUN",
        objectType: null,
        objectName: null,
      }),
    ).toEqual({ type: "CLAS", name: "ZCL_ORDER" });

    const detail: SapDumpDetailResult = {
      id: "d1",
      available: true,
      system: "ERP",
      client: "100",
      date: "20261226",
      time: "101500",
      user: "DEVUSER",
      runtimeError: "COMPUTE_INT_ZERODIVIDE",
      exception: "CX_SY_ZERODIVIDE",
      program: "ZCL_ORDER",
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      whatHappened: "Division by zero occurred.",
      errorAnalysis: "",
      sourceExtract: [{ line: 42, text: "lv_x = 1 / 0.", highlight: true }],
      stack: [],
      variables: [],
      spillPath: null,
      agentMarkdown: "",
    };
    expect(resolveEffectiveDumpStack(detail)).toHaveLength(1);
    expect(buildDumpAgentContext(detail)).toContain("COMPUTE_INT_ZERODIVIDE");

    const dumpHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapDumpPane
          client={stubClient()}
          date="20261226"
          initialDetail={detail}
          nav={stubNav()}
          time="101500"
          user="DEVUSER"
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );
    expect(dumpHtml).toContain('data-slot="sap-dump-pane"');
    expect(dumpHtml).toContain("COMPUTE_INT_ZERODIVIDE");

    const listHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapDumpsListPane
          client={stubClient()}
          initialDate="20261226"
          initialResult={{
            available: true,
            system: "ERP",
            client: "100",
            defaultUser: "DEVUSER",
            date: "20261226",
            items: [
              {
                id: "d1",
                date: "20261226",
                time: "101500",
                user: "DEVUSER",
                program: "ZCL_ORDER",
                runtimeError: "COMPUTE_INT_ZERODIVIDE",
                exception: "",
                objectType: "CLAS",
                objectName: "ZCL_ORDER",
                title: "COMPUTE_INT_ZERODIVIDE",
                summary: "",
              },
            ],
          }}
          nav={stubNav()}
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );
    expect(listHtml).toContain('data-slot="sap-dumps-list-pane"');
    expect(listHtml).toContain("COMPUTE_INT_ZERODIVIDE");
  });

  it("renders ClassOverviewPane and SapInspectorPane with method parameters", () => {
    expect(formatClassChatReference("CLAS", "ZCL_ORDER", "CALC")).toContain("ZCL_ORDER=>CALC");
    const doc = {
      viewKind: "class" as const,
      objectType: "CLAS",
      objectName: "ZCL_ORDER",
      overview: {
        name: "ZCL_ORDER",
        type: "CLAS",
        methods: [
          { kind: "METHOD", name: "CALC", exposure: "PUBLIC", description: "Calculate total" },
        ],
      },
    };
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <SapInspectorPane client={stubClient()} document={doc} nav={stubNav()} workspaceId="ws-1" />
      </TestSapHostProvider>,
    );
    expect(html).toContain('data-slot="sap-inspector-pane"');
    expect(html).toContain('data-slot="class-overview-hub"');
    expect(html).toContain("CALC");

    const overviewHtml = renderToStaticMarkup(
      <TestSapHostProvider>
        <ClassOverviewPane
          client={stubClient()}
          document={doc}
          onNavigateObject={vi.fn()}
          onOpenSource={vi.fn()}
          reloadToken={0}
          workspaceId="ws-1"
        />
      </TestSapHostProvider>,
    );
    expect(overviewHtml).toContain('data-slot="class-method-combobox"');
  });

  it("normalizes ABAP Unit results and renders AbapUnitPane", () => {
    expect(unitObjectRpcType("CLAS")).toBe("CLASS");
    expect(unitObjectRpcType("TABL")).toBeNull();
    expect(formatCleanRunBannerText(3)).toContain("3 теста");

    const norm = normalizeAbapUnitResult({
      passed: false,
      failureCount: 1,
      tests: [{ name: "LCL_TEST=>TEST_CALC", status: "FAILED", message: "Expected 2, got 1" }],
    });
    expect(norm.summary.failed).toBe(1);
    const html = renderToStaticMarkup(
      <TestSapHostProvider>
        <AbapUnitPane unit={norm} />
      </TestSapHostProvider>,
    );
    expect(html).toContain('data-slot="sap-abap-unit-pane"');
    expect(html).toContain("TEST_CALC");
  });

  it("caches loaded method sources in createMethodSourceController", async () => {
    const states: string[] = [];
    const client = stubClient();
    vi.mocked(client.request).mockResolvedValueOnce({
      code: "METHOD calc.\nENDMETHOD.",
      truncated: false,
    } as never);
    const ctrl = createMethodSourceController({
      client,
      workspaceId: "ws-1",
      objectName: "ZCL_ORDER",
      debounceMs: 0,
      onStateChange: (s) => states.push(s.status),
    });
    ctrl.select({ methodName: "CALC" }, { immediate: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(ctrl.hasCached("CALC")).toBe(true);
    expect(states).toContain("ready");
    ctrl.dispose();
  });
});
