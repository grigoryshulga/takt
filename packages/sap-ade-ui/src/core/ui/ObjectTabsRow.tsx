import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "./cn";

export interface ObjectTabsRowItem {
  readonly id: string;
  readonly label: string;
  readonly count?: number | undefined;
  readonly disabled?: boolean | undefined;
}

export interface ObjectTabsRowProps {
  readonly items: readonly ObjectTabsRowItem[];
  readonly value: string;
  readonly onValueChange: (id: string) => void;
  readonly ariaLabel: string;
  readonly trailing?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
}

export function ObjectTabsRow({
  items,
  value,
  onValueChange,
  ariaLabel,
  trailing,
  className,
  "data-slot": dataSlot = "object-tabs-row",
}: ObjectTabsRowProps) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    const enabled = items.filter((item) => !item.disabled);
    if (enabled.length === 0) return;
    const current = enabled.findIndex((item) => item.id === value);
    const offset = event.key === "ArrowRight" ? 1 : -1;
    const next = enabled[(current + offset + enabled.length) % enabled.length];
    if (!next) return;
    event.preventDefault();
    onValueChange(next.id);
  };

  return (
    <div
      className={cn(
        "flex min-h-8 shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-background px-3",
        className,
      )}
      data-slot={dataSlot}
    >
      <div
        aria-label={ariaLabel}
        className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
        onKeyDown={onKeyDown}
        role="tablist"
      >
        {items.map((item) => {
          const selected = item.id === value;
          return (
            <button
              aria-selected={selected}
              className={cn(
                "relative inline-flex h-8 shrink-0 cursor-pointer select-none items-center gap-1 border-b-2 px-2 text-2xs leading-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                selected
                  ? "border-foreground font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
                item.disabled && "pointer-events-none opacity-55",
              )}
              data-active={selected ? "true" : "false"}
              data-tab-id={item.id}
              disabled={item.disabled}
              key={item.id}
              onClick={() => onValueChange(item.id)}
              role="tab"
              type="button"
            >
              <span>{item.label}</span>
              {item.count !== undefined && item.count > 0 ? (
                <span
                  className={cn(
                    "font-mono text-3xs tabular-nums",
                    selected ? "text-foreground/75" : "text-muted-foreground/75",
                  )}
                >
                  {item.count}
                </span>
              ) : null}
            </button>
          );
        })}
      </div>

      {trailing ? (
        <div
          className="flex shrink-0 items-center gap-2 text-2xs"
          data-slot="object-tabs-row-trailing"
        >
          {trailing}
        </div>
      ) : null}
    </div>
  );
}
