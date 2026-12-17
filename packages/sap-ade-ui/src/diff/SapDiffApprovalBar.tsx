import {
  ArrowRightIcon,
  CheckIcon,
  FileCode2Icon,
  FlaskConicalIcon,
  MessageSquareShareIcon,
  RefreshCwIcon,
  ScaleIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useState } from "react";
import { normalizeDiffEnvironmentTone, type DiffApproval } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import {
  formatStaleDiffMessage,
  type DiffGateDecision,
  type DiffProvenanceOutcome,
  type DiffProvenanceStatus,
} from "./useDiffProvenance";

export interface SapDiffApprovalBarProps {
  readonly approval: DiffApproval | null | undefined;
  readonly gate: DiffGateDecision;
  readonly message: string;
  readonly errorCode?: string | null | undefined;
  readonly decisionAction?: "approve" | "reject" | null | undefined;
  readonly outcome: DiffProvenanceOutcome | null;
  readonly status?: DiffProvenanceStatus | undefined;
  readonly busy: boolean;
  readonly progressPct?: number | undefined;
  readonly progressLabel?: string | undefined;
  readonly stale: boolean;
  readonly uncertain: boolean;
  readonly missing?: boolean | undefined;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly refreshBusy?: boolean | undefined;
  readonly onReconcile?: (() => void) | undefined;
  readonly reconcileBusy?: boolean | undefined;
  readonly onNotifyAgent?: (() => void) | undefined;
  readonly agentNotified?: boolean | undefined;
  readonly onRunUnit?: (() => void) | undefined;
  readonly unitBusy?: boolean | undefined;
  readonly onOpenPostDeploySource?: (() => void) | undefined;
  readonly sourceOpenBusy?: boolean | undefined;
  readonly onNextApproval?: (() => void) | undefined;
  readonly nextApprovalCount?: number | undefined;
  readonly nextApprovalBusy?: boolean | undefined;
}

