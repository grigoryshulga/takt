import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  useSapStore,
} from "../core/sapStore";
import { SapWorkflowSettingsSections } from "../settings/SapWorkflowSettingsSections";
import { SapPrChatAnchorCard } from "./SapPrChatAnchorCard";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { SapPrMergeStatusBanner } from "./SapPrMergeStatusBanner";
import { SapPrHeaderProgressBadge, SapPrRowProgressPill } from "./SapPrProgressPills";
import {
  RAW_TAILWIND_COLORS,
  THICK_LEFT_BORDER,
  makeJob,
  makePr,
  noop,
  renderWithHost,
} from "./prTestFixtures.test-util";
import { hasFatalUnsupportedPrError } from "./sapPrFormatting";

const stackPr = (overrides: Parameters<typeof makePr>[0] = {}) =>
  makePr({
    id: "pr-id-2",
    number: 2,
    resolvedTransport: "DEVK904812",
    additions: 42,
    deletions: 8,
    commits: [
      {
        oid: "4c91e0b111111",
        seq: 1,
        title: "Уточнить WHERE-фильтр",
        author: { kind: "agent", name: "Агент" },
        timestamp: "2026-12-16T08:08:00Z",
        additions: 26,
        deletions: 6,
        changedFiles: 2,
        touchedObjects: [{ objectType: "CLAS", objectName: "ZCL_WM_PICKING_ORDER" }],
      },
      {
        oid: "8f3a1c2222222",
        seq: 2,
        title: "Добавить fallback",
        body: "Учтены замечания.",
        author: { kind: "agent", name: "Агент" },
        timestamp: "2026-12-16T08:21:00Z",
        additions: 16,
        deletions: 2,
        changedFiles: 1,
        touchedObjects: [{ objectType: "TABL", objectName: "ZT_WM_PICK" }],
      },
    ],
    stack: {
      base: "DEV",
      layers: [
        { prId: "pr-id-1", prNumber: 1, title: "Таблица", state: "open", depth: 1 },
        {
          prId: "pr-id-2",
          prNumber: 2,
          title: "Проверка",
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
  });

const mergeJob = (overrides: Parameters<typeof makeJob>[0] = {}) =>
  makeJob({
    id: "job-merge-2",
    prId: "pr-id-2",
    prNumber: 2,
    completedSteps: 2,
    totalSteps: 5,
    pct: 40,
    ...overrides,
  });

describe("SAP PR flat UI components", () => {
  it("SapPrChatAnchorCard: renders all PR states with 0 ABAP objects, 0 mandants, and 1px border", () => {
    const htmls = [
      renderWithHost(<SapPrChatAnchorCard onOpenPr={noop} pr={stackPr()} />),
      renderWithHost(
        <SapPrChatAnchorCard
          activeJob={mergeJob()}
          onOpenPr={noop}
          pr={stackPr({ state: "merging" })}
        />,
      ),
      renderWithHost(<SapPrChatAnchorCard pr={stackPr({ state: "reconciling" })} />),
      renderWithHost(<SapPrChatAnchorCard pr={stackPr({ state: "checkpoint_pending" })} />),
      renderWithHost(
        <SapPrChatAnchorCard pr={stackPr({ state: "merged" })} unlockedChildNumbers={[3]} />,
      ),
      renderWithHost(
        <SapPrChatAnchorCard
          pr={stackPr({
            state: "needs_attention",
            reconcileReport: {
              checkedAt: "2026-12-16T08:28:00Z",
              recordedSteps: [{}, {}, {}],
              remainingSteps: [{}, {}],
              conflictReason: "ошибка активации",
            },
          })}
        />,
      ),
      renderWithHost(<SapPrChatAnchorCard pr={stackPr({ state: "closed" })} />),
    ];
    expect(htmls[0]).toContain("PR#2");
    expect(htmls[0]).toContain("зависит от PR#1");
    expect(htmls[1]).toContain("Публикация 2/5");
    expect(htmls[2]).toContain("Сверка с SAP…");
    expect(htmls[3]).toContain("Ожидание чекпоинта");
    expect(htmls[4]).toContain("разблокирован PR#3");
    expect(htmls[5]).toContain("Записано 3 из 5, ошибка активации");
    expect(htmls[6]).toContain("Закрыт");

    const all = htmls.join("");
    expect(all).not.toContain("ZCL_WM_PICKING_ORDER");
    expect(all).not.toContain("/100");
    expect(all).not.toMatch(RAW_TAILWIND_COLORS);
    expect(all).not.toMatch(THICK_LEFT_BORDER);
  });

  it("SapPrMergeStatusBanner: renders lifecycle, stack, checks, recovery blocks, domain errors, and foreign locks", () => {
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner
          activeJob={mergeJob({
            phase: "resuming",
            completedSteps: 3,
            resumeAttempt: 2,
            maxResumeAttempts: 3,
          })}
          pr={stackPr({ state: "merging" })}
        />,
      ),
    ).toContain("Продолжаем публикацию (3/5 · попытка 2/3)");
    expect(
      renderWithHost(<SapPrMergeStatusBanner pr={stackPr({ state: "reconciling" })} />),
    ).toContain("Сверка с SAP и CTS…");
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner
          onReconcile={noop}
          pr={stackPr({
            state: "checkpoint_pending",
            pendingCheckpoint: { confirmedAt: "2026-12-25T10:00:00Z", lastError: "git locked" },
          })}
        />,
      ),
    ).toContain("Завершить чекпоинт");
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner
          childPrNumbers={[3]}
          onOpenTransport={noop}
          pr={stackPr({ state: "merged" })}
        />,
      ),
    ).toContain("Разблокирован дочерний PR #3");

    const attention = renderWithHost(
      <SapPrMergeStatusBanner
        onAcceptSapState={noop}
        onFixWithAgent={noop}
        onReconcile={noop}
        onResumeMerge={noop}
        pr={stackPr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-16T08:28:00Z",
            recordedSteps: 3,
            remainingSteps: 2,
            conflictReason: "ошибка активации",
          },
        })}
      />,
    );
    expect(attention).toContain("Долить оставшиеся (2)");
    expect(attention).toContain("Принять состояние SAP");

    const parentClosed = renderWithHost(
      <SapPrMergeStatusBanner
        onDetachDependency={noop}
        onRebindDependency={noop}
        pr={stackPr({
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
    expect(parentClosed).toContain("Родительский PR #1 закрыт без публикации");
    expect(parentClosed).toContain("Отвязать зависимость");

    const checksFailed = renderWithHost(
      <SapPrMergeStatusBanner
        onRecheck={noop}
        pr={stackPr({
          checks: [
            { kind: "preflight", status: "success" },
            { kind: "syntax", status: "failure", summary: "2 ошибки" },
            { kind: "atc", status: "failure" },
          ],
        })}
      />,
    );
    expect(checksFailed).toContain("Не пройдена 1 из 2: Синтаксис (2 ошибки)");

    // Fatal unsupported hides Долить
    const fatalPr = stackPr({
      state: "needs_attention",
      reconcileReport: {
        checkedAt: "2026-12-16T08:28:00Z",
        recordedSteps: [],
        remainingSteps: [{}],
        conflictReason: "OPERATION_UNSUPPORTED",
        summary: "Не поддерживается.",
      },
    });
    expect(hasFatalUnsupportedPrError(fatalPr)).toBe(true);
    expect(
      renderWithHost(
        <SapPrMergeStatusBanner onFixWithAgent={noop} onResumeMerge={noop} pr={fatalPr} />,
      ),
    ).not.toContain("Долить оставшиеся");

    // Domain error never masked as SAP недоступен; no duplicate publish CTA
    const domainErr = renderWithHost(
      <SapPrMergeStatusBanner
        pr={stackPr({
          mergeJob: {
            jobId: "j",
            state: "failed",
            completedSteps: 0,
            totalSteps: 2,
            errorCode: "THREAD_REQUIRED",
            errorMessage: "Нет профиля",
          },
        })}
      />,
    );
    expect(domainErr).toContain("Публикация не выполнена");
    expect(domainErr).not.toContain("SAP недоступен");
    expect(domainErr).not.toContain("Опубликовать в SAP");

    // Unknown steps & transport_unresolved hide resume/retry
    const unknown = renderWithHost(
      <SapPrMergeStatusBanner
        onAcceptSapState={noop}
        onReconcile={noop}
        onResumeMerge={noop}
        pr={stackPr({
          state: "needs_attention",
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00Z",
            recordedSteps: 2,
            remainingSteps: 3,
            unknownSteps: 1,
            conflictReason: "RECONCILE_UNKNOWN",
          },
        })}
      />,
    );
    expect(unknown).toContain('data-recovery-kind="unknown_mutation"');
    expect(unknown).not.toContain("Долить оставшиеся");

    // Foreign lock humanizes LIMU METH
    const lock = renderWithHost(
      <SapPrMergeStatusBanner
        pr={stackPr({
          reasons: {
            blockedReason: "LOCKED_BY_OTHER_TRANSPORT",
            foreignTransport: "DEVK900999",
            lockConflicts: [{ objectName: "ZCL_DEMO", part: "LIMU METH RUN" }],
          },
        })}
      />,
    );
    expect(lock).toContain("ZCL_DEMO · RUN");
    expect(lock).not.toContain("LIMU METH");
  });

  it("renders SapPrCommitsTab, SapPrProgressPills (RU/EN), and SapWorkflowSettingsSections", () => {
    const commitsHtml = renderWithHost(
      <SapPrCommitsTab commits={stackPr().commits} onSelectCommitDiff={noop} />,
    );
    expect(commitsHtml).toContain("8f3a1c2");
    expect(commitsHtml).toContain("ZCL_WM_PICKING_ORDER");
    expect(renderWithHost(<SapPrCommitsTab commits={[]} />)).toContain("Коммитов пока нет");

    const pr = stackPr({ state: "merging" });
    const job = mergeJob();
    useSapStore.getState().hydratePrs([pr]);
    useSapStore.getState().hydrateJobs([job]);
    expect(renderWithHost(<SapPrRowProgressPill job={job} pr={pr} />)).toContain("Публикация 2/5");

    const headerBadge = renderWithHost(
      <SapPrHeaderProgressBadge
        job={null}
        pr={stackPr({
          checks: [
            { kind: "preflight", status: "success" },
            { kind: "syntax", status: "failure" },
          ],
        })}
        variant="header"
      />,
    );
    expect(headerBadge).toContain('data-variant="header"');
    expect(headerBadge).toContain("Проверки 1/2");

    const settingsHtml = renderWithHost(
      <SapWorkflowSettingsSections
        atcVariants={[]}
        disabled={false}
        effectivePrWritingStyle={{
          mode: "inherit",
          source: "inherited",
          instructions: "Пиши кратко.",
          customInstructions: "",
        }}
        onUiChange={noop}
        onWorkflowChange={noop}
        prWritingStyle={{ mode: "inherit", customInstructions: "" }}
        ui={DEFAULT_SAP_UI_PREFERENCES}
        workflow={DEFAULT_SAP_WORKFLOW_SETTINGS}
      />,
    );
    expect(settingsHtml).toContain("Инструкции для текстов SAP PR");
  });
});
