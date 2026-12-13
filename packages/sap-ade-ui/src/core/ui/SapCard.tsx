import type { ReactNode } from "react";
import { cn } from "./cn";

export type SapCardTone = "accent" | "danger" | "default" | "warning";

const toneClasses: Readonly<Record<SapCardTone, string>> = {
  accent: "border-primary/40",
  default: "border-border/60",
  danger: "border-error/36",
  warning: "border-warning/36",
};

const paddingClasses = {
  none: "",
  xs: "p-2",
  sm: "p-3",
  md: "p-4",
} as const;

export interface SapCardProps {
  readonly tone?: SapCardTone | undefined;
  readonly padding?: keyof typeof paddingClasses | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapCard({ tone = "default", padding = "md", className, children }: SapCardProps) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-[var(--control-radius)] border bg-card/40 text-card-foreground shadow-xs/5",
        toneClasses[tone],
        paddingClasses[padding],
        className,
      )}
      data-slot="sap-card"
      data-tone={tone}
    >
      {children}
    </div>
  );
}

export interface SapCardHeaderProps {
  readonly title: ReactNode;
  readonly subtitle?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function SapCardHeader({ title, subtitle, actions, className }: SapCardHeaderProps) {
  return (
    <div className={cn("flex items-start justify-between gap-2", className)}>
      <div className="min-w-0">
        <div className="truncate font-medium text-foreground text-sm">{title}</div>
        {subtitle ? <div className="mt-0.5 text-muted-foreground text-xs">{subtitle}</div> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
    </div>
  );
}
