import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  LoaderCircleIcon,
  PackageIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  XCircleIcon,
} from "lucide-react";
import { Fragment, useState } from "react";
import { AtcSummaryCard, extractBatchAtcGateResult, isAtcCheckableObjectType } from "../atc/index";
import type { BatchStep, Plan, RecoveryReview, TargetProfile } from "../core/models";
import type { SapAtcFinding, SapOperationProgressEvent } from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import type { SapAtcOpenTarget } from "../core/sapViews";
import {
  asJsonObject,
  batchStepAfter,
  batchTransport,
  isNewTransportSentinel,
  objectTypeCode,
  operationName,
  proposalSummary,
  relativeTimeRu,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapInput } from "../core/ui/SapInput";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { cn } from "../core/ui/cn";
import { DeferredSyntaxBadge } from "./DeferredSyntaxBadge";
import { MrApprovalCard } from "./MrApprovalCard";
import { ReconciliationCardSummary } from "./ReconciliationModal";
import {
  argsFileMissing,
  batchPipelineStages,
  batchRecovery,
  formatBatchStepLabel,
  isPrdProfile,
  operationConfirmGate,
  type ApprovalProof,
  type BatchPipelineStage,
} from "./worktreeHelpers";

export interface BatchArchitectureDiagnostic {
  readonly rule?: string | undefined;
  readonly severity: "error" | "warning";
  readonly message: string;
}

export interface BatchArchitectureSummary {
  readonly warnings: number;
  readonly errors: number;
  readonly items: readonly BatchArchitectureDiagnostic[];
}

export type BatchStepVisualStatus =
  | "approved"
  | "deferred_upstream"
  | "failed"
  | "ready"
  | "running"
  | "unknown";

function parseArchitectureList(
  raw: unknown,
  defaultSeverity: "error" | "warning",
): BatchArchitectureDiagnostic[] {
  if (!Array.isArray(raw)) return [];
  const items: BatchArchitectureDiagnostic[] = [];
  for (const entry of raw) {
    if (typeof entry === "string" && entry.trim()) {
      items.push({ severity: defaultSeverity, message: entry.trim() });
      continue;
    }
    const obj = asJsonObject(entry as never);
    if (!obj) continue;
    const message =
      typeof obj.message === "string"
        ? obj.message.trim()
        : typeof obj.detail === "string"
          ? obj.detail.trim()
          : "";
    if (!message) continue;
    const rule =
      typeof obj.rule === "string"
        ? obj.rule.trim()
        : typeof obj.code === "string"
          ? obj.code.trim()
          : undefined;
    const rawSeverity = typeof obj.severity === "string" ? obj.severity.trim().toLowerCase() : "";
    const severity: "error" | "warning" =
      rawSeverity === "error" || rawSeverity === "blocking" || rawSeverity === "fail"
        ? "error"
        : rawSeverity === "warn" || rawSeverity === "warning"
          ? "warning"
          : defaultSeverity;
    items.push({ ...(rule ? { rule } : {}), severity, message });
  }
  return items;
}

export function extractArchitectureDiagnostics(plan: Plan): BatchArchitectureSummary | null {
  const sources = [asJsonObject(plan.summary), asJsonObject(plan.preview)].filter(
    (item): item is NonNullable<typeof item> => item !== undefined && item !== null,
  );
  const items: BatchArchitectureDiagnostic[] = [];
  let explicitWarnings = 0;
  let explicitErrors = 0;

  for (const source of sources) {
    const arch = asJsonObject(source.architecture);
    if (arch) {
      if (typeof arch.warningCount === "number")
        explicitWarnings = Math.max(explicitWarnings, arch.warningCount);
      if (typeof arch.errorCount === "number")
        explicitErrors = Math.max(explicitErrors, arch.errorCount);
      items.push(
        ...parseArchitectureList(arch.errors, "error"),
        ...parseArchitectureList(arch.warnings, "warning"),
        ...parseArchitectureList(arch.violations, "warning"),
        ...parseArchitectureList(arch.findings, "warning"),
      );
    }
    items.push(
      ...parseArchitectureList(source.architectureErrors, "error"),
      ...parseArchitectureList(source.architectureWarnings, "warning"),
    );
  }

  const deduped: BatchArchitectureDiagnostic[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.severity}:${item.rule ?? ""}:${item.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(item);
  }

  const errors = Math.max(
    explicitErrors,
    deduped.filter((item) => item.severity === "error").length,
  );
  const warnings = Math.max(
    explicitWarnings,
    deduped.filter((item) => item.severity === "warning").length,
  );
  if (errors === 0 && warnings === 0 && deduped.length === 0) return null;
  return { warnings, errors, items: deduped };
}

