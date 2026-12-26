import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapPostAtcResult } from "../core/sapRpcTypes";
import { createSapStore } from "../core/sapStore";
import { describeAtcView, parseSapViewKey } from "../core/sapViews";
import { SapObjectActionMenu } from "../core/ui/SapObjectActionMenu";
import { TestSapHostProvider } from "../host/testHost.test-util";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import { AtcChecksPane } from "./AtcChecksPane";
import { AtcSummaryCard, PostAtcSummaryCard } from "./AtcSummaryCard";
import {
  buildAtcCheckRpcPayload,
  buildAtcFixActionEvent,
  filterAtcFindings,
  formatAtcDisplayEnv,
  formatAtcErrorMessage,
  formatBlockedByPostAtcMessage,
  formatPostAtcErrorMessage,
  isAtcCheckableObjectType,
  isPostAtcRenderable,
  normalizeAtcCheckResult,
  normalizeAtcVariantsResult,
  requestAtcCheck,
  resolvePostAtcTransport,
  selectPostAtcActionableFindings,
  summarizeAtcFindings,
} from "./atcModel";

const render = (node: React.ReactElement) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>);
const noop = vi.fn();
const stubClient = () =>
  ({
    environmentId: "test",
    request: vi.fn(() => Promise.resolve({})),
    getHealth: vi.fn(),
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
});

const SAMPLE = normalizeAtcCheckResult({
  variant: "Z_TAKT_STRICT",
  env: "DEV",
  scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_ORDER_SERVICE" },
  findings: [
    {
      priority: 1,
      checkId: "SELECT_IN_LOOP",
      checkTitle: "SELECT in LOOP",
      message: "SELECT внутри LOOP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 118,
      snippet: "SELECT * FROM mara.",
    },
    {
      priority: "P1",
      checkTitle: "SQL Injection (SQL_INJ)",
      message: "Dynamic WHERE",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 140,
    },
    {
      priority: "P2",
      checkTitle: "SY-SUBRC",
      message: "Не проверен sy-subrc",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 200,
    },
    {
      priority: "P3",
      checkTitle: "Naming",
      message: "Naming convention",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 210,
    },
  ],
});

const mkPost = (overrides: Partial<SapPostAtcResult> = {}): SapPostAtcResult => ({
  status: "warning",
  threshold: "p1",
  summary: { p1: 2, p2: 1, p3: 1, total: 4 },
  violatingSummary: { p1: 2, p2: 0, p3: 0, total: 2 },
  violatingCount: 2,
  variant: "DEFAULT",
  scope: { kind: "transport", trkorr: "DEVK900184" },
  env: "DEV",
  findings: SAMPLE.findings,
  ...overrides,
});

