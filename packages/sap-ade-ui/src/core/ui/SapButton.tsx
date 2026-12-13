import { cva, type VariantProps } from "class-variance-authority";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { LoaderCircleIcon } from "lucide-react";
import { cn } from "./cn";
import { SapTooltip } from "./SapTooltip";

const buttonVariants = cva(
  "[--control-icon-color:currentColor] [&_svg]:-mx-0.5 relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center gap-2 whitespace-nowrap rounded-[var(--control-radius)] border font-medium text-base outline-none transition-[box-shadow,background-color,border-color,color,scale] [&:not([aria-haspopup]):not(:disabled):not([aria-disabled=true])]:will-change-[scale] [&:active:not([aria-haspopup]):not(:disabled)]:scale-[0.97] before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--control-radius)-1px)] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 sm:text-sm [&_svg:not([class*='text-'])]:text-[var(--control-icon-color)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    defaultVariants: {
      size: "default",
      variant: "default",
    },
    variants: {
      size: {
        compact:
          "h-7 gap-1.5 rounded-md px-[calc(--spacing(2)-1px)] text-xs before:rounded-[calc(var(--radius-md)-1px)] [&_svg:not([class*='size-'])]:size-3.5",
        default: "h-9 px-[calc(--spacing(3)-1px)] sm:h-8",
        icon: "size-9 p-0 sm:size-8",
        "icon-micro":
          "size-5 rounded-sm p-0 before:rounded-[calc(var(--radius-sm)-1px)] [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-8 p-0 sm:size-7 [&_svg:not([class*='size-'])]:size-3.5",
        "icon-xs":
          "size-7 rounded-md p-0 before:rounded-[calc(var(--radius-md)-1px)] sm:size-6 [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 px-[calc(--spacing(3.5)-1px)] sm:h-9",
        micro:
          "h-5 gap-1.5 rounded-sm px-[calc(--spacing(1.5)-1px)] text-[11px] before:rounded-[calc(var(--radius-sm)-1px)] sm:text-[11px] [&_svg:not([class*='size-'])]:size-3 sm:[&_svg:not([class*='size-'])]:size-3",
        sm: "h-8 gap-1.5 px-[calc(--spacing(2.5)-1px)] sm:h-7 [&_svg:not([class*='size-'])]:size-3.5",
        xs: "h-7 gap-1.5 rounded-md px-[calc(--spacing(2)-1px)] text-sm before:rounded-[calc(var(--radius-md)-1px)] sm:h-6 sm:text-xs [&_svg:not([class*='size-'])]:size-4 sm:[&_svg:not([class*='size-'])]:size-3.5",
      },
      variant: {
        accent:
          "not-disabled:inset-shadow-[0_1px_--theme(--color-white/16%)] border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)] shadow-xs hover:brightness-95 active:inset-shadow-[0_1px_--theme(--color-black/8%)] disabled:shadow-none active:shadow-none",
        default:
          "not-disabled:inset-shadow-[0_1px_--theme(--color-white/16%)] border-primary bg-primary text-primary-foreground shadow-primary/24 shadow-xs hover:bg-primary/90 active:inset-shadow-[0_1px_--theme(--color-black/8%)] disabled:shadow-none active:shadow-none",
        destructive:
          "not-disabled:inset-shadow-[0_1px_--theme(--color-white/16%)] border-destructive bg-destructive text-white shadow-destructive/24 shadow-xs hover:bg-destructive/90 active:inset-shadow-[0_1px_--theme(--color-black/8%)] disabled:shadow-none active:shadow-none",
        "destructive-outline":
          "border-input bg-popover not-dark:bg-clip-padding text-destructive-foreground shadow-xs/5 not-disabled:not-active:not-data-pressed:before:shadow-[0_1px_--theme(--color-black/4%)] dark:bg-input/32 dark:not-disabled:before:shadow-[0_-1px_--theme(--color-white/2%)] dark:not-disabled:not-active:not-data-pressed:before:shadow-[0_-1px_--theme(--color-white/6%)] hover:border-destructive/32 hover:bg-destructive/4 disabled:shadow-none active:shadow-none",
        ghost:
          "[--control-icon-color:var(--contrast-muted-foreground)] border-transparent text-foreground hover:bg-accent aria-pressed:bg-accent",
        "ghost-muted":
          "[--control-icon-color:currentColor] border-transparent text-muted-foreground hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground",
        link: "border-transparent text-primary underline-offset-4 hover:underline",
        outline:
          "[--control-icon-color:var(--contrast-muted-foreground)] border-input bg-popover not-dark:bg-clip-padding text-foreground shadow-xs/5 not-disabled:not-active:not-data-pressed:before:shadow-[0_1px_--theme(--color-black/4%)] dark:bg-input/32 dark:not-disabled:before:shadow-[0_-1px_--theme(--color-white/2%)] dark:not-disabled:not-active:not-data-pressed:before:shadow-[0_-1px_--theme(--color-white/6%)] hover:bg-accent/50 dark:hover:bg-input/64 disabled:shadow-none active:shadow-none",
        secondary:
          "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary/90 active:bg-secondary/80",
        warning:
          "border-warning/32 bg-warning-surface text-warning-foreground shadow-xs/5 hover:border-warning/40 hover:bg-warning/16 dark:hover:bg-warning/24 disabled:shadow-none active:shadow-none",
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
        {loading ? <LoaderCircleIcon aria-hidden className="animate-spin" /> : <Icon aria-hidden />}
      </button>
    </SapTooltip>
  );
}
