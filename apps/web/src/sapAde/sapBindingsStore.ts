import type { EnvironmentId } from "@t3tools/contracts";
import { type SapConnectionConfig } from "@sap-ade/ui/api-client";
import { normalizeSapEnvironmentTone } from "@sap-ade/ui/models";
import { type SapBindingsSummaryMap, type SapSidebarBindingSummary } from "@sap-ade/ui/types";
import { useSyncExternalStore } from "react";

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
const DEFAULT_DEBOUNCE_MS = 80;
const INVALIDATING_TOPICS = new Set([
  "sap.binding.changed",
  "sap.collision.ownershipChanged",
  "sap.operations.changed",
  "sap.agent.changed",
  "sap.status.changed",
]);

let storeDeps: SapBindingsStoreDeps = {};

export function setSapBindingsStoreDepsForTests(deps: SapBindingsStoreDeps): void {
  storeDeps = deps;
}

export function normalizeWorktreePath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "/" || trimmed === "\\") return trimmed;
  return trimmed.replace(/[/\\]+$/, "");
}

export function formatSapRoute(summary: SapSidebarBindingSummary): string {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- SapSidebarBindingSummary.client is the SAP MANDT number, not an RPC client
  return `${summary.systemId}/${summary.client}`;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultWsFactory(url: string): SapBindingsWsLike {
  return new WebSocket(url) as unknown as SapBindingsWsLike;
}

function defaultScheduleReconnect(task: () => void, delayMs: number): () => void {
  const timer = setTimeout(task, delayMs);
  return () => clearTimeout(timer);
}

function httpToWs(base: string): string {
  return base.replace(/^http/i, "ws");
}

function stripWorkspaceQuery(url: string): string {
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete("workspaceId");
    return parsed.toString();
  } catch {
    return url;
  }
}

async function resolveGlobalWsUrl(connection: SapConnectionConfig): Promise<string> {
  const custom = await connection.getWsUrl?.({
    environmentId: connection.environmentId,
    httpBaseUrl: connection.httpBaseUrl,
  });
  const base = connection.httpBaseUrl.replace(/\/+$/, "");
  if (custom) {
    if (custom.startsWith("/")) {
      const origin =
        base ||
        (typeof globalThis.location === "object" && globalThis.location !== null
          ? globalThis.location.origin
          : "ws://localhost");
      return stripWorkspaceQuery(`${httpToWs(origin)}${custom}`);
    }
    return stripWorkspaceQuery(custom);
  }
  if (base) return `${httpToWs(base)}/ws/sap-ade`;
  const origin =
    typeof globalThis.location === "object" && globalThis.location !== null
      ? globalThis.location.origin
      : "ws://localhost";
  return `${httpToWs(origin)}/ws/sap-ade`;
}

function extractDpopAccessToken(headers: Readonly<Record<string, string>>): string | undefined {
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== "authorization") continue;
    const match = /^DPoP\s+(\S+)$/i.exec(value.trim());
    if (match?.[1]) return match[1];
  }
  return undefined;
}

async function fetchSapBindingsSummary(
  connection: SapConnectionConfig,
): Promise<SapBindingsSummaryMap | null> {
  const fetchImpl = storeDeps.fetch ?? globalThis.fetch.bind(globalThis);
  const base = connection.httpBaseUrl.replace(/\/+$/, "");
  const url = `${base}/api/sap-ade/rpc/sap.bindings.summary`;
  const body = JSON.stringify({
    params: {},
    caller: { surface: "panel", contributionId: "sap" },
  });
  let headers: Record<string, string> = {};
  try {
    headers = (await connection.getAuthHeaders?.({ method: "POST", url })) ?? {};
  } catch {
    return null;
  }
  let response: Response | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const hasExplicitAuth = Object.keys(headers).length > 0;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        credentials: connection.credentials ?? (hasExplicitAuth ? "omit" : "include"),
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          ...headers,
        },
        body,
      });
    } catch {
      return null;
    }
    if (response.status === 401 && attempt === 0) {
      const rejectedAccessToken = extractDpopAccessToken(headers);
      if (rejectedAccessToken !== undefined) {
        try {
          const refreshed =
            (await connection.getAuthHeaders?.({
              method: "POST",
              url,
              rejectedAccessToken,
            })) ?? {};
          const refreshedToken = extractDpopAccessToken(refreshed);
          if (refreshedToken !== undefined && refreshedToken !== rejectedAccessToken) {
            headers = refreshed;
            continue;
          }
        } catch {
          return null;
        }
      }
    }
    break;
  }
  if (response === null || !response.ok) return null;
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return null;
  }
  if (!isRecord(payload)) return null;
  const data = "ok" in payload && payload.ok === true ? payload.data : payload.data;
  if (!isRecord(data)) return null;
  return data as unknown as SapBindingsSummaryMap;
}

