import { HistoryIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { RecoveryPlan, RecoveryReview } from "../core/models";
import { planDescription, planOutcomes, operationName } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { cn } from "../core/ui/cn";
import { operationErrorMessage as errorMessage } from "./errorText";

export function canDismissRecovery(
  review: RecoveryReview | null | undefined,
  reconciled: boolean,
): boolean {
  return Boolean(review?.token) && reconciled;
}

function RecoveryRow({
  current,
  onSelect,
  plan,
}: {
  readonly current: boolean;
  readonly onSelect: () => void;
  readonly plan: RecoveryPlan;
}) {
  return (
    <li>
      <button
        aria-current={current ? "true" : undefined}
        className={cn(
          "flex w-full min-w-0 cursor-pointer flex-col gap-1 border-border/32 border-b px-2 py-1.5 text-left outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          current && "bg-accent",
        )}
        onClick={onSelect}
        type="button"
      >
        <span className="flex min-w-0 items-center gap-1">
          <span className="min-w-0 flex-1 truncate font-medium text-xs">
            {operationName(plan.name)}
          </span>
          <SapBadge size="sm" variant={plan.orphaned ? "warning" : "outline"}>
            {plan.orphaned ? "Worktree удалено" : planOutcomes[plan.state].label}
          </SapBadge>
        </span>
        <span className="min-w-0 truncate text-muted-foreground text-2xs">
          {planDescription(plan)}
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
  const [review, setReview] = useState<RecoveryReview | null>(null);
  const [argsFile, setArgsFile] = useState("");
  const [reconciled, setReconciled] = useState(false);
  const [discardConfirmed, setDiscardConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  const load = useCallback(
    (signal?: AbortSignal) => {
      void (async () => {
        try {
          const result = await client.request(
            "sap.operations.recovery.list",
            { workspaceId },
            { signal },
          );
          if (signal?.aborted) return;
          setPlans(result.plans);
          setError("");
        } catch (failure) {
          if (!signal?.aborted) {
            setError(errorMessage(failure, "Не удалось загрузить журнал восстановления."));
          }
        }
      })();
    },
    [client, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the cross-worktree recovery journal from the SAP RPC service when the tab opens
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const selected = plans?.find((plan) => plan.id === selectedId) ?? null;
  const proven = plans?.filter((plan) => plan.routeProven) ?? [];
  const unproven = plans?.filter((plan) => !plan.routeProven) ?? [];

  const run = (action: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    void action().finally(() => setBusy(false));
  };

  const inspect = () => {
    if (!selected) return;
    run(async () => {
      try {
        setReconciled(false);
        const result = await client.request(
          "sap.operations.recovery.inspect",
          {
            id: selected.id,
            workspaceId,
            ...(argsFile.trim() ? { argsFile: argsFile.trim() } : {}),
          },
          { timeoutMs: 120_000 },
        );
        setReview(result);
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось сверить операцию с SAP."));
      }
    });
  };

  const dismiss = () => {
    if (!selected || !canDismissRecovery(review, reconciled)) return;
    run(async () => {
      try {
        await client.request("sap.operations.recovery.dismiss", {
          id: selected.id,
          reconciled: true,
          workspaceId,
        });
        setMessage("Сверка завершена. Блокировка записи снята.");
        setReview(null);
        setReconciled(false);
        setArgsFile("");
        load();
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось завершить сверку."));
      }
    });
  };

  const discard = () => {
    if (!selected || !discardConfirmed) return;
    run(async () => {
      try {
        await client.request("sap.operations.recovery.discard", {
          id: selected.id,
          workspaceId,
        });
        setMessage("Неотправленный план удалён.");
        setDiscardConfirmed(false);
        load();
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось удалить неотправленный план."));
      }
    });
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-1 border-border/64 border-b px-2 py-1.5">
        <span className="min-w-0 flex-1 font-medium text-xs">Восстановление и сверка</span>
        <SapButton disabled={busy} onClick={() => load()} size="xs" variant="ghost">
          <RefreshCwIcon aria-hidden className={busy ? "animate-spin" : undefined} />
          Обновить
        </SapButton>
      </div>
      <div className="flex min-h-0 min-w-0 flex-1">
        <div className="w-56 shrink-0 overflow-y-auto border-border/64 border-r">
          {plans === null ? (
            <p className="p-3 text-muted-foreground text-xs">Загружаем журнал.</p>
          ) : plans.length === 0 ? (
            <SapEmptyState
              compact
              description="Запись в SAP свободна."
              icon={HistoryIcon}
              title="Журнал пуст"
            />
          ) : (
            <>
              {proven.length > 0 ? (
                <>
                  <div className="px-2 py-1 font-medium text-2xs text-muted-foreground">
                    На этом шлюзе
                  </div>
                  <ul>
                    {proven.map((plan) => (
                      <RecoveryRow
                        current={plan.id === selected?.id}
                        key={plan.id}
                        onSelect={() => {
                          setSelectedId(plan.id);
                          setReview(null);
                          setReconciled(false);
                          setArgsFile("");
                          setDiscardConfirmed(false);
                        }}
                        plan={plan}
                      />
                    ))}
                  </ul>
                </>
              ) : null}
              {unproven.length > 0 ? (
                <>
                  <div className="px-2 py-1 font-medium text-2xs text-muted-foreground">
                    Шлюз не подтверждён
                  </div>
                  <ul>
                    {unproven.map((plan) => (
                      <RecoveryRow
                        current={plan.id === selected?.id}
                        key={plan.id}
                        onSelect={() => {
                          setSelectedId(plan.id);
                          setReview(null);
                          setReconciled(false);
                          setArgsFile("");
                          setDiscardConfirmed(false);
                        }}
                        plan={plan}
                      />
                    ))}
                  </ul>
                </>
              ) : null}
            </>
          )}
        </div>

        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto p-2">
          {error ? (
            <SapAlert title="Сверка не выполнена" tone="danger">
              {error}
            </SapAlert>
          ) : null}
          {message ? <SapAlert tone="success">{message}</SapAlert> : null}
          {!selected ? (
            <SapEmptyState
              compact
              description="Выберите запись журнала, чтобы сверить результат в SAP и CTS."
              title="Запись не выбрана"
            />
          ) : (
            <SapCard padding="sm">
              <div className="flex min-w-0 flex-col gap-2">
                <div className="flex min-w-0 items-center gap-1">
                  <span className="min-w-0 flex-1 truncate font-semibold text-sm">
                    {operationName(selected.name)}
                  </span>
                  <SapBadge variant={selected.orphaned ? "warning" : "outline"}>
                    {selected.orphaned ? "Worktree удалено" : planOutcomes[selected.state].label}
                  </SapBadge>
                </div>
                <SapKeyValue
                  dense
                  items={[
                    { label: "Исходный worktree", value: selected.scope.workspaceId },
                    { label: "ID операции", mono: true, value: selected.id },
                  ]}
                />
                <pre className="max-h-40 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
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
                  <div className="flex min-w-0 flex-col gap-2">
                    <SapCheckbox
                      checked={discardConfirmed}
                      description="План ещё не отправлялся в SAP; его можно удалить без сверки."
                      label="Удалить неотправленный план"
                      onCheckedChange={setDiscardConfirmed}
                    />
                    <SapButton
                      disabled={busy || !discardConfirmed}
                      onClick={discard}
                      size="sm"
                      variant="destructive"
                    >
                      Удалить план
                    </SapButton>
                  </div>
                ) : (
                  <div className="flex min-w-0 flex-col gap-2">
                    {selected.recoveryArgsFileRequired ? (
                      <SapInput
                        aria-label="Копия аргументов JSON"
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
                      size="sm"
                      variant="outline"
                    >
                      Сверить с SAP и CTS
                    </SapButton>
                    {review ? (
                      <>
                        <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-muted/40 p-2 font-mono text-2xs leading-5">
                          {JSON.stringify(review.comparison ?? review.reads, null, 2)}
                        </pre>
                        {!review.token ? (
                          <p className="text-warning-foreground text-xs">
                            Сверка не завершена. Повторите чтение после устранения ошибок.
                          </p>
                        ) : null}
                        <SapCheckbox
                          checked={reconciled}
                          description="Подтверждает, что результат операции проверен в SAP и CTS."
                          disabled={busy || !review.token}
                          label="Результат сверен в SAP и CTS"
                          onCheckedChange={setReconciled}
                        />
                        <SapButton
                          disabled={busy || !canDismissRecovery(review, reconciled)}
                          onClick={dismiss}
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
