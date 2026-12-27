import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_SAP_UI_PREFERENCES,
  DEFAULT_SAP_WORKFLOW_SETTINGS,
  useSapStore,
} from "../core/sapStore";
import { SapWorkflowSettingsSections } from "../settings/SapWorkflowSettingsSections";
import { SapPrChatAnchorCard } from "./SapPrChatAnchorCard";
import { SapPrCommitsTab } from "./SapPrCommitsTab";
import { SapPrMergeStatusBanner, type SapPrMergeStatusBannerProps } from "./SapPrMergeStatusBanner";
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

const mergeJob = (over: Parameters<typeof makeJob>[0] = {}) =>
  makeJob({
    id: "job-merge-2",
    prId: "pr-id-2",
    prNumber: 2,
    completedSteps: 2,
    totalSteps: 5,
    pct: 40,
    ...over,
  });
const banner = (props: SapPrMergeStatusBannerProps) =>
  renderWithHost(<SapPrMergeStatusBanner {...props} />);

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
      banner({
        activeJob: mergeJob({
          phase: "resuming",
          completedSteps: 3,
          resumeAttempt: 2,
          maxResumeAttempts: 3,
        }),
        pr: stackPr({ state: "merging" }),
      }),
    ).toContain("Запись в SAP  3 из 5");
    expect(banner({ pr: stackPr({ state: "reconciling" }) })).toContain("Сверка с SAP…");
    expect(
      banner({
        onReconcile: noop,
        pr: stackPr({
          state: "checkpoint_pending",
          pendingCheckpoint: { confirmedAt: "2026-12-25T10:00:00Z", lastError: "git locked" },
        }),
      }),
    ).toContain("Завершить чекпоинт");
    expect(
      banner({ childPrNumbers: [3], onOpenTransport: noop, pr: stackPr({ state: "merged" }) }),
    ).toBe("");

    const attention = banner({
      onAcceptSapState: noop,
      onFixWithAgent: noop,
      onReconcile: noop,
      onResumeMerge: noop,
      pr: stackPr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-16T08:28:00Z",
          recordedSteps: 3,
          remainingSteps: 2,
          conflictReason: "ошибка активации",
        },
      }),
    });
    expect(attention).toContain("Записано 3 из 5 шагов, остановка на шаге 4");
    expect(attention).toContain("Повторить с шага 4");
    expect(attention).toContain("Оставить записанное и править");
    expect(attention).not.toContain("Принять состояние SAP");

    const zeroRecordedAtt = banner({
      onAcceptSapState: noop,
      onReconcile: noop,
      onResumeMerge: noop,
      pr: stackPr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-16T08:28:00Z",
          recordedSteps: 0,
          remainingSteps: 3,
          unknownSteps: 0,
          conflictReason: "HTTP_409",
        },
      }),
    });
    expect(zeroRecordedAtt).toContain("В SAP ничего не записано");
    expect(zeroRecordedAtt).toContain("Повторить публикацию");
    expect(zeroRecordedAtt).toContain("Вернуть в правку");
    expect(zeroRecordedAtt).not.toContain("Принять состояние SAP");

    const allRecordedAtt = banner({
      onAcceptSapState: noop,
      onReconcile: noop,
      onResumeMerge: noop,
      pr: stackPr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-16T08:28:00Z",
          recordedSteps: 3,
          remainingSteps: 0,
          unknownSteps: 0,
        },
      }),
    });
    expect(allRecordedAtt).toContain("Все 3 из 3 шагов записаны в SAP");
    expect(allRecordedAtt).toContain("Отметить опубликованным");
    expect(allRecordedAtt).not.toContain("Принять состояние SAP");

    const parentClosed = banner({
      onDetachDependency: noop,
      onRebindDependency: noop,
      pr: stackPr({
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
      }),
    });
    expect(parentClosed).toContain("Родительский PR #1 закрыт");
    expect(parentClosed).toContain("Отвязать");

    expect(
      banner({
        onRecheck: noop,
        pr: stackPr({
          checks: [
            { kind: "preflight", status: "success" },
            { kind: "syntax", status: "failure", summary: "2 ошибки" },
            { kind: "atc", status: "failure" },
          ],
          stack: undefined,
        }),
      }),
    ).toContain("Ошибка проверок: Синтаксис");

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
    const fatalBanner = banner({
      onAcceptSapState: noop,
      onFixWithAgent: noop,
      onResumeMerge: noop,
      pr: fatalPr,
    });
    expect(fatalBanner).not.toContain("Повторить с шага");
    expect(fatalBanner).not.toContain("Повторить публикацию");
    expect(fatalBanner).toContain("Исправить с агентом");
    expect(fatalBanner).toContain("Вернуть в правку");
    expect(fatalBanner).not.toContain("Принять состояние SAP");

    const domainErr = banner({
      pr: stackPr({
        stack: undefined,
        mergeJob: {
          jobId: "j",
          state: "failed",
          completedSteps: 0,
          totalSteps: 2,
          errorCode: "THREAD_REQUIRED",
          errorMessage: "Нет профиля",
        },
      }),
    });
    expect(domainErr).toContain("Нет профиля");
    expect(domainErr).not.toContain("SAP недоступен");
    expect(domainErr).not.toContain("Опубликовать в SAP");

    const unknown = banner({
      onAcceptSapState: noop,
      onReconcile: noop,
      onResumeMerge: noop,
      pr: stackPr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          recordedSteps: 2,
          remainingSteps: 3,
          unknownSteps: 1,
          conflictReason: "RECONCILE_UNKNOWN",
        },
      }),
    });
    expect(unknown).toContain('data-recovery-kind="unknown_mutation"');
    expect(unknown).toContain("Записано 2, неизвестно: 1");
    expect(unknown).toContain("Сверить с SAP");
    expect(unknown).not.toContain("Повторить с шага");
    expect(unknown).not.toContain("Принять состояние SAP");

    const lock = banner({
      pr: stackPr({
        stack: undefined,
        reasons: {
          blockedReason: "LOCKED_BY_OTHER_TRANSPORT",
          foreignTransport: "DEVK900999",
          lockConflicts: [{ objectName: "ZCL_DEMO", part: "LIMU METH RUN" }],
        },
      }),
    });
    expect(lock).toContain("ZCL_DEMO");
    expect(lock).not.toContain("LIMU METH");
  });

  it("renders SapPrCommitsTab, SapPrProgressPills (RU/EN), and SapWorkflowSettingsSections", () => {
    const commitsHtml = renderWithHost(
      <SapPrCommitsTab commits={stackPr().commits} onSelectCommitDiff={noop} />,
    );
    expect(commitsHtml).toContain("8f3a1c2");
    expect(commitsHtml).toContain("Добавить fallback");
    expect(commitsHtml).toContain('data-slot="sap-pr-commit-diff-button"');
    expect(commitsHtml).not.toContain("Агент");
    expect(commitsHtml).not.toContain("ZCL_WM_PICKING_ORDER");
    expect(renderWithHost(<SapPrCommitsTab commits={[]} />)).toContain("Коммитов пока нет");

    const [pr, job] = [stackPr({ state: "merging" }), mergeJob()];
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
