import { Fragment, useState, type ReactNode } from "react";
import { createSapApiClient } from "../core/sapApiClient";
import { SapHostProvider } from "./SapHostContext";
import type {
  SapHostAdapter,
  SapHostAgentBridge,
  SapHostBadgeProps,
  SapHostButtonProps,
  SapHostCheckboxProps,
  SapHostConfirmDialogProps,
  SapHostControls,
  SapHostDialogProps,
  SapHostDropdownMenuProps,
  SapHostMarkdownProps,
  SapHostPopoverProps,
  SapHostEnvironment,
  SapHostI18n,
  SapHostInputProps,
  SapHostNavigation,
  SapHostSelectProps,
  SapHostSwitchProps,
  SapHostTabsProps,
  SapHostTextareaProps,
  SapHostToast,
  SapHostToggleGroupProps,
  SapHostTooltipProps,
} from "./types";

function TestButton({
  variant = "default",
  size = "default",
  type = "button",
  "data-slot": dataSlot = "host-button",
  children,
  ...props
}: SapHostButtonProps) {
  return (
    <button data-size={size} data-slot={dataSlot} data-variant={variant} type={type} {...props}>
      {children}
    </button>
  );
}

function TestBadge({
  variant = "default",
  size = "default",
  "data-slot": dataSlot = "host-badge",
  children,
  ...props
}: SapHostBadgeProps) {
  return (
    <span data-size={size} data-slot={dataSlot} data-variant={variant} {...props}>
      {children}
    </span>
  );
}

function TestInput({
  size = "default",
  invalid = false,
  type = "text",
  "data-slot": dataSlot = "host-input",
  ...props
}: SapHostInputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      data-size={size}
      data-slot={dataSlot}
      type={type}
      {...props}
    />
  );
}

function TestTextarea({
  size = "default",
  invalid = false,
  "data-slot": dataSlot = "host-textarea",
  ...props
}: SapHostTextareaProps) {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      data-size={size}
      data-slot={dataSlot}
      {...props}
    />
  );
}

function TestCheckbox({
  checked,
  indeterminate,
  onCheckedChange,
  "data-slot": dataSlot = "host-checkbox",
  ...props
}: SapHostCheckboxProps) {
  return (
    <input
      checked={checked}
      data-indeterminate={indeterminate ? "true" : undefined}
      data-slot={dataSlot}
      onChange={(event) => onCheckedChange(event.currentTarget.checked)}
      type="checkbox"
      {...props}
    />
  );
}

function TestSwitch({
  checked,
  mixed,
  size = "default",
  onCheckedChange,
  "data-slot": dataSlot = "host-switch",
  ...props
}: SapHostSwitchProps) {
  return (
    <button
      aria-checked={mixed ? "mixed" : checked}
      data-size={size}
      data-slot={dataSlot}
      onClick={() => onCheckedChange(!checked)}
      role="switch"
      type="button"
      {...props}
    />
  );
}

