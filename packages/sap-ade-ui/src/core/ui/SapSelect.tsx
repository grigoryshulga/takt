import {
  Children,
  Fragment,
  isValidElement,
  useState,
  type ChangeEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { useSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

export interface SapSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}
export interface SapSelectProps {
  readonly value?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly options?: readonly SapSelectOption[] | undefined;
  readonly children?: ReactNode | undefined;
  readonly onValueChange?: ((value: string) => void) | undefined;
  readonly onChange?: ((event: ChangeEvent<HTMLSelectElement>) => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly required?: boolean | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly size?: "compact" | "default" | "sm" | undefined;
  readonly className?: string | undefined;
  readonly triggerClassName?: string | undefined;
}

const nodeText = (n: ReactNode): string =>
  typeof n === "string" || typeof n === "number"
    ? String(n)
    : Array.isArray(n)
      ? n.map(nodeText).join("")
      : isValidElement<{ readonly children?: ReactNode }>(n)
        ? nodeText(n.props.children)
        : "";

function extractOptions(children: ReactNode): SapSelectOption[] {
  const out: SapSelectOption[] = [];
  const visit = (nodes: ReactNode) =>
    Children.forEach(nodes, (c) => {
      if (!isValidElement(c)) return;
      const el = c as ReactElement<{
        value?: string | number;
        disabled?: boolean;
        children?: ReactNode;
      }>;
      if (el.type === Fragment || el.type === "optgroup") visit(el.props.children);
      else if (el.type === "option") {
        const label = nodeText(el.props.children).trim();
        const value = el.props.value === undefined ? label : String(el.props.value);
        out.push({
          value,
          label: label || value,
          ...(el.props.disabled ? { disabled: true } : {}),
        });
      }
    });
  visit(children);
  return out;
}

const syntheticChange = (
  value: string,
  name?: string,
  id?: string,
): ChangeEvent<HTMLSelectElement> => {
  const target = { value, name: name ?? "", id: id ?? "" } as unknown as HTMLSelectElement;
  return {
    target,
    currentTarget: target,
    type: "change",
    bubbles: true,
    cancelable: false,
    defaultPrevented: false,
    eventPhase: 2,
    isTrusted: false,
    timeStamp: 0,
    preventDefault: () => {},
    isDefaultPrevented: () => false,
    stopPropagation: () => {},
    isPropagationStopped: () => false,
    persist: () => {},
    nativeEvent: new Event("change", { bubbles: true }),
  };
};

export function SapSelect({
  value,
  defaultValue,
  options,
  children,
  onValueChange,
  onChange,
  placeholder = "Выберите значение",
  disabled = false,
  required = false,
  id,
  name,
  ariaLabel,
  "aria-label": ariaLabelProp,
  size = "default",
  className,
  triggerClassName,
}: SapSelectProps) {
  const { controls } = useSapHost();
  const opts = options?.length ? options : extractOptions(children);
  const controlled = value !== undefined;
  const [uncontrolled, setUncontrolled] = useState(defaultValue ?? "");
  const cur = controlled ? value : uncontrolled;
  const known = opts.some((o) => o.value === cur);
  const label = ariaLabel ?? ariaLabelProp;
  const phVal = opts.some((o) => o.value === "") ? "__sap_select_placeholder__" : "";

  const handle = (next: string) => {
    if (!controlled) setUncontrolled(next);
    onValueChange?.(next);
    if (onChange) onChange(syntheticChange(next, name, id));
  };

  return (
    <span className={cn("relative inline-flex w-full min-w-0 items-center", className)}>
      <controls.Select
        {...(label === undefined ? {} : { "aria-label": label })}
        className={cn("min-w-0", triggerClassName)}
        data-slot="sap-select"
        disabled={disabled}
        {...(id === undefined ? {} : { id })}
        {...(name === undefined ? {} : { name })}
        onValueChange={handle}
        options={opts}
        placeholder={placeholder}
        required={required}
        size={size}
        value={cur}
      />
      <select
        aria-hidden="true"
        aria-label={label}
        className="pointer-events-none sr-only"
        data-slot="sap-select-native"
        disabled={disabled}
        onChange={(e) => handle(e.currentTarget.value)}
        tabIndex={-1}
        value={known ? cur : phVal}
      >
        {!known && (
          <option disabled value={phVal}>
            {placeholder}
          </option>
        )}
        {opts.map((o) => (
          <option disabled={o.disabled} key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </span>
  );
}
