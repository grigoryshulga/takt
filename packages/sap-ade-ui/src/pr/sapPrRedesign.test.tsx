import { cloneElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapPrStepsView,
  SapPullRequest,
  SapUnitRunResult,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { SapHostProvider } from "../host/SapHostContext";
import { createTestSapHost } from "../host/testHost.test-util";
import { SapPrAtcTab } from "./SapPrAtcTab";
import { SapPrCodeTab, normalizeSapDiffFileKey } from "./SapPrCodeTab";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { SapPrStepsTab } from "./SapPrStepsTab";
import { SapPrTestsTab } from "./SapPrTestsTab";
import { SapPrWorkspace } from "./SapPrWorkspace";
import {
  FORBIDDEN_MIDDOT,
  RAW_TAILWIND_COLORS,
  SAMPLE_DIFF,
  SAMPLE_PATCH,
  THICK_LEFT_BORDER,
  makePr,
  noop,
  renderWithHost,
  renderWithLiveStore,
} from "./prTestFixtures.test-util";
import { deriveEffectiveAtcResult } from "./sapPrDataModel";
import {
  cleanProfileLabel,
  formatCheckStatusLabel,
  formatChecksOverallLabel,
  formatVisiblePrAuthor,
  summarizePrChecks,
} from "./sapPrFormatting";
import {
  filterSapPrSteps,
  findDiffFilePathForStep,
  formatStepDetailItem,
  formatStepOperationLabel,
} from "./sapPrStepModel";

const P2_FINDINGS: readonly SapAtcFinding[] = Array.from({ length: 7 }, (_, i) => ({
  priority: "P2" as const,
  checkTitle: i < 4 ? "CI_SCREEN_DELETE" : "CI_NOFIELD",
  checkId: i < 4 ? "CI_SCREEN_DELETE" : "CI_NOFIELD",
  message: i < 4 ? "Запись/удаление экрана" : "В WHERE-условии нет первого поля индекса",
  objectType: "CLAS",
  objectName: i < 4 ? "LORDER_U01" : "ZCL_ORDER_TASKS",
  line: 100 + i * 10,
  column: 2,
  sapUri: "",
  snippet: "SELECT * FROM ztable.",
  suppressible: true,
}));

const PR99_STEPS: SapPrStepsView = {
  headCommitOid: "ad82de21111111",
  completeness: "complete",
  plan: [
    {
      index: 1,
      operation: "create_domain",
      action: "create",
      objectType: "DOMA",
      objectName: "ZORDER_STATUS",
      commitOid: "ad82de21111111",
    },
    {
      index: 2,
      operation: "update_structure",
      action: "update",
      objectType: "STRUCTURE",
      objectName: "ZORDER_ITEM",
      commitOid: "ad82de21111111",
      details: [
        { kind: "field", action: "add", name: "STATUS" },
        { kind: "field", action: "modify", name: "QUANTITY" },
        { kind: "field", action: "remove", name: "LEGACY_FLAG" },
      ],
    },
    {
      index: 3,
      operation: "delete_program",
      action: "delete",
      objectType: "PROG",
      objectName: "ZOLD_ORDER_IMPORT",
      path: "src/zcl_billing_sync.clas.abap",
      commitOid: "ad82de21111111",
    },
    {
      index: 4,
      operation: "activate_class",
      action: "activate",
      objectType: "CLAS",
      objectName: "ZCL_BILLING_SYNC",
      path: "src/zcl_billing_sync.clas.abap",
      commitOid: "ad82de21111111",
    },
  ],
  history: [
    {
      commitOid: "6c21f930000000",
      steps: [
        {
          index: 1,
          operation: "create_domain",
          action: "create",
          objectType: "DOMA",
          objectName: "ZOLD_TEMP_DOMA",
          commitOid: "6c21f930000000",
        },
      ],
    },
    {
      commitOid: "ad82de21111111",
      steps: [
        {
          index: 1,
          operation: "delete_program",
          action: "delete",
          objectType: "PROG",
          objectName: "ZOLD_ORDER_IMPORT",
          commitOid: "ad82de21111111",
        },
      ],
    },
  ],
};

const PR99: SapPullRequest = makePr({
  id: "pr-99",
  number: 99,
  workspaceId: "ws-99",
  profileId: "10acf220-7b3c-4f21-9d2a-8b1e2c3d4e5f",
  state: "merged",
  title: "#20: Retire legacy order profile and /api/v1",
  body: "Consolidated single SAP PR for retiring legacy order profile.",
  resolvedTransport: "DEVK900142",
  author: { kind: "agent", name: "Агент", isBot: true },
  additions: 1461,
  deletions: 4885,
  changedFiles: 23,
  planStepCount: 35,
  headCommitOid: "ad82de21111111",
  checks: [
    { id: "stack", kind: "stack_dependency", status: "success" },
    { id: "overlap", kind: "worktree_overlap", status: "pending" },
    { id: "syntax", kind: "syntax", status: "success" },
  ],
  postAtc: {
    status: "warning",
    threshold: "p1",
    action: "warn",
    summary: { p1: 0, p2: 7, p3: 0, total: 7 },
    violatingSummary: { p1: 0, p2: 0, p3: 0, total: 0 },
    violatingCount: 0,
    variant: "DEFAULT",
    scope: { kind: "transport", trkorr: "DEVK900142" },
    env: "DEV",
    checkedAt: "2026-12-26T11:31:00.000Z",
    findings: P2_FINDINGS,
  },
  commits: [
    {
      oid: "ad82de21111111",
      seq: 2,
      title: "chore(orders): retire legacy order profile and /api/v1",
      author: { kind: "agent", name: "Агент", isBot: true },
      additions: 1461,
      deletions: 4885,
      changedFiles: 23,
      touchedObjects: Array.from({ length: 30 }, (_, i) => ({
        objectType: "CLAS",
        objectName: `ZCL_CHIP_${i + 1}`,
      })),
    },
  ],
});

const ZERO_MANUAL_ATC: SapAtcCheckResult = {
  summary: { p1: 0, p2: 0, p3: 0, total: 0 },
  variant: "DEFAULT",
  scope: { kind: "object", objectType: "CLAS", objectName: "ZCL_BILLING_SYNC" },
  env: "DEV",
  findings: [],
};

const PASSING_UNIT_WITH_DETAILS: SapUnitRunResult = {
  testsFound: true,
  passed: true,
  failureCount: 0,
  summary: { total: 3, passed: 3, failed: 0, skipped: 0, durationMs: 0 },
  details: ["Run started", "3 methods executed", "Completed cleanly"],
  testClasses: [
    {
      name: "LTC_ORDER_SERVICE",
      methods: [
        { name: "TEST_CREATE", status: "passed", durationMs: 0 },
        { name: "TEST_CATALOG", status: "passed", durationMs: 0 },
        { name: "TEST_PARTNER", status: "passed", durationMs: 0 },
      ],
    },
  ],
};

function renderPr99(props: Partial<Parameters<typeof SapPrWorkspace>[0]> = {}) {
  useSapStore.getState().hydratePrs([PR99], { environmentId: "env-99" });
  const host = createTestSapHost({
    environment: {
      environmentId: "env-99",
      readConnection: () => ({ environmentId: "env-99", httpBaseUrl: "" }),
      createClient: () => ({
        environmentId: "env-99",
        request: vi.fn(async () => ({})) as never,
        getHealth: vi.fn() as never,
        subscribeEvents: () => () => {},
      }),
      hasOperateScope: () => true,
    },
    navigation: { openLink: vi.fn(), openThread: vi.fn() },
    agent: {
      sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
      dispatchAction: vi.fn(async () => ({ status: "sent" as const, text: "ok" })),
    },
  });
  return renderWithLiveStore(() =>
    renderToStaticMarkup(
      <SapHostProvider value={host}>
        <SapPrWorkspace
          environmentId="env-99"
          initialAtcResult={ZERO_MANUAL_ATC}
          initialDiff={SAMPLE_DIFF}
          initialSteps={PR99_STEPS}
          initialTab="summary"
          initialUnitResult={PASSING_UNIT_WITH_DETAILS}
          prNumber={99}
          repository={PR99.repository!}
          workspaceId={PR99.workspaceId}
          {...props}
        />
      </SapHostProvider>,
    ),
  );
}

describe("SAP PR Workspace v2.0.1 Redesign (#310)", () => {
  beforeEach(() => useSapStore.getState().disposeWorkspace("ws-99"));

  it("sanitizes visible PR authors, profile UUIDs, and honest check statuses", () => {
    expect(formatVisiblePrAuthor({ kind: "agent", name: "Агент" })).toBeNull();
    expect(formatVisiblePrAuthor({ kind: "user", name: "bot", isBot: true })).toBeNull();
    expect(formatVisiblePrAuthor({ kind: "system", name: "System" })).toBeNull();
    expect(
      formatVisiblePrAuthor({ kind: "user", login: "10acf220-7b3c-4f21-9d2a-8b1e2c3d4e5f" }),
    ).toBeNull();
    expect(formatVisiblePrAuthor({ kind: "user", name: "Анна Иванова" })).toBe("Анна Иванова");

    expect(cleanProfileLabel("10acf220-7b3c-4f21-9d2a-8b1e2c3d4e5f", "DEV")).toBeNull();
    expect(cleanProfileLabel("DEV", "DEV")).toBeNull();
    expect(cleanProfileLabel("ERP-TEST/200", "TEST")).toBe("ERP-TEST");

    const summary = summarizePrChecks([
      { kind: "syntax", status: "success" },
      { kind: "worktree_overlap", status: "pending" },
      { kind: "stack_dependency", status: "success" },
      { kind: "preflight", status: "success" },
    ]);
    expect(summary.completed).toBe(3);
    expect(summary.pending).toBe(1);
    expect(summary.overallStatus).toBe("pending");
    expect(formatChecksOverallLabel(summary.overallStatus)).toBe("Ожидается проверка");
    expect(formatCheckStatusLabel("pending")).toBe("Ожидает");
    expect(formatCheckStatusLabel("success")).toBe("Пройдена");
  });

  it("PR #99 regression: single ATC truth (7 P2), clean header, zero noise, no false ABAP Unit warning", () => {
    // 1. Single source of truth: merged PR postAtc (7 P2) MUST NOT be overwritten by 0-finding manualAtc.
    const effective = deriveEffectiveAtcResult({ pr: PR99, manualResult: ZERO_MANUAL_ATC });
    expect(effective.source).toBe("post-atc");
    expect(effective.summary).toEqual({ p1: 0, p2: 7, p3: 0, total: 7 });
    expect(effective.isAuthoritativePostAtc).toBe(true);

    // 2. Overview tab
    const summaryHtml = renderPr99({ initialTab: "summary" });
    expect(summaryHtml).toContain('data-slot="sap-pr-merge-status-banner"');
    expect(summaryHtml).toContain('data-pr-state="merged"');
    expect(summaryHtml).toContain('data-pr-number="99"');
    expect(summaryHtml).toContain('data-slot="sap-pr-transport-link"');
    expect(summaryHtml).toContain("DEVK900142");
    expect(summaryHtml).toContain("Опубликовано");
    expect(summaryHtml).toContain(" в DEV");
    expect(summaryHtml).toContain('data-slot="sap-pr-tab-atc-badge"');
    expect(summaryHtml).toContain(">7<");
    expect(summaryHtml).toContain("7 замечаний");
    expect(summaryHtml).toContain("Пройдены");
    expect(summaryHtml).toContain("35 операций");
    expect(summaryHtml).toContain("23 файла");
    expect(summaryHtml).not.toContain("10acf220");
    expect(summaryHtml).not.toContain("Агент");
    expect(summaryHtml).not.toContain("3/3");
    expect(summaryHtml).not.toContain("4/4");
    expect(summaryHtml).not.toMatch(THICK_LEFT_BORDER);
    expect(summaryHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(summaryHtml.replace(/<[^>]+>/g, " ")).not.toMatch(FORBIDDEN_MIDDOT);

    // 3. Code tab: zero ATC P1 0 chip, zero clean-run banner, has collapse controls
    const codeHtml = renderPr99({ initialTab: "code" });
    expect(codeHtml).toContain('data-slot="sap-pr-diff-object-toggle"');
    expect(codeHtml).toContain('data-slot="sap-pr-diff-toggle-all"');
    expect(codeHtml).toContain("Свернуть все");
    expect(codeHtml).not.toContain('data-slot="sap-pr-atc-summary"');
    expect(codeHtml).not.toContain('data-slot="sap-pr-atc-chip"');
    expect(codeHtml).not.toContain('data-slot="sap-pr-clean-run-banner"');
    expect(codeHtml).not.toContain("P1 0");

    // 4. Tests tab: passing run with details lines MUST NOT show amber warning or 0 мс or zero filters
    const testsHtml = renderPr99({ initialTab: "tests" });
    expect(testsHtml).not.toContain('data-slot="sap-pr-tests-diagnostic"');
    expect(testsHtml).not.toContain("Предупреждение ABAP Unit");
    expect(testsHtml).not.toContain("0 мс");
    expect(testsHtml).not.toContain("Сбой 0");
    expect(testsHtml).not.toContain("Замечаний ATC не найдено");
    expect(testsHtml).toContain('data-slot="sap-pr-tests-run-log-toggle"');
    expect(testsHtml).toContain("Журнал запуска");
  });

  it("renders SapPrStepsTab (plan, history, deletes, DDIC details, unavailable fallback) and filters keeping indices", () => {
    expect(formatStepOperationLabel(PR99_STEPS.plan[0]!)).toBe("Создать домен");
    expect(formatStepOperationLabel(PR99_STEPS.plan[2]!)).toBe("Удалить программу");
    expect(formatStepDetailItem(PR99_STEPS.plan[1]!.details![0]!).label).toBe("+ Поле STATUS");
    expect(formatStepDetailItem(PR99_STEPS.plan[1]!.details![1]!).label).toBe("~ Поле QUANTITY");
    expect(formatStepDetailItem(PR99_STEPS.plan[1]!.details![2]!).label).toBe("− Поле LEGACY_FLAG");
    expect(findDiffFilePathForStep(PR99_STEPS.plan[3]!, ["src/zcl_billing_sync.clas.abap"])).toBe(
      "src/zcl_billing_sync.clas.abap",
    );

    const filteredDeletes = filterSapPrSteps(PR99_STEPS.plan, { onlyDeletes: true });
    expect(filteredDeletes).toHaveLength(1);
    expect(filteredDeletes[0]!.index).toBe(3);

    const planHtml = renderWithHost(
      <SapPrStepsTab
        commits={PR99.commits}
        diffPaths={["src/zcl_billing_sync.clas.abap"]}
        error={null}
        loading={false}
        mode="plan"
        onEnsureSteps={noop}
        onModeChange={noop}
        steps={PR99_STEPS}
      />,
    );
    expect(planHtml).toContain('data-step-action="delete"');
    expect(planHtml).toContain("Удалить программу");
    expect(planHtml).toContain("+ Поле STATUS");
    expect(planHtml).not.toContain("bg-error-surface");

    const historyHtml = renderWithHost(
      <SapPrStepsTab
        commits={PR99.commits}
        diffPaths={[]}
        error={null}
        loading={false}
        mode="history"
        onEnsureSteps={noop}
        onModeChange={noop}
        steps={PR99_STEPS}
      />,
    );
    expect(historyHtml).toContain('data-slot="sap-pr-steps-history"');
    expect(historyHtml).toContain("ZOLD_TEMP_DOMA");

    const unavailHtml = renderWithHost(
      <SapPrStepsTab
        commits={PR99.commits}
        diffPaths={[]}
        error={null}
        loading={false}
        mode="plan"
        onEnsureSteps={noop}
        onModeChange={noop}
        steps={{ headCommitOid: "x", completeness: "unavailable", plan: [], history: [] }}
      />,
    );
    expect(unavailHtml).toContain("Подробности операций для этого PR недоступны");
    expect(unavailHtml).toContain("ZCL_CHIP_1");
  });

  it("renders SapPrCommitsTab without 30-chip wall, SapPrCodeTab collapsed state, and SapPrAtcTab controlled mode", () => {
    const commitsHtml = renderWithHost(
      <SapPrCommitsTab commits={PR99.commits} onSelectCommitDiff={noop} steps={PR99_STEPS} />,
    );
    expect(commitsHtml).toContain("chore(orders): retire legacy order profile and /api/v1");
    expect(commitsHtml).toContain('data-slot="sap-pr-commit-toggle"');
    expect(commitsHtml).toContain('data-slot="sap-pr-commit-diff-button"');
    expect(commitsHtml).not.toContain("ZCL_CHIP_1");
    expect(commitsHtml).not.toContain("Агент");

    const key1 = normalizeSapDiffFileKey("src/zcl_billing_sync.clas.abap");
    const key2 = normalizeSapDiffFileKey("src/zcl_billing_sync.clas.testclasses.abap");
    const codeCollapsedHtml = renderWithHost(
      <SapPrCodeTab
        atcResult={null}
        collapsedPaths={{ [key1]: true, [key2]: true }}
        patch={SAMPLE_PATCH}
        pendingReviewComments={[
          {
            id: "d1",
            path: "src/zcl_billing_sync.clas.abap",
            line: 3,
            side: "RIGHT",
            body: "Сохранить черновик",
          },
        ]}
        reviewThreads={[]}
        unitResult={null}
      />,
    );
    expect(codeCollapsedHtml).toContain("Развернуть все");
    expect(codeCollapsedHtml).toContain('aria-expanded="false"');

    const effective = deriveEffectiveAtcResult({ pr: PR99, manualResult: null });
    const atcTabHtml = renderWithHost(
      <SapPrAtcTab
        effectiveAtc={effective}
        error={null}
        isMerged
        loading={false}
        onEnsureVariantsLoaded={noop}
        onFixFindings={noop}
        onOpenFinding={noop}
        onRunAtc={noop}
        onSelectTargetKey={noop}
        onSelectedVariantChange={noop}
        selectedTarget={{ objectType: "CLAS", objectName: "ZCL_ORDER_TASKS" }}
        selectedVariant="Z_STRICT"
        targetObjects={[{ objectType: "CLAS", objectName: "ZCL_ORDER_TASKS" }]}
        variants={[
          { name: "DEFAULT", isDefault: true },
          { name: "Z_STRICT", isDefault: false },
        ]}
        variantsLoading={false}
        workspaceId="ws-99"
      />,
    );
    expect(atcTabHtml).toContain('data-slot="sap-pr-atc-tab"');
    expect(atcTabHtml).toContain('data-slot="sap-pr-atc-variant"');
    expect(atcTabHtml).toContain('data-slot="sap-pr-atc-run"');
    expect(atcTabHtml).toContain("Показан результат DEFAULT");
    expect(atcTabHtml).toContain("LORDER_U01");
    expect(atcTabHtml).toContain("ZCL_ORDER_TASKS");
    expect(atcTabHtml).not.toContain("P1 0");
    expect(atcTabHtml).not.toContain("P3 0");

    // Failed unit tests show "Только ошибки" and expected/actual
    const failedUnitHtml = renderWithHost(
      <SapPrTestsTab
        baseEnv="DEV"
        loading={false}
        objectName="ZCL_ORDER_SERVICE"
        objectType="CLAS"
        onRunAll={noop}
        unitResult={{
          testsFound: true,
          passed: false,
          failureCount: 1,
          summary: { total: 2, passed: 1, failed: 1, skipped: 0, durationMs: 0 },
          testClasses: [
            {
              name: "LTC_ORDER_SERVICE",
              methods: [
                { name: "TEST_CREATE", status: "passed" },
                {
                  name: "TEST_INVALID_STATUS",
                  status: "failed",
                  expected: "CLOSED",
                  actual: "ACTIVE",
                  line: 42,
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(failedUnitHtml).toContain('data-slot="sap-pr-tests-only-failed"');
    expect(failedUnitHtml).toContain("Ожидалось:");
    expect(failedUnitHtml).toContain("CLOSED");
    expect(failedUnitHtml).toContain("ACTIVE");

    // Class-level ABORT rendered as failed row MUST suppress the duplicate top diagnostic banner
    const abortUnitHtml = renderWithHost(
      <SapPrTestsTab
        baseEnv="DEV"
        loading={false}
        objectName="ZCL_ORDER_SERVICE"
        objectType="CLAS"
        onFixRunWithAgent={noop}
        onFixWithAgent={noop}
        onRerunTest={noop}
        onRunAll={noop}
        unitResult={{
          testsFound: true,
          passed: false,
          failureCount: 1,
          warning:
            "ABAP Unit reported testsFound=true, but 0 test methods were executed; result forced to passed=false.",
          message: "Test classes were found (testsFound=true), but 0 test methods executed.",
          details: [
            "0 методов, 1 падений",
            "LTC_ORDER_SERVICE=>: ABORT — Runtime Error <ITAB_ILLEGAL_REG>",
          ],
          summary: { total: 1, passed: 0, failed: 1, skipped: 0, durationMs: 0 },
          testClasses: [
            {
              name: "LTC_ORDER_SERVICE",
              methods: [
                {
                  name: "ABORT",
                  status: "failed",
                  message: "Runtime Error <ITAB_ILLEGAL_REG>",
                },
              ],
            },
          ],
        }}
      />,
    );
    expect(abortUnitHtml).not.toContain('data-slot="sap-pr-tests-diagnostic"');
    expect(abortUnitHtml).toContain("LTC_ORDER_SERVICE");
    expect(abortUnitHtml).toContain("ABORT");
    expect(abortUnitHtml).toContain("Runtime Error &lt;ITAB_ILLEGAL_REG&gt;");

    // Empty-list zero-methods diagnostic renders concise Russian text, omits raw summary noise, and stacks actions below text
    const zeroMethodsHtml = renderWithHost(
      <SapPrTestsTab
        baseEnv="DEV"
        loading={false}
        objectName="ZCL_ORDER_SERVICE"
        objectType="CLAS"
        onFixRunWithAgent={noop}
        onRunAll={noop}
        unitResult={{
          testsFound: true,
          passed: false,
          failureCount: 0,
          warning:
            "ABAP Unit reported testsFound=true, but 0 test methods were executed; result forced to passed=false.",
          message:
            "Test classes were found (testsFound=true), but 0 test methods executed, so the run is NOT considered passed (passed=false). Verify that the class and its CCAU testclasses include are active (for example via sap_activate), test methods declare FOR TESTING, and RISK LEVEL / DURATION / runMode allow execution.",
          details: ["0 методов, 0 падений"],
          summary: { total: 0, passed: 0, failed: 0, skipped: 0, durationMs: 0 },
          testClasses: [],
        }}
      />,
    );
    expect(zeroMethodsHtml).toContain('data-slot="sap-pr-tests-diagnostic"');
    expect(zeroMethodsHtml).toContain("Тестовые классы найдены, но ни один метод не выполнился");
    expect(zeroMethodsHtml).not.toContain("Verify that the class and its CCAU");
    expect(zeroMethodsHtml).not.toContain("0 методов, 0 падений");
    expect(zeroMethodsHtml).toContain('data-slot="sap-pr-tests-diagnostic-actions"');
    expect(zeroMethodsHtml).not.toMatch(THICK_LEFT_BORDER);
  });

  it("wires Base UI render-prop onClick and ref through Popover and DropdownMenu triggers without swallowing props", () => {
    const capturedByWire = new Map<string, Record<string, unknown>>();
    const injectedByWire = new Map<
      string,
      { readonly slot: string; readonly onClick: () => void; readonly ref: () => void }
    >();
    let wireSeq = 0;
    const makeTriggerWire = (kind: string, dataSlot: string) => {
      const wireId = `${kind}:${dataSlot}#${++wireSeq}`;
      const onClick = vi.fn();
      const ref = vi.fn();
      injectedByWire.set(wireId, { slot: `${kind}:${dataSlot}`, onClick, ref });
      return { wireId, onClick, ref };
    };
    const baseControls = createTestSapHost().controls;
    const host = createTestSapHost({
      controls: {
        Button: (props) => {
          const rec = props as unknown as Record<string, unknown>;
          if (typeof rec["data-trigger-wire"] === "string") {
            capturedByWire.set(rec["data-trigger-wire"], rec);
          }
          const BaseButton = baseControls.Button;
          return <BaseButton {...props} />;
        },
        Popover: ({ trigger, "data-slot": dataSlot = "popover", children }) => {
          const { wireId, onClick, ref } = makeTriggerWire("popover", dataSlot);
          return (
            <div data-slot={`${dataSlot}-root`}>
              {cloneElement(trigger, {
                "aria-haspopup": "dialog",
                "data-trigger-wire": wireId,
                onClick,
                ref,
              } as Record<string, unknown>)}
              {children}
            </div>
          );
        },
        DropdownMenu: ({ trigger, "data-slot": dataSlot = "menu" }) => {
          const { wireId, onClick, ref } = makeTriggerWire("menu", dataSlot);
          return (
            <div data-slot={`${dataSlot}-root`}>
              {cloneElement(trigger, {
                "aria-haspopup": "menu",
                "data-trigger-wire": wireId,
                onClick,
                ref,
              } as Record<string, unknown>)}
            </div>
          );
        },
      },
      environment: {
        environmentId: "env-99",
        readConnection: () => ({ environmentId: "env-99", httpBaseUrl: "" }),
        createClient: () => ({
          environmentId: "env-99",
          request: vi.fn(async () => ({})) as never,
          getHealth: vi.fn() as never,
          subscribeEvents: () => () => {},
        }),
        hasOperateScope: () => true,
      },
      navigation: { openLink: vi.fn(), openThread: vi.fn() },
      agent: {
        sendTurn: vi.fn(async () => ({ _tag: "Success" as const })),
        dispatchAction: vi.fn(async () => ({ status: "sent" as const, text: "ok" })),
      },
    });

    useSapStore.getState().hydratePrs([PR99], { environmentId: "env-99" });

    for (const tab of ["summary", "code", "steps", "commits", "atc", "tests"] as const) {
      renderWithLiveStore(() =>
        renderToStaticMarkup(
          <SapHostProvider value={host}>
            <SapPrWorkspace
              environmentId="env-99"
              initialAtcResult={ZERO_MANUAL_ATC}
              initialDiff={SAMPLE_DIFF}
              initialSteps={PR99_STEPS}
              initialTab={tab}
              initialUnitResult={PASSING_UNIT_WITH_DETAILS}
              prNumber={99}
              repository={PR99.repository!}
              workspaceId={PR99.workspaceId}
            />
          </SapHostProvider>,
        ),
      );
    }

    const seenSlots = new Set<string>();
    for (const [wireId, wire] of injectedByWire) {
      seenSlots.add(wire.slot);
      const btnProps = capturedByWire.get(wireId);
      expect(btnProps, `${wireId} must reach underlying host Button`).toBeDefined();
      expect(btnProps?.onClick, `${wireId} must receive trigger onClick`).toBe(wire.onClick);
      expect(btnProps?.ref, `${wireId} must receive trigger ref`).toBe(wire.ref);
    }

    for (const expected of [
      "popover:sap-pr-review-popover",
      "menu:sap-pr-overflow-menu",
      "popover:sap-pr-object-list-popover",
      "menu:sap-pr-code-overflow",
      "popover:sap-pr-steps-filter-popover",
      "popover:sap-pr-atc-filter-popover",
    ]) {
      expect(seenSlots.has(expected), `expected ${expected} to be covered`).toBe(true);
    }
  });
});
