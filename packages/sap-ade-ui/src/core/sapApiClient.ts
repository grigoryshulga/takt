import type { DiffSnapshotPayload, InspectorViewDocument, TableViewDocument } from "./models";
import type {
  SapAdeHealthResponse,
  SapAdeRpcErrorCode,
  SapAdeRpcResponse,
  SapAdeWsServerFrame,
  SapCallerContext,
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
  /** Active GUI-focused workspace id used for ADR-0003 focus revalidation. */
  readonly getFocusedWorkspaceId?: (() => string | null) | undefined;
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
  subscribeEvents(listener: (event: SapServerEvent) => void): () => void;
}

// @effect-diagnostics-next-line extendsNativeError:off - the UI client is plain TypeScript without an Effect failure channel.
export class SapRpcError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly requiredScope: string | undefined;
  readonly reviewState: "stale" | "unknown" | undefined;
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
    readonly deterministicRejection: boolean;
  }) {
    super(input.message);
    this.name = "SapRpcError";
    this.code = input.code ?? "worker_error";
    this.httpStatus = input.httpStatus;
    this.requiredScope = input.requiredScope;
    this.reviewState = input.reviewState;
    this.deterministicRejection = input.deterministicRejection;
  }
}

const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_RECONNECT_DELAYS = [500, 1_000, 2_000, 5_000, 15_000] as const;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function deterministicRejection(
  code: string,
  httpStatus: number,
  reviewState: "stale" | "unknown" | undefined,
): boolean {
  if (reviewState === "unknown") return false;
  if (
    code === "auth_invalid" ||
    code === "insufficient_scope" ||
    code === "not_found" ||
    code === "invalid_params" ||
    code === "not_permitted"
  ) {
    return true;
  }
  return httpStatus >= 400 && httpStatus < 500;
}

