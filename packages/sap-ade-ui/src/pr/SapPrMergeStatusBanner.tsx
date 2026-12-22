import {
  AlertTriangleIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleIcon,
  LayersIcon,
  LoaderCircleIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";
import {
  formatBlockedByPostAtcMessage,
  isPostAtcRenderable,
  PostAtcSummaryCard,
} from "../atc/index";
import type {
  SapAtcFinding,
  SapBackgroundJob,
  SapPostAtcResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  formatCheckDisplayName,
  formatSapPrEnv,
  hasFatalUnsupportedPrError,
  hasForeignLockInDetails,
  isForeignLockSignal,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  isStaleSourceError,
  resolvePrAttentionReason,
  resolvePrTransportCode,
  summarizePrChecks,
  visiblePrChecks,
} from "./sapPrFormatting";
import { EMPTY_DRAFT_TRANSPORT_HINT, shouldShowPendingTransportHint } from "./sapPrListFilterModel";

export interface SapPrMergeStatusBannerProps {
  readonly pr: SapPullRequest;
  readonly activeJob?: SapBackgroundJob | null | undefined;
  readonly childPrNumbers?: readonly number[] | undefined;
  readonly onResumeMerge?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onAcceptSapState?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onReconcile?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onFixWithAgent?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onRecheck?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onOpenTransport?: ((trkorr: string) => void) | undefined;
  readonly onOpenParentPr?: ((parentPrNumber: number) => void) | undefined;
  readonly onDetachDependency?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onRebindDependency?: ((pr: SapPullRequest) => Promise<void> | void) | undefined;
  readonly onPostAtcRerun?:
    | ((
        pr: SapPullRequest,
        variant?: string,
      ) =>
        | Promise<{ readonly pr?: SapPullRequest; readonly postAtc?: SapPostAtcResult } | void>
        | { readonly pr?: SapPullRequest; readonly postAtc?: SapPostAtcResult }
        | void)
    | undefined;
  readonly onFixPostAtcWithAgent?:
    | ((
        pr: SapPullRequest,
        findings: readonly SapAtcFinding[],
        postAtc: SapPostAtcResult,
      ) => Promise<void> | void)
    | undefined;
  readonly onOpenAtcFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly className?: string | undefined;
}

const SAP_UNAVAILABLE_PATTERN =
  /\b(timeout|timed out|connection refused|econnrefused|etimedout|enotfound|econnreset|http\s*50[234]|unavailable|sap_unavailable|bridge_unavailable|network_error|offline|failed to fetch)\b|обрыв связи/i;

const DOMAIN_NON_NETWORK_ERROR_CODE =
  /\b(THREAD_REQUIRED|PROFILE_NOT_FOUND|PREFLIGHT_FAILED|SYNTAX_CHECK_FAILED|VALIDATION_FAILED|ACTIVATION_FAILED|OPERATION_UNSUPPORTED|LANDSCAPE_WRITE_FORBIDDEN|FORBIDDEN|UNAUTHORIZED)\b/i;

function isOpenRetrySuppressedFailure(
  errorCode: string | undefined,
  errorMessage: string | undefined,
): boolean {
  return (
    isStaleSourceError(errorCode, errorMessage) ||
    isForeignLockSignal(errorCode) ||
    isForeignLockSignal(errorMessage)
  );
}

function selectLatestCommit(
  commits: SapPullRequest["commits"],
): SapPullRequest["commits"][number] | undefined {
  if (commits.length === 0) return undefined;
  let latest = commits[0]!;
  for (let i = 1; i < commits.length; i += 1) {
    const candidate = commits[i]!;
    const latestSeq = typeof latest.seq === "number" ? latest.seq : undefined;
    const candidateSeq = typeof candidate.seq === "number" ? candidate.seq : undefined;
    if (latestSeq !== undefined && candidateSeq !== undefined) {
      if (candidateSeq >= latestSeq) latest = candidate;
      continue;
    }
    const latestMs = Date.parse(latest.createdAt ?? latest.timestamp ?? "");
    const candidateMs = Date.parse(candidate.createdAt ?? candidate.timestamp ?? "");
    if (Number.isFinite(latestMs) && Number.isFinite(candidateMs)) {
      if (candidateMs >= latestMs) latest = candidate;
      continue;
    }
    latest = candidate;
  }
  return latest;
}

function isAttemptOutdatedForHead(
  attemptCommitOid: string | undefined,
  attemptTimestamp: string | undefined,
  currentHeadOid: string | undefined,
  latestCommitTimestamp: string | undefined,
): boolean {
  const trimmedAttemptOid = attemptCommitOid?.trim();
  if (trimmedAttemptOid && currentHeadOid) {
    return trimmedAttemptOid !== currentHeadOid;
  }
  if (!trimmedAttemptOid && attemptTimestamp && latestCommitTimestamp) {
    const attemptMs = Date.parse(attemptTimestamp);
    const commitMs = Date.parse(latestCommitTimestamp);
    if (Number.isFinite(attemptMs) && Number.isFinite(commitMs)) {
      return commitMs > attemptMs;
    }
  }
  return false;
}

function isActivationOrCompileError(
  reason: string | undefined,
  errorCode: string | undefined,
): boolean {
  const combined = `${errorCode ?? ""} ${reason ?? ""}`.toLowerCase();
  return /активац|компиляц|синтакс|syntax|activat|compil/.test(combined);
}

function stepDisplayLabel(step: Readonly<Record<string, unknown>>, index: number): string {
  const label =
    (typeof step.label === "string" && step.label.trim()) ||
    (typeof step.title === "string" && step.title.trim()) ||
    (typeof step.summary === "string" && step.summary.trim()) ||
    (typeof step.operation === "string" && step.operation.trim());
  if (label) return label;
  const kind = typeof step.kind === "string" ? step.kind.trim() : "";
  const target =
    (typeof step.target === "string" && step.target.trim()) ||
    (typeof step.objectName === "string" && step.objectName.trim()) ||
    "";
  return [kind, target].filter(Boolean).join(" ") || `Шаг ${index + 1}`;
}

/**
 * Full-width flat status strip for the SAP PR detail panel (`PullRequestDetailPanel`).
 * Covers live merge, auto-reconcile, auto-resume, zero-mutation transient failure,
 * needs_attention recovery, merged transport link, stack dependency banners, and pr_checks.
 */
export function SapPrMergeStatusBanner({
  pr,
  activeJob,
  childPrNumbers,
  onResumeMerge,
  onAcceptSapState,
  onReconcile,
  onFixWithAgent,
  onRecheck,
  onOpenTransport,
  onOpenParentPr,
  onDetachDependency,
  onRebindDependency,
  onPostAtcRerun,
  onFixPostAtcWithAgent,
  onOpenAtcFinding,
  className,
}: SapPrMergeStatusBannerProps) {
  const [stepsExpanded, setStepsExpanded] = useState(false);

  const resumeAction = useAsyncAction(async () => {
    await onResumeMerge?.(pr);
  });
  const acceptAction = useAsyncAction(async () => {
    await onAcceptSapState?.(pr);
  });
  const reconcileAction = useAsyncAction(async () => {
    await onReconcile?.(pr);
  });
  const fixAction = useAsyncAction(async () => {
    await onFixWithAgent?.(pr);
  });
  const recheckAction = useAsyncAction(async () => {
    await onRecheck?.(pr);
  });
  const detachAction = useAsyncAction(async () => {
    await onDetachDependency?.(pr);
  });
  const rebindAction = useAsyncAction(async () => {
    await onRebindDependency?.(pr);
  });

  const env = formatSapPrEnv(pr.baseEnv);
  const transport = resolvePrTransportCode(pr, activeJob);
  const reconcileReport = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const completedSteps = activeJob?.completedSteps ?? mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? mergeJob?.totalSteps ?? 0;
  const resumeAttempt = activeJob?.resumeAttempt ?? mergeJob?.resumeAttempt;
  const maxResumeAttempts = activeJob?.maxResumeAttempts ?? mergeJob?.maxResumeAttempts;
  const isResuming =
    pr.state === "merging" &&
    (activeJob?.phase === "resuming" || mergeJob?.phase === "resuming" || (resumeAttempt ?? 0) > 0);

  const recordedSteps = reconcileReport?.recordedSteps ?? [];
  const remainingSteps = reconcileReport?.remainingSteps ?? [];
  const recordedCount = recordedSteps.length > 0 ? recordedSteps.length : completedSteps;
  const remainingCount =
    remainingSteps.length > 0 ? remainingSteps.length : Math.max(0, totalSteps - recordedCount);

  const latestCommit = selectLatestCommit(pr.commits);
  const currentHeadOid = (pr.headCommitOid ?? latestCommit?.oid)?.trim() || undefined;
  const latestCommitTimestamp = latestCommit?.createdAt ?? latestCommit?.timestamp;
  const effectiveReconcileReport =
    reconcileReport &&
    !isAttemptOutdatedForHead(
      reconcileReport.commitOid,
      reconcileReport.checkedAt,
      currentHeadOid,
      latestCommitTimestamp,
    )
      ? reconcileReport
      : undefined;
  const effectiveMergeJob =
    mergeJob &&
    !isAttemptOutdatedForHead(
      mergeJob.commitOid,
      mergeJob.finishedAt ?? mergeJob.startedAt,
      currentHeadOid,
      latestCommitTimestamp,
    )
      ? mergeJob
      : undefined;
  const effectiveRecordedSteps = effectiveReconcileReport?.recordedSteps ?? [];

  const preflightEtagCheck = (pr.checks ?? []).find(isPreflightEtagCheck);
  const isPreflightEtagForeignLock = isPreflightEtagForeignLockFailure(preflightEtagCheck);

  const isForeignLockOpenRetry =
    pr.reasons?.foreignLock === true ||
    pr.reasons?.lockedByOtherTransport === true ||
    isForeignLockSignal(pr.reasons?.blockedReason) ||
    isPreflightEtagForeignLock ||
    hasForeignLockInDetails(effectiveReconcileReport?.details) ||
    (activeJob?.kind === "pr_merge" &&
      (isForeignLockSignal(activeJob.errorCode) || isForeignLockSignal(activeJob.errorMessage)));

  const effectiveFailedActiveJob =
    activeJob?.kind === "pr_merge" &&
    activeJob.state === "failed" &&
    !isAttemptOutdatedForHead(
      activeJob.commitOid,
      activeJob.finishedAt ?? activeJob.updatedAt ?? activeJob.startedAt,
      currentHeadOid,
      latestCommitTimestamp,
    )
      ? activeJob
      : undefined;

  const isSuppressedOpenRetry =
    isForeignLockOpenRetry ||
    isOpenRetrySuppressedFailure(effectiveMergeJob?.errorCode, effectiveMergeJob?.errorMessage) ||
    isOpenRetrySuppressedFailure(
      effectiveFailedActiveJob?.errorCode,
      effectiveFailedActiveJob?.errorMessage,
    ) ||
    isOpenRetrySuppressedFailure(
      effectiveReconcileReport?.conflictReason,
      effectiveReconcileReport?.summary,
    );

  const hasZeroMutationOpenRetry =
    pr.state === "open" &&
    !isSuppressedOpenRetry &&
    ((effectiveReconcileReport &&
      effectiveRecordedSteps.length === 0 &&
      Boolean(
        effectiveReconcileReport.conflictReason ||
        effectiveReconcileReport.summary ||
        effectiveReconcileReport.outcome === "zero_mutations",
      )) ||
      (effectiveMergeJob?.state === "failed" && (effectiveMergeJob.completedSteps ?? 0) === 0) ||
      (effectiveFailedActiveJob !== undefined && effectiveFailedActiveJob.completedSteps === 0));

  const combinedRetryErrorText = [
    effectiveMergeJob?.errorCode,
    effectiveMergeJob?.errorMessage,
    effectiveFailedActiveJob?.errorCode,
    effectiveFailedActiveJob?.errorMessage,
    effectiveReconcileReport?.conflictReason,
    effectiveReconcileReport?.summary,
  ]
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .join(" ");
  const hasDomainNonNetworkError = DOMAIN_NON_NETWORK_ERROR_CODE.test(combinedRetryErrorText);
  const hasExplicitNonNetworkError =
    combinedRetryErrorText.length > 0 && !SAP_UNAVAILABLE_PATTERN.test(combinedRetryErrorText);
  const isSapUnavailableOpenRetry =
    !hasDomainNonNetworkError &&
    (SAP_UNAVAILABLE_PATTERN.test(combinedRetryErrorText) ||
      (effectiveReconcileReport?.outcome === "zero_mutations" && !hasExplicitNonNetworkError));
  const openRetryFailureDetail =
    effectiveMergeJob?.errorMessage ||
    effectiveFailedActiveJob?.errorMessage ||
    effectiveReconcileReport?.conflictReason ||
    effectiveMergeJob?.errorCode ||
    effectiveFailedActiveJob?.errorCode ||
    effectiveReconcileReport?.summary ||
    "обнаружено расхождение при публикации";

  const stackMembership = pr.stack?.membership;
  const postAtcBlocker = pr.blockedByPostAtc;
  const blockedReasonId = postAtcBlocker ? `sap-post-atc-blocked-pr-${pr.number}` : undefined;
  const stackCheck = pr.checks?.find((check) => (check.kind ?? check.name) === "stack_dependency");
  const parentPrNumber = stackMembership?.parentPrNumber ?? pr.dependsOnNumber;
  const isParentClosed =
    pr.state === "open" &&
    parentPrNumber !== undefined &&
    (stackMembership?.parentState === "closed" || stackCheck?.reason === "parent_closed");
  const isBlockedByParent =
    pr.state === "open" &&
    parentPrNumber !== undefined &&
    !isParentClosed &&
    Boolean(stackMembership?.blockedByParent);

  const resolvedChildNumbers = (() => {
    if (childPrNumbers && childPrNumbers.length > 0) return childPrNumbers;
    if (!pr.stack?.layers || !stackMembership?.childPrIds?.length) return [];
    const childIdSet = new Set(stackMembership.childPrIds);
    return pr.stack.layers
      .filter((layer) => childIdSet.has(layer.prId))
      .map((layer) => layer.prNumber);
  })();

  const checkSummary = summarizePrChecks(pr.checks);
  const checksJobActive =
    activeJob?.kind === "pr_checks" &&
    (activeJob.state === "queued" || activeJob.state === "running");

  const blocks: React.ReactNode[] = [];

  if (shouldShowPendingTransportHint(pr)) {
    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
        data-banner-kind="empty-draft"
        key="empty-draft"
      >
        <span data-slot="sap-pr-empty-draft-hint">{EMPTY_DRAFT_TRANSPORT_HINT}</span>
      </div>,
    );
  }

  // 1. Primary lifecycle strip
  if (pr.state === "merging") {
    if (isResuming) {
      const attemptText =
        resumeAttempt && maxResumeAttempts ? `попытка ${resumeAttempt}/${maxResumeAttempts}` : "";
      const resumeParts = [
        totalSteps > 0 ? `${completedSteps}/${totalSteps}` : "",
        attemptText,
      ].filter(Boolean);
      const resumeHeading =
        resumeParts.length > 0
          ? `Продолжаем публикацию (${resumeParts.join(" · ")})`
          : "Продолжаем публикацию…";
      const resumePct = Math.min(
        100,
        Math.max(
          6,
          typeof (activeJob?.pct ?? mergeJob?.pct) === "number"
            ? Math.round((activeJob?.pct ?? mergeJob?.pct)!)
            : totalSteps > 0
              ? Math.round((completedSteps / totalSteps) * 100)
              : 10,
        ),
      );
      blocks.push(
        <div
          className="flex flex-col gap-2 border-b border-border/60 bg-info/8 px-3 py-2.5 dark:bg-info/16"
          data-banner-kind="resuming"
          key="resuming"
        >
          <div className="flex items-center justify-between gap-2 text-xs">
            <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
              <LoaderCircleIcon
                aria-hidden
                className="size-4 shrink-0 sap-spinner text-info-foreground"
              />
              <span className="truncate">{resumeHeading}</span>
            </div>
            {transport ? (
              <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                {transport}
              </span>
            ) : null}
          </div>
          <div
            aria-label={resumeHeading}
            aria-valuemax={100}
            aria-valuemin={0}
            aria-valuenow={resumePct}
            className="h-1 w-full overflow-hidden rounded-full bg-border/60"
            role="progressbar"
          >
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
              style={{ width: `${resumePct}%` }}
            />
          </div>
        </div>,
      );
    } else {
      blocks.push(
        <div
          className="border-b border-border/60 bg-info/8 px-3 py-2.5 dark:bg-info/16"
          data-banner-kind="merging"
          key="merging"
        >
          <SapPhasedProgressBar
            completedSteps={completedSteps}
            job={activeJob}
            label={
              activeJob?.label ||
              mergeJob?.label ||
              (totalSteps > 0
                ? `Публикация в SAP (${completedSteps} из ${totalSteps})`
                : "Публикация в SAP…")
            }
            pct={activeJob?.pct ?? mergeJob?.pct}
            phase={activeJob?.phase ?? mergeJob?.phase ?? "executing"}
            rightLabel="Можно безопасно переключать треды и закрывать вкладку"
            state="running"
            totalSteps={totalSteps}
            variant="detail"
          />
        </div>,
      );
    }
  } else if (pr.state === "reconciling") {
    blocks.push(
      <div
        className="flex flex-col gap-1 border-b border-border/60 bg-info/8 px-3 py-2.5 dark:bg-info/16"
        data-banner-kind="reconciling"
        key="reconciling"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-info-foreground">
            <LoaderCircleIcon aria-hidden className="size-4 shrink-0 sap-spinner" />
            <span>Сверка с SAP и CTS…</span>
          </div>
          <span className="shrink-0 text-2xs text-muted-foreground">после обрыва связи</span>
        </div>
        <div className="text-xs text-muted-foreground">
          Проверяем фактическое состояние объектов в системе
        </div>
      </div>,
    );
  } else if (hasZeroMutationOpenRetry) {
    const retryAttempt = activeJob?.resumeAttempt ?? effectiveMergeJob?.resumeAttempt;
    const retryMaxAttempts = activeJob?.maxResumeAttempts ?? effectiveMergeJob?.maxResumeAttempts;
    const attemptSuffix =
      retryAttempt && retryMaxAttempts ? ` (попытки ${retryAttempt}/${retryMaxAttempts})` : "";

    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-muted/40 px-3 py-2.5"
        data-banner-kind="open-retry"
        key="open-retry"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="font-medium text-foreground text-xs">
            {postAtcBlocker
              ? `Публикация заблокирована ATC${attemptSuffix}`
              : isSapUnavailableOpenRetry
                ? `SAP недоступен${attemptSuffix}`
                : `Публикация не выполнена${attemptSuffix}`}
          </div>
          {!postAtcBlocker ? (
            <div className="text-xs text-muted-foreground">
              {isSapUnavailableOpenRetry
                ? "В SAP ничего не записано. Можно безопасно повторить публикацию."
                : openRetryFailureDetail}
            </div>
          ) : null}
        </div>
      </div>,
    );
  } else if (pr.state === "needs_attention") {
    const fatalUnsupported = hasFatalUnsupportedPrError(pr, activeJob);
    const reason = resolvePrAttentionReason(pr, activeJob);
    const preferAgentFix = isActivationOrCompileError(
      reason,
      mergeJob?.errorCode ?? activeJob?.errorCode,
    );

    blocks.push(
      <div
        className="flex flex-col gap-2 border-b border-border/60 bg-warning/8 px-3 py-2.5 dark:bg-warning/16"
        data-banner-kind="needs-attention"
        key="needs-attention"
      >
        <div className="flex items-start justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-warning-foreground">
            <AlertTriangleIcon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{`Требует внимания: ${reason}`}</span>
          </div>
          {transport ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
          <span>{`Записано: ${recordedCount} · Осталось: ${remainingCount}`}</span>
          {recordedSteps.length > 0 || remainingSteps.length > 0 ? (
            <button
              aria-expanded={stepsExpanded}
              className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-foreground text-xs hover:underline"
              data-slot="sap-pr-toggle-steps"
              onClick={() => setStepsExpanded((prev) => !prev)}
              type="button"
            >
              <span>Показать шаги</span>
              {stepsExpanded ? (
                <ChevronUpIcon aria-hidden className="size-3.5" />
              ) : (
                <ChevronDownIcon aria-hidden className="size-3.5" />
              )}
            </button>
          ) : null}
        </div>

        {stepsExpanded ? (
          <div
            className="divide-y divide-border/50 rounded-md border border-border/60 bg-background/70 text-xs"
            data-slot="sap-pr-steps-list"
          >
            {recordedSteps.map((step, index) => (
              <div
                className="flex items-center gap-2 px-2.5 py-1.5 text-success-foreground"
                key={`rec:${typeof step.id === "string" ? step.id : stepDisplayLabel(step, index)}`}
              >
                <CheckIcon aria-hidden className="size-3.5 shrink-0" />
                <span className="truncate">{stepDisplayLabel(step, index)}</span>
              </div>
            ))}
            {remainingSteps.map((step, index) => (
              <div
                className="flex items-center gap-2 px-2.5 py-1.5 text-muted-foreground"
                key={`rem:${typeof step.id === "string" ? step.id : stepDisplayLabel(step, recordedSteps.length + index)}`}
              >
                <CircleIcon aria-hidden className="size-3 shrink-0" />
                <span className="truncate">
                  {stepDisplayLabel(step, recordedSteps.length + index)}
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2">
          {preferAgentFix && onFixWithAgent ? (
            <SapButton
              actionStatus={fixAction.status}
              onClick={() => void fixAction.run()}
              pending={fixAction.pending}
              pendingLabel="Передаём агенту…"
              size="compact"
              variant="default"
            >
              Исправить с агентом
            </SapButton>
          ) : null}

          {!fatalUnsupported && onResumeMerge && remainingCount > 0 ? (
            <SapButton
              actionStatus={resumeAction.status}
              onClick={() => void resumeAction.run()}
              pending={resumeAction.pending}
              pendingLabel="Доливаем…"
              size="compact"
              variant={preferAgentFix && onFixWithAgent ? "outline" : "default"}
            >
              {`Долить оставшиеся (${remainingCount})`}
            </SapButton>
          ) : null}

          {!preferAgentFix && onFixWithAgent ? (
            <SapButton
              actionStatus={fixAction.status}
              onClick={() => void fixAction.run()}
              pending={fixAction.pending}
              pendingLabel="Передаём агенту…"
              size="compact"
              variant="outline"
            >
              Исправить с агентом
            </SapButton>
          ) : null}

          {onAcceptSapState ? (
            <SapButton
              actionStatus={acceptAction.status}
              onClick={() => void acceptAction.run()}
              pending={acceptAction.pending}
              pendingLabel="Принимаем…"
              size="compact"
              variant="outline"
            >
              Принять состояние SAP
            </SapButton>
          ) : null}

          {onReconcile ? (
            <SapButton
              actionStatus={reconcileAction.status}
              onClick={() => void reconcileAction.run()}
              pending={reconcileAction.pending}
              pendingLabel="Сверяем…"
              size="compact"
              variant="ghost"
            >
              Перепроверить SAP
            </SapButton>
          ) : null}
        </div>
      </div>,
    );
  } else if (pr.state === "merged") {
    blocks.push(
      <div
        className="flex flex-col gap-1 border-b border-border/60 bg-success/8 px-3 py-2.5 dark:bg-success/16"
        data-banner-kind="merged"
        key="merged"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-success-foreground">
            <CheckIcon aria-hidden className="size-4 shrink-0" />
            <span>{`Опубликовано в ${env}`}</span>
          </div>
          {transport ? (
            onOpenTransport ? (
              <button
                className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-mono text-xs text-success-foreground tabular-nums hover:underline"
                data-slot="sap-pr-transport-link"
                onClick={() => onOpenTransport(transport)}
                type="button"
              >
                <span>{transport}</span>
                <ArrowUpRightIcon aria-hidden className="size-3.5" />
              </button>
            ) : (
              <span className="shrink-0 font-mono text-xs text-success-foreground tabular-nums">
                {transport}
              </span>
            )
          ) : null}
        </div>
        {resolvedChildNumbers.length > 0 ? (
          <div className="text-xs text-muted-foreground">
            {`Разблокирован дочерний ${resolvedChildNumbers.map((num) => `PR #${num}`).join(", ")}`}
          </div>
        ) : null}
      </div>,
    );
  }

  const postAtc = pr.postAtc;
  const showPostAtcStrip =
    env === "DEV" &&
    (pr.state === "merged"
      ? postAtc
        ? isPostAtcRenderable(postAtc)
        : true
      : (pr.state === "open" || pr.state === "merging") &&
        Boolean(postAtc) &&
        isPostAtcRenderable(postAtc));
  if (showPostAtcStrip) {
    const postAtcStatus = postAtc?.status ?? "skipped";
    const toneClass =
      postAtcStatus === "warning" || postAtcStatus === "error"
        ? "bg-warning/8 dark:bg-warning/16"
        : postAtcStatus === "action_required"
          ? "bg-error/8 dark:bg-error/16"
          : postAtcStatus === "pending" || postAtcStatus === "running"
            ? "bg-muted/25"
            : "bg-muted/20";
    blocks.push(
      <div
        className={cn("border-border/60 border-b px-3 py-2.5", toneClass)}
        data-banner-kind="post-atc"
        key="post-atc"
      >
        <PostAtcSummaryCard
          onFixWithAgent={
            onFixPostAtcWithAgent
              ? async (findings, current) => {
                  await onFixPostAtcWithAgent(pr, findings, current);
                }
              : undefined
          }
          onOpenFinding={onOpenAtcFinding}
          onRetryExternal={onPostAtcRerun ? (variant) => onPostAtcRerun(pr, variant) : undefined}
          postAtc={postAtc}
          pr={pr}
          profile={{ system: env, client: "" }}
          showEmptyRow
          source="pr"
          workspaceId={pr.workspaceId}
        />
      </div>,
    );
  }

  // 2. Stack dependency banners
  if (postAtcBlocker) {
    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-error/8 px-3 py-2 text-xs dark:bg-error/16"
        data-banner-kind="stack-blocked"
        key="stack-blocked"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-error-foreground">
          <LayersIcon aria-hidden className="size-3.5 shrink-0" />
          <span id={blockedReasonId} className="min-w-0 break-words">
            {formatBlockedByPostAtcMessage(postAtcBlocker, "child")}
          </span>
        </div>
        {onOpenParentPr ? (
          <SapButton
            onClick={() => onOpenParentPr(postAtcBlocker.prNumber)}
            size="xs"
            variant="outline"
          >
            {`Открыть PR #${postAtcBlocker.prNumber}`}
          </SapButton>
        ) : null}
      </div>,
    );
  } else if (isParentClosed && parentPrNumber !== undefined) {
    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-warning/8 px-3 py-2 text-xs dark:bg-warning/16"
        data-banner-kind="stack-parent-closed"
        key="stack-parent-closed"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-warning-foreground">
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{`Родительский PR #${parentPrNumber} закрыт без публикации`}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onDetachDependency ? (
            <SapButton
              actionStatus={detachAction.status}
              onClick={() => void detachAction.run()}
              pending={detachAction.pending}
              pendingLabel="Отвязываем…"
              size="xs"
              variant="outline"
            >
              Отвязать зависимость
            </SapButton>
          ) : null}
          {onRebindDependency ? (
            <SapButton
              actionStatus={rebindAction.status}
              onClick={() => void rebindAction.run()}
              pending={rebindAction.pending}
              pendingLabel="Перепривязываем…"
              size="xs"
              variant="ghost"
            >
              Перепривязать
            </SapButton>
          ) : null}
        </div>
      </div>,
    );
  } else if (isBlockedByParent && parentPrNumber !== undefined) {
    const layerText =
      stackMembership && stackMembership.totalInChain > 1
        ? ` (слой ${stackMembership.depth} из ${stackMembership.totalInChain})`
        : "";
    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/35 px-3 py-2 text-xs"
        data-banner-kind="stack-blocked"
        key="stack-blocked"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <LayersIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{`Ожидает публикации родительского PR #${parentPrNumber}${layerText}`}</span>
        </div>
        {onOpenParentPr ? (
          <SapButton onClick={() => onOpenParentPr(parentPrNumber)} size="xs" variant="ghost">
            <span>{`PR #${parentPrNumber}`}</span>
            <ArrowRightIcon aria-hidden className="size-3.5" />
          </SapButton>
        ) : null}
      </div>,
    );
  } else if (
    pr.state === "open" &&
    resolvedChildNumbers.length > 0 &&
    parentPrNumber === undefined
  ) {
    blocks.push(
      <div
        className="flex items-center gap-1.5 border-b border-border/60 bg-muted/25 px-3 py-1.5 text-xs text-muted-foreground"
        data-banner-kind="stack-root-hint"
        key="stack-root-hint"
      >
        <LayersIcon aria-hidden className="size-3.5 shrink-0" />
        <span>
          {`После публикации разблокируются: ${resolvedChildNumbers.map((num) => `PR #${num}`).join(", ")}`}
        </span>
      </div>,
    );
  }

  // 3. Background pr_checks banner (when open)
  if (pr.state === "open" && (checkSummary.hasActive || checksJobActive)) {
    const checks = visiblePrChecks(pr.checks);
    blocks.push(
      <div
        className="flex flex-col gap-1.5 border-b border-border/60 bg-muted/30 px-3 py-2 text-xs"
        data-banner-kind="checks-running"
        key="checks-running"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-medium text-foreground tabular-nums">
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 sap-spinner text-info-foreground"
            />
            <span>
              {checkSummary.total > 0
                ? `Проверки выполняются (${checkSummary.completed}/${checkSummary.total})`
                : "Проверки выполняются…"}
            </span>
          </div>
          <span className="text-2xs text-muted-foreground">фоновый прогон</span>
        </div>
        {checks.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
            {checks.map((check, index) => {
              const name = formatCheckDisplayName(check);
              const isDone = check.status === "success";
              const isRunning = check.status === "running";
              const isFailed = check.status === "failure" || check.status === "action-required";
              return (
                <span
                  className={cn(
                    "inline-flex items-center gap-1",
                    isDone
                      ? "text-success-foreground"
                      : isFailed
                        ? "text-error-foreground"
                        : isRunning
                          ? "text-foreground"
                          : "text-muted-foreground",
                  )}
                  key={check.id ?? check.kind ?? check.name ?? index}
                >
                  {isDone ? (
                    <CheckIcon aria-hidden className="size-3 shrink-0" />
                  ) : isRunning ? (
                    <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
                  ) : isFailed ? (
                    <XCircleIcon aria-hidden className="size-3 shrink-0" />
                  ) : (
                    <CircleIcon aria-hidden className="size-2.5 shrink-0 opacity-60" />
                  )}
                  <span>{name}</span>
                </span>
              );
            })}
          </div>
        ) : null}
      </div>,
    );
  } else if (pr.state === "open" && checkSummary.failed.length > 0) {
    const failedNames = checkSummary.failed
      .map((check) => {
        const name = formatCheckDisplayName(check);
        return check.summary ? `${name} (${check.summary})` : name;
      })
      .join(", ");
    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-error/8 px-3 py-2 text-xs dark:bg-error/16"
        data-banner-kind="checks-failed"
        key="checks-failed"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 text-error-foreground">
          <XCircleIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate">
            {`${checkSummary.failed.length === 1 ? "Не пройдена" : "Не пройдено"} ${checkSummary.failed.length} из ${checkSummary.total}: ${failedNames}`}
          </span>
        </div>
        {onRecheck ? (
          <SapButton
            actionStatus={recheckAction.status}
            onClick={() => void recheckAction.run()}
            pending={recheckAction.pending}
            pendingLabel="Проверяем…"
            size="xs"
            variant="outline"
          >
            Перепроверить
          </SapButton>
        ) : null}
      </div>,
    );
  }

  if (blocks.length === 0) return null;

  return (
    <section
      aria-label="Статус публикации SAP PR"
      className={cn("flex min-w-0 flex-col", className)}
      data-pr-number={pr.number}
      data-pr-state={pr.state}
      data-slot="sap-pr-merge-status-banner"
    >
      {blocks}
    </section>
  );
}
