import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { RecoveryPlan, RecoveryReview } from "../core/models";
import { getPlanOutcome, operationName, planDescription } from "../core/models";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { cn } from "../core/ui/cn";
import { operationErrorMessage as errorMessage } from "./errorText";

interface BoundRecoveryReview {
  readonly planId: string;
  readonly review: RecoveryReview;
}

export function canDismissRecovery(
  plan: RecoveryPlan | null | undefined,
  review: RecoveryReview | null | undefined,
  reconciled: boolean,
): boolean {
  return Boolean(
    plan?.orphaned && plan.routeProven && plan.state !== "pending" && review?.token && reconciled,
  );
}

export function canDiscardRecovery(plan: RecoveryPlan | null | undefined): boolean {
  return Boolean(plan?.orphaned && plan.routeProven && plan.state === "pending");
}

function RecoveryRow({
  current,
  disabled,
  onSelect,
  plan,
}: {
  readonly current: boolean;
  readonly disabled: boolean;
  readonly onSelect: () => void;
  readonly plan: RecoveryPlan;
}) {
  return (
    <li>
      <button
        aria-current={current ? "true" : undefined}
        className={cn(
          "flex w-full min-w-0 cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-64",
          current ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
        )}
        disabled={disabled}
        onClick={onSelect}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate font-medium text-xs">
            {operationName(plan.name)}
          </span>
          <SapBadge size="sm" variant={plan.orphaned ? "warning" : "outline"}>
            {plan.orphaned ? "Worktree удалено" : getPlanOutcome(plan.state).label}
          </SapBadge>
        </span>
        <span className="min-w-0 truncate text-2xs text-muted-foreground">
          {planDescription(plan)}
        </span>
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground tabular-nums">
          {plan.name}
        </span>
      </button>
    </li>
  );
}

export interface OperationsRecoveryTabProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
}

