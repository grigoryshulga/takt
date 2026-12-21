// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import {
  CheckIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
  FileDiffIcon,
  GitCompareIcon,
  HistoryIcon,
  LayersIcon,
  MessageSquareShareIcon,
  PackageIcon,
  PlayIcon,
  PlusIcon,
  SearchIcon,
  ShieldCheckIcon,
  TableIcon,
  WaypointsIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { isAtcCheckableObjectType, openAtcView } from "../atc/atcModel";
import { formatApprovalChatMessage } from "../core/chatBridge";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { ExportReport, TransportStatus, Workspace } from "../core/models";
import { normalizeSapWarnings, objectTypeCode, relativeTimeRu } from "../core/models";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import {
  SapObjectActionMenu,
  supportsChangePackageObjectAction,
  type SapObjectActionGroup,
  type SapObjectActionMetadataItem,
} from "../core/ui/SapObjectActionMenu";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type {
  SapTransportDetails,
  SapTransportImportHistoryResult,
  SapTransportStmsStage,
  SapTransportTask,
  SapTransportsInspectResult,
} from "../core/sapRpcTypes";
import { ChangePackageDialog, type ChangePackageTarget } from "./ChangePackageDialog";
import type { FooterObject } from "./ObjectFooterCard";
import { createObjectLaunchers } from "./objectLaunchers";
import { TransportAddView } from "./TransportAddView";
import { TransportExportProgress } from "./TransportExportProgress";
import {
  TransportInspectorCard,
  type TransportInspectorObjectDiffStats,
  type TransportInspectorObjectView,
} from "./TransportInspectorCard";
import { isStmsUnsupportedError } from "./TransportStmsBadge";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  collectPendingBatchTransportNumbers,
  errorText,
  isClassObject,
  isCustomerFunction,
  isDefinitionObject,
  isTableObject,
  isUnitObject,
  objectKeyOf,
} from "./worktreeHelpers";

export interface WorktreeTransportsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
}

interface ExportState {
  readonly number: string;
  readonly total: number;
  readonly done: number;
  readonly report?: ExportReport | undefined;
}

interface SapSearchCandidate {
  readonly number: string;
  readonly text: string;
  readonly status: TransportStatus;
  readonly owner?: string | undefined;
  readonly isOwn?: boolean | undefined;
  readonly objectCount?: number | undefined;
  readonly route?: readonly SapTransportStmsStage[] | undefined;
}

export type TransportOwnerFilter = "own" | "all";

function isRpcUnsupportedError(cause: unknown): boolean {
  if (isStmsUnsupportedError(cause)) return true;
  if (cause instanceof SapRpcError && (cause.code === "not_found" || cause.httpStatus === 404)) {
    return true;
  }
  return false;
}

interface TransportTaskSnapshot {
  readonly loading: boolean;
  readonly tasks: readonly SapTransportTask[];
  readonly ownOpenTasks?: readonly string[] | undefined;
  readonly currentUser?: string | undefined;
  readonly fetched: boolean;
}

export interface OwnTaskEvaluation {
  readonly checked: boolean;
  readonly hasOwnOpenTask: boolean;
  readonly ownOpenTasks: readonly string[];
  readonly currentUser: string;
}

const taskTypeLabels: Readonly<Record<string, string>> = {
  S: "Разработка/коррекция",
  X: "Неклассифицированная",
  R: "Исправление",
  Q: "Настройка",
  T: "Транспорт копий",
};

const taskStatusLabels: Readonly<Record<string, string>> = {
  D: "Открыта (изменяемая)",
  R: "Деблокирована",
  L: "Защищена",
  O: "Деблокирование начато",
};

export function ctsTaskTypeLabel(type: string): string {
  const code = type.trim().toUpperCase();
  return taskTypeLabels[code] ?? (code || "Задача");
}

export function ctsTaskStatusLabel(status: string): string {
  const code = status.trim().toUpperCase();
  return taskStatusLabels[code] ?? (code || "Неизвестно");
}

export function parseE070TransportTasks(raw: unknown): readonly SapTransportTask[] {
  const rows = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object" && Array.isArray((raw as { readonly rows?: unknown }).rows)
      ? (raw as { readonly rows: readonly unknown[] }).rows
      : raw &&
          typeof raw === "object" &&
          (raw as { readonly data?: unknown }).data &&
          typeof (raw as { readonly data?: unknown }).data === "object" &&
          Array.isArray((raw as { readonly data: { readonly rows?: unknown } }).data.rows)
        ? (raw as { readonly data: { readonly rows: readonly unknown[] } }).data.rows
        : [];
  const seen = new Map<string, SapTransportTask>();
  for (const item of rows) {
    if (!item || typeof item !== "object") continue;
    const row = item as Readonly<Record<string, unknown>>;
    const number = String(row.TRKORR ?? row.trkorr ?? row.number ?? "")
      .trim()
      .toUpperCase();
    if (!number) continue;
    const owner = String(row.AS4USER ?? row.as4user ?? row.owner ?? row.user ?? "")
      .trim()
      .toUpperCase();
    const type = String(row.TRFUNCTION ?? row.trfunction ?? row.type ?? "")
      .trim()
      .toUpperCase();
    const status = String(row.TRSTATUS ?? row.trstatus ?? row.status ?? "")
      .trim()
      .toUpperCase();
    const text =
      typeof row.AS4TEXT === "string"
        ? row.AS4TEXT.trim()
        : typeof row.text === "string"
          ? row.text.trim()
          : undefined;
    seen.set(number, {
      number,
      owner,
      type,
      status,
      ...(text ? { text } : {}),
    });
  }
  return [...seen.values()].sort((a, b) => a.number.localeCompare(b.number));
}

export function evaluateOwnOpenTaskState(input: {
  readonly transportStatus?: string | undefined;
  readonly tasks?: readonly SapTransportTask[] | undefined;
  readonly ownOpenTasks?: readonly string[] | undefined;
  readonly currentUser?: string | undefined;
}): OwnTaskEvaluation {
  const user = (input.currentUser ?? "").trim().toUpperCase();
  if ((input.transportStatus ?? "").trim().toUpperCase() === "R") {
    return {
      checked: true,
      hasOwnOpenTask: true,
      ownOpenTasks: input.ownOpenTasks ?? [],
      currentUser: user,
    };
  }
  if (input.ownOpenTasks !== undefined) {
    return {
      checked: true,
      hasOwnOpenTask: input.ownOpenTasks.length > 0,
      ownOpenTasks: input.ownOpenTasks,
      currentUser: user,
    };
  }
  if (input.tasks !== undefined && user) {
    const matched = input.tasks
      .filter(
        (task) =>
          task.owner.trim().toUpperCase() === user && task.status.trim().toUpperCase() === "D",
      )
      .map((task) => task.number);
    return {
      checked: true,
      hasOwnOpenTask: matched.length > 0,
      ownOpenTasks: matched,
      currentUser: user,
    };
  }
  return {
    checked: false,
    hasOwnOpenTask: true,
    ownOpenTasks: [],
    currentUser: user,
  };
}

type ConfirmAction =
  | { readonly kind: "unbind"; readonly number: string }
  | { readonly kind: "reset" }
  | null;

const objectPageSize = 30;
const sourceTypes = new Set([
  "CLAS",
  "INTF",
  "PROG",
  "INCL",
  "FUNC",
  "TABL",
  "VIEW",
  "STRU",
  "DDLS",
]);
const checkoutTypes = new Set(["CLAS", "INTF", "PROG", "INCL", "FUNC"]);
const transportNumberPattern = /^[A-Z][A-Z0-9]{3,19}$/i;

