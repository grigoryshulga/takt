import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { SearchIcon } from "lucide-react";
import { useSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

export interface SapInputProps extends Omit<
  InputHTMLAttributes<HTMLInputElement>,
  "className" | "size"
> {
  readonly className?: string | undefined;
  readonly invalid?: boolean | undefined;
  readonly size?: "compact" | "default" | "sm" | undefined;
}

export function SapInput({
  "aria-invalid": ariaInvalid,
  className,
  defaultValue,
  invalid = false,
  size = "default",
  type,
  value,
  ...props
}: SapInputProps) {
  const { controls } = useSapHost();
  const resolvedInvalid =
    invalid || (ariaInvalid !== undefined && ariaInvalid !== false && ariaInvalid !== "false");
  const resolvedValue =
    typeof value === "string" || typeof value === "number"
      ? value
      : Array.isArray(value)
        ? value.join(",")
        : undefined;
  const resolvedDefaultValue =
    typeof defaultValue === "string" || typeof defaultValue === "number"
      ? defaultValue
      : Array.isArray(defaultValue)
        ? defaultValue.join(",")
        : undefined;

  return (
    <controls.Input
      {...props}
      {...(className === undefined ? {} : { className })}
      data-slot="sap-input"
      {...(resolvedDefaultValue === undefined ? {} : { defaultValue: resolvedDefaultValue })}
      invalid={resolvedInvalid}
      size={size}
      {...(type === undefined ? {} : { type })}
      {...(resolvedValue === undefined ? {} : { value: resolvedValue })}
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
        className="pointer-events-none absolute left-2 z-10 size-3.5 text-muted-foreground"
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
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
}

export function SapTextarea({
  "aria-invalid": ariaInvalid,
  className,
  "data-slot": dataSlot = "sap-textarea",
  "data-testid": dataTestId,
  defaultValue,
  invalid = false,
  mono = false,
  rows = 4,
  value,
  ...props
}: SapTextareaProps) {
  const { controls } = useSapHost();
  const resolvedInvalid =
    invalid || (ariaInvalid !== undefined && ariaInvalid !== false && ariaInvalid !== "false");
  const resolvedValue =
    typeof value === "string" || typeof value === "number"
      ? String(value)
      : Array.isArray(value)
        ? value.join(",")
        : undefined;
  const resolvedDefaultValue =
    typeof defaultValue === "string" || typeof defaultValue === "number"
      ? String(defaultValue)
      : Array.isArray(defaultValue)
        ? defaultValue.join(",")
        : undefined;
  const resolvedSpellCheck =
    props.spellCheck === undefined
      ? undefined
      : props.spellCheck === true || props.spellCheck === "true";
  const resolvedClassName = cn(mono && "font-mono text-xs", className);

  return (
    <controls.Textarea
      aria-label={props["aria-label"]}
      autoFocus={props.autoFocus}
      {...(resolvedClassName ? { className: resolvedClassName } : {})}
      data-slot={dataSlot}
      {...(dataTestId === undefined ? {} : { "data-testid": dataTestId })}
      {...(resolvedDefaultValue === undefined ? {} : { defaultValue: resolvedDefaultValue })}
      disabled={props.disabled}
      id={props.id}
      invalid={resolvedInvalid}
      name={props.name}
      onBlur={props.onBlur}
      onChange={props.onChange}
      onKeyDown={props.onKeyDown}
      placeholder={props.placeholder}
      readOnly={props.readOnly}
      rows={rows}
      {...(resolvedSpellCheck === undefined ? {} : { spellCheck: resolvedSpellCheck })}
      {...(resolvedValue === undefined ? {} : { value: resolvedValue })}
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
