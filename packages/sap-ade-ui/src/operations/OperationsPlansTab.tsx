import { RefreshCwIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { useSapStore } from "../core/sapStore";
import {
  confirmOperationTimeoutMs,
  loadDiffSnapshotPayload,
  SapRpcError,
  type SapApiClient,
} from "../core/sapApiClient";
import {
  batchStepAfter,
  batchStepStatus,
  destructiveImpact,
  getPlanOutcome,
  hasDeferredDiff,
  operationName,
  parsePlanErrorFields,
  planDescription,
  planTransport,
  targetTone,
  type Plan,
  type PlanOutcomeTone,
  type PlanState,
  type Profile,
  type RecoveryReview,
} from "../core/models";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { cn } from "../core/ui/cn";
import {
  clearRenderedProof,
  forgetPlanDiffToken,
  getPlanDiffToken,
  getRenderedProof,
  rememberPlanDiffToken,
  type RenderedDiffProof,
} from "../diff/renderedProofRegistry";
import { extractSapErrorCode } from "../diff/useDiffProvenance";
import { DeferredSyntaxBadge } from "../worktree/DeferredSyntaxBadge";
import { ReconciliationCardSummary, ReconciliationModal } from "../worktree/ReconciliationModal";
import { formatResumeBatchStatus } from "../worktree/reconciliationModel";
import { formatBatchStepLabel } from "../worktree/worktreeHelpers";
import { operationErrorMessage as errorMessage } from "./errorText";

interface BoundRecoveryReview {
  readonly planId: string;
  readonly review: RecoveryReview;
}

export function canConfirmPlan(
  proof: RenderedDiffProof | null | undefined,
  uncertain: boolean,
): boolean {
  return Boolean(proof?.canApprove) && !uncertain;
}

export function canSelectPlan(busy: boolean): boolean {
  return !busy;
}

function PlanPreview({
  preview,
  title = "Предпросмотр",
}: {
  readonly preview: unknown;
  readonly title?: string | undefined;
}) {
  return (
    <SapCollapsible title={title}>
      <pre className="max-h-72 overflow-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs leading-5 tabular-nums">
        {JSON.stringify(preview, null, 2)}
      </pre>
    </SapCollapsible>
  );
}

function planOutcomeBadgeVariant(
  tone: PlanOutcomeTone,
): "error" | "success" | "warning" | "outline" {
  if (tone === "danger") return "error";
  if (tone === "success") return "success";
  if (tone === "warning") return "warning";
  return "outline";
}

function formatPlanErrorText(error: Plan["error"]): string {
  if (typeof error === "string" && error.trim()) return error.trim();
  const fields = parsePlanErrorFields(error);
  if (fields) {
    const primary = fields.message || fields.detail;
    const base = [fields.code ? `[${fields.code}]` : "", primary].filter(Boolean).join(" ");
    if (base && fields.nextAction && !base.includes(fields.nextAction)) {
      return `${base} ${fields.nextAction}`;
    }
    if (base) return base;
    if (fields.nextAction) return fields.nextAction;
  }
  return "Ошибка проверки до записи в SAP.";
}

function StructuredPlanError({
  error,
  state,
}: {
  readonly error: NonNullable<Plan["error"]>;
  readonly state: PlanState;
}) {
  const fields = typeof error === "string" ? null : parsePlanErrorFields(error);
  if (fields && (fields.message || fields.detail || fields.nextAction)) {
    const { code, message, detail, nextAction } = fields;
    const baseTitle = state === "failed_preflight" ? "Ошибка проверки" : "Ошибка";
    return (
      <SapAlert title={code ? `${baseTitle} (${code})` : baseTitle} tone="danger">
        <div className="flex flex-col gap-1">
          {message ? <span>{message}</span> : null}
          {detail && detail !== message ? (
            <span className="text-muted-foreground">{detail}</span>
          ) : null}
          {nextAction && !message.includes(nextAction) && !detail.includes(nextAction) ? (
            <span className="font-medium">{nextAction}</span>
          ) : null}
        </div>
      </SapAlert>
    );
  }
  return (
    <pre className="max-h-40 overflow-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs leading-5 tabular-nums">
      {typeof error === "string" ? error : JSON.stringify(error, null, 2)}
    </pre>
  );
}

export interface OperationsPlansTabProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly nav: SapLaneNavigation;
  readonly plans: readonly Plan[] | null;
  readonly loading: boolean;
  readonly refreshing: boolean;
  readonly profile: Profile;
  readonly onRefresh: () => void;
  readonly initialSelectedId?: string | null | undefined;
}

