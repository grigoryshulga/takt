import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  FilterIcon,
  GripVerticalIcon,
  MoreHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { cn } from "../core/ui/cn";
import { useSapHost } from "../host/SapHostContext";
import { ColumnResizeHandle, POPOVER_CLASS, useResizableColumns } from "../table/ColumnsPopover";
import { DataExplorerFilterPopover } from "./DataExplorerPopovers";
import type {
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDatasetColumnSchema,
  SapDatasetFilter,
} from "./types";
import {
  formatCellValue,
  isMonospaceColumn,
  isNumericColumn,
  reorderColumnList,
  resolveColumnLabel,
} from "./utils";

const DRAG_IDLE =
  "w-0 overflow-hidden opacity-0 group-hover/th:w-3 group-hover/th:opacity-100 group-focus-within/th:w-3 group-focus-within/th:opacity-100";
const MENU_BTN =
  "flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs hover:bg-accent/70";

function defaultW(col: SapDatasetColumnSchema, full: boolean): number {
  if (isNumericColumn(col) || col.sapType?.trim().toUpperCase() === "DATS") return full ? 128 : 108;
  if (col.length > 0 && col.length <= 6) return full ? 96 : 82;
  return col.length > 24 ? (full ? 230 : 168) : full ? 140 : 116;
}

