import { describe, expect, it } from "vite-plus/test";
import {
  TRANSPORT_UNRESOLVED_HINT,
  deriveRecoveryPresentation,
  getActiveRecoveryBlock,
  isTransportUnresolvedReason,
  resolveLinearRecoveryCopy,
  resolveStepCount,
  resolveStepItems,
} from "./deriveRecoveryPresentation";
import { makeJob, makePr } from "./prTestFixtures.test-util";

const recPr = (over: Parameters<typeof makePr>[0] = {}) =>
  makePr({ number: 12, state: "needs_attention", headCommitOid: "head-1", ...over });
const recJob = (over: Parameters<typeof makeJob>[0] = {}) =>
  makeJob({
    prNumber: 12,
    commitOid: "head-1",
    state: "failed",
    completedSteps: 0,
    totalSteps: 5,
    pct: 0,
    ...over,
  });
const rep = (over: Record<string, unknown> = {}) => ({
  checkedAt: "2026-12-23T06:05:00Z",
  ...over,
});

describe("deriveRecoveryPresentation", () => {
  it("normalizes step counters and computes partial_write actions", () => {
    expect([
      resolveStepCount(3),
      resolveStepCount(-2),
      resolveStepCount(2.9),
      resolveStepCount(Number.NaN),
      resolveStepCount([{}, {}]),
    ]).toEqual([3, 0, 2, undefined, 2]);
    expect([resolveStepItems(3), resolveStepItems([{ id: "1" }]), resolveStepItems(null)]).toEqual([
      [],
      [{ id: "1" }],
      [],
    ]);
    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: rep({
            outcome: "needs_attention",
            recordedSteps: 3,
            remainingSteps: 2,
            unknownSteps: 0,
            conflictReason: "ошибка активации ABAP",
          }),
        }),
      ),
    ).toMatchObject({
      kind: "partial_write",
      hasSafetyBlock: false,
      canResume: true,
      recordedCount: 3,
      remainingCount: 2,
      allowedActions: ["fix_with_agent", "resume", "accept_sap_state", "reconcile"],
    });
  });

  it("blocks resume/auto-retry on unknownSteps, recoveryBlock, pendingPublication, and recovery-required codes", () => {
    const unk = deriveRecoveryPresentation(
      recPr({
        reconcileReport: rep({
          outcome: "needs_attention",
          recordedSteps: 2,
          remainingSteps: 3,
          unknownSteps: 1,
          conflictReason: "RECONCILE_UNKNOWN",
          summary: "Ответ SAP потерян.",
        }),
      }),
    );
    expect(unk).toMatchObject({
      kind: "unknown_mutation",
      hasSafetyBlock: true,
      canResume: false,
      primaryAction: "reconcile",
      allowedActions: ["reconcile"],
    });
    expect(unk.description).toContain("Ответ SAP потерян.");
    expect(unk.badges.map((b) => b.label)).toEqual(["Записано: 2", "Осталось: 3", "Неизвестно: 1"]);

    expect(
      deriveRecoveryPresentation(recPr({ state: "open", pendingPublication: true })).kind,
    ).toBe("recovery_blocked");
    expect(
      getActiveRecoveryBlock(
        recPr({
          state: "open",
          pendingPublication: { active: true, reason: "reconcile_required" },
        }),
      ),
    ).toEqual({ active: true, reason: "reconcile_required" });

    for (const code of [
      "reconcile_start_failed",
      "RECONCILE_START_FAILED",
      "reconcile_required",
      "sap_pr_pending_publication",
    ]) {
      expect(
        deriveRecoveryPresentation(
          recPr({
            reconcileReport: rep({ recordedSteps: 1, remainingSteps: 2, conflictReason: code }),
          }),
        ),
      ).toMatchObject({ kind: "recovery_blocked", canResume: false });
    }
    expect(
      deriveRecoveryPresentation(
        recPr({ reconcileReport: rep({ recordedSteps: 1, remainingSteps: 2 }) }),
        recJob({ errorCode: "RECONCILE_START_FAILED" }),
      ).kind,
    ).toBe("recovery_blocked");
  });

  it("handles transport_unresolved, CTS blocks, conflict, and unknownSteps > fatal_unsupported precedence", () => {
    expect(isTransportUnresolvedReason("PREFLIGHT_FAILED; transport_lookup_failed")).toBe(true);
    expect(isTransportUnresolvedReason("SYNTAX_CHECK_FAILED")).toBe(false);
    expect(
      deriveRecoveryPresentation(
        recPr({
          resolvedTransport: undefined,
          pendingTransportCreate: true,
          reconcileReport: rep({
            unknownSteps: 1,
            conflictReason: "transport_create_outcome_unknown",
          }),
        }),
      ),
    ).toMatchObject({
      kind: "transport_unresolved",
      isTransportUnresolved: true,
      hasSafetyBlock: true,
      canResume: false,
      hint: TRANSPORT_UNRESOLVED_HINT,
    });
    expect(
      deriveRecoveryPresentation(
        recPr({
          resolvedTransport: "DEVK904812",
          pendingTransportCreate: true,
          reconcileReport: rep({ recordedSteps: 1, remainingSteps: 2, unknownSteps: 0 }),
        }),
      ),
    ).toMatchObject({ kind: "partial_write", canResume: true });
    for (const reason of ["cts_missing (E071 empty)", "cts_unknown (timeout)"]) {
      expect(
        deriveRecoveryPresentation(recPr({ reconcileReport: rep({ conflictReason: reason }) })),
      ).toMatchObject({ kind: "cts_blocked", hasSafetyBlock: true, canResume: false });
    }
    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: rep({ outcome: "conflict", recordedSteps: 1, remainingSteps: 2 }),
        }),
      ),
    ).toMatchObject({ kind: "conflict", canResume: false, primaryAction: "reconcile" });
    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: rep({ conflictReason: "OPERATION_UNSUPPORTED", unknownSteps: 1 }),
        }),
      ).kind,
    ).toBe("unknown_mutation");
  });

  it("handles terminal/outdated reports, step fallbacks, and zero_mutation_retry", () => {
    expect(
      deriveRecoveryPresentation(
        recPr({
          state: "merged",
          recoveryBlock: { active: true, reason: "unknown_mutation", unknownSteps: 2 },
        }),
      ).kind,
    ).toBe("none");
    expect(
      deriveRecoveryPresentation(
        recPr({
          state: "open",
          headCommitOid: "head-2",
          reconcileReport: rep({
            commitOid: "head-1",
            outcome: "merged",
            recordedSteps: 3,
            remainingSteps: 0,
          }),
        }),
      ).kind,
    ).toBe("none");
    expect(
      deriveRecoveryPresentation(
        recPr({
          state: "open",
          reconcileReport: rep({
            outcome: "reverted_to_open",
            recordedSteps: 0,
            remainingSteps: 3,
          }),
        }),
      ),
    ).toMatchObject({
      kind: "zero_mutation_retry",
      canAutoRetry: true,
      isSapUnavailableOpenRetry: true,
      heading: "SAP недоступен",
    });
    expect(
      deriveRecoveryPresentation(
        recPr({ reconcileReport: rep({ recordedSteps: 2 }) }),
        recJob({ completedSteps: 2, totalSteps: 5 }),
      ).remainingCount,
    ).toBe(3);
  });

  it("derives linear recovery copy and actions across 0-recorded, partial-write, all-recorded, and safety-block states (#317)", () => {
    // 0 recorded in needs_attention -> linear zero-recorded copy
    const zeroAtt = deriveRecoveryPresentation(
      recPr({
        reconcileReport: rep({
          outcome: "needs_attention",
          recordedSteps: 0,
          remainingSteps: 3,
          unknownSteps: 0,
          conflictReason: "HTTP_409",
        }),
      }),
    );
    expect(zeroAtt).toMatchObject({
      kind: "partial_write",
      hasSafetyBlock: false,
      canResume: true,
      linear: {
        factLine: "В SAP ничего не записано",
        acceptLabel: "Вернуть в правку",
        resumeLabel: "Повторить публикацию",
        zeroStepsRecorded: true,
        allStepsRecorded: false,
      },
    });

    // Partial write with Go RecoveryBlock{reason: "partial_write", unknownSteps: 0} -> linear partial copy
    const partialBlk = deriveRecoveryPresentation(
      recPr({
        recoveryBlock: {
          active: true,
          reason: "partial_write",
          recordedSteps: 2,
          remainingSteps: 3,
          unknownSteps: 0,
        },
        reconcileReport: rep({
          outcome: "needs_attention",
          recordedSteps: 2,
          remainingSteps: 3,
          unknownSteps: 0,
          conflictReason: "ABAP_SYNTAX_ERROR",
        }),
      }),
    );
    expect(partialBlk).toMatchObject({
      kind: "partial_write",
      hasSafetyBlock: false,
      canResume: true,
      linear: {
        factLine: "Записано 2 из 5 шагов, остановка на шаге 3",
        acceptLabel: "Оставить записанное и править",
        resumeLabel: "Повторить с шага 3",
        zeroStepsRecorded: false,
        allStepsRecorded: false,
      },
    });

    // All steps recorded (N of N, 0 remaining, 0 unknown) -> single finalize action
    const allRec = deriveRecoveryPresentation(
      recPr({
        reconcileReport: rep({
          outcome: "needs_attention",
          recordedSteps: 4,
          remainingSteps: 0,
          unknownSteps: 0,
        }),
      }),
    );
    expect(allRec).toMatchObject({
      kind: "partial_write",
      hasSafetyBlock: false,
      canResume: false,
      primaryAction: "accept_sap_state",
      allowedActions: ["accept_sap_state", "reconcile"],
      linear: {
        factLine: "Все 4 из 4 шагов записаны в SAP",
        acceptLabel: "Отметить опубликованным",
        allStepsRecorded: true,
        zeroStepsRecorded: false,
      },
    });

    // Safety block hides accept & resume labels
    expect(
      resolveLinearRecoveryCopy({
        recordedCount: 1,
        remainingCount: 2,
        unknownCount: 1,
        hasSafetyBlock: true,
      }),
    ).toMatchObject({
      factLine: "Записано 1, неизвестно: 1",
      acceptLabel: "",
      resumeLabel: "",
    });
  });
});