export function SapDiffApprovalBar({
  approval,
  gate,
  message,
  errorCode,
  decisionAction,
  outcome,
  status,
  busy,
  progressPct,
  progressLabel,
  stale,
  uncertain,
  missing = false,
  onApprove,
  onReject,
  onRefresh,
  refreshBusy = false,
  onReconcile,
  reconcileBusy = false,
  onNotifyAgent,
  agentNotified = false,
  onRunUnit,
  unitBusy = false,
  onOpenPostDeploySource,
  sourceOpenBusy = false,
  onNextApproval,
  nextApprovalCount = 0,
  nextApprovalBusy = false,
}: SapDiffApprovalBarProps) {
  const tone = normalizeDiffEnvironmentTone(approval?.environmentTone);
  const prd = tone === "prd";
  const destructive = prd || Boolean(approval?.destructiveWarning);
  const errorSignal = busy
    ? null
    : outcome?.tone === "danger"
      ? `outcome:${outcome.message}`
      : status === "error" && message
        ? `status:${message}`
        : null;
  const [seenError, setSeenError] = useState<string | null>(null);
  const [wiggling, setWiggling] = useState(false);

  if (seenError !== errorSignal) {
    setSeenError(errorSignal);
    if (errorSignal !== null) setWiggling(true);
  }

  const progressTone =
    outcome?.tone === "success"
      ? "success"
      : outcome?.tone === "warning"
        ? "warning"
        : outcome?.tone === "danger" || status === "error" || uncertain
          ? "danger"
          : undefined;
  const liveBusy =
    busy ||
    reconcileBusy ||
    (progressPct !== undefined && outcome === null && status !== "error" && !uncertain);
  const barPct = liveBusy ? Math.max(12, Math.min(100, Math.round(progressPct ?? 66))) : 100;
  const showProgress = liveBusy || outcome !== null || status === "error" || uncertain;
  const isMethodApproval = approval?.kind === "method";
  const rawStatusText = progressLabel && liveBusy ? progressLabel : message;
  const statusText =
    stale && !missing && !uncertain && isMethodApproval
      ? formatStaleDiffMessage("method", rawStatusText)
      : rawStatusText;
  const isSettled = outcome !== null && status === "decided";
  const isApprovedSuccess = isSettled && outcome.tone === "success" && decisionAction !== "reject";
  const showPostActions =
    isSettled &&
    Boolean(
      onNotifyAgent ||
      (isApprovedSuccess &&
        (onRunUnit || onOpenPostDeploySource || (onNextApproval && nextApprovalCount > 0))),
    );
  const showErrorCodeBadge = Boolean(
    errorCode && (uncertain || status === "error" || outcome?.tone === "danger"),
  );
  const showStatusBadges =
    stale || uncertain || missing || showErrorCodeBadge || Boolean(approval?.syntaxSummary);

  return (
    <div
      className={cn(
        "surface-glass relative shrink-0 border-border/60 border-t bg-card/90 px-3.5 py-2.5 text-card-foreground",
        destructive && "border-t-2 border-t-error/70",
        wiggling && "sap-approval-wiggle motion-reduce:animate-none",
      )}
      data-destructive={Boolean(approval?.destructiveWarning)}
      data-slot="sap-diff-approval-bar"
      data-tone={tone}
      onAnimationEnd={() => setWiggling(false)}
    >
      {showProgress ? (
        <div
          aria-label="Ход подтверждения в SAP"
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={barPct}
          className="sap-progress-track absolute inset-x-0 top-0 h-0.5 overflow-hidden bg-border/60"
          role="progressbar"
        >
          <div
            className={cn(
              "sap-progress-fill h-full transition-[width] duration-200 ease-out motion-reduce:transition-none",
              progressTone === "success"
                ? "bg-success"
                : progressTone === "warning"
                  ? "bg-warning"
                  : progressTone === "danger"
                    ? "bg-error"
                    : destructive
                      ? "bg-error"
                      : "bg-primary",
            )}
            data-progress-tone={progressTone}
            style={{ width: `${barPct}%` }}
          />
        </div>
      ) : null}

      <div className="flex min-w-0 flex-col gap-2">
        {showStatusBadges ? (
          <div
            className="flex min-w-0 flex-wrap items-center gap-1.5"
            data-slot="sap-diff-approval-status"
          >
            {approval?.syntaxSummary ? (
              <span className="min-w-0 truncate text-2xs text-muted-foreground">
                {approval.syntaxSummary}
              </span>
            ) : null}
            {stale && !missing ? (
              <SapBadge size="sm" variant="warning">
                Устарело
              </SapBadge>
            ) : null}
            {missing ? (
              <SapBadge size="sm" variant="error">
                Нет на сервере
              </SapBadge>
            ) : null}
            {uncertain ? (
              <SapBadge size="sm" variant="error">
                Требуется сверка
              </SapBadge>
            ) : null}
            {showErrorCodeBadge ? (
              <SapBadge
                className="font-mono"
                data-slot="sap-diff-error-code"
                size="sm"
                variant="error"
              >
                {errorCode}
              </SapBadge>
            ) : null}
          </div>
        ) : null}

        {prd ? (
          <SapAlert size="compact" title="Целевая система PRD" tone="danger">
            Изменения будут записаны в продуктивную систему {approval?.systemLabel ?? ""}. Проверьте
            каждый файл и транспорт перед подтверждением.
          </SapAlert>
        ) : null}

        {approval?.destructiveWarning ? (
          <SapAlert size="compact" title="Опасное изменение" tone="warning">
            <span className="flex items-start gap-1.5">
              <ShieldAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{approval.destructiveWarning}</span>
            </span>
          </SapAlert>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            {!isSettled ? (
              <SapButton
                className="text-error-foreground hover:bg-error-surface/60 hover:text-error-foreground"
                disabled={!gate.canReject || busy || uncertain}
                onClick={onReject}
                size="sm"
                variant="ghost"
              >
                Отклонить
              </SapButton>
            ) : null}
            {outcome ? (
              <span
                aria-live="polite"
                className={cn(
                  "inline-flex min-w-0 items-center gap-1.5 font-medium text-xs",
                  outcome.tone === "success"
                    ? "text-success-foreground"
                    : outcome.tone === "warning"
                      ? "text-warning-foreground"
                      : "text-error-foreground",
                )}
              >
                {outcome.tone === "success" ? (
                  <span aria-hidden className="inline-flex shrink-0 text-success-foreground">
                    <svg className="size-4" fill="none" viewBox="0 0 16 16">
                      <path
                        className="sap-approval-swoosh motion-reduce:animate-none"
                        d="M3.2 8.4L6.5 11.6L12.8 4.8"
                        stroke="currentColor"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth="1.75"
                      />
                    </svg>
                  </span>
                ) : null}
                <span className="min-w-0 break-words">{outcome.message}</span>
              </span>
            ) : statusText ? (
              <p
                aria-live="polite"
                className={cn(
                  "min-w-0 break-words text-xs",
                  status === "error" || missing
                    ? "font-medium text-error-foreground"
                    : uncertain
                      ? "font-medium text-error-foreground"
                      : stale
                        ? "text-warning-foreground"
                        : "text-muted-foreground",
                )}
              >
                {statusText}
              </p>
            ) : null}
          </div>

          {!isSettled ? (
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              {uncertain && onReconcile ? (
                <SapButton
                  disabled={busy || reconcileBusy}
                  onClick={onReconcile}
                  pending={reconcileBusy}
                  pendingLabel="Сверяем…"
                  size="sm"
                  variant="default"
                >
                  <ScaleIcon aria-hidden className="size-3.5" />
                  Сверить с SAP и CTS
                </SapButton>
              ) : null}
              {stale && !missing && onRefresh && !uncertain && !isMethodApproval ? (
                <SapButton
                  disabled={busy || refreshBusy}
                  onClick={onRefresh}
                  pending={refreshBusy}
                  pendingLabel="Обновляем…"
                  size="sm"
                  variant="outline"
                >
                  <RefreshCwIcon aria-hidden className="size-3.5" />
                  Обновить снимок
                </SapButton>
              ) : null}
              {!uncertain ? (
                <SapButton
                  disabled={!gate.canApprove || busy || stale || missing}
                  onClick={onApprove}
                  pending={busy}
                  pendingLabel="Публикуем…"
                  size="sm"
                  variant={destructive ? "destructive" : "accent"}
                >
                  <CheckIcon aria-hidden className="size-3.5" />
                  Опубликовать в SAP
                </SapButton>
              ) : null}
            </div>
          ) : null}
        </div>

        {showPostActions ? (
          <div
            className="flex min-w-0 flex-wrap items-center justify-between gap-1.5 border-border/50 border-t pt-2"
            data-slot="sap-diff-post-actions"
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {isApprovedSuccess && onRunUnit ? (
                <SapButton
                  disabled={unitBusy}
                  onClick={onRunUnit}
                  pending={unitBusy}
                  pendingLabel="Запускаем…"
                  size="xs"
                  variant="outline"
                >
                  <FlaskConicalIcon aria-hidden className="size-3" />
                  Запустить ABAP Unit
                </SapButton>
              ) : null}
              {isApprovedSuccess && onOpenPostDeploySource ? (
                <SapButton
                  disabled={sourceOpenBusy}
                  onClick={onOpenPostDeploySource}
                  pending={sourceOpenBusy}
                  pendingLabel="Открываем…"
                  size="xs"
                  variant="outline"
                >
                  <FileCode2Icon aria-hidden className="size-3" />
                  Открыть исходник
                </SapButton>
              ) : null}
              {isApprovedSuccess && onNextApproval && nextApprovalCount > 0 ? (
                <SapButton
                  disabled={nextApprovalBusy}
                  onClick={onNextApproval}
                  pending={nextApprovalBusy}
                  pendingLabel="Открываем…"
                  size="xs"
                  variant="default"
                >
                  <span>
                    {nextApprovalCount > 1
                      ? `Следующая публикация (${nextApprovalCount}) →`
                      : "Следующая публикация →"}
                  </span>
                  <ArrowRightIcon aria-hidden className="size-3" />
                </SapButton>
              ) : null}
              {onNotifyAgent ? (
                <SapButton onClick={onNotifyAgent} size="xs" variant="ghost">
                  {agentNotified ? (
                    <>
                      <CheckIcon aria-hidden className="size-3" />
                      В чате
                    </>
                  ) : (
                    <>
                      <MessageSquareShareIcon aria-hidden className="size-3" />
                      Сообщить агенту →
                    </>
                  )}
                </SapButton>
              ) : null}
            </div>
          </div>
        ) : null}

        {!approval ? <p className="text-2xs text-muted-foreground">Только просмотр</p> : null}
      </div>
    </div>
  );
}
