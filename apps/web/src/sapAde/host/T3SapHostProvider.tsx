/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { Tabs } from "@base-ui/react/tabs";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  EnvironmentId,
  ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { createSapApiClient } from "@sap-ade/ui/api-client";
import {
  SapHostProvider,
  extractSapHostActionDeps,
  useOptionalSapHost,
  type SapHostAdapter,
  type SapHostAgentBridge,
  type SapHostAvailability,
  type SapHostBadgeProps,
  type SapHostButtonProps,
  type SapHostCheckboxProps,
  type SapHostConfirmDialogProps,
  type SapHostControls,
  type SapHostDialogProps,
  type SapHostDropdownMenuProps,
  type SapHostMarkdownProps,
  type SapHostPopoverProps,
  type SapHostEnvironment,
  type SapHostI18n,
  type SapHostInputProps,
  type SapHostNavigation,
  type SapHostSelectProps,
  type SapHostSwitchProps,
  type SapHostTabsProps,
  type SapHostTextareaProps,
  type SapHostToast,
  type SapHostToggleGroupProps,
  type SapHostTooltipProps,
} from "@sap-ade/ui/host";
import { useLocale, useMessages } from "gt-react";
import { Fragment, Suspense, lazy, type ReactNode } from "react";

import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "~/components/ui/alert-dialog";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "~/components/ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { usePortalContainer } from "~/components/ui/portal-container";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";
import { toastManager } from "~/components/ui/toast";
import { ToggleGroup, ToggleGroupItem } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  notifySap,
  readRegisteredSapRouter,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
  readSapWorkspaceId,
} from "~/sapAde/sapRuntime";
import { appendSapTextToComposer } from "~/sapAde/sapChatBridge";
import type { SapPrActionDeps } from "~/sapAde/sapPrActions";
import { readEnvironmentScope } from "~/state/session";

function toEnvironmentId(raw: string): EnvironmentId | null {
  return raw.length > 0 ? EnvironmentId.make(raw) : null;
}

function T3Button({ variant, size, type, children, ...rest }: SapHostButtonProps) {
  const mappedVariant = variant === "warning" ? "warning-outline" : variant;
  return (
    <Button
      {...(mappedVariant === undefined ? {} : { variant: mappedVariant })}
      {...(size === undefined ? {} : { size })}
      {...(type === undefined ? {} : { type })}
      {...rest}
    >
      {children}
    </Button>
  );
}

function T3Badge({ variant, size, children, ...rest }: SapHostBadgeProps) {
  return (
    <Badge
      {...(variant === undefined ? {} : { variant })}
      {...(size === undefined ? {} : { size })}
      {...rest}
    >
      {children}
    </Badge>
  );
}

const INPUT_HEIGHT_OVERRIDE_RE = /(?:^|\s)h-(?!auto\b|fit\b|min\b|max\b)\S+/;
const INPUT_BORDER_NONE_RE = /(?:^|\s)border-0(?:\s|$)/;
const INPUT_TEXT_2XS_RE = /(?:^|\s)text-2xs(?:\s|$)/;
const INPUT_PX_0_RE = /(?:^|\s)px-0(?:\s|$)/;
const INPUT_PX_2_RE = /(?:^|\s)px-2(?:\s|$)/;
const INPUT_PL_7_RE = /(?:^|\s)pl-7(?:\s|$)/;

function T3Input({ className, invalid, size, type, ...rest }: SapHostInputProps) {
  const hasBorderNone = className !== undefined && INPUT_BORDER_NONE_RE.test(className);
  const hasHeightOverride = className !== undefined && INPUT_HEIGHT_OVERRIDE_RE.test(className);
  const mergedClassName = cn(
    className,
    hasBorderNone && "inline-flex items-center",
    hasHeightOverride && "[&>input]:h-full [&>input]:leading-normal",
    className !== undefined && INPUT_TEXT_2XS_RE.test(className) && "[&>input]:text-2xs",
    className !== undefined && INPUT_PX_0_RE.test(className) && "[&>input]:px-0",
    className !== undefined && INPUT_PX_2_RE.test(className) && "px-0 [&>input]:px-2",
    className !== undefined && INPUT_PL_7_RE.test(className) && "pl-0 [&>input]:pl-7",
  );
  return (
    <Input
      aria-invalid={invalid || undefined}
      {...(mergedClassName ? { className: mergedClassName } : {})}
      {...(size === undefined ? {} : { size })}
      {...(type === undefined ? {} : { type })}
      {...(hasBorderNone ? { unstyled: true } : {})}
      {...rest}
    />
  );
}

