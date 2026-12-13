import type { ReactNode } from "react";
import { cn } from "./cn";

export type SapAlertTone = "danger" | "info" | "success" | "warning";

const toneClasses: Readonly<Record<SapAlertTone, string>> = {
  danger: "border-error/32 bg-error-surface text-error-foreground",
  info: "border-info/32 bg-info/4 text-foreground dark:bg-info/12",
  success: "border-success/32 bg-success/4 text-foreground dark:bg-success/12",
  warning: "border-warning/32 bg-warning-surface text-warning-foreground",
};

const sizeClasses = {
  compact: "gap-2 rounded-lg px-2.5 py-1.5 text-xs",
  default: "gap-2.5 rounded-xl px-3.5 py-2.5 text-sm",
} as const;

export interface SapAlertProps {
  readonly tone?: SapAlertTone | undefined;
  readonly size?: keyof typeof sizeClasses | undefined;
  readonly title?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
}

export function SapAlert({
  tone = "info",
  size = "default",
  title,
  action,
  className,
  children,
}: SapAlertProps) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-start border",
        sizeClasses[size],
        toneClasses[tone],
        className,
      )}
      data-size={size}
      data-slot="sap-alert"
      data-tone={tone}
      role="alert"
    >
      <div className="min-w-0 flex-1">
        {title ? <div className="font-medium leading-snug">{title}</div> : null}
        {children ? (
          <div className={cn("text-xs leading-relaxed", title ? "mt-0.5" : "")}>{children}</div>
        ) : null}
      </div>
      {action ? <div className="flex shrink-0 items-center gap-1">{action}</div> : null}
    </div>
  );
}
