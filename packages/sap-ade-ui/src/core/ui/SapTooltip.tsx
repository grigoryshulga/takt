import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";

export interface SapTooltipProps {
  readonly label: string;
  readonly children: ReactElement;
  readonly side?: "top" | "right" | "bottom" | "left" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly delay?: number | undefined;
  readonly className?: string | undefined;
}

export function SapTooltip({
  label,
  children,
  side = "top",
  align = "center",
  delay = 300,
  className,
}: SapTooltipProps) {
  if (!label) return children;
  return (
    <Tooltip.Root>
      <Tooltip.Trigger delay={delay} render={children} />
      <Tooltip.Portal>
        <Tooltip.Positioner side={side} align={align} sideOffset={6} className="z-[70]">
          <Tooltip.Popup
            className={[
              "max-w-72 rounded-md border border-border bg-popover px-2 py-1 text-xs text-popover-foreground shadow-md",
              "data-ending-style:opacity-0 data-starting-style:opacity-0 transition-opacity duration-100",
              className ?? "",
            ]
              .filter(Boolean)
              .join(" ")}
          >
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
