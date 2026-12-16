import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Plan, TargetProfile } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapAtcCheckResult } from "../core/sapRpcTypes";
import { createSapStore } from "../core/sapStore";
import { SapObjectActionMenu, supportsAtcObjectAction } from "../core/ui/SapObjectActionMenu";
import { describeAtcView, parseSapViewKey, restoreSapViewFromDescriptor } from "../core/sapViews";
import { deriveSapUiModelContext, formatSapAgentActionMessage } from "../core/sapAgentBridge";
import { SapViewSurfacePane } from "../shell/SapViewSurfacePane";
import { BatchApprovalCard } from "../worktree/BatchApprovalCard";
import {
  AtcChecksPane,
  AtcSummaryCard,
  buildAtcCheckRpcPayload,
  buildAtcFixActionEvent,
  extractAtcCheckId,
  extractBatchAtcGateResult,
  filterAtcFindings,
  formatAtcErrorMessage,
  formatAtcFindingLocation,
  isAtcCheckableObjectType,
  isAtcUnavailableError,
  normalizeAtcCheckResult,
  normalizeAtcVariantsResult,
  requestAtcCheck,
  summarizeAtcFindings,
} from "./index";

const noop = () => {};

function stubNav(overrides: Partial<SapLaneNavigation> = {}): SapLaneNavigation {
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
    ...overrides,
  };
}

function stubClient(): SapApiClient {
  return {
    environmentId: "test",
    getHealth: () => Promise.reject(new Error("unused")),
    request: (() => Promise.reject(new Error("unused"))) as SapApiClient["request"],
    subscribeEvents: () => () => {},
  };
}

const SAMPLE_RESULT: SapAtcCheckResult = {
  summary: { p1: 2, p2: 3, p3: 1, total: 6 },
  variant: "Z_TAKT_STRICT",
  scope: { kind: "transport", trkorr: "E01K900142" },
  env: "DEV",
  findings: [
    {
      priority: "P1",
      checkTitle: "CI_LOOP_SELECT",
      checkId: "CI_LOOP_SELECT",
      message: "SELECT внутри LOOP",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 118,
      column: 4,
      sapUri: "/sap/bc/adt/oo/classes/zcl_order_service#start=118,4",
      snippet:
        "SELECT SINGLE disc_pct INTO lv_disc FROM zorder_pricing WHERE matkl = ls_item-matkl.",
      suppressible: true,
    },
    {
      priority: "P1",
      checkTitle: "CI_SUBRC",
      message: "Нет проверки SY-SUBRC после READ TABLE",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 142,
      column: 2,
      sapUri: "/sap/bc/adt/oo/classes/zcl_order_service#start=142,2",
      snippet: "READ TABLE lt_items INTO ls_item WITH KEY posnr = iv_posnr.",
      suppressible: true,
    },
    {
      priority: "P2",
      checkTitle: "CI_EXCEPTION",
      message: "Не перехвачено исключение ZCX_PRICING_ERROR",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 84,
      column: 2,
      sapUri: "/sap/bc/adt/oo/classes/zcl_order_service#start=84,2",
      snippet: "CALL METHOD me->resolve_tier( iv_matkl = iv_matkl ).",
      suppressible: true,
    },
    {
      priority: "P3",
      checkTitle: "CI_ABAPDOC",
      message: "Отсутствует ABAP Doc для метода CALCULATE",
      objectType: "INTF",
      objectName: "ZIF_PRICING_ENGINE",
      line: 19,
      column: 2,
      sapUri: "/sap/bc/adt/oo/interfaces/zif_pricing_engine#start=19,2",
      snippet: "METHODS calculate IMPORTING iv_matkl TYPE matkl.",
      suppressible: false,
    },
    {
      priority: "P2",
      checkTitle: "CI_UNUSED_VAR",
      message: "Неиспользуемая локальная переменная LV_OLD",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 210,
      column: 1,
      sapUri: "/sap/bc/adt/oo/classes/zcl_order_service#start=210,1",
      suppressible: true,
    },
    {
      priority: "P2",
      checkTitle: "CI_CONV",
      message: "Неявное приведение типа при передаче параметра",
      objectType: "CLAS",
      objectName: "ZCL_ORDER_SERVICE",
      line: 235,
      column: 1,
      sapUri: "/sap/bc/adt/oo/classes/zcl_order_service#start=235,1",
      suppressible: true,
    },
  ],
};