interface EnvironmentBindingsEntry {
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
const entries = new Map<EnvironmentId, EnvironmentBindingsEntry>();

function isPathLikeKey(key: string): boolean {
  return key.includes("/") || key.includes("\\") || /^[A-Za-z]:/.test(key);
}

function indexSummary(summary: SapBindingsSummaryMap): {
  readonly byThreadId: ReadonlyMap<string, SapSidebarBindingSummary>;
  readonly byNormalizedPath: ReadonlyMap<string, SapSidebarBindingSummary>;
  readonly byWorkspaceId: ReadonlyMap<string, SapSidebarBindingSummary>;
} {
  const byThreadId = new Map<string, SapSidebarBindingSummary>();
  const byNormalizedPath = new Map<string, SapSidebarBindingSummary>();
  const byWorkspaceId = new Map<string, SapSidebarBindingSummary>();
  for (const [key, rawItem] of Object.entries(summary)) {
    if (!rawItem || typeof rawItem !== "object") continue;
    const normalizedTone = normalizeSapEnvironmentTone(rawItem.environmentTone);
    const heldLocks = Array.isArray(rawItem.heldLocks)
      ? rawItem.heldLocks
          .filter((value): value is string => typeof value === "string")
          .map((value) => value.trim())
          .filter((value) => value.length > 0)
      : undefined;
    const lockCount =
      typeof rawItem.lockCount === "number" && Number.isFinite(rawItem.lockCount)
        ? Math.max(0, Math.trunc(rawItem.lockCount), heldLocks?.length ?? 0)
        : heldLocks?.length;
    const rawThreadId = typeof rawItem.threadId === "string" ? rawItem.threadId.trim() : "";
    const item: SapSidebarBindingSummary = {
      ...rawItem,
      environmentTone: normalizedTone,
      ...(rawThreadId.length > 0 ? { threadId: rawThreadId } : {}),
      ...(lockCount === undefined ? {} : { lockCount }),
      ...(heldLocks === undefined ? {} : { heldLocks }),
    };
    const trimmedKey = key.trim();
    if (rawThreadId.length > 0) {
      byThreadId.set(rawThreadId, item);
    } else if (
      trimmedKey.length > 0 &&
      !isPathLikeKey(trimmedKey) &&
      trimmedKey !== item.workspaceId
    ) {
      byThreadId.set(trimmedKey, item);
    }
    byNormalizedPath.set(normalizeWorktreePath(key), item);
    if (typeof item.worktreePath === "string" && item.worktreePath.length > 0) {
      byNormalizedPath.set(normalizeWorktreePath(item.worktreePath), item);
    }
    if (typeof item.workspaceId === "string" && item.workspaceId.length > 0) {
      byWorkspaceId.set(item.workspaceId, item);
    }
  }
  return { byThreadId, byNormalizedPath, byWorkspaceId };
}

function getOrCreateEntry(
  environmentId: EnvironmentId,
  connection: SapConnectionConfig,
): EnvironmentBindingsEntry {
  const existing = entries.get(environmentId);
  if (existing) {
    existing.connection = connection;
    return existing;
  }
  const entry: EnvironmentBindingsEntry = {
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

function notifySummaryListeners(entry: EnvironmentBindingsEntry): void {
  for (const listener of entry.summaryListeners) listener();
}

function runFetchSummary(entry: EnvironmentBindingsEntry): Promise<void> {
  if (entry.inFlight) return entry.inFlight;
  const task = fetchSapBindingsSummary(entry.connection)
    .then((next) => {
      if (next === null) return;
      entry.hydrated = true;
      entry.summary = next;
      const indexed = indexSummary(next);
      entry.byThreadId = indexed.byThreadId;
      entry.byNormalizedPath = indexed.byNormalizedPath;
      entry.byWorkspaceId = indexed.byWorkspaceId;
      notifySummaryListeners(entry);
    })
    .finally(() => {
      if (entry.inFlight === task) entry.inFlight = null;
    });
  entry.inFlight = task;
  return task;
}

function scheduleSummaryRefresh(entry: EnvironmentBindingsEntry): void {
  if (entry.refreshTimer !== null) clearTimeout(entry.refreshTimer);
  const delay = storeDeps.debounceMs ?? DEFAULT_DEBOUNCE_MS;
  entry.refreshTimer = setTimeout(() => {
    entry.refreshTimer = null;
    void runFetchSummary(entry);
  }, delay);
}

function stopWs(entry: EnvironmentBindingsEntry): void {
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
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    socket.onerror = null;
    socket.close();
  }
  entry.reconnectAttempt = 0;
  entry.wsConnectedOnce = false;
}

function hasActiveConsumers(entry: EnvironmentBindingsEntry): boolean {
  return entry.summaryListeners.size > 0 || entry.eventListeners.size > 0;
}

function scheduleWsReconnect(entry: EnvironmentBindingsEntry): void {
  const lifecycle = entry.wsLifecycle;
  if (!lifecycle || lifecycle.signal.aborted) return;
  entry.cancelReconnect?.();
  entry.cancelReconnect = null;
  const delay =
    RECONNECT_DELAYS[Math.min(entry.reconnectAttempt, RECONNECT_DELAYS.length - 1)] ?? 15_000;
  entry.reconnectAttempt += 1;
  const schedule = storeDeps.scheduleReconnect ?? defaultScheduleReconnect;
  entry.cancelReconnect = schedule(() => {
    entry.cancelReconnect = null;
    void connectWs(entry);
  }, delay);
}

function handleWsFrame(entry: EnvironmentBindingsEntry, rawData: unknown): void {
  if (typeof rawData !== "string") return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawData);
  } catch {
    return;
  }
  if (!isRecord(parsed)) return;
  if (parsed.type === "ping") return;
  if (parsed.type === "ready") {
    entry.reconnectAttempt = 0;
    const reconnected = entry.wsConnectedOnce;
    if (reconnected && entry.summaryListeners.size > 0) {
      scheduleSummaryRefresh(entry);
    }
    entry.wsConnectedOnce = true;
    const readyEvent: SapRawWsEvent = {
      topic: "sap.ws.ready",
      payload: { reconnected, canOperate: parsed.canOperate === true },
      ...(typeof parsed.timestamp === "number" ? { timestamp: parsed.timestamp } : {}),
    };
    for (const listener of entry.eventListeners) listener(readyEvent);
    return;
  }
  if (parsed.type !== "event" || typeof parsed.topic !== "string") return;
  const payload = isRecord(parsed.payload) ? parsed.payload : {};
  const event: SapRawWsEvent = {
    topic: parsed.topic,
    payload,
    ...(typeof parsed.timestamp === "number" ? { timestamp: parsed.timestamp } : {}),
  };
  if (INVALIDATING_TOPICS.has(event.topic) && entry.summaryListeners.size > 0) {
    scheduleSummaryRefresh(entry);
  }
  for (const listener of entry.eventListeners) listener(event);
}

