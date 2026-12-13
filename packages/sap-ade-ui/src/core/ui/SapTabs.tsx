import type { KeyboardEvent, ReactNode } from "react";
import { cn } from "./cn";

export type SapTabBadgeTone = "neutral" | "warning" | "danger";

export interface SapTabItem {
  readonly id: string;
  readonly label: string;
  readonly badge?: number | undefined;
  readonly badgeTone?: SapTabBadgeTone | undefined;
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

function tabBadgeClass(tone: SapTabBadgeTone, selected: boolean): string {
  if (tone === "warning") return "bg-warning-surface text-warning-foreground";
  if (tone === "danger") return "bg-error-surface text-error-foreground";
  return selected ? "bg-secondary text-foreground" : "bg-secondary/80 text-muted-foreground";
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
        "inline-flex max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-[var(--control-radius)] bg-muted/85 p-0.5 [scrollbar-width:none]",
        className,
      )}
      data-slot="sap-tabs"
      onKeyDown={onKeyDown}
      role="tablist"
    >
      {items.map((item) => {
        const selected = item.id === value;
        const badgeTone = item.badgeTone ?? "neutral";
        return (
          <button
            aria-selected={selected}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer select-none items-center gap-1.5 rounded-md border border-transparent font-medium leading-none outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
              size === "sm" ? "h-6 px-2 text-2xs" : "h-7 px-2.5 text-xs",
              selected
                ? "bg-popover text-foreground shadow-xs/10 dark:bg-input/72"
                : "text-muted-foreground hover:bg-popover/55 hover:text-foreground dark:hover:bg-input/32",
              item.disabled && "pointer-events-none opacity-64",
            )}
            data-active={selected}
            disabled={item.disabled}
            key={item.id}
            onClick={() => onValueChange(item.id)}
            role="tab"
            type="button"
          >
            <span>{item.label}</span>
            {item.badge !== undefined && item.badge > 0 ? (
              <span
                className={cn(
                  "inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-sans font-semibold text-3xs leading-none tabular-nums",
                  tabBadgeClass(badgeTone, selected),
                )}
              >
                <span className="sap-cap-trim">{item.badge > 99 ? "99+" : item.badge}</span>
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
