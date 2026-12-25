import type { SapBackgroundJob, SapPullRequest } from "@sap-ade/core/ports";

export interface SapPrRecoveryBlock {
  readonly active: boolean;
  readonly reason?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly summary?: string | undefined;
  readonly commitOid?: string | undefined;
  readonly transport?: string | undefined;
  readonly jobId?: string | undefined;
  readonly recordedSteps?: number | undefined;
  readonly remainingSteps?: number | undefined;
  readonly unknownSteps?: number | undefined;
  readonly blockedAt?: string | undefined;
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
  readonly version?: number | undefined;
  readonly profileId: string;
  readonly source?: string | undefined;
  readonly mode?: string | undefined;
  readonly mixed?: boolean | undefined;
  readonly diagnostic?: string | undefined;
  readonly system: string | null;
  readonly environment: string | null;
  readonly readOnly: boolean;
}

export type SapPrGeneralCommentAnswerState = "answered" | "unanswered" | "unknown";

export const sapPrRecovery = "Create a new SAP PR with sap_pr_commit and createNew: true.";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const asNonEmptyString = (value: unknown): string | null =>
  typeof value === "string" && value.trim().length > 0 ? value.trim() : null;

const asNumber = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

interface NormalizedCheckEntry {
  readonly kind: string;
  readonly status: string;
  readonly commitOid: string | null;
  readonly blocking: boolean;
  readonly summary: string | null;
  readonly reason: string | null;
  readonly updatedAt: string | null;
  readonly details: Record<string, unknown> | null;
}

const normalizeCheckEntry = (raw: unknown): NormalizedCheckEntry | null => {
  if (!isRecord(raw)) return null;
  const kind =
    asNonEmptyString(raw.kind) ?? asNonEmptyString(raw.id) ?? asNonEmptyString(raw.name) ?? "check";
  const rawStatus = asNonEmptyString(raw.status) ?? asNonEmptyString(raw.conclusion) ?? "pending";
  const status =
    rawStatus === "warning" ? "neutral" : rawStatus === "running" ? "pending" : rawStatus;
  const blocking =
    typeof raw.blocking === "boolean"
      ? raw.blocking
      : typeof raw.required === "boolean"
        ? raw.required
        : false;
  const summary =
    asNonEmptyString(raw.summary) ??
    asNonEmptyString(raw.description) ??
    asNonEmptyString(raw.log) ??
    null;
  const reason = asNonEmptyString(raw.reason) ?? asNonEmptyString(raw.errorCode) ?? null;
  const commitOid = asNonEmptyString(raw.commitOid) ?? asNonEmptyString(raw.headCommitOid) ?? null;
  const updatedAt = asNonEmptyString(raw.updatedAt) ?? asNonEmptyString(raw.finishedAt) ?? null;
  const details = isRecord(raw.details) ? raw.details : null;
  return { kind, status, commitOid, blocking, summary, reason, updatedAt, details };
};

const normalizeAtcSummary = (
  atcCheck: NormalizedCheckEntry | undefined,
  fallbackAtcGateMode: string | null,
) => {
  const details = atcCheck?.details ?? null;
  const rawPriorities = details && isRecord(details.priorities) ? details.priorities : null;
  const p1 = rawPriorities ? asNumber(rawPriorities.p1) : null;
  const p2 = rawPriorities ? asNumber(rawPriorities.p2) : null;
  const p3 = rawPriorities ? asNumber(rawPriorities.p3) : null;
  const hasPriorities = p1 !== null || p2 !== null || p3 !== null;
  const savedMode = details ? asNonEmptyString(details.atcGateMode ?? details.mode) : null;
  return {
    atcGateMode: savedMode ?? fallbackAtcGateMode ?? null,
    threshold: details ? asNonEmptyString(details.threshold) : null,
    action: details ? asNonEmptyString(details.action) : null,
    variant: details ? asNonEmptyString(details.variant) : null,
    priorities: hasPriorities ? { p1, p2, p3 } : null,
    verdict: details ? asNonEmptyString(details.verdict) : (atcCheck?.status ?? null),
    policySource:
      savedMode !== null ? "check" : fallbackAtcGateMode !== null ? "settings" : "unknown",
  };
};

