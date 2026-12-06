import type { Plan, RecoveryReview, TargetProfile } from "../core/models";
import {
  asJsonObject,
  batchStepStatus,
  batchTransport,
  formatTransportLine,
  objectCountRu,
  operationName,
  proposalSummary,
  relativeTimeRu,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { MrApprovalCard, type ApprovalMetaItem } from "./MrApprovalCard";
import {
  batchRecovery,
  operationConfirmGate,
  operationTransport,
  type ApprovalProof,
} from "./worktreeHelpers";

export interface BatchApprovalCardProps {
  readonly plan: Plan;
  readonly profile: TargetProfile;
  readonly proof: ApprovalProof | null;
  readonly busy: boolean;
  readonly rejecting: boolean;
  readonly checked: boolean;
  readonly inspection?: RecoveryReview | null | undefined;
  onDiff(): void;
  onConfirm(): void;
  onReject(): void;
  onCancelReject(): void;
  onPrepareRemaining(): void;
  onCloseBatch(): void;
  onInspect(): void;
  onCheckedChange(checked: boolean): void;
  onResolve(): void;
}

export function BatchApprovalCard({
  plan,
  profile,
  proof,
  busy,
  rejecting,
  checked,
  inspection,
  onDiff,
  onConfirm,
  onReject,
  onCancelReject,
  onPrepareRemaining,
  onCloseBatch,
  onInspect,
  onCheckedChange,
  onResolve,
}: BatchApprovalCardProps) {
  const steps = plan.steps ?? [];
  const recovery = batchRecovery(plan);
  const gate = operationConfirmGate(plan, proof);
  const transport = formatTransportLine(operationTransport(plan) || undefined);
  const batch = batchTransport(plan);
  const { title, description } = proposalSummary(plan);
  const createdAt = plan.createdAt ? Date.parse(plan.createdAt) : Number.NaN;
  const failedName = recovery.failed
    ? (recovery.failed.target?.name ?? operationName(recovery.failed.name))
    : "";
  const uncertainName = recovery.uncertain
    ? (recovery.uncertain.target?.name ?? operationName(recovery.uncertain.name))
    : "";
  const failedError = asJsonObject(recovery.failed?.error);
  const failedMessage =
    typeof failedError?.message === "string"
      ? failedError.message
      : "Проверьте шаг и подготовьте оставшиеся объекты.";
  const meta: ApprovalMetaItem[] = [{ label: "Объекты", value: objectCountRu(steps.length) }];
  if (batch) meta.push({ label: "Запрос", value: batch, mono: true });
  if (transport) meta.push({ label: "Транспорт", value: transport });
  if (Number.isFinite(createdAt)) meta.push({ label: "Создано", value: relativeTimeRu(createdAt) });
  const evidence = inspection?.comparison
    ? JSON.stringify(inspection.comparison, null, 2)
    : inspection
      ? JSON.stringify(inspection.reads, null, 2)
      : "";

  return (
    <MrApprovalCard
      actions={
        rejecting ? (
          <>
            <SapButton disabled={busy} onClick={onReject} size="xs" variant="destructive">
              Отклонить план
            </SapButton>
            <SapButton onClick={onCancelReject} size="xs" variant="ghost">
              Отмена
            </SapButton>
          </>
        ) : plan.state === "pending" ? (
          <>
            <SapButton disabled={busy} onClick={onReject} size="xs" variant="destructive-outline">
              Отклонить
            </SapButton>
            <SapButton disabled={busy} onClick={onDiff} size="xs" variant="outline">
              Diff
            </SapButton>
            <SapButton disabled={busy || !gate.canConfirm} onClick={onConfirm} size="xs">
              Подтвердить
            </SapButton>
          </>
        ) : plan.state === "partial_stopped" ? (
          <>
            {recovery.canPrepareRemaining ? (
              <SapButton disabled={busy} onClick={onPrepareRemaining} size="xs">
                Подготовить оставшиеся ({recovery.remaining})
              </SapButton>
            ) : null}
            <SapButton disabled={busy} onClick={onCloseBatch} size="xs" variant="ghost">
              Закрыть
            </SapButton>
          </>
        ) : plan.state === "unknown" ? (
          <>
            <SapButton disabled={busy} onClick={onInspect} size="xs" variant="outline">
              Сверить с SAP и CTS
            </SapButton>
          </>
        ) : null
      }
      description={description}
      meta={meta}
      planName={plan.name}
      profile={profile}
      showTarget
      state={plan.state}
      stats={plan.diffStats}
      title={title ?? `Пакетная загрузка (${steps.length})`}
    >
      {plan.destructiveWarning ? (
        <SapAlert title="Удаление столбцов может привести к потере данных" tone="danger">
          {plan.destructiveWarning}
        </SapAlert>
      ) : null}

      <ul className="flex flex-col gap-0.5">
        {steps.slice(0, 25).map((step) => {
          const issue = step.state === "failed_preflight" || step.state === "unknown";
          return (
            <li className="flex min-w-0 items-center gap-1 text-2xs" key={step.index}>
              <span className="min-w-0 flex-1 truncate">
                {step.index + 1}.{" "}
                {step.target ? `${step.target.type} ${step.target.name}` : operationName(step.name)}
              </span>
              {!batch && step.transport ? (
                <span className="shrink-0 font-mono text-muted-foreground">{step.transport}</span>
              ) : null}
              <SapBadge size="sm" variant={issue ? "warning" : "outline"}>
                {batchStepStatus(step, steps)}
              </SapBadge>
            </li>
          );
        })}
      </ul>
      {steps.length > 25 ? (
        <p className="text-2xs text-muted-foreground">
          Показаны первые 25 шагов из {steps.length}.
        </p>
      ) : null}

      {plan.state === "partial_stopped" && recovery.failed ? (
        <SapAlert
          title={`Шаг ${recovery.failed.index + 1} (${failedName}) не выполнен`}
          tone="warning"
        >
          {failedMessage}
        </SapAlert>
      ) : null}

      {plan.state === "unknown" ? (
        <>
          {recovery.uncertain ? (
            <p className="text-2xs text-warning-foreground">
              Неподтверждённый шаг {recovery.uncertain.index + 1}: {uncertainName}
            </p>
          ) : null}
          {evidence ? (
            <pre className="max-h-40 overflow-auto scrollbar-gutter-both rounded-md bg-code p-2 font-mono text-2xs">
              {evidence.slice(0, 6000)}
            </pre>
          ) : null}
          {inspection?.token ? (
            <>
              <SapCheckbox
                checked={checked}
                label="Результат сверен в SAP и CTS"
                onCheckedChange={onCheckedChange}
              />
              <div className="flex justify-end">
                <SapButton disabled={busy || !checked} onClick={onResolve} size="xs">
                  Завершить сверку
                </SapButton>
              </div>
            </>
          ) : inspection ? (
            <SapAlert tone="warning">Сверка не завершена. Проверьте результаты чтения.</SapAlert>
          ) : null}
        </>
      ) : null}

      {plan.state === "pending" && !gate.canConfirm ? (
        <p className="text-2xs text-warning-foreground">{gate.reason}</p>
      ) : null}
    </MrApprovalCard>
  );
}
