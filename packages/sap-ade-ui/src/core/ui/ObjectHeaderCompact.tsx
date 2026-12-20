import type { ReactNode } from "react";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "./cn";
import { SapTooltip } from "./SapTooltip";

export interface ObjectHeaderCompactProps {
  readonly title: string;
  readonly hideTitle?: boolean | undefined;
  readonly description?: string | null | undefined;
  readonly historySlot?: ReactNode | undefined;
  readonly iconSlot?: ReactNode | undefined;
  readonly metaSlot?: ReactNode | undefined;
  readonly lockSlot?: ReactNode | undefined;
  readonly envSlot?: ReactNode | undefined;
  readonly primaryAction?: ReactNode | undefined;
  readonly refreshAction?: ReactNode | undefined;
  readonly overflowSlot?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
}

export function ObjectHeaderCompact({
  title,
  hideTitle = false,
  description,
  historySlot,
  iconSlot,
  metaSlot,
  lockSlot,
  envSlot,
  primaryAction,
  refreshAction,
  overflowSlot,
  className,
  "data-slot": dataSlot = "object-header-compact",
}: ObjectHeaderCompactProps) {
  const cleanDescription = description?.trim() || "";

  return (
    <div
      className={cn(
        SAP_SURFACE_SUBHEADER_CLASS,
        "min-w-0 justify-between gap-2 overflow-hidden",
        className,
      )}
      data-slot={dataSlot}
      data-surface-subheader
    >
      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
        {historySlot ? (
          <div className="flex shrink-0 items-center gap-1.5">{historySlot}</div>
        ) : null}
        {iconSlot}
        {hideTitle ? null : (
          <SapTooltip label={title}>
            <span
              className={cn(
                "min-w-0 truncate font-medium font-mono text-foreground text-xs",
                cleanDescription && "@[720px]:shrink-0 @[720px]:max-w-[55%]",
              )}
              data-slot="object-header-title"
            >
              {title}
            </span>
          </SapTooltip>
        )}
        {cleanDescription ? (
          <SapTooltip label={cleanDescription}>
            <span
              className="hidden min-w-0 truncate text-muted-foreground text-xs @[720px]:inline"
              data-slot="object-header-description"
            >
              {cleanDescription}
            </span>
          </SapTooltip>
        ) : null}
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {metaSlot ? (
          <div
            className="hidden min-w-0 items-center gap-1.5 @[560px]:inline-flex"
            data-slot="object-header-meta"
          >
            {metaSlot}
          </div>
        ) : null}
        {envSlot}
        {lockSlot}
        {primaryAction}
        {refreshAction}
        {overflowSlot}
      </div>
    </div>
  );
}
