import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import type {
  SapAtcFinding,
  SapPostAtcResult,
  SapPublicationHistoryEntry,
  SapPublicationsHistoryResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { PublicationsHistorySection } from "../worktree/PublicationsHistorySection";
import { BatchApprovalCard } from "../worktree/BatchApprovalCard";
import { PrPendingCard } from "../worktree/PrPendingCard";
import { SapPrChatAnchorCard } from "./SapPrChatAnchorCard";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrRowProgressPill } from "./SapPrProgressPills";
import { formatCheckDisplayName, isLegacyAtcPrCheck, summarizePrChecks } from "./sapPrFormatting";

const noop = () => {};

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
    summary: { p1: 1, p2: 2, p3: 1, total: 4 },
    violatingSummary: { p1: 1, p2: 0, p3: 0, total: 1 },
    violatingCount: 1,
    variant: "Z_TAKT_STRICT",
    scope: { kind: "transport", trkorr: "DEVK900184" },
    env: "DEV",
    findings: FINDINGS,
    ...overrides,
  };
}

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-id-2",
    number: 2,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Добавить проверку sy-subrc",
    state: "merged",
    resolvedTransport: "DEVK900184",
    additions: 42,
    deletions: 8,
    createdAt: "2026-12-16T08:10:00.000Z",
    updatedAt: "2026-12-16T08:24:00.000Z",
    commits: [],
    ...overrides,
  };
}

function makeHistoryEntry(
  overrides: Partial<SapPublicationHistoryEntry> = {},
): SapPublicationHistoryEntry {
  return {
    id: "entry-1",
    kind: "operation",
    status: "published",
    timestamp: "2026-12-16T09:00:00.000Z",
    title: "Публикация ZCL_ORDER_SERVICE",
    description: "DEVK900184",
    operation: "sap_publish",
    objectType: "CLAS",
    objectName: "ZCL_ORDER_SERVICE",
    method: null,
    blocks: [],
    transport: "DEVK900184",
    task: null,
    localPath: null,
    diffPlanId: null,
    diffAvailable: false,
    diffStats: null,
    errorMessage: null,
    steps: [],
    ...overrides,
  };
}

function makeHistory(entries: readonly SapPublicationHistoryEntry[]): SapPublicationsHistoryResult {
  return {
    workspaceId: "ws-1",
    worktreeName: "wt",
    branch: "feat",
    system: "DEV",
    client: "100",
    summary: {
      publishedCount: entries.length,
      errorCount: 0,
      rejectedCount: 0,
      objectCount: 0,
      objects: [],
      transports: [],
      markdown: "",
    },
    entries,
  };
}

describe("pre-publish ATC cleanup", () => {
  it("filters legacy atc_gate/atc checks from summaries and renames them for legacy display", () => {
    const checks = [
      { kind: "atc_gate", status: "failure" as const, required: true },
      { kind: "atc", status: "action-required" as const },
      { kind: "syntax", status: "success" as const },
    ];
    expect(checks.filter(isLegacyAtcPrCheck)).toHaveLength(2);
    const summary = summarizePrChecks(checks);
    expect(summary.total).toBe(1);
    expect(summary.completed).toBe(1);
    expect(summary.failed).toEqual([]);
    expect(summary.hasActive).toBe(false);
    expect(formatCheckDisplayName({ kind: "atc_gate", status: "success" })).toBe(
      "ATC после публикации",
    );
    expect(formatCheckDisplayName({ kind: "atc", status: "success" })).toBe("ATC после публикации");

    const bannerHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onRecheck={noop}
        pr={makePr({
          state: "open",
          checks: [
            { kind: "atc_gate", status: "failure", summary: "legacy" },
            { kind: "atc", status: "running" },
            { kind: "syntax", status: "success" },
          ],
        })}
      />,
    );
    expect(bannerHtml).not.toContain("ATC Gate");
    expect(bannerHtml).not.toContain("ATC после публикации");
    expect(bannerHtml).not.toContain("Не пройдена");
    expect(bannerHtml).not.toContain("Проверки выполняются");

    const pillHtml = renderToStaticMarkup(
      <SapPrRowProgressPill
        pr={makePr({
          state: "open",
          checks: [{ kind: "atc_gate", status: "failure" }],
        })}
      />,
    );
    expect(pillHtml).toContain("Открыт");
    expect(pillHtml).not.toContain("Ошибки проверок");

    const pendingHtml = renderToStaticMarkup(
      <PrPendingCard
        onOpenDiff={noop}
        onOpenPr={noop}
        pr={makePr({ checks: [{ kind: "atc_gate", status: "failure" }] })}
      />,
    );
    expect(pendingHtml).not.toContain("Ошибки проверок");
  });
});