const isAtcCheck = (check: NormalizedCheckEntry): boolean =>
  check.kind === "atc" || check.kind === "atc_gate" || check.kind.toLowerCase().includes("atc");

const hasActiveRecoveryBlockOf = (pr: SapPullRequestStatusInput): boolean => {
  if (pr.state === "merged" || pr.state === "closed" || pr.state === "checkpoint_pending") {
    return false;
  }
  if (pr.recoveryBlock?.active === true) return true;
  if (pr.pendingPublication === true) return true;
  if (isRecord(pr.pendingPublication) && pr.pendingPublication.active === true) return true;
  return false;
};

const hasPendingTransportCreateSignalOf = (
  pr: SapPullRequest,
  jobs: readonly SapBackgroundJob[],
): boolean => {
  if (pr.resolvedTransport?.trim()) return false;
  const lastMerge = pr.lastMergeJob ?? pr.mergeJob;
  if (
    pr.pendingTransportCreate === true ||
    Boolean(pr.transportCreateAttemptedAt?.trim()) ||
    lastMerge?.pendingTransportCreate === true ||
    Boolean(lastMerge?.transportCreateAttemptedAt?.trim()) ||
    lastMerge?.phase?.trim().toLowerCase() === "creating_transport"
  ) {
    return true;
  }
  return jobs.some(
    (job) => job.kind === "pr_merge" && job.phase?.trim().toLowerCase() === "creating_transport",
  );
};

const TRANSPORT_UNRESOLVED_REASON_CODES = new Set([
  "transport_lookup_failed",
  "ambiguous_created_transport",
  "transport_adopt_failed",
  "transport_create_outcome_unknown",
  "transport_unresolved",
]);

const splitRecoveryReasonCodes = (raw: string | null | undefined): readonly string[] => {
  if (!raw) return [];
  return raw
    .split(";")
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
};

const isIndeterminateReasonCode = (
  raw: string | null | undefined,
  includeTransportUnresolved: boolean,
): boolean =>
  splitRecoveryReasonCodes(raw).some((lower) => {
    if (
      lower === "reconcile_unknown" ||
      lower === "reconcile_start_failed" ||
      lower.startsWith("reconcile_start_failed ") ||
      lower.startsWith("reconcile_start_failed:") ||
      lower === "reconcile_required" ||
      lower.startsWith("reconcile_required ") ||
      lower.startsWith("reconcile_required:") ||
      lower === "sap_pr_pending_publication" ||
      lower.startsWith("sap_pr_pending_publication ") ||
      lower.startsWith("sap_pr_pending_publication:") ||
      lower === "cts_missing" ||
      lower.startsWith("cts_missing ") ||
      lower === "cts_transport_mismatch" ||
      lower.startsWith("cts_transport_mismatch ") ||
      lower === "cts_unknown" ||
      lower.startsWith("cts_unknown ") ||
      lower === "cts_transport_unverified" ||
      lower.startsWith("cts_transport_unverified ") ||
      lower === "cts_transport_missing" ||
      lower.startsWith("cts_transport_missing ") ||
      lower === "cts_not_required_rejected" ||
      lower.startsWith("cts_not_required_rejected ") ||
      lower === "cts_unverified" ||
      lower.startsWith("cts_unverified ")
    ) {
      return true;
    }
    return includeTransportUnresolved && TRANSPORT_UNRESOLVED_REASON_CODES.has(lower);
  });

const hasIndeterminateWriteStateOf = (
  pr: SapPullRequestStatusInput,
  jobs: readonly SapBackgroundJob[],
): boolean => {
  const includeTransportUnresolved = !pr.resolvedTransport?.trim();
  const reconcile = pr.reconcileReport ?? pr.lastReconcile;
  if (
    reconcile !== undefined &&
    ((typeof reconcile.unknownSteps === "number" && reconcile.unknownSteps > 0) ||
      reconcile.outcome === "unknown" ||
      isIndeterminateReasonCode(reconcile.conflictReason, includeTransportUnresolved))
  ) {
    return true;
  }
  const lastMerge = pr.lastMergeJob ?? pr.mergeJob;
  if (isIndeterminateReasonCode(lastMerge?.errorCode, includeTransportUnresolved)) {
    return true;
  }
  if (
    jobs.some(
      (job) =>
        job.kind === "pr_merge" &&
        isIndeterminateReasonCode(job.errorCode, includeTransportUnresolved),
    )
  ) {
    return true;
  }
  return hasActiveRecoveryBlockOf(pr) || hasPendingTransportCreateSignalOf(pr, jobs);
};

