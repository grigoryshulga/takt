import { Popover } from "@base-ui/react/popover";
import { CheckIcon, Columns3Icon, GripVerticalIcon } from "lucide-react";
import { useMemo, useState, type DragEvent, type KeyboardEvent } from "react";
import { SapButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { cn } from "../core/ui/cn";
import type { SapDatasetColumnSchema } from "./types";
import { reorderColumnList, resolveColumnLabel } from "./utils";

export interface DataExplorerColumnsPopoverProps {
  readonly orderedColumns: readonly SapDatasetColumnSchema[];
  readonly hiddenSet: ReadonlySet<string>;
  readonly emptyColumnNames: readonly string[];
  readonly compact?: boolean | undefined;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggleColumn: (columnName: string, visible: boolean) => void;
  readonly onReorderColumns: (nextOrder: readonly string[]) => void;
  readonly onShowAll: () => void;
  readonly onHideEmpty: () => void;
  readonly onReset: () => void;
}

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
}: DataExplorerColumnsPopoverProps) {
  const [search, setSearch] = useState("");
  const [draggedCol, setDraggedCol] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<{
    readonly col: string;
    readonly position: "before" | "after";
  } | null>(null);

  const totalCount = orderedColumns.length;
  const visibleCount = Math.max(
    totalCount > 0 ? 1 : 0,
    orderedColumns.filter((col) => !hiddenSet.has(col.name)).length,
  );

  const query = search.trim().toLowerCase();
  const filteredColumns = useMemo(() => {
    if (!query) return orderedColumns;
    return orderedColumns.filter((col) => {
      const human = resolveColumnLabel(col).toLowerCase();
      const desc = (col.description ?? "").toLowerCase();
      const code = col.name.toLowerCase();
      return human.includes(query) || desc.includes(query) || code.includes(query);
    });
  }, [orderedColumns, query]);

  const orderedNames = useMemo(() => orderedColumns.map((col) => col.name), [orderedColumns]);

  const canHideEmpty = useMemo(() => {
    if (emptyColumnNames.length === 0) return false;
    const emptySet = new Set(emptyColumnNames);
    const remainingVisible = orderedColumns.filter(
      (col) => !hiddenSet.has(col.name) && !emptySet.has(col.name),
    );
    const currentlyVisibleEmpty = orderedColumns.filter(
      (col) => !hiddenSet.has(col.name) && emptySet.has(col.name),
    );
    return currentlyVisibleEmpty.length > 0 && remainingVisible.length >= 1;
  }, [emptyColumnNames, hiddenSet, orderedColumns]);

  const handleDragStart = (event: DragEvent<HTMLDivElement>, columnName: string) => {
    setDraggedCol(columnName);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", columnName);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>, targetName: string) => {
    if (!draggedCol || draggedCol === targetName) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const position: "before" | "after" =
      event.clientY >= rect.top + rect.height / 2 ? "after" : "before";
    setDropTarget((prev) =>
      prev?.col === targetName && prev.position === position ? prev : { col: targetName, position },
    );
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>, targetName: string) => {
    event.preventDefault();
    const source = draggedCol || event.dataTransfer.getData("text/plain");
    if (source && source !== targetName) {
      const position = dropTarget?.col === targetName ? dropTarget.position : "before";
      onReorderColumns(reorderColumnList(orderedNames, source, targetName, position));
    }
    setDraggedCol(null);
    setDropTarget(null);
  };

  const handleDragEnd = () => {
    setDraggedCol(null);
    setDropTarget(null);
  };

  const handleRowKeyDown = (event: KeyboardEvent<HTMLDivElement>, columnName: string) => {
    if (!event.altKey || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return;
    event.preventDefault();
    const index = orderedNames.indexOf(columnName);
    if (index === -1) return;
    const targetIndex = event.key === "ArrowUp" ? index - 1 : index + 1;
    const neighbor = orderedNames[targetIndex];
    if (!neighbor) return;
    onReorderColumns(
      reorderColumnList(
        orderedNames,
        columnName,
        neighbor,
        event.key === "ArrowUp" ? "before" : "after",
      ),
    );
  };

  const triggerText = compact
    ? `${visibleCount}/${totalCount}`
    : `Колонки (${visibleCount}/${totalCount})`;

  return (
    <Popover.Root
      onOpenChange={(nextOpen) => {
        onOpenChange(nextOpen);
        if (!nextOpen) {
          setSearch("");
          setDraggedCol(null);
          setDropTarget(null);
        }
      }}
      open={open}
    >
      <Popover.Trigger
        render={
          <SapButton
            aria-label={`Колонки (${visibleCount} из ${totalCount})`}
            className={cn(
              "h-7 gap-1.5 px-2 text-xs tabular-nums",
              open &&
                "border-[var(--sap-cta-batch)]/60 bg-[var(--sap-env-dev-surface)]/70 text-foreground",
            )}
            data-slot="dataset-columns-trigger"
            size="xs"
            variant="outline"
          />
        }
      >
        <Columns3Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="whitespace-nowrap">{triggerText}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className="flex max-h-88 w-72 max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-lg border border-border/60 bg-popover text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-slot="dataset-columns-popover"
          >
            <div className="border-b border-border/60 p-2">
              <SapSearchInput
                aria-label="Поиск колонок по имени или коду"
                className="h-7 text-xs"
                data-testid="dataset-columns-search"
                onChange={(event) => setSearch(event.currentTarget.value)}
                placeholder="Поиск по имени или коду..."
                size="compact"
                value={search}
              />
            </div>

            <div
              className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5 scrollbar-gutter-both"
              data-slot="dataset-columns-list"
            >
              {filteredColumns.map((col) => {
                const visible = !hiddenSet.has(col.name);
                const disableUncheck = visible && visibleCount <= 1;
                const humanLabel = resolveColumnLabel(col);
                const isDropBefore =
                  dropTarget?.col === col.name && dropTarget.position === "before";
                const isDropAfter = dropTarget?.col === col.name && dropTarget.position === "after";

                return (
                  <div
                    className={cn(
                      "relative flex h-7.5 min-w-0 items-center gap-1.5 rounded-md px-1.5 text-xs transition-colors",
                      draggedCol === col.name ? "opacity-50" : "hover:bg-accent/60",
                    )}
                    data-column-item={col.name}
                    draggable
                    key={col.name}
                    onDragEnd={handleDragEnd}
                    onDragOver={(event) => handleDragOver(event, col.name)}
                    onDragStart={(event) => handleDragStart(event, col.name)}
                    onDrop={(event) => handleDrop(event, col.name)}
                    onKeyDown={(event) => handleRowKeyDown(event, col.name)}
                  >
                    {isDropBefore ? (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-x-1 top-0 h-0.5 rounded-full bg-[var(--sap-cta-batch)]"
                        data-slot="dataset-column-drop-line"
                      />
                    ) : null}
                    <span
                      aria-hidden
                      className="inline-flex shrink-0 cursor-grab items-center text-muted-foreground/70 active:cursor-grabbing"
                      data-slot="dataset-column-drag-handle"
                    >
                      <GripVerticalIcon className="size-3.5" />
                    </span>
                    <label
                      className={cn(
                        "flex min-w-0 flex-1 items-center gap-2 focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring",
                        disableUncheck ? "cursor-default" : "cursor-pointer",
                      )}
                    >
                      <input
                        checked={visible}
                        className="sr-only"
                        data-column-checkbox={col.name}
                        disabled={disableUncheck}
                        onChange={(event) => onToggleColumn(col.name, event.currentTarget.checked)}
                        type="checkbox"
                      />
                      <span
                        aria-hidden
                        className={cn(
                          "inline-flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
                          visible
                            ? "border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)]"
                            : "border-input bg-background",
                          disableUncheck && "opacity-60",
                        )}
                      >
                        {visible ? <CheckIcon className="size-3 stroke-[2.5]" /> : null}
                      </span>
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate",
                          visible ? "text-foreground" : "text-muted-foreground",
                        )}
                      >
                        {humanLabel}
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                        {col.name}
                      </span>
                    </label>
                    {isDropAfter ? (
                      <span
                        aria-hidden
                        className="pointer-events-none absolute inset-x-1 bottom-0 h-0.5 rounded-full bg-[var(--sap-cta-batch)]"
                        data-slot="dataset-column-drop-line"
                      />
                    ) : null}
                  </div>
                );
              })}

              {filteredColumns.length === 0 ? (
                <div className="px-2 py-4 text-center text-2xs text-muted-foreground">
                  Колонки не найдены
                </div>
              ) : null}
            </div>

            <div className="flex items-center justify-between gap-1 border-t border-border/60 bg-muted/20 px-2 py-1.5 text-2xs">
              <div className="flex items-center gap-1">
                <button
                  className="cursor-pointer rounded-sm px-1.5 py-0.5 font-medium text-[var(--sap-env-dev-fg)] transition-colors hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-45"
                  data-slot="dataset-columns-show-all"
                  disabled={hiddenSet.size === 0}
                  onClick={onShowAll}
                  type="button"
                >
                  Показать все
                </button>
                <button
                  className="cursor-pointer rounded-sm px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default disabled:opacity-45"
                  data-slot="dataset-columns-hide-empty"
                  disabled={!canHideEmpty}
                  onClick={onHideEmpty}
                  type="button"
                >
                  Скрыть пустые
                </button>
              </div>
              <button
                className="cursor-pointer rounded-sm px-1.5 py-0.5 text-muted-foreground transition-colors hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
