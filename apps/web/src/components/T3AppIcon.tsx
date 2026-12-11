import type { SVGProps } from "react";

import { cn } from "../lib/utils";

export interface T3AppIconProps extends SVGProps<SVGSVGElement> {
  readonly accentClassName?: string | undefined;
}

export function T3AppIcon({ accentClassName, className, ...props }: T3AppIconProps) {
  return (
    <svg
      aria-hidden="true"
      {...props}
      className={className}
      fill="none"
      viewBox="0 0 64 64"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M8 8 H24 L40 24 V56 H32 L24 48 V24 H8 Z" fill="currentColor" />
      <path className={cn("fill-brand-accent", accentClassName)} d="M32 8 H48 L56 16 V24 H48 Z" />
    </svg>
  );
}
