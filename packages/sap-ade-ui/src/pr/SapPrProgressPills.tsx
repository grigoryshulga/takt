import { AlertTriangleIcon, CheckIcon, LayersIcon, LoaderCircleIcon } from "lucide-react";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import {
  selectActiveJobForPr,
  selectSapPrById,
  selectSapPrByNumber,
  useSapStore,
} from "../core/sapStore";
import { useOptionalSapHost } from "../host/SapHostContext";
import { cn } from "../core/ui/cn";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { deriveRecoveryPresentation } from "./deriveRecoveryPresentation";
import { formatStackLayerBadge, summarizePrChecks } from "./sapPrFormatting";

export interface SapPrProgressLabels {
  readonly publishing?: ((counter: string) => string) | undefined;
  readonly publishingFallback?: string | undefined;
  readonly reconciling?: string | undefined;
  readonly reconcilingCompact?: string | undefined;
  readonly checkpointPending?: string | undefined;
  readonly checkpointPendingCompact?: string | undefined;
  readonly merged?: string | undefined;
  readonly attention?: ((counter: string) => string) | undefined;
  readonly attentionFallback?: string | undefined;
  readonly closed?: string | undefined;
  readonly checksRunning?: ((counter: string) => string) | undefined;
  readonly checksRunningFallback?: string | undefined;
  readonly checksFailed?: ((passed: number, total: number, failed: number) => string) | undefined;
  readonly checksFailedCompact?:
    | ((passed: number, total: number, failed: number) => string)
    | undefined;
  readonly open?: string | undefined;
  readonly resume?: ((remaining: number) => string) | undefined;
  readonly resuming?: string | undefined;
  readonly openAction?: string | undefined;
}

export interface SapPrProgressLookupProps {
  readonly environmentId?: string | undefined;
  readonly pr?: SapPullRequest | null | undefined;
  readonly job?: SapBackgroundJob | null | undefined;
  readonly prId?: string | undefined;
  readonly repository?: string | undefined;
  readonly profileId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly className?: string | undefined;
  readonly labels?: SapPrProgressLabels | undefined;
}

function useResolvedPrAndJob(props: SapPrProgressLookupProps): {
  readonly pr: SapPullRequest | null;
  readonly job: SapBackgroundJob | null;
} {
  const host = useOptionalSapHost();
  const environmentId = props.environmentId ?? host?.environment.environmentId ?? undefined;
  const storePr = useSapStore((state) => {
    if (props.pr) return null;
    if (props.prId) {
      return selectSapPrById(state, props.prId, environmentId ? { environmentId } : undefined);
    }
    if (props.prNumber !== undefined) {
      return selectSapPrByNumber(state, props.prNumber, {
        ...(environmentId ? { environmentId } : {}),
        repository: props.repository,
        profileId: props.profileId,
      });
    }
    return null;
  });
  const pr = props.pr ?? storePr;

  const storeJob = useSapStore((state) => {
    if (props.job !== undefined) return null;
    return selectActiveJobForPr(state, {
      ...(environmentId ? { environmentId } : {}),
      prId: pr?.id ?? props.prId,
      repository: pr?.repository ?? props.repository,
      profileId: pr?.profileId ?? props.profileId,
      prNumber: pr?.number ?? props.prNumber,
    });
  });

  return {
    pr,
    job: props.job !== undefined ? props.job : storeJob,
  };
}

interface PillDescriptor {
  readonly kind:
    | "merging"
    | "reconciling"
    | "checkpoint_pending"
    | "merged"
    | "needs_attention"
    | "checks"
    | "open"
    | "closed";
  readonly text: string;
  readonly compactText: string;
  readonly headerText: string;
  readonly tooltipText: string;
  readonly counter?: string | undefined;
  readonly toneClass: string;
  readonly badgeClass: string;
  readonly spinner?: boolean | undefined;
  readonly check?: boolean | undefined;
  readonly warning?: boolean | undefined;
}

