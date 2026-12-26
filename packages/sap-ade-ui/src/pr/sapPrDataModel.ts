import { selectPostAtcActionableFindings } from "../atc/atcModel";
import type * as Rpc from "../core/sapRpcTypes";
import {
  selectActiveJobForPr,
  selectJobsForPr,
  selectSapPrById,
  selectSapPrByNumber,
  type SapStoreState,
} from "../core/sapStore";
import { deriveRecoveryPresentation, resolveStepCount } from "./deriveRecoveryPresentation";
import {
  extractLimuMethodTargetsFromText,
  formatSapPrEnv,
  hasFatalUnsupportedPrError,
  hasForeignLockInDetails,
  isForeignLockSignal,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  isStaleSourceError,
  normalizeAbapMethodToken,
  resolvePrAttentionReason,
  resolvePrDiffTotals,
  resolvePrTransportCode,
  summarizePrChecks,
  visiblePrChecks,
} from "./sapPrFormatting";

export type SapPrStaleBannerState = "none" | "foreign-lock" | "sync-conflict";

export interface SapPrForeignLockDetail {
  readonly objectName?: string | undefined;
  readonly method?: string | undefined;
  readonly transport?: string | undefined;
  readonly label: string;
}

export interface SapPrForeignLockSummary {
  readonly heading: string;
  readonly details: readonly SapPrForeignLockDetail[];
  readonly hasMethod: boolean;
}

export interface SapPrLookup {
  readonly environmentId?: string | undefined;
  readonly prId?: string | undefined;
  readonly repository?: string | undefined;
  readonly profileId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly prNumber?: number | undefined;
}

type PrStaleInput = Pick<
  Rpc.SapPullRequest,
  "state" | "checks" | "reasons" | "lastMergeJob" | "mergeJob" | "reconcileReport" | "lastReconcile"
>;
type ActiveJobInput =
  | Pick<Rpc.SapBackgroundJob, "kind" | "state" | "errorCode" | "errorMessage">
  | null
  | undefined;

export const SYNC_BASELINE_ERROR_FALLBACK = "Проверьте подключение к SAP и повторите попытку.";

export const makeHumanSapCaller = (
  workspaceId: string | undefined,
  threadId: string | undefined,
): Rpc.SapCallerContext => ({
  surface: "panel",
  contributionId: "sap",
  ...(workspaceId ? { workspaceId } : {}),
  ...(threadId ? { threadId } : {}),
});

const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim().length > 0 ? v.trim() : undefined;

const firstLine = (text: string): string | null => {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return !line || /^at\s+/.test(line) || /^(\{.*\}|\[.*\])$/.test(line) ? null : line;
};

export function formatReadableSapPrSyncError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const body = raw
    .trim()
    .split("\n")
    .filter((l) => !/^\s*at\s+/.test(l))
    .join("\n")
    .trim();
  if (!body) return SYNC_BASELINE_ERROR_FALLBACK;

  const jsonStart = body.search(/[[{]/);
  if (jsonStart !== -1) {
    try {
      const parsed = JSON.parse(body.slice(jsonStart).trim()) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        for (const k of ["message", "error", "detail"]) {
          const line = typeof rec[k] === "string" ? firstLine(rec[k]) : null;
          if (line) return line;
        }
      }
      const prefix = body
        .slice(0, jsonStart)
        .trim()
        .replace(/[:\-\s]+$/, "");
      return (prefix ? firstLine(prefix) : null) ?? SYNC_BASELINE_ERROR_FALLBACK;
    } catch {
      // Not JSON; fall through.
    }
  }
  return firstLine(body) ?? SYNC_BASELINE_ERROR_FALLBACK;
}

export function resolveSapPrStaleBannerState(
  pr: PrStaleInput,
  activeJob?: ActiveJobInput,
): SapPrStaleBannerState {
  if (pr.state === "merged" || pr.state === "closed" || pr.state === "checkpoint_pending") {
    return "none";
  }
  if (hasForeignLockInDetails(pr.reasons)) return "foreign-lock";
  const etag = (pr.checks ?? []).find(isPreflightEtagCheck);
  const etagStatus = String(etag?.status ?? "")
    .trim()
    .toLowerCase();
  if (isPreflightEtagForeignLockFailure(etag)) return "foreign-lock";
  if (pr.reasons?.stale === true) return "sync-conflict";
  if (pr.reasons?.stale === false || etagStatus === "success") return "none";
  if (etagStatus === "failure" || etagStatus === "failed") return "sync-conflict";

  const jobs = [pr.lastMergeJob, pr.mergeJob, activeJob?.kind === "pr_merge" ? activeJob : null];
  const reports = [pr.reconcileReport, pr.lastReconcile];
  if (
    jobs.some((j) => isForeignLockSignal(j?.errorCode) || isForeignLockSignal(j?.errorMessage)) ||
    reports.some(
      (r) => isForeignLockSignal(r?.conflictReason) || hasForeignLockInDetails(r?.details),
    )
  ) {
    return "foreign-lock";
  }
  return jobs.some((j) => j && isStaleSourceError(j.errorCode, j.errorMessage))
    ? "sync-conflict"
    : "none";
}