const hasRecordedWritesOf = (
  pr: SapPullRequestStatusInput,
  jobs: readonly SapBackgroundJob[],
): boolean | null => {
  if (pr.state === "merged" || pr.state === "checkpoint_pending") return true;
  const reconcile = pr.reconcileReport ?? pr.lastReconcile;
  if (reconcile !== undefined) {
    if (typeof reconcile.recordedSteps === "number" && reconcile.recordedSteps > 0) {
      return true;
    }
    if (Array.isArray(reconcile.recordedSteps) && reconcile.recordedSteps.length > 0) {
      return true;
    }
    if (hasIndeterminateWriteStateOf(pr, jobs)) {
      return null;
    }
    if (typeof reconcile.recordedSteps === "number" || Array.isArray(reconcile.recordedSteps)) {
      return false;
    }
  }
  const lastMerge = pr.lastMergeJob ?? pr.mergeJob;
  if (typeof lastMerge?.completedSteps === "number" && lastMerge.completedSteps > 0) {
    return true;
  }
  if (hasIndeterminateWriteStateOf(pr, jobs)) {
    return null;
  }
  if (typeof lastMerge?.completedSteps === "number") {
    return false;
  }
  const mergeJob = jobs.find((job) => job.kind === "pr_merge");
  if (mergeJob !== undefined && typeof mergeJob.completedSteps === "number") {
    return mergeJob.completedSteps > 0;
  }
  if (pr.state === "open" || pr.state === "closed") return false;
  return null;
};

const normalizeGeneralComments = (pr: SapPullRequest | null) => {
  const rawComments = (pr?.comments ?? []).filter((comment) => comment.kind === "issue-comment");
  const repliedIds = new Set<string>();
  for (const comment of rawComments) {
    const raw = comment as unknown as Record<string, unknown>;
    const parentId = asNonEmptyString(raw.replyToCommentId);
    if (parentId !== null) {
      repliedIds.add(parentId);
    }
  }
  return rawComments.map((comment) => {
    const raw = comment as unknown as Record<string, unknown>;
    const hasReplyKey = Object.hasOwn(raw, "replyToCommentId");
    const linkKnown = hasReplyKey || raw.linkKnown === true;
    const replyToCommentId = hasReplyKey ? asNonEmptyString(raw.replyToCommentId) : undefined;
    const answerState: SapPrGeneralCommentAnswerState = repliedIds.has(comment.id)
      ? "answered"
      : linkKnown
        ? "unanswered"
        : "unknown";
    return {
      id: comment.id,
      text: comment.body ?? "",
      ...(hasReplyKey ? { replyToCommentId: replyToCommentId ?? null } : {}),
      answerState,
    };
  });
};

const normalizeJobs = (pr: SapPullRequest | null, jobs: readonly SapBackgroundJob[]) => {
  const normalized = jobs.map((job) => {
    const raw = job as unknown as Record<string, unknown>;
    return {
      jobId: job.id,
      kind: job.kind,
      state: job.state,
      phase: asNonEmptyString(job.phase),
      completedSteps: asNumber(job.completedSteps),
      totalSteps: asNumber(job.totalSteps),
      stepStates: job.stepStates ?? null,
      resumeAttempt: asNumber(job.resumeAttempt),
      errorCode: asNonEmptyString(job.errorCode),
      errorMessage: asNonEmptyString(job.errorMessage),
      reconcileReport: isRecord(raw.reconcileReport) ? raw.reconcileReport : null,
    };
  });
  if (normalized.length > 0 || pr === null) return normalized;
  const fallback = pr.lastMergeJob ?? pr.mergeJob;
  if (!fallback) return [];
  return [
    {
      jobId: fallback.jobId,
      kind: "pr_merge",
      state: fallback.state,
      phase: fallback.phase ?? null,
      completedSteps: fallback.completedSteps ?? null,
      totalSteps: fallback.totalSteps ?? null,
      stepStates: null,
      resumeAttempt: fallback.resumeAttempt ?? null,
      errorCode: fallback.errorCode ?? null,
      errorMessage: fallback.errorMessage ?? null,
      reconcileReport: pr.reconcileReport ?? pr.lastReconcile ?? null,
    },
  ];
};

