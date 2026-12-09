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

/** POST /api/sap-ade/rpc/:method response body (mirrors worker/main.mjs handle() envelope). */
export type SapAdeRpcResponse<T = unknown> =
  | { readonly ok: true; readonly data: T }
  | {
      readonly ok: false;
      readonly code: "auth_invalid" | "insufficient_scope" | "not_found" | "rpc_error";
      readonly error: string;
      readonly requiredScope?: string | undefined;
      /** Set when a stateful diff/review RPC could not prove the SAP outcome. */
      readonly reviewState?: "stale" | "unknown" | undefined;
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

export type SapAdePushTopic =
  | "sap.operations.changed"
  | "sap.operations.progress"
  | "sap.binding.changed"
  | "sap.agent.changed"
  | "sap.audit.changed"
  | "sap.policy.changed"
  | "sap.settings.changed"
  | "sap.navigation"
  | "sap.view.opened"
  | "sap.openLocalFile"
  | "sap.status.changed"
  | "sap.notification"
  | "sap.panel.open";

export type SapEnvironmentTone = "dev" | "qas" | "prd";

export interface SapAdeThreadIssueSummary {
  readonly tracker: string;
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

export interface SapSidebarReceiptSummary {
  readonly confirmedAt: string;
  readonly jiraKey?: string | null | undefined;
  readonly transport?: string | null | undefined;
  readonly objectCount?: number | undefined;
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
  readonly lastReceiptSummary: SapSidebarReceiptSummary | null;
}

export type SapBindingsSummaryMap = Readonly<Record<string, SapSidebarBindingSummary>>;

export interface SapTaskClosePostToJiraParams {
  readonly workspaceId: string;
  readonly threadId?: string | undefined;
  readonly jiraKey: string;
  readonly markdown: string;
  readonly confirmed: true;
}

export interface SapTaskClosePostToJiraResult {
  readonly posted: true;
  readonly jiraKey: string;
  readonly commentId?: string | undefined;
  readonly url?: string | null | undefined;
}

export interface SapProjectSettings {
  readonly projectId: string | null;
  readonly workspaceRoot: string | null;
  readonly isSapRepository: boolean;
  readonly defaultProfileId: string | null;
  readonly autoAttachWorktrees: boolean;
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
