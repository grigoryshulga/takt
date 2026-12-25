import {
  ArrowRightIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  DatabaseIcon,
  DownloadIcon,
  FilterIcon,
  Maximize2Icon,
  RefreshCwIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapTabs, type SapTabItem } from "../core/ui/SapTabs";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { useSapHost } from "../host/SapHostContext";
import { DataExplorerColumnsPopover } from "./DataExplorerColumnsPopover";
import { DataExplorerEnvBadge } from "./DataExplorerEnvBadge";
import { DataExplorerGrid } from "./DataExplorerGrid";
import { DataExplorerGroupByTab } from "./DataExplorerGroupByTab";
import { DataExplorerPlanTab } from "./DataExplorerPlanTab";
import type {
  SapDataExplorerColumnPrefs,
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDataExplorerTab,
  SapDatasetExportFormat,
  SapDatasetFilter,
  SapDatasetMetadata,
  SapDatasetPageResult,
} from "./types";
import {
  applyColumnPrefs,
  buildPlanTableNames,
  clearDatasetColumnPrefs,
  defaultColumnPrefs,
  findEmptyColumnNames,
  formatFilterChipParts,
  formatGroupedInteger,
  isCellValueEmpty,
  normalizeCanonicalDatasetEnv,
  readDatasetColumnPrefs,
  reconcileColumnPrefs,
  resolveColumnLabel,
  triggerExportDownload,
  upsertColumnFilter,
  writeDatasetColumnPrefs,
} from "./utils";

export interface SapDataExplorerProps {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly surface?: SapDataExplorerSurface | undefined;
  readonly initialMeta?: SapDatasetMetadata | null | undefined;
  readonly initialPage?: SapDatasetPageResult | null | undefined;
  readonly initialTab?: SapDataExplorerTab | undefined;
  readonly pageSize?: number | undefined;
  readonly onOpenInPanel?: ((datasetId: string, title?: string) => void) | undefined;
  readonly onOpenFullscreen?: (() => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string | undefined;
}

const DEFAULT_PAGE_LIMIT: Readonly<Record<SapDataExplorerSurface, number>> = {
  card: 50,
  panel: 100,
  fullscreen: 128,
};

const EXPLORER_TABS: readonly SapTabItem[] = [
  { id: "data", label: "Данные" },
  { id: "groupby", label: "Group by" },
  { id: "plan", label: "План" },
];

function pluralizeFiltersRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return "фильтров";
  if (mod10 === 1) return "фильтр";
  if (mod10 >= 2 && mod10 <= 4) return "фильтра";
  return "фильтров";
}

