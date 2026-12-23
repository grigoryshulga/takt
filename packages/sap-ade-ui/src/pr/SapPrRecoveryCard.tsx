import { AlertTriangleIcon, CheckCircle2Icon, ClockIcon, HelpCircleIcon } from "lucide-react";
import type { SapPrRecoveryBlock } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  TRANSPORT_UNRESOLVED_HINT,
  isReconcileUnknownReason,
  isRecoveryRequiredReason,
  isTransportUnresolvedReason,
  resolveCtsBlockKind,
} from "./deriveRecoveryPresentation";
import { formatSapPrEnv } from "./sapPrFormatting";

export type SapPrRecoveryStepStatus = "recorded" | "remaining" | "conflict" | "unknown";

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
  readonly recordedCount?: number | undefined;
  readonly remainingCount?: number | undefined;
  readonly unknownCount?: number | undefined;
  readonly outcome?: string | undefined;
  readonly recoveryBlock?: SapPrRecoveryBlock | boolean | null | undefined;
  readonly pendingTransportCreate?: boolean | undefined;
  readonly transportHint?: string | undefined;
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
 * Shows source system, numbered recorded/remaining/conflict/unknown steps with uniform 1px borders,
 * and safe human-only actions. Hides blind resume whenever unknown steps or an active recovery
 * block are present. Zero sandbox controls.
 */