async function connectWs(entry: EnvironmentBindingsEntry): Promise<void> {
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
  const createWs = storeDeps.createWebSocket ?? defaultWsFactory;
  let socket: SapBindingsWsLike;
  try {
    socket = createWs(url);
  } catch {
    scheduleWsReconnect(entry);
    return;
  }
  if (lifecycle !== entry.wsLifecycle || lifecycle.signal.aborted) {
    socket.close();
    return;
  }
  entry.wsSocket = socket;
  socket.onmessage = (event) => handleWsFrame(entry, event.data);
  socket.onopen = null;
  socket.onerror = () => socket.close();
  socket.onclose = () => {
    if (entry.wsSocket === socket) entry.wsSocket = null;
    if (lifecycle !== entry.wsLifecycle || lifecycle.signal.aborted) return;
    scheduleWsReconnect(entry);
  };
}

function ensureWsStarted(entry: EnvironmentBindingsEntry): void {
  if (entry.wsLifecycle) return;
  entry.wsLifecycle = new AbortController();
  entry.reconnectAttempt = 0;
  entry.wsConnectedOnce = false;
  void connectWs(entry);
}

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
    if (!hasActiveConsumers(entry)) stopWs(entry);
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
  if (!entry.hydrated) {
    void runFetchSummary(entry);
  }
  return () => {
    entry.summaryListeners.delete(listener);
    if (!hasActiveConsumers(entry)) stopWs(entry);
  };
}

