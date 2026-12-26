// oxlint-disable effecttsgo/global-timers -- browser renderer timers outside Effect.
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
export type SapRpcErrorCode = SapAdeRpcErrorCode;

export interface SapConnectionConfig {
  readonly environmentId: string;
  readonly httpBaseUrl: string;
  readonly getAuthHeaders?:
    | ((req: {
        readonly method: "GET" | "POST";
        readonly url: string;
        readonly rejectedAccessToken?: string | undefined;
      }) => Promise<Record<string, string>>)
    | undefined;
  readonly getWsUrl?:
    | ((req: {
        readonly environmentId: string;
        readonly httpBaseUrl: string;
      }) => string | Promise<string>)
    | undefined;
  readonly query?: Readonly<Record<string, string>> | undefined;
  readonly credentials?: RequestCredentials | undefined;
  readonly getFocusedWorkspaceId?: (() => string | null) | undefined;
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

const ALIASES = {
  bugReportsConfirm: "sap.bugReports.confirm",
  bugReportsReject: "sap.bugReports.reject",
  prActivity: "sap.pr.activity",
  prDiff: "sap.pr.diff",
  prDiffFileContents: "sap.pr.diffFileContents",
  prRecheck: "sap.pr.recheck",
  prUpdate: "sap.pr.update",
  prComment: "sap.pr.comment",
  prSubmitReview: "sap.pr.submitReview",
  prReplyThread: "sap.pr.replyThread",
  prResolveThread: "sap.pr.resolveThread",
  prClose: "sap.pr.close",
  prMerge: "sap.pr.merge",
  prReconcile: "sap.pr.reconcile",
  prResumeMerge: "sap.pr.resumeMerge",
  prAcceptSapState: "sap.pr.acceptSapState",
  prSyncBaseline: "sap.pr.syncBaseline",
} as const satisfies Record<string, keyof SapRpcMethodMap>;

type RpcFn<M extends keyof SapRpcMethodMap, O = SapRequestOptions> = (
  params: SapRpcMethodMap[M]["input"],
  options?: O,
) => Promise<SapRpcMethodMap[M]["output"]>;
type ClientAliases = {
  readonly [K in keyof typeof ALIASES]?: RpcFn<
    (typeof ALIASES)[K],
    K extends "prMerge" | "prResumeMerge" ? Omit<SapRequestOptions, "signal"> : SapRequestOptions
  >;
};
type ReadyCb = (info: { readonly reconnected: boolean; readonly canOperate: boolean }) => void;

export interface SapApiClient extends ClientAliases {
  readonly environmentId: string;
  request<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    options?: SapRequestOptions,
  ): Promise<SapRpcMethodMap[M]["output"]>;
  getHealth(options?: SapRequestOptions): Promise<SapAdeHealthResponse>;
  subscribeEvents(
    listener: (event: SapServerEvent) => void,
    options?: { readonly onReady?: ReadyCb },
  ): () => void;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- plain TypeScript UI client outside Effect.
export class SapRpcError extends Error {
  readonly code: string;
  readonly httpStatus: number;
  readonly requiredScope: string | undefined;
  readonly reviewState: "stale" | "unknown" | undefined;
  readonly failure: CoreFailure | undefined;
  readonly details: JsonObject | undefined;
  readonly deterministicRejection: boolean;
  constructor(i: {
    readonly message: string;
    readonly code?: string | undefined;
    readonly httpStatus: number;
    readonly requiredScope?: string | undefined;
    readonly reviewState?: "stale" | "unknown" | undefined;
    readonly failure?: CoreFailure | undefined;
    readonly details?: JsonObject | undefined;
    readonly deterministicRejection: boolean;
  }) {
    super(i.message);
    this.name = "SapRpcError";
    this.code = i.code ?? "worker_error";
    this.httpStatus = i.httpStatus;
    this.requiredScope = i.requiredScope;
    this.reviewState = i.reviewState;
    this.failure = i.failure;
    this.details = i.details;
    this.deterministicRejection = i.deterministicRejection;
  }
}

export const SAP_SETTINGS_CACHE_TTL_MS = 3_000;
const DEFAULT_TIMEOUT_MS = 45_000;
const DEFAULT_RECONNECT_DELAYS = [500, 1_000, 2_000, 5_000, 15_000] as const;

export const confirmOperationTimeoutMs = (n?: number): number =>
  Math.min(
    600_000,
    Math.max(
      180_000,
      (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.ceil(n) : 1) * 90_000,
    ),
  );

const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
const num = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) ? v : undefined;
const inList = (v: unknown, w: string): boolean =>
  typeof v === "string" && w.split(" ").includes(v);
