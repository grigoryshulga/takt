import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
import type { ReactNode } from "react";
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
  return (
    <label
      className={cn("flex min-w-0 items-start gap-2 text-sm", disabled && "opacity-64", className)}
      data-slot="sap-checkbox"
      htmlFor={id}
    >
      <input
        checked={checked}
        className="mt-0.5 size-4 shrink-0 rounded border-input accent-primary"
        disabled={disabled}
        id={id}
        onChange={(event) => onCheckedChange(event.currentTarget.checked)}
        type="checkbox"
      />
      {label || description ? (
        <span className="min-w-0">
          {label ? <span className="block">{label}</span> : null}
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
  readonly className?: string | undefined;
}

export function SapSwitch({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  className,
}: SapSwitchProps) {
  return (
    <label
      className={cn(
        "flex min-w-0 items-start gap-2.5 text-sm",
        disabled && "opacity-64",
        className,
      )}
      data-slot="sap-switch"
    >
      <SwitchPrimitive.Root
        checked={checked}
        className="inline-flex h-4.5 w-8 shrink-0 cursor-pointer items-center rounded-full bg-input p-0.5 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-checked:bg-primary data-disabled:cursor-not-allowed"
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      >
        <SwitchPrimitive.Thumb className="block size-3.5 rounded-full bg-background shadow-sm/5 transition-transform data-checked:translate-x-3.5" />
      </SwitchPrimitive.Root>
      {label || description ? (
        <span className="min-w-0">
          {label ? <span className="block">{label}</span> : null}
          {description ? (
            <span className="mt-0.5 block text-muted-foreground text-xs">{description}</span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
}
