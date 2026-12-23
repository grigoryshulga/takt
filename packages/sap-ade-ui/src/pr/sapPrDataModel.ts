import { selectPostAtcActionableFindings } from "../atc/atcModel";
import type {
  SapAtcFinding,
  SapBackgroundJob,
  SapCallerContext,
  SapPostAtcBlocker,
  SapPostAtcResult,
  SapPrActor,
  SapPrBaseEnv,
  SapPrCheck,
  SapPrComment,
  SapPrStackInfo,
  SapPrStatus,
  SapPrThread,
  SapPullRequest,
} from "../core/sapRpcTypes";
import {
  selectJobsForPr,
  selectSapPrById,
  selectSapPrByNumber,
  selectActiveJobForPr,
  type SapStoreState,
} from "../core/sapStore";
import { deriveRecoveryPresentation, resolveStepCount } from "./deriveRecoveryPresentation";
import {
  formatSapPrEnv,
  hasFatalUnsupportedPrError,
  hasForeignLockInDetails,
  isForeignLockSignal,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  isStaleSourceError,
  resolvePrAttentionReason,
  resolvePrDiffTotals,
  resolvePrTransportCode,
  summarizePrChecks,
  visiblePrChecks,
} from "./sapPrFormatting";

export type SapPrStaleBannerState = "none" | "foreign-lock" | "sync-conflict";

export interface SapPrLookup {
  readonly environmentId?: string | undefined;
  readonly prId?: string | undefined;
  readonly repository?: string | undefined;
  readonly profileId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly prNumber?: number | undefined;
}

export interface SapPrMetadataState {
  readonly id: string;
  readonly number: number;
  readonly repository?: string | undefined;
  readonly workspaceId: string;
  readonly profileId: string;
  readonly ownerThreadId?: string | undefined;
  readonly hasOwnerThread: boolean;
  readonly baseEnv: SapPrBaseEnv;
  readonly title: string;
  readonly body?: string | undefined;
  readonly state: SapPrStatus;
  readonly isDraft: boolean;
  readonly transport?: string | undefined;
  readonly author?: SapPrActor | undefined;
  readonly stack?: SapPrStackInfo | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number;
  readonly commitCount: number;
  readonly commentCount: number;
  readonly threadCount: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt?: string | undefined;
  readonly closedAt?: string | undefined;
}

export interface SapPrPublishStepsState {
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly recordedSteps: number;
  readonly remainingSteps: number;
  readonly pct: number;
  readonly phase?: string | undefined;
  readonly label?: string | undefined;
  readonly isRunning: boolean;
  readonly isReconciling: boolean;
  readonly isPausedNeedsAttention: boolean;
  readonly fatalUnsupported: boolean;
  readonly attentionReason?: string | undefined;
}

export interface SapPrChecksState {
  readonly checks: readonly SapPrCheck[];
  readonly total: number;
  readonly completed: number;
  readonly running: number;
  readonly failed: readonly SapPrCheck[];
  readonly hasActive: boolean;
  readonly isRunning: boolean;
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly blockedByPostAtc?: SapPostAtcBlocker | undefined;
  readonly postAtcActionableFindings: readonly SapAtcFinding[];
}

export interface SapPrViewState {
  readonly environmentId?: string | undefined;
  readonly pr: SapPullRequest;
  readonly activeJob: SapBackgroundJob | null;
  readonly metadata: SapPrMetadataState;
  readonly publishSteps: SapPrPublishStepsState;
  readonly checks: SapPrChecksState;
  readonly staleBannerState: SapPrStaleBannerState;
  readonly commits: SapPullRequest["commits"];
  readonly comments: readonly SapPrComment[];
  readonly reviewThreads: readonly SapPrThread[];
}

export function makeHumanSapCaller(
  workspaceId: string | undefined,
  threadId: string | undefined,
): SapCallerContext {
  return {
    surface: "panel",
    contributionId: "sap",
    ...(workspaceId ? { workspaceId } : {}),
    ...(threadId ? { threadId } : {}),
  };
}

export const SYNC_BASELINE_ERROR_FALLBACK = "Проверьте подключение к SAP и повторите попытку.";