const rpcErr = (message: string, code: string, httpStatus = 0) =>
  new SapRpcError({ message, code, httpStatus, deterministicRejection: false });
const compact = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const pickStr = (r: Readonly<Record<string, unknown>>, keys: string) =>
  Object.fromEntries(keys.split(" ").flatMap((k) => (str(r[k]) ? [[k, str(r[k])!]] : [])));

const SINGLEFLIGHT_READS = new Set(
  "sap.context sap.binding.get sap.settings sap.settingsBranches sap.creationOptions sap.attachmentOptions sap.atc.variants sap.operations.read sap.operations.list sap.operations.recovery.inspect sap.package.info sap.bridge.status sap.bugReports.list sap.repository.children sap.repository.search sap.repository.source sap.objectDetails sap.whereUsed sap.sourceSearch sap.classOverview sap.table.data sap.history.list sap.local.list sap.local.objectChanges sap.locks.status sap.collisions sap.transport sap.transport.importHistory sap.transports.inspect sap.transports.search sap.dumps.list sap.dumps.read sap.workspacePackages sap.transportOptions sap.bindings.summary sap.projectSettings.get sap.jobs.list sap.pr.list sap.pr.get sap.pr.activity sap.pr.diff sap.pr.diffFileContents".split(
    " ",
  ),
);
const SETTINGS_MUTATIONS = new Set(
  "sap.settings.save sap.settingsDetach sap.settingsSetAgentMcp sap.settingsSaveProfile sap.settingsSaveEnvironment sap.settingsDeleteEnvironment sap.settingsDuplicateProfile sap.settingsDeleteProfile sap.settingsImport sap.settingsSetDefault sap.settingsSetAdapter sap.settingsSetBugReporting sap.settingsSetPrWritingStyle".split(
    " ",
  ),
);

type PrListLike<T = unknown> =
  | {
      readonly prs?: readonly T[] | undefined;
      readonly items?: readonly T[] | undefined;
      readonly pullRequests?: readonly T[] | undefined;
    }
  | null
  | undefined;
export const hasSapPrListPayload = (r: PrListLike): boolean =>
  Boolean(r && (Array.isArray(r.prs) || Array.isArray(r.items) || Array.isArray(r.pullRequests)));
export const extractSapPrList = <T>(r: PrListLike<T>): readonly T[] =>
  Array.isArray(r?.prs)
    ? r.prs
    : Array.isArray(r?.items)
      ? r.items
      : Array.isArray(r?.pullRequests)
        ? r.pullRequests
        : [];
export const extractSapPr = <T>(
  r: { readonly pr?: T | undefined; readonly pullRequest?: T | undefined } | null | undefined,
): T | null => (r ? (r.pr ?? r.pullRequest ?? null) : null);

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined";
  const toJson = (v as { readonly toJSON?: unknown }).toJSON;
  if (typeof toJson === "function") return stableStringify(toJson.call(v));
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const r = v as Record<string, unknown>;
  return `{${Object.keys(r)
    .sort()
    .flatMap((k) => (r[k] !== undefined ? [`${JSON.stringify(k)}:${stableStringify(r[k])}`] : []))
    .join(",")}}`;
}

function parseCoreFailure(v: unknown): CoreFailure | undefined {
  if (
    !isRec(v) ||
    !str(v.code) ||
    !inList(v.effect, "none unknown partial confirmed") ||
    !inList(v.retry, "none safe after_reconcile after_user_action")
  )
    return undefined;
  return {
    code: str(v.code)!,
    effect: v.effect as CoreFailure["effect"],
    retry: v.retry as CoreFailure["retry"],
    ...pickStr(v, "phase message"),
    ...compact({ details: isRec(v.details) ? (v.details as JsonObject) : undefined }),
  };
}