export const isSapPrStaleSource = (pr: PrStaleInput, activeJob?: ActiveJobInput): boolean =>
  resolveSapPrStaleBannerState(pr, activeJob) !== "none";

function pushLockDetail(
  target: SapPrForeignLockDetail[],
  entry: {
    objectName?: string | undefined;
    method?: string | undefined;
    transport?: string | undefined;
  },
): void {
  const objectName = str(entry.objectName);
  const method = str(entry.method);
  const transport = str(entry.transport);
  const label =
    objectName && method ? `${objectName} · ${method}` : method ? `Метод ${method}` : objectName;
  if (!label) return;
  const uObj = (objectName ?? "").toUpperCase();
  const uMeth = (method ?? "").toUpperCase();
  for (let i = 0; i < target.length; i += 1) {
    const cur = target[i]!;
    const cObj = (cur.objectName ?? "").toUpperCase();
    const cMeth = (cur.method ?? "").toUpperCase();
    if (cObj === uObj && cMeth === uMeth) {
      if (!cur.transport && transport) target[i] = { ...cur, transport };
      return;
    }
    if (uMeth && cMeth === uMeth) {
      if (!uObj && cObj) {
        if (!cur.transport && transport) target[i] = { ...cur, transport };
        return;
      }
      if (uObj && !cObj) {
        const merged = transport ?? cur.transport;
        target[i] = { objectName, method, ...(merged ? { transport: merged } : {}), label };
        return;
      }
    }
  }
  target.push({
    ...(objectName ? { objectName } : {}),
    ...(method ? { method } : {}),
    ...(transport ? { transport } : {}),
    label,
  });
}

function collectLockConflicts(
  value: unknown,
  fallbackTr: string | undefined,
  target: SapPrForeignLockDetail[],
): void {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    if (typeof item === "string") {
      for (const p of extractLimuMethodTargetsFromText(item))
        pushLockDetail(target, { ...p, transport: fallbackTr });
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Readonly<Record<string, unknown>>;
    const [base = "", methodPart] = (str(rec.objectKey) ?? "").split("|", 2);
    const keyObj = str(base.includes(":") ? base.slice(base.lastIndexOf(":") + 1) : base);
    const baseObj = str(rec.objectName) ?? keyObj;
    const rawToken = str(rec.method) ?? str(methodPart) ?? str(rec.part);
    const transport = str(rec.transport) ?? str(rec.trkorr) ?? fallbackTr;
    if (rawToken) {
      pushLockDetail(target, { ...normalizeAbapMethodToken(rawToken, baseObj), transport });
      continue;
    }
    const textTargets = extractLimuMethodTargetsFromText(str(rec.message), baseObj);
    if (textTargets.length > 0) {
      for (const p of textTargets) pushLockDetail(target, { ...p, transport });
    } else {
      pushLockDetail(target, { objectName: baseObj, transport });
    }
  }
}

const transportFrom = (
  d: Readonly<Record<string, unknown>> | undefined,
  fallback: string | undefined,
) => (d ? (str(d.foreignTransport) ?? str(d.transport) ?? str(d.trkorr) ?? fallback) : fallback);

const collectRecord = (
  d: Readonly<Record<string, unknown>> | undefined,
  fallback: string | undefined,
  target: SapPrForeignLockDetail[],
) => {
  if (!d) return;
  const tr = transportFrom(d, fallback);
  collectLockConflicts(d.lockConflicts, tr, target);
  if (str(d.method) || str(d.part)) collectLockConflicts([d], tr, target);
};

