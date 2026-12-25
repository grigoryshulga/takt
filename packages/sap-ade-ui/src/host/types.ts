import type {
  ChangeEvent,
  ComponentProps,
  ComponentType,
  FocusEvent,
  HTMLInputTypeAttribute,
  KeyboardEvent,
  ReactElement,
  ReactNode,
} from "react";
import type { SapSettingsSectionId, SapUiNotification } from "../core/laneContracts";
import type { SapAgentActionEvent, SapAgentDispatchResult } from "../core/sapAgentBridge";
import type { SapApiClient, SapConnectionConfig } from "../core/sapApiClient";

export type SapHostButtonVariant =
  | "default"
  | "secondary"
  | "outline"
  | "ghost"
  | "ghost-muted"
  | "destructive"
  | "destructive-outline"
  | "warning"
  | "link";

export type SapHostButtonSize =
  | "default"
  | "sm"
  | "xs"
  | "compact"
  | "micro"
  | "lg"
  | "icon"
  | "icon-sm"
  | "icon-xs"
  | "icon-micro";

export interface SapHostButtonProps extends Omit<
  ComponentProps<"button">,
  "className" | "children" | "type"
> {
  readonly variant?: SapHostButtonVariant | undefined;
  readonly size?: SapHostButtonSize | undefined;
  readonly type?: "button" | "submit" | "reset" | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-action-status"?: string | undefined;
  readonly "data-history-back"?: string | boolean | undefined;
  readonly "data-testid"?: string | undefined;
  readonly children?: ReactNode;
}

export type SapHostBadgeVariant =
  | "default"
  | "secondary"
  | "outline"
  | "destructive"
  | "error"
  | "info"
  | "success"
  | "warning";

export type SapHostBadgeSize = "default" | "sm" | "control";

export interface SapHostBadgeProps extends Omit<ComponentProps<"span">, "className" | "children"> {
  readonly variant?: SapHostBadgeVariant | undefined;
  readonly size?: SapHostBadgeSize | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-sap-env"?: string | undefined;
  readonly "data-stms-env"?: string | undefined;
  readonly "data-stms-status"?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly children?: ReactNode;
}

export interface SapHostInputProps {
  readonly value?: string | number | undefined;
  readonly defaultValue?: string | number | undefined;
  readonly placeholder?: string | undefined;
  readonly type?: HTMLInputTypeAttribute | undefined;
  readonly size?: "compact" | "sm" | "default" | "lg" | undefined;
  readonly autoComplete?: string | undefined;
  readonly maxLength?: number | undefined;
  readonly invalid?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly onChange?: ((event: ChangeEvent<HTMLInputElement>) => void) | undefined;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLInputElement>) => void) | undefined;
  readonly onBlur?: ((event: FocusEvent<HTMLInputElement>) => void) | undefined;
}

export interface SapHostTextareaProps {
  readonly value?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly placeholder?: string | undefined;
  readonly rows?: number | undefined;
  readonly size?: "sm" | "default" | "lg" | undefined;
  readonly invalid?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly spellCheck?: boolean | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly onChange?: ((event: ChangeEvent<HTMLTextAreaElement>) => void) | undefined;
  readonly onKeyDown?: ((event: KeyboardEvent<HTMLTextAreaElement>) => void) | undefined;
  readonly onBlur?: ((event: FocusEvent<HTMLTextAreaElement>) => void) | undefined;
}

export interface SapHostCheckboxProps {
  readonly checked: boolean;
  readonly indeterminate?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly onCheckedChange: (checked: boolean) => void;
}

export interface SapHostSwitchProps {
  readonly checked: boolean;
  readonly disabled?: boolean | undefined;
  readonly mixed?: boolean | undefined;
  readonly size?: "default" | "sm" | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly onCheckedChange: (checked: boolean) => void;
}