const isDetReject = (
  code: string,
  status: number,
  rs: "stale" | "unknown" | undefined,
  unc: boolean | undefined,
  f?: CoreFailure,
): boolean =>
  !(f && (f.effect !== "none" || f.retry === "after_reconcile")) &&
  rs !== "unknown" &&
  unc !== true &&
  !inList(code, "invalid_json network_error timeout http_error auth_unavailable") &&
  (inList(code, "auth_invalid insufficient_scope not_found invalid_params not_permitted") ||
    (status >= 200 && status < 500 && status !== 408));

function withQuery(url: string, q?: Readonly<Record<string, string>>): string {
  const e = q ? Object.entries(q).filter(([, v]) => v !== "") : [];
  return e.length
    ? `${url}${url.includes("?") ? "&" : "?"}${new URLSearchParams(e).toString()}`
    : url;
}

const extractDpop = (h: Readonly<Record<string, string>>): string | undefined => {
  for (const [k, v] of Object.entries(h)) {
    if (k.toLowerCase() === "authorization") return /^DPoP\s+(\S+)$/i.exec(v.trim())?.[1];
  }
  return undefined;
};

async function resolveWsUrl(cfg: SapConnectionConfig): Promise<string> {
  const custom = await cfg.getWsUrl?.({
    environmentId: cfg.environmentId,
    httpBaseUrl: cfg.httpBaseUrl,
  });
  const origin =
    cfg.httpBaseUrl.replace(/\/+$/, "") ||
    (typeof globalThis.location === "object" && globalThis.location !== null
      ? globalThis.location.origin
      : "http://localhost");
  const ws = origin.replace(/^http/i, "ws");
  return withQuery(
    custom ? (custom.startsWith("/") ? `${ws}${custom}` : custom) : `${ws}/ws/sap-ade`,
    cfg.query,
  );
}

