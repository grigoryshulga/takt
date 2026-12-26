import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapAtcFinding, SapPostAtcResult, SapPostAtcStatus } from "../core/sapRpcTypes";
import { AtcSummaryCard } from "./AtcSummaryCard";
import { PostAtcSummaryCard } from "./PostAtcSummaryCard";
import {
  formatAtcDisplayEnv,
  formatBlockedByPostAtcMessage,
  isPostAtcSkippedWithoutTargets,
  formatPostAtcErrorMessage,
  postAtcToCheckResult,
  resolvePostAtcTargetLabel,
  resolvePostAtcTransport,
  selectPostAtcActionableFindings,
} from "./atcModel";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const FINDINGS: readonly SapAtcFinding[] = [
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
    suppressible: true,
  },
  {
    priority: "P1",
    checkTitle: "CI_SUBRC",
    message: "Нет проверки SY-SUBRC",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 142,
    column: 2,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P2",
    checkTitle: "CI_EXCEPTION",
    message: "Не перехвачено исключение",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    line: 84,
    column: 2,
    sapUri: "",
    suppressible: true,
  },
  {
    priority: "P3",
    checkTitle: "CI_ABAPDOC",
    message: "Отсутствует ABAP Doc",
    objectType: "INTF",
    objectName: "ZIF_PRICING_ENGINE",
    line: 19,
    column: 2,
    sapUri: "",
    suppressible: false,
  },
];

function makePostAtc(overrides: Partial<SapPostAtcResult> = {}): SapPostAtcResult {
  return {
    status: "warning",
    threshold: "p1",
    action: "warn",
    summary: { p1: 2, p2: 1, p3: 1, total: 4 },
    violatingSummary: { p1: 2, p2: 0, p3: 0, total: 2 },
    violatingCount: 2,
    variant: "Z_TAKT_STRICT",
    scope: { kind: "transport", trkorr: "DEVK900184" },
    env: "DEV",
    findings: FINDINGS,
    ...overrides,
  };
}

function renderSummary(
  overrides: Partial<SapPostAtcResult> = {},
  options: { readonly retry?: boolean } = {},
): string {
  const postAtc = makePostAtc(overrides);
  return renderToStaticMarkup(
    <PostAtcSummaryCard
      onFixWithAgent={() => {}}
      onRetryExternal={options.retry === false ? undefined : () => {}}
      postAtc={postAtc}
      profile={{ system: "DEV", client: "100", label: "DEV" }}
      pr={{ id: "pr-1", number: 2, workspaceId: "ws-1", profileId: "dev" }}
      source="pr"
      workspaceId="ws-1"
    />,
  );
}

