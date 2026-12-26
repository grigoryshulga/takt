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
  return m10 === 1 ? `${abs} объект` : m10 >= 2 && m10 <= 4 ? `${abs} объекта` : `${abs} объектов`;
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
  return t.type === "TABL"
    ? `sap://table/${t.name}`
    : t.type === "FUNC"
      ? `sap://fm/${t.name}`
      : `sap://object/${t.type}/${t.name}`;
}

export const toggleTaskExpanded = (
  current: Readonly<Record<string, boolean>>,
  taskTrkorr: string,
): Record<string, boolean> => ({ ...current, [taskTrkorr]: !current[taskTrkorr] });

export async function fetchTransportDetailData(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly profileId?: string | undefined;
}): Promise<TransportDetailFetchResult> {
  const trkorr = input.trkorr.trim().toUpperCase();
  const base = {
    workspaceId: input.workspaceId,
    ...(input.profileId ? { profileId: input.profileId } : {}),
  };
  const [inspectRes, historyRes] = await Promise.allSettled([
    input.client.request("sap.transports.inspect", { ...base, trkorr }),
    input.client.request("sap.transport.importHistory", { ...base, transport: trkorr }),
  ]);
  const error =
    inspectRes.status === "rejected" &&
    !(inspectRes.reason instanceof SapRpcError && inspectRes.reason.httpStatus === 404) &&
    !isStmsUnsupportedError(inspectRes.reason)
      ? errorText(inspectRes.reason, "Не удалось загрузить данные транспорта.")
      : undefined;
  return {
    inspect: inspectRes.status === "fulfilled" ? inspectRes.value : null,
    importHistory: historyRes.status === "fulfilled" ? historyRes.value : null,
    ...(error ? { error } : {}),
  };
}

export async function runTransportAtcAction(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly nav: SapLaneNavigation;
}): Promise<void> {
  input.nav.openAtc?.({ scopeKind: "transport", trkorr: input.trkorr.trim().toUpperCase() });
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
  const extra = input.profileId ? { profileId: input.profileId } : {};
  if (isTableObject(type)) input.nav.openTable({ tableName: name, mode: "data", ...extra });
  else input.nav.openObjectDefinition({ type, name, ...extra });
}

function TransportObjectRows({
  objects,
  nav,
  profileId,
  className,
  rowClassName,
}: {
  readonly objects: readonly SapTransportsInspectObject[];
  readonly nav: SapLaneNavigation;
  readonly profileId?: string | undefined;
  readonly className: string;
  readonly rowClassName: string;
}) {
  return (
    <div className={className}>
      {objects.map((o) => (
        <button
          className={rowClassName}
          key={`${o.objectType}:${o.objectName}`}
          onClick={() => void openTransportDetailObject({ obj: o, nav, profileId })}
          type="button"
        >
          <span className="min-w-0 truncate">{`${o.objectType} ${o.objectName}`}</span>
          {o.description ? (
            <span className="truncate font-sans text-muted-foreground">{o.description}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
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

  const bindAction = useAsyncAction(() =>
    bindTransportToWorktreeAction({ client, workspaceId, trkorr: normalizedTrkorr, nav }),
  );
  const atcAction = useAsyncAction(() =>
    runTransportAtcAction({ client, workspaceId, trkorr: normalizedTrkorr, nav }),
  );
  const showSkeleton = useDelayedLoading(loading && !inspect);
  const { directObjects, objectsByTask } = useMemo(() => {
    const direct: SapTransportsInspectObject[] = [];
    const byTask = new Map<string, SapTransportsInspectObject[]>();
    for (const o of inspect?.objects ?? []) {
      const k = (o.taskTrkorr ?? "").trim().toUpperCase();
      if (!k) direct.push(o);
      else (byTask.get(k) ?? byTask.set(k, []).get(k)!).push(o);
    }
    return { directObjects: direct, objectsByTask: byTask };
  }, [inspect?.objects]);
  const released = (inspect?.statusCode ?? inspect?.status ?? "").trim().toUpperCase() === "R";

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-cts-trkorr={normalizedTrkorr}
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
          <span
            className="truncate font-mono font-medium text-xs"
            data-slot="sap-cts-detail-trkorr"
          >
            {normalizedTrkorr}
          </span>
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
            {(inspect.tasks ?? []).map((task) => {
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
                    <TransportObjectRows
                      className="divide-y divide-border/40 border-t border-border/50"
                      nav={nav}
                      objects={taskObjs}
                      profileId={profileId}
                      rowClassName="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1 text-left font-mono text-2xs hover:bg-accent/50"
                    />
                  ) : null}
                </div>
              );
            })}
            {directObjects.length > 0 ? (
              <TransportObjectRows
                className="divide-y divide-border/40 rounded-md border border-border/60"
                nav={nav}
                objects={directObjects}
                profileId={profileId}
                rowClassName="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-1.5 text-left font-mono text-2xs hover:bg-accent/50"
              />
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