type EventParser = (p: Readonly<Record<string, unknown>>, topic: string) => SapServerEvent | null;
const EVENT_PARSERS: Readonly<Record<string, EventParser>> = {
  "sap.settings.changed": () => ({ topic: "sap.settings.changed" }),
  "sap.operations.changed": (p) => ({
    topic: "sap.operations.changed",
    ...pickStr(p, "workspaceId"),
    ...(p.removed === true ? { removed: true } : {}),
  }),
  "sap.agent.changed": (p) =>
    str(p.workspaceId) ? { topic: "sap.agent.changed", workspaceId: str(p.workspaceId)! } : null,
  "sap.binding.changed": (p) =>
    ({
      topic: "sap.binding.changed",
      ...pickStr(p, "workspaceId threadId"),
      ...compact({
        profileId: typeof p.profileId === "string" ? p.profileId : undefined,
        source: inList(p.source, "auto manual") ? p.source : undefined,
      }),
    }) as SapServerEvent,
  "sap.navigation": (p) => {
    const panel = p.panel === "worktree" ? "sap" : p.panel;
    return inList(panel, "sap repository operations")
      ? ({
          topic: "sap.navigation",
          panel,
          ...compact({
            screen: inList(p.screen, "approvals refresh settings") ? p.screen : undefined,
          }),
          ...pickStr(p, "workspaceId"),
        } as SapServerEvent)
      : null;
  },
  "sap.openLocalFile": (p) => {
    const r = pickStr(p, "workspaceId relativePath");
    return Object.keys(r).length === 2
      ? ({ topic: "sap.openLocalFile", ...r, ...compact({ line: num(p.line) }) } as SapServerEvent)
      : null;
  },
  "sap.view.opened": (p) =>
    str(p.workspaceId) && inList(p.viewKind, "diff inspector table history")
      ? ({
          topic: "sap.view.opened",
          workspaceId: str(p.workspaceId)!,
          viewKind: p.viewKind,
          viewId: str(p.viewId) ?? "",
          ...pickStr(p, "token snapshotPath contentDigest"),
          ...compact({ contentBytes: num(p.contentBytes) }),
          document: isRec(p.document)
            ? (p.document as unknown as
                | DiffSnapshotPayload
                | InspectorViewDocument
                | TableViewDocument
                | Readonly<Record<string, unknown>>)
            : null,
        } as SapServerEvent)
      : null,
  "sap.status.changed": (p) => {
    const it = isRec(p.item) ? p.item : undefined;
    const canOp = p.canOperate ?? it?.canOperate;
    return {
      topic: "sap.status.changed",
      ...compact({
        id: str(p.id),
        workspaceId: str(p.workspaceId) ?? str(it?.workspaceId),
        pendingApprovals:
          num(p.pendingApprovals) ?? num(it?.pendingApprovals) ?? num(it?.count) ?? num(it?.value),
        activeAgentRequests: num(p.activeAgentRequests) ?? num(it?.activeAgentRequests),
        unresolvedTransportCreation:
          num(p.unresolvedTransportCreation) ?? num(it?.unresolvedTransportCreation),
        canOperate: typeof canOp === "boolean" ? canOp : undefined,
      }),
    };
  },
  "sap.operations.progress": (p) => {
    const [ws, planId, stepIndex, totalSteps, pct] = [
      str(p.workspaceId),
      str(p.planId),
      num(p.stepIndex),
      num(p.totalSteps),
      num(p.pct),
    ];
    if (
      !ws ||
      !planId ||
      stepIndex === undefined ||
      totalSteps === undefined ||
      pct === undefined ||
      !inList(p.kind, "operation batch method source") ||
      !inList(p.phase, "starting step_running step_done step_failed step_unknown settled") ||
      !inList(p.state, "submitting confirmed partial_stopped failed_preflight unknown error")
    )
      return null;
    const stepStates = Array.isArray(p.stepStates)
      ? p.stepStates.filter((s) =>
          inList(s, "pending running confirmed failed_preflight unknown unattempted"),
        )
      : undefined;
    return {
      topic: "sap.operations.progress",
      workspaceId: ws,
      planId,
      kind: p.kind as SapOperationProgressEvent["kind"],
      phase: p.phase as SapOperationProgressEvent["phase"],
      state: p.state as SapOperationProgressEvent["state"],
      stepIndex,
      totalSteps,
      pct,
      ...pickStr(p, "objectName objectType errorMessage"),
      ...compact({
        stepStates,
        task: p.task === null ? null : typeof p.task === "string" ? p.task : undefined,
      }),
    };
  },
  "sap.collision.ownershipChanged": (p) => {
    const req = pickStr(p, "workspaceId objectKey objectType objectName agentSignal");
    if (
      Object.keys(req).length < 5 ||
      !inList(p.transition, "claimed released") ||
      !inList(p.severity, "error warning none") ||
      !inList(p.reason, "batch_prepared published cancelled")
    )
      return null;
    const methods = Array.isArray(p.methods)
      ? p.methods.filter((i): i is string => typeof i === "string" && i.trim().length > 0)
      : undefined;
    return {
      topic: "sap.collision.ownershipChanged",
      transition: p.transition,
      severity: p.severity,
      reason: p.reason,
      ...req,
      ...pickStr(
        p,
        "targetThreadId ownerWorkspaceId ownerThreadId ownerWorktreePath ownerBatchId ownerDisplayRef ownerBranch ownerName",
      ),
      ...compact({ methods: methods?.length ? methods : undefined }),
    } as SapServerEvent;
  },
  "sap.job.changed": (p) => {
    if (!isRec(p.job) || !str(p.job.id)) return null;
    const job = p.job as unknown as SapRpcMethodMap["sap.jobs.list"]["output"]["jobs"][number];
    return {
      topic: "sap.job.changed",
      job,
      ...compact({
        workspaceId: str(p.workspaceId) ?? str(job.workspaceId),
        prId: str(p.prId) ?? str(job.prId),
        prNumber: num(p.prNumber) ?? num(job.prNumber),
      }),
    };
  },
  "sap.pr.changed": (p) => {
    const pr = isRec(p.pr)
      ? (p.pr as unknown as SapRpcMethodMap["sap.pr.get"]["output"]["pr"])
      : undefined;
    const prId = str(p.prId) ?? str(pr?.id);
    return prId
      ? ({
          topic: "sap.pr.changed",
          prId,
          ...compact({
            pr,
            prNumber: num(p.prNumber) ?? num(pr?.number),
            workspaceId: str(p.workspaceId) ?? str(pr?.workspaceId),
            state: str(p.state) ?? str(pr?.state),
            reason: str(p.reason),
          }),
        } as SapServerEvent)
      : null;
  },
  "sap.pr.mergeProgress": (p) => {
    const [jobId, prId, state] = [str(p.jobId), str(p.prId), str(p.state)];
    const prog = isRec(p.progress) ? p.progress : null;
    if (!jobId || !prId || !state || !prog) return null;
    const stepStates = Array.isArray(prog.stepStates)
      ? prog.stepStates.filter((i): i is string => typeof i === "string")
      : undefined;
    return {
      topic: "sap.pr.mergeProgress",
      jobId,
      prId,
      state: state as SapRpcMethodMap["sap.jobs.list"]["output"]["jobs"][number]["state"],
      progress: {
        phase: str(prog.phase) ?? "executing",
        completedSteps: num(prog.completedSteps) ?? 0,
        totalSteps: num(prog.totalSteps) ?? 0,
        label: str(prog.label) ?? "",
        pct: num(prog.pct) ?? 0,
        ...compact({ stepStates }),
      },
      ...compact({ prNumber: num(p.prNumber), workspaceId: str(p.workspaceId) }),
    };
  },
  "sap.pr.reviewSubmitted": (p) => {
    const prId = str(p.prId);
    if (!prId || !isRec(p.review) || !str(p.review.verdict)) return null;
    return {
      topic: "sap.pr.reviewSubmitted",
      prId,
      review: p.review as unknown as SapRpcMethodMap["sap.pr.submitReview"]["output"]["review"],
      ...compact({ prNumber: num(p.prNumber), workspaceId: str(p.workspaceId) }),
    };
  },
  "sap.notification": (p) => {
    const message = str(p.message) ?? str(p.body);
    return message
      ? ({
          topic: "sap.notification",
          message,
          ...pickStr(p, "workspaceId title"),
          ...compact({ tone: inList(p.tone, "info success warning error") ? p.tone : undefined }),
        } as SapServerEvent)
      : null;
  },
};

