import { Fragment, useState, type ReactNode } from "react";
import { createSapApiClient } from "../core/sapApiClient";
import { SapHostProvider } from "./SapHostContext";
import type {
  SapHostAdapter,
  SapHostAgentBridge,
  SapHostControls,
  SapHostEnvironment,
  SapHostI18n,
  SapHostNavigation,
  SapHostToast,
} from "./types";

const TestButton: SapHostControls["Button"] = ({
  variant = "default",
  size = "default",
  type = "button",
  "data-slot": dataSlot = "host-button",
  children,
  ...props
}) => (
  <button data-size={size} data-slot={dataSlot} data-variant={variant} type={type} {...props}>
    {children}
  </button>
);

const TestBadge: SapHostControls["Badge"] = ({
  variant = "default",
  size = "default",
  "data-slot": dataSlot = "host-badge",
  children,
  ...props
}) => (
  <span data-size={size} data-slot={dataSlot} data-variant={variant} {...props}>
    {children}
  </span>
);

const TestInput: SapHostControls["Input"] = ({
  size = "default",
  invalid = false,
  type = "text",
  "data-slot": dataSlot = "host-input",
  ...props
}) => (
  <input
    aria-invalid={invalid || undefined}
    data-size={size}
    data-slot={dataSlot}
    type={type}
    {...props}
  />
);

const TestTextarea: SapHostControls["Textarea"] = ({
  size = "default",
  invalid = false,
  "data-slot": dataSlot = "host-textarea",
  ...props
}) => (
  <textarea aria-invalid={invalid || undefined} data-size={size} data-slot={dataSlot} {...props} />
);

const TestCheckbox: SapHostControls["Checkbox"] = ({
  checked,
  indeterminate,
  onCheckedChange,
  "data-slot": dataSlot = "host-checkbox",
  ...props
}) => (
  <input
    checked={checked}
    data-indeterminate={indeterminate ? "true" : undefined}
    data-slot={dataSlot}
    onChange={(e) => onCheckedChange(e.currentTarget.checked)}
    type="checkbox"
    {...props}
  />
);

const TestSwitch: SapHostControls["Switch"] = ({
  checked,
  mixed,
  size = "default",
  onCheckedChange,
  "data-slot": dataSlot = "host-switch",
  ...props
}) => (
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

const TestSelect: SapHostControls["Select"] = ({
  value,
  defaultValue,
  options,
  placeholder,
  size = "default",
  onValueChange,
  "data-slot": dataSlot = "host-select",
  ...props
}) => {
  const isControlled = value !== undefined;
  const hasEmpty = options.some((o) => o.value === "");
  const known = isControlled ? options.find((o) => o.value === value) : undefined;
  const needsPlaceholder = placeholder !== undefined && (!hasEmpty || (isControlled && !known));
  const phVal = hasEmpty ? "__sap_select_placeholder__" : "";
  return (
    <select
      data-size={size}
      data-slot={dataSlot}
      defaultValue={isControlled ? undefined : (defaultValue ?? "")}
      onChange={(e) => onValueChange(e.currentTarget.value)}
      value={isControlled ? (known ? value : phVal) : undefined}
      {...props}
    >
      {needsPlaceholder ? (
        <option disabled value={phVal}>
          {placeholder}
        </option>
      ) : null}
      {options.map((o) => (
        <option disabled={o.disabled} key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
};

const TestTooltip: SapHostControls["Tooltip"] = ({ children }) => children;

const TestDropdownMenu: SapHostControls["DropdownMenu"] = ({
  trigger,
  items,
  align = "start",
  side = "bottom",
  className,
  "data-slot": dataSlot = "host-dropdown-menu",
}) => {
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
        onClick={() => setOpen((p) => !p)}
        onKeyDown={(e) => e.key === "Escape" && open && (e.stopPropagation(), setOpen(false))}
      >
        {trigger}
      </span>
      <div
        className={
          open
            ? "absolute top-full right-0 z-50 mt-1 flex min-w-44 flex-col rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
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
              onClick={() => (setOpen(false), item.onSelect())}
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
};

const TestPopover: NonNullable<SapHostControls["Popover"]> = ({
  open: controlledOpen,
  onOpenChange,
  trigger,
  align = "end",
  side = "bottom",
  width = "auto",
  className,
  "data-slot": dataSlot = "host-popover",
  children,
}) => {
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
        onKeyDown={(e) => e.key === "Escape" && open && (e.stopPropagation(), setOpen(false))}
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
          onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setOpen(false))}
          role="dialog"
        >
          {children}
        </div>
      ) : null}
    </div>
  );
};

const TestTabs: SapHostControls["Tabs"] = ({
  value,
  onValueChange,
  items,
  size = "default",
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "data-slot": dataSlot = "host-tabs",
  "data-testid": dataTestId,
}) => (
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
      return (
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
    })}
  </div>
);

const TestToggleGroup: SapHostControls["ToggleGroup"] = ({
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
}) => (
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
    {items.map((item) => (
      <button
        aria-label={item["aria-label"]}
        aria-pressed={item.value === value}
        data-testid={item["data-testid"]}
        disabled={disabled || item.disabled}
        key={item.value}
        onClick={() => onValueChange(item.value)}
        type="button"
      >
        {item.label}
      </button>
    ))}
  </div>
);

const TestDialog: SapHostControls["Dialog"] = ({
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
}) =>
  !open ? null : (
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

const TestConfirmDialog: SapHostControls["ConfirmDialog"] = ({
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
}) =>
  !open ? null : (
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

const TestMarkdown: NonNullable<SapHostControls["Markdown"]> = ({
  text,
  className,
  "data-slot": dataSlot = "host-markdown",
}) => (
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
    controls: { ...TEST_SAP_HOST_CONTROLS, ...overrides?.controls },
    navigation: { ...overrides?.navigation },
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
    agent: { sendTurn: async () => ({ _tag: "Success" }), ...overrides?.agent },
    toast: {
      add: () => `test-toast-${++nextToastId}`,
      close: () => {},
      ...overrides?.toast,
    },
    i18n: {
      locale: "en",
      translate: (text, values) =>
        values
          ? text.replace(/\{(\w+)\}/g, (m, k: string) =>
              Object.prototype.hasOwnProperty.call(values, k) ? String(values[k]) : m,
            )
          : text,
      ...overrides?.i18n,
    },
  };
}

export interface TestSapHostProviderProps extends TestSapHostOverrides {
  readonly host?: SapHostAdapter | undefined;
  readonly children: ReactNode;
}

export function TestSapHostProvider({ host, children, ...overrides }: TestSapHostProviderProps) {
  return <SapHostProvider value={host ?? createTestSapHost(overrides)}>{children}</SapHostProvider>;
}
