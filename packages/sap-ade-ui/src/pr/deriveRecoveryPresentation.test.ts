import { describe, expect, it } from "vite-plus/test";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import {
  TRANSPORT_UNRESOLVED_HINT,
  deriveRecoveryPresentation,
  getActiveRecoveryBlock,
  isTransportUnresolvedReason,
  resolveStepCount,
  resolveStepItems,
} from "./deriveRecoveryPresentation";

function makePr(overrides: Partial<SapPullRequest> = {}): SapPullRequest {
  return {
    id: "pr-1",
    number: 12,
    repository: "sap-pr/dev-main",
    workspaceId: "ws-1",
    profileId: "dev-main",
    baseEnv: "DEV",
    title: "Обновление расчёта скидки",
    state: "needs_attention",
    headCommitOid: "head-oid-111",
    createdAt: "2026-12-23T06:00:00.000Z",
    updatedAt: "2026-12-23T06:10:00.000Z",
    commits: [
      {
        oid: "head-oid-111",
        seq: 1,
        title: "Изменение класса",
        author: { kind: "agent", name: "Агент" },
        createdAt: "2026-12-23T06:00:00.000Z",
        additions: 10,
        deletions: 2,
        changedFiles: 1,
      },
    ],
    ...overrides,
  };
}

function makeJob(overrides: Partial<SapBackgroundJob> = {}): SapBackgroundJob {
  return {
    id: "job-1",
    kind: "pr_merge",
    workspaceId: "ws-1",
    profileId: "dev-main",
    prId: "pr-1",
    prNumber: 12,
    commitOid: "head-oid-111",
    state: "failed",
    phase: "executing",
    label: "Публикация",
    completedSteps: 0,
    totalSteps: 5,
    pct: 0,
    startedAt: "2026-12-23T06:01:00.000Z",
    updatedAt: "2026-12-23T06:02:00.000Z",
    ...overrides,
  };
}

