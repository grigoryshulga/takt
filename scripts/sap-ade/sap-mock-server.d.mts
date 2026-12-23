export type SapMockFaultMode =
  | "401"
  | "403"
  | "500"
  | "sm12"
  | "timeout"
  | "vpn_drop"
  | "etag_conflict"
  | "partial_write";

export interface SapMockRequestLog {
  readonly method: string;
  readonly pathname: string;
  readonly search: string;
  readonly userAgent: string;
  readonly sapSystem: string;
  readonly status: number;
  readonly fault?: string;
}

export interface SapMockClientPushLog {
  readonly id: string;
  readonly payload: Record<string, unknown>;
  readonly userAgent: string;
  readonly clientName: string;
  readonly clientVersion: string;
  readonly sapSystem: string;
}

export interface SapMockWriteBarrier {
  readonly entered: Promise<void>;
  readonly release: () => void;
}

export interface SapMockWriteMatcher {
  readonly objectName?: string;
  readonly timeoutMs?: number;
}

export interface SapMockFaultOptions {
  readonly objectName?: string;
  readonly skipCount?: number;
  readonly message?: string;
}

export interface SapMockFaultRule {
  readonly mode: SapMockFaultMode;
  readonly method?: string;
  readonly pathPrefix?: string;
  readonly objectName?: string;
  readonly delayMs?: number;
  readonly message?: string;
  readonly owner?: string;
  readonly lockKey?: string;
  readonly status?: number;
  readonly code?: string;
  readonly once?: boolean;
  readonly count?: number;
  readonly replace?: boolean;
}

export interface SapMockLockInput {
  readonly type?: string;
  readonly name: string;
  readonly locked?: boolean;
  readonly own?: boolean;
  readonly owner?: string;
  readonly code?: string;
  readonly lockKey?: string;
  readonly timestamp?: string;
  readonly message?: string;
}

export interface SapMockLockState {
  readonly locked: boolean;
  readonly type: string;
  readonly name: string;
  readonly own: boolean;
  readonly owner: string | null;
  readonly code?: string;
  readonly lockKey?: string;
  readonly transaction?: string;
  readonly timestamp?: string;
  readonly message?: string;
}

export interface SapMockTransportState {
  readonly trkorr: string;
  readonly strkorr: string;
  readonly status: "D" | "R";
  readonly user: string;
  readonly text: string;
  readonly trfunction: "K" | "S";
  readonly targetSystem?: string;
  readonly objects: ReadonlyArray<{
    readonly pgmid: string;
    readonly type: string;
    readonly name: string;
    readonly devclass: string;
    readonly description: string;
  }>;
}

export interface SapMockServerState {
  readonly systemId: string;
  readonly client: string;
  readonly label: string;
  readonly primaryTransport: string;
  readonly secondaryTransport: string;
  readonly requestCount: number;
  readonly unhandledCount: number;
  readonly faults: ReadonlyArray<SapMockFaultRule>;
  readonly locks: ReadonlyArray<SapMockLockState>;
}

export interface RuSapMockServerOptions {
  readonly host?: string;
  readonly port?: number;
  readonly enableControlApi?: boolean;
  readonly defaultFault?: SapMockFaultMode | "none";
  readonly delayMs?: number;
  readonly whereUsedDelayMs?: number;
  readonly systemId?: string;
  readonly client?: string;
  readonly label?: string;
  readonly transportPrefix?: string;
  readonly primaryTransport?: string;
  readonly secondaryTransport?: string;
  readonly initialLocks?: ReadonlyArray<SapMockLockInput>;
  readonly dataset?: Record<string, unknown> | (() => Record<string, unknown>);
}

export interface RuSapMockServer {
  readonly baseUrl: string;
  readonly host: string;
  readonly port: number;
  readonly systemId: string;
  readonly client: string;
  readonly label: string;
  readonly primaryTransport: string;
  readonly secondaryTransport: string;
  readonly requests: ReadonlyArray<SapMockRequestLog>;
  readonly unhandledRequests: ReadonlyArray<SapMockRequestLog>;
  readonly clientPushes: ReadonlyArray<SapMockClientPushLog>;
  readonly pauseNextWrite: (matcher?: SapMockWriteMatcher) => SapMockWriteBarrier;
  readonly failNextActivationOnce: (options?: SapMockFaultOptions) => void;
  readonly setFault: (rule: SapMockFaultRule) => SapMockFaultRule;
  readonly clearFaults: () => void;
  readonly setLock: (lock: SapMockLockInput) => SapMockLockState | undefined;
  readonly clearLocks: () => void;
  readonly reset: () => void;
  readonly getObjectLines: (name: string) => ReadonlyArray<string> | undefined;
  readonly getTransport: (trkorr: string) => SapMockTransportState | undefined;
  readonly getState: () => SapMockServerState;
  readonly close: () => Promise<void>;
}

export interface SapWriteBarrierQueue {
  readonly pauseNextWrite: (matcher?: SapMockWriteMatcher) => SapMockWriteBarrier;
  readonly takeMatching: (objectName: string) =>
    | {
        readonly objectName?: string;
        readonly onEntered: () => void;
        readonly armTimeout: () => void;
        readonly gate: Promise<void>;
        readonly release: () => void;
      }
    | undefined;
  readonly scheduleTimer: (fn: () => void, delayMs: number) => () => void;
  readonly clear: () => void;
  readonly close: () => void;
  readonly isClosed: () => boolean;
}

export function computeSourceEtag(lines: ReadonlyArray<string>): string;
export function matchesObjectMask(name: string, rawMask: string): boolean;
export function extractAbapMethodLines(
  lines: ReadonlyArray<string>,
  methodName: string,
): ReadonlyArray<string>;
export function normalizeSapObjectType(rawType: string): string;
export function buildMockAbapOutline(
  source: string,
  options?: { readonly objectType?: string | undefined; readonly objectName?: string | undefined },
): {
  readonly engine: "tree-sitter";
  readonly objectType?: string;
  readonly objectName?: string;
  readonly parseMs: number;
  readonly nodes: ReadonlyArray<Record<string, unknown>>;
};
export function parseFaultMode(raw: string | undefined): SapMockFaultMode | undefined;
export function parseJsonBody(bodyText: string): {
  readonly ok: boolean;
  readonly value: Record<string, unknown> | null;
};
export function readRequestBody(req: {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
}): Promise<string>;
export function normalizeClassOverviewContract<T extends Record<string, unknown>>(overview: T): T;
export function createSapWriteBarrierQueue(): SapWriteBarrierQueue;
export function startRuSapMockServer(options?: RuSapMockServerOptions): Promise<RuSapMockServer>;
