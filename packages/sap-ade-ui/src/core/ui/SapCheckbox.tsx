import type { ReactNode } from "react";
import { useSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

export interface SapCheckboxProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly label?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
  readonly className?: string | undefined;
}

export function SapCheckbox({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
  className,
}: SapCheckboxProps) {
  const { controls } = useSapHost();
  const hasDescription = Boolean(description);
  return (
    <label
      className={cn(
        "flex min-w-0 cursor-pointer gap-2 text-sm",
        hasDescription ? "items-start" : "items-center",
        disabled && "cursor-not-allowed",
        className,
      )}
      data-slot="sap-checkbox"
      htmlFor={id}
    >
      <controls.Checkbox
        checked={checked}
        className={hasDescription ? "mt-0.5" : undefined}
        disabled={disabled}
        id={id}
        onCheckedChange={onCheckedChange}
      />
      {label || description ? (
        <span className={cn("min-w-0", disabled && "opacity-64")}>
          {label ? <span className="block font-medium text-foreground">{label}</span> : null}
          {description ? (
            <span className="mt-0.5 block text-muted-foreground text-xs">{description}</span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
}

export interface SapSwitchProps {
  readonly checked: boolean;
  readonly onCheckedChange: (checked: boolean) => void;
  readonly label?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly className?: string | undefined;
}

export function SapSwitch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  id,
  "aria-label": ariaLabel,
  className,
}: SapSwitchProps) {
  const { controls } = useSapHost();
  return (
    <label
      className={cn(
        "flex min-w-0 cursor-pointer items-start gap-2.5 text-sm",
        disabled && "cursor-not-allowed",
        className,
      )}
      data-slot="sap-switch"
      htmlFor={id}
    >
      <controls.Switch
        aria-label={ariaLabel}
        checked={checked}
        disabled={disabled}
        id={id}
        onCheckedChange={onCheckedChange}
      />
      {label || description ? (
        <span className={cn("min-w-0", disabled && "opacity-64")}>
          {label ? <span className="block font-medium text-foreground">{label}</span> : null}
          {description ? (
            <span className="mt-0.5 block text-muted-foreground text-xs">{description}</span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
}
