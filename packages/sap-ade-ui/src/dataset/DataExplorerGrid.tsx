import {
  ArrowDownIcon,
  ArrowUpIcon,
  CopyIcon,
  FilterIcon,
  GripVerticalIcon,
  MoreHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type DragEvent, type MouseEvent } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { cn } from "../core/ui/cn";
import { useSapHost } from "../host/SapHostContext";
import { ColumnResizeHandle, useResizableColumns } from "../table/ColumnsPopover";
import { DataExplorerFilterPopover } from "./DataExplorerFilterPopover";
import type {
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDatasetColumnSchema,
  SapDatasetFilter,
} from "./types";
import {
  formatCellValue,
  formatColumnSapType,
  isMonospaceColumn,
  isNumericColumn,
  reorderColumnList,
  resolveColumnLabel,
} from "./utils";

export interface DataExplorerGridProps {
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
  readonly onOpenFilterColumnChange: (columnName: string | null) => void;
  readonly onToggleSort: (columnName: string) => void;
  readonly onApplyFilter: (columnName: string, nextFilter: SapDatasetFilter | null) => void;
  readonly onReorderColumns: (nextOrder: readonly string[]) => void;
  readonly onQuickCellFilter: (columnName: string, op: "eq" | "neq", rawValue: unknown) => void;
}

interface CellMenuState {
  readonly rowIndex: number;
  readonly columnName: string;
  readonly rawValue: unknown;
  readonly displayValue: string;
  readonly x: number;
  readonly y: number;
}

