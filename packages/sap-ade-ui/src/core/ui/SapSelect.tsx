import { ChevronDownIcon } from "lucide-react";
import { cn } from "./cn";

export interface SapSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export interface SapSelectProps {
  readonly value: string;
  readonly options: readonly SapSelectOption[];
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

/**
 * Native select keeps keyboard and mobile behavior reliable. Catalogs above the
 * select limit are composed by lane authors from SapSearchInput + visibleOptions.
 */
export function SapSelect({
  value,
  options,
  onValueChange,
  placeholder = "Выберите значение",
  disabled = false,
  id,
  ariaLabel,
  className,
}: SapSelectProps) {
  const known = options.some((option) => option.value === value);
  return (
    <span className={cn("relative inline-flex w-full min-w-0 items-center", className)}>
      <select
        aria-label={ariaLabel}
        className="h-8 w-full min-w-0 appearance-none rounded-lg border border-input bg-background py-0 pr-7 pl-2.5 text-foreground text-sm shadow-xs/5 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/24 disabled:pointer-events-none disabled:opacity-64 dark:bg-input/32 sm:h-7.5"
        data-slot="sap-select"
        disabled={disabled}
        id={id}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        value={known ? value : ""}
      >
        {known ? null : <option value="">{placeholder}</option>}
        {options.map((option) => (
          <option disabled={option.disabled} key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <ChevronDownIcon
        aria-hidden
        className="pointer-events-none absolute right-2 size-3.5 text-muted-foreground"
      />
    </span>
  );
}
