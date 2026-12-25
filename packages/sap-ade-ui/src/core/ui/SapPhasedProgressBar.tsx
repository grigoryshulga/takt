import {
  AlertCircleIcon,
  CheckIcon,
  CircleIcon,
  LoaderCircleIcon,
  XCircleIcon,
} from "lucide-react";
import type { SapBackgroundJob, SapJobPhase, SapJobStatus, SapPrStepState } from "../sapRpcTypes";
import { cn } from "./cn";

export type SapPhasedProgressVariant = "compact" | "card" | "detail";

export interface SapPhasedProgressStep {
  readonly id: string;
  readonly label: string;
  readonly state: "pending" | "running" | "succeeded" | "failed";
}

export interface SapPhasedProgressBarProps {
  readonly variant: SapPhasedProgressVariant;
  readonly job?: SapBackgroundJob | null | undefined;
  readonly phase?: SapJobPhase | undefined;
  readonly state?: SapJobStatus | undefined;
  readonly label?: string | undefined;
  readonly rightLabel?: string | undefined;
  readonly completedSteps?: number | undefined;
  readonly totalSteps?: number | undefined;
  readonly pct?: number | undefined;
  readonly stepStates?: readonly SapPrStepState[] | undefined;
  readonly resumeAttempt?: number | undefined;
  readonly maxResumeAttempts?: number | undefined;
  readonly steps?: readonly SapPhasedProgressStep[] | undefined;
  readonly tone?: "default" | "info" | "success" | "warning" | "error" | undefined;
  readonly className?: string | undefined;
}

const MERGE_PHASE_STEPS: ReadonlyArray<{ readonly id: string; readonly label: string }> = [
  { id: "preflight", label: "Подготовка" },
  { id: "executing", label: "Запись" },
  { id: "activating", label: "Активация" },
  { id: "reconciling", label: "Валидация" },
];

function clampPct(value: number | undefined, completed: number, total: number): number {
  if (typeof value === "number" && Number.isFinite(value)) {
    return Math.min(100, Math.max(0, Math.round(value)));
  }
  if (total > 0) {
    return Math.min(100, Math.max(0, Math.round((completed / total) * 100)));
  }
  return 0;
}

function defaultPhaseLabel(
  phase: SapJobPhase | undefined,
  completed: number,
  total: number,
  resumeAttempt?: number,
  maxResumeAttempts?: number,
): string {
  const stepSuffix = total > 0 ? ` (${completed}/${total})` : "";
  switch (phase) {
    case "preflight":
      return `Подготовка${stepSuffix}`;
    case "executing":
      return `Запись в SAP${stepSuffix}`;
    case "activating":
      return `Активация${stepSuffix}`;
    case "reconciling":
      return "Валидация";
    case "resuming": {
      const attempt =
        resumeAttempt && maxResumeAttempts ? `попытка ${resumeAttempt}/${maxResumeAttempts}` : "";
      const parts = [total > 0 ? `${completed}/${total}` : "", attempt].filter(Boolean);
      return parts.length > 0
        ? `Продолжаем публикацию (${parts.join(" · ")})`
        : "Продолжаем публикацию…";
    }
    case "syncing_checkpoints":
      return "Синхронизация чекпоинтов";
    case "checkpoint_pending":
      return "Ожидание чекпоинта";
    case "checking_atc":
      return `Проверка ATC${stepSuffix}`;
    case "checking_syntax":
      return `Проверка синтаксиса${stepSuffix}`;
    case "preparing_commit":
      return "Подготовка коммита";
    default:
      return total > 0 ? `Публикация (${completed}/${total})` : "Выполняется…";
  }
}

function derivePhaseSteps(
  phase: SapJobPhase | undefined,
  state: SapJobStatus | undefined,
): readonly SapPhasedProgressStep[] {
  const phaseOrder = ["preflight", "executing", "activating", "reconciling"] as const;
  const activeIndex = (() => {
    if (state === "succeeded") return phaseOrder.length;
    switch (phase) {
      case "preflight":
        return 0;
      case "executing":
      case "resuming":
        return 1;
      case "activating":
        return 2;
      case "reconciling":
      case "syncing_checkpoints":
      case "checkpoint_pending":
        return 3;
      default:
        return 1;
    }
  })();

  return MERGE_PHASE_STEPS.map((step, index) => {
    if (index < activeIndex) return { ...step, state: "succeeded" };
    if (index === activeIndex) {
      return { ...step, state: state === "failed" ? "failed" : "running" };
    }
    return { ...step, state: "pending" };
  });
}

function resolveTone(
  explicitTone: SapPhasedProgressBarProps["tone"],
  phase: SapJobPhase | undefined,
  state: SapJobStatus | undefined,
): "default" | "info" | "success" | "warning" | "error" {
  if (explicitTone) return explicitTone;
  if (state === "failed") return "error";
  if (state === "succeeded") return "success";
  if (phase === "reconciling" || phase === "checkpoint_pending") return "info";
  return "default";
}

const COMPACT_TONE_CLASSES: Readonly<Record<string, string>> = {
  default: "text-info-foreground",
  info: "text-info-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  error: "text-error-foreground",
};

const BAR_FILL_CLASSES: Readonly<Record<string, string>> = {
  default: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
};