export function DataExplorerGrid({
  client,
  datasetId,
  workspaceId,
  workspaceRoot,
  surface,
  visibleColumns,
  orderedColumnNames,
  rows,
  sort,
  filters,
  globalSearch,
  openFilterColumn,
  onOpenFilterColumnChange,
  onToggleSort,
  onApplyFilter,
  onReorderColumns,
  onQuickCellFilter,
}: {
  readonly client: SapApiClient;
  readonly datasetId: string;
  readonly workspaceId?: string | null | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly surface: SapDataExplorerSurface;
  readonly visibleColumns: readonly SapDatasetColumnSchema[];
  readonly orderedColumnNames: readonly string[];
  readonly rows: readonly Readonly<Record<string, unknown>>[];
  readonly sort: SapDataExplorerSort | null;
  readonly filters: readonly SapDatasetFilter[];
  readonly globalSearch?: string | undefined;
  readonly openFilterColumn: string | null;
  readonly onOpenFilterColumnChange: (col: string | null) => void;
  readonly onToggleSort: (col: string) => void;
  readonly onApplyFilter: (col: string, next: SapDatasetFilter | null) => void;
  readonly onReorderColumns: (order: readonly string[]) => void;
  readonly onQuickCellFilter: (col: string, op: "eq" | "neq", raw: unknown) => void;
}) {
  const HostTooltip = useSapHost().controls.Tooltip;
  const isFull = surface === "fullscreen";
  const defW = useMemo(
    () => Object.fromEntries(visibleColumns.map((c) => [c.name, defaultW(c, isFull)])),
    [isFull, visibleColumns],
  );
  const { widths, getWidth, startResize } = useResizableColumns(defW);
  const fltMap = useMemo(() => new Map(filters.map((f) => [f.field, f])), [filters]);
  const [dragCol, setDragCol] = useState<string | null>(null);
  const [menu, setMenu] = useState<{
    ri: number;
    col: string;
    raw: unknown;
    text: string;
    x: number;
    y: number;
  } | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses floating cell quick-filter menu on outside pointerdown or Escape key
  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null);
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("pointerdown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const minW = visibleColumns.reduce((s, c) => s + getWidth(c.name, defaultW(c, isFull)), 0);
  const pkCol =
    visibleColumns.find((c) => c.key && c.name.toUpperCase() !== "MANDT")?.name ??
    visibleColumns[0]?.name ??
    null;
  const openMenu = (e: MouseEvent, ri: number, col: string, raw: unknown, text: string) => {
    e.preventDefault();
    e.stopPropagation();
    const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
    const vh = typeof window !== "undefined" ? window.innerHeight : 800;
    setMenu({
      ri,
      col,
      raw,
      text: text || "(пусто)",
      x: Math.min(Math.max(8, e.clientX), Math.max(8, vw - 232)),
      y: Math.min(Math.max(8, e.clientY + 4), Math.max(8, vh - 116)),
    });
  };

  return (
    <div
      className="relative min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both"
      data-slot="dataset-grid-scroll"
    >
      <table
        className={cn(
          "w-full table-fixed caption-bottom border-collapse",
          isFull ? "text-xs" : "text-2xs",
        )}
        data-slot="dataset-grid-table"
        style={minW > 0 ? { minWidth: `${minW}px` } : undefined}
      >
        <colgroup>
          {visibleColumns.map((c, i) => {
            const w =
              i === visibleColumns.length - 1 && widths[c.name] === undefined
                ? undefined
                : getWidth(c.name, defaultW(c, isFull));
            return <col key={c.name} style={w ? { width: `${w}px` } : undefined} />;
          })}
        </colgroup>
        <thead className="sticky top-0 z-10 border-b border-border/60 bg-muted/85 text-left font-medium text-2xs text-muted-foreground backdrop-blur-xs">
          <tr className="h-8">
            {visibleColumns.map((col) => {
              const lbl = resolveColumnLabel(col);
              const af = fltMap.get(col.name);
              const isNum = isNumericColumn(col);
              const tip = (
                <span className="inline-flex items-center gap-2">
                  <span className="font-medium">{lbl}</span>
                  <span className="font-mono text-2xs text-[var(--sap-env-dev-fg)]">
                    {col.name}
                  </span>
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
              return (
                <th
                  className={cn(
                    "group/th relative h-8 select-none whitespace-nowrap px-2 align-middle font-medium",
                    af ? "text-[var(--sap-env-dev-fg)]" : "text-muted-foreground",
                    dragCol === col.name && "opacity-60",
                  )}
                  data-column={col.name}
                  data-filtered={af ? "true" : undefined}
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
                      onReorderColumns(
                        reorderColumnList(orderedColumnNames, src, col.name, "before"),
                      );
                    setDragCol(null);
                  }}
                >
                  <div
                    className={cn("flex min-w-0 items-center gap-1 pr-1", isNum && "justify-end")}
                  >
                    <span
                      aria-hidden
                      className={cn(
                        "inline-flex shrink-0 cursor-grab items-center text-muted-foreground/70 transition-opacity",
                        dragCol === col.name ? "opacity-100" : DRAG_IDLE,
                      )}
                      data-drag-handle-visibility="hover-only"
                      data-slot="dataset-th-drag-handle"
                    >
                      <GripVerticalIcon className="size-3" />
                    </span>
                    <HostTooltip delay={200} label={tip} side="bottom">
                      <button
                        aria-label={`Сортировать по ${lbl}`}
                        className={cn(
                          "inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1 truncate py-0.5 text-left outline-none hover:text-foreground",
                          isNum && "justify-end text-right",
                        )}
                        data-slot="dataset-th-sort"
                        onClick={() => onToggleSort(col.name)}
                        type="button"
                      >
                        <span className="min-w-0 truncate">{lbl}</span>
                        {sort?.column === col.name ? (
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
                        ) : null}
                      </button>
                    </HostTooltip>
                    <DataExplorerFilterPopover
                      activeFilter={af}
                      allFilters={filters}
                      client={client}
                      column={col}
                      datasetId={datasetId}
                      globalSearch={globalSearch}
                      onApply={(n) => onApplyFilter(col.name, n)}
                      onOpenChange={(o) => onOpenFilterColumnChange(o ? col.name : null)}
                      open={openFilterColumn === col.name}
                      trigger={fltBtn}
                      workspaceId={workspaceId}
                      workspaceRoot={workspaceRoot}
                    />
                  </div>
                  <ColumnResizeHandle
                    columnLabel={lbl}
                    onPointerDown={(e) => startResize(col.name, e, 64)}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {(() => {
            const seen = new Map<string, number>();
            return rows.map((row, ri) => {
              const base =
                visibleColumns
                  .slice(0, 3)
                  .map((c) => String(row[c.name] ?? ""))
                  .join("|") || "row";
              const occ = (seen.get(base) ?? 0) + 1;
              seen.set(base, occ);
              return (
                <tr
                  className={cn(isFull ? "h-8" : "h-7.5", "hover:bg-accent/60")}
                  data-row-index={ri}
                  data-slot="dataset-grid-row"
                  key={`${base}#${occ}`}
                >
                  {visibleColumns.map((col) => {
                    const raw = row[col.name];
                    const text = formatCellValue(raw, col);
                    const isNum = isNumericColumn(col);
                    return (
                      <td
                        className={cn(
                          "group/cell relative max-w-0 truncate px-2 align-middle",
                          isNum && "text-right tabular-nums",
                          isMonospaceColumn(col) && "font-mono tabular-nums",
                          col.name === pkCol
                            ? "font-medium text-[var(--sap-env-dev-fg)]"
                            : "text-foreground",
                        )}
                        data-cell-column={col.name}
                        key={col.name}
                        onContextMenu={(e) => openMenu(e, ri, col.name, raw, text)}
                      >
                        <div
                          className={cn("flex min-w-0 items-center gap-1", isNum && "justify-end")}
                        >
                          <span className="min-w-0 flex-1 truncate">{text}</span>
                          <button
                            aria-label={`Действия ${text || "пусто"}`}
                            className="inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/cell:opacity-100"
                            data-slot="dataset-cell-menu-trigger"
                            onClick={(e) => openMenu(e, ri, col.name, raw, text)}
                            type="button"
                          >
                            <MoreHorizontalIcon className="size-3" />
                          </button>
                        </div>
                      </td>
                    );
                  })}
                </tr>
              );
            });
          })()}
        </tbody>
      </table>
      {menu ? (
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
              void globalThis.navigator?.clipboard?.writeText(menu.text);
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