describe("post-publish ATC summary UI", () => {
  it("renders every post-ATC lifecycle status with the required texts and actions", () => {
    const pending = renderSummary({ status: "pending", findings: [] });
    expect(pending).toContain("Проверяем ATC после публикации…");
    expect(pending).toContain("sap-spinner");
    expect(pending).not.toContain("Повторить ATC");

    const running = renderSummary({ status: "running", findings: [] });
    expect(running).toContain("Проверяем ATC после публикации…");

    const passed = renderSummary({
      status: "passed",
      threshold: "p2",
      summary: { p1: 0, p2: 0, p3: 1, total: 1 },
      violatingSummary: { p1: 0, p2: 0, p3: 0, total: 0 },
      violatingCount: 0,
      findings: [FINDINGS[3]!],
    });
    expect(passed).toContain("ATC пройдена");
    expect(passed).toContain("Ниже порога P1–P2");
    expect(passed).toContain("Повторить ATC");
    expect(passed).toContain("text-muted-foreground");
    expect(passed).not.toContain("Исправить с агентом");
    expect(passed).not.toContain("Открыть все");

    const warning = renderSummary();
    expect(warning).toContain("ATC: есть замечания");
    expect(warning).toContain("Не блокирует дальнейшую работу");
    expect(warning).toContain("Открыть все 4");
    expect(warning).toContain("Исправить с агентом (2)");
    expect(warning).toContain("Повторить ATC");
    expect(warning).toContain('data-slot="sap-live-status"');
    expect(warning).toContain("ZCL_ORDER_SERVICE:118");
    expect(warning).toContain("SELECT внутри LOOP");
    expect(warning).not.toContain("ZIF_PRICING_ENGINE:19");
    expect(warning).toContain("line-clamp-2");
    expect(warning).toContain("text-error-foreground");
    expect(warning).toContain("text-warning-foreground");
    expect(warning).not.toContain("Код уже в SAP");

    const actionRequired = renderSummary({
      status: "action_required",
      action: "block",
      violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
      violatingCount: 3,
    });
    expect(actionRequired).toContain("Требует исправления ATC");
    expect(actionRequired).toContain("2 P1");
    expect(actionRequired).toContain("1 P2");
    expect(actionRequired).toContain("Исправить с агентом (3)");
    expect(actionRequired).toContain(
      "Код уже в SAP. Исправьте замечания и опубликуйте снова в этот же PR — до этого дочерние PR и новые публикации по этим объектам заблокированы.",
    );
    expect(actionRequired).toContain('data-slot="sap-atc-summary-fix" data-variant="default"');

    const error = renderSummary({
      status: "error",
      errorCode: "SAP_ATC_UNAVAILABLE",
      error: "Remote ATC is not available",
    });
    expect(error).toContain("Не удалось выполнить ATC после публикации");
    expect(error).toContain("ATC временно недоступна в SAP.");
    expect(error).toContain("Публикация завершена, проверку можно повторить.");
    expect(error).toContain("Повторить ATC");

    const skippedWithTargets = renderSummary({ status: "skipped", findings: [] });
    expect(skippedWithTargets).toContain("ATC не запускалась");
    expect(skippedWithTargets).toContain("Проверить ATC");

    const skippedWithoutTargets = renderToStaticMarkup(
      <PostAtcSummaryCard
        postAtc={makePostAtc({
          status: "skipped",
          findings: [],
          targets: [],
          scope: { kind: "object" },
          targetLabel: undefined,
        })}
        source="publication"
        entryId="entry-1"
        workspaceId="ws-1"
      />,
    );
    expect(skippedWithoutTargets).toBe("");
  });

  it("renders compact 1-of-1 fix label, top three findings, and flat embedded layout", () => {
    const html = renderSummary({
      status: "warning",
      violatingCount: 1,
      violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
      findings: FINDINGS,
    });
    expect(html).toContain("Исправить с агентом");
    expect(html).not.toContain("Исправить с агентом (1)");
    expect(html.match(/data-slot="sap-atc-summary-row"/g)).toHaveLength(3);
    expect(html).not.toContain("ZIF_PRICING_ENGINE:19");
    expect(html).toContain("flex-wrap");
    expect(html).toContain("divide-y");
    expect(html).not.toContain("border-border/70 bg-card");
  });

  it("uses publication objects target for $TMP and never leaks $TMP", () => {
    const tmp = renderSummary({
      scope: { kind: "transport", trkorr: "$TMP" },
      targetLabel: "$TMP",
    });
    expect(tmp).toContain("Объекты публикации");
    expect(tmp).not.toContain("$TMP");
    expect(tmp).toContain("Открыть все 4");

    expect(resolvePostAtcTransport(makePostAtc())).toBe("DEVK900184");
    expect(
      resolvePostAtcTransport(makePostAtc({ scope: { kind: "transport", trkorr: "$TMP" } })),
    ).toBeUndefined();
    expect(
      resolvePostAtcTargetLabel(makePostAtc({ scope: { kind: "transport", trkorr: "$TMP" } })),
    ).toBe("Объекты публикации");
  });

  it("renders AtcSummaryCard directly without post-ATC lifecycle and normalizes PROD to PRD", () => {
    expect(formatAtcDisplayEnv("PROD")).toBe("PRD");
    expect(formatAtcDisplayEnv("PRD")).toBe("PRD");
    expect(formatAtcDisplayEnv("TEST")).toBe("TEST");
    expect(formatAtcDisplayEnv("DEV")).toBe("DEV");
    const html = renderToStaticMarkup(
      <AtcSummaryCard
        onOpenAll={() => {}}
        onOpenFinding={() => {}}
        profile={{ system: "DEV", client: "100", label: "DEV" }}
        result={postAtcToCheckResult(makePostAtc())}
      />,
    );
    expect(html).toContain("ATC");
    expect(html).toContain("DEVK900184");
    expect(html).toContain(">DEV<");
    expect(html).toContain("2 P1");
    expect(html).toContain("1 P2");
    expect(html).toContain("ZCL_ORDER_SERVICE:118");
    expect(html).toContain("SELECT внутри LOOP");
    expect(html).toContain("Открыть все 4");
    expect(html).not.toContain("Исправить P1");
    expect(html).toContain("flex-wrap");
    expect(html).not.toContain("rounded-[var(--control-radius)]");
  });

  it("omits dead retry actions without a retry path and disables the quiet-row probe", () => {
    const passedWithoutRetry = renderSummary({ status: "passed", findings: [] }, { retry: false });
    expect(passedWithoutRetry).not.toContain('data-slot="sap-atc-summary-retry"');
    expect(passedWithoutRetry).not.toContain("Повторить ATC");

    const warningWithoutRetry = renderSummary({ status: "warning" }, { retry: false });
    expect(warningWithoutRetry).not.toContain("Повторить ATC");

    const quietWithoutHandler = renderToStaticMarkup(
      <PostAtcSummaryCard
        postAtc={undefined}
        profile={{ system: "DEV", client: "100", label: "DEV" }}
        pr={{ id: "pr-1", number: 2, workspaceId: "ws-1", profileId: "dev" }}
        showEmptyRow
        source="pr"
        workspaceId="ws-1"
      />,
    );
    expect(quietWithoutHandler).toContain("ATC не запускалась");
    expect(quietWithoutHandler).toContain("Проверить ATC");
    expect(quietWithoutHandler).toMatch(/data-slot="sap-atc-summary-retry"[^>]*disabled=""/);
  });

  it("shows inline open-all only when hidden findings exist and exposes a live status region", () => {
    const overflow = renderSummary({
      status: "warning",
      findings: FINDINGS,
      scope: { kind: "transport", trkorr: "$TMP" },
      targetLabel: undefined,
    });
    expect(overflow).toContain('data-slot="sap-atc-summary-open-all"');
    expect(overflow).toContain("Открыть все 4");
    expect(overflow).toContain('role="status"');
    expect(overflow).toContain('aria-live="polite"');
    expect(overflow).toContain('data-slot="sap-live-status"');

    const noOverflow = renderSummary({
      status: "warning",
      violatingCount: 1,
      violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
      summary: { p1: 2, p2: 0, p3: 0, total: 2 },
      findings: FINDINGS.slice(0, 2),
      scope: { kind: "transport", trkorr: "$TMP" },
      targetLabel: undefined,
    });
    expect(noOverflow).not.toContain('data-slot="sap-atc-summary-open-all"');
    expect(noOverflow).not.toContain("Открыть все");

    const transportWithoutWorkspace = renderToStaticMarkup(
      <PostAtcSummaryCard
        postAtc={makePostAtc({ findings: FINDINGS })}
        profile={{ system: "DEV", client: "100", label: "DEV" }}
        source="embedded"
      />,
    );
    expect(transportWithoutWorkspace).toContain("DEVK900184");
    expect(transportWithoutWorkspace).toContain("Открыть все 4");
  });

  it("selects actionable findings, formats blocked messages, and parses ATC errors", () => {
    expect(
      selectPostAtcActionableFindings(makePostAtc({ threshold: "p1", violatingCount: 2 })).map(
        (f) => f.priority,
      ),
    ).toEqual(["P1", "P1"]);
    expect(
      selectPostAtcActionableFindings(makePostAtc({ threshold: "p2", violatingCount: 3 })).map(
        (f) => f.priority,
      ),
    ).toEqual(["P1", "P1", "P2"]);
    expect(
      selectPostAtcActionableFindings(makePostAtc({ threshold: "p3", violatingCount: 4 })),
    ).toHaveLength(4);

    expect(
      formatBlockedByPostAtcMessage({
        prNumber: 3,
        summary: { p1: 2, p2: 1, p3: 0, total: 3 },
        violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
      }),
    ).toBe("Сначала исправьте замечания ATC в PR #3: 2 P1 · 1 P2");
    expect(
      formatBlockedByPostAtcMessage(
        {
          prNumber: 3,
          summary: { p1: 2, p2: 1, p3: 0, total: 3 },
          violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
        },
        "child",
      ),
    ).toBe("Ждёт исправления ATC в PR #3: 2 P1 · 1 P2");

    expect(formatPostAtcErrorMessage({ errorCode: "SAP_ATC_UNAVAILABLE" }).reason).toBe(
      "ATC временно недоступна в SAP.",
    );
    expect(formatPostAtcErrorMessage({ error: "First line\nSecond line" }).reason).toBe(
      "First line",
    );

    const statusList: readonly SapPostAtcStatus[] = [
      "pending",
      "running",
      "passed",
      "warning",
      "action_required",
      "error",
      "skipped",
    ];
    for (const status of statusList) {
      expect(() => renderSummary({ status })).not.toThrow();
    }
  });
});

it("does not treat package labels or $TMP as transport targets", () => {
  for (const kind of ["object", "package"] as const) {
    expect(
      resolvePostAtcTransport(makePostAtc({ scope: { kind }, targetLabel: "ZORDER" })),
    ).toBeUndefined();
  }
  expect(
    isPostAtcSkippedWithoutTargets(
      makePostAtc({ status: "skipped", scope: { kind: "transport", trkorr: "$TMP" }, targets: [] }),
    ),
  ).toBe(true);
});
