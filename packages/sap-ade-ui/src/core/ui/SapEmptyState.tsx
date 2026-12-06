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
        compact ? "gap-3 p-4" : "gap-4 p-6",
        className,
      )}
      data-slot="sap-empty-state"
    >
      {Icon ? (
        <div
          aria-hidden
          className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-card text-muted-foreground shadow-sm/5"
        >
          <Icon className="size-4.5" />
        </div>
      ) : null}
      <div className="flex max-w-sm flex-col items-center gap-1">
        <div className={cn("font-semibold", compact ? "text-sm" : "text-base")}>{title}</div>
        {description ? (
          <p className="text-muted-foreground text-xs leading-5">{description}</p>
        ) : null}
      </div>
      {action ? <div className="flex items-center gap-2">{action}</div> : null}
    </div>
  );
}
