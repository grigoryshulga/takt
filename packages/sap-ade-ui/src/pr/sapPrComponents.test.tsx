import { renderToStaticMarkup as renderRaw } from "react-dom/server";
import { TestSapHostProvider } from "../host/testHost.test-util";

import { describe, expect, it } from "vite-plus/test";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  useSapStore,
} from "../core/sapStore";
import { SapWorkflowSettingsSections } from "../settings/SapWorkflowSettingsSections";
import { SapPrChatAnchorCard } from "./SapPrChatAnchorCard";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { hasFatalUnsupportedPrError } from "./sapPrFormatting";
import { SapPrHeaderProgressBadge, SapPrRowProgressPill } from "./SapPrProgressPills";

const renderToStaticMarkup: typeof renderRaw = (node, options) =>
  renderRaw(<TestSapHostProvider>{node}</TestSapHostProvider>, options);

const RAW_TAILWIND_COLORS = /\b(?:emerald|amber|rose|green|red|yellow)-\d{2,3}\b/;
const THICK_LEFT_BORDER = /\bborder-l-[234]\b/;

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-id-2",
    number: 2,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Добавить проверку sy-subrc и fallback в комплектации",
    state: "open",
    resolvedTransport: "DEVK904812",
    additions: 42,
    deletions: 8,
    createdAt: "2026-12-16T08:10:00.000Z",
    updatedAt: "2026-12-16T08:24:00.000Z",
    commits: [
      {
        oid: "4c91e0b111111111111111111111111111111111",
        seq: 1,
        title: "Уточнить WHERE-фильтр по ключу склада lgnum",
        author: { kind: "agent", name: "Агент" },
        timestamp: "2026-12-16T08:08:00.000Z",
        additions: 26,
        deletions: 6,
        changedFiles: 2,
        touchedObjects: [
          { objectType: "CLAS", objectName: "ZCL_WM_PICKING_ORDER" },
          { objectType: "TABL", objectName: "ZT_WM_PICK" },
        ],
      },
      {
        oid: "8f3a1c2222222222222222222222222222222222",
        seq: 2,
        title: "Добавить fallback при отсутствии записи в zt_wm_pick",
        body: "Учтены замечания ревью по проверке sy-subrc.",
        author: { kind: "agent", name: "Агент" },
        timestamp: "2026-12-16T08:21:00.000Z",
        additions: 16,
        deletions: 2,
        changedFiles: 1,
        touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_WM_PICKING_ORDER" }],
      },
    ],
    stack: {
      base: "DEV",
      layers: [
        { prId: "pr-id-1", prNumber: 1, title: "Таблица и домен", state: "open", depth: 1 },
        {
          prId: "pr-id-2",
          prNumber: 2,
          title: "Проверка sy-subrc",
          state: "open",
          depth: 2,
          isCurrent: true,
        },
      ],
      membership: {
        prId: "pr-id-2",
        rootPrId: "pr-id-1",
        depth: 2,
        totalInChain: 2,
        parentPrId: "pr-id-1",
        parentPrNumber: 1,
        parentState: "open",
        blockedByParent: true,
      },
    },
    ...overrides,
  };
}

function makeJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-merge-2",
    kind: "pr_merge",
    workspaceId: "ws-1",
    profileId: "dev-main",
    prId: "pr-id-2",
    prNumber: 2,
    commitOid: "8f3a1c2222222222222222222222222222222222",
    state: "running",
    phase: "executing",
    label: "Запись в SAP, шаг 2 из 5",
    completedSteps: 2,
    totalSteps: 5,
    pct: 40,
    startedAt: "2026-12-16T08:23:00.000Z",
    updatedAt: "2026-12-16T08:24:00.000Z",
    ...overrides,
  };
}

