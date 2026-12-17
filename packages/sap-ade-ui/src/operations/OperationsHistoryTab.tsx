// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- SAP ADE UI shows wall-clock times in the browser renderer, outside the Effect runtime.
import { RefreshCwIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import {
  normalizeSapEnvironment,
  operationName,
  targetLabel,
  type AuditEvent,
  type AuditEventKind,
  type AuditEventOutcome,
  type EnvPolicyCategory,
  type EnvPolicyDecision,
  type EnvPolicyRuleSet,
  type EnvPolicyStatus,
  type PendingPolicyRelaxation,
  type SapEnvironment,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { operationErrorMessage as errorMessage } from "./errorText";

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 250;

const KIND_LABELS: Readonly<Record<AuditEventKind, string>> = {
  read: "Чтение",
  preflight: "Preflight",
  dry_run: "Dry-run",
  propose: "Предложение",
  confirm: "Подтверждение",
  dismiss: "Отклонение",
  publish: "Публикация",
  cts: "CTS",
  policy: "Политика",
};

const OUTCOME_META: Readonly<
  Record<
    AuditEventOutcome,
    {
      readonly label: string;
      readonly variant: "success" | "warning" | "error" | "info" | "outline";
    }
  >
> = {
  ok: { label: "Выполнено", variant: "success" },
  confirmed: { label: "Подтверждено", variant: "success" },
  dry_run: { label: "Dry-run", variant: "info" },
  pending: { label: "Ожидает", variant: "warning" },
  dismissed: { label: "Отклонено", variant: "outline" },
  denied: { label: "Запрещено", variant: "error" },
  error: { label: "Ошибка", variant: "error" },
  unknown: { label: "Сверка", variant: "warning" },
  partial_stopped: { label: "Остановлено", variant: "warning" },
  failed_preflight: { label: "Ошибка проверки", variant: "error" },
};

const DECISION_META: Readonly<
  Record<
    EnvPolicyDecision,
    { readonly label: string; readonly variant: "success" | "warning" | "error" }
  >
> = {
  allow: { label: "allow", variant: "success" },
  confirm: { label: "confirm", variant: "warning" },
  deny: { label: "deny", variant: "error" },
};

const CATEGORY_LABELS: Readonly<Record<EnvPolicyCategory, string>> = {
  read: "Чтение",
  dryRun: "Dry-run",
  local: "Локально",
  write: "Запись",
  cts: "CTS",
  destructive: "Удаление",
};

const ENV_BADGE_VARIANT: Readonly<Record<SapEnvironment, "success" | "warning" | "error">> = {
  DEV: "success",
  TEST: "warning",
  PRD: "error",
};

function normalizeAuditEvent(event: AuditEvent): AuditEvent {
  if (!event.env) return event;
  const env = normalizeSapEnvironment(event.env);
  return env === event.env ? event : { ...event, env };
}

function normalizePolicyStatus(status: EnvPolicyStatus): EnvPolicyStatus {
  const env = normalizeSapEnvironment(status.env);
  const rawEnvs = status.effectivePolicy.environments as unknown as Readonly<
    Record<string, EnvPolicyRuleSet | undefined>
  >;
  const legacyQaRules = Object.entries(rawEnvs).find(([key]) =>
    key.trim().toUpperCase().startsWith("QA"),
  )?.[1];
  const testRules = rawEnvs.TEST ?? legacyQaRules ?? rawEnvs.DEV!;
  const environments: Readonly<Record<SapEnvironment, EnvPolicyRuleSet>> = {
    DEV: rawEnvs.DEV ?? testRules,
    TEST: testRules,
    PRD: rawEnvs.PRD ?? testRules,
  };
  const pendingRelaxations = status.pendingRelaxations.map((item) => {
    const itemEnv = normalizeSapEnvironment(item.env);
    return itemEnv === item.env ? item : { ...item, env: itemEnv };
  });
  return {
    ...status,
    env,
    effectivePolicy: {
      ...status.effectivePolicy,
      environments,
    },
    pendingRelaxations,
  };
}

export function auditKindLabel(kind: AuditEventKind): string {
  return KIND_LABELS[kind] ?? kind;
}

export function auditOutcomeMeta(outcome: AuditEventOutcome) {
  return OUTCOME_META[outcome] ?? { label: outcome, variant: "outline" as const };
}

export function policyDecisionMeta(decision: EnvPolicyDecision) {
  return DECISION_META[decision] ?? { label: decision, variant: "warning" as const };
}

export function formatAuditTarget(event: AuditEvent): string {
  const target = event.target;
  if (!target) return "";
  const base = [target.type, target.name, target.method].filter(Boolean).join(" ");
  if (base) return base;
  if (target.packageName) return `DEVC ${target.packageName}`;
  if (target.transport) return `CTS ${target.transport}`;
  return "";
}

function formatAuditTime(timestamp: string): string {
  const parsed = Date.parse(timestamp);
  if (Number.isNaN(parsed)) return timestamp;
  return new Date(parsed).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function shortId(value: string): string {
  return value.length > 12 ? `${value.slice(0, 10)}…` : value;
}

export interface PolicyStatusCardProps {
  readonly status: EnvPolicyStatus;
  readonly busy: boolean;
  readonly onApprove: (relaxation: PendingPolicyRelaxation) => void;
  readonly onReject: (relaxation: PendingPolicyRelaxation) => void;
}

export function PolicyStatusCard({ status, busy, onApprove, onReject }: PolicyStatusCardProps) {
  const normalizedStatus = normalizePolicyStatus(status);
  const [confirmedIds, setConfirmedIds] = useState<ReadonlySet<string>>(() => new Set());
  const rules = normalizedStatus.effectivePolicy.environments[normalizedStatus.env];

  const toggleConfirm = (id: string, checked: boolean) => {
    setConfirmedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  return (
    <SapCard className="border-border/60 bg-card/40" padding="sm">
      <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            {normalizedStatus.pendingRelaxations.length > 0 ? (
              <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
            ) : (
              <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
            )}
            <span className="font-medium text-foreground text-xs">Политика среды (монотонная)</span>
            <SapBadge size="sm" variant={ENV_BADGE_VARIANT[normalizedStatus.env] ?? "outline"}>
              {normalizedStatus.env}
            </SapBadge>
          </div>
          <span className="font-mono text-3xs text-muted-foreground">
            {normalizedStatus.localFilePresent ? normalizedStatus.sourcePath : "базовая матрица"}
          </span>
        </div>

        <div className="flex flex-wrap gap-1">
          {(Object.keys(CATEGORY_LABELS) as EnvPolicyCategory[]).map((category) => {
            const decision = rules[category];
            const meta = policyDecisionMeta(decision);
            return (
              <SapBadge key={category} size="sm" variant={meta.variant}>
                {CATEGORY_LABELS[category]}: {meta.label}
              </SapBadge>
            );
          })}
        </div>

        {normalizedStatus.parseError ? (
          <SapAlert title={`Ошибка чтения ${normalizedStatus.sourcePath}`} tone="danger">
            {normalizedStatus.parseError} Сохранена строгая базовая политика.
          </SapAlert>
        ) : null}

        {normalizedStatus.pendingRelaxations.length > 0 ? (
          <SapAlert title="Заблокировано ослабление политики" tone="warning">
            <div className="mt-1 flex flex-col gap-2">
              <p className="text-2xs">
                Локальный файл политик попытался расширить права. Без подтверждения человека
                действуют более строгие ограничения.
              </p>
              {normalizedStatus.pendingRelaxations.map((item) => {
                const isChecked = confirmedIds.has(item.id);
                return (
                  <div
                    className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-background/80 p-2"
                    key={item.id}
                  >
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-2xs">
                      <SapBadge size="sm" variant={ENV_BADGE_VARIANT[item.env] ?? "outline"}>
                        {item.env}
                      </SapBadge>
                      <span className="font-medium text-foreground">{item.key}</span>
                      <span className="text-muted-foreground">
                        {item.from} → {item.to}
                      </span>
                    </div>
                    <SapCheckbox
                      checked={isChecked}
                      disabled={busy}
                      label="Я осознанно разрешаю ослабление этой политики"
                      onCheckedChange={(checked) => toggleConfirm(item.id, checked)}
                    />
                    <div className="flex flex-wrap gap-1.5">
                      <SapButton
                        disabled={busy || !isChecked}
                        onClick={() => onApprove(item)}
                        size="xs"
                        variant="destructive"
                      >
                        Подтвердить ослабление
                      </SapButton>
                      <SapButton
                        disabled={busy}
                        onClick={() => onReject(item)}
                        size="xs"
                        variant="outline"
                      >
                        Отклонить
                      </SapButton>
                    </div>
                  </div>
                );
              })}
            </div>
          </SapAlert>
        ) : null}
      </div>
    </SapCard>
  );
}

export interface AuditEventRowProps {
  readonly event: AuditEvent;
  readonly onSelectThread?: ((threadId: string) => void) | undefined;
}

export function AuditEventRow({ event, onSelectThread }: AuditEventRowProps) {
  const normalizedEvent = normalizeAuditEvent(event);
  const outcome = auditOutcomeMeta(normalizedEvent.outcome);
  const decision = policyDecisionMeta(normalizedEvent.decision);
  const target = formatAuditTarget(normalizedEvent);
  const label = normalizedEvent.operation
    ? operationName(normalizedEvent.operation)
    : (normalizedEvent.tool ?? "SAP");
  const actorLabel =
    normalizedEvent.actor === "agent"
      ? "Агент"
      : normalizedEvent.actor === "user"
        ? "Пользователь"
        : "Система";

  return (
    <li className="rounded-lg border border-border/60 bg-card/40 p-2">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          <SapBadge size="sm" variant="outline">
            {actorLabel}
          </SapBadge>
          <SapBadge size="sm" variant="secondary">
            {auditKindLabel(normalizedEvent.kind)}
          </SapBadge>
          {normalizedEvent.env ? (
            <SapBadge size="sm" variant={ENV_BADGE_VARIANT[normalizedEvent.env] ?? "outline"}>
              {normalizedEvent.env}
            </SapBadge>
          ) : null}
          <SapBadge size="sm" variant={decision.variant}>
            {decision.label}
          </SapBadge>
          <SapBadge size="sm" variant={outcome.variant}>
            {outcome.label}
          </SapBadge>
        </div>
        <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
          {formatAuditTime(event.timestamp)} · {event.durationMs} мс
        </span>
      </div>

      <div className="mt-1 flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <span className="truncate font-medium text-foreground text-xs">{label}</span>
        {event.tool && event.tool !== label ? (
          <span className="truncate font-mono text-3xs text-muted-foreground">{event.tool}</span>
        ) : null}
        {target ? (
          <span className="truncate font-mono text-2xs text-foreground/90">{target}</span>
        ) : null}
      </div>

      <div className="mt-1 flex flex-wrap items-center gap-1.5 font-mono text-3xs text-muted-foreground">
        {event.threadId ? (
          onSelectThread ? (
            <button
              aria-label={`Фильтровать по треду ${event.threadId}`}
              className="cursor-pointer rounded border border-border/60 px-1 py-0.5 hover:bg-accent"
              onClick={() => onSelectThread(event.threadId!)}
              type="button"
            >
              thread: {shortId(event.threadId)}
            </button>
          ) : (
            <span>thread: {shortId(event.threadId)}</span>
          )
        ) : null}
        {event.proposalId ? <span>plan: {shortId(event.proposalId)}</span> : null}
        {event.ctsReceipt?.transport ? (
          <span className="text-foreground/90">
            CTS: {event.ctsReceipt.transport}
            {event.ctsReceipt.task ? ` / ${event.ctsReceipt.task}` : ""}
          </span>
        ) : null}
        {event.system ? <span>{targetLabel({ system: event.system, client: "" })}</span> : null}
      </div>

      {event.errorMessage ? (
        <p className="mt-1 break-words text-2xs text-error-foreground">
          {event.errorCode ? `[${event.errorCode}] ` : ""}
          {event.errorMessage}
        </p>
      ) : null}

      {event.metadata && Object.keys(event.metadata).length > 0 ? (
        <div className="mt-1.5">
          <SapCollapsible title="Детали">
            <pre className="max-h-40 overflow-auto rounded border border-border/50 bg-code p-2 font-mono text-3xs leading-4">
              {JSON.stringify(event.metadata, null, 2)}
            </pre>
          </SapCollapsible>
        </div>
      ) : null}
    </li>
  );
}

export interface OperationsHistoryTabProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly onPolicyUpdated?: ((status: EnvPolicyStatus) => void) | undefined;
}

export function OperationsHistoryTab({
  client,
  workspaceId,
  onPolicyUpdated,
}: OperationsHistoryTabProps) {
  const [events, setEvents] = useState<readonly AuditEvent[] | null>(null);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [threads, setThreads] = useState<readonly string[]>([]);
  const [policyStatus, setPolicyStatus] = useState<EnvPolicyStatus | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [busy, setBusy] = useState(false);
  const errorBanner = useScopedBanner(workspaceId);
  const error = errorBanner.value;
  const setError = errorBanner.set;

  const [threadFilter, setThreadFilter] = useState("");
  const [kindFilter, setKindFilter] = useState<"" | AuditEventKind>("");
  const [envFilter, setEnvFilter] = useState<"" | SapEnvironment>("");
  const [outcomeFilter, setOutcomeFilter] = useState<"" | AuditEventOutcome>("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);

  const loadAbort = useRef<AbortController | null>(null);
  const onPolicyUpdatedRef = useRef(onPolicyUpdated);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest policy callback without triggering history refetches or WS resubscribes
  useEffect(() => {
    onPolicyUpdatedRef.current = onPolicyUpdated;
  }, [onPolicyUpdated]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- debounces audit search input before issuing sap.audit.list RPCs
  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      // oxlint-disable-next-line react/set-state-in-effect -- clears active search filter immediately when the input is emptied
      setDebouncedSearch("");
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [search]);

  const fetchAuditList = useCallback(
    async (signal: AbortSignal) => {
      const auditResult = await client.request(
        "sap.audit.list",
        {
          workspaceId,
          ...(threadFilter ? { threadId: threadFilter } : {}),
          ...(kindFilter ? { kind: kindFilter } : {}),
          ...(envFilter ? { env: envFilter } : {}),
          ...(outcomeFilter ? { outcome: outcomeFilter } : {}),
          ...(debouncedSearch ? { search: debouncedSearch } : {}),
          limit,
          offset: 0,
        },
        { signal },
      );
      if (signal.aborted) return;
      setEvents(auditResult.events.map(normalizeAuditEvent));
      setTotal(auditResult.total);
      setHasMore(auditResult.hasMore);
      setThreads(auditResult.facets?.threads ?? []);
      setError("");
    },
    [
      client,
      debouncedSearch,
      envFilter,
      kindFilter,
      limit,
      outcomeFilter,
      setError,
      threadFilter,
      workspaceId,
    ],
  );

  const fetchPolicyStatus = useCallback(
    async (signal: AbortSignal) => {
      const policyResult = await client
        .request("sap.policy.status", { workspaceId }, { signal })
        .catch(() => null);
      if (signal.aborted || !policyResult) return;
      const normalizedPolicy = normalizePolicyStatus(policyResult);
      setPolicyStatus(normalizedPolicy);
      onPolicyUpdatedRef.current?.(normalizedPolicy);
    },
    [client, workspaceId],
  );

  const loadHistory = useCallback(
    (opts?: { readonly includePolicy?: boolean | undefined }) => {
      loadAbort.current?.abort();
      const controller = new AbortController();
      loadAbort.current = controller;
      setRefreshing(true);
      const includePolicy = opts?.includePolicy ?? true;
      void (async () => {
        try {
          if (includePolicy) {
            await Promise.all([
              fetchAuditList(controller.signal),
              fetchPolicyStatus(controller.signal),
            ]);
          } else {
            await fetchAuditList(controller.signal);
          }
        } catch (failure) {
          if (!controller.signal.aborted) {
            setError(errorMessage(failure, "Не удалось загрузить историю действий SAP ADE."));
          }
        } finally {
          if (loadAbort.current === controller) {
            loadAbort.current = null;
            setRefreshing(false);
          }
        }
      })();
    },
    [fetchAuditList, fetchPolicyStatus, setError],
  );

  const loadHistoryRef = useRef(loadHistory);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps WS event handler pointed at latest filter-aware reload without resubscribing
  useEffect(() => {
    loadHistoryRef.current = loadHistory;
  }, [loadHistory]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches filtered audit history when filters, debounced search, or workspace change
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        await fetchAuditList(controller.signal);
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(errorMessage(failure, "Не удалось загрузить историю действий SAP ADE."));
        }
      }
    })();
    return () => {
      controller.abort();
    };
  }, [fetchAuditList, setError]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads workspace policy status once per workspace binding
  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      await fetchPolicyStatus(controller.signal);
    })();
    return () => {
      controller.abort();
    };
  }, [fetchPolicyStatus]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts manual refresh requests on unmount
  useEffect(() => {
    return () => {
      loadAbort.current?.abort();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to audit and policy push events so history stays current
  useEffect(() => {
    return client.subscribeEvents((event) => {
      if (
        event.topic !== "sap.audit.changed" &&
        event.topic !== "sap.policy.changed" &&
        event.topic !== "sap.operations.changed" &&
        event.topic !== "sap.agent.changed"
      ) {
        return;
      }
      if ("workspaceId" in event && event.workspaceId && event.workspaceId !== workspaceId) return;
      loadHistoryRef.current({ includePolicy: event.topic === "sap.policy.changed" });
    });
  }, [client, workspaceId]);

  const handleApproveRelaxation = (relaxation: PendingPolicyRelaxation) => {
    if (busy) return;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        const next = normalizePolicyStatus(
          await client.request(
            "sap.policy.approveRelaxation",
            {
              workspaceId,
              relaxationId: relaxation.id,
              candidateDigest: relaxation.candidateDigest,
              confirmed: true,
            },
            { caller: { surface: "panel", contributionId: "operations", workspaceId } },
          ),
        );
        setPolicyStatus(next);
        onPolicyUpdatedRef.current?.(next);
        loadHistory({ includePolicy: false });
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось подтвердить ослабление политики."));
      } finally {
        setBusy(false);
      }
    })();
  };

  const handleRejectRelaxation = (relaxation: PendingPolicyRelaxation) => {
    if (busy) return;
    setBusy(true);
    setError("");
    void (async () => {
      try {
        const next = normalizePolicyStatus(
          await client.request(
            "sap.policy.rejectRelaxation",
            {
              workspaceId,
              relaxationId: relaxation.id,
              candidateDigest: relaxation.candidateDigest,
            },
            { caller: { surface: "panel", contributionId: "operations", workspaceId } },
          ),
        );
        setPolicyStatus(next);
        onPolicyUpdatedRef.current?.(next);
        loadHistory({ includePolicy: false });
      } catch (failure) {
        setError(errorMessage(failure, "Не удалось отклонить ослабление политики."));
      } finally {
        setBusy(false);
      }
    })();
  };

  const loading = events === null || refreshing;
  const showHistorySkeleton = useDelayedLoading(events === null);
  const visibleEvents = events ?? [];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5">
      {policyStatus ? (
        <PolicyStatusCard
          busy={busy}
          onApprove={handleApproveRelaxation}
          onReject={handleRejectRelaxation}
          status={policyStatus}
        />
      ) : null}

      <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card/30 p-2">
        <div className="flex items-center gap-1.5">
          <SapSearchInput
            aria-label="Поиск по журналу аудита"
            className="h-7 flex-1 rounded-md text-xs sm:h-7"
            onChange={(event) => {
              setSearch(event.currentTarget.value);
              setLimit(PAGE_SIZE);
            }}
            placeholder="Поиск по объекту, операции, треду или CTS"
            value={search}
          />
          <SapButton
            onClick={() => loadHistory()}
            pending={loading}
            pendingLabel="Обновляем…"
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden />
            Обновить
          </SapButton>
        </div>

        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          <SapSelect
            ariaLabel="Фильтр по треду"
            onValueChange={(value) => {
              setThreadFilter(value);
              setLimit(PAGE_SIZE);
            }}
            options={[
              { value: "", label: "Все треды" },
              ...threads.map((id) => ({ value: id, label: shortId(id) })),
            ]}
            size="compact"
            value={threadFilter}
          />
          <SapSelect
            ariaLabel="Фильтр по типу действия"
            onValueChange={(value) => {
              setKindFilter(value as "" | AuditEventKind);
              setLimit(PAGE_SIZE);
            }}
            options={[
              { value: "", label: "Все типы" },
              ...(Object.keys(KIND_LABELS) as AuditEventKind[]).map((kind) => ({
                value: kind,
                label: KIND_LABELS[kind],
              })),
            ]}
            size="compact"
            value={kindFilter}
          />
          <SapSelect
            ariaLabel="Фильтр по среде"
            onValueChange={(value) => {
              setEnvFilter(value as "" | SapEnvironment);
              setLimit(PAGE_SIZE);
            }}
            options={[
              { value: "", label: "Все среды" },
              { value: "DEV", label: "DEV" },
              { value: "TEST", label: "TEST" },
              { value: "PRD", label: "PRD" },
            ]}
            size="compact"
            value={envFilter}
          />
          <SapSelect
            ariaLabel="Фильтр по статусу"
            onValueChange={(value) => {
              setOutcomeFilter(value as "" | AuditEventOutcome);
              setLimit(PAGE_SIZE);
            }}
            options={[
              { value: "", label: "Все статусы" },
              ...(Object.keys(OUTCOME_META) as AuditEventOutcome[]).map((outcome) => ({
                value: outcome,
                label: OUTCOME_META[outcome].label,
              })),
            ]}
            size="compact"
            value={outcomeFilter}
          />
        </div>
      </div>

      {error ? (
        <SapAlert
          onDismiss={errorBanner.clear}
          size="compact"
          title="Ошибка журнала действий"
          tone="danger"
        >
          {error}
        </SapAlert>
      ) : null}

      <div className="flex items-center justify-between text-2xs text-muted-foreground">
        <span className="tabular-nums">
          Событий: {visibleEvents.length} из {total}
        </span>
        {threadFilter || kindFilter || envFilter || outcomeFilter || search ? (
          <SapButton
            onClick={() => {
              setThreadFilter("");
              setKindFilter("");
              setEnvFilter("");
              setOutcomeFilter("");
              setSearch("");
              setLimit(PAGE_SIZE);
            }}
            size="xs"
            variant="ghost"
          >
            Сбросить фильтры
          </SapButton>
        ) : null}
      </div>

      {events === null ? (
        showHistorySkeleton ? (
          <SapTreeListSkeleton count={5} label="Загрузка истории действий" />
        ) : null
      ) : visibleEvents.length === 0 ? (
        <SapEmptyState compact title="Событий аудита пока нет" />
      ) : (
        <ul className="flex flex-col gap-1.5">
          {visibleEvents.map((event) => (
            <AuditEventRow
              event={event}
              key={event.id}
              onSelectThread={(threadId) => {
                setThreadFilter(threadId);
                setLimit(PAGE_SIZE);
              }}
            />
          ))}
        </ul>
      )}

      {hasMore ? (
        <div className="flex justify-center pt-1">
          <SapButton
            disabled={loading}
            onClick={() => setLimit((current) => current + PAGE_SIZE)}
            size="xs"
            variant="outline"
          >
            Показать ещё
          </SapButton>
        </div>
      ) : null}
    </div>
  );
}
