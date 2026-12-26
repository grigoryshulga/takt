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
import { Fragment, useMemo, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapTabs, type SapTabItem } from "../core/ui/SapTabs";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { useSapHost } from "../host/SapHostContext";
import { pluralizeRu } from "../table/ColumnsPopover";
import { SapDataGrid, type SapDataGridColumn } from "../table/TableGrids";
import { DataExplorerColumnsPopover, DataExplorerFilterPopover } from "./DataExplorerPopovers";
import {
  DataExplorerEnvBadge,
  DataExplorerGroupByTab,
  DataExplorerPlanTab,
} from "./DataExplorerSubTabs";
import type {
  SapDataExplorerColumnPrefs,
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDataExplorerTab,
  SapDatasetColumnSchema,
  SapDatasetExportFormat,
  SapDatasetFilter,
  SapDatasetMetadata,
  SapDatasetPageResult,
} from "./types";
import {
  applyColumnPrefs,
  buildPlanTableNames,
  clearDatasetColumnPrefs,
  findEmptyColumnNames,
  formatCellValue,
  formatFilterChipParts,
  formatGroupedInteger,
  isCellValueEmpty,
  isMonospaceColumn,
  isNumericColumn,
  normalizeCanonicalDatasetEnv,
  readDatasetColumnPrefs,
  reconcileColumnPrefs,
  reorderColumnList,
  resolveColumnLabel,
  triggerExportDownload,
  upsertColumnFilter,
  useDatasetRpc,
  writeDatasetColumnPrefs,
} from "./utils";

type Opt<T> = T | undefined;
export interface SapDataExplorerProps {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: Opt<string | null>;
  readonly workspaceRoot?: Opt<string>;
  readonly surface?: Opt<SapDataExplorerSurface>;
  readonly initialMeta?: Opt<SapDatasetMetadata | null>;
  readonly initialPage?: Opt<SapDatasetPageResult | null>;
  readonly initialTab?: Opt<SapDataExplorerTab>;
  readonly pageSize?: Opt<number>;
  readonly onOpenInPanel?: Opt<(datasetId: string, title?: string) => void>;
  readonly onOpenFullscreen?: Opt<() => void>;
  readonly onClose?: Opt<() => void>;
  readonly className?: Opt<string>;
}

const DEFAULT_LIMIT: Readonly<Record<SapDataExplorerSurface, number>> = {
  card: 50,
  panel: 100,
  fullscreen: 128,
};
const TABS: readonly SapTabItem[] = [
  { id: "data", label: "Данные" },
  { id: "groupby", label: "Group by" },
  { id: "plan", label: "План" },
];
const CX = {
  root: "sap-panel-surface flex min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground",
  tb: "flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-border/60 px-2.5 py-1.5",
  route:
    "inline-flex h-5 max-w-44 shrink-0 items-center gap-1 overflow-hidden rounded-sm border border-border/60 bg-muted/45 px-1.5 font-mono text-3xs text-foreground",
  chipsBar:
    "flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/15 px-2.5 py-1.5",
  chip: "inline-flex h-6 max-w-full items-center gap-1 rounded-sm border border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)] px-1.5 text-2xs text-[var(--sap-env-dev-fg)]",
  foot: "flex h-8 shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 text-2xs text-muted-foreground tabular-nums",
  pill: "rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-3xs",
};

const defaultColW = (col: SapDatasetColumnSchema, full: boolean) =>
  isNumericColumn(col) || col.sapType?.trim().toUpperCase() === "DATS"
    ? full
      ? 128
      : 108
    : col.length > 0 && col.length <= 6
      ? full
        ? 96
        : 82
      : col.length > 24
        ? full
          ? 230
          : 168
        : full
          ? 140
          : 116;

