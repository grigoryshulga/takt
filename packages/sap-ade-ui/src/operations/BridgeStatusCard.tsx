import { RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import {
  bridgeCapabilities,
  bridgeStatusView,
  manualBridgeModules,
  type BridgeStatus,
  type BridgeView,
  type DiffSnapshotPayload,
} from "../core/models";
import type { SapBridgeStatusResult } from "../core/sapRpcTypes";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapCard, SapCardHeader } from "../core/ui/SapCard";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapInput } from "../core/ui/SapInput";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapSelect } from "../core/ui/SapSelect";
import { cn } from "../core/ui/cn";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { operationErrorMessage as errorMessage } from "./errorText";

export interface BridgeStatusViewProps {
  readonly view: BridgeView;
  readonly status?: BridgeStatus | undefined;
  readonly adapterExecutable?: string | undefined;
  readonly children?: ReactNode | undefined;
}

const BridgeRow = ({
  label,
  statusText,
  warn,
}: {
  label: string;
  statusText: string;
  warn?: boolean;
}) => (
  <div className="flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-accent/50">
    <span className="min-w-0 flex-1 truncate text-xs">{label}</span>
    {warn ? (
      <SapBadge size="sm" variant="warning">
        {statusText}
      </SapBadge>
    ) : (
      <span className="shrink-0 text-2xs text-muted-foreground">{statusText}</span>
    )}
  </div>
);

export function BridgeStatusView({
  view,
  status,
  adapterExecutable,
  children,
}: BridgeStatusViewProps) {
  return (
    <div className="flex min-w-0 flex-col gap-2.5">
      <SapKeyValue
        dense
        items={[
          {
            label: "Модули",
            value: `${view.available} из ${view.total}`,
            tone: view.allAvailable ? "success" : "warning",
          },
          { label: "Итог", value: view.summary },
          ...(adapterExecutable
            ? [{ label: "Адаптер", mono: true, value: adapterExecutable }]
            : []),
        ]}
      />
      {view.missing.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-0.5 border-border/50 border-t pt-2">
          <span className="px-1.5 font-medium text-2xs text-muted-foreground">Не хватает</span>
          {view.missing.map((r) => (
            <BridgeRow key={r.key} label={r.label} statusText={r.status} warn />
          ))}
        </div>
      ) : null}
      {view.manual.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-0.5 border-border/50 border-t pt-2">
          <span className="px-1.5 font-medium text-2xs text-muted-foreground">
            Установлено вручную
          </span>
          {view.manual.map((r) => (
            <BridgeRow key={r.key} label={r.label} statusText={r.status} />
          ))}
        </div>
      ) : null}
      {status ? (
        <SapCollapsible title={`Возможности (${bridgeCapabilities.length})`}>
          <div className="flex flex-col gap-0.5">
            {bridgeCapabilities.map((c) => {
              const ok = status.capabilities?.[c.key] === true;
              return (
                <BridgeRow
                  key={c.key}
                  label={c.label}
                  statusText={ok ? "Доступно" : "Нет"}
                  warn={!ok}
                />
              );
            })}
            {manualBridgeModules.map((m) => {
              const ok = Array.isArray(status.installed) && status.installed.includes(m.name);
              return (
                <BridgeRow
                  key={m.name}
                  label={m.label}
                  statusText={ok ? "Вручную" : "Нет"}
                  warn={!ok}
                />
              );
            })}
          </div>
        </SapCollapsible>
      ) : null}
      {children}
    </div>
  );
}

export interface BridgeStatusCardProps {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly onOpenDiff?: ((payload: DiffSnapshotPayload) => void) | undefined;
  readonly className?: string | undefined;
}

const transportsOf = (status: SapBridgeStatusResult): readonly string[] => {
  const v = (status as { transports?: unknown }).transports;
  return Array.isArray(v)
    ? v.filter((i): i is string => typeof i === "string" && i.length > 0)
    : [];
};