export function resolveBatchStepStatus(
  step: BatchStep,
  plan: Plan,
  liveState?: string | undefined,
): BatchStepVisualStatus {
  const effectiveState = liveState ?? step.state;
  if (
    effectiveState === "failed" ||
    effectiveState === "failed_preflight" ||
    plan.failedStepIndex === step.index
  ) {
    return "failed";
  }
  if (effectiveState === "running") return "running";
  if (effectiveState === "confirmed") return "approved";
  if (effectiveState === "unknown" || effectiveState === "submitted") return "unknown";
  if (step.syntaxMode === "deferred_upstream") return "deferred_upstream";
  return "ready";
}

export interface BatchApprovalCardProps {
  readonly plan: Plan;
  readonly profile: TargetProfile;
  readonly proof: ApprovalProof | null;
  readonly busy: boolean;
  readonly checking?: boolean | undefined;
  readonly submitting?: boolean | undefined;
  readonly progress?: SapOperationProgressEvent | undefined;
  readonly checked: boolean;
  readonly uncertain?: boolean | undefined;
  readonly orphaned?: boolean | undefined;
  readonly routeProven?: boolean | undefined;
  readonly inspection?: RecoveryReview | null | undefined;
  readonly argsFile?: string | undefined;
  readonly initialStepsExpanded?: boolean | undefined;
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
  onOpenAtc?(target: SapAtcOpenTarget): void;
  onFixAtcP1?(findings: readonly SapAtcFinding[]): void;
}

function mismatchedTarget(plan: Plan, profile: TargetProfile): TargetProfile | null {
  const scope = plan.scope;
  if (!scope?.system || !scope?.client) return null;
  if (scope.system === profile.system && scope.client === profile.client) return null;
  return { system: scope.system, client: scope.client };
}

function BatchPipelineChain({ stages }: { readonly stages: readonly BatchPipelineStage[] }) {
  return (
    <div
      aria-label="Этапы пакетной загрузки"
      className="flex flex-wrap items-center gap-1.5 py-0.5"
      data-slot="sap-batch-pipeline"
    >
      {stages.map((stage, index) => (
        <Fragment key={stage.id}>
          {index > 0 ? (
            <ArrowRightIcon aria-hidden className="size-3 shrink-0 text-placeholder" />
          ) : null}
          <span
            className={cn(
              "inline-flex h-5 min-w-0 items-center gap-1 rounded-sm px-1.5 font-sans font-medium text-3xs leading-tight tracking-tight",
              stage.status === "confirmed" &&
                "bg-success/8 text-success-foreground dark:bg-success/16",
              stage.status === "running" && "bg-accent text-accent-foreground",
              stage.status === "failed" && "bg-error-surface text-error-foreground",
              stage.status === "unknown" && "bg-warning-surface text-warning-foreground",
              stage.status === "pending" && "bg-muted text-muted-foreground",
            )}
            data-stage={stage.id}
            data-status={stage.status}
          >
            {stage.status === "confirmed" ? (
              <CheckCircle2Icon aria-hidden className="size-2.5 shrink-0" />
            ) : stage.status === "running" ? (
              <LoaderCircleIcon aria-hidden className="size-2.5 shrink-0 animate-spin" />
            ) : stage.status === "failed" || stage.status === "unknown" ? (
              <AlertTriangleIcon aria-hidden className="size-2.5 shrink-0" />
            ) : (
              <ClockIcon aria-hidden className="size-2.5 shrink-0 opacity-75" />
            )}
            <span className="truncate leading-tight">{stage.label}</span>
            {stage.count > 1 ? (
              <span className="shrink-0 leading-tight tabular-nums opacity-80">
                ({stage.count})
              </span>
            ) : null}
            {stage.detail ? (
              <span className="shrink-0 font-mono text-3xs leading-tight opacity-90">
                {stage.detail}
              </span>
            ) : null}
          </span>
        </Fragment>
      ))}
    </div>
  );
}

