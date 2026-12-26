import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  DatabaseIcon,
  PlusIcon,
  RefreshCwIcon,
  Table2Icon,
  XIcon,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { POPOVER_CLASS, pluralizeRu } from "../table/ColumnsPopover";
import type {
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDatasetAggregateMetric,
  SapDatasetAggregateOp,
  SapDatasetColumnSchema,
  SapDatasetFilter,
  SapDatasetMetadata,
} from "./types";
import {
  buildPlanSql,
  formatCellValue,
  formatGroupedInteger,
  formatGroupedNumber,
  formatIndexBadgeLabel,
  isCellValueEmpty,
  isNumericColumn,
  normalizeCanonicalDatasetEnv,
  resolveColumnLabel,
  useDatasetRpc,
} from "./utils";

const ENV_TONE = {
  dev: "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)] border-transparent",
  test: "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)] border-transparent",
  prd: "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)] border-[var(--sap-env-prd)]/65",
  neutral: "bg-muted text-muted-foreground border-border/60",
} as const;
const SEL_CLS =
  "h-6.5 rounded-[var(--control-radius)] border border-input bg-background px-1.5 text-xs text-foreground outline-none";
const OPS: readonly (readonly [SapDatasetAggregateOp, string])[] = [
  ["count", "COUNT(*)"],
  ["sum", "SUM"],
  ["avg", "AVG"],
  ["min", "MIN"],
  ["max", "MAX"],
  ["count_distinct", "COUNT DISTINCT"],
];

interface MetricDraft {
  readonly id: string;
  readonly op: SapDatasetAggregateOp;
  readonly field?: string | undefined;
  readonly alias?: string | undefined;
}

function toWire(d: MetricDraft): SapDatasetAggregateMetric {
  const clean = (s: string) =>
    (
      s
        .trim()
        .replace(/[^A-Za-z0-9_]/g, "_")
        .replace(/_+/g, "_")
        .replace(/^_+|_+$/g, "") || "metric"
    ).slice(0, 64);
  if (d.op === "count") return { op: "count", alias: clean(d.alias || "count_all") };
  const f = d.field?.trim() || "";
  return { op: d.op, ...(f ? { field: f } : {}), alias: clean(d.alias || `${d.op}_${f || "val"}`) };
}