const orderedCommits = (pr: SapPullRequest): readonly SapPullRequest["commits"][number][] => {
  const commits = pr.commits ?? [];
  if (commits.length <= 1) return commits;
  const byOid = new Map(commits.map((commit) => [commit.oid, commit] as const));
  const hasParentLink = commits.some(
    (commit) => commit.parentOid !== undefined && byOid.has(commit.parentOid),
  );
  if (!hasParentLink) return commits;
  const head = (pr.headCommitOid ? byOid.get(pr.headCommitOid) : undefined) ?? commits.at(-1);
  if (!head) return commits;
  const chain: SapPullRequest["commits"][number][] = [];
  const visited = new Set<string>();
  let current: SapPullRequest["commits"][number] | undefined = head;
  while (current && !visited.has(current.oid)) {
    visited.add(current.oid);
    chain.push(current);
    current = current.parentOid ? byOid.get(current.parentOid) : undefined;
  }
  chain.reverse();
  if (chain.length === commits.length || (pr.headCommitOid !== undefined && chain.length > 1)) {
    return chain;
  }
  return commits;
};

const computeRevertedPaths = (
  pr: SapPullRequest,
  commits: readonly SapPullRequest["commits"][number][],
): Set<string> => {
  const baseFiles = new Map<string, string>();
  if (isRecord(pr.baseBaseline)) {
    for (const [path, content] of Object.entries(pr.baseBaseline)) {
      if (typeof content === "string") baseFiles.set(path, content);
    }
  }
  const headFiles = new Map<string, string>();
  const touchedPaths = new Set<string>();
  const seenDeleted = new Set<string>();
  for (const commit of commits) {
    const before = isRecord(commit.beforeFiles) ? commit.beforeFiles : null;
    const after = isRecord(commit.afterFiles) ? commit.afterFiles : null;
    if (before) {
      for (const [path, content] of Object.entries(before)) {
        if (
          typeof content === "string" &&
          !baseFiles.has(path) &&
          !headFiles.has(path) &&
          !seenDeleted.has(path)
        ) {
          baseFiles.set(path, content);
        }
      }
    }
    if (after) {
      for (const [path, content] of Object.entries(after)) {
        touchedPaths.add(path);
        if (typeof content === "string") {
          headFiles.set(path, content);
          seenDeleted.delete(path);
        } else if (content === null) {
          headFiles.delete(path);
          seenDeleted.add(path);
        }
      }
      if (before) {
        for (const path of Object.keys(before)) {
          if (!Object.hasOwn(after, path)) {
            touchedPaths.add(path);
            headFiles.delete(path);
            seenDeleted.add(path);
          }
        }
      }
    }
  }
  const reverted = new Set<string>();
  for (const path of touchedPaths) {
    if (headFiles.has(path)) {
      if (baseFiles.has(path) && baseFiles.get(path) === headFiles.get(path)) {
        reverted.add(path);
      }
    } else if (!baseFiles.has(path)) {
      reverted.add(path);
    }
  }
  return reverted;
};

const getStepPayload = (step: Record<string, unknown>): Record<string, unknown> | null =>
  isRecord(step.params)
    ? step.params
    : isRecord(step.args)
      ? step.args
      : isRecord(step.arguments)
        ? step.arguments
        : null;

const canonicalObjectType = (raw: string): string => {
  const upper = raw.toUpperCase();
  if (upper === "CLASS") return "CLAS";
  if (upper === "REPORT" || upper === "PROGRAM") return "PROG";
  if (upper === "INTERFACE") return "INTF";
  return upper;
};

const extractStepPath = (step: unknown): string | null => {
  if (!isRecord(step)) return null;
  const direct = asNonEmptyString(step.path);
  if (direct !== null) return direct;
  const nested = getStepPayload(step);
  return nested ? asNonEmptyString(nested.path) : null;
};

