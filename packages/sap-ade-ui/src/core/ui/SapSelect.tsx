import { Select as SelectPrimitive } from "@base-ui/react/select";
import { CheckIcon, ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import {
  Children,
  Fragment,
  isValidElement,
  useState,
  type ChangeEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { cn } from "./cn";

export interface SapSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

const selectSizeClasses = {
  compact:
    "h-7 gap-1 rounded-md px-[calc(--spacing(2)-1px)] text-xs before:rounded-[calc(var(--radius-md)-1px)] [&_svg:not([class*='size-'])]:size-3.5",
  default: "min-h-9 px-[calc(--spacing(3)-1px)] sm:min-h-8",
  sm: "min-h-8 gap-1.5 px-[calc(--spacing(2.5)-1px)] text-xs sm:min-h-7",
} as const;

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
  readonly size?: keyof typeof selectSizeClasses | undefined;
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
 * Custom accessible select built on @base-ui/react/select with T3Code's dropdown-glass
 * popover, supporting both `options` + `onValueChange` and native `<option>` + `onChange`.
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
  const resolvedOptions =
    options && options.length > 0 ? options : extractOptionsFromChildren(children);
  const isControlled = value !== undefined;
  const [uncontrolledValue, setUncontrolledValue] = useState<string>(defaultValue ?? "");
  const currentValue = isControlled ? value : uncontrolledValue;
  const knownOption = resolvedOptions.find((option) => option.value === currentValue);
  const selectValue: string | null = knownOption ? currentValue : null;
  const resolvedAriaLabel = ariaLabel ?? ariaLabelProp;

  const itemsMap: Record<string, string> = {};
  for (const option of resolvedOptions) {
    itemsMap[option.value] = option.label;
  }

  const handleSelectChange = (next: string | null) => {
    const nextValue = next ?? "";
    if (!isControlled) {
      setUncontrolledValue(nextValue);
    }
    onValueChange?.(nextValue);
    if (onChange) {
      onChange(createSyntheticSelectChangeEvent(nextValue, name, id));
    }
  };

  return (
    <span className={cn("relative inline-flex w-full min-w-0 items-center", className)}>
      <SelectPrimitive.Root
        disabled={disabled}
        id={id}
        items={itemsMap}
        name={name}
        onValueChange={handleSelectChange}
        required={required}
        value={selectValue}
      >
        <SelectPrimitive.Trigger
          aria-label={resolvedAriaLabel}
          className={cn(
            "relative inline-flex w-full min-w-0 cursor-pointer select-none items-center justify-between gap-2 rounded-[var(--control-radius)] border border-input bg-background not-dark:bg-clip-padding text-left text-base text-foreground shadow-xs/5 outline-none transition-[color,box-shadow,background-color] before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--control-radius)-1px)] not-data-disabled:not-focus-visible:not-aria-invalid:not-data-pressed:before:shadow-[0_1px_--theme(--color-black/4%)] focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:border-ring aria-invalid:border-destructive/36 focus-visible:aria-invalid:border-destructive/64 focus-visible:aria-invalid:ring-destructive/32 data-disabled:pointer-events-none data-disabled:opacity-64 sm:text-sm dark:bg-input/32 dark:not-data-disabled:not-focus-visible:not-aria-invalid:not-data-pressed:before:shadow-[0_-1px_--theme(--color-white/6%)] [[data-disabled],:focus-visible,[aria-invalid=true],[data-pressed]]:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='opacity-'])]:opacity-80 [&_svg:not([class*='text-'])]:text-icon-muted [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4",
            selectSizeClasses[size],
            triggerClassName,
          )}
          data-size={size}
          data-slot="sap-select"
          id={id}
        >
          <SelectPrimitive.Value
            className="min-w-0 flex-1 truncate data-placeholder:text-placeholder"
            data-slot="sap-select-value"
            placeholder={placeholder}
          >
            {knownOption ? knownOption.label : null}
          </SelectPrimitive.Value>
          <SelectPrimitive.Icon data-slot="sap-select-icon">
            <ChevronDownIcon aria-hidden className="-me-0.5 size-3.5 shrink-0 opacity-70" />
          </SelectPrimitive.Icon>
        </SelectPrimitive.Trigger>

        <SelectPrimitive.Portal>
          <SelectPrimitive.Positioner
            align="start"
            alignItemWithTrigger={false}
            className="z-[130] select-none"
            data-slot="sap-select-positioner"
            side="bottom"
            sideOffset={4}
          >
            <SelectPrimitive.Popup
              className="origin-(--transform-origin) rounded-lg text-foreground outline-none [-webkit-app-region:no-drag]"
              data-slot="sap-select-popup"
            >
              <SelectPrimitive.ScrollUpArrow
                className="top-0 z-50 flex h-6 w-full cursor-default items-center justify-center before:pointer-events-none before:absolute before:inset-x-px before:top-px before:h-[200%] before:rounded-t-[calc(var(--radius-lg)-1px)] before:bg-linear-to-b before:from-50% before:from-popover"
                data-slot="sap-select-scroll-up-arrow"
              >
                <ChevronUpIcon aria-hidden className="relative size-4" />
              </SelectPrimitive.ScrollUpArrow>
              <div className="dropdown-glass relative h-full min-w-(--anchor-width) rounded-lg shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]">
                <SelectPrimitive.List
                  className="max-h-[min(var(--available-height),18rem)] overflow-y-auto p-1"
                  data-slot="sap-select-list"
                >
                  {resolvedOptions.map((option) => (
                    <SelectPrimitive.Item
                      className="flex min-h-7 cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1 text-xs outline-none data-selected:bg-foreground/[0.08] data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-highlighted:bg-accent data-highlighted:text-accent-foreground data-disabled:opacity-64 sm:text-sm"
                      data-slot="sap-select-item"
                      disabled={option.disabled}
                      key={option.value}
                      value={option.value}
                    >
                      <SelectPrimitive.ItemText
                        className="min-w-0 flex-1 truncate"
                        data-slot="sap-select-item-text"
                      >
                        {option.label}
                      </SelectPrimitive.ItemText>
                      <SelectPrimitive.ItemIndicator
                        className="inline-flex shrink-0 items-center text-primary"
                        data-slot="sap-select-item-indicator"
                      >
                        <CheckIcon aria-hidden className="size-3.5" />
                      </SelectPrimitive.ItemIndicator>
                    </SelectPrimitive.Item>
                  ))}
                </SelectPrimitive.List>
              </div>
              <SelectPrimitive.ScrollDownArrow
                className="bottom-0 z-50 flex h-6 w-full cursor-default items-center justify-center before:pointer-events-none before:absolute before:inset-x-px before:bottom-px before:h-[200%] before:rounded-b-[calc(var(--radius-lg)-1px)] before:bg-linear-to-t before:from-50% before:from-popover"
                data-slot="sap-select-scroll-down-arrow"
              >
                <ChevronDownIcon aria-hidden className="relative size-4" />
              </SelectPrimitive.ScrollDownArrow>
            </SelectPrimitive.Popup>
          </SelectPrimitive.Positioner>
        </SelectPrimitive.Portal>
      </SelectPrimitive.Root>
      <select
        aria-hidden="true"
        aria-label={resolvedAriaLabel}
        className="pointer-events-none sr-only"
        data-slot="sap-select-native"
        disabled={disabled}
        onChange={(event) => handleSelectChange(event.currentTarget.value)}
        tabIndex={-1}
        value={knownOption ? currentValue : ""}
      >
        {knownOption ? null : <option value="">{placeholder}</option>}
        {resolvedOptions.map((option) => (
          <option disabled={option.disabled} key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </span>
  );
}
