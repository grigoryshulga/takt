// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import type {
  DiffSnapshotPayload,
  InspectorViewDocument,
  JsonObject,
  TableViewDocument,
} from "./models";
import { parseSapBugReportEvent } from "./sapBugReportStore";
import type {
  CoreFailure,
  SapAdeHealthResponse,
  SapAdeRpcErrorCode,
  SapAdeRpcResponse,
  SapAdeWsServerFrame,
  SapCallerContext,
  SapOperationProgressEvent,
  SapRpcMethodMap,
  SapServerEvent,
} from "./sapRpcTypes";

export type { SapCallerSurface, SapContributionId } from "./sapRpcTypes";

export interface SapConnectionConfig {
  readonly environmentId: string;
  /** Empty string for same-origin web/dev proxy, or an explicit "https://host:port". */
  readonly httpBaseUrl: string;
  /** Bearer or DPoP headers for remote environments; omit for cookie authentication. */
  readonly getAuthHeaders?:
    | ((request: {
        readonly method: "GET" | "POST";
        readonly url: string;
        readonly rejectedAccessToken?: string | undefined;
      }) => Promise<Record<string, string>>)
    | undefined;
  /**
   * Returns the complete authenticated WebSocket URL for T3 remote and relay
   * connections (for example `/api/sap-ade/ws?wsTicket=...`). When omitted the
   * client connects to `<httpBaseUrl>/ws/sap-ade`.
   */
  readonly getWsUrl?:
    | ((request: {
        readonly environmentId: string;
        readonly httpBaseUrl: string;
      }) => string | Promise<string>)
    | undefined;
  /** Ticket query parameters appended to every HTTP and WebSocket URL. */
  readonly query?: Readonly<Record<string, string>> | undefined;
  /** Overrides the cookie/omit credentials choice for DeviceHub ticket auth. */
  readonly credentials?: RequestCredentials | undefined;
  /** Active GUI-focused workspace id used for ADR-0003 focus revalidation. */
  readonly getFocusedWorkspaceId?: (() => string | null) | undefined;
  /** Active GUI-focused thread id used for server-side thread context resolution. */
  readonly getFocusedThreadId?: (() => string | null) | undefined;
}

export interface SapRequestOptions {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly caller?: SapCallerContext | undefined;
}

export interface SapWebSocketLike {
  close(): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}

export interface SapApiClientDeps {
  readonly fetch?: typeof fetch | undefined;
  readonly createWebSocket?: ((url: string) => SapWebSocketLike) | undefined;
  readonly scheduleReconnect?: ((task: () => void, delayMs: number) => () => void) | undefined;
  readonly reconnectDelays?: readonly number[] | undefined;
}

