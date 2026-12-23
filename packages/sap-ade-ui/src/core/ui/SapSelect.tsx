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

function optionTextFromNode(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(optionTextFromNode).join("");
  if (isValidElement<{ readonly children?: ReactNode }>(node)) {
    return optionTextFromNode(node.props.children);
  }
  return "";
}

function extractOptionsFromChildren(children: ReactNode): SapSelectOption[] {
  const result: SapSelectOption[] = [];
  const visit = (nodes: ReactNode) => {
    Children.forEach(nodes, (child) => {
      if (!isValidElement(child)) return;
      const element = child as ReactElement<{
        readonly value?: string | number | undefined;
        readonly disabled?: boolean | undefined;
        readonly children?: ReactNode | undefined;
      }>;
      if (element.type === Fragment || element.type === "optgroup") {
        visit(element.props.children);
        return;
      }
      if (element.type === "option") {
        const label = optionTextFromNode(element.props.children).trim();
        const rawValue = element.props.value;
        const value = rawValue === undefined ? label : String(rawValue);
        result.push({
          value,
          label: label || value,
          ...(element.props.disabled ? { disabled: true } : {}),
        });
      }
    });
  };
  visit(children);
  return result;
}

function createSyntheticSelectChangeEvent(
  value: string,
  name: string | undefined,
  id: string | undefined,
): ChangeEvent<HTMLSelectElement> {
  const target = {
    value,
    name: name ?? "",
    id: id ?? "",
  } as unknown as HTMLSelectElement;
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
}

/**
 * Accessible select compatibility adapter delegating to the host's Select primitive,
 * supporting both `options` + `onValueChange` and native `<option>` + `onChange`.
 */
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
  const resolvedOptions =
    options && options.length > 0 ? options : extractOptionsFromChildren(children);
  const isControlled = value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState<string>(defaultValue ?? "");
  const currentValue = isControlled ? value : uncontrolledValue;
  const knownOption = resolvedOptions.find((option) => option.value === currentValue);
  const hasEmptyOption = resolvedOptions.some((option) => option.value === "");
  const resolvedAriaLabel = ariaLabel ?? ariaLabelProp;
  const nativePlaceholderValue = hasEmptyOption ? "__sap_select_placeholder__" : "";

  const handleSelectChange = (next: string) => {
    if (!isControlled) {
      setUncontrolledValue(next);
    }
    onValueChange?.(next);
    if (onChange) {
      onChange(createSyntheticSelectChangeEvent(next, name, id));
    }
  };

  return (
    <span className={cn("relative inline-flex w-full min-w-0 items-center", className)}>
      <controls.Select
        {...(resolvedAriaLabel === undefined ? {} : { "aria-label": resolvedAriaLabel })}
        className={cn("min-w-0", triggerClassName)}
        data-slot="sap-select"
        disabled={disabled}
        {...(id === undefined ? {} : { id })}
        {...(name === undefined ? {} : { name })}
        onValueChange={handleSelectChange}
        options={resolvedOptions}
        placeholder={placeholder}
        required={required}
        size={size}
        value={currentValue}
      />
      <select
        aria-hidden="true"
        aria-label={resolvedAriaLabel}
        className="pointer-events-none sr-only"
        data-slot="sap-select-native"
        disabled={disabled}
        onChange={(event) => handleSelectChange(event.currentTarget.value)}
        tabIndex={-1}
        value={knownOption ? currentValue : nativePlaceholderValue}
      >
        {knownOption ? null : (
          <option disabled value={nativePlaceholderValue}>
            {placeholder}
          </option>
        )}
        {resolvedOptions.map((option) => (
          <option disabled={option.disabled} key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}
