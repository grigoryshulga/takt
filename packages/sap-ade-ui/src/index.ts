import "./styles/sap-ade.css";

export {
  applySapViewOpenedEvent,
  SapRightPanel,
  type SapRightPanelProps,
} from "./shell/SapRightPanel";
export { SapViewSurfacePane, type SapViewSurfacePaneProps } from "./shell/SapViewSurfacePane";

export { SapTabButton, type SapTabButtonProps } from "./shell/SapTabButton";

export { SapBadgeIndicator, type SapBadgeIndicatorProps } from "./shell/SapBadgeIndicator";

export { loadVerifiedProfiles, matchSapProfileQuery } from "./core/ui/SapReadProfileSwitcher";
export { SapLogoIcon } from "./core/ui/SapLogoIcon";
export {
  DEFAULT_SAP_CODE_THEMES,
  SapCodeThemeProvider,
  useSapCodeThemes,
} from "./core/SapCodeThemeContext";

export { SapSettingsPage } from "./settings/index";
export {
  SAP_PROJECT_PROFILE_NONE,
  buildSapProjectSettingsPayload,
  findSelectedSapProfile,
  formatSapProfileOptionLabel,
  isMissingDefaultSapProfile,
  nextSettingsForAutoAttachToggle,
  nextSettingsForProfileChange,
  nextSettingsForRepositoryToggle,
  sapProjectSettingsDraftFrom,
  type SapProjectSettingsDraft,
} from "./settings/projectSettingsState";
export type {
  SapCollisionThreadTarget,
  SapLaneNavigation,
  SapSettingsPageProps,
  SapUiNotification,
} from "./core/laneContracts";

export type { SapApiClient, SapConnectionConfig } from "./core/sapApiClient";
export { createSapApiClient, loadDiffSnapshotPayload, SapRpcError } from "./core/sapApiClient";
export {
  normalizeInspectorDocument,
  normalizeSapEnvironment,
  normalizeSapEnvironmentTone,
  normalizeTableDocument,
  normalizeWorktreeTab,
} from "./core/models";
export type {
  Collision,
  DiffSnapshotPayload,
  InspectorViewDocument,
  MainTab,
  SapPanelTab,
  TableViewDocument,
} from "./core/models";
export {
  createSapStore,
  useSapStore,
  type OperationsTab,
  type SapDiffFallback,
  type SapSurfaceMode,
  type WorkspaceSapSlice,
} from "./core/sapStore";
export {
  clearSapViewHydrationCache,
  describeDumpView,
  describeDumpsListView,
  describeHistoryView,
  describeInspectorView,
  describeTableView,
  hydrateSapViewDescriptor,
  parseSapViewKey,
  parseSapViewSurfaceId,
  restoreSapViewFromDescriptor,
  sapViewSurfaceId,
  type SapOpenViewInput,
  type SapOpenedView,
  type SapViewDescriptor,
} from "./core/sapViews";
export type {
  SapCallerContext,
  SapCallerSurface,
  SapContributionId,
  SapProjectSettings,
  SapProjectSettingsGetRequest,
  SapProjectSettingsSetRequest,
  SapPublicationsObjectDiffInput,
  SapPublishedObjectState,
  SapServerEvent,
  SapSettingsSnapshot,
} from "./core/sapRpcTypes";
export type { SettingsProfile } from "./core/models";
export { useSapClient } from "./shell/useSapClient";
export {
  SapTransportThreadDialog,
  type SapTransportThreadDialogProps,
} from "./worktree/SapTransportThreadDialog";
export {
  AGENT_DELIVERY_MODE_STORAGE_KEY,
  DEFAULT_SAP_AGENT_DELIVERY_MODE,
  createSapAgentEventDeduplicator,
  createSapContextSynchronizer,
  deriveSapAgentActionEventKey,
  deriveSapUiModelContext,
  dispatchSapAgentActionViaNav,
  formatAtcFindingsChatMessage,
  formatSapAgentActionMessage,
  formatWorktreeCollisionMessage,
  isErrorOrActionEvent,
  normalizeSapAgentDeliveryMode,
  normalizeSapLandscapeEnv,
  readAgentDeliveryModePreference,
  resolveSapActionRoute,
  sapUiModelContextSignature,
  summarizeSapActionForContext,
  writeAgentDeliveryModePreference,
  type SapAgentActionEvent,
  type SapAgentDeliveryMode,
  type SapAgentDispatchResult,
  type SapAgentDispatchStatus,
  type SapAgentEventDeduplicator,
  type SapAtcFindingSummary,
  type SapContextSynchronizer,
  type SapDumpActionSummary,
  type SapLandscapeEnv,
  type SapUiModelContext,
} from "./core/sapAgentBridge";
export type * from "./core/wave1Contracts";
