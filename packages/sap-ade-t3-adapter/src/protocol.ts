import type { CoreFailure, SapPrWritingStyleConfig, SapUiTopic } from "@sap-ade/core/ports";

export const SAP_ADE_API_BASE = "/api/sap-ade" as const;
export const SAP_ADE_HEALTH_PATH = "/api/sap-ade/health" as const;
export const SAP_ADE_RPC_PREFIX = "/api/sap-ade/rpc/" as const;
export const SAP_ADE_WS_PATH = "/ws/sap-ade" as const;
export const SAP_ADE_API_WS_PATH = "/api/sap-ade/ws" as const;
export const SAP_ADE_MCP_PATH = "/mcp/sap-ade" as const;

export interface SapAdeCallerContext {
  readonly surface: "panel" | "editor" | "settings";
  readonly contributionId:
    | "sap"
    | "repository"
    | "operations"
    | "sap-diff"
    | "sap-inspect"
    | "sap-table";
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
}

/** POST /api/sap-ade/rpc/:method request body (standard JSON, zero custom HTTP headers for CORS compatibility). */
export interface SapAdeRpcRequest<P = Record<string, unknown>> {
  readonly params?: P | undefined;
  readonly caller?: SapAdeCallerContext | undefined;
}

export type SapAdeRpcErrorCode =
  | "auth_invalid"
  | "insufficient_scope"
  | "not_found"
  | "rpc_error"
  | "ENV_POLICY_DENIED"
  | "LANDSCAPE_WRITE_FORBIDDEN"
  | "LANDSCAPE_CAPABILITY_DENIED"
  | "LANDSCAPE_ENV_NOT_CONFIGURED"
  | "LANDSCAPE_ENV_UNKNOWN"
  | "ATC_GATE_BLOCKED"
  | "ATC_ACTION_REQUIRED"
  | "SAP_ATC_UNAVAILABLE"
  | "SAP_OPERATION_UNRESOLVED"
  | "SAP_AGENT_REVIEW_NOT_FOUND"
  | "ADR_0003_HUMAN_APPROVAL_REQUIRED"
  | "SAP_PR_TARGET_AMBIGUOUS"
  | "SAP_PR_DEPENDENCY_CYCLE"
  | "SAP_PR_PARENT_NOT_FOUND"
  | "SAP_PR_CROSS_PROFILE_DEPENDENCY"
  | "SAP_PR_PARENT_CLOSED"
  | "SAP_PR_PARENT_NOT_MERGED"
  | "SAP_PR_NOT_FOUND"
  | "SAP_PR_INVALID_STATE"
  | "SAP_PR_INVALID_BASE_ENV"
  | (string & {});

/** POST /api/sap-ade/rpc/:method response body (mirrors worker/main.mjs handle() envelope). */
export type SapAdeRpcResponse<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: SapAdeRpcErrorCode;
      readonly error: string;
      readonly requiredScope?: string | undefined;
      /** Set when a stateful diff/review RPC could not prove the SAP outcome. */
      readonly reviewState?: "stale" | "unknown" | undefined;
      readonly failure?: CoreFailure | undefined;
      readonly details?: Readonly<Record<string, unknown>> | undefined;
    };

export interface SapAdeHealthResponse {
  readonly ok: true;
  readonly enabled: boolean;
  readonly version: string;
  readonly canOperate: boolean;
  readonly secretProtection: {
    readonly protected: boolean;
    readonly backend: "keychain" | "safeStorage" | "1password" | "file-0600" | "none";
    readonly detail?: string | undefined;
  };
  readonly goSidecar: {
    readonly available: boolean;
    readonly executable: string;
  };
}

export type SapAdeAdapterPushTopic =
  | "sap.settings.changed"
  | "sap.view.opened"
  | "sap.openLocalFile"
  | "sap.status.changed"
  | "sap.notification"
  | "sap.panel.open";

export type SapAdePushTopic = SapUiTopic | SapAdeAdapterPushTopic;

export type SapEnvironmentTone = "dev" | "test" | "prd";

export interface SapAdeThreadIssueSummary {
  readonly tracker: string;
  readonly key?: string | undefined;
  readonly displayKey: string;
  readonly title: string;
  readonly url?: string | null | undefined;
  readonly scope?: string | null | undefined;
  readonly host?: string | null | undefined;
}

export interface SapSidebarTransportSummary {
  readonly trkorr: string;
  readonly status: "D" | "R" | "unknown";
  readonly description: string;
  readonly objectCount: number;
  readonly isPrimary: boolean;
}

export interface SapSidebarBindingSummary {
  readonly workspaceId: string;
  readonly worktreePath: string;
  readonly profileId: string;
  readonly profileLabel: string;
  readonly systemId: string;
  readonly client: string;
  readonly environmentTone: SapEnvironmentTone;
  readonly readOnly: boolean;
  readonly transports: readonly SapSidebarTransportSummary[];
  readonly pendingApprovals: number;
  readonly collisionCount: number;
  readonly collisionTargets: readonly string[];
  readonly lockCount?: number | undefined;
  readonly heldLocks?: readonly string[] | undefined;
}

export type SapBindingsSummaryMap = Readonly<Record<string, SapSidebarBindingSummary>>;

