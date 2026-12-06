import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { SearchIcon } from "lucide-react";
import { cn } from "./cn";

const controlClasses =
  "w-full min-w-0 rounded-lg border border-input bg-background px-2.5 text-foreground text-sm shadow-xs/5 outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/24 disabled:pointer-events-none disabled:opacity-64 dark:bg-input/32";

export interface SapInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "className" | "size"
> {
  readonly className?: string | undefined;
  readonly invalid?: boolean | undefined;
}

export function SapInput({ className, invalid = false, ...props }: SapInputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(controlClasses, "h-8 sm:h-7.5", className)}
      data-slot="sap-input"
      {...props}
    />
  );
}

export interface SapSearchInputProps extends SapInputProps {
  readonly className?: string | undefined;
}

export function SapSearchInput({ className, value, ...props }: SapSearchInputProps) {
  return (
    <span className="relative inline-flex w-full items-center">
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
        "min-h-16 py-1.5 leading-5",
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
      <label className="font-medium text-xs" htmlFor={htmlFor}>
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
