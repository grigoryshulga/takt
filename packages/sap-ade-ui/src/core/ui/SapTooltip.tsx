import { Tooltip } from "@base-ui/react/tooltip";
import type { ReactElement } from "react";
import { cn } from "./cn";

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
        <Tooltip.Positioner
          align={align}
          className="pointer-events-none z-[140]"
          side={side}
          sideOffset={4}
        >
          <Tooltip.Popup
            className={cn(
              "dropdown-glass z-[140] max-w-72 rounded-md px-2 py-1 text-popover-foreground text-xs leading-snug shadow-md/5 transition-[scale,opacity] duration-100 data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0",
              className,
            )}
            data-slot="sap-tooltip"
          >
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}
