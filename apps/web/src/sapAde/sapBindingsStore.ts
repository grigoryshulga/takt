import type { EnvironmentId } from "@t3tools/contracts";
import type { SapConnectionConfig } from "@sap-ade/ui/api-client";
import { normalizeSapEnvironmentTone } from "@sap-ade/ui/models";
import type { SapBindingsSummaryMap, SapSidebarBindingSummary } from "@sap-ade/ui/types";
import { useSyncExternalStore } from "react";

import { postSapRpcJson } from "./sapRuntime";

export interface SapRawWsEvent {
  readonly topic: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly timestamp?: number | undefined;
}
export interface SapBindingsWsLike {
  close(): void;
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
}
export interface SapBindingsStoreDeps {
  readonly fetch?: typeof fetch | undefined;
  readonly createWebSocket?: ((url: string) => SapBindingsWsLike) | undefined;
  readonly scheduleReconnect?: ((task: () => void, delayMs: number) => () => void) | undefined;
  readonly debounceMs?: number | undefined;
}

const RECONNECT_DELAYS = [500, 1_000, 2_000, 5_000, 15_000] as const;
const INVALIDATING_TOPICS = new Set([
  "sap.binding.changed",
  "sap.collision.ownershipChanged",
  "sap.operations.changed",
  "sap.agent.changed",
  "sap.status.changed",
]);
let storeDeps: SapBindingsStoreDeps = {};

export const setSapBindingsStoreDepsForTests = (deps: SapBindingsStoreDeps): void => {
  storeDeps = deps;
};
export const normalizeWorktreePath = (path: string): string => {
  const t = path.trim();
  return t === "/" || t === "\\" ? t : t.replace(/[/\\]+$/, "");
};
export function formatSapRoute(summary: SapSidebarBindingSummary): string {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- SapSidebarBindingSummary.client is the SAP MANDT number, not an RPC client
  return `${summary.systemId}/${summary.client}`;
}

const isRec = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const httpToWs = (base: string) => base.replace(/^http/i, "ws");
const stripWsQuery = (url: string) => {
  try {
    const u = new URL(url);
    u.searchParams.delete("workspaceId");
    return u.toString();
  } catch {
    return url;
  }
};

async function resolveGlobalWsUrl(connection: SapConnectionConfig): Promise<string> {
  const custom = await connection.getWsUrl?.({
    environmentId: connection.environmentId,
    httpBaseUrl: connection.httpBaseUrl,
  });
  const base = connection.httpBaseUrl.replace(/\/+$/, "");
  const origin =
    base ||
    (typeof globalThis.location === "object" && globalThis.location
      ? globalThis.location.origin
      : "ws://localhost");
  if (custom) return stripWsQuery(custom.startsWith("/") ? `${httpToWs(origin)}${custom}` : custom);
  return `${httpToWs(origin)}/ws/sap-ade`;
}

interface EnvEntry {
  readonly environmentId: EnvironmentId;
  connection: SapConnectionConfig;
  summary: SapBindingsSummaryMap;
  byThreadId: ReadonlyMap<string, SapSidebarBindingSummary>;
  byNormalizedPath: ReadonlyMap<string, SapSidebarBindingSummary>;
  byWorkspaceId: ReadonlyMap<string, SapSidebarBindingSummary>;
  hydrated: boolean;
  inFlight: Promise<void> | null;
  refreshTimer: ReturnType<typeof setTimeout> | null;
  readonly summaryListeners: Set<() => void>;
  readonly eventListeners: Set<(event: SapRawWsEvent) => void>;
  wsLifecycle: AbortController | null;
  wsSocket: SapBindingsWsLike | null;
  cancelReconnect: (() => void) | null;
  reconnectAttempt: number;
  wsConnectedOnce: boolean;
}

const EMPTY_SUMMARY: SapBindingsSummaryMap = {};
const entries = new Map<EnvironmentId, EnvEntry>();
const isPathLikeKey = (k: string) => k.includes("/") || k.includes("\\") || /^[A-Za-z]:/.test(k);