export function BridgeStatusCard({
  client,
  workspaceId,
  onOpenDiff,
  className,
}: BridgeStatusCardProps) {
  const [status, setStatus] = useState<SapBridgeStatusResult | null>(null);
  const [loading, setLoading] = useState(true);
  const errorBanner = useScopedBanner(workspaceId);
  const { set: setError } = errorBanner;
  const messageBanner = useScopedBanner(workspaceId);
  const { set: setMessage } = messageBanner;
  const [installOpen, setInstallOpen] = useState(false);
  const [transport, setTransport] = useState("");
  const [manualTransport, setManualTransport] = useState(false);
  const mountedRef = useRef(true);
  const actionAbort = useRef<AbortController | null>(null);

  const fetchStatus = useCallback(
    async (signal: AbortSignal, autoTransport: boolean) => {
      try {
        const res = await client.request("sap.bridge.status", { workspaceId }, { signal });
        if (!mountedRef.current || signal.aborted) return;
        setStatus(res);
        const first = transportsOf(res)[0];
        if (autoTransport && first) setTransport(first);
        setError("");
      } catch (failure) {
        if (mountedRef.current && !signal.aborted)
          setError(errorMessage(failure, "Не удалось получить статус SAP Bridge."));
      } finally {
        if (mountedRef.current && !signal.aborted) setLoading(false);
      }
    },
    [client, setError, workspaceId],
  );

  const load = useCallback(() => {
    actionAbort.current?.abort();
    const ctrl = new AbortController();
    actionAbort.current = ctrl;
    setLoading(true);
    setError("");
    void fetchStatus(ctrl.signal, !manualTransport && !transport.trim()).finally(() => {
      if (actionAbort.current === ctrl) actionAbort.current = null;
    });
  }, [fetchStatus, manualTransport, setError, transport]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads ZMCP_BRIDGE status on mount and aborts on unmount
  useEffect(() => {
    mountedRef.current = true;
    const ctrl = new AbortController();
    void Promise.resolve().then(() => {
      if (mountedRef.current && !ctrl.signal.aborted) void fetchStatus(ctrl.signal, true);
    });
    return () => {
      mountedRef.current = false;
      ctrl.abort();
      actionAbort.current?.abort();
    };
  }, [fetchStatus]);

  const view = status ? bridgeStatusView(status) : null;
  const transports = status ? transportsOf(status) : [];

  const prepareInstall = () => {
    if (loading) return;
    actionAbort.current?.abort();
    const ctrl = new AbortController();
    actionAbort.current = ctrl;
    setLoading(true);
    setError("");
    setMessage("");
    void (async () => {
      try {
        const prepared = await client.request(
          "sap.bridge.prepareInstall",
          { workspaceId, transport: transport.trim().toUpperCase() },
          { signal: ctrl.signal, timeoutMs: 120_000 },
        );
        if (!mountedRef.current || ctrl.signal.aborted) return;
        const payload =
          onOpenDiff && prepared.review
            ? await loadDiffSnapshotPayload(client, workspaceId, prepared.review, {
                signal: ctrl.signal,
              }).catch(() => null)
            : null;
        if (!mountedRef.current || ctrl.signal.aborted) return;
        if (payload && onOpenDiff) onOpenDiff(payload);
        else setMessage("Установка подготовлена. Откройте Diff SAP в панели SAP.");
        setInstallOpen(false);
      } catch (failure) {
        if (mountedRef.current && !ctrl.signal.aborted)
          setError(errorMessage(failure, "Не удалось подготовить установку моста."));
      } finally {
        if (actionAbort.current === ctrl) actionAbort.current = null;
        if (mountedRef.current && !ctrl.signal.aborted) setLoading(false);
      }
    })();
  };

  return (
    <SapCard className={cn("border-border/60 bg-card/40", className)} padding="sm">
      <SapCardHeader
        actions={
          <SapButton
            onClick={load}
            pending={loading && !installOpen}
            pendingLabel="Обновляем…"
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden />
            Обновить
          </SapButton>
        }
        title="Мост ZMCP_BRIDGE"
      />
      <div className="mt-2.5 space-y-2 border-border/50 border-t pt-2.5">
        {errorBanner.value ? (
          <SapAlert
            onDismiss={errorBanner.clear}
            size="compact"
            title="Мост SAP недоступен"
            tone="danger"
          >
            {errorBanner.value}
          </SapAlert>
        ) : null}
        {messageBanner.value ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={messageBanner.seq}
            onDismiss={messageBanner.clear}
            size="compact"
            tone="success"
          >
            {messageBanner.value}
          </SapAlert>
        ) : null}
        {!view ? (
          <p className="text-muted-foreground text-xs">
            {loading ? "Проверяем мост SAP." : "Статус моста не загружен."}
          </p>
        ) : (
          <BridgeStatusView
            adapterExecutable={status?.adapterExecutable}
            status={status ?? undefined}
            view={view}
          >
            {view.missing.length > 0 ? (
              <div className="flex min-w-0 flex-col gap-2 border-border/50 border-t pt-2">
                {!installOpen ? (
                  <SapButton onClick={() => setInstallOpen(true)} size="sm" variant="outline">
                    Установить недостающие…
                  </SapButton>
                ) : (
                  <div className="flex min-w-0 flex-col gap-2 rounded-lg border border-warning/32 bg-warning-surface/30 p-2.5">
                    <p className="font-medium text-xs">Установить недостающие модули моста?</p>
                    {transports.length > 0 && !manualTransport ? (
                      <SapSelect
                        ariaLabel="Запрос для установки моста"
                        className="[&_select]:h-7 [&_select]:rounded-md [&_select]:font-mono [&_select]:text-xs"
                        onValueChange={(v) =>
                          v === "__manual__"
                            ? (setManualTransport(true), setTransport(""))
                            : setTransport(v)
                        }
                        options={[
                          ...transports.map((n) => ({ label: n, value: n })),
                          { label: "Другой запрос…", value: "__manual__" },
                        ]}
                        value={transport}
                      />
                    ) : (
                      <SapInput
                        aria-label="Номер запроса для установки моста"
                        className="h-7 rounded-md font-mono text-xs sm:h-7"
                        onChange={(e) => setTransport(e.currentTarget.value.toUpperCase())}
                        placeholder="Номер запроса или задачи Workbench"
                        value={transport}
                      />
                    )}
                    <div className="flex flex-wrap items-center gap-1.5">
                      <SapButton
                        disabled={loading || !/^[A-Z0-9]{1,20}$/u.test(transport.trim())}
                        onClick={prepareInstall}
                        pending={loading}
                        pendingLabel="Устанавливаем…"
                        size="sm"
                        variant="default"
                      >
                        Установить
                      </SapButton>
                      <SapButton onClick={() => setInstallOpen(false)} size="sm" variant="ghost">
                        Отмена
                      </SapButton>
                    </div>
                  </div>
                )}
              </div>
            ) : null}
          </BridgeStatusView>
        )}
      </div>
    </SapCard>
  );
}