describe("SAP PR flat UI components", () => {
  it("SapPrChatAnchorCard: renders all states with 0 ABAP objects, 0 mandants, timestamp in header, and uniform 1px border", () => {
    const openHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard onOpenPr={() => {}} pr={makePr()} />,
    );
    const mergingHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard
        activeJob={makeJob()}
        onOpenPr={() => {}}
        pr={makePr({ state: "merging" })}
      />,
    );
    const reconcilingHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard pr={makePr({ state: "reconciling" })} />,
    );
    const checkpointPendingHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard
        pr={makePr({
          state: "checkpoint_pending",
          sapConfirmedAt: "2026-12-25T10:00:00.000Z",
          pendingCheckpoint: {
            confirmedAt: "2026-12-25T10:00:00.000Z",
            transport: "DEVK904812",
            attempts: 1,
          },
        })}
      />,
    );
    const mergedHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard pr={makePr({ state: "merged" })} unlockedChildNumbers={[3]} />,
    );
    const attentionHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard
        pr={makePr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-16T08:28:00.000Z",
            recordedSteps: [{}, {}, {}],
            remainingSteps: [{}, {}],
            conflictReason: "ошибка активации ABAP",
          },
        })}
      />,
    );
    const closedHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard pr={makePr({ state: "closed" })} />,
    );

    expect(openHtml).toContain("PR#2");
    expect(openHtml).toContain("2/2");
    expect(openHtml).toContain("2 коммита");
    expect(openHtml).toContain("зависит от PR#1");
    expect(openHtml).toContain("Открыть PR");
    expect(openHtml).toContain('data-slot="sap-pr-card-timestamp"');
    expect(openHtml).toContain(">DEV<");

    expect(mergingHtml).toContain("Публикация 2/5");
    expect(mergingHtml).toContain("DEVK904812");
    expect(mergingHtml).toContain("Можно безопасно переключать треды");
    expect(mergingHtml).toContain("40%");

    expect(reconcilingHtml).toContain("Сверка с SAP…");
    expect(reconcilingHtml).toContain("Проверяем фактическое состояние объектов и CTS");

    expect(checkpointPendingHtml).toContain("Ожидание чекпоинта");
    expect(checkpointPendingHtml).toContain("Публикация в SAP подтверждена");

    expect(mergedHtml).toContain("Опубликовано");
    expect(mergedHtml).toContain("DEVK904812");
    expect(mergedHtml).toContain("разблокирован PR#3");

    expect(attentionHtml).toContain("Требует внимания");
    expect(attentionHtml).toContain("Записано 3 из 5, ошибка активации ABAP");

    expect(closedHtml).toContain("Закрыт");

    const allHtml = `${openHtml}${mergingHtml}${reconcilingHtml}${checkpointPendingHtml}${mergedHtml}${attentionHtml}${closedHtml}`;
    expect(allHtml).not.toContain("ZCL_WM_PICKING_ORDER");
    expect(allHtml).not.toContain("ZT_WM_PICK");
    expect(allHtml).not.toContain("CLAS");
    expect(allHtml).not.toContain("TABL");
    expect(allHtml).not.toContain("QAS");
    expect(allHtml).not.toContain("/100");
    expect(allHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(allHtml).not.toMatch(THICK_LEFT_BORDER);
  });

  it("SapPrMergeStatusBanner: renders merging, reconciling, resuming, zero-mutation retry, needs_attention, merged, stack, and checks banners", () => {
    const mergingHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner activeJob={makeJob()} pr={makePr({ state: "merging" })} />,
    );
    const resumingHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        activeJob={makeJob({
          phase: "resuming",
          completedSteps: 3,
          resumeAttempt: 2,
          maxResumeAttempts: 3,
        })}
        pr={makePr({ state: "merging" })}
      />,
    );
    const reconcilingHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner pr={makePr({ state: "reconciling" })} />,
    );
    const checkpointPendingHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onReconcile={() => {}}
        pr={makePr({
          state: "checkpoint_pending",
          sapConfirmedAt: "2026-12-25T10:00:00.000Z",
          pendingCheckpoint: {
            confirmedAt: "2026-12-25T10:00:00.000Z",
            transport: "DEVK904812",
            lastError: "git index locked",
          },
        })}
      />,
    );
    const zeroMutationHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j1",
            state: "failed",
            completedSteps: 0,
            totalSteps: 5,
            resumeAttempt: 3,
            maxResumeAttempts: 3,
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00.000Z",
            recordedSteps: [],
            outcome: "zero_mutations",
          },
        })}
      />,
    );
    const attentionHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onAcceptSapState={() => {}}
        onFixWithAgent={() => {}}
        onResumeMerge={() => {}}
        pr={makePr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-16T08:28:00.000Z",
            recordedSteps: [{ label: "Шаг 1" }, { label: "Шаг 2" }, { label: "Шаг 3" }],
            remainingSteps: [{ label: "Шаг 4" }, { label: "Шаг 5" }],
            conflictReason: "ошибка активации ABAP",
          },
        })}
      />,
    );
    const mergedHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        childPrNumbers={[3]}
        onOpenTransport={() => {}}
        pr={makePr({ state: "merged" })}
      />,
    );
    const parentClosedHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onDetachDependency={() => {}}
        onRebindDependency={() => {}}
        pr={makePr({
          state: "open",
          stack: {
            base: "DEV",
            layers: [],
            membership: {
              prId: "pr-id-2",
              rootPrId: "pr-id-1",
              depth: 2,
              totalInChain: 2,
              parentPrNumber: 1,
              parentState: "closed",
              blockedByParent: true,
            },
          },
        })}
      />,
    );
    const checksFailedHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onRecheck={() => {}}
        pr={makePr({
          state: "open",
          checks: [
            { kind: "preflight", status: "success" },
            { kind: "syntax", status: "failure", summary: "2 ошибки" },
            { kind: "atc", status: "failure", summary: "legacy atc" },
          ],
        })}
      />,
    );

    expect(mergingHtml).not.toContain("Можно безопасно переключать треды и закрывать вкладку");
    expect(resumingHtml).toContain("Продолжаем публикацию (3/5 · попытка 2/3)");
    expect(reconcilingHtml).toContain("Сверка с SAP и CTS…");
    expect(checkpointPendingHtml).toContain("Публикация в SAP подтверждена");
    expect(checkpointPendingHtml).toContain("git index locked");
    expect(checkpointPendingHtml).toContain("Завершить чекпоинт");
    expect(zeroMutationHtml).toContain("SAP недоступен (попытки 3/3)");
    expect(zeroMutationHtml).not.toContain("Опубликовать в SAP");
    expect(attentionHtml).toContain("Записано: 3 · Осталось: 2");
    expect(attentionHtml).toContain("Долить оставшиеся (2)");
    expect(attentionHtml).toContain("Исправить с агентом");
    expect(attentionHtml).toContain("Принять состояние SAP");
    expect(mergedHtml).toContain("Опубликовано в DEV");
    expect(mergedHtml).toContain("DEVK904812");
    expect(mergedHtml).toContain("Разблокирован дочерний PR #3");
    expect(parentClosedHtml).toContain("Родительский PR #1 закрыт без публикации");
    expect(parentClosedHtml).toContain("Отвязать зависимость");
    expect(checksFailedHtml).toContain("Не пройдена 1 из 2: Синтаксис (2 ошибки)");
    expect(checksFailedHtml).not.toContain("ATC после публикации");
    expect(checksFailedHtml).toContain("Перепроверить");

    const allHtml = `${mergingHtml}${resumingHtml}${reconcilingHtml}${checkpointPendingHtml}${zeroMutationHtml}${attentionHtml}${mergedHtml}${parentClosedHtml}${checksFailedHtml}`;
    expect(allHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(allHtml).not.toMatch(THICK_LEFT_BORDER);
  });

  it("SapPrCommitsTab: renders chronological commits with 7-char OID, diff tokens, and ABAP objects", () => {
    const html = renderToStaticMarkup(
      <SapPrCommitsTab commits={makePr().commits} onSelectCommitDiff={() => {}} />,
    );
    expect(html).toContain("8f3a1c2");
    expect(html).toContain("4c91e0b");
    expect(html).toContain("ZCL_WM_PICKING_ORDER");
    expect(html).toContain("ZT_WM_PICK");
    expect(html).toContain("--color-diff-addition-foreground");
    expect(html).toContain("--color-diff-deletion-foreground");
    expect(html).toContain("Diff коммита");
    expect(html).not.toMatch(RAW_TAILWIND_COLORS);
    expect(html).not.toMatch(THICK_LEFT_BORDER);

    const emptyHtml = renderToStaticMarkup(<SapPrCommitsTab commits={[]} />);
    expect(emptyHtml).toContain("Коммитов пока нет");
  });

  it("SapPrProgressPills: reads live PR/job from useSapStore and never leaks ABAP objects or mandants", () => {
    const pr = makePr({ state: "merging" });
    const job = makeJob();
    useSapStore.getState().hydratePrs([pr]);
    useSapStore.getState().hydrateJobs([job]);

    const rowHtml = renderToStaticMarkup(<SapPrRowProgressPill job={job} pr={pr} />);
    const headerHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge job={job} onActionClick={() => {}} pr={pr} />,
    );

    expect(rowHtml).toContain("Публикация 2/5");
    expect(rowHtml).toContain("2/2");
    expect(headerHtml).toContain("2/5");
    expect(headerHtml).toContain("2/2");

    const combined = `${rowHtml}${headerHtml}`;
    expect(combined).not.toContain("ZCL_WM_PICKING_ORDER");
    expect(combined).not.toContain("ZT_WM_PICK");
    expect(combined).not.toContain("/100");
    expect(combined).not.toMatch(RAW_TAILWIND_COLORS);
  });

  it("SapPrHeaderProgressBadge variant='header': flat 1px h-7 control badge, semantic tones, compact counter, and EN/RU labels (#185)", () => {
    const failedPr = makePr({
      state: "open",
      checks: [
        { kind: "preflight", status: "success" },
        { kind: "syntax", status: "success" },
        { kind: "unit", status: "success" },
        { kind: "activation", status: "failure", summary: "error" },
      ],
    });
    const runningPr = makePr({
      state: "open",
      checks: [
        { kind: "preflight", status: "success" },
        { kind: "syntax", status: "running" },
      ],
    });
    const attentionPr = makePr({
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-16T08:28:00.000Z",
        recordedSteps: [{}, {}],
        remainingSteps: [{}, {}, {}],
      },
    });

    const failedRuHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge job={null} pr={failedPr} variant="header" />,
    );
    expect(failedRuHtml).toContain('data-variant="header"');
    expect(failedRuHtml).toContain("h-7");
    expect(failedRuHtml).toContain("sm:h-6");
    expect(failedRuHtml).toContain("rounded-[var(--control-radius)]");
    expect(failedRuHtml).toContain("border-error/30");
    expect(failedRuHtml).toContain("bg-error-surface/50");
    expect(failedRuHtml).toContain("text-error-foreground");
    expect(failedRuHtml).toContain("Проверки 3/4");
    expect(failedRuHtml).toContain(">3/4<");
    expect(failedRuHtml).toContain("@max-[30rem]/pr-header:hidden");
    expect(failedRuHtml).toContain("@max-[30rem]/pr-header:inline");
    expect(failedRuHtml).not.toMatch(THICK_LEFT_BORDER);
    expect(failedRuHtml).not.toContain("·");

    const runningRuHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge job={null} pr={runningPr} variant="header" />,
    );
    expect(runningRuHtml).toContain("border-border/60");
    expect(runningRuHtml).toContain("bg-muted/50");
    expect(runningRuHtml).toContain("text-info-foreground");
    expect(runningRuHtml).toContain("Проверки 1/2");
    expect(runningRuHtml).toContain(">1/2<");
    expect(runningRuHtml).toContain("sap-spinner");

    const attentionRuHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge job={null} pr={attentionPr} variant="header" />,
    );
    expect(attentionRuHtml).toContain("border-warning/30");
    expect(attentionRuHtml).toContain("bg-warning-surface/50");
    expect(attentionRuHtml).toContain("text-warning-foreground");
    expect(attentionRuHtml).toContain("Внимание 2/5");
    expect(attentionRuHtml).toContain(">2/5<");

    const enLabels = {
      publishing: (c: string) => `Publishing ${c}`,
      publishingFallback: "Publishing…",
      reconciling: "Reconciling with SAP",
      reconcilingCompact: "Reconciling…",
      merged: "Published",
      attention: (c: string) => `Attention ${c}`,
      attentionFallback: "Attention",
      closed: "Closed",
      checksRunning: (c: string) => `Checks ${c}`,
      checksRunningFallback: "Checks…",
      checksFailed: (passed: number, total: number, failed: number) =>
        `Checks ${passed}/${total} (${failed} failed)`,
      checksFailedCompact: (passed: number, total: number) => `Checks ${passed}/${total}`,
      open: "Open",
      resume: (remaining: number) => `Resume (${remaining})`,
      resuming: "Resuming…",
      openAction: "Open",
    };

    const failedEnHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge job={null} labels={enLabels} pr={failedPr} variant="header" />,
    );
    expect(failedEnHtml).toContain("Checks 3/4");
    expect(failedEnHtml).toContain('aria-label="Checks 3/4 (1 failed)"');
    expect(failedEnHtml).not.toContain("title=");
    expect(failedEnHtml).not.toMatch(/[А-Яа-яЁё]/);

    const attentionEnHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge
        job={null}
        labels={enLabels}
        onActionClick={() => {}}
        pr={attentionPr}
        variant="header"
      />,
    );
    expect(attentionEnHtml).toContain("Attention 2/5");
    expect(attentionEnHtml).toContain("Resume (3)");
    expect(attentionEnHtml).toContain(
      'class="inline-flex items-center @max-[30rem]/pr-header:hidden"',
    );
    expect(attentionEnHtml).not.toMatch(/[А-Яа-яЁё]/);

    const openHeaderHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge
        job={null}
        labels={enLabels}
        pr={makePr({ state: "open" })}
        variant="header"
      />,
    );
    expect(openHeaderHtml).toContain(">Open<");
    expect(openHeaderHtml).not.toContain("@max-[30rem]/pr-header:hidden");

    const allHtml = `${failedRuHtml}${runningRuHtml}${attentionRuHtml}${failedEnHtml}${attentionEnHtml}${openHeaderHtml}`;
    expect(allHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(allHtml).not.toMatch(THICK_LEFT_BORDER);
  });

  it("SapWorkflowSettingsSections: renders sapPrWritingStyle section in inherit and custom modes", () => {
    const inheritHtml = renderToStaticMarkup(
      <SapWorkflowSettingsSections
        atcVariants={[]}
        disabled={false}
        effectivePrWritingStyle={{
          mode: "inherit",
          source: "inherited",
          instructions: "Пиши кратко на русском.",
          customInstructions: "",
        }}
        onUiChange={() => {}}
        onWorkflowChange={() => {}}
        prWritingStyle={{ mode: "inherit", customInstructions: "" }}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={DEFAULT_SAP_WORKFLOW_SETTINGS}
      />,
    );
    expect(inheritHtml).toContain("Инструкции для текстов SAP PR");
    expect(inheritHtml).toContain("Наследовать общие");
    expect(inheritHtml).toContain("Свои для SAP PR");
    expect(inheritHtml).toContain("Пиши кратко на русском.");
    expect(inheritHtml).toContain("Settings Sync (без секретов)");

    const customHtml = renderToStaticMarkup(
      <SapWorkflowSettingsSections
        atcVariants={[]}
        disabled={false}
        onSavePrWritingStyle={() => {}}
        onUiChange={() => {}}
        onWorkflowChange={() => {}}
        prWritingStyle={{
          mode: "custom",
          customInstructions: "Всегда указывай результаты ABAP Unit.",
        }}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={DEFAULT_SAP_WORKFLOW_SETTINGS}
      />,
    );
    expect(customHtml).toContain("37 / 4000");
    expect(customHtml).toContain("Сохранить");
    expect(customHtml).toContain("Сбросить");
  });

  it("hides Долить and shows summary instead of raw OPERATION_UNSUPPORTED in needs_attention PR banner and header pill (#76)", () => {
    const viaConflictReason = makePr({
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-16T08:28:00.000Z",
        recordedSteps: [],
        remainingSteps: [{ label: "Шаг 1" }, { label: "Шаг 2" }],
        conflictReason: "OPERATION_UNSUPPORTED",
        summary: "Создание задачи разработки не поддерживается текущим шлюзом.",
      },
    });
    const viaLastMergeJob = makePr({
      state: "needs_attention",
      lastMergeJob: {
        jobId: "job-fatal-1",
        state: "failed",
        completedSteps: 0,
        totalSteps: 2,
        errorCode: "CREATION_UNSUPPORTED",
        errorMessage: "Автоматическое создание объекта не поддерживается.",
      },
      reconcileReport: {
        checkedAt: "2026-12-16T08:28:00.000Z",
        recordedSteps: [],
        remainingSteps: [{ label: "Шаг 1" }, { label: "Шаг 2" }],
      },
    });

    const banner1 = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onAcceptSapState={() => {}}
        onFixWithAgent={() => {}}
        onReconcile={() => {}}
        onResumeMerge={() => {}}
        pr={viaConflictReason}
      />,
    );
    expect(banner1).toContain("Создание задачи разработки не поддерживается текущим шлюзом.");
    expect(banner1).not.toContain("OPERATION_UNSUPPORTED");
    expect(banner1).not.toContain("Долить оставшиеся");
    expect(banner1).toContain("Исправить с агентом");
    expect(banner1).toContain("Перепроверить SAP");
    expect(banner1).not.toMatch(RAW_TAILWIND_COLORS);
    expect(banner1).not.toMatch(THICK_LEFT_BORDER);

    const banner2 = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onFixWithAgent={() => {}}
        onResumeMerge={() => {}}
        pr={viaLastMergeJob}
      />,
    );
    expect(banner2).toContain("Автоматическое создание объекта не поддерживается.");
    expect(banner2).not.toContain("Долить оставшиеся");

    const headerPillHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge onActionClick={() => {}} pr={viaConflictReason} />,
    );
    expect(headerPillHtml.match(/Внимание/g) ?? []).toHaveLength(1);
    expect(headerPillHtml).not.toContain("Долить");
    expect(headerPillHtml).not.toContain("<button");

    const viaLastReconcile = makePr({
      state: "needs_attention",
      lastReconcile: {
        checkedAt: "2026-12-16T08:28:00.000Z",
        recordedSteps: [],
        remainingSteps: [{ label: "Шаг 1" }],
        conflictReason: "ACTIVATION_UNSUPPORTED",
      },
    });
    const viaMergeJob = makePr({
      state: "needs_attention",
      mergeJob: {
        jobId: "job-merge-fatal",
        state: "failed",
        completedSteps: 0,
        totalSteps: 1,
        errorCode: "LANDSCAPE_WRITE_FORBIDDEN",
      },
    });
    const activeFatalJob: SapBackgroundJob = {
      id: "job-active-fatal",
      kind: "pr_merge",
      workspaceId: "ws-1",
      profileId: "dev-main",
      prId: "pr-id-2",
      prNumber: 2,
      commitOid: "abc1234",
      state: "failed",
      phase: "preflight",
      label: "Preflight failed",
      completedSteps: 0,
      totalSteps: 1,
      pct: 0,
      startedAt: "2026-12-16T08:28:00.000Z",
      updatedAt: "2026-12-16T08:28:00.000Z",
      errorCode: "OPERATION_UNSUPPORTED",
    };
    expect(hasFatalUnsupportedPrError(viaLastReconcile)).toBe(true);
    expect(hasFatalUnsupportedPrError(viaMergeJob)).toBe(true);
    expect(hasFatalUnsupportedPrError(makePr({ state: "needs_attention" }), activeFatalJob)).toBe(
      true,
    );
    expect(hasFatalUnsupportedPrError(makePr({ state: "needs_attention" }))).toBe(false);
  });

  it("classifies zero-mutation open-retry errors accurately and hides outdated attempts (#169)", () => {
    const networkHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-net",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "ECONNREFUSED",
            errorMessage: "connect ECONNREFUSED 10.0.0.5:443",
          },
        })}
      />,
    );
    expect(networkHtml).toContain("SAP недоступен");
    expect(networkHtml).toContain(
      "В SAP ничего не записано. Можно безопасно повторить публикацию.",
    );

    const gateway503Html = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-503",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorMessage: "HTTP 503 Service Unavailable",
          },
        })}
      />,
    );
    expect(gateway503Html).toContain("SAP недоступен");

    const preflightHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-preflight",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "PREFLIGHT_FAILED",
            errorMessage: "Объект не прошёл предварительную проверку",
          },
        })}
      />,
    );
    expect(preflightHtml).not.toContain("SAP недоступен");
    expect(preflightHtml).toContain("Публикация не выполнена");
    expect(preflightHtml).toContain("Объект не прошёл предварительную проверку");
    expect(preflightHtml).not.toContain("Опубликовать в SAP");

    const syntaxWithZeroMutationsHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-syntax",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "SYNTAX_CHECK_FAILED",
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00.000Z",
            recordedSteps: [],
            outcome: "zero_mutations",
            conflictReason: "SYNTAX_CHECK_FAILED",
          },
        })}
      />,
    );
    expect(syntaxWithZeroMutationsHtml).not.toContain("SAP недоступен");
    expect(syntaxWithZeroMutationsHtml).toContain("Публикация не выполнена");
    expect(syntaxWithZeroMutationsHtml).toContain("SYNTAX_CHECK_FAILED");

    const staleSourceHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          lastMergeJob: {
            jobId: "j-stale",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "STALE_SOURCE",
            errorMessage: "HTTP 412 Precondition Failed",
          },
        })}
      />,
    );
    expect(staleSourceHtml).not.toContain("SAP недоступен");
    expect(staleSourceHtml).not.toContain('data-banner-kind="open-retry"');

    const outdatedByCommitOidHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          headCommitOid: "newhead000000000000000000000000000000000",
          checks: [{ kind: "preflight", status: "success" }],
          lastMergeJob: {
            jobId: "j-old-oid",
            commitOid: "4c91e0b111111111111111111111111111111111",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "SYNTAX_CHECK_FAILED",
          },
        })}
      />,
    );
    expect(outdatedByCommitOidHtml).not.toContain('data-banner-kind="open-retry"');

    const outdatedByTimestampHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          commits: [
            {
              oid: "newcommit9999999999999999999999999999999",
              seq: 3,
              title: "Исправлена ошибка проверки",
              author: { kind: "agent", name: "Агент" },
              createdAt: "2026-12-16T09:00:00.000Z",
              additions: 1,
              deletions: 1,
              changedFiles: 1,
            },
          ],
          checks: [{ kind: "preflight", status: "success" }],
          lastMergeJob: {
            jobId: "j-old-ts",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            finishedAt: "2026-12-16T08:30:00.000Z",
            errorCode: "ECONNREFUSED",
          },
        })}
      />,
    );
    expect(outdatedByTimestampHtml).not.toContain('data-banner-kind="open-retry"');

    const foreignLockJobHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          lastMergeJob: {
            jobId: "j-lock",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "LOCKED_BY_OTHER_TRANSPORT",
            errorMessage: "Object locked by another transport",
          },
        })}
      />,
    );
    expect(foreignLockJobHtml).not.toContain('data-banner-kind="open-retry"');
    expect(foreignLockJobHtml).not.toContain("Опубликовать в SAP");

    const foreignLockSlugHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-lock-slug",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "foreign-lock",
          },
        })}
      />,
    );
    expect(foreignLockSlugHtml).not.toContain('data-banner-kind="open-retry"');
    expect(foreignLockSlugHtml).not.toContain("Опубликовать в SAP");

    const foreignLockReasonHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          reasons: { foreignLock: true },
          mergeJob: {
            jobId: "j-lock-reason",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "PREFLIGHT_FAILED",
          },
        })}
      />,
    );
    expect(foreignLockReasonHtml).not.toContain('data-banner-kind="open-retry"');
    expect(foreignLockReasonHtml).not.toContain("Опубликовать в SAP");

    const lockedByOtherTransportReasonHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          reasons: { lockedByOtherTransport: true },
          mergeJob: {
            jobId: "j-lock-tr-reason",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "PREFLIGHT_FAILED",
          },
        })}
      />,
    );
    expect(lockedByOtherTransportReasonHtml).not.toContain('data-banner-kind="open-retry"');
    expect(lockedByOtherTransportReasonHtml).not.toContain("Опубликовать в SAP");

    const preflightEtagWireForeignLockHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          checks: [
            {
              id: "preflight_etag",
              name: "Актуальность в SAP (ETag)",
              status: "failed",
              description: "Объект заблокирован: LOCKED_BY_OTHER_TRANSPORT",
            },
          ],
          mergeJob: {
            jobId: "j-lock-wire",
            state: "failed",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "PREFLIGHT_FAILED",
          },
        })}
      />,
    );
    expect(preflightEtagWireForeignLockHtml).not.toContain('data-banner-kind="open-retry"');
    expect(preflightEtagWireForeignLockHtml).not.toContain("Опубликовать в SAP");
  });

  it("never masks domain merge errors as 'SAP недоступен' and omits duplicate publish CTA (#187, #188)", () => {
    const threadRequiredHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-thread-req",
            state: "failed",
            completedSteps: 0,
            totalSteps: 2,
            errorCode: "MERGE_FAILED",
            errorMessage: "THREAD_REQUIRED: Для этого треда не задан SAP-профиль.",
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00.000Z",
            recordedSteps: [],
            outcome: "zero_mutations",
            summary: "В SAP ничего не записано.",
          },
        })}
      />,
    );
    expect(threadRequiredHtml).toContain('data-banner-kind="open-retry"');
    expect(threadRequiredHtml).not.toContain("SAP недоступен");
    expect(threadRequiredHtml).not.toContain("В SAP ничего не записано");
    expect(threadRequiredHtml).toContain("Публикация не выполнена");
    expect(threadRequiredHtml).toContain("THREAD_REQUIRED: Для этого треда не задан SAP-профиль.");
    expect(threadRequiredHtml).not.toContain("Опубликовать в SAP");

    const profileNotFoundUnavailableWordHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-profile-missing",
            state: "failed",
            completedSteps: 0,
            totalSteps: 2,
            errorCode: "PROFILE_NOT_FOUND",
            errorMessage: "SAP profile unavailable",
          },
        })}
      />,
    );
    expect(profileNotFoundUnavailableWordHtml).not.toContain("SAP недоступен");
    expect(profileNotFoundUnavailableWordHtml).toContain("Публикация не выполнена");
    expect(profileNotFoundUnavailableWordHtml).toContain("SAP profile unavailable");
    expect(profileNotFoundUnavailableWordHtml).not.toContain("Опубликовать в SAP");

    const activeJobDomainErrorHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        activeJob={makeJob({
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "MERGE_FAILED",
          errorMessage: "THREAD_REQUIRED: Для этого треда не задан SAP-профиль.",
        })}
        pr={makePr({
          state: "open",
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00.000Z",
            recordedSteps: [],
            outcome: "zero_mutations",
          },
        })}
      />,
    );
    expect(activeJobDomainErrorHtml).not.toContain("SAP недоступен");
    expect(activeJobDomainErrorHtml).toContain("Публикация не выполнена");
    expect(activeJobDomainErrorHtml).toContain(
      "THREAD_REQUIRED: Для этого треда не задан SAP-профиль.",
    );
    expect(activeJobDomainErrorHtml).not.toContain("Опубликовать в SAP");

    const codeOnlyDomainErrorHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          mergeJob: {
            jobId: "j-code-only",
            state: "failed",
            completedSteps: 0,
            totalSteps: 2,
            errorCode: "THREAD_REQUIRED",
          },
          reconcileReport: {
            checkedAt: "2026-12-16T08:25:00.000Z",
            recordedSteps: [],
            outcome: "zero_mutations",
            summary: "В SAP ничего не записано.",
          },
        })}
      />,
    );
    expect(codeOnlyDomainErrorHtml).not.toContain("SAP недоступен");
    expect(codeOnlyDomainErrorHtml).not.toContain("В SAP ничего не записано");
    expect(codeOnlyDomainErrorHtml).toContain("Публикация не выполнена");
    expect(codeOnlyDomainErrorHtml).toContain("THREAD_REQUIRED");
    expect(codeOnlyDomainErrorHtml).not.toContain("Опубликовать в SAP");
  });

  it("renders numeric step counters, hides unsafe resume/retry on unknownSteps/recoveryBlock/transport_unresolved, and avoids duplicate buttons (#229)", () => {
    const numericAttentionHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onAcceptSapState={() => {}}
        onFixWithAgent={() => {}}
        onReconcile={() => {}}
        onResumeMerge={() => {}}
        pr={makePr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            outcome: "needs_attention",
            recordedSteps: 3,
            remainingSteps: 2,
            unknownSteps: 0,
            conflictReason: "ошибка активации ABAP",
          },
        })}
      />,
    );
    expect(numericAttentionHtml).toContain("Записано: 3 · Осталось: 2");
    expect(numericAttentionHtml).toContain("Долить оставшиеся (2)");
    expect(numericAttentionHtml).not.toContain("sap-pr-toggle-steps");
    expect(numericAttentionHtml.match(/Исправить с агентом/g) ?? []).toHaveLength(1);
    expect(numericAttentionHtml.match(/Долить оставшиеся/g) ?? []).toHaveLength(1);
    expect(numericAttentionHtml.match(/Перепроверить SAP/g) ?? []).toHaveLength(1);

    const unknownBannerHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onAcceptSapState={() => {}}
        onFixWithAgent={() => {}}
        onReconcile={() => {}}
        onResumeMerge={() => {}}
        pr={makePr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            outcome: "needs_attention",
            recordedSteps: 2,
            remainingSteps: 3,
            unknownSteps: 1,
            conflictReason: "RECONCILE_UNKNOWN",
          },
        })}
      />,
    );
    expect(unknownBannerHtml).toContain('data-banner-kind="recovery-blocked"');
    expect(unknownBannerHtml).toContain('data-recovery-kind="unknown_mutation"');
    expect(unknownBannerHtml).toContain("Записано: 2");
    expect(unknownBannerHtml).toContain("Осталось: 3");
    expect(unknownBannerHtml).toContain("Неизвестно: 1");
    expect(unknownBannerHtml).toContain("Сверить с SAP");
    expect(unknownBannerHtml.match(/Сверить с SAP/g) ?? []).toHaveLength(1);
    expect(unknownBannerHtml).not.toContain("Долить оставшиеся");
    expect(unknownBannerHtml).not.toContain("Исправить с агентом");
    expect(unknownBannerHtml).not.toContain("Можно безопасно повторить публикацию");

    const blockedOpenBannerHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onAcceptSapState={() => {}}
        onReconcile={() => {}}
        onResumeMerge={() => {}}
        pr={makePr({
          state: "open",
          recoveryBlock: {
            active: true,
            reason: "pending_publication",
            recordedSteps: 1,
            remainingSteps: 2,
            unknownSteps: 0,
          },
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            outcome: "zero_mutations",
            recordedSteps: 0,
            remainingSteps: 0,
          },
        })}
      />,
    );
    expect(blockedOpenBannerHtml).toContain('data-banner-kind="recovery-blocked"');
    expect(blockedOpenBannerHtml).not.toContain('data-banner-kind="open-retry"');
    expect(blockedOpenBannerHtml).not.toContain("Можно безопасно повторить публикацию");
    expect(blockedOpenBannerHtml).toContain("Сверить с SAP");
    expect(blockedOpenBannerHtml).not.toContain("Долить оставшиеся");

    const transportUnresolvedHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onAcceptSapState={() => {}}
        onReconcile={() => {}}
        onResumeMerge={() => {}}
        pr={makePr({
          state: "needs_attention",
          requestedTransport: "$NEW_TRANSPORT",
          resolvedTransport: undefined,
          pendingTransportCreate: true,
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            outcome: "needs_attention",
            unknownSteps: 1,
            conflictReason: "transport_create_outcome_unknown",
          },
        })}
      />,
    );
    expect(transportUnresolvedHtml).toContain('data-recovery-kind="transport_unresolved"');
    expect(transportUnresolvedHtml).toContain("Не удалось подтвердить создание транспорта");
    expect(transportUnresolvedHtml).toContain("SE09/SE10");
    expect(transportUnresolvedHtml).toContain("Сверить с SAP");
    expect(transportUnresolvedHtml).not.toContain("Долить оставшиеся");
    expect(transportUnresolvedHtml).not.toContain("transport_create_outcome_unknown");

    const numericPillHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge
        job={null}
        onActionClick={() => {}}
        pr={makePr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            recordedSteps: 2,
            remainingSteps: 3,
            unknownSteps: 1,
          },
        })}
        variant="header"
      />,
    );
    expect(numericPillHtml).toContain("Внимание 2/6");
    expect(numericPillHtml).toContain("неизвестно: 1");
    expect(numericPillHtml).not.toContain("Долить");
    expect(numericPillHtml).not.toContain("<button");

    const openBlockedPillHtml = renderToStaticMarkup(
      <SapPrHeaderProgressBadge
        job={null}
        onActionClick={() => {}}
        pr={makePr({
          state: "open",
          recoveryBlock: { active: true, reason: "pending_publication" },
        })}
        variant="header"
      />,
    );
    expect(openBlockedPillHtml).toContain('data-pr-state="open"');
    expect(openBlockedPillHtml).toContain("Внимание");
    expect(openBlockedPillHtml).not.toContain("Открыть");
    expect(openBlockedPillHtml).not.toContain("<button");

    const anchorUnknownHtml = renderToStaticMarkup(
      <SapPrChatAnchorCard
        pr={makePr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            recordedSteps: 2,
            remainingSteps: 3,
            unknownSteps: 1,
          },
        })}
      />,
    );
    expect(anchorUnknownHtml).toContain("Записано 2 из 6, неизвестно 1");

    const allHtml = `${numericAttentionHtml}${unknownBannerHtml}${blockedOpenBannerHtml}${transportUnresolvedHtml}${numericPillHtml}${openBlockedPillHtml}${anchorUnknownHtml}`;
    expect(allHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(allHtml).not.toMatch(THICK_LEFT_BORDER);
  });

  it("SapPrMergeStatusBanner: shows human-readable method details for foreign_lock without raw LIMU METH", () => {
    const methodLockHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          reasons: {
            blockedReason: "LOCKED_BY_OTHER_TRANSPORT",
            foreignTransport: "DEVK900999",
            lockConflicts: [{ objectType: "CLAS", objectName: "ZCL_DEMO", part: "LIMU METH RUN" }],
          },
        })}
      />,
    );
    expect(methodLockHtml).toContain('data-banner-kind="foreign-lock"');
    expect(methodLockHtml).toContain("Заблокированный метод:");
    expect(methodLockHtml).not.toContain('role="alert"');
    expect(methodLockHtml).toContain("ZCL_DEMO · RUN");
    expect(methodLockHtml).toContain("DEVK900999");
    expect(methodLockHtml).not.toContain("LIMU METH");
    expect(methodLockHtml).not.toContain('data-banner-kind="open-retry"');
    expect(methodLockHtml).not.toContain("Опубликовать в SAP");
    expect(methodLockHtml).not.toMatch(RAW_TAILWIND_COLORS);
    expect(methodLockHtml).not.toMatch(THICK_LEFT_BORDER);

    const checkOnlyLockHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          checks: [
            {
              id: "preflight_etag",
              kind: "preflight_etag",
              status: "failure",
              summary: "LIMU METH RUN blocked",
              details: {
                lockConflicts: [{ part: "METH RUN" }],
              },
            },
          ],
        })}
      />,
    );
    expect(checkOnlyLockHtml).toContain('data-banner-kind="foreign-lock"');
    expect(checkOnlyLockHtml).toContain("Метод RUN");
    expect(checkOnlyLockHtml).not.toContain("LIMU METH");
    expect(checkOnlyLockHtml).not.toContain('data-banner-kind="checks-failed"');

    const needsAttentionLockHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        onReconcile={() => {}}
        pr={makePr({
          state: "needs_attention",
          reasons: {
            foreignLock: true,
            lockConflicts: [{ objectName: "ZCL_DEMO", method: "SAVE" }],
          },
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            recordedSteps: 1,
            remainingSteps: 2,
          },
        })}
      />,
    );
    expect(needsAttentionLockHtml).toContain('data-banner-kind="needs-attention"');
    expect(needsAttentionLockHtml).toContain('data-slot="sap-pr-foreign-lock-details"');
    expect(needsAttentionLockHtml).toContain("ZCL_DEMO · SAVE");
    expect(needsAttentionLockHtml).toContain("Перепроверить SAP");
    expect(needsAttentionLockHtml).not.toContain("LIMU METH");

    const detailLessLockHtml = renderToStaticMarkup(
      <SapPrMergeStatusBanner
        pr={makePr({
          state: "open",
          reasons: { foreignLock: true },
        })}
      />,
    );
    expect(detailLessLockHtml).not.toContain('data-banner-kind="foreign-lock"');
  });
});