function normalizeErrorCode(value: unknown): string {
  return typeof value === "string" && value ? value : "rpc_error";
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
      return `${httpToWebSocket(origin)}${custom}`;
    }
    return custom;
  }
  if (base) return `${httpToWebSocket(base)}/ws/sap-ade`;
  const origin = browserOrigin();
  return origin ? `${httpToWebSocket(origin)}/ws/sap-ade` : "ws://localhost/ws/sap-ade";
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
    case "sap.binding.changed": {
      const workspaceId = asString(payload.workspaceId);
      return { topic: frame.topic, ...(workspaceId ? { workspaceId } : {}) };
    }
    case "sap.agent.changed": {
      const workspaceId = asString(payload.workspaceId);
      return workspaceId ? { topic: frame.topic, workspaceId } : null;
    }
    case "sap.navigation": {
      const panel = payload.panel;
      if (panel !== "sap" && panel !== "repository" && panel !== "operations") return null;
      const screen = payload.screen;
      const validScreen =
        screen === "approvals" ||
        screen === "refresh" ||
        screen === "close" ||
        screen === "settings";
      const workspaceId = asString(payload.workspaceId);
      return {
        topic: frame.topic,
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
        (viewKind !== "diff" && viewKind !== "inspector" && viewKind !== "table")
      ) {
        return null;
      }
      const viewId = asString(payload.viewId) ?? "";
      const snapshotPath = asString(payload.snapshotPath);
      const document = payload.document;
      return {
        topic: frame.topic,
        workspaceId,
        viewKind,
        viewId,
        ...(snapshotPath ? { snapshotPath } : {}),
        document: isRecord(document)
          ? (document as unknown as DiffSnapshotPayload | InspectorViewDocument | TableViewDocument)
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
      const workspaceId = asString(payload.workspaceId);
      if (!workspaceId) return null;
      const pendingApprovals = asNumber(payload.pendingApprovals);
      const activeAgentRequests = asNumber(payload.activeAgentRequests);
      const unresolvedTransportCreation = asNumber(payload.unresolvedTransportCreation);
      const canOperate = payload.canOperate;
      return {
        topic: frame.topic,
        workspaceId,
        ...(pendingApprovals !== undefined ? { pendingApprovals } : {}),
        ...(activeAgentRequests !== undefined ? { activeAgentRequests } : {}),
        ...(unresolvedTransportCreation !== undefined ? { unresolvedTransportCreation } : {}),
        ...(typeof canOperate === "boolean" ? { canOperate } : {}),
      };
    }
    case "sap.notification": {
      const message = asString(payload.message);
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
  ): Promise<Readonly<Record<string, string>>> {
    return (await config.getAuthHeaders?.({ method, url })) ?? {};
  }

  async function getHealth(options?: SapRequestOptions): Promise<SapAdeHealthResponse> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const url = `${base}/api/sap-ade/health`;
    const headers = await authHeaders("GET", url);
    const hasExplicitAuth = Object.keys(headers).length > 0;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;
    const focused = config.getFocusedWorkspaceId?.() ?? "";
    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        credentials: hasExplicitAuth ? "omit" : "include",
        headers: {
          accept: "application/json",
          ...(focused ? { "x-sap-ade-focused-workspace": focused } : {}),
          ...headers,
        },
        signal,
      });
    } catch (cause) {
      if (options?.signal?.aborted) throw options.signal.reason;
      throw new SapRpcError({
        message: "Соединение с сервером SAP ADE прервано.",
        code:
          cause instanceof DOMException && cause.name === "TimeoutError"
            ? "timeout"
            : "network_error",
        httpStatus: 0,
        deterministicRejection: false,
      });
    }
    if (!response.ok) {
      throw new SapRpcError({
        message: `Сервер SAP ADE недоступен (HTTP ${response.status}).`,
        code: "http_error",
        httpStatus: response.status,
        deterministicRejection: false,
      });
    }
    const payload: unknown = await response.json();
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

  async function request<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    options?: SapRequestOptions,
  ): Promise<SapRpcMethodMap[M]["output"]> {
    const timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const url = `${base}/api/sap-ade/rpc/${encodeURIComponent(String(method))}`;
    const headers = await authHeaders("POST", url);
    const hasExplicitAuth = Object.keys(headers).length > 0;
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options?.signal
      ? AbortSignal.any([options.signal, timeoutSignal])
      : timeoutSignal;
    const caller: SapCallerContext = options?.caller ?? {
      surface: "panel",
      contributionId: "sap",
    };
    const focused = config.getFocusedWorkspaceId?.() ?? "";

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        credentials: hasExplicitAuth ? "omit" : "include",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "x-sap-ade-surface": caller.surface,
          "x-sap-ade-contribution": caller.contributionId,
          ...(focused ? { "x-sap-ade-focused-workspace": focused } : {}),
          ...headers,
        },
        body: JSON.stringify({
          params: params ?? {},
          caller: {
            surface: caller.surface,
            contributionId: caller.contributionId,
            ...(caller.workspaceId ? { workspaceId: caller.workspaceId } : {}),
            ...(caller.threadId ? { threadId: caller.threadId } : {}),
          },
        }),
        signal,
      });
    } catch (cause) {
      if (options?.signal?.aborted) throw options.signal.reason;
      const timedOut = cause instanceof DOMException && cause.name === "TimeoutError";
      throw new SapRpcError({
        message: "Соединение с сервером SAP ADE прервано.",
        code: timedOut ? "timeout" : "network_error",
        httpStatus: 0,
        deterministicRejection: false,
      });
    }

    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      throw new SapRpcError({
        message: `Сервер вернул некорректный ответ (HTTP ${response.status}).`,
        code: "invalid_json",
        httpStatus: response.status,
        deterministicRejection: deterministicRejection("invalid_json", response.status, undefined),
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
      throw new SapRpcError({
        message: envelope.error || `Операция не выполнена (HTTP ${response.status}).`,
        code,
        httpStatus: response.status,
        ...(envelope.requiredScope ? { requiredScope: envelope.requiredScope } : {}),
        ...(reviewState ? { reviewState } : {}),
        deterministicRejection: deterministicRejection(code, response.status, reviewState),
      });
    }

    if ("ok" in envelope && envelope.ok === true) {
      return envelope.data;
    }

    if ("error" in payload && typeof payload.error === "string") {
      const code = normalizeErrorCode(payload.code);
      const rawReviewState = payload.reviewState;
      const reviewState =
        rawReviewState === "stale" || rawReviewState === "unknown" ? rawReviewState : undefined;
      throw new SapRpcError({
        message: payload.error,
        code,
        httpStatus: response.status,
        ...(reviewState ? { reviewState } : {}),
        deterministicRejection: deterministicRejection(code, response.status, reviewState),
      });
    }

    if ("data" in payload) {
      return payload.data as SapRpcMethodMap[M]["output"];
    }

    throw new SapRpcError({
      message: `Операция не выполнена (HTTP ${response.status}).`,
      code: "invalid_response",
      httpStatus: response.status,
      deterministicRejection: response.status >= 400 && response.status < 500,
    });
  }

  function subscribeEvents(listener: (event: SapServerEvent) => void): () => void {
    const lifecycle = new AbortController();
    let socket: SapWebSocketLike | null = null;
    let cancelReconnect: (() => void) | null = null;
    let attempt = 0;
    let hasConnected = false;
    let disposed = false;

    const scheduleNext = () => {
      if (disposed || lifecycle.signal.aborted) return;
      const delay = reconnectDelays[Math.min(attempt, reconnectDelays.length - 1)] ?? 15_000;
      attempt += 1;
      cancelReconnect = scheduleReconnect(() => {
        cancelReconnect = null;
        void connect();
      }, delay);
    };

    const handleFrame = (data: unknown) => {
      if (disposed || typeof data !== "string") return;
      let frame: SapAdeWsServerFrame;
      try {
        frame = JSON.parse(data) as SapAdeWsServerFrame;
      } catch {
        return;
      }
      if (!isRecord(frame)) return;
      if (frame.type === "ping") return;
      if (frame.type === "ready") {
        attempt = 0;
        if (hasConnected) {
          listener({ topic: "sap.binding.changed" });
          listener({ topic: "sap.operations.changed" });
        }
        hasConnected = true;
        return;
      }
      if (frame.type !== "event") return;
      const event = parseServerEvent(frame);
      if (event) listener(event);
    };

    const connect = async () => {
      if (disposed || lifecycle.signal.aborted) return;
      let url: string;
      try {
        url = await resolveWsUrl(config);
      } catch {
        scheduleNext();
        return;
      }
      if (disposed || lifecycle.signal.aborted) return;
      let next: SapWebSocketLike;
      try {
        next = createWebSocket(url);
      } catch {
        scheduleNext();
        return;
      }
      socket = next;
      next.onmessage = (event) => handleFrame(event.data);
      next.onopen = null;
      next.onerror = () => next.close();
      next.onclose = () => {
        if (socket === next) socket = null;
        if (disposed || lifecycle.signal.aborted) return;
        scheduleNext();
      };
    };

    void connect();

    return () => {
      disposed = true;
      lifecycle.abort();
      cancelReconnect?.();
      cancelReconnect = null;
      const current = socket;
      socket = null;
      if (current) {
        current.onopen = null;
        current.onmessage = null;
        current.onclose = null;
        current.onerror = null;
        current.close();
      }
    };
  }

  return {
    environmentId: config.environmentId,
    request,
    getHealth,
    subscribeEvents,
  };
}

export type SapRpcErrorCode = SapAdeRpcErrorCode;
