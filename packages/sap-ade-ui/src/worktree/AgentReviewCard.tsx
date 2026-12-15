import { XIcon } from "lucide-react";
import type { AgentReview, TargetProfile } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapSelect } from "../core/ui/SapSelect";
import type { SapOperationProgressEvent, SapTransportDetails } from "../core/sapRpcTypes";
import { MrApprovalCard } from "./MrApprovalCard";
import { agentPrepareGate, isPrdProfile } from "./worktreeHelpers";

export interface WorktreeActionErrorAlertProps {
  readonly kind: "pre_send" | "stale";
  readonly message: string;
  readonly title?: string | undefined;
  readonly size?: "compact" | "default" | undefined;
  readonly actionLabel?: string | undefined;
  readonly actionDisabled?: boolean | undefined;
  readonly onAction?: (() => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
}

export function WorktreeActionErrorAlert({
  kind,
  message,
  title,
  size = "compact",
  actionLabel = "Повторить проверку",
  actionDisabled = false,
  onAction,
  onDismiss,
}: WorktreeActionErrorAlertProps) {
  return (
    <SapAlert
      action={
        onAction || onDismiss ? (
          <>
            {onAction ? (
              <SapButton disabled={actionDisabled} onClick={onAction} size="xs" variant="outline">
                {actionLabel}
              </SapButton>
            ) : null}
            {onDismiss ? (
              <SapIconButton
                icon={XIcon}
                label="Закрыть предупреждение"
                onClick={onDismiss}
                size="icon-sm"
              />
            ) : null}
          </>
        ) : undefined
      }
      size={size}
      title={
        title ?? (kind === "stale" ? "Версия в SAP изменилась" : "Изменения не отправлялись в SAP")
      }
      tone={kind === "stale" ? "warning" : "danger"}
    >
      {message}
    </SapAlert>
  );
}

export interface AgentReviewPrepareError {
  readonly kind: "pre_send" | "stale";
  readonly message: string;
  readonly onRetry?: (() => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
}

export interface AgentReviewCardProps {
  readonly review: AgentReview;
  readonly profile: TargetProfile;
  readonly transports: readonly SapTransportDetails[];
  readonly chosenTransport: string;
  readonly pending: boolean;
  readonly checking?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly progress?: SapOperationProgressEvent | undefined;
  readonly rejecting: boolean;
  readonly prepared: boolean;
  readonly canSubmit: boolean;
  readonly reason: string;
  readonly prepareError?: AgentReviewPrepareError | undefined;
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
  checking = false,
  submitting = false,
  progress,
  rejecting,
  prepared,
  canSubmit,
  prepareError,
  onChooseTransport,
  onPrepare,
  onOpenDiff,
  onSubmit,
  onReconcile,
  onDismiss,
  onCancelReject,
}: AgentReviewCardProps) {
  const gate = agentPrepareGate(chosenTransport, transports);
  const prd = isPrdProfile(profile);
  const mismatched =
    review.profile &&
    (review.profile.system !== profile.system || review.profile.client !== profile.client)
      ? review.profile
      : null;
  const showTarget = prd || Boolean(mismatched);
  const isSubmitting = submitting || progress?.state === "submitting";
  const isChecking = checking && !isSubmitting;
  const progressOverlay = isSubmitting
    ? {
        title: "Отправляем изменение метода в SAP…",
        status: "Сохранение и активация в SAP…",
        percent: progress?.pct,
      }
    : isChecking
      ? {
          title: "Проверка предложения агента...",
          subtitle: "Подготовка diff и проверка в SAP",
          status: "Проверка синтаксиса и зависимостей...",
          percent: progress?.pct,
        }
      : undefined;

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
                prepared && canSubmit ? (
                  <div className="flex items-center gap-2">
                    <SapButton disabled={pending} onClick={onReconcile} size="sm" variant="ghost">
                      Сверить
                    </SapButton>
                    <SapButton disabled={pending} onClick={onOpenDiff} size="sm" variant="outline">
                      Diff
                    </SapButton>
                    <SapButton
                      disabled={pending}
                      onClick={onSubmit}
                      size="sm"
                      variant={prd ? "destructive" : "default"}
                    >
                      Подтвердить
                    </SapButton>
                  </div>
                ) : (
                  <SapButton
                    disabled={pending || isChecking || (!prepared && !gate.canPrepare)}
                    loading={isChecking}
                    onClick={prepared ? onOpenDiff : onPrepare}
                    size="sm"
                    variant={prd ? "destructive" : "default"}
                  >
                    Проверить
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
      profile={mismatched ?? profile}
      progressOverlay={progressOverlay}
      showTarget={showTarget}
      state={review.state}
      title={review.title?.trim() || "Предложение агента"}
    >
      {prepareError ? (
        <WorktreeActionErrorAlert
          actionDisabled={pending || isChecking || (!prepared && !gate.canPrepare)}
          kind={prepareError.kind}
          message={prepareError.message}
          onAction={prepareError.onRetry}
          onDismiss={prepareError.onDismiss}
          size="compact"
        />
      ) : null}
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
    </MrApprovalCard>
  );
}