const DEFAULT_PROGRESS_LABELS = {
  publishing: (counter: string) => `Публикация ${counter}`,
  publishingFallback: "Публикация…",
  reconciling: "Сверка с SAP",
  reconcilingCompact: "Сверка…",
  checkpointPending: "Ожидание чекпоинта",
  checkpointPendingCompact: "Чекпоинт…",
  merged: "Опубликовано",
  attention: (counter: string) => `Внимание ${counter}`,
  attentionFallback: "Внимание",
  closed: "Закрыт",
  checksRunning: (counter: string) => `Проверки ${counter}`,
  checksRunningFallback: "Проверки…",
  checksFailed: (_passed: number, _total: number, failed: number) => `Ошибки проверок (${failed})`,
  checksFailedCompact: (passed: number, total: number, _failed: number) =>
    `Проверки ${passed}/${total}`,
  open: "Открыт",
  resume: (remaining: number) => `Долить (${remaining})`,
  resuming: "Доливаем…",
  openAction: "Открыть",
} satisfies { [K in keyof SapPrProgressLabels]-?: NonNullable<SapPrProgressLabels[K]> };

function describePrProgress(
  pr: SapPullRequest,
  job: SapBackgroundJob | null,
  labels?: SapPrProgressLabels,
  precomputedRecovery?: ReturnType<typeof deriveRecoveryPresentation>,
): PillDescriptor {
  const l = {
    publishing: labels?.publishing ?? DEFAULT_PROGRESS_LABELS.publishing,
    publishingFallback: labels?.publishingFallback ?? DEFAULT_PROGRESS_LABELS.publishingFallback,
    reconciling: labels?.reconciling ?? DEFAULT_PROGRESS_LABELS.reconciling,
    reconcilingCompact: labels?.reconcilingCompact ?? DEFAULT_PROGRESS_LABELS.reconcilingCompact,
    checkpointPending: labels?.checkpointPending ?? DEFAULT_PROGRESS_LABELS.checkpointPending,
    checkpointPendingCompact:
      labels?.checkpointPendingCompact ?? DEFAULT_PROGRESS_LABELS.checkpointPendingCompact,
    merged: labels?.merged ?? DEFAULT_PROGRESS_LABELS.merged,
    attention: labels?.attention ?? DEFAULT_PROGRESS_LABELS.attention,
    attentionFallback: labels?.attentionFallback ?? DEFAULT_PROGRESS_LABELS.attentionFallback,
    closed: labels?.closed ?? DEFAULT_PROGRESS_LABELS.closed,
    checksRunning: labels?.checksRunning ?? DEFAULT_PROGRESS_LABELS.checksRunning,
    checksRunningFallback:
      labels?.checksRunningFallback ?? DEFAULT_PROGRESS_LABELS.checksRunningFallback,
    checksFailed: labels?.checksFailed ?? DEFAULT_PROGRESS_LABELS.checksFailed,
    checksFailedCompact: labels?.checksFailedCompact ?? DEFAULT_PROGRESS_LABELS.checksFailedCompact,
    open: labels?.open ?? DEFAULT_PROGRESS_LABELS.open,
  };

  const completed = job?.completedSteps ?? pr.mergeJob?.completedSteps ?? 0;
  const total = job?.totalSteps ?? pr.mergeJob?.totalSteps ?? 0;
  const stepCounter = total > 0 ? `${completed}/${total}` : "";

  if (pr.state === "merging") {
    const text = stepCounter ? l.publishing(stepCounter) : l.publishingFallback;
    return {
      kind: "merging",
      text,
      compactText: stepCounter || text,
      headerText: text,
      tooltipText: text,
      counter: stepCounter || undefined,
      toneClass: "text-info-foreground",
      badgeClass: "border-border/60 bg-muted/50 text-info-foreground",
      spinner: true,
    };
  }
  if (pr.state === "reconciling") {
    return {
      kind: "reconciling",
      text: l.reconciling,
      compactText: l.reconcilingCompact,
      headerText: l.reconcilingCompact,
      tooltipText: l.reconciling,
      toneClass: "text-info-foreground",
      badgeClass: "border-border/60 bg-muted/50 text-info-foreground",
      spinner: true,
    };
  }
  if (pr.state === "checkpoint_pending") {
    return {
      kind: "checkpoint_pending",
      text: l.checkpointPending,
      compactText: l.checkpointPendingCompact,
      headerText: l.checkpointPendingCompact,
      tooltipText: l.checkpointPending,
      toneClass: "text-info-foreground",
      badgeClass: "border-border/60 bg-muted/50 text-info-foreground",
      spinner: true,
    };
  }
  if (pr.state === "merged") {
    return {
      kind: "merged",
      text: l.merged,
      compactText: l.merged,
      headerText: l.merged,
      tooltipText: l.merged,
      toneClass: "text-success-foreground",
      badgeClass: "border-success/30 bg-success/8 text-success-foreground",
      check: true,
    };
  }
  const recovery =
    precomputedRecovery ??
    (pr.state === "needs_attention" || pr.state === "open"
      ? deriveRecoveryPresentation(pr, job)
      : null);
  if (pr.state === "needs_attention" || (pr.state === "open" && recovery?.hasSafetyBlock)) {
    const activeRecovery = recovery ?? deriveRecoveryPresentation(pr, job);
    const recorded = activeRecovery.recordedCount;
    const remaining = activeRecovery.remainingCount;
    const unknown = activeRecovery.unknownCount;
    const totalCount = recorded + remaining + unknown > 0 ? recorded + remaining + unknown : total;
    const counter = totalCount > 0 ? `${recorded}/${totalCount}` : "";
    const text = counter ? l.attention(counter) : l.attentionFallback;
    const tooltipText =
      unknown > 0
        ? `${text} (неизвестно: ${unknown})`
        : activeRecovery.isTransportUnresolved
          ? `${text} (транспорт не подтверждён)`
          : text;
    return {
      kind: "needs_attention",
      text,
      compactText: text,
      headerText: text,
      tooltipText,
      counter: counter || undefined,
      toneClass: "text-warning-foreground",
      badgeClass: "border-warning/30 bg-warning-surface/50 text-warning-foreground",
      warning: true,
    };
  }
  if (pr.state === "closed") {
    return {
      kind: "closed",
      text: l.closed,
      compactText: l.closed,
      headerText: l.closed,
      tooltipText: l.closed,
      toneClass: "text-muted-foreground",
      badgeClass: "border-border/60 bg-muted/50 text-muted-foreground",
    };
  }

  const checks = summarizePrChecks(pr.checks);
  const checksJobActive =
    job?.kind === "pr_checks" && (job.state === "queued" || job.state === "running");
  if (checks.hasActive || checksJobActive) {
    const counter = checks.total > 0 ? `${checks.completed}/${checks.total}` : "";
    const text = counter ? l.checksRunning(counter) : l.checksRunningFallback;
    return {
      kind: "checks",
      text,
      compactText: counter || text,
      headerText: text,
      tooltipText: text,
      counter: counter || undefined,
      toneClass: "text-info-foreground",
      badgeClass: "border-border/60 bg-muted/50 text-info-foreground",
      spinner: true,
    };
  }
  if (checks.failed.length > 0) {
    const passed = Math.max(0, checks.completed - checks.failed.length);
    const counter = checks.total > 0 ? `${passed}/${checks.total}` : "";
    const headerText = l.checksFailedCompact(passed, checks.total, checks.failed.length);
    const tooltipText = l.checksFailed(passed, checks.total, checks.failed.length);
    return {
      kind: "checks",
      text: tooltipText,
      compactText: headerText,
      headerText,
      tooltipText,
      counter: counter || undefined,
      toneClass: "text-error-foreground",
      badgeClass: "border-error/30 bg-error-surface/50 text-error-foreground",
      warning: true,
    };
  }
  return {
    kind: "open",
    text: l.open,
    compactText: l.open,
    headerText: l.open,
    tooltipText: l.open,
    toneClass: "text-muted-foreground",
    badgeClass: "border-border/60 bg-muted/50 text-muted-foreground",
  };
}

