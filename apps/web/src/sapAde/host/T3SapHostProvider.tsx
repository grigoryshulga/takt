/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { Tabs } from "@base-ui/react/tabs";
import { createSapApiClient } from "@sap-ade/ui/api-client";
import {
  SapHostProvider,
  extractSapHostActionDeps,
  useOptionalSapHost,
  type SapHostAdapter,
  type SapHostAgentBridge,
  type SapHostAvailability,
  type SapHostControls,
  type SapHostEnvironment,
  type SapHostI18n,
  type SapHostNavigation,
  type SapHostToast,
} from "@sap-ade/ui/host";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
import { appendSapTextToComposer } from "~/sapAde/sapChatBridge";
import type { SapPrActionDeps } from "~/sapAde/sapPrActions";
import {
  notifySap,
  readRegisteredSapRouter,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
  readSapWorkspaceId,
} from "~/sapAde/sapRuntime";
import { readEnvironmentScope } from "~/state/session";

const toEnvId = (raw: string): EnvironmentId | null =>
  raw.length > 0 ? EnvironmentId.make(raw) : null;
const LazyChatMarkdown = lazy(() => import("~/components/ChatMarkdown"));

const INPUT_CLASS_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:^|\s)border-0(?:\s|$)/, "inline-flex items-center"],
  [/(?:^|\s)h-(?!auto\b|fit\b|min\b|max\b)\S+/, "[&>input]:h-full [&>input]:leading-normal"],
  [/(?:^|\s)text-2xs(?:\s|$)/, "[&>input]:text-2xs"],
  [/(?:^|\s)px-0(?:\s|$)/, "[&>input]:px-0"],
  [/(?:^|\s)px-2(?:\s|$)/, "px-0 [&>input]:px-2"],
  [/(?:^|\s)pl-7(?:\s|$)/, "pl-0 [&>input]:pl-7"],
];

const TEXTAREA_CLASS_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/(?:^|\s)resize-y(?:\s|$)/, "[&>textarea]:resize-y"],
  [/(?:^|\s)text-xs(?:\s|$)/, "[&>textarea]:text-xs"],
  [/(?:^|\s)text-2xs(?:\s|$)/, "[&>textarea]:text-2xs"],
  [/(?:^|\s)leading-5(?:\s|$)/, "[&>textarea]:leading-5"],
  [/(?:^|\s)h-(?!auto\b|fit\b|min\b|max\b)\S+/, "[&>textarea]:h-full"],
  [/(?:^|\s)min-h-\S+/, "[&>textarea]:min-h-0 [&>textarea]:flex-1"],
];

const mapClassRules = (cls: string | undefined, rules: ReadonlyArray<readonly [RegExp, string]>) =>
  cls ? cn(cls, ...rules.map(([re, out]) => (re.test(cls) ? out : false))) : undefined;

const T3Tooltip: SapHostControls["Tooltip"] = ({
  label,
  children,
  side,
  align,
  delay,
  className,
  "data-slot": dataSlot,
}) =>
  label ? (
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
  ) : (
    children
  );

