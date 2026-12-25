import type { LucideIcon } from "lucide-react";
import { AlertCircleIcon, CheckIcon, LoaderCircleIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";
import { useSapHost } from "../../host/SapHostContext";
import type { SapHostButtonSize, SapHostButtonVariant } from "../../host/types";
import { cn } from "./cn";
import { SapTooltip } from "./SapTooltip";
import type { SapAsyncActionStatus } from "./useAsyncAction";

export type SapButtonVariant = SapHostButtonVariant | "accent";
export type SapButtonSize = SapHostButtonSize;

// SAP semantic CTA override; geometry, hover/focus mechanics, and a11y stay in host Button.
const ACCENT_VARIANT_CLASS =
  "border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)] shadow-none focus-visible:ring-[var(--sap-cta-batch-fg)] [:hover,[data-pressed]]:bg-[var(--sap-cta-batch)]/90";

const ACTION_STATUS_CLASSES: Readonly<Record<"success" | "error", string>> = {
  success:
    "[--control-icon-color:currentColor] border-success/32 bg-success/8 text-success-foreground shadow-none [:hover,[data-pressed]]:bg-success/12 [:active,[data-pressed]]:bg-success/16 dark:bg-success/16 dark:[:hover,[data-pressed]]:bg-success/20 dark:[:active,[data-pressed]]:bg-success/24",
  error:
    "[--control-icon-color:currentColor] border-error/32 bg-error/8 text-error-foreground shadow-none [:hover,[data-pressed]]:bg-error/12 [:active,[data-pressed]]:bg-error/16 dark:bg-error/16 dark:[:hover,[data-pressed]]:bg-error/20 dark:[:active,[data-pressed]]:bg-error/24",
};

export interface SapButtonProps extends Omit<
  ComponentProps<"button">,
  "className" | "children" | "type"
> {
  readonly variant?: SapButtonVariant | undefined;
  readonly size?: SapButtonSize | undefined;
  readonly type?: "button" | "submit" | "reset" | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
  readonly loading?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly pendingLabel?: string | undefined;
  readonly actionStatus?: SapAsyncActionStatus | undefined;
  readonly statusLabel?: string | undefined;
  readonly successLabel?: string | undefined;
  readonly errorLabel?: string | undefined;
  readonly "data-slot"?: string | undefined;
}

export function SapButton({
  variant,
  size,
  className,
  children,
  loading = false,
  pending = false,
  pendingLabel,
  actionStatus,
  statusLabel,
  successLabel,
  errorLabel,
  disabled,
  type = "button",
  "data-slot": dataSlot = "sap-button",
  ...props
}: SapButtonProps) {
  const { controls } = useSapHost();
  const HostButton = controls.Button;

  const isPending = Boolean(loading || pending || actionStatus === "pending");
  const isSuccess = !isPending && actionStatus === "success";
  const isError = !isPending && actionStatus === "error";
  const effectiveStatus: SapAsyncActionStatus = isPending
    ? "pending"
    : isSuccess
      ? "success"
      : isError
        ? "error"
        : "idle";

  const resolvedSuccessLabel = successLabel ?? statusLabel;
  const resolvedErrorLabel = errorLabel ?? statusLabel;
  const usesStackedLabel =
    pendingLabel !== undefined ||
    resolvedSuccessLabel !== undefined ||
    resolvedErrorLabel !== undefined ||
    isPending;

  const isAccent = variant === "accent";
  const hostVariant: SapHostButtonVariant | undefined =
    isSuccess || isError ? "secondary" : isAccent ? "default" : variant;

  return (
    <HostButton
      {...props}
      aria-busy={isPending || undefined}
      className={cn(
        isAccent && !isSuccess && !isError && ACCENT_VARIANT_CLASS,
        isSuccess && ACTION_STATUS_CLASSES.success,
        isError && ACTION_STATUS_CLASSES.error,
        className,
      )}
      data-action-status={effectiveStatus}
      data-slot={dataSlot}
      disabled={disabled || isPending}
      size={size}
      type={type}
      variant={hostVariant}
    >
      {usesStackedLabel ? (
        <span className="inline-grid items-center justify-items-center">
          <span
            aria-hidden={effectiveStatus !== "idle" || undefined}
            className={cn(
              "inline-flex items-center justify-center gap-1.5 [grid-area:1/1]",
              effectiveStatus !== "idle" && "invisible",
            )}
          >
            {children}
          </span>
          {pendingLabel !== undefined ? (
            <span
              aria-hidden={!isPending || undefined}
              className={cn(
                "inline-flex items-center justify-center gap-1.5 [grid-area:1/1]",
                !isPending && "invisible",
              )}
            >
              <LoaderCircleIcon
                aria-hidden
                className={cn("size-3.5", isPending && "sap-spinner")}
              />
              <span>{pendingLabel}</span>
            </span>
          ) : isPending ? (
            <span className="inline-flex items-center justify-center [grid-area:1/1]">
              <LoaderCircleIcon aria-hidden className="size-3.5 sap-spinner" />
            </span>
          ) : null}
          {resolvedSuccessLabel !== undefined ? (
            <span
              aria-hidden={!isSuccess || undefined}
              className={cn(
                "inline-flex items-center justify-center gap-1.5 [grid-area:1/1]",
                !isSuccess && "invisible",
              )}
            >
              <CheckIcon aria-hidden className="size-3.5" />
              <span>{resolvedSuccessLabel}</span>
            </span>
          ) : null}
          {resolvedErrorLabel !== undefined ? (
            <span
              aria-hidden={!isError || undefined}
              className={cn(
                "inline-flex items-center justify-center gap-1.5 [grid-area:1/1]",
                !isError && "invisible",
              )}
            >
              <AlertCircleIcon aria-hidden className="size-3.5" />
              <span>{resolvedErrorLabel}</span>
            </span>
          ) : null}
        </span>
      ) : (
        <>
          {isSuccess ? <CheckIcon aria-hidden className="size-3.5" /> : null}
          {isError ? <AlertCircleIcon aria-hidden className="size-3.5" /> : null}
          {children}
        </>
      )}
    </HostButton>
  );
}

export interface SapIconButtonProps extends Omit<
  ComponentProps<"button">,
  "className" | "children" | "aria-label" | "type"
> {
  readonly variant?: SapButtonVariant | undefined;
  readonly size?: SapButtonSize | undefined;
  readonly type?: "button" | "submit" | "reset" | undefined;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly className?: string | undefined;
  readonly loading?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly "data-slot"?: string | undefined;
}

export function SapIconButton({
  label,
  icon: Icon,
  variant = "ghost",
  size = "icon",
  className,
  loading = false,
  pending = false,
  disabled,
  type = "button",
  "data-slot": dataSlot = "sap-icon-button",
  ...props
}: SapIconButtonProps) {
  const { controls } = useSapHost();
  const HostButton = controls.Button;

  const isPending = Boolean(loading || pending);
  const isAccent = variant === "accent";
  const hostVariant: SapHostButtonVariant = isAccent ? "default" : variant;

  return (
    <SapTooltip label={label}>
      <HostButton
        {...props}
        aria-busy={isPending || undefined}
        aria-label={label}
        className={cn(isAccent && ACCENT_VARIANT_CLASS, className)}
        data-slot={dataSlot}
        disabled={disabled || isPending}
        size={size}
        type={type}
        variant={hostVariant}
      >
        {isPending ? (
          <LoaderCircleIcon aria-hidden className="sap-spinner" />
        ) : (
          <Icon aria-hidden />
        )}
      </HostButton>
    </SapTooltip>
  );
}
