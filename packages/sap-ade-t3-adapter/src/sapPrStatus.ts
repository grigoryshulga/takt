import type { SapBackgroundJob, SapPullRequest } from "@sap-ade/core/ports";

export interface SapPrRecoveryBlock {
  readonly active: boolean;
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly summary?: string | undefined;
}
export type SapPullRequestStatusInput = SapPullRequest & {
  readonly recoveryBlock?: SapPrRecoveryBlock | null | undefined;
  readonly pendingPublication?: boolean | SapPrRecoveryBlock | null | undefined;
};
export interface SapPrStatusError {
  readonly code: string;
  readonly message: string;
  readonly action: string;
  readonly sourceCode?: string | undefined;
}
export interface SapPrStatusBinding {
  readonly threadId?: string | undefined;
  readonly profileId: string;
  readonly system: string | null;
  readonly environment: string | null;
  readonly readOnly: boolean;
}

export const sapPrRecovery = "Create a new SAP PR with sap_pr_commit and createNew: true.";

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);

/** Summarizes canonical Go SAP PR state (Go sidecar `sap_pr_status` is authoritative). */
export function summarizeSapPrStatus(
  pr: SapPullRequestStatusInput | null,
  binding: SapPrStatusBinding | null,
  jobs: readonly SapBackgroundJob[],
  fallbackAtcGateMode: string | null,
  inputErrors: readonly SapPrStatusError[],
) {
  const errors: SapPrStatusError[] = [...inputErrors];
  const commits = pr?.commits ?? [];
  const entries = (pr?.checks ?? []).map((raw) => {
    const r = raw as unknown as Record<string, unknown>;
    const rawStatus = str(r.status) ?? "pending";
    return {
      kind: str(r.kind) ?? str(r.id) ?? str(r.name) ?? "check",
      status: rawStatus === "warning" ? "neutral" : rawStatus === "running" ? "pending" : rawStatus,
      commitOid: str(r.commitOid) ?? str(r.headCommitOid),
      blocking:
        typeof r.blocking === "boolean"
          ? r.blocking
          : typeof r.required === "boolean"
            ? r.required
            : false,
      summary: str(r.summary) ?? str(r.description),
      reason: str(r.reason) ?? str(r.errorCode),
    };
  });
  const blocking = entries.filter(
    (c) => c.blocking && (c.status === "failure" || c.status === "action-required"),
  );
  const threads = (pr?.reviewThreads ?? []).filter((t) => !(t.isResolved ?? t.resolved));
  const rawState = pr?.state ?? null;
  const state =
    pr?.state === "open" && pr.isDraft
      ? "draft"
      : pr?.state === "needs_attention"
        ? "partial"
        : rawState;
  const headCommitOid = pr ? (pr.headCommitOid ?? commits.at(-1)?.oid ?? null) : null;
  const hasStaleCheck =
    headCommitOid !== null &&
    entries.some((c) => c.commitOid !== null && c.commitOid !== headCommitOid);

  if (binding?.readOnly && (binding.environment === "TEST" || binding.environment === "PRD")) {
    const code = binding.environment === "PRD" ? "PRD_READ_ONLY" : "TEST_READ_ONLY";
    if (!errors.some((e) => e.code === code)) {
      errors.push({
        code,
        sourceCode: "LANDSCAPE_WRITE_FORBIDDEN",
        message: `В ${binding.environment} разрешено только чтение.`,
        action: "Select a DEV profile before submitting SAP changes.",
      });
    }
  }
  if (state === "closed")
    errors.push({
      code: "PR_CLOSED_CREATE_NEW",
      message: "This SAP PR is closed.",
      action: sapPrRecovery,
    });
  for (const c of blocking)
    errors.push({
      code: c.kind.toLowerCase().includes("atc")
        ? "ATC_BLOCKS_MERGE"
        : (c.reason ?? "PR_CHECK_FAILED"),
      message: c.summary ?? "A required SAP PR check failed.",
      action: "Inspect the failed check and commit the fix to this SAP PR.",
    });
  if (hasStaleCheck)
    errors.push({
      code: "PR_CHECK_STALE",
      message: "At least one check belongs to an older commit.",
      action: "Wait for or re-run checks for the current head commit.",
    });

  const trkorr = pr?.resolvedTransport || pr?.transport || pr?.requestedTransport;
  const rec = pr?.reconcileReport ?? pr?.lastReconcile;
  const lastMerge = pr?.lastMergeJob ?? pr?.mergeJob;
  const hasRecordedWrites =
    pr === null
      ? null
      : pr.state === "merged" || pr.state === "checkpoint_pending"
        ? true
        : (typeof rec?.recordedSteps === "number" && rec.recordedSteps > 0) ||
            (typeof lastMerge?.completedSteps === "number" && lastMerge.completedSteps > 0)
          ? true
          : pr.recoveryBlock?.active ||
              pr.pendingPublication === true ||
              (isRec(pr.pendingPublication) && pr.pendingPublication.active === true)
            ? null
            : pr.state === "open" || pr.state === "closed"
              ? false
              : null;

  const nextStep = !binding
    ? "Call sap_task_context to select an SAP profile."
    : state === "closed"
      ? sapPrRecovery
      : state === "merged"
        ? "The SAP PR has merged."
        : state === "merging" || state === "reconciling"
          ? "Wait for the running SAP job to finish."
          : state === "partial"
            ? "Ask the developer to reconcile or resume the stopped merge."
            : binding.readOnly
              ? "Select a DEV profile before submitting SAP changes."
              : blocking.length > 0
                ? "Inspect the failed check and commit the fix to this SAP PR."
                : !pr
                  ? "Use sap_pr_commit to open an SAP PR when changes are ready."
                  : threads.length > 0
                    ? `Reply to review threads ${threads.map((t) => t.id).join(", ")} and commit fixes to PR #${pr.number}.`
                    : state === "draft"
                      ? "Set ready with pull_request_update when the SAP PR is ready for review."
                      : "Ask the developer to review and merge in the native SAP PR panel.";

  return {
    pr:
      pr === null
        ? null
        : {
            id: pr.id,
            repository: pr.repository ?? `sap-pr/${pr.profileId.toLowerCase()}`,
            number: pr.number,
            title: pr.title,
            commitOid: headCommitOid,
            rawState,
            state,
            hasRecordedWrites,
          },
    binding,
    content: {
      commits: commits.map((c) => ({
        oid: c.oid,
        parentOid: c.parentOid ?? null,
        title: c.title ?? "",
        touchedObjects: c.touchedObjects ?? [],
      })),
    },
    transport: {
      trkorr: trkorr && !trkorr.startsWith("$") ? trkorr : null,
      createTransport: trkorr === "$NEW_TRANSPORT",
    },
    checks: {
      entries,
      blocking: blocking.map((c) => c.kind),
      atc: { atcGateMode: fallbackAtcGateMode },
      reasons: {
        draft: state === "draft",
        stale: hasStaleCheck,
        pending: entries.some((c) => c.status === "pending"),
      },
    },
    comments: {
      threads: threads.map((t) => ({
        id: t.id,
        path: t.path,
        line: t.line ?? null,
        text: t.comments.at(-1)?.body ?? "",
      })),
    },
    jobs: jobs.map((j) => ({
      jobId: j.id,
      kind: j.kind,
      state: j.state,
      phase: j.phase ?? null,
      errorCode: j.errorCode ?? null,
      errorMessage: j.errorMessage ?? null,
    })),
    next: [nextStep],
    errors,
  };
}
