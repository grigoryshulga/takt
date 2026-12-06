import { CheckCircle2Icon, ShieldAlertIcon } from "lucide-react";
import { useState } from "react";
import type { DiffApproval } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import type { DiffGateDecision, DiffProvenanceOutcome } from "./useDiffProvenance";

const kindLabels: Readonly<Record<DiffApproval["kind"], string>> = {
  method: "Метод класса",
  operation: "Операция SAP",
  source: "Исходный код",
};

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
  readonly busy: boolean;
  readonly stale: boolean;
  readonly uncertain: boolean;
  readonly onApprove: () => void;
  readonly onReject: () => void;
}

export function SapDiffApprovalBar({
  approval,
  gate,
  message,
  outcome,
  busy,
  stale,
  uncertain,
  onApprove,
  onReject,
}: SapDiffApprovalBarProps) {
  const [confirmReject, setConfirmReject] = useState(false);
  const tone = approval?.environmentTone ?? "neutral";
  const prd = tone === "prd";
  return (
    <SapCard className="shrink-0" padding="sm" tone={prd ? "danger" : "default"}>
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <SapBadge
            variant={
              prd ? "error" : tone === "qas" ? "warning" : tone === "dev" ? "success" : "outline"
            }
          >
            {toneLabels[tone]}
          </SapBadge>
          {approval ? <SapBadge variant="outline">{kindLabels[approval.kind]}</SapBadge> : null}
          <span className="min-w-0 flex-1 truncate font-medium text-sm">
            {approval?.systemLabel ?? "Подтверждение SAP"}
          </span>
          {stale ? <SapBadge variant="warning">Устарело</SapBadge> : null}
          {uncertain ? <SapBadge variant="error">Требуется сверка</SapBadge> : null}
        </div>

        {prd ? (
          <SapAlert title="Целевая система PRD" tone="danger">
            Изменения будут записаны в продуктивную систему {approval?.systemLabel ?? ""}. Проверьте
            каждый файл и транспорт перед подтверждением.
          </SapAlert>
        ) : null}

        {approval?.destructiveWarning ? (
          <SapAlert title="Опасное изменение" tone="warning">
            <span className="flex items-start gap-1.5">
              <ShieldAlertIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span>{approval.destructiveWarning}</span>
            </span>
          </SapAlert>
        ) : null}

        {approval ? (
          <SapKeyValue
            dense
            items={[
              { label: "Транспорт", mono: true, value: approval.transport || "-" },
              { label: "Синтаксис", value: approval.syntaxSummary ?? "-" },
            ]}
          />
        ) : null}

        {outcome ? (
          <SapAlert
            tone={
              outcome.tone === "success"
                ? "success"
                : outcome.tone === "warning"
                  ? "warning"
                  : "danger"
            }
          >
            {outcome.message}
          </SapAlert>
        ) : message ? (
          <p aria-live="polite" className="text-muted-foreground text-xs">
            {message}
          </p>
        ) : null}

        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <SapButton
            disabled={!gate.canApprove || busy}
            loading={busy}
            onClick={onApprove}
            size="sm"
            variant="default"
          >
            <CheckCircle2Icon aria-hidden />
            Подтвердить в SAP
          </SapButton>
          {confirmReject ? (
            <>
              <SapButton
                disabled={!gate.canReject || busy}
                onClick={() => {
                  setConfirmReject(false);
                  onReject();
                }}
                size="sm"
                variant="destructive"
              >
                Отклонить план
              </SapButton>
              <SapButton onClick={() => setConfirmReject(false)} size="sm" variant="ghost">
                Отмена
              </SapButton>
            </>
          ) : (
            <SapButton
              disabled={!gate.canReject || busy || uncertain}
              onClick={() => setConfirmReject(true)}
              size="sm"
              variant="destructive-outline"
            >
              Отклонить…
            </SapButton>
          )}
        </div>
        {!approval ? (
          <p className="text-muted-foreground text-2xs">
            Для этого снимка нет подтверждаемого действия. Изменения можно только просмотреть.
          </p>
        ) : null}
      </div>
    </SapCard>
  );
}
