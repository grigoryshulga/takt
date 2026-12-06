import type { AgentReview, TargetProfile } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSelect } from "../core/ui/SapSelect";
import type { SapTransportDetails } from "../core/sapRpcTypes";
import { MrApprovalCard } from "./MrApprovalCard";
import { agentPrepareGate } from "./worktreeHelpers";

export interface AgentReviewCardProps {
  readonly review: AgentReview;
  readonly profile: TargetProfile;
  readonly transports: readonly SapTransportDetails[];
  readonly chosenTransport: string;
  readonly pending: boolean;
  readonly rejecting: boolean;
  readonly prepared: boolean;
  readonly canSubmit: boolean;
  readonly reason: string;
  onChooseTransport(number: string): void;
  onPrepare(): void;
  onOpenDiff(): void;
  onSubmit(): void;
  onReconcile(): void;
  onDismiss(): void;
  onCancelReject(): void;
}

export function AgentReviewCard({
  review,
  profile,
  transports,
  chosenTransport,
  pending,
  rejecting,
  prepared,
  canSubmit,
  reason,
  onChooseTransport,
  onPrepare,
  onOpenDiff,
  onSubmit,
  onReconcile,
  onDismiss,
  onCancelReject,
}: AgentReviewCardProps) {
  const gate = agentPrepareGate(chosenTransport, transports);
  return (
    <MrApprovalCard
      actions={
        <>
          {rejecting ? (
            <>
              <SapButton disabled={pending} onClick={onDismiss} size="xs" variant="destructive">
                Отклонить предложение
              </SapButton>
              <SapButton onClick={onCancelReject} size="xs" variant="ghost">
                Отмена
              </SapButton>
            </>
          ) : (
            <>
              <SapButton
                disabled={pending}
                onClick={onDismiss}
                size="xs"
                variant="destructive-outline"
              >
                Отклонить
              </SapButton>
              {review.state === "pending" ? (
                prepared ? (
                  <>
                    <SapButton disabled={pending} onClick={onOpenDiff} size="xs" variant="outline">
                      Открыть Diff SAP
                    </SapButton>
                    <SapButton disabled={pending || !canSubmit} onClick={onSubmit} size="xs">
                      Подтвердить в SAP
                    </SapButton>
                    <SapButton disabled={pending} onClick={onReconcile} size="xs" variant="ghost">
                      Сверить
                    </SapButton>
                  </>
                ) : (
                  <SapButton disabled={pending || !gate.canPrepare} onClick={onPrepare} size="xs">
                    Проверить и открыть Diff SAP
                  </SapButton>
                )
              ) : (
                <SapButton disabled={pending} onClick={onReconcile} size="xs" variant="outline">
                  Сверить с SAP и CTS
                </SapButton>
              )}
            </>
          )}
        </>
      }
      description={review.description ?? "Агент подготовил изменение метода SAP."}
      meta={[
        {
          label: "Объект",
          value: review.target
            ? `${review.target.type} ${review.target.name}`
            : "Класс из предложения",
        },
        ...(review.transport ? [{ label: "Запрос CTS", value: review.transport, mono: true }] : []),
      ]}
      profile={profile}
      showTarget
      state={review.state}
      title={review.title?.trim() || "Предложение агента"}
    >
      {!prepared && review.state === "pending" ? (
        transports.length ? (
          <>
            <SapSelect
              ariaLabel="Запрос для предложения"
              disabled={pending}
              onValueChange={onChooseTransport}
              options={transports.map((transport) => ({
                value: transport.number,
                label: transport.text
                  ? `${transport.number} · ${transport.text}`
                  : transport.number,
              }))}
              placeholder="Выберите запрос"
              value={chosenTransport}
            />
            {!gate.canPrepare ? <SapAlert tone="warning">{gate.reason}</SapAlert> : null}
          </>
        ) : (
          <SapAlert tone="warning">{gate.reason}</SapAlert>
        )
      ) : null}
      {prepared && !canSubmit ? <SapAlert tone="warning">{reason}</SapAlert> : null}
    </MrApprovalCard>
  );
}
