import type { SapAgentActionEvent, SapAgentDispatchResult } from "./sapAgentBridge";
import type { SapApiClient, SapConnectionConfig } from "./sapApiClient";
import type { SapPullRequest } from "./sapRpcTypes";
import type { OperationsTab, SapDiffFallback } from "./sapStore";
import type { SapAtcOpenTarget, SapTransportOpenTarget } from "./sapViews";
import type { SapNavigationEntryInput } from "../navigation/navigationHistory";
import type {
  SapEnvironmentSettingsState,
  SapScopeEnvironmentOption,
  SapScopeProjectOption,
} from "../settings/sapSyncModel";
import type {
  AttachableWorktree,
  Collision,
  DiffSnapshotPayload,
  InspectorViewDocument,
  MainTab,
  TableViewDocument,
  TargetProfile,
  Workspace,
} from "./models";

export interface SapCollisionThreadTarget {
  readonly threadId: string;
  readonly title?: string | undefined;
}

export interface SapUiNotification {
  readonly title: string;
  readonly body?: string | undefined;
  readonly tone?: "info" | "warning" | "error" | "success" | undefined;
}

export interface SapLaneNavigation {
  openDiff(payload: DiffSnapshotPayload): void;
  openInspector(document: InspectorViewDocument): void;
  openTable(document: TableViewDocument): void;
  closeInspector?(): void;
  closeTable?(): void;
  goBack?(): void;
  readonly canGoBack?: boolean | undefined;
  readonly backLabel?: string | undefined;
  navigateHistoryBack?(): void;
  navigateHistoryForward?(): void;
  readonly canNavigateBack?: boolean | undefined;
  readonly canNavigateForward?: boolean | undefined;
  readonly backHistoryLabel?: string | undefined;
  readonly forwardHistoryLabel?: string | undefined;
  recordNavigationEntry?(entry: SapNavigationEntryInput): void;
  updateNavigationScroll?(scrollTop: number): void;
  openHistory(target: { readonly type: string; readonly name: string }): void;
  openDumpsList?(opts?: {
    readonly date?: string | undefined;
    readonly program?: string | undefined;
    readonly user?: string | undefined;
    readonly profileId?: string | undefined;
  }): void;
  openDump?(target: {
    readonly date: string;
    readonly time: string;
    readonly user: string;
    readonly runtimeError?: string | undefined;
    readonly profileId?: string | undefined;
  }): void;
  openAtc?(target: SapAtcOpenTarget): void;
  openTransport?(target: SapTransportOpenTarget): void;
  openSapPr?(
    pr: SapPullRequest,
    opts?: { readonly tab?: "summary" | "code" | "commits" | undefined },
  ): Promise<void> | void;
  closeSapView?(viewKey: string): void;
  openObjectDefinition(target: {
    readonly type: string;
    readonly name: string;
    readonly profileId?: string | null | undefined;
  }): void;
  openWorktreeTab(
    tab: MainTab,
    filterObject?: string | undefined,
    opts?: { readonly onlyChanged?: boolean | undefined },
  ): void;
  openOperations(tab?: OperationsTab | undefined): void;
  openRepository(initialQuery?: string | undefined): void;
  openLocalFile(relativePath: string, line?: number | undefined): void;
  openSettings(opts?: {
    readonly profileId?: string | undefined;
    readonly create?: boolean | undefined;
  }): void;
  insertChatReference(text: string): void;
  sendChatMessage?(text: string): Promise<boolean> | boolean;
  dispatchAgentAction?(
    event: SapAgentActionEvent,
  ): Promise<SapAgentDispatchResult> | SapAgentDispatchResult;
  resolveCollisionThread?(collision: Collision): SapCollisionThreadTarget | null;
  openThread?(threadId: string): void;
  notify?(notification: SapUiNotification): void;
  requestMaximize(maximized: boolean): void;
  refreshShellMetrics(): Promise<void>;
}

export interface SapLaneCommonProps {
  readonly workspaceId: string;
  readonly workspace: Workspace | null;
  readonly attachable: AttachableWorktree | null;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly visible: boolean;
}

export interface SapWorktreePaneProps extends SapLaneCommonProps {
  readonly activeTab: MainTab;
  readonly objectFilter: string;
  readonly onlyChanged?: boolean | undefined;
  readonly onOnlyChangedChange?: ((value: boolean) => void) | undefined;
  readonly refreshNonce?: number | undefined;
}

export interface SapOperationsPaneProps extends SapLaneCommonProps {
  readonly initialTab?: OperationsTab | undefined;
}

export interface SapRepositoryPaneProps extends SapLaneCommonProps {
  readonly initialQuery?: string | undefined;
  readonly inspectObject?: { readonly type: string; readonly name: string } | null | undefined;
}

export interface SapDiffPaneProps {
  readonly workspaceId: string;
  readonly payload: DiffSnapshotPayload | null;
  readonly fallback?: SapDiffFallback | null | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly visible: boolean;
  readonly onDecisionSettled?: (() => void | Promise<void>) | undefined;
  readonly onOpenOperationDiff?: ((planId: string) => void | Promise<void>) | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
}

export interface SapInspectorPaneProps {
  readonly workspaceId: string;
  readonly document: InspectorViewDocument | null;
  readonly profile?: TargetProfile | undefined;
  readonly hideTitle?: boolean | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly visible?: boolean | undefined;
}

export interface SapTablePaneProps {
  readonly workspaceId: string;
  readonly workspace?: Workspace | null | undefined;
  readonly document: TableViewDocument | null;
  readonly hideTitle?: boolean | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly visible?: boolean | undefined;
}

export interface ObjectHistoryModalProps {
  readonly workspaceId: string;
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly profile?: TargetProfile | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly onClose: () => void;
}

export interface ObjectHistoryPaneProps {
  readonly workspaceId: string;
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly profile?: TargetProfile | undefined;
  readonly hideTitle?: boolean | undefined;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
}

export type SapSettingsSectionId = "landscape" | "checks" | "automation" | "reporting" | "advanced";

export interface SapSettingsPageProps {
  readonly connection: SapConnectionConfig;
  readonly section?: SapSettingsSectionId | undefined;
  readonly profileId?: string | undefined;
  readonly onNavigateSection?:
    | ((section: SapSettingsSectionId, opts?: { readonly profileId?: string | undefined }) => void)
    | undefined;
  readonly activeWorkspaceId?: string | null | undefined;
  readonly initialProfileId?: string | undefined;
  readonly initialCreateProfile?: boolean | undefined;
  readonly onNotify?: ((notification: SapUiNotification) => void) | undefined;
  readonly scopeProjects?: readonly SapScopeProjectOption[] | undefined;
  readonly scopeEnvironments?: readonly SapScopeEnvironmentOption[] | undefined;
  readonly selectedProjectId?: string | undefined;
  readonly selectedEnvironmentId?: string | undefined;
  readonly onSelectScope?:
    | ((next: { readonly projectId: string; readonly environmentId: string }) => void)
    | undefined;
  readonly initialEnvironmentStates?: readonly SapEnvironmentSettingsState[] | undefined;
}

export type SapWorktreeLaneProps = SapWorktreePaneProps;
export type SapOperationsLaneProps = SapOperationsPaneProps;
export type SapRepositoryLaneProps = SapRepositoryPaneProps;
export type SapDiffViewProps = SapDiffPaneProps;
export type SapInspectorViewProps = SapInspectorPaneProps;
export type SapTableViewProps = SapTablePaneProps;