function indexSummary(summary: SapBindingsSummaryMap) {
  const [byThreadId, byNormalizedPath, byWorkspaceId] = [
    new Map<string, SapSidebarBindingSummary>(),
    new Map<string, SapSidebarBindingSummary>(),
    new Map<string, SapSidebarBindingSummary>(),
  ];
  for (const [key, raw] of Object.entries(summary)) {
    if (!raw || typeof raw !== "object") continue;
    const heldLocks = Array.isArray(raw.heldLocks)
      ? raw.heldLocks
          .filter((v): v is string => typeof v === "string")
          .map((v) => v.trim())
          .filter(Boolean)
      : undefined;
    const lockCount =
      typeof raw.lockCount === "number" && Number.isFinite(raw.lockCount)
        ? Math.max(0, Math.trunc(raw.lockCount), heldLocks?.length ?? 0)
        : heldLocks?.length;
    const rawTid = typeof raw.threadId === "string" ? raw.threadId.trim() : "";
    const item: SapSidebarBindingSummary = {
      ...raw,
      environmentTone: normalizeSapEnvironmentTone(raw.environmentTone),
      ...(rawTid ? { threadId: rawTid } : {}),
      ...(lockCount === undefined ? {} : { lockCount }),
      ...(heldLocks === undefined ? {} : { heldLocks }),
    };
    const tk = key.trim();
    if (rawTid) byThreadId.set(rawTid, item);
    else if (tk && !isPathLikeKey(tk) && tk !== item.workspaceId) byThreadId.set(tk, item);
    byNormalizedPath.set(normalizeWorktreePath(key), item);
    if (item.worktreePath) byNormalizedPath.set(normalizeWorktreePath(item.worktreePath), item);
    if (item.workspaceId) byWorkspaceId.set(item.workspaceId, item);
  }
  return { byThreadId, byNormalizedPath, byWorkspaceId };
}

function getOrCreateEntry(environmentId: EnvironmentId, connection: SapConnectionConfig): EnvEntry {
  const existing = entries.get(environmentId);
  if (existing) {
    existing.connection = connection;
    return existing;
  }
  const entry: EnvEntry = {
    environmentId,
    connection,
    summary: EMPTY_SUMMARY,
    byThreadId: new Map(),
    byNormalizedPath: new Map(),
    byWorkspaceId: new Map(),
    hydrated: false,
    inFlight: null,
    refreshTimer: null,
    summaryListeners: new Set(),
    eventListeners: new Set(),
    wsLifecycle: null,
    wsSocket: null,
    cancelReconnect: null,
    reconnectAttempt: 0,
    wsConnectedOnce: false,
  };
  entries.set(environmentId, entry);
  return entry;
}

function runFetchSummary(entry: EnvEntry): Promise<void> {
  if (entry.inFlight) return entry.inFlight;
  const task = postSapRpcJson(
    entry.connection,
    "sap.bindings.summary",
    { params: {}, caller: { surface: "panel", contributionId: "sap" } },
    storeDeps.fetch ? { fetchImpl: storeDeps.fetch } : undefined,
  )
    .then((payload) => {
      if (!isRec(payload) || !isRec(payload.data)) return;
      entry.hydrated = true;
      entry.summary = payload.data as unknown as SapBindingsSummaryMap;
      Object.assign(entry, indexSummary(entry.summary));
      for (const l of entry.summaryListeners) l();
    })
    .finally(() => {
      if (entry.inFlight === task) entry.inFlight = null;
    });
  return (entry.inFlight = task);
}

function scheduleSummaryRefresh(entry: EnvEntry): void {
  if (entry.refreshTimer !== null) clearTimeout(entry.refreshTimer);
  entry.refreshTimer = setTimeout(() => {
    entry.refreshTimer = null;
    void runFetchSummary(entry);
  }, storeDeps.debounceMs ?? 80);
}