/**
 * Open borderless progress indicator (Scale A) for `PullRequestRow` in the PR list.
 * Never renders ABAP object names or client numbers.
 */
export function SapPrRowProgressPill(props: SapPrProgressLookupProps) {
  const { pr, job } = useResolvedPrAndJob(props);
  if (!pr) return null;

  const descriptor = describePrProgress(pr, job, props.labels);
  const stackBadge = formatStackLayerBadge(pr);

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-2 text-xs font-medium leading-none tabular-nums",
        props.className,
      )}
      data-pr-state={pr.state}
      data-slot="sap-pr-row-progress-pill"
    >
      {stackBadge ? (
        <span
          className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground"
          data-slot="sap-pr-stack-layer"
        >
          <LayersIcon aria-hidden className="size-3 shrink-0" />
          <span>{stackBadge}</span>
        </span>
      ) : null}
      <span className={cn("inline-flex items-center gap-1", descriptor.toneClass)}>
        {descriptor.spinner ? (
          <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 sap-spinner" />
        ) : descriptor.check ? (
          <CheckIcon aria-hidden className="size-3.5 shrink-0" />
        ) : descriptor.warning ? (
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
        ) : null}
        <span>{descriptor.text}</span>
      </span>
    </span>
  );
}

export interface SapPrHeaderProgressBadgeProps extends SapPrProgressLookupProps {
  readonly variant?: "header" | "inline" | undefined;
  readonly onActionClick?:
    | ((pr: SapPullRequest, action: "open" | "resume") => Promise<void> | void)
    | undefined;
}

