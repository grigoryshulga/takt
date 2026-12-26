import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from "react";
import { SearchIcon } from "lucide-react";
import { useSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

const normVal = (v: unknown) =>
  typeof v === "string" || typeof v === "number" ? v : Array.isArray(v) ? v.join(",") : undefined;
const normStrVal = (v: unknown) => {
  const r = normVal(v);
  return r === undefined ? undefined : String(r);
};
const isInv = (inv: boolean, aria: unknown) =>
  inv || (aria !== undefined && aria !== false && aria !== "false");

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
  const [rv, rdv] = [normVal(value), normVal(defaultValue)];
  return (
    <controls.Input
      {...props}
      {...(className === undefined ? {} : { className })}
      data-slot="sap-input"
      {...(rdv === undefined ? {} : { defaultValue: rdv })}
      invalid={isInv(invalid, ariaInvalid)}
      size={size}
      {...(type === undefined ? {} : { type })}
      {...(rv === undefined ? {} : { value: rv })}
    />
  );
}

export interface SapSearchInputProps extends SapInputProps {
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
  const [rv, rdv] = [normStrVal(value), normStrVal(defaultValue)];
  const sc =
    props.spellCheck === undefined
      ? undefined
      : props.spellCheck === true || props.spellCheck === "true";
  const cls = cn(mono && "font-mono text-xs", className);
  return (
    <controls.Textarea
      aria-label={props["aria-label"]}
      autoFocus={props.autoFocus}
      {...(cls ? { className: cls } : {})}
      data-slot={dataSlot}
      {...(dataTestId === undefined ? {} : { "data-testid": dataTestId })}
      {...(rdv === undefined ? {} : { defaultValue: rdv })}
      disabled={props.disabled}
      id={props.id}
      invalid={isInv(invalid, ariaInvalid)}
      name={props.name}
      onBlur={props.onBlur}
      onChange={props.onChange}
      onKeyDown={props.onKeyDown}
      placeholder={props.placeholder}
      readOnly={props.readOnly}
      rows={rows}
      {...(sc === undefined ? {} : { spellCheck: sc })}
      {...(rv === undefined ? {} : { value: rv })}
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
