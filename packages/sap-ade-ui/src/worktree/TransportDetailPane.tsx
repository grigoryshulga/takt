import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  PlayIcon,
  PlusCircleIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { formatAtcErrorMessage, openAtcView, requestAtcCheck } from "../atc/atcModel";
import type { SapLaneNavigation } from "../core/laneContracts";
import { normalizeAbapObjectTarget, objectTypeCode, type Workspace } from "../core/models";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type {
  SapTransportDetails,
  SapTransportImportHistoryResult,
  SapTransportObject,
  SapTransportsInspectObject,
  SapTransportsInspectResult,
} from "../core/sapRpcTypes";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { describeTransportView } from "../core/sapViews";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import {
  SapCardProgressOverlay,
  type SapCardProgressOverlayProps,
} from "../core/ui/SapCardProgressOverlay";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { createObjectLaunchers } from "./objectLaunchers";
import {
  buildInspectorTaskViews,
  type TransportInspectorObjectView,
  type TransportInspectorTaskView,
} from "./TransportInspectorCard";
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

function isRpcUnsupportedError(cause: unknown): boolean {
  if (isStmsUnsupportedError(cause)) return true;
  if (cause instanceof SapRpcError && (cause.code === "not_found" || cause.httpStatus === 404)) {
    return true;
  }
  return false;
}

function isReleasedStatus(status: string | undefined): boolean {
  const upper = (status ?? "").trim().toUpperCase();
  return upper === "R" || upper === "RELEASED" || upper === "O";
}

export function formatObjectsCountRu(count: number): string {
  const abs = Math.abs(Math.trunc(count));
  const mod100 = abs % 100;
  const mod10 = abs % 10;
  if (mod100 >= 11 && mod100 <= 14) return `${abs} объектов`;
  if (mod10 === 1) return `${abs} объект`;
  if (mod10 >= 2 && mod10 <= 4) return `${abs} объекта`;
  return `${abs} объектов`;
}

function resolveRequestTypeLabel(inspect: SapTransportsInspectResult | null): string {
  const explicit = inspect?.requestTypeLabel?.trim();
  if (explicit) return explicit;
  const rawType = (inspect?.type ?? "").trim().toLowerCase();
  if (rawType === "customizing") return "Customizing";
  if (rawType === "transport_of_copies") return "Transport of Copies";
  return "Workbench";
}

function objectTypeBadgeClasses(code: string): string {
  switch (code) {
    case "CLAS":
      return "border-info/30 bg-info/8 text-info-foreground dark:bg-info/16";
    case "INTF":
    case "TABL":
    case "STRU":
    case "VIEW":
    case "DDLS":
    case "DTEL":
    case "DOMA":
    case "TTYP":
      return "border-success/30 bg-success/8 text-success-foreground dark:bg-success/16";
    case "FUGR":
    case "FUNC":
    case "DEVC":
      return "border-warning/30 bg-warning/8 text-warning-foreground dark:bg-warning/16";
    case "MSAG":
      return "border-error/30 bg-error/8 text-error-foreground dark:bg-error/16";
    default:
      return "border-border/60 bg-muted/70 text-foreground";
  }
}

function normalizeInspectObject(raw: SapTransportsInspectObject): TransportInspectorObjectView {
  const rawType = (raw.objectType ?? "").trim();
  const objectType = rawType.length === 0 || rawType === "-" ? "-" : objectTypeCode(rawType);
  return {
    pgmid: (raw.pgmid || "R3TR").trim().toUpperCase(),
    objectType,
    objectName: raw.objectName.trim().toUpperCase(),
    lockFlag: Boolean(raw.lockFlag),
    sapUri: (raw.sapUri ?? "").trim(),
    taskTrkorr: (raw.taskTrkorr ?? "").trim().toUpperCase(),
    description: (raw.description ?? "").trim(),
    navigable: Boolean(raw.navigable),
  };
}

function normalizeFallbackObject(raw: SapTransportObject): TransportInspectorObjectView {
  const rawType = (raw.type ?? "").trim();
  const objectType = rawType.length === 0 || rawType === "-" ? "-" : objectTypeCode(rawType);
  return {
    pgmid: "R3TR",
    objectType,
    objectName: raw.name.trim().toUpperCase(),
    lockFlag: false,
    sapUri: "",
    taskTrkorr: (raw.task ?? "").trim().toUpperCase(),
    description: "",
    navigable: true,
    packageName: raw.packageName,
    comparable: raw.comparable,
  };
}

