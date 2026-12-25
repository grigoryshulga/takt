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
  deriveRecoveryPresentation,
  type RecoveryActionId,
  type RecoveryBadge,
} from "./deriveRecoveryPresentation";
import {
  formatSapPrForeignLockSummary,
  resolveSapPrForeignLockDetails,
  resolveSapPrStaleBannerState,
  type SapPrForeignLockSummary,
} from "./sapPrDataModel";
import {
  formatCheckDisplayName,
  formatSapPrEnv,
  humanizeLimuMethodText,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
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

function ForeignLockDetailsList({ summary }: { readonly summary: SapPrForeignLockSummary }) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs leading-relaxed"
      data-slot="sap-pr-foreign-lock-details"
    >
      {summary.details.map((detail, index) => (
        <span
          className="inline-flex max-w-full min-w-0 flex-wrap items-baseline"
          key={`${detail.objectName ?? ""}:${detail.method ?? ""}:${detail.transport ?? ""}`}
        >
          <span className="min-w-0 break-words font-mono font-medium">{detail.label}</span>
          {detail.transport ? (
            <span className="ml-1 shrink-0 font-mono text-muted-foreground tabular-nums">
              {`(запрос ${detail.transport})`}
            </span>
          ) : null}
          {index < summary.details.length - 1 ? (
            <span aria-hidden className="text-muted-foreground">
              ,
            </span>
          ) : null}
        </span>
      ))}
    </div>
  );
}

function foreignLockDetailHeading(summary: SapPrForeignLockSummary): string {
  if (summary.details.every((detail) => Boolean(detail.method))) {
    return summary.details.length === 1 ? "Заблокированный метод" : "Заблокированные методы";
  }
  return "Заблокированный объект";
}

function stepDisplayLabel(step: Readonly<Record<string, unknown>>, index: number): string {
  const label =
    (typeof step.label === "string" && step.label.trim()) ||
    (typeof step.title === "string" && step.title.trim()) ||
    (typeof step.summary === "string" && step.summary.trim()) ||
    (typeof step.operation === "string" && step.operation.trim());
  if (label) return humanizeLimuMethodText(label);
  const kind = typeof step.kind === "string" ? step.kind.trim() : "";
  const target =
    (typeof step.target === "string" && step.target.trim()) ||
    (typeof step.objectName === "string" && step.objectName.trim()) ||
    "";
  return humanizeLimuMethodText([kind, target].filter(Boolean).join(" ")) || `Шаг ${index + 1}`;
}