/**
 * Live progress indicator for `ThreadDetailsPrRow` (`variant="inline"`) and the PR detail
 * header actions row (`variant="header"`, flat 1px control badge matching `Button size="xs"`).
 * Supports optional inline action trigger with double-click lock.
 * Never renders ABAP object names or client numbers.
 */
export function SapPrHeaderProgressBadge({
  onActionClick,
  variant = "inline",
  labels,
  ...lookup
}: SapPrHeaderProgressBadgeProps) {
  const { pr, job } = useResolvedPrAndJob(lookup);
  const resumeAction = useAsyncAction(async (target: SapPullRequest) => {
    await onActionClick?.(target, "resume");
  });
  if (!pr) return null;

  const recovery = deriveRecoveryPresentation(pr, job);
  const descriptor = describePrProgress(pr, job, labels, recovery);
  const stackBadge = formatStackLayerBadge(pr);
  const remainingSteps = recovery.remainingCount;
  const resumeLabel = labels?.resume ?? DEFAULT_PROGRESS_LABELS.resume;
  const resumingLabel = labels?.resuming ?? DEFAULT_PROGRESS_LABELS.resuming;
  const openActionLabel = labels?.openAction ?? DEFAULT_PROGRESS_LABELS.openAction;

  const icon = descriptor.spinner ? (
    <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 sap-spinner" />
  ) : descriptor.check ? (
    <CheckIcon aria-hidden className="size-3.5 shrink-0" />
  ) : descriptor.warning ? (
    <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
  ) : null;

  const inlineAction = onActionClick ? (
    pr.state === "needs_attention" && recovery.canResume ? (
      <button
        aria-busy={resumeAction.pending || undefined}
        className="inline-flex cursor-pointer items-center gap-1 font-medium text-warning-foreground text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-64"
        data-slot="sap-pr-header-inline-action"
        disabled={resumeAction.pending}
        onClick={() => void resumeAction.run(pr)}
        type="button"
      >
        {resumeAction.pending ? (
          <>
            <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
            <span>{resumingLabel}</span>
          </>
        ) : (
          <span>{resumeLabel(remainingSteps)}</span>
        )}
      </button>
    ) : pr.state === "open" && !recovery.hasSafetyBlock ? (
      <button
        className="cursor-pointer font-medium text-primary text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        data-slot="sap-pr-header-inline-action"
        onClick={() => void onActionClick(pr, "open")}
        type="button"
      >
        {openActionLabel}
      </button>
    ) : null
  ) : null;

  if (variant === "header") {
    return (
      <span
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--control-radius)] border px-2 font-medium text-xs leading-none tabular-nums sm:h-6",
          descriptor.badgeClass,
          lookup.className,
        )}
        data-pr-state={pr.state}
        data-slot="sap-pr-header-progress-badge"
        data-variant="header"
      >
        <SapTooltip label={descriptor.tooltipText}>
          <span aria-label={descriptor.tooltipText} className="inline-flex items-center gap-1.5">
            {icon}
            {descriptor.counter ? (
              <>
                <span className="@max-[30rem]/pr-header:hidden">{descriptor.headerText}</span>
                <span className="hidden tabular-nums @max-[30rem]/pr-header:inline">
                  {descriptor.counter}
                </span>
              </>
            ) : (
              <span className={icon ? "@max-[30rem]/pr-header:hidden" : undefined}>
                {descriptor.headerText}
              </span>
            )}
          </span>
        </SapTooltip>
        {inlineAction ? (
          <span className="inline-flex items-center @max-[30rem]/pr-header:hidden">
            {inlineAction}
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-2 text-xs font-medium leading-none tabular-nums",
        lookup.className,
      )}
      data-pr-state={pr.state}
      data-slot="sap-pr-header-progress-badge"
      data-variant="inline"
    >
      {stackBadge ? (
        <span
          className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground"
          data-slot="sap-pr-stack-layer"
        >
          <LayersIcon aria-hidden className="size-3 shrink-0" />
          <span>{stackBadge}</span>
        </span>
      ) : null}

      <span className={cn("inline-flex items-center gap-1", descriptor.toneClass)}>
        {icon}
        <span>{descriptor.compactText}</span>
      </span>

      {inlineAction}
    </span>
  );
}