function TestSelect({
  value,
  defaultValue,
  options,
  placeholder,
  size = "default",
  onValueChange,
  "data-slot": dataSlot = "host-select",
  ...props
}: SapHostSelectProps) {
  const isControlled = value !== undefined;
  const hasEmptyOption = options.some((option) => option.value === "");
  const knownOption = isControlled ? options.find((option) => option.value === value) : undefined;
  const needsPlaceholderOption =
    placeholder !== undefined && (!hasEmptyOption || (isControlled && !knownOption));
  const placeholderOptionValue = hasEmptyOption ? "__sap_select_placeholder__" : "";
  const resolvedValue = isControlled ? (knownOption ? value : placeholderOptionValue) : undefined;
  return (
    <select
      data-size={size}
      data-slot={dataSlot}
      defaultValue={isControlled ? undefined : (defaultValue ?? "")}
      onChange={(event) => onValueChange(event.currentTarget.value)}
      value={resolvedValue}
      {...props}
    >
      {needsPlaceholderOption ? (
        <option disabled value={placeholderOptionValue}>
          {placeholder}
        </option>
      ) : null}
      {options.map((option) => (
        <option disabled={option.disabled} key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </select>
  );
}

function TestTooltip({ children }: SapHostTooltipProps) {
  return children;
}

function TestDropdownMenu({
  trigger,
  items,
  align = "start",
  side = "bottom",
  className,
  "data-slot": dataSlot = "host-dropdown-menu",
}: SapHostDropdownMenuProps) {
  const [open, setOpen] = useState(false);
  return (
    <div
      className={className ? `relative inline-flex ${className}` : "relative inline-flex"}
      data-align={align}
      data-side={side}
      data-slot={dataSlot}
    >
      <span
        className="inline-flex"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        {trigger}
      </span>
      <div
        className={
          open
            ? "absolute right-0 top-full z-50 mt-1 flex min-w-44 flex-col rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
            : "hidden"
        }
        hidden={!open}
        role="menu"
      >
        {items.map((item) => (
          <Fragment key={item.id}>
            {item.separatorBefore ? <hr role="separator" /> : null}
            <button
              data-tone={item.tone ?? "default"}
              disabled={item.disabled}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
              role="menuitem"
              type="button"
            >
              {item.icon}
              {item.label}
            </button>
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function TestPopover({
  open: controlledOpen,
  onOpenChange,
  trigger,
  align = "end",
  side = "bottom",
  width = "auto",
  className,
  "data-slot": dataSlot = "host-popover",
  children,
}: SapHostPopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  return (
    <div className="relative inline-flex" data-slot={`${dataSlot}-root`}>
      <span
        className="inline-flex"
        onClick={() => setOpen(!open)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && open) {
            event.stopPropagation();
            setOpen(false);
          }
        }}
      >
        {trigger}
      </span>
      {open ? (
        <div
          className={className}
          data-align={align}
          data-side={side}
          data-slot={dataSlot}
          data-width={width}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.stopPropagation();
              setOpen(false);
            }
          }}
          role="dialog"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}

function TestTabs({
  value,
  onValueChange,
  items,
  size = "default",
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "data-slot": dataSlot = "host-tabs",
  "data-testid": dataTestId,
}: SapHostTabsProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={className}
      data-size={size}
      data-slot={dataSlot}
      data-testid={dataTestId}
      role="tablist"
    >
      {items.map((item) => {
        const selected = item.value === value;
        const tab = (
          <button
            aria-label={item["aria-label"]}
            aria-selected={selected}
            data-active={selected}
            data-testid={item["data-testid"]}
            disabled={disabled || item.disabled}
            key={item.value}
            onClick={() => onValueChange(item.value)}
            role="tab"
            type="button"
          >
            {item.label}
          </button>
        );
        return item.tooltip ? (
          <TestTooltip key={item.value} label={item.tooltip}>
            {tab}
          </TestTooltip>
        ) : (
          tab
        );
      })}
    </div>
  );
}

function TestToggleGroup({
  value,
  onValueChange,
  items,
  variant = "segmented",
  size = "segmented",
  orientation = "horizontal",
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "data-slot": dataSlot = "host-toggle-group",
  "data-testid": dataTestId,
}: SapHostToggleGroupProps) {
  return (
    <div
      aria-label={ariaLabel}
      className={className}
      data-orientation={orientation}
      data-size={size}
      data-slot={dataSlot}
      data-testid={dataTestId}
      data-variant={variant}
      role="group"
    >
      {items.map((item) => {
        const pressed = item.value === value;
        const button = (
          <button
            aria-label={item["aria-label"]}
            aria-pressed={pressed}
            data-testid={item["data-testid"]}
            disabled={disabled || item.disabled}
            key={item.value}
            onClick={() => onValueChange(item.value)}
            type="button"
          >
            {item.label}
          </button>
        );
        return item.tooltip ? (
          <TestTooltip key={item.value} label={item.tooltip}>
            {button}
          </TestTooltip>
        ) : (
          button
        );
      })}
    </div>
  );
}

function interpolateHostMessage(
  text: string,
  values?: Readonly<Record<string, string | number>>,
): string {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

function TestDialog({
  open,
  onOpenChange,
  title,
  headerBadge,
  description,
  footer,
  className,
  bodyClassName,
  flushBody = false,
  closeDisabled = false,
  "data-slot": dataSlot = "host-dialog",
  children,
}: SapHostDialogProps) {
  if (!open) return null;
  return (
    <div aria-modal="true" className={className} data-slot={dataSlot} role="dialog">
      <div data-slot="host-dialog-header">
        <div>
          <div data-slot="host-dialog-title">{title}</div>
          {headerBadge !== undefined ? (
            <span data-slot="host-dialog-badge">{headerBadge}</span>
          ) : null}
        </div>
        {description !== undefined ? <div>{description}</div> : null}
        <button
          aria-label="Закрыть"
          disabled={closeDisabled}
          onClick={() => onOpenChange(false)}
          type="button"
        >
          ×
        </button>
      </div>
      <div
        className={bodyClassName}
        data-flush={flushBody ? "true" : undefined}
        data-slot="host-dialog-body"
      >
        {children}
      </div>
      {footer !== undefined ? <div data-slot="host-dialog-footer">{footer}</div> : null}
    </div>
  );
}

function TestConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "Отмена",
  tone = "primary",
  busy = false,
  className,
  "data-slot": dataSlot = "host-confirm-dialog",
  onConfirm,
}: SapHostConfirmDialogProps) {
  if (!open) return null;
  return (
    <div
      aria-modal="true"
      className={className}
      data-slot={dataSlot}
      data-tone={tone}
      role="alertdialog"
    >
      <div>{title}</div>
      <div>{description}</div>
      <button disabled={busy} onClick={() => onOpenChange(false)} type="button">
        {cancelLabel}
      </button>
      <button aria-busy={busy || undefined} disabled={busy} onClick={onConfirm} type="button">
        {confirmLabel}
      </button>
    </div>
  );
}

function TestMarkdown({
  text,
  className,
  "data-slot": dataSlot = "host-markdown",
}: SapHostMarkdownProps) {
  return (
    <p
      className={
        className
          ? `min-w-0 whitespace-pre-wrap break-words ${className}`
          : "min-w-0 whitespace-pre-wrap break-words"
      }
      data-slot={dataSlot}
    >
      {text}
    </p>
  );
}

export const TEST_SAP_HOST_CONTROLS: SapHostControls = {
  Button: TestButton,
  Badge: TestBadge,
  Input: TestInput,
  Textarea: TestTextarea,
  Checkbox: TestCheckbox,
  Switch: TestSwitch,
  Select: TestSelect,
  Tooltip: TestTooltip,
  DropdownMenu: TestDropdownMenu,
  Popover: TestPopover,
  Markdown: TestMarkdown,
  Tabs: TestTabs,
  ToggleGroup: TestToggleGroup,
  Dialog: TestDialog,
  ConfirmDialog: TestConfirmDialog,
};

export interface TestSapHostOverrides {
  readonly controls?: Partial<SapHostControls> | undefined;
  readonly navigation?: SapHostNavigation | undefined;
  readonly environment?: Partial<SapHostEnvironment> | undefined;
  readonly agent?: Partial<SapHostAgentBridge> | undefined;
  readonly toast?: Partial<SapHostToast> | undefined;
  readonly i18n?: Partial<SapHostI18n> | undefined;
}

export function createTestSapHost(overrides?: TestSapHostOverrides): SapHostAdapter {
  let nextToastId = 0;
  return {
    controls: {
      ...TEST_SAP_HOST_CONTROLS,
      ...overrides?.controls,
    },
    navigation: {
      ...overrides?.navigation,
    },
    environment: {
      environmentId: "test-env",
      availability: "enabled",
      isConnected: true,
      portalContainer: null,
      readConnection: () => null,
      createClient: createSapApiClient,
      hasOperateScope: () => true,
      ...overrides?.environment,
    },
    agent: {
      sendTurn: async () => ({ _tag: "Success" }),
      ...overrides?.agent,
    },
    toast: {
      add: () => {
        nextToastId += 1;
        return `test-toast-${nextToastId}`;
      },
      close: () => {},
      ...overrides?.toast,
    },
    i18n: {
      locale: "en",
      translate: interpolateHostMessage,
      ...overrides?.i18n,
    },
  };
}

export interface TestSapHostProviderProps extends TestSapHostOverrides {
  readonly host?: SapHostAdapter | undefined;
  readonly children: ReactNode;
}

export function TestSapHostProvider({ host, children, ...overrides }: TestSapHostProviderProps) {
  const value = host ?? createTestSapHost(overrides);
  return <SapHostProvider value={value}>{children}</SapHostProvider>;
}