export function buildObjectSapUri(
  obj: Pick<TransportInspectorObjectView, "objectType" | "objectName" | "sapUri">,
): string {
  const explicit = obj.sapUri.trim();
  if (explicit.startsWith("sap://")) return explicit;
  const target = normalizeAbapObjectTarget(
    obj.objectType || "CLAS",
    obj.objectName.trim().toUpperCase(),
  );
  if (target.type === "TABL") return `sap://table/${target.name}`;
  if (target.type === "FUNC") return `sap://fm/${target.name}`;
  return `sap://object/${target.type}/${target.name}`;
}

function resolveDefaultExpandedTasks(
  tasks: readonly TransportInspectorTaskView[],
): Readonly<Record<string, boolean>> {
  if (tasks.length === 0) return {};
  const preferred = tasks.find((task) => task.isOwn && !task.released) ?? tasks[0];
  return preferred ? { [preferred.trkorr]: true } : {};
}

export function toggleTaskExpanded(
  current: Readonly<Record<string, boolean>>,
  taskTrkorr: string,
): Readonly<Record<string, boolean>> {
  return {
    ...current,
    [taskTrkorr]: !current[taskTrkorr],
  };
}

export interface TransportDetailFetchResult {
  readonly inspectData: SapTransportsInspectResult | null;
  readonly fallbackDetails: SapTransportDetails | null;
  readonly fallbackImportHistory: SapTransportImportHistoryResult | null;
}