function errorMessage(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

export function SapDataExplorer({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  surface = "panel",
  initialMeta = null,
  initialPage = null,
  initialTab = "data",
  pageSize,
  onOpenInPanel,
  onOpenFullscreen,
  onClose,
  className,
}: SapDataExplorerProps) {
  const { controls, toast } = useSapHost();
  const limit = pageSize ?? DEFAULT_PAGE_LIMIT[surface];

  const [activeTab, setActiveTab] = useState<SapDataExplorerTab>(initialTab);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [dismissedErrorKey, setDismissedErrorKey] = useState("");

  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<SapDataExplorerSort | null>(null);
  const [filters, setFilters] = useState<readonly SapDatasetFilter[]>([]);
  const [openFilterColumn, setOpenFilterColumn] = useState<string | null>(null);
  const [columnsPopoverOpen, setColumnsPopoverOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [columnPrefsByDataset, setColumnPrefsByDataset] = useState<
    Readonly<Record<string, SapDataExplorerColumnPrefs | null>>
  >(() => ({ [datasetId]: readDatasetColumnPrefs(datasetId) }));

  const metaRequestKey = datasetId
    ? `${datasetId}|${workspaceId ?? ""}|${workspaceRoot ?? ""}|${reloadNonce}`
    : "";
  const needsMetaFetch = Boolean(metaRequestKey) && !(initialMeta !== null && reloadNonce === 0);

  const [metaState, setMetaState] = useState<{
    readonly key: string;
    readonly data: SapDatasetMetadata | null;
    readonly error: string | null;
  }>(() => ({
    key: initialMeta !== null ? metaRequestKey : "",
    data: initialMeta,
    error: null,
  }));

  const pageRequestKey = datasetId
    ? `${datasetId}|${workspaceId ?? ""}|${workspaceRoot ?? ""}|${reloadNonce}|${offset}|${limit}|${sort?.column ?? ""}:${sort?.dir ?? ""}|${JSON.stringify(filters)}`
    : "";
  const isInitialPageMatch =
    initialPage !== null &&
    reloadNonce === 0 &&
    offset === 0 &&
    sort === null &&
    filters.length === 0;
  const needsPageFetch = Boolean(pageRequestKey) && !isInitialPageMatch;

  const [pageState, setPageState] = useState<{
    readonly key: string;
    readonly data: SapDatasetPageResult | null;
    readonly error: string | null;
  }>(() => ({
    key: isInitialPageMatch ? pageRequestKey : "",
    data: initialPage,
    error: null,
  }));

  const metaSeqRef = useRef(0);
  const pageSeqRef = useRef(0);

  // Load dataset metadata via direct sap.dataset.meta RPC.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches dataset metadata and QueryPlan via sap.dataset.meta
  useEffect(() => {
    if (!needsMetaFetch) return;
    const controller = new AbortController();
    const seq = (metaSeqRef.current += 1);
    const activeKey = metaRequestKey;

    void client
      .request(
        "sap.dataset.meta",
        {
          datasetId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(workspaceRoot ? { workspaceRoot } : {}),
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted || metaSeqRef.current !== seq) return;
        setMetaState({ key: activeKey, data: res, error: null });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || metaSeqRef.current !== seq) return;
        setMetaState((prev) => ({
          ...prev,
          key: activeKey,
          error: errorMessage(cause, "Не удалось загрузить метаданные выборки."),
        }));
      });

    return () => controller.abort();
  }, [client, datasetId, metaRequestKey, needsMetaFetch, workspaceId, workspaceRoot]);

  // Load paginated rows via direct sap.dataset.page RPC.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches filtered and sorted data page via sap.dataset.page
  useEffect(() => {
    if (!needsPageFetch) return;
    const controller = new AbortController();
    const seq = (pageSeqRef.current += 1);
    const activeKey = pageRequestKey;

    void client
      .request(
        "sap.dataset.page",
        {
          datasetId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(workspaceRoot ? { workspaceRoot } : {}),
          offset,
          limit,
          ...(sort ? { sortBy: sort.column, sortDir: sort.dir } : {}),
          ...(filters.length > 0 ? { filters } : {}),
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted || pageSeqRef.current !== seq) return;
        setPageState({ key: activeKey, data: res, error: null });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || pageSeqRef.current !== seq) return;
        setPageState((prev) => ({
          ...prev,
          key: activeKey,
          error: errorMessage(cause, "Не удалось загрузить строки выборки."),
        }));
      });

    return () => controller.abort();
  }, [
    client,
    datasetId,
    filters,
    limit,
    needsPageFetch,
    offset,
    pageRequestKey,
    sort,
    workspaceId,
    workspaceRoot,
  ]);

  const meta = needsMetaFetch
    ? metaState.data?.datasetId === datasetId
      ? metaState.data
      : initialMeta
    : initialMeta;
  const page = needsPageFetch
    ? pageState.data?.datasetId === datasetId
      ? pageState.data
      : initialPage
    : initialPage;
  const metaLoading = needsMetaFetch && metaState.key !== metaRequestKey;
  const pageLoading = needsPageFetch && pageState.key !== pageRequestKey;
  const rawError =
    (pageState.key === pageRequestKey ? pageState.error : null) ??
    (metaState.key === metaRequestKey ? metaState.error : null);
  const currentErrorKey = `${metaRequestKey}|${pageRequestKey}`;
  const error = rawError && dismissedErrorKey !== currentErrorKey ? rawError : null;
  const columnPrefs =
    datasetId in columnPrefsByDataset
      ? (columnPrefsByDataset[datasetId] ?? null)
      : readDatasetColumnPrefs(datasetId);

  const rawColumns = useMemo(() => {
    if (meta?.schema && meta.schema.length > 0) return meta.schema;
    if (page?.columns && page.columns.length > 0) return page.columns;
    return [];
  }, [meta, page]);

  const { orderedColumns, visibleColumns, hiddenSet } = useMemo(
    () => applyColumnPrefs(rawColumns, columnPrefs),
    [columnPrefs, rawColumns],
  );

  const orderedColumnNames = useMemo(() => orderedColumns.map((col) => col.name), [orderedColumns]);

  const columnMap = useMemo(() => new Map(rawColumns.map((col) => [col.name, col])), [rawColumns]);

  const rows = page?.rows ?? [];
  const totalRows = page?.totalRows ?? meta?.rowCount ?? 0;
  const totalFiltered = page?.totalFiltered ?? totalRows;
  const emptyColumnNames = useMemo(
    () => findEmptyColumnNames(rawColumns, rows),
    [rawColumns, rows],
  );

  const updateColumnPrefs = (next: SapDataExplorerColumnPrefs) => {
    const reconciled = reconcileColumnPrefs(rawColumns, next);
    setColumnPrefsByDataset((prev) => ({ ...prev, [datasetId]: reconciled }));
    writeDatasetColumnPrefs(datasetId, reconciled);
  };

  const handleToggleColumn = (columnName: string, visible: boolean) => {
    const current = reconcileColumnPrefs(rawColumns, columnPrefs);
    const nextHidden = new Set(current.hiddenCols);
    if (visible) {
      nextHidden.delete(columnName);
    } else {
      const remainingVisible = current.orderedCols.filter(
        (name) => name !== columnName && !nextHidden.has(name),
      );
      if (remainingVisible.length < 1) return;
      nextHidden.add(columnName);
    }
    updateColumnPrefs({
      orderedCols: current.orderedCols,
      hiddenCols: current.orderedCols.filter((name) => nextHidden.has(name)),
    });
  };

  const handleReorderColumns = (nextOrder: readonly string[]) => {
    const current = reconcileColumnPrefs(rawColumns, columnPrefs);
    updateColumnPrefs({
      orderedCols: nextOrder,
      hiddenCols: current.hiddenCols,
    });
  };

  const handleShowAllColumns = () => {
    const current = reconcileColumnPrefs(rawColumns, columnPrefs);
    updateColumnPrefs({
      orderedCols: current.orderedCols,
      hiddenCols: [],
    });
  };

  const handleHideEmptyColumns = () => {
    if (emptyColumnNames.length === 0) return;
    const current = reconcileColumnPrefs(rawColumns, columnPrefs);
    const nextHidden = new Set(current.hiddenCols);
    for (const name of emptyColumnNames) {
      const remainingVisible = current.orderedCols.filter(
        (col) => col !== name && !nextHidden.has(col),
      );
      if (remainingVisible.length >= 1) {
        nextHidden.add(name);
      }
    }
    updateColumnPrefs({
      orderedCols: current.orderedCols,
      hiddenCols: current.orderedCols.filter((name) => nextHidden.has(name)),
    });
  };

  const handleResetColumns = () => {
    clearDatasetColumnPrefs(datasetId);
    const defaults = defaultColumnPrefs(rawColumns);
    setColumnPrefsByDataset((prev) => ({ ...prev, [datasetId]: defaults }));
  };

  const handleToggleSort = (columnName: string) => {
    setOffset(0);
    setSort((prev) => {
      if (!prev || prev.column !== columnName) return { column: columnName, dir: "asc" };
      if (prev.dir === "asc") return { column: columnName, dir: "desc" };
      return null;
    });
  };

  const handleApplyFilter = (columnName: string, nextFilter: SapDatasetFilter | null) => {
    setOffset(0);
    setFilters((prev) => upsertColumnFilter(prev, nextFilter, columnName));
  };

  const handleQuickCellFilter = (columnName: string, op: "eq" | "neq", rawValue: unknown) => {
    setOffset(0);
    const nextFilter: SapDatasetFilter = isCellValueEmpty(rawValue)
      ? { field: columnName, op: op === "eq" ? "is_empty" : "is_not_empty" }
      : {
          field: columnName,
          op,
          value:
            typeof rawValue === "string" ||
            typeof rawValue === "number" ||
            typeof rawValue === "boolean"
              ? rawValue
              : String(rawValue),
        };
    setFilters((prev) => upsertColumnFilter(prev, nextFilter, columnName));
  };

  const handleClearAllFilters = () => {
    setOffset(0);
    setFilters([]);
  };

  const handleDrillDownFromGroupBy = (groupFilters: readonly SapDatasetFilter[]) => {
    setOffset(0);
    setFilters((prev) => {
      let next = prev;
      for (const filter of groupFilters) {
        next = upsertColumnFilter(next, filter, filter.field);
      }
      return next;
    });
    setActiveTab("data");
  };

  const handleExport = async (format: SapDatasetExportFormat) => {
    if (exporting) return;
    setExporting(true);
    try {
      const exportResult = await client.request("sap.dataset.export", {
        datasetId,
        ...(workspaceId ? { workspaceId } : {}),
        ...(workspaceRoot ? { workspaceRoot } : {}),
        format,
        ...(filters.length > 0 ? { filters } : {}),
        ...(sort ? { sortBy: sort.column, sortDir: sort.dir } : {}),
        columns: visibleColumns.map((col) => col.name),
        useLabels: true,
      });
      triggerExportDownload(exportResult);
      toast.add({
        type: "success",
        title: `Экспорт ${format.toUpperCase()} готов`,
        description: `${exportResult.filename} (${formatGroupedInteger(exportResult.rowCount)} строк)`,
      });
    } catch (cause) {
      toast.add({
        type: "error",
        title: "Не удалось экспортировать данные",
        description: errorMessage(cause, "Повторите экспорт позже."),
      });
    } finally {
      setExporting(false);
    }
  };

  const planTableNames = useMemo(() => buildPlanTableNames(meta, page?.table), [meta, page?.table]);
  const envRaw = meta?.env ?? page?.env ?? "";
  const envInfo = normalizeCanonicalDatasetEnv(envRaw);
  const displayTitle =
    meta?.title?.trim() ||
    page?.title?.trim() ||
    (planTableNames.length > 0 ? planTableNames.join(" → ") : "Обозреватель данных");

  const isInitialLoading = (metaLoading || pageLoading) && rows.length === 0 && !error;
  const isRefetching = pageLoading && rows.length > 0;
  const hasMorePages = totalFiltered > limit;
  const currentPageStart = totalFiltered === 0 ? 0 : offset + 1;
  const currentPageEnd = Math.min(offset + rows.length, totalFiltered);
  const canPrevPage = offset > 0;
  const canNextPage = offset + limit < totalFiltered;

  const exportMenuItems = [
    { id: "csv", label: "CSV (.csv)", onSelect: () => void handleExport("csv") },
    { id: "tsv", label: "TSV (.tsv)", onSelect: () => void handleExport("tsv") },
    { id: "json", label: "JSON (.json)", onSelect: () => void handleExport("json") },
    { id: "xlsx", label: "Excel (.xlsx)", onSelect: () => void handleExport("xlsx") },
  ];

  const keyedPlanTables = useMemo(() => {
    const seen = new Map<string, number>();
    return planTableNames.map((tableName) => {
      const count = (seen.get(tableName) ?? 0) + 1;
      seen.set(tableName, count);
      return { id: `${tableName}#${count}`, name: tableName };
    });
  }, [planTableNames]);

  const routeBadge =
    keyedPlanTables.length > 0 ? (
      <SapTooltip label={planTableNames.join(" → ")}>
        <span
          className="inline-flex h-5 max-w-44 shrink-0 items-center gap-1 overflow-hidden rounded-sm border border-border/60 bg-muted/45 px-1.5 font-mono text-3xs text-foreground"
          data-slot="dataset-route-pill"
        >
          {keyedPlanTables.map((entry, idx) => (
            <Fragment key={entry.id}>
              {idx > 0 ? (
                <span aria-hidden className="text-muted-foreground">
                  →
                </span>
              ) : null}
              <span className="truncate">{entry.name}</span>
            </Fragment>
          ))}
        </span>
      </SapTooltip>
    ) : null;

  const isCompactToolbar = surface === "panel";
  const skeletonColCount = Math.min(
    Math.max(visibleColumns.length || 4, 3),
    surface === "fullscreen" ? 7 : 4,
  );
  const skeletonRowCount = surface === "card" ? 5 : 8;

  return (
    <div
      className={cn(
        "sap-panel-surface flex min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground",
        surface === "card" && "max-h-[420px] rounded-xl border border-border/60",
        surface === "panel" && "h-full",
        surface === "fullscreen" && "h-full rounded-xl border border-border/60",
        className,
      )}
      data-dataset-id={datasetId}
      data-slot="sap-data-explorer"
      data-surface={surface}
    >
      {/* Single-Row Chrome Toolbar */}
      <div
        className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5"
        data-slot="dataset-toolbar"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {surface === "fullscreen" ? (
            <div className="flex min-w-0 items-center gap-2 pr-1">
              <Table2Icon aria-hidden className="size-4 shrink-0 text-[var(--sap-obj-tabl)]" />
              <span className="truncate font-medium text-foreground text-xs">
                Обозреватель данных
              </span>
            </div>
          ) : null}

          {surface === "fullscreen" ? (
            <>
              {routeBadge}
              {envRaw ? <DataExplorerEnvBadge env={envRaw} /> : null}
            </>
          ) : null}

          <SapTabs
            ariaLabel="Разделы обозревателя данных"
            className="shrink-0"
            dataSlot="dataset-tabs"
            items={EXPLORER_TABS}
            onValueChange={(next) => setActiveTab(next as SapDataExplorerTab)}
            selectionMode="toggle"
            value={activeTab}
          />

          {surface !== "fullscreen" ? (
            <>
              {routeBadge}
              {surface === "card" && envRaw ? <DataExplorerEnvBadge env={envRaw} /> : null}
            </>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {rawColumns.length > 0 ? (
            <DataExplorerColumnsPopover
              compact={surface !== "fullscreen"}
              emptyColumnNames={emptyColumnNames}
              hiddenSet={hiddenSet}
              onHideEmpty={handleHideEmptyColumns}
              onOpenChange={setColumnsPopoverOpen}
              onReorderColumns={handleReorderColumns}
              onReset={handleResetColumns}
              onShowAll={handleShowAllColumns}
              onToggleColumn={handleToggleColumn}
              open={columnsPopoverOpen}
              orderedColumns={orderedColumns}
            />
          ) : null}

          <controls.DropdownMenu
            align="end"
            data-slot="dataset-export-menu"
            items={exportMenuItems}
            trigger={
              isCompactToolbar ? (
                <SapIconButton
                  disabled={exporting || isInitialLoading}
                  icon={DownloadIcon}
                  label="Экспорт данных"
                  size="icon-xs"
                  variant="outline"
                />
              ) : (
                <SapButton
                  className="h-7 gap-1 px-2 text-xs"
                  data-slot="dataset-export-trigger"
                  disabled={exporting || isInitialLoading}
                  size="xs"
                  variant="outline"
                >
                  <DownloadIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  <span>Экспорт</span>
                </SapButton>
              )
            }
          />

          {surface === "card" && onOpenInPanel ? (
            <SapButton
              className="h-7 gap-1 px-2 text-xs"
              data-slot="dataset-open-panel"
              onClick={() => onOpenInPanel(datasetId, displayTitle)}
              size="xs"
              variant="ghost"
            >
              <span>Панель</span>
              <ArrowRightIcon aria-hidden className="size-3" />
            </SapButton>
          ) : null}

          {surface === "card" && onOpenFullscreen ? (
            <SapIconButton
              data-slot="dataset-open-fullscreen"
              icon={Maximize2Icon}
              label="На весь экран"
              onClick={onOpenFullscreen}
              size="icon-xs"
              variant="outline"
            />
          ) : null}

          {surface === "fullscreen" && onClose ? (
            <SapIconButton
              data-slot="dataset-close-fullscreen"
              icon={XIcon}
              label="Закрыть"
              onClick={onClose}
              size="icon-xs"
              variant="outline"
            />
          ) : null}
        </div>
      </div>

      {/* Active filter chips bar — rendered ONLY when ≥1 filter is active */}
      {activeTab === "data" && filters.length > 0 ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/15 px-2.5 py-1.5"
          data-slot="dataset-filter-chips"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {filters.map((filter) => {
              const col = columnMap.get(filter.field);
              const parts = formatFilterChipParts(filter, col);
              return (
                <span
                  className="inline-flex h-6 max-w-full items-center gap-1 rounded-sm border border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)] px-1.5 text-2xs text-[var(--sap-env-dev-fg)]"
                  data-filter-chip={filter.field}
                  key={filter.field}
                >
                  <button
                    className="inline-flex min-w-0 cursor-pointer items-center gap-1 truncate text-left outline-none focus-visible:ring-1 focus-visible:ring-ring"
                    onClick={() => setOpenFilterColumn(filter.field)}
                    type="button"
                  >
                    <span className="truncate font-medium">{parts.columnLabel}</span>
                    <span className="font-mono text-3xs opacity-85">{parts.operatorLabel}</span>
                    {parts.valueLabel ? (
                      <span className="truncate font-mono">{parts.valueLabel}</span>
                    ) : null}
                  </button>
                  <button
                    aria-label={`Удалить фильтр по колонке ${parts.columnLabel}`}
                    className="inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-xs hover:bg-foreground/10 focus-visible:ring-1 focus-visible:ring-ring"
                    data-remove-filter={filter.field}
                    onClick={() => handleApplyFilter(filter.field, null)}
                    type="button"
                  >
                    <XIcon className="size-2.5" />
                  </button>
                </span>
              );
            })}
          </div>
          <button
            className="shrink-0 cursor-pointer rounded-sm px-1.5 py-0.5 text-2xs text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-slot="dataset-filters-clear-all"
            onClick={handleClearAllFilters}
            type="button"
          >
            Сбросить все
          </button>
        </div>
      ) : null}

      {/* Main Content */}
      {activeTab === "groupby" ? (
        <DataExplorerGroupByTab
          client={client}
          columns={rawColumns}
          datasetId={datasetId}
          filters={filters}
          key={datasetId}
          onDrillDown={handleDrillDownFromGroupBy}
          surface={surface}
          totalRows={totalRows}
          workspaceId={workspaceId}
          workspaceRoot={workspaceRoot}
        />
      ) : activeTab === "plan" ? (
        <DataExplorerPlanTab
          activeFilters={filters}
          activeSort={sort}
          meta={meta}
          pageLimit={limit}
          surface={surface}
        />
      ) : (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* 2px progress track during initial load or refetch (no infinite animation) */}
          {isInitialLoading || isRefetching ? (
            <div className="sap-progress-track z-20" data-slot="dataset-progress-track">
              <div
                className="sap-progress-fill"
                style={{ width: isInitialLoading ? "42%" : "76%" }}
              />
            </div>
          ) : null}

          {/* Inline persistent error banner (1px perimeter border, no thick left stripe) */}
          {error ? (
            <div className="shrink-0 p-3" data-slot="dataset-error-banner">
              <SapAlert
                action={
                  <SapButton
                    data-slot="dataset-error-retry"
                    onClick={() => setReloadNonce((n) => n + 1)}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden className="size-3" />
                    <span>Повторить</span>
                  </SapButton>
                }
                onDismiss={
                  rows.length > 0 ? () => setDismissedErrorKey(currentErrorKey) : undefined
                }
                title={
                  envRaw
                    ? `Ошибка чтения данных из ${envInfo.label}`
                    : "Ошибка чтения данных выборки"
                }
                tone="danger"
              >
                {error}
              </SapAlert>
            </div>
          ) : null}

          {isInitialLoading ? (
            /* Proportional loading skeleton matching visible columns without infinite animation */
            <div
              aria-busy="true"
              aria-label="Загрузка выборки"
              className="flex min-h-0 flex-1 flex-col divide-y divide-border/50 overflow-hidden"
              data-slot="dataset-loading-skeleton"
              role="status"
            >
              {Array.from({ length: skeletonRowCount }, (_, rowIdx) => (
                <div
                  className="grid items-center gap-3 px-3 py-2.5"
                  key={rowIdx}
                  style={{
                    gridTemplateColumns: `repeat(${skeletonColCount}, minmax(0, 1fr))`,
                  }}
                >
                  {Array.from({ length: skeletonColCount }, (_, colIdx) => (
                    <div
                      className={cn(
                        "h-3 rounded-sm bg-muted/70",
                        (rowIdx + colIdx) % 3 === 0
                          ? "w-4/5"
                          : (rowIdx + colIdx) % 3 === 1
                            ? "w-3/5"
                            : "w-11/12",
                      )}
                      key={colIdx}
                    />
                  ))}
                </div>
              ))}
            </div>
          ) : rows.length === 0 && !error ? (
            /* Empty state */
            <div
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center"
              data-slot="dataset-empty-state"
            >
              {filters.length > 0 ? (
                <>
                  <FilterIcon aria-hidden className="size-5 text-muted-foreground/75" />
                  <div className="font-medium text-foreground text-xs">
                    Нет строк по заданным фильтрам
                  </div>
                  <p className="max-w-xs text-2xs text-muted-foreground">
                    Измените условия или сбросьте активные фильтры, чтобы увидеть все{" "}
                    {formatGroupedInteger(totalRows)} строк.
                  </p>
                  <SapButton
                    data-slot="dataset-empty-reset-filters"
                    onClick={handleClearAllFilters}
                    size="xs"
                    variant="accent"
                  >
                    Сбросить фильтры
                  </SapButton>
                </>
              ) : (
                <>
                  <DatabaseIcon aria-hidden className="size-5 text-muted-foreground/75" />
                  <div className="font-medium text-foreground text-xs">Нет строк в выборке</div>
                  <p className="max-w-xs text-2xs text-muted-foreground">
                    Запрос не вернул записей для отображения.
                  </p>
                </>
              )}
            </div>
          ) : rows.length > 0 ? (
            <DataExplorerGrid
              client={client}
              datasetId={datasetId}
              filters={filters}
              onApplyFilter={handleApplyFilter}
              onOpenFilterColumnChange={setOpenFilterColumn}
              onQuickCellFilter={handleQuickCellFilter}
              onReorderColumns={handleReorderColumns}
              onToggleSort={handleToggleSort}
              openFilterColumn={openFilterColumn}
              orderedColumnNames={orderedColumnNames}
              rows={rows}
              sort={sort}
              surface={surface}
              visibleColumns={visibleColumns}
              workspaceId={workspaceId}
              workspaceRoot={workspaceRoot}
            />
          ) : (
            <div className="min-h-0 flex-1" />
          )}

          {/* Footer status bar */}
          <div
            className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 text-2xs text-muted-foreground tabular-nums"
            data-slot="dataset-footer"
          >
            <div className="flex min-w-0 items-center gap-2">
              {isInitialLoading ? (
                <span className="truncate">
                  Загрузка выборки
                  {planTableNames.length > 0 ? ` ${planTableNames.join(" → ")}` : ""}…
                </span>
              ) : (
                <>
                  <span className="truncate" data-slot="dataset-row-stats">
                    {surface === "fullscreen" ? "Показано " : ""}
                    {hasMorePages
                      ? `${formatGroupedInteger(currentPageStart)}–${formatGroupedInteger(currentPageEnd)} из ${formatGroupedInteger(totalFiltered)}`
                      : `${formatGroupedInteger(totalFiltered)} из ${formatGroupedInteger(totalRows)}`}{" "}
                    строк
                  </span>
                  {surface === "fullscreen" && (meta?.truncated || totalFiltered > limit) ? (
                    <span className="shrink-0 rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-3xs">
                      Лимит выборки {formatGroupedInteger(limit)}
                    </span>
                  ) : null}
                </>
              )}
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              {hasMorePages && !isInitialLoading ? (
                <div className="flex items-center gap-0.5" data-slot="dataset-pagination">
                  <SapIconButton
                    disabled={!canPrevPage || pageLoading}
                    icon={ChevronLeftIcon}
                    label="Предыдущая страница"
                    onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
                    size="icon-xs"
                    variant="ghost"
                  />
                  <SapIconButton
                    disabled={!canNextPage || pageLoading}
                    icon={ChevronRightIcon}
                    label="Следующая страница"
                    onClick={() => setOffset((prev) => prev + limit)}
                    size="icon-xs"
                    variant="ghost"
                  />
                </div>
              ) : null}

              {surface === "fullscreen" && sort ? (
                <span className="font-mono text-3xs text-muted-foreground">
                  Сортировка:{" "}
                  {columnMap.get(sort.column)
                    ? resolveColumnLabel(columnMap.get(sort.column)!)
                    : sort.column}{" "}
                  {sort.dir === "asc" ? "↑" : "↓"}
                </span>
              ) : surface === "panel" && filters.length > 0 ? (
                <span className="rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-3xs">
                  {filters.length} {pluralizeFiltersRu(filters.length)}
                </span>
              ) : surface === "card" && (meta?.truncated || totalRows > rows.length) ? (
                <span className="rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-3xs">
                  Показаны первые {formatGroupedInteger(limit)}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
