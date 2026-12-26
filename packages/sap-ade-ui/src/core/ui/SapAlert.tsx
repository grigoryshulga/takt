import { XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { SapIconButton } from "./SapButton";
import { cn } from "./cn";

export const DEFAULT_SAP_STATUS_AUTO_DISMISS_MS = 4500;
export type SapAlertTone = "danger" | "info" | "success" | "warning";

const TONE_CLS: Readonly<Record<SapAlertTone, string>> = {
  danger: "border-error/32 bg-error-surface text-error-foreground",
  info: "border-info/32 bg-info/4 text-foreground dark:bg-info/12",
  success: "border-success/32 bg-success/4 text-foreground dark:bg-success/12",
  warning: "border-warning/32 bg-warning-surface text-warning-foreground",
};
const SIZE_CLS = {
  compact: "gap-2 rounded-lg px-2.5 py-1.5 text-xs",
  default: "gap-2.5 rounded-xl px-3.5 py-2.5 text-sm",
} as const;

export interface SapAlertProps {
  readonly tone?: SapAlertTone | undefined;
  readonly size?: keyof typeof SIZE_CLS | undefined;
  readonly title?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly dismissLabel?: string | undefined;
  readonly autoDismissMs?: number | undefined;
  readonly dismissKey?: string | number | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
}

export const shouldAutoDismissSapAlert = (i: {
  readonly tone: SapAlertTone;
  readonly onDismiss?: (() => void) | undefined;
  readonly autoDismissMs?: number | undefined;
}): boolean =>
  i.tone !== "danger" &&
  Boolean(i.onDismiss) &&
  typeof i.autoDismissMs === "number" &&
  Number.isFinite(i.autoDismissMs) &&
  i.autoDismissMs > 0;

export function SapAlert({
  tone = "info",
  size = "default",
  title,
  action,
  onDismiss,
  dismissLabel = "Закрыть уведомление",
  autoDismissMs,
  dismissKey,
  className,
  children,
}: SapAlertProps) {
  const dismissRef = useRef(onDismiss);
  const keyRef = useRef(dismissKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest dismiss callback without resetting auto-dismiss timer on parent re-renders
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);

  const canAuto = shouldAutoDismissSapAlert({ tone, onDismiss, autoDismissMs });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages auto-dismiss timer for non-danger status banners
  useEffect(() => {
    keyRef.current = dismissKey;
    if (!canAuto || autoDismissMs === undefined) return;
    // oxlint-disable-next-line effecttsgo/global-timers -- UI auto-dismiss timer for non-danger status banners
    const t = globalThis.setTimeout(() => {
      if (keyRef.current === dismissKey) dismissRef.current?.();
    }, autoDismissMs);
    return () => globalThis.clearTimeout(t);
  }, [canAuto, autoDismissMs, dismissKey]);

  return (
    <div
      className={cn("flex min-w-0 items-start border", SIZE_CLS[size], TONE_CLS[tone], className)}
      data-size={size}
      data-slot="sap-alert"
      data-tone={tone}
      role="alert"
    >
      <div className="min-w-0 flex-1">
        {title && <div className="font-medium leading-snug">{title}</div>}
        {children && (
          <div className={cn("text-xs leading-relaxed", title && "mt-0.5")}>{children}</div>
        )}
      </div>
      {(action || onDismiss) && (
        <div className="flex shrink-0 items-center gap-1">
          {action}
          {onDismiss && (
            <SapIconButton
              data-slot="sap-alert-dismiss"
              icon={XIcon}
              label={dismissLabel}
              onClick={onDismiss}
              size="icon-sm"
            />
          )}
        </div>
      )}
    </div>
  );
}