function BatchStepStatusPill({
  status,
  afterLabel,
  deps,
}: {
  readonly status: BatchStepVisualStatus;
  readonly afterLabel?: string | undefined;
  readonly deps: readonly string[];
}) {
  if (status === "deferred_upstream") {
    return <DeferredSyntaxBadge afterLabel={afterLabel} dependsOn={deps} />;
  }
  if (status === "approved") {
    return (
      <SapBadge data-slot="sap-batch-step-status" size="sm" variant="success">
        <CheckIcon aria-hidden className="size-2.5 shrink-0" />
        Подтверждён
      </SapBadge>
    );
  }
  if (status === "failed") {
    return (
      <SapBadge data-slot="sap-batch-step-status" size="sm" variant="error">
        <XCircleIcon aria-hidden className="size-2.5 shrink-0" />
        Ошибка
      </SapBadge>
    );
  }
  if (status === "running") {
    return (
      <SapBadge data-slot="sap-batch-step-status" size="sm" variant="secondary">
        <LoaderCircleIcon aria-hidden className="size-2.5 shrink-0 animate-spin" />
        Выполняется
      </SapBadge>
    );
  }
  if (status === "unknown") {
    return (
      <SapBadge data-slot="sap-batch-step-status" size="sm" variant="warning">
        <AlertTriangleIcon aria-hidden className="size-2.5 shrink-0" />
        Сверка CTS
      </SapBadge>
    );
  }
  return (
    <SapBadge data-slot="sap-batch-step-status" size="sm" variant="success">
      <CheckIcon aria-hidden className="size-2.5 shrink-0" />
      Готов
    </SapBadge>
  );
}

function stepDetailLine(
  step: BatchStep,
  plan: Plan,
  status: BatchStepVisualStatus,
  labelSecondary: string | undefined,
  afterLabel: string | undefined,
  deps: readonly string[],
): string {
  const stepError = asJsonObject(step.error);
  const errorMessage =
    typeof step.error === "string"
      ? step.error.trim()
      : typeof stepError?.message === "string"
        ? stepError.message.trim()
        : "";
  if (status === "failed") {
    return errorMessage || `Ошибка проверки · Повтор с шага #${step.index + 1}`;
  }
  if (status === "deferred_upstream") {
    if (deps.length > 0) return `После активации: ${deps.join(", ")}`;
    if (afterLabel) return `Отложенная проверка · ${afterLabel}`;
    return "Отложенная проверка · активируется после предшествующих шагов";
  }
  if (status === "approved") {
    const transport =
      step.resolvedTransport && !isNewTransportSentinel(step.resolvedTransport)
        ? step.resolvedTransport
        : step.transport && !isNewTransportSentinel(step.transport)
          ? step.transport
          : undefined;
    return transport ? `Активирован · ${transport}` : "Активирован в SAP";
  }
  if (status === "unknown") {
    return "Требуется сверка результата в SAP и CTS";
  }
  if (status === "running") {
    return labelSecondary ?? "Загрузка и активация в SAP…";
  }
  if (step.deferredTransport && step.transportPending && !step.resolvedTransport) {
    return labelSecondary ? `${labelSecondary} · Ждёт TRKORR` : "Ждёт TRKORR";
  }
  if (step.name === "sap_create_transport" && labelSecondary) {
    return labelSecondary;
  }
  return labelSecondary ? `sap_check OK · ${labelSecondary}` : "sap_check OK";
}

