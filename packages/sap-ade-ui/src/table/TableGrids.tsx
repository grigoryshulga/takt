import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  CopyIcon,
  FilterIcon,
  GripVerticalIcon,
  MoreHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { abapRowValue, cellText, returnedFields, type TableSnapshot } from "../core/models";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import {
  ColumnResizeHandle,
  POPOVER_CLASS,
  SapKeyGlyph,
  useResizableColumns,
  type ColumnVisibilityItem,
} from "./ColumnsPopover";

type Opt<T> = T | undefined;
export interface TableSort {
  readonly column: string;
  readonly direction: number;
}
export type StructureColumnId =
  | "fieldname"
  | "keyflag"
  | "rollname"
  | "domname"
  | "datatype"
  | "leng"
  | "description";

export const STRUCTURE_COLUMN_ITEMS: readonly ColumnVisibilityItem[] = [
  { id: "fieldname", label: "Поле", locked: true },
  { id: "keyflag", label: "Ключ" },
  { id: "rollname", label: "Элемент данных" },
  { id: "domname", label: "Домен" },
  { id: "datatype", label: "Тип" },
  { id: "leng", label: "Длина" },
  { id: "description", label: "Описание" },
];
export const DEFAULT_STRUCTURE_COLUMNS: readonly StructureColumnId[] = [
  "fieldname",
  "keyflag",
  "domname",
  "datatype",
  "leng",
  "description",
];
export const STRUCT_WIDTHS: Readonly<Record<StructureColumnId, number>> = {
  fieldname: 148,
  keyflag: 52,
  rollname: 152,
  domname: 144,
  datatype: 68,
  leng: 68,
  description: 220,
};
export const formatAbapWhereCondition = (field: string, raw: unknown) =>
  `${field.trim().toUpperCase()} = '${(raw == null ? "" : String(raw)).replace(/'/g, "''")}'`;

export interface SapDataGridColumn<Row> {
  readonly id: string;
  readonly label: string;
  readonly width?: Opt<number>;
  readonly minWidth?: Opt<number>;
  readonly align?: Opt<"left" | "center" | "right">;
  readonly mono?: Opt<boolean>;
  readonly isKey?: Opt<boolean>;
  readonly filtered?: Opt<boolean>;
  readonly sortable?: Opt<boolean>;
  readonly headerClassName?: Opt<string>;
  readonly cellClassName?: Opt<string>;
  readonly renderHeader?: Opt<(sortNode: ReactNode) => ReactNode>;
  readonly headerExtra?: Opt<ReactNode>;
  readonly renderCell: (row: Row, rowIndex: number) => ReactNode;
  readonly cellRaw?: Opt<(row: Row) => unknown>;
  readonly cellText?: Opt<(row: Row) => string>;
  readonly dataCellAttrs?: Opt<(row: Row) => Readonly<Record<string, string | undefined>>>;
}

export interface SapDataGridProps<Row> {
  readonly columns: readonly SapDataGridColumn<Row>[];
  readonly rows: readonly Row[];
  readonly rowKey?: Opt<(row: Row, index: number) => string>;
  readonly defaultWidth?: Opt<number>;
  readonly sort?: Opt<{ readonly column: string; readonly dir: "asc" | "desc" } | null>;
  readonly onSort?: Opt<(columnId: string) => void>;
  readonly showIdleSortIcon?: Opt<boolean>;
  readonly draggableColumns?: Opt<boolean>;
  readonly onReorderColumns?: Opt<(fromId: string, toId: string) => void>;
  readonly onRowClick?: Opt<(row: Row, index: number) => void>;
  readonly isRowSelected?: Opt<(row: Row, index: number) => boolean>;
  readonly rowClassName?: Opt<string>;
  readonly tableClassName?: Opt<string>;
  readonly scrollSlot?: Opt<string>;
  readonly tableSlot?: Opt<string>;
  readonly rowSlot?: Opt<string>;
  readonly emptyMessage?: Opt<string | null>;
  readonly onQuickCellFilter?: Opt<(columnId: string, op: "eq" | "neq", raw: unknown) => void>;
}

