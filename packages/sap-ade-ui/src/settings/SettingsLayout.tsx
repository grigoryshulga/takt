import type { ReactNode } from "react";
import { cn } from "../core/ui/cn";

export interface SapSettingsGroupProps {
  readonly divided?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapSettingsGroup({ divided = true, className, children }: SapSettingsGroupProps) {
  return (
    <div
      className={cn(
        "relative overflow-visible rounded-xl border border-border/60 bg-card/40 text-foreground shadow-xs/5",
        divided && "divide-y divide-border/50",
        className,
      )}
      data-slot="sap-settings-group"
    >
      {children}
    </div>
  );
}

export interface SapSettingsSectionProps {
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly titleAction?: ReactNode | undefined;
  readonly headerAction?: ReactNode | undefined;
  readonly variant?: "grouped" | "plain" | undefined;
  readonly divided?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapSettingsSection({
  title,
  description,
  titleAction,
  headerAction,
  variant = "grouped",
  divided = true,
  className,
  children,
}: SapSettingsSectionProps) {
  return (
    <section className={cn("space-y-2.5", className)} data-slot="sap-settings-section">
      <div className="flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="flex min-h-7 items-center gap-2 font-semibold text-base text-foreground">
            {title}
          </h2>
          {titleAction}
        </div>
        {headerAction ? (
          <div className="flex min-h-7 min-w-7 items-center justify-end gap-1.5">
            {headerAction}
          </div>
        ) : null}
        {description ? <p className="w-full text-muted-foreground text-xs">{description}</p> : null}
      </div>
      {variant === "grouped" ? (
        <SapSettingsGroup divided={divided}>{children}</SapSettingsGroup>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </section>
  );
}

export interface SapSettingsRowProps {
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly control?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function SapSettingsRow({
  title,
  description,
  control,
  children,
  className,
}: SapSettingsRowProps) {
  return (
    <div
      className={cn("@container/sap-settings-row px-3 py-3 sm:px-4", className)}
      data-slot="sap-settings-row"
    >
      <div className="flex flex-col gap-3 @min-[32rem]/sap-settings-row:grid @min-[32rem]/sap-settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/sap-settings-row:items-center @min-[32rem]/sap-settings-row:gap-8">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 items-center gap-1.5 font-medium text-foreground text-sm">
            {title}
          </div>
          {description ? (
            <div className="max-w-2xl text-pretty text-muted-foreground text-xs leading-normal">
              {description}
            </div>
          ) : null}
        </div>
        {control ? (
          <div className="flex w-full min-w-0 shrink-0 items-center gap-2 @min-[32rem]/sap-settings-row:w-auto @min-[32rem]/sap-settings-row:justify-end">
            {control}
          </div>
        ) : null}
      </div>
      {children ? <div className="mt-3">{children}</div> : null}
    </div>
  );
}