export function resolveSapPrForeignLockDetails(
  pr: PrStaleInput,
  activeJob?: ActiveJobInput,
): readonly SapPrForeignLockDetail[] {
  if (resolveSapPrStaleBannerState(pr, activeJob) !== "foreign-lock") return [];
  const target: SapPrForeignLockDetail[] = [];
  const foreignTr = str(pr.reasons?.foreignTransport);
  collectLockConflicts(pr.reasons?.lockConflicts, foreignTr, target);

  for (const check of pr.checks ?? []) {
    const st = String(check.status ?? "")
      .trim()
      .toLowerCase();
    if (st === "success" || st === "skipped" || st === "neutral") continue;
    const failed = st === "failure" || st === "failed" || st === "action-required";
    const hasLock =
      [check.reason, check.summary, check.description].some(isForeignLockSignal) ||
      hasForeignLockInDetails(check.details);
    if (!failed && !hasLock) continue;
    const tr = transportFrom(check.details, foreignTr);
    if (hasLock || (failed && isPreflightEtagCheck(check)))
      collectRecord(check.details, tr, target);
    if (hasLock) {
      for (const t of [check.summary, check.description, check.reason]) {
        for (const p of extractLimuMethodTargetsFromText(t))
          pushLockDetail(target, { ...p, transport: tr });
      }
    }
  }

  const etag = (pr.checks ?? []).find(isPreflightEtagCheck);
  if (
    String(etag?.status ?? "")
      .trim()
      .toLowerCase() !== "success"
  ) {
    for (const rep of [pr.reconcileReport, pr.lastReconcile]) {
      if (
        !rep ||
        (!isForeignLockSignal(rep.conflictReason) && !hasForeignLockInDetails(rep.details))
      )
        continue;
      const tr = transportFrom(rep.details, foreignTr);
      collectRecord(rep.details, tr, target);
      for (const t of [rep.conflictReason, rep.summary]) {
        for (const p of extractLimuMethodTargetsFromText(t))
          pushLockDetail(target, { ...p, transport: tr });
      }
    }
    for (const job of [
      pr.mergeJob,
      pr.lastMergeJob,
      activeJob?.kind === "pr_merge" ? activeJob : null,
    ]) {
      if (!job || (!isForeignLockSignal(job.errorCode) && !isForeignLockSignal(job.errorMessage)))
        continue;
      for (const p of extractLimuMethodTargetsFromText(job.errorMessage)) {
        pushLockDetail(target, { ...p, transport: foreignTr });
      }
    }
  }
  return target;
}

export function formatSapPrForeignLockSummary(
  details: readonly SapPrForeignLockDetail[],
): SapPrForeignLockSummary | null {
  if (details.length === 0) return null;
  const heading = details.every((d) => Boolean(d.method))
    ? details.length === 1
      ? "Метод заблокирован другим запросом"
      : "Методы заблокированы другим запросом"
    : "Объект заблокирован другим запросом";
  return { heading, details, hasMethod: details.some((d) => Boolean(d.method)) };
}

export function selectRebindAncestorCandidate(
  pr: Rpc.SapPullRequest | null,
  currentPrNumber: number,
): number | null {
  if (!pr) return null;
  const depth = pr.stack?.membership?.depth ?? Number.POSITIVE_INFINITY;
  const childIds = new Set(pr.stack?.membership?.childPrIds ?? []);
  const closedParent = pr.stack?.membership?.parentPrNumber ?? pr.dependsOnNumber;
  return (
    (pr.stack?.layers ?? [])
      .filter(
        (l) =>
          l.prNumber !== currentPrNumber &&
          l.prNumber !== closedParent &&
          l.depth < depth &&
          !childIds.has(l.prId) &&
          l.state === "open",
      )
      .sort((a, b) => b.depth - a.depth)[0]?.prNumber ?? null
  );
}

export function selectSapPrRecord(
  state: SapStoreState,
  lookup: SapPrLookup,
): Rpc.SapPullRequest | null {
  if (lookup.prId) {
    return selectSapPrById(
      state,
      lookup.prId,
      lookup.environmentId ? { environmentId: lookup.environmentId } : undefined,
    );
  }
  return lookup.prNumber !== undefined ? selectSapPrByNumber(state, lookup.prNumber, lookup) : null;
}