export function SapPrRecoveryCard({
  sourceSystem,
  environment,
  steps,
  conflictReason,
  recordedCount,
  remainingCount,
  unknownCount,
  outcome,
  recoveryBlock,
  pendingTransportCreate = false,
  transportHint,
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

  const activeBlock =
    recoveryBlock === true
      ? { active: true as const, reason: "pending_publication" as const }
      : recoveryBlock && typeof recoveryBlock === "object" && recoveryBlock.active === true
        ? recoveryBlock
        : null;
  const computedRecorded =
    recordedCount ??
    activeBlock?.recordedSteps ??
    steps.filter((step) => step.status === "recorded").length;
  const computedRemaining =
    remainingCount ??
    activeBlock?.remainingSteps ??
    steps.filter((step) => step.status === "remaining").length;
  const computedUnknown = Math.max(
    unknownCount ?? 0,
    activeBlock?.unknownSteps ?? 0,
    steps.filter((step) => step.status === "unknown").length,
  );
  const isTransportUnresolved =
    pendingTransportCreate ||
    activeBlock?.reason === "transport_unresolved" ||
    isTransportUnresolvedReason(conflictReason) ||
    isTransportUnresolvedReason(activeBlock?.errorCode);
  const ctsBlockKind =
    activeBlock?.reason === "cts_missing"
      ? "cts_missing"
      : activeBlock?.reason === "cts_unknown"
        ? "cts_unknown"
        : (resolveCtsBlockKind(conflictReason) ?? resolveCtsBlockKind(activeBlock?.errorCode));
  const hasUnknown =
    computedUnknown > 0 ||
    activeBlock?.reason === "unknown_mutation" ||
    outcome === "unknown" ||
    isReconcileUnknownReason(conflictReason) ||
    isReconcileUnknownReason(activeBlock?.errorCode);
  const hasRecoveryRequired =
    isRecoveryRequiredReason(conflictReason) || isRecoveryRequiredReason(activeBlock?.errorCode);
  const hasConflict =
    outcome === "conflict" ||
    activeBlock?.reason === "conflict" ||
    steps.some((step) => step.status === "conflict");
  const hasSafetyBlock =
    hasUnknown ||
    activeBlock !== null ||
    hasRecoveryRequired ||
    isTransportUnresolved ||
    ctsBlockKind !== null;
  const canResume =
    Boolean(onResume) &&
    !fatalUnsupported &&
    !hasSafetyBlock &&
    !hasConflict &&
    computedRemaining > 0;
  const effectiveHint =
    transportHint ?? (isTransportUnresolved ? TRANSPORT_UNRESOLVED_HINT : undefined);

  return (
    <SapCard className={cn("flex min-w-0 flex-col gap-2.5", className)} padding="sm" tone="default">
      <div
        className="flex min-w-0 flex-col gap-2.5"
        data-recovery-blocked={hasSafetyBlock ? "true" : "false"}
        data-slot="sap-pr-recovery-card"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-sm text-foreground">
            <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
            <span className="truncate">
              {isTransportUnresolved
                ? "Не удалось подтвердить создание транспорта"
                : ctsBlockKind === "cts_missing"
                  ? "Не подтверждено включение в транспорт CTS"
                  : ctsBlockKind === "cts_unknown"
                    ? "Статус транспорта CTS неизвестен"
                    : hasSafetyBlock
                      ? "Требуется сверка с SAP"
                      : hasConflict
                        ? "Конфликт публикации"
                        : "Сверка незавершённой операции"}
            </span>
          </div>
          <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          {hasSafetyBlock
            ? `Исходная система ${sourceSystem}. Автоповтор и продолжение скрыты до проверки состояния в SAP.`
            : `Исходная система ${sourceSystem}. Выполненные шаги не будут записаны повторно.`}
        </p>

        {computedUnknown > 0 ||
        (hasSafetyBlock && (computedRecorded > 0 || computedRemaining > 0)) ? (
          <div
            className="flex flex-wrap items-center gap-1.5 text-2xs tabular-nums"
            data-slot="sap-pr-recovery-counts"
          >
            {computedRecorded > 0 ? (
              <span className="rounded-sm border border-info/30 bg-info/8 px-2 py-0.5 text-info-foreground dark:bg-info/16">
                {`Записано: ${computedRecorded}`}
              </span>
            ) : null}
            {computedRemaining > 0 ? (
              <span className="rounded-sm border border-border/60 bg-background/70 px-2 py-0.5 text-muted-foreground">
                {`Осталось: ${computedRemaining}`}
              </span>
            ) : null}
            {computedUnknown > 0 ? (
              <span className="rounded-sm border border-warning/35 bg-warning/10 px-2 py-0.5 text-warning-foreground dark:bg-warning/18">
                {`Неизвестно: ${computedUnknown}`}
              </span>
            ) : null}
          </div>
        ) : null}

        {conflictReason ? (
          <p
            className="break-words text-xs text-warning-foreground"
            data-slot="sap-pr-recovery-conflict"
          >
            {conflictReason}
          </p>
        ) : null}

        {effectiveHint ? (
          <p className="break-words text-xs text-muted-foreground" data-slot="sap-pr-recovery-hint">
            {effectiveHint}
          </p>
        ) : null}

        {steps.length > 0 ? (
          <div className="flex flex-col gap-1.5" data-slot="sap-pr-recovery-steps" role="list">
            {steps.map((step, index) => {
              const isRecorded = step.status === "recorded";
              const isConflict = step.status === "conflict";
              const isUnknown = step.status === "unknown";
              return (
                <div
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-sm border px-2.5 py-1.5 text-xs",
                    isRecorded
                      ? "border-success/30 bg-success/8 text-success-foreground dark:bg-success/16"
                      : isConflict
                        ? "border-error/30 bg-error/8 text-error-foreground dark:bg-error/16"
                        : isUnknown
                          ? "border-warning/40 bg-warning/12 text-warning-foreground dark:bg-warning/20"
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
                    ) : isUnknown ? (
                      <HelpCircleIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-warning-foreground"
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
                    {isRecorded
                      ? "Выполнено"
                      : isConflict
                        ? "Конфликт"
                        : isUnknown
                          ? "Неизвестно"
                          : "Остаток"}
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
              variant={hasSafetyBlock || !canResume ? "default" : "outline"}
            >
              Сверить с SAP
            </SapButton>
          ) : null}

          {canResume ? (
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
