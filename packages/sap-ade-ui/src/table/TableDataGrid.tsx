import { ArrowUpDownIcon } from "lucide-react";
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
  onSort,
  onSelect,
  selected,
}: TableDataGridProps) {
  const filtered = filterTableRows(snapshot.data?.rows ?? [], columns, filter);
  const rows = sort ? sortRows(filtered, sort.column, sort.direction) : filtered;
  const keys = new Set(keyFieldNames(snapshot));
  const seen = new Map<string, number>();

  return (
    <div className="min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both">
      <table className="w-full border-collapse text-xs">
        <thead className="sticky top-0 bg-card text-left text-muted-foreground text-2xs">
          <tr>
            {columns.map((column) => (
              <th className="whitespace-nowrap px-1.5 py-1 font-medium" key={column}>
                <button
                  className="inline-flex cursor-pointer items-center gap-1 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => onSort(column)}
                  type="button"
                >
                  {keys.has(column) ? (
                    <span aria-label="Ключевое поле" className="text-warning-foreground">
                      ★
                    </span>
                  ) : null}
                  {column}
                  <ArrowUpDownIcon aria-hidden className="size-3 opacity-64" />
                  {sortIndicator(sort, column)}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const fingerprint = columns.map((column) => String(row[column] ?? "")).join("|");
            const occurrence = seen.get(fingerprint) ?? 0;
            seen.set(fingerprint, occurrence + 1);
            const active = selected === row;
            return (
              <tr
                className={[
                  "cursor-pointer border-border/64 border-t",
                  active ? "bg-accent" : "hover:bg-accent/60",
                ].join(" ")}
                key={`${fingerprint}:${occurrence}`}
                onClick={() => onSelect(row)}
              >
                {columns.map((column) => (
                  <td className="max-w-72 truncate px-1.5 py-1" key={column}>
                    {cellText(row[column])}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 ? (
        <p className="px-2 py-3 text-muted-foreground text-xs">
          {snapshot.data ? "Строк нет." : "Нет данных. Загрузите выборку."}
        </p>
      ) : null}
    </div>
  );
}