function parseServerEvent(frame: SapAdeWsServerFrame): SapServerEvent | null {
  if (frame.type !== "event") return null;
  const { topic, payload } = frame;
  if (
    topic === "sap.bugReport.pending" ||
    topic === "sap.bugReport.updated" ||
    topic === "sap.bugReport.submitted"
  ) {
    const parsed = parseSapBugReportEvent(topic, payload);
    return parsed ? { topic, ...parsed } : null;
  }
  const parser = EVENT_PARSERS[topic === "sap.panel.open" ? "sap.navigation" : topic];
  return parser ? parser(payload, topic) : null;
}

export function createSapApiClient(
  config: SapConnectionConfig,
  deps: SapApiClientDeps = {},
): SapApiClient {
  const base = config.httpBaseUrl.replace(/\/+$/, "");
  const fetchImpl = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const createWs =
    deps.createWebSocket ?? ((u: string) => new WebSocket(u) as unknown as SapWebSocketLike);
  const delays = deps.reconnectDelays ?? DEFAULT_RECONNECT_DELAYS;
  const sched =
    deps.scheduleReconnect ??
    ((task: () => void, ms: number) => {
      const t = setTimeout(task, ms);
      return () => clearTimeout(t);
    });

  const authHeaders = async (method: "GET" | "POST", url: string, rejectedAccessToken?: string) => {
    try {
      return (
        (await config.getAuthHeaders?.({ method, url, ...compact({ rejectedAccessToken }) })) ?? {}
      );
    } catch {
      throw rpcErr("Не удалось получить авторизацию для SAP ADE.", "auth_unavailable");
    }
  };

  async function fetchRetry(
    method: "GET" | "POST",
    url: string,
    signal: AbortSignal,
    baseH: Readonly<Record<string, string>>,
    body?: string,
    callerSig?: AbortSignal,
  ): Promise<Response> {
    let h = await authHeaders(method, url);
    for (let i = 0; i < 2; i += 1) {
      let res: Response;
      try {
        res = await fetchImpl(url, {
          method,
          credentials: config.credentials ?? (Object.keys(h).length ? "omit" : "include"),
          headers: { ...baseH, ...h },
          ...(body === undefined ? {} : { body }),
          signal,
        });
      } catch (e) {
        if (callerSig?.aborted) throw callerSig.reason;
        throw rpcErr(
          "Соединение с сервером SAP ADE прервано.",
          e instanceof DOMException && e.name === "TimeoutError" ? "timeout" : "network_error",
        );
      }
      if (res.status === 401 && i === 0) {
        const rej = extractDpop(h);
        if (rej) {
          const next = await authHeaders(method, url, rej);
          const tok = extractDpop(next);
          if (tok && tok !== rej) {
            h = next;
            continue;
          }
        }
      }
      return res;
    }
    throw rpcErr("Соединение с сервером SAP ADE прервано.", "network_error");
  }

  const readJson = (r: Response) => r.json().catch(() => null);
  const combineSig = (ms: number, s?: AbortSignal) =>
    s ? AbortSignal.any([s, AbortSignal.timeout(ms)]) : AbortSignal.timeout(ms);

  async function getHealth(opts?: SapRequestOptions): Promise<SapAdeHealthResponse> {
    const res = await fetchRetry(
      "GET",
      withQuery(`${base}/api/sap-ade/health`, config.query),
      combineSig(opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS, opts?.signal),
      { accept: "application/json" },
      undefined,
      opts?.signal,
    );
    if (!res.ok)
      throw rpcErr(`Сервер SAP ADE недоступен (HTTP ${res.status}).`, "http_error", res.status);
    const p = await readJson(res);
    if (!isRec(p) || p.ok !== true)
      throw rpcErr(
        "Сервер вернул некорректный ответ проверки состояния.",
        "invalid_json",
        res.status,
      );
    return p as unknown as SapAdeHealthResponse;
  }

  const inFlight = new Map<
    string,
    { readonly controller: AbortController; waiters: number; readonly promise: Promise<unknown> }
  >();
  const settingsCache = new Map<string, { readonly value: unknown; readonly expiresAt: number }>();
  let settingsEpoch = 0;
  const clearCache = () => {
    settingsEpoch += 1;
    settingsCache.clear();
    for (const k of inFlight.keys()) if (k.startsWith("sap.settings\0")) inFlight.delete(k);
  };

  async function execRpc<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    sig: AbortSignal | undefined,
    timeoutMs: number,
    caller: SapCallerContext,
    wsId: string | undefined,
    threadId: string | undefined,
  ): Promise<SapRpcMethodMap[M]["output"]> {
    const res = await fetchRetry(
      "POST",
      withQuery(`${base}/api/sap-ade/rpc/${encodeURIComponent(String(method))}`, config.query),
      combineSig(timeoutMs, sig),
      { "content-type": "application/json", accept: "application/json" },
      JSON.stringify({
        params: params ?? {},
        caller: {
          surface: caller.surface,
          contributionId: caller.contributionId,
          ...compact({ workspaceId: wsId, threadId }),
        },
      }),
      sig,
    );
    const p = await readJson(res);
    if (!isRec(p))
      throw rpcErr(
        `Сервер вернул некорректный ответ (HTTP ${res.status}).`,
        "invalid_json",
        res.status,
      );
    const env = p as unknown as SapAdeRpcResponse<SapRpcMethodMap[M]["output"]>;
    if (("ok" in env && env.ok === false) || (!("ok" in p) && typeof p.error === "string")) {
      const code = str(p.code) ?? "rpc_error";
      const reviewState = inList(p.reviewState, "stale unknown")
        ? (p.reviewState as "stale" | "unknown")
        : undefined;
      const failure = parseCoreFailure(p.failure);
      throw new SapRpcError({
        message: str(p.error) ?? `Операция не выполнена (HTTP ${res.status}).`,
        code,
        httpStatus: res.status,
        requiredScope: str(p.requiredScope),
        reviewState,
        failure,
        details: isRec(p.details) ? (p.details as JsonObject) : undefined,
        deterministicRejection: isDetReject(
          code,
          res.status,
          reviewState,
          typeof p.uncertain === "boolean" ? p.uncertain : undefined,
          failure,
        ),
      });
    }
    if (("ok" in env && env.ok === true) || "data" in p) {
      if (!res.ok)
        throw rpcErr(`Операция не выполнена (HTTP ${res.status}).`, "http_error", res.status);
      return p.data as SapRpcMethodMap[M]["output"];
    }
    throw rpcErr(`Операция не выполнена (HTTP ${res.status}).`, "invalid_response", res.status);
  }

  async function request<M extends keyof SapRpcMethodMap>(
    method: M,
    params: SapRpcMethodMap[M]["input"],
    opts?: SapRequestOptions,
  ): Promise<SapRpcMethodMap[M]["output"]> {
    const name = String(method);
    const timeoutMs = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const caller: SapCallerContext = opts?.caller ?? { surface: "panel", contributionId: "sap" };
    const isBind = name.startsWith("sap.binding.");
    const wsId = caller.workspaceId ?? ((!isBind && config.getFocusedWorkspaceId?.()) || undefined);
    const thId = isBind
      ? caller.threadId
      : (caller.threadId ?? (config.getFocusedThreadId?.() || undefined));
    const sig = name === "sap.pr.merge" || name === "sap.pr.resumeMerge" ? undefined : opts?.signal;

    if (!SINGLEFLIGHT_READS.has(name)) {
      try {
        return await execRpc(method, params, sig, timeoutMs, caller, wsId, thId);
      } finally {
        if (SETTINGS_MUTATIONS.has(name)) clearCache();
      }
    }
    if (sig?.aborted) throw sig.reason;

    const key = `${name}\0${stableStringify(params ?? {})}\0${wsId ?? ""}\0${thId ?? ""}`;
    if (name === "sap.settings") {
      const c = settingsCache.get(key);
      // oxlint-disable-next-line effecttsgo/global-date -- browser TTL check
      if (c && Date.now() < c.expiresAt) return c.value as SapRpcMethodMap[M]["output"];
      if (c) settingsCache.delete(key);
    }

    let entry = inFlight.get(key);
    if (!entry) {
      const controller = new AbortController();
      const epoch = settingsEpoch;
      const promise = execRpc(method, params, controller.signal, timeoutMs, caller, wsId, thId)
        .then((value) => {
          if (name === "sap.settings" && epoch === settingsEpoch) {
            // oxlint-disable-next-line effecttsgo/global-date -- browser TTL expiry
            settingsCache.set(key, { value, expiresAt: Date.now() + SAP_SETTINGS_CACHE_TTL_MS });
          }
          return value;
        })
        .finally(() => {
          if (inFlight.get(key) === entry) inFlight.delete(key);
        });
      entry = { controller, waiters: 0, promise };
      inFlight.set(key, entry);
    }

    const active = entry;
    active.waiters += 1;
    const typed = active.promise as Promise<SapRpcMethodMap[M]["output"]>;
    if (!sig)
      return typed.finally(() => {
        active.waiters = Math.max(0, active.waiters - 1);
      });

    return new Promise((resolve, reject) => {
      let done = false;
      const settle = (fn: () => void) => {
        if (done) return;
        done = true;
        sig.removeEventListener("abort", onAbort);
        active.waiters = Math.max(0, active.waiters - 1);
        fn();
      };
      const onAbort = () =>
        settle(() => {
          if (active.waiters === 0) {
            if (inFlight.get(key) === active) inFlight.delete(key);
            active.controller.abort(sig.reason);
          }
          reject(sig.reason);
        });
      sig.addEventListener("abort", onAbort, { once: true });
      typed.then(
        (v) => settle(() => resolve(v)),
        (e) => settle(() => reject(e)),
      );
    });
  }

  const listeners = new Set<(e: SapServerEvent) => void>();
  const readyListeners = new Set<ReadyCb>();
  let lifecycle: AbortController | null = null;
  let socket: SapWebSocketLike | null = null;
  let cancelReconnect: (() => void) | null = null;
  let attempt = 0;
  let connected = false;

  const emit = (ev: SapServerEvent) => {
    if (ev.topic === "sap.settings.changed") clearCache();
    for (const l of listeners) l(ev);
  };
  const stopStream = () => {
    lifecycle?.abort();
    lifecycle = null;
    cancelReconnect?.();
    cancelReconnect = null;
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
      socket.close();
      socket = null;
    }
    attempt = 0;
    connected = false;
    clearCache();
  };
  const scheduleNext = () => {
    if (!lifecycle || lifecycle.signal.aborted) return;
    cancelReconnect?.();
    cancelReconnect = sched(
      () => {
        cancelReconnect = null;
        void connect();
      },
      delays[Math.min(attempt++, delays.length - 1)] ?? 15_000,
    );
  };
  const handleFrame = (data: unknown) => {
    if (typeof data !== "string") return;
    let frame: SapAdeWsServerFrame;
    try {
      frame = JSON.parse(data) as SapAdeWsServerFrame;
    } catch {
      return;
    }
    if (!isRec(frame) || frame.type === "ping") return;
    if (frame.type === "ready") {
      attempt = 0;
      const reconnected = connected;
      if (reconnected) {
        clearCache();
        emit({ topic: "sap.binding.changed" });
        emit({ topic: "sap.operations.changed" });
      }
      connected = true;
      for (const fn of readyListeners) fn({ reconnected, canOperate: frame.canOperate === true });
      return;
    }
    const ev = parseServerEvent(frame);
    if (ev) emit(ev);
  };
  const connect = async () => {
    const lc = lifecycle;
    if (!lc || lc.signal.aborted) return;
    let next: SapWebSocketLike;
    try {
      const url = await resolveWsUrl(config);
      if (lc !== lifecycle || lc.signal.aborted) return;
      next = createWs(url);
    } catch {
      scheduleNext();
      return;
    }
    if (lc !== lifecycle || lc.signal.aborted) {
      next.close();
      return;
    }
    socket = next;
    next.onmessage = (e) => handleFrame(e.data);
    next.onopen = null;
    next.onerror = () => next.close();
    next.onclose = () => {
      if (socket === next) socket = null;
      if (lc === lifecycle && !lc.signal.aborted) scheduleNext();
    };
  };

  return {
    environmentId: config.environmentId,
    request,
    getHealth,
    subscribeEvents(listener, opts) {
      listeners.add(listener);
      if (opts?.onReady) readyListeners.add(opts.onReady);
      if (!lifecycle) {
        lifecycle = new AbortController();
        attempt = 0;
        connected = false;
        void connect();
      }
      return () => {
        listeners.delete(listener);
        if (opts?.onReady) readyListeners.delete(opts.onReady);
        if (listeners.size === 0) stopStream();
      };
    },
    ...(Object.fromEntries(
      Object.entries(ALIASES).map(([k, m]) => [
        k,
        (p: never, o?: SapRequestOptions) => request(m, p, o),
      ]),
    ) as ClientAliases),
  };
}

