import { PackageIcon, RefreshCwIcon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";
import type { DiffApproval } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import type {
  DiffGateDecision,
  DiffProvenanceOutcome,
  DiffProvenanceStatus,
} from "./useDiffProvenance";

const toneLabels: Readonly<Record<NonNullable<DiffApproval["environmentTone"]>, string>> = {
  dev: "DEV",
  qas: "QAS",
  prd: "PRD",
  neutral: "SAP",
};

export interface SapDiffApprovalBarProps {
  readonly approval: DiffApproval | null | undefined;
  readonly gate: DiffGateDecision;
  readonly message: string;
  readonly outcome: DiffProvenanceOutcome | null;
  readonly status?: DiffProvenanceStatus | undefined;
  readonly busy: boolean;
  readonly progressPct?: number | undefined;
  readonly progressLabel?: string | undefined;
  readonly stale: boolean;
  readonly uncertain: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly refreshBusy?: boolean | undefined;
}

export function SapDiffApprovalBar({
  approval,
  gate,
  message,
  outcome,
  status,
  busy,
  progressPct,
  progressLabel,
  stale,
  uncertain,
  onApprove,
  onReject,
  onRefresh,
  refreshBusy = false,
}: SapDiffApprovalBarProps) {
  const tone = approval?.environmentTone ?? "neutral";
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
        : outcome?.tone === "danger" || status === "error"
          ? "danger"
          : undefined;
  const liveBusy = busy || (progressPct !== undefined && outcome === null && status !== "error");
  const barPct = liveBusy ? Math.max(12, Math.min(100, Math.round(progressPct ?? 66))) : 100;
  const showProgress = liveBusy || outcome !== null || status === "error";
  const statusText = progressLabel && liveBusy ? progressLabel : message;

  return (
    <div
      className={cn(
        "surface-glass relative shrink-0 border-border/60 border-t bg-card/90 px-4 py-3 text-card-foreground",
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

      <div className="flex min-w-0 flex-col gap-2.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          {tone !== "neutral" ? (
            <SapBadge size="sm" variant={prd ? "error" : tone === "qas" ? "warning" : "success"}>
              {toneLabels[tone]}
            </SapBadge>
          ) : null}
          <span className="min-w-0 truncate font-semibold text-foreground text-sm tracking-tight">
            {approval?.systemLabel ?? "Подтверждение SAP"}
          </span>
          {approval?.transport ? (
            <SapBadge className="font-mono tabular-nums" size="sm" variant="outline">
              <PackageIcon aria-hidden />
              {approval.transport}
            </SapBadge>
          ) : null}
          {approval?.syntaxSummary ? (
            <span className="min-w-0 truncate text-2xs text-muted-foreground">
              {approval.syntaxSummary}
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-1">
            {stale ? (
              <SapBadge size="sm" variant="warning">
                Устарело
              </SapBadge>
            ) : null}
            {uncertain ? (
              <SapBadge size="sm" variant="error">
                Требуется сверка
              </SapBadge>
            ) : null}
          </span>
        </div>

        {prd ? (
          <SapAlert className="px-2.5 py-1.5 text-xs" title="Целевая система PRD" tone="danger">
            Изменения будут записаны в продуктивную систему {approval?.systemLabel ?? ""}. Проверьте
            каждый файл и транспорт перед подтверждением.
          </SapAlert>
        ) : null}

        {approval?.destructiveWarning ? (
          <SapAlert className="px-2.5 py-1.5 text-xs" title="Опасное изменение" tone="warning">
            <span className="flex items-start gap-1.5">
              <ShieldAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{approval.destructiveWarning}</span>
            </span>
          </SapAlert>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
            <SapButton
              disabled={!gate.canReject || busy || uncertain}
              onClick={onReject}
              size="sm"
              variant="ghost"
            >
              Отклонить
            </SapButton>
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
                  status === "error"
                    ? "font-medium text-error-foreground"
                    : uncertain || stale
                      ? "text-warning-foreground"
                      : "text-muted-foreground",
                )}
              >
                {statusText}
              </p>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {stale && onRefresh && !uncertain && status !== "decided" ? (
              <SapButton
                disabled={busy || refreshBusy}
                loading={refreshBusy}
                onClick={onRefresh}
                size="sm"
                variant="outline"
              >
                <RefreshCwIcon aria-hidden className="size-3.5" />
                Обновить снимок
              </SapButton>
            ) : null}
            <SapButton
              disabled={!gate.canApprove || busy}
              loading={busy}
              onClick={onApprove}
              size="sm"
              variant={destructive ? "destructive" : "default"}
            >
              Подтвердить в SAP
            </SapButton>
          </div>
        </div>

        {!approval ? <p className="text-2xs text-muted-foreground">Только просмотр</p> : null}
      </div>
    </div>
  );
}