describe("post-publish ATC in PR detail and chat card", () => {
  it("renders merged DEV post-ATC strip for passed, warning, action_required, error, pending, and missing postATC", () => {
    const passed = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          postAtc: makePostAtc({
            status: "passed",
            threshold: "p2",
            summary: { p1: 0, p2: 0, p3: 0, total: 0 },
            violatingSummary: { p1: 0, p2: 0, p3: 0, total: 0 },
            violatingCount: 0,
            findings: [],
          }),
        })}
      />,
    );
    expect(passed).toContain('data-banner-kind="post-atc"');
    expect(passed).toContain("bg-muted/20");
    expect(passed).toContain("ATC пройдена");
    expect(passed).toContain("DEVK900184");
    expect(passed).toContain("Повторить ATC");

    const warning = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onFixPostAtcWithAgent={noop}
        pr={makePr({ postAtc: makePostAtc() })}
      />,
    );
    expect(warning).toContain("ATC: есть замечания");
    expect(warning).toContain("Не блокирует дальнейшую работу");
    expect(warning).toContain("Открыть все 4");
    expect(warning).toContain("Исправить с агентом");
    expect(warning).toContain("bg-warning/8 dark:bg-warning/16");

    const actionRequired = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onFixPostAtcWithAgent={noop}
        pr={makePr({
          postAtc: makePostAtc({
            status: "action_required",
            action: "block",
            violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
            violatingCount: 3,
          }),
        })}
      />,
    );
    expect(actionRequired).toContain("Требует исправления ATC");
    expect(actionRequired).toContain("Исправить с агентом (3)");
    expect(actionRequired).toContain("bg-error/8 dark:bg-error/16");
    expect(actionRequired).toContain(
      "Код уже в SAP. Исправьте замечания и опубликуйте снова в этот же PR",
    );

    const error = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          postAtc: makePostAtc({ status: "error", errorCode: "SAP_ATC_UNAVAILABLE" }),
        })}
      />,
    );
    expect(error).toContain("Не удалось выполнить ATC после публикации");
    expect(error).toContain("ATC временно недоступна в SAP.");
    expect(error).toContain("Публикация завершена, проверку можно повторить.");
    expect(error).toContain("Повторить ATC");

    const pending = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({ postAtc: makePostAtc({ status: "running", findings: [] }) })}
      />,
    );
    expect(pending).toContain("Проверяем ATC после публикации…");
    expect(pending).toContain("bg-muted/25");

    const noPostAtc = renderToStaticMarkup(<SapPrMergeStatusBanner pr={makePr()} />);
    expect(noPostAtc).toContain("ATC не запускалась");
    expect(noPostAtc).toContain("Проверить ATC");

    const tmp = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          resolvedTransport: undefined,
          postAtc: makePostAtc({ scope: { kind: "transport", trkorr: "$TMP" } }),
        })}
      />,
    );
    expect(tmp).toContain("Объекты публикации");
    expect(tmp).not.toContain("$TMP");

    const testEnv = renderToStaticMarkup(
      <SapPrMergeStatusBanner pr={makePr({ baseEnv: "TEST", postAtc: makePostAtc() })} />,
    );
    expect(testEnv).not.toContain('data-banner-kind="post-atc"');

    const openFollowUp = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          postAtc: makePostAtc({ status: "action_required", action: "block" }),
        })}
      />,
    );
    expect(openFollowUp).toContain('data-banner-kind="post-atc"');
    expect(openFollowUp).toContain("Требует исправления ATC");
  });

  it("shows compact status line in chat card without new buttons or ABAP object names", () => {
    const warning = renderToStaticMarkup(
      <SapPrChatAnchorCard onOpenPr={noop} pr={makePr({ postAtc: makePostAtc() })} />,
    );
    expect(warning).toContain('data-slot="sap-pr-post-atc-status"');
    expect(warning).toContain("ATC: есть замечания · 1 P1 · 2 P2 · 1 P3");
    expect(warning.match(/<button/g)).toHaveLength(1);
    expect(warning).not.toContain("ZCL_ORDER_SERVICE");
    expect(warning).not.toContain("ZIF_PRICING_ENGINE");

    const actionRequired = renderToStaticMarkup(
      <SapPrChatAnchorCard
        pr={makePr({
          postAtc: makePostAtc({
            status: "action_required",
            action: "block",
            violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
          }),
        })}
      />,
    );
    expect(actionRequired).toContain("Требует исправления ATC · 1 P1 · 2 P2 · 1 P3");

    const passed = renderToStaticMarkup(
      <SapPrChatAnchorCard pr={makePr({ postAtc: makePostAtc({ status: "passed" }) })} />,
    );
    expect(passed).toContain("ATC пройдена");

    const pending = renderToStaticMarkup(
      <SapPrChatAnchorCard pr={makePr({ postAtc: makePostAtc({ status: "pending" }) })} />,
    );
    expect(pending).toContain("Проверяем ATC…");
    expect(pending).toContain("sap-spinner");

    const error = renderToStaticMarkup(
      <SapPrChatAnchorCard pr={makePr({ postAtc: makePostAtc({ status: "error" }) })} />,
    );
    expect(error).toContain("ATC: ошибка проверки");

    const without = renderToStaticMarkup(<SapPrChatAnchorCard pr={makePr()} />);
    expect(without).not.toContain('data-slot="sap-pr-post-atc-status"');
  });
});