export const T3_SAP_HOST_CONTROLS: SapHostControls = {
  Button: ({ variant, size, type, children, ...rest }) => (
    <Button
      {...(variant === undefined
        ? {}
        : { variant: variant === "warning" ? "warning-outline" : variant })}
      {...(size === undefined ? {} : { size })}
      {...(type === undefined ? {} : { type })}
      {...rest}
    >
      {children}
    </Button>
  ),
  Badge: ({ variant, size, children, ...rest }) => (
    <Badge
      {...(variant === undefined ? {} : { variant })}
      {...(size === undefined ? {} : { size })}
      {...rest}
    >
      {children}
    </Badge>
  ),
  Input: ({ className, invalid, size, type, ...rest }) => {
    const merged = mapClassRules(className, INPUT_CLASS_RULES);
    return (
      <Input
        aria-invalid={invalid || undefined}
        {...(merged ? { className: merged } : {})}
        {...(size === undefined ? {} : { size })}
        {...(type === undefined ? {} : { type })}
        {...(className && /(?:^|\s)border-0(?:\s|$)/.test(className) ? { unstyled: true } : {})}
        {...rest}
      />
    );
  },
  Textarea: ({ className, invalid, size, ...rest }) => {
    const merged = mapClassRules(className, TEXTAREA_CLASS_RULES);
    return (
      <Textarea
        aria-invalid={invalid || undefined}
        {...(merged ? { className: merged } : {})}
        {...(size === undefined ? {} : { size })}
        {...rest}
      />
    );
  },
  Checkbox: (props) => <Checkbox {...props} />,
  Switch: ({ mixed, size, ...rest }) => (
    <Switch
      {...(mixed === undefined ? {} : { mixed })}
      {...(size === undefined ? {} : { size })}
      {...rest}
    />
  ),
  Select: ({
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
  }) => {
    const isControlled = value !== undefined;
    const known = isControlled ? options.find((o) => o.value === value) : undefined;
    const knownDef =
      !isControlled && defaultValue !== undefined
        ? options.find((o) => o.value === defaultValue)
        : undefined;
    const items = Object.fromEntries(options.map((o) => [o.value, o.label]));
    return (
      <Select
        {...(isControlled ? { value: known ? value : null } : knownDef ? { defaultValue } : {})}
        disabled={disabled}
        id={id}
        items={items}
        name={name}
        onValueChange={(next) => {
          if (typeof next === "string") onValueChange(next);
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
            {...(known ? { className: "data-placeholder:text-foreground" } : {})}
            placeholder={placeholder}
          >
            {known?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup align="start" alignItemWithTrigger={false}>
          {options.map((o) => (
            <SelectItem disabled={o.disabled} key={o.value} value={o.value}>
              {o.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    );
  },
  Tooltip: T3Tooltip,
  DropdownMenu: ({
    trigger,
    items,
    align = "end",
    side = "bottom",
    sideOffset,
    className,
    "data-slot": dataSlot,
  }) => (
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
  ),
  Popover: ({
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
  }) => (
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
  ),
  Markdown: function T3Markdown({ text, className, lineBreaks = true, "data-slot": dataSlot }) {
    const host = useOptionalSapHost();
    const envId = host?.environment.environmentId ? toEnvId(host.environment.environmentId) : null;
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
  },
  Tabs: ({
    value,
    onValueChange,
    items,
    size = "default",
    disabled = false,
    className,
    "aria-label": ariaLabel,
    "data-slot": dataSlot = "tabs",
    "data-testid": dataTestId,
  }) => (
    <Tabs.Root
      className="contents"
      onValueChange={(next) => {
        if (typeof next === "string") onValueChange(next);
      }}
      value={value}
    >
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
          const tab = (
            <Tabs.Tab
              aria-label={item["aria-label"]}
              data-testid={item["data-testid"]}
              disabled={disabled || item.disabled}
              key={item.value}
              render={
                <Button
                  size={size === "sm" ? "xs" : "compact"}
                  variant={item.value === value ? "outline" : "ghost-muted"}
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
  ),
  ToggleGroup: ({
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
  }) => (
    <ToggleGroup
      aria-label={ariaLabel}
      className={className}
      data-slot={dataSlot}
      data-testid={dataTestId}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next[0] === "string") onValueChange(next[0]);
      }}
      orientation={orientation}
      size={size}
      value={[value]}
      variant={variant}
    >
      {items.map((item) => {
        const btn = (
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
            {btn}
          </T3Tooltip>
        ) : (
          btn
        );
      })}
    </ToggleGroup>
  ),
  Dialog: ({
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
  }) => {
    const inner = (
      <>
        <DialogHeader className={closeDisabled ? undefined : "me-8"}>
          <div className="flex min-w-0 items-center gap-2">
            <DialogTitle className="min-w-0">
              <span className="block truncate">{title}</span>
            </DialogTitle>
            {headerBadge !== undefined ? <span className="shrink-0">{headerBadge}</span> : null}
          </div>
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
        onOpenChange={(next, d) => {
          if (!next && closeDisabled) {
            d.cancel();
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
  },
  ConfirmDialog: ({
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
  }) => {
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
        onOpenChange={(next, d) => {
          if (!next && busy) {
            d.cancel();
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
  },
};

const interpolate = (text: string, values?: Readonly<Record<string, string | number>>) =>
  values
    ? text.replace(/\{(\w+)\}/g, (m, k: string) =>
        Object.prototype.hasOwnProperty.call(values, k) ? String(values[k]) : m,
      )
    : text;

export const createT3SapHostToast = (overrides?: Partial<SapHostToast>): SapHostToast => ({
  add: (opts) =>
    toastManager.add({
      type: opts.type,
      title: opts.title,
      ...(opts.description === undefined ? {} : { description: opts.description }),
      ...(opts.timeout === undefined ? {} : { timeout: opts.timeout }),
      ...(opts.action === undefined
        ? {}
        : { actionProps: { children: opts.action.label, onClick: opts.action.onClick } }),
    }),
  close: (id) => toastManager.close(id),
  ...overrides,
});

const SETTINGS_PATHS = {
  checks: "/settings/sap/checks",
  automation: "/settings/sap/automation",
  reporting: "/settings/sap/reporting",
  advanced: "/settings/sap/advanced",
} as const;

export const createT3SapHostEnvironment = (input?: {
  readonly environmentId?: string | null | undefined;
  readonly availability?: SapHostAvailability | undefined;
  readonly isConnected?: boolean | undefined;
  readonly portalContainer?: HTMLElement | null | undefined;
  readonly overrides?: Partial<SapHostEnvironment> | undefined;
}): SapHostEnvironment => ({
  environmentId: input?.environmentId ?? null,
  availability: input?.availability,
  isConnected: input?.isConnected,
  portalContainer: input?.portalContainer ?? null,
  readConnection: (id) => {
    const b = toEnvId(id);
    return b ? readSapAdeConnection(b) : null;
  },
  createClient: createSapApiClient,
  hasOperateScope: (id) => {
    const b = toEnvId(id);
    return b ? readEnvironmentScope(b, AuthOrchestrationOperateScope) : false;
  },
  invalidateNative: async (id, ref) => {
    const b = toEnvId(id);
    if (!b) return;
    const { pullRequestEnvironment } = await import("~/state/pullRequests");
    await runAtomCommand(
      appAtomRegistry,
      pullRequestEnvironment.invalidate,
      {
        environmentId: b,
        input: ref ? { reference: { ...ref, projectId: ProjectId.make(ref.projectId) } } : {},
      },
      { reportFailure: false, reportDefect: false },
    );
  },
  readActiveWorkspaceId: (id) => {
    const b = toEnvId(id);
    return b ? readSapActiveWorkspaceId(b) : null;
  },
  readWorkspaceId: readSapWorkspaceId,
  ...input?.overrides,
});

export const createT3SapHostNavigation = (input?: {
  readonly environmentId?: string | null | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly overrides?: Partial<SapHostNavigation> | undefined;
}): SapHostNavigation => {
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
      const to =
        opts?.section && opts.section in SETTINGS_PATHS
          ? SETTINGS_PATHS[opts.section as keyof typeof SETTINGS_PATHS]
          : "/settings/sap/landscape";
      void router.navigate({
        to,
        ...(targetEnvId
          ? { search: { machine: targetEnvId, project: undefined, checkout: undefined } }
          : {}),
      });
    },
    openPullRequests: (filter) => {
      void readRegisteredSapRouter()?.navigate({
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
      const b = (targetEnvId ?? environmentId) ? toEnvId((targetEnvId ?? environmentId)!) : null;
      if (b)
        void readRegisteredSapRouter()?.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId: b, threadId },
        });
    },
    openLocalFile: (relativePath, line) => {
      if (threadRef) useRightPanelStore.getState().openFile(threadRef, relativePath, line);
    },
    navigateBack: () => readRegisteredSapRouter()?.history.back(),
    notify: notifySap,
    setRightPanelMaximized: (maximized) => {
      if (threadRef) useRightPanelStore.getState().setMaximized(threadRef, maximized);
    },
    ...input?.overrides,
  };
};

export const createT3SapHostAgentBridge = (input?: {
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly overrides?: Partial<SapHostAgentBridge> | undefined;
}): SapHostAgentBridge => ({
  sendTurn: async ({ environmentId, input: turnInput }) => {
    const b = toEnvId(environmentId);
    if (!b) return { _tag: "Failure" };
    const { threadEnvironment } = await import("~/state/threads");
    const res = await runAtomCommand(
      appAtomRegistry,
      threadEnvironment.startTurn,
      { environmentId: b, input: turnInput as StartThreadTurnInput },
      { reportFailure: false },
    );
    return res._tag === "Success" ? { _tag: "Success" } : { _tag: "Failure" };
  },
  ...(input?.threadRef
    ? { insertComposerText: (text: string) => appendSapTextToComposer(input.threadRef!, text) }
    : {}),
  ...input?.overrides,
});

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

function T3SapHostProviderInner(
  props: Omit<T3SapHostProviderProps, "environmentId" | "reuseIfPresent"> & {
    readonly resolvedEnvironmentId: string | null;
  },
) {
  const portalContainer = usePortalContainer() ?? null;
  const locale = useLocale();
  const resolveMessage = useMessages();
  const value: SapHostAdapter = {
    controls: T3_SAP_HOST_CONTROLS,
    navigation: createT3SapHostNavigation({
      environmentId: props.resolvedEnvironmentId,
      threadRef: props.threadRef ?? null,
      overrides: props.navigation,
    }),
    environment: createT3SapHostEnvironment({
      environmentId: props.resolvedEnvironmentId,
      availability: props.availability,
      isConnected: props.isConnected,
      portalContainer,
      overrides: props.environment,
    }),
    agent: createT3SapHostAgentBridge({
      threadRef: props.threadRef ?? null,
      overrides: props.agent,
    }),
    toast: createT3SapHostToast(props.toast),
    i18n: {
      locale,
      translate: (text, values) => interpolate(resolveMessage(text), values),
      ...props.i18n,
    },
  };
  return <SapHostProvider value={value}>{props.children}</SapHostProvider>;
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
  const outer = useOptionalSapHost();
  const resolvedEnvironmentId = environmentId ?? threadRef?.environmentId ?? null;
  if (
    reuseIfPresent &&
    outer &&
    (resolvedEnvironmentId === null || outer.environment.environmentId === resolvedEnvironmentId)
  ) {
    if (
      !availability &&
      isConnected === undefined &&
      !navigation &&
      !environment &&
      !agent &&
      !toast &&
      !i18n
    )
      return children;
    return (
      <SapHostProvider
        value={{
          controls: outer.controls,
          navigation: navigation ? { ...outer.navigation, ...navigation } : outer.navigation,
          environment:
            environment || availability !== undefined || isConnected !== undefined
              ? {
                  ...outer.environment,
                  ...(availability === undefined ? {} : { availability }),
                  ...(isConnected === undefined ? {} : { isConnected }),
                  ...environment,
                }
              : outer.environment,
          agent: agent ? { ...outer.agent, ...agent } : outer.agent,
          toast: toast ? { ...outer.toast, ...toast } : outer.toast,
          i18n: i18n ? { ...outer.i18n, ...i18n } : outer.i18n,
        }}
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
