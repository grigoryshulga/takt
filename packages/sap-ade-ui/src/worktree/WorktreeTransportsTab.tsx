import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
  FileDiffIcon,
  GitCompareIcon,
  HistoryIcon,
  LayersIcon,
  Link2Icon,
  MessageSquareShareIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  TableIcon,
  UnlinkIcon,
  WaypointsIcon,
  WrenchIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatApprovalChatMessage } from "../core/chatBridge";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { ExportReport, TransportStatus, Workspace } from "../core/models";
import { objectTypeCode, relativeTimeRu } from "../core/models";
import { useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapConfirmDialog } from "../core/ui/SapConfirmDialog";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  SapObjectActionMenu,
  type SapObjectActionGroup,
  type SapObjectActionMetadataItem,
} from "../core/ui/SapObjectActionMenu";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapTransportDetails, SapTransportObject } from "../core/sapRpcTypes";
import type { FooterObject } from "./ObjectFooterCard";
import { createObjectLaunchers } from "./objectLaunchers";
import { TransportAddView } from "./TransportAddView";
import { TransportExportProgress } from "./TransportExportProgress";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  errorText,
  isClassObject,
  isCustomerFunction,
  isDefinitionObject,
  isTableObject,
  isUnitObject,
  objectKeyOf,
  transportStatusLabel,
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
  const [expanded, setExpanded] = useState("");
  const [collapsedExact, setCollapsedExact] = useState("");
  const [addMode, setAddMode] = useState<"list" | "manual" | "create" | null>(null);
  const [overrides, setOverrides] = useState<Record<string, SapTransportDetails>>({});
  const [exportState, setExportState] = useState<ExportState | null>(null);
  const [objectPages, setObjectPages] = useState<Record<string, number>>({});
  const [selectedRowKey, setSelectedRowKey] = useState("");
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

  const initialFilterRef = useRef(filter.trim());
  const unboundAbortRef = useRef<AbortController | null>(null);
  const searchAbortRef = useRef<AbortController | null>(null);

  const normalizedFilter = filter.trim().toUpperCase();
  const exactBoundMatch =
    normalizedFilter && workspace.transports.includes(normalizedFilter) ? normalizedFilter : "";
  const isUnboundNumberQuery =
    Boolean(normalizedFilter) && !exactBoundMatch && isTransportNumberQuery(normalizedFilter);

  const detailsFor = (number: string): SapTransportDetails | undefined =>
    overrides[number] ?? data.transports?.find((transport) => transport.number === number);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries SAP for an unbound transport matching the filter number
  useEffect(() => {
    unboundAbortRef.current?.abort();
    if (!isUnboundNumberQuery) {
      // oxlint-disable-next-line react/set-state-in-effect -- clears stale lookup when filter no longer targets an unbound transport
      setUnboundLookup(null);
      return;
    }

    const controller = new AbortController();
    unboundAbortRef.current = controller;
    const immediate = initialFilterRef.current.toUpperCase() === normalizedFilter;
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
  }, [client, isUnboundNumberQuery, normalizedFilter, workspaceId]);

  const runSapTextSearch = useCallback(
    async (rawQuery: string) => {
      const trimmed = rawQuery.trim();
      if (trimmed.length < 2) return;
      searchAbortRef.current?.abort();
      const controller = new AbortController();
      searchAbortRef.current = controller;
      setSapSearch({ query: trimmed, loading: true, results: [], error: "" });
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
        const boundSet = new Set(workspace.transports);
        const seen = new Set<string>();
        const combined: SapSearchCandidate[] = [];
        for (const [status, list] of [
          ["D", modifiable.transports],
          ["R", released.transports],
        ] as const) {
          for (const item of list) {
            if (seen.has(item.number) || boundSet.has(item.number)) continue;
            if (
              item.number.toLocaleLowerCase().includes(lower) ||
              item.text.toLocaleLowerCase().includes(lower)
            ) {
              seen.add(item.number);
              combined.push({ number: item.number, text: item.text, status });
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
    [client, workspace.transports, workspaceId],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight SAP searches on unmount
  useEffect(
    () => () => {
      unboundAbortRef.current?.abort();
      searchAbortRef.current?.abort();
    },
    [],
  );

  const query = filter.trim().toLocaleLowerCase();
  const numbers = workspace.transports.filter((number) => {
    if (!query) return true;
    const details = detailsFor(number);
    return (
      number.toLocaleLowerCase().includes(query) ||
      (details?.text ?? "").toLocaleLowerCase().includes(query)
    );
  });

  // Auto-trigger text search when query >= 2 chars, not a direct transport number, and no bound matches
  const shouldAutoTextSearch =
    filter.trim().length >= 2 && !isUnboundNumberQuery && numbers.length === 0;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-queries SAP transports by text when no bound transports match
  useEffect(() => {
    if (!shouldAutoTextSearch) {
      if (filter.trim().length < 2) {
        // oxlint-disable-next-line react/set-state-in-effect -- clears search results when filter is cleared
        setSapSearch(null);
      }
      return;
    }
    const timer = setTimeout(() => {
      void runSapTextSearch(filter);
    }, 300);
    return () => clearTimeout(timer);
  }, [filter, runSapTextSearch, shouldAutoTextSearch]);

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
      const auto = useSapStore.getState().autoNotifyChat;
      if (auto) nav.insertChatReference(chatMessage);
      setBoundReceipt({ number, chatMessage, sent: auto });
    },
    [nav],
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
    if (unboundDetailsByNumber[number]) return;
    setUnboundLoadingNumber(number);
    try {
      const result = await client.request("sap.transport", {
        workspaceId,
        number,
        allowUnbound: true,
      });
      setUnboundDetailsByNumber((current) => ({ ...current, [number]: result }));
    } catch (cause) {
      action.setError(errorText(cause, `Не удалось прочитать состав ${number}.`));
    } finally {
      setUnboundLoadingNumber((current) => (current === number ? "" : current));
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
        const warnings = Array.isArray(step.warnings) ? step.warnings : [];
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

  const renderObjectRow = (transportNumber: string, item: SapTransportObject, bound: boolean) => {
    const code = objectTypeCode(item.type);
    const objKey = objectKeyOf(item.type, item.name);
    const rowKey = `${transportNumber}:${objKey}`;
    const comparable = sourceTypes.has(code);
    const footerObject: FooterObject = {
      comparable,
      name: item.name,
      type: item.type,
      ...(item.packageName ? { packageName: item.packageName } : {}),
    };
    const change = data.objectChanges[objKey];
    const baseline = workspace.baselines?.[objKey];
    const deleted = change?.kind === "deleted";
    const active = selectedRowKey === rowKey;
    const menuOpen = menuRowKey === rowKey;
    const isTable = isTableObject(code);
    const canSource = comparable && !isTable;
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
                  onSelect: () => nav.openHistory({ name: item.name, type: item.type }),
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
                  onSelect: () => nav.openHistory({ name: item.name, type: item.type }),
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
      ...(isCustomerFunction(code, item.name)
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
              onSelect: () => nav.openObjectDefinition({ name: item.name, type: item.type }),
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
      ...(item.task ? [{ label: "Задача", value: item.task, mono: true }] : []),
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
      <div
        aria-current={active ? "true" : undefined}
        className={`group flex min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors ${
          active ? "bg-accent text-accent-foreground" : "hover:bg-accent/55"
        }`}
        data-slot="transport-object-row"
        key={rowKey}
        onClick={() => setSelectedRowKey(rowKey)}
        onContextMenu={(event) => {
          event.preventDefault();
          setSelectedRowKey(rowKey);
          setMenuRowKey(rowKey);
        }}
        onDoubleClick={() => {
          if (action.busy) return;
          setSelectedRowKey(rowKey);
          void action.run(({ isCurrent, signal }) =>
            launchers.defaultOpen(footerObject, signal, isCurrent),
          );
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            setSelectedRowKey(rowKey);
            if (!action.busy) {
              void action.run(({ isCurrent, signal }) =>
                launchers.defaultOpen(footerObject, signal, isCurrent),
              );
            }
          }
        }}
        role="button"
        tabIndex={0}
      >
        <SapObjectIcon className="size-4" type={item.type} />
        <span className="min-w-0 flex-1 truncate font-medium font-mono text-foreground text-xs leading-snug">
          {item.name}
        </span>
        {item.task ? (
          <span className="hidden shrink-0 font-mono text-2xs text-muted-foreground sm:inline">
            {item.task}
          </span>
        ) : null}
        <div
          className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
            active || menuOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
          }`}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {isTable || comparable ? (
            <SapIconButton
              className="size-6"
              disabled={action.busy || (!isTable && bound && deleted)}
              icon={isTable ? TableIcon : Code2Icon}
              label={
                isTable
                  ? code === "STRU" || code === "STRUCTURE"
                    ? "Структура таблицы"
                    : "Данные таблицы"
                  : "Открыть исходник"
              }
              onClick={() => {
                setSelectedRowKey(rowKey);
                if (isTable) {
                  void action.run(({ isCurrent, signal }) =>
                    launchers.table(
                      footerObject,
                      code === "STRU" || code === "STRUCTURE" ? "struct" : "data",
                      signal,
                      isCurrent,
                    ),
                  );
                } else {
                  void action.run(({ isCurrent, signal }) =>
                    launchers.source(footerObject, signal, isCurrent),
                  );
                }
              }}
              size="icon-sm"
            />
          ) : null}
          {canSource ? (
            <SapIconButton
              className="size-6"
              disabled={action.busy}
              icon={HistoryIcon}
              label="История версий"
              onClick={() => {
                setSelectedRowKey(rowKey);
                nav.openHistory({ name: item.name, type: item.type });
              }}
              size="icon-sm"
            />
          ) : null}
          <SapObjectActionMenu
            disabled={action.busy}
            groups={groups}
            metadata={metadata}
            objectType={code}
            onOpenChange={(nextOpen) => setMenuRowKey(nextOpen ? rowKey : "")}
            open={menuOpen}
            title={item.name}
          />
        </div>
      </div>
    );
  };

  const renderUnboundCard = (
    number: string,
    summaryText: string,
    status: TransportStatus,
    details: SapTransportDetails | undefined,
    loadingDetails: boolean,
  ) => {
    const open = Boolean(unboundExpanded[number]);
    const released = status === "R";
    const objects = details?.objects ?? [];
    const offset = objectPages[number] ?? 0;
    const page = objects.slice(offset, offset + objectPageSize);

    return (
      <div
        className="min-w-0 rounded-xl border border-primary/30 bg-card/60 dark:bg-card"
        data-slot="unbound-transport-card"
        key={`unbound:${number}`}
      >
        <div className="flex min-w-0 items-center gap-1 p-1 pr-1.5">
          <button
            aria-expanded={open}
            className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
            onClick={() => {
              const nextOpen = !open;
              setUnboundExpanded((current) => ({ ...current, [number]: nextOpen }));
              if (nextOpen && !details) {
                void loadUnboundDetails(number);
              }
            }}
            type="button"
          >
            {open ? (
              <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            )}
            <span
              className={`shrink-0 font-medium font-mono text-xs ${released ? "text-muted-foreground" : "text-foreground"}`}
            >
              {number}
            </span>
            {summaryText ? (
              <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                {summaryText}
              </span>
            ) : (
              <span className="min-w-0 flex-1" />
            )}
            <SapBadge size="sm" variant="outline">
              Не привязан
            </SapBadge>
            <SapBadge size="sm" variant={released ? "warning" : "success"}>
              {transportStatusLabel(status)}
            </SapBadge>
          </button>
          <SapButton
            disabled={action.busy}
            onClick={() => void bindTransport(number)}
            size="xs"
            variant="default"
          >
            <Link2Icon aria-hidden />
            Привязать
          </SapButton>
        </div>

        {open ? (
          <div className="flex flex-col gap-2 border-border/50 border-t px-2.5 py-2">
            {loadingDetails ? (
              <SapSkeleton className="h-10" label={`Читаем состав ${number}`} />
            ) : details ? (
              <>
                {objects.length ? (
                  <div className="flex flex-col gap-0.5">
                    {page.map((object) => renderObjectRow(number, object, false))}
                    <SapPagination
                      onPageChange={(nextPage) =>
                        setObjectPages((current) => ({
                          ...current,
                          [number]: nextPage * objectPageSize,
                        }))
                      }
                      page={Math.floor(offset / objectPageSize)}
                      pageCount={Math.max(1, Math.ceil(objects.length / objectPageSize))}
                      total={objects.length}
                    />
                  </div>
                ) : (
                  <p className="text-2xs text-muted-foreground">В запросе нет объектов.</p>
                )}
                {details.incomplete ? (
                  <SapAlert tone="warning">SAP вернул неполный состав запроса.</SapAlert>
                ) : null}
              </>
            ) : (
              <p className="text-2xs text-muted-foreground">Состав запроса не прочитан.</p>
            )}
          </div>
        ) : null}
      </div>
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
          <SapAlert title="Операция не выполнена" tone="danger">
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
            className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-success/32 bg-success/8 px-3 py-2 text-success-foreground text-xs dark:bg-success/16"
            data-slot="sap-transport-bound-receipt"
            role="status"
          >
            <span className="min-w-0 flex-1 truncate font-medium">
              {`✓ Запрос ${boundReceipt.number} привязан`}
            </span>
            <div className="flex shrink-0 items-center gap-1">
              <SapButton
                onClick={() => {
                  nav.insertChatReference(boundReceipt.chatMessage);
                  setBoundReceipt((current) => (current ? { ...current, sent: true } : null));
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
          <SapAlert tone="success">{action.notice}</SapAlert>
        ) : null}
        {data.transportsError ? (
          <SapAlert title="Не удалось прочитать запросы SAP" tone="warning">
            {data.transportsError}
          </SapAlert>
        ) : null}

        {attempt ? (
          <SapAlert title="Создание приостановлено до проверки SAP" tone="warning">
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

        <div className="flex shrink-0 items-center justify-end gap-1.5">
          {filter.trim().length >= 2 && !isUnboundNumberQuery ? (
            <SapButton
              disabled={action.busy || sapSearch?.loading}
              onClick={() => void runSapTextSearch(filter)}
              size="xs"
              variant="outline"
            >
              <SearchIcon aria-hidden />
              Найти в SAP
            </SapButton>
          ) : null}
          <SapButton
            disabled={action.busy}
            onClick={() => setAddMode("list")}
            size="xs"
            variant="outline"
          >
            <PlusIcon aria-hidden />
            Добавить
          </SapButton>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          <div className="flex flex-col gap-3">
            {hasUnboundSection && unboundLookup ? (
              <div className="flex flex-col gap-1.5" data-slot="sap-found-transport-section">
                <div className="font-medium text-3xs text-muted-foreground uppercase tracking-wide">
                  Найден в SAP
                </div>
                {unboundLookup.loading ? (
                  <SapSkeleton
                    className="h-12"
                    label={`Ищем запрос ${unboundLookup.query} в SAP`}
                  />
                ) : unboundLookup.details ? (
                  renderUnboundCard(
                    unboundLookup.details.number,
                    unboundLookup.details.text,
                    unboundLookup.details.status,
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
                <div className="font-medium text-3xs text-muted-foreground uppercase tracking-wide">
                  Результаты поиска в SAP
                </div>
                {sapSearch.loading ? (
                  <SapSkeleton className="h-12" label="Ищем запросы в SAP" />
                ) : sapSearch.error ? (
                  <SapAlert tone="warning">{sapSearch.error}</SapAlert>
                ) : (
                  <div className="flex flex-col gap-1.5">
                    {sapSearch.results.map((candidate) =>
                      renderUnboundCard(
                        candidate.number,
                        candidate.text,
                        candidate.status,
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
                  const details = detailsFor(number);
                  const autoOpen = exactBoundMatch === number && collapsedExact !== number;
                  const open = expanded === number || autoOpen;
                  const released = details?.status === "R";
                  const objects = details?.objects ?? [];
                  const offset = objectPages[number] ?? 0;
                  const page = objects.slice(offset, offset + objectPageSize);
                  return (
                    <div
                      className="min-w-0 rounded-xl border border-border/60 bg-card/40 dark:bg-card"
                      key={number}
                    >
                      <div className="flex min-w-0 items-center gap-1 p-1 pr-1.5">
                        <button
                          aria-expanded={open}
                          className="flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
                          onClick={() => {
                            if (open) {
                              setExpanded("");
                              if (exactBoundMatch === number) setCollapsedExact(number);
                            } else {
                              setExpanded(number);
                              if (collapsedExact === number) setCollapsedExact("");
                            }
                          }}
                          type="button"
                        >
                          {open ? (
                            <ChevronDownIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                          ) : (
                            <ChevronRightIcon
                              aria-hidden
                              className="size-3.5 shrink-0 text-muted-foreground"
                            />
                          )}
                          <span
                            className={`shrink-0 font-medium font-mono text-xs ${released ? "text-muted-foreground" : "text-foreground"}`}
                          >
                            {number}
                          </span>
                          {details?.text ? (
                            <span className="min-w-0 flex-1 truncate text-muted-foreground text-xs">
                              {details.text}
                            </span>
                          ) : (
                            <span className="min-w-0 flex-1" />
                          )}
                          <SapBadge size="sm" variant={released ? "warning" : "success"}>
                            {details ? transportStatusLabel(details.status) : "Запрос"}
                          </SapBadge>
                        </button>
                        <SapIconButton
                          disabled={action.busy}
                          icon={RefreshCwIcon}
                          label={`Обновить состав ${number}`}
                          onClick={() => void refreshOne(number)}
                          size="icon-sm"
                        />
                      </div>

                      {open ? (
                        <div className="flex flex-col gap-2 border-border/50 border-t px-2.5 py-2">
                          {details ? (
                            <>
                              {objects.length ? (
                                <div className="flex flex-col gap-0.5">
                                  {page.map((object) => renderObjectRow(number, object, true))}
                                  <SapPagination
                                    onPageChange={(nextPage) =>
                                      setObjectPages((current) => ({
                                        ...current,
                                        [number]: nextPage * objectPageSize,
                                      }))
                                    }
                                    page={Math.floor(offset / objectPageSize)}
                                    pageCount={Math.max(
                                      1,
                                      Math.ceil(objects.length / objectPageSize),
                                    )}
                                    total={objects.length}
                                  />
                                </div>
                              ) : (
                                <p className="text-2xs text-muted-foreground">
                                  В запросе нет объектов.
                                </p>
                              )}
                              {details.incomplete ? (
                                <SapAlert tone="warning">
                                  SAP вернул неполный состав запроса.
                                </SapAlert>
                              ) : null}
                            </>
                          ) : (
                            <p className="text-2xs text-muted-foreground">
                              Состав запроса не прочитан.
                            </p>
                          )}
                          <div className="flex flex-wrap items-center justify-end gap-1.5 border-border/50 border-t pt-2">
                            <SapButton
                              disabled={action.busy}
                              onClick={() => void exportTransport(number)}
                              size="xs"
                              variant="outline"
                            >
                              <DownloadIcon aria-hidden />
                              Выгрузить исходники
                            </SapButton>
                            <SapButton
                              disabled={action.busy}
                              onClick={() => setConfirmAction({ kind: "unbind", number })}
                              size="xs"
                              variant="destructive-outline"
                            >
                              <UnlinkIcon aria-hidden />
                              Отвязать запрос…
                            </SapButton>
                          </div>
                        </div>
                      ) : null}
                    </div>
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
    </div>
  );
}
