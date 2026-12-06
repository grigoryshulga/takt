import { ChevronDownIcon } from "lucide-react";
import { cn } from "./cn";

export interface SapSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

const selectSizeClasses = {
  compact: "h-7 rounded-md pr-7 pl-2.5 text-xs",
  default: "h-8 rounded-lg pr-7 pl-2.5 text-sm sm:h-7.5",
} as const;

export interface SapSelectProps {
  readonly value: string;
  readonly options: readonly SapSelectOption[];
  readonly onValueChange: (value: string) => void;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly size?: keyof typeof selectSizeClasses | undefined;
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
  size = "default",
  className,
}: SapSelectProps) {
  const known = options.some((option) => option.value === value);
  return (
    <span className={cn("relative inline-flex w-full min-w-0 items-center", className)}>
      <select
        aria-label={ariaLabel}
        className={cn(
          "w-full min-w-0 cursor-pointer appearance-none border border-input bg-background not-dark:bg-clip-padding py-0 text-foreground shadow-xs/5 outline-none transition-[box-shadow,border-color] focus-visible:border-ring focus-visible:shadow-none focus-visible:ring-[3px] focus-visible:ring-ring/24 disabled:pointer-events-none disabled:opacity-64 dark:bg-input/32",
          selectSizeClasses[size],
        )}
        data-size={size}
        data-slot="sap-select"
        disabled={disabled}
        id={id}
        onChange={(event) => onValueChange(event.currentTarget.value)}
        value={known ? value : ""}
      >
        {known ? null : (
          <option className="bg-popover text-popover-foreground" value="">
            {placeholder}
          </option>
        )}
        {options.map((option) => (
          <option
            className="bg-popover text-popover-foreground"
            disabled={option.disabled}
            key={option.value}
            value={option.value}
          >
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
