import { AlertTriangleIcon, CheckIcon, LayersIcon, LoaderCircleIcon } from "lucide-react";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import {
  selectActiveJobForPr,
  selectSapPrById,
  selectSapPrByNumber,
  useSapStore,
} from "../core/sapStore";
import { cn } from "../core/ui/cn";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useOptionalSapHost } from "../host/SapHostContext";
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

const DEFAULT_LABELS = {
  publishing: (c: string) => `Публикация ${c}`,
  publishingFallback: "Публикация…",
  reconciling: "Сверка с SAP",
  reconcilingCompact: "Сверка…",
  checkpointPending: "Ожидание чекпоинта",
  checkpointPendingCompact: "Чекпоинт…",
  merged: "Опубликовано",
  attention: (c: string) => `Внимание ${c}`,
  attentionFallback: "Внимание",
  closed: "Закрыт",
  checksRunning: (c: string) => `Проверки ${c}`,
  checksRunningFallback: "Проверки…",
  checksFailed: (_p: number, _t: number, failed: number) => `Ошибки проверок (${failed})`,
  checksFailedCompact: (passed: number, total: number, _failed: number) =>
    `Проверки ${passed}/${total}`,
  open: "Открыт",
  resume: (remaining: number) => `Долить (${remaining})`,
  resuming: "Доливаем…",
  openAction: "Открыть",
};

type PillIconKind = "spinner" | "check" | "warning" | null;
interface PillDescriptor {
  readonly text: string;
  readonly compactText: string;
  readonly headerText: string;
  readonly tooltipText: string;
  readonly counter?: string | undefined;
  readonly toneClass: string;
  readonly badgeClass: string;
  readonly icon: PillIconKind;
}

function useResolvedPrAndJob(props: SapPrProgressLookupProps) {
  const host = useOptionalSapHost();
  const envId = props.environmentId ?? host?.environment.environmentId ?? undefined;
  const storePr = useSapStore((s) => {
    if (props.pr) return null;
    if (props.prId)
      return selectSapPrById(s, props.prId, envId ? { environmentId: envId } : undefined);
    if (props.prNumber !== undefined) {
      return selectSapPrByNumber(s, props.prNumber, {
        ...(envId ? { environmentId: envId } : {}),
        repository: props.repository,
        profileId: props.profileId,
      });
    }
    return null;
  });
  const pr = props.pr ?? storePr;
  const storeJob = useSapStore((s) =>
    props.job !== undefined
      ? null
      : selectActiveJobForPr(s, {
          ...(envId ? { environmentId: envId } : {}),
          prId: pr?.id ?? props.prId,
          repository: pr?.repository ?? props.repository,
          profileId: pr?.profileId ?? props.profileId,
          prNumber: pr?.number ?? props.prNumber,
        }),
  );
  return { pr, job: props.job !== undefined ? props.job : storeJob };
}

function PillIcon({ kind }: { readonly kind: PillIconKind }) {
  if (kind === "spinner")
    return <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 sap-spinner" />;
  if (kind === "check") return <CheckIcon aria-hidden className="size-3.5 shrink-0" />;
  if (kind === "warning") return <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />;
  return null;
}

const INFO_BADGE = "border-border/60 bg-muted/50 text-info-foreground";
const MUTED_BADGE = "border-border/60 bg-muted/50 text-muted-foreground";

