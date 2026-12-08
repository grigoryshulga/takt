import type { Plan, RecoveryReview, TargetProfile } from "../core/models";
import type { SapOperationProgressEvent } from "../core/sapRpcTypes";
import {
  asJsonObject,
  batchStepStatus,
  batchTransport,
  operationName,
  proposalSummary,
  relativeTimeRu,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapInput } from "../core/ui/SapInput";
import { MrApprovalCard } from "./MrApprovalCard";
import { ReconciliationCardSummary } from "./ReconciliationModal";
import {
  argsFileMissing,
  batchRecovery,
  isPrdProfile,
  operationConfirmGate,
  operationTransport,
  type ApprovalProof,
} from "./worktreeHelpers";

export interface BatchApprovalCardProps {
  readonly plan: Plan;
  readonly profile: TargetProfile;
  readonly proof: ApprovalProof | null;
  readonly busy: boolean;
  readonly submitting?: boolean | undefined;
  readonly progress?: SapOperationProgressEvent | undefined;
  readonly checked: boolean;
  readonly uncertain?: boolean | undefined;
  readonly orphaned?: boolean | undefined;
  readonly routeProven?: boolean | undefined;
  readonly inspection?: RecoveryReview | null | undefined;
  readonly argsFile?: string | undefined;
  onDiff(): void;
  onConfirm(): void;
  onStartReject(): void;
  onPrepareRemaining(): void;
  onCloseBatch(): void;
  onInspect(): void;
  onCheckedChange(checked: boolean): void;
  onResolve(): void;
  onArgsFileChange?(value: string): void;
  onOpenTransport?(number: string): void;
  onOpenReconciliation?(): void;
}

function mismatchedTarget(plan: Plan, profile: TargetProfile): TargetProfile | null {
  const scope = plan.scope;
  if (!scope?.system || !scope?.client) return null;
  if (scope.system === profile.system && scope.client === profile.client) return null;
  return { system: scope.system, client: scope.client };
}

function primaryTransportNumber(label: string): string {
  return label.trim().split(/\s+/)[0] ?? "";
}

