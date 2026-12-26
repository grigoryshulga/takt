import { Popover } from "@base-ui/react/popover";
import { Columns3Icon, XIcon } from "lucide-react";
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
  resolveColumnLabel,
  useDatasetRpc,
} from "./utils";

type Opt<T> = T | undefined;
const BTN =
  "cursor-pointer rounded-sm px-1.5 py-0.5 text-muted-foreground hover:bg-accent/60 hover:text-foreground disabled:opacity-45";
const INP =
  "h-7 w-full rounded-[var(--control-radius)] border border-input bg-background px-2 font-mono text-xs text-foreground outline-none focus:border-ring";
const OPS: readonly (readonly [SapDatasetFilterOp, string])[] = [
  ["in", "in"],
  ["not_in", "not in"],
  ["eq", "="],
  ["neq", "≠"],
  ["contains", "содержит"],
  ["between", "между"],
  ["gt", ">"],
  ["lt", "<"],
  ["is_empty", "пусто"],
  ["is_not_empty", "не пусто"],
];

export function DataExplorerColumnsPopover(p: {
  readonly orderedColumns: readonly SapDatasetColumnSchema[];
  readonly hiddenSet: ReadonlySet<string>;
  readonly emptyColumnNames: readonly string[];
  readonly compact?: Opt<boolean>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleColumn: (col: string, vis: boolean) => void;
  readonly onShowAll: () => void;
  readonly onHideEmpty: () => void;
  readonly onReset: () => void;
}) {
  const [search, setSearch] = useState("");
  const total = p.orderedColumns.length;
  const visCols = p.orderedColumns.filter((c) => !p.hiddenSet.has(c.name));
  const visCount = Math.max(total ? 1 : 0, visCols.length);
  const q = search.trim().toLowerCase();
  const filtered = q
    ? p.orderedColumns.filter((c) =>
        `${resolveColumnLabel(c)} ${c.description ?? ""} ${c.name}`.toLowerCase().includes(q),
      )
    : p.orderedColumns;
  const emptySet = new Set(p.emptyColumnNames);
  const canHideEmpty =
    emptySet.size > 0 &&
    visCols.some((c) => emptySet.has(c.name)) &&
    visCols.some((c) => !emptySet.has(c.name));

  return (
    <Popover.Root
      onOpenChange={(next) => {
        p.onOpenChange(next);
        if (!next) setSearch("");
      }}
      open={p.open}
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
          {p.compact ? `${visCount}/${total}` : `Колонки (${visCount}/${total})`}
        </span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className={cn(
              "flex max-h-88 w-68 max-w-[calc(100vw-24px)] flex-col overflow-hidden",
              POPOVER_CLASS,
            )}
            data-slot="dataset-columns-popover"
          >
            <div className="border-b border-border/60 p-2">
              <SapSearchInput
                aria-label="Поиск колонок"
                className="h-7 text-xs"
                onChange={(e) => setSearch(e.currentTarget.value)}
                placeholder="Поиск колонок..."
                size="compact"
                value={search}
              />
            </div>
            <div
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5 scrollbar-gutter-both"
              data-slot="dataset-columns-list"
            >
              {filtered.map((col) => {
                const vis = !p.hiddenSet.has(col.name),
                  lock = vis && visCount <= 1;
                return (
                  <label
                    className={cn(
                      "flex h-7 min-w-0 items-center gap-2 rounded-md px-1.5 text-xs",
                      lock ? "cursor-default" : "cursor-pointer hover:bg-accent/60",
                    )}
                    data-column-item={col.name}
                    key={col.name}
                  >
                    <input
                      checked={vis}
                      className="sr-only"
                      disabled={lock}
                      onChange={(e) => p.onToggleColumn(col.name, e.currentTarget.checked)}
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
                );
              })}
              {!filtered.length && (
                <div className="px-2 py-4 text-center text-2xs text-muted-foreground">
                  Колонки не найдены
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-1 border-t border-border/60 bg-muted/20 px-2 py-1.5 text-2xs">
              <div className="flex items-center gap-1">
                <button
                  className={cn(BTN, "font-medium text-[var(--sap-env-dev-fg)]")}
                  disabled={p.hiddenSet.size === 0}
                  onClick={p.onShowAll}
                  type="button"
                >
                  Все
                </button>
                <button
                  className={BTN}
                  disabled={!canHideEmpty}
                  onClick={p.onHideEmpty}
                  type="button"
                >
                  Скрыть пустые
                </button>
              </div>
              <button className={BTN} onClick={p.onReset} type="button">
                Сбросить
              </button>
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

interface FilterBodyProps {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: Opt<string | null>;
  readonly workspaceRoot?: Opt<string>;
  readonly column: SapDatasetColumnSchema;
  readonly activeFilter?: Opt<SapDatasetFilter>;
  readonly allFilters: readonly SapDatasetFilter[];
  readonly onClose: () => void;
  readonly onApply: (next: SapDatasetFilter | null) => void;
}

function FilterBody({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  column,
  activeFilter,
  allFilters,
  onClose,
  onApply,
}: FilterBodyProps) {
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
  const isFacet = op === "in" || op === "not_in",
    q = search.trim();
  const rpc = useDatasetRpc(
    client,
    "sap.dataset.distinct",
    {
      datasetId,
      field: column.name,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(others.length ? { filters: others } : {}),
      ...(q ? { search: q } : {}),
      limit: 100,
    },
    {
      enabled: isFacet,
      key: isFacet ? `${datasetId}|${column.name}|${q}|${JSON.stringify(others)}` : "",
      fallbackError: "Не удалось загрузить значения колонки.",
      debounceMs: q ? 160 : 0,
    },
  );
  const items = Array.isArray(rpc.data?.values) ? rpc.data.values : [];
  const isEmptyOp = /^(is_empty|is_not_empty|is_null|not_null)$/.test(op);

  const apply = () => {
    const norm = (s: string) => (dats ? normalizeDateInputToSapDats(s) : s.trim());
    if (isEmptyOp) onApply({ field: column.name, op });
    else if (isFacet)
      onApply(selected.length ? { field: column.name, op, values: selected } : null);
    else if (op === "between") {
      const from = norm(val),
        to = norm(valTo);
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
      const v = norm(val);
      onApply(v ? { field: column.name, op, value: v } : null);
    }
    onClose();
  };

  return (
    <>
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <span className="min-w-0 truncate font-medium text-xs">
          {resolveColumnLabel(column)}{" "}
          <span className="font-mono text-3xs text-muted-foreground">{column.name}</span>
        </span>
        <SapIconButton
          icon={XIcon}
          label="Закрыть фильтр"
          onClick={onClose}
          size="icon-xs"
          variant="ghost"
        />
      </div>
      <div className="flex flex-col gap-2 p-2.5">
        <select
          aria-label="Оператор фильтра"
          className={INP}
          onChange={(e) => setOp(e.currentTarget.value as SapDatasetFilterOp)}
          value={op}
        >
          {OPS.map(([id, lbl]) => (
            <option key={id} value={id}>
              {lbl}
            </option>
          ))}
        </select>
        {isEmptyOp ? null : op === "between" ? (
          <div className="grid grid-cols-2 gap-2">
            <input
              aria-label="От"
              className={INP}
              onChange={(e) => setVal(e.currentTarget.value)}
              placeholder="От..."
              type={dats ? "date" : "text"}
              value={val}
            />
            <input
              aria-label="До"
              className={INP}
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
              onChange={(e) => setSearch(e.currentTarget.value)}
              placeholder="Поиск значений..."
              size="compact"
              value={search}
            />
            <div className="flex max-h-44 min-h-16 flex-col gap-0.5 overflow-y-auto scrollbar-gutter-both">
              {rpc.error ? (
                <div className="text-2xs text-error-foreground">{rpc.error}</div>
              ) : rpc.loading && !items.length ? (
                <div className="h-10 rounded-sm bg-muted/40" />
              ) : !items.length ? (
                <div className="py-3 text-center text-2xs text-muted-foreground">Нет значений</div>
              ) : (
                items.map((e) => {
                  const rk = e.value == null ? "" : String(e.value),
                    chk = selected.includes(rk);
                  return (
                    <label
                      className="flex h-7 min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 text-xs hover:bg-accent/60"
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
                      <span className="min-w-0 flex-1 truncate font-mono text-2xs">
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
            className={INP}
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
          onClick={() => {
            onApply(null);
            onClose();
          }}
          size="xs"
          variant="ghost"
        >
          Сбросить
        </SapButton>
        <SapButton onClick={apply} size="xs" variant="accent">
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
}: Omit<FilterBodyProps, "onClose"> & {
  readonly open: boolean;
  readonly onOpenChange: (o: boolean) => void;
  readonly trigger: ReactElement;
}) {
  return (
    <Popover.Root onOpenChange={onOpenChange} open={open}>
      <Popover.Trigger render={trigger} />
      <Popover.Portal>
        <Popover.Positioner align="start" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className={cn(
              "flex w-76 max-w-[calc(100vw-24px)] flex-col overflow-hidden",
              POPOVER_CLASS,
            )}
            data-filter-column={rest.column.name}
            data-slot="dataset-filter-popover"
          >
            {open && (
              <FilterBody
                {...rest}
                key={`${rest.column.name}|${JSON.stringify(rest.activeFilter ?? null)}`}
                onClose={() => onOpenChange(false)}
              />
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
