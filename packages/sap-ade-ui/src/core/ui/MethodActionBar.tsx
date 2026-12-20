import type { ReactNode } from "react";
import { cn } from "./cn";
import { SapTooltip } from "./SapTooltip";

export interface MethodActionBarProps {
  readonly description?: string | null | undefined;
  readonly leadingSlot?: ReactNode | undefined;
  readonly trailingSlot?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
}

export function MethodActionBar({
  description,
  leadingSlot,
  trailingSlot,
  children,
  className,
  "data-slot": dataSlot = "method-action-bar",
}: MethodActionBarProps) {
  const cleanDescription = description?.trim() || "";

  return (
    <div
      className={cn(
        "flex h-8 min-h-8 min-w-0 shrink-0 items-center justify-between gap-2 border-border/60 border-b bg-background px-2.5",
        className,
      )}
      data-slot={dataSlot}
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {leadingSlot}
        {cleanDescription ? (
          <SapTooltip label={cleanDescription}>
            <span
              className="min-w-0 truncate text-2xs text-muted-foreground"
              data-slot="method-action-bar-description"
            >
              {cleanDescription}
            </span>
          </SapTooltip>
        ) : null}
      </div>

      {children || trailingSlot ? (
        <div className="flex shrink-0 items-center gap-1">
          {children}
          {trailingSlot}
        </div>
      ) : null}
    </div>
  );
}