export function selectSapPrActiveJob(
  state: SapStoreState,
  lookup: SapPrLookup,
  resolvedPr?: Rpc.SapPullRequest | null,
): Rpc.SapBackgroundJob | null {
  const prId = resolvedPr?.id ?? lookup.prId;
  const prNumber = resolvedPr?.number ?? lookup.prNumber;
  if (!prId && prNumber === undefined) return null;
  return selectActiveJobForPr(state, {
    ...lookup,
    ...(prId ? { prId } : {}),
    ...(resolvedPr?.profileId ? { profileId: resolvedPr.profileId } : {}),
    ...(resolvedPr?.workspaceId ? { workspaceId: resolvedPr.workspaceId } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
  });
}

export const selectSapPrJobs = (
  state: SapStoreState,
  prId: string | null | undefined,
  environmentId?: string | undefined,
): readonly Rpc.SapBackgroundJob[] =>
  selectJobsForPr(state, prId, environmentId ? { environmentId } : undefined);

export function buildSapPrViewState(
  pr: Rpc.SapPullRequest,
  activeJob: Rpc.SapBackgroundJob | null,
  environmentId?: string | undefined,
) {
  const diffTotals = resolvePrDiffTotals(pr);
  const changedFiles =
    typeof pr.changedFiles === "number"
      ? pr.changedFiles
      : pr.commits.reduce((sum, c) => sum + (c.changedFiles ?? 0), 0);
  const comments: readonly Rpc.SapPrComment[] = pr.comments ?? [];
  const reviewThreads: readonly Rpc.SapPrThread[] = pr.reviewThreads ?? [];
  const transport = resolvePrTransportCode(pr, activeJob);
  const reconcile = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const completedSteps = activeJob?.completedSteps ?? mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? mergeJob?.totalSteps ?? 0;
  const checksSummary = summarizePrChecks(pr.checks);
  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const isPausedNeedsAttention = pr.state === "needs_attention";

  return {
    environmentId,
    pr,
    activeJob,
    metadata: {
      id: pr.id,
      number: pr.number,
      repository: pr.repository,
      workspaceId: pr.workspaceId,
      profileId: pr.profileId,
      ownerThreadId: pr.ownerThreadId,
      hasOwnerThread: typeof pr.ownerThreadId === "string" && pr.ownerThreadId.trim().length > 0,
      baseEnv: formatSapPrEnv(pr.baseEnv),
      title: pr.title,
      body: pr.body,
      state: pr.state,
      isDraft: pr.isDraft === true,
      transport,
      author: pr.author,
      stack: pr.stack,
      additions: diffTotals.additions,
      deletions: diffTotals.deletions,
      changedFiles,
      commitCount: pr.commits.length,
      commentCount: comments.length,
      threadCount: reviewThreads.length,
      createdAt: pr.createdAt,
      updatedAt: pr.updatedAt,
      mergedAt: pr.mergedAt,
      closedAt: pr.closedAt,
    },
    publishSteps: {
      completedSteps,
      totalSteps,
      recordedSteps: resolveStepCount(reconcile?.recordedSteps) ?? completedSteps,
      remainingSteps:
        resolveStepCount(reconcile?.remainingSteps) ?? Math.max(0, totalSteps - completedSteps),
      pct: activeJob?.pct ?? mergeJob?.pct ?? 0,
      phase: activeJob?.phase ?? mergeJob?.phase,
      label: activeJob?.label ?? mergeJob?.label,
      isRunning: pr.state === "merging",
      isReconciling: pr.state === "reconciling",
      isPausedNeedsAttention,
      fatalUnsupported: hasFatalUnsupportedPrError(pr, activeJob),
      attentionReason: isPausedNeedsAttention ? resolvePrAttentionReason(pr, activeJob) : undefined,
    },
    checks: {
      checks: visiblePrChecks(pr.checks),
      total: checksSummary.total,
      completed: checksSummary.completed,
      running: checksSummary.running,
      failed: checksSummary.failed,
      hasActive: checksSummary.hasActive,
      isRunning:
        checksSummary.hasActive ||
        (activeJob?.kind === "pr_checks" &&
          (activeJob.state === "queued" || activeJob.state === "running")),
      postAtc: pr.postAtc,
      blockedByPostAtc: pr.blockedByPostAtc,
      postAtcActionableFindings: pr.postAtc
        ? selectPostAtcActionableFindings(pr.postAtc)
        : ([] as readonly Rpc.SapAtcFinding[]),
    },
    staleBannerState: recovery.hasSafetyBlock
      ? ("none" as const)
      : resolveSapPrStaleBannerState(pr, activeJob),
    commits: pr.commits,
    comments,
    reviewThreads,
  };
}

export type SapPrViewState = ReturnType<typeof buildSapPrViewState>;
export type SapPrMetadataState = SapPrViewState["metadata"];
export type SapPrPublishStepsState = SapPrViewState["publishSteps"];
export type SapPrChecksState = SapPrViewState["checks"];

export function selectSapPrViewState(
  state: SapStoreState,
  lookup: SapPrLookup,
): SapPrViewState | null {
  const pr = selectSapPrRecord(state, lookup);
  return pr
    ? buildSapPrViewState(pr, selectSapPrActiveJob(state, lookup, pr), lookup.environmentId)
    : null;
}
