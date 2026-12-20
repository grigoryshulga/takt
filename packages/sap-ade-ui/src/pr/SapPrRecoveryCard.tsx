import { AlertTriangleIcon, CheckCircle2Icon, ClockIcon } from "lucide-react";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { formatSapPrEnv } from "./sapPrFormatting";

export type SapPrRecoveryStepStatus = "recorded" | "remaining" | "conflict";

export interface SapPrRecoveryStepItem {
  readonly id: string;
  readonly label: string;
  readonly status: SapPrRecoveryStepStatus;
}

export interface SapPrRecoveryCardProps {
  readonly sourceSystem: string;
  readonly environment: string;
  readonly steps: readonly SapPrRecoveryStepItem[];
  readonly conflictReason?: string | undefined;
  readonly remainingCount?: number | undefined;
  readonly fatalUnsupported?: boolean | undefined;
  readonly onReconcile?: (() => Promise<void> | void) | undefined;
  readonly onResume?: (() => Promise<void> | void) | undefined;
  readonly onAcceptSapState?: (() => Promise<void> | void) | undefined;
  readonly className?: string | undefined;
}

function makeEnvProfile(env: "DEV" | "TEST" | "PRD") {
  return {
    id: env.toLowerCase(),
    system: env,
    client: "",
    label: env,
  };
}

/**
 * Recovery card for incomplete/needs_attention SAP PR operations matching Figma frame `73` (left).
 * Shows source system, numbered recorded/remaining/conflict steps with uniform 1px borders,
 * and human-only actions (`Сверить с SAP`, `Продолжить остаток`, `Принять состояние SAP`).
 * Zero sandbox controls.
 */
export function SapPrRecoveryCard({
  sourceSystem,
  environment,
  steps,
  conflictReason,
  remainingCount,
  fatalUnsupported = false,
  onReconcile,
  onResume,
  onAcceptSapState,
  className,
}: SapPrRecoveryCardProps) {
  const env = formatSapPrEnv(environment);
  const reconcileAction = useAsyncAction(async () => {
    await onReconcile?.();
  });
  const resumeAction = useAsyncAction(async () => {
    await onResume?.();
  });
  const acceptAction = useAsyncAction(async () => {
    await onAcceptSapState?.();
  });

  const computedRemaining =
    remainingCount ?? steps.filter((step) => step.status === "remaining").length;

  return (
    <SapCard className={cn("flex min-w-0 flex-col gap-2.5", className)} padding="sm" tone="default">
      <div className="flex min-w-0 flex-col gap-2.5" data-slot="sap-pr-recovery-card">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-sm text-foreground">
            <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
            <span className="truncate">Сверка незавершённой операции</span>
          </div>
          <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          {`Исходная система ${sourceSystem}. Выполненные шаги не будут записаны повторно.`}
        </p>

        {conflictReason ? (
          <p className="text-xs text-warning-foreground" data-slot="sap-pr-recovery-conflict">
            {conflictReason}
          </p>
        ) : null}

        {steps.length > 0 ? (
          <div className="flex flex-col gap-1.5" data-slot="sap-pr-recovery-steps" role="list">
            {steps.map((step, index) => {
              const isRecorded = step.status === "recorded";
              const isConflict = step.status === "conflict";
              return (
                <div
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-sm border px-2.5 py-1.5 text-xs",
                    isRecorded
                      ? "border-success/30 bg-success/8 text-success-foreground dark:bg-success/16"
                      : isConflict
                        ? "border-error/30 bg-error/8 text-error-foreground dark:bg-error/16"
                        : "border-warning/30 bg-warning/8 text-warning-foreground dark:bg-warning/16",
                  )}
                  data-step-status={step.status}
                  key={step.id}
                  role="listitem"
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-foreground">
                    {isRecorded ? (
                      <CheckCircle2Icon
                        aria-hidden
                        className="size-3.5 shrink-0 text-success-foreground"
                      />
                    ) : isConflict ? (
                      <AlertTriangleIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-error-foreground"
                      />
                    ) : (
                      <ClockIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-warning-foreground"
                      />
                    )}
                    <span className="truncate">{`${index + 1}. ${step.label}`}</span>
                  </div>
                  <span className="shrink-0 font-medium text-2xs">
                    {isRecorded ? "Выполнено" : isConflict ? "Конфликт" : "Остаток"}
                  </span>
                </div>
              );
            })}
          </div>
        ) : null}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {onReconcile ? (
            <SapButton
              actionStatus={reconcileAction.status}
              data-slot="sap-pr-recovery-reconcile"
              onClick={() => void reconcileAction.run()}
              pending={reconcileAction.pending}
              pendingLabel="Сверяем…"
              size="compact"
              variant="outline"
            >
              Сверить с SAP
            </SapButton>
          ) : null}

          {onResume && !fatalUnsupported && computedRemaining > 0 ? (
            <SapButton
              actionStatus={resumeAction.status}
              data-slot="sap-pr-recovery-resume"
              onClick={() => void resumeAction.run()}
              pending={resumeAction.pending}
              pendingLabel="Доливаем…"
              size="compact"
              variant="default"
            >
              Продолжить остаток
            </SapButton>
          ) : null}

          {onAcceptSapState ? (
            <SapButton
              actionStatus={acceptAction.status}
              data-slot="sap-pr-recovery-accept"
              onClick={() => void acceptAction.run()}
              pending={acceptAction.pending}
              pendingLabel="Принимаем…"
              size="compact"
              variant="outline"
            >
              Принять состояние SAP
            </SapButton>
          ) : null}
        </div>
      </div>
    </SapCard>
  );
}