export function BatchApprovalCard({
  plan,
  profile,
  proof,
  busy,
  submitting = false,
  progress,
  checked,
  uncertain = false,
  orphaned = false,
  routeProven = false,
  inspection,
  argsFile = "",
  onDiff,
  onConfirm,
  onStartReject,
  onPrepareRemaining,
  onCloseBatch,
  onInspect,
  onCheckedChange,
  onResolve,
  onArgsFileChange,
  onOpenTransport,
  onOpenReconciliation,
}: BatchApprovalCardProps) {
  const steps = plan.steps ?? [];
  const recovery = batchRecovery(plan);
  const gate = operationConfirmGate(plan, proof);
  const transport = operationTransport(plan);
  const batch = batchTransport(plan);
  const { title, description } = proposalSummary(plan);
  const createdAt = plan.createdAt ? Date.parse(plan.createdAt) : Number.NaN;
  const age = Number.isFinite(createdAt) ? relativeTimeRu(createdAt) : undefined;
  const transportLabel = batch ?? transport;
  const transportCode = transportLabel ? primaryTransportNumber(transportLabel) : "";
  const mismatched = mismatchedTarget(plan, profile);
  const prd = isPrdProfile(profile);
  const showTarget = prd || Boolean(mismatched);
  const isDestructive = Boolean(plan.destructiveWarning);
  const isDangerPrimary = isDestructive || prd;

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
  const recoverable = !orphaned || routeProven;
  const argsMissing = argsFileMissing(plan, argsFile);
  const isSubmitting = submitting || progress?.state === "submitting";
  const progressObject = [progress?.objectType, progress?.objectName].filter(Boolean).join(" ");
  const submittingDetail = progress
    ? [
        progress.totalSteps > 1
          ? `Шаг ${Math.min(progress.totalSteps, progress.stepIndex + 1)} из ${progress.totalSteps}`
          : "",
        progressObject,
      ]
        .filter(Boolean)
        .join(" · ")
    : steps.length > 0
      ? `Шагов: ${steps.length}`
      : undefined;

  return (
    <MrApprovalCard
      actions={
        orphaned ? (
          <>
            {recoverable ? (
              <SapButton
                disabled={busy}
                onClick={onStartReject}
                size="sm"
                variant="destructive-outline"
              >
                Отклонить план
              </SapButton>
            ) : null}
          </>
        ) : plan.state === "pending" && !uncertain ? (
          <>
            <SapButton
              className="mr-auto"
              disabled={busy}
              onClick={onStartReject}
              size="sm"
              variant="ghost"
            >
              Отклонить
            </SapButton>
            <div className="flex items-center gap-2">
              <SapButton disabled={busy} onClick={onDiff} size="sm" variant="outline">
                Diff
              </SapButton>
              <SapButton
                disabled={busy || !gate.canConfirm}
                onClick={onConfirm}
                size="sm"
                variant={isDangerPrimary ? "destructive" : "default"}
              >
                Подтвердить
              </SapButton>
            </div>
          </>
        ) : plan.state === "partial_stopped" ? (
          <>
            <SapButton
              className="mr-auto"
              disabled={busy}
              onClick={onCloseBatch}
              size="sm"
              variant="ghost"
            >
              Закрыть
            </SapButton>
            {recovery.canPrepareRemaining ? (
              <SapButton disabled={busy} onClick={onPrepareRemaining} size="sm">
                Подготовить оставшиеся ({recovery.remaining})
              </SapButton>
            ) : null}
          </>
        ) : null
      }
      age={age}
      danger={plan.state === "pending" && !orphaned && isDangerPrimary}
      description={description}
      orphaned={orphaned}
      orphanedWorkspaceId={plan.scope?.workspaceId}
      planName={plan.name}
      profile={mismatched ?? profile}
      routeProven={routeProven}
      showTarget={showTarget}
      state={plan.state}
      stats={plan.diffStats}
      submitting={
        isSubmitting
          ? {
              label: "Выполняется пакетная загрузка в SAP…",
              ...(submittingDetail ? { detail: submittingDetail } : {}),
              ...(progress ? { pct: progress.pct } : {}),
            }
          : undefined
      }
      title={title ?? `Пакетная загрузка (${steps.length})`}
      transportChip={
        transportLabel
          ? {
              number: transportLabel,
              ...(onOpenTransport && transportCode && transportCode !== "$TMP"
                ? { onOpen: () => onOpenTransport(transportCode) }
                : {}),
            }
          : undefined
      }
    >
      {plan.destructiveWarning ? (
        <SapAlert title="Удаление столбцов может привести к потере данных" tone="danger">
          {plan.destructiveWarning}
        </SapAlert>
      ) : null}

      {steps.length > 0 ? (
        <SapCollapsible defaultOpen={steps.length <= 4} title={`Состав (${steps.length})`}>
          <div className="rounded-xl border border-border/50 bg-muted/20 p-2">
            <ul className="divide-y divide-border/40">
              {steps.slice(0, 25).map((step) => {
                const liveState = progress?.stepStates?.[step.index];
                const effectiveStep =
                  liveState && liveState !== "running" ? { ...step, state: liveState } : step;
                const running = liveState === "running";
                const issue =
                  effectiveStep.state === "failed_preflight" || effectiveStep.state === "unknown";
                const confirmed = effectiveStep.state === "confirmed";
                return (
                  <li
                    className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-2xs"
                    key={step.index}
                  >
                    <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                      {step.index + 1}.
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono text-foreground">
                      {step.target
                        ? `${step.target.type} ${step.target.name}`
                        : operationName(step.name)}
                    </span>
                    {!batch && step.transport ? (
                      <span className="shrink-0 font-mono text-muted-foreground">
                        {step.transport}
                      </span>
                    ) : null}
                    <SapBadge
                      size="sm"
                      variant={issue ? "warning" : confirmed ? "success" : "outline"}
                    >
                      {running ? "Выполняется" : batchStepStatus(effectiveStep, steps)}
                    </SapBadge>
                  </li>
                );
              })}
            </ul>
            {steps.length > 25 ? (
              <p className="mt-1.5 px-2 text-2xs text-muted-foreground">
                Показаны первые 25 шагов из {steps.length}.
              </p>
            ) : null}
          </div>
        </SapCollapsible>
      ) : null}

      {plan.state === "partial_stopped" && recovery.failed ? (
        <SapAlert
          title={`Шаг ${recovery.failed.index + 1} (${failedName}) не выполнен`}
          tone="warning"
        >
          {failedMessage}
        </SapAlert>
      ) : null}

      {(plan.state === "unknown" || uncertain) && recoverable ? (
        <>
          {recovery.uncertain ? (
            <p className="text-2xs text-warning-foreground">
              Неподтверждённый шаг {recovery.uncertain.index + 1}: {uncertainName}
            </p>
          ) : null}
          {plan.recoveryArgsFileRequired && onArgsFileChange ? (
            <SapInput
              aria-label="Путь к копии аргументов JSON"
              className="h-7 rounded-md font-mono text-xs sm:h-7"
              disabled={busy}
              onChange={(event) => onArgsFileChange(event.currentTarget.value)}
              placeholder="Путь к JSON внутри worktree"
              value={argsFile}
            />
          ) : null}
          {inspection ? (
            <>
              <ReconciliationCardSummary
                busy={busy || argsMissing}
                inspection={inspection}
                onOpenModal={onOpenReconciliation}
                onRetry={onInspect}
                plan={plan}
              />
              {!onOpenReconciliation && inspection.token ? (
                <>
                  <SapCheckbox
                    checked={checked}
                    label="Результат сверен в SAP и CTS"
                    onCheckedChange={onCheckedChange}
                  />
                  <div className="flex justify-end">
                    <SapButton disabled={busy || !checked} onClick={onResolve} size="sm">
                      Завершить сверку
                    </SapButton>
                  </div>
                </>
              ) : null}
            </>
          ) : (
            <SapButton
              disabled={busy || argsMissing}
              onClick={onInspect}
              size="sm"
              variant="outline"
            >
              Сверить с SAP и CTS
            </SapButton>
          )}
        </>
      ) : null}

      {plan.state === "pending" && !uncertain && !gate.canConfirm ? (
        <p className="text-2xs text-warning-foreground">{gate.reason}</p>
      ) : null}
    </MrApprovalCard>
  );
}
