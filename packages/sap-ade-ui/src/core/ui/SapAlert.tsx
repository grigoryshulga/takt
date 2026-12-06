import type { ReactNode } from "react";
import { cn } from "./cn";

export type SapAlertTone = "danger" | "info" | "success" | "warning";

const toneClasses: Readonly<Record<SapAlertTone, string>> = {
  danger: "border-error/32 bg-error-surface text-error-foreground",
  info: "border-info/32 bg-info/4 text-foreground",
  success: "border-success/32 bg-success/4 text-foreground",
  warning: "border-warning/32 bg-warning-surface text-warning-foreground",
};

export interface SapAlertProps {
  readonly tone?: SapAlertTone | undefined;
  readonly title?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
}

export function SapAlert({ tone = "info", title, action, className, children }: SapAlertProps) {
  return (
    <div
      className={cn(
        "flex min-w-0 items-start gap-2 rounded-xl border px-3 py-2.5 text-sm",
        toneClasses[tone],
        className,
      )}
      data-slot="sap-alert"
      data-tone={tone}
      role="alert"
    >
      <div className="min-w-0 flex-1">
        {title ? <div className="font-medium">{title}</div> : null}
        {children ? <div className={cn("text-xs", title ? "mt-0.5" : "")}>{children}</div> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}