describe("post-ATC blockers in child PR, pending PR, pending batch, and history", () => {
  it("renders stack-blocked banner and disables publish for child PR blocked by post-ATC", () => {
    const html = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onMerge={noop}
        onOpenParentPr={noop}
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "job-merge-2",
            state: "failed",
            phase: "executing",
            completedSteps: 0,
            totalSteps: 5,
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00.000Z",
            recordedSteps: [],
            outcome: "zero_mutations",
          },
          blockedByPostAtc: {
            prId: "pr-1",
            prNumber: 1,
            title: "Родительский PR",
            summary: { p1: 2, p2: 1, p3: 0, total: 3 },
            violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
            status: "action_required",
          },
        })}
      />,
    );
    expect(html).toContain('data-banner-kind="stack-blocked"');
    expect(html).toContain("Ждёт исправления ATC в PR #1: 2 P1 · 1 P2");
    expect(html).toContain("Открыть PR #1");
    expect(html).toContain("bg-error/8");
    expect(html).toContain("Заблокировано ATC из PR #1");
    expect(html).toContain("Опубликовать в SAP");
    expect(html).toMatch(/data-slot="sap-button"[^>]*disabled=""/);
  });

  it("renders blocked notice/badge in PrPendingCard and BatchApprovalCard with disabled confirm", () => {
    const blocker = {
      prId: "pr-1",
      prNumber: 1,
      title: "Родительский PR",
      summary: { p1: 2, p2: 1, p3: 0, total: 3 },
      violatingSummary: { p1: 2, p2: 1, p3: 0, total: 3 },
      status: "action_required" as const,
    };
    const pending = renderToStaticMarkup(
      <PrPendingCard
        onOpenBlockedPr={noop}
        onOpenDiff={noop}
        onOpenPr={noop}
        pr={makePr({ state: "open", blockedByPostAtc: blocker })}
      />,
    );
    expect(pending).toContain("Ждёт исправления ATC в #1");
    expect(pending).toContain("Сначала исправьте замечания ATC в PR #1: 2 P1 · 1 P2");
    expect(pending).toContain("Открыть PR #1");
    expect(pending).toContain("bg-error/8");

    const batch = renderToStaticMarkup(
      <BatchApprovalCard
        busy={false}
        checked={false}
        onCheckedChange={noop}
        onCloseBatch={noop}
        onConfirm={noop}
        onDiff={noop}
        onInspect={noop}
        onOpenBlockedPr={noop}
        onPrepareRemaining={noop}
        onResolve={noop}
        onStartReject={noop}
        plan={{
          id: "batch-blocked",
          kind: "batch",
          name: "sap_propose_publish_batch",
          state: "pending",
          preview: {},
          blockedByPostAtc: blocker,
          steps: [],
        }}
        profile={{ system: "DEV", client: "100", label: "DEV" }}
        proof={null}
      />,
    );
    expect(batch).toContain("Сначала исправьте замечания ATC в PR #1: 2 P1 · 1 P2");
    expect(batch).toContain("Открыть PR #1");
    expect(batch).toContain("Заблокировано ATC из PR #1");
    expect(batch).toMatch(/title="Заблокировано ATC из PR #1"/);
    expect(batch).toMatch(/disabled=""/);
  });

  it("renders embedded post-ATC section or quiet row in PublicationsHistorySection", () => {
    const nav = {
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
    const withPostAtc = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={makeHistory([
          makeHistoryEntry({
            postAtc: makePostAtc({ status: "action_required", action: "block" }),
          }),
        ])}
        nav={nav}
        onOpenDiff={noop}
        view="confirmed"
      />,
    );
    expect(withPostAtc).toContain('data-slot="sap-publication-post-atc"');
    expect(withPostAtc).toContain("border-border/50 border-t pt-2");
    expect(withPostAtc).toContain("Требует исправления ATC");
    expect(withPostAtc).toContain("Открыть все 4");
    expect(withPostAtc).toContain("Исправить с агентом");

    const withoutPostAtc = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={makeHistory([makeHistoryEntry()])}
        nav={nav}
        onOpenDiff={noop}
        view="confirmed"
      />,
    );
    expect(withoutPostAtc).toContain("ATC не запускалась");
    expect(withoutPostAtc).toContain("Проверить ATC");

    const skippedWithoutTargets = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={makeHistory([
          makeHistoryEntry({
            postAtc: makePostAtc({
              status: "skipped",
              findings: [],
              targets: [],
              scope: { kind: "object" },
            }),
          }),
        ])}
        nav={nav}
        onOpenDiff={noop}
        view="confirmed"
      />,
    );
    expect(skippedWithoutTargets).not.toContain('data-slot="sap-publication-post-atc"');

    const summaryView = renderToStaticMarkup(
      <PublicationsHistorySection
        filter=""
        history={makeHistory([makeHistoryEntry({ postAtc: makePostAtc() })])}
        nav={nav}
        onOpenDiff={noop}
        view="summary"
      />,
    );
    expect(summaryView).not.toContain('data-slot="sap-publication-post-atc"');
  });
});
