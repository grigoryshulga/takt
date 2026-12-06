import { cva, type VariantProps } from "class-variance-authority";
import type { ReactNode } from "react";
import { cn } from "./cn";

const badgeVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border border-transparent font-medium tabular-nums [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='size-'])]:size-3",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        control: "h-6 min-w-6 rounded-[var(--control-radius)] px-2 text-xs",
        default: "h-4.5 min-w-4.5 px-1.5 text-2xs leading-none",
        sm: "h-4 min-w-4 rounded-[.25rem] px-1 text-3xs leading-none",
      },
      variant: {
        default: "bg-primary text-primary-foreground",
        error: "bg-destructive/8 text-destructive-foreground dark:bg-destructive/16",
        info: "bg-info/8 text-info-foreground dark:bg-info/16",
        outline: "border-input bg-background text-foreground dark:bg-input/32",
        secondary: "bg-secondary text-secondary-foreground",
        success: "bg-success/8 text-success-foreground dark:bg-success/16",
        warning: "bg-warning/8 text-warning-foreground dark:bg-warning/16",
      },
    },
  },
);

export interface SapBadgeProps extends VariantProps<typeof badgeVariants> {
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapBadge({ variant, size, className, children }: SapBadgeProps) {
  return (
    <span className={cn(badgeVariants({ size, variant }), className)} data-slot="sap-badge">
      {children}
    </span>
  );
}
