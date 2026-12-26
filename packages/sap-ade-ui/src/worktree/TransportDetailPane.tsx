import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Link2Icon,
  RefreshCwIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { normalizeAbapObjectTarget, objectTypeCode, type Workspace } from "../core/models";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapTransportImportHistoryResult,
  SapTransportsInspectObject,
  SapTransportsInspectResult,
} from "../core/sapRpcTypes";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import type { SapCardProgressOverlayProps } from "../core/ui/SapCardProgressOverlay";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { isStmsUnsupportedError, TransportStmsRouteBadges } from "./TransportStmsBadge";
import { collectPendingBatchTransportNumbers, errorText, isTableObject } from "./worktreeHelpers";

export interface TransportDetailPaneProps {
  readonly workspaceId: string;
  readonly workspace?: Workspace | null | undefined;
  readonly trkorr: string;
  readonly profileId?: string | undefined;
  readonly viewKey?: string | undefined;
  readonly initialInspect?: SapTransportsInspectResult | null | undefined;
  readonly initialActionOverlay?: SapCardProgressOverlayProps | null | undefined;
  readonly initialExpandedTasks?: Readonly<Record<string, boolean>> | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly onClose?: (() => void) | undefined;
}

export interface TransportDetailFetchResult {
  readonly inspect: SapTransportsInspectResult | null;
  readonly importHistory: SapTransportImportHistoryResult | null;
  readonly error?: string | undefined;
}

export function formatObjectsCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const m100 = abs % 100;
  const m10 = abs % 10;
  if (m100 >= 11 && m100 <= 14) return `${abs} объектов`;
  if (m10 === 1) return `${abs} объект`;
  if (m10 >= 2 && m10 <= 4) return `${abs} объекта`;
  return `${abs} объектов`;
}

export function buildObjectSapUri(obj: {
  readonly objectType: string;
  readonly objectName: string;
  readonly sapUri?: string | undefined;
}): string {
  const explicit = (obj.sapUri ?? "").trim();
  if (explicit.startsWith("sap://")) return explicit;
  const t = normalizeAbapObjectTarget(
    obj.objectType || "CLAS",
    obj.objectName.trim().toUpperCase(),
  );
  if (t.type === "TABL") return `sap://table/${t.name}`;
  if (t.type === "FUNC") return `sap://fm/${t.name}`;
  return `sap://object/${t.type}/${t.name}`;
}

export function toggleTaskExpanded(
  current: Readonly<Record<string, boolean>>,
  taskTrkorr: string,
): Record<string, boolean> {
  return { ...current, [taskTrkorr]: !current[taskTrkorr] };
}

export async function fetchTransportDetailData(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly profileId?: string | undefined;
}): Promise<TransportDetailFetchResult> {
  const trkorr = input.trkorr.trim().toUpperCase();
  const [inspectRes, historyRes] = await Promise.allSettled([
    input.client.request("sap.transports.inspect", {
      workspaceId: input.workspaceId,
      trkorr,
      ...(input.profileId ? { profileId: input.profileId } : {}),
    }),
    input.client.request("sap.transport.importHistory", {
      workspaceId: input.workspaceId,
      transport: trkorr,
      ...(input.profileId ? { profileId: input.profileId } : {}),
    }),
  ]);
  const inspect = inspectRes.status === "fulfilled" ? inspectRes.value : null;
  const importHistory = historyRes.status === "fulfilled" ? historyRes.value : null;
  const error =
    inspectRes.status === "rejected" &&
    !(inspectRes.reason instanceof SapRpcError && inspectRes.reason.httpStatus === 404) &&
    !isStmsUnsupportedError(inspectRes.reason)
      ? errorText(inspectRes.reason, "Не удалось загрузить данные транспорта.")
      : undefined;
  return { inspect, importHistory, ...(error ? { error } : {}) };
}

export async function runTransportAtcAction(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly nav: SapLaneNavigation;
}): Promise<void> {
  input.nav.openAtc?.({
    scopeKind: "transport",
    trkorr: input.trkorr.trim().toUpperCase(),
  });
}

export async function bindTransportToWorktreeAction(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly nav: SapLaneNavigation;
}): Promise<void> {
  await input.client.request("sap.bindTransport", {
    workspaceId: input.workspaceId,
    number: input.trkorr.trim().toUpperCase(),
  });
  await input.nav.refreshShellMetrics();
}