export interface SapApiClient {
  readonly environmentId: string;
  request<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    options?: SapRequestOptions,
  ): Promise<SapRpcMethodMap[M]["output"]>;
  getHealth(options?: SapRequestOptions): Promise<SapAdeHealthResponse>;
  subscribeEvents(
    listener: (event: SapServerEvent) => void,
    options?: {
      readonly onReady?: (info: {
        readonly reconnected: boolean;
        readonly canOperate: boolean;
      }) => void;
    },
  ): () => void;
  settingsSetBugReporting?: (
    params: SapRpcMethodMap["sap.settingsSetBugReporting"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.settingsSetBugReporting"]["output"]>;
  bugReportsList?: (
    params?: SapRpcMethodMap["sap.bugReports.list"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.bugReports.list"]["output"]>;
  bugReportsGet?: (
    params: SapRpcMethodMap["sap.bugReports.get"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.bugReports.get"]["output"]>;
  bugReportsConfirm?: (
    params: SapRpcMethodMap["sap.bugReports.confirm"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.bugReports.confirm"]["output"]>;
  bugReportsReject?: (
    params: SapRpcMethodMap["sap.bugReports.reject"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.bugReports.reject"]["output"]>;
  bugReportsCheckGlab?: (
    params?: SapRpcMethodMap["sap.bugReports.checkGlab"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.bugReports.checkGlab"]["output"]>;
  jobsList?: (
    params?: SapRpcMethodMap["sap.jobs.list"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.jobs.list"]["output"]>;
  prList?: (
    params?: SapRpcMethodMap["sap.pr.list"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.list"]["output"]>;
  prGet?: (
    params: SapRpcMethodMap["sap.pr.get"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.get"]["output"]>;
  prActivity?: (
    params: SapRpcMethodMap["sap.pr.activity"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.activity"]["output"]>;
  prDiff?: (
    params: SapRpcMethodMap["sap.pr.diff"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.diff"]["output"]>;
  prDiffFileContents?: (
    params: SapRpcMethodMap["sap.pr.diffFileContents"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.diffFileContents"]["output"]>;
  prRecheck?: (
    params: SapRpcMethodMap["sap.pr.recheck"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.recheck"]["output"]>;
  prUpdate?: (
    params: SapRpcMethodMap["sap.pr.update"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.update"]["output"]>;
  prComment?: (
    params: SapRpcMethodMap["sap.pr.comment"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.comment"]["output"]>;
  prSubmitReview?: (
    params: SapRpcMethodMap["sap.pr.submitReview"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.submitReview"]["output"]>;
  prReplyThread?: (
    params: SapRpcMethodMap["sap.pr.replyThread"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.replyThread"]["output"]>;
  prResolveThread?: (
    params: SapRpcMethodMap["sap.pr.resolveThread"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.resolveThread"]["output"]>;
  prClose?: (
    params: SapRpcMethodMap["sap.pr.close"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.close"]["output"]>;
  /** Unmount-safe: ignores any caller AbortSignal so background merge survives tab unmount. */
  prMerge?: (
    params: SapRpcMethodMap["sap.pr.merge"]["input"],
    options?: Omit<SapRequestOptions, "signal">,
  ) => Promise<SapRpcMethodMap["sap.pr.merge"]["output"]>;
  prReconcile?: (
    params: SapRpcMethodMap["sap.pr.reconcile"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.reconcile"]["output"]>;
  /** Unmount-safe: ignores any caller AbortSignal so background resume survives tab unmount. */
  prResumeMerge?: (
    params: SapRpcMethodMap["sap.pr.resumeMerge"]["input"],
    options?: Omit<SapRequestOptions, "signal">,
  ) => Promise<SapRpcMethodMap["sap.pr.resumeMerge"]["output"]>;
  prAcceptSapState?: (
    params: SapRpcMethodMap["sap.pr.acceptSapState"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.acceptSapState"]["output"]>;
  prSyncBaseline?: (
    params: SapRpcMethodMap["sap.pr.syncBaseline"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.pr.syncBaseline"]["output"]>;
  settingsSetPrWritingStyle?: (
    params: SapRpcMethodMap["sap.settingsSetPrWritingStyle"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.settingsSetPrWritingStyle"]["output"]>;
  bindingGet?: (
    params: SapRpcMethodMap["sap.binding.get"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.binding.get"]["output"]>;
  bindingSet?: (
    params: SapRpcMethodMap["sap.binding.set"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.binding.set"]["output"]>;
  bindingAssignOwner?: (
    params: SapRpcMethodMap["sap.binding.assignOwner"]["input"],
    options?: SapRequestOptions,
  ) => Promise<SapRpcMethodMap["sap.binding.assignOwner"]["output"]>;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- the UI client is plain TypeScript without an Effect failure channel.
export class SapRpcError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly requiredScope: string | undefined;
  readonly reviewState: "stale" | "unknown" | undefined;
  readonly failure: CoreFailure | undefined;
  readonly details: JsonObject | undefined;
  /**
   * True only when the server deterministically rejected the call before
   * dispatching a SAP write. A lost socket or 5xx response must stay false so
   * the UI can enter the uncertain/reconcile state instead of retrying.
   */
  readonly deterministicRejection: boolean;

  constructor(input: {
    readonly message: string;
    readonly code?: string | undefined;
    readonly httpStatus: number;
    readonly requiredScope?: string | undefined;
    readonly reviewState?: "stale" | "unknown" | undefined;
    readonly failure?: CoreFailure | undefined;
    readonly details?: JsonObject | undefined;
    readonly deterministicRejection: boolean;
  }) {
    super(input.message);
    this.name = "SapRpcError";
    this.code = input.code ?? "worker_error";
    this.httpStatus = input.httpStatus;
    this.requiredScope = input.requiredScope;
    this.reviewState = input.reviewState;
    this.failure = input.failure;
    this.details = input.details;
    this.deterministicRejection = input.deterministicRejection;
  }
}

const DEFAULT_TIMEOUT_MS = 45_000;
export const SAP_SETTINGS_CACHE_TTL_MS = 3_000;
const CONFIRM_TIMEOUT_MIN_MS = 180_000;
const CONFIRM_TIMEOUT_PER_STEP_MS = 90_000;
const CONFIRM_TIMEOUT_MAX_MS = 600_000;
const DEFAULT_RECONNECT_DELAYS = [500, 1_000, 2_000, 5_000, 15_000] as const;

export function confirmOperationTimeoutMs(stepCount?: number | undefined): number {
  const normalizedSteps =
    typeof stepCount === "number" && Number.isFinite(stepCount) && stepCount > 0
      ? Math.ceil(stepCount)
      : 1;
  return Math.min(
    CONFIRM_TIMEOUT_MAX_MS,
    Math.max(CONFIRM_TIMEOUT_MIN_MS, normalizedSteps * CONFIRM_TIMEOUT_PER_STEP_MS),
  );
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

const UNCERTAIN_RPC_CODES = new Set([
  "invalid_json",
  "network_error",
  "timeout",
  "http_error",
  "auth_unavailable",
]);

/** Read-only RPC methods eligible for in-flight singleflight deduplication (never mutations). */
const SINGLEFLIGHT_READ_ONLY_RPC_METHODS: ReadonlySet<string> = new Set([
  "sap.context",
  "sap.binding.get",
  "sap.settings",
  "sap.settingsBranches",
  "sap.creationOptions",
  "sap.attachmentOptions",
  "sap.audit.list",
  "sap.atc.variants",
  "sap.operations.catalog",
  "sap.operations.read",
  "sap.operations.list",
  "sap.operations.recovery.list",
  "sap.operations.recovery.inspect",
  "sap.package.info",
  "sap.policy.status",
  "sap.bridge.status",
  "sap.bugReports.list",
  "sap.bugReports.get",
  "sap.repository.children",
  "sap.repository.search",
  "sap.repository.source",
  "sap.objectDetails",
  "sap.whereUsed",
  "sap.sourceSearch",
  "sap.classOverview",
  "sap.table.data",
  "sap.history.list",
  "sap.publications.history",
  "sap.local.list",
  "sap.local.uncommitted",
  "sap.local.objectChanges",
  "sap.locks.status",
  "sap.collisions",
  "sap.transport",
  "sap.transport.importHistory",
  "sap.transportPackages",
  "sap.transports.inspect",
  "sap.transports.search",
  "sap.transports.trackerScopes",
  "sap.transports.trackerList",
  "sap.transports.trackerGet",
  "sap.dumps.list",
  "sap.dumps.read",
  "sap.workspacePackages",
  "sap.transportOptions",
  "sap.bindings.summary",
  "sap.projectSettings.get",
  "sap.uiContext.get",
  "sap.jobs.list",
  "sap.pr.list",
  "sap.pr.get",
  "sap.pr.activity",
  "sap.pr.diff",
  "sap.pr.diffFileContents",
]);

/** Background merge launch RPCs that return `{ jobId }` quickly and must never be aborted on unmount. */
const UNMOUNT_SAFE_RPC_METHODS: ReadonlySet<string> = new Set([
  "sap.pr.merge",
  "sap.pr.resumeMerge",
]);

/** Settings mutation RPCs that invalidate the client-side `sap.settings` TTL cache on completion. */
const SETTINGS_MUTATION_RPC_METHODS: ReadonlySet<string> = new Set([
  "sap.settings.save",
  "sap.settingsDetach",
  "sap.settingsSetAgentMcp",
  "sap.settingsSaveProfile",
  "sap.settingsArchitectureSave",
  "sap.settingsSaveEnvironment",
  "sap.settingsDeleteEnvironment",
  "sap.settingsDuplicateProfile",
  "sap.settingsDeleteProfile",
  "sap.settingsImport",
  "sap.settingsSetDefault",
  "sap.settingsSetAdapter",
  "sap.settingsSetBugReporting",
  "sap.settingsSetPrWritingStyle",
]);

export function hasSapPrListPayload(
  result:
    | {
        readonly prs?: unknown;
        readonly items?: unknown;
        readonly pullRequests?: unknown;
      }
    | null
    | undefined,
): boolean {
  if (!result) return false;
  return (
    Array.isArray(result.prs) || Array.isArray(result.items) || Array.isArray(result.pullRequests)
  );
}

export function extractSapPrList<T>(
  result:
    | {
        readonly prs?: readonly T[] | undefined;
        readonly items?: readonly T[] | undefined;
        readonly pullRequests?: readonly T[] | undefined;
      }
    | null
    | undefined,
): readonly T[] {
  if (!result) return [];
  if (Array.isArray(result.prs)) return result.prs;
  if (Array.isArray(result.items)) return result.items;
  if (Array.isArray(result.pullRequests)) return result.pullRequests;
  return [];
}

export function extractSapPr<T>(
  result:
    | {
        readonly pr?: T | undefined;
        readonly pullRequest?: T | undefined;
      }
    | null
    | undefined,
): T | null {
  if (!result) return null;
  return result.pr ?? result.pullRequest ?? null;
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "undefined";
  }
  if (typeof (value as { readonly toJSON?: unknown }).toJSON === "function") {
    return stableStringify((value as { toJSON(): unknown }).toJSON());
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const parts: string[] = [];
  for (const key of keys) {
    const entry = record[key];
    if (entry === undefined) continue;
    parts.push(`${JSON.stringify(key)}:${stableStringify(entry)}`);
  }
  return `{${parts.join(",")}}`;
}

interface InFlightSingleflightEntry {
  readonly controller: AbortController;
  waiters: number;
  readonly promise: Promise<unknown>;
}

function parseCoreFailure(value: unknown): CoreFailure | undefined {
  if (!isRecord(value)) return undefined;
  const code = asString(value.code);
  const effect = value.effect;
  const retry = value.retry;
  if (
    !code ||
    (effect !== "none" && effect !== "unknown" && effect !== "partial" && effect !== "confirmed") ||
    (retry !== "none" &&
      retry !== "safe" &&
      retry !== "after_reconcile" &&
      retry !== "after_user_action")
  ) {
    return undefined;
  }
  const phase = asString(value.phase);
  const message = asString(value.message);
  const details = isRecord(value.details) ? (value.details as JsonObject) : undefined;
  return {
    code,
    effect,
    retry,
    ...(phase ? { phase } : {}),
    ...(message ? { message } : {}),
    ...(details ? { details } : {}),
  };
}

function deterministicRejection(
  code: string,
  httpStatus: number,
  reviewState: "stale" | "unknown" | undefined,
  uncertain: boolean | undefined,
  failure?: CoreFailure | undefined,
): boolean {
  if (failure !== undefined && (failure.effect !== "none" || failure.retry === "after_reconcile")) {
    return false;
  }
  if (reviewState === "unknown" || uncertain === true) return false;
  if (UNCERTAIN_RPC_CODES.has(code)) return false;
  if (
    code === "auth_invalid" ||
    code === "insufficient_scope" ||
    code === "not_found" ||
    code === "invalid_params" ||
    code === "not_permitted"
  ) {
    return true;
  }
  if (httpStatus === 0 || httpStatus === 408 || httpStatus >= 500) return false;
  return httpStatus >= 200 && httpStatus < 500;
}

function withQuery(url: string, query: Readonly<Record<string, string>> | undefined): string {
  if (!query) return url;
  const entries = Object.entries(query).filter(([, value]) => value !== "");
  if (entries.length === 0) return url;
  const suffix = new URLSearchParams(entries).toString();
  return `${url}${url.includes("?") ? "&" : "?"}${suffix}`;
}

function normalizeErrorCode(value: unknown): string {
  return typeof value === "string" && value ? value : "rpc_error";
}

function extractDpopAccessToken(headers: Readonly<Record<string, string>>): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== "authorization") continue;
    const match = /^DPoP\s+(\S+)$/i.exec(value.trim());
    if (match?.[1]) return match[1];
  }
  return undefined;
}

function ssrWebSocketFactory(url: string): SapWebSocketLike {
  return new WebSocket(url) as unknown as SapWebSocketLike;
}

function httpToWebSocket(base: string): string {
  return base.replace(/^http/i, "ws");
}

function browserOrigin(): string | undefined {
  if (typeof globalThis.location === "object" && globalThis.location !== null) {
    return globalThis.location.origin;
  }
  return undefined;
}

async function resolveWsUrl(config: SapConnectionConfig): Promise<string> {
  const custom = await config.getWsUrl?.({
    environmentId: config.environmentId,
    httpBaseUrl: config.httpBaseUrl,
  });
  const base = config.httpBaseUrl.replace(/\/+$/, "");
  if (custom) {
    if (custom.startsWith("/")) {
      const origin = base || browserOrigin() || "ws://localhost";
      return withQuery(`${httpToWebSocket(origin)}${custom}`, config.query);
    }
    return withQuery(custom, config.query);
  }
  if (base) return withQuery(`${httpToWebSocket(base)}/ws/sap-ade`, config.query);
  const origin = browserOrigin();
  return origin
    ? withQuery(`${httpToWebSocket(origin)}/ws/sap-ade`, config.query)
    : withQuery("ws://localhost/ws/sap-ade", config.query);
}

function parseServerEvent(frame: SapAdeWsServerFrame): SapServerEvent | null {
  if (frame.type !== "event") return null;
  const payload = frame.payload;
  switch (frame.topic) {
    case "sap.operations.changed": {
      const workspaceId = asString(payload.workspaceId);
      return {
        topic: frame.topic,
        ...(workspaceId ? { workspaceId } : {}),
        ...(payload.removed === true ? { removed: true } : {}),
      };
    }
    case "sap.operations.progress": {
      const workspaceId = asString(payload.workspaceId);
      const planId = asString(payload.planId);
      const kind = payload.kind;
      const phase = payload.phase;
      const state = payload.state;
      const stepIndex = asNumber(payload.stepIndex);
      const totalSteps = asNumber(payload.totalSteps);
      const pct = asNumber(payload.pct);
      if (
        !workspaceId ||
        !planId ||
        (kind !== "operation" && kind !== "batch" && kind !== "method" && kind !== "source") ||
        (phase !== "starting" &&
          phase !== "step_running" &&
          phase !== "step_done" &&
          phase !== "step_failed" &&
          phase !== "step_unknown" &&
          phase !== "settled") ||
        (state !== "submitting" &&
          state !== "confirmed" &&
          state !== "partial_stopped" &&
          state !== "failed_preflight" &&
          state !== "unknown" &&
          state !== "error") ||
        stepIndex === undefined ||
        totalSteps === undefined ||
        pct === undefined
      ) {
        return null;
      }
      const objectName = asString(payload.objectName);
      const objectType = asString(payload.objectType);
      const stepStates = Array.isArray(payload.stepStates)
        ? payload.stepStates.filter(
            (item): item is NonNullable<SapOperationProgressEvent["stepStates"]>[number] =>
              item === "pending" ||
              item === "running" ||
              item === "confirmed" ||
              item === "failed_preflight" ||
              item === "unknown" ||
              item === "unattempted",
          )
        : undefined;
      const task =
        payload.task === null ? null : typeof payload.task === "string" ? payload.task : undefined;
      const errorMessage = asString(payload.errorMessage);
      return {
        topic: frame.topic,
        workspaceId,
        planId,
        kind,
        phase,
        state,
        stepIndex,
        totalSteps,
        pct,
        ...(objectName ? { objectName } : {}),
        ...(objectType ? { objectType } : {}),
        ...(stepStates ? { stepStates } : {}),
        ...(task !== undefined ? { task } : {}),
        ...(errorMessage ? { errorMessage } : {}),
      };
    }
    case "sap.binding.changed": {
      const workspaceId = asString(payload.workspaceId);
      const threadId = asString(payload.threadId);
      const profileId = typeof payload.profileId === "string" ? payload.profileId : undefined;
      const source =
        payload.source === "auto" || payload.source === "manual" ? payload.source : undefined;
      return {
        topic: frame.topic,
        ...(workspaceId ? { workspaceId } : {}),
        ...(threadId ? { threadId } : {}),
        ...(profileId !== undefined ? { profileId } : {}),
        ...(source ? { source } : {}),
      };
    }
    case "sap.settings.changed":
      return { topic: frame.topic };
    case "sap.collision.ownershipChanged": {
      const transition = payload.transition;
      const severity = payload.severity;
      const reason = payload.reason;
      const workspaceId = asString(payload.workspaceId);
      const objectKey = asString(payload.objectKey);
      const objectType = asString(payload.objectType);
      const objectName = asString(payload.objectName);
      const agentSignal = asString(payload.agentSignal);
      if (
        (transition !== "claimed" && transition !== "released") ||
        (severity !== "error" && severity !== "warning" && severity !== "none") ||
        (reason !== "batch_prepared" && reason !== "published" && reason !== "cancelled") ||
        !workspaceId ||
        !objectKey ||
        !objectType ||
        !objectName ||
        !agentSignal
      ) {
        return null;
      }
      const targetThreadId = asString(payload.targetThreadId);
      const methods = Array.isArray(payload.methods)
        ? payload.methods.filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          )
        : undefined;
      const ownerWorkspaceId = asString(payload.ownerWorkspaceId);
      const ownerThreadId = asString(payload.ownerThreadId);
      const ownerWorktreePath = asString(payload.ownerWorktreePath);
      const ownerBatchId = asString(payload.ownerBatchId);
      const ownerDisplayRef = asString(payload.ownerDisplayRef);
      const ownerBranch = asString(payload.ownerBranch);
      const ownerName = asString(payload.ownerName);
      return {
        topic: frame.topic,
        transition,
        severity,
        reason,
        workspaceId,
        objectKey,
        objectType,
        objectName,
        agentSignal,
        ...(targetThreadId ? { targetThreadId } : {}),
        ...(methods && methods.length > 0 ? { methods } : {}),
        ...(ownerWorkspaceId ? { ownerWorkspaceId } : {}),
        ...(ownerThreadId ? { ownerThreadId } : {}),
        ...(ownerWorktreePath ? { ownerWorktreePath } : {}),
        ...(ownerBatchId ? { ownerBatchId } : {}),
        ...(ownerDisplayRef ? { ownerDisplayRef } : {}),
        ...(ownerBranch ? { ownerBranch } : {}),
        ...(ownerName ? { ownerName } : {}),
      };
    }
    case "sap.agent.changed": {
      const workspaceId = asString(payload.workspaceId);
      return workspaceId ? { topic: frame.topic, workspaceId } : null;
    }
    case "sap.audit.changed": {
      const workspaceId = asString(payload.workspaceId);
      const id = asString(payload.id);
      const kind = asString(payload.kind);
      const outcome = asString(payload.outcome);
      return {
        topic: frame.topic,
        ...(workspaceId ? { workspaceId } : {}),
        ...(id ? { id } : {}),
        ...(kind ? { kind } : {}),
        ...(outcome ? { outcome } : {}),
      };
    }
    case "sap.policy.changed": {
      const workspaceId = asString(payload.workspaceId);
      return { topic: frame.topic, ...(workspaceId ? { workspaceId } : {}) };
    }
    case "sap.navigation":
    case "sap.panel.open": {
      const rawPanel = payload.panel;
      const panel = rawPanel === "worktree" ? "sap" : rawPanel;
      if (panel !== "sap" && panel !== "repository" && panel !== "operations") return null;
      const screen = payload.screen;
      const validScreen = screen === "approvals" || screen === "refresh" || screen === "settings";
      const workspaceId = asString(payload.workspaceId);
      return {
        topic: "sap.navigation",
        panel,
        ...(validScreen ? { screen } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      };
    }
    case "sap.view.opened": {
      const workspaceId = asString(payload.workspaceId);
      const viewKind = payload.viewKind;
      if (
        !workspaceId ||
        (viewKind !== "diff" &&
          viewKind !== "inspector" &&
          viewKind !== "table" &&
          viewKind !== "history")
      ) {
        return null;
      }
      const viewId = asString(payload.viewId) ?? "";
      const snapshotPath = asString(payload.snapshotPath);
      const token = asString(payload.token);
      const contentBytes = asNumber(payload.contentBytes);
      const contentDigest = asString(payload.contentDigest);
      const document = payload.document;
      return {
        topic: frame.topic,
        workspaceId,
        viewKind,
        viewId,
        ...(token ? { token } : {}),
        ...(snapshotPath ? { snapshotPath } : {}),
        ...(contentBytes !== undefined ? { contentBytes } : {}),
        ...(contentDigest ? { contentDigest } : {}),
        document: isRecord(document)
          ? (document as unknown as
              | DiffSnapshotPayload
              | InspectorViewDocument
              | TableViewDocument
              | Readonly<Record<string, unknown>>)
          : null,
      };
    }
    case "sap.openLocalFile": {
      const workspaceId = asString(payload.workspaceId);
      const relativePath = asString(payload.relativePath);
      if (!workspaceId || !relativePath) return null;
      const line = asNumber(payload.line);
      return {
        topic: frame.topic,
        workspaceId,
        relativePath,
        ...(line !== undefined ? { line } : {}),
      };
    }
    case "sap.status.changed": {
      const item = isRecord(payload.item) ? payload.item : undefined;
      const workspaceId = asString(payload.workspaceId) ?? asString(item?.workspaceId);
      const id = asString(payload.id);
      const pendingApprovals =
        asNumber(payload.pendingApprovals) ??
        asNumber(item?.pendingApprovals) ??
        asNumber(item?.count) ??
        asNumber(item?.value);
      const activeAgentRequests =
        asNumber(payload.activeAgentRequests) ?? asNumber(item?.activeAgentRequests);
      const unresolvedTransportCreation =
        asNumber(payload.unresolvedTransportCreation) ??
        asNumber(item?.unresolvedTransportCreation);
      const canOperate = payload.canOperate ?? item?.canOperate;
      return {
        topic: frame.topic,
        ...(id ? { id } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(pendingApprovals !== undefined ? { pendingApprovals } : {}),
        ...(activeAgentRequests !== undefined ? { activeAgentRequests } : {}),
        ...(unresolvedTransportCreation !== undefined ? { unresolvedTransportCreation } : {}),
        ...(typeof canOperate === "boolean" ? { canOperate } : {}),
      };
    }
    case "sap.bugReport.pending":
    case "sap.bugReport.updated":
    case "sap.bugReport.submitted": {
      const parsed = parseSapBugReportEvent(frame.topic, payload);
      return parsed ? { topic: frame.topic, ...parsed } : null;
    }
    case "sap.job.changed": {
      if (!isRecord(payload.job)) return null;
      const job =
        payload.job as unknown as SapRpcMethodMap["sap.jobs.list"]["output"]["jobs"][number];
      if (!asString(job.id)) return null;
      const workspaceId = asString(payload.workspaceId) ?? asString(job.workspaceId);
      const prId = asString(payload.prId) ?? asString(job.prId);
      const prNumber = asNumber(payload.prNumber) ?? asNumber(job.prNumber);
      return {
        topic: frame.topic,
        job,
        ...(workspaceId ? { workspaceId } : {}),
        ...(prId ? { prId } : {}),
        ...(prNumber !== undefined ? { prNumber } : {}),
      };
    }
    case "sap.pr.changed": {
      const pr = isRecord(payload.pr)
        ? (payload.pr as unknown as SapRpcMethodMap["sap.pr.get"]["output"]["pr"])
        : undefined;
      const prId = asString(payload.prId) ?? asString(pr?.id);
      if (!prId) return null;
      const prNumber = asNumber(payload.prNumber) ?? asNumber(pr?.number);
      const workspaceId = asString(payload.workspaceId) ?? asString(pr?.workspaceId);
      const state = asString(payload.state) ?? asString(pr?.state);
      const reason = asString(payload.reason);
      return {
        topic: frame.topic,
        prId,
        ...(pr ? { pr } : {}),
        ...(prNumber !== undefined ? { prNumber } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(state
          ? { state: state as SapRpcMethodMap["sap.pr.get"]["output"]["pr"]["state"] }
          : {}),
        ...(reason ? { reason } : {}),
      };
    }
    case "sap.pr.mergeProgress": {
      const jobId = asString(payload.jobId);
      const prId = asString(payload.prId);
      const state = asString(payload.state);
      const progress = isRecord(payload.progress) ? payload.progress : null;
      if (!jobId || !prId || !state || !progress) return null;
      const phase = asString(progress.phase) ?? "executing";
      const completedSteps = asNumber(progress.completedSteps) ?? 0;
      const totalSteps = asNumber(progress.totalSteps) ?? 0;
      const label = asString(progress.label) ?? "";
      const pct = asNumber(progress.pct) ?? 0;
      const prNumber = asNumber(payload.prNumber);
      const workspaceId = asString(payload.workspaceId);
      const stepStates = Array.isArray(progress.stepStates)
        ? progress.stepStates.filter((item): item is string => typeof item === "string")
        : undefined;
      return {
        topic: frame.topic,
        jobId,
        prId,
        state: state as SapRpcMethodMap["sap.jobs.list"]["output"]["jobs"][number]["state"],
        progress: {
          phase,
          completedSteps,
          totalSteps,
          label,
          pct,
          ...(stepStates ? { stepStates } : {}),
        },
        ...(prNumber !== undefined ? { prNumber } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      };
    }
    case "sap.pr.reviewSubmitted": {
      const prId = asString(payload.prId);
      if (!prId || !isRecord(payload.review)) return null;
      const review =
        payload.review as unknown as SapRpcMethodMap["sap.pr.submitReview"]["output"]["review"];
      if (!asString(review.verdict)) return null;
      const prNumber = asNumber(payload.prNumber);
      const workspaceId = asString(payload.workspaceId);
      return {
        topic: frame.topic,
        prId,
        review,
        ...(prNumber !== undefined ? { prNumber } : {}),
        ...(workspaceId ? { workspaceId } : {}),
      };
    }
    case "sap.notification": {
      const message = asString(payload.message) ?? asString(payload.body);
      if (!message) return null;
      const workspaceId = asString(payload.workspaceId);
      const title = asString(payload.title);
      const tone = payload.tone;
      const validTone =
        tone === "info" || tone === "success" || tone === "warning" || tone === "error";
      return {
        topic: frame.topic,
        message,
        ...(workspaceId ? { workspaceId } : {}),
        ...(title ? { title } : {}),
        ...(validTone ? { tone } : {}),
      };
    }
    default:
      return null;
  }
}

export function createSapApiClient(
  config: SapConnectionConfig,
  deps: SapApiClientDeps = {},
): SapApiClient {
  const base = config.httpBaseUrl.replace(/\/+$/, "");
  const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const createWebSocket = deps.createWebSocket ?? ssrWebSocketFactory;
  const reconnectDelays = deps.reconnectDelays ?? DEFAULT_RECONNECT_DELAYS;
  const scheduleReconnect =
    deps.scheduleReconnect ??
    ((task: () => void, delayMs: number) => {
      const timer = setTimeout(task, delayMs);
      return () => clearTimeout(timer);
    });

  async function authHeaders(
    method: "GET" | "POST",
    url: string,
    rejectedAccessToken?: string,
  ): Promise<Readonly<Record<string, string>>> {
    try {
      return (
        (await config.getAuthHeaders?.({
          method,
          url,
          ...(rejectedAccessToken === undefined ? {} : { rejectedAccessToken }),
        })) ?? {}
      );
    } catch {
      throw new SapRpcError({
        message: "Не удалось получить авторизацию для SAP ADE.",
        code: "auth_unavailable",
        httpStatus: 0,
        deterministicRejection: false,
      });
    }
  }

  async function fetchWithAuthRetry(input: {
    readonly method: "GET" | "POST";
    readonly url: string;
    readonly signal: AbortSignal;
    readonly baseHeaders: Readonly<Record<string, string>>;
    readonly body?: string;
    readonly options?: SapRequestOptions;
  }): Promise<Response> {
    let headers = await authHeaders(input.method, input.url);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const hasExplicitAuth = Object.keys(headers).length > 0;
      let response: Response;
      try {
        response = await fetchImpl(input.url, {
          method: input.method,
          credentials: config.credentials ?? (hasExplicitAuth ? "omit" : "include"),
          headers: {
            ...input.baseHeaders,
            ...headers,
          },
          ...(input.body === undefined ? {} : { body: input.body }),
          signal: input.signal,
        });
      } catch (cause) {
        if (input.options?.signal?.aborted) throw input.options.signal.reason;
        const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
        throw new SapRpcError({
          message: "Соединение с сервером SAP ADE прервано.",
          code: timedOut ? "timeout" : "network_error",
          httpStatus: 0,
          deterministicRejection: false,
        });
      }
      if (response.status === 401 && attempt === 0) {
        const rejectedAccessToken = extractDpopAccessToken(headers);
        if (rejectedAccessToken !== undefined) {
          const refreshed = await authHeaders(input.method, input.url, rejectedAccessToken);
          const refreshedToken = extractDpopAccessToken(refreshed);
          if (refreshedToken !== undefined && refreshedToken !== rejectedAccessToken) {
            headers = refreshed;
            continue;
          }
        }
      }
      return response;
    }
    throw new SapRpcError({
      message: "Соединение с сервером SAP ADE прервано.",
      code: "network_error",
      httpStatus: 0,
      deterministicRejection: false,
    });
  }

  async function getHealth(options?: SapRequestOptions): Promise<SapAdeHealthResponse> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const url = withQuery(`${base}/api/sap-ade/health`, config.query);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;
    const response = await fetchWithAuthRetry({
      method: "GET",
      url,
      signal,
      baseHeaders: { accept: "application/json" },
      ...(options === undefined ? {} : { options }),
    });
    if (!response.ok) {
      throw new SapRpcError({
        message: `Сервер SAP ADE недоступен (HTTP ${response.status}).`,
        code: "http_error",
        httpStatus: response.status,
        deterministicRejection: false,
      });
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new SapRpcError({
        message: "Сервер вернул некорректный ответ проверки состояния.",
        code: "invalid_json",
        httpStatus: response.status,
        deterministicRejection: false,
      });
    }
    if (!isRecord(payload) || payload.ok !== true) {
      throw new SapRpcError({
        message: "Сервер вернул некорректный ответ проверки состояния.",
        code: "invalid_json",
        httpStatus: response.status,
        deterministicRejection: false,
      });
    }
    return payload as unknown as SapAdeHealthResponse;
  }

  const inFlightReadRequests = new Map<string, InFlightSingleflightEntry>();
  const settingsCache = new Map<string, { readonly value: unknown; readonly expiresAt: number }>();
  let settingsCacheEpoch = 0;
  const invalidateSettingsCache = (): void => {
    settingsCacheEpoch += 1;
    settingsCache.clear();
    for (const key of inFlightReadRequests.keys()) {
      if (key.startsWith("sap.settings\0")) {
        inFlightReadRequests.delete(key);
      }
    }
  };

  async function executeRequest<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    effectiveSignal: AbortSignal | undefined,
    timeoutMs: number,
    caller: SapCallerContext,
    callerWorkspaceId: string | undefined,
    callerThreadId: string | undefined,
  ): Promise<SapRpcMethodMap[M]["output"]> {
    const url = withQuery(
      `${base}/api/sap-ade/rpc/${encodeURIComponent(String(method))}`,
      config.query,
    );
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = effectiveSignal
      ? AbortSignal.any([effectiveSignal, timeoutSignal])
      : timeoutSignal;

    const response = await fetchWithAuthRetry({
      method: "POST",
      url,
      signal,
      baseHeaders: {
        "content-type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        params: params ?? {},
        caller: {
          surface: caller.surface,
          contributionId: caller.contributionId,
          ...(callerWorkspaceId ? { workspaceId: callerWorkspaceId } : {}),
          ...(callerThreadId ? { threadId: callerThreadId } : {}),
        },
      }),
      ...(effectiveSignal ? { options: { signal: effectiveSignal } } : {}),
    });

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      throw new SapRpcError({
        message: `Сервер вернул некорректный ответ (HTTP ${response.status}).`,
        code: "invalid_json",
        httpStatus: response.status,
        deterministicRejection: false,
      });
    }

    if (!isRecord(payload)) {
      throw new SapRpcError({
        message: `Сервер вернул некорректный ответ (HTTP ${response.status}).`,
        code: "invalid_json",
        httpStatus: response.status,
        deterministicRejection: false,
      });
    }

    const envelope = payload as unknown as SapAdeRpcResponse<SapRpcMethodMap[M]["output"]>;
    if ("ok" in envelope && envelope.ok === false) {
      const code = normalizeErrorCode(envelope.code);
      const reviewState = envelope.reviewState;
      const uncertain = envelope.uncertain;
      const failure = parseCoreFailure(envelope.failure);
      const details = isRecord(envelope.details) ? (envelope.details as JsonObject) : undefined;
      throw new SapRpcError({
        message: envelope.error || `Операция не выполнена (HTTP ${response.status}).`,
        code,
        httpStatus: response.status,
        ...(envelope.requiredScope ? { requiredScope: envelope.requiredScope } : {}),
        ...(reviewState ? { reviewState } : {}),
        ...(failure ? { failure } : {}),
        ...(details ? { details } : {}),
        deterministicRejection: deterministicRejection(
          code,
          response.status,
          reviewState,
          uncertain,
          failure,
        ),
      });
    }

    if ("ok" in envelope && envelope.ok === true) {
      if (!response.ok) {
        throw new SapRpcError({
          message: `Операция не выполнена (HTTP ${response.status}).`,
          code: "http_error",
          httpStatus: response.status,
          deterministicRejection: false,
        });
      }
      return envelope.data;
    }

    if ("error" in payload && typeof payload.error === "string") {
      const code = normalizeErrorCode(payload.code);
      const rawReviewState = payload.reviewState;
      const reviewState =
        rawReviewState === "stale" || rawReviewState === "unknown" ? rawReviewState : undefined;
      const uncertain = payload.uncertain;
      const failure = parseCoreFailure(payload.failure);
      const details = isRecord(payload.details) ? (payload.details as JsonObject) : undefined;
      throw new SapRpcError({
        message: payload.error,
        code,
        httpStatus: response.status,
        ...(reviewState ? { reviewState } : {}),
        ...(failure ? { failure } : {}),
        ...(details ? { details } : {}),
        deterministicRejection: deterministicRejection(
          code,
          response.status,
          reviewState,
          typeof uncertain === "boolean" ? uncertain : undefined,
          failure,
        ),
      });
    }

    if ("data" in payload) {
      if (!response.ok) {
        throw new SapRpcError({
          message: `Операция не выполнена (HTTP ${response.status}).`,
          code: "http_error",
          httpStatus: response.status,
          deterministicRejection: false,
        });
      }
      return payload.data as SapRpcMethodMap[M]["output"];
    }

    throw new SapRpcError({
      message: `Операция не выполнена (HTTP ${response.status}).`,
      code: "invalid_response",
      httpStatus: response.status,
      deterministicRejection: false,
    });
  }

  async function request<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    options?: SapRequestOptions,
  ): Promise<SapRpcMethodMap[M]["output"]> {
    const methodName = String(method);
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const caller: SapCallerContext = options?.caller ?? {
      surface: "panel",
      contributionId: "sap",
    };
    const isThreadBindingRpc = methodName.startsWith("sap.binding.");
    const focusedWorkspaceId = isThreadBindingRpc ? "" : (config.getFocusedWorkspaceId?.() ?? "");
    const callerWorkspaceId = caller.workspaceId ?? (focusedWorkspaceId || undefined);
    const callerThreadId = isThreadBindingRpc
      ? caller.threadId
      : (caller.threadId ?? (config.getFocusedThreadId?.() || undefined));

    // Background merge/resume launch RPCs must survive tab unmount.
    const callerSignal = UNMOUNT_SAFE_RPC_METHODS.has(methodName) ? undefined : options?.signal;

    if (!SINGLEFLIGHT_READ_ONLY_RPC_METHODS.has(methodName)) {
      try {
        return await executeRequest(
          method,
          params,
          callerSignal,
          timeoutMs,
          caller,
          callerWorkspaceId,
          callerThreadId,
        );
      } finally {
        if (SETTINGS_MUTATION_RPC_METHODS.has(methodName)) {
          invalidateSettingsCache();
        }
      }
    }

    if (callerSignal?.aborted) {
      throw callerSignal.reason;
    }

    const key = `${methodName}\0${stableStringify(params ?? {})}\0${callerWorkspaceId ?? ""}\0${callerThreadId ?? ""}`;
    if (methodName === "sap.settings") {
      const cached = settingsCache.get(key);
      if (cached) {
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side short TTL check for sap.settings client cache
        if (Date.now() < cached.expiresAt) {
          return cached.value as SapRpcMethodMap[M]["output"];
        }
        settingsCache.delete(key);
      }
    }
    let entry = inFlightReadRequests.get(key);
    if (!entry) {
      const controller = new AbortController();
      const requestEpoch = settingsCacheEpoch;
      const promise = executeRequest(
        method,
        params,
        controller.signal,
        timeoutMs,
        caller,
        callerWorkspaceId,
        callerThreadId,
      )
        .then((value) => {
          if (methodName === "sap.settings" && requestEpoch === settingsCacheEpoch) {
            // oxlint-disable-next-line effecttsgo/global-date -- browser-side short TTL expiry for sap.settings client cache
            settingsCache.set(key, { value, expiresAt: Date.now() + SAP_SETTINGS_CACHE_TTL_MS });
          }
          return value;
        })
        .finally(() => {
          if (inFlightReadRequests.get(key) === entry) {
            inFlightReadRequests.delete(key);
          }
        });
      entry = { controller, waiters: 0, promise };
      inFlightReadRequests.set(key, entry);
    }

    const activeEntry = entry;
    activeEntry.waiters += 1;

    if (!callerSignal) {
      return (activeEntry.promise as Promise<SapRpcMethodMap[M]["output"]>).finally(() => {
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      });
    }

    return new Promise<SapRpcMethodMap[M]["output"]>((resolve, reject) => {
      let settled = false;
      const cleanupWaiter = () => {
        callerSignal.removeEventListener("abort", onAbort);
        activeEntry.waiters = Math.max(0, activeEntry.waiters - 1);
      };
      const onAbort = () => {
        if (settled) return;
        settled = true;
        cleanupWaiter();
        if (activeEntry.waiters === 0) {
          if (inFlightReadRequests.get(key) === activeEntry) {
            inFlightReadRequests.delete(key);
          }
          activeEntry.controller.abort(callerSignal.reason);
        }
        reject(callerSignal.reason);
      };
      callerSignal.addEventListener("abort", onAbort, { once: true });
      (activeEntry.promise as Promise<SapRpcMethodMap[M]["output"]>).then(
        (value) => {
          if (settled) return;
          settled = true;
          cleanupWaiter();
          resolve(value);
        },
        (error) => {
          if (settled) return;
          settled = true;
          cleanupWaiter();
          reject(error);
        },
      );
    });
  }

  const eventListeners = new Set<(event: SapServerEvent) => void>();
  const readyListeners = new Set<
    (info: { readonly reconnected: boolean; readonly canOperate: boolean }) => void
  >();
  let eventLifecycle: AbortController | null = null;
  let eventSocket: SapWebSocketLike | null = null;
  let cancelEventReconnect: (() => void) | null = null;
  let eventAttempt = 0;
  let eventConnected = false;

  const emitEvent = (event: SapServerEvent): void => {
    if (event.topic === "sap.settings.changed") {
      invalidateSettingsCache();
    }
    for (const listener of eventListeners) listener(event);
  };

  const stopEventStream = (): void => {
    eventLifecycle?.abort();
    eventLifecycle = null;
    cancelEventReconnect?.();
    cancelEventReconnect = null;
    const current = eventSocket;
    eventSocket = null;
    if (current) {
      current.onopen = null;
      current.onmessage = null;
      current.onclose = null;
      current.onerror = null;
      current.close();
    }
    eventAttempt = 0;
    eventConnected = false;
    invalidateSettingsCache();
  };

  const scheduleNext = (): void => {
    const lifecycle = eventLifecycle;
    if (!lifecycle || lifecycle.signal.aborted) return;
    cancelEventReconnect?.();
    cancelEventReconnect = null;
    const delay = reconnectDelays[Math.min(eventAttempt, reconnectDelays.length - 1)] ?? 15_000;
    eventAttempt += 1;
    cancelEventReconnect = scheduleReconnect(() => {
      cancelEventReconnect = null;
      void connectEventStream();
    }, delay);
  };

  const handleFrame = (data: unknown): void => {
    if (typeof data !== "string") return;
    let frame: SapAdeWsServerFrame;
    try {
      frame = JSON.parse(data) as SapAdeWsServerFrame;
    } catch {
      return;
    }
    if (!isRecord(frame)) return;
    if (frame.type === "ping") return;
    if (frame.type === "ready") {
      eventAttempt = 0;
      const reconnected = eventConnected;
      if (reconnected) {
        invalidateSettingsCache();
        emitEvent({ topic: "sap.binding.changed" });
        emitEvent({ topic: "sap.operations.changed" });
      }
      eventConnected = true;
      for (const onReady of readyListeners) {
        onReady({ reconnected, canOperate: frame.canOperate === true });
      }
      return;
    }
    if (frame.type !== "event") return;
    const event = parseServerEvent(frame);
    if (event) emitEvent(event);
  };

  const connectEventStream = async (): Promise<void> => {
    const lifecycle = eventLifecycle;
    if (!lifecycle || lifecycle.signal.aborted) return;
    let url: string;
    try {
      url = await resolveWsUrl(config);
    } catch {
      scheduleNext();
      return;
    }
    if (lifecycle !== eventLifecycle || lifecycle.signal.aborted) return;
    let next: SapWebSocketLike;
    try {
      next = createWebSocket(url);
    } catch {
      scheduleNext();
      return;
    }
    if (lifecycle !== eventLifecycle || lifecycle.signal.aborted) {
      next.close();
      return;
    }
    eventSocket = next;
    next.onmessage = (event) => handleFrame(event.data);
    next.onopen = null;
    next.onerror = () => next.close();
    next.onclose = () => {
      if (eventSocket === next) eventSocket = null;
      if (lifecycle !== eventLifecycle || lifecycle.signal.aborted) return;
      scheduleNext();
    };
  };

  const startEventStream = (): void => {
    if (eventLifecycle) return;
    eventLifecycle = new AbortController();
    eventAttempt = 0;
    eventConnected = false;
    void connectEventStream();
  };

  function subscribeEvents(
    listener: (event: SapServerEvent) => void,
    options?: {
      readonly onReady?: (info: {
        readonly reconnected: boolean;
        readonly canOperate: boolean;
      }) => void;
    },
  ): () => void {
    eventListeners.add(listener);
    if (options?.onReady) readyListeners.add(options.onReady);
    startEventStream();
    return () => {
      eventListeners.delete(listener);
      if (options?.onReady) readyListeners.delete(options.onReady);
      if (eventListeners.size === 0) stopEventStream();
    };
  }

  return {
    environmentId: config.environmentId,
    request,
    getHealth,
    subscribeEvents,
    settingsSetBugReporting: (params, options) =>
      request("sap.settingsSetBugReporting", params, options),
    bugReportsList: (params = {}, options) => request("sap.bugReports.list", params, options),
    bugReportsGet: (params, options) => request("sap.bugReports.get", params, options),
    bugReportsConfirm: (params, options) => request("sap.bugReports.confirm", params, options),
    bugReportsReject: (params, options) => request("sap.bugReports.reject", params, options),
    bugReportsCheckGlab: (params = {}, options) =>
      request("sap.bugReports.checkGlab", params, options),
    jobsList: (params = {}, options) => request("sap.jobs.list", params, options),
    prList: (params = {}, options) => request("sap.pr.list", params, options),
    prGet: (params, options) => request("sap.pr.get", params, options),
    prActivity: (params, options) => request("sap.pr.activity", params, options),
    prDiff: (params, options) => request("sap.pr.diff", params, options),
    prDiffFileContents: (params, options) => request("sap.pr.diffFileContents", params, options),
    prRecheck: (params, options) => request("sap.pr.recheck", params, options),
    prUpdate: (params, options) => request("sap.pr.update", params, options),
    prComment: (params, options) => request("sap.pr.comment", params, options),
    prSubmitReview: (params, options) => request("sap.pr.submitReview", params, options),
    prReplyThread: (params, options) => request("sap.pr.replyThread", params, options),
    prResolveThread: (params, options) => request("sap.pr.resolveThread", params, options),
    prClose: (params, options) => request("sap.pr.close", params, options),
    prMerge: (params, options) => request("sap.pr.merge", params, options),
    prReconcile: (params, options) => request("sap.pr.reconcile", params, options),
    prResumeMerge: (params, options) => request("sap.pr.resumeMerge", params, options),
    prAcceptSapState: (params, options) => request("sap.pr.acceptSapState", params, options),
    prSyncBaseline: (params, options) => request("sap.pr.syncBaseline", params, options),
    settingsSetPrWritingStyle: (params, options) =>
      request("sap.settingsSetPrWritingStyle", params, options),
    bindingGet: (params, options) => request("sap.binding.get", params, options),
    bindingSet: (params, options) => request("sap.binding.set", params, options),
    bindingAssignOwner: (params, options) => request("sap.binding.assignOwner", params, options),
  };
}

export type SapRpcErrorCode = SapAdeRpcErrorCode;

export async function loadDiffSnapshotPayload(
  client: SapApiClient,
  workspaceId: string,
  ref: {
    readonly path?: string | undefined;
    readonly token?: string | undefined;
    readonly reviewDigest?: string | undefined;
    readonly viewId?: string | undefined;
  },
  options?: SapRequestOptions,
): Promise<DiffSnapshotPayload | null> {
  const token = ref.token ?? ref.path;
  if (!token && !ref.viewId) return null;
  const snapshot = await client.request(
    "sap.diff.readSnapshot",
    {
      workspaceId,
      ...(token ? { token } : {}),
      ...(ref.viewId ? { viewId: ref.viewId } : {}),
    },
    {
      ...options,
      caller: options?.caller ?? {
        surface: "editor",
        contributionId: "sap-diff",
        workspaceId,
      },
    },
  );
  const doc = isRecord(snapshot.document)
    ? (snapshot.document as unknown as Partial<DiffSnapshotPayload>)
    : undefined;
  return {
    version: 1,
    files: Array.isArray(doc?.files) ? doc.files : [],
    warnings: Array.isArray(doc?.warnings) ? doc.warnings : [],
    ...doc,
    rawText: snapshot.rawText,
    ...(snapshot.contentBytes !== undefined ? { contentBytes: snapshot.contentBytes } : {}),
    ...(snapshot.contentDigest ? { contentDigest: snapshot.contentDigest } : {}),
    ...(ref.token ? { token: ref.token } : {}),
    ...(ref.reviewDigest ? { reviewDigest: ref.reviewDigest } : {}),
    ...(ref.path && !doc?.path ? { path: ref.path } : {}),
  };
}