describe("ATC model, routing & UI", () => {
  it("normalizes variants, findings, filters, payloads, errors, fix events, and view routing", async () => {
    const v = normalizeAtcVariantsResult({
      defaultVariant: "Z_STRICT",
      variants: ["DEFAULT", { name: "Z_STRICT", isDefault: true }],
    });
    expect(v.defaultVariant).toBe("Z_STRICT");
    expect(SAMPLE.summary).toEqual({ p1: 2, p2: 1, p3: 1, total: 4 });
    expect(summarizeAtcFindings(SAMPLE.findings).blockingP1Count).toBe(2);
    expect(filterAtcFindings(SAMPLE.findings, "P1")).toHaveLength(2);
    expect(isAtcCheckableObjectType("CLAS")).toBe(true);
    expect(isAtcCheckableObjectType("TABL")).toBe(false);
    expect(formatAtcErrorMessage({ code: "SAP_ATC_UNAVAILABLE", message: "404" }).unavailable).toBe(
      true,
    );

    const fix = buildAtcFixActionEvent({
      scope: SAMPLE.scope,
      findings: SAMPLE.findings.slice(0, 1),
      variant: "Z_TAKT_STRICT",
      environment: "DEV",
    });
    expect(fix).toMatchObject({
      kind: "atc_fix",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      environment: "DEV",
    });

    const desc = describeAtcView({
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
    })!;
    expect(parseSapViewKey(desc.viewKey)).toMatchObject({
      kind: "atc",
      scopeKind: "object",
      objectName: "ZCL_ORDER_SERVICE",
    });
    expect(
      createSapStore().getState().openAtc("ws-1", {
        scopeKind: "object",
        objectType: "CLAS",
        objectName: "ZCL_ORDER_SERVICE",
      })?.viewKey,
    ).toBe(desc.viewKey);

    const obj = buildAtcCheckRpcPayload({
      workspaceId: "ws-1",
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "zcl_demo",
      trkorr: "DEVK9001",
      packageName: "ZPKG",
    });
    expect(obj).toEqual({ workspaceId: "ws-1", objectType: "CLAS", objectName: "ZCL_DEMO" });
    expect("trkorr" in obj || "package" in obj || "profileId" in obj).toBe(false);
    expect(
      buildAtcCheckRpcPayload({
        workspaceId: "ws-1",
        scopeKind: "transport",
        trkorr: "devk900184",
      }),
    ).toEqual({ workspaceId: "ws-1", trkorr: "DEVK900184" });
    expect(
      buildAtcCheckRpcPayload({
        workspaceId: "ws-1",
        scopeKind: "package",
        packageName: "z_orders",
        profileId: "dev",
      }),
    ).toEqual({ workspaceId: "ws-1", package: "Z_ORDERS", profileId: "dev" });

    const req = vi.fn(async () => ({ summary: { p1: 0, p2: 0, p3: 0, total: 0 }, findings: [] }));
    await requestAtcCheck({ request: req } as unknown as SapApiClient, {
      workspaceId: "ws-1",
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "ZCL_DEMO",
    });
    expect(req).toHaveBeenCalledWith(
      "sap.atc.check",
      { workspaceId: "ws-1", objectType: "CLAS", objectName: "ZCL_DEMO" },
      expect.any(Object),
    );
  });

  it("renders AtcChecksPane, AtcSummaryCard, SapViewSurfacePane, and PostAtcSummaryCard lifecycle", () => {
    const pane = render(
      <AtcChecksPane
        autoRun={false}
        client={stubClient()}
        initialResult={SAMPLE}
        initialVariants={[{ name: "Z_TAKT_STRICT", isDefault: true }]}
        nav={stubNav()}
        objectName="ZCL_ORDER_SERVICE"
        objectType="CLAS"
        scopeKind="object"
        workspaceId="ws-1"
      />,
    );
    for (const s of [
      'data-slot="sap-atc-checks-pane"',
      "ATC проверки",
      "2× P1 блокируют",
      "SELECT внутри LOOP",
      "SELECT * FROM mara.",
      "Исправить с агентом",
    ])
      expect(pane).toContain(s);
    expect(pane).not.toMatch(/border-l-[234]|emerald|amber|rose|\bQAS\b/);

    const card = render(<AtcSummaryCard onOpenAll={noop} result={SAMPLE} />);
    expect(card).toContain("ZCL_ORDER_SERVICE");
    expect(card).toContain(">DEV<");
    expect(card).toContain("Открыть все 4");
    expect(card).not.toContain("rounded-xl");

    const desc = describeAtcView({
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
    })!;
    expect(
      render(
        <SapViewSurfacePane
          client={stubClient()}
          nav={stubNav()}
          view={{ ...desc, autoRun: false, revision: 1 }}
          viewKey={desc.viewKey}
          workspaceId="ws-1"
        />,
      ),
    ).toContain('data-slot="sap-atc-checks-pane"');
    expect(
      render(
        <SapObjectActionMenu
          groups={[]}
          objectType="CLAS"
          onRunAtc={noop}
          title="ZCL_ORDER_SERVICE"
        />,
      ),
    ).toContain('data-slot="sap-object-action-menu-trigger"');

    expect(
      render(<PostAtcSummaryCard postAtc={mkPost({ status: "pending", findings: [] })} />),
    ).toContain("Проверяем ATC после публикации…");
    expect(
      render(
        <PostAtcSummaryCard
          onRetryExternal={noop}
          postAtc={mkPost({ status: "passed", threshold: "p2", violatingCount: 0 })}
        />,
      ),
    ).toContain("Ниже порога P1–P2");
    expect(
      render(
        <PostAtcSummaryCard
          onFixWithAgent={noop}
          onOpenAll={noop}
          onRetryExternal={noop}
          postAtc={mkPost({ status: "warning" })}
        />,
      ),
    ).toContain("Исправить с агентом (2)");
    expect(
      render(
        <PostAtcSummaryCard
          onFixWithAgent={noop}
          postAtc={mkPost({
            status: "action_required",
            violatingCount: 1,
            findings: SAMPLE.findings.slice(0, 1),
            summary: { p1: 1, p2: 0, p3: 0, total: 1 },
          })}
        />,
      ),
    ).toContain("Требует исправления ATC");
    expect(
      render(
        <PostAtcSummaryCard
          onRetryExternal={noop}
          postAtc={mkPost({ status: "error", error: "Timeout\nDetails" })}
        />,
      ),
    ).toContain("Timeout");
    expect(render(<PostAtcSummaryCard postAtc={null} showEmptyRow />)).toMatch(
      /data-slot="sap-atc-summary-retry"[^>]*disabled=""/,
    );
    expect(
      render(
        <PostAtcSummaryCard
          postAtc={mkPost({ status: "skipped", scope: { kind: "object" }, targets: [] })}
        />,
      ),
    ).toBe("");

    const tmp = render(
      <PostAtcSummaryCard
        postAtc={mkPost({ scope: { kind: "package", package: "$TMP" }, targetLabel: "$TMP" })}
      />,
    );
    expect(tmp).toContain("Объекты публикации");
    expect(tmp).not.toContain("$TMP");
    expect(
      resolvePostAtcTransport({
        scope: { kind: "transport", trkorr: "$TMP" },
        targetLabel: "$TMP",
      }),
    ).toBeUndefined();
    expect(
      isPostAtcRenderable({
        status: "skipped",
        scope: { kind: "package", package: "$TMP" },
        targets: [],
      }),
    ).toBe(false);
    expect(formatAtcDisplayEnv("PROD")).toBe("PRD");
    expect(formatAtcDisplayEnv("QAS")).toBe("TEST");
    expect(
      selectPostAtcActionableFindings(mkPost({ threshold: "p1", violatingCount: 2 })),
    ).toHaveLength(2);
    expect(
      formatBlockedByPostAtcMessage({
        prNumber: 7,
        summary: { p1: 1, p2: 0, p3: 0, total: 1 },
        violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
      }),
    ).toBe("Сначала исправьте замечания ATC в PR #7: 1 P1");
    expect(formatPostAtcErrorMessage({ errorCode: "SAP_ATC_UNAVAILABLE" }).reason).toBe(
      "ATC временно недоступна в SAP.",
    );
  });
});
