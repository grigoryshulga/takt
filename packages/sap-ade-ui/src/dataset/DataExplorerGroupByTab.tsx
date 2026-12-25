import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  PlusIcon,
  RefreshCwIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapSelect, type SapSelectOption } from "../core/ui/SapSelect";
import { cn } from "../core/ui/cn";
import type {
  SapDataExplorerMetricDraft,
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDatasetAggregateOp,
  SapDatasetAggregateResult,
  SapDatasetColumnSchema,
  SapDatasetFilter,
} from "./types";
import {
  formatCellValue,
  formatGroupedInteger,
  formatGroupedNumber,
  formatMetricColumnHeader,
  formatMetricOpBadge,
  isCellValueEmpty,
  isNumericColumn,
  metricDraftToWire,
  resolveColumnLabel,
} from "./utils";

export interface DataExplorerGroupByTabProps {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly surface: SapDataExplorerSurface;
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly totalRows: number;
  readonly filters: readonly SapDatasetFilter[];
  readonly globalSearch?: string | undefined;
  readonly onDrillDown: (groupFilters: readonly SapDatasetFilter[]) => void;
}

const METRIC_OP_OPTIONS: readonly SapSelectOption[] = [
  { value: "count", label: "COUNT(*)" },
  { value: "sum", label: "SUM" },
  { value: "avg", label: "AVG" },
  { value: "min", label: "MIN" },
  { value: "max", label: "MAX" },
  { value: "count_distinct", label: "COUNT DISTINCT" },
];

function pluralizeRu(count: number, one: string, few: string, many: string): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return many;
  if (mod10 === 1) return one;
  if (mod10 >= 2 && mod10 <= 4) return few;
  return many;
}

function initialGroupByColumns(columns: readonly SapDatasetColumnSchema[]): readonly string[] {
  const nonMandt = columns.filter((col) => col.name.toUpperCase() !== "MANDT");
  const candidate =
    nonMandt.find((col) => !col.key && !isNumericColumn(col)) ??
    nonMandt.find((col) => !isNumericColumn(col)) ??
    nonMandt[0];
  return candidate ? [candidate.name] : [];
}

function initialMetrics(
  columns: readonly SapDatasetColumnSchema[],
): readonly SapDataExplorerMetricDraft[] {
  const drafts: SapDataExplorerMetricDraft[] = [
    { id: "metric-count", op: "count", alias: "count_all" },
  ];
  const numericCol = columns.find(
    (col) => col.name.toUpperCase() !== "MANDT" && isNumericColumn(col),
  );
  if (numericCol) {
    drafts.push({
      id: "metric-sum",
      op: "sum",
      field: numericCol.name,
      alias: `sum_${numericCol.name.toLowerCase()}`,
    });
  }
  return drafts;
}