const DEV_PROFILE: TargetProfile = {
  system: "DEV",
  client: "100",
  label: "DEV",
};

describe("ATC model and view routing (#48)", () => {
  it("normalizes variants, findings, priority filters, and unavailable errors", () => {
    const variants = normalizeAtcVariantsResult({
      env: "DEV",
      system: "E01",
      client: "100",
      defaultVariant: "Z_TAKT_STRICT",
      variants: [
        { name: "Z_TAKT_STRICT", description: "Strict", isDefault: true },
        { name: "DEFAULT", description: "Standard", isDefault: false },
      ],
      count: 2,
    });
    expect(variants.defaultVariant).toBe("Z_TAKT_STRICT");
    expect(variants.variants.map((item) => item.name)).toEqual(["Z_TAKT_STRICT", "DEFAULT"]);

    const normalized = normalizeAtcCheckResult(SAMPLE_RESULT);
    expect(normalized.summary).toEqual({ p1: 2, p2: 3, p3: 1, total: 6 });
    // Sorted P1 -> P2 -> P3
    expect(normalized.findings.map((item) => item.priority)).toEqual([
      "P1",
      "P1",
      "P2",
      "P2",
      "P2",
      "P3",
    ]);
    expect(summarizeAtcFindings(normalized.findings).blockingP1Count).toBe(2);
    expect(filterAtcFindings(normalized.findings, "P1")).toHaveLength(2);
    expect(filterAtcFindings(normalized.findings, "P2")).toHaveLength(3);
    expect(filterAtcFindings(normalized.findings, "P3")).toHaveLength(1);
    expect(filterAtcFindings(normalized.findings, "all")).toHaveLength(6);

    expect(extractAtcCheckId(SAMPLE_RESULT.findings[0]!)).toBe("CI_LOOP_SELECT");
    expect(formatAtcFindingLocation(SAMPLE_RESULT.findings[0]!)).toBe("ZCL_ORDER_SERVICE:118");

    expect(isAtcCheckableObjectType("CLAS")).toBe(true);
    expect(isAtcCheckableObjectType("PROG")).toBe(true);
    expect(isAtcCheckableObjectType("FUGR")).toBe(true);
    expect(isAtcCheckableObjectType("INTF")).toBe(true);
    expect(isAtcCheckableObjectType("DEVC")).toBe(true);
    expect(isAtcCheckableObjectType("TABL")).toBe(false);
    expect(supportsAtcObjectAction("CLAS")).toBe(true);
    expect(supportsAtcObjectAction("TABL")).toBe(false);

    expect(isAtcUnavailableError({ code: "SAP_ATC_UNAVAILABLE", message: "No ADT ATC" })).toBe(
      true,
    );
    expect(formatAtcErrorMessage(new Error("404 not_found")).unavailable).toBe(true);
  });

  it("builds Zero Human Proxying atc_fix action events with clean DEV/TEST/PROD env", () => {
    const event = buildAtcFixActionEvent({
      scope: SAMPLE_RESULT.scope,
      findings: SAMPLE_RESULT.findings.slice(0, 2),
      variant: "Z_TAKT_STRICT",
      environment: "DEV",
    });
    expect(event.kind).toBe("atc_fix");
    expect(event.explicit).toBe(true);
    expect(event.trkorr).toBe("E01K900142");
    expect(event.findings).toHaveLength(2);

    const rendered = formatSapAgentActionMessage(event);
    expect(rendered).toContain("[DEV] ATC [CTS E01K900142](sap://transport/E01K900142)");
    expect(rendered).toContain("Z_TAKT_STRICT");
    expect(rendered).toContain("P1 [CI_LOOP_SELECT] SELECT внутри LOOP (ZCL_ORDER_SERVICE:118)");
    expect(rendered).not.toContain("QAS");
  });

  it("describes, parses, restores, and opens ATC views in sapStore and UI model context", async () => {
    const trDesc = describeAtcView({ scopeKind: "transport", trkorr: "e01k900142" });
    expect(trDesc?.viewKey).toBe("atc:TR:E01K900142");
    expect(parseSapViewKey("atc:TR:E01K900142")).toEqual(trDesc);

    const pkgDesc = describeAtcView({ scopeKind: "package", packageName: "zpricing" });
    expect(pkgDesc?.viewKey).toBe("atc:DEVC:ZPRICING");
    expect(parseSapViewKey("atc:DEVC:ZPRICING")).toEqual(pkgDesc);

    const objDesc = describeAtcView({
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "zcl_order_service",
    });
    expect(objDesc?.viewKey).toBe("atc:CLAS:ZCL_ORDER_SERVICE");
    expect(parseSapViewKey("atc:CLAS:ZCL_ORDER_SERVICE")).toEqual(objDesc);

    const restored = await restoreSapViewFromDescriptor(stubClient(), "ws-1", trDesc!);
    expect(restored).toEqual({
      kind: "atc",
      scopeKind: "transport",
      trkorr: "E01K900142",
    });

    const store = createSapStore();
    const opened: string[] = [];
    const unsubscribe = store.getState().subscribeViewOpen(({ view }) => {
      opened.push(view.viewKey);
    });
    const view = store.getState().openAtc("ws-1", {
      scopeKind: "transport",
      trkorr: "E01K900142",
      variant: "Z_TAKT_STRICT",
      initialResult: SAMPLE_RESULT,
    });
    unsubscribe();
    expect(view?.kind).toBe("atc");
    expect(opened).toEqual(["atc:TR:E01K900142"]);

    const modelCtx = deriveSapUiModelContext({
      workspaceId: "ws-1",
      slice: store.getState().byWorkspaceId["ws-1"],
      activeViewDescriptor: trDesc,
    });
    expect(modelCtx?.activeSurface).toBe("view");
    expect(modelCtx?.transport).toBe("E01K900142");
  });

  it("builds strictly mutually exclusive sap.atc.check payloads for object, transport, and package", async () => {
    const objWithStrayTransport = buildAtcCheckRpcPayload({
      workspaceId: " ws-1 ",
      scopeKind: "object",
      objectType: " clas ",
      objectName: " zcl_demo_order ",
      trkorr: "D01K900100",
      packageName: "ZDEMO_PKG",
      checkVariant: "  DEFAULT  ",
      profileId: "   ",
    });
    expect(objWithStrayTransport).toEqual({
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
      checkVariant: "DEFAULT",
    });
    expect("trkorr" in objWithStrayTransport).toBe(false);
    expect("package" in objWithStrayTransport).toBe(false);
    expect("profileId" in objWithStrayTransport).toBe(false);

    const objWithEmptyTrkorr = buildAtcCheckRpcPayload({
      workspaceId: "ws-1",
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
      trkorr: "",
      checkVariant: "",
    });
    expect(objWithEmptyTrkorr).toEqual({
      workspaceId: "ws-1",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
    });
    expect("trkorr" in objWithEmptyTrkorr).toBe(false);
    expect("checkVariant" in objWithEmptyTrkorr).toBe(false);

    const transportPayload = buildAtcCheckRpcPayload({
      workspaceId: "ws-1",
      scopeKind: "transport",
      trkorr: " d01k900100 ",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
      packageName: "ZDEMO_PKG",
      profileId: " dev-100 ",
    });
    expect(transportPayload).toEqual({
      workspaceId: "ws-1",
      trkorr: "D01K900100",
      profileId: "dev-100",
    });
    expect("objectType" in transportPayload).toBe(false);
    expect("objectName" in transportPayload).toBe(false);
    expect("package" in transportPayload).toBe(false);

    const packagePayload = buildAtcCheckRpcPayload({
      workspaceId: "ws-1",
      scopeKind: "package",
      packageName: " zdemo_pkg ",
      trkorr: "D01K900100",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
    });
    expect(packagePayload).toEqual({
      workspaceId: "ws-1",
      package: "ZDEMO_PKG",
    });
    expect("trkorr" in packagePayload).toBe(false);
    expect("objectType" in packagePayload).toBe(false);
    expect("objectName" in packagePayload).toBe(false);

    const calls: Array<{ readonly method: string; readonly params: unknown }> = [];
    const client: Pick<SapApiClient, "request"> = {
      request: (async (method: string, params: unknown) => {
        calls.push({ method, params });
        return {
          summary: { p1: 0, p2: 0, p3: 0, total: 0 },
          variant: "DEFAULT",
          scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_DEMO_ORDER" },
          env: "DEV",
          findings: [],
        };
      }) as SapApiClient["request"],
    };

    const result = await requestAtcCheck(client, {
      workspaceId: "ws-1",
      scopeKind: "object",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
      trkorr: "D01K900100",
      packageName: "ZDEMO_PKG",
      checkVariant: "DEFAULT",
    });
    expect(calls).toEqual([
      {
        method: "sap.atc.check",
        params: {
          workspaceId: "ws-1",
          objectType: "CLAS",
          objectName: "ZCL_DEMO_ORDER",
          checkVariant: "DEFAULT",
        },
      },
    ]);
    expect(result.scope).toEqual({
      kind: "object",
      objectType: "CLAS",
      objectName: "ZCL_DEMO_ORDER",
    });
  });
});

