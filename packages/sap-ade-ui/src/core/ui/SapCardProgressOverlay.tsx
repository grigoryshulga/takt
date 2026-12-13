import { SapBadge } from "./SapBadge";
import { cn } from "./cn";

export interface SapCardProgressStep {
  readonly current: number;
  readonly total: number;
}

export interface SapCardProgressOverlayProps {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly monoSubtitle?: boolean | undefined;
  readonly status?: string | undefined;
  readonly percent?: number | undefined;
  readonly step?: SapCardProgressStep | undefined;
  readonly className?: string | undefined;
}

export function clampProgressPercent(percent: number | undefined): number | undefined {
  if (percent === undefined || !Number.isFinite(percent)) return undefined;
  return Math.max(0, Math.min(100, Math.round(percent)));
}

export function SapCardProgressOverlay({
  title,
  subtitle,
  monoSubtitle = false,
  status,
  percent,
  step,
  className,
}: SapCardProgressOverlayProps) {
  const clampedPercent = clampProgressPercent(percent);
  const showStep = Boolean(step && Number.isFinite(step.total) && step.total > 0);
  const stepLabel =
    showStep && step
      ? `${Math.max(0, Math.min(Math.round(step.total), Math.round(step.current)))} / ${Math.round(step.total)}`
      : null;
  const showFooter = Boolean(status || clampedPercent !== undefined);

  return (
    <div
      aria-busy="true"
      aria-live="polite"
      className={cn(
        "pointer-events-auto absolute inset-0 z-20 flex items-center justify-center bg-background/60 p-3 backdrop-blur-[1px]",
        className,
      )}
      data-slot="sap-card-progress-overlay"
      role="status"
    >
      <div className="w-full max-w-[360px] rounded-lg border border-border bg-popover/95 px-4 py-3 shadow-md">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <span
              aria-hidden
              className="size-4 shrink-0 animate-spin rounded-full border-2 border-border/80 border-t-primary motion-reduce:animate-none"
              data-slot="sap-card-progress-spinner"
            />
            <span
              className="min-w-0 truncate font-semibold text-foreground text-sm leading-snug"
              data-slot="sap-card-progress-title"
            >
              {title}
            </span>
          </div>
          {stepLabel ? (
            <SapBadge
              className="shrink-0 border-primary/20 bg-accent text-accent-foreground tabular-nums dark:bg-accent"
              data-slot="sap-card-progress-step"
              size="sm"
              variant="outline"
            >
              {stepLabel}
            </SapBadge>
          ) : null}
        </div>

        {subtitle ? (
          <p
            className={cn(
              "mt-1 truncate text-muted-foreground text-xs leading-snug",
              monoSubtitle && "font-mono",
            )}
            data-slot="sap-card-progress-subtitle"
          >
            {subtitle}
          </p>
        ) : null}

        <div
          aria-hidden
          className="mt-2.5 h-1 w-full overflow-hidden rounded-full bg-border/60"
          data-slot="sap-card-progress-track"
        >
          {clampedPercent !== undefined ? (
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out motion-reduce:transition-none"
              data-mode="determinate"
              data-slot="sap-card-progress-bar"
              style={{ width: `${clampedPercent}%` }}
            />
          ) : (
            <div
              className="sap-card-progress-indeterminate h-full rounded-full bg-primary"
              data-mode="indeterminate"
              data-slot="sap-card-progress-bar"
            />
          )}
        </div>

        {showFooter ? (
          <div className="mt-2 flex min-w-0 items-center justify-between gap-2 text-muted-foreground text-xs leading-none">
            <span className="min-w-0 truncate" data-slot="sap-card-progress-status">
              {status ?? ""}
            </span>
            {clampedPercent !== undefined ? (
              <span className="shrink-0 tabular-nums" data-slot="sap-card-progress-percent">
                {`${clampedPercent}%`}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
