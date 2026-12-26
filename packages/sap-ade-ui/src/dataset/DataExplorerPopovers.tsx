import { Popover } from "@base-ui/react/popover";
import { Columns3Icon, GripVerticalIcon, XIcon } from "lucide-react";
import { useMemo, useState, type ReactElement } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { cn } from "../core/ui/cn";
import { GridCheckbox, POPOVER_CLASS } from "../table/ColumnsPopover";
import type { SapDatasetColumnSchema, SapDatasetFilter, SapDatasetFilterOp } from "./types";
import {
  formatGroupedInteger,
  formatSapDatsValue,
  isDatsColumn,
  normalizeDateInputToSapDats,
  normalizeDatsToInputIso,
  reorderColumnList,
  resolveColumnLabel,
  useDatasetRpc,
} from "./utils";

const FOOT_BTN =
  "cursor-pointer rounded-sm px-1.5 py-0.5 text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-45";
const INPUT_CLS =
  "h-7 w-full rounded-[var(--control-radius)] border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus:border-ring";

export function DataExplorerColumnsPopover({
  orderedColumns,
  hiddenSet,
  emptyColumnNames,
  compact = false,
  open,
  onOpenChange,
  onToggleColumn,
  onReorderColumns,
  onShowAll,
  onHideEmpty,
  onReset,
}: {
  readonly orderedColumns: readonly SapDatasetColumnSchema[];
  readonly hiddenSet: ReadonlySet<string>;
  readonly emptyColumnNames: readonly string[];
  readonly compact?: boolean | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleColumn: (col: string, vis: boolean) => void;
  readonly onReorderColumns: (order: readonly string[]) => void;
  readonly onShowAll: () => void;
  readonly onHideEmpty: () => void;
  readonly onReset: () => void;
}) {
  const [search, setSearch] = useState("");
  const [dragCol, setDragCol] = useState<string | null>(null);
  const names = useMemo(() => orderedColumns.map((c) => c.name), [orderedColumns]);
  const total = orderedColumns.length;
  const visCount = Math.max(
    total ? 1 : 0,
    orderedColumns.filter((c) => !hiddenSet.has(c.name)).length,
  );
  const q = search.trim().toLowerCase();
  const filtered = q
    ? orderedColumns.filter((c) =>
        `${resolveColumnLabel(c)} ${c.description ?? ""} ${c.name}`.toLowerCase().includes(q),
      )
    : orderedColumns;
  const emptySet = new Set(emptyColumnNames);
  const visCols = orderedColumns.filter((c) => !hiddenSet.has(c.name));
  const canHideEmpty =
    emptySet.size > 0 &&
    visCols.some((c) => emptySet.has(c.name)) &&
    visCols.some((c) => !emptySet.has(c.name));

  return (
    <Popover.Root
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) {
          setSearch("");
          setDragCol(null);
        }
      }}
      open={open}
    >
      <Popover.Trigger
        render={
          <SapButton
            aria-label={`Колонки (${visCount} из ${total})`}
            className="h-7 gap-1.5 px-2 text-xs tabular-nums"
            data-slot="dataset-columns-trigger"
            size="xs"
            variant="outline"
          />
        }
      >
        <Columns3Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="whitespace-nowrap">
          {compact ? `${visCount}/${total}` : `Колонки (${visCount}/${total})`}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className={cn(
              "flex max-h-88 w-72 max-w-[calc(100vw-24px)] flex-col overflow-hidden",
              POPOVER_CLASS,
            )}
            data-slot="dataset-columns-popover"
          >
            <div className="border-b border-border/60 p-2">
              <SapSearchInput
                aria-label="Поиск колонок"
                className="h-7 text-xs"
                data-testid="dataset-columns-search"
                onChange={(e) => setSearch(e.currentTarget.value)}
                placeholder="Поиск по имени или коду..."
                size="compact"
                value={search}
              />
            </div>
            <div
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5 scrollbar-gutter-both"
              data-slot="dataset-columns-list"
            >
              {filtered.map((col) => {
                const vis = !hiddenSet.has(col.name);
                const lock = vis && visCount <= 1;
                return (
                  <div
                    className={cn(
                      "relative flex h-7.5 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs",
                      dragCol === col.name ? "opacity-50" : "hover:bg-accent/60",
                    )}
                    data-column-item={col.name}
                    draggable
                    key={col.name}
                    onDragEnd={() => setDragCol(null)}
                    onDragOver={(e) => e.preventDefault()}
                    onDragStart={(e) => {
                      setDragCol(col.name);
                      e.dataTransfer.setData("text/plain", col.name);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const src = dragCol || e.dataTransfer.getData("text/plain");
                      if (src && src !== col.name)
                        onReorderColumns(reorderColumnList(names, src, col.name, "before"));
                      setDragCol(null);
                    }}
                  >
                    <GripVerticalIcon
                      aria-hidden
                      className="size-3.5 shrink-0 cursor-grab text-muted-foreground/70"
                    />
                    <label
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2",
                        lock ? "cursor-default" : "cursor-pointer",
                      )}
                    >
                      <input
                        checked={vis}
                        className="sr-only"
                        data-column-checkbox={col.name}
                        disabled={lock}
                        onChange={(e) => onToggleColumn(col.name, e.currentTarget.checked)}
                        type="checkbox"
                      />
                      <GridCheckbox checked={vis} />
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          vis ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {resolveColumnLabel(col)}
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                        {col.name}
                      </span>
                    </label>
                  </div>
                );
              })}
              {filtered.length === 0 ? (
                <div className="px-2 py-4 text-center text-2xs text-muted-foreground">
                  Колонки не найдены
                </div>
              ) : null}
            </div>
            <div className="flex items-center justify-between gap-1 border-t border-border/60 bg-muted/20 px-2 py-1.5 text-2xs">
              <div className="flex items-center gap-1">
                <button
                  className={cn(FOOT_BTN, "font-medium text-[var(--sap-env-dev-fg)]")}
                  data-slot="dataset-columns-show-all"
                  disabled={hiddenSet.size === 0}
                  onClick={onShowAll}
                  type="button"
                >
                  Показать все
                </button>
                <button
                  className={FOOT_BTN}
                  data-slot="dataset-columns-hide-empty"
                  disabled={!canHideEmpty}
                  onClick={onHideEmpty}
                  type="button"
                >
                  Скрыть пустые
                </button>
              </div>
              <button
                className={FOOT_BTN}
                data-slot="dataset-columns-reset"
                onClick={onReset}
                type="button"
              >
                Сбросить
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const OPS: readonly (readonly [SapDatasetFilterOp, string])[] = [
  ["in", "in"],
  ["not_in", "not_in"],
  ["eq", "="],
  ["neq", "≠"],
  ["contains", "содержит"],
  ["between", "between"],
  ["gt", ">"],
  ["lt", "<"],
  ["is_empty", "пусто"],
  ["is_not_empty", "не пусто"],
];