const stepKeyOf = (step: unknown, fallbackKey: string): string => {
  if (!isRecord(step)) return fallbackKey;
  const path = extractStepPath(step);
  if (path !== null) return `path:${path}`;
  const nested = getStepPayload(step);
  const objectType =
    asNonEmptyString(step.objectType) ??
    (nested ? (asNonEmptyString(nested.objectType) ?? asNonEmptyString(nested.type)) : null);
  const objectName =
    asNonEmptyString(step.objectName) ??
    (nested ? (asNonEmptyString(nested.objectName) ?? asNonEmptyString(nested.name)) : null);
  if (objectType !== null && objectName !== null) {
    const part = asNonEmptyString(step.part) ?? (nested ? asNonEmptyString(nested.part) : null);
    const baseKey = `obj:${canonicalObjectType(objectType)}:${objectName.toUpperCase()}`;
    return part !== null ? `${baseKey}:part:${part.toUpperCase()}` : baseKey;
  }
  const id =
    asNonEmptyString(step.id) ?? asNonEmptyString(step.stepId) ?? asNonEmptyString(step.key);
  if (id !== null) return `id:${id}`;
  const name = asNonEmptyString(step.name);
  if (name !== null) return `name:${name}`;
  return fallbackKey;
};

const extractAggregatedSteps = (pr: SapPullRequest | null): readonly unknown[] | null => {
  if (pr === null) return null;
  const rawPr = pr as unknown as Record<string, unknown>;
  if (Array.isArray(rawPr.steps)) return rawPr.steps;
  const commits = orderedCommits(pr);
  if (commits.length === 0) return [];
  const revertedPaths = computeRevertedPaths(pr, commits);
  const byKey = new Map<string, unknown[]>();
  let sawSteps = false;
  for (const [commitIndex, commit] of commits.entries()) {
    if (!Array.isArray(commit.steps)) continue;
    sawSteps = true;
    const commitByKey = new Map<string, unknown[]>();
    for (const [stepIndex, step] of commit.steps.entries()) {
      const key = stepKeyOf(step, `${commitIndex}:${stepIndex}`);
      const list = commitByKey.get(key);
      if (list) list.push(step);
      else commitByKey.set(key, [step]);
    }
    for (const [key, entries] of commitByKey) {
      byKey.set(key, entries);
    }
  }
  if (!sawSteps) return null;
  const result: unknown[] = [];
  for (const entries of byKey.values()) {
    for (const step of entries) {
      const path = extractStepPath(step);
      if (path !== null && revertedPaths.has(path)) continue;
      result.push(step);
    }
  }
  return result;
};

const extractChangedPaths = (pr: SapPullRequest | null): readonly string[] => {
  if (pr === null) return [];
  const rawPr = pr as unknown as Record<string, unknown>;
  if (Array.isArray(rawPr.changedPaths)) {
    return rawPr.changedPaths.filter((entry): entry is string => typeof entry === "string");
  }
  const paths = new Set<string>();
  for (const commit of pr.commits ?? []) {
    const rawCommit = commit as unknown as Record<string, unknown>;
    if (Array.isArray(rawCommit.changedPaths)) {
      for (const path of rawCommit.changedPaths) {
        if (typeof path === "string" && path.length > 0) paths.add(path);
      }
    }
    if (Array.isArray(commit.steps)) {
      for (const step of commit.steps) {
        if (isRecord(step) && typeof step.path === "string" && step.path.length > 0) {
          paths.add(step.path);
        }
      }
    }
  }
  return [...paths];
};

const dependsOnOf = (
  pr: SapPullRequest,
): { readonly id: string; readonly number?: number | undefined } | null => {
  const rawId = asNonEmptyString(pr.dependsOnPrId) ?? asNonEmptyString(pr.dependsOn);
  const rawNumber = asNumber(pr.dependsOnNumber);
  if (rawId === null && rawNumber === null) return null;
  return {
    id: rawId ?? String(rawNumber),
    ...(rawNumber === null ? {} : { number: rawNumber }),
  };
};