export async function openTransportDetailObject(input: {
  readonly obj: Pick<SapTransportsInspectObject, "objectType" | "objectName" | "sapUri">;
  readonly nav: SapLaneNavigation;
  readonly profileId?: string | undefined;
}): Promise<void> {
  const type = objectTypeCode(input.obj.objectType || "CLAS");
  const name = input.obj.objectName.trim().toUpperCase();
  if (isTableObject(type)) {
    input.nav.openTable({
      tableName: name,
      mode: "data",
      ...(input.profileId ? { profileId: input.profileId } : {}),
    });
    return;
  }
  input.nav.openObjectDefinition({
    type,
    name,
    ...(input.profileId ? { profileId: input.profileId } : {}),
  });
}

export function TransportDetailPane({
  workspaceId,
  workspace,
  trkorr,
  profileId,
  initialInspect = null,
  initialExpandedTasks,
  client,
  nav,
  onClose,
}: TransportDetailPaneProps) {
  const normalizedTrkorr = trkorr.trim().toUpperCase();
  const [inspect, setInspect] = useState<SapTransportsInspectResult | null>(initialInspect);
  const [history, setHistory] = useState<SapTransportImportHistoryResult | null>(null);
  const [loading, setLoading] = useState(!initialInspect);
  const [error, setError] = useState("");
  const [expandedTasks, setExpandedTasks] = useState<Readonly<Record<string, boolean>>>(
    () => initialExpandedTasks ?? {},
  );

  const slice = useSapStore((s) => selectWorkspaceSlice(s, workspaceId));
  const pendingTransports = useMemo(
    () => collectPendingBatchTransportNumbers(slice?.unresolvedPlans ?? []),
    [slice?.unresolvedPlans],
  );
  const isPendingBatchTransport = pendingTransports.has(normalizedTrkorr);
  const isBound = (workspace?.transports ?? []).some(
    (t) => t.trim().toUpperCase() === normalizedTrkorr,
  );

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    const res = await fetchTransportDetailData({
      client,
      workspaceId,
      trkorr: normalizedTrkorr,
      profileId,
    });
    setInspect(res.inspect);
    setHistory(res.importHistory);
    if (res.error) setError(res.error);
    setLoading(false);
  }, [client, normalizedTrkorr, profileId, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches transport inspect + STMS history on mount/change
  useEffect(() => {
    if (initialInspect) return;
    let active = true;
    void Promise.resolve().then(() => {
      if (active) void load();
    });
    return () => {
      active = false;
    };
  }, [initialInspect, load]);

  const bindAction = useAsyncAction(async () => {
    await bindTransportToWorktreeAction({ client, workspaceId, trkorr: normalizedTrkorr, nav });
  });
  const atcAction = useAsyncAction(async () => {
    await runTransportAtcAction({ client, workspaceId, trkorr: normalizedTrkorr, nav });
  });

  const showSkeleton = useDelayedLoading(loading && !inspect);
  const tasks = inspect?.tasks ?? [];
  const directObjects = useMemo(
    () => (inspect?.objects ?? []).filter((o) => !o.taskTrkorr?.trim()),
    [inspect?.objects],
  );
  const objectsByTask = useMemo(() => {
    const map = new Map<string, SapTransportsInspectObject[]>();
    for (const o of inspect?.objects ?? []) {
      const k = (o.taskTrkorr ?? "").trim().toUpperCase();
      if (!k) continue;
      const list = map.get(k);
      if (list) list.push(o);
      else map.set(k, [o]);
    }
    return map;
  }, [inspect?.objects]);

  const released = (inspect?.statusCode ?? inspect?.status ?? "").trim().toUpperCase() === "R";

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-slot="sap-transport-detail-pane"
    >
      <div
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2")}
        data-surface-subheader
      >
        <div className="flex min-w-0 items-center gap-1.5">
          {onClose ? (
            <SapButton onClick={onClose} size="xs" variant="ghost">
              <ArrowLeftIcon aria-hidden className="size-3.5" />
            </SapButton>
          ) : null}
          <span className="truncate font-mono font-medium text-xs">{normalizedTrkorr}</span>
          {inspect ? (
            <SapBadge size="sm" variant={released ? "success" : "outline"}>
              {released ? "Освобождён" : "Изменяемый"}
            </SapBadge>
          ) : null}
          <TransportStmsRouteBadges
            importHistory={history}
            route={inspect?.route}
            status={inspect?.statusCode}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {!isBound ? (
            <SapButton
              actionStatus={bindAction.status}
              data-slot="sap-cts-detail-bind"
              onClick={() => void bindAction.run()}
              pending={bindAction.pending}
              size="xs"
              variant="outline"
            >
              <Link2Icon aria-hidden className="size-3" />
              Привязать
            </SapButton>
          ) : null}
          {!isPendingBatchTransport ? (
            <SapButton
              actionStatus={atcAction.status}
              data-slot="sap-cts-detail-run-atc"
              onClick={() => void atcAction.run()}
              pending={atcAction.pending}
              size="xs"
              variant="outline"
            >
              <ShieldCheckIcon aria-hidden className="size-3" />
              Запустить ATC
            </SapButton>
          ) : null}
          <SapButton
            disabled={loading}
            onClick={() => void load()}
            pending={loading}
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3">
        {showSkeleton ? (
          <SapTreeListSkeleton count={5} label="Загрузка транспорта" />
        ) : error ? (
          <SapAlert size="compact" title="Ошибка загрузки транспорта" tone="danger">
            {error}
          </SapAlert>
        ) : !inspect ? (
          <SapEmptyState compact title="Нет данных по транспорту" />
        ) : (
          <>
            <div className="rounded-md border border-border/60 bg-card/50 p-2.5 text-xs">
              <div className="font-medium text-foreground">
                {inspect.description || "Без описания"}
              </div>
              <div className="mt-1 flex flex-wrap gap-3 font-mono text-2xs text-muted-foreground">
                {inspect.owner ? <span>{`Владелец: ${inspect.owner}`}</span> : null}
                <span>{inspect.requestTypeLabel || "Workbench"}</span>
                <span>{formatObjectsCountRu(inspect.objectCount)}</span>
              </div>
              {inspect.postAtc?.status === "action_required" ? (
                <div className="mt-1.5">
                  <SapBadge data-slot="sap-cts-post-atc-badge" size="sm" variant="error">
                    {`Требует исправления ATC · ${inspect.postAtc.violatingSummary.p1} P1`}
                  </SapBadge>
                </div>
              ) : null}
            </div>

            {tasks.map((task) => {
              const taskKey = task.trkorr.trim().toUpperCase();
              const expanded = Boolean(expandedTasks[taskKey]);
              const taskObjs = objectsByTask.get(taskKey) ?? [];
              return (
                <div className="rounded-md border border-border/60 bg-card/30" key={taskKey}>
                  <button
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-muted/40"
                    onClick={() => setExpandedTasks((prev) => toggleTaskExpanded(prev, taskKey))}
                    type="button"
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      {expanded ? (
                        <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
                      ) : (
                        <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
                      )}
                      <span className="font-mono font-medium">{taskKey}</span>
                      <span className="truncate text-muted-foreground">{task.owner}</span>
                    </span>
                    <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                      {formatObjectsCountRu(taskObjs.length)}
                    </span>
                  </button>
                  {expanded && taskObjs.length > 0 ? (
                    <div className="border-t border-border/50 divide-y divide-border/40">
                      {taskObjs.map((o) => (
                        <button
                          className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1 text-left font-mono text-2xs hover:bg-accent/50"
                          key={`${o.objectType}:${o.objectName}`}
                          onClick={() => void openTransportDetailObject({ obj: o, nav, profileId })}
                          type="button"
                        >
                          <span className="min-w-0 truncate">{`${o.objectType} ${o.objectName}`}</span>
                          {o.description ? (
                            <span className="truncate font-sans text-muted-foreground">
                              {o.description}
                            </span>
                          ) : null}
                        </button>
                      ))}
                    </div>
                  ) : null}
                </div>
              );
            })}

            {directObjects.length > 0 ? (
              <div className="rounded-md border border-border/60 divide-y divide-border/40">
                {directObjects.map((o) => (
                  <button
                    className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left font-mono text-2xs hover:bg-accent/50"
                    key={`${o.objectType}:${o.objectName}`}
                    onClick={() => void openTransportDetailObject({ obj: o, nav, profileId })}
                    type="button"
                  >
                    <span className="min-w-0 truncate">{`${o.objectType} ${o.objectName}`}</span>
                    {o.description ? (
                      <span className="truncate font-sans text-muted-foreground">
                        {o.description}
                      </span>
                    ) : null}
                  </button>
                ))}
              </div>
            ) : null}

            {history?.available && history.systems?.length ? (
              <div className="rounded-md border border-border/60 p-2.5">
                <div className="mb-1.5 font-medium text-2xs text-muted-foreground">
                  История импорта STMS
                </div>
                <div className="flex flex-col gap-1">
                  {history.systems.map((sys) => (
                    <div
                      className="flex items-center justify-between gap-2 font-mono text-2xs"
                      key={sys.system}
                    >
                      <span>{sys.system}</span>
                      <span className="text-muted-foreground">
                        {sys.maxRc !== null && sys.maxRc !== undefined
                          ? `RC ${sys.maxRc}`
                          : sys.status}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