function mergeLabels(labels?: SapPrProgressLabels): typeof DEFAULT_LABELS {
  if (!labels) return DEFAULT_LABELS;
  const out = { ...DEFAULT_LABELS };
  for (const [k, v] of Object.entries(labels)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

function describePrProgress(
  pr: SapPullRequest,
  job: SapBackgroundJob | null,
  labels?: SapPrProgressLabels,
  precomputedRecovery?: ReturnType<typeof deriveRecoveryPresentation>,
): PillDescriptor {
  const l = mergeLabels(labels);
  const completed = job?.completedSteps ?? pr.mergeJob?.completedSteps ?? 0;
  const total = job?.totalSteps ?? pr.mergeJob?.totalSteps ?? 0;
  const stepCounter = total > 0 ? `${completed}/${total}` : "";

  if (pr.state === "merging") {
    const text = stepCounter ? l.publishing(stepCounter) : l.publishingFallback;
    return {
      text,
      compactText: stepCounter || text,
      headerText: text,
      tooltipText: text,
      counter: stepCounter || undefined,
      toneClass: "text-info-foreground",
      badgeClass: INFO_BADGE,
      icon: "spinner",
    };
  }
  if (pr.state === "reconciling") {
    return {
      text: l.reconciling,
      compactText: l.reconcilingCompact,
      headerText: l.reconcilingCompact,
      tooltipText: l.reconciling,
      toneClass: "text-info-foreground",
      badgeClass: INFO_BADGE,
      icon: "spinner",
    };
  }
  if (pr.state === "checkpoint_pending") {
    return {
      text: l.checkpointPending,
      compactText: l.checkpointPendingCompact,
      headerText: l.checkpointPendingCompact,
      tooltipText: l.checkpointPending,
      toneClass: "text-info-foreground",
      badgeClass: INFO_BADGE,
      icon: "spinner",
    };
  }
  if (pr.state === "merged") {
    return {
      text: l.merged,
      compactText: l.merged,
      headerText: l.merged,
      tooltipText: l.merged,
      toneClass: "text-success-foreground",
      badgeClass: "border-success/30 bg-success/8 text-success-foreground",
      icon: "check",
    };
  }
  const recovery =
    precomputedRecovery ??
    (pr.state === "needs_attention" || pr.state === "open"
      ? deriveRecoveryPresentation(pr, job)
      : null);
  if (pr.state === "needs_attention" || (pr.state === "open" && recovery?.hasSafetyBlock)) {
    const rec = recovery ?? deriveRecoveryPresentation(pr, job);
    const totalCount = rec.recordedCount + rec.remainingCount + rec.unknownCount || total;
    const counter = totalCount > 0 ? `${rec.recordedCount}/${totalCount}` : "";
    const text = counter ? l.attention(counter) : l.attentionFallback;
    const tooltipText =
      rec.unknownCount > 0
        ? `${text} (неизвестно: ${rec.unknownCount})`
        : rec.isTransportUnresolved
          ? `${text} (транспорт не подтверждён)`
          : text;
    return {
      text,
      compactText: text,
      headerText: text,
      tooltipText,
      counter: counter || undefined,
      toneClass: "text-warning-foreground",
      badgeClass: "border-warning/30 bg-warning-surface/50 text-warning-foreground",
      icon: "warning",
    };
  }
  if (pr.state === "closed") {
    return {
      text: l.closed,
      compactText: l.closed,
      headerText: l.closed,
      tooltipText: l.closed,
      toneClass: "text-muted-foreground",
      badgeClass: MUTED_BADGE,
      icon: null,
    };
  }
  const checks = summarizePrChecks(pr.checks);
  if (
    checks.hasActive ||
    (job?.kind === "pr_checks" && (job.state === "queued" || job.state === "running"))
  ) {
    const counter = checks.total > 0 ? `${checks.completed}/${checks.total}` : "";
    const text = counter ? l.checksRunning(counter) : l.checksRunningFallback;
    return {
      text,
      compactText: counter || text,
      headerText: text,
      tooltipText: text,
      counter: counter || undefined,
      toneClass: "text-info-foreground",
      badgeClass: INFO_BADGE,
      icon: "spinner",
    };
  }
  if (checks.failed.length > 0) {
    const passed = Math.max(0, checks.completed - checks.failed.length);
    const headerText = l.checksFailedCompact(passed, checks.total, checks.failed.length);
    const tooltipText = l.checksFailed(passed, checks.total, checks.failed.length);
    return {
      text: tooltipText,
      compactText: headerText,
      headerText,
      tooltipText,
      counter: checks.total > 0 ? `${passed}/${checks.total}` : undefined,
      toneClass: "text-error-foreground",
      badgeClass: "border-error/30 bg-error-surface/50 text-error-foreground",
      icon: "warning",
    };
  }
  return {
    text: l.open,
    compactText: l.open,
    headerText: l.open,
    tooltipText: l.open,
    toneClass: "text-muted-foreground",
    badgeClass: MUTED_BADGE,
    icon: null,
  };
}

function StackLayerTag({ pr }: { readonly pr: SapPullRequest }) {
  const badge = formatStackLayerBadge(pr);
  if (!badge) return null;
  return (
    <span
      className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground"
      data-slot="sap-pr-stack-layer"
    >
      <LayersIcon aria-hidden className="size-3 shrink-0" />
      <span>{badge}</span>
    </span>
  );
}

export function SapPrRowProgressPill(props: SapPrProgressLookupProps) {
  const { pr, job } = useResolvedPrAndJob(props);
  if (!pr) return null;
  const d = describePrProgress(pr, job, props.labels);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-2 text-xs font-medium leading-none tabular-nums",
        props.className,
      )}
      data-pr-state={pr.state}
      data-slot="sap-pr-row-progress-pill"
    >
      <StackLayerTag pr={pr} />
      <span className={cn("inline-flex items-center gap-1", d.toneClass)}>
        <PillIcon kind={d.icon} />
        <span>{d.text}</span>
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

export function SapPrHeaderProgressBadge({
  onActionClick,
  variant = "inline",
  labels,
  ...lookup
}: SapPrHeaderProgressBadgeProps) {
  const { pr, job } = useResolvedPrAndJob(lookup);
  const resumeAction = useAsyncAction(
    async (target: SapPullRequest) => void (await onActionClick?.(target, "resume")),
  );
  if (!pr) return null;

  const recovery = deriveRecoveryPresentation(pr, job);
  const d = describePrProgress(pr, job, labels, recovery);
  const l = mergeLabels(labels);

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
            <span>{l.resuming}</span>
          </>
        ) : (
          <span>{l.resume(recovery.remainingCount)}</span>
        )}
      </button>
    ) : pr.state === "open" && !recovery.hasSafetyBlock ? (
      <button
        className="cursor-pointer font-medium text-primary text-xs hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        data-slot="sap-pr-header-inline-action"
        onClick={() => void onActionClick(pr, "open")}
        type="button"
      >
        {l.openAction}
      </button>
    ) : null
  ) : null;

  if (variant === "header") {
    return (
      <span
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[var(--control-radius)] border px-2 font-medium text-xs leading-none tabular-nums sm:h-6",
          d.badgeClass,
          lookup.className,
        )}
        data-pr-state={pr.state}
        data-slot="sap-pr-header-progress-badge"
        data-variant="header"
      >
        <SapTooltip label={d.tooltipText}>
          <span aria-label={d.tooltipText} className="inline-flex items-center gap-1.5">
            <PillIcon kind={d.icon} />
            {d.counter ? (
              <>
                <span className="@max-[30rem]/pr-header:hidden">{d.headerText}</span>
                <span className="hidden tabular-nums @max-[30rem]/pr-header:inline">
                  {d.counter}
                </span>
              </>
            ) : (
              <span className={d.icon ? "@max-[30rem]/pr-header:hidden" : undefined}>
                {d.headerText}
              </span>
            )}
          </span>
        </SapTooltip>
        {inlineAction && (
          <span className="inline-flex items-center @max-[30rem]/pr-header:hidden">
            {inlineAction}
          </span>
        )}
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
      <StackLayerTag pr={pr} />
      <span className={cn("inline-flex items-center gap-1", d.toneClass)}>
        <PillIcon kind={d.icon} />
        <span>{d.compactText}</span>
      </span>
      {inlineAction}
    </span>
  );
}