function stopWs(entry: EnvEntry): void {
  entry.wsLifecycle?.abort();
  entry.wsLifecycle = null;
  entry.cancelReconnect?.();
  entry.cancelReconnect = null;
  if (entry.refreshTimer !== null) {
    clearTimeout(entry.refreshTimer);
    entry.refreshTimer = null;
  }
  const socket = entry.wsSocket;
  entry.wsSocket = null;
  if (socket) {
    socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null;
    socket.close();
  }
  entry.reconnectAttempt = 0;
  entry.wsConnectedOnce = false;
}

function scheduleWsReconnect(entry: EnvEntry): void {
  if (!entry.wsLifecycle || entry.wsLifecycle.signal.aborted) return;
  entry.cancelReconnect?.();
  const delay =
    RECONNECT_DELAYS[Math.min(entry.reconnectAttempt++, RECONNECT_DELAYS.length - 1)] ?? 15_000;
  const schedule =
    storeDeps.scheduleReconnect ??
    ((task, ms) => {
      const t = setTimeout(task, ms);
      return () => clearTimeout(t);
    });
  entry.cancelReconnect = schedule(() => {
    entry.cancelReconnect = null;
    void connectWs(entry);
  }, delay);
}

function handleWsFrame(entry: EnvEntry, rawData: unknown): void {
  if (typeof rawData !== "string") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return;
  }
  if (!isRec(parsed) || parsed.type === "ping") return;
  const ts = typeof parsed.timestamp === "number" ? { timestamp: parsed.timestamp } : {};
  if (parsed.type === "ready") {
    entry.reconnectAttempt = 0;
    const reconnected = entry.wsConnectedOnce;
    if (reconnected && entry.summaryListeners.size > 0) scheduleSummaryRefresh(entry);
    entry.wsConnectedOnce = true;
    for (const l of entry.eventListeners)
      l({
        topic: "sap.ws.ready",
        payload: { reconnected, canOperate: parsed.canOperate === true },
        ...ts,
      });
    return;
  }
  if (parsed.type !== "event" || typeof parsed.topic !== "string") return;
  const ev: SapRawWsEvent = {
    topic: parsed.topic,
    payload: isRec(parsed.payload) ? parsed.payload : {},
    ...ts,
  };
  if (INVALIDATING_TOPICS.has(ev.topic) && entry.summaryListeners.size > 0)
    scheduleSummaryRefresh(entry);
  for (const l of entry.eventListeners) l(ev);
}

async function connectWs(entry: EnvEntry): Promise<void> {
  const lifecycle = entry.wsLifecycle;
  if (!lifecycle || lifecycle.signal.aborted) return;
  let url: string;
  try {
    url = await resolveGlobalWsUrl(entry.connection);
  } catch {
    scheduleWsReconnect(entry);
    return;
  }
  if (lifecycle !== entry.wsLifecycle || lifecycle.signal.aborted) return;
  let socket: SapBindingsWsLike;
  try {
    socket = (
      storeDeps.createWebSocket ?? ((u) => new WebSocket(u) as unknown as SapBindingsWsLike)
    )(url);
  } catch {
    scheduleWsReconnect(entry);
    return;
  }
  if (lifecycle !== entry.wsLifecycle || lifecycle.signal.aborted) {
    socket.close();
    return;
  }
  entry.wsSocket = socket;
  socket.onmessage = (e) => handleWsFrame(entry, e.data);
  socket.onopen = null;
  socket.onerror = () => socket.close();
  socket.onclose = () => {
    if (entry.wsSocket === socket) entry.wsSocket = null;
    if (lifecycle === entry.wsLifecycle && !lifecycle.signal.aborted) scheduleWsReconnect(entry);
  };
}

const ensureWsStarted = (entry: EnvEntry) => {
  if (entry.wsLifecycle) return;
  entry.wsLifecycle = new AbortController();
  entry.reconnectAttempt = 0;
  entry.wsConnectedOnce = false;
  void connectWs(entry);
};