function FilterBody({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  column,
  activeFilter,
  allFilters,
  globalSearch,
  onClose,
  onApply,
}: {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly column: SapDatasetColumnSchema;
  readonly activeFilter?: SapDatasetFilter | undefined;
  readonly allFilters: readonly SapDatasetFilter[];
  readonly globalSearch?: string | undefined;
  readonly onClose: () => void;
  readonly onApply: (next: SapDatasetFilter | null) => void;
}) {
  const dats = isDatsColumn(column);
  const [op, setOp] = useState<SapDatasetFilterOp>(
    () => activeFilter?.op ?? (dats ? "between" : "in"),
  );
  const [selected, setSelected] = useState<readonly string[]>(() =>
    activeFilter?.values
      ? activeFilter.values.map(String)
      : activeFilter?.op === "eq" && activeFilter.value !== undefined
        ? [String(activeFilter.value)]
        : [],
  );
  const [val, setVal] = useState(() =>
    activeFilter?.value !== undefined
      ? dats
        ? normalizeDatsToInputIso(activeFilter.value)
        : String(activeFilter.value)
      : "",
  );
  const [valTo, setValTo] = useState(() =>
    activeFilter?.valueTo !== undefined
      ? dats
        ? normalizeDatsToInputIso(activeFilter.valueTo)
        : String(activeFilter.valueTo)
      : "",
  );
  const [search, setSearch] = useState("");
  const others = useMemo(
    () => allFilters.filter((f) => f.field !== column.name),
    [allFilters, column.name],
  );
  const isFacet = op === "in" || op === "not_in";
  const q = search.trim();
  const rpc = useDatasetRpc(
    client,
    "sap.dataset.distinct",
    {
      datasetId,
      field: column.name,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(others.length ? { filters: others } : {}),
      ...(globalSearch?.trim() ? { globalSearch: globalSearch.trim() } : {}),
      ...(q ? { search: q } : {}),
      limit: 100,
    },
    {
      enabled: isFacet,
      key: isFacet
        ? `${datasetId}|${column.name}|${q}|${globalSearch ?? ""}|${JSON.stringify(others)}`
        : "",
      fallbackError: "Не удалось загрузить значения колонки.",
      debounceMs: q ? 160 : 0,
    },
  );
  const items = Array.isArray(rpc.data?.values) ? rpc.data.values : [];
  const selSet = new Set(selected);
  const isEmptyOp = /^(is_empty|is_not_empty|is_null|not_null)$/.test(op);

  const apply = () => {
    if (isEmptyOp) onApply({ field: column.name, op });
    else if (isFacet)
      onApply(selected.length ? { field: column.name, op, values: selected } : null);
    else if (op === "between") {
      const from = dats ? normalizeDateInputToSapDats(val) : val.trim();
      const to = dats ? normalizeDateInputToSapDats(valTo) : valTo.trim();
      onApply(
        !from && !to
          ? null
          : from && to
            ? { field: column.name, op: "between", value: from, valueTo: to }
            : from
              ? { field: column.name, op: "gte", value: from }
              : { field: column.name, op: "lte", value: to },
      );
    } else {
      const v = dats ? normalizeDateInputToSapDats(val) : val.trim();
      onApply(v ? { field: column.name, op, value: v } : null);
    }
    onClose();
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 truncate font-medium text-foreground text-xs">
            {resolveColumnLabel(column)}
          </span>
          <span className="shrink-0 rounded-sm border border-border/60 bg-muted/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
            {column.name}
          </span>
        </div>
        <SapIconButton
          icon={XIcon}
          label="Закрыть фильтр"
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        />
      </div>
      <div
        className="flex flex-wrap items-center gap-1 border-b border-border/60 p-2.5"
        data-slot="dataset-filter-quick-ops"
      >
        {OPS.map(([id, lbl]) => (
          <button
            className={cn(
              "h-6 cursor-pointer rounded-sm border px-1.5 font-mono text-3xs",
              op === id
                ? "border-[var(--sap-env-dev)] bg-[var(--sap-env-dev-surface)] font-medium text-[var(--sap-env-dev-fg)]"
                : "border-border/60 bg-muted/40 text-muted-foreground hover:bg-accent/60",
            )}
            data-filter-op={id}
            key={id}
            onClick={() => setOp(id)}
            type="button"
          >
            {lbl}
          </button>
        ))}
      </div>
      <div className="flex flex-col gap-2 p-2.5">
        {isEmptyOp ? (
          <p className="rounded-md border border-border/60 bg-muted/30 px-2.5 py-2 text-2xs text-muted-foreground">
            {op === "is_empty" || op === "is_null"
              ? "Только строки с пустым значением."
              : "Только строки с заполненным значением."}
          </p>
        ) : op === "between" ? (
          <div className="grid grid-cols-2 gap-2" data-slot="dataset-filter-between-inputs">
            <input
              aria-label="Значение от"
              className={INPUT_CLS}
              data-testid="dataset-filter-from"
              onChange={(e) => setVal(e.currentTarget.value)}
              placeholder="От..."
              type={dats ? "date" : "text"}
              value={val}
            />
            <input
              aria-label="Значение до"
              className={INPUT_CLS}
              data-testid="dataset-filter-to"
              onChange={(e) => setValTo(e.currentTarget.value)}
              placeholder="До..."
              type={dats ? "date" : "text"}
              value={valTo}
            />
          </div>
        ) : isFacet ? (
          <>
            <SapSearchInput
              aria-label="Поиск значений"
              className="h-7 text-xs"
              data-testid="dataset-filter-distinct-search"
              onChange={(e) => setSearch(e.currentTarget.value)}
              placeholder="Поиск значений..."
              size="compact"
              value={search}
            />
            <div
              className="flex max-h-48 min-h-20 flex-col gap-0.5 overflow-y-auto scrollbar-gutter-both"
              data-slot="dataset-filter-distinct-list"
            >
              {rpc.error ? (
                <div className="rounded-md border border-error/32 bg-error-surface px-2 py-1.5 text-2xs text-error-foreground">
                  {rpc.error}
                </div>
              ) : rpc.loading && items.length === 0 ? (
                <div className="h-12 rounded-sm bg-muted/40" data-slot="distinct-loading" />
              ) : items.length === 0 ? (
                <div className="py-4 text-center text-2xs text-muted-foreground">Нет значений</div>
              ) : (
                items.map((e) => {
                  const rk = e.value == null ? "" : String(e.value);
                  const chk = selSet.has(rk);
                  return (
                    <label
                      className="flex h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs hover:bg-accent/60"
                      data-distinct-value={rk}
                      key={rk}
                    >
                      <input
                        checked={chk}
                        className="sr-only"
                        onChange={() =>
                          setSelected((p) =>
                            p.includes(rk) ? p.filter((x) => x !== rk) : [...p, rk],
                          )
                        }
                        type="checkbox"
                      />
                      <GridCheckbox checked={chk} />
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate font-mono text-2xs",
                          rk === "" ? "italic text-muted-foreground" : "text-foreground",
                        )}
                      >
                        {rk === "" ? "(пусто)" : dats ? formatSapDatsValue(rk) || rk : rk}
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                        {formatGroupedInteger(e.count)}
                      </span>
                    </label>
                  );
                })
              )}
            </div>
          </>
        ) : (
          <input
            aria-label="Значение фильтра"
            className={INPUT_CLS}
            data-testid="dataset-filter-value"
            onChange={(e) => setVal(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                apply();
              }
            }}
            placeholder="Введите значение..."
            type={dats ? "date" : "text"}
            value={val}
          />
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 py-2">
        <SapButton
          data-slot="dataset-filter-reset"
          onClick={() => {
            onApply(null);
            onClose();
          }}
          size="xs"
          variant="ghost"
        >
          Сбросить
        </SapButton>
        <SapButton data-slot="dataset-filter-apply" onClick={apply} size="xs" variant="accent">
          Применить
        </SapButton>
      </div>
    </>
  );
}

export function DataExplorerFilterPopover({
  open,
  onOpenChange,
  trigger,
  ...rest
}: Parameters<typeof FilterBody>[0] extends infer B
  ? Omit<B, "onClose"> & {
      readonly open: boolean;
      readonly onOpenChange: (o: boolean) => void;
      readonly trigger: ReactElement;
    }
  : never) {
  return (
    <Popover.Root onOpenChange={onOpenChange} open={open}>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner align="start" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className={cn(
              "flex w-80 max-w-[calc(100vw-24px)] flex-col overflow-hidden",
              POPOVER_CLASS,
            )}
            data-filter-column={rest.column.name}
            data-slot="dataset-filter-popover"
          >
            {open ? (
              <FilterBody
                {...rest}
                key={`${rest.column.name}|${JSON.stringify(rest.activeFilter ?? null)}`}
                onClose={() => onOpenChange(false)}
              />
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