export async function fetchTransportDetailData(input: {
  readonly client: Pick<SapApiClient, "request">;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly profileId?: string | undefined;
  readonly refresh?: boolean | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<TransportDetailFetchResult> {
  const normalizedTrkorr = input.trkorr.trim().toUpperCase();
  const caller = {
    surface: "panel" as const,
    contributionId: "sap" as const,
    workspaceId: input.workspaceId,
  };
  try {
    const result = await input.client.request(
      "sap.transports.inspect",
      {
        workspaceId: input.workspaceId,
        trkorr: normalizedTrkorr,
        ...(input.profileId ? { profileId: input.profileId } : {}),
        ...(input.refresh ? { refresh: true } : {}),
      },
      { signal: input.signal, timeoutMs: 60_000, caller },
    );
    return {
      inspectData: result,
      fallbackDetails: null,
      fallbackImportHistory: null,
    };
  } catch (cause) {
    if (!isRpcUnsupportedError(cause)) throw cause;
    const [detailsRes, historyRes] = await Promise.allSettled([
      input.client.request(
        "sap.transport",
        {
          workspaceId: input.workspaceId,
          number: normalizedTrkorr,
          allowUnbound: true,
          ...(input.refresh ? { refresh: true } : {}),
        },
        { signal: input.signal, caller },
      ),
      input.client.request(
        "sap.transport.importHistory",
        {
          workspaceId: input.workspaceId,
          transport: normalizedTrkorr,
          ...(input.refresh ? { refresh: true } : {}),
        },
        { signal: input.signal, caller },
      ),
    ]);
    if (detailsRes.status === "rejected" && historyRes.status === "rejected") {
      throw detailsRes.reason;
    }
    return {
      inspectData: null,
      fallbackDetails: detailsRes.status === "fulfilled" ? detailsRes.value : null,
      fallbackImportHistory: historyRes.status === "fulfilled" ? historyRes.value : null,
    };
  }
}

export async function runTransportAtcAction(input: {
  readonly client: Pick<SapApiClient, "request">;
  readonly nav: Pick<SapLaneNavigation, "openAtc">;
  readonly workspaceId: string;
  readonly trkorr: string;
  readonly profileId?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const normalizedTrkorr = input.trkorr.trim().toUpperCase();
  const result = await requestAtcCheck(
    input.client,
    {
      workspaceId: input.workspaceId,
      scopeKind: "transport",
      trkorr: normalizedTrkorr,
      ...(input.profileId ? { profileId: input.profileId } : {}),
    },
    { signal: input.signal },
  );
  openAtcView(input.workspaceId, input.nav, {
    scopeKind: "transport",
    trkorr: normalizedTrkorr,
    ...(input.profileId ? { profileId: input.profileId } : {}),
    autoRun: false,
    initialResult: result,
  });
}

export async function bindTransportToWorktreeAction(input: {
  readonly client: Pick<SapApiClient, "request">;
  readonly nav: SapLaneNavigation;
  readonly workspaceId: string;
  readonly workspace?: Workspace | null | undefined;
  readonly trkorr: string;
  readonly description?: string | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const normalizedTrkorr = input.trkorr.trim().toUpperCase();
  await input.client.request(
    "sap.bindTransport",
    { workspaceId: input.workspaceId, number: normalizedTrkorr },
    {
      signal: input.signal,
      caller: { surface: "panel", contributionId: "sap", workspaceId: input.workspaceId },
    },
  );
  await input.nav.refreshShellMetrics();
  await dispatchSapAgentActionViaNav(
    input.nav,
    {
      kind: "transport_bound",
      transport: normalizedTrkorr,
      title: `Запрос ${normalizedTrkorr}`,
      ...(input.description ? { detail: input.description } : {}),
      environment: normalizeSapLandscapeEnv(input.workspace?.profile),
    },
    useSapStore.getState().agentDeliveryMode,
  );
  input.nav.notify?.({
    title: "CTS",
    body: `Запрос ${normalizedTrkorr} привязан к worktree.`,
    tone: "success",
  });
}

export async function openTransportDetailObject(input: {
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly workspaceId: string;
  readonly obj: Pick<TransportInspectorObjectView, "objectType" | "objectName" | "comparable">;
  readonly isCurrent?: (() => boolean) | undefined;
}): Promise<void> {
  const launchers = createObjectLaunchers({
    client: input.client,
    nav: input.nav,
    workspaceId: input.workspaceId,
  });
  const code = objectTypeCode(input.obj.objectType || "CLAS");
  const target = {
    type: code,
    name: input.obj.objectName,
    ...(input.obj.comparable !== undefined ? { comparable: input.obj.comparable } : {}),
  };
  const isCurrent = input.isCurrent ?? (() => true);
  if (code === "DEVC") {
    input.nav.openObjectDefinition(target);
    return;
  }
  if (isTableObject(code)) {
    await launchers.table(target, code === "STRU" ? "struct" : "data", undefined, isCurrent);
    return;
  }
  await launchers.defaultOpen(target, undefined, isCurrent);
}

export function TransportDetailPane({
  workspaceId,
  workspace,
  trkorr,
  profileId,
  viewKey,
  initialInspect = null,
  initialActionOverlay = null,
  initialExpandedTasks,
  client,
  nav,
  onClose,
}: TransportDetailPaneProps) {
  const normalizedTrkorr = trkorr.trim().toUpperCase();
  const unresolvedPlans = useSapStore(
    (state) => selectWorkspaceSlice(state, workspaceId)?.unresolvedPlans,
  );
  const pendingBatchTransports = collectPendingBatchTransportNumbers(unresolvedPlans ?? []);
  const hideAtcForPendingBatch = pendingBatchTransports.has(normalizedTrkorr);
  const resolvedViewKey =
    viewKey ??
    describeTransportView({
      trkorr: normalizedTrkorr,
      ...(profileId ? { profileId } : {}),
    })?.viewKey ??
    `transport:${normalizedTrkorr}`;

  const [inspectData, setInspectData] = useState<SapTransportsInspectResult | null>(
    initialInspect ?? null,
  );
  const [fallbackDetails, setFallbackDetails] = useState<SapTransportDetails | null>(null);
  const [fallbackImportHistory, setFallbackImportHistory] =
    useState<SapTransportImportHistoryResult | null>(null);
  const [loading, setLoading] = useState<boolean>(initialInspect === null);
  const [loadError, setLoadError] = useState<string>("");
  const actionErrorBanner = useScopedBanner(`${workspaceId}\0${normalizedTrkorr}`);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const [actionOverlay, setActionOverlay] = useState<SapCardProgressOverlayProps | null>(
    initialActionOverlay,
  );
  const [pendingAction, setPendingAction] = useState<"stms" | "atc" | "bind" | null>(null);
  const [boundLocally, setBoundLocally] = useState(false);
  const [expandedTasks, setExpandedTasks] = useState<Readonly<Record<string, boolean>>>(() => {
    if (initialExpandedTasks) return initialExpandedTasks;
    if (!initialInspect) return {};
    const initialObjects = (initialInspect.objects ?? []).map(normalizeInspectObject);
    const initialTasks = buildInspectorTaskViews({
      inspectData: initialInspect,
      objects: initialObjects,
    });
    return resolveDefaultExpandedTasks(initialTasks);
  });

  const mountedRef = useRef(true);
  const fetchAbortRef = useRef<AbortController | null>(null);
  const actionAbortRef = useRef<AbortController | null>(null);
  const hasSeededExpandRef = useRef(Boolean(initialInspect));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle and aborts active requests on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      fetchAbortRef.current?.abort();
      actionAbortRef.current?.abort();
    };
  }, []);

  const applyFetchedTransportData = useCallback((fetched: TransportDetailFetchResult) => {
    if (fetched.inspectData) {
      setInspectData(fetched.inspectData);
      if (!hasSeededExpandRef.current) {
        hasSeededExpandRef.current = true;
        const nextTasks = buildInspectorTaskViews({
          inspectData: fetched.inspectData,
          objects: (fetched.inspectData.objects ?? []).map(normalizeInspectObject),
        });
        setExpandedTasks(resolveDefaultExpandedTasks(nextTasks));
      }
    }
    if (fetched.fallbackDetails) {
      setFallbackDetails(fetched.fallbackDetails);
      if (!hasSeededExpandRef.current) {
        hasSeededExpandRef.current = true;
        const nextTasks = buildInspectorTaskViews({
          fallbackTasks: fetched.fallbackDetails.tasks,
          objects: (fetched.fallbackDetails.objects ?? []).map(normalizeFallbackObject),
          currentUser: fetched.fallbackDetails.currentUser,
        });
        setExpandedTasks(resolveDefaultExpandedTasks(nextTasks));
      }
    }
    if (fetched.fallbackImportHistory) {
      setFallbackImportHistory(fetched.fallbackImportHistory);
    }
    setLoadError("");
  }, []);

  const loadTransportData = useCallback(
    async (refresh: boolean, showOverlay: boolean) => {
      if (!workspaceId || !normalizedTrkorr) return;
      fetchAbortRef.current?.abort();
      const controller = new AbortController();
      fetchAbortRef.current = controller;

      if (showOverlay) {
        setActionError("");
        setActionOverlay({
          title: "Обновляем STMS…",
          subtitle: normalizedTrkorr,
          monoSubtitle: true,
          status: "Запрашиваем актуальный маршрут и состав запроса в SAP…",
        });
      } else {
        setLoading(true);
        setLoadError("");
      }

      try {
        const fetched = await fetchTransportDetailData({
          client,
          workspaceId,
          trkorr: normalizedTrkorr,
          ...(profileId ? { profileId } : {}),
          refresh,
          signal: controller.signal,
        });
        if (!mountedRef.current || controller.signal.aborted) return;
        applyFetchedTransportData(fetched);
      } catch (cause) {
        if (!mountedRef.current || controller.signal.aborted) return;
        const message = errorText(cause, "Не удалось загрузить CTS-запрос.");
        if (showOverlay) setActionError(message);
        else setLoadError(message);
      } finally {
        if (mountedRef.current && !controller.signal.aborted) {
          if (showOverlay) {
            setActionOverlay(null);
          } else {
            setLoading(false);
          }
        }
      }
    },
    [applyFetchedTransportData, client, normalizedTrkorr, profileId, setActionError, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads CTS request details on mount when no initialInspect snapshot was supplied
  useEffect(() => {
    if (initialInspect !== null || !workspaceId || !normalizedTrkorr) return;
    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;
    void fetchTransportDetailData({
      client,
      workspaceId,
      trkorr: normalizedTrkorr,
      ...(profileId ? { profileId } : {}),
      refresh: false,
      signal: controller.signal,
    }).then(
      (fetched) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        applyFetchedTransportData(fetched);
        setLoading(false);
      },
      (cause: unknown) => {
        if (!mountedRef.current || controller.signal.aborted) return;
        setLoadError(errorText(cause, "Не удалось загрузить CTS-запрос."));
        setLoading(false);
      },
    );
    return () => {
      controller.abort();
    };
  }, [applyFetchedTransportData, client, initialInspect, normalizedTrkorr, profileId, workspaceId]);

  const isBoundToWorktree = useMemo(() => {
    if (boundLocally) return true;
    if (fallbackDetails?.bound) return true;
    const list = workspace?.transports ?? [];
    return list.some((item) => item.trim().toUpperCase() === normalizedTrkorr);
  }, [boundLocally, fallbackDetails?.bound, normalizedTrkorr, workspace?.transports]);

  const allObjects = useMemo<readonly TransportInspectorObjectView[]>(() => {
    if (inspectData && Array.isArray(inspectData.objects) && inspectData.objects.length > 0) {
      return inspectData.objects.map(normalizeInspectObject);
    }
    if (fallbackDetails && Array.isArray(fallbackDetails.objects)) {
      return fallbackDetails.objects.map(normalizeFallbackObject);
    }
    return [];
  }, [fallbackDetails, inspectData]);

  const tasks = useMemo(
    () =>
      buildInspectorTaskViews({
        inspectData,
        fallbackTasks: fallbackDetails?.tasks,
        objects: allObjects,
        currentUser: fallbackDetails?.currentUser,
      }),
    [allObjects, fallbackDetails?.currentUser, fallbackDetails?.tasks, inspectData],
  );

  const unassignedObjects = useMemo(() => {
    if (tasks.length === 0) return allObjects;
    const taskSet = new Set(tasks.map((task) => task.trkorr));
    const assignedKeys = new Set<string>();
    for (const task of tasks) {
      for (const obj of task.objects) {
        assignedKeys.add(`${obj.objectType}\0${obj.objectName}`);
      }
    }
    return allObjects.filter(
      (obj) =>
        (!obj.taskTrkorr || !taskSet.has(obj.taskTrkorr)) &&
        !assignedKeys.has(`${obj.objectType}\0${obj.objectName}`),
    );
  }, [allObjects, tasks]);

  const effectiveStatusCode =
    inspectData?.statusCode || inspectData?.status || fallbackDetails?.status || "D";
  const released = isReleasedStatus(effectiveStatusCode);
  const statusBadgeLabel = released ? "Released" : "Modifiable";
  const effectiveDescription = (inspectData?.description || fallbackDetails?.text || "").trim();
  const effectiveOwner = (inspectData?.owner || fallbackDetails?.currentUser || "")
    .trim()
    .toUpperCase();
  const requestTypeLabel = resolveRequestTypeLabel(inspectData);
  const totalObjectCount =
    inspectData?.objectCount ??
    fallbackDetails?.total ??
    (allObjects.length > 0
      ? allObjects.length
      : tasks.reduce((sum, task) => sum + (task.objectCount || task.objects.length), 0));
  const effectiveImportHistory =
    (inspectData?.importHistory &&
    typeof inspectData.importHistory === "object" &&
    "systems" in inspectData.importHistory
      ? (inspectData.importHistory as SapTransportImportHistoryResult)
      : null) ?? fallbackImportHistory;

  const busy = actionOverlay !== null;

  const handleBack = () => {
    if (nav.canNavigateBack && nav.navigateHistoryBack) {
      nav.navigateHistoryBack();
      return;
    }
    if (nav.goBack) {
      nav.goBack();
      return;
    }
    handleClose();
  };

  const handleClose = () => {
    if (onClose) {
      onClose();
      return;
    }
    if (nav.closeSapView) {
      nav.closeSapView(resolvedViewKey);
      return;
    }
    nav.goBack?.();
  };

  const handleRefreshStms = () => {
    setPendingAction("stms");
    void loadTransportData(true, true).finally(() => {
      if (mountedRef.current) {
        setPendingAction((current) => (current === "stms" ? null : current));
      }
    });
  };

  const handleRunAtc = async () => {
    if (busy) return;
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setActionError("");
    setPendingAction("atc");
    setActionOverlay({
      title: "Запускаем ATC…",
      subtitle: normalizedTrkorr,
      monoSubtitle: true,
      status: "Выполняем проверку ATC по запросу в SAP…",
    });
    try {
      await runTransportAtcAction({
        client,
        nav,
        workspaceId,
        trkorr: normalizedTrkorr,
        ...(profileId ? { profileId } : {}),
        signal: controller.signal,
      });
    } catch (cause) {
      if (!mountedRef.current || controller.signal.aborted) return;
      const formatted = formatAtcErrorMessage(cause);
      setActionError(formatted.message);
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setActionOverlay(null);
        setPendingAction((current) => (current === "atc" ? null : current));
      }
    }
  };

  const handleBindTransport = async () => {
    if (busy || isBoundToWorktree) return;
    actionAbortRef.current?.abort();
    const controller = new AbortController();
    actionAbortRef.current = controller;
    setActionError("");
    setPendingAction("bind");
    setActionOverlay({
      title: "Привязываем запрос к worktree…",
      subtitle: normalizedTrkorr,
      monoSubtitle: true,
      status: "Сохраняем привязку CTS в рабочем дереве…",
    });
    try {
      await bindTransportToWorktreeAction({
        client,
        nav,
        workspaceId,
        workspace,
        trkorr: normalizedTrkorr,
        ...(effectiveDescription ? { description: effectiveDescription } : {}),
        signal: controller.signal,
      });
      if (!mountedRef.current || controller.signal.aborted) return;
      setBoundLocally(true);
    } catch (cause) {
      if (!mountedRef.current || controller.signal.aborted) return;
      setActionError(errorText(cause, "Не удалось привязать запрос к worktree."));
    } finally {
      if (mountedRef.current && !controller.signal.aborted) {
        setActionOverlay(null);
        setPendingAction((current) => (current === "bind" ? null : current));
      }
    }
  };

  const handleOpenObject = (obj: TransportInspectorObjectView) => {
    const code = objectTypeCode(obj.objectType || "CLAS");
    void openTransportDetailObject({
      client,
      nav,
      workspaceId,
      obj,
      isCurrent: () => mountedRef.current,
    }).catch((cause) => {
      if (!mountedRef.current) return;
      setActionError(errorText(cause, `Не удалось открыть ${code} ${obj.objectName}.`));
    });
  };

  const renderObjectRow = (obj: TransportInspectorObjectView, keyPrefix: string) => {
    const code = objectTypeCode(obj.objectType || "CLAS");
    const sapUri = buildObjectSapUri(obj);
    return (
      <div
        className="flex min-w-0 items-center justify-between gap-2 px-3 py-1.5 transition-colors hover:bg-accent/40"
        data-object-name={obj.objectName}
        data-object-type={code}
        data-slot="sap-cts-detail-object-row"
        key={`${keyPrefix}:${obj.pgmid}:${code}:${obj.objectName}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <span
            className={cn(
              "inline-flex h-5 min-w-10 shrink-0 items-center justify-center rounded-sm border px-1.5 font-mono font-semibold text-3xs leading-none",
              objectTypeBadgeClasses(code),
            )}
            data-slot="sap-cts-detail-object-type"
          >
            <span className="sap-cap-trim">{code}</span>
          </span>
          <button
            className="min-w-0 truncate cursor-pointer text-left font-mono font-medium text-info-foreground text-xs underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="sap-cts-detail-object-link"
            disabled={busy}
            onClick={() => handleOpenObject(obj)}
            type="button"
          >
            {obj.objectName}
          </button>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {obj.lockFlag ? (
            <SapTooltip label="Объект заблокирован в запросе CTS (SM12)">
              <span
                className="inline-flex h-5 items-center gap-1 rounded-sm border border-warning/40 bg-warning/10 px-1.5 font-mono font-medium text-3xs text-warning-foreground leading-none dark:bg-warning/16"
                data-slot="sap-cts-detail-sm12-badge"
              >
                <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-warning" />
                <span className="sap-cap-trim">SM12</span>
              </span>
            </SapTooltip>
          ) : null}
          <button
            aria-label={`Открыть ${code} ${obj.objectName}`}
            className="inline-flex h-5 cursor-pointer items-center gap-0.5 rounded-sm border border-border/60 bg-muted/40 px-1.5 font-mono text-3xs text-muted-foreground leading-none outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            data-sap-uri={sapUri}
            data-slot="sap-cts-detail-sap-uri-chip"
            disabled={busy}
            onClick={() => handleOpenObject(obj)}
            type="button"
          >
            <span className="sap-cap-trim">sap://</span>
            <ArrowUpRightIcon aria-hidden className="size-2.5 shrink-0" />
          </button>
        </div>
      </div>
    );
  };

  const hasContent = inspectData !== null || fallbackDetails !== null;
  const taskGroupsCount = tasks.length + (unassignedObjects.length > 0 ? 1 : 0);

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      data-cts-trkorr={normalizedTrkorr}
      data-slot="sap-transport-detail-pane"
    >
      <header
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2")}
        data-surface-subheader
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <SapIconButton
            className="border border-border/60"
            data-slot="sap-cts-detail-back"
            icon={ArrowLeftIcon}
            label="Назад"
            onClick={handleBack}
            size="icon-xs"
          />
          <SapBadge data-slot="sap-cts-detail-kind-badge" size="sm" variant="info">
            CTS
          </SapBadge>
          <span
            className="min-w-0 truncate font-mono font-semibold text-foreground text-xs"
            data-slot="sap-cts-detail-trkorr"
          >
            {normalizedTrkorr}
          </span>
          <SapBadge
            data-slot="sap-cts-detail-status-badge"
            size="sm"
            variant={released ? "success" : "warning"}
          >
            {statusBadgeLabel}
          </SapBadge>
          {inspectData?.postAtc?.status === "action_required" ? (
            <SapBadge data-slot="sap-cts-detail-post-atc-badge" size="sm" variant="error">
              {(() => {
                const p1 = Math.max(
                  0,
                  inspectData.postAtc.violatingSummary?.p1 ?? inspectData.postAtc.summary?.p1 ?? 0,
                );
                return p1 > 0 ? `Требует исправления ATC · ${p1} P1` : "Требует исправления ATC";
              })()}
            </SapBadge>
          ) : null}
        </div>

        <SapIconButton
          className="border border-border/60"
          data-slot="sap-cts-detail-close"
          icon={XIcon}
          label="Закрыть просмотр CTS-запроса"
          onClick={handleClose}
          size="icon-xs"
        />
      </header>

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {actionOverlay ? <SapCardProgressOverlay {...actionOverlay} /> : null}

        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto scrollbar-gutter-both p-3">
          {actionError ? (
            <SapAlert
              dismissLabel="Скрыть ошибку"
              onDismiss={actionErrorBanner.clear}
              size="compact"
              title="Ошибка действия CTS"
              tone="danger"
            >
              {actionError}
            </SapAlert>
          ) : null}

          {!hasContent && loading ? (
            <div className="flex flex-col gap-2.5" data-slot="sap-cts-detail-loading" role="status">
              <SapSkeleton className="h-16 w-full" shape="card" />
              <SapSkeleton className="h-8 w-full" />
              <SapSkeleton className="h-24 w-full" shape="card" />
            </div>
          ) : !hasContent && loadError ? (
            <SapAlert
              action={
                <SapButton
                  onClick={() => void loadTransportData(false, false)}
                  pending={loading}
                  pendingLabel="Загружаем…"
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              size="compact"
              title="Не удалось загрузить CTS-запрос"
              tone="danger"
            >
              {loadError}
            </SapAlert>
          ) : (
            <>
              <section
                className="flex flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-card/40 px-3 py-2.5"
                data-slot="sap-cts-detail-meta"
              >
                <div className="flex min-w-0 items-baseline justify-between gap-2">
                  <h2
                    className="min-w-0 truncate font-semibold text-foreground text-xs leading-snug"
                    data-slot="sap-cts-detail-description"
                  >
                    {effectiveDescription || "Без описания"}
                  </h2>
                  {effectiveOwner ? (
                    <span
                      className="shrink-0 font-mono text-2xs text-muted-foreground"
                      data-slot="sap-cts-detail-owner"
                    >
                      {effectiveOwner}
                    </span>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground">STMS:</span>
                    <TransportStmsRouteBadges
                      importHistory={effectiveImportHistory}
                      route={inspectData?.route}
                      status={effectiveStatusCode}
                    />
                  </div>
                  <span
                    className="shrink-0 text-2xs text-muted-foreground tabular-nums"
                    data-slot="sap-cts-detail-type-count"
                  >
                    {`${requestTypeLabel} · ${formatObjectsCountRu(totalObjectCount)}`}
                  </span>
                </div>
              </section>

              <div
                className="flex flex-wrap items-center gap-1.5"
                data-slot="sap-cts-detail-actions"
              >
                <SapButton
                  data-slot="sap-cts-detail-refresh-stms"
                  disabled={busy}
                  onClick={handleRefreshStms}
                  pending={pendingAction === "stms"}
                  pendingLabel="Обновляем…"
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Обновить STMS</span>
                </SapButton>

                {!hideAtcForPendingBatch ? (
                  <SapButton
                    aria-label={`Запустить ATC по запросу ${normalizedTrkorr}`}
                    data-slot="sap-cts-detail-run-atc"
                    disabled={busy}
                    onClick={() => void handleRunAtc()}
                    pending={pendingAction === "atc"}
                    pendingLabel="Запускаем…"
                    size="xs"
                    variant="outline"
                  >
                    <PlayIcon aria-hidden className="size-3" />
                    <span>Запустить ATC</span>
                  </SapButton>
                ) : null}

                <SapButton
                  data-slot="sap-cts-detail-bind"
                  disabled={busy || isBoundToWorktree}
                  onClick={() => void handleBindTransport()}
                  pending={pendingAction === "bind"}
                  pendingLabel="Привязываем…"
                  size="xs"
                  variant="outline"
                >
                  {isBoundToWorktree ? (
                    <>
                      <CheckIcon aria-hidden className="size-3 text-success-foreground" />
                      <span>Привязан к worktree</span>
                    </>
                  ) : (
                    <>
                      <PlusCircleIcon aria-hidden className="size-3" />
                      <span>Привязать к worktree</span>
                    </>
                  )}
                </SapButton>
              </div>

              <section className="flex flex-col gap-2" data-slot="sap-cts-detail-tasks-section">
                <div className="flex items-center justify-between gap-2 text-2xs">
                  <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                    <ChevronDownIcon aria-hidden className="size-3 text-muted-foreground" />
                    <span>Подзадачи и объекты</span>
                  </span>
                  <span
                    className="font-mono text-muted-foreground tabular-nums"
                    data-slot="sap-cts-detail-tasks-count"
                  >
                    {taskGroupsCount}
                  </span>
                </div>

                {tasks.length === 0 && unassignedObjects.length === 0 ? (
                  <SapEmptyState compact title="В запросе нет объектов" />
                ) : (
                  <div className="flex flex-col gap-2">
                    {tasks.map((task) => {
                      const isExpanded = Boolean(expandedTasks[task.trkorr]);
                      const count = task.objectCount || task.objects.length;
                      const subtitlePieces = [
                        task.description || task.statusLabel,
                        !isExpanded ? formatObjectsCountRu(count) : "",
                      ].filter(Boolean);
                      return (
                        <div
                          className="overflow-hidden rounded-lg border border-border/70 bg-card/50"
                          data-expanded={isExpanded ? "true" : "false"}
                          data-slot="sap-cts-detail-task-card"
                          data-task-trkorr={task.trkorr}
                          key={task.trkorr}
                        >
                          <button
                            aria-expanded={isExpanded}
                            className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left text-2xs outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
                            data-slot="sap-cts-detail-task-toggle"
                            onClick={() =>
                              setExpandedTasks((current) =>
                                toggleTaskExpanded(current, task.trkorr),
                              )
                            }
                            type="button"
                          >
                            <span className="flex min-w-0 flex-1 items-center gap-1.5">
                              {isExpanded ? (
                                <ChevronDownIcon
                                  aria-hidden
                                  className="size-3 shrink-0 text-muted-foreground"
                                />
                              ) : (
                                <ChevronRightIcon
                                  aria-hidden
                                  className="size-3 shrink-0 text-muted-foreground"
                                />
                              )}
                              <span className="shrink-0 font-mono font-semibold text-foreground">
                                {task.trkorr}
                              </span>
                              {task.owner ? (
                                <span className="shrink-0 font-mono text-muted-foreground">
                                  {task.owner}
                                </span>
                              ) : null}
                              {subtitlePieces.length > 0 ? (
                                <span className="min-w-0 truncate text-muted-foreground">
                                  {`· ${subtitlePieces.join(" · ")}`}
                                </span>
                              ) : null}
                            </span>

                            <span
                              className="shrink-0 text-muted-foreground tabular-nums"
                              data-slot="sap-cts-detail-task-summary"
                            >
                              {isExpanded ? formatObjectsCountRu(count) : "Свёрнуто"}
                            </span>
                          </button>

                          {isExpanded ? (
                            <div
                              className="divide-y divide-border/40 border-border/50 border-t bg-background/50"
                              data-slot="sap-cts-detail-task-objects"
                            >
                              {task.objects.length > 0 ? (
                                task.objects.map((obj) => renderObjectRow(obj, task.trkorr))
                              ) : (
                                <div className="px-3 py-2 text-2xs text-muted-foreground">
                                  Нет объектов в подзадаче
                                </div>
                              )}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}

                    {unassignedObjects.length > 0 ? (
                      <div
                        className="overflow-hidden rounded-lg border border-border/70 bg-card/50"
                        data-slot="sap-cts-detail-unassigned-group"
                      >
                        <div className="flex items-center justify-between gap-2 px-3 py-2 text-2xs">
                          <span className="font-medium text-foreground">Объекты запроса</span>
                          <span className="text-muted-foreground tabular-nums">
                            {formatObjectsCountRu(unassignedObjects.length)}
                          </span>
                        </div>
                        <div className="divide-y divide-border/40 border-border/50 border-t bg-background/50">
                          {unassignedObjects.map((obj) => renderObjectRow(obj, "root"))}
                        </div>
                      </div>
                    ) : null}
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
