import type { ComponentProps, ReactNode } from "react";
import { useSapHost } from "../../host/SapHostContext";
import type { SapHostBadgeSize, SapHostBadgeVariant } from "../../host/types";

export interface SapBadgeProps extends Omit<ComponentProps<"span">, "className" | "children"> {
  readonly variant?: SapHostBadgeVariant | undefined;
  readonly size?: SapHostBadgeSize | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
  readonly "data-slot"?: string | undefined;
}

export function SapBadge({
  variant,
  size,
  className,
  children,
  "data-slot": dataSlot = "sap-badge",
  ...props
}: SapBadgeProps) {
  const { controls } = useSapHost();
  const HostBadge = controls.Badge;

  const content =
    typeof children === "string" || typeof children === "number" ? (
      <span className="sap-cap-trim">{children}</span>
    ) : (
      children
    );

  return (
    <HostBadge {...props} className={className} data-slot={dataSlot} size={size} variant={variant}>
      {content}
    </HostBadge>
  );
}
