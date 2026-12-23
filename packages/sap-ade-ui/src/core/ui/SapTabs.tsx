import type { ReactNode } from "react";
import { useSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

export type SapTabBadgeTone = "neutral" | "warning" | "danger";

export interface SapTabItem {
  readonly id: string;
  readonly label: string;
  readonly ariaLabel?: string | undefined;
  readonly tooltip?: string | undefined;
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
  readonly selectionMode?: "tabs" | "toggle" | undefined;
  readonly dataSlot?: string | undefined;
  readonly className?: string | undefined;
}

function tabBadgeClass(tone: SapTabBadgeTone, selected: boolean): string {
  if (tone === "warning") return "bg-warning/8 text-warning-foreground dark:bg-warning/16";
  if (tone === "danger") return "bg-error/8 text-error-foreground dark:bg-error/16";
  return selected ? "bg-secondary text-foreground" : "bg-secondary/80 text-muted-foreground";
}

export function SapTabs({
  items,
  value,
  onValueChange,
  ariaLabel,
  size = "default",
  selectionMode = "tabs",
  dataSlot = "sap-tabs",
  className,
}: SapTabsProps) {
  const { controls } = useSapHost();
  const hostItems = items.map((item) => {
    const selected = item.id === value;
    const badgeTone = item.badgeTone ?? "neutral";
    return {
      value: item.id,
      disabled: item.disabled,
      tooltip: item.tooltip,
      "aria-label": item.ariaLabel,
      label: (
        <>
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
        </>
      ),
    };
  });

  if (selectionMode === "toggle") {
    return (
      <controls.ToggleGroup
        aria-label={ariaLabel}
        className={cn(
          "max-w-full min-w-0 items-center overflow-x-auto [scrollbar-width:none]",
          className,
        )}
        data-slot={dataSlot}
        items={hostItems}
        onValueChange={onValueChange}
        size="segmented"
        value={value}
        variant="segmented"
      />
    );
  }

  return (
    <controls.Tabs
      aria-label={ariaLabel}
      className={className}
      data-slot={dataSlot}
      items={hostItems}
      onValueChange={onValueChange}
      size={size}
      value={value}
    />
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
