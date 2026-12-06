import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { LoaderCircleIcon } from "lucide-react";
import { cn } from "./cn";
import { SapTooltip } from "./SapTooltip";

const buttonVariants = cva(
  "relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--control-radius)] border font-medium outline-none transition-[box-shadow,background-color,border-color,scale] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3.5",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        default: "h-8 px-2.5 text-xs sm:h-7",
        icon: "size-8 p-0 sm:size-7",
        "icon-sm": "size-7 p-0 sm:size-6",
        lg: "h-9 px-3 text-sm sm:h-8",
        sm: "h-7 gap-1 px-2 text-2xs sm:h-6",
        xs: "h-6 gap-1 rounded-md px-1.5 text-2xs sm:h-5.5",
      },
      variant: {
        default:
          "border-primary bg-primary text-primary-foreground shadow-xs/5 hover:bg-primary/90",
        destructive:
          "border-destructive bg-destructive text-white shadow-xs/5 hover:bg-destructive/90",
        "destructive-outline":
          "border-input bg-background text-destructive-foreground hover:border-destructive/32 hover:bg-destructive/4 dark:bg-input/32",
        ghost: "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground",
        link: "border-transparent text-primary underline-offset-4 hover:underline",
        outline:
          "border-input bg-background text-foreground shadow-xs/5 hover:bg-accent/50 dark:bg-input/32",
        secondary:
          "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/90",
        warning:
          "border-warning/32 bg-warning-surface text-warning-foreground shadow-xs/5 hover:border-warning/40 hover:bg-warning/16",
      },
    },
  },
);

export interface SapButtonProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children">,
    VariantProps<typeof buttonVariants> {
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
  readonly loading?: boolean | undefined;
}

export function SapButton({
  variant,
  size,
  className,
  children,
  loading = false,
  disabled,
  type = "button",
  ...props
}: SapButtonProps) {
  return (
    <button
      className={cn(buttonVariants({ size, variant }), className)}
      data-slot="sap-button"
      disabled={disabled || loading}
      type={type}
      {...props}
    >
      {loading ? <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" /> : null}
      {children}
    </button>
  );
}

export interface SapIconButtonProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, "className" | "children" | "aria-label">,
    VariantProps<typeof buttonVariants> {
  readonly label: string;
  readonly icon: LucideIcon;
  readonly className?: string | undefined;
  readonly loading?: boolean | undefined;
}

export function SapIconButton({
  label,
  icon: Icon,
  variant = "ghost",
  size = "icon",
  className,
  loading = false,
  disabled,
  type = "button",
  ...props
}: SapIconButtonProps) {
  return (
    <SapTooltip label={label}>
      <button
        aria-label={label}
        className={cn(buttonVariants({ size, variant }), className)}
        data-slot="sap-icon-button"
        disabled={disabled || loading}
        type={type}
        {...props}
      >
        {loading ? (
          <LoaderCircleIcon aria-hidden className="size-3.5 animate-spin" />
        ) : (
          <Icon aria-hidden className="size-4" />
        )}
      </button>
    </SapTooltip>
  );
}