export type SapAtcGateModeSetting = "off" | "warn" | "block";
export type SapAtcGateThresholdSetting = "off" | "p1" | "p2" | "p3";
export type SapAtcGateActionSetting = "warn" | "block";
export type SapAtcGateThreshold = SapAtcGateThresholdSetting;
export type SapAtcGateAction = SapAtcGateActionSetting;
export type SapAbapUnitGateModeSetting = "off" | "warn" | "block";
export type SapAutoGroupModeSetting = "jira_cts" | "jira" | "cts" | "off";
export type SapAutoSettleTriggerSetting = "off" | "after_test" | "after_prod";
export type SapAutoSettleActionSetting = "settle" | "settle_archive";
export type SapConcurrentEditModeSetting = "pause_warn" | "warn_only" | "off";
export type SapDiffDefaultLayoutSetting = "unified" | "split";
export type SapSe16DefaultRowLimitSetting = 50 | 100 | 200 | 500;

export interface SapWorkflowSettings {
  readonly atcGateMode: SapAtcGateModeSetting;
  readonly atcGateThreshold: SapAtcGateThresholdSetting;
  readonly atcGateAction: SapAtcGateActionSetting;
  readonly atcCheckVariant: string;
  readonly architectureRulesEnabled: boolean;
  readonly architectureRulesPath: string;
  readonly abapUnitGateMode: SapAbapUnitGateModeSetting;
  readonly autoGroupEnabled: boolean;
  readonly autoGroupMode: SapAutoGroupModeSetting;
  readonly autoSettleTrigger: SapAutoSettleTriggerSetting;
  readonly autoSettleAction: SapAutoSettleActionSetting;
  readonly agentSyncEnabled: boolean;
  readonly concurrentEditMode: SapConcurrentEditModeSetting;
}

export interface SapUiPreferences {
  readonly diffLayout: SapDiffDefaultLayoutSetting;
  readonly se16RowLimit: SapSe16DefaultRowLimitSetting;
  readonly collapsePublicationSteps: boolean;
}

export interface SapProjectSettings {
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly isSapRepository: boolean;
  readonly defaultProfileId: string | null;
  readonly autoAttachWorktrees: boolean;
  readonly workflow?: SapWorkflowSettings | undefined;
  readonly ui?: SapUiPreferences | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly updatedAt: string | null;
}

export interface SapProjectSettingsGetParams {
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
}

export interface SapProjectSettingsSetParams {
  readonly projectId?: string | undefined;
  readonly workspaceRoot?: string | undefined;
  readonly isSapRepository: boolean;
  readonly defaultProfileId?: string | null | undefined;
  readonly autoAttachWorktrees: boolean;
  readonly workflow?: Partial<SapWorkflowSettings> | undefined;
  readonly ui?: Partial<SapUiPreferences> | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
}

export type SapDiagnosticsHostMode = "desktop" | "web" | "server";

export type SapDiagnosticsSecretBackend =
  | "keychain"
  | "safeStorage"
  | "1password"
  | "file-0600"
  | "none";

export type SapDiagnosticsEnvironment = "DEV" | "TEST" | "PRD";

export interface SapDiagnosticsCollectRequest {
  /** Number of recent error entries to include (clamped to 1..10, default 5). */
  readonly errorLimit?: number | undefined;
}

export interface SapDiagnosticsErrorEntry {
  /** UTC ISO timestamp, or `null` when the source record had no parseable time. */
  readonly timestamp: string | null;
  readonly kind: string;
  readonly code: string | null;
  /** Sanitized and truncated summary, never raw SAP output. */
  readonly message: string;
}

/** Anonymized, allowlisted diagnostics for bug reports (no paths, hosts, SIDs, clients, logins). */
export interface SapDiagnosticsCollectResult {
  readonly generatedAt: string;
  readonly app: {
    readonly appVersion: string | null;
    readonly adapterVersion: string;
    readonly hostMode: SapDiagnosticsHostMode;
  };
  readonly os: {
    readonly platform: string;
    readonly release: string;
    readonly arch: string;
  };
  readonly runtime: { readonly node: string };
  readonly sidecar: { readonly available: boolean; readonly version: string | null };
  readonly secrets: { readonly backend: SapDiagnosticsSecretBackend; readonly protected: boolean };
  readonly profiles: {
    readonly available: boolean;
    readonly total: number;
    readonly byEnvironment: Readonly<Record<SapDiagnosticsEnvironment, number>>;
  };
  readonly recentErrors: readonly SapDiagnosticsErrorEntry[];
  readonly markdown: string;
}

export type SapAdeEventTopic = SapAdePushTopic;

export type SapAdeWsServerFrame =
  | { readonly type: "ready"; readonly canOperate: boolean; readonly timestamp: number }
  | { readonly type: "ping"; readonly timestamp: number }
  | {
      readonly type: "event";
      readonly topic: SapAdePushTopic;
      readonly payload: Record<string, unknown>;
      readonly timestamp: number;
    };

export const SAP_ADE_RPC_BODY_MAX_BYTES = 2 * 1024 * 1024;
export const SAP_ADE_WS_PING_INTERVAL_MS = 25_000;