export function SapDataExplorer(p: SapDataExplorerProps) {
  const {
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
  } = p;
  const { controls, toast } = useSapHost();
  const limit = pageSize ?? DEFAULT_LIMIT[surface];
  const [tab, setTab] = useState<SapDataExplorerTab>(initialTab);
  const [nonce, setNonce] = useState(0);
  const [dismissedErr, setDismissedErr] = useState("");
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState<SapDataExplorerSort | null>(null);
  const [filters, setFilters] = useState<readonly SapDatasetFilter[]>([]);
  const [openFilter, setOpenFilter] = useState<string | null>(null);
  const [colsOpen, setColsOpen] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [prefsMap, setPrefsMap] = useState<
    Readonly<Record<string, SapDataExplorerColumnPrefs | null>>
  >(() => ({ [datasetId]: readDatasetColumnPrefs(datasetId) }));

  const scope = {
    datasetId,
    ...(workspaceId ? { workspaceId } : {}),
    ...(workspaceRoot ? { workspaceRoot } : {}),
  };
  const metaKey = datasetId
    ? `${datasetId}|${workspaceId ?? ""}|${workspaceRoot ?? ""}|${nonce}`
    : "";
  const needsMeta = Boolean(metaKey) && !(initialMeta !== null && nonce === 0);
  const metaRpc = useDatasetRpc(client, "sap.dataset.meta", scope, {
    enabled: needsMeta,
    key: metaKey,
    fallbackError: "Не удалось загрузить метаданные выборки.",
    initialData: initialMeta,
    initialMatch: initialMeta !== null,
  });

  const pageKey = datasetId
    ? `${metaKey}|${offset}|${limit}|${sort?.column ?? ""}:${sort?.dir ?? ""}|${JSON.stringify(filters)}`
    : "";
  const initPageMatch =
    initialPage !== null && nonce === 0 && offset === 0 && sort === null && filters.length === 0;
  const needsPage = Boolean(pageKey) && !initPageMatch;
  const pageRpc = useDatasetRpc(
    client,
    "sap.dataset.page",
    {
      ...scope,
      offset,
      limit,
      ...(sort ? { sortBy: sort.column, sortDir: sort.dir } : {}),
      ...(filters.length ? { filters } : {}),
    },
    {
      enabled: needsPage,
      key: pageKey,
      fallbackError: "Не удалось загрузить строки выборки.",
      initialData: initialPage,
      initialMatch: initPageMatch,
    },
  );

  const meta = needsMeta
    ? metaRpc.data?.datasetId === datasetId
      ? metaRpc.data
      : initialMeta
    : initialMeta;
  const page = needsPage
    ? pageRpc.data?.datasetId === datasetId
      ? pageRpc.data
      : initialPage
    : initialPage;
  const rawErr = pageRpc.error ?? metaRpc.error;
  const errKey = `${metaKey}|${pageKey}`;
  const error = rawErr && dismissedErr !== errKey ? rawErr : null;
  const prefs =
    datasetId in prefsMap ? (prefsMap[datasetId] ?? null) : readDatasetColumnPrefs(datasetId);

  const rawCols = useMemo(
    () => (meta?.schema?.length ? meta.schema : page?.columns?.length ? page.columns : []),
    [meta, page],
  );
  const { orderedColumns, visibleColumns, hiddenSet } = useMemo(
    () => applyColumnPrefs(rawCols, prefs),
    [prefs, rawCols],
  );
  const colMap = useMemo(() => new Map(rawCols.map((c) => [c.name, c])), [rawCols]);
  const rows = page?.rows ?? [];
  const totalRows = page?.totalRows ?? meta?.rowCount ?? 0;
  const totalFiltered = page?.totalFiltered ?? totalRows;
  const emptyCols = useMemo(() => findEmptyColumnNames(rawCols, rows), [rawCols, rows]);

  const savePrefs = (next: SapDataExplorerColumnPrefs) => {
    const rec = reconcileColumnPrefs(rawCols, next);
    setPrefsMap((prev) => ({ ...prev, [datasetId]: rec }));
    writeDatasetColumnPrefs(datasetId, rec);
  };

  const doExport = async (format: SapDatasetExportFormat) => {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await client.request("sap.dataset.export", {
        ...scope,
        format,
        ...(filters.length ? { filters } : {}),
        ...(sort ? { sortBy: sort.column, sortDir: sort.dir } : {}),
        columns: visibleColumns.map((c) => c.name),
        useLabels: true,
      });
      triggerExportDownload(res);
      toast.add({
        type: "success",
        title: `Экспорт ${format.toUpperCase()} готов`,
        description: `${res.filename} (${formatGroupedInteger(res.rowCount)} строк)`,
      });
    } catch (e) {
      toast.add({
        type: "error",
        title: "Не удалось экспортировать данные",
        description: e instanceof Error && e.message ? e.message : "Повторите экспорт позже.",
      });
    } finally {
      setExporting(false);
    }
  };

  const isFull = surface === "fullscreen";
  const fltMap = useMemo(() => new Map(filters.map((f) => [f.field, f])), [filters]);
  const pkCol =
    visibleColumns.find((c) => c.key && c.name.toUpperCase() !== "MANDT")?.name ??
    visibleColumns[0]?.name ??
    null;
  const orderedNames = useMemo(() => orderedColumns.map((c) => c.name), [orderedColumns]);

  const gridCols = useMemo<readonly SapDataGridColumn<Readonly<Record<string, unknown>>>[]>(
    () =>
      visibleColumns.map((col) => {
        const lbl = resolveColumnLabel(col),
          af = fltMap.get(col.name),
          isNum = isNumericColumn(col);
        const tip = (
          <span className="inline-flex items-center gap-2">
            <span className="font-medium">{lbl}</span>
            <span className="font-mono text-2xs text-[var(--sap-env-dev-fg)]">{col.name}</span>
          </span>
        );
        const fltBtn = (
          <button
            aria-label={`Фильтр по колонке ${lbl}`}
            className={cn(
              "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none",
              af
                ? "text-[var(--sap-env-dev-fg)]"
                : "text-muted-foreground/55 hover:text-foreground",
            )}
            data-filter-active={af ? "true" : undefined}
            data-filter-trigger={col.name}
            data-slot="dataset-th-filter"
            type="button"
          >
            <FilterIcon className="size-3" />
          </button>
        );
        return {
          id: col.name,
          label: lbl,
          width: defaultColW(col, isFull),
          minWidth: 64,
          align: isNum ? "right" : "left",
          mono: isMonospaceColumn(col),
          filtered: Boolean(af),
          sortable: true,
          cellClassName:
            col.name === pkCol ? "font-medium text-[var(--sap-env-dev-fg)]" : "text-foreground",
          renderHeader: (sortBtn) => (
            <controls.Tooltip delay={200} label={tip} side="bottom">
              <span>{sortBtn}</span>
            </controls.Tooltip>
          ),
          headerExtra: (
            <DataExplorerFilterPopover
              activeFilter={af}
              allFilters={filters}
              client={client}
              column={col}
              datasetId={datasetId}
              onApply={(n) => {
                setOffset(0);
                setFilters((prev) => upsertColumnFilter(prev, n, col.name));
              }}
              onOpenChange={(o) => setOpenFilter(o ? col.name : null)}
              open={openFilter === col.name}
              trigger={fltBtn}
              workspaceId={workspaceId}
              workspaceRoot={workspaceRoot}
            />
          ),
          cellRaw: (row) => row[col.name],
          cellText: (row) => formatCellValue(row[col.name], col),
          renderCell: (row) => formatCellValue(row[col.name], col),
        };
      }),
    [
      client,
      controls,
      datasetId,
      filters,
      fltMap,
      isFull,
      openFilter,
      pkCol,
      visibleColumns,
      workspaceId,
      workspaceRoot,
    ],
  );

  const planTables = useMemo(() => buildPlanTableNames(meta, page?.table), [meta, page?.table]);
  const envRaw = meta?.env ?? page?.env ?? "";
  const displayTitle =
    meta?.title?.trim() ||
    page?.title?.trim() ||
    (planTables.length ? planTables.join(" → ") : "Обозреватель данных");
  const isInitLoad = (metaRpc.loading || pageRpc.loading) && rows.length === 0 && !error;
  const hasMore = totalFiltered > limit;
  const skelCols = Math.min(Math.max(visibleColumns.length || 4, 3), isFull ? 7 : 4);
  const routeBadge = planTables.length ? (
    <SapTooltip label={planTables.join(" → ")}>
      <span className={CX.route} data-slot="dataset-route-pill">
        {planTables.map((t, i) => (
          <Fragment key={t}>
            {i > 0 && (
              <span aria-hidden className="text-muted-foreground">
                →
              </span>
            )}
            <span className="truncate">{t}</span>
          </Fragment>
        ))}
      </span>
    </SapTooltip>
  ) : null;
  const exportItems = (["csv", "tsv", "json", "xlsx"] as const).map((fmt) => ({
    id: fmt,
    label: fmt === "xlsx" ? "Excel (.xlsx)" : `${fmt.toUpperCase()} (.${fmt})`,
    onSelect: () => void doExport(fmt),
  }));

  return (
    <div
      className={cn(
        CX.root,
        surface === "card" && "max-h-[420px] rounded-xl border border-border/60",
        surface === "panel" && "h-full",
        isFull && "h-full rounded-xl border border-border/60",
        className,
      )}
      data-dataset-id={datasetId}
      data-slot="sap-data-explorer"
      data-surface={surface}
    >
      <div className={CX.tb} data-slot="dataset-toolbar">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {isFull && (
            <>
              <div className="flex min-w-0 items-center gap-2 pr-1">
                <Table2Icon aria-hidden className="size-4 shrink-0 text-[var(--sap-obj-tabl)]" />
                <span className="truncate font-medium text-foreground text-xs">
                  Обозреватель данных
                </span>
              </div>
              {routeBadge}
              {envRaw && <DataExplorerEnvBadge env={envRaw} />}
            </>
          )}
          <SapTabs
            ariaLabel="Разделы обозревателя данных"
            className="shrink-0"
            dataSlot="dataset-tabs"
            items={TABS}
            onValueChange={(v) => setTab(v as SapDataExplorerTab)}
            selectionMode="toggle"
            value={tab}
          />
          {!isFull && (
            <>
              {routeBadge}
              {surface === "card" && envRaw && <DataExplorerEnvBadge env={envRaw} />}
            </>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {rawCols.length > 0 && (
            <DataExplorerColumnsPopover
              compact={!isFull}
              emptyColumnNames={emptyCols}
              hiddenSet={hiddenSet}
              onHideEmpty={() => {
                if (!emptyCols.length) return;
                const cur = reconcileColumnPrefs(rawCols, prefs),
                  hid = new Set(cur.hiddenCols);
                for (const n of emptyCols)
                  if (cur.orderedCols.some((c) => c !== n && !hid.has(c))) hid.add(n);
                savePrefs({
                  orderedCols: cur.orderedCols,
                  hiddenCols: cur.orderedCols.filter((c) => hid.has(c)),
                });
              }}
              onOpenChange={setColsOpen}
              onReset={() => {
                clearDatasetColumnPrefs(datasetId);
                setPrefsMap((prev) => ({
                  ...prev,
                  [datasetId]: reconcileColumnPrefs(rawCols, null),
                }));
              }}
              onShowAll={() =>
                savePrefs({
                  orderedCols: reconcileColumnPrefs(rawCols, prefs).orderedCols,
                  hiddenCols: [],
                })
              }
              onToggleColumn={(name, vis) => {
                const cur = reconcileColumnPrefs(rawCols, prefs),
                  hid = new Set(cur.hiddenCols);
                if (vis) hid.delete(name);
                else if (cur.orderedCols.some((c) => c !== name && !hid.has(c))) hid.add(name);
                else return;
                savePrefs({
                  orderedCols: cur.orderedCols,
                  hiddenCols: cur.orderedCols.filter((c) => hid.has(c)),
                });
              }}
              open={colsOpen}
              orderedColumns={orderedColumns}
            />
          )}
          <controls.DropdownMenu
            align="end"
            data-slot="dataset-export-menu"
            items={exportItems}
            trigger={
              surface === "panel" ? (
                <SapIconButton
                  disabled={exporting || isInitLoad}
                  icon={DownloadIcon}
                  label="Экспорт данных"
                  size="icon-xs"
                  variant="outline"
                />
              ) : (
                <SapButton
                  className="h-7 gap-1 px-2 text-xs"
                  data-slot="dataset-export-trigger"
                  disabled={exporting || isInitLoad}
                  size="xs"
                  variant="outline"
                >
                  <DownloadIcon aria-hidden className="size-3.5 text-muted-foreground" />
                  <span>Экспорт</span>
                </SapButton>
              )
            }
          />
          {surface === "card" && onOpenInPanel && (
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
          )}
          {surface === "card" && onOpenFullscreen && (
            <SapIconButton
              data-slot="dataset-open-fullscreen"
              icon={Maximize2Icon}
              label="На весь экран"
              onClick={onOpenFullscreen}
              size="icon-xs"
              variant="outline"
            />
          )}
          {isFull && onClose && (
            <SapIconButton
              data-slot="dataset-close-fullscreen"
              icon={XIcon}
              label="Закрыть"
              onClick={onClose}
              size="icon-xs"
              variant="outline"
            />
          )}
        </div>
      </div>

      {tab === "data" && filters.length > 0 && (
        <div className={CX.chipsBar} data-slot="dataset-filter-chips">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {filters.map((f) => {
              const fp = formatFilterChipParts(f, colMap.get(f.field));
              return (
                <span className={CX.chip} data-filter-chip={f.field} key={f.field}>
                  <button
                    className="inline-flex min-w-0 cursor-pointer items-center gap-1 truncate text-left outline-none"
                    onClick={() => setOpenFilter(f.field)}
                    type="button"
                  >
                    <span className="truncate font-medium">{fp.columnLabel}</span>
                    <span className="font-mono text-3xs opacity-85">{fp.operatorLabel}</span>
                    {fp.valueLabel && <span className="truncate font-mono">{fp.valueLabel}</span>}
                  </button>
                  <button
                    aria-label={`Удалить фильтр ${fp.columnLabel}`}
                    className="inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-xs hover:bg-foreground/10"
                    data-remove-filter={f.field}
                    onClick={() => {
                      setOffset(0);
                      setFilters((cur) => upsertColumnFilter(cur, null, f.field));
                    }}
                    type="button"
                  >
                    <XIcon className="size-2.5" />
                  </button>
                </span>
              );
            })}
          </div>
          <button
            className="shrink-0 cursor-pointer rounded-sm px-1.5 py-0.5 text-2xs text-muted-foreground hover:bg-accent/60 hover:text-foreground"
            data-slot="dataset-filters-clear-all"
            onClick={() => {
              setOffset(0);
              setFilters([]);
            }}
            type="button"
          >
            Сбросить все
          </button>
        </div>
      )}

      {tab === "groupby" ? (
        <DataExplorerGroupByTab
          client={client}
          columns={rawCols}
          datasetId={datasetId}
          filters={filters}
          key={datasetId}
          onDrillDown={(gf) => {
            setOffset(0);
            setFilters((prev) => gf.reduce((a, f) => upsertColumnFilter(a, f, f.field), prev));
            setTab("data");
          }}
          surface={surface}
          totalRows={totalRows}
          workspaceId={workspaceId}
          workspaceRoot={workspaceRoot}
        />
      ) : tab === "plan" ? (
        <DataExplorerPlanTab meta={meta} surface={surface} />
      ) : (
        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {(isInitLoad || (pageRpc.loading && rows.length > 0)) && (
            <div className="sap-progress-track z-20" data-slot="dataset-progress-track">
              <div className="sap-progress-fill" style={{ width: isInitLoad ? "42%" : "76%" }} />
            </div>
          )}
          {error && (
            <div className="shrink-0 p-3" data-slot="dataset-error-banner">
              <SapAlert
                action={
                  <SapButton
                    data-slot="dataset-error-retry"
                    onClick={() => setNonce((n) => n + 1)}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden className="size-3" />
                    <span>Повторить</span>
                  </SapButton>
                }
                onDismiss={rows.length ? () => setDismissedErr(errKey) : undefined}
                title={
                  envRaw
                    ? `Ошибка чтения данных из ${normalizeCanonicalDatasetEnv(envRaw).label}`
                    : "Ошибка чтения данных выборки"
                }
                tone="danger"
              >
                {error}
              </SapAlert>
            </div>
          )}
          {isInitLoad ? (
            <div
              aria-busy="true"
              aria-label="Загрузка выборки"
              className="flex min-h-0 flex-1 flex-col divide-y divide-border/50 overflow-hidden"
              data-slot="dataset-loading-skeleton"
              role="status"
            >
              {Array.from({ length: surface === "card" ? 4 : 6 }, (_, r) => (
                <div
                  className="grid items-center gap-3 px-3 py-2.5"
                  key={r}
                  style={{ gridTemplateColumns: `repeat(${skelCols}, minmax(0, 1fr))` }}
                >
                  {Array.from({ length: skelCols }, (_, c) => (
                    <div className="h-3 w-4/5 rounded-sm bg-muted/70" key={c} />
                  ))}
                </div>
              ))}
            </div>
          ) : rows.length === 0 && !error ? (
            <div
              className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2.5 px-6 py-8 text-center"
              data-slot="dataset-empty-state"
            >
              {filters.length ? (
                <>
                  <FilterIcon aria-hidden className="size-5 text-muted-foreground/75" />
                  <div className="font-medium text-foreground text-xs">
                    Нет строк по заданным фильтрам
                  </div>
                  <SapButton
                    data-slot="dataset-empty-reset-filters"
                    onClick={() => {
                      setOffset(0);
                      setFilters([]);
                    }}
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
                </>
              )}
            </div>
          ) : rows.length > 0 ? (
            <SapDataGrid
              columns={gridCols}
              draggableColumns
              onQuickCellFilter={(col, op, raw) => {
                setOffset(0);
                const next: SapDatasetFilter = isCellValueEmpty(raw)
                  ? { field: col, op: op === "eq" ? "is_empty" : "is_not_empty" }
                  : {
                      field: col,
                      op,
                      value:
                        typeof raw === "string" ||
                        typeof raw === "number" ||
                        typeof raw === "boolean"
                          ? raw
                          : String(raw),
                    };
                setFilters((prev) => upsertColumnFilter(prev, next, col));
              }}
              onReorderColumns={(src, dst) =>
                savePrefs({
                  orderedCols: reorderColumnList(orderedNames, src, dst, "before"),
                  hiddenCols: reconcileColumnPrefs(rawCols, prefs).hiddenCols,
                })
              }
              onSort={(col) => {
                setOffset(0);
                setSort((prev) =>
                  !prev || prev.column !== col
                    ? { column: col, dir: "asc" }
                    : prev.dir === "asc"
                      ? { column: col, dir: "desc" }
                      : null,
                );
              }}
              rowClassName={isFull ? "h-8" : "h-7.5"}
              rowKey={(row) =>
                visibleColumns
                  .slice(0, 3)
                  .map((c) => String(row[c.name] ?? ""))
                  .join("|") || "row"
              }
              rows={rows}
              rowSlot="dataset-grid-row"
              scrollSlot="dataset-grid-scroll"
              sort={sort}
              tableClassName={isFull ? "text-xs" : "text-2xs"}
              tableSlot="dataset-grid-table"
            />
          ) : (
            <div className="min-h-0 flex-1" />
          )}
          <div className={CX.foot} data-slot="dataset-footer">
            <span className="truncate" data-slot="dataset-row-stats">
              {isInitLoad
                ? "Загрузка выборки…"
                : hasMore
                  ? `${formatGroupedInteger(totalFiltered ? offset + 1 : 0)}–${formatGroupedInteger(Math.min(offset + rows.length, totalFiltered))} из ${formatGroupedInteger(totalFiltered)} строк`
                  : `${formatGroupedInteger(totalFiltered)} из ${formatGroupedInteger(totalRows)} строк`}
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              {hasMore && !isInitLoad && (
                <div className="flex items-center gap-0.5" data-slot="dataset-pagination">
                  <SapIconButton
                    disabled={offset <= 0 || pageRpc.loading}
                    icon={ChevronLeftIcon}
                    label="Предыдущая страница"
                    onClick={() => setOffset((prev) => Math.max(0, prev - limit))}
                    size="icon-xs"
                    variant="ghost"
                  />
                  <SapIconButton
                    disabled={offset + limit >= totalFiltered || pageRpc.loading}
                    icon={ChevronRightIcon}
                    label="Следующая страница"
                    onClick={() => setOffset((prev) => prev + limit)}
                    size="icon-xs"
                    variant="ghost"
                  />
                </div>
              )}
              {isFull && sort ? (
                <span className="font-mono text-3xs">
                  {colMap.get(sort.column)
                    ? resolveColumnLabel(colMap.get(sort.column)!)
                    : sort.column}{" "}
                  {sort.dir === "asc" ? "↑" : "↓"}
                </span>
              ) : surface === "panel" && filters.length > 0 ? (
                <span className={CX.pill}>
                  {filters.length} {pluralizeRu(filters.length, "фильтр", "фильтра", "фильтров")}
                </span>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
