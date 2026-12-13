import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { SearchIcon } from "lucide-react";
import { cn } from "./cn";

const controlClasses =
  "w-full min-w-0 border border-input bg-background not-dark:bg-clip-padding text-foreground shadow-xs/5 outline-none transition-[box-shadow,border-color] placeholder:text-placeholder focus-visible:border-ring focus-visible:shadow-none focus-visible:ring-[3px] focus-visible:ring-ring/24 aria-invalid:border-destructive/36 focus-visible:aria-invalid:border-destructive/64 focus-visible:aria-invalid:ring-destructive/16 disabled:pointer-events-none disabled:opacity-64 dark:bg-input/32 dark:aria-invalid:ring-destructive/24";

const inputSizeClasses = {
  compact: "h-7 rounded-md px-2.5 text-xs",
  default: "h-8 rounded-lg px-2.5 text-sm sm:h-7.5",
} as const;

export interface SapInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "className" | "size"
> {
  readonly className?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly size?: keyof typeof inputSizeClasses | undefined;
}

export function SapInput({
  className,
  invalid = false,
  size = "default",
  type,
  ...props
}: SapInputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        controlClasses,
        inputSizeClasses[size],
        type === "search" &&
          "[&::-webkit-search-cancel-button]:appearance-none [&::-webkit-search-decoration]:appearance-none",
        className,
      )}
      data-size={size}
      data-slot="sap-input"
      type={type}
      {...props}
    />
  );
}

export interface SapSearchInputProps extends SapInputProps {
  readonly className?: string | undefined;
  readonly wrapperClassName?: string | undefined;
}

export function SapSearchInput({
  className,
  wrapperClassName,
  value,
  ...props
}: SapSearchInputProps) {
  return (
    <span className={cn("relative inline-flex w-full min-w-0 items-center", wrapperClassName)}>
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
      />
      <SapInput className={cn("pl-7", className)} type="search" value={value} {...props} />
    </span>
  );
}

export interface SapTextareaProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  "className"
> {
  readonly className?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly mono?: boolean | undefined;
}

export function SapTextarea({
  className,
  invalid = false,
  mono = false,
  rows = 4,
  ...props
}: SapTextareaProps) {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      className={cn(
        controlClasses,
        "min-h-16 rounded-lg px-2.5 py-1.5 text-sm leading-5",
        mono && "font-mono text-xs",
        className,
      )}
      data-slot="sap-textarea"
      rows={rows}
      {...props}
    />
  );
}

export interface SapFieldProps {
  readonly label: ReactNode;
  readonly htmlFor?: string | undefined;
  readonly hint?: ReactNode | undefined;
  readonly error?: string | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapField({ label, htmlFor, hint, error, className, children }: SapFieldProps) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-1", className)} data-slot="sap-field">
      <label className="font-medium text-foreground text-xs" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <p className="text-destructive-foreground text-xs">{error}</p>
      ) : hint ? (
        <p className="text-muted-foreground text-2xs">{hint}</p>
      ) : null}
    </div>
  );
}
