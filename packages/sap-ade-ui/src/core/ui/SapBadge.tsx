import { cva, type VariantProps } from "class-variance-authority";
import type { HTMLAttributes, ReactNode } from "react";
import { cn } from "./cn";

const badgeVariants = cva(
  "relative inline-flex shrink-0 items-center justify-center gap-1 whitespace-nowrap rounded-sm border border-transparent font-medium leading-none tabular-nums outline-none transition-shadow focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='size-'])]:size-3",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        control:
          "h-7 min-w-7 rounded-[var(--control-radius)] px-[calc(--spacing(2)-1px)] text-sm sm:h-6 sm:min-w-6 sm:text-xs",
        default:
          "h-5.5 min-w-5.5 px-[calc(--spacing(1.5)-1px)] text-sm sm:h-4.5 sm:min-w-4.5 sm:text-xs",
        sm: "h-5 min-w-5 rounded-[.25rem] px-[calc(--spacing(1)-1px)] text-xs leading-none sm:h-4 sm:min-w-4 sm:text-[.625rem]",
      },
      variant: {
        default: "bg-primary text-primary-foreground",
        destructive: "bg-destructive text-white",
        error: "bg-error/8 text-error-foreground dark:bg-error/16",
        info: "bg-info/8 text-info-foreground dark:bg-info/16",
        outline: "border-input bg-background text-foreground dark:bg-input/32",
        secondary: "bg-secondary text-secondary-foreground",
        success: "bg-success/8 text-success-foreground dark:bg-success/16",
        warning: "bg-warning/8 text-warning-foreground dark:bg-warning/16",
      },
    },
  },
);

export interface SapBadgeProps
  extends
    Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children">,
    VariantProps<typeof badgeVariants> {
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
  const content =
    typeof children === "string" || typeof children === "number" ? (
      <span className="sap-cap-trim">{children}</span>
    ) : (
      children
    );

  return (
    <span
      className={cn(badgeVariants({ size, variant }), className)}
      data-slot={dataSlot}
      {...props}
    >
      {content}
    </span>
  );
}
