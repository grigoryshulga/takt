import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  LoaderCircleIcon,
} from "lucide-react";
import { Fragment } from "react";
import type { Plan, RecoveryReview, TargetProfile } from "../core/models";
import type { SapOperationProgressEvent } from "../core/sapRpcTypes";
import {
  asJsonObject,
  batchStepStatus,
  batchTransport,
  isNewTransportSentinel,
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
import { cn } from "../core/ui/cn";
import { MrApprovalCard } from "./MrApprovalCard";
import { ReconciliationCardSummary } from "./ReconciliationModal";
import {
  argsFileMissing,
  batchPipelineStages,
  batchRecovery,
  formatBatchStepLabel,
  isPrdProfile,
  operationConfirmGate,
  operationTransport,
  type ApprovalProof,
  type BatchPipelineStage,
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

function BatchPipelineChain({ stages }: { readonly stages: readonly BatchPipelineStage[] }) {
  return (
    <div
      aria-label="Этапы пакетной загрузки"
      className="flex flex-wrap items-center gap-1 rounded-xl border border-border/50 bg-muted/25 px-2.5 py-2"
      data-slot="sap-batch-pipeline"
    >
      {stages.map((stage, index) => (
        <Fragment key={stage.id}>
          {index > 0 ? (
            <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />
          ) : null}
          <span
            className={cn(
              "inline-flex min-w-0 items-center gap-1 rounded-md border px-1.5 py-0.5 text-2xs font-medium leading-tight",
              stage.status === "confirmed" &&
                "border-success/32 bg-success/8 text-success-foreground dark:bg-success/16",
              stage.status === "running" && "border-primary/40 bg-primary/8 text-foreground",
              stage.status === "failed" && "border-error/32 bg-error-surface text-error-foreground",
              stage.status === "unknown" &&
                "border-warning/32 bg-warning-surface text-warning-foreground",
              stage.status === "pending" &&
                "border-border/50 bg-background/60 text-muted-foreground",
            )}
            data-stage={stage.id}
            data-status={stage.status}
          >
            {stage.status === "confirmed" ? (
              <CheckCircle2Icon aria-hidden className="size-3 shrink-0" />
            ) : stage.status === "running" ? (
              <LoaderCircleIcon aria-hidden className="size-3 shrink-0 animate-spin text-primary" />
            ) : stage.status === "failed" || stage.status === "unknown" ? (
              <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
            ) : (
              <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-muted-foreground/50" />
            )}
            <span className="truncate">{stage.label}</span>
            {stage.count > 1 ? (
              <span className="shrink-0 tabular-nums opacity-75">· {stage.count}</span>
            ) : null}
            {stage.detail ? (
              <span className="shrink-0 font-mono text-3xs opacity-90">{stage.detail}</span>
            ) : null}
          </span>
        </Fragment>
      ))}
    </div>
  );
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
  const stages = batchPipelineStages(plan, progress?.stepStates);
  const showPipeline = stages.length >= 2 || stages.some((stage) => stage.id === "transport");
  const gate = operationConfirmGate(plan, proof);
  const transport = operationTransport(plan);
  const batch = batchTransport(plan);
  const { title, description } = proposalSummary(plan);
  const createdAt = plan.createdAt ? Date.parse(plan.createdAt) : Number.NaN;
  const age = Number.isFinite(createdAt) ? relativeTimeRu(createdAt) : undefined;
  const resolvedTransport =
    recovery.createdTransport ??
    batch ??
    (transport && transport !== "Новый запрос Workbench" ? transport : undefined);
  const pendingNewTransport =
    !resolvedTransport &&
    (plan.deferredTransport === true ||
      plan.transportPending === true ||
      steps.some((step) => step.name === "sap_create_transport"));
  const transportLabel = recovery.createdTransport
    ? recovery.createdTask
      ? `${recovery.createdTransport} · ${recovery.createdTask}`
      : recovery.createdTransport
    : (resolvedTransport ?? (pendingNewTransport ? "Новый запрос (шаг 1)" : undefined));
  const transportCode = resolvedTransport ? primaryTransportNumber(resolvedTransport) : "";
  const mismatched = mismatchedTarget(plan, profile);
  const prd = isPrdProfile(profile);
  const showTarget = prd || Boolean(mismatched);
  const isDestructive = Boolean(plan.destructiveWarning);
  const isDangerPrimary = isDestructive || prd;

  const failedName = recovery.failed
    ? recovery.failed.name === "sap_create_transport"
      ? "Создание запроса"
      : (recovery.failed.target?.name ?? operationName(recovery.failed.name))
    : "";
  const uncertainName = recovery.uncertain
    ? recovery.uncertain.name === "sap_create_transport"
      ? "Создание запроса"
      : (recovery.uncertain.target?.name ?? operationName(recovery.uncertain.name))
    : "";
  const failedError = asJsonObject(recovery.failed?.error);
  const failedMessage =
    typeof failedError?.message === "string"
      ? failedError.message
      : "Проверьте шаг и повторите загрузку с упавшего шага.";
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
                Повторить с упавшего шага ({recovery.remaining})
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

      {showPipeline ? <BatchPipelineChain stages={stages} /> : null}

      {steps.length > 0 ? (
        <SapCollapsible
          defaultOpen={steps.length <= 5 || plan.state === "partial_stopped" || isSubmitting}
          title={`Состав (${steps.length})`}
        >
          <div className="rounded-xl border border-border/50 bg-muted/20 p-2">
            <ul className="divide-y divide-border/40">
              {steps.slice(0, 25).map((step) => {
                const liveState = progress?.stepStates?.[step.index];
                const effectiveStep =
                  liveState && liveState !== "running" ? { ...step, state: liveState } : step;
                const running = liveState === "running";
                const failed = effectiveStep.state === "failed_preflight";
                const uncertainStep =
                  effectiveStep.state === "unknown" || effectiveStep.state === "submitted";
                const confirmed = effectiveStep.state === "confirmed";
                const label = formatBatchStepLabel(step, plan);
                const stepTransport =
                  step.resolvedTransport ??
                  (step.transport && !isNewTransportSentinel(step.transport)
                    ? step.transport
                    : null);
                return (
                  <li
                    className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-2xs"
                    key={step.index}
                  >
                    <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                      {step.index + 1}.
                    </span>
                    <div className="flex min-w-0 flex-1 items-baseline gap-1.5">
                      <span
                        className={cn(
                          "min-w-0 truncate text-foreground",
                          step.name === "sap_create_transport" ? "font-medium" : "font-mono",
                        )}
                      >
                        {label.primary}
                      </span>
                      {label.secondary ? (
                        <span
                          className={cn(
                            "shrink-0 truncate text-3xs text-muted-foreground",
                            step.name === "sap_create_transport" && recovery.createdTransport
                              ? "font-mono"
                              : "",
                          )}
                        >
                          · {label.secondary}
                        </span>
                      ) : null}
                    </div>
                    {!resolvedTransport && stepTransport ? (
                      <span className="shrink-0 font-mono text-muted-foreground">
                        {stepTransport}
                      </span>
                    ) : null}
                    <SapBadge
                      size="sm"
                      variant={
                        running
                          ? "info"
                          : failed
                            ? "error"
                            : uncertainStep
                              ? "warning"
                              : confirmed
                                ? "success"
                                : "outline"
                      }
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
          <div className="flex flex-col gap-1">
            <span>{failedMessage}</span>
            {recovery.reusesCreatedTransport && recovery.createdTransport ? (
              <span className="text-muted-foreground">
                Запрос{" "}
                <span className="font-mono text-foreground">{recovery.createdTransport}</span>
                {recovery.createdTask ? (
                  <>
                    {" "}
                    (задача{" "}
                    <span className="font-mono text-foreground">{recovery.createdTask}</span>)
                  </>
                ) : null}{" "}
                уже создан. Повтор продолжит с шага {recovery.failed.index + 1} без пересоздания
                запроса.
              </span>
            ) : null}
          </div>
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
