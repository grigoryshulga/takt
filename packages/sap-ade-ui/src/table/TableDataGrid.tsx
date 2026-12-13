import { ArrowUpDownIcon } from "lucide-react";
import { useMemo } from "react";
import {
  cellText,
  filterTableRows,
  keyFieldNames,
  sortRows,
  type TableSnapshot,
} from "../core/models";

export interface TableSort {
  readonly column: string;
  readonly direction: number;
}

export interface TableDataGridProps {
  readonly snapshot: TableSnapshot;
  readonly columns: readonly string[];
  readonly filter: string;
  readonly sort: TableSort | null;
  readonly rows?: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly onSort: (column: string) => void;
  readonly onSelect: (row: Readonly<Record<string, unknown>>) => void;
  readonly selected: Readonly<Record<string, unknown>> | null;
}

function sortIndicator(sort: TableSort | null, column: string): string {
  if (!sort || sort.column !== column) return "";
  return sort.direction > 0 ? " ↑" : " ↓";
}

export function TableDataGrid({
  snapshot,
  columns,
  filter,
  sort,
  rows: precomputedRows,
  onSort,
  onSelect,
  selected,
}: TableDataGridProps) {
  const rawRows = snapshot.data?.rows;
  const computedRows = useMemo(() => {
    if (precomputedRows !== undefined) return precomputedRows;
    const filtered = filterTableRows(rawRows ?? [], columns, filter);
    return sort ? sortRows(filtered, sort.column, sort.direction) : filtered;
  }, [precomputedRows, rawRows, columns, filter, sort]);
  const rows = computedRows;
  const keys = useMemo(() => new Set(keyFieldNames(snapshot)), [snapshot]);
  const seen = new Map<string, number>();

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table className="w-full caption-bottom border-collapse text-2xs">
        <thead className="sticky top-0 z-10 border-border/60 border-b bg-muted/80 text-left font-medium text-3xs text-muted-foreground backdrop-blur-xs">
          <tr>
            {columns.map((column) => {
              const isKey = keys.has(column);
              return (
                <th
                  className={`h-7 whitespace-nowrap px-2.5 align-middle font-medium font-mono ${
                    isKey ? "text-brand-accent" : "text-muted-foreground"
                  }`}
                  key={column}
                >
                  <button
                    className="inline-flex cursor-pointer items-center gap-1 outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => onSort(column)}
                    type="button"
                  >
                    {column}
                    {isKey ? (
                      <span aria-label="Ключевое поле" className="text-brand-accent">
                        *
                      </span>
                    ) : null}
                    <ArrowUpDownIcon aria-hidden className="size-2.5 opacity-60" />
                    {sortIndicator(sort, column)}
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="[&_tr:last-child]:border-0">
          {rows.map((row) => {
            const fingerprint = columns.map((column) => String(row[column] ?? "")).join("|");
            const occurrence = seen.get(fingerprint) ?? 0;
            seen.set(fingerprint, occurrence + 1);
            const active = selected === row;
            return (
              <tr
                className={[
                  "cursor-pointer border-border/45 border-b font-mono transition-colors",
                  active ? "bg-accent font-medium text-foreground" : "hover:bg-muted/45",
                ].join(" ")}
                data-state={active ? "selected" : undefined}
                key={`${fingerprint}:${occurrence}`}
                onClick={() => onSelect(row)}
              >
                {columns.map((column) => {
                  const text = cellText(row[column]);
                  const isKey = keys.has(column);
                  return (
                    <td
                      className={`max-w-72 truncate px-2.5 py-1.5 align-middle tabular-nums ${
                        isKey ? "font-medium" : ""
                      } ${!text ? "text-muted-foreground" : ""}`}
                      key={column}
                    >
                      {text || "-"}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className="px-3 py-4 text-muted-foreground text-xs">
          {snapshot.data ? "Строк нет." : "Нет данных. Загрузите выборку."}
        </p>
      ) : null}
    </div>
  );
}