function defaultColumnWidth(
  column: SapDatasetColumnSchema,
  surface: SapDataExplorerSurface,
): number {
  if (isNumericColumn(column)) return surface === "fullscreen" ? 132 : 108;
  const sapType = column.sapType?.trim().toUpperCase() ?? "";
  if (sapType === "DATS") return surface === "fullscreen" ? 124 : 108;
  if (column.length > 0 && column.length <= 6) return surface === "fullscreen" ? 96 : 82;
  if (column.length > 24) return surface === "fullscreen" ? 230 : 168;
  return surface === "fullscreen" ? 140 : 116;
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
}: DataExplorerGridProps) {
  const { controls } = useSapHost();
  const HostTooltip = controls.Tooltip;
  const defaultWidths = useMemo(
    () =>
      Object.fromEntries(visibleColumns.map((col) => [col.name, defaultColumnWidth(col, surface)])),
    [surface, visibleColumns],
  );
  const { widths, getWidth, startResize } = useResizableColumns(defaultWidths);
  const filtersByField = useMemo(
    () => new Map(filters.map((filter) => [filter.field, filter])),
    [filters],
  );

  const [draggedCol, setDraggedCol] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    readonly col: string;
    readonly position: "before" | "after";
  } | null>(null);
  const [cellMenu, setCellMenu] = useState<CellMenuState | null>(null);
  const cellMenuRef = useRef<HTMLDivElement | null>(null);

  // Close cell context menu on outside click or Escape.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses floating cell quick-filter menu on outside pointerdown or Escape key
  useEffect(() => {
    if (!cellMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (cellMenuRef.current?.contains(event.target as Node)) return;
      setCellMenu(null);
    };
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setCellMenu(null);
    };
    window.addEventListener("pointerdown", handlePointerDown);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handlePointerDown);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [cellMenu]);

  const minTableWidth = visibleColumns.reduce(
    (sum, col) => sum + getWidth(col.name, defaultColumnWidth(col, surface)),
    0,
  );

  const handleHeaderDragStart = (event: DragEvent<HTMLTableCellElement>, colName: string) => {
    setDraggedCol(colName);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", colName);
  };

  const handleHeaderDragOver = (event: DragEvent<HTMLTableCellElement>, targetName: string) => {
    if (!draggedCol || draggedCol === targetName) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const position: "before" | "after" =
      event.clientX >= rect.left + rect.width / 2 ? "after" : "before";
    setDropTarget((prev) =>
      prev?.col === targetName && prev.position === position ? prev : { col: targetName, position },
    );
  };

  const handleHeaderDrop = (event: DragEvent<HTMLTableCellElement>, targetName: string) => {
    event.preventDefault();
    const source = draggedCol || event.dataTransfer.getData("text/plain");
    if (source && source !== targetName) {
      const position = dropTarget?.col === targetName ? dropTarget.position : "before";
      onReorderColumns(reorderColumnList(orderedColumnNames, source, targetName, position));
    }
    setDraggedCol(null);
    setDropTarget(null);
  };

  const handleHeaderDragEnd = () => {
    setDraggedCol(null);
    setDropTarget(null);
  };

  const openCellActionMenu = (
    event: MouseEvent,
    rowIndex: number,
    column: SapDatasetColumnSchema,
    rawValue: unknown,
    displayValue: string,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    const menuWidth = 224;
    const menuHeight = 108;
    const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
    const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
    const x = Math.min(Math.max(8, event.clientX), Math.max(8, viewportW - menuWidth - 8));
    const y = Math.min(Math.max(8, event.clientY + 4), Math.max(8, viewportH - menuHeight - 8));
    setCellMenu({
      rowIndex,
      columnName: column.name,
      rawValue,
      displayValue: displayValue || "(пусто)",
      x,
      y,
    });
  };

  const primaryKeyColName = useMemo(() => {
    const keyCol = visibleColumns.find((col) => col.key && col.name.toUpperCase() !== "MANDT");
    return keyCol?.name ?? visibleColumns[0]?.name ?? null;
  }, [visibleColumns]);

  const keyedRows = useMemo(() => {
    const seen = new Map<string, number>();
    const keyCols = visibleColumns.filter((col) => col.key).slice(0, 3);
    const sigCols = keyCols.length > 0 ? keyCols : visibleColumns.slice(0, 3);
    return rows.map((row) => {
      const base = sigCols.map((col) => String(row[col.name] ?? "")).join("\u001f") || "row";
      const count = (seen.get(base) ?? 0) + 1;
      seen.set(base, count);
      return { key: `${base}#${count}`, row };
    });
  }, [rows, visibleColumns]);

  const rowHeightClass = surface === "fullscreen" ? "h-8" : "h-7.5";
  const textSizeClass = surface === "fullscreen" ? "text-xs" : "text-2xs";

  return (
    <div
      className="relative min-h-0 min-w-0 flex-1 overflow-auto scrollbar-gutter-both"
      data-slot="dataset-grid-scroll"
    >
      <table
        className={cn("w-full table-fixed caption-bottom border-collapse", textSizeClass)}
        data-slot="dataset-grid-table"
        style={minTableWidth > 0 ? { minWidth: `${minTableWidth}px` } : undefined}
      >
        <colgroup>
          {visibleColumns.map((col, index) => {
            const isLast = index === visibleColumns.length - 1;
            const explicitWidth = widths[col.name];
            const width =
              isLast && explicitWidth === undefined
                ? undefined
                : getWidth(col.name, defaultColumnWidth(col, surface));
            return <col key={col.name} style={width ? { width: `${width}px` } : undefined} />;
          })}
        </colgroup>
        <thead className="sticky top-0 z-10 border-b border-border/60 bg-muted/85 text-left font-medium text-2xs text-muted-foreground backdrop-blur-xs">
          <tr className="h-8">
            {visibleColumns.map((col) => {
              const humanLabel = resolveColumnLabel(col);
              const sapType = formatColumnSapType(col);
              const activeFilter = filtersByField.get(col.name);
              const isSorted = sort?.column === col.name;
              const isNumeric = isNumericColumn(col);
              const isDraggingThis = draggedCol === col.name;
              const isDropBefore = dropTarget?.col === col.name && dropTarget.position === "before";
              const isDropAfter = dropTarget?.col === col.name && dropTarget.position === "after";

              return (
                <th
                  className={cn(
                    "group/th relative h-8 select-none whitespace-nowrap px-2 align-middle font-medium transition-colors",
                    activeFilter ? "text-[var(--sap-env-dev-fg)]" : "text-muted-foreground",
                    isDraggingThis && "bg-accent/50 opacity-70",
                  )}
                  data-column={col.name}
                  data-filtered={activeFilter ? "true" : undefined}
                  draggable
                  key={col.name}
                  onDragEnd={handleHeaderDragEnd}
                  onDragOver={(event) => handleHeaderDragOver(event, col.name)}
                  onDragStart={(event) => handleHeaderDragStart(event, col.name)}
                  onDrop={(event) => handleHeaderDrop(event, col.name)}
                >
                  {/* Crisp 2px vertical drop indicator overlay */}
                  {isDropBefore ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-y-0 left-0 z-30 w-0.5 bg-[var(--sap-cta-batch)]"
                      data-slot="dataset-th-drop-line"
                    />
                  ) : null}
                  {isDropAfter ? (
                    <span
                      aria-hidden
                      className="pointer-events-none absolute inset-y-0 right-0 z-30 w-0.5 bg-[var(--sap-cta-batch)]"
                      data-slot="dataset-th-drop-line"
                    />
                  ) : null}

                  <div
                    className={cn(
                      "flex min-w-0 items-center gap-1 pr-1",
                      isNumeric && "justify-end",
                    )}
                  >
                    {/* Polish #2: drag handle visible ONLY on hover/focus/drag */}
                    <span
                      aria-hidden
                      className={cn(
                        "inline-flex shrink-0 cursor-grab items-center text-muted-foreground/70 transition-opacity active:cursor-grabbing",
                        isDraggingThis
                          ? "opacity-100"
                          : "w-0 overflow-hidden opacity-0 group-hover/th:w-3 group-hover/th:opacity-100 group-focus-within/th:w-3 group-focus-within/th:opacity-100",
                      )}
                      data-drag-handle-visibility="hover-only"
                      data-slot="dataset-th-drag-handle"
                    >
                      <GripVerticalIcon className="size-3" />
                    </span>

                    <HostTooltip
                      delay={200}
                      label={
                        <span className="inline-flex items-center gap-2">
                          <span className="font-medium text-foreground">{humanLabel}</span>
                          <span className="font-mono text-2xs text-[var(--sap-env-dev-fg)]">
                            {col.name}
                          </span>
                          <span className="font-mono text-3xs text-muted-foreground">
                            {sapType}
                          </span>
                        </span>
                      }
                      side="bottom"
                    >
                      <button
                        aria-label={`Сортировать по колонке ${humanLabel} (${col.name})`}
                        className={cn(
                          "inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1 truncate rounded-sm py-0.5 text-left outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isNumeric && "justify-end text-right",
                        )}
                        data-slot="dataset-th-sort"
                        onClick={() => onToggleSort(col.name)}
                        type="button"
                      >
                        <span className="min-w-0 truncate">{humanLabel}</span>
                        {isSorted ? (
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
                      activeFilter={activeFilter}
                      allFilters={filters}
                      client={client}
                      column={col}
                      datasetId={datasetId}
                      globalSearch={globalSearch}
                      onApply={(nextFilter) => onApplyFilter(col.name, nextFilter)}
                      onOpenChange={(nextOpen) =>
                        onOpenFilterColumnChange(nextOpen ? col.name : null)
                      }
                      open={openFilterColumn === col.name}
                      trigger={
                        <button
                          aria-label={`Фильтр по колонке ${humanLabel}`}
                          className={cn(
                            "inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            activeFilter
                              ? "text-[var(--sap-env-dev-fg)] hover:bg-[var(--sap-env-dev-surface)]"
                              : "text-muted-foreground/55 hover:bg-accent/70 hover:text-foreground",
                          )}
                          data-filter-active={activeFilter ? "true" : undefined}
                          data-filter-trigger={col.name}
                          data-slot="dataset-th-filter"
                          type="button"
                        >
                          <FilterIcon className="size-3" />
                        </button>
                      }
                      workspaceId={workspaceId}
                      workspaceRoot={workspaceRoot}
                    />
                  </div>

                  <ColumnResizeHandle
                    columnLabel={humanLabel}
                    onPointerDown={(event) => startResize(col.name, event, 64)}
                  />
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody className="divide-y divide-border/60">
          {keyedRows.map(({ key: rowKey, row }, rowIndex) => (
            <tr
              className={cn(rowHeightClass, "transition-colors hover:bg-accent/60")}
              data-row-index={rowIndex}
              data-slot="dataset-grid-row"
              key={rowKey}
            >
              {visibleColumns.map((col) => {
                const rawValue = row[col.name];
                const displayValue = formatCellValue(rawValue, col);
                const isNumeric = isNumericColumn(col);
                const isMono = isMonospaceColumn(col);
                const isPrimary = col.name === primaryKeyColName;
                const isCellMenuActive =
                  cellMenu?.rowIndex === rowIndex && cellMenu.columnName === col.name;

                return (
                  <td
                    className={cn(
                      "group/cell relative max-w-0 truncate px-2 align-middle",
                      isNumeric && "text-right tabular-nums",
                      isMono && "font-mono tabular-nums",
                      isPrimary ? "font-medium text-[var(--sap-env-dev-fg)]" : "text-foreground",
                      isCellMenuActive && "bg-[var(--sap-env-dev-surface)]/80",
                    )}
                    data-cell-column={col.name}
                    key={col.name}
                    onContextMenu={(event) =>
                      openCellActionMenu(event, rowIndex, col, rawValue, displayValue)
                    }
                  >
                    <div
                      className={cn("flex min-w-0 items-center gap-1", isNumeric && "justify-end")}
                    >
                      <span className="min-w-0 flex-1 truncate">{displayValue}</span>
                      <button
                        aria-label={`Действия со значением ${displayValue || "пусто"} в колонке ${resolveColumnLabel(col)}`}
                        className="inline-flex size-4.5 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-0 outline-none transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring group-hover/cell:opacity-100"
                        data-slot="dataset-cell-menu-trigger"
                        onClick={(event) =>
                          openCellActionMenu(event, rowIndex, col, rawValue, displayValue)
                        }
                        type="button"
                      >
                        <MoreHorizontalIcon className="size-3" />
                      </button>
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      {/* Floating cell quick-filter menu */}
      {cellMenu ? (
        <div
          className="fixed z-50 flex w-56 flex-col gap-0.5 rounded-lg border border-border/60 bg-popover p-1 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
          data-slot="dataset-cell-menu"
          ref={cellMenuRef}
          role="menu"
          style={{ left: `${cellMenu.x}px`, top: `${cellMenu.y}px` }}
        >
          <button
            className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-foreground transition-colors hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-slot="dataset-cell-filter-eq"
            onClick={() => {
              onQuickCellFilter(cellMenu.columnName, "eq", cellMenu.rawValue);
              setCellMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <FilterIcon aria-hidden className="size-3.5 shrink-0 text-[var(--sap-env-dev-fg)]" />
            <span className="min-w-0 flex-1 truncate">Фильтровать = {cellMenu.displayValue}</span>
          </button>
          <button
            className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-foreground transition-colors hover:bg-accent/70 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-slot="dataset-cell-filter-neq"
            onClick={() => {
              onQuickCellFilter(cellMenu.columnName, "neq", cellMenu.rawValue);
              setCellMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <XIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">Исключить ≠ {cellMenu.displayValue}</span>
          </button>
          <button
            className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-accent/70 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-slot="dataset-cell-copy"
            onClick={() => {
              void globalThis.navigator?.clipboard?.writeText(cellMenu.displayValue);
              setCellMenu(null);
            }}
            role="menuitem"
            type="button"
          >
            <CopyIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Копировать значение</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
