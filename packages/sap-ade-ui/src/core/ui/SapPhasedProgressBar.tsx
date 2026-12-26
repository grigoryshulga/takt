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

const MERGE_STEPS = [
  { id: "preflight", label: "Подготовка" },
  { id: "executing", label: "Запись" },
  { id: "activating", label: "Активация" },
  { id: "reconciling", label: "Валидация" },
] as const;
const PHASE_IDX: Readonly<Record<string, number>> = {
  preflight: 0,
  executing: 1,
  resuming: 1,
  activating: 2,
  reconciling: 3,
  syncing_checkpoints: 3,
  checkpoint_pending: 3,
};
const COMPACT_CLS: Readonly<Record<string, string>> = {
  default: "text-info-foreground",
  info: "text-info-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
  error: "text-error-foreground",
};
const FILL_CLS: Readonly<Record<string, string>> = {
  default: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
};
const TILE_CLS: Readonly<Record<SapPhasedProgressStep["state"], string>> = {
  succeeded: "border-success/32 bg-success/8 text-success-foreground dark:bg-success/16",
  running: "border-info/32 bg-info/8 text-foreground dark:bg-info/16",
  failed: "border-error/32 bg-error/8 text-error-foreground dark:bg-error/16",
  pending: "border-border/60 bg-background/60 text-muted-foreground",
};

const clampPct = (v: number | undefined, done: number, total: number): number =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(100, Math.max(0, Math.round(v)))
    : total > 0
      ? Math.min(100, Math.max(0, Math.round((done / total) * 100)))
      : 0;

function defaultPhaseLabel(
  phase: SapJobPhase | undefined,
  done: number,
  total: number,
  ra?: number,
  maxRa?: number,
): string {
  const sfx = total > 0 ? ` (${done}/${total})` : "";
  if (phase === "resuming") {
    const parts = [
      total > 0 ? `${done}/${total}` : "",
      ra && maxRa ? `попытка ${ra}/${maxRa}` : "",
    ].filter(Boolean);
    return parts.length ? `Продолжаем публикацию (${parts.join(" · ")})` : "Продолжаем публикацию…";
  }
  const map: Readonly<Record<string, string>> = {
    preflight: `Подготовка${sfx}`,
    executing: `Запись в SAP${sfx}`,
    activating: `Активация${sfx}`,
    reconciling: "Валидация",
    syncing_checkpoints: "Синхронизация чекпоинтов",
    checkpoint_pending: "Ожидание чекпоинта",
    checking_atc: `Проверка ATC${sfx}`,
    checking_syntax: `Проверка синтаксиса${sfx}`,
    preparing_commit: "Подготовка коммита",
  };
  return (
    (phase ? map[phase] : undefined) ??
    (total > 0 ? `Публикация (${done}/${total})` : "Выполняется…")
  );
}

function derivePhaseSteps(
  phase: SapJobPhase | undefined,
  state: SapJobStatus | undefined,
): readonly SapPhasedProgressStep[] {
  const idx = state === "succeeded" ? MERGE_STEPS.length : phase ? (PHASE_IDX[phase] ?? 1) : 1;
  return MERGE_STEPS.map((s, i) => ({
    ...s,
    state:
      i < idx ? "succeeded" : i === idx ? (state === "failed" ? "failed" : "running") : "pending",
  }));
}

export function SapPhasedProgressBar({
  variant,
  job,
  phase: phaseP,
  state: stateP,
  label: labelP,
  rightLabel,
  completedSteps: doneP,
  totalSteps: totalP,
  pct: pctP,
  resumeAttempt: raP,
  maxResumeAttempts: maxRaP,
  steps: stepsP,
  tone: toneP,
  className,
}: SapPhasedProgressBarProps) {
  const phase = phaseP ?? job?.phase;
  const state = stateP ?? job?.state ?? "running";
  const done = doneP ?? job?.completedSteps ?? 0;
  const total = totalP ?? job?.totalSteps ?? 0;
  const pct = clampPct(pctP ?? job?.pct, done, total);
  const label =
    labelP ||
    job?.label ||
    defaultPhaseLabel(
      phase,
      done,
      total,
      raP ?? job?.resumeAttempt,
      maxRaP ?? job?.maxResumeAttempts,
    );
  const tone =
    toneP ??
    (state === "failed"
      ? "error"
      : state === "succeeded"
        ? "success"
        : phase === "reconciling" || phase === "checkpoint_pending"
          ? "info"
          : "default");
  const active = state === "queued" || state === "running";
  const track = (
    <div
      aria-valuemax={100}
      aria-valuemin={0}
      aria-valuenow={pct}
      className="h-1 w-full overflow-hidden rounded-full bg-border/60"
      role={variant === "detail" ? "progressbar" : undefined}
    >
      <div
        className={cn(
          "h-full rounded-full transition-[width] duration-200 ease-out",
          FILL_CLS[tone],
        )}
        style={{ width: `${Math.max(active ? 6 : 0, pct)}%` }}
      />
    </div>
  );

  if (variant === "compact") {
    return (
      <span
        aria-label={label}
        className={cn(
          "inline-flex min-w-0 items-center gap-1.5 text-xs font-medium leading-none tabular-nums",
          COMPACT_CLS[tone],
          className,
        )}
        data-phase={phase}
        data-slot="sap-phased-progress"
        data-variant="compact"
        role="status"
      >
        {active ? (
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
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">{`${pct}%`}</span>
        </div>
        {track}
      </div>
    );
  }

  const steps = stepsP ?? derivePhaseSteps(phase, state);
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
          {active ? (
            <LoaderCircleIcon
              aria-hidden
              className={cn("size-4 shrink-0 sap-spinner", COMPACT_CLS[tone])}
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
      {track}
      {steps.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" data-slot="sap-phased-progress-steps">
          {steps.map((s) => (
            <span
              className={cn(
                "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-2xs font-medium leading-4",
                TILE_CLS[s.state],
              )}
              data-step-id={s.id}
              data-step-state={s.state}
              key={s.id}
            >
              {s.state === "succeeded" ? (
                <CheckIcon aria-hidden className="size-3 shrink-0" />
              ) : s.state === "running" ? (
                <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
              ) : s.state === "failed" ? (
                <XCircleIcon aria-hidden className="size-3 shrink-0" />
              ) : (
                <CircleIcon aria-hidden className="size-3 shrink-0 opacity-60" />
              )}
              <span>{s.label}</span>
            </span>
          ))}
        </div>
      ) : null}
    </div>
  );
}
