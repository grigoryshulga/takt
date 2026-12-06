import { CheckCircle2Icon, GitCompareArrowsIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import {
  destructiveImpact,
  hasDeferredDiff,
  operationName,
  planDescription,
  planOutcomes,
  planTransport,
  readDiffDocument,
  type DiffSnapshotPayload,
  type JsonValue,
  type Plan,
  type Profile,
  type RecoveryReview,
} from "../core/models";
import type { SapOperationsPreviewResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn } from "../core/ui/cn";
import {
  clearRenderedProof,
  forgetPlanDiffToken,
  getPlanDiffToken,
  getRenderedProof,
  rememberPlanDiffToken,
  type RenderedDiffProof,
} from "../diff/renderedProofRegistry";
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

export function payloadFromPreview(preview: SapOperationsPreviewResult): DiffSnapshotPayload {
  if (!preview.rawText) throw new Error("Предпросмотр не содержит сравнения.");
  const document = readDiffDocument(preview.rawText);
  return {
    ...document,
    rawText: preview.rawText,
    state: "confirmed",
    viewKind: "diff",
    ...(preview.token ? { token: preview.token } : {}),
    ...(preview.reviewDigest ? { reviewDigest: preview.reviewDigest } : {}),
  };
}

function PlanPreview({ preview }: { readonly preview: unknown }) {
  return (
    <SapCollapsible title="Предпросмотр">
      <pre className="max-h-72 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
        {JSON.stringify(preview, null, 2)}
      </pre>
    </SapCollapsible>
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
}: OperationsPlansTabProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const [preview, setPreview] = useState<{ planId: string; plan: Plan } | null>(null);
  const [uncertainIds, setUncertainIds] = useState<ReadonlySet<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [recoveryArgsFile, setRecoveryArgsFile] = useState("");
  const [recoveryReview, setRecoveryReview] = useState<BoundRecoveryReview | null>(null);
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
    preview && selected && preview.planId === selected.id ? preview.plan : selected?.preview;
  const deferredDiff = hasDeferredDiff(effectivePreview as JsonValue | undefined);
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
        setPreview({ plan: result.plan, planId: targetPlanId });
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
        nav.openDiff(payloadFromPreview(result));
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
            caller: { surface: "panel", contributionId: "operations", workspaceId },
          },
        );
        if (!isActive(targetPlanId, signal)) return;
        clearRenderedProof(workspaceId, confirmToken);
        forgetPlanDiffToken(workspaceId, targetPlanId);
        if (result.state === "unknown") {
          addUncertain(targetPlanId);
          setMessage("Итог операции неизвестен. Проверьте состояние в SAP и CTS.");
        } else {
          removeUncertain(targetPlanId);
          setMessage(`План SAP: ${planOutcomes[result.state].label}.`);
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
          setMessage("Итог операции неизвестен. Проверьте состояние в SAP и CTS.");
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
          { confirmed: true, id: targetPlanId, workspaceId },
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
        setMessage(`План SAP: ${planOutcomes[result.state].label}.`);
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
            workspaceId,
            ...(recoveryArgsFile.trim() ? { argsFile: recoveryArgsFile.trim() } : {}),
          },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        setRecoveryReview({ planId: targetPlanId, review });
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
    run(async (signal) => {
      try {
        const result = await client.request(
          "sap.operations.recovery.dismiss",
          { id: targetPlanId, reconciled: true, workspaceId },
          { signal },
        );
        if (!isActive(targetPlanId, signal)) return;
        removeUncertain(targetPlanId);
        setMessage(`Сверка завершена: ${planOutcomes[result.plan.state].label}.`);
        setRecoveryReview(null);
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

  if (loading) {
    return <SapEmptyState compact description="Загружаем планы изменений." title="Планы SAP" />;
  }

  const impact = selected ? destructiveImpact(selected) : undefined;
  const remainingSteps = selected?.steps?.filter((step) => step.state !== "confirmed").length ?? 0;
  const checkedSteps = selected?.steps?.filter((step) => step.state === "confirmed").length ?? 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-border/64 border-b px-2 py-1.5">
        <span className="min-w-0 flex-1 font-medium text-xs">
          Планы изменений
          {plans?.length ? (
            <span className="ml-1 text-muted-foreground">{plans.length}</span>
          ) : null}
        </span>
        <SapTargetBadge profile={profile} />
        <SapButton disabled={refreshing} onClick={onRefresh} size="xs" variant="ghost">
          <RefreshCwIcon aria-hidden className={refreshing ? "animate-spin" : undefined} />
          Обновить
        </SapButton>
      </div>

      <div className="flex min-h-0 min-w-0 flex-1">
        <ul className="w-56 shrink-0 overflow-y-auto border-border/64 border-r">
          {plans?.length === 0 ? (
            <li className="p-3 text-muted-foreground text-xs">Планов пока нет.</li>
          ) : (
            plans?.map((plan) => {
              const current = plan.id === selected?.id;
              return (
                <li key={plan.id}>
                  <button
                    aria-current={current ? "true" : undefined}
                    className={cn(
                      "flex w-full min-w-0 cursor-pointer flex-col gap-1 border-border/32 border-b px-2 py-1.5 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64",
                      current && "bg-accent",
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
                        variant={
                          planOutcomes[plan.state].tone === "danger"
                            ? "error"
                            : planOutcomes[plan.state].tone === "success"
                              ? "success"
                              : planOutcomes[plan.state].tone === "warning"
                                ? "warning"
                                : "outline"
                        }
                      >
                        {planOutcomes[plan.state].label}
                      </SapBadge>
                    </span>
                    <span className="min-w-0 truncate text-muted-foreground text-2xs">
                      {planDescription(plan)}
                    </span>
                  </button>
                </li>
              );
            })
          )}
        </ul>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2">
          {error ? (
            <SapAlert title="Операция не выполнена" tone="danger">
              {error}
            </SapAlert>
          ) : null}
          {message ? <SapAlert tone={uncertain ? "warning" : "success"}>{message}</SapAlert> : null}
          {!selected ? (
            <SapEmptyState
              compact
              description="Выберите план в списке, чтобы проверить изменения и подтвердить запись."
              title="План не выбран"
            />
          ) : (
            <SapCard padding="sm">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="min-w-0 flex-1 truncate font-semibold text-sm">
                    {operationName(selected.name)}
                  </span>
                  <SapBadge
                    variant={
                      selected.state === "unknown"
                        ? "error"
                        : selected.state === "pending"
                          ? "warning"
                          : "outline"
                    }
                  >
                    {planOutcomes[selected.state].label}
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
                {selected.error !== undefined ? (
                  <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
                    {typeof selected.error === "string"
                      ? selected.error
                      : JSON.stringify(selected.error, null, 2)}
                  </pre>
                ) : null}
                {deferredDiff && selected.state === "pending" ? (
                  <SapButton disabled={busy} onClick={loadPreview} size="sm" variant="outline">
                    Загрузить сравнение для проверки
                  </SapButton>
                ) : null}
                {selected.state === "pending" ? (
                  <SapButton disabled={busy} onClick={openDiff} size="sm" variant="outline">
                    <GitCompareArrowsIcon aria-hidden />
                    Diff SAP
                  </SapButton>
                ) : null}
                {selected.state === "pending" && !reviewed ? (
                  <p className="text-muted-foreground text-2xs">
                    {uncertain
                      ? "Итог операции неизвестен. Проверьте состояние в SAP и CTS."
                      : "Откройте Diff SAP и дождитесь проверки отображаемого снимка."}
                  </p>
                ) : null}
                <PlanPreview preview={effectivePreview ?? selected.preview} />
                {selected.result !== undefined ? <PlanPreview preview={selected.result} /> : null}

                {selected.state === "pending" ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <SapButton
                      disabled={busy || !reviewed || uncertain}
                      loading={busy}
                      onClick={confirm}
                      size="sm"
                      variant="default"
                    >
                      <CheckCircle2Icon aria-hidden />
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
                    Подготовить оставшиеся ({remainingSteps})
                  </SapButton>
                ) : null}

                {selected.state === "unknown" ? (
                  <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/32 p-2">
                    <p className="font-medium text-xs">Сверка с SAP и CTS</p>
                    {selected.recoveryArgsFileRequired ? (
                      <SapInput
                        aria-label="Путь к копии аргументов JSON"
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
                      <>
                        <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
                          {JSON.stringify(boundReview.comparison ?? boundReview.reads, null, 2)}
                        </pre>
                        {!boundReview.token ? (
                          <p className="text-warning-foreground text-xs">
                            Сверка не завершена. Повторите чтение после устранения ошибок.
                          </p>
                        ) : null}
                        <SapCheckbox
                          checked={reconciled}
                          description="Подтверждает, что результат операции проверен в SAP и CTS."
                          disabled={busy || !boundReview.token}
                          label="Результат сверен в SAP и CTS"
                          onCheckedChange={setReconciled}
                        />
                        <SapButton
                          disabled={busy || !reconciled || !boundReview.token}
                          onClick={dismissUnknown}
                          size="sm"
                          variant="outline"
                        >
                          Завершить сверку
                        </SapButton>
                      </>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </SapCard>
          )}
        </div>
      </div>
    </div>
  );
}
