import { Popover } from "@base-ui/react/popover";
import { CheckIcon, Columns3Icon, KeyRoundIcon } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { TableField } from "../core/models";
import { cn } from "../core/ui/cn";

export interface ColumnVisibilityItem {
  readonly id: string;
  readonly label: string;
  readonly mono?: boolean | undefined;
  readonly isKey?: boolean | undefined;
  readonly locked?: boolean | undefined;
}

export interface ColumnVisibilityPopoverProps {
  readonly items: readonly ColumnVisibilityItem[];
  readonly visibleIds: readonly string[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggle: (id: string, checked: boolean) => void;
  readonly title?: string | undefined;
  readonly triggerLabel?: string | undefined;
  readonly triggerAriaLabel?: string | undefined;
  readonly emptyText?: string | undefined;
}

export function SapKeyGlyph({ className }: { readonly className?: string | undefined }) {
  return (
    <KeyRoundIcon
      aria-label="Ключевое поле"
      className={cn("size-3.5 shrink-0 text-[var(--sap-env-test-fg)]", className)}
      data-slot="sap-key-glyph"
      role="img"
    />
  );
}

export function useResizableColumns(defaults: Readonly<Record<string, number>>) {
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({});
  const dragRef = useRef<{
    readonly columnId: string;
    readonly startX: number;
    readonly startWidth: number;
  } | null>(null);
  const cleanupRef = useRef<(() => void) | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- detaches active window pointer listeners if the table unmounts mid-resize
  useEffect(
    () => () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    },
    [],
  );

  const getWidth = (columnId: string, fallback = 120): number =>
    widths[columnId] ?? defaults[columnId] ?? fallback;

  const startResize = (
    columnId: string,
    event: ReactPointerEvent<HTMLButtonElement>,
    minWidth = 48,
    maxWidth = 640,
  ) => {
    event.preventDefault();
    event.stopPropagation();
    cleanupRef.current?.();
    const th = event.currentTarget.closest("th");
    const measured = th ? th.getBoundingClientRect().width : getWidth(columnId);
    const startWidth = Math.max(minWidth, Math.round(measured));
    dragRef.current = { columnId, startX: event.clientX, startWidth };
    event.currentTarget.setPointerCapture?.(event.pointerId);

    const handleMove = (moveEvent: PointerEvent) => {
      const current = dragRef.current;
      if (!current) return;
      const delta = moveEvent.clientX - current.startX;
      const next = Math.min(maxWidth, Math.max(minWidth, Math.round(current.startWidth + delta)));
      setWidths((prev) =>
        prev[current.columnId] === next ? prev : { ...prev, [current.columnId]: next },
      );
    };

    const handleUp = () => {
      dragRef.current = null;
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
      if (cleanupRef.current === handleUp) {
        cleanupRef.current = null;
      }
    };

    cleanupRef.current = handleUp;
    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  };

  return { widths, getWidth, startResize };
}

export function ColumnResizeHandle({
  columnLabel,
  onPointerDown,
}: {
  readonly columnLabel: string;
  readonly onPointerDown: (event: ReactPointerEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      aria-label={`Изменить ширину колонки ${columnLabel}`}
      className="group/resize absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize touch-none items-center justify-center outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
      data-slot="column-resize-handle"
      onClick={(event) => event.stopPropagation()}
      onPointerDown={onPointerDown}
      tabIndex={-1}
      type="button"
    >
      <span
        aria-hidden
        className="h-3.5 w-px bg-border/75 transition-colors group-hover/resize:h-full group-hover/resize:w-0.5 group-hover/resize:bg-ring"
      />
    </button>
  );
}

export function ColumnVisibilityPopover({
  items,
  visibleIds,
  open,
  onOpenChange,
  onToggle,
  title = "Колонки таблицы",
  triggerLabel = "Колонки",
  triggerAriaLabel,
  emptyText = "Полей нет.",
}: ColumnVisibilityPopoverProps) {
  const chosen = new Set(visibleIds);
  const totalVisibleCount = items.filter(
    (item) => Boolean(item.locked) || chosen.has(item.id),
  ).length;

  return (
    <Popover.Root onOpenChange={onOpenChange} open={open}>
      <Popover.Trigger
        aria-label={triggerAriaLabel ?? triggerLabel}
        className={cn(
          "relative inline-flex h-6 shrink-0 cursor-pointer select-none items-center gap-1.5 whitespace-nowrap rounded-md border px-2 font-medium text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          open
            ? "border-[var(--sap-cta-batch)]/60 bg-[var(--sap-env-test-surface)]/70 text-foreground"
            : "border-input bg-popover text-foreground shadow-xs/5 hover:bg-accent/50 dark:bg-input/32 dark:hover:bg-input/64",
        )}
        data-slot="columns-popover-trigger"
        type="button"
      >
        <Columns3Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span>{triggerLabel}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className="dropdown-glass max-h-72 w-56 overflow-y-auto scrollbar-gutter-both rounded-lg p-1.5 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-slot="columns-popover-menu"
          >
            <div className="px-2 pt-1 pb-1.5 font-medium text-2xs text-foreground">{title}</div>
            <div className="flex min-w-0 flex-col gap-0.5">
              {items.map((item) => {
                const checked = Boolean(item.locked) || chosen.has(item.id);
                const disableToggle = Boolean(item.locked) || (checked && totalVisibleCount <= 1);
                return (
                  <label
                    className={cn(
                      "flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-xs transition-colors focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring",
                      disableToggle
                        ? "cursor-default text-muted-foreground"
                        : "cursor-pointer text-foreground hover:bg-accent/60",
                    )}
                    data-column-option={item.id}
                    key={item.id}
                  >
                    <input
                      checked={checked}
                      className="sr-only"
                      disabled={disableToggle}
                      onChange={(event) => onToggle(item.id, event.currentTarget.checked)}
                      type="checkbox"
                    />
                    <span
                      aria-hidden
                      className={cn(
                        "inline-flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
                        checked
                          ? item.locked
                            ? "border-border bg-muted text-muted-foreground"
                            : "border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)]"
                          : "border-input bg-background",
                      )}
                    >
                      {checked ? <CheckIcon className="size-3 stroke-[2.5]" /> : null}
                    </span>
                    <span
                      className={cn("min-w-0 flex-1 truncate", item.mono && "font-mono text-2xs")}
                    >
                      {item.label}
                    </span>
                    {item.isKey ? <SapKeyGlyph className="size-3" /> : null}
                  </label>
                );
              })}
            </div>
            {items.length === 0 ? (
              <p className="px-2 py-1 text-muted-foreground text-2xs">{emptyText}</p>
            ) : null}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

export interface ColumnsPopoverProps {
  readonly fields: readonly TableField[];
  readonly columns: readonly string[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggle: (name: string, checked: boolean) => void;
}

export function ColumnsPopover({
  fields,
  columns,
  open,
  onOpenChange,
  onToggle,
}: ColumnsPopoverProps) {
  const items: readonly ColumnVisibilityItem[] = fields.map((field) => ({
    id: field.fieldname,
    label: field.fieldname,
    mono: true,
    isKey: field.keyflag === "X",
  }));

  return (
    <ColumnVisibilityPopover
      items={items}
      onOpenChange={onOpenChange}
      onToggle={onToggle}
      open={open}
      title="Колонки таблицы"
      triggerAriaLabel={`Колонки (${columns.length})`}
      triggerLabel="Колонки"
      visibleIds={columns}
    />
  );
}