describe("AtcChecksPane, AtcSummaryCard, SapViewSurfacePane, and BatchApprovalCard ATC rendering", () => {
  it("renders AtcChecksPane with variant selector, filters, blocking indicator, findings, snippets, and footer without thick left borders", () => {
    const html = renderToStaticMarkup(
      <AtcChecksPane
        autoRun={false}
        client={stubClient()}
        initialResult={SAMPLE_RESULT}
        initialVariant="Z_TAKT_STRICT"
        initialVariants={[
          { name: "Z_TAKT_STRICT", isDefault: true },
          { name: "DEFAULT", isDefault: false },
        ]}
        nav={stubNav()}
        profile={DEV_PROFILE}
        scopeKind="transport"
        trkorr="E01K900142"
        workspaceId="ws-1"
      />,
    );

    expect(html).toContain("ATC проверки");
    expect(html).not.toContain("\u0410\u0422\u0421");
    expect(html).toContain("Z_TAKT_STRICT");
    expect(html).toContain("Запустить");
    expect(html).toContain("E01K900142");
    expect(html).toContain("2× P1 блокируют");
    expect(html).toContain("ZCL_ORDER_SERVICE:118");
    expect(html).toContain("SELECT внутри LOOP (CI_LOOP_SELECT)");
    expect(html).toContain("Исправить с агентом");
    expect(html).toContain("Исправить");
    expect(html).toContain("Показаны 4 из 6 замечаний");
    expect(html).toContain("Показать все");
    // Hard visual invariants
    expect(html).not.toMatch(/border-l-[234]/);
    expect(html).not.toContain("QAS");
    expect(html).not.toContain("emerald");
    expect(html).not.toContain("amber");
    expect(html).not.toContain("rose");

    const expandedHtml = renderToStaticMarkup(
      <AtcChecksPane
        autoRun={false}
        client={stubClient()}
        initialResult={SAMPLE_RESULT}
        initialVariant="Z_TAKT_STRICT"
        initialVisibleCount={6}
        nav={stubNav()}
        profile={DEV_PROFILE}
        scopeKind="transport"
        trkorr="E01K900142"
        workspaceId="ws-1"
      />,
    );
    expect(expandedHtml).toContain("Код");
    expect(expandedHtml).not.toContain("Показать все");
  });

  it("renders compact AtcSummaryCard with pure DEV env badge (no mandant), top 3 findings, and Fix P1 CTA", () => {
    const html = renderToStaticMarkup(
      <AtcSummaryCard
        onFixP1={noop}
        onOpenAll={noop}
        onOpenFinding={noop}
        profile={{ system: "E01", client: "100", label: "DEV / 100" }}
        result={SAMPLE_RESULT}
      />,
    );

    expect(html).toContain("ATC");
    expect(html).toContain("E01K900142");
    expect(html).toContain('data-slot="sap-atc-summary-env">DEV<');
    expect(html).not.toContain("100");
    expect(html).toContain("ZCL_ORDER_SERVICE:118");
    expect(html).toContain("ZCL_ORDER_SERVICE:142");
    expect(html).toContain("Открыть все 6");
    expect(html).toContain("Исправить P1 (2)");
    expect(html).not.toMatch(/border-l-[234]/);
  });

  it("renders AtcChecksPane inside SapViewSurfacePane for atc view keys", () => {
    const html = renderToStaticMarkup(
      <SapViewSurfacePane
        client={stubClient()}
        nav={stubNav()}
        view={{
          kind: "atc",
          viewKey: "atc:TR:E01K900142",
          title: "ATC: E01K900142",
          scopeKind: "transport",
          trkorr: "E01K900142",
          variant: "Z_TAKT_STRICT",
          initialResult: SAMPLE_RESULT,
          autoRun: false,
          revision: 1,
        }}
        viewKey="atc:TR:E01K900142"
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain('data-slot="sap-atc-checks-pane"');
    expect(html).toContain("ZCL_ORDER_SERVICE:118");
  });

  it("renders AtcSummaryCard and ATC action button inside BatchApprovalCard when batch has ATC gate data", () => {
    const plan: Plan = {
      id: "batch-atc-1",
      kind: "batch",
      name: "sap_propose_publish_batch",
      state: "pending",
      preview: {
        atcGate: {
          mode: "block",
          status: "blocked",
          variant: "Z_TAKT_STRICT",
          env: "DEV",
          summary: {
            total: SAMPLE_RESULT.summary.total,
            p1: SAMPLE_RESULT.summary.p1,
            p2: SAMPLE_RESULT.summary.p2,
            p3: SAMPLE_RESULT.summary.p3,
          },
          findings: SAMPLE_RESULT.findings.map((finding) => ({
            priority: finding.priority,
            checkTitle: finding.checkTitle,
            message: finding.message,
            objectType: finding.objectType,
            objectName: finding.objectName,
            line: finding.line,
            column: finding.column,
            sapUri: finding.sapUri,
            suppressible: finding.suppressible,
            ...(finding.checkId ? { checkId: finding.checkId } : {}),
            ...(finding.snippet ? { snippet: finding.snippet } : {}),
          })),
          targets: [{ kind: "transport", trkorr: "E01K900142" }],
        },
      },
      steps: [
        {
          index: 0,
          name: "sap_write_source",
          target: { type: "CLAS", name: "ZCL_ORDER_SERVICE" },
          transport: "E01K900142",
          state: "pending",
          syntaxMode: "verified_at_preflight",
        },
      ],
    };

    const gate = extractBatchAtcGateResult(plan);
    expect(gate?.status).toBe("blocked");
    expect(gate?.result.summary.p1).toBe(2);

    const html = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        onCheckedChange={noop}
        onCloseBatch={noop}
        onConfirm={noop}
        onDiff={noop}
        onFixAtcP1={noop}
        onInspect={noop}
        onOpenAtc={noop}
        onPrepareRemaining={noop}
        onResolve={noop}
        onStartReject={noop}
        plan={plan}
        profile={DEV_PROFILE}
        proof={null}
      />,
    );
    expect(html).toContain('data-slot="sap-atc-summary-card"');
    expect(html).toContain('data-slot="sap-batch-open-atc"');
    expect(html).toContain("Исправить P1 (2)");
  });

  it("exposes SapObjectActionMenu trigger without crashing when onRunAtc is passed", () => {
    const html = renderToStaticMarkup(
      <SapObjectActionMenu
        groups={[]}
        objectType="CLAS"
        onRunAtc={noop}
        title="ZCL_ORDER_SERVICE"
      />,
    );
    expect(html).toContain('data-slot="sap-object-action-menu-trigger"');
  });

  it("renders AtcChecksPane body with relative overlay container and without skeleton fallback", () => {
    const html = renderToStaticMarkup(
      <AtcChecksPane
        autoRun={false}
        client={stubClient()}
        initialResult={SAMPLE_RESULT}
        initialVariant="Z_TAKT_STRICT"
        nav={stubNav()}
        profile={DEV_PROFILE}
        scopeKind="transport"
        trkorr="E01K900142"
        workspaceId="ws-1"
      />,
    );
    expect(html).toContain("relative min-h-0 flex-1 overflow-y-auto");
    expect(html).toContain('data-slot="sap-atc-run-button"');
    expect(html).toContain('data-slot="sap-atc-findings-list"');
    expect(html).not.toContain('data-slot="sap-skeleton"');
  });

  it("extracts threshold, action, and violatingFindings from batch ATC gate and passes them to AtcSummaryCard", () => {
    const p2Finding = SAMPLE_RESULT.findings.find((item) => item.priority === "P2")!;
    const plan: Plan = {
      id: "batch-atc-p2",
      kind: "batch",
      name: "sap_propose_publish_batch",
      state: "pending",
      preview: {
        atcGate: {
          mode: "block",
          threshold: "p2",
          action: "block",
          status: "blocked",
          variant: "DEFAULT",
          env: "DEV",
          summary: { total: 1, p1: 0, p2: 1, p3: 0 },
          violatingFindings: [
            {
              priority: p2Finding.priority,
              checkTitle: p2Finding.checkTitle,
              message: p2Finding.message,
              objectType: p2Finding.objectType,
              objectName: p2Finding.objectName,
              line: p2Finding.line,
              column: p2Finding.column,
              sapUri: p2Finding.sapUri,
              suppressible: p2Finding.suppressible,
            },
          ],
          targets: [{ kind: "transport", trkorr: "E01K900142" }],
        },
      },
      steps: [],
    };

    const gate = extractBatchAtcGateResult(plan);
    expect(gate?.threshold).toBe("p2");
    expect(gate?.action).toBe("block");
    expect(gate?.violatingFindings).toHaveLength(1);
    expect(gate?.violatingFindings?.[0]?.priority).toBe("P2");
    expect(gate?.result.findings).toHaveLength(1);

    const cardHtml = renderToStaticMarkup(
      <AtcSummaryCard
        onFixP1={noop}
        profile={DEV_PROFILE}
        result={gate!.result}
        threshold={gate?.threshold}
        violatingFindings={gate?.violatingFindings}
      />,
    );
    expect(cardHtml).toContain("Исправить P1–P2 (1)");

    // Threshold p2 without explicit violatingFindings also labels CTA as P1–P2
    const thresholdOnlyHtml = renderToStaticMarkup(
      <AtcSummaryCard onFixP1={noop} profile={DEV_PROFILE} result={SAMPLE_RESULT} threshold="p2" />,
    );
    expect(thresholdOnlyHtml).toContain("Исправить P1–P2 (5)");
  });

  it("MR-10A: renders AtcChecksPane with unified subheader, pending labels, and flat AtcSummaryCard without rounded-xl", () => {
    const paneHtml = renderToStaticMarkup(
      <AtcChecksPane
        autoRun={false}
        client={stubClient()}
        initialResult={SAMPLE_RESULT}
        initialVariant="Z_TAKT_STRICT"
        nav={stubNav()}
        profile={DEV_PROFILE}
        scopeKind="transport"
        trkorr="E01K900142"
        workspaceId="ws-atc-flat"
      />,
    );
    expect(paneHtml).toContain("data-surface-subheader");
    expect(paneHtml).toContain("Проверяем…");
    expect(paneHtml).toContain("Отправка…");
    expect(paneHtml).not.toContain("rounded-xl");
    expect(paneHtml).not.toMatch(
      /border-l-[234]|(?:emerald|amber|rose|green|red|yellow)-\d{2,3}|\bQAS\b/,
    );

    const cardHtml = renderToStaticMarkup(
      <AtcSummaryCard
        busy
        onFixP1={noop}
        onOpenAll={noop}
        profile={DEV_PROFILE}
        result={SAMPLE_RESULT}
      />,
    );
    expect(cardHtml).toContain("rounded-[var(--control-radius)]");
    expect(cardHtml).not.toContain("rounded-xl");
    expect(cardHtml).toContain('aria-busy="true"');
    expect(cardHtml).toContain("Отправка…");
  });
});