export function OperationsPlansTab({
  client,
  workspaceId,
  nav,
  plans,
  loading,
  refreshing,
  profile,
  onRefresh,
  initialSelectedId = null,
}: OperationsPlansTabProps) {
  const [selectedId, setSelectedId] = useState<string | null>(initialSelectedId);
  const selectedIdRef = useRef<string | null>(initialSelectedId);
  const [preview, setPreview] = useState<{ planId: string; plan: Plan } | null>(null);
  const [uncertainIds, setUncertainIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const bannerScopeKey = `${workspaceId}\0${selectedId ?? ""}`;
  const errorBanner = useScopedBanner(bannerScopeKey);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const messageBanner = useScopedBanner(bannerScopeKey);
  const message = messageBanner.value;
  const setMessage = messageBanner.set;
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [recoveryArgsFile, setRecoveryArgsFile] = useState("");
  const [recoveryReview, setRecoveryReview] = useState<BoundRecoveryReview | null>(null);
  const [reconciliationModalOpen, setReconciliationModalOpen] = useState(false);
  const [reconciled, setReconciled] = useState(false);
  const mountedRef = useRef(true);
  const actionAbort = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight operations RPCs and stops late responses when the plans tab unmounts
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      actionAbort.current?.abort();
    };
  }, []);

  const selected = useMemo(
    () => plans?.find((plan) => plan.id === selectedId) ?? null,
    [plans, selectedId],
  );
  const effectivePreview =
    preview && selected && preview.planId === selected.id
      ? preview.plan.preview
      : selected?.preview;
  const deferredDiff = hasDeferredDiff(effectivePreview);
  const token = selected ? getPlanDiffToken(workspaceId, selected.id) : undefined;
  const proof = selected && token ? getRenderedProof(workspaceId, token) : undefined;
  const uncertain = Boolean(selected && uncertainIds.has(selected.id));
  const reviewed = canConfirmPlan(proof, uncertain);
  const boundReview =
    recoveryReview && selected && recoveryReview.planId === selected.id
      ? recoveryReview.review
      : null;

  const isActive = (targetPlanId: string, signal: AbortSignal) =>
    mountedRef.current && !signal.aborted && selectedIdRef.current === targetPlanId;

  const run = (action: (signal: AbortSignal) => Promise<void>) => {
    if (busy) return;
    actionAbort.current?.abort();
    const controller = new AbortController();
    actionAbort.current = controller;
    setBusy(true);
    setError("");
    setMessage("");
    void (async () => {
      try {
        await action(controller.signal);
      } catch (failure) {
        if (mountedRef.current && !controller.signal.aborted) {
          setError(errorMessage(failure, "Не удалось выполнить операцию."));
        }
      } finally {
        if (actionAbort.current === controller) {
          actionAbort.current = null;
          if (mountedRef.current) setBusy(false);
        }
      }
    })();
  };

  const selectPlan = (plan: Plan) => {
    if (!canSelectPlan(busy)) return;
    selectedIdRef.current = plan.id;
    setSelectedId(plan.id);
    setPreview(null);
    setError("");
    setMessage("");
    setConfirmDismiss(false);
    setRecoveryReview(null);
    setReconciliationModalOpen(false);
    setRecoveryArgsFile("");
    setReconciled(false);
  };

  const addUncertain = (planId: string) => {
    setUncertainIds((current) => {
      const next = new Set(current);
      next.add(planId);
      return next;
    });
  };

  const removeUncertain = (planId: string) => {
    setUncertainIds((current) => {
      if (!current.has(planId)) return current;
      const next = new Set(current);
      next.delete(planId);
      return next;
    });
  };

  const loadPreview = () => {
    if (!selected) return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        const result = await client.request(
          "sap.operations.preview",
          { id: targetPlanId, workspaceId },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        setPreview({ plan: result, planId: targetPlanId });
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось загрузить сравнение."));
        }
      }
    });
  };

  const openDiff = () => {
    if (!selected) return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        const result = await client.request(
          "sap.operations.diff",
          { id: targetPlanId, workspaceId },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        if (!result.token) throw new Error("Предпросмотр не содержит токен сравнения.");
        rememberPlanDiffToken(workspaceId, targetPlanId, result.token);
        const payload = await loadDiffSnapshotPayload(client, workspaceId, result, { signal });
        if (!isActive(targetPlanId, signal)) return;
        if (payload) nav.openDiff(payload);
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось открыть Diff SAP."));
        }
      }
    });
  };

  const confirm = () => {
    if (!selected || !token || !proof || !canConfirmPlan(proof, uncertain)) return;
    const targetPlanId = selected.id;
    const stepCount = selected.steps?.length;
    const confirmToken = proof.token;
    const reviewDigest = proof.reviewDigest;
    run(async (signal) => {
      try {
        const result = await client.request(
          "sap.operations.confirm",
          {
            confirmed: true,
            id: targetPlanId,
            reviewDigest,
            token: confirmToken,
            workspaceId,
          },
          {
            signal,
            timeoutMs: confirmOperationTimeoutMs(stepCount),
            caller: { surface: "panel", contributionId: "operations", workspaceId },
          },
        );
        if (!isActive(targetPlanId, signal)) return;
        clearRenderedProof(workspaceId, confirmToken);
        forgetPlanDiffToken(workspaceId, targetPlanId);
        if (result.state === "failed_preflight") {
          removeUncertain(targetPlanId);
          setError(formatPlanErrorText(result.error));
        } else if (result.state === "unknown") {
          addUncertain(targetPlanId);
          const errObj =
            result.error && typeof result.error === "object" && !Array.isArray(result.error)
              ? (result.error as Readonly<Record<string, unknown>>)
              : null;
          const code = typeof errObj?.code === "string" ? errObj.code : undefined;
          const errMsg = typeof errObj?.message === "string" ? errObj.message : undefined;
          const detail = [code ? `[${code}]` : "", errMsg].filter(Boolean).join(" ");
          setMessage(detail || "Итог операции неизвестен. Проверьте состояние в SAP и CTS.");
        } else {
          removeUncertain(targetPlanId);
          setMessage(`План SAP: ${getPlanOutcome(result.state).label}.`);
        }
        onRefresh();
      } catch (failure) {
        if (!isActive(targetPlanId, signal)) return;
        clearRenderedProof(workspaceId, confirmToken);
        forgetPlanDiffToken(workspaceId, targetPlanId);
        const uncertainFailure =
          !(failure instanceof SapRpcError && failure.deterministicRejection) ||
          (failure instanceof SapRpcError && failure.reviewState === "unknown");
        if (uncertainFailure) {
          addUncertain(targetPlanId);
          const code = extractSapErrorCode(failure);
          const rawMessage = errorMessage(failure, "");
          const detail = [code ? `[${code}]` : "", rawMessage].filter(Boolean).join(" ");
          setMessage(detail || "Итог операции неизвестен. Проверьте состояние в SAP и CTS.");
        } else {
          setError(errorMessage(failure, "Не удалось подтвердить план."));
        }
        onRefresh();
      }
    });
  };

  const dismiss = () => {
    if (!selected) return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        const result = await client.request(
          "sap.operations.dismiss",
          { id: targetPlanId, workspaceId },
          {
            signal,
            caller: { surface: "panel", contributionId: "operations", workspaceId },
          },
        );
        if (!isActive(targetPlanId, signal)) return;
        if (token) clearRenderedProof(workspaceId, token);
        forgetPlanDiffToken(workspaceId, targetPlanId);
        removeUncertain(targetPlanId);
        setConfirmDismiss(false);
        setMessage(`План SAP: ${getPlanOutcome(result.state).label}.`);
        onRefresh();
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось отклонить план."));
        }
      }
    });
  };

  const prepareRemaining = () => {
    if (!selected) return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        await client.request(
          "sap.operations.prepareRemaining",
          { id: targetPlanId, workspaceId },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        setMessage("Оставшиеся шаги подготовлены.");
        onRefresh();
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось подготовить оставшиеся шаги."));
        }
      }
    });
  };

  const inspectUnknown = () => {
    if (!selected || selected.state !== "unknown") return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        setRecoveryReview(null);
        setReconciled(false);
        const review = await client.request(
          "sap.operations.recovery.inspect",
          {
            id: targetPlanId,
            ownPlan: true,
            workspaceId,
            ...(recoveryArgsFile.trim() ? { argsFile: recoveryArgsFile.trim() } : {}),
          },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        setRecoveryReview({ planId: targetPlanId, review });
        setReconciliationModalOpen(true);
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось сверить операцию с SAP."));
        }
      }
    });
  };

  const dismissUnknown = () => {
    if (!selected || selected.state !== "unknown") return;
    if (!boundReview?.token || !reconciled) return;
    const targetPlanId = selected.id;
    const reviewToken = boundReview.token;
    run(async (signal) => {
      try {
        const result = await client.request(
          "sap.operations.recovery.dismiss",
          { confirmed: true, id: targetPlanId, ownPlan: true, token: reviewToken, workspaceId },
          { signal },
        );
        if (!isActive(targetPlanId, signal)) return;
        removeUncertain(targetPlanId);
        setMessage(`Сверка завершена: ${getPlanOutcome(result.state).label}.`);
        setRecoveryReview(null);
        setReconciliationModalOpen(false);
        setReconciled(false);
        setRecoveryArgsFile("");
        onRefresh();
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось завершить сверку."));
        }
      }
    });
  };

  const resumeFromReconciliation = () => {
    if (!selected || selected.state !== "unknown") return;
    if (
      !boundReview?.token ||
      !reconciled ||
      !boundReview.canResumeAfterReconcile ||
      typeof boundReview.resumeFromStepIndex !== "number"
    ) {
      return;
    }
    const targetPlanId = selected.id;
    const reviewToken = boundReview.token;
    const resumeFromStepIndex = boundReview.resumeFromStepIndex;
    const fallbackStepCount = boundReview.resumeStepCount;
    run(async (signal) => {
      try {
        const nextPlan = await client.request(
          "sap.operations.prepareRemaining",
          { id: targetPlanId, recoveryToken: reviewToken, workspaceId },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        removeUncertain(targetPlanId);
        setRecoveryReview(null);
        setReconciliationModalOpen(false);
        setReconciled(false);
        setRecoveryArgsFile("");
        setConfirmDismiss(false);
        setPreview(null);
        if (nextPlan.id) {
          selectedIdRef.current = nextPlan.id;
          setSelectedId(nextPlan.id);
        }
        const statusMessage = formatResumeBatchStatus(
          resumeFromStepIndex,
          nextPlan.steps?.length ?? fallbackStepCount,
        );
        setMessage(statusMessage);
        onRefresh();
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось подготовить продолжение батча."));
        }
      }
    });
  };

  const showPlansSkeleton = useDelayedLoading(loading);

  if (loading) {
    return showPlansSkeleton ? (
      <SapTreeListSkeleton className="p-3" count={5} label="Загрузка планов операций" />
    ) : null;
  }

  const impact = selected ? destructiveImpact(selected) : undefined;
  const remainingSteps = selected?.steps?.filter((step) => step.state !== "confirmed").length ?? 0;
  const checkedSteps = selected?.steps?.filter((step) => step.state === "confirmed").length ?? 0;
  const isPrd = targetTone(`${profile.system} ${profile.label}`) === "danger";
  const destructiveConfirm =
    isPrd || Boolean(selected?.destructiveWarning) || Boolean(impact?.destructive);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-background px-2.5 py-1">
        <span className="font-mono text-2xs text-muted-foreground tabular-nums">
          {plans?.length ? `${plans.length}` : ""}
        </span>
        <SapButton
          onClick={onRefresh}
          pending={refreshing}
          pendingLabel="Обновляем…"
          size="xs"
          variant="ghost"
        >
          <RefreshCwIcon aria-hidden />
          Обновить
        </SapButton>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        <ul className="w-56 shrink-0 divide-y divide-border/50 overflow-y-auto border-border/60 border-r bg-background p-1">
          {plans?.length === 0 ? (
            <li className="px-2 py-3 text-muted-foreground text-xs">Планов пока нет.</li>
          ) : (
            plans?.map((plan) => {
              const current = plan.id === selected?.id;
              const transport = planTransport(plan);
              return (
                <li key={plan.id}>
                  <button
                    aria-current={current ? "true" : undefined}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64",
                      current ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                    )}
                    disabled={busy}
                    onClick={() => selectPlan(plan)}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      <span className="min-w-0 flex-1 truncate font-medium text-xs">
                        {operationName(plan.name)}
                      </span>
                      <SapBadge
                        size="sm"
                        variant={planOutcomeBadgeVariant(getPlanOutcome(plan.state).tone)}
                      >
                        {getPlanOutcome(plan.state).label}
                      </SapBadge>
                    </span>
                    <span className="min-w-0 truncate text-2xs text-muted-foreground">
                      {planDescription(plan)}
                    </span>
                    <span className="flex min-w-0 items-center justify-between gap-1 font-mono text-2xs text-muted-foreground tabular-nums">
                      <span className="min-w-0 truncate">{plan.name}</span>
                      {transport && transport !== "-" ? (
                        <span className="shrink-0">{transport}</span>
                      ) : null}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="min-h-0 min-w-0 flex-1 space-y-2 overflow-y-auto p-2.5">
          {error ? (
            <SapAlert onDismiss={errorBanner.clear} title="Операция не выполнена" tone="danger">
              {error}
            </SapAlert>
          ) : null}
          {message ? (
            <SapAlert
              autoDismissMs={uncertain ? undefined : DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
              dismissKey={messageBanner.seq}
              onDismiss={messageBanner.clear}
              tone={uncertain ? "warning" : "success"}
            >
              {message}
            </SapAlert>
          ) : null}
          {!selected ? (
            <SapEmptyState compact title="План не выбран" />
          ) : (
            <SapCard className="border-border/60 bg-card/40" padding="sm">
              <div className="flex min-w-0 flex-col gap-2.5">
                <div className="flex min-w-0 items-center gap-1.5 border-border/50 border-b pb-2">
                  <span className="min-w-0 flex-1 truncate font-semibold text-foreground text-sm">
                    {operationName(selected.name)}
                  </span>
                  <SapBadge
                    size="sm"
                    variant={
                      selected.state === "pending"
                        ? "warning"
                        : planOutcomeBadgeVariant(getPlanOutcome(selected.state).tone)
                    }
                  >
                    {getPlanOutcome(selected.state).label}
                  </SapBadge>
                </div>
                <SapKeyValue
                  dense
                  items={[
                    { label: "Операция", mono: true, value: selected.name },
                    { label: "Запрос", mono: true, value: planTransport(selected) },
                    {
                      label: "Объекты",
                      value: selected.steps?.length
                        ? `${checkedSteps} из ${selected.steps.length} подтверждено`
                        : planDescription(selected),
                    },
                  ]}
                />
                {selected.steps && selected.steps.length > 0 ? (
                  <ul
                    className="flex flex-col gap-1 rounded-lg border border-border/50 bg-background/60 p-2"
                    data-slot="sap-plan-steps"
                  >
                    {selected.steps.map((step) => {
                      const label = formatBatchStepLabel(step, selected);
                      const isDeferred = step.syntaxMode === "deferred_upstream";
                      const afterLabel = isDeferred
                        ? batchStepAfter(step, selected.steps!)
                        : undefined;
                      const deps = (step.dependsOn ?? [])
                        .map((item) => item.trim())
                        .filter(Boolean);
                      return (
                        <li
                          className="flex min-w-0 flex-col gap-0.5 text-2xs"
                          key={step.id ?? `${step.index}:${step.name}`}
                        >
                          <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                            <span className="flex min-w-0 items-center gap-1.5">
                              <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                                #{step.index + 1}
                              </span>
                              <span className="min-w-0 truncate font-mono text-foreground">
                                {label.primary}
                              </span>
                            </span>
                            {isDeferred ? (
                              <DeferredSyntaxBadge afterLabel={afterLabel} dependsOn={deps} />
                            ) : (
                              <span className="shrink-0 text-muted-foreground">
                                {batchStepStatus(step, selected.steps!)}
                              </span>
                            )}
                          </div>
                          {isDeferred && deps.length > 0 ? (
                            <span className="truncate pl-5 font-mono text-3xs text-muted-foreground">
                              После активации: {deps.join(", ")}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                ) : null}
                {selected.state === "unknown" || uncertain ? (
                  <SapAlert title="Результат требует проверки" tone="warning">
                    Проверьте объект и запрос в SAP. Повторное подтверждение заблокировано до
                    завершения сверки.
                  </SapAlert>
                ) : null}
                {selected.destructiveWarning ? (
                  <SapAlert title="Опасное изменение" tone="warning">
                    {selected.destructiveWarning}
                  </SapAlert>
                ) : null}
                {impact?.destructive ? (
                  <SapAlert title="Удаление объекта" tone="danger">
                    <span className="flex flex-col gap-1">
                      {impact.whereUsed !== null ? (
                        <span>Использований в SAP: {impact.whereUsed}.</span>
                      ) : null}
                      {impact.tableHasRows === true ? (
                        <span>Таблица содержит строки: данные могут быть потеряны.</span>
                      ) : null}
                      {impact.tableUnverified ? (
                        <span>Наличие строк в таблице не проверено.</span>
                      ) : null}
                    </span>
                  </SapAlert>
                ) : null}
                {selected.error !== undefined && selected.error !== null ? (
                  <StructuredPlanError error={selected.error} state={selected.state} />
                ) : null}
                {deferredDiff && selected.state === "pending" ? (
                  <SapButton disabled={busy} onClick={loadPreview} size="sm" variant="outline">
                    Загрузить сравнение для проверки
                  </SapButton>
                ) : null}
                {selected.state === "pending" ? (
                  <SapButton disabled={busy} onClick={openDiff} size="sm" variant="outline">
                    Diff SAP
                  </SapButton>
                ) : null}
                {selected.state === "pending" && !reviewed ? (
                  <p className="text-2xs text-muted-foreground">
                    {uncertain
                      ? "Итог операции неизвестен. Проверьте состояние в SAP и CTS."
                      : "Откройте Diff SAP и дождитесь проверки отображаемого снимка."}
                  </p>
                ) : null}
                <PlanPreview preview={effectivePreview ?? selected.preview} />
                {selected.result !== undefined ? (
                  <PlanPreview preview={selected.result} title="Результат" />
                ) : null}

                {selected.state === "pending" ? (
                  <div className="flex flex-wrap items-center gap-1.5 border-border/50 border-t pt-2">
                    <SapButton
                      disabled={busy || !reviewed || uncertain}
                      loading={busy}
                      onClick={confirm}
                      size="sm"
                      variant={destructiveConfirm ? "destructive" : "default"}
                    >
                      Подтвердить
                    </SapButton>
                    {confirmDismiss ? (
                      <>
                        <SapButton
                          disabled={busy}
                          onClick={dismiss}
                          size="sm"
                          variant="destructive"
                        >
                          Отклонить план
                        </SapButton>
                        <SapButton
                          onClick={() => setConfirmDismiss(false)}
                          size="sm"
                          variant="ghost"
                        >
                          Отмена
                        </SapButton>
                      </>
                    ) : (
                      <SapButton
                        disabled={busy}
                        onClick={() => setConfirmDismiss(true)}
                        size="sm"
                        variant="destructive-outline"
                      >
                        Отклонить…
                      </SapButton>
                    )}
                  </div>
                ) : null}

                {selected.state === "partial_stopped" && selected.canPrepareRemaining ? (
                  <SapButton disabled={busy} onClick={prepareRemaining} size="sm" variant="outline">
                    Повторить с упавшего шага ({remainingSteps})
                  </SapButton>
                ) : null}

                {selected.state === "unknown" ? (
                  <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/32 bg-warning-surface/30 p-2.5">
                    <p className="font-medium text-xs">Сверка с SAP и CTS</p>
                    {selected.recoveryArgsFileRequired ? (
                      <SapInput
                        aria-label="Путь к копии аргументов JSON"
                        className="h-7 rounded-md font-mono text-xs sm:h-7"
                        disabled={busy}
                        onChange={(event) => {
                          setRecoveryArgsFile(event.currentTarget.value);
                          setRecoveryReview(null);
                          setReconciled(false);
                        }}
                        placeholder="Путь к копии аргументов JSON"
                        value={recoveryArgsFile}
                      />
                    ) : null}
                    <SapButton
                      disabled={
                        busy ||
                        Boolean(selected.recoveryArgsFileRequired && !recoveryArgsFile.trim())
                      }
                      onClick={inspectUnknown}
                      size="sm"
                      variant="outline"
                    >
                      Сверить с SAP и CTS
                    </SapButton>
                    {boundReview ? (
                      <ReconciliationCardSummary
                        busy={busy}
                        inspection={boundReview}
                        onOpenModal={() => setReconciliationModalOpen(true)}
                        onRetry={inspectUnknown}
                        plan={selected}
                      />
                    ) : null}
                  </div>
                ) : null}
              </div>
            </SapCard>
          )}
        </div>
      </div>

      <ReconciliationModal
        busy={busy}
        checked={reconciled}
        inspection={boundReview}
        onCheckedChange={setReconciled}
        onOpenChange={setReconciliationModalOpen}
        onResolve={dismissUnknown}
        onResumeBatch={resumeFromReconciliation}
        onRetry={inspectUnknown}
        onSendToChat={(text) => {
          void dispatchSapAgentActionViaNav(
            nav,
            {
              kind: "reconcile_report",
              planId: selected?.id,
              markdown: text,
              environment: normalizeSapLandscapeEnv(profile),
              explicit: true,
            },
            useSapStore.getState().agentDeliveryMode,
          );
        }}
        open={Boolean(reconciliationModalOpen && selected && boundReview)}
        plan={selected}
        profile={profile}
      />
    </div>
  );
}
