import { describe, expect, it } from "vite-plus/test";
import {
  TRANSPORT_UNRESOLVED_HINT,
  deriveRecoveryPresentation,
  getActiveRecoveryBlock,
  isTransportUnresolvedReason,
  resolveStepCount,
  resolveStepItems,
} from "./deriveRecoveryPresentation";
import { makeJob, makePr } from "./prTestFixtures";

const recPr = (overrides: Parameters<typeof makePr>[0] = {}) =>
  makePr({ number: 12, state: "needs_attention", headCommitOid: "head-1", ...overrides });

const recJob = (overrides: Parameters<typeof makeJob>[0] = {}) =>
  makeJob({
    prNumber: 12,
    commitOid: "head-1",
    state: "failed",
    completedSteps: 0,
    totalSteps: 5,
    pct: 0,
    ...overrides,
  });

describe("deriveRecoveryPresentation", () => {
  it("normalizes numeric and array step counters and computes partial_write actions", () => {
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

    const res = deriveRecoveryPresentation(
      recPr({
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          outcome: "needs_attention",
          recordedSteps: 3,
          remainingSteps: 2,
          unknownSteps: 0,
          conflictReason: "ошибка активации ABAP",
        },
      }),
    );
    expect(res).toMatchObject({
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
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          outcome: "needs_attention",
          recordedSteps: 2,
          remainingSteps: 3,
          unknownSteps: 1,
          conflictReason: "RECONCILE_UNKNOWN",
          summary: "Ответ SAP потерян.",
        },
      }),
    );
    expect(unk).toMatchObject({
      kind: "unknown_mutation",
      hasSafetyBlock: true,
      canResume: false,
      primaryAction: "reconcile",
      allowedActions: ["reconcile", "accept_sap_state"],
    });
    expect(unk.description).toContain("Ответ SAP потерян.");
    expect(unk.description).not.toContain("RECONCILE_UNKNOWN");
    expect(unk.badges.map((b) => b.label)).toEqual(["Записано: 2", "Осталось: 3", "Неизвестно: 1"]);

    const blk = deriveRecoveryPresentation(
      recPr({
        state: "open",
        recoveryBlock: {
          active: true,
          reason: "pending_publication",
          recordedSteps: 1,
          remainingSteps: 2,
          unknownSteps: 0,
        },
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          outcome: "reverted_to_open",
          recordedSteps: 0,
          remainingSteps: 0,
        },
      }),
    );
    expect(blk).toMatchObject({
      kind: "recovery_blocked",
      hasSafetyBlock: true,
      canResume: false,
      canAutoRetry: false,
      recordedCount: 1,
      remainingCount: 2,
    });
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
      "reconcile_start_failed: timeout",
      "reconcile_required",
      "sap_pr_pending_publication",
    ]) {
      expect(
        deriveRecoveryPresentation(
          recPr({
            reconcileReport: {
              checkedAt: "2026-12-23T08:00:00Z",
              recordedSteps: 1,
              remainingSteps: 2,
              conflictReason: code,
            },
          }),
        ),
      ).toMatchObject({ kind: "recovery_blocked", canResume: false });
      expect(
        deriveRecoveryPresentation(
          recPr({
            mergeJob: {
              jobId: "j",
              commitOid: "head-1",
              state: "failed",
              completedSteps: 1,
              totalSteps: 3,
              errorCode: code,
            },
          }),
        ),
      ).toMatchObject({ kind: "recovery_blocked", canResume: false });
    }
    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: {
            checkedAt: "2026-12-23T08:00:00Z",
            recordedSteps: 1,
            remainingSteps: 2,
          },
        }),
        recJob({ errorCode: "RECONCILE_START_FAILED" }),
      ).kind,
    ).toBe("recovery_blocked");
  });

  it("handles transport_unresolved, CTS blocks, conflict, and unknownSteps > fatal_unsupported precedence", () => {
    expect(isTransportUnresolvedReason("PREFLIGHT_FAILED; transport_lookup_failed")).toBe(true);
    expect(isTransportUnresolvedReason("SYNTAX_CHECK_FAILED")).toBe(false);

    const trUnresolved = deriveRecoveryPresentation(
      recPr({
        resolvedTransport: undefined,
        pendingTransportCreate: true,
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          unknownSteps: 1,
          conflictReason: "transport_create_outcome_unknown",
        },
      }),
    );
    expect(trUnresolved).toMatchObject({
      kind: "transport_unresolved",
      isTransportUnresolved: true,
      hasSafetyBlock: true,
      canResume: false,
      hint: TRANSPORT_UNRESOLVED_HINT,
    });

    const trPhase = deriveRecoveryPresentation(
      recPr({
        state: "open",
        resolvedTransport: undefined,
        mergeJob: {
          jobId: "j",
          state: "failed",
          phase: "creating_transport",
          completedSteps: 0,
          totalSteps: 3,
        },
      }),
    );
    expect(trPhase.kind).toBe("transport_unresolved");

    const trResolved = deriveRecoveryPresentation(
      recPr({
        resolvedTransport: "DEVK904812",
        pendingTransportCreate: true,
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          recordedSteps: 1,
          remainingSteps: 2,
          unknownSteps: 0,
        },
      }),
    );
    expect(trResolved).toMatchObject({ kind: "partial_write", canResume: true });

    for (const reason of [
      "cts_missing (E071 empty)",
      "cts_transport_mismatch",
      "cts_unknown (timeout)",
      "cts_transport_unverified",
    ]) {
      expect(
        deriveRecoveryPresentation(
          recPr({ reconcileReport: { checkedAt: "2026-12-23T06:05:00Z", conflictReason: reason } }),
        ),
      ).toMatchObject({ kind: "cts_blocked", hasSafetyBlock: true, canResume: false });
    }

    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00Z",
            outcome: "conflict",
            recordedSteps: 1,
            remainingSteps: 2,
          },
        }),
      ),
    ).toMatchObject({ kind: "conflict", canResume: false, primaryAction: "reconcile" });
    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00Z",
            conflictReason: "OPERATION_UNSUPPORTED",
            unknownSteps: 1,
          },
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
          reconcileReport: {
            checkedAt: "2026-12-23T05:00:00Z",
            commitOid: "head-1",
            outcome: "merged",
            recordedSteps: 3,
            remainingSteps: 0,
          },
          mergeJob: {
            jobId: "old",
            commitOid: "head-1",
            state: "failed",
            phase: "creating_transport",
            completedSteps: 0,
            totalSteps: 3,
            errorCode: "transport_lookup_failed",
          },
        }),
      ).kind,
    ).toBe("none");

    const retry = deriveRecoveryPresentation(
      recPr({
        state: "open",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00Z",
          outcome: "reverted_to_open",
          recordedSteps: 0,
          remainingSteps: 3,
        },
      }),
    );
    expect(retry).toMatchObject({
      kind: "zero_mutation_retry",
      canAutoRetry: true,
      isSapUnavailableOpenRetry: true,
      heading: "SAP недоступен",
    });

    expect(
      deriveRecoveryPresentation(
        recPr({ reconcileReport: { checkedAt: "2026-12-23T06:05:00Z", recordedSteps: 2 } }),
        recJob({ completedSteps: 2, totalSteps: 5 }),
      ).remainingCount,
    ).toBe(3);
    expect(
      deriveRecoveryPresentation(
        recPr({
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00Z",
            recordedSteps: 2,
            remainingSteps: 0,
          },
        }),
        recJob({ completedSteps: 2, totalSteps: 5 }),
      ).canResume,
    ).toBe(false);
    expect(
      deriveRecoveryPresentation(
        recPr({
          headCommitOid: "head-2",
          mergeJob: {
            jobId: "old",
            commitOid: "head-1",
            state: "failed",
            completedSteps: 0,
            totalSteps: 5,
          },
          reconcileReport: { checkedAt: "2026-12-23T06:05:00Z", recordedSteps: 0 },
        }),
        recJob({ kind: "pr_checks", commitOid: "head-2", completedSteps: 1, totalSteps: 4 }),
      ).remainingCount,
    ).toBe(0);
  });
});
