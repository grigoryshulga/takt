import { Popover } from "@base-ui/react/popover";
import { MoreHorizontalIcon, type LucideIcon } from "lucide-react";
import { useState } from "react";
import { SapBadge } from "./SapBadge";
import { cn } from "./cn";

export type ObjectOverflowMenuBadgeTone = "neutral" | "success" | "warning" | "error";

export interface ObjectOverflowMenuItem {
  readonly id: string;
  readonly label: string;
  readonly icon?: LucideIcon | undefined;
  readonly mono?: boolean | undefined;
  readonly badge?: string | undefined;
  readonly badgeTone?: ObjectOverflowMenuBadgeTone | undefined;
  readonly disabled?: boolean | undefined;
  readonly active?: boolean | undefined;
  readonly tone?: "default" | "danger" | undefined;
  readonly description?: string | undefined;
  readonly onSelect: () => void;
}

export interface ObjectOverflowMenuSection {
  readonly id: string;
  readonly label?: string | undefined;
  readonly items: readonly ObjectOverflowMenuItem[];
}

export interface ObjectOverflowMenuProps {
  readonly sections: readonly ObjectOverflowMenuSection[];
  readonly triggerLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

const BADGE_VARIANT_MAP = {
  neutral: "secondary",
  success: "success",
  warning: "warning",
  error: "error",
} as const;

export function ObjectOverflowMenu({
  sections,
  triggerLabel = "Действия с объектом",
  disabled = false,
  open,
  onOpenChange,
  className,
}: ObjectOverflowMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : uncontrolledOpen;

  const setOpen = (nextOpen: boolean) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    onOpenChange?.(nextOpen);
  };

  const visibleSections = sections.filter((section) => section.items.length > 0);
  if (visibleSections.length === 0) return null;

  return (
    <Popover.Root onOpenChange={setOpen} open={isOpen}>
      <Popover.Trigger
        aria-label={triggerLabel}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 data-popup-open:bg-accent data-popup-open:text-foreground",
          className,
        )}
        data-slot="object-overflow-menu-trigger"
        disabled={disabled}
        onClick={(event) => event.stopPropagation()}
        type="button"
      >
        <MoreHorizontalIcon aria-hidden className="size-3.5" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            className="dropdown-glass w-60 max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-lg border border-border/70 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none transition-[transform,opacity] duration-120 data-ending-style:scale-97 data-starting-style:scale-97 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-slot="object-overflow-menu"
            onClick={(event) => event.stopPropagation()}
            role="menu"
          >
            {visibleSections.map((section, sectionIndex) => (
              <div
                className={cn("p-1", sectionIndex > 0 && "border-border/50 border-t")}
                data-section-id={section.id}
                key={section.id}
              >
                {section.label ? (
                  <div className="px-2 py-1 font-medium text-3xs text-muted-foreground">
                    {section.label}
                  </div>
                ) : null}
                <div className="flex flex-col gap-0.5">
                  {section.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        className={cn(
                          "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                          item.active && "bg-accent/70 font-medium text-foreground",
                          item.tone === "danger"
                            ? "text-destructive-foreground hover:bg-destructive/10"
                            : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                        data-menu-item-id={item.id}
                        disabled={item.disabled}
                        key={item.id}
                        onClick={() => {
                          setOpen(false);
                          item.onSelect();
                        }}
                        role="menuitem"
                        // oxlint-disable-next-line t3code/no-native-title-tooltip -- exposes full action description for compact menu items
                        title={item.description}
                        type="button"
                      >
                        {Icon ? (
                          <Icon
                            aria-hidden
                            className={cn(
                              "size-3.5 shrink-0",
                              item.tone === "danger"
                                ? "text-destructive-foreground"
                                : "text-muted-foreground",
                            )}
                          />
                        ) : null}
                        <span
                          className={cn(
                            "min-w-0 flex-1 truncate",
                            item.mono && "font-mono text-2xs",
                          )}
                        >
                          {item.label}
                        </span>
                        {item.badge ? (
                          <SapBadge
                            className="shrink-0 font-mono tabular-nums"
                            size="sm"
                            variant={BADGE_VARIANT_MAP[item.badgeTone ?? "neutral"]}
                          >
                            {item.badge}
                          </SapBadge>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