export interface SapHostSelectOption {
  readonly value: string;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export interface SapHostSelectProps {
  readonly value?: string | undefined;
  readonly defaultValue?: string | undefined;
  readonly options: readonly SapHostSelectOption[];
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly required?: boolean | undefined;
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly size?: "compact" | "sm" | "default" | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
  readonly onValueChange: (value: string) => void;
}

export interface SapHostTooltipProps {
  readonly label: ReactNode;
  readonly children: ReactElement;
  readonly side?: "top" | "right" | "bottom" | "left" | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly delay?: number | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
}

export interface SapHostDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly headerBadge?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly footer?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly bodyClassName?: string | undefined;
  readonly flushBody?: boolean | undefined;
  readonly closeDisabled?: boolean | undefined;
  readonly "data-slot"?: string | undefined;
  readonly children: ReactNode;
}

export interface SapHostConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: ReactNode;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel?: string | undefined;
  readonly tone?: "primary" | "danger" | undefined;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly onConfirm: () => void;
}

export interface SapHostDropdownMenuItem {
  readonly id: string;
  readonly label: ReactNode;
  readonly icon?: ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly tone?: "default" | "destructive" | undefined;
  readonly separatorBefore?: boolean | undefined;
  readonly onSelect: () => void;
}

export interface SapHostDropdownMenuProps {
  readonly trigger: ReactElement;
  readonly items: readonly SapHostDropdownMenuItem[];
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "right" | "bottom" | "left" | undefined;
  readonly sideOffset?: number | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
}

export interface SapHostPopoverProps {
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly trigger: ReactElement;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "right" | "bottom" | "left" | undefined;
  readonly sideOffset?: number | undefined;
  readonly width?: "auto" | "sm" | "md" | "lg" | undefined;
  readonly className?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly children: ReactNode;
}

export interface SapHostToggleGroupItem {
  readonly value: string;
  readonly label: ReactNode;
  readonly tooltip?: ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-testid"?: string | undefined;
}

export type SapHostTabsItem = SapHostToggleGroupItem;

export interface SapHostTabsProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly items: readonly SapHostTabsItem[];
  readonly size?: "default" | "sm" | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
}

export interface SapHostToggleGroupProps {
  readonly value: string;
  readonly onValueChange: (value: string) => void;
  readonly items: readonly SapHostToggleGroupItem[];
  readonly variant?: "default" | "outline" | "segmented" | undefined;
  readonly size?: "default" | "sm" | "xs" | "compact" | "segmented" | undefined;
  readonly orientation?: "horizontal" | "vertical" | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly "aria-label"?: string | undefined;
  readonly "data-slot"?: string | undefined;
  readonly "data-testid"?: string | undefined;
}

export interface SapHostMarkdownProps {
  readonly text: string;
  readonly className?: string | undefined;
  readonly lineBreaks?: boolean | undefined;
  readonly "data-slot"?: string | undefined;
}

export interface SapHostControls {
  readonly Button: ComponentType<SapHostButtonProps>;
  readonly Badge: ComponentType<SapHostBadgeProps>;
  readonly Input: ComponentType<SapHostInputProps>;
  readonly Textarea: ComponentType<SapHostTextareaProps>;
  readonly Checkbox: ComponentType<SapHostCheckboxProps>;
  readonly Switch: ComponentType<SapHostSwitchProps>;
  readonly Select: ComponentType<SapHostSelectProps>;
  readonly Tooltip: ComponentType<SapHostTooltipProps>;
  readonly DropdownMenu: ComponentType<SapHostDropdownMenuProps>;
  readonly Popover?: ComponentType<SapHostPopoverProps> | undefined;
  readonly Markdown?: ComponentType<SapHostMarkdownProps> | undefined;
  readonly Tabs: ComponentType<SapHostTabsProps>;
  readonly ToggleGroup: ComponentType<SapHostToggleGroupProps>;
  readonly Dialog: ComponentType<SapHostDialogProps>;
  readonly ConfirmDialog: ComponentType<SapHostConfirmDialogProps>;
}

export type SapHostToastType = "info" | "success" | "warning" | "error" | "loading";

export interface SapHostToastAction {
  readonly label: string;
  readonly onClick: () => void;
}

export interface SapHostToastOptions {
  readonly type: SapHostToastType;
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly timeout?: number | undefined;
  readonly action?: SapHostToastAction | undefined;
}