function BatchStepsDisclosure({
  steps,
  deferredCount,
  plan,
  progress,
  initialExpanded = false,
}: {
  readonly steps: readonly BatchStep[];
  readonly deferredCount: number;
  readonly plan: Plan;
  readonly progress?: SapOperationProgressEvent | undefined;
  readonly initialExpanded?: boolean | undefined;
}) {
  const [expanded, setExpanded] = useState(initialExpanded);

  return (
    <div className="flex min-w-0 flex-col gap-1.5" data-slot="sap-batch-steps-section">
      <button
        aria-expanded={expanded}
        className="-ml-1 inline-flex h-6 w-fit cursor-pointer items-center gap-1 rounded-md px-1.5 font-medium text-2xs text-muted-foreground leading-none transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-slot="sap-batch-steps-trigger"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        {expanded ? (
          <ChevronDownIcon aria-hidden className="size-3 shrink-0" />
        ) : (
          <ChevronRightIcon aria-hidden className="size-3 shrink-0" />
        )}
        <span>{`Шаги (${steps.length})`}</span>
      </button>
      {expanded ? (
        <ol
          aria-label="Шаги пакета"
          className="flex flex-col divide-y divide-border/45 border-border/45 border-t pt-1"
          data-has-deferred={deferredCount > 0 ? "true" : undefined}
          data-slot={deferredCount > 0 ? "sap-batch-deferred-steps" : "sap-batch-steps"}
        >
          {steps.map((step) => {
            const label = formatBatchStepLabel(step, plan);
            const afterLabel = batchStepAfter(step, steps);
            const deps = (step.dependsOn ?? []).map((item) => item.trim()).filter(Boolean);
            const status = resolveBatchStepStatus(step, plan, progress?.stepStates?.[step.index]);
            const rawType =
              step.name === "sap_create_transport"
                ? "CTS"
                : step.target?.type
                  ? objectTypeCode(step.target.type)
                  : "";
            const displayName =
              step.name === "sap_create_transport"
                ? label.primary
                : step.target?.name && !isNewTransportSentinel(step.target.name)
                  ? step.target.name
                  : label.primary;
            const detail = stepDetailLine(step, plan, status, label.secondary, afterLabel, deps);
            const hasStepStats = Boolean(
              step.diffStats && (step.diffStats.added > 0 || step.diffStats.deleted > 0),
            );
            return (
              <li
                className="flex min-w-0 flex-col gap-1 py-2 first:pt-1 last:pb-0.5"
                data-slot="sap-batch-step-card"
                data-step-status={status}
                key={step.id ?? `${step.index}:${step.name}`}
              >
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                  <span className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 font-medium font-mono text-3xs text-muted-foreground leading-none tabular-nums">
                      #{step.index + 1}
                    </span>
                    {rawType ? (
                      <span
                        className={cn(
                          "inline-flex h-4.5 shrink-0 items-center rounded-sm px-1.5 font-semibold font-mono text-3xs leading-none",
                          rawType === "CLAS" ? "bg-[var(--sap-obj-clas-surface)]" : "bg-muted",
                          rawType === "CTS" ? "text-brand-accent" : sapObjectToneClass(rawType),
                        )}
                      >
                        <span className="sap-cap-trim">{rawType}</span>
                      </span>
                    ) : null}
                    <span className="sap-cap-trim min-w-0 truncate font-medium font-mono text-2xs text-foreground leading-none">
                      {displayName}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {hasStepStats && step.diffStats ? (
                      <span className="font-mono text-3xs text-muted-foreground leading-none tabular-nums">
                        {`+${step.diffStats.added} -${step.diffStats.deleted}`}
                      </span>
                    ) : null}
                    <BatchStepStatusPill afterLabel={afterLabel} deps={deps} status={status} />
                  </span>
                </div>
                <span
                  className={cn(
                    "truncate text-2xs leading-snug",
                    status === "failed" ? "text-error-foreground" : "text-muted-foreground",
                  )}
                >
                  {detail}
                </span>
              </li>
            );
          })}
        </ol>
      ) : null}
    </div>
  );
}