export function DataExplorerEnvBadge({
  env,
  className,
}: {
  readonly env: string | null | undefined;
  readonly className?: string | undefined;
}) {
  const info = normalizeCanonicalDatasetEnv(env);
  const cls = cn(
    "h-4.5 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
    info.readOnlyData
      ? "border-[var(--sap-env-dev)]/55 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]"
      : ENV_TONE[info.tone],
    className,
  );
  return (
    <SapBadge
      className={cls}
      data-sap-env={info.tone === "neutral" ? undefined : info.tone}
      data-sap-env-readonly={info.readOnlyData ? "true" : undefined}
      data-slot="dataset-env-badge"
      variant="outline"
    >
      {info.readOnlyData ? <DatabaseIcon aria-hidden className="size-2.5 shrink-0" /> : null}
      <span className="sap-cap-trim leading-none">{info.label}</span>
    </SapBadge>
  );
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
}: {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly surface: SapDataExplorerSurface;
  readonly columns: readonly SapDatasetColumnSchema[];
  readonly totalRows: number;
  readonly filters: readonly SapDatasetFilter[];
  readonly globalSearch?: string | undefined;
  readonly onDrillDown: (gf: readonly SapDatasetFilter[]) => void;
}) {
  const hasMandt = columns.some((c) => c.name.toUpperCase() === "MANDT");
  const [hideMandt, setHideMandt] = useState(true);
  const [groupBy, setGroupBy] = useState<readonly string[]>(() => {
    const nm = columns.filter((c) => c.name.toUpperCase() !== "MANDT");
    const c =
      nm.find((x) => !x.key && !isNumericColumn(x)) ?? nm.find((x) => !isNumericColumn(x)) ?? nm[0];
    return c ? [c.name] : [];
  });
  const [metrics, setMetrics] = useState<readonly MetricDraft[]>(() => {
    const num = columns.find((c) => c.name.toUpperCase() !== "MANDT" && isNumericColumn(c));
    return [
      { id: "m-cnt", op: "count", alias: "count_all" },
      ...(num
        ? [
            {
              id: "m-sum",
              op: "sum" as const,
              field: num.name,
              alias: `sum_${num.name.toLowerCase()}`,
            },
          ]
        : []),
    ];
  });
  const [search, setSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [sort, setSort] = useState<SapDataExplorerSort | null>(null);
  const [nonce, setNonce] = useState(0);
  const nextId = useRef(1);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const colMap = useMemo(() => new Map(columns.map((c) => [c.name, c])), [columns]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes searchable group-by column dropdown on outside pointerdown
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!pickerRef.current?.contains(e.target as Node)) setPickerOpen(false);
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [pickerOpen]);

  const q = search.trim().toLowerCase();
  const searchable = columns.filter(
    (c) =>
      !(hideMandt && c.name.toUpperCase() === "MANDT" && !q.includes("mandt")) &&
      !groupBy.includes(c.name) &&
      (!q || `${resolveColumnLabel(c)} ${c.description ?? ""} ${c.name}`.toLowerCase().includes(q)),
  );
  const fieldCols = columns.filter((c) => !hideMandt || c.name.toUpperCase() !== "MANDT");
  const wire = useMemo(() => metrics.map(toWire), [metrics]);
  const effSort =
    sort && (groupBy.includes(sort.column) || wire.some((m) => m.alias === sort.column))
      ? sort
      : null;
  const reqKey =
    datasetId && wire.length
      ? `${datasetId}|${nonce}|${JSON.stringify(groupBy)}|${JSON.stringify(wire)}|${JSON.stringify(filters)}|${globalSearch ?? ""}|${effSort?.column ?? ""}:${effSort?.dir ?? ""}`
      : "";
  const agg = useDatasetRpc(
    client,
    "sap.dataset.aggregate",
    {
      datasetId,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(groupBy.length ? { groupBy } : {}),
      metrics: wire,
      ...(filters.length ? { filters } : {}),
      ...(globalSearch?.trim() ? { search: globalSearch.trim() } : {}),
      ...(effSort ? { sortBy: effSort.column, sortDir: effSort.dir } : {}),
      limit: 500,
    },
    { enabled: Boolean(reqKey), key: reqKey, fallbackError: "Не удалось рассчитать группировку." },
  );

  const res = agg.data;
  const outCols = res?.columns.length
    ? res.columns
    : [...groupBy, ...wire.map((m) => m.alias ?? m.op)];
  const visCount = hideMandt
    ? columns.filter((c) => c.name.toUpperCase() !== "MANDT").length
    : columns.length;
  const gCount = res?.totalGroups ?? res?.groups.length ?? 0;

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      data-slot="dataset-groupby-tab"
    >
      <div
        className={cn(
          "flex shrink-0 flex-col gap-2.5 border-b border-border/60 p-3",
          surface === "fullscreen" && "grid grid-cols-2 gap-4",
        )}
      >
        <div className="flex min-w-0 flex-col gap-1.5" ref={pickerRef}>
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-2xs text-foreground">Группировать по</span>
            <div className="flex items-center gap-1.5">
              <span
                className="rounded-sm border border-border/60 bg-muted/50 px-1.5 py-0.5 text-3xs text-muted-foreground tabular-nums"
                data-slot="groupby-columns-count"
              >
                {visCount} {pluralizeRu(visCount, "колонка", "колонки", "колонок")}
              </span>
              {hasMandt ? (
                <button
                  className={cn(
                    "cursor-pointer rounded-sm border px-1.5 py-0.5 font-mono text-3xs",
                    hideMandt
                      ? "border-border/60 bg-muted/40 text-muted-foreground"
                      : "border-[var(--sap-env-dev)] bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
                  )}
                  data-slot="groupby-mandt-toggle"
                  onClick={() => setHideMandt((v) => !v)}
                  type="button"
                >
                  {hideMandt ? "MANDT скрыт" : "MANDT включён"}
                </button>
              ) : null}
            </div>
          </div>
          <div className="relative">
            <div
              className="flex min-h-8 flex-wrap items-center gap-1 rounded-[var(--control-radius)] border border-border/70 bg-background px-2 py-1"
              data-slot="groupby-column-picker"
            >
              {groupBy.map((name) => (
                <span
                  className="inline-flex h-5.5 items-center gap-1 rounded-sm border border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)] px-1.5 text-2xs font-medium text-[var(--sap-env-dev-fg)]"
                  data-groupby-chip={name}
                  key={name}
                >
                  <span className="truncate">
                    {colMap.get(name) ? resolveColumnLabel(colMap.get(name)!) : name}
                  </span>
                  <button
                    aria-label={`Убрать ${name}`}
                    className="inline-flex size-3.5 cursor-pointer items-center justify-center"
                    onClick={() => setGroupBy((p) => p.filter((x) => x !== name))}
                    type="button"
                  >
                    <XIcon className="size-2.5" />
                  </button>
                </span>
              ))}
              <input
                aria-label="Поиск колонки для группировки"
                className="h-5.5 min-w-28 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                data-slot="groupby-column-search"
                onChange={(e) => {
                  setSearch(e.currentTarget.value);
                  setPickerOpen(true);
                }}
                onFocus={() => setPickerOpen(true)}
                placeholder="Поиск колонки..."
                type="text"
                value={search}
              />
            </div>
            {pickerOpen ? (
              <div
                className={cn(
                  "absolute inset-x-0 top-full z-40 mt-1 flex max-h-56 flex-col gap-0.5 overflow-y-auto p-1 scrollbar-gutter-both",
                  POPOVER_CLASS,
                )}
                data-slot="groupby-column-dropdown"
              >
                {searchable.map((c) => (
                  <button
                    className="flex h-7 w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 text-left text-xs hover:bg-accent/60"
                    data-groupby-option={c.name}
                    key={c.name}
                    onClick={() => {
                      setGroupBy((p) => [...p, c.name]);
                      setSearch("");
                      setPickerOpen(false);
                    }}
                    type="button"
                  >
                    <span className="truncate">{resolveColumnLabel(c)}</span>
                    <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                      {c.name}
                    </span>
                  </button>
                ))}
                {!searchable.length ? (
                  <div className="px-2 py-3 text-center text-2xs text-muted-foreground">
                    Подходящих колонок нет
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>

        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-2xs text-foreground">Метрики</span>
            <SapButton
              className="h-6 gap-1 px-2 text-2xs"
              data-slot="groupby-add-metric"
              onClick={() => {
                const f = fieldCols[0]?.name;
                setMetrics((p) => [
                  ...p,
                  {
                    id: `m-${nextId.current++}`,
                    op: f && isNumericColumn(colMap.get(f)) ? "sum" : "count_distinct",
                    ...(f ? { field: f } : {}),
                  },
                ]);
              }}
              size="xs"
              variant="outline"
            >
              <PlusIcon aria-hidden className="size-3" />
              <span>Добавить</span>
            </SapButton>
          </div>
          <div className="flex flex-col gap-1" data-slot="groupby-metrics-list">
            {metrics.map((m) => (
              <div
                className="flex min-w-0 items-center gap-1.5 rounded-md border border-border/60 bg-card px-2 py-1"
                key={m.id}
              >
                <select
                  aria-label="Оператор метрики"
                  className={cn(SEL_CLS, "w-28 shrink-0 font-mono text-3xs")}
                  onChange={(e) => {
                    const op = e.currentTarget.value as SapDatasetAggregateOp;
                    setMetrics((p) =>
                      p.map((x) =>
                        x.id === m.id
                          ? op === "count"
                            ? { id: x.id, op }
                            : { id: x.id, op, field: x.field ?? fieldCols[0]?.name }
                          : x,
                      ),
                    );
                  }}
                  value={m.op}
                >
                  {OPS.map(([v, l]) => (
                    <option key={v} value={v}>
                      {l}
                    </option>
                  ))}
                </select>
                {m.op === "count" ? (
                  <span className="min-w-0 flex-1 truncate px-1 text-xs text-muted-foreground">
                    Все строки
                  </span>
                ) : (
                  <select
                    aria-label="Колонка метрики"
                    className={cn(SEL_CLS, "min-w-0 flex-1")}
                    onChange={(e) =>
                      setMetrics((p) =>
                        p.map((x) => (x.id === m.id ? { ...x, field: e.currentTarget.value } : x)),
                      )
                    }
                    value={m.field ?? ""}
                  >
                    {fieldCols.map((c) => (
                      <option key={c.name} value={c.name}>
                        {resolveColumnLabel(c)} ({c.name})
                      </option>
                    ))}
                  </select>
                )}
                <SapIconButton
                  disabled={metrics.length <= 1}
                  icon={XIcon}
                  label="Удалить метрику"
                  onClick={() =>
                    metrics.length > 1 && setMetrics((p) => p.filter((x) => x.id !== m.id))
                  }
                  size="icon-xs"
                  variant="ghost"
                />
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {agg.loading ? (
          <div className="sap-progress-track" data-slot="groupby-loading-track">
            <div className="sap-progress-fill w-2/3" />
          </div>
        ) : null}
        {agg.error ? (
          <div className="p-3">
            <SapAlert
              action={
                <SapButton onClick={() => setNonce((n) => n + 1)} size="xs" variant="outline">
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить</span>
                </SapButton>
              }
              title="Ошибка агрегации"
              tone="danger"
            >
              {agg.error}
            </SapAlert>
          </div>
        ) : (
          <div className="min-h-0 flex-1 overflow-auto scrollbar-gutter-both">
            <table
              className="w-full caption-bottom border-collapse text-2xs"
              data-slot="groupby-results-table"
            >
              <thead className="sticky top-0 z-10 border-b border-border/60 bg-muted/85 text-left font-medium text-2xs text-muted-foreground">
                <tr className="h-8">
                  {outCols.map((k) => {
                    const isKey = groupBy.includes(k);
                    return (
                      <th
                        className={cn(
                          "h-8 whitespace-nowrap px-2.5 align-middle font-medium",
                          !isKey && "text-right",
                        )}
                        key={k}
                      >
                        <button
                          className="inline-flex cursor-pointer items-center gap-1 outline-none hover:text-foreground"
                          onClick={() =>
                            setSort((p) =>
                              !p || p.column !== k
                                ? { column: k, dir: "desc" }
                                : p.dir === "desc"
                                  ? { column: k, dir: "asc" }
                                  : null,
                            )
                          }
                          type="button"
                        >
                          <span>
                            {isKey && colMap.get(k) ? resolveColumnLabel(colMap.get(k)!) : k}
                          </span>
                          {effSort?.column === k ? (
                            effSort.dir === "asc" ? (
                              <ArrowUpIcon className="size-3" />
                            ) : (
                              <ArrowDownIcon className="size-3" />
                            )
                          ) : null}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {(() => {
                  const seen = new Map<string, number>();
                  return (res?.groups ?? []).map((row, ri) => {
                    const base = outCols.map((k) => String(row[k] ?? "")).join("|") || "g";
                    const occ = (seen.get(base) ?? 0) + 1;
                    seen.set(base, occ);
                    return (
                      <tr
                        className={cn(
                          "h-7.5 hover:bg-accent/60",
                          groupBy.length > 0 && "cursor-pointer",
                        )}
                        data-groupby-row={ri}
                        data-slot="groupby-result-row"
                        key={`${base}#${occ}`}
                        onClick={() =>
                          groupBy.length &&
                          onDrillDown(
                            groupBy.map((f) => {
                              const v = row[f];
                              return isCellValueEmpty(v)
                                ? { field: f, op: "is_empty" }
                                : {
                                    field: f,
                                    op: "eq",
                                    value:
                                      typeof v === "string" ||
                                      typeof v === "number" ||
                                      typeof v === "boolean"
                                        ? v
                                        : String(v),
                                  };
                            }),
                          )
                        }
                      >
                        {outCols.map((k, ci) => {
                          const isKey = groupBy.includes(k);
                          const v = row[k];
                          return (
                            <td
                              className={cn(
                                "max-w-48 truncate px-2.5 align-middle font-mono tabular-nums",
                                !isKey && "text-right",
                                isKey && ci === 0 && "font-medium text-[var(--sap-env-dev-fg)]",
                              )}
                              key={k}
                            >
                              {isKey
                                ? formatCellValue(v, colMap.get(k)) || "(пусто)"
                                : typeof v === "number"
                                  ? formatGroupedNumber(v)
                                  : formatCellValue(v)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  });
                })()}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <div className="flex h-8 shrink-0 items-center justify-between border-t border-border/60 bg-muted/20 px-3 text-2xs text-muted-foreground tabular-nums">
        <span>
          {formatGroupedInteger(gCount)} {pluralizeRu(gCount, "группа", "группы", "групп")} из{" "}
          {formatGroupedInteger(totalRows)} строк
        </span>
        {res?.elapsedMs !== undefined ? (
          <span className="font-mono text-3xs">{res.elapsedMs} мс</span>
        ) : null}
      </div>
    </div>
  );
}

export function DataExplorerPlanTab({
  meta,
  surface,
}: {
  readonly meta: SapDatasetMetadata | null;
  readonly surface: SapDataExplorerSurface;
  readonly activeFilters: readonly SapDatasetFilter[];
  readonly activeSort: SapDataExplorerSort | null;
  readonly pageLimit: number;
}) {
  const isWide = surface === "fullscreen";
  const [sqlOpen, setSqlOpen] = useState(isWide);
  const plan = meta?.queryPlan ?? null;
  const nodes = plan?.nodes?.length
    ? plan.nodes
    : meta?.sources?.length
      ? meta.sources.map((s) => ({
          table: s.table,
          alias: s.alias,
          env: s.env ?? meta.env,
          rowCount: meta.rowCount,
          where: undefined,
          inFilterSummary: undefined,
          indexCoverage: undefined,
        }))
      : meta
        ? [
            {
              table: meta.tableName,
              alias: undefined,
              env: meta.env,
              rowCount: meta.rowCount,
              where: undefined,
              inFilterSummary: undefined,
              indexCoverage: meta.indexCoverage,
            },
          ]
        : [];
  const joins = plan?.joins ?? [];
  const sql = useMemo(() => buildPlanSql(plan, meta), [meta, plan]);
  const hasPushdown = nodes.some(
    (n) => Boolean(n.where?.trim()) || Boolean(n.inFilterSummary?.trim()),
  );

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      data-plan-layout={isWide ? "horizontal" : "vertical"}
      data-slot="dataset-plan-tab"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 scrollbar-gutter-both">
        <div
          className={cn(
            "flex min-w-0",
            isWide ? "flex-row flex-wrap items-stretch gap-2.5" : "flex-col items-stretch",
          )}
          data-slot="dataset-plan-flow"
        >
          {nodes.map((node, i) => {
            const badge = formatIndexBadgeLabel(node.indexCoverage);
            const pushdown = [
              node.where?.trim() ? `WHERE ${node.where.trim()}` : "",
              node.inFilterSummary?.trim() ?? "",
            ]
              .filter(Boolean)
              .join(" AND ");
            const j = joins[i];
            const jKw = j?.type.trim().toUpperCase();
            const jCond = j?.keys?.length
              ? j.keys
                  .map((k) => `${j.leftAlias}.${k.leftColumn} = ${j.rightAlias}.${k.rightColumn}`)
                  .join(" AND ")
              : "";
            return (
              <Fragment key={`${node.table}-${node.alias ?? i}`}>
                <div
                  className={cn(
                    "flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-card p-3",
                    isWide && "min-w-60 flex-1",
                  )}
                  data-plan-node={node.table}
                  data-slot="dataset-plan-node"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Table2Icon
                        aria-hidden
                        className="size-3.5 shrink-0 text-[var(--sap-obj-tabl)]"
                      />
                      <span className="truncate font-mono font-semibold text-foreground text-xs">
                        {node.table}
                      </span>
                      {node.alias ? (
                        <span className="rounded-sm border border-border/60 bg-muted/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                          {node.alias}
                        </span>
                      ) : null}
                      <DataExplorerEnvBadge env={node.env ?? meta?.env} />
                    </div>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                      {formatGroupedInteger(node.rowCount)} строк
                    </span>
                  </div>
                  <div className="overflow-x-auto rounded-md border border-border/50 bg-muted/40 px-2.5 py-1 font-mono text-2xs text-[var(--sap-env-dev-fg)]">
                    {pushdown || "Без pushdown WHERE"}
                  </div>
                  {badge ? (
                    <SapBadge
                      className={cn(
                        "h-5 w-fit rounded-sm px-1.5 font-mono text-3xs",
                        badge.tone === "success" ? ENV_TONE.dev : ENV_TONE.test,
                      )}
                      data-slot="dataset-plan-index"
                      variant="outline"
                    >
                      {badge.label}
                    </SapBadge>
                  ) : null}
                </div>
                {i < nodes.length - 1 ? (
                  <div
                    className="flex flex-col items-center justify-center py-1"
                    data-slot="dataset-plan-join"
                  >
                    <div className="flex items-center gap-2 rounded-md border border-border/60 bg-card px-2.5 py-1">
                      <SapBadge
                        className={cn("h-5 rounded-sm px-1.5 font-mono text-3xs", ENV_TONE.dev)}
                        variant="outline"
                      >
                        {jKw ? (jKw.endsWith("JOIN") ? jKw : `${jKw} JOIN`) : "JOIN"}
                      </SapBadge>
                      {jCond ? <span className="font-mono text-2xs">{jCond}</span> : null}
                    </div>
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </div>

        <div
          className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-card"
          data-slot="dataset-plan-sql-card"
        >
          <button
            aria-expanded={sqlOpen}
            className="flex cursor-pointer items-center gap-1.5 px-3 py-2 text-left font-medium text-xs text-foreground outline-none"
            data-slot="dataset-plan-sql-toggle"
            onClick={() => setSqlOpen((v) => !v)}
            type="button"
          >
            {sqlOpen ? (
              <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3.5 text-muted-foreground" />
            )}
            <span>Сформированный SQL-запрос</span>
          </button>
          {sqlOpen ? (
            <pre
              className="m-0 overflow-x-auto border-t border-border/60 bg-muted/25 px-3 py-2.5 font-mono text-2xs leading-relaxed text-foreground"
              data-slot="dataset-plan-sql-body"
            >
              {sql}
            </pre>
          ) : null}
        </div>
      </div>

      <div className="flex h-8 shrink-0 items-center justify-between border-t border-border/60 bg-muted/20 px-3 text-2xs text-muted-foreground tabular-nums">
        <span>
          {nodes.length}{" "}
          {pluralizeRu(
            nodes.length,
            isWide ? "таблица" : "источник",
            isWide ? "таблицы" : "источника",
            isWide ? "таблиц" : "источников",
          )}
        </span>
        {isWide && hasPushdown ? (
          <SapBadge
            className={cn("h-5 rounded-sm px-2 text-3xs font-medium", ENV_TONE.dev)}
            variant="outline"
          >
            Pushdown подтверждён
          </SapBadge>
        ) : meta?.elapsedMs !== undefined ? (
          <span className="font-mono text-3xs">{meta.elapsedMs} мс</span>
        ) : null}
      </div>
    </div>
  );
}