export async function loadDiffSnapshotPayload(
  client: SapApiClient,
  workspaceId: string,
  ref: {
    readonly path?: string | undefined;
    readonly token?: string | undefined;
    readonly reviewDigest?: string | undefined;
    readonly viewId?: string | undefined;
  },
  opts?: SapRequestOptions,
): Promise<DiffSnapshotPayload | null> {
  const token = ref.token ?? ref.path;
  if (!token && !ref.viewId) return null;
  const snap = await client.request(
    "sap.diff.readSnapshot",
    { workspaceId, ...compact({ token, viewId: ref.viewId }) },
    {
      ...opts,
      caller: opts?.caller ?? { surface: "editor", contributionId: "sap-diff", workspaceId },
    },
  );
  const doc = isRec(snap.document)
    ? (snap.document as unknown as Partial<DiffSnapshotPayload>)
    : undefined;
  return {
    version: 1,
    files: Array.isArray(doc?.files) ? doc.files : [],
    warnings: Array.isArray(doc?.warnings) ? doc.warnings : [],
    ...doc,
    rawText: snap.rawText,
    ...compact({
      contentBytes: snap.contentBytes,
      contentDigest: snap.contentDigest,
      token: ref.token,
      reviewDigest: ref.reviewDigest,
      path: ref.path && !doc?.path ? ref.path : undefined,
    }),
  };
}