export function subscribeSapEnvironmentEvents(
  environmentId: EnvironmentId,
  connection: SapConnectionConfig,
  listener: (event: SapRawWsEvent) => void,
): () => void {
  const entry = getOrCreateEntry(environmentId, connection);
  entry.eventListeners.add(listener);
  ensureWsStarted(entry);
  return () => {
    entry.eventListeners.delete(listener);
    if (entry.summaryListeners.size === 0 && entry.eventListeners.size === 0) stopWs(entry);
  };
}

export function subscribeSapBindingsSummary(
  environmentId: EnvironmentId,
  connection: SapConnectionConfig,
  listener: () => void,
): () => void {
  const entry = getOrCreateEntry(environmentId, connection);
  entry.summaryListeners.add(listener);
  ensureWsStarted(entry);
  if (!entry.hydrated) void runFetchSummary(entry);
  return () => {
    entry.summaryListeners.delete(listener);
    if (entry.summaryListeners.size === 0 && entry.eventListeners.size === 0) stopWs(entry);
  };
}

export const refreshSapBindingsSummary = (
  environmentId: EnvironmentId,
  connection: SapConnectionConfig,
): Promise<void> => runFetchSummary(getOrCreateEntry(environmentId, connection));
export const readSapBindingsSummary = (environmentId: EnvironmentId): SapBindingsSummaryMap =>
  entries.get(environmentId)?.summary ?? EMPTY_SUMMARY;
export const findSapBindingByThreadId = (
  environmentId: EnvironmentId,
  threadId: string | null | undefined,
): SapSidebarBindingSummary | null =>
  (threadId?.trim() ? entries.get(environmentId)?.byThreadId.get(threadId.trim()) : null) ?? null;
export const findSapBindingByWorktreePath = (
  environmentId: EnvironmentId,
  worktreePath: string | null | undefined,
): SapSidebarBindingSummary | null =>
  (worktreePath
    ? entries.get(environmentId)?.byNormalizedPath.get(normalizeWorktreePath(worktreePath))
    : null) ?? null;
export const findSapBindingByWorkspaceId = (
  environmentId: EnvironmentId,
  workspaceId: string | null | undefined,
): SapSidebarBindingSummary | null =>
  (workspaceId ? entries.get(environmentId)?.byWorkspaceId.get(workspaceId) : null) ?? null;

const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_SNAPSHOT = (): SapSidebarBindingSummary | null => null;
const summarySubs = new WeakMap<
  SapConnectionConfig,
  Map<EnvironmentId, (cb: () => void) => () => void>
>();

function getStableSummarySubscriber(envId: EnvironmentId, conn: SapConnectionConfig) {
  let byEnv = summarySubs.get(conn);
  if (!byEnv) {
    byEnv = new Map();
    summarySubs.set(conn, byEnv);
  }
  let sub = byEnv.get(envId);
  if (!sub) {
    sub = (cb) => subscribeSapBindingsSummary(envId, conn, cb);
    byEnv.set(envId, sub);
  }
  return sub;
}

export function useSapBindingSummary(
  environmentId: EnvironmentId | null,
  worktreePath: string | null | undefined,
  enabled: boolean,
  connection: SapConnectionConfig | null,
  threadId?: string | null | undefined,
): SapSidebarBindingSummary | null {
  const active =
    enabled && environmentId !== null && connection !== null && Boolean(threadId || worktreePath);
  return useSyncExternalStore(
    active ? getStableSummarySubscriber(environmentId, connection) : NOOP_SUBSCRIBE,
    active
      ? () =>
          findSapBindingByThreadId(environmentId, threadId) ??
          findSapBindingByWorktreePath(environmentId, worktreePath)
      : EMPTY_SNAPSHOT,
    EMPTY_SNAPSHOT,
  );
}

export function resetSapBindingsStoreForTests(): void {
  for (const e of entries.values()) {
    stopWs(e);
    e.summaryListeners.clear();
    e.eventListeners.clear();
  }
  entries.clear();
  storeDeps = {};
}
