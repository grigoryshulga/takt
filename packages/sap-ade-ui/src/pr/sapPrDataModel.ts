import {
  formatAtcTargetLabel,
  isPostAtcRenderable,
  normalizePostAtcSummary,
  postAtcToCheckResult,
  resolvePostAtcTargetLabel,
  selectPostAtcActionableFindings,
  summarizeAtcFindings,
} from "../atc/atcModel";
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
  workspaceId?: string,
  threadId?: string,
): Rpc.SapCallerContext => ({
  surface: "panel",
  contributionId: "sap",
  ...(workspaceId ? { workspaceId } : {}),
  ...(threadId ? { threadId } : {}),
});

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const norm = (v: unknown) =>
  String(v ?? "")
    .trim()
    .toLowerCase();
const firstLine = (t: string) => {
  const l = t.trim().split("\n")[0]?.trim() ?? "";
  return !l || /^at\s+|^(\{.*\}|\[.*\])$/.test(l) ? null : l;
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
  const idx = body.search(/[[{]/);
  if (idx !== -1) {
    try {
      const p = JSON.parse(body.slice(idx)) as Record<string, unknown>;
      if (p && typeof p === "object" && !Array.isArray(p)) {
        for (const k of ["message", "error", "detail"]) {
          const line = typeof p[k] === "string" ? firstLine(p[k]) : null;
          if (line) return line;
        }
      }
      const pfx = body.slice(0, idx).replace(/[:\-\s]+$/, "");
      return (pfx ? firstLine(pfx) : null) ?? SYNC_BASELINE_ERROR_FALLBACK;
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
  if (pr.state === "merged" || pr.state === "closed" || pr.state === "checkpoint_pending")
    return "none";
  if (hasForeignLockInDetails(pr.reasons)) return "foreign-lock";
  const etag = (pr.checks ?? []).find(isPreflightEtagCheck);
  const st = norm(etag?.status);
  if (isPreflightEtagForeignLockFailure(etag)) return "foreign-lock";
  if (pr.reasons?.stale === true) return "sync-conflict";
  if (pr.reasons?.stale === false || st === "success") return "none";
  if (st === "failure" || st === "failed") return "sync-conflict";
  const jobs = [pr.lastMergeJob, pr.mergeJob, activeJob?.kind === "pr_merge" ? activeJob : null];
  const reps = [pr.reconcileReport, pr.lastReconcile];
  if (
    jobs.some((j) => isForeignLockSignal(j?.errorCode) || isForeignLockSignal(j?.errorMessage)) ||
    reps.some((r) => isForeignLockSignal(r?.conflictReason) || hasForeignLockInDetails(r?.details))
  ) {
    return "foreign-lock";
  }
  return jobs.some((j) => j && isStaleSourceError(j.errorCode, j.errorMessage))
    ? "sync-conflict"
    : "none";
}

export const isSapPrStaleSource = (pr: PrStaleInput, activeJob?: ActiveJobInput) =>
  resolveSapPrStaleBannerState(pr, activeJob) !== "none";

function pushLock(
  out: SapPrForeignLockDetail[],
  e: {
    objectName?: string | undefined;
    method?: string | undefined;
    transport?: string | undefined;
  },
) {
  const [objectName, method, transport] = [str(e.objectName), str(e.method), str(e.transport)];
  const label =
    objectName && method ? `${objectName} · ${method}` : method ? `Метод ${method}` : objectName;
  if (!label) return;
  const [uO, uM] = [(objectName ?? "").toUpperCase(), (method ?? "").toUpperCase()];
  const i = out.findIndex((c) => {
    const [cO, cM] = [(c.objectName ?? "").toUpperCase(), (c.method ?? "").toUpperCase()];
    return (cO === uO && cM === uM) || (Boolean(uM) && cM === uM && (!uO || !cO));
  });
  if (i >= 0) {
    const cur = out[i]!;
    const [mO, mM, mT] = [
      cur.objectName ?? objectName,
      method ?? cur.method,
      cur.transport ?? transport,
    ];
    out[i] = {
      ...(mO ? { objectName: mO } : {}),
      ...(mM ? { method: mM } : {}),
      ...(mT ? { transport: mT } : {}),
      label: mO && mM ? `${mO} · ${mM}` : cur.label,
    };
    return;
  }
  out.push({
    ...(objectName ? { objectName } : {}),
    ...(method ? { method } : {}),
    ...(transport ? { transport } : {}),
    label,
  });
}

const pushTexts = (
  out: SapPrForeignLockDetail[],
  texts: readonly (string | undefined)[],
  tr?: string,
  baseObj?: string,
) => {
  for (const t of texts)
    for (const p of extractLimuMethodTargetsFromText(t, baseObj))
      pushLock(out, { ...p, transport: tr });
};

const trOf = (d: Readonly<Record<string, unknown>> | undefined, fb?: string) =>
  d ? (str(d.foreignTransport) ?? str(d.transport) ?? str(d.trkorr) ?? fb) : fb;

function collectLocks(val: unknown, fbTr: string | undefined, out: SapPrForeignLockDetail[]) {
  if (!Array.isArray(val)) return;
  for (const item of val) {
    if (typeof item === "string") {
      pushTexts(out, [item], fbTr);
      continue;
    }
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const r = item as Readonly<Record<string, unknown>>;
    const [base = "", mPart] = (str(r.objectKey) ?? "").split("|", 2);
    const obj =
      str(r.objectName) ?? str(base.includes(":") ? base.slice(base.lastIndexOf(":") + 1) : base);
    const tok = str(r.method) ?? str(mPart) ?? str(r.part);
    const tr = str(r.transport) ?? str(r.trkorr) ?? fbTr;
    if (tok) pushLock(out, { ...normalizeAbapMethodToken(tok, obj), transport: tr });
    else {
      const found = extractLimuMethodTargetsFromText(str(r.message), obj);
      if (found.length) for (const p of found) pushLock(out, { ...p, transport: tr });
      else pushLock(out, { objectName: obj, transport: tr });
    }
  }
}

const collectRec = (
  d: Readonly<Record<string, unknown>> | undefined,
  fb: string | undefined,
  out: SapPrForeignLockDetail[],
) => {
  if (!d) return;
  const tr = trOf(d, fb);
  collectLocks(d.lockConflicts, tr, out);
  if (str(d.method) || str(d.part)) collectLocks([d], tr, out);
};

export function resolveSapPrForeignLockDetails(
  pr: PrStaleInput,
  activeJob?: ActiveJobInput,
): readonly SapPrForeignLockDetail[] {
  if (resolveSapPrStaleBannerState(pr, activeJob) !== "foreign-lock") return [];
  const out: SapPrForeignLockDetail[] = [];
  const fTr = str(pr.reasons?.foreignTransport);
  collectLocks(pr.reasons?.lockConflicts, fTr, out);
  for (const c of pr.checks ?? []) {
    const st = norm(c.status);
    if (st === "success" || st === "skipped" || st === "neutral") continue;
    const failed = st === "failure" || st === "failed" || st === "action-required";
    const hasLock =
      [c.reason, c.summary, c.description].some(isForeignLockSignal) ||
      hasForeignLockInDetails(c.details);
    if (!failed && !hasLock) continue;
    const tr = trOf(c.details, fTr);
    if (hasLock || (failed && isPreflightEtagCheck(c))) collectRec(c.details, tr, out);
    if (hasLock) pushTexts(out, [c.summary, c.description, c.reason], tr);
  }
  if (norm((pr.checks ?? []).find(isPreflightEtagCheck)?.status) !== "success") {
    for (const rep of [pr.reconcileReport, pr.lastReconcile]) {
      if (
        !rep ||
        (!isForeignLockSignal(rep.conflictReason) && !hasForeignLockInDetails(rep.details))
      )
        continue;
      const tr = trOf(rep.details, fTr);
      collectRec(rep.details, tr, out);
      pushTexts(out, [rep.conflictReason, rep.summary], tr);
    }
    for (const j of [
      pr.mergeJob,
      pr.lastMergeJob,
      activeJob?.kind === "pr_merge" ? activeJob : null,
    ]) {
      if (j && (isForeignLockSignal(j.errorCode) || isForeignLockSignal(j.errorMessage)))
        pushTexts(out, [j.errorMessage], fTr);
    }
  }
  return out;
}

export const formatSapPrForeignLockSummary = (
  details: readonly SapPrForeignLockDetail[],
): SapPrForeignLockSummary | null =>
  details.length
    ? {
        heading: details.every((d) => Boolean(d.method))
          ? details.length === 1
            ? "Метод заблокирован другим запросом"
            : "Методы заблокированы другим запросом"
          : "Объект заблокирован другим запросом",
        details,
        hasMethod: details.some((d) => Boolean(d.method)),
      }
    : null;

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

export const selectSapPrRecord = (state: SapStoreState, l: SapPrLookup) =>
  l.prId
    ? selectSapPrById(
        state,
        l.prId,
        l.environmentId ? { environmentId: l.environmentId } : undefined,
      )
    : l.prNumber !== undefined
      ? selectSapPrByNumber(state, l.prNumber, l)
      : null;

export function selectSapPrActiveJob(
  state: SapStoreState,
  l: SapPrLookup,
  pr?: Rpc.SapPullRequest | null,
) {
  const [prId, prNumber] = [pr?.id ?? l.prId, pr?.number ?? l.prNumber];
  if (!prId && prNumber === undefined) return null;
  return selectActiveJobForPr(state, {
    ...l,
    ...(prId ? { prId } : {}),
    ...(pr?.profileId ? { profileId: pr.profileId } : {}),
    ...(pr?.workspaceId ? { workspaceId: pr.workspaceId } : {}),
    ...(prNumber !== undefined ? { prNumber } : {}),
  });
}

export const selectSapPrJobs = (
  state: SapStoreState,
  prId: string | null | undefined,
  envId?: string,
) => selectJobsForPr(state, prId, envId ? { environmentId: envId } : undefined);

export function buildSapPrViewState(
  pr: Rpc.SapPullRequest,
  activeJob: Rpc.SapBackgroundJob | null,
  environmentId?: string,
) {
  const comments: readonly Rpc.SapPrComment[] = pr.comments ?? [];
  const reviewThreads: readonly Rpc.SapPrThread[] = pr.reviewThreads ?? [];
  const [reconcile, mergeJob] = [
    pr.reconcileReport ?? pr.lastReconcile,
    pr.mergeJob ?? pr.lastMergeJob,
  ];
  const [completedSteps, totalSteps] = [
    activeJob?.completedSteps ?? mergeJob?.completedSteps ?? 0,
    activeJob?.totalSteps ?? mergeJob?.totalSteps ?? 0,
  ];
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
      hasOwnerThread: Boolean(pr.ownerThreadId?.trim()),
      baseEnv: formatSapPrEnv(pr.baseEnv),
      title: pr.title,
      body: pr.body,
      state: pr.state,
      isDraft: pr.isDraft === true,
      transport: resolvePrTransportCode(pr, activeJob),
      author: pr.author,
      stack: pr.stack,
      ...resolvePrDiffTotals(pr),
      changedFiles:
        typeof pr.changedFiles === "number"
          ? pr.changedFiles
          : pr.commits.reduce((s, c) => s + (c.changedFiles ?? 0), 0),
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
      ...checksSummary,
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

export interface SapPrAtcSnapshot {
  readonly source: "post-atc" | "manual" | "none";
  readonly status:
    | "idle"
    | "running"
    | "passed"
    | "warning"
    | "action_required"
    | "error"
    | "skipped";
  readonly result: Rpc.SapAtcCheckResult | null;
  readonly findings: readonly Rpc.SapAtcFinding[];
  readonly summary: Rpc.SapAtcSummary;
  readonly violatingSummary?: Rpc.SapAtcSummary | undefined;
  readonly violatingCount: number;
  readonly threshold?: Rpc.SapPostAtcResult["threshold"] | undefined;
  readonly action?: Rpc.SapPostAtcResult["action"] | undefined;
  readonly variant: string;
  readonly targetLabel: string;
  readonly scopeKind: Rpc.SapAtcScopeKind;
  readonly checkedAt?: string | undefined;
  readonly error?: string | undefined;
  readonly errorCode?: string | undefined;
  readonly isBlocked: boolean;
  readonly isAuthoritativePostAtc: boolean;
}

export interface DeriveEffectiveAtcInput {
  readonly pr: Pick<
    Rpc.SapPullRequest,
    "state" | "postAtc" | "blockedByPostAtc" | "resolvedTransport" | "transport"
  > | null;
  readonly manualResult: Rpc.SapAtcCheckResult | null;
  readonly selectedScope?: Rpc.SapAtcScope | undefined;
  readonly activeRun?: boolean | undefined;
  readonly manualError?: string | null | undefined;
}

const EMPTY_ATC_SUMMARY: Rpc.SapAtcSummary = { p1: 0, p2: 0, p3: 0, total: 0 };

function normalizeScopeKind(kind: string | undefined): Rpc.SapAtcScopeKind {
  return kind === "transport" || kind === "package" || kind === "object" ? kind : "object";
}

function snapshotFromPostAtc(
  postAtc: Rpc.SapPostAtcResult,
  pr: NonNullable<DeriveEffectiveAtcInput["pr"]>,
  activeRun: boolean,
): SapPrAtcSnapshot {
  const result = postAtcToCheckResult(postAtc);
  const summary = summarizeAtcFindings(result.findings, result.summary);
  const violatingSummary = postAtc.violatingSummary
    ? normalizePostAtcSummary(postAtc.violatingSummary)
    : undefined;
  const violatingCount =
    typeof postAtc.violatingCount === "number"
      ? Math.max(0, Math.trunc(postAtc.violatingCount))
      : (violatingSummary?.total ?? 0);
  const rawStatus = postAtc.status;
  const status: SapPrAtcSnapshot["status"] =
    activeRun || rawStatus === "running" || rawStatus === "pending"
      ? "running"
      : rawStatus === "action_required"
        ? "action_required"
        : rawStatus === "warning"
          ? "warning"
          : rawStatus === "error"
            ? "error"
            : rawStatus === "skipped"
              ? "skipped"
              : summary.total > 0
                ? "warning"
                : "passed";
  const isBlocked =
    Boolean(pr.blockedByPostAtc) || (rawStatus === "action_required" && postAtc.action === "block");
  const scopeKind: Rpc.SapAtcScopeKind = normalizeScopeKind(postAtc.scope?.kind ?? "transport");
  return {
    source: "post-atc",
    status,
    result,
    findings: result.findings,
    summary: { p1: summary.p1, p2: summary.p2, p3: summary.p3, total: summary.total },
    violatingSummary,
    violatingCount,
    threshold: postAtc.threshold,
    action: postAtc.action,
    variant: postAtc.variant?.trim() || result.variant || "DEFAULT",
    targetLabel: resolvePostAtcTargetLabel(postAtc),
    scopeKind,
    checkedAt: postAtc.checkedAt,
    error: postAtc.error,
    errorCode: postAtc.errorCode,
    isBlocked,
    isAuthoritativePostAtc: true,
  };
}

function snapshotFromManualAtc(
  manual: Rpc.SapAtcCheckResult,
  pr: DeriveEffectiveAtcInput["pr"],
  activeRun: boolean,
  manualError: string | null | undefined,
): SapPrAtcSnapshot {
  const summary = summarizeAtcFindings(manual.findings, manual.summary);
  const status: SapPrAtcSnapshot["status"] = activeRun
    ? "running"
    : manualError
      ? "error"
      : summary.total > 0
        ? "warning"
        : "passed";
  return {
    source: "manual",
    status,
    result: manual,
    findings: manual.findings,
    summary: { p1: summary.p1, p2: summary.p2, p3: summary.p3, total: summary.total },
    violatingCount: summary.p1,
    variant: manual.variant?.trim() || "DEFAULT",
    targetLabel: formatAtcTargetLabel(manual.scope),
    scopeKind: normalizeScopeKind(manual.scope.kind),
    error: manualError ?? undefined,
    isBlocked: Boolean(pr?.blockedByPostAtc),
    isAuthoritativePostAtc: false,
  };
}

export function deriveEffectiveAtcResult({
  pr,
  manualResult,
  selectedScope,
  activeRun = false,
  manualError,
}: DeriveEffectiveAtcInput): SapPrAtcSnapshot {
  const postAtc = pr?.postAtc;
  const hasAuthoritativePostAtc = Boolean(
    pr?.state === "merged" && postAtc && isPostAtcRenderable(postAtc),
  );
  if (hasAuthoritativePostAtc && pr && postAtc) {
    return snapshotFromPostAtc(postAtc, pr, activeRun);
  }
  if (manualResult && pr?.state !== "merged") {
    return snapshotFromManualAtc(manualResult, pr, activeRun, manualError);
  }
  if (pr && postAtc && isPostAtcRenderable(postAtc)) {
    return snapshotFromPostAtc(postAtc, pr, activeRun);
  }
  if (manualResult) {
    return snapshotFromManualAtc(manualResult, pr, activeRun, manualError);
  }
  const fallbackTarget = selectedScope
    ? formatAtcTargetLabel(selectedScope)
    : (pr?.resolvedTransport ?? pr?.transport ?? "SAP");
  return {
    source: "none",
    status: activeRun ? "running" : manualError ? "error" : "idle",
    result: null,
    findings: [],
    summary: EMPTY_ATC_SUMMARY,
    violatingCount: 0,
    variant: "",
    targetLabel: fallbackTarget,
    scopeKind: selectedScope
      ? normalizeScopeKind(selectedScope.kind)
      : pr?.state === "merged"
        ? "transport"
        : "object",
    error: manualError ?? undefined,
    isBlocked: Boolean(pr?.blockedByPostAtc),
    isAuthoritativePostAtc: false,
  };
}

export type SapPrViewState = ReturnType<typeof buildSapPrViewState>;
export type SapPrMetadataState = SapPrViewState["metadata"];
export type SapPrPublishStepsState = SapPrViewState["publishSteps"];
export type SapPrChecksState = SapPrViewState["checks"];
export const selectSapPrViewState = (state: SapStoreState, lookup: SapPrLookup) => {
  const pr = selectSapPrRecord(state, lookup);
  return pr
    ? buildSapPrViewState(pr, selectSapPrActiveJob(state, lookup, pr), lookup.environmentId)
    : null;
};
