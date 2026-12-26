type Rec<K extends string, V = string> = Readonly<Record<K, V>>;
export type SapMockFaultMode =
  | "401"
  | "403"
  | "500"
  | "sm12"
  | "timeout"
  | "vpn_drop"
  | "etag_conflict"
  | "partial_write";
export type SapMockRequestLog = Rec<
  "method" | "pathname" | "search" | "userAgent" | "sapSystem"
> & { readonly status: number; readonly fault?: string };
export type SapMockClientPushLog = Rec<
  "id" | "userAgent" | "clientName" | "clientVersion" | "sapSystem"
> & { readonly payload: Record<string, unknown> };
export type SapMockWriteBarrier = { readonly entered: Promise<void>; readonly release: () => void };
export type SapMockWriteMatcher = { readonly objectName?: string; readonly timeoutMs?: number };
export type SapMockFaultOptions = {
  readonly objectName?: string;
  readonly skipCount?: number;
  readonly message?: string;
};
export type SapMockFaultRule = { readonly mode: SapMockFaultMode } & Partial<
  Rec<"method" | "pathPrefix" | "objectName" | "message" | "owner" | "lockKey" | "code"> &
    Rec<"delayMs" | "status" | "count", number> &
    Rec<"once" | "replace", boolean>
>;
export type SapMockLockInput = { readonly name: string } & Partial<
  Rec<"type" | "owner" | "code" | "lockKey" | "timestamp" | "message"> &
    Rec<"locked" | "own", boolean>
>;
export type SapMockLockState = Omit<SapMockLockInput, "type" | "locked" | "own" | "owner"> & {
  readonly locked: boolean;
  readonly type: string;
  readonly own: boolean;
  readonly owner: string | null;
  readonly transaction?: string;
};
export type SapMockTransportState = Rec<"trkorr" | "strkorr" | "user" | "text"> & {
  readonly status: "D" | "R";
  readonly trfunction: "K" | "S";
  readonly targetSystem?: string;
  readonly objects: ReadonlyArray<Rec<"pgmid" | "type" | "name" | "devclass" | "description">>;
};
export type SapMockServerState = Rec<
  "systemId" | "client" | "label" | "primaryTransport" | "secondaryTransport"
> & {
  readonly requestCount: number;
  readonly unhandledCount: number;
  readonly faults: ReadonlyArray<SapMockFaultRule>;
  readonly locks: ReadonlyArray<SapMockLockState>;
};
export type RuSapMockServerOptions = Partial<
  Rec<
    | "host"
    | "systemId"
    | "client"
    | "label"
    | "transportPrefix"
    | "primaryTransport"
    | "secondaryTransport",
    string | undefined
  > &
    Rec<"port" | "delayMs" | "whereUsedDelayMs", number | undefined>
> & {
  readonly enableControlApi?: boolean | undefined;
  readonly defaultFault?: SapMockFaultMode | "none" | undefined;
  readonly initialLocks?: ReadonlyArray<SapMockLockInput> | undefined;
  readonly dataset?: Record<string, unknown> | (() => Record<string, unknown>) | undefined;
};
export type RuSapMockServer = Rec<
  "baseUrl" | "host" | "systemId" | "client" | "label" | "primaryTransport" | "secondaryTransport"
> & {
  readonly port: number;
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
};
export type SapWriteBarrierQueue = {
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
};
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