export function DataExplorerGroupByTab({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  surface,
  columns,
  totalRows,
  filters,
  globalSearch,
  onDrillDown,
}: DataExplorerGroupByTabProps) {
  const hasMandt = useMemo(
    () => columns.some((col) => col.name.toUpperCase() === "MANDT"),
    [columns],
  );
  const [hideMandt, setHideMandt] = useState(true);
  const [groupByCols, setGroupByCols] = useState<readonly string[]>(() =>
    initialGroupByColumns(columns),
  );
  const [metrics, setMetrics] = useState<readonly SapDataExplorerMetricDraft[]>(() =>
    initialMetrics(columns),
  );
  const [colSearch, setColSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [aggSort, setAggSort] = useState<SapDataExplorerSort | null>(null);
  const [aggState, setAggState] = useState<{
    readonly key: string;
    readonly result: SapDatasetAggregateResult | null;
    readonly error: string | null;
  }>({ key: "", result: null, error: null });
  const [reloadNonce, setReloadNonce] = useState(0);
  const nextMetricIdRef = useRef(1);
  const requestSeqRef = useRef(0);
  const pickerRef = useRef<HTMLDivElement | null>(null);

  const columnMap = useMemo(() => new Map(columns.map((col) => [col.name, col])), [columns]);

  // Close column picker dropdown on outside click.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes searchable group-by column dropdown on outside pointerdown
  useEffect(() => {
    if (!pickerOpen) return;
    const handleOutside = (event: PointerEvent) => {
      if (pickerRef.current?.contains(event.target as Node)) return;
      setPickerOpen(false);
    };
    window.addEventListener("pointerdown", handleOutside);
    return () => window.removeEventListener("pointerdown", handleOutside);
  }, [pickerOpen]);

  const searchableColumns = useMemo(() => {
    const query = colSearch.trim().toLowerCase();
    return columns.filter((col) => {
      if (hideMandt && col.name.toUpperCase() === "MANDT" && !query.includes("mandt")) {
        return false;
      }
      if (groupByCols.includes(col.name)) return false;
      if (!query) return true;
      const human = resolveColumnLabel(col).toLowerCase();
      const desc = (col.description ?? "").toLowerCase();
      return (
        human.includes(query) || desc.includes(query) || col.name.toLowerCase().includes(query)
      );
    });
  }, [colSearch, columns, groupByCols, hideMandt]);

  const metricFieldOptions = useMemo<readonly SapSelectOption[]>(() => {
    const eligible = columns.filter((col) => !hideMandt || col.name.toUpperCase() !== "MANDT");
    const numericFirst = [
      ...eligible.filter((col) => isNumericColumn(col)),
      ...eligible.filter((col) => !isNumericColumn(col)),
    ];
    return numericFirst.map((col) => {
      const label = resolveColumnLabel(col);
      return {
        value: col.name,
        label: label === col.name ? col.name : `${label} (${col.name})`,
      };
    });
  }, [columns, hideMandt]);

  const wireMetrics = useMemo(() => metrics.map(metricDraftToWire), [metrics]);

  const validOutputColumns = useMemo(() => {
    const set = new Set<string>(groupByCols);
    for (const metric of wireMetrics) {
      if (metric.alias) set.add(metric.alias);
    }
    return set;
  }, [groupByCols, wireMetrics]);

  const effectiveSort = aggSort && validOutputColumns.has(aggSort.column) ? aggSort : null;

  const aggRequestKey =
    datasetId && wireMetrics.length > 0
      ? `${datasetId}|${reloadNonce}|${JSON.stringify(groupByCols)}|${JSON.stringify(wireMetrics)}|${JSON.stringify(filters)}|${globalSearch ?? ""}|${effectiveSort?.column ?? ""}:${effectiveSort?.dir ?? ""}`
      : "";

  // Instant reactive aggregation via sap.dataset.aggregate.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recalculates grouped metrics via sap.dataset.aggregate whenever groupBy, metrics, filters, or sort changes
  useEffect(() => {
    if (!aggRequestKey) return;
    const controller = new AbortController();
    const seq = (requestSeqRef.current += 1);
    const activeKey = aggRequestKey;

    void client
      .request(
        "sap.dataset.aggregate",
        {
          datasetId,
          ...(workspaceId ? { workspaceId } : {}),
          ...(workspaceRoot ? { workspaceRoot } : {}),
          ...(groupByCols.length > 0 ? { groupBy: groupByCols } : {}),
          metrics: wireMetrics,
          ...(filters.length > 0 ? { filters } : {}),
          ...(globalSearch?.trim() ? { search: globalSearch.trim() } : {}),
          ...(effectiveSort ? { sortBy: effectiveSort.column, sortDir: effectiveSort.dir } : {}),
          limit: 500,
        },
        { signal: controller.signal },
      )
      .then((res) => {
        if (controller.signal.aborted || requestSeqRef.current !== seq) return;
        setAggState({ key: activeKey, result: res, error: null });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted || requestSeqRef.current !== seq) return;
        setAggState((prev) => ({
          ...prev,
          key: activeKey,
          error:
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось рассчитать группировку.",
        }));
      });

    return () => controller.abort();
  }, [
    aggRequestKey,
    client,
    datasetId,
    effectiveSort,
    filters,
    globalSearch,
    groupByCols,
    wireMetrics,
    workspaceId,
    workspaceRoot,
  ]);

  const result = aggState.result;
  const error = aggState.error;
  const loading = Boolean(aggRequestKey) && aggState.key !== aggRequestKey;

  const addGroupByColumn = (columnName: string) => {
    if (groupByCols.includes(columnName)) return;
    setGroupByCols((prev) => [...prev, columnName]);
    setColSearch("");
    setPickerOpen(false);
    setAggSort(null);
  };

  const removeGroupByColumn = (columnName: string) => {
    setGroupByCols((prev) => prev.filter((item) => item !== columnName));
    setAggSort(null);
  };

  const addMetric = () => {
    const usedFields = new Set(metrics.map((m) => `${m.op}:${m.field ?? ""}`));
    const defaultField =
      metricFieldOptions.find((opt) => !usedFields.has(`sum:${opt.value}`))?.value ??
      metricFieldOptions[0]?.value ??
      columns[0]?.name;
    const defaultOp: SapDatasetAggregateOp =
      defaultField && isNumericColumn(columnMap.get(defaultField)) ? "sum" : "count_distinct";
    const id = `metric-custom-${nextMetricIdRef.current++}`;
    setMetrics((prev) => [
      ...prev,
      {
        id,
        op: defaultOp,
        ...(defaultField ? { field: defaultField } : {}),
      },
    ]);
    setAggSort(null);
  };

  const updateMetricOp = (id: string, nextOp: SapDatasetAggregateOp) => {
    setMetrics((prev) =>
      prev.map((metric) => {
        if (metric.id !== id) return metric;
        if (nextOp === "count") {
          return { id: metric.id, op: "count", alias: "count_all" };
        }
        const fallbackField = metric.field ?? metricFieldOptions[0]?.value ?? columns[0]?.name;
        return {
          id: metric.id,
          op: nextOp,
          ...(fallbackField ? { field: fallbackField } : {}),
        };
      }),
    );
    setAggSort(null);
  };

  const updateMetricField = (id: string, nextField: string) => {
    setMetrics((prev) =>
      prev.map((metric) =>
        metric.id === id ? { id: metric.id, op: metric.op, field: nextField } : metric,
      ),
    );
    setAggSort(null);
  };

  const removeMetric = (id: string) => {
    if (metrics.length <= 1) return;
    setMetrics((prev) => prev.filter((metric) => metric.id !== id));
    setAggSort(null);
  };

  const handleToggleSort = (columnKey: string) => {
    setAggSort((prev) => {
      if (!prev || prev.column !== columnKey) return { column: columnKey, dir: "desc" };
      if (prev.dir === "desc") return { column: columnKey, dir: "asc" };
      return null;
    });
  };

  const handleRowDrillDown = (row: Readonly<Record<string, unknown>>) => {
    if (groupByCols.length === 0) return;
    const drillFilters: SapDatasetFilter[] = groupByCols.map((colName) => {
      const value = row[colName];
      if (isCellValueEmpty(value)) {
        return { field: colName, op: "is_empty" };
      }
      return {
        field: colName,
        op: "eq",
        value:
          typeof value === "string" || typeof value === "number" || typeof value === "boolean"
            ? value
            : String(value),
      };
    });
    onDrillDown(drillFilters);
  };

  const metricByAlias = useMemo(() => {
    const map = new Map<string, SapDataExplorerMetricDraft>();
    metrics.forEach((draft, idx) => {
      const alias = wireMetrics[idx]?.alias;
      if (alias) map.set(alias, draft);
    });
    return map;
  }, [metrics, wireMetrics]);

  const resultColumns = useMemo(() => {
    if (result && result.columns.length > 0) return result.columns;
    return [...groupByCols, ...wireMetrics.map((m) => m.alias ?? m.op)];
  }, [groupByCols, result, wireMetrics]);

  const keyedGroups = useMemo(() => {
    const seen = new Map<string, number>();
    return (result?.groups ?? []).map((row) => {
      const base =
        (groupByCols.length > 0 ? groupByCols : resultColumns)
          .map((key) => String(row[key] ?? ""))
          .join("\u001f") || "group";
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { key: `${base}#${count}`, row };
    });
  }, [groupByCols, result?.groups, resultColumns]);

  const visibleColCount = hideMandt
    ? columns.filter((col) => col.name.toUpperCase() !== "MANDT").length
    : columns.length;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      data-slot="dataset-groupby-tab"
    >
      {/* Builder section */}
      <div
        className={cn(
          "flex shrink-0 flex-col gap-2.5 border-b border-border/60 p-3",
          surface === "fullscreen" && "grid grid-cols-2 gap-4",
        )}
      >
        {/* Group by column multi-picker */}
        <div className="flex min-w-0 flex-col gap-1.5" ref={pickerRef}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-2xs text-foreground">Группировать по</span>
            <div className="flex items-center gap-1.5">
              <span
                className="rounded-sm border border-border/60 bg-muted/50 px-1.5 py-0.5 text-3xs text-muted-foreground tabular-nums"
                data-slot="groupby-columns-count"
              >
                {visibleColCount} {pluralizeRu(visibleColCount, "колонка", "колонки", "колонок")}
              </span>
              {hasMandt ? (
                <button
                  className={cn(
                    "cursor-pointer rounded-sm border px-1.5 py-0.5 font-mono text-3xs transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    hideMandt
                      ? "border-border/60 bg-muted/40 text-muted-foreground hover:text-foreground"
                      : "border-[var(--sap-env-dev)] bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
                  )}
                  data-slot="groupby-mandt-toggle"
                  onClick={() => setHideMandt((prev) => !prev)}
                  type="button"
                >
                  {hideMandt ? "MANDT скрыт" : "MANDT включён"}
                </button>
              ) : null}
            </div>
          </div>

          <div className="relative">
            <div
              className="flex min-h-8 flex-wrap items-center gap-1 rounded-[var(--control-radius)] border border-border/70 bg-background px-2 py-1 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring"
              data-slot="groupby-column-picker"
            >
              {groupByCols.map((colName) => {
                const col = columnMap.get(colName);
                const label = col ? resolveColumnLabel(col) : colName;
                return (
                  <span
                    className="inline-flex h-5.5 max-w-full items-center gap-1 rounded-sm border border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)] px-1.5 text-2xs font-medium text-[var(--sap-env-dev-fg)]"
                    data-groupby-chip={colName}
                    key={colName}
                  >
                    <span className="truncate">{label}</span>
                    <button
                      aria-label={`Убрать колонку ${label} из группировки`}
                      className="inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-xs hover:bg-foreground/10 focus-visible:ring-1 focus-visible:ring-ring"
                      onClick={() => removeGroupByColumn(colName)}
                      type="button"
                    >
                      <XIcon className="size-2.5" />
                    </button>
                  </span>
                );
              })}
              <input
                aria-label="Поиск колонки для группировки"
                className="h-5.5 min-w-28 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
                data-slot="groupby-column-search"
                onChange={(event) => {
                  setColSearch(event.currentTarget.value);
                  setPickerOpen(true);
                }}
                onFocus={() => setPickerOpen(true)}
                placeholder="Поиск колонки..."
                type="text"
                value={colSearch}
              />
            </div>

            {pickerOpen ? (
              <div
                className="absolute inset-x-0 top-full z-40 mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto rounded-lg border border-border/60 bg-popover p-1 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] scrollbar-gutter-both dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
                data-slot="groupby-column-dropdown"
              >
                {searchableColumns.map((col) => {
                  const humanLabel = resolveColumnLabel(col);
                  return (
                    <button
                      className="flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-left text-xs text-foreground transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-groupby-option={col.name}
                      key={col.name}
                      onClick={() => addGroupByColumn(col.name)}
                      type="button"
                    >
                      <span className="min-w-0 flex-1 truncate">{humanLabel}</span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                        {col.name}
                      </span>
                    </button>
                  );
                })}
                {searchableColumns.length === 0 ? (
                  <div className="px-2 py-3 text-center text-2xs text-muted-foreground">
                    Подходящих колонок нет
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        {/* Metrics builder */}
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-2xs text-foreground">Метрики</span>
            <SapButton
              className="h-6 gap-1 px-2 text-2xs"
              data-slot="groupby-add-metric"
              onClick={addMetric}
              size="xs"
              variant="outline"
            >
              <PlusIcon aria-hidden className="size-3" />
              <span>Добавить</span>
            </SapButton>
          </div>

          <div className="flex flex-col gap-1.5" data-slot="groupby-metrics-list">
            {metrics.map((metric) => (
              <div
                className="flex min-w-0 items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 py-1"
                data-metric-row={metric.id}
                key={metric.id}
              >
                <SapSelect
                  aria-label="Оператор метрики"
                  className="h-6.5 w-32 shrink-0 font-mono text-3xs text-[var(--sap-env-dev-fg)]"
                  data-slot="groupby-metric-op"
                  onValueChange={(next) => updateMetricOp(metric.id, next as SapDatasetAggregateOp)}
                  options={METRIC_OP_OPTIONS}
                  size="compact"
                  value={metric.op}
                />
                {metric.op === "count" ? (
                  <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground">
                    Все строки
                  </span>
                ) : (
                  <SapSelect
                    aria-label={`Колонка для ${formatMetricOpBadge(metric.op)}`}
                    className="h-6.5 min-w-0 flex-1 text-xs"
                    data-slot="groupby-metric-field"
                    onValueChange={(next) => updateMetricField(metric.id, next)}
                    options={metricFieldOptions}
                    size="compact"
                    value={metric.field ?? ""}
                  />
                )}
                <SapIconButton
                  disabled={metrics.length <= 1}
                  icon={XIcon}
                  label="Удалить метрику"
                  onClick={() => removeMetric(metric.id)}
                  size="icon-xs"
                  variant="ghost"
                />
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Results area */}
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {loading ? (
          <div className="sap-progress-track" data-slot="groupby-loading-track">
            <div className="sap-progress-fill w-2/3" />
          </div>
        ) : null}

        {error ? (
          <div className="p-3">
            <SapAlert
              action={
                <SapButton onClick={() => setReloadNonce((n) => n + 1)} size="xs" variant="outline">
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить</span>
                </SapButton>
              }
              title="Ошибка агрегации"
              tone="danger"
            >
              {error}
            </SapAlert>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
            <table
              className="w-full caption-bottom border-collapse text-2xs"
              data-slot="groupby-results-table"
            >
              <thead className="sticky top-0 z-10 border-b border-border/60 bg-muted/85 text-left font-medium text-2xs text-muted-foreground backdrop-blur-xs">
                <tr className="h-8">
                  {resultColumns.map((colKey) => {
                    const isGroupKey = groupByCols.includes(colKey);
                    const schemaCol = columnMap.get(colKey);
                    const metricDraft = metricByAlias.get(colKey);
                    const headerLabel = isGroupKey
                      ? schemaCol
                        ? resolveColumnLabel(schemaCol)
                        : colKey
                      : metricDraft
                        ? formatMetricColumnHeader(metricDraft, columnMap)
                        : colKey;
                    const isSorted = effectiveSort?.column === colKey;

                    return (
                      <th
                        className={cn(
                          "h-8 whitespace-nowrap px-2.5 align-middle font-medium",
                          !isGroupKey && "text-right",
                        )}
                        key={colKey}
                      >
                        <button
                          className={cn(
                            "inline-flex max-w-full cursor-pointer items-center gap-1 truncate rounded-sm outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            !isGroupKey && "justify-end",
                          )}
                          onClick={() => handleToggleSort(colKey)}
                          type="button"
                        >
                          <span className="truncate">{headerLabel}</span>
                          {isSorted ? (
                            effectiveSort.dir === "asc" ? (
                              <ArrowUpIcon
                                aria-hidden
                                className="size-3 shrink-0 text-[var(--sap-env-dev-fg)]"
                              />
                            ) : (
                              <ArrowDownIcon
                                aria-hidden
                                className="size-3 shrink-0 text-[var(--sap-env-dev-fg)]"
                              />
                            )
                          ) : null}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {keyedGroups.map(({ key: groupKey, row }, rowIndex) => (
                  <tr
                    className={cn(
                      "h-7.5 transition-colors hover:bg-accent/60",
                      groupByCols.length > 0 && "cursor-pointer",
                    )}
                    data-groupby-row={rowIndex}
                    data-slot="groupby-result-row"
                    key={groupKey}
                    onClick={() => handleRowDrillDown(row)}
                  >
                    {resultColumns.map((colKey, colIdx) => {
                      const isGroupKey = groupByCols.includes(colKey);
                      const val = row[colKey];
                      const schemaCol = columnMap.get(colKey);
                      const formatted = isGroupKey
                        ? formatCellValue(val, schemaCol) || "(пусто)"
                        : typeof val === "number"
                          ? formatGroupedNumber(val)
                          : formatCellValue(val);

                      return (
                        <td
                          className={cn(
                            "max-w-48 truncate px-2.5 align-middle",
                            !isGroupKey && "text-right font-mono tabular-nums",
                            isGroupKey &&
                              colIdx === 0 &&
                              "font-mono font-medium text-[var(--sap-env-dev-fg)] tabular-nums",
                            isGroupKey && colIdx > 0 && "font-mono text-foreground",
                          )}
                          key={colKey}
                        >
                          {formatted}
                        </td>
                      );
                    })}
                  </tr>
                ))}

                {!loading && (result?.groups.length ?? 0) === 0 ? (
                  <tr>
                    <td
                      className="px-3 py-6 text-center text-xs text-muted-foreground"
                      colSpan={Math.max(1, resultColumns.length)}
                    >
                      Нет групп для отображения
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>

            {groupByCols.length > 0 && (result?.groups.length ?? 0) > 0 ? (
              <div
                className="flex items-center gap-1.5 border-y border-border/60 bg-[var(--sap-env-dev-surface)]/55 px-3 py-1.5 text-2xs text-[var(--sap-env-dev-fg)]"
                data-slot="groupby-drilldown-hint"
              >
                <ArrowRightIcon aria-hidden className="size-3 shrink-0" />
                <span>Клик по строке откроет «Данные» с фильтром группы</span>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 text-2xs text-muted-foreground tabular-nums">
        <span className="truncate">
          {formatGroupedInteger(result?.totalGroups ?? result?.groups.length ?? 0)}{" "}
          {pluralizeRu(
            result?.totalGroups ?? result?.groups.length ?? 0,
            "группа",
            "группы",
            "групп",
          )}{" "}
          из {formatGroupedInteger(totalRows)} строк
        </span>
        {result?.elapsedMs !== undefined ? (
          <span className="shrink-0 rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-3xs">
            Пересчёт {result.elapsedMs} мс
          </span>
        ) : null}
      </div>
    </div>
  );
}