describe("deriveRecoveryPresentation", () => {
  it("normalizes numeric and legacy array step counters safely", () => {
    expect(resolveStepCount(3)).toBe(3);
    expect(resolveStepCount(0)).toBe(0);
    expect(resolveStepCount(-2)).toBe(0);
    expect(resolveStepCount(2.9)).toBe(2);
    expect(resolveStepCount(Number.NaN)).toBeUndefined();
    expect(resolveStepCount([{ id: "1" }, { id: "2" }])).toBe(2);
    expect(resolveStepCount([])).toBe(0);
    expect(resolveStepCount(undefined)).toBeUndefined();

    expect(resolveStepItems(3)).toEqual([]);
    expect(resolveStepItems([{ id: "1" }])).toEqual([{ id: "1" }]);
    expect(resolveStepItems(null)).toEqual([]);
  });

  it("handles numeric recordedSteps and remainingSteps without relying on .length", () => {
    const result = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "needs_attention",
          recordedSteps: 3,
          remainingSteps: 2,
          unknownSteps: 0,
          conflictReason: "ошибка активации ABAP",
        },
      }),
    );

    expect(result.kind).toBe("partial_write");
    expect(result.hasSafetyBlock).toBe(false);
    expect(result.canResume).toBe(true);
    expect(result.canAutoRetry).toBe(false);
    expect(result.recordedCount).toBe(3);
    expect(result.remainingCount).toBe(2);
    expect(result.unknownCount).toBe(0);
    expect(result.recordedItems).toEqual([]);
    expect(result.remainingItems).toEqual([]);
    expect(result.allowedActions).toEqual([
      "fix_with_agent",
      "resume",
      "accept_sap_state",
      "reconcile",
    ]);
    expect(new Set(result.allowedActions).size).toBe(result.allowedActions.length);
  });

  it("blocks resume and auto-retry when unknownSteps > 0 (I-02)", () => {
    const result = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "needs_attention",
          recordedSteps: 2,
          remainingSteps: 3,
          unknownSteps: 1,
          conflictReason: "RECONCILE_UNKNOWN",
          summary: "Ответ SAP был потерян при записи объекта.",
        },
      }),
    );

    expect(result.kind).toBe("unknown_mutation");
    expect(result.hasSafetyBlock).toBe(true);
    expect(result.canResume).toBe(false);
    expect(result.canAutoRetry).toBe(false);
    expect(result.requiresReconcile).toBe(true);
    expect(result.primaryAction).toBe("reconcile");
    expect(result.reconcileLabel).toBe("Сверить с SAP");
    expect(result.allowedActions).toEqual(["reconcile", "accept_sap_state"]);
    expect(result.recordedCount).toBe(2);
    expect(result.remainingCount).toBe(3);
    expect(result.unknownCount).toBe(1);
    expect(result.description).toContain("Ответ SAP был потерян при записи объекта.");
    expect(result.description).not.toContain("RECONCILE_UNKNOWN");
    expect(result.badges.map((badge) => badge.label)).toEqual([
      "Записано: 2",
      "Осталось: 3",
      "Неизвестно: 1",
    ]);
  });

  it("blocks resume and auto-retry on open PR when recoveryBlock or pendingPublication is active (I-05)", () => {
    const viaBlock = deriveRecoveryPresentation(
      makePr({
        state: "open",
        recoveryBlock: {
          active: true,
          reason: "pending_publication",
          recordedSteps: 1,
          remainingSteps: 2,
          unknownSteps: 0,
          blockedAt: "2026-12-23T06:04:00.000Z",
        },
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "reverted_to_open",
          recordedSteps: 0,
          remainingSteps: 0,
        },
      }),
    );
    expect(viaBlock.kind).toBe("recovery_blocked");
    expect(viaBlock.hasSafetyBlock).toBe(true);
    expect(viaBlock.canResume).toBe(false);
    expect(viaBlock.canAutoRetry).toBe(false);
    expect(viaBlock.allowedActions).toEqual(["reconcile", "accept_sap_state"]);
    expect(viaBlock.recordedCount).toBe(1);
    expect(viaBlock.remainingCount).toBe(2);

    const viaBoolPending = deriveRecoveryPresentation(
      makePr({
        state: "open",
        pendingPublication: true,
      }),
    );
    expect(viaBoolPending.kind).toBe("recovery_blocked");
    expect(viaBoolPending.hasSafetyBlock).toBe(true);
    expect(viaBoolPending.canResume).toBe(false);
    expect(viaBoolPending.canAutoRetry).toBe(false);

    const viaObjectPending = getActiveRecoveryBlock(
      makePr({
        state: "open",
        pendingPublication: { active: true, reason: "reconcile_required" },
      }),
    );
    expect(viaObjectPending).toEqual({ active: true, reason: "reconcile_required" });
  });

  it("never downgrade unknownSteps from recoveryBlock even if reconcileReport reports 0", () => {
    const result = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        recoveryBlock: {
          active: true,
          reason: "unknown_mutation",
          recordedSteps: 2,
          remainingSteps: 1,
          unknownSteps: 2,
          blockedAt: "2026-12-23T06:04:00.000Z",
        },
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "needs_attention",
          recordedSteps: 0,
          remainingSteps: 1,
          unknownSteps: 0,
        },
      }),
    );

    expect(result.kind).toBe("unknown_mutation");
    expect(result.recordedCount).toBe(2);
    expect(result.unknownCount).toBe(2);
    expect(result.canResume).toBe(false);
  });

  it("shows transport_unresolved hint when pendingTransportCreate or transport error code is present", () => {
    expect(isTransportUnresolvedReason("transport_create_outcome_unknown")).toBe(true);
    expect(isTransportUnresolvedReason("PREFLIGHT_FAILED; transport_lookup_failed")).toBe(true);
    expect(isTransportUnresolvedReason("SYNTAX_CHECK_FAILED")).toBe(false);

    const fromPendingFlag = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        requestedTransport: "$NEW_TRANSPORT",
        resolvedTransport: undefined,
        pendingTransportCreate: true,
        transportCreateAttemptedAt: "2026-12-23T06:01:00.000Z",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "needs_attention",
          unknownSteps: 1,
          conflictReason: "transport_create_outcome_unknown",
        },
      }),
    );
    expect(fromPendingFlag.kind).toBe("transport_unresolved");
    expect(fromPendingFlag.isTransportUnresolved).toBe(true);
    expect(fromPendingFlag.hasSafetyBlock).toBe(true);
    expect(fromPendingFlag.canResume).toBe(false);
    expect(fromPendingFlag.canAutoRetry).toBe(false);
    expect(fromPendingFlag.hint).toBe(TRANSPORT_UNRESOLVED_HINT);
    expect(fromPendingFlag.allowedActions).toEqual(["reconcile", "accept_sap_state"]);
    expect(fromPendingFlag.badges.some((badge) => badge.id === "transport_unresolved")).toBe(true);

    const fromMergeJobPhase = deriveRecoveryPresentation(
      makePr({
        state: "open",
        resolvedTransport: undefined,
        mergeJob: {
          jobId: "job-tr",
          state: "failed",
          phase: "creating_transport",
          completedSteps: 0,
          totalSteps: 3,
        },
      }),
    );
    expect(fromMergeJobPhase.kind).toBe("transport_unresolved");
    expect(fromMergeJobPhase.canAutoRetry).toBe(false);
    expect(fromMergeJobPhase.canResume).toBe(false);

    // Once resolvedTransport is assigned, pendingTransportCreate no longer blocks by itself.
    const afterResolved = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        resolvedTransport: "DEVK904812",
        pendingTransportCreate: true,
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "needs_attention",
          recordedSteps: 1,
          remainingSteps: 2,
          unknownSteps: 0,
        },
      }),
    );
    expect(afterResolved.kind).toBe("partial_write");
    expect(afterResolved.isTransportUnresolved).toBe(false);
    expect(afterResolved.canResume).toBe(true);
  });

  it("handles CTS blocks, explicit conflict outcomes, and fatal_unsupported precedence", () => {
    const ctsMissing = deriveRecoveryPresentation(
      makePr({
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          conflictReason: "cts_missing",
          recordedSteps: 2,
          remainingSteps: 0,
          unknownSteps: 0,
        },
      }),
    );
    expect(ctsMissing.kind).toBe("cts_blocked");
    expect(ctsMissing.hasSafetyBlock).toBe(true);
    expect(ctsMissing.canResume).toBe(false);
    expect(ctsMissing.heading).toContain("CTS");

    const conflict = deriveRecoveryPresentation(
      makePr({
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "conflict",
          recordedSteps: 1,
          remainingSteps: 2,
          unknownSteps: 0,
          summary: "Объект изменён в SAP вручную.",
        },
      }),
    );
    expect(conflict.kind).toBe("conflict");
    expect(conflict.canResume).toBe(false);
    expect(conflict.primaryAction).toBe("reconcile");
    expect(conflict.reconcileLabel).toBe("Сверить с SAP");

    // unknownSteps > 0 must win over fatal_unsupported so reconcile runs first.
    const unknownPlusFatal = deriveRecoveryPresentation(
      makePr({
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          conflictReason: "OPERATION_UNSUPPORTED",
          recordedSteps: 0,
          remainingSteps: 2,
          unknownSteps: 1,
        },
      }),
    );
    expect(unknownPlusFatal.kind).toBe("unknown_mutation");
    expect(unknownPlusFatal.canResume).toBe(false);
    expect(unknownPlusFatal.allowedActions).toEqual(["reconcile", "accept_sap_state"]);
  });

  it("ignores terminal states, historical merged reports, and outdated merge jobs on reopened PRs (B1)", () => {
    const merged = deriveRecoveryPresentation(
      makePr({
        state: "merged",
        recoveryBlock: { active: true, reason: "unknown_mutation", unknownSteps: 2 },
      }),
    );
    expect(merged.kind).toBe("none");
    expect(merged.hasSafetyBlock).toBe(false);

    const reopenedAfterMerge = deriveRecoveryPresentation(
      makePr({
        state: "open",
        headCommitOid: "head-oid-222",
        reconcileReport: {
          checkedAt: "2026-12-23T05:00:00.000Z",
          commitOid: "head-oid-111",
          outcome: "merged",
          recordedSteps: 3,
          remainingSteps: 0,
        },
        mergeJob: {
          jobId: "old-job",
          commitOid: "head-oid-111",
          state: "failed",
          phase: "creating_transport",
          completedSteps: 0,
          totalSteps: 3,
          errorCode: "transport_lookup_failed",
        },
      }),
    );
    expect(reopenedAfterMerge.kind).toBe("none");
    expect(reopenedAfterMerge.hasSafetyBlock).toBe(false);

    const activeUnknownOnOpen = deriveRecoveryPresentation(
      makePr({
        state: "open",
        headCommitOid: "head-oid-222",
        reconcileReport: {
          checkedAt: "2026-12-23T05:00:00.000Z",
          commitOid: "head-oid-111",
          outcome: "needs_attention",
          unknownSteps: 1,
        },
      }),
      makeJob({ commitOid: "head-oid-222", completedSteps: 0, totalSteps: 3 }),
    );
    expect(activeUnknownOnOpen.kind).toBe("unknown_mutation");
    expect(activeUnknownOnOpen.hasSafetyBlock).toBe(true);
    expect(activeUnknownOnOpen.canAutoRetry).toBe(false);
  });

  it("supports safe zero-mutation retry for reverted_to_open when unblocked", () => {
    const result = deriveRecoveryPresentation(
      makePr({
        state: "open",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          outcome: "reverted_to_open",
          recordedSteps: 0,
          remainingSteps: 3,
          unknownSteps: 0,
        },
      }),
    );
    expect(result.kind).toBe("zero_mutation_retry");
    expect(result.hasSafetyBlock).toBe(false);
    expect(result.canAutoRetry).toBe(true);
    expect(result.isSapUnavailableOpenRetry).toBe(true);
    expect(result.heading).toBe("SAP недоступен");
  });

  it("uses totalSteps fallback for remainingCount when numeric remainingSteps is omitted", () => {
    const result = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          recordedSteps: 2,
          unknownSteps: 0,
        },
      }),
      makeJob({ completedSteps: 2, totalSteps: 5 }),
    );
    expect(result.recordedCount).toBe(2);
    expect(result.remainingCount).toBe(3);
    expect(result.canResume).toBe(true);
  });

  it("never falls back to totalSteps when remainingSteps is explicitly 0 or []", () => {
    const zeroNum = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          recordedSteps: 2,
          remainingSteps: 0,
          unknownSteps: 0,
        },
      }),
      makeJob({ completedSteps: 2, totalSteps: 5 }),
    );
    expect(zeroNum.remainingCount).toBe(0);
    expect(zeroNum.canResume).toBe(false);

    const emptyArr = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          recordedSteps: [{ id: "1" }, { id: "2" }],
          remainingSteps: [],
          unknownSteps: 0,
        },
      }),
      makeJob({ completedSteps: 2, totalSteps: 5 }),
    );
    expect(emptyArr.remainingCount).toBe(0);
    expect(emptyArr.canResume).toBe(false);
  });

  it("blocks Go takt-core space-suffixed and transport-qualified CTS codes", () => {
    for (const reason of [
      "cts_missing (E071 empty)",
      "cts_transport_mismatch",
      "cts_unknown (timeout)",
      "cts_transport_unverified",
      "cts_transport_missing",
    ]) {
      const result = deriveRecoveryPresentation(
        makePr({
          reconcileReport: {
            checkedAt: "2026-12-23T06:05:00.000Z",
            recordedSteps: 2,
            remainingSteps: 1,
            unknownSteps: 0,
            conflictReason: reason,
          },
        }),
      );
      expect(result.kind, reason).toBe("cts_blocked");
      expect(result.hasSafetyBlock, reason).toBe(true);
      expect(result.canResume, reason).toBe(false);
    }
  });

  it("ignores non-merge activeJob and outdated mergeJob when computing fallback step counts", () => {
    const result = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        headCommitOid: "head-oid-222",
        mergeJob: {
          jobId: "old-merge",
          commitOid: "head-oid-111",
          state: "failed",
          completedSteps: 0,
          totalSteps: 5,
        },
        reconcileReport: {
          checkedAt: "2026-12-23T06:05:00.000Z",
          recordedSteps: 0,
          unknownSteps: 0,
        },
      }),
      makeJob({
        kind: "pr_checks",
        commitOid: "head-oid-222",
        completedSteps: 1,
        totalSteps: 4,
      }),
    );
    expect(result.recordedCount).toBe(0);
    expect(result.remainingCount).toBe(0);
    expect(result.canResume).toBe(false);
  });

  it("blocks resume and auto-retry on v1.4.9 payloads without recoveryBlock for reconcile_start_failed, reconcile_required, and sap_pr_pending_publication (#229)", () => {
    for (const code of [
      "reconcile_start_failed",
      "RECONCILE_START_FAILED",
      "reconcile_start_failed: timeout",
      "reconcile_required",
      "RECONCILE_REQUIRED",
      "sap_pr_pending_publication",
      "SAP_PR_PENDING_PUBLICATION",
    ]) {
      const viaReconcile = deriveRecoveryPresentation(
        makePr({
          state: "needs_attention",
          mergeJob: {
            jobId: "j-v149",
            commitOid: "head-oid-111",
            state: "failed",
            completedSteps: 1,
            totalSteps: 3,
          },
          reconcileReport: {
            checkedAt: "2026-12-23T08:00:00.000Z",
            outcome: "needs_attention",
            recordedSteps: 1,
            remainingSteps: 2,
            unknownSteps: 0,
            conflictReason: code,
          },
        }),
      );
      expect(viaReconcile.kind, code).toBe("recovery_blocked");
      expect(viaReconcile.hasSafetyBlock, code).toBe(true);
      expect(viaReconcile.canResume, code).toBe(false);
      expect(viaReconcile.canAutoRetry, code).toBe(false);
      expect(viaReconcile.primaryAction, code).toBe("reconcile");
      expect(viaReconcile.reconcileLabel, code).toBe("Сверить с SAP");

      const viaMergeJob = deriveRecoveryPresentation(
        makePr({
          state: "needs_attention",
          mergeJob: {
            jobId: "j-v149-mj",
            commitOid: "head-oid-111",
            state: "failed",
            completedSteps: 1,
            totalSteps: 3,
            errorCode: code,
          },
        }),
      );
      expect(viaMergeJob.kind, `mergeJob:${code}`).toBe("recovery_blocked");
      expect(viaMergeJob.hasSafetyBlock, `mergeJob:${code}`).toBe(true);
      expect(viaMergeJob.canResume, `mergeJob:${code}`).toBe(false);
      expect(viaMergeJob.primaryAction, `mergeJob:${code}`).toBe("reconcile");
    }

    const viaActiveJob = deriveRecoveryPresentation(
      makePr({
        state: "needs_attention",
        reconcileReport: {
          checkedAt: "2026-12-23T08:00:00.000Z",
          outcome: "needs_attention",
          recordedSteps: 1,
          remainingSteps: 2,
          unknownSteps: 0,
        },
      }),
      makeJob({
        state: "failed",
        completedSteps: 1,
        totalSteps: 3,
        errorCode: "RECONCILE_START_FAILED",
      }),
    );
    expect(viaActiveJob.kind).toBe("recovery_blocked");
    expect(viaActiveJob.hasSafetyBlock).toBe(true);
    expect(viaActiveJob.canResume).toBe(false);
    expect(viaActiveJob.primaryAction).toBe("reconcile");
  });
});
