import { Popover } from "@base-ui/react/popover";
import { CheckIcon, Columns3Icon, KeyRoundIcon } from "lucide-react";
import { useEffect, useRef, useState, type PointerEvent as RPointerEvent } from "react";
import type { TableField } from "../core/models";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";

export const POPOVER_CLASS =
  "rounded-lg border border-border/60 bg-popover text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]";

export function pluralizeRu(n: number, one: string, few: string, many: string): string {
  const m100 = Math.abs(n) % 100;
  const m10 = m100 % 10;
  return m100 >= 11 && m100 <= 14 ? many : m10 === 1 ? one : m10 >= 2 && m10 <= 4 ? few : many;
}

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
  const cls = cn("size-3.5 shrink-0 text-[var(--sap-env-test-fg)]", className);
  return (
    <KeyRoundIcon aria-label="Ключевое поле" className={cls} data-slot="sap-key-glyph" role="img" />
  );
}

export function GridCheckbox({
  checked,
  muted,
}: {
  readonly checked: boolean;
  readonly muted?: boolean | undefined;
}) {
  const cls = cn(
    "inline-flex size-4 shrink-0 items-center justify-center rounded-sm border transition-colors",
    checked
      ? muted
        ? "border-border bg-muted text-muted-foreground"
        : "border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)]"
      : "border-input bg-background",
  );
  return (
    <span aria-hidden className={cls}>
      {checked ? <CheckIcon className="size-3 stroke-[2.5]" /> : null}
    </span>
  );
}

export function useResizableColumns(defaults: Readonly<Record<string, number>>) {
  const [widths, setWidths] = useState<Readonly<Record<string, number>>>({});
  const stopRef = useRef<(() => void) | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- detaches active window pointer listeners if the table unmounts mid-resize
  useEffect(
    () => () => {
      stopRef.current?.();
      stopRef.current = null;
    },
    [],
  );
  const getWidth = (id: string, fb = 120) => widths[id] ?? defaults[id] ?? fb;
  const startResize = (id: string, e: RPointerEvent<HTMLButtonElement>, min = 48, max = 640) => {
    e.preventDefault();
    e.stopPropagation();
    stopRef.current?.();
    const th = e.currentTarget.closest("th");
    const startX = e.clientX;
    const startW = Math.max(min, Math.round(th ? th.getBoundingClientRect().width : getWidth(id)));
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const onMove = (me: PointerEvent) => {
      const next = Math.min(max, Math.max(min, Math.round(startW + me.clientX - startX)));
      setWidths((p) => (p[id] === next ? p : { ...p, [id]: next }));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      if (stopRef.current === onUp) stopRef.current = null;
    };
    stopRef.current = onUp;
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  return { widths, getWidth, startResize };
}

export function ColumnResizeHandle({
  columnLabel,
  onPointerDown,
}: {
  readonly columnLabel: string;
  readonly onPointerDown: (e: RPointerEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      aria-label={`Изменить ширину колонки ${columnLabel}`}
      className="group/resize absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize touch-none items-center justify-center outline-none"
      data-slot="column-resize-handle"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={onPointerDown}
      tabIndex={-1}
      type="button"
    >
      <span
        aria-hidden
        className="h-3.5 w-px bg-border/75 group-hover/resize:h-full group-hover/resize:w-0.5 group-hover/resize:bg-ring"
      />
    </button>
  );
}

const MENU_CLS =
  "dropdown-glass max-h-72 w-56 overflow-y-auto scrollbar-gutter-both rounded-lg p-1.5 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none";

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
  const totalVis = items.filter((i) => i.locked || chosen.has(i.id)).length;
  const trigger = (
    <SapButton
      aria-label={triggerAriaLabel ?? triggerLabel}
      data-slot="columns-popover-trigger"
      size="xs"
      variant="outline"
    />
  );
  return (
    <Popover.Root onOpenChange={onOpenChange} open={open}>
      <Popover.Trigger render={trigger}>
        <Columns3Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <span>{triggerLabel}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup className={MENU_CLS} data-slot="columns-popover-menu">
            <div className="px-2 pt-1 pb-1.5 font-medium text-2xs text-foreground">{title}</div>
            <div className="flex min-w-0 flex-col gap-0.5">
              {items.map((item) => {
                const checked = Boolean(item.locked) || chosen.has(item.id);
                const disabled = Boolean(item.locked) || (checked && totalVis <= 1);
                return (
                  <label
                    className={cn(
                      "flex h-7 min-w-0 items-center gap-2 rounded-md px-2 text-xs",
                      disabled
                        ? "cursor-default text-muted-foreground"
                        : "cursor-pointer hover:bg-accent/60",
                    )}
                    data-column-option={item.id}
                    key={item.id}
                  >
                    <input
                      checked={checked}
                      className="sr-only"
                      disabled={disabled}
                      onChange={(e) => onToggle(item.id, e.currentTarget.checked)}
                      type="checkbox"
                    />
                    <GridCheckbox checked={checked} muted={item.locked} />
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

export function ColumnsPopover({
  fields,
  columns,
  open,
  onOpenChange,
  onToggle,
}: {
  readonly fields: readonly TableField[];
  readonly columns: readonly string[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onToggle: (name: string, checked: boolean) => void;
}) {
  const items = fields.map((f) => ({
    id: f.fieldname,
    label: f.fieldname,
    mono: true,
    isKey: f.keyflag === "X",
  }));
  return (
    <ColumnVisibilityPopover
      items={items}
      onOpenChange={onOpenChange}
      onToggle={onToggle}
      open={open}
      triggerAriaLabel={`Колонки (${columns.length})`}
      visibleIds={columns}
    />
  );
}
