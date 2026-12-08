import "./styles/sap-ade.css";

export { SapRightPanel, type SapRightPanelProps } from "./shell/SapRightPanel";

export { SapTabButton, type SapTabButtonProps } from "./shell/SapTabButton";

export { SapBadgeIndicator, type SapBadgeIndicatorProps } from "./shell/SapBadgeIndicator";

export { SapLogoIcon } from "./core/ui/SapLogoIcon";

export { SapSettingsPage } from "./settings/index";
export type { SapSettingsPageProps, SapUiNotification } from "./core/laneContracts";

export type { SapApiClient, SapConnectionConfig } from "./core/sapApiClient";
export { createSapApiClient, loadDiffSnapshotPayload, SapRpcError } from "./core/sapApiClient";
export { normalizeInspectorDocument, normalizeTableDocument } from "./core/models";
export type {
  DiffSnapshotPayload,
  InspectorViewDocument,
  MainTab,
  TableViewDocument,
} from "./core/models";
export { useSapStore, type OperationsTab, type SapSurfaceMode } from "./core/sapStore";
export type {
  SapCallerContext,
  SapCallerSurface,
  SapContributionId,
  SapServerEvent,
} from "./core/sapRpcTypes";
export { useSapClient } from "./shell/useSapClient";
export {
  SapTransportThreadDialog,
  type SapTransportThreadDialogProps,
} from "./worktree/SapTransportThreadDialog";
export type * from "./core/wave1Contracts";
