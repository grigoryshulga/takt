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

const iconCardClassName =
  "flex size-9 shrink-0 items-center justify-center rounded-md border border-border/60 bg-card not-dark:bg-clip-padding text-foreground shadow-sm/5";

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
        compact ? "gap-3 p-4" : "gap-4 p-6",
        className,
      )}
      data-slot="sap-empty-state"
    >
      {Icon ? (
        <div aria-hidden className="relative flex items-center justify-center">
          <div
            className={cn(
              iconCardClassName,
              "pointer-events-none absolute bottom-px -translate-x-0.5 origin-bottom-left -rotate-10 scale-84 shadow-none",
            )}
          />
          <div
            className={cn(
              iconCardClassName,
              "pointer-events-none absolute bottom-px translate-x-0.5 origin-bottom-right rotate-10 scale-84 shadow-none",
            )}
          />
          <div className={cn(iconCardClassName, "relative text-muted-foreground")}>
            <Icon className="size-4.5" />
          </div>
        </div>
      ) : null}
      <div className="flex max-w-sm flex-col items-center gap-1">
        <div className={cn("font-semibold text-foreground", compact ? "text-sm" : "text-base")}>
          {title}
        </div>
        {description ? (
          <p className="text-muted-foreground text-xs leading-relaxed">{description}</p>
        ) : null}
      </div>
      {action ? <div className="flex items-center gap-2">{action}</div> : null}
    </div>
  );
}