export function BatchApprovalCard({
  plan,
  profile,
  proof,
  busy,
  checking = false,
  submitting = false,
  progress,
  checked,
  uncertain = false,
  orphaned = false,
  routeProven = false,
  inspection,
  argsFile = "",
  initialStepsExpanded = false,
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
  onOpenAtc,
  onFixAtcP1,
}: BatchApprovalCardProps) {
  const steps = plan.steps ?? [];
  const deferredSteps = steps.filter((step) => step.syntaxMode === "deferred_upstream");
  const recovery = batchRecovery(plan);
  const stages = batchPipelineStages(plan, progress?.stepStates);
  const showPipeline = stages.length >= 2 || stages.some((stage) => stage.id === "transport");
  const archDiagnostics = extractArchitectureDiagnostics(plan);
  const atcGate = extractBatchAtcGateResult(plan);
  const transportCode = batchTransport(plan);
  const firstAtcStep = steps.find(
    (step) =>
      step.target?.type &&
      step.target?.name &&
      !isNewTransportSentinel(step.target.name) &&
      isAtcCheckableObjectType(step.target.type),
  );
  const batchAtcTarget: SapAtcOpenTarget | null = transportCode
    ? {
        scopeKind: "transport",
        trkorr: transportCode,
        ...(atcGate?.result
          ? { initialResult: atcGate.result, variant: atcGate.result.variant }
          : {}),
      }
    : firstAtcStep?.target
      ? {
          scopeKind: objectTypeCode(firstAtcStep.target.type) === "DEVC" ? "package" : "object",
          objectType: objectTypeCode(firstAtcStep.target.type),
          ...(objectTypeCode(firstAtcStep.target.type) === "DEVC"
            ? { packageName: firstAtcStep.target.name }
            : { objectName: firstAtcStep.target.name }),
          ...(atcGate?.result
            ? { initialResult: atcGate.result, variant: atcGate.result.variant }
            : {}),
        }
      : null;
  const triggerOpenAtc = (target: SapAtcOpenTarget) => {
    if (onOpenAtc) {
      onOpenAtc(target);
      return;
    }
    const wsId = plan.scope?.workspaceId || useSapStore.getState().activeWorkspaceId || "";
    if (wsId) {
      useSapStore.getState().openAtc(wsId, target);
    }
  };
  const gate = operationConfirmGate(plan, proof);
  const { title, description } = proposalSummary(plan);
  const createdAt = plan.createdAt ? Date.parse(plan.createdAt) : Number.NaN;
  const age = Number.isFinite(createdAt) ? relativeTimeRu(createdAt) : undefined;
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
  const isChecking = checking && !isSubmitting;
  const progressObject = [progress?.objectType, progress?.objectName].filter(Boolean).join(" ");
  const currentStep =
    progress && progress.totalSteps > 0
      ? {
          current: Math.min(progress.totalSteps, progress.stepIndex + 1),
          total: progress.totalSteps,
        }
      : steps.length > 1
        ? { current: 1, total: steps.length }
        : undefined;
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
  const firstStepTarget = steps.find(
    (step) => step.target?.name && !isNewTransportSentinel(step.target.name),
  )?.target;
  const checkObjectLabel =
    progressObject ||
    (firstStepTarget
      ? [firstStepTarget.type ? objectTypeCode(firstStepTarget.type) : "", firstStepTarget.name]
          .filter(Boolean)
          .join(" ")
      : "");
  const progressOverlay = isSubmitting
    ? {
        title: "Выполняется пакетная загрузка в SAP…",
        subtitle: submittingDetail,
        monoSubtitle: Boolean(progressObject),
        status: "Активация и запись в транспорт...",
        percent: progress?.pct,
        step: progress && progress.totalSteps > 1 ? currentStep : undefined,
      }
    : isChecking
      ? {
          title: currentStep
            ? `Проверка зависимостей ${currentStep.current}/${currentStep.total}...`
            : "Preflight-проверка пакета...",
          subtitle: checkObjectLabel
            ? `${checkObjectLabel} · preflight`
            : "Подготовка diff и проверка зависимостей",
          monoSubtitle: Boolean(checkObjectLabel),
          status: "Preflight-проверка перед публикацией",
          percent: progress?.pct,
          step: currentStep,
        }
      : undefined;
  const checkButtonLabel =
    isChecking && currentStep
      ? `Проверка ${currentStep.current}/${currentStep.total}...`
      : "Проверить";

  const preflightBadge = isChecking ? (
    <SapBadge
      className="border-primary/20 bg-accent text-accent-foreground dark:bg-accent"
      data-slot="sap-batch-preflight-badge"
      size="sm"
      variant="outline"
    >
      <span
        aria-hidden
        className="size-2.5 shrink-0 animate-spin rounded-full border-[1.5px] border-border/80 border-t-primary motion-reduce:animate-none"
      />
      <span>Preflight</span>
    </SapBadge>
  ) : null;

  const headerTransportChip = transportCode ? (
    onOpenTransport ? (
      <button
        aria-label={`Открыть запрос ${transportCode}`}
        className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-sm border border-input bg-popover px-1.5 font-sans font-medium text-3xs text-foreground leading-none tracking-tight tabular-nums transition-colors hover:bg-accent dark:bg-input/32"
        data-slot="sap-batch-transport-chip"
        onClick={() => onOpenTransport(transportCode)}
        type="button"
      >
        <PackageIcon aria-hidden className="size-2.5 shrink-0 text-muted-foreground" />
        <span className="sap-cap-trim leading-none">{transportCode}</span>
      </button>
    ) : (
      <span
        className="inline-flex h-5 items-center gap-1 rounded-sm border border-input bg-popover px-1.5 font-sans font-medium text-3xs text-foreground leading-none tracking-tight tabular-nums dark:bg-input/32"
        data-slot="sap-batch-transport-chip"
      >
        <PackageIcon aria-hidden className="size-2.5 shrink-0 text-muted-foreground" />
        <span className="sap-cap-trim leading-none">{transportCode}</span>
      </span>
    )
  ) : undefined;
  const headerBadge =
    headerTransportChip || preflightBadge ? (
      <span className="inline-flex items-center gap-1.5">
        {headerTransportChip}
        {preflightBadge}
      </span>
    ) : undefined;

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
              className="mr-auto text-error-foreground hover:bg-error-surface/60 hover:text-error-foreground"
              disabled={busy}
              onClick={onStartReject}
              size="sm"
              variant="ghost"
            >
              Отклонить
            </SapButton>
            {gate.canConfirm ? (
              <div className="flex items-center gap-2">
                {batchAtcTarget ? (
                  <SapButton
                    data-slot="sap-batch-open-atc"
                    disabled={busy}
                    onClick={() => triggerOpenAtc(batchAtcTarget)}
                    size="sm"
                    variant="outline"
                  >
                    <ShieldCheckIcon aria-hidden className="size-3.5" />
                    ATC
                  </SapButton>
                ) : null}
                <SapButton disabled={busy} onClick={onDiff} size="sm" variant="outline">
                  Diff
                </SapButton>
                <SapButton
                  disabled={busy}
                  onClick={onConfirm}
                  size="sm"
                  variant={isDangerPrimary ? "destructive" : "accent"}
                >
                  <CheckIcon aria-hidden className="size-3.5" />
                  Подтвердить
                </SapButton>
              </div>
            ) : (
              <div className="flex items-center gap-2">
                {batchAtcTarget ? (
                  <SapButton
                    data-slot="sap-batch-open-atc"
                    disabled={busy}
                    onClick={() => triggerOpenAtc(batchAtcTarget)}
                    size="sm"
                    variant="outline"
                  >
                    <ShieldCheckIcon aria-hidden className="size-3.5" />
                    ATC
                  </SapButton>
                ) : null}
                <SapButton
                  disabled={busy || isChecking}
                  loading={isChecking}
                  onClick={onDiff}
                  size="sm"
                  variant={isDangerPrimary ? "destructive" : "accent"}
                >
                  {checkButtonLabel}
                </SapButton>
              </div>
            )}
          </>
        ) : plan.state === "partial_stopped" ? (
          <>
            <SapButton
              className="mr-auto text-error-foreground hover:bg-error-surface/60 hover:text-error-foreground"
              disabled={busy}
              onClick={onCloseBatch}
              size="sm"
              variant="ghost"
            >
              Закрыть
            </SapButton>
            {recovery.canPrepareRemaining ? (
              <SapButton disabled={busy} onClick={onPrepareRemaining} size="sm" variant="outline">
                <RefreshCwIcon aria-hidden className="size-3" />
                Повторить с упавшего шага ({recovery.remaining})
              </SapButton>
            ) : null}
          </>
        ) : null
      }
      age={age}
      danger={plan.state === "pending" && !orphaned && isDangerPrimary}
      description={description}
      headerBadge={headerBadge}
      orphaned={orphaned}
      orphanedWorkspaceId={plan.scope?.workspaceId}
      planName={plan.name}
      profile={mismatched ?? profile}
      progressOverlay={progressOverlay}
      routeProven={routeProven}
      showTarget={showTarget}
      state={plan.state}
      stats={plan.diffStats}
      title={title ?? `Пакетная загрузка (${steps.length})`}
    >
      {plan.destructiveWarning ? (
        <SapAlert title="Удаление столбцов может привести к потере данных" tone="danger">
          {plan.destructiveWarning}
        </SapAlert>
      ) : null}

      {showPipeline ? <BatchPipelineChain stages={stages} /> : null}

      {archDiagnostics ? (
        <div
          className={cn(
            "flex min-w-0 items-start gap-2.5 rounded-[var(--control-radius)] border px-3 py-2 text-2xs",
            archDiagnostics.errors > 0
              ? "border-error/70 bg-error-surface text-error-foreground"
              : "border-warning/70 bg-warning-surface text-warning-foreground",
          )}
          data-slot="sap-batch-architecture-banner"
          role="alert"
        >
          <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <div className="font-semibold leading-snug">
              {`sap-architecture.json · ${archDiagnostics.warnings} предупреждений · ${archDiagnostics.errors} блокирующих ошибок`}
            </div>
            {archDiagnostics.items.map((item) => (
              <div
                className="break-words text-foreground leading-snug"
                key={`${item.severity}:${item.rule ?? "rule"}:${item.message}`}
              >
                {item.rule ? (
                  <span className="mr-1 font-mono font-medium">{`${item.rule}:`}</span>
                ) : null}
                <span>{item.message}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {atcGate ? (
        <AtcSummaryCard
          busy={busy}
          onFixP1={onFixAtcP1}
          onOpenAll={batchAtcTarget ? () => triggerOpenAtc(batchAtcTarget) : undefined}
          profile={mismatched ?? profile}
          result={atcGate.result}
          targetLabel={transportCode ?? undefined}
        />
      ) : null}

      {steps.length > 0 ? (
        <BatchStepsDisclosure
          deferredCount={deferredSteps.length}
          initialExpanded={initialStepsExpanded}
          plan={plan}
          progress={progress}
          steps={steps}
        />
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
    </MrApprovalCard>
  );
}