const TEXTAREA_RESIZE_Y_RE = /(?:^|\s)resize-y(?:\s|$)/;
const TEXTAREA_TEXT_XS_RE = /(?:^|\s)text-xs(?:\s|$)/;
const TEXTAREA_TEXT_2XS_RE = /(?:^|\s)text-2xs(?:\s|$)/;
const TEXTAREA_LEADING_5_RE = /(?:^|\s)leading-5(?:\s|$)/;
const TEXTAREA_H_RE = /(?:^|\s)h-(?!auto\b|fit\b|min\b|max\b)\S+/;
const TEXTAREA_MIN_H_RE = /(?:^|\s)min-h-\S+/;

function T3Textarea({ className, invalid, size, ...rest }: SapHostTextareaProps) {
  const mergedClassName = cn(
    className,
    className !== undefined && TEXTAREA_RESIZE_Y_RE.test(className) && "[&>textarea]:resize-y",
    className !== undefined && TEXTAREA_TEXT_XS_RE.test(className) && "[&>textarea]:text-xs",
    className !== undefined && TEXTAREA_TEXT_2XS_RE.test(className) && "[&>textarea]:text-2xs",
    className !== undefined && TEXTAREA_LEADING_5_RE.test(className) && "[&>textarea]:leading-5",
    className !== undefined && TEXTAREA_H_RE.test(className) && "[&>textarea]:h-full",
    className !== undefined &&
      TEXTAREA_MIN_H_RE.test(className) &&
      "[&>textarea]:min-h-0 [&>textarea]:flex-1",
  );
  return (
    <Textarea
      aria-invalid={invalid || undefined}
      {...(mergedClassName ? { className: mergedClassName } : {})}
      {...(size === undefined ? {} : { size })}
      {...rest}
    />
  );
}

function T3Checkbox(props: SapHostCheckboxProps) {
  return <Checkbox {...props} />;
}

function T3Switch({ mixed, size, ...rest }: SapHostSwitchProps) {
  return (
    <Switch
      {...(mixed === undefined ? {} : { mixed })}
      {...(size === undefined ? {} : { size })}
      {...rest}
    />
  );
}

