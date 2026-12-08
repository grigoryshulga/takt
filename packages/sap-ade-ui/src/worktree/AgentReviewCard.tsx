import type { AgentReview, TargetProfile } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSelect } from "../core/ui/SapSelect";
import type { SapOperationProgressEvent, SapTransportDetails } from "../core/sapRpcTypes";
import { MrApprovalCard } from "./MrApprovalCard";
import { agentPrepareGate, isPrdProfile } from "./worktreeHelpers";

export interface AgentReviewCardProps {
  readonly review: AgentReview;
  readonly profile: TargetProfile;
  readonly transports: readonly SapTransportDetails[];
  readonly chosenTransport: string;
  readonly pending: boolean;
  readonly submitting?: boolean | undefined;
  readonly progress?: SapOperationProgressEvent | undefined;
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
  onOpenTransport?(number: string): void;
}

export function AgentReviewCard({
  review,
  profile,
  transports,
  chosenTransport,
  pending,
  submitting = false,
  progress,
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
  onOpenTransport,
}: AgentReviewCardProps) {
  const gate = agentPrepareGate(chosenTransport, transports);
  const prd = isPrdProfile(profile);
  const mismatched =
    review.profile &&
    (review.profile.system !== profile.system || review.profile.client !== profile.client)
      ? review.profile
      : null;
  const showTarget = prd || Boolean(mismatched);
  const activeTransport = review.transport ?? (prepared ? chosenTransport : "");
  const targetLabel = review.target ? `${review.target.type} ${review.target.name}` : "";

  return (
    <MrApprovalCard
      actions={
        <>
          {rejecting ? (
            <>
              <SapButton className="mr-auto" onClick={onCancelReject} size="sm" variant="ghost">
                Отмена
              </SapButton>
              <SapButton disabled={pending} onClick={onDismiss} size="sm" variant="destructive">
                Отклонить предложение
              </SapButton>
            </>
          ) : (
            <>
              <SapButton
                className="mr-auto"
                disabled={pending}
                onClick={onDismiss}
                size="sm"
                variant="ghost"
              >
                Отклонить
              </SapButton>
              {review.state === "pending" ? (
                prepared ? (
                  <div className="flex items-center gap-2">
                    <SapButton disabled={pending} onClick={onReconcile} size="sm" variant="ghost">
                      Сверить
                    </SapButton>
                    <SapButton disabled={pending} onClick={onOpenDiff} size="sm" variant="outline">
                      Diff
                    </SapButton>
                    <SapButton
                      disabled={pending || !canSubmit}
                      onClick={onSubmit}
                      size="sm"
                      variant={prd ? "destructive" : "default"}
                    >
                      Подтвердить
                    </SapButton>
                  </div>
                ) : (
                  <SapButton
                    disabled={pending || !gate.canPrepare}
                    onClick={onPrepare}
                    size="sm"
                    variant="outline"
                  >
                    Открыть Diff SAP
                  </SapButton>
                )
              ) : (
                <SapButton disabled={pending} onClick={onReconcile} size="sm" variant="outline">
                  Сверить с SAP и CTS
                </SapButton>
              )}
            </>
          )}
        </>
      }
      danger={prd && review.state === "pending"}
      description={review.description || undefined}
      meta={targetLabel ? [{ label: "Объект", mono: true, value: targetLabel }] : undefined}
      profile={mismatched ?? profile}
      showTarget={showTarget}
      state={review.state}
      submitting={
        submitting || progress?.state === "submitting"
          ? {
              label: "Отправляем изменение метода в SAP…",
              ...(progress?.objectName
                ? { detail: [progress.objectType, progress.objectName].filter(Boolean).join(" ") }
                : {}),
              ...(progress ? { pct: progress.pct } : {}),
            }
          : undefined
      }
      title={review.title?.trim() || "Предложение агента"}
      transportChip={
        activeTransport
          ? {
              number: activeTransport,
              ...(onOpenTransport && activeTransport !== "$TMP"
                ? { onOpen: () => onOpenTransport(activeTransport) }
                : {}),
            }
          : undefined
      }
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
