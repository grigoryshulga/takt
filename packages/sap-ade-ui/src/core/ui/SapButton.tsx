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

const ACCENT_CLS =
  "border-[var(--sap-cta-batch)] bg-[var(--sap-cta-batch)] text-[var(--sap-cta-batch-fg)] shadow-none focus-visible:ring-[var(--sap-cta-batch-fg)] [:hover,[data-pressed]]:bg-[var(--sap-cta-batch)]/90";
const STATUS_CLS = {
  success:
    "[--control-icon-color:currentColor] border-success/32 bg-success/8 text-success-foreground shadow-none [:hover,[data-pressed]]:bg-success/12 [:active,[data-pressed]]:bg-success/16 dark:bg-success/16 dark:[:hover,[data-pressed]]:bg-success/20 dark:[:active,[data-pressed]]:bg-success/24",
  error:
    "[--control-icon-color:currentColor] border-error/32 bg-error/8 text-error-foreground shadow-none [:hover,[data-pressed]]:bg-error/12 [:active,[data-pressed]]:bg-error/16 dark:bg-error/16 dark:[:hover,[data-pressed]]:bg-error/20 dark:[:active,[data-pressed]]:bg-error/24",
} as const;

type BtnBase = Omit<ComponentProps<"button">, "className" | "children" | "type"> & {
  readonly variant?: SapButtonVariant | undefined;
  readonly size?: SapButtonSize | undefined;
  readonly type?: "button" | "submit" | "reset" | undefined;
  readonly className?: string | undefined;
  readonly loading?: boolean | undefined;
  readonly pending?: boolean | undefined;
  readonly "data-slot"?: string | undefined;
};

export interface SapButtonProps extends BtnBase {
  readonly children?: ReactNode | undefined;
  readonly pendingLabel?: string | undefined;
  readonly actionStatus?: SapAsyncActionStatus | undefined;
  readonly statusLabel?: string | undefined;
  readonly successLabel?: string | undefined;
  readonly errorLabel?: string | undefined;
}

const Layer = ({ visible, children }: { visible: boolean; children: ReactNode }) => (
  <span
    aria-hidden={!visible || undefined}
    className={cn(
      "inline-flex items-center justify-center gap-1.5 [grid-area:1/1]",
      !visible && "invisible",
    )}
  >
    {children}
  </span>
);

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
  const isPending = Boolean(loading || pending || actionStatus === "pending");
  const isSuccess = !isPending && actionStatus === "success";
  const isError = !isPending && actionStatus === "error";
  const status: SapAsyncActionStatus = isPending
    ? "pending"
    : isSuccess
      ? "success"
      : isError
        ? "error"
        : "idle";
  const okLbl = successLabel ?? statusLabel;
  const errLbl = errorLabel ?? statusLabel;
  const stacked =
    pendingLabel !== undefined || okLbl !== undefined || errLbl !== undefined || isPending;
  const isAccent = variant === "accent";

  return (
    <controls.Button
      {...props}
      aria-busy={isPending || undefined}
      className={cn(
        isAccent && !isSuccess && !isError && ACCENT_CLS,
        isSuccess && STATUS_CLS.success,
        isError && STATUS_CLS.error,
        className,
      )}
      data-action-status={status}
      data-slot={dataSlot}
      disabled={disabled || isPending}
      size={size}
      type={type}
      variant={isSuccess || isError ? "secondary" : isAccent ? "default" : variant}
    >
      {stacked ? (
        <span className="inline-grid items-center justify-items-center">
          <Layer visible={status === "idle"}>{children}</Layer>
          {pendingLabel !== undefined ? (
            <Layer visible={isPending}>
              <LoaderCircleIcon
                aria-hidden
                className={cn("size-3.5", isPending && "sap-spinner")}
              />
              <span>{pendingLabel}</span>
            </Layer>
          ) : isPending ? (
            <span className="inline-flex items-center justify-center [grid-area:1/1]">
              <LoaderCircleIcon aria-hidden className="size-3.5 sap-spinner" />
            </span>
          ) : null}
          {okLbl !== undefined && (
            <Layer visible={isSuccess}>
              <CheckIcon aria-hidden className="size-3.5" />
              <span>{okLbl}</span>
            </Layer>
          )}
          {errLbl !== undefined && (
            <Layer visible={isError}>
              <AlertCircleIcon aria-hidden className="size-3.5" />
              <span>{errLbl}</span>
            </Layer>
          )}
        </span>
      ) : (
        <>
          {isSuccess && <CheckIcon aria-hidden className="size-3.5" />}
          {isError && <AlertCircleIcon aria-hidden className="size-3.5" />}
          {children}
        </>
      )}
    </controls.Button>
  );
}

export interface SapIconButtonProps extends Omit<BtnBase, "aria-label"> {
  readonly label: string;
  readonly icon: LucideIcon;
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
  const isPending = Boolean(loading || pending);
  return (
    <SapTooltip label={label}>
      <controls.Button
        {...props}
        aria-busy={isPending || undefined}
        aria-label={label}
        className={cn(variant === "accent" && ACCENT_CLS, className)}
        data-slot={dataSlot}
        disabled={disabled || isPending}
        size={size}
        type={type}
        variant={variant === "accent" ? "default" : variant}
      >
        {isPending ? (
          <LoaderCircleIcon aria-hidden className="sap-spinner" />
        ) : (
          <Icon aria-hidden />
        )}
      </controls.Button>
    </SapTooltip>
  );
}