function T3Select({
  value,
  defaultValue,
  options,
  placeholder,
  disabled,
  required,
  id,
  name,
  size = "default",
  className,
  "aria-label": ariaLabel,
  "data-slot": dataSlot,
  "data-testid": dataTestId,
  onValueChange,
}: SapHostSelectProps) {
  const isControlled = value !== undefined;
  const knownOption = isControlled ? options.find((option) => option.value === value) : undefined;
  const knownDefaultOption =
    !isControlled && defaultValue !== undefined
      ? options.find((option) => option.value === defaultValue)
      : undefined;
  const itemsMap: Record<string, string> = {};
  for (const option of options) {
    itemsMap[option.value] = option.label;
  }
  return (
    <Select
      {...(isControlled
        ? { value: knownOption ? value : null }
        : knownDefaultOption
          ? { defaultValue }
          : {})}
      disabled={disabled}
      id={id}
      items={itemsMap}
      name={name}
      onValueChange={(next) => {
        if (typeof next === "string") {
          onValueChange(next);
        }
      }}
      required={required}
    >
      <SelectTrigger
        aria-label={ariaLabel}
        className={cn("min-w-0", className)}
        data-size={size}
        data-slot={dataSlot}
        data-testid={dataTestId}
        size={size}
      >
        <SelectValue
          {...(knownOption ? { className: "data-placeholder:text-foreground" } : {})}
          placeholder={placeholder}
        >
          {knownOption ? knownOption.label : undefined}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem disabled={option.disabled} key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function T3Tooltip({
  label,
  children,
  side,
  align,
  delay,
  className,
  "data-slot": dataSlot,
}: SapHostTooltipProps) {
  if (!label) return children;
  return (
    <Tooltip>
      <TooltipTrigger delay={delay} render={children} />
      <TooltipPopup
        align={align}
        className={className}
        {...(dataSlot === undefined ? {} : { "data-slot": dataSlot })}
        side={side}
      >
        {label}
      </TooltipPopup>
    </Tooltip>
  );
}

function T3DropdownMenu({
  trigger,
  items,
  align = "end",
  side = "bottom",
  sideOffset,
  className,
  "data-slot": dataSlot,
}: SapHostDropdownMenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={trigger} />
      <DropdownMenuContent
        align={align}
        className={className}
        data-slot={dataSlot}
        side={side}
        sideOffset={sideOffset}
      >
        {items.map((item) => (
          <Fragment key={item.id}>
            {item.separatorBefore ? <DropdownMenuSeparator /> : null}
            <DropdownMenuItem
              disabled={item.disabled}
              onClick={item.onSelect}
              variant={item.tone === "destructive" ? "destructive" : "default"}
            >
              {item.icon}
              {item.label}
            </DropdownMenuItem>
          </Fragment>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function T3Popover({
  open,
  onOpenChange,
  trigger,
  align = "end",
  side = "bottom",
  sideOffset = 6,
  width = "md",
  className,
  "data-slot": dataSlot,
  children,
}: SapHostPopoverProps) {
  return (
    <Popover
      {...(open === undefined ? {} : { open })}
      {...(onOpenChange === undefined ? {} : { onOpenChange })}
    >
      <PopoverTrigger render={trigger} />
      <PopoverPopup
        align={align}
        className={className}
        {...(dataSlot === undefined ? {} : { "data-slot": dataSlot })}
        padding="compact"
        side={side}
        sideOffset={sideOffset}
        width={width}
      >
        {children}
      </PopoverPopup>
    </Popover>
  );
}

function T3Tabs({
  value,
  onValueChange,
  items,
  size = "default",
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "data-slot": dataSlot = "tabs",
  "data-testid": dataTestId,
}: SapHostTabsProps) {
  return (
    <Tabs.Root
      className="contents"
      onValueChange={(next) => {
        if (typeof next === "string") {
          onValueChange(next);
        }
      }}
      value={value}
    >
      {/* Keep manual activation so focus recovery onto an inactive tab does not switch away from Repository or Diff. */}
      <Tabs.List
        aria-label={ariaLabel}
        className={cn(
          "flex w-fit max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-input/40 p-0.5 [scrollbar-width:none] *:focus-visible:z-10",
          className,
        )}
        data-size={size}
        data-slot={dataSlot}
        data-testid={dataTestId}
      >
        {items.map((item) => {
          const selected = item.value === value;
          const tab = (
            <Tabs.Tab
              aria-label={item["aria-label"]}
              data-testid={item["data-testid"]}
              disabled={disabled || item.disabled}
              key={item.value}
              render={
                <Button
                  size={size === "sm" ? "xs" : "compact"}
                  variant={selected ? "outline" : "ghost-muted"}
                />
              }
              value={item.value}
            >
              {item.label}
            </Tabs.Tab>
          );
          return item.tooltip ? (
            <T3Tooltip key={item.value} label={item.tooltip}>
              {tab}
            </T3Tooltip>
          ) : (
            tab
          );
        })}
      </Tabs.List>
    </Tabs.Root>
  );
}

function T3ToggleGroup({
  value,
  onValueChange,
  items,
  variant = "segmented",
  size = "segmented",
  orientation = "horizontal",
  disabled = false,
  className,
  "aria-label": ariaLabel,
  "data-slot": dataSlot,
  "data-testid": dataTestId,
}: SapHostToggleGroupProps) {
  return (
    <ToggleGroup
      aria-label={ariaLabel}
      className={className}
      data-slot={dataSlot}
      data-testid={dataTestId}
      disabled={disabled}
      onValueChange={(next) => {
        const selected = next[0];
        if (typeof selected === "string") {
          onValueChange(selected);
        }
      }}
      orientation={orientation}
      size={size}
      value={[value]}
      variant={variant}
    >
      {items.map((item) => {
        const button = (
          <ToggleGroupItem
            aria-label={item["aria-label"]}
            data-testid={item["data-testid"]}
            disabled={item.disabled}
            key={item.value}
            value={item.value}
          >
            {item.label}
          </ToggleGroupItem>
        );
        return item.tooltip ? (
          <T3Tooltip key={item.value} label={item.tooltip}>
            {button}
          </T3Tooltip>
        ) : (
          button
        );
      })}
    </ToggleGroup>
  );
}

function interpolateMessage(
  text: string,
  values?: Readonly<Record<string, string | number>>,
): string {
  if (!values) return text;
  return text.replace(/\{(\w+)\}/g, (match, key: string) =>
    Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match,
  );
}

function T3Dialog({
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
  "data-slot": dataSlot,
  children,
}: SapHostDialogProps) {
  const inner = (
    <>
      <DialogHeader className={closeDisabled ? undefined : "me-8"}>
        {headerBadge !== undefined ? (
          <div className="flex min-w-0 items-center gap-2">
            <div className="min-w-0">
              <DialogTitle>
                <span className="block truncate">{title}</span>
              </DialogTitle>
            </div>
            <span className="shrink-0">{headerBadge}</span>
          </div>
        ) : (
          <DialogTitle>
            <span className="block truncate">{title}</span>
          </DialogTitle>
        )}
        {description !== undefined ? <DialogDescription>{description}</DialogDescription> : null}
      </DialogHeader>
      {flushBody ? (
        <div className={cn("flex min-h-0 flex-1 flex-col overflow-hidden", bodyClassName)}>
          {children}
        </div>
      ) : (
        <DialogPanel>
          {bodyClassName ? <div className={bodyClassName}>{children}</div> : children}
        </DialogPanel>
      )}
      {footer !== undefined ? <DialogFooter>{footer}</DialogFooter> : null}
    </>
  );

  return (
    <Dialog
      disablePointerDismissal={closeDisabled}
      onOpenChange={(next, eventDetails) => {
        if (!next && closeDisabled) {
          eventDetails.cancel();
          return;
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <DialogPopup className={className} showCloseButton={!closeDisabled}>
        {dataSlot ? (
          <div className="flex min-h-0 flex-1 flex-col" data-slot={dataSlot}>
            {inner}
          </div>
        ) : (
          inner
        )}
      </DialogPopup>
    </Dialog>
  );
}

function T3ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "Отмена",
  tone = "primary",
  busy = false,
  className,
  "data-slot": dataSlot,
  onConfirm,
}: SapHostConfirmDialogProps) {
  const inner = (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{title}</AlertDialogTitle>
        <AlertDialogDescription>{description}</AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogClose render={<Button disabled={busy} variant="outline" />}>
          {cancelLabel}
        </AlertDialogClose>
        <Button
          aria-busy={busy || undefined}
          disabled={busy}
          onClick={onConfirm}
          variant={tone === "danger" ? "destructive" : "default"}
        >
          {busy ? <Spinner aria-hidden size="xs" /> : null}
          {confirmLabel}
        </Button>
      </AlertDialogFooter>
    </>
  );

  return (
    <AlertDialog
      onOpenChange={(next, eventDetails) => {
        if (!next && busy) {
          eventDetails.cancel();
          return;
        }
        onOpenChange(next);
      }}
      open={open}
    >
      <AlertDialogPopup className={className}>
        {dataSlot ? (
          <div className="flex min-h-0 flex-1 flex-col" data-slot={dataSlot}>
            {inner}
          </div>
        ) : (
          inner
        )}
      </AlertDialogPopup>
    </AlertDialog>
  );
}

// Lazy-load ChatMarkdown so mounting T3SapHostProvider without Markdown never pulls in
// the full chat/environment runtime graph or starts background environment discovery.
const LazyChatMarkdown = lazy(() => import("~/components/ChatMarkdown"));

function T3Markdown({
  text,
  className,
  lineBreaks = true,
  "data-slot": dataSlot,
}: SapHostMarkdownProps) {
  const host = useOptionalSapHost();
  const envId = host?.environment.environmentId
    ? toEnvironmentId(host.environment.environmentId)
    : null;
  return (
    <div className="min-w-0 max-w-full" data-slot={dataSlot}>
      <Suspense
        fallback={
          <p
            className={cn(
              "min-w-0 whitespace-pre-wrap break-words text-xs leading-relaxed",
              className,
            )}
          >
            {text}
          </p>
        }
      >
        <LazyChatMarkdown
          className={cn("text-xs", className)}
          cwd={undefined}
          {...(envId ? { environmentId: envId } : {})}
          headingLevelOffset={2}
          lineBreaks={lineBreaks}
          text={text}
        />
      </Suspense>
    </div>
  );
}

export const T3_SAP_HOST_CONTROLS: SapHostControls = {
  Button: T3Button,
  Badge: T3Badge,
  Input: T3Input,
  Textarea: T3Textarea,
  Checkbox: T3Checkbox,
  Switch: T3Switch,
  Select: T3Select,
  Tooltip: T3Tooltip,
  DropdownMenu: T3DropdownMenu,
  Popover: T3Popover,
  Markdown: T3Markdown,
  Tabs: T3Tabs,
  ToggleGroup: T3ToggleGroup,
  Dialog: T3Dialog,
  ConfirmDialog: T3ConfirmDialog,
};

export function createT3SapHostToast(overrides?: Partial<SapHostToast>): SapHostToast {
  return {
    add: (options) =>
      toastManager.add({
        type: options.type,
        title: options.title,
        ...(options.description === undefined ? {} : { description: options.description }),
        ...(options.timeout === undefined ? {} : { timeout: options.timeout }),
        ...(options.action === undefined
          ? {}
          : {
              actionProps: {
                children: options.action.label,
                onClick: options.action.onClick,
              },
            }),
      }),
    close: (id) => {
      toastManager.close(id);
    },
    ...overrides,
  };
}

function settingsTargetPath(
  section: string | undefined,
):
  | "/settings/sap/landscape"
  | "/settings/sap/checks"
  | "/settings/sap/automation"
  | "/settings/sap/reporting"
  | "/settings/sap/advanced" {
  switch (section) {
    case "checks":
      return "/settings/sap/checks";
    case "automation":
      return "/settings/sap/automation";
    case "reporting":
      return "/settings/sap/reporting";
    case "advanced":
      return "/settings/sap/advanced";
    default:
      return "/settings/sap/landscape";
  }
}

export function createT3SapHostEnvironment(input?: {
  readonly environmentId?: string | null | undefined;
  readonly availability?: SapHostAvailability | undefined;
  readonly isConnected?: boolean | undefined;
  readonly portalContainer?: HTMLElement | null | undefined;
  readonly overrides?: Partial<SapHostEnvironment> | undefined;
}): SapHostEnvironment {
  return {
    environmentId: input?.environmentId ?? null,
    availability: input?.availability,
    isConnected: input?.isConnected,
    portalContainer: input?.portalContainer ?? null,
    readConnection: (envId) => {
      const branded = toEnvironmentId(envId);
      return branded === null ? null : readSapAdeConnection(branded);
    },
    createClient: createSapApiClient,
    hasOperateScope: (envId) => {
      const branded = toEnvironmentId(envId);
      return branded === null
        ? false
        : readEnvironmentScope(branded, AuthOrchestrationOperateScope);
    },
    invalidateNative: async (envId, reference) => {
      const branded = toEnvironmentId(envId);
      if (branded === null) return;
      const { pullRequestEnvironment } = await import("~/state/pullRequests");
      await runAtomCommand(
        appAtomRegistry,
        pullRequestEnvironment.invalidate,
        {
          environmentId: branded,
          input: reference
            ? {
                reference: {
                  ...reference,
                  projectId: ProjectId.make(reference.projectId),
                },
              }
            : {},
        },
        { reportFailure: false, reportDefect: false },
      );
    },
    readActiveWorkspaceId: (envId) => {
      const branded = toEnvironmentId(envId);
      return branded === null ? null : readSapActiveWorkspaceId(branded);
    },
    readWorkspaceId: readSapWorkspaceId,
    ...input?.overrides,
  };
}

export function createT3SapHostNavigation(input?: {
  readonly environmentId?: string | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly overrides?: Partial<SapHostNavigation> | undefined;
}): SapHostNavigation {
  const threadRef = input?.threadRef ?? null;
  const environmentId = input?.environmentId ?? threadRef?.environmentId ?? null;
  return {
    openSettings: (opts) => {
      const router = readRegisteredSapRouter();
      if (!router) return;
      if (opts?.profileId) {
        void router.navigate({
          to: "/settings/sap/landscape/profiles/$profileId",
          params: { profileId: opts.profileId },
        });
        return;
      }
      const targetEnvId = opts?.environmentId ?? environmentId;
      void router.navigate({
        to: settingsTargetPath(opts?.section),
        ...(targetEnvId
          ? { search: { machine: targetEnvId, project: undefined, checkout: undefined } }
          : {}),
      });
    },
    openPullRequests: (filter) => {
      const router = readRegisteredSapRouter();
      if (!router) return;
      void router.navigate({
        to: "/pull-requests",
        search: {
          involvement: "all",
          state: "open",
          host: "sap-pr.local",
          ...(filter ? { q: filter } : {}),
        },
      });
    },
    openThread: (threadId, targetEnvId) => {
      const router = readRegisteredSapRouter();
      const resolvedEnvId = targetEnvId ?? environmentId;
      const brandedEnvId = resolvedEnvId ? toEnvironmentId(resolvedEnvId) : null;
      if (!router || !brandedEnvId) return;
      void router.navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: brandedEnvId, threadId },
      });
    },
    openLocalFile: (relativePath, line) => {
      if (!threadRef) return;
      useRightPanelStore.getState().openFile(threadRef, relativePath, line);
    },
    navigateBack: () => {
      readRegisteredSapRouter()?.history.back();
    },
    notify: notifySap,
    setRightPanelMaximized: (maximized) => {
      if (!threadRef) return;
      useRightPanelStore.getState().setMaximized(threadRef, maximized);
    },
    ...input?.overrides,
  };
}

export function createT3SapHostAgentBridge(input?: {
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly overrides?: Partial<SapHostAgentBridge> | undefined;
}): SapHostAgentBridge {
  const threadRef = input?.threadRef ?? null;
  return {
    sendTurn: async ({ environmentId, input: turnInput }) => {
      const branded = toEnvironmentId(environmentId);
      if (branded === null) return { _tag: "Failure" };
      const { threadEnvironment } = await import("~/state/threads");
      const result = await runAtomCommand(
        appAtomRegistry,
        threadEnvironment.startTurn,
        {
          environmentId: branded,
          input: turnInput as StartThreadTurnInput,
        },
        { reportFailure: false },
      );
      return result._tag === "Success" ? { _tag: "Success" } : { _tag: "Failure" };
    },
    ...(threadRef
      ? {
          insertComposerText: (text: string) => {
            appendSapTextToComposer(threadRef, text);
          },
        }
      : {}),
    ...input?.overrides,
  };
}

export function toSapPrActionDeps(host: SapHostAdapter): SapPrActionDeps {
  const deps = extractSapHostActionDeps(host);
  return {
    readConnection: deps.readConnection,
    createClient: deps.createClient,
    ...(deps.invalidateNative !== undefined ? { invalidateNative: deps.invalidateNative } : {}),
    sendTurn: deps.sendTurn,
    hasOperateScope: deps.hasOperateScope,
  };
}

export interface T3SapHostProviderProps {
  readonly environmentId?: EnvironmentId | string | null | undefined;
  readonly availability?: SapHostAvailability | undefined;
  readonly isConnected?: boolean | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly navigation?: Partial<SapHostNavigation> | undefined;
  readonly environment?: Partial<SapHostEnvironment> | undefined;
  readonly agent?: Partial<SapHostAgentBridge> | undefined;
  readonly toast?: Partial<SapHostToast> | undefined;
  readonly i18n?: Partial<SapHostI18n> | undefined;
  readonly reuseIfPresent?: boolean | undefined;
  readonly children: ReactNode;
}

function mergeSapHostAdapter(
  outer: SapHostAdapter,
  overrides: {
    readonly availability?: SapHostAvailability | undefined;
    readonly isConnected?: boolean | undefined;
    readonly navigation?: Partial<SapHostNavigation> | undefined;
    readonly environment?: Partial<SapHostEnvironment> | undefined;
    readonly agent?: Partial<SapHostAgentBridge> | undefined;
    readonly toast?: Partial<SapHostToast> | undefined;
    readonly i18n?: Partial<SapHostI18n> | undefined;
  },
): SapHostAdapter {
  const hasEnvOverride =
    overrides.environment !== undefined ||
    overrides.availability !== undefined ||
    overrides.isConnected !== undefined;
  return {
    controls: outer.controls,
    navigation: overrides.navigation
      ? { ...outer.navigation, ...overrides.navigation }
      : outer.navigation,
    environment: hasEnvOverride
      ? {
          ...outer.environment,
          ...(overrides.availability === undefined ? {} : { availability: overrides.availability }),
          ...(overrides.isConnected === undefined ? {} : { isConnected: overrides.isConnected }),
          ...overrides.environment,
        }
      : outer.environment,
    agent: overrides.agent ? { ...outer.agent, ...overrides.agent } : outer.agent,
    toast: overrides.toast ? { ...outer.toast, ...overrides.toast } : outer.toast,
    i18n: overrides.i18n ? { ...outer.i18n, ...overrides.i18n } : outer.i18n,
  };
}

function T3SapHostProviderInner({
  resolvedEnvironmentId,
  availability,
  isConnected,
  threadRef,
  navigation,
  environment,
  agent,
  toast,
  i18n,
  children,
}: Omit<T3SapHostProviderProps, "environmentId" | "reuseIfPresent"> & {
  readonly resolvedEnvironmentId: string | null;
}) {
  const portalContainer = usePortalContainer() ?? null;
  const locale = useLocale();
  const resolveMessage = useMessages();

  const value: SapHostAdapter = {
    controls: T3_SAP_HOST_CONTROLS,
    navigation: createT3SapHostNavigation({
      environmentId: resolvedEnvironmentId,
      threadRef: threadRef ?? null,
      overrides: navigation,
    }),
    environment: createT3SapHostEnvironment({
      environmentId: resolvedEnvironmentId,
      availability,
      isConnected,
      portalContainer,
      overrides: environment,
    }),
    agent: createT3SapHostAgentBridge({
      threadRef: threadRef ?? null,
      overrides: agent,
    }),
    toast: createT3SapHostToast(toast),
    i18n: {
      locale,
      translate: (text, values) => interpolateMessage(resolveMessage(text), values),
      ...i18n,
    },
  };

  return <SapHostProvider value={value}>{children}</SapHostProvider>;
}

export function T3SapHostProvider({
  environmentId,
  availability,
  isConnected,
  threadRef = null,
  navigation,
  environment,
  agent,
  toast,
  i18n,
  reuseIfPresent = false,
  children,
}: T3SapHostProviderProps) {
  const outerHost = useOptionalSapHost();
  const resolvedEnvironmentId = environmentId ?? threadRef?.environmentId ?? null;
  const canReuseOuter =
    reuseIfPresent &&
    outerHost !== null &&
    (resolvedEnvironmentId === null ||
      outerHost.environment.environmentId === resolvedEnvironmentId);

  if (canReuseOuter) {
    const hasOverrides =
      availability !== undefined ||
      isConnected !== undefined ||
      navigation !== undefined ||
      environment !== undefined ||
      agent !== undefined ||
      toast !== undefined ||
      i18n !== undefined;
    if (!hasOverrides) {
      return children;
    }
    return (
      <SapHostProvider
        value={mergeSapHostAdapter(outerHost, {
          availability,
          isConnected,
          navigation,
          environment,
          agent,
          toast,
          i18n,
        })}
      >
        {children}
      </SapHostProvider>
    );
  }

  return (
    <T3SapHostProviderInner
      agent={agent}
      availability={availability}
      environment={environment}
      i18n={i18n}
      isConnected={isConnected}
      navigation={navigation}
      resolvedEnvironmentId={resolvedEnvironmentId}
      threadRef={threadRef}
      toast={toast}
    >
      {children}
    </T3SapHostProviderInner>
  );
}
