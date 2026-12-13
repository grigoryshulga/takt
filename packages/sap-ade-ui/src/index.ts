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
  ATC_SUPPORTED_OBJECT_TYPES,
  AtcChecksPane,
  AtcSummaryCard,
  buildAtcFixActionEvent,
  extractAtcCheckId,
  extractBatchAtcGateResult,
  filterAtcFindings,
  formatAtcDisplayEnv,
  formatAtcErrorMessage,
  formatAtcFindingLocation,
  formatAtcTargetLabel,
  isAtcCheckableObjectType,
  isAtcUnavailableError,
  normalizeAtcCheckResult,
  normalizeAtcFinding,
  normalizeAtcPriority,
  normalizeAtcVariantsResult,
  openAtcView,
  sortAtcFindings,
  summarizeAtcFindings,
  type AtcChecksPaneProps,
  type AtcPriorityFilter,
  type AtcSummaryCardProps,
  type BatchAtcGateSnapshot,
  type ComputedAtcSummary,
} from "./atc/index";
export {
  clearSapViewHydrationCache,
  describeAtcView,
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
  type SapAtcOpenTarget,
  type SapAtcViewDescriptor,
  type SapOpenViewInput,
  type SapOpenedView,
  type SapViewDescriptor,
} from "./core/sapViews";
export type {
  SapAtcCheckRequest,
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcGateMode,
  SapAtcPriority,
  SapAtcScope,
  SapAtcScopeKind,
  SapAtcSummary,
  SapAtcVariant,
  SapAtcVariantsRequest,
  SapAtcVariantsResult,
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
  SapTransportStmsStage,
  SapTransportStmsState,
  SapTransportsInspectObject,
  SapTransportsInspectRequest,
  SapTransportsInspectResult,
  SapTransportsInspectTask,
  SapTransportsSearchItem,
  SapTransportsSearchRequest,
  SapTransportsSearchResult,
} from "./core/sapRpcTypes";
export type { SettingsProfile } from "./core/models";
export { useSapClient } from "./shell/useSapClient";
export {
  SapTransportThreadDialog,
  type SapTransportThreadDialogProps,
} from "./worktree/SapTransportThreadDialog";
export {
  TransportInspectorCard,
  buildInspectorTaskViews,
  type TransportInspectorCardProps,
  type TransportInspectorObjectDiffStats,
  type TransportInspectorObjectView,
  type TransportInspectorTaskView,
} from "./worktree/TransportInspectorCard";
export {
  TransportStmsRouteBadges,
  buildCanonicalStmsRoute,
  formatCanonicalStmsStageTooltip,
  normalizeStmsDisplayEnv,
  type CanonicalStmsDisplayEnv,
  type CanonicalStmsRouteBadge,
  type TransportStmsRouteBadgesProps,
} from "./worktree/TransportStmsBadge";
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