export function refreshSapBindingsSummary(
  environmentId: EnvironmentId,
  connection: SapConnectionConfig,
): Promise<void> {
  const entry = getOrCreateEntry(environmentId, connection);
  return runFetchSummary(entry);
}

export function readSapBindingsSummary(environmentId: EnvironmentId): SapBindingsSummaryMap {
  return entries.get(environmentId)?.summary ?? EMPTY_SUMMARY;
}

export function findSapBindingByThreadId(
  environmentId: EnvironmentId,
  threadId: string | null | undefined,
): SapSidebarBindingSummary | null {
  const normalized = threadId?.trim();
  if (!normalized) return null;
  const entry = entries.get(environmentId);
  if (!entry) return null;
  return entry.byThreadId.get(normalized) ?? null;
}

export function findSapBindingByWorktreePath(
  environmentId: EnvironmentId,
  worktreePath: string | null | undefined,
): SapSidebarBindingSummary | null {
  if (!worktreePath) return null;
  const entry = entries.get(environmentId);
  if (!entry) return null;
  return entry.byNormalizedPath.get(normalizeWorktreePath(worktreePath)) ?? null;
}

export function findSapBindingByWorkspaceId(
  environmentId: EnvironmentId,
  workspaceId: string | null | undefined,
): SapSidebarBindingSummary | null {
  if (!workspaceId) return null;
  const entry = entries.get(environmentId);
  if (!entry) return null;
  return entry.byWorkspaceId.get(workspaceId) ?? null;
}

const NOOP_SUBSCRIBE = () => () => {};
const EMPTY_SNAPSHOT = (): SapSidebarBindingSummary | null => null;
const summarySubscribersByConnection = new WeakMap<
  SapConnectionConfig,
  Map<EnvironmentId, (onStoreChange: () => void) => () => void>
>();

function getStableSummarySubscriber(
  environmentId: EnvironmentId,
  connection: SapConnectionConfig,
): (onStoreChange: () => void) => () => void {
  let byEnv = summarySubscribersByConnection.get(connection);
  if (!byEnv) {
    byEnv = new Map();
    summarySubscribersByConnection.set(connection, byEnv);
  }
  let subscribe = byEnv.get(environmentId);
  if (!subscribe) {
    subscribe = (onStoreChange: () => void) =>
      subscribeSapBindingsSummary(environmentId, connection, onStoreChange);
    byEnv.set(environmentId, subscribe);
  }
  return subscribe;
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
  const subscribe = active ? getStableSummarySubscriber(environmentId, connection) : NOOP_SUBSCRIBE;
  return useSyncExternalStore(
    subscribe,
    active
      ? () =>
          findSapBindingByThreadId(environmentId, threadId) ??
          findSapBindingByWorktreePath(environmentId, worktreePath)
      : EMPTY_SNAPSHOT,
    EMPTY_SNAPSHOT,
  );
}

export function resetSapBindingsStoreForTests(): void {
  for (const entry of entries.values()) {
    stopWs(entry);
    entry.summaryListeners.clear();
    entry.eventListeners.clear();
  }
  entries.clear();
  storeDeps = {};
}
