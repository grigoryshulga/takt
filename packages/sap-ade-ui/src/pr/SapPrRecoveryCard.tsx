import { AlertTriangleIcon, CheckCircle2Icon, ClockIcon, HelpCircleIcon } from "lucide-react";
import type { SapPrRecoveryBlock } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapCard } from "../core/ui/SapCard";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import {
  TRANSPORT_UNRESOLVED_HINT,
  isReconcileUnknownReason,
  isRecoveryRequiredReason,
  isTransportUnresolvedReason,
  resolveCtsBlockKind,
  resolveLinearRecoveryCopy,
} from "./deriveRecoveryPresentation";
import { PrActionBtn } from "./prUiPrimitives";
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
  readonly onFixWithAgent?: (() => Promise<void> | void) | undefined;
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
  onFixWithAgent,
  className,
}: SapPrRecoveryCardProps) {
  const blk: SapPrRecoveryBlock | null =
    recoveryBlock === true
      ? { active: true, reason: "pending_publication" }
      : recoveryBlock && typeof recoveryBlock === "object" && recoveryBlock.active === true
        ? recoveryBlock
        : null;
  const countOf = (st: SapPrRecoveryStepStatus) => steps.filter((s) => s.status === st).length;
  const rec = recordedCount ?? blk?.recordedSteps ?? countOf("recorded");
  const rem = remainingCount ?? blk?.remainingSteps ?? countOf("remaining");
  const unk = Math.max(unknownCount ?? 0, blk?.unknownSteps ?? 0, countOf("unknown"));
  const reasons = [conflictReason, blk?.errorCode];
  const isTrUnres =
    pendingTransportCreate ||
    blk?.reason === "transport_unresolved" ||
    reasons.some(isTransportUnresolvedReason);
  const cts =
    blk?.reason === "cts_missing" || blk?.reason === "cts_unknown"
      ? blk.reason
      : (resolveCtsBlockKind(conflictReason) ?? resolveCtsBlockKind(blk?.errorCode));
  const hasUnknown =
    unk > 0 ||
    blk?.reason === "unknown_mutation" ||
    outcome === "unknown" ||
    reasons.some(isReconcileUnknownReason);
  const hasConflict =
    outcome === "conflict" ||
    blk?.reason === "conflict" ||
    steps.some((s) => s.status === "conflict");
  const isConfirmedPartialBlock =
    blk !== null &&
    blk.reason === "partial_write" &&
    !hasUnknown &&
    !hasConflict &&
    !isTrUnres &&
    cts === null &&
    !isRecoveryRequiredReason(conflictReason);
  const blocked =
    hasUnknown ||
    (blk !== null && !isConfirmedPartialBlock) ||
    isRecoveryRequiredReason(conflictReason) ||
    isTrUnres ||
    cts !== null;
  const canResume = Boolean(onResume) && !fatalUnsupported && !blocked && !hasConflict && rem > 0;
  const hint = transportHint ?? (isTrUnres ? TRANSPORT_UNRESOLVED_HINT : undefined);
  const linear = resolveLinearRecoveryCopy({
    recordedCount: rec,
    remainingCount: rem,
    unknownCount: unk,
    hasSafetyBlock: blocked,
  });
  const heading = isTrUnres
    ? "Не удалось подтвердить создание транспорта"
    : cts === "cts_missing"
      ? "Не подтверждено включение в транспорт CTS"
      : cts === "cts_unknown"
        ? "Статус транспорта CTS неизвестен"
        : blocked
          ? "Требуется сверка с SAP"
          : hasConflict
            ? "Конфликт публикации"
            : linear.allStepsRecorded
              ? "Все шаги записаны в SAP"
              : linear.zeroStepsRecorded
                ? "В SAP ничего не записано"
                : "Публикация остановлена";
  const summaryLine = blocked
    ? `Исходная система ${sourceSystem}. Автоповтор и продолжение скрыты до проверки состояния в SAP.`
    : linear.allStepsRecorded
      ? `${linear.factLine} (${sourceSystem}).`
      : linear.zeroStepsRecorded
        ? `В SAP ничего не записано (${sourceSystem}). Можно вернуть PR в правку или повторить публикацию.`
        : `${linear.factLine} (${sourceSystem}). Уже записанные шаги не будут повторены.`;

  return (
    <SapCard className={cn("flex min-w-0 flex-col gap-2.5", className)} padding="sm" tone="default">
      <div
        className="flex min-w-0 flex-col gap-2.5"
        data-recovery-blocked={blocked ? "true" : "false"}
        data-slot="sap-pr-recovery-card"
      >
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 font-semibold text-sm text-foreground">
            <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />
            <span className="truncate">{heading}</span>
          </div>
          <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(environment)} />
        </div>
        <p className="text-xs text-muted-foreground leading-relaxed tabular-nums">{summaryLine}</p>
        {(unk > 0 || (blocked && (rec > 0 || rem > 0))) && (
          <div
            className="flex flex-wrap items-center gap-1.5 text-2xs tabular-nums"
            data-slot="sap-pr-recovery-counts"
          >
            {rec > 0 && (
              <span className="rounded-sm border border-info/30 bg-info/8 px-2 py-0.5 text-info-foreground dark:bg-info/16">{`Записано: ${rec}`}</span>
            )}
            {rem > 0 && (
              <span className="rounded-sm border border-border/60 bg-background/70 px-2 py-0.5 text-muted-foreground">{`Осталось: ${rem}`}</span>
            )}
            {unk > 0 && (
              <span className="rounded-sm border border-warning/35 bg-warning/10 px-2 py-0.5 text-warning-foreground dark:bg-warning/18">{`Неизвестно: ${unk}`}</span>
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
            {steps.map((s, i) => {
              const st = STEP_STYLE[s.status];
              return (
                <div
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 rounded-sm border px-2.5 py-1.5 text-xs",
                    st.cls,
                  )}
                  data-step-status={s.status}
                  key={s.id}
                  role="listitem"
                >
                  <div className="flex min-w-0 items-center gap-1.5 text-foreground">
                    <st.Icon aria-hidden className={cn("size-3.5 shrink-0", st.iconCls)} />
                    <span className="truncate">{`${i + 1}. ${s.label}`}</span>
                  </div>
                  <span className="shrink-0 font-medium text-2xs">{st.label}</span>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 pt-0.5">
          {blocked ? (
            onReconcile && (
              <PrActionBtn
                dataSlot="sap-pr-recovery-reconcile"
                label="Сверить с SAP"
                onRun={onReconcile}
                pendingLabel="Сверяем…"
                variant="default"
              />
            )
          ) : (
            <>
              {hasConflict && onReconcile && (
                <PrActionBtn
                  dataSlot="sap-pr-recovery-reconcile"
                  label="Сверить с SAP"
                  onRun={onReconcile}
                  pendingLabel="Сверяем…"
                  variant="default"
                />
              )}
              {canResume && linear.resumeLabel && (
                <PrActionBtn
                  dataSlot="sap-pr-recovery-resume"
                  label={linear.resumeLabel}
                  onRun={onResume!}
                  pendingLabel={linear.resumePendingLabel}
                  variant="default"
                />
              )}
              {!canResume && fatalUnsupported && onFixWithAgent && (
                <PrActionBtn
                  dataSlot="sap-pr-recovery-fix"
                  label="Исправить с агентом"
                  onRun={onFixWithAgent}
                  pendingLabel="Отправка…"
                  variant="default"
                />
              )}
              {onAcceptSapState && linear.acceptLabel && (
                <PrActionBtn
                  dataSlot="sap-pr-recovery-accept"
                  label={linear.acceptLabel}
                  onRun={onAcceptSapState}
                  pendingLabel={linear.acceptPendingLabel}
                  variant={
                    linear.allStepsRecorded || (!canResume && !hasConflict && !fatalUnsupported)
                      ? "default"
                      : "outline"
                  }
                />
              )}
              {!hasConflict && onReconcile && (
                <PrActionBtn
                  dataSlot="sap-pr-recovery-reconcile"
                  label="Перепроверить SAP"
                  onRun={onReconcile}
                  pendingLabel="Сверяем…"
                  variant="ghost"
                />
              )}
            </>
          )}
        </div>
      </div>
    </SapCard>
  );
}
