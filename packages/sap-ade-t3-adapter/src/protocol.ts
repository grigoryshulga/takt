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
  | "sap.navigation"
  | "sap.view.opened"
  | "sap.openLocalFile"
  | "sap.status.changed"
  | "sap.notification";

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