const DRAG_IDLE =
  "w-0 overflow-hidden opacity-0 group-hover/th:w-3 group-hover/th:opacity-100 group-focus-within/th:w-3 group-focus-within/th:opacity-100";
const MENU_BTN =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent/70";
const THEAD_CLS =
  "sticky top-0 z-10 border-b border-border/60 bg-muted/85 text-left font-medium text-2xs text-muted-foreground backdrop-blur-xs";

export function SapDataGrid<Row>(p: SapDataGridProps<Row>) {
  const {
    columns,
    rows,
    defaultWidth = 128,
    sort,
    onSort,
    draggableColumns = false,
    onReorderColumns,
    onRowClick,
    isRowSelected,
    onQuickCellFilter,
  } = p;
  const defW = useMemo(
    () => Object.fromEntries(columns.map((c) => [c.id, c.width ?? defaultWidth])),
    [columns, defaultWidth],
  );
  const { widths, getWidth, startResize } = useResizableColumns(defW);
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    col: string;
    raw: unknown;
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses floating cell quick-filter menu on outside pointerdown or Escape
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const minW = columns.reduce((s, c) => s + getWidth(c.id, c.width ?? defaultWidth), 0);
  const openMenu = (e: MouseEvent, col: string, raw: unknown, text: string) => {
    if (!onQuickCellFilter) return;
    e.preventDefault();
    e.stopPropagation();
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    setMenu({
      col,
      raw,
      text: text || "(пусто)",
      x: Math.min(Math.max(8, e.clientX), Math.max(8, vw - 232)),
      y: Math.min(Math.max(8, e.clientY + 4), Math.max(8, vh - 116)),
    });
  };

  const seen = new Map<string, number>();
  return (
    <div
      className="relative min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both"
      data-slot={p.scrollSlot}
    >
      <table
        className={cn(
          "w-full table-fixed caption-bottom border-collapse text-2xs",
          p.tableClassName,
        )}
        data-slot={p.tableSlot}
        style={minW > 0 ? { minWidth: `${minW}px` } : undefined}
      >
        <colgroup>
          {columns.map((c, i) => {
            const w =
              i === columns.length - 1 && widths[c.id] === undefined
                ? undefined
                : getWidth(c.id, c.width ?? defaultWidth);
            return <col key={c.id} style={w ? { width: `${w}px` } : undefined} />;
          })}
        </colgroup>
        <thead className={THEAD_CLS}>
          <tr className="h-7">
            {columns.map((col) => {
              const isSorted = sort?.column === col.id;
              const sortIcon = isSorted ? (
                sort.dir === "asc" ? (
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
              ) : p.showIdleSortIcon ? (
                <ArrowUpDownIcon aria-hidden className="size-2.5 shrink-0 opacity-60" />
              ) : null;
              const sortBtn =
                col.sortable && onSort ? (
                  <button
                    aria-label={`Сортировать по ${col.label}`}
                    className={cn(
                      "inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1 truncate py-0.5 text-left outline-none hover:text-foreground",
                      col.align === "right" && "justify-end text-right",
                    )}
                    data-slot="dataset-th-sort"
                    onClick={() => onSort(col.id)}
                    type="button"
                  >
                    {col.isKey ? <SapKeyGlyph className="size-3" /> : null}
                    <span className="min-w-0 truncate">{col.label}</span>
                    {sortIcon}
                  </button>
                ) : (
                  <span className="block truncate">{col.label}</span>
                );

              return (
                <th
                  className={cn(
                    "group/th relative h-7 select-none whitespace-nowrap px-2 align-middle font-medium",
                    col.align === "center" && "text-center",
                    col.align === "right" && "text-right",
                    col.mono && "font-mono",
                    col.filtered
                      ? "text-[var(--sap-env-dev-fg)]"
                      : col.isKey
                        ? "text-foreground"
                        : "text-muted-foreground",
                    dragCol === col.id && "opacity-60",
                    col.headerClassName,
                  )}
                  data-column={col.id}
                  data-filtered={col.filtered ? "true" : undefined}
                  draggable={draggableColumns || undefined}
                  key={col.id}
                  onDragEnd={draggableColumns ? () => setDragCol(null) : undefined}
                  onDragOver={draggableColumns ? (e) => e.preventDefault() : undefined}
                  onDragStart={
                    draggableColumns
                      ? (e) => {
                          setDragCol(col.id);
                          e.dataTransfer.setData("text/plain", col.id);
                        }
                      : undefined
                  }
                  onDrop={
                    draggableColumns
                      ? (e) => {
                          e.preventDefault();
                          const src = dragCol || e.dataTransfer.getData("text/plain");
                          if (src && src !== col.id) onReorderColumns?.(src, col.id);
                          setDragCol(null);
                        }
                      : undefined
                  }
                >
                  <div
                    className={cn(
                      "flex min-w-0 items-center gap-1 pr-1",
                      col.align === "right" && "justify-end",
                      col.align === "center" && "justify-center",
                    )}
                  >
                    {draggableColumns && (
                      <span
                        aria-hidden
                        className={cn(
                          "inline-flex shrink-0 cursor-grab items-center text-muted-foreground/70 transition-opacity",
                          dragCol === col.id ? "opacity-100" : DRAG_IDLE,
                        )}
                        data-drag-handle-visibility="hover-only"
                        data-slot="dataset-th-drag-handle"
                      >
                        <GripVerticalIcon className="size-3" />
                      </span>
                    )}
                    {col.renderHeader ? col.renderHeader(sortBtn) : sortBtn}
                    {col.headerExtra}
                  </div>
                  <ColumnResizeHandle
                    columnLabel={col.label}
                    onPointerDown={(e) => startResize(col.id, e, col.minWidth ?? 56)}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/45">
          {rows.map((row, ri) => {
            const baseKey = p.rowKey ? p.rowKey(row, ri) : String(ri);
            const occ = seen.get(baseKey) ?? 0;
            seen.set(baseKey, occ + 1);
            const sel = Boolean(isRowSelected?.(row, ri));
            return (
              <tr
                className={cn(
                  "h-8",
                  onRowClick && "cursor-pointer",
                  sel ? "bg-accent font-medium text-foreground" : "hover:bg-accent/55",
                  p.rowClassName,
                )}
                data-row-index={ri}
                data-slot={p.rowSlot}
                data-state={sel ? "selected" : undefined}
                key={`${baseKey}#${occ}`}
                onClick={onRowClick ? () => onRowClick(row, ri) : undefined}
              >
                {columns.map((col) => {
                  const text = col.cellText?.(row) ?? "";
                  const raw = col.cellRaw?.(row);
                  const extraAttrs = col.dataCellAttrs?.(row);
                  return (
                    <td
                      className={cn(
                        "group/cell relative h-8 max-w-0 truncate whitespace-nowrap px-2 py-0 align-middle",
                        col.align === "right" && "text-right tabular-nums",
                        col.align === "center" && "text-center",
                        col.mono && "font-mono tabular-nums",
                        col.cellClassName,
                      )}
                      data-cell-column={col.id}
                      {...extraAttrs}
                      key={col.id}
                      onContextMenu={
                        onQuickCellFilter ? (e) => openMenu(e, col.id, raw, text) : undefined
                      }
                    >
                      {onQuickCellFilter ? (
                        <div
                          className={cn(
                            "flex min-w-0 items-center gap-1",
                            col.align === "right" && "justify-end",
                          )}
                        >
                          <span className="min-w-0 flex-1 truncate">{col.renderCell(row, ri)}</span>
                          <button
                            aria-label={`Действия ${text || "пусто"}`}
                            className="inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/cell:opacity-100"
                            data-slot="dataset-cell-menu-trigger"
                            onClick={(e) => openMenu(e, col.id, raw, text)}
                            type="button"
                          >
                            <MoreHorizontalIcon className="size-3" />
                          </button>
                        </div>
                      ) : (
                        col.renderCell(row, ri)
                      )}
                    </td>
                  );
                })}
              </tr>
            );
          })}
        </tbody>
      </table>
      {p.emptyMessage ? (
        <p className="px-3 py-4 text-muted-foreground text-xs">{p.emptyMessage}</p>
      ) : null}
      {menu && onQuickCellFilter ? (
        <div
          className={cn("fixed z-50 flex w-56 flex-col gap-0.5 p-1", POPOVER_CLASS)}
          data-slot="dataset-cell-menu"
          ref={menuRef}
          role="menu"
          style={{ left: `${menu.x}px`, top: `${menu.y}px` }}
        >
          <button
            className={MENU_BTN}
            data-slot="dataset-cell-filter-eq"
            onClick={() => {
              onQuickCellFilter(menu.col, "eq", menu.raw);
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <FilterIcon aria-hidden className="size-3.5 shrink-0 text-[var(--sap-env-dev-fg)]" />
            <span className="truncate">Фильтровать = {menu.text}</span>
          </button>
          <button
            className={MENU_BTN}
            data-slot="dataset-cell-filter-neq"
            onClick={() => {
              onQuickCellFilter(menu.col, "neq", menu.raw);
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <XIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="truncate">Исключить ≠ {menu.text}</span>
          </button>
          <button
            className={cn(MENU_BTN, "text-muted-foreground")}
            data-slot="dataset-cell-copy"
            onClick={() => {
              void copyToClipboard(menu.text);
              setMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <CopyIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">Копировать значение</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function TableRowDrawer({
  snapshot,
  row,
  pending = false,
  onClose,
  onFilterWhere,
}: {
  readonly snapshot: TableSnapshot;
  readonly row: Readonly<Record<string, unknown>>;
  readonly pending?: Opt<boolean>;
  readonly onClose: () => void;
  readonly onFilterWhere?: Opt<(clause: string) => void>;
}) {
  const fields = returnedFields(snapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the row drawer from a global Escape key listener while mounted
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <aside
      className="flex max-h-[45%] min-h-0 min-w-0 shrink-0 flex-col gap-2 border-border/60 border-t bg-card/90 px-3.5 py-2.5 surface-glass"
      data-slot="sap-table-row-drawer"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex h-5 shrink-0 items-center rounded-sm bg-accent px-1.5 font-medium font-mono text-3xs text-accent-foreground leading-none">
          Строка
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-3xs text-muted-foreground tabular-nums">
          {fields.length ? `${fields.length} полей` : ""}
        </span>
        <SapButton
          onClick={() => void copyToClipboard(abapRowValue(fields, row))}
          size="xs"
          variant="ghost"
        >
          ABAP VALUE
        </SapButton>
        <SapButton
          onClick={() =>
            void copyToClipboard(fields.map((f) => String(row[f.fieldname] ?? "")).join("\t"))
          }
          size="xs"
          variant="outline"
        >
          Копировать TSV
        </SapButton>
        <SapIconButton icon={XIcon} label="Закрыть строку" onClick={onClose} size="icon-sm" />
      </div>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
        <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1">
          {fields.map((f) => {
            const clause = formatAbapWhereCondition(f.fieldname, row[f.fieldname]);
            return (
              <div className="group contents" key={f.fieldname}>
                <dt className="min-w-0 truncate font-mono text-muted-foreground text-2xs">
                  {f.fieldname}
                </dt>
                <dd className="min-w-0 break-words font-mono text-2xs tabular-nums">
                  {cellText(row[f.fieldname]) || "-"}
                </dd>
                <div className="flex shrink-0 items-center">
                  {onFilterWhere ? (
                    <SapIconButton
                      className="size-5 opacity-60 hover:opacity-100"
                      disabled={pending}
                      icon={FilterIcon}
                      label={`Фильтр WHERE: ${clause}`}
                      onClick={() => onFilterWhere(clause)}
                      size="icon-sm"
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </dl>
      </div>
    </aside>
  );
}
