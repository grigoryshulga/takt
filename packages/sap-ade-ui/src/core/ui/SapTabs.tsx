import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "./cn";

export interface SapTabItem {
  readonly id: string;
  readonly label: string;
  readonly badge?: number | undefined;
  readonly disabled?: boolean | undefined;
}

export interface SapTabsProps {
  readonly items: readonly SapTabItem[];
  readonly value: string;
  readonly onValueChange: (id: string) => void;
  readonly ariaLabel: string;
  readonly size?: "default" | "sm" | undefined;
  readonly className?: string | undefined;
}

export function SapTabs({
  items,
  value,
  onValueChange,
  ariaLabel,
  size = "default",
  className,
}: SapTabsProps) {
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
      aria-label={ariaLabel}
      className={cn(
        "flex min-w-0 items-center gap-0.5 overflow-x-auto p-0.5 [scrollbar-width:none]",
        className,
      )}
      onKeyDown={onKeyDown}
      role="tablist"
    >
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            aria-selected={selected}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-transparent font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              size === "sm" ? "h-6 px-1.5 text-2xs" : "h-7 px-2 text-xs",
              selected
                ? "bg-card text-foreground shadow-xs/5"
                : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              item.disabled && "pointer-events-none opacity-64",
            )}
            data-active={selected}
            disabled={item.disabled}
            key={item.id}
            onClick={() => onValueChange(item.id)}
            role="tab"
            type="button"
          >
            {item.label}
            {item.badge !== undefined && item.badge > 0 ? (
              <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning/16 px-1 font-medium text-2xs text-warning-foreground">
                {item.badge > 99 ? "99+" : item.badge}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface SapTabPanelProps {
  readonly children: ReactNode;
  readonly className?: string | undefined;
}

export function SapTabPanel({ children, className }: SapTabPanelProps) {
  return (
    <div className={cn("min-h-0 min-w-0 flex-1", className)} role="tabpanel">
      {children}
    </div>
  );
}
