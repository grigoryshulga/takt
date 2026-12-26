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
import * as m from "./atcModel";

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
const stubNav = () =>
  ({
    ...Object.fromEntries(
      "openDiff openInspector openTable openHistory openObjectDefinition openWorktreeTab openOperations openRepository openLocalFile openSettings insertChatReference requestMaximize"
        .split(" ")
        .map((k) => [k, noop]),
    ),
    refreshShellMetrics: () => Promise.resolve(),
  }) as unknown as SapLaneNavigation;

const SAMPLE = m.normalizeAtcCheckResult({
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
      checkTitle: "SQL_INJ",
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
      message: "Naming",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 210,
    },
  ],
});
const mkPost = (o: Partial<SapPostAtcResult> = {}): SapPostAtcResult => ({
  status: "warning",
  threshold: "p1",
  summary: { p1: 2, p2: 1, p3: 1, total: 4 },
  violatingSummary: { p1: 2, p2: 0, p3: 0, total: 2 },
  violatingCount: 2,
  variant: "DEFAULT",
  scope: { kind: "transport", trkorr: "DEVK900184" },
  env: "DEV",
  findings: SAMPLE.findings,
  ...o,
});

describe("ATC model, routing & UI", () => {
  it("handles normalization, payloads, errors, fix events, and view routing", async () => {
    expect(
      m.normalizeAtcVariantsResult({
        defaultVariant: "Z_STRICT",
        variants: ["DEFAULT", { name: "Z_STRICT", isDefault: true }],
      }).defaultVariant,
    ).toBe("Z_STRICT");
    expect(SAMPLE.summary).toEqual({ p1: 2, p2: 1, p3: 1, total: 4 });
    expect(m.summarizeAtcFindings(SAMPLE.findings).blockingP1Count).toBe(2);
    expect(m.filterAtcFindings(SAMPLE.findings, "P1")).toHaveLength(2);
    expect([m.isAtcCheckableObjectType("CLAS"), m.isAtcCheckableObjectType("TABL")]).toEqual([
      true,
      false,
    ]);
    expect(
      m.formatAtcErrorMessage({ code: "SAP_ATC_UNAVAILABLE", message: "404" }).unavailable,
    ).toBe(true);
    expect(
      m.buildAtcFixActionEvent({
        scope: SAMPLE.scope,
        findings: SAMPLE.findings.slice(0, 1),
        variant: "Z_TAKT_STRICT",
        environment: "DEV",
      }),
    ).toMatchObject({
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

    const obj = m.buildAtcCheckRpcPayload({
      workspaceId: "ws-1",
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "zcl_demo",
      trkorr: "DEVK9001",
      packageName: "ZPKG",
    });
    expect(obj).toEqual({ workspaceId: "ws-1", objectType: "CLAS", objectName: "ZCL_DEMO" });
    expect(
      m.buildAtcCheckRpcPayload({
        workspaceId: "ws-1",
        scopeKind: "transport",
        trkorr: "devk900184",
      }),
    ).toEqual({ workspaceId: "ws-1", trkorr: "DEVK900184" });
    expect(
      m.buildAtcCheckRpcPayload({
        workspaceId: "ws-1",
        scopeKind: "package",
        packageName: "z_orders",
        profileId: "dev",
      }),
    ).toEqual({ workspaceId: "ws-1", package: "Z_ORDERS", profileId: "dev" });

    const req = vi.fn(async () => ({ summary: { p1: 0, p2: 0, p3: 0, total: 0 }, findings: [] }));
    await m.requestAtcCheck({ request: req } as unknown as SapApiClient, {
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
    for (const s of ["ZCL_ORDER_SERVICE", ">DEV<", "Открыть все 4"]) expect(card).toContain(s);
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

    const cases: readonly [() => React.ReactElement, string | RegExp][] = [
      [
        () => <PostAtcSummaryCard postAtc={mkPost({ status: "pending", findings: [] })} />,
        "Проверяем ATC после публикации…",
      ],
      [
        () => (
          <PostAtcSummaryCard
            onRetryExternal={noop}
            postAtc={mkPost({ status: "passed", threshold: "p2", violatingCount: 0 })}
          />
        ),
        "Ниже порога P1–P2",
      ],
      [
        () => (
          <PostAtcSummaryCard
            onFixWithAgent={noop}
            onOpenAll={noop}
            onRetryExternal={noop}
            postAtc={mkPost({ status: "warning" })}
          />
        ),
        "Исправить с агентом (2)",
      ],
      [
        () => (
          <PostAtcSummaryCard
            onFixWithAgent={noop}
            postAtc={mkPost({
              status: "action_required",
              violatingCount: 1,
              findings: SAMPLE.findings.slice(0, 1),
              summary: { p1: 1, p2: 0, p3: 0, total: 1 },
            })}
          />
        ),
        "Требует исправления ATC",
      ],
      [
        () => (
          <PostAtcSummaryCard
            onRetryExternal={noop}
            postAtc={mkPost({ status: "error", error: "Timeout\nDetails" })}
          />
        ),
        "Timeout",
      ],
      [
        () => <PostAtcSummaryCard postAtc={null} showEmptyRow />,
        /data-slot="sap-atc-summary-retry"[^>]*disabled=""/,
      ],
    ];
    for (const [el, exp] of cases) {
      const html = render(el());
      if (typeof exp === "string") expect(html).toContain(exp);
      else expect(html).toMatch(exp);
    }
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
    expect(tmp.includes("Объекты публикации") && !tmp.includes("$TMP")).toBe(true);
    expect(
      m.resolvePostAtcTransport({
        scope: { kind: "transport", trkorr: "$TMP" },
        targetLabel: "$TMP",
      }),
    ).toBeUndefined();
    expect(
      m.isPostAtcRenderable({
        status: "skipped",
        scope: { kind: "package", package: "$TMP" },
        targets: [],
      }),
    ).toBe(false);
    expect([m.formatAtcDisplayEnv("PROD"), m.formatAtcDisplayEnv("QAS")]).toEqual(["PRD", "TEST"]);
    expect(
      m.selectPostAtcActionableFindings(mkPost({ threshold: "p1", violatingCount: 2 })),
    ).toHaveLength(2);
    expect(
      m.formatBlockedByPostAtcMessage({
        prNumber: 7,
        summary: { p1: 1, p2: 0, p3: 0, total: 1 },
        violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
      }),
    ).toBe("Сначала исправьте замечания ATC в PR #7: 1 P1");
    expect(m.formatPostAtcErrorMessage({ errorCode: "SAP_ATC_UNAVAILABLE" }).reason).toBe(
      "ATC временно недоступна в SAP.",
    );
  });

  it("supports controlled mode with object grouping, split inspector, and zero-priority hiding", () => {
    const groups = m.groupAtcFindingsByObject(SAMPLE.findings);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.objectName).toBe("ZCL_ORDER_SERVICE");
    expect(groups[0]!.findings.map((f) => f.priority)).toEqual(["P1", "P1", "P2", "P3"]);

    const p2Only = m.normalizeAtcCheckResult({
      variant: "DEFAULT",
      env: "DEV",
      scope: { kind: "transport", trkorr: "DEVK900142" },
      findings: [
        {
          priority: "P2",
          checkId: "CI_NOFIELD",
          message: "Нет ведущего поля индекса",
          objectType: "CLAS",
          objectName: "ZCL_ORDER_TASKS",
          line: 6,
          snippet: "SELECT order_id FROM ztable.",
        },
      ],
    });
    const html = render(
      <AtcChecksPane
        controlled
        controlledError={null}
        controlledLoading={false}
        controlledResult={p2Only}
        controlledSelectedVariant="Z_STRICT"
        controlledVariants={[
          { name: "DEFAULT", isDefault: true },
          { name: "Z_STRICT", isDefault: false },
        ]}
        dataSlot="sap-pr-atc-tab"
        defaultGroupBy="object"
        hideZeroPriorities
        onFixFindings={noop}
        onOpenFinding={noop}
        onRunCheck={noop}
        onSelectedVariantChange={noop}
        resultVariantHint="Показан результат DEFAULT"
        runButtonSlot="sap-pr-atc-run"
        scopeKind="transport"
        splitInspector
        targetMetaLabel="Транспорт DEVK900142"
        targetMetaTime="16:31"
        trkorr="DEVK900142"
        variantSelectSlot="sap-pr-atc-variant"
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain('data-slot="sap-pr-atc-tab"');
    expect(html).toContain('data-slot="sap-pr-atc-variant"');
    expect(html).toContain('data-slot="sap-pr-atc-run"');
    expect(html).toContain('data-atc-object-group="ZCL_ORDER_TASKS"');
    expect(html).toContain('data-slot="sap-pr-atc-inspector"');
    expect(html).toContain("Показан результат DEFAULT");
    expect(html).toContain("Перейти к строке 6");
    expect(html).not.toContain("P1 0");
    expect(html).not.toContain("P3 0");
  });
});
