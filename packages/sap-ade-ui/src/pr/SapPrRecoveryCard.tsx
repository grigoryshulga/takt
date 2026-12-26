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
import { makeCanonicalEnvProfile } from "./sapPrFormatting";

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

const STEP_STYLE: Record<
  SapPrRecoveryStepStatus,
  { cls: string; label: string; Icon: typeof ClockIcon; iconCls: string }
> = {
  recorded: {
    cls: "border-success/30 bg-success/8 text-success-foreground dark:bg-success/16",
    label: "Выполнено",
    Icon: CheckCircle2Icon,
    iconCls: "text-success-foreground",
  },
  conflict: {
    cls: "border-error/30 bg-error/8 text-error-foreground dark:bg-error/16",
    label: "Конфликт",
    Icon: AlertTriangleIcon,
    iconCls: "text-error-foreground",
  },
  unknown: {
    cls: "border-warning/40 bg-warning/12 text-warning-foreground dark:bg-warning/20",
    label: "Неизвестно",
    Icon: HelpCircleIcon,
    iconCls: "text-warning-foreground",
  },
  remaining: {
    cls: "border-warning/30 bg-warning/8 text-warning-foreground dark:bg-warning/16",
    label: "Остаток",
    Icon: ClockIcon,
    iconCls: "text-warning-foreground",
  },
};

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
  const reconcileAction = useAsyncAction(async () => void (await onReconcile?.()));
  const resumeAction = useAsyncAction(async () => void (await onResume?.()));
  const acceptAction = useAsyncAction(async () => void (await onAcceptSapState?.()));

  const activeBlock: SapPrRecoveryBlock | null =
    recoveryBlock === true
      ? { active: true, reason: "pending_publication" }
      : recoveryBlock && typeof recoveryBlock === "object" && recoveryBlock.active === true
        ? recoveryBlock
        : null;
  const recCount =
    recordedCount ??
    activeBlock?.recordedSteps ??
    steps.filter((s) => s.status === "recorded").length;
  const remCount =
    remainingCount ??
    activeBlock?.remainingSteps ??
    steps.filter((s) => s.status === "remaining").length;
  const unkCount = Math.max(
    unknownCount ?? 0,
    activeBlock?.unknownSteps ?? 0,
    steps.filter((s) => s.status === "unknown").length,
  );

  const isTransportUnresolved =
    pendingTransportCreate ||
    activeBlock?.reason === "transport_unresolved" ||
    isTransportUnresolvedReason(conflictReason) ||
    isTransportUnresolvedReason(activeBlock?.errorCode);
  const ctsKind =
    activeBlock?.reason === "cts_missing" || activeBlock?.reason === "cts_unknown"
      ? activeBlock.reason
      : (resolveCtsBlockKind(conflictReason) ?? resolveCtsBlockKind(activeBlock?.errorCode));
  const hasUnknown =
    unkCount > 0 ||
    activeBlock?.reason === "unknown_mutation" ||
    outcome === "unknown" ||
    isReconcileUnknownReason(conflictReason) ||
    isReconcileUnknownReason(activeBlock?.errorCode);
  const hasConflict =
    outcome === "conflict" ||
    activeBlock?.reason === "conflict" ||
    steps.some((s) => s.status === "conflict");
  const hasSafetyBlock =
    hasUnknown ||
    activeBlock !== null ||
    isRecoveryRequiredReason(conflictReason) ||
    isTransportUnresolved ||
    ctsKind !== null;
  const canResume =
    Boolean(onResume) && !fatalUnsupported && !hasSafetyBlock && !hasConflict && remCount > 0;
  const hint = transportHint ?? (isTransportUnresolved ? TRANSPORT_UNRESOLVED_HINT : undefined);

  const heading = isTransportUnresolved
    ? "Не удалось подтвердить создание транспорта"
    : ctsKind === "cts_missing"
      ? "Не подтверждено включение в транспорт CTS"
      : ctsKind === "cts_unknown"
        ? "Статус транспорта CTS неизвестен"
        : hasSafetyBlock
          ? "Требуется сверка с SAP"
          : hasConflict
            ? "Конфликт публикации"
            : "Сверка незавершённой операции";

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
            <span className="truncate">{heading}</span>
          </div>
          <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(environment)} />
        </div>

        <p className="text-xs text-muted-foreground leading-relaxed">
          {hasSafetyBlock
            ? `Исходная система ${sourceSystem}. Автоповтор и продолжение скрыты до проверки состояния в SAP.`
            : `Исходная система ${sourceSystem}. Выполненные шаги не будут записаны повторно.`}
        </p>

        {(unkCount > 0 || (hasSafetyBlock && (recCount > 0 || remCount > 0))) && (
          <div
            className="flex flex-wrap items-center gap-1.5 text-2xs tabular-nums"
            data-slot="sap-pr-recovery-counts"
          >
            {recCount > 0 && (
              <span className="rounded-sm border border-info/30 bg-info/8 px-2 py-0.5 text-info-foreground dark:bg-info/16">{`Записано: ${recCount}`}</span>
            )}
            {remCount > 0 && (
              <span className="rounded-sm border border-border/60 bg-background/70 px-2 py-0.5 text-muted-foreground">{`Осталось: ${remCount}`}</span>
            )}
            {unkCount > 0 && (
              <span className="rounded-sm border border-warning/35 bg-warning/10 px-2 py-0.5 text-warning-foreground dark:bg-warning/18">{`Неизвестно: ${unkCount}`}</span>
            )}
          </div>
        )}

        {conflictReason && (
          <p
            className="break-words text-xs text-warning-foreground"
            data-slot="sap-pr-recovery-conflict"
          >
            {conflictReason}
          </p>
        )}
        {hint && (
          <p className="break-words text-xs text-muted-foreground" data-slot="sap-pr-recovery-hint">
            {hint}
          </p>
        )}

        {steps.length > 0 && (
          <div className="flex flex-col gap-1.5" data-slot="sap-pr-recovery-steps" role="list">
            {steps.map((step, i) => {
              const st = STEP_STYLE[step.status];
              return (
                <div
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-sm border px-2.5 py-1.5 text-xs",
                    st.cls,
                  )}
                  data-step-status={step.status}
                  key={step.id}
                  role="listitem"
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-foreground">
                    <st.Icon aria-hidden className={cn("size-3.5 shrink-0", st.iconCls)} />
                    <span className="truncate">{`${i + 1}. ${step.label}`}</span>
                  </div>
                  <span className="shrink-0 font-medium text-2xs">{st.label}</span>
                </div>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {onReconcile && (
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
          )}
          {canResume && (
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
          )}
          {onAcceptSapState && (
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
          )}
        </div>
      </div>
    </SapCard>
  );
}
