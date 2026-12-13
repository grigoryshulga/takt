import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { cn } from "./cn";

export interface SapEmptyStateProps {
  readonly icon?: LucideIcon | undefined;
  readonly title: string;
  readonly description?: string | undefined;
  readonly action?: ReactNode | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

const emptyIconCardClass =
  "relative flex size-9 shrink-0 items-center justify-center rounded-md border bg-card not-dark:bg-clip-padding text-foreground shadow-sm/5 before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--radius-md)-1px)] before:shadow-[0_1px_--theme(--color-black/4%)] dark:before:shadow-[0_-1px_--theme(--color-white/6%)] [&_svg:not([class*='size-'])]:size-4.5";

export function SapEmptyState({
  icon: Icon,
  title,
  description,
  action,
  compact = false,
  className,
}: SapEmptyStateProps) {
  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center overflow-y-auto scrollbar-gutter-both text-balance text-center",
        compact ? "gap-2 p-3" : "gap-3.5 p-6",
        className,
      )}
      data-slot="sap-empty-state"
    >
      {Icon && !compact ? (
        <div className="relative mb-1" data-slot="sap-empty-media" data-variant="icon">
          <div
            aria-hidden="true"
            className={cn(
              emptyIconCardClass,
              "-translate-x-0.5 -rotate-10 pointer-events-none absolute bottom-px origin-bottom-left scale-84 shadow-none",
            )}
          />
          <div
            aria-hidden="true"
            className={cn(
              emptyIconCardClass,
              "pointer-events-none absolute bottom-px origin-bottom-right translate-x-0.5 rotate-10 scale-84 shadow-none",
            )}
          />
          <div className={emptyIconCardClass}>
            <Icon aria-hidden className="size-4.5" />
          </div>
        </div>
      ) : null}
      <div className="flex max-w-sm flex-col items-center gap-1">
        <div
          className={cn(
            compact
              ? "font-medium text-muted-foreground text-xs"
              : "font-semibold text-[1.0625rem] text-foreground leading-6",
          )}
          data-slot="sap-empty-title"
        >
          {title}
        </div>
        {description ? (
          <p
            className={cn(
              "text-muted-foreground",
              compact ? "text-2xs" : "text-[0.8125rem] leading-[1.125rem]",
            )}
            data-slot="sap-empty-description"
          >
            {description}
          </p>
        ) : null}
      </div>
      {action ? <div className="flex items-center gap-2">{action}</div> : null}
    </div>
  );
}
