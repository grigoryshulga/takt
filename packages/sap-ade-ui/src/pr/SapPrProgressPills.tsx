import { AlertTriangleIcon, CheckIcon, LayersIcon, LoaderCircleIcon } from "lucide-react";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import {
  selectActiveJobForPr,
  selectSapPrById,
  selectSapPrByNumber,
  useSapStore,
} from "../core/sapStore";
import { cn } from "../core/ui/cn";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  formatStackLayerBadge,
  hasFatalUnsupportedPrError,
  summarizePrChecks,
} from "./sapPrFormatting";

export interface SapPrProgressLookupProps {
  readonly pr?: SapPullRequest | null | undefined;
  readonly job?: SapBackgroundJob | null | undefined;
  readonly prId?: string | undefined;
  readonly repository?: string | undefined;
  readonly profileId?: string | undefined;
  readonly prNumber?: number | undefined;
  readonly className?: string | undefined;
}

function useResolvedPrAndJob(props: SapPrProgressLookupProps): {
  readonly pr: SapPullRequest | null;
  readonly job: SapBackgroundJob | null;
} {
  const storePr = useSapStore((state) => {
    if (props.pr) return null;
    if (props.prId) return selectSapPrById(state, props.prId);
    if (props.prNumber !== undefined) {
      return selectSapPrByNumber(state, props.prNumber, {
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
    | "merged"
    | "needs_attention"
    | "checks"
    | "open"
    | "closed";
  readonly text: string;
  readonly compactText: string;
  readonly toneClass: string;
  readonly spinner?: boolean | undefined;
  readonly check?: boolean | undefined;
  readonly warning?: boolean | undefined;
}

function describePrProgress(pr: SapPullRequest, job: SapBackgroundJob | null): PillDescriptor {
  const completed = job?.completedSteps ?? pr.mergeJob?.completedSteps ?? 0;
  const total = job?.totalSteps ?? pr.mergeJob?.totalSteps ?? 0;
  const stepCounter = total > 0 ? `${completed}/${total}` : "";

  if (pr.state === "merging") {
    return {
      kind: "merging",
      text: stepCounter ? `Публикация ${stepCounter}` : "Публикация…",
      compactText: stepCounter || "Публикация",
      toneClass: "text-info-foreground",
      spinner: true,
    };
  }
  if (pr.state === "reconciling") {
    return {
      kind: "reconciling",
      text: "Сверка с SAP",
      compactText: "Сверка…",
      toneClass: "text-info-foreground",
      spinner: true,
    };
  }
  if (pr.state === "merged") {
    return {
      kind: "merged",
      text: "Опубликовано",
      compactText: "Опубликовано",
      toneClass: "text-success-foreground",
      check: true,
    };
  }
  if (pr.state === "needs_attention") {
    const recorded =
      pr.reconcileReport?.recordedSteps?.length ??
      pr.lastReconcile?.recordedSteps?.length ??
      completed;
    const remaining =
      pr.reconcileReport?.remainingSteps?.length ?? pr.lastReconcile?.remainingSteps?.length ?? 0;
    const totalCount = recorded + remaining > 0 ? recorded + remaining : total;
    const suffix = totalCount > 0 ? ` ${recorded}/${totalCount}` : "";
    return {
      kind: "needs_attention",
      text: `Внимание${suffix}`,
      compactText: suffix ? `Внимание${suffix}` : "Внимание",
      toneClass: "text-warning-foreground",
      warning: true,
    };
  }
  if (pr.state === "closed") {
    return {
      kind: "closed",
      text: "Закрыт",
      compactText: "Закрыт",
      toneClass: "text-muted-foreground",
    };
  }

  const checks = summarizePrChecks(pr.checks);
  const checksJobActive =
    job?.kind === "pr_checks" && (job.state === "queued" || job.state === "running");
  if (checks.hasActive || checksJobActive) {
    return {
      kind: "checks",
      text: checks.total > 0 ? `Проверки ${checks.completed}/${checks.total}` : "Проверки…",
      compactText: checks.total > 0 ? `${checks.completed}/${checks.total}` : "Проверки",
      toneClass: "text-info-foreground",
      spinner: true,
    };
  }
  if (checks.failed.length > 0) {
    return {
      kind: "checks",
      text: `Ошибки проверок (${checks.failed.length})`,
      compactText: `Проверки ${checks.completed - checks.failed.length}/${checks.total}`,
      toneClass: "text-error-foreground",
      warning: true,
    };
  }
  return {
    kind: "open",
    text: "Открыт",
    compactText: "Открыт",
    toneClass: "text-muted-foreground",
  };
}

/**
 * Open borderless progress indicator (Scale A) for `PullRequestRow` in the PR list.
 * Never renders ABAP object names or client numbers.
 */
export function SapPrRowProgressPill(props: SapPrProgressLookupProps) {
  const { pr, job } = useResolvedPrAndJob(props);
  if (!pr) return null;

  const descriptor = describePrProgress(pr, job);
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
  readonly onActionClick?:
    | ((pr: SapPullRequest, action: "open" | "resume") => Promise<void> | void)
    | undefined;
}

/**
 * Compact borderless live progress indicator (Scale A) for `ThreadDetailsPrRow`.
 * Supports optional inline action trigger (`Открыть` / `Долить (N)`) with double-click lock.
 * Never renders ABAP object names or client numbers.
 */
export function SapPrHeaderProgressBadge({
  onActionClick,
  ...lookup
}: SapPrHeaderProgressBadgeProps) {
  const { pr, job } = useResolvedPrAndJob(lookup);
  const resumeAction = useAsyncAction(async (target: SapPullRequest) => {
    await onActionClick?.(target, "resume");
  });
  if (!pr) return null;

  const descriptor = describePrProgress(pr, job);
  const stackBadge = formatStackLayerBadge(pr);
  const fatalUnsupported = hasFatalUnsupportedPrError(pr, job);
  const remainingSteps =
    pr.reconcileReport?.remainingSteps?.length ?? pr.lastReconcile?.remainingSteps?.length ?? 0;

  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-2 text-xs font-medium leading-none tabular-nums",
        lookup.className,
      )}
      data-pr-state={pr.state}
      data-slot="sap-pr-header-progress-badge"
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
        <span>{descriptor.compactText}</span>
      </span>

      {onActionClick ? (
        pr.state === "needs_attention" && remainingSteps > 0 && !fatalUnsupported ? (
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
                <span>Доливаем…</span>
              </>
            ) : (
              <span>{`Долить (${remainingSteps})`}</span>
            )}
          </button>
        ) : pr.state === "open" ? (
          <button
            className="cursor-pointer font-medium text-primary text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
            data-slot="sap-pr-header-inline-action"
            onClick={() => void onActionClick(pr, "open")}
            type="button"
          >
            Открыть
          </button>
        ) : null
      ) : null}
    </span>
  );
}