function recoveryBadgeClass(tone: RecoveryBadge["tone"]): string {
  if (tone === "warning") {
    return "border-warning/35 bg-warning/10 text-warning-foreground dark:bg-warning/18";
  }
  if (tone === "error") {
    return "border-error/35 bg-error/10 text-error-foreground dark:bg-error/18";
  }
  if (tone === "info") {
    return "border-info/30 bg-info/8 text-info-foreground dark:bg-info/16";
  }
  return "border-border/60 bg-background/70 text-muted-foreground";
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
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const completedSteps = activeJob?.completedSteps ?? mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? mergeJob?.totalSteps ?? 0;
  const resumeAttempt = activeJob?.resumeAttempt ?? mergeJob?.resumeAttempt;
  const maxResumeAttempts = activeJob?.maxResumeAttempts ?? mergeJob?.maxResumeAttempts;
  const isResuming =
    pr.state === "merging" &&
    (activeJob?.phase === "resuming" || mergeJob?.phase === "resuming" || (resumeAttempt ?? 0) > 0);

  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const staleBannerState = recovery.hasSafetyBlock
    ? "none"
    : resolveSapPrStaleBannerState(pr, activeJob);
  const foreignLockSummary =
    staleBannerState === "foreign-lock"
      ? formatSapPrForeignLockSummary(resolveSapPrForeignLockDetails(pr, activeJob))
      : null;
  const {
    recordedCount,
    remainingCount,
    recordedItems: recordedSteps,
    remainingItems: remainingSteps,
  } = recovery;
  const hasZeroMutationOpenRetry = pr.state === "open" && recovery.kind === "zero_mutation_retry";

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

  const renderRecoveryAction = (actionId: RecoveryActionId) => {
    const isPrimary = actionId === recovery.primaryAction;
    if (actionId === "resume") {
      if (!onResumeMerge || !recovery.canResume) return null;
      return (
        <SapButton
          actionStatus={resumeAction.status}
          key="resume"
          onClick={() => void resumeAction.run()}
          pending={resumeAction.pending}
          pendingLabel="Доливаем…"
          size="compact"
          variant={isPrimary ? "default" : "outline"}
        >
          {`Долить оставшиеся (${remainingCount})`}
        </SapButton>
      );
    }
    if (actionId === "fix_with_agent") {
      if (!onFixWithAgent) return null;
      return (
        <SapButton
          actionStatus={fixAction.status}
          key="fix_with_agent"
          onClick={() => void fixAction.run()}
          pending={fixAction.pending}
          pendingLabel="Передаём агенту…"
          size="compact"
          variant={isPrimary ? "default" : "outline"}
        >
          Исправить с агентом
        </SapButton>
      );
    }
    if (actionId === "accept_sap_state") {
      if (!onAcceptSapState) return null;
      return (
        <SapButton
          actionStatus={acceptAction.status}
          key="accept_sap_state"
          onClick={() => void acceptAction.run()}
          pending={acceptAction.pending}
          pendingLabel="Принимаем…"
          size="compact"
          variant={isPrimary ? "default" : "outline"}
        >
          Принять состояние SAP
        </SapButton>
      );
    }
    if (!onReconcile) return null;
    return (
      <SapButton
        actionStatus={reconcileAction.status}
        key="reconcile"
        onClick={() => void reconcileAction.run()}
        pending={reconcileAction.pending}
        pendingLabel="Сверяем…"
        size="compact"
        variant={isPrimary ? "default" : "ghost"}
      >
        {recovery.reconcileLabel}
      </SapButton>
    );
  };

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
  } else if (pr.state === "checkpoint_pending") {
    const checkpointError = pr.pendingCheckpoint?.lastError?.trim();
    blocks.push(
      <div
        className="flex flex-col gap-2 border-b border-border/60 bg-info/8 px-3 py-2.5 dark:bg-info/16"
        data-banner-kind="checkpoint-pending"
        key="checkpoint-pending"
      >
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-info-foreground">
            <LoaderCircleIcon aria-hidden className="size-4 shrink-0 sap-spinner" />
            <span>Публикация в SAP подтверждена · ожидание чекпоинта</span>
          </div>
          {transport ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          ) : null}
        </div>
        <div className="text-xs text-muted-foreground">
          {checkpointError
            ? `Повторная публикация в SAP не требуется. Не удалось завершить локальный чекпоинт: ${checkpointError}`
            : "Объекты уже опубликованы в SAP; ожидается завершение локального чекпоинта."}
        </div>
        {onReconcile ? (
          <div className="flex flex-wrap items-center gap-2">
            <SapButton
              actionStatus={reconcileAction.status}
              onClick={() => void reconcileAction.run()}
              pending={reconcileAction.pending}
              pendingLabel="Сверяем…"
              size="compact"
              variant="outline"
            >
              Завершить чекпоинт
            </SapButton>
          </div>
        ) : null}
      </div>,
    );
  } else if (hasZeroMutationOpenRetry) {
    blocks.push(
      <div
        className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 bg-muted/40 px-3 py-2.5"
        data-banner-kind="open-retry"
        key="open-retry"
      >
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="font-medium text-foreground text-xs">
            {humanizeLimuMethodText(recovery.heading)}
          </div>
          {recovery.description ? (
            <div className="text-xs text-muted-foreground">
              {humanizeLimuMethodText(recovery.description)}
            </div>
          ) : null}
        </div>
      </div>,
    );
  } else if (pr.state === "open" && foreignLockSummary) {
    // SapPrStaleBanner owns the single role="alert" lock card above this strip.
    blocks.push(
      <div
        className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 border-b border-border/60 bg-muted/30 px-3 py-2 text-xs text-foreground"
        data-banner-kind="foreign-lock"
        key="foreign-lock"
      >
        <span className="shrink-0 font-medium text-muted-foreground">
          {`${foreignLockDetailHeading(foreignLockSummary)}:`}
        </span>
        <ForeignLockDetailsList summary={foreignLockSummary} />
      </div>,
    );
  } else if (recovery.hasSafetyBlock) {
    blocks.push(
      <div
        className="flex flex-col gap-2 border-b border-border/60 bg-warning/8 px-3 py-2.5 dark:bg-warning/16"
        data-banner-kind="recovery-blocked"
        data-recovery-kind={recovery.kind}
        key="recovery-blocked"
      >
        <div className="flex items-start justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-start gap-1.5 font-medium text-warning-foreground">
            <AlertTriangleIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">{humanizeLimuMethodText(recovery.heading)}</span>
          </div>
          {transport ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          ) : null}
        </div>

        {recovery.badges.length > 0 ? (
          <div
            className="flex flex-wrap items-center gap-1.5 text-2xs tabular-nums"
            data-slot="sap-pr-recovery-badges"
          >
            {recovery.badges.map((badge) => (
              <span
                className={cn(
                  "rounded-sm border px-2 py-0.5 font-medium",
                  recoveryBadgeClass(badge.tone),
                )}
                data-badge-id={badge.id}
                key={badge.id}
              >
                {badge.label}
              </span>
            ))}
          </div>
        ) : null}

        <div className="min-w-0 break-words text-xs text-muted-foreground leading-relaxed">
          {humanizeLimuMethodText(recovery.description)}
        </div>

        {recovery.hint ? (
          <div
            className="min-w-0 break-words text-xs text-foreground/90 leading-relaxed"
            data-slot="sap-pr-recovery-hint"
          >
            {recovery.hint}
          </div>
        ) : null}

        {recordedSteps.length > 0 || remainingSteps.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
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
          </div>
        ) : null}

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

        {recovery.allowedActions.some(
          (id) =>
            (id === "reconcile" && onReconcile) ||
            (id === "accept_sap_state" && onAcceptSapState) ||
            (id === "fix_with_agent" && onFixWithAgent) ||
            (id === "resume" && onResumeMerge && recovery.canResume),
        ) ? (
          <div className="flex flex-wrap items-center gap-2" data-slot="sap-pr-recovery-actions">
            {recovery.allowedActions.map((actionId) => renderRecoveryAction(actionId))}
          </div>
        ) : null}
      </div>,
    );
  } else if (pr.state === "needs_attention") {
    blocks.push(
      <div
        className="flex flex-col gap-2 border-b border-border/60 bg-warning/8 px-3 py-2.5 dark:bg-warning/16"
        data-banner-kind="needs-attention"
        data-recovery-kind={recovery.kind}
        key="needs-attention"
      >
        <div className="flex items-start justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-warning-foreground">
            <AlertTriangleIcon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{humanizeLimuMethodText(recovery.heading)}</span>
          </div>
          {transport ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          ) : null}
        </div>

        {foreignLockSummary ? (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-2xs text-foreground/90 leading-relaxed">
            <span className="font-medium text-warning-foreground">
              {`${foreignLockDetailHeading(foreignLockSummary)}:`}
            </span>
            <ForeignLockDetailsList summary={foreignLockSummary} />
          </div>
        ) : null}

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

        <div className="flex flex-wrap items-center gap-2" data-slot="sap-pr-recovery-actions">
          {recovery.allowedActions.map((actionId) => renderRecoveryAction(actionId))}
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
    const displayedFailed = foreignLockSummary
      ? checkSummary.failed.filter(
          (check) => !(isPreflightEtagCheck(check) && isPreflightEtagForeignLockFailure(check)),
        )
      : checkSummary.failed;
    if (displayedFailed.length > 0) {
      const failedNames = displayedFailed
        .map((check) => {
          const name = formatCheckDisplayName(check);
          return check.summary ? `${name} (${humanizeLimuMethodText(check.summary)})` : name;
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
              {`${displayedFailed.length === 1 ? "Не пройдена" : "Не пройдено"} ${displayedFailed.length} из ${checkSummary.total}: ${failedNames}`}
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