function extractFirstReadableLine(text: string): string | null {
  const firstLine = text.trim().split("\n")[0]?.trim() ?? "";
  if (!firstLine || /^at\s+/.test(firstLine)) return null;
  if (
    (firstLine.startsWith("{") && firstLine.endsWith("}")) ||
    (firstLine.startsWith("[") && firstLine.endsWith("]"))
  ) {
    return null;
  }
  return firstLine;
}

function parseTrailingJsonMessage(
  raw: string,
): { readonly parsed: true; readonly message: string | null } | { readonly parsed: false } {
  const start = raw.search(/[[{]/);
  if (start === -1) return { parsed: false };
  const candidateJson = raw.slice(start).trim();
  try {
    const value = JSON.parse(candidateJson) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      for (const key of ["message", "error", "detail"]) {
        const candidate = record[key];
        if (typeof candidate === "string") {
          const line = extractFirstReadableLine(candidate);
          if (line) return { parsed: true, message: line };
        }
      }
    }
    return { parsed: true, message: null };
  } catch {
    return { parsed: false };
  }
}

export function formatReadableSapPrSyncError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = raw.trim();
  if (!trimmed) return SYNC_BASELINE_ERROR_FALLBACK;

  // Strip stack-frame lines before inspecting for JSON payloads (e.g. `{...}\n    at fn`).
  const nonStackLines = trimmed.split("\n").filter((line) => !/^\s*at\s+/.test(line));
  const body = nonStackLines.join("\n").trim();
  if (!body) return SYNC_BASELINE_ERROR_FALLBACK;

  const jsonStart = body.search(/[[{]/);
  if (jsonStart !== -1) {
    const result = parseTrailingJsonMessage(body);
    if (result.parsed) {
      if (result.message) return result.message;
      const prefix = body
        .slice(0, jsonStart)
        .trim()
        .replace(/[:\-\s]+$/, "");
      if (!prefix) return SYNC_BASELINE_ERROR_FALLBACK;
      return extractFirstReadableLine(prefix) ?? SYNC_BASELINE_ERROR_FALLBACK;
    }
  }

  return extractFirstReadableLine(body) ?? SYNC_BASELINE_ERROR_FALLBACK;
}

export function resolveSapPrStaleBannerState(
  pr: Pick<
    SapPullRequest,
    | "state"
    | "checks"
    | "reasons"
    | "lastMergeJob"
    | "mergeJob"
    | "reconcileReport"
    | "lastReconcile"
  >,
  activeJob?: Pick<SapBackgroundJob, "kind" | "state" | "errorCode" | "errorMessage"> | null,
): SapPrStaleBannerState {
  if (pr.state === "merged" || pr.state === "closed") return "none";

  const preflightEtag = (pr.checks ?? []).find(isPreflightEtagCheck);
  const preflightEtagStatus = preflightEtag
    ? String(preflightEtag.status ?? "")
        .trim()
        .toLowerCase()
    : "";

  // Explicit active foreign-lock flags always hard-block.
  if (
    pr.reasons?.foreignLock === true ||
    pr.reasons?.lockedByOtherTransport === true ||
    isForeignLockSignal(pr.reasons?.blockedReason)
  ) {
    return "foreign-lock";
  }

  const isPreflightEtagFailed =
    preflightEtagStatus === "failure" || preflightEtagStatus === "failed";
  if (isPreflightEtagForeignLockFailure(preflightEtag)) {
    return "foreign-lock";
  }

  if (pr.reasons?.stale === true) return "sync-conflict";
  if (pr.reasons?.stale === false) return "none";
  if (preflightEtagStatus === "success") return "none";
  if (isPreflightEtagFailed) return "sync-conflict";

  // Historical job/reconcile fallbacks when neither reasons nor preflight_etag settled state.
  if (
    isForeignLockSignal(pr.lastMergeJob?.errorCode) ||
    isForeignLockSignal(pr.lastMergeJob?.errorMessage) ||
    isForeignLockSignal(pr.mergeJob?.errorCode) ||
    isForeignLockSignal(pr.mergeJob?.errorMessage) ||
    (activeJob?.kind === "pr_merge" &&
      (isForeignLockSignal(activeJob.errorCode) || isForeignLockSignal(activeJob.errorMessage))) ||
    isForeignLockSignal(pr.reconcileReport?.conflictReason) ||
    hasForeignLockInDetails(pr.reconcileReport?.details) ||
    isForeignLockSignal(pr.lastReconcile?.conflictReason) ||
    hasForeignLockInDetails(pr.lastReconcile?.details)
  ) {
    return "foreign-lock";
  }

  if (
    pr.lastMergeJob &&
    isStaleSourceError(pr.lastMergeJob.errorCode, pr.lastMergeJob.errorMessage)
  ) {
    return "sync-conflict";
  }
  if (pr.mergeJob && isStaleSourceError(pr.mergeJob.errorCode, pr.mergeJob.errorMessage)) {
    return "sync-conflict";
  }
  if (
    activeJob?.kind === "pr_merge" &&
    isStaleSourceError(activeJob.errorCode, activeJob.errorMessage)
  ) {
    return "sync-conflict";
  }
  return "none";
}

export function isSapPrStaleSource(
  pr: Pick<
    SapPullRequest,
    | "state"
    | "checks"
    | "reasons"
    | "lastMergeJob"
    | "mergeJob"
    | "reconcileReport"
    | "lastReconcile"
  >,
  activeJob?: Pick<SapBackgroundJob, "kind" | "state" | "errorCode" | "errorMessage"> | null,
): boolean {
  return resolveSapPrStaleBannerState(pr, activeJob) !== "none";
}

export function selectRebindAncestorCandidate(
  pr: SapPullRequest | null,
  currentPrNumber: number,
): number | null {
  if (!pr) return null;
  const currentDepth = pr.stack?.membership?.depth ?? Number.POSITIVE_INFINITY;
  const childIdSet = new Set(pr.stack?.membership?.childPrIds ?? []);
  const closedParentNumber = pr.stack?.membership?.parentPrNumber ?? pr.dependsOnNumber;
  const ancestorCandidates = (pr.stack?.layers ?? [])
    .filter(
      (layer) =>
        layer.prNumber !== currentPrNumber &&
        layer.prNumber !== closedParentNumber &&
        layer.depth < currentDepth &&
        !childIdSet.has(layer.prId) &&
        layer.state === "open",
    )
    .sort((a, b) => b.depth - a.depth);
  return ancestorCandidates[0]?.prNumber ?? null;
}

export function selectSapPrRecord(
  state: SapStoreState,
  lookup: SapPrLookup,
): SapPullRequest | null {
  const scope = lookup.environmentId ? { environmentId: lookup.environmentId } : undefined;
  if (lookup.prId) {
    return selectSapPrById(state, lookup.prId, scope);
  }
  if (lookup.prNumber !== undefined) {
    return selectSapPrByNumber(state, lookup.prNumber, {
      ...(lookup.environmentId ? { environmentId: lookup.environmentId } : {}),
      ...(lookup.repository ? { repository: lookup.repository } : {}),
      ...(lookup.profileId ? { profileId: lookup.profileId } : {}),
      ...(lookup.workspaceId ? { workspaceId: lookup.workspaceId } : {}),
    });
  }
  return null;
}

export function selectSapPrActiveJob(
  state: SapStoreState,
  lookup: SapPrLookup,
  resolvedPr?: SapPullRequest | null,
): SapBackgroundJob | null {
  const prId = resolvedPr?.id ?? lookup.prId;
  const prNumber = resolvedPr?.number ?? lookup.prNumber;
  if (!prId && prNumber === undefined) return null;
  return selectActiveJobForPr(state, {
    ...(lookup.environmentId ? { environmentId: lookup.environmentId } : {}),
    ...(prId ? { prId } : {}),
    ...(lookup.repository ? { repository: lookup.repository } : {}),
    ...(resolvedPr?.profileId || lookup.profileId
      ? { profileId: resolvedPr?.profileId ?? lookup.profileId }
      : {}),
    ...(resolvedPr?.workspaceId || lookup.workspaceId
      ? { workspaceId: resolvedPr?.workspaceId ?? lookup.workspaceId }
      : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
  });
}

export function selectSapPrJobs(
  state: SapStoreState,
  prId: string | null | undefined,
  environmentId?: string | undefined,
): readonly SapBackgroundJob[] {
  return selectJobsForPr(state, prId, environmentId ? { environmentId } : undefined);
}

export function buildSapPrViewState(
  pr: SapPullRequest,
  activeJob: SapBackgroundJob | null,
  environmentId?: string | undefined,
): SapPrViewState {
  const diffTotals = resolvePrDiffTotals(pr);
  const changedFiles =
    typeof pr.changedFiles === "number"
      ? pr.changedFiles
      : pr.commits.reduce((sum, commit) => sum + (commit.changedFiles ?? 0), 0);
  const comments = pr.comments ?? [];
  const reviewThreads = pr.reviewThreads ?? [];
  const transport = resolvePrTransportCode(pr, activeJob);

  const reconcileReport = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const completedSteps = activeJob?.completedSteps ?? mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? mergeJob?.totalSteps ?? 0;
  const recordedSteps = resolveStepCount(reconcileReport?.recordedSteps) ?? completedSteps;
  const remainingSteps =
    resolveStepCount(reconcileReport?.remainingSteps) ?? Math.max(0, totalSteps - completedSteps);
  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const fatalUnsupported = hasFatalUnsupportedPrError(pr, activeJob);
  const isPausedNeedsAttention = pr.state === "needs_attention";

  const checksSummary = summarizePrChecks(pr.checks);
  const checksJobActive =
    activeJob?.kind === "pr_checks" &&
    (activeJob.state === "queued" || activeJob.state === "running");

  return {
    ...(environmentId ? { environmentId } : {}),
    pr,
    activeJob,
    metadata: {
      id: pr.id,
      number: pr.number,
      ...(pr.repository ? { repository: pr.repository } : {}),
      workspaceId: pr.workspaceId,
      profileId: pr.profileId,
      ...(pr.ownerThreadId ? { ownerThreadId: pr.ownerThreadId } : {}),
      hasOwnerThread: typeof pr.ownerThreadId === "string" && pr.ownerThreadId.trim().length > 0,
      baseEnv: formatSapPrEnv(pr.baseEnv),
      title: pr.title,
      ...(pr.body !== undefined ? { body: pr.body } : {}),
      state: pr.state,
      isDraft: pr.isDraft === true,
      ...(transport ? { transport } : {}),
      ...(pr.author ? { author: pr.author } : {}),
      ...(pr.stack ? { stack: pr.stack } : {}),
      additions: diffTotals.additions,
      deletions: diffTotals.deletions,
      changedFiles,
      commitCount: pr.commits.length,
      commentCount: comments.length,
      threadCount: reviewThreads.length,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      ...(pr.mergedAt ? { mergedAt: pr.mergedAt } : {}),
      ...(pr.closedAt ? { closedAt: pr.closedAt } : {}),
    },
    publishSteps: {
      completedSteps,
      totalSteps,
      recordedSteps,
      remainingSteps,
      pct: activeJob?.pct ?? mergeJob?.pct ?? 0,
      ...(activeJob?.phase || mergeJob?.phase
        ? { phase: activeJob?.phase ?? mergeJob?.phase }
        : {}),
      ...(activeJob?.label || mergeJob?.label
        ? { label: activeJob?.label ?? mergeJob?.label }
        : {}),
      isRunning: pr.state === "merging",
      isReconciling: pr.state === "reconciling",
      isPausedNeedsAttention,
      fatalUnsupported,
      ...(isPausedNeedsAttention
        ? { attentionReason: resolvePrAttentionReason(pr, activeJob) }
        : {}),
    },
    checks: {
      checks: visiblePrChecks(pr.checks),
      total: checksSummary.total,
      completed: checksSummary.completed,
      running: checksSummary.running,
      failed: checksSummary.failed,
      hasActive: checksSummary.hasActive,
      isRunning: checksSummary.hasActive || checksJobActive,
      ...(pr.postAtc ? { postAtc: pr.postAtc } : {}),
      ...(pr.blockedByPostAtc ? { blockedByPostAtc: pr.blockedByPostAtc } : {}),
      postAtcActionableFindings: pr.postAtc ? selectPostAtcActionableFindings(pr.postAtc) : [],
    },
    staleBannerState: recovery.hasSafetyBlock
      ? "none"
      : resolveSapPrStaleBannerState(pr, activeJob),
    commits: pr.commits,
    comments,
    reviewThreads,
  };
}

export function selectSapPrViewState(
  state: SapStoreState,
  lookup: SapPrLookup,
): SapPrViewState | null {
  const pr = selectSapPrRecord(state, lookup);
  if (!pr) return null;
  const activeJob = selectSapPrActiveJob(state, lookup, pr);
  return buildSapPrViewState(pr, activeJob, lookup.environmentId);
}
