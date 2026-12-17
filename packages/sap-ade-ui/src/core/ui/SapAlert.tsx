import { XIcon } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";
import { SapIconButton } from "./SapButton";
import { cn } from "./cn";

export const DEFAULT_SAP_STATUS_AUTO_DISMISS_MS = 4500;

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
  readonly onDismiss?: (() => void) | undefined;
  readonly dismissLabel?: string | undefined;
  readonly autoDismissMs?: number | undefined;
  readonly dismissKey?: string | number | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
}

export function shouldAutoDismissSapAlert(input: {
  readonly tone: SapAlertTone;
  readonly onDismiss?: (() => void) | undefined;
  readonly autoDismissMs?: number | undefined;
}): boolean {
  return (
    input.tone !== "danger" &&
    Boolean(input.onDismiss) &&
    typeof input.autoDismissMs === "number" &&
    Number.isFinite(input.autoDismissMs) &&
    input.autoDismissMs > 0
  );
}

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
  const onDismissRef = useRef(onDismiss);
  const activeDismissKeyRef = useRef(dismissKey);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest dismiss callback without resetting auto-dismiss timer on parent re-renders
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  const canAutoDismiss = shouldAutoDismissSapAlert({ tone, onDismiss, autoDismissMs });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages auto-dismiss timer for non-danger status banners
  useEffect(() => {
    activeDismissKeyRef.current = dismissKey;
    if (!canAutoDismiss || autoDismissMs === undefined) {
      return;
    }
    const scheduledKey = dismissKey;
    // oxlint-disable-next-line effecttsgo/global-timers -- UI auto-dismiss timer for non-danger status banners
    const timer = globalThis.setTimeout(() => {
      if (activeDismissKeyRef.current === scheduledKey) {
        onDismissRef.current?.();
      }
    }, autoDismissMs);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [canAutoDismiss, autoDismissMs, dismissKey]);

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
      {action || onDismiss ? (
        <div className="flex shrink-0 items-center gap-1">
          {action}
          {onDismiss ? (
            <SapIconButton
              data-slot="sap-alert-dismiss"
              icon={XIcon}
              label={dismissLabel}
              onClick={onDismiss}
              size="icon-sm"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
