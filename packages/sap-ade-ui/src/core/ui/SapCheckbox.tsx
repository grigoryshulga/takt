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
export interface SapSwitchProps extends SapCheckboxProps {
  readonly "aria-label"?: string | undefined;
}

const ToggleWrap = ({
  id,
  slot,
  disabled,
  className,
  label,
  description,
  control,
}: Pick<SapCheckboxProps, "id" | "disabled" | "className" | "label" | "description"> & {
  slot: string;
  control: ReactNode;
}) => (
  <label
    className={cn(
      "flex min-w-0 cursor-pointer text-sm",
      disabled && "cursor-not-allowed",
      className,
    )}
    data-slot={slot}
    htmlFor={id}
  >
    {control}
    {(label || description) && (
      <span className={cn("min-w-0", disabled && "opacity-64")}>
        {label && <span className="block font-medium text-foreground">{label}</span>}
        {description && (
          <span className="mt-0.5 block text-muted-foreground text-xs">{description}</span>
        )}
      </span>
    )}
  </label>
);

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
  return (
    <ToggleWrap
      className={cn("gap-2", description ? "items-start" : "items-center", className)}
      control={
        <controls.Checkbox
          checked={checked}
          className={description ? "mt-0.5" : undefined}
          disabled={disabled}
          id={id}
          onCheckedChange={onCheckedChange}
        />
      }
      description={description}
      disabled={disabled}
      id={id}
      label={label}
      slot="sap-checkbox"
    />
  );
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
    <ToggleWrap
      className={cn("items-start gap-2.5", className)}
      control={
        <controls.Switch
          aria-label={ariaLabel}
          checked={checked}
          disabled={disabled}
          id={id}
          onCheckedChange={onCheckedChange}
        />
      }
      description={description}
      disabled={disabled}
      id={id}
      label={label}
      slot="sap-switch"
    />
  );
}