const STEP_TILE_CLASSES: Readonly<Record<SapPhasedProgressStep["state"], string>> = {
  succeeded: "border-success/32 bg-success/8 text-success-foreground dark:bg-success/16",
  running: "border-info/32 bg-info/8 text-foreground dark:bg-info/16",
  failed: "border-error/32 bg-error/8 text-error-foreground dark:bg-error/16",
  pending: "border-border/60 bg-background/60 text-muted-foreground",
};

/**
 * Unified 3-scale phased progress indicator for SAP background jobs (`compact`, `card`, `detail`).
 * Uses uniform 1px borders, semantic T3Code tokens, and the shared 750ms linear `.sap-spinner`.
 */
export function SapPhasedProgressBar({
  variant,
  job,
  phase: phaseProp,
  state: stateProp,
  label: labelProp,
  rightLabel,
  completedSteps: completedProp,
  totalSteps: totalProp,
  pct: pctProp,
  resumeAttempt: resumeAttemptProp,
  maxResumeAttempts: maxResumeAttemptsProp,
  steps: stepsProp,
  tone: toneProp,
  className,
}: SapPhasedProgressBarProps) {
  const phase = phaseProp ?? job?.phase;
  const state = stateProp ?? job?.state ?? "running";
  const completedSteps = completedProp ?? job?.completedSteps ?? 0;
  const totalSteps = totalProp ?? job?.totalSteps ?? 0;
  const resumeAttempt = resumeAttemptProp ?? job?.resumeAttempt;
  const maxResumeAttempts = maxResumeAttemptsProp ?? job?.maxResumeAttempts;
  const pct = clampPct(pctProp ?? job?.pct, completedSteps, totalSteps);
  const label =
    labelProp ||
    job?.label ||
    defaultPhaseLabel(phase, completedSteps, totalSteps, resumeAttempt, maxResumeAttempts);
  const tone = resolveTone(toneProp, phase, state);
  const isActive = state === "queued" || state === "running";

  if (variant === "compact") {
    return (
      <span
        aria-label={label}
        className={cn(
          "inline-flex min-w-0 items-center gap-1.5 text-xs font-medium leading-none tabular-nums",
          COMPACT_TONE_CLASSES[tone],
          className,
        )}
        data-phase={phase}
        data-slot="sap-phased-progress"
        data-variant="compact"
        role="status"
      >
        {isActive ? (
          <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 sap-spinner" />
        ) : state === "succeeded" ? (
          <CheckIcon aria-hidden className="size-3.5 shrink-0" />
        ) : state === "failed" ? (
          <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
        ) : null}
        <span className="truncate">{label}</span>
      </span>
    );
  }

  if (variant === "card") {
    return (
      <div
        aria-label={label}
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={pct}
        className={cn("flex min-w-0 flex-col gap-1.5", className)}
        data-phase={phase}
        data-slot="sap-phased-progress"
        data-variant="card"
        role="progressbar"
      >
        <div className="flex items-center justify-between gap-2 text-xs leading-tight">
          <span className="truncate text-muted-foreground">{label}</span>
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            {`${pct}%`}
          </span>
        </div>
        <div className="h-1 w-full overflow-hidden rounded-full bg-border/60">
          <div
            className={cn(
              "h-full rounded-full transition-[width] duration-200 ease-out",
              BAR_FILL_CLASSES[tone],
            )}
            style={{ width: `${Math.max(isActive ? 6 : 0, pct)}%` }}
          />
        </div>
      </div>
    );
  }

  const resolvedSteps = stepsProp ?? derivePhaseSteps(phase, state);

  return (
    <div
      aria-label={label}
      className={cn("flex min-w-0 flex-col gap-2", className)}
      data-phase={phase}
      data-slot="sap-phased-progress"
      data-variant="detail"
      role="status"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
          {isActive ? (
            <LoaderCircleIcon
              aria-hidden
              className={cn("size-4 shrink-0 sap-spinner", COMPACT_TONE_CLASSES[tone])}
            />
          ) : state === "succeeded" ? (
            <CheckIcon aria-hidden className="size-4 shrink-0 text-success-foreground" />
          ) : state === "failed" ? (
            <XCircleIcon aria-hidden className="size-4 shrink-0 text-error-foreground" />
          ) : null}
          <span className="truncate">{label}</span>
        </div>
        {rightLabel ? (
          <span className="shrink-0 text-2xs text-muted-foreground">{rightLabel}</span>
        ) : null}
      </div>

      <div
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={pct}
        className="h-1 w-full overflow-hidden rounded-full bg-border/60"
        role="progressbar"
      >
        <div
          className={cn(
            "h-full rounded-full transition-[width] duration-200 ease-out",
            BAR_FILL_CLASSES[tone],
          )}
          style={{ width: `${Math.max(isActive ? 6 : 0, pct)}%` }}
        />
      </div>

      {resolvedSteps.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-slot="sap-phased-progress-steps">
          {resolvedSteps.map((step) => (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-2xs font-medium leading-4",
                STEP_TILE_CLASSES[step.state],
              )}
              data-step-id={step.id}
              data-step-state={step.state}
              key={step.id}
            >
              {step.state === "succeeded" ? (
                <CheckIcon aria-hidden className="size-3 shrink-0" />
              ) : step.state === "running" ? (
                <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
              ) : step.state === "failed" ? (
                <XCircleIcon aria-hidden className="size-3 shrink-0" />
              ) : (
                <CircleIcon aria-hidden className="size-3 shrink-0 opacity-60" />
              )}
              <span>{step.label}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