export interface SapHostToast {
  readonly add: (options: SapHostToastOptions) => string;
  readonly close: (id: string) => void;
}

// Exposes active locale and resolved message lookup without re-exporting gt-react macros through an object.
export interface SapHostI18n {
  readonly locale: string;
  readonly translate: (text: string, values?: Readonly<Record<string, string | number>>) => string;
}

export interface SapHostNavigation {
  readonly openSettings?:
    | ((opts?: {
        readonly section?: SapSettingsSectionId | undefined;
        readonly profileId?: string | undefined;
        readonly environmentId?: string | undefined;
      }) => void)
    | undefined;
  readonly openPullRequests?: ((filter?: string | undefined) => void) | undefined;
  readonly openThread?:
    | ((threadId: string, environmentId?: string | undefined) => void)
    | undefined;
  readonly openLocalFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
  readonly openLink?: ((href: string) => Promise<void> | void) | undefined;
  readonly navigateBack?: (() => void) | undefined;
  readonly notify?: ((notification: SapUiNotification) => void) | undefined;
  readonly setRightPanelMaximized?: ((maximized: boolean) => void) | undefined;
}

export type SapHostAvailability = "checking" | "enabled" | "disabled";

export interface SapPrNativeReference {
  readonly projectId: string;
  readonly host?: string | undefined;
  readonly repository: string;
  readonly number: number;
}

export interface SapHostEnvironment {
  readonly environmentId: string | null;
  readonly availability?: SapHostAvailability | undefined;
  readonly isConnected?: boolean | undefined;
  readonly portalContainer?: HTMLElement | null | undefined;
  readonly readConnection: (environmentId: string) => SapConnectionConfig | null;
  readonly createClient: (connection: SapConnectionConfig) => SapApiClient;
  readonly hasOperateScope: (environmentId: string) => boolean;
  readonly invalidateNative?:
    | ((environmentId: string, reference?: SapPrNativeReference) => Promise<void>)
    | undefined;
  readonly readActiveWorkspaceId?: ((environmentId: string) => string | null) | undefined;
  readonly readWorkspaceId?:
    | ((
        connection: SapConnectionConfig,
        workspaceRoot: string,
        threadId: string | undefined,
        projectId?: string | undefined,
      ) => Promise<string | null>)
    | undefined;
}

export interface SapHostTurnResult {
  readonly _tag: "Success" | "Failure";
}

// Structural subset of T3 Code's StartThreadTurnInput so packages/sap-ade-ui never imports host contracts.
export interface SapHostTurnInput {
  readonly threadId: string;
  readonly message: {
    readonly messageId: string;
    readonly role: "user";
    readonly text: string;
    readonly attachments: readonly unknown[];
  };
  readonly modelSelection?: unknown;
  readonly runtimeMode: string;
  readonly interactionMode: string;
  readonly dispatchMode?: "auto" | "queue" | "steer" | "restart" | "start" | undefined;
  readonly createdAt?: string | undefined;
}

export interface SapHostAgentBridge {
  readonly sendTurn: (args: {
    readonly environmentId: string;
    readonly input: SapHostTurnInput;
  }) => Promise<SapHostTurnResult>;
  readonly dispatchAction?:
    | ((event: SapAgentActionEvent) => Promise<SapAgentDispatchResult> | SapAgentDispatchResult)
    | undefined;
  readonly sendChatMessage?: ((text: string) => Promise<boolean> | boolean) | undefined;
  readonly insertComposerText?: ((text: string) => void) | undefined;
}

export interface SapHostPrActionDeps {
  readonly readConnection: SapHostEnvironment["readConnection"];
  readonly createClient: SapHostEnvironment["createClient"];
  readonly invalidateNative?: SapHostEnvironment["invalidateNative"];
  readonly sendTurn: SapHostAgentBridge["sendTurn"];
  readonly hasOperateScope: SapHostEnvironment["hasOperateScope"];
}

export interface SapHostAdapter {
  readonly controls: SapHostControls;
  readonly navigation: SapHostNavigation;
  readonly environment: SapHostEnvironment;
  readonly agent: SapHostAgentBridge;
  readonly toast: SapHostToast;
  readonly i18n: SapHostI18n;
}
