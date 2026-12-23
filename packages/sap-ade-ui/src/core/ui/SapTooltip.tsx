import type { ReactElement } from "react";
import { useSapHost } from "../../host/SapHostContext";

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
  const { controls } = useSapHost();
  const HostTooltip = controls.Tooltip;

  if (!label) return children;
  return (
    <HostTooltip
      align={align}
      className={className}
      data-slot="sap-tooltip"
      delay={delay}
      label={label}
      side={side}
    >
      {children}
    </HostTooltip>
  );
}
