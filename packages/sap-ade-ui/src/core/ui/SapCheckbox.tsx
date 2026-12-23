import { Switch as SwitchPrimitive } from "@base-ui/react/switch";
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
        "flex min-w-0 cursor-pointer items-start gap-2.5 text-sm",
        disabled && "cursor-not-allowed opacity-64",
        className,
      )}
      data-slot="sap-switch"
    >
      <SwitchPrimitive.Root
        checked={checked}
        className="inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-input p-0.5 outline-none transition-[background-color,box-shadow] duration-200 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background data-checked:bg-primary data-disabled:cursor-not-allowed sm:h-4.5 sm:w-8"
        disabled={disabled}
        onCheckedChange={onCheckedChange}
      >
        <SwitchPrimitive.Thumb className="pointer-events-none block size-4 shrink-0 rounded-full bg-background shadow-xs transition-[translate,background-color] duration-150 data-checked:translate-x-4 data-checked:bg-primary-foreground dark:data-unchecked:bg-muted-foreground dark:data-checked:bg-white sm:size-3.5 sm:data-checked:translate-x-3.5" />
      </SwitchPrimitive.Root>
      {label || description ? (
        <span className="min-w-0">
          {label ? <span className="block font-medium text-foreground">{label}</span> : null}
          {description ? (
            <span className="mt-0.5 block text-muted-foreground text-xs">{description}</span>
          ) : null}
        </span>
      ) : null}
    </label>
  );
}
