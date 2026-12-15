import {
  AlertTriangleIcon,
  ArrowRightIcon,
  CheckCircle2Icon,
  CheckIcon,
  ClockIcon,
  LoaderCircleIcon,
  PackageIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { Fragment } from "react";
import { AtcSummaryCard, extractBatchAtcGateResult, isAtcCheckableObjectType } from "../atc/index";
import type { BatchStep, Plan, RecoveryReview, TargetProfile } from "../core/models";
import type {
  PublishBatchPackageSummary,
  PublishBatchStepPackageMeta,
  SapAtcFinding,
  SapOperationProgressEvent,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import type { SapAtcOpenTarget } from "../core/sapViews";
import {
  asJsonObject,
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
import { cn } from "../core/ui/cn";
import { MrApprovalCard } from "./MrApprovalCard";
import { ReconciliationCardSummary } from "./ReconciliationModal";
import {
  argsFileMissing,
  batchPipelineStages,
  batchRecovery,
  isPrdProfile,
  operationConfirmGate,
  type ApprovalProof,
  type BatchPipelineStage,
} from "./worktreeHelpers";

export const DEFAULT_PACKAGE_CREATION_NOTE = "DEVC создаётся первым до объектов пакета";

function readTrimmedString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

export function extractBatchStepPackageMeta(
  step: BatchStep,
  fallbackIndex = 0,
): PublishBatchStepPackageMeta {
  const record = asJsonObject(step as never);
  const targetType = step.target?.type ? objectTypeCode(step.target.type) : "";
  const isPackageCreation =
    record?.isPackageCreation === true ||
    step.name === "sap_create_package" ||
    targetType === "DEVC";
  const order = typeof record?.order === "number" ? record.order : (step.index ?? fallbackIndex);
  const firstStep = record?.firstStep === true || (isPackageCreation && order === 0);
  const autoCreated = record?.autoCreated === true;
  const targetPackage =
    readTrimmedString(record?.targetPackage) ??
    readTrimmedString(record?.packageName) ??
    (isPackageCreation ? readTrimmedString(step.target?.name) : undefined);
  const superPackage = readTrimmedString(record?.superPackage);
  const description = readTrimmedString(record?.description);
  const tier = typeof record?.tier === "number" ? record.tier : undefined;
  const subTier = readTrimmedString(record?.subTier);
  const tierLabel = readTrimmedString(record?.tierLabel);
  const createdUpstream = record?.createdUpstream === true ? true : undefined;

  return {
    order,
    ...(tier !== undefined ? { tier } : {}),
    ...(subTier ? { subTier } : {}),
    ...(tierLabel ? { tierLabel } : {}),
    isPackageCreation,
    firstStep,
    autoCreated,
    ...(createdUpstream ? { createdUpstream } : {}),
    ...(targetPackage ? { targetPackage } : {}),
    ...(superPackage ? { superPackage } : {}),
    ...(description ? { description } : {}),
  };
}

export function extractBatchPackageCreationSummary(plan: Plan): PublishBatchPackageSummary {
  const summary = asJsonObject(plan.summary);
  const fromSummary = Array.isArray(summary?.createdPackages)
    ? summary.createdPackages
        .map((value) => readTrimmedString(value))
        .filter((value): value is string => Boolean(value))
    : [];
  const fromSteps = (plan.steps ?? [])
    .map((step, idx) => extractBatchStepPackageMeta(step, idx))
    .filter((meta) => meta.isPackageCreation)
    .map((meta) => meta.targetPackage)
    .filter((value): value is string => Boolean(value));
  const createdPackages = fromSummary.length > 0 ? fromSummary : [...new Set(fromSteps)];
  const hasPackageCreation = summary?.hasPackageCreation === true || createdPackages.length > 0;
  const rawNote = readTrimmedString(summary?.packageCreationNote);
  const packageCreationNote = hasPackageCreation
    ? (rawNote ?? DEFAULT_PACKAGE_CREATION_NOTE)
    : undefined;
  return {
    hasPackageCreation,
    createdPackages,
    ...(packageCreationNote ? { packageCreationNote } : {}),
  };
}

export function resolveBatchStepActionLabel(
  step: BatchStep,
  isPackageCreation: boolean,
): "Создать" | "Изменить" | null {
  if (isPackageCreation) return "Создать";
  const name = step.name.toLowerCase();
  if (name.includes("create")) return "Создать";
  if (
    name.includes("update") ||
    name.includes("write") ||
    name.includes("save") ||
    name.includes("modify") ||
    name.includes("edit") ||
    name.includes("patch") ||
    name.includes("upload")
  ) {
    return "Изменить";
  }
  return null;
}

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

interface BatchPipelineDisplayStage {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly detail?: string | undefined;
  readonly status: BatchPipelineStage["status"];
}

function BatchPipelineChain({ stages }: { readonly stages: readonly BatchPipelineDisplayStage[] }) {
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
  const recovery = batchRecovery(plan);
  const packageSummary = extractBatchPackageCreationSummary(plan);
  const baseStages: readonly BatchPipelineDisplayStage[] = batchPipelineStages(
    plan,
    progress?.stepStates,
  );
  const stages: readonly BatchPipelineDisplayStage[] =
    packageSummary.hasPackageCreation && !baseStages.some((stage) => stage.id === "devc")
      ? [
          {
            id: "devc",
            label: "DEVC",
            count: packageSummary.createdPackages.length || 1,
            detail: packageSummary.createdPackages[0],
            status:
              steps[0] &&
              extractBatchStepPackageMeta(steps[0], 0).isPackageCreation &&
              resolveBatchStepStatus(steps[0], plan, progress?.stepStates?.[steps[0].index]) ===
                "approved"
                ? "confirmed"
                : "pending",
          },
          ...baseStages,
        ]
      : baseStages;
  const showPipeline =
    stages.length >= 2 || stages.some((stage) => stage.id === "transport" || stage.id === "devc");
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

      {packageSummary.hasPackageCreation ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/25 px-3 py-2 text-2xs"
          data-slot="sap-batch-package-creation-banner"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <PackageIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="text-foreground">
              {packageSummary.packageCreationNote ?? DEFAULT_PACKAGE_CREATION_NOTE}
            </span>
          </div>
          {packageSummary.createdPackages.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              {packageSummary.createdPackages.map((pkg) => (
                <SapBadge className="font-mono" key={pkg} size="sm" variant="info">
                  {pkg}
                </SapBadge>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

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
          threshold={atcGate.threshold}
          violatingFindings={atcGate.violatingFindings}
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
