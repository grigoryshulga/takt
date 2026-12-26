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

export type SapPrProgressLabels = {
  readonly [K in keyof typeof DEFAULT_LABELS]?: (typeof DEFAULT_LABELS)[K] | undefined;
};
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

type PillIconKind = "spinner" | "check" | "warning" | null;
type ToneKey = "info" | "success" | "warning" | "error" | "muted";
const TONES: Record<ToneKey, readonly [string, string]> = {
  info: ["text-info-foreground", "border-border/60 bg-muted/50 text-info-foreground"],
  success: ["text-success-foreground", "border-success/30 bg-success/8 text-success-foreground"],
  warning: [
    "text-warning-foreground",
    "border-warning/30 bg-warning-surface/50 text-warning-foreground",
  ],
  error: ["text-error-foreground", "border-error/30 bg-error-surface/50 text-error-foreground"],
  muted: ["text-muted-foreground", "border-border/60 bg-muted/50 text-muted-foreground"],
};

function useResolvedPrAndJob(props: SapPrProgressLookupProps) {
  const host = useOptionalSapHost();
  const envId = props.environmentId ?? host?.environment.environmentId ?? undefined;
  const storePr = useSapStore((s) => {
    if (props.pr) return null;
    if (props.prId)
      return selectSapPrById(s, props.prId, envId ? { environmentId: envId } : undefined);
    return props.prNumber !== undefined
      ? selectSapPrByNumber(s, props.prNumber, {
          ...(envId ? { environmentId: envId } : {}),
          repository: props.repository,
          profileId: props.profileId,
        })
      : null;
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

const PillIcon = ({ kind }: { readonly kind: PillIconKind }) =>
  kind === "spinner" ? (
    <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 sap-spinner" />
  ) : kind === "check" ? (
    <CheckIcon aria-hidden className="size-3.5 shrink-0" />
  ) : kind === "warning" ? (
    <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
  ) : null;

const mergeLabels = (labels?: SapPrProgressLabels): typeof DEFAULT_LABELS =>
  labels
    ? {
        ...DEFAULT_LABELS,
        ...Object.fromEntries(Object.entries(labels).filter(([, v]) => v !== undefined)),
      }
    : DEFAULT_LABELS;

const mkPill = (
  text: string,
  tone: ToneKey,
  icon: PillIconKind,
  extra?: {
    compactText?: string | undefined;
    headerText?: string | undefined;
    tooltipText?: string | undefined;
    counter?: string | undefined;
  },
) => ({
  text,
  compactText: extra?.compactText ?? text,
  headerText: extra?.headerText ?? text,
  tooltipText: extra?.tooltipText ?? text,
  counter: extra?.counter,
  toneClass: TONES[tone][0],
  badgeClass: TONES[tone][1],
  icon,
});

function describePrProgress(
  pr: SapPullRequest,
  job: SapBackgroundJob | null,
  labels?: SapPrProgressLabels,
  precomputed?: ReturnType<typeof deriveRecoveryPresentation>,
) {
  const l = mergeLabels(labels);
  const [completed, total] = [
    job?.completedSteps ?? pr.mergeJob?.completedSteps ?? 0,
    job?.totalSteps ?? pr.mergeJob?.totalSteps ?? 0,
  ];
  const stepCounter = total > 0 ? `${completed}/${total}` : "";

  if (pr.state === "merging") {
    const text = stepCounter ? l.publishing(stepCounter) : l.publishingFallback;
    return mkPill(text, "info", "spinner", {
      compactText: stepCounter || text,
      counter: stepCounter || undefined,
    });
  }
  if (pr.state === "reconciling")
    return mkPill(l.reconciling, "info", "spinner", {
      compactText: l.reconcilingCompact,
      headerText: l.reconcilingCompact,
    });
  if (pr.state === "checkpoint_pending")
    return mkPill(l.checkpointPending, "info", "spinner", {
      compactText: l.checkpointPendingCompact,
      headerText: l.checkpointPendingCompact,
    });
  if (pr.state === "merged") return mkPill(l.merged, "success", "check");
  const rec =
    precomputed ??
    (pr.state === "needs_attention" || pr.state === "open"
      ? deriveRecoveryPresentation(pr, job)
      : null);
  if (pr.state === "needs_attention" || (pr.state === "open" && rec?.hasSafetyBlock)) {
    const r = rec ?? deriveRecoveryPresentation(pr, job);
    const totalCount = r.recordedCount + r.remainingCount + r.unknownCount || total;
    const counter = totalCount > 0 ? `${r.recordedCount}/${totalCount}` : "";
    const text = counter ? l.attention(counter) : l.attentionFallback;
    const tooltipText =
      r.unknownCount > 0
        ? `${text} (неизвестно: ${r.unknownCount})`
        : r.isTransportUnresolved
          ? `${text} (транспорт не подтверждён)`
          : text;
    return mkPill(text, "warning", "warning", { tooltipText, counter: counter || undefined });
  }
  if (pr.state === "closed") return mkPill(l.closed, "muted", null);
  const checks = summarizePrChecks(pr.checks);
  if (
    checks.hasActive ||
    (job?.kind === "pr_checks" && (job.state === "queued" || job.state === "running"))
  ) {
    const counter = checks.total > 0 ? `${checks.completed}/${checks.total}` : "";
    const text = counter ? l.checksRunning(counter) : l.checksRunningFallback;
    return mkPill(text, "info", "spinner", {
      compactText: counter || text,
      counter: counter || undefined,
    });
  }
  if (checks.failed.length > 0) {
    const passed = Math.max(0, checks.completed - checks.failed.length);
    const headerText = l.checksFailedCompact(passed, checks.total, checks.failed.length);
    const tooltipText = l.checksFailed(passed, checks.total, checks.failed.length);
    return mkPill(tooltipText, "error", "warning", {
      compactText: headerText,
      headerText,
      tooltipText,
      counter: checks.total > 0 ? `${passed}/${checks.total}` : undefined,
    });
  }
  return mkPill(l.open, "muted", null);
}

function StackLayerTag({ pr }: { readonly pr: SapPullRequest }) {
  const badge = formatStackLayerBadge(pr);
  return badge ? (
    <span
      className="inline-flex items-center gap-0.5 text-2xs text-muted-foreground"
      data-slot="sap-pr-stack-layer"
    >
      <LayersIcon aria-hidden className="size-3 shrink-0" />
      <span>{badge}</span>
    </span>
  ) : null;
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