export function isTransportNumberQuery(value: string): boolean {
  return transportNumberPattern.test(value.trim());
}

export function WorktreeTransportsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
}: WorktreeTransportsTabProps) {
  const action = useWorktreeAction(workspaceId, nav.notify);
  const launchers = createObjectLaunchers({ client, nav, workspaceId });
  const unresolvedPlans = useSapStore(
    (state) => selectWorkspaceSlice(state, workspaceId)?.unresolvedPlans,
  );
  const pendingBatchTransports = collectPendingBatchTransportNumbers(unresolvedPlans ?? []);
  const isAtcAllowedForTransport = (number: string) =>
    !pendingBatchTransports.has(number.trim().toUpperCase());
  const [expanded, setExpanded] = useState("");
  const [collapsedExact, setCollapsedExact] = useState("");
  const [localQuery, setLocalQuery] = useState("");
  const [ownerFilter, setOwnerFilter] = useState<TransportOwnerFilter>("all");
  const [addMode, setAddMode] = useState<"list" | "manual" | "create" | null>(null);
  const [changePackageState, setChangePackageState] = useState<{
    readonly target: ChangePackageTarget;
    readonly defaultTransport: string;
  } | null>(null);
  const [overrides, setOverrides] = useState<Record<string, SapTransportDetails>>({});
  const [inspectByTransport, setInspectByTransport] = useState<
    Readonly<Record<string, SapTransportsInspectResult>>
  >({});
  const [inspectLoadingNumber, setInspectLoadingNumber] = useState("");
  const [importHistoryByTransport, setImportHistoryByTransport] = useState<
    Readonly<Record<string, SapTransportImportHistoryResult>>
  >({});
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const [menuRowKey, setMenuRowKey] = useState("");
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [boundReceipt, setBoundReceipt] = useState<{
    readonly number: string;
    readonly chatMessage: string;
    readonly sent: boolean;
  } | null>(null);

  // Unbound transport direct lookup state
  const [unboundLookup, setUnboundLookup] = useState<{
    readonly query: string;
    readonly loading: boolean;
    readonly details: SapTransportDetails | null;
    readonly notFound: boolean;
    readonly error: string;
  } | null>(null);
  const [unboundExpanded, setUnboundExpanded] = useState<Record<string, boolean>>({});
  const [unboundDetailsByNumber, setUnboundDetailsByNumber] = useState<
    Record<string, SapTransportDetails>
  >({});
  const [unboundLoadingNumber, setUnboundLoadingNumber] = useState("");

  // SAP text/description search state
  const [sapSearch, setSapSearch] = useState<{
    readonly query: string;
    readonly loading: boolean;
    readonly results: readonly SapSearchCandidate[];
    readonly error: string;
  } | null>(null);
  const [taskInfoByTransport, setTaskInfoByTransport] = useState<
    Readonly<Record<string, TransportTaskSnapshot>>
  >({});

  const effectiveFilter = (localQuery.trim() ? localQuery : filter).trim();
  const [initialFilter] = useState(effectiveFilter);
  const searchAbortRef = useRef<AbortController | null>(null);
  const inspectAbortRef = useRef(new Map<string, AbortController>());
  const taskAbortControllersRef = useRef(new Map<string, AbortController>());
  const taskFetchedRef = useRef(new Set<string>());

  const normalizedFilter = effectiveFilter.toUpperCase();
  const exactBoundMatch =
    normalizedFilter && workspace.transports.includes(normalizedFilter) ? normalizedFilter : "";
  const isUnboundNumberQuery =
    Boolean(normalizedFilter) && !exactBoundMatch && isTransportNumberQuery(normalizedFilter);

  const detailsFor = (number: string): SapTransportDetails | undefined =>
    overrides[number] ?? data.transports?.find((transport) => transport.number === number);

  const diffStatsByObject: Readonly<Record<string, TransportInspectorObjectDiffStats>> = (() => {
    const result: Record<string, { added: number; deleted: number }> = {};
    const files = [...(data.localList?.files ?? []), ...(data.localList?.other?.files ?? [])];
    for (const file of files) {
      if (!file.object) continue;
      const key = file.object.trim().toUpperCase();
      const entry = result[key] ?? { added: 0, deleted: 0 };
      entry.added += typeof file.added === "number" ? file.added : 0;
      entry.deleted += typeof file.deleted === "number" ? file.deleted : 0;
      result[key] = entry;
    }
    return result;
  })();

  const loadTransportInspect = useCallback(
    async (number: string, refresh = false) => {
      const normalized = number.trim().toUpperCase();
      if (!normalized) return;
      inspectAbortRef.current.get(normalized)?.abort();
      const controller = new AbortController();
      inspectAbortRef.current.set(normalized, controller);
      setInspectLoadingNumber(normalized);
      try {
        const result = await client.request(
          "sap.transports.inspect",
          {
            workspaceId,
            trkorr: normalized,
            ...(refresh ? { refresh: true } : {}),
          },
          {
            signal: controller.signal,
            timeoutMs: 60_000,
            caller: { surface: "panel", contributionId: "sap", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        setInspectByTransport((current) => ({ ...current, [normalized]: result }));
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (isRpcUnsupportedError(cause)) {
          // Graceful fallback to sap.transport.importHistory when sidecar lacks sap.transports.inspect.
          try {
            const history = await client.request(
              "sap.transport.importHistory",
              { workspaceId, transport: normalized, ...(refresh ? { refresh: true } : {}) },
              {
                signal: controller.signal,
                caller: { surface: "panel", contributionId: "sap", workspaceId },
              },
            );
            if (!controller.signal.aborted) {
              setImportHistoryByTransport((current) => ({ ...current, [normalized]: history }));
            }
          } catch {
            // Ignore optional STMS fallback errors.
          }
        }
      } finally {
        if (inspectAbortRef.current.get(normalized) === controller) {
          inspectAbortRef.current.delete(normalized);
        }
        setInspectLoadingNumber((current) => (current === normalized ? "" : current));
      }
    },
    [client, workspaceId],
  );

  const loadTransportTasks = useCallback(
    async (number: string, force = false) => {
      const normalized = number.trim().toUpperCase();
      if (!normalized) return;
      if (!force && taskFetchedRef.current.has(normalized)) return;
      taskFetchedRef.current.add(normalized);
      taskAbortControllersRef.current.get(normalized)?.abort();
      const controller = new AbortController();
      taskAbortControllersRef.current.set(normalized, controller);
      setTaskInfoByTransport((current) => ({
        ...current,
        [normalized]: {
          loading: true,
          tasks: current[normalized]?.tasks ?? [],
          ...(current[normalized]?.ownOpenTasks !== undefined
            ? { ownOpenTasks: current[normalized].ownOpenTasks }
            : {}),
          ...(current[normalized]?.currentUser !== undefined
            ? { currentUser: current[normalized].currentUser }
            : {}),
          fetched: current[normalized]?.fetched ?? false,
        },
      }));
      const safeTrkorr = normalized.replace(/'/g, "''");
      const [e070Result, workbenchResult] = await Promise.allSettled([
        client.request(
          "sap.table.data",
          {
            workspaceId,
            name: "E070",
            fields: ["TRKORR", "TRFUNCTION", "TRSTATUS", "STRKORR", "AS4USER"],
            where: `STRKORR = '${safeTrkorr}'`,
            maxRows: 50,
          },
          { signal: controller.signal },
        ),
        client.request(
          "sap.operations.read",
          {
            workspaceId,
            name: "sap_workbench_tasks",
            args: { transport: normalized },
          },
          { signal: controller.signal },
        ),
      ]);
      if (controller.signal.aborted) return;
      if (taskAbortControllersRef.current.get(normalized) === controller) {
        taskAbortControllersRef.current.delete(normalized);
      }

      let currentUser: string | undefined;
      let ownOpenTasks: readonly string[] | undefined;
      if (workbenchResult.status === "fulfilled" && workbenchResult.value) {
        const record = workbenchResult.value as Readonly<Record<string, unknown>>;
        if (typeof record.user === "string" && record.user.trim()) {
          currentUser = record.user.trim().toUpperCase();
        }
        if (Array.isArray(record.tasks)) {
          ownOpenTasks = record.tasks
            .filter((item): item is string => typeof item === "string" && item.trim().length > 0)
            .map((item) => item.trim().toUpperCase());
        }
      } else if (workbenchResult.status === "rejected") {
        const message =
          workbenchResult.reason instanceof Error
            ? workbenchResult.reason.message
            : String(workbenchResult.reason ?? "");
        if (/OWN_TASK_REQUIRED/i.test(message)) {
          ownOpenTasks = [];
        }
      }

      let tasks: readonly SapTransportTask[] = [];
      if (e070Result.status === "fulfilled") {
        tasks = parseE070TransportTasks(e070Result.value);
      } else if (ownOpenTasks && ownOpenTasks.length > 0) {
        tasks = ownOpenTasks.map((taskNumber) => ({
          number: taskNumber,
          owner: currentUser ?? "",
          type: "S",
          status: "D",
        }));
      }

      setTaskInfoByTransport((current) => ({
        ...current,
        [normalized]: {
          loading: false,
          tasks,
          ...(ownOpenTasks !== undefined ? { ownOpenTasks } : {}),
          ...(currentUser !== undefined ? { currentUser } : {}),
          fetched: true,
        },
      }));
    },
    [client, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries SAP for an unbound transport matching the filter number
  useEffect(() => {
    if (!isUnboundNumberQuery) {
      // oxlint-disable-next-line react/set-state-in-effect -- clears stale lookup when filter no longer targets an unbound transport
      setUnboundLookup(null);
      return;
    }

    const controller = new AbortController();
    const immediate = initialFilter.toUpperCase() === normalizedFilter;
    setUnboundLookup({
      query: normalizedFilter,
      loading: true,
      details: null,
      notFound: false,
      error: "",
    });

    const runLookup = async () => {
      try {
        const result = await client.request(
          "sap.transport",
          { workspaceId, number: normalizedFilter, allowUnbound: true },
          { signal: controller.signal },
        );
        if (controller.signal.aborted) return;
        setUnboundLookup({
          query: normalizedFilter,
          loading: false,
          details: result,
          notFound: false,
          error: "",
        });
        setUnboundExpanded((current) => ({ ...current, [result.number]: true }));
      } catch (cause) {
        if (controller.signal.aborted) return;
        const message = errorText(cause, "Запрос не найден в SAP.");
        const looksNotFound = /не найден|not found|404|отсутствует/i.test(message);
        setUnboundLookup({
          query: normalizedFilter,
          loading: false,
          details: null,
          notFound: looksNotFound,
          error: looksNotFound ? "" : message,
        });
      }
    };

    const timer = immediate ? null : setTimeout(() => void runLookup(), 250);
    if (immediate) void runLookup();

    return () => {
      if (timer !== null) clearTimeout(timer);
      controller.abort();
    };
  }, [client, initialFilter, isUnboundNumberQuery, normalizedFilter, workspaceId]);

  const runSapTextSearch = useCallback(
    async (rawQuery: string, ownerMode: TransportOwnerFilter = ownerFilter) => {
      const trimmed = rawQuery.trim();
      if (trimmed.length < 2) return;
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setSapSearch({ query: trimmed, loading: true, results: [], error: "" });
      const boundSet = new Set(workspace.transports.map((item) => item.trim().toUpperCase()));
      try {
        const searchRes = await client.request(
          "sap.transports.search",
          {
            workspaceId,
            query: trimmed,
            status: "all",
            limit: 30,
          },
          {
            signal: controller.signal,
            timeoutMs: 45_000,
            caller: { surface: "panel", contributionId: "sap", workspaceId },
          },
        );
        if (controller.signal.aborted) return;
        const candidates: SapSearchCandidate[] = [];
        for (const item of searchRes.items ?? []) {
          const code = item.trkorr.trim().toUpperCase();
          if (!code || boundSet.has(code)) continue;
          if (ownerMode === "own" && !item.isOwn && !item.hasOwnTask) continue;
          const status: TransportStatus =
            item.statusCode.trim().toUpperCase() === "R" ||
            item.status.trim().toUpperCase() === "RELEASED"
              ? "R"
              : "D";
          candidates.push({
            number: code,
            text: item.description,
            status,
            owner: item.owner,
            isOwn: item.isOwn,
            objectCount: item.objectCount,
            ...(item.route ? { route: item.route } : {}),
          });
        }
        setSapSearch({ query: trimmed, loading: false, results: candidates, error: "" });
        return;
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (!isRpcUnsupportedError(cause)) {
          setSapSearch({
            query: trimmed,
            loading: false,
            results: [],
            error: errorText(cause, "Не удалось выполнить поиск запросов в SAP."),
          });
          return;
        }
      }

      // Graceful fallback for older sidecars without sap.transports.search.
      try {
        const [modifiable, released] = await Promise.all([
          client.request(
            "sap.transportOptions",
            { workspaceId, status: "D", includeBound: true },
            { signal: controller.signal },
          ),
          client.request(
            "sap.transportOptions",
            { workspaceId, status: "R", includeBound: true },
            { signal: controller.signal },
          ),
        ]);
        if (controller.signal.aborted) return;
        const lower = trimmed.toLocaleLowerCase();
        const seen = new Set<string>();
        const combined: SapSearchCandidate[] = [];
        for (const [status, list] of [
          ["D", modifiable.transports],
          ["R", released.transports],
        ] as const) {
          for (const item of list) {
            const code = item.number.trim().toUpperCase();
            if (seen.has(code) || boundSet.has(code)) continue;
            if (
              code.toLocaleLowerCase().includes(lower) ||
              item.text.toLocaleLowerCase().includes(lower)
            ) {
              seen.add(code);
              combined.push({ number: code, text: item.text, status, isOwn: true });
            }
          }
        }
        setSapSearch({ query: trimmed, loading: false, results: combined, error: "" });
      } catch (cause) {
        if (controller.signal.aborted) return;
        setSapSearch({
          query: trimmed,
          loading: false,
          results: [],
          error: errorText(cause, "Не удалось выполнить поиск запросов в SAP."),
        });
      }
    },
    [client, ownerFilter, workspace.transports, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight SAP searches on unmount
  useEffect(() => {
    const taskControllers = taskAbortControllersRef.current;
    const inspectControllers = inspectAbortRef.current;
    return () => {
      searchAbortRef.current?.abort();
      for (const controller of taskControllers.values()) controller.abort();
      taskControllers.clear();
      for (const controller of inspectControllers.values()) controller.abort();
      inspectControllers.clear();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- eagerly checks CTS tasks for bound modifiable transports to warn before OWN_TASK_REQUIRED
  useEffect(() => {
    const bound = workspace.transports ?? [];
    for (const number of bound) {
      const detail = overrides[number] ?? data.transports?.find((item) => item.number === number);
      if (!detail || detail.status === "R") continue;
      if (detail.tasks !== undefined) continue;
      if (!taskFetchedRef.current.has(number.toUpperCase())) {
        void loadTransportTasks(number);
      }
    }
  }, [data.transports, loadTransportTasks, overrides, workspace.transports]);

  const query = effectiveFilter.toLocaleLowerCase();
  const numbers = workspace.transports.filter((number) => {
    const details = detailsFor(number);
    const inspected = inspectByTransport[number.toUpperCase()];
    if (ownerFilter === "own" && inspected && !inspected.isOwn) {
      return false;
    }
    if (!query) return true;
    return (
      number.toLocaleLowerCase().includes(query) ||
      (details?.text ?? "").toLocaleLowerCase().includes(query) ||
      (inspected?.description ?? "").toLocaleLowerCase().includes(query) ||
      (inspected?.owner ?? "").toLocaleLowerCase().includes(query)
    );
  });

  // Auto-trigger text search when query >= 2 chars, not a direct transport number, and no bound matches
  const shouldAutoTextSearch =
    effectiveFilter.length >= 2 && !isUnboundNumberQuery && numbers.length === 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-queries SAP transports by text when no bound transports match
  useEffect(() => {
    if (!shouldAutoTextSearch) {
      if (effectiveFilter.length < 2) {
        // oxlint-disable-next-line react/set-state-in-effect -- clears search results when filter is cleared
        setSapSearch(null);
      }
      return;
    }
    const timer = setTimeout(() => {
      void runSapTextSearch(effectiveFilter, ownerFilter);
    }, 300);
    return () => clearTimeout(timer);
  }, [effectiveFilter, ownerFilter, runSapTextSearch, shouldAutoTextSearch]);

  const reload = () => {
    void nav.refreshShellMetrics().then(() => {
      void data.refreshTransports();
    });
  };

  const refreshOne = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.transport",
        { workspaceId, number, refresh: true },
        { signal },
      );
      if (!isCurrent()) return;
      setOverrides((current) => ({ ...current, [number]: result }));
      void loadTransportTasks(number, true);
      void loadTransportInspect(number, true);
      return `Состав ${number} обновлён.`;
    });

  const recordBoundTransport = useCallback(
    (number: string, detail?: string | undefined) => {
      const chatMessage = formatApprovalChatMessage({
        status: "transport_bound",
        title: `Запрос ${number}`,
        transport: number,
        detail,
      });
      const deliveryMode = useSapStore.getState().agentDeliveryMode;
      setBoundReceipt({ number, chatMessage, sent: false });
      void dispatchSapAgentActionViaNav(
        nav,
        {
          kind: "transport_bound",
          transport: number,
          title: `Запрос ${number}`,
          detail,
          environment: normalizeSapLandscapeEnv(workspace.profile),
        },
        deliveryMode,
      ).then((outcome) => {
        if (
          outcome.status === "sent" ||
          outcome.status === "drafted" ||
          outcome.status === "fallback_draft"
        ) {
          setBoundReceipt((current) =>
            current && current.number === number ? { ...current, sent: true } : current,
          );
        }
      });
    },
    [nav, workspace.profile],
  );

  const bindTransport = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      await client.request("sap.bindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      setExpanded(number);
      setCollapsedExact("");
      setUnboundLookup((current) => (current?.details?.number === number ? null : current));
      setSapSearch((current) =>
        current
          ? { ...current, results: current.results.filter((item) => item.number !== number) }
          : null,
      );
      recordBoundTransport(number, detailsFor(number)?.text);
      reload();
      return `Запрос ${number} привязан.`;
    });

  const loadUnboundDetails = async (number: string) => {
    const normalized = number.trim().toUpperCase();
    void loadTransportInspect(normalized);
    if (unboundDetailsByNumber[normalized]) return;
    setUnboundLoadingNumber(normalized);
    try {
      const result = await client.request("sap.transport", {
        workspaceId,
        number: normalized,
        allowUnbound: true,
      });
      setUnboundDetailsByNumber((current) => ({ ...current, [normalized]: result }));
    } catch (cause) {
      if (!inspectByTransport[normalized]) {
        action.setError(errorText(cause, `Не удалось прочитать состав ${normalized}.`));
      }
    } finally {
      setUnboundLoadingNumber((current) => (current === normalized ? "" : current));
    }
  };

  const exportTransport = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      const plan = await client.request(
        "sap.prepareTransportExport",
        { workspaceId, number },
        { signal },
      );
      if (!isCurrent()) return;
      if (plan.total === 0) {
        setExportState(null);
        return `В запросе ${number} нет объектов для выгрузки.`;
      }
      setExportState({ number, total: plan.total, done: 0 });
      let report: ExportReport | undefined;
      const totals = { blocked: 0, failed: 0, present: 0, saved: 0, warnings: 0 };
      const notes: string[] = [];
      for (let index = 0; index < plan.total; index += 1) {
        if (!isCurrent()) return;
        setExportState({
          number,
          total: plan.total,
          done: index,
          ...(report ? { report } : {}),
        });
        const step = await client.request(
          "sap.exportTransportStep",
          { workspaceId, planId: plan.id, index },
          { signal },
        );
        if (!isCurrent()) return;
        const warnings = normalizeSapWarnings(step.warnings);
        if (step.status === "saved") totals.saved += 1;
        else if (step.status === "present") totals.present += 1;
        else if (step.status === "blocked") totals.blocked += 1;
        else if (step.status === "failed") totals.failed += 1;
        totals.warnings += warnings.length;
        const note = [step.message, ...warnings].filter(Boolean).join(" ");
        if (note && notes.length < 8) notes.push(`${step.name} · ${note}`);
        const done = index + 1;
        report = {
          number,
          total: plan.total,
          processed: done,
          saved: totals.saved,
          present: totals.present,
          blocked: totals.blocked,
          failed: totals.failed,
          unsupported: plan.unsupported,
          warnings: totals.warnings,
          notes,
        };
        setExportState({
          number,
          total: plan.total,
          done,
          report,
        });
      }
      if (!isCurrent()) return;
      await nav.refreshShellMetrics();
      if (!isCurrent()) return;
      await data.refreshTransports();
      if (!isCurrent()) return;
      return `Выгрузка ${number} завершена.`;
    });

  const unbind = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      setConfirmAction(null);
      await client.request("sap.unbindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      reload();
      return `Запрос ${number} отвязан. Файлы остались в worktree.`;
    });

  const bindFromRecovery = (number: string) =>
    action.run(async ({ isCurrent, signal }) => {
      await client.request("sap.bindTransport", { workspaceId, number }, { signal });
      if (!isCurrent()) return;
      recordBoundTransport(number, workspace.transportCreation?.text);
      reload();
      setAddMode(null);
      return `Запрос ${number} привязан.`;
    });

  const resetCreation = () =>
    action.run(async ({ isCurrent, signal }) => {
      setConfirmAction(null);
      await client.request("sap.resetTransportCreation", { workspaceId }, { signal });
      if (!isCurrent()) return;
      reload();
      return "Незавершённое создание запроса сброшено.";
    });

  const checkoutBoundObject = (number: string, object: FooterObject) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.checkoutClass",
        {
          workspaceId,
          number,
          object: {
            type: object.type,
            name: object.name,
            ...(object.comparable !== undefined ? { comparable: object.comparable } : {}),
          },
          openDiff: true,
        },
        { signal },
      );
      if (!isCurrent()) return;
      if (result.status === "blocked") {
        return result.diffOpenError
          ? `${result.message} Не удалось открыть diff. ${result.diffOpenError}`
          : result.message;
      }
      await nav.refreshShellMetrics();
      if (!isCurrent()) return;
      await data.refreshTransports();
      if (!isCurrent()) return;
      return result.created
        ? "Объект выгружен. Git-база зафиксирована."
        : "Объект совпадает с SAP. Git-база зафиксирована.";
    });

  const checkoutUnboundObject = (object: FooterObject) =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.repository.checkout",
        {
          workspaceId,
          object: {
            type: objectTypeCode(object.type),
            name: object.name,
          },
        },
        {
          signal,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (!isCurrent()) return;
      if (result.status === "blocked") {
        return result.diffOpenError
          ? `${result.message} Не удалось открыть diff. ${result.diffOpenError}`
          : result.message;
      }
      await nav.refreshShellMetrics();
      if (!isCurrent()) return;
      await data.refreshPackages();
      await data.refreshObjectChanges();
      if (!isCurrent()) return;
      return result.created ? "Объект выгружен в worktree." : "Объект уже совпадает с SAP.";
    });

  const openInspectorObject = (obj: TransportInspectorObjectView) => {
    const code = objectTypeCode(obj.objectType);
    const footerObject: FooterObject = {
      comparable: sourceTypes.has(code),
      name: obj.objectName,
      type: code,
      ...(obj.packageName ? { packageName: obj.packageName } : {}),
    };
    if (isTableObject(code)) {
      void action.run(({ isCurrent, signal }) =>
        launchers.table(
          footerObject,
          code === "STRU" || code === "STRUCTURE" ? "struct" : "data",
          signal,
          isCurrent,
        ),
      );
      return;
    }
    if (sourceTypes.has(code)) {
      void action.run(({ isCurrent, signal }) => launchers.source(footerObject, signal, isCurrent));
      return;
    }
    nav.openObjectDefinition({ type: code, name: obj.objectName });
  };

  const openTransportAtc = (number: string) => {
    openAtcView(workspaceId, nav, {
      scopeKind: "transport",
      trkorr: number.trim().toUpperCase(),
    });
  };

  const compareTransportWithTest = (
    number: string,
    objects: readonly TransportInspectorObjectView[],
  ) => {
    const firstComparable = objects.find(
      (item) =>
        sourceTypes.has(objectTypeCode(item.objectType)) &&
        !isTableObject(objectTypeCode(item.objectType)),
    );
    if (firstComparable) {
      const code = objectTypeCode(firstComparable.objectType);
      void action.run(({ isCurrent, signal }) =>
        launchers.compare(
          { type: code, name: firstComparable.objectName, comparable: true },
          number,
          signal,
          isCurrent,
        ),
      );
      return;
    }
    void action.run(({ isCurrent, signal }) => launchers.allDiff(signal, isCurrent));
  };

  const renderObjectMenu = (
    transportNumber: string,
    item: TransportInspectorObjectView,
    bound: boolean,
  ) => {
    const code = objectTypeCode(item.objectType);
    const objKey = objectKeyOf(code, item.objectName);
    const rowKey = `${transportNumber}:${objKey}`;
    const comparable = sourceTypes.has(code);
    const footerObject: FooterObject = {
      comparable,
      name: item.objectName,
      type: code,
      ...(item.packageName ? { packageName: item.packageName } : {}),
    };
    const change = data.objectChanges[objKey];
    const baseline = workspace.baselines?.[objKey];
    const deleted = change?.kind === "deleted";
    const menuOpen = menuRowKey === rowKey;
    const isTable = isTableObject(code);
    const canCheckout = comparable && checkoutTypes.has(code);

    const codeItems = bound
      ? [
          ...(comparable
            ? [
                {
                  id: "source",
                  label: "Открыть исходник",
                  icon: Code2Icon,
                  disabled: action.busy || deleted,
                  onSelect: () =>
                    void action.run(({ isCurrent, signal }) =>
                      launchers.source(footerObject, signal, isCurrent),
                    ),
                },
                {
                  id: "compare",
                  label: "Сравнить с SAP",
                  icon: GitCompareIcon,
                  disabled: action.busy,
                  onSelect: () =>
                    void action.run(({ isCurrent, signal }) =>
                      launchers.compare(footerObject, transportNumber, signal, isCurrent),
                    ),
                },
              ]
            : []),
          ...(change
            ? [
                {
                  id: "local-diff",
                  label: "Локальный diff",
                  icon: FileDiffIcon,
                  disabled: action.busy,
                  onSelect: () =>
                    void action.run(({ isCurrent, signal }) =>
                      launchers.localDiff(footerObject, signal, isCurrent),
                    ),
                },
              ]
            : []),
          ...(comparable
            ? [
                {
                  id: "history",
                  label: "История версий",
                  icon: HistoryIcon,
                  disabled: action.busy,
                  onSelect: () => nav.openHistory({ name: item.objectName, type: code }),
                },
              ]
            : []),
          ...(canCheckout
            ? [
                {
                  id: "checkout",
                  label: "Выгрузить в worktree",
                  icon: DownloadIcon,
                  disabled: action.busy,
                  onSelect: () => void checkoutBoundObject(transportNumber, footerObject),
                },
              ]
            : []),
          ...(change || baseline
            ? [
                {
                  id: "local-changes",
                  label: "Локальные правки",
                  icon: FileCodeIcon,
                  disabled: action.busy,
                  onSelect: () => nav.openWorktreeTab("local", objKey),
                },
              ]
            : []),
        ]
      : [
          ...(comparable
            ? [
                {
                  id: "source",
                  label: "Открыть исходник",
                  icon: Code2Icon,
                  disabled: action.busy,
                  onSelect: () =>
                    void action.run(({ isCurrent, signal }) =>
                      launchers.source(footerObject, signal, isCurrent),
                    ),
                },
                {
                  id: "history",
                  label: "История версий",
                  icon: HistoryIcon,
                  disabled: action.busy,
                  onSelect: () => nav.openHistory({ name: item.objectName, type: code }),
                },
              ]
            : []),
          ...(canCheckout
            ? [
                {
                  id: "repo-checkout",
                  label: "В worktree",
                  icon: DownloadIcon,
                  disabled: action.busy,
                  onSelect: () => void checkoutUnboundObject(footerObject),
                },
              ]
            : []),
        ];

    const inspectorItems = [
      ...(isClassObject(code)
        ? [
            {
              id: "class",
              label: "Обзор класса",
              icon: LayersIcon,
              disabled: action.busy,
              onSelect: () =>
                void action.run(({ isCurrent, signal }) =>
                  launchers.inspector(footerObject, "class", signal, isCurrent),
                ),
            },
          ]
        : []),
      {
        id: "where",
        label: "Где используется",
        icon: WaypointsIcon,
        disabled: action.busy,
        onSelect: () =>
          void action.run(({ isCurrent, signal }) =>
            launchers.inspector(footerObject, "where", signal, isCurrent),
          ),
      },
      ...(isUnitObject(code)
        ? [
            {
              id: "unit",
              label: "ABAP Unit",
              icon: PlayIcon,
              disabled: action.busy,
              onSelect: () =>
                void action.run(({ isCurrent, signal }) =>
                  launchers.inspector(footerObject, "unit", signal, isCurrent),
                ),
            },
          ]
        : []),
      ...(isAtcCheckableObjectType(code) && isAtcAllowedForTransport(transportNumber)
        ? [
            {
              id: "atc-check",
              label: "Проверить ATC",
              icon: ShieldCheckIcon,
              disabled: action.busy,
              onSelect: () =>
                openAtcView(
                  workspaceId,
                  nav,
                  code === "DEVC"
                    ? { scopeKind: "package", packageName: item.objectName }
                    : { scopeKind: "object", objectType: code, objectName: item.objectName },
                ),
            },
          ]
        : []),
      ...(isCustomerFunction(code, item.objectName)
        ? [
            {
              id: "fm",
              label: "Черновик SE37",
              icon: WrenchIcon,
              disabled: action.busy,
              onSelect: () =>
                void action.run(({ isCurrent, signal }) =>
                  launchers.inspector(footerObject, "fm", signal, isCurrent),
                ),
            },
          ]
        : []),
      ...(isTable
        ? [
            {
              id: "table",
              label:
                code === "STRU" || code === "STRUCTURE" ? "Структура таблицы" : "Данные таблицы",
              icon: TableIcon,
              disabled: action.busy,
              onSelect: () =>
                void action.run(({ isCurrent, signal }) =>
                  launchers.table(
                    footerObject,
                    code === "STRU" || code === "STRUCTURE" ? "struct" : "data",
                    signal,
                    isCurrent,
                  ),
                ),
            },
          ]
        : []),
      ...(isDefinitionObject(code)
        ? [
            {
              id: "definition",
              label: "Определение",
              icon: FileCodeIcon,
              disabled: action.busy,
              onSelect: () => nav.openObjectDefinition({ name: item.objectName, type: code }),
            },
          ]
        : []),
    ];

    const groups: readonly SapObjectActionGroup[] = [
      { id: "code", label: "Код и сравнение", items: codeItems },
      { id: "inspector", label: "Инспектор и DDIC", items: inspectorItems },
    ];

    const metadata: SapObjectActionMetadataItem[] = [
      { label: "Запрос", value: transportNumber, mono: true },
      ...(item.taskTrkorr ? [{ label: "Задача", value: item.taskTrkorr, mono: true }] : []),
      ...(item.packageName ? [{ label: "Пакет", value: item.packageName, mono: true }] : []),
      ...(bound && baseline?.sha
        ? [
            {
              label: "Git-база",
              value:
                typeof baseline.recordedAt === "number"
                  ? `${baseline.sha.slice(0, 7)} · ${relativeTimeRu(baseline.recordedAt)}`
                  : baseline.sha.slice(0, 7),
              mono: true,
            },
          ]
        : []),
    ];

    return (
      <SapObjectActionMenu
        disabled={action.busy}
        groups={groups}
        metadata={metadata}
        objectType={code}
        onChangePackage={
          supportsChangePackageObjectAction(code)
            ? () =>
                setChangePackageState({
                  target: {
                    objectType: code,
                    objectName: item.objectName,
                    currentPackage: item.packageName,
                  },
                  defaultTransport: transportNumber,
                })
            : undefined
        }
        onOpenChange={(nextOpen) => setMenuRowKey(nextOpen ? rowKey : "")}
        open={menuOpen}
        title={item.objectName}
      />
    );
  };

  const resolveTransportTaskInfo = (
    number: string,
    details: SapTransportDetails | undefined,
    status: string | undefined,
  ) => {
    const normalized = number.trim().toUpperCase();
    const loaded = taskInfoByTransport[normalized];
    const tasks = details?.tasks ?? loaded?.tasks ?? [];
    const currentUser = details?.currentUser ?? loaded?.currentUser;
    const ownOpenTasks = details?.tasks !== undefined ? undefined : loaded?.ownOpenTasks;
    const evaluation = evaluateOwnOpenTaskState({
      transportStatus: status ?? details?.status,
      ...(details?.tasks !== undefined || loaded?.fetched ? { tasks } : {}),
      ...(ownOpenTasks !== undefined ? { ownOpenTasks } : {}),
      ...(currentUser !== undefined ? { currentUser } : {}),
    });
    return {
      loading: details?.tasks === undefined && loaded?.loading === true,
      tasks,
      evaluation,
    };
  };

  const renderUnboundCard = (
    candidate: SapSearchCandidate,
    details: SapTransportDetails | undefined,
    loadingDetails: boolean,
  ) => {
    const number = candidate.number.trim().toUpperCase();
    const open = Boolean(unboundExpanded[number]);
    const inspected = inspectByTransport[number] ?? null;
    const taskInfo = resolveTransportTaskInfo(number, details, candidate.status);

    return (
      <TransportInspectorCard
        bound={false}
        busy={action.busy}
        description={candidate.text}
        diffStatsByObject={diffStatsByObject}
        expanded={open}
        fallbackDetails={details ?? null}
        fallbackTasks={taskInfo.tasks}
        importHistory={importHistoryByTransport[number] ?? null}
        incomplete={Boolean(details?.incomplete)}
        inspectData={inspected}
        isOwn={candidate.isOwn ?? inspected?.isOwn ?? true}
        key={`unbound:${number}`}
        loading={loadingDetails || (inspectLoadingNumber === number && !inspected && !details)}
        objectChanges={data.objectChanges}
        objectCountHint={candidate.objectCount}
        onBind={() => void bindTransport(number)}
        onOpenDetail={
          nav.openTransport
            ? () => nav.openTransport?.({ trkorr: number, initialInspect: inspected })
            : undefined
        }
        onOpenObject={openInspectorObject}
        onRunAtc={isAtcAllowedForTransport(number) ? () => openTransportAtc(number) : undefined}
        onToggleExpand={() => {
          const nextOpen = !open;
          setUnboundExpanded((current) => ({ ...current, [number]: nextOpen }));
          if (nextOpen) {
            if (!inspected) void loadTransportInspect(number);
            if (!details) void loadUnboundDetails(number);
            if (details?.tasks === undefined) void loadTransportTasks(number);
          }
        }}
        owner={candidate.owner}
        pageSize={objectPageSize}
        renderObjectActions={(obj) => renderObjectMenu(number, obj, false)}
        route={candidate.route}
        status={candidate.status}
        trkorr={number}
      />
    );
  };

  if (addMode) {
    return (
      <TransportAddView
        client={client}
        initialMode={addMode}
        onBound={(boundNumber) => {
          setAddMode(null);
          setExpanded(boundNumber);
          recordBoundTransport(boundNumber);
          action.setNotice(`Запрос ${boundNumber} привязан.`);
          void nav.refreshShellMetrics().then(() => {
            void data.refreshTransports();
          });
        }}
        onCancel={() => setAddMode(null)}
        onRefresh={() => {
          void nav.refreshShellMetrics();
        }}
        onCreated={(_workspace, number) => {
          setAddMode(null);
          if (number) {
            setExpanded(number);
            recordBoundTransport(number);
          }
          action.setNotice(
            number ? `Запрос ${number} создан и привязан.` : "Запрос создан и привязан.",
          );
          void nav.refreshShellMetrics().then(() => {
            void data.refreshTransports();
          });
        }}
        workspace={workspace}
        workspaceId={workspaceId}
      />
    );
  }

  const attempt = workspace.transportCreation;
  const hasUnboundSection = Boolean(
    unboundLookup &&
    (unboundLookup.loading ||
      unboundLookup.details ||
      unboundLookup.notFound ||
      unboundLookup.error),
  );
  const hasSapSearchSection = Boolean(
    sapSearch && (sapSearch.loading || sapSearch.results.length > 0 || sapSearch.error),
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden px-3.5 py-3">
        {action.error ? (
          <SapAlert onDismiss={action.clearError} title="Операция не выполнена" tone="danger">
            {action.error}
          </SapAlert>
        ) : null}
        {action.uncertain ? (
          <SapAlert title="Требуется сверка" tone="danger">
            {action.uncertain}
          </SapAlert>
        ) : null}
        {boundReceipt ? (
          <div
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-success/32 bg-success/8 px-3 py-2 text-success-foreground text-xs dark:bg-success/16"
            data-slot="sap-transport-bound-receipt"
            role="status"
          >
            <span className="min-w-0 flex-1 truncate font-medium">
              {`✓ Запрос ${boundReceipt.number} привязан`}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <SapButton
                onClick={() => {
                  void dispatchSapAgentActionViaNav(
                    nav,
                    {
                      kind: "transport_bound",
                      transport: boundReceipt.number,
                      title: `Запрос ${boundReceipt.number}`,
                      environment: normalizeSapLandscapeEnv(workspace.profile),
                      explicit: true,
                    },
                    useSapStore.getState().agentDeliveryMode,
                  ).then((outcome) => {
                    if (outcome.status !== "empty") {
                      setBoundReceipt((current) => (current ? { ...current, sent: true } : null));
                    }
                  });
                }}
                size="xs"
                variant="outline"
              >
                {boundReceipt.sent ? (
                  <>
                    <CheckIcon aria-hidden className="size-3" />
                    В чате
                  </>
                ) : (
                  <>
                    <MessageSquareShareIcon aria-hidden className="size-3" />
                    Сообщить агенту →
                  </>
                )}
              </SapButton>
              <SapIconButton
                icon={XIcon}
                label="Скрыть уведомление"
                onClick={() => setBoundReceipt(null)}
                size="icon-sm"
              />
            </div>
          </div>
        ) : action.notice ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={action.noticeSeq}
            onDismiss={action.clearNotice}
            tone="success"
          >
            {action.notice}
          </SapAlert>
        ) : null}
        {data.transportsError ? (
          <SapAlert title="Не удалось прочитать запросы SAP" tone="warning">
            {data.transportsError}
          </SapAlert>
        ) : null}

        {attempt ? (
          <SapAlert size="compact" title="Создание приостановлено до проверки SAP" tone="warning">
            <div className="flex flex-col gap-1.5">
              <span>
                {attempt.number
                  ? `Проверьте запрос ${attempt.number} в SAP.`
                  : `Найдите в SAP запрос с описанием «${attempt.text}». Если он появился, привяжите его по номеру.`}
              </span>
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <SapButton
                  className="mr-auto"
                  disabled={action.busy}
                  onClick={() => setConfirmAction({ kind: "reset" })}
                  size="xs"
                  variant="ghost"
                >
                  Запрос не найден…
                </SapButton>
                {attempt.number ? (
                  <SapButton
                    disabled={action.busy}
                    onClick={() => void bindFromRecovery(attempt.number ?? "")}
                    pending={action.busy}
                    pendingLabel="Сверяем…"
                    size="xs"
                  >
                    Сверить с SAP и CTS
                  </SapButton>
                ) : (
                  <SapButton disabled={action.busy} onClick={() => setAddMode("manual")} size="xs">
                    Привязать найденный запрос
                  </SapButton>
                )}
              </div>
            </div>
          </SapAlert>
        ) : null}

        {exportState ? (
          <TransportExportProgress
            done={exportState.done}
            number={exportState.number}
            report={exportState.report}
            total={exportState.total}
          />
        ) : null}

        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2"
          data-slot="sap-cts-header"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            <PackageIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <h2 className="truncate font-semibold text-foreground text-sm">Транспорты (CTS)</h2>
          </div>

          <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">
            <SapSearchInput
              aria-label="Поиск CTS / Jira"
              className="h-7 max-w-44 min-w-28 flex-1 rounded-md text-xs sm:h-7"
              onChange={(event) => setLocalQuery(event.currentTarget.value)}
              placeholder="Поиск CTS / Jira"
              value={localQuery}
            />
            <div
              aria-label="Фильтр владельца CTS"
              className="inline-flex shrink-0 items-center rounded-md border border-border/70 bg-muted/35 p-0.5"
              role="group"
            >
              <button
                aria-pressed={ownerFilter === "own"}
                className={`h-5.5 cursor-pointer rounded-sm px-2 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  ownerFilter === "own"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-cts-owner-filter="own"
                onClick={() => {
                  setOwnerFilter("own");
                  if (effectiveFilter.length >= 2 && !isUnboundNumberQuery) {
                    void runSapTextSearch(effectiveFilter, "own");
                  }
                }}
                type="button"
              >
                Мои
              </button>
              <button
                aria-pressed={ownerFilter === "all"}
                className={`h-5.5 cursor-pointer rounded-sm px-2 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                  ownerFilter === "all"
                    ? "bg-background text-foreground shadow-2xs"
                    : "text-muted-foreground hover:text-foreground"
                }`}
                data-cts-owner-filter="all"
                onClick={() => {
                  setOwnerFilter("all");
                  if (effectiveFilter.length >= 2 && !isUnboundNumberQuery) {
                    void runSapTextSearch(effectiveFilter, "all");
                  }
                }}
                type="button"
              >
                Все
              </button>
            </div>
            {effectiveFilter.length >= 2 && !isUnboundNumberQuery ? (
              <SapButton
                disabled={action.busy || sapSearch?.loading}
                onClick={() => void runSapTextSearch(effectiveFilter, ownerFilter)}
                pending={Boolean(sapSearch?.loading)}
                pendingLabel="Ищем…"
                size="xs"
                variant="outline"
              >
                <SearchIcon aria-hidden />
                Найти в SAP
              </SapButton>
            ) : null}
            <SapIconButton
              disabled={action.busy}
              icon={PlusIcon}
              label="Добавить запрос CTS"
              onClick={() => setAddMode("list")}
              size="icon-sm"
              variant="outline"
            />
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          <div className="flex flex-col gap-3">
            {hasUnboundSection && unboundLookup ? (
              <div className="flex flex-col gap-1.5" data-slot="sap-found-transport-section">
                <div className="flex items-center gap-2 font-medium text-muted-foreground text-xs">
                  <span className="shrink-0">Найден в SAP</span>
                  <span aria-hidden className="h-px flex-1 bg-border/50" />
                </div>
                {unboundLookup.loading ? (
                  <SapSkeleton
                    className="h-12"
                    label={`Ищем запрос ${unboundLookup.query} в SAP`}
                  />
                ) : unboundLookup.details ? (
                  renderUnboundCard(
                    {
                      number: unboundLookup.details.number,
                      text: unboundLookup.details.text,
                      status: unboundLookup.details.status,
                      objectCount: unboundLookup.details.total,
                    },
                    unboundLookup.details,
                    false,
                  )
                ) : unboundLookup.notFound ? (
                  <p className="rounded-lg border border-border/50 bg-muted/25 px-3 py-2 text-2xs text-muted-foreground">
                    Запрос <span className="font-mono text-foreground">{unboundLookup.query}</span>{" "}
                    не найден в SAP.
                  </p>
                ) : unboundLookup.error ? (
                  <SapAlert tone="warning">{unboundLookup.error}</SapAlert>
                ) : null}
              </div>
            ) : null}

            {hasSapSearchSection && sapSearch ? (
              <div className="flex flex-col gap-1.5" data-slot="sap-search-transports-section">
                <div className="flex items-center gap-2 font-medium text-muted-foreground text-xs">
                  <span className="shrink-0">Результаты поиска в SAP</span>
                  <span aria-hidden className="h-px flex-1 bg-border/50" />
                </div>
                {sapSearch.loading ? (
                  <SapSkeleton className="h-12" label="Ищем запросы в SAP" />
                ) : sapSearch.error ? (
                  <SapAlert tone="warning">{sapSearch.error}</SapAlert>
                ) : (
                  <div className="flex flex-col gap-2">
                    {sapSearch.results.map((candidate) =>
                      renderUnboundCard(
                        candidate,
                        unboundDetailsByNumber[candidate.number],
                        unboundLoadingNumber === candidate.number,
                      ),
                    )}
                  </div>
                )}
              </div>
            ) : null}

            {data.transports === null && workspace.transports.length > 0 ? (
              (data.transportsLoading ?? !data.transportsError) ? (
                <SapSkeleton className="h-12" label="Читаем запросы SAP" />
              ) : (
                <SapEmptyState
                  action={
                    <SapButton onClick={reload} size="sm" variant="outline">
                      Повторить
                    </SapButton>
                  }
                  compact
                  title={
                    data.transportsError
                      ? "Не удалось прочитать запросы SAP"
                      : "Запросы SAP ещё не загружены"
                  }
                />
              )
            ) : numbers.length === 0 ? (
              !hasUnboundSection && !hasSapSearchSection ? (
                <SapEmptyState
                  action={
                    <SapButton
                      disabled={action.busy}
                      onClick={() => setAddMode("list")}
                      size="sm"
                      variant="outline"
                    >
                      Добавить запрос
                    </SapButton>
                  }
                  compact
                  title={workspace.transports.length ? "Ничего не найдено" : "Запросов нет"}
                />
              ) : null
            ) : (
              <div className="flex flex-col gap-2">
                {numbers.map((number) => {
                  const normalized = number.trim().toUpperCase();
                  const details = detailsFor(number);
                  const inspected = inspectByTransport[normalized] ?? null;
                  const autoOpen = exactBoundMatch === number && collapsedExact !== number;
                  const open = expanded === number || autoOpen;
                  const released = (inspected?.statusCode || details?.status) === "R";
                  const taskInfo = resolveTransportTaskInfo(number, details, details?.status);
                  const missingOwnTask =
                    !released && taskInfo.evaluation.checked && !taskInfo.evaluation.hasOwnOpenTask;
                  const missingOwnTaskMessage = taskInfo.evaluation.currentUser
                    ? `Нет вашей открытой задачи (D) для ${taskInfo.evaluation.currentUser} в запросе ${number}. Создайте подзадачу в SE09/SE10 до публикации (OWN_TASK_REQUIRED).`
                    : `Нет вашей открытой задачи (D) в запросе ${number}. Создайте подзадачу в SE09/SE10 до публикации (OWN_TASK_REQUIRED).`;
                  const inspectorObjects: readonly TransportInspectorObjectView[] = inspected
                    ?.objects?.length
                    ? inspected.objects.map((o) => ({
                        pgmid: o.pgmid,
                        objectType: o.objectType,
                        objectName: o.objectName,
                        lockFlag: o.lockFlag,
                        sapUri: o.sapUri,
                        taskTrkorr: o.taskTrkorr,
                        description: o.description,
                        navigable: o.navigable,
                      }))
                    : (details?.objects ?? []).map((o) => ({
                        pgmid: "R3TR",
                        objectType: o.type,
                        objectName: o.name,
                        lockFlag: false,
                        sapUri: "",
                        taskTrkorr: o.task ?? "",
                        description: "",
                        navigable: true,
                        packageName: o.packageName,
                        comparable: o.comparable,
                      }));

                  return (
                    <TransportInspectorCard
                      bound
                      busy={action.busy}
                      description={details?.text}
                      diffStatsByObject={diffStatsByObject}
                      expanded={open}
                      fallbackDetails={details ?? null}
                      fallbackTasks={taskInfo.tasks}
                      importHistory={importHistoryByTransport[normalized] ?? null}
                      incomplete={Boolean(details?.incomplete)}
                      inspectData={inspected}
                      isOwn={inspected ? inspected.isOwn : true}
                      key={number}
                      loading={inspectLoadingNumber === normalized && !inspected && !details}
                      missingOwnTask={missingOwnTask}
                      missingOwnTaskMessage={missingOwnTaskMessage}
                      objectChanges={data.objectChanges}
                      objectCountHint={details?.total}
                      onCompareTest={() => compareTransportWithTest(number, inspectorObjects)}
                      onExport={() => void exportTransport(number)}
                      onOpenDetail={
                        nav.openTransport
                          ? () => nav.openTransport?.({ trkorr: number, initialInspect: inspected })
                          : undefined
                      }
                      onOpenObject={openInspectorObject}
                      onRefresh={() => void refreshOne(number)}
                      onRunAtc={
                        isAtcAllowedForTransport(number)
                          ? () => openTransportAtc(number)
                          : undefined
                      }
                      onToggleExpand={() => {
                        if (open) {
                          setExpanded("");
                          if (exactBoundMatch === number) setCollapsedExact(number);
                        } else {
                          setExpanded(number);
                          if (collapsedExact === number) setCollapsedExact("");
                          if (!inspected) void loadTransportInspect(number);
                          if (details?.tasks === undefined) void loadTransportTasks(number);
                        }
                      }}
                      onUnbind={() => setConfirmAction({ kind: "unbind", number })}
                      owner={inspected?.owner || details?.currentUser}
                      pageSize={objectPageSize}
                      renderObjectActions={(obj) => renderObjectMenu(number, obj, true)}
                      status={details?.status ?? "D"}
                      trkorr={number}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <SapConfirmDialog
        busy={action.busy}
        confirmLabel={confirmAction?.kind === "reset" ? "Подтвердить отсутствие" : "Отвязать"}
        description={
          confirmAction?.kind === "reset"
            ? "Незавершённое создание запроса будет сброшено. Убедитесь, что запрос действительно отсутствует в SAP."
            : `Запрос ${confirmAction?.kind === "unbind" ? confirmAction.number : ""} останется в SAP. Файлы останутся в worktree.`
        }
        onConfirm={() => {
          if (confirmAction?.kind === "unbind") void unbind(confirmAction.number);
          else if (confirmAction?.kind === "reset") void resetCreation();
        }}
        onOpenChange={(next) => {
          if (!next) setConfirmAction(null);
        }}
        open={confirmAction !== null}
        title={confirmAction?.kind === "reset" ? "Запрос не найден?" : "Отвязать запрос?"}
        tone="danger"
      />
      <ChangePackageDialog
        client={client}
        defaultTransport={changePackageState?.defaultTransport}
        onChanged={() => {
          void Promise.all([
            data.refreshTransports(),
            data.refreshPackages(),
            data.refreshObjectChanges(),
          ]);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setChangePackageState(null);
        }}
        open={changePackageState !== null}
        target={changePackageState?.target ?? null}
        transports={(data.transports ?? [])
          .filter((tr) => tr.status === "D")
          .map((tr) => ({ number: tr.number, text: tr.text, status: tr.status }))}
        workspaceId={workspaceId}
      />
    </div>
  );
}