export function OperationsRecoveryTab({ client, workspaceId }: OperationsRecoveryTabProps) {
  const [plans, setPlans] = useState<readonly RecoveryPlan[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  const [review, setReview] = useState<BoundRecoveryReview | null>(null);
  const [argsFile, setArgsFile] = useState("");
  const [reconciled, setReconciled] = useState(false);
  const [discardConfirmed, setDiscardConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const bannerScopeKey = `${workspaceId}\0${selectedId ?? ""}`;
  const errorBanner = useScopedBanner(bannerScopeKey);
  const error = errorBanner.value;
  const setError = errorBanner.set;
  const clearError = errorBanner.clear;
  const setErrorRef = useRef(setError);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest scoped error setter without re-running load() on selection change
  useEffect(() => {
    setErrorRef.current = setError;
  }, [setError]);
  const messageBanner = useScopedBanner(bannerScopeKey);
  const message = messageBanner.value;
  const setMessage = messageBanner.set;
  const mountedRef = useRef(true);
  const actionAbort = useRef<AbortController | null>(null);
  const loadAbort = useRef<AbortController | null>(null);

  const load = useCallback(() => {
    loadAbort.current?.abort();
    const controller = new AbortController();
    loadAbort.current = controller;
    void (async () => {
      try {
        const result = await client.request(
          "sap.operations.recovery.list",
          { workspaceId },
          { signal: controller.signal },
        );
        if (!mountedRef.current || controller.signal.aborted) return;
        setPlans(Array.isArray(result) ? result : []);
        clearError();
      } catch (failure) {
        if (mountedRef.current && !controller.signal.aborted) {
          setErrorRef.current(errorMessage(failure, "Не удалось загрузить журнал восстановления."));
        }
      } finally {
        if (loadAbort.current === controller) loadAbort.current = null;
      }
    })();
  }, [clearError, client, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the recovery journal from the SAP RPC service and aborts it when the tab unmounts
  useEffect(() => {
    mountedRef.current = true;
    load();
    return () => {
      mountedRef.current = false;
      loadAbort.current?.abort();
      actionAbort.current?.abort();
    };
  }, [load]);

  const selected = plans?.find((plan) => plan.id === selectedId) ?? null;
  const proven = plans?.filter((plan) => plan.routeProven) ?? [];
  const unproven = plans?.filter((plan) => !plan.routeProven) ?? [];
  const boundReview = review && selected && review.planId === selected.id ? review.review : null;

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
          setError(errorMessage(failure, "Не удалось выполнить сверку."));
        }
      } finally {
        if (actionAbort.current === controller) {
          actionAbort.current = null;
          if (mountedRef.current) setBusy(false);
        }
      }
    })();
  };

  const selectPlan = (plan: RecoveryPlan) => {
    if (busy) return;
    selectedIdRef.current = plan.id;
    setSelectedId(plan.id);
    setReview(null);
    setReconciled(false);
    setArgsFile("");
    setDiscardConfirmed(false);
    setError("");
    setMessage("");
  };

  const inspect = () => {
    if (!selected || !selected.orphaned || !selected.routeProven) return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        setReview(null);
        setReconciled(false);
        const result = await client.request(
          "sap.operations.recovery.inspect",
          {
            id: targetPlanId,
            workspaceId,
            ...(argsFile.trim() ? { argsFile: argsFile.trim() } : {}),
          },
          { signal, timeoutMs: 120_000 },
        );
        if (!isActive(targetPlanId, signal)) return;
        setReview({ planId: targetPlanId, review: result });
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось сверить операцию с SAP."));
        }
      }
    });
  };

  const dismiss = () => {
    if (
      !selected ||
      !boundReview?.token ||
      !canDismissRecovery(selected, boundReview, reconciled)
    ) {
      return;
    }
    const targetPlanId = selected.id;
    const reviewToken = boundReview.token;
    run(async (signal) => {
      try {
        await client.request(
          "sap.operations.recovery.dismiss",
          { confirmed: true, id: targetPlanId, token: reviewToken, workspaceId },
          { signal },
        );
        if (!isActive(targetPlanId, signal)) return;
        setMessage("Сверка завершена. Блокировка записи снята.");
        setReview(null);
        setReconciled(false);
        setArgsFile("");
        load();
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось завершить сверку."));
        }
      }
    });
  };

  const discard = () => {
    if (!selected || !canDiscardRecovery(selected) || !discardConfirmed) return;
    const targetPlanId = selected.id;
    run(async (signal) => {
      try {
        await client.request(
          "sap.operations.recovery.discard",
          { confirmed: true, id: targetPlanId, workspaceId },
          { signal },
        );
        if (!isActive(targetPlanId, signal)) return;
        setMessage("Неотправленный план удалён.");
        setDiscardConfirmed(false);
        load();
      } catch (failure) {
        if (isActive(targetPlanId, signal)) {
          setError(errorMessage(failure, "Не удалось удалить неотправленный план."));
        }
      }
    });
  };

  const showRecoverySkeleton = useDelayedLoading(plans === null);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-end gap-2 border-border/60 border-b bg-background px-2.5 py-1">
        <SapButton
          onClick={load}
          pending={busy}
          pendingLabel="Обновляем…"
          size="xs"
          variant="ghost"
        >
          <RefreshCwIcon aria-hidden />
          Обновить
        </SapButton>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="w-56 shrink-0 overflow-y-auto border-border/60 border-r bg-background p-1">
          {plans === null ? (
            showRecoverySkeleton ? (
              <SapTreeListSkeleton count={4} label="Загрузка журнала восстановления" />
            ) : null
          ) : plans.length === 0 ? (
            <SapEmptyState compact title="Журнал пуст" />
          ) : (
            <div className="flex flex-col gap-1.5">
              {proven.length > 0 ? (
                <div>
                  <div className="px-2 py-1 font-medium text-2xs text-muted-foreground">
                    На этом шлюзе
                  </div>
                  <ul className="space-y-0.5">
                    {proven.map((plan) => (
                      <RecoveryRow
                        current={plan.id === selected?.id}
                        disabled={busy}
                        key={plan.id}
                        onSelect={() => selectPlan(plan)}
                        plan={plan}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
              {unproven.length > 0 ? (
                <div className={proven.length > 0 ? "border-border/50 border-t pt-1.5" : undefined}>
                  <div className="px-2 py-1 font-medium text-2xs text-muted-foreground">
                    Шлюз не подтверждён
                  </div>
                  <ul className="space-y-0.5">
                    {unproven.map((plan) => (
                      <RecoveryRow
                        current={plan.id === selected?.id}
                        disabled={busy}
                        key={plan.id}
                        onSelect={() => selectPlan(plan)}
                        plan={plan}
                      />
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
          )}
        </div>

        <div className="min-h-0 min-w-0 flex-1 space-y-2 overflow-y-auto p-2.5">
          {error ? (
            <SapAlert onDismiss={errorBanner.clear} title="Сверка не выполнена" tone="danger">
              {error}
            </SapAlert>
          ) : null}
          {message ? (
            <SapAlert
              autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
              dismissKey={messageBanner.seq}
              onDismiss={messageBanner.clear}
              tone="success"
            >
              {message}
            </SapAlert>
          ) : null}
          {!selected ? (
            <SapEmptyState compact title="Запись не выбрана" />
          ) : (
            <SapCard className="border-border/60 bg-card/40" padding="sm">
              <div className="flex min-w-0 flex-col gap-2.5">
                <div className="flex min-w-0 items-center gap-1.5 border-border/50 border-b pb-2">
                  <span className="min-w-0 flex-1 truncate font-semibold text-foreground text-sm">
                    {operationName(selected.name)}
                  </span>
                  <SapBadge size="sm" variant={selected.orphaned ? "warning" : "outline"}>
                    {selected.orphaned ? "Worktree удалено" : getPlanOutcome(selected.state).label}
                  </SapBadge>
                </div>
                <SapKeyValue
                  dense
                  items={[
                    { label: "Исходный worktree", mono: true, value: selected.scope.workspaceId },
                    { label: "ID операции", mono: true, value: selected.id },
                  ]}
                />
                <pre className="max-h-40 overflow-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs leading-5 tabular-nums">
                  {JSON.stringify(selected.summary, null, 2)}
                </pre>
                {selected.error !== undefined ? (
                  <SapAlert tone="danger">Диагностика: {JSON.stringify(selected.error)}</SapAlert>
                ) : null}

                {!selected.orphaned ? (
                  <p className="text-muted-foreground text-xs">
                    Откройте исходное worktree, чтобы сверить операцию.
                  </p>
                ) : !selected.routeProven ? (
                  <SapAlert tone="warning">
                    Выберите исходный профиль SAP в настройках, чтобы подтвердить шлюз.
                  </SapAlert>
                ) : selected.state === "pending" ? (
                  <div className="flex min-w-0 flex-col gap-2 border-border/50 border-t pt-2">
                    <SapCheckbox
                      checked={discardConfirmed}
                      description="План ещё не отправлялся в SAP; его можно удалить без сверки."
                      label="Удалить неотправленный план"
                      onCheckedChange={setDiscardConfirmed}
                    />
                    <SapButton
                      disabled={busy || !discardConfirmed || !canDiscardRecovery(selected)}
                      onClick={discard}
                      pending={busy}
                      pendingLabel="Удаляем…"
                      size="sm"
                      variant="destructive"
                    >
                      Удалить план
                    </SapButton>
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/32 bg-warning-surface/30 p-2.5">
                    {selected.recoveryArgsFileRequired ? (
                      <SapInput
                        aria-label="Копия аргументов JSON"
                        className="h-7 rounded-md font-mono text-xs sm:h-7"
                        disabled={busy}
                        onChange={(event) => {
                          setArgsFile(event.currentTarget.value);
                          setReview(null);
                          setReconciled(false);
                        }}
                        placeholder="Путь к копии аргументов JSON"
                        value={argsFile}
                      />
                    ) : null}
                    <SapButton
                      disabled={
                        busy || Boolean(selected.recoveryArgsFileRequired && !argsFile.trim())
                      }
                      onClick={inspect}
                      pending={busy && !boundReview}
                      pendingLabel="Сверяем…"
                      size="sm"
                      variant="outline"
                    >
                      Сверить с SAP и CTS
                    </SapButton>
                    {boundReview ? (
                      <>
                        <pre className="max-h-48 overflow-auto rounded-lg border border-border/60 bg-code p-2.5 font-mono text-2xs leading-5 tabular-nums">
                          {JSON.stringify(boundReview.comparison ?? boundReview.reads, null, 2)}
                        </pre>
                        {!boundReview.token ? (
                          <p className="text-warning-foreground text-xs">
                            Сверка не завершена. Повторите чтение после устранения ошибок.
                          </p>
                        ) : null}
                        <SapCheckbox
                          checked={reconciled}
                          disabled={busy || !boundReview.token}
                          label="Результат сверен в SAP и CTS"
                          onCheckedChange={setReconciled}
                        />
                        <SapButton
                          disabled={busy || !canDismissRecovery(selected, boundReview, reconciled)}
                          onClick={dismiss}
                          pending={busy && Boolean(boundReview)}
                          pendingLabel="Завершаем…"
                          size="sm"
                          variant="outline"
                        >
                          Завершить сверку
                        </SapButton>
                      </>
                    ) : null}
                  </div>
                )}
              </div>
            </SapCard>
          )}
        </div>
      </div>
    </div>
  );
}
