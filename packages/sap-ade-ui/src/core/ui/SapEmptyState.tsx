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
        compact ? "gap-2 p-3" : "gap-2.5 p-5",
        className,
      )}
      data-slot="sap-empty-state"
    >
      {Icon && !compact ? (
        <span className="inline-flex size-8 items-center justify-center rounded-lg border border-border/50 bg-muted/60 text-muted-foreground">
          <Icon aria-hidden className="size-4" />
        </span>
      ) : null}
      <div className="flex max-w-sm flex-col items-center gap-1">
        <div
          className={cn(
            "font-medium",
            compact ? "text-muted-foreground text-xs" : "text-foreground text-xs",
          )}
        >
          {title}
        </div>
        {description ? <p className="text-muted-foreground text-2xs">{description}</p> : null}
      </div>
      {action ? <div className="flex items-center gap-2">{action}</div> : null}
    </div>
  );
}