export function summarizeSapPrStatus(
  pr: SapPullRequestStatusInput | null,
  binding: SapPrStatusBinding | null,
  jobs: readonly SapBackgroundJob[],
  fallbackAtcGateMode: string | null,
  inputErrors: readonly SapPrStatusError[],
) {
  const errors: SapPrStatusError[] = [...inputErrors];
  const commits = pr?.commits ?? [];
  const entries = (pr?.checks ?? [])
    .map((entry) => normalizeCheckEntry(entry))
    .filter((entry): entry is NormalizedCheckEntry => entry !== null);
  const blocking = entries.filter(
    (check) => check.blocking && (check.status === "failure" || check.status === "action-required"),
  );
  const pendingChecks = entries.filter((check) => check.status === "pending");
  const atcEntry = entries.find(isAtcCheck);
  const atc = normalizeAtcSummary(atcEntry, fallbackAtcGateMode);
  const threads = (pr?.reviewThreads ?? []).filter(
    (thread) => !(thread.isResolved ?? thread.resolved),
  );
  const general = normalizeGeneralComments(pr);
  const unansweredGeneral = general.filter((comment) => comment.answerState === "unanswered");
  const rawState = pr?.state ?? null;
  const state =
    pr?.state === "open" && pr.isDraft
      ? "draft"
      : pr?.state === "needs_attention"
        ? "partial"
        : (pr?.state ?? null);
  const headCommitOid = pr === null ? null : (pr.headCommitOid ?? commits.at(-1)?.oid ?? null);
  const isEmptyDraft =
    state === "draft" &&
    commits.every(
      (commit) => (commit.touchedObjects?.length ?? 0) === 0 && (commit.steps?.length ?? 0) === 0,
    ) &&
    extractChangedPaths(pr).length === 0;
  const normalizedJobs = normalizeJobs(pr, jobs);
  const hasStaleCheck =
    headCommitOid !== null &&
    entries.some((check) => check.commitOid !== null && check.commitOid !== headCommitOid);
  const parentBlocked = pr?.stack?.membership?.blockedByParent === true;

  if (binding?.readOnly && (binding.environment === "TEST" || binding.environment === "PRD")) {
    const code = binding.environment === "PRD" ? "PRD_READ_ONLY" : "TEST_READ_ONLY";
    if (!errors.some((error) => error.code === code)) {
      errors.push({
        code,
        sourceCode: "LANDSCAPE_WRITE_FORBIDDEN",
        message: `В ${binding.environment} разрешено только чтение. Выберите DEV для записи.`,
        action: "Select a DEV profile before submitting SAP changes.",
      });
    }
  }
  if (state === "closed") {
    errors.push({
      code: "PR_CLOSED_CREATE_NEW",
      message: "This SAP PR is closed.",
      action: sapPrRecovery,
    });
  }
  for (const check of blocking) {
    const isAtc = check === atcEntry;
    errors.push({
      code: isAtc ? "ATC_BLOCKS_MERGE" : (check.reason ?? "PR_CHECK_FAILED"),
      ...(isAtc && check.reason ? { sourceCode: check.reason } : {}),
      message: check.summary ?? "A required SAP PR check failed.",
      action: "Inspect the failed check and commit the fix to this SAP PR.",
    });
  }
  if (hasStaleCheck) {
    errors.push({
      code: "PR_CHECK_STALE",
      message: "At least one check belongs to an older commit than the current PR head.",
      action: "Wait for or re-run checks for the current head commit.",
    });
  }
  for (const job of normalizedJobs) {
    if (state === "partial" && job.state === "failed" && job.errorMessage) {
      errors.push({
        code: job.errorCode ?? "PR_JOB_FAILED",
        message: job.errorMessage,
        action:
          "Ask the developer to reconcile or resume the stopped job in the native SAP PR panel.",
      });
    }
  }

  const next: string[] = [];
  const pushNext = (step: string) => {
    if (!next.includes(step) && next.length < 2) next.push(step);
  };

  if (binding === null) {
    pushNext("Call sap_task_context to verify or select an SAP profile for this thread.");
  } else if (errors.some((error) => error.code === "SAP_PR_TARGET_AMBIGUOUS")) {
    pushNext("Pass prNumber to select a specific SAP PR.");
  } else if (state === "closed") {
    pushNext(sapPrRecovery);
  } else if (state === "merged") {
    pushNext("The SAP PR has merged.");
  } else if (state === "checkpoint_pending") {
    pushNext(
      "SAP publication is confirmed; wait for local checkpoint finalization or ask the developer to reconcile.",
    );
  } else if (state === "merging" || state === "reconciling") {
    pushNext("Wait for the running SAP job to finish.");
  } else if (state === "partial") {
    pushNext("Ask the developer to inspect the stopped merge and reconcile or resume it.");
  } else if (binding.readOnly) {
    pushNext("Select a DEV profile before submitting SAP changes.");
  } else if (blocking.length > 0) {
    pushNext("Inspect the failed check and commit the fix to this SAP PR.");
  } else if (pr === null) {
    pushNext("Use sap_pr_commit to open an SAP PR when changes are ready.");
  } else if (threads.length > 0) {
    pushNext(
      `Reply to review threads ${threads.map((thread) => thread.id).join(", ")} with pull_request_respond and commit fixes to PR #${pr.number}.`,
    );
  } else if (unansweredGeneral.length > 0) {
    pushNext(
      `Reply directly to unanswered general comment(s) ${unansweredGeneral.map((comment) => comment.id).join(", ")}.`,
    );
  } else if (state === "draft") {
    pushNext(
      isEmptyDraft
        ? "Add changes with sap_pr_commit before marking the draft ready."
        : "Set ready with pull_request_update when the SAP PR is ready for review.",
    );
  } else {
    pushNext("Ask the developer to review and merge in the native SAP PR panel.");
  }

  const trkorr = pr?.resolvedTransport || pr?.transport || pr?.requestedTransport;
  const createTransport = trkorr === "$NEW_TRANSPORT";
  const rawPr = pr as Record<string, unknown> | null;

  return {
    pr:
      pr === null
        ? null
        : {
            id: pr.id,
            workId: asNonEmptyString(rawPr?.workId) ?? null,
            ownerThreadId: asNonEmptyString(rawPr?.ownerThreadId) ?? null,
            repository: pr.repository ?? `sap-pr/${pr.profileId.toLowerCase()}`,
            number: pr.number,
            title: pr.title,
            commitOid: headCommitOid,
            dependsOn: dependsOnOf(pr),
            rawState,
            state,
            hasRecordedWrites: hasRecordedWritesOf(pr, jobs),
            ...(pr.sapConfirmedAt ? { sapConfirmedAt: pr.sapConfirmedAt } : {}),
            ...(pr.pendingCheckpoint ? { pendingCheckpoint: pr.pendingCheckpoint } : {}),
          },
    binding,
    content: {
      commits: commits.map((commit) => ({
        oid: commit.oid,
        parentOid: commit.parentOid ?? null,
        title: commit.title ?? "",
        touchedObjects: commit.touchedObjects ?? [],
      })),
      objects: [
        ...new Map(
          commits
            .flatMap((commit) => commit.touchedObjects ?? [])
            .map((object) => [`${object.objectType}:${object.objectName}`, object] as const),
        ).values(),
      ],
      changedPaths: extractChangedPaths(pr),
      steps: extractAggregatedSteps(pr),
    },
    transport: {
      trkorr: trkorr && !trkorr.startsWith("$") ? trkorr : null,
      createTransport,
      status: createTransport
        ? "pending_creation"
        : trkorr === "$INHERIT_PARENT_TRANSPORT"
          ? "inherit_parent"
          : trkorr
            ? "assigned"
            : "unassigned",
      ctsState: "unknown",
    },
    checks: {
      entries: entries.map(({ details: _details, ...rest }) => rest),
      blocking: blocking.map((check) => check.kind),
      atc,
      reasons: {
        draft: state === "draft",
        parentBlocked,
        overlap: false,
        stale: hasStaleCheck,
        pending: pendingChecks.length > 0,
      },
    },
    comments: {
      threads: threads.map((thread) => ({
        id: thread.id,
        path: thread.path,
        line: thread.line ?? null,
        isOutdated: thread.isOutdated === true,
        text: thread.comments.at(-1)?.body ?? "",
      })),
      general,
    },
    jobs: normalizedJobs,
    next,
    errors,
  };
}
