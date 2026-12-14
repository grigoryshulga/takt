// oxlint-disable effecttsgo/global-timers -- SAP ADE UI manages Web Worker request timeouts in the browser renderer, outside the Effect runtime.
import { useEffect, useState } from "react";
import type { SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapNavigationTypeMetadataItem,
  SapNavigationTypeMetadataTarget,
} from "../core/sapRpcTypes";
import abaplintWorkerUrl from "./abaplintWorker.bundle.mjs?url";
import type { AbaplintEngine } from "./abaplintEngine";
import type {
  AbaplintHoverInfo,
  AbaplintHoverRequest,
  AbaplintMissingTypeRef,
  AbaplintOutlineNode,
  AbaplintResolveRequest,
  AbaplintResolveResult,
  AbaplintSyncResult,
  AbaplintVirtualFile,
  AbaplintWorkerRequest,
  AbaplintWorkerResponse,
} from "./abaplintTypes";

export interface AbaplintWorkerLike {
  postMessage(message: AbaplintWorkerRequest): void;
  terminate(): void;
  onmessage: ((event: MessageEvent<AbaplintWorkerResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
}

export interface AbaplintClientOptions {
  /** Override worker factory (primarily for tests); defaults to module Worker with inline fallback. */
  readonly createWorker?: (() => AbaplintWorkerLike | null) | undefined;
  /** Disable Web Worker and run directly against in-process engine (useful in unit tests). */
  readonly useInlineEngine?: boolean | undefined;
  readonly defaultTimeoutMs?: number | undefined;
  /** Maximum distinct remote types fetched via `sap.navigation.typeMetadata` per client session. */
  readonly maxTypeMetadataFetches?: number | undefined;
}

export interface AbaplintRequestOptions {
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  /** When set, any earlier pending request with the same key is cancelled as stale. */
  readonly cancelPreviousKey?: string | undefined;
}

export interface AbaplintFetchMissingTypesInput {
  readonly apiClient: SapApiClient;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly missingTypes: readonly AbaplintMissingTypeRef[];
  readonly maxPerBatch?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface AbaplintFetchMissingTypesResult {
  readonly fetchedCount: number;
  readonly addedFiles: number;
  readonly remainingBudget: number;
}

export interface AbaplintClient {
  readonly mode: "worker" | "inline";
  syncFiles(
    files: readonly AbaplintVirtualFile[],
    opts?: { readonly replaceAll?: boolean | undefined } & AbaplintRequestOptions,
  ): Promise<AbaplintSyncResult>;
  resolveDefinition(
    request: AbaplintResolveRequest,
    opts?: AbaplintRequestOptions,
  ): Promise<AbaplintResolveResult>;
  getOutline(
    filename: string,
    opts?: AbaplintRequestOptions,
  ): Promise<readonly AbaplintOutlineNode[]>;
  getHoverInfo(
    request: AbaplintHoverRequest,
    opts?: AbaplintRequestOptions,
  ): Promise<AbaplintHoverInfo>;
  fetchMissingTypes(
    input: AbaplintFetchMissingTypesInput,
  ): Promise<AbaplintFetchMissingTypesResult>;
  getFetchedTypeCount(): number;
  reset(): Promise<void>;
  dispose(): void;
}

const DEFAULT_WORKER_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_TYPE_METADATA_FETCHES = 12;

function defaultCreateWorker(): AbaplintWorkerLike | null {
  if (typeof Worker === "undefined") return null;
  try {
    return new Worker(abaplintWorkerUrl, {
      type: "module",
    }) as unknown as AbaplintWorkerLike;
  } catch {
    return null;
  }
}

function synthesizeMetadataStubSource(item: SapNavigationTypeMetadataItem): string | null {
  if (item.source && item.source.trim().length > 0) {
    return item.source;
  }
  const type = item.objectType.trim().toUpperCase();
  const name = item.objectName.trim().toLowerCase();
  if (!name) return null;
  if (type === "INTF" || type === "INTERFACE") {
    const intfLines = item.interfaces.map((nested) => `  INTERFACES ${nested.toLowerCase()}.`);
    return [`INTERFACE ${name} PUBLIC.`, ...intfLines, "ENDINTERFACE."].join("\n");
  }
  const superClause = item.superclass?.trim()
    ? ` INHERITING FROM ${item.superclass.trim().toLowerCase()}`
    : "";
  const intfLines = item.interfaces.map((nested) => `    INTERFACES ${nested.toLowerCase()}.`);
  return [
    `CLASS ${name} DEFINITION PUBLIC${superClause} CREATE PUBLIC.`,
    "  PUBLIC SECTION.",
    ...intfLines,
    "ENDCLASS.",
    `CLASS ${name} IMPLEMENTATION.`,
    "ENDCLASS.",
  ].join("\n");
}

function metadataItemToVirtualFile(
  item: SapNavigationTypeMetadataItem,
): AbaplintVirtualFile | null {
  if (!item.found) return null;
  const source = synthesizeMetadataStubSource(item);
  if (!source) return null;
  const upperType = item.objectType.trim().toUpperCase();
  const isIntf = upperType === "INTF" || upperType === "INTERFACE";
  const normalizedName = item.objectName.trim().toLowerCase().replaceAll("/", "#");
  const filename = `${normalizedName}.${isIntf ? "intf" : "clas"}.abap`;
  return {
    filename,
    content: source,
    objectType: isIntf ? "INTF" : "CLAS",
    objectName: item.objectName.trim().toUpperCase(),
    dependency: true,
  };
}

type AbaplintWorkerPayload =
  | {
      readonly type: "syncFiles";
      readonly files: readonly AbaplintVirtualFile[];
      readonly replaceAll?: boolean | undefined;
    }
  | { readonly type: "resolveDefinition"; readonly request: AbaplintResolveRequest }
  | { readonly type: "getOutline"; readonly filename: string }
  | { readonly type: "getHoverInfo"; readonly request: AbaplintHoverRequest }
  | { readonly type: "reset" };

interface PendingCall {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason?: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly cancelKey?: string | undefined;
  readonly abortCleanup?: (() => void) | undefined;
}

export async function loadAbaplintEngine(): Promise<AbaplintEngine> {
  const mod = await import("./abaplintEngine");
  return mod.createAbaplintEngine();
}

export function createAbaplintClient(options: AbaplintClientOptions = {}): AbaplintClient {
  const defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_WORKER_TIMEOUT_MS;
  const maxTypeMetadataFetches =
    options.maxTypeMetadataFetches ?? DEFAULT_MAX_TYPE_METADATA_FETCHES;

  const preferInline = options.useInlineEngine === true;
  let worker: AbaplintWorkerLike | null = null;
  let workerInitialized = false;
  let inlineEnginePromise: Promise<AbaplintEngine> | null = null;
  let disposed = false;
  let nextId = 1;
  const pending = new Map<number, PendingCall>();
  const latestByKey = new Map<string, number>();
  const attemptedTypes = new Set<string>();
  let fetchedTypeCount = 0;

  const settlePending = (id: number): PendingCall | undefined => {
    const call = pending.get(id);
    if (!call) return undefined;
    pending.delete(id);
    clearTimeout(call.timer);
    call.abortCleanup?.();
    if (call.cancelKey && latestByKey.get(call.cancelKey) === id) {
      latestByKey.delete(call.cancelKey);
    }
    return call;
  };

  const rejectAllPending = (reason: Error) => {
    for (const id of Array.from(pending.keys())) {
      const call = settlePending(id);
      call?.reject(reason);
    }
  };

  const ensureWorker = (): AbaplintWorkerLike | null => {
    if (preferInline || disposed) return null;
    if (workerInitialized) return worker;
    workerInitialized = true;
    worker = (options.createWorker ?? defaultCreateWorker)();
    if (worker) {
      worker.onmessage = (event: MessageEvent<AbaplintWorkerResponse>) => {
        const msg = event.data;
        if (!msg || typeof msg !== "object") return;
        const call = settlePending(msg.id);
        if (!call) return;
        if (msg.ok) {
          call.resolve(msg.result);
        } else {
          call.reject(new Error(msg.error || "abaplint worker error"));
        }
      };
      worker.onerror = (event?: ErrorEvent) => {
        event?.preventDefault?.();
        // Fallback transparently to lazy inline engine if the worker crashes at runtime.
        const broken = worker;
        worker = null;
        broken?.terminate();
        rejectAllPending(new Error("abaplint worker crashed"));
      };
    }
    return worker;
  };

  const getInlineEngine = (): Promise<AbaplintEngine> => {
    if (!inlineEnginePromise) {
      inlineEnginePromise = loadAbaplintEngine();
    }
    return inlineEnginePromise;
  };

  const runInline = async <T>(message: AbaplintWorkerPayload): Promise<T> => {
    const engine = await getInlineEngine();
    if (disposed) {
      throw new DOMException("AbaplintClient disposed", "AbortError");
    }
    switch (message.type) {
      case "syncFiles":
        return engine.syncFiles(message.files, { replaceAll: message.replaceAll }) as T;
      case "resolveDefinition":
        return engine.resolveDefinition(message.request) as T;
      case "getOutline":
        return engine.getOutline(message.filename) as T;
      case "getHoverInfo":
        return engine.getHoverInfo(message.request) as T;
      case "reset":
        engine.reset();
        return { ok: true } as T;
    }
  };

  const invoke = <T>(
    message: AbaplintWorkerPayload,
    reqOpts?: AbaplintRequestOptions,
  ): Promise<T> => {
    if (disposed) {
      return Promise.reject(new Error("AbaplintClient is disposed"));
    }
    if (reqOpts?.signal?.aborted) {
      return Promise.reject(
        reqOpts.signal.reason instanceof Error
          ? reqOpts.signal.reason
          : new DOMException("Aborted", "AbortError"),
      );
    }

    if (reqOpts?.cancelPreviousKey) {
      const prevId = latestByKey.get(reqOpts.cancelPreviousKey);
      if (prevId !== undefined) {
        const prev = settlePending(prevId);
        prev?.reject(new DOMException("Superseded by newer request", "AbortError"));
      }
    }

    const activeWorker = ensureWorker();
    if (!activeWorker) {
      return Promise.resolve().then(async () => {
        if (disposed || reqOpts?.signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        return runInline<T>(message);
      });
    }

    const id = nextId;
    nextId += 1;
    const timeoutMs = reqOpts?.timeoutMs ?? defaultTimeoutMs;

    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        const call = settlePending(id);
        call?.reject(new DOMException("abaplint request timed out", "TimeoutError"));
      }, timeoutMs);

      let abortCleanup: (() => void) | undefined;
      if (reqOpts?.signal) {
        const onAbort = () => {
          const call = settlePending(id);
          call?.reject(
            reqOpts.signal?.reason instanceof Error
              ? reqOpts.signal.reason
              : new DOMException("Aborted", "AbortError"),
          );
        };
        reqOpts.signal.addEventListener("abort", onAbort, { once: true });
        abortCleanup = () => reqOpts.signal?.removeEventListener("abort", onAbort);
      }

      pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
        timer,
        cancelKey: reqOpts?.cancelPreviousKey,
        abortCleanup,
      });
      if (reqOpts?.cancelPreviousKey) {
        latestByKey.set(reqOpts.cancelPreviousKey, id);
      }
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Dedicated Worker.postMessage accepts only a message payload (not Window targetOrigin)
      activeWorker.postMessage({ ...message, id } as AbaplintWorkerRequest);
    });
  };

  return {
    get mode() {
      return !preferInline &&
        (worker !== null || (!workerInitialized && typeof Worker !== "undefined"))
        ? "worker"
        : "inline";
    },

    syncFiles(files, opts) {
      return invoke<AbaplintSyncResult>(
        { type: "syncFiles", files, replaceAll: opts?.replaceAll },
        opts,
      );
    },

    resolveDefinition(request, opts) {
      return invoke<AbaplintResolveResult>({ type: "resolveDefinition", request }, opts);
    },

    getOutline(filename, opts) {
      return invoke<readonly AbaplintOutlineNode[]>({ type: "getOutline", filename }, opts);
    },

    getHoverInfo(request, opts) {
      return invoke<AbaplintHoverInfo>({ type: "getHoverInfo", request }, opts);
    },

    async fetchMissingTypes(input) {
      const remainingBefore = Math.max(0, maxTypeMetadataFetches - fetchedTypeCount);
      if (remainingBefore <= 0 || input.missingTypes.length === 0) {
        return { fetchedCount: 0, addedFiles: 0, remainingBudget: remainingBefore };
      }

      const maxBatch = Math.min(remainingBefore, input.maxPerBatch ?? 6);
      const prioritized = [...input.missingTypes]
        .sort((left, right) => right.priority - left.priority)
        .filter((ref) => {
          const key = `${ref.objectType}:${ref.objectName.toUpperCase()}`;
          return !attemptedTypes.has(key);
        })
        .slice(0, maxBatch);

      if (prioritized.length === 0) {
        return { fetchedCount: 0, addedFiles: 0, remainingBudget: remainingBefore };
      }

      const targets: SapNavigationTypeMetadataTarget[] = prioritized.map((ref) => ({
        objectType: ref.objectType,
        objectName: ref.objectName.toUpperCase(),
      }));

      for (const ref of prioritized) {
        attemptedTypes.add(`${ref.objectType}:${ref.objectName.toUpperCase()}`);
      }
      fetchedTypeCount += prioritized.length;

      let addedFiles = 0;
      try {
        const result = await input.apiClient.request(
          "sap.navigation.typeMetadata",
          {
            ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            ...(input.profileId ? { profileId: input.profileId } : {}),
            ...(input.targetEnv && input.targetEnv !== "DEV" ? { targetEnv: input.targetEnv } : {}),
            targets,
            includeSource: true,
          },
          {
            signal: input.signal,
            timeoutMs: 12_000,
            caller: {
              surface: "editor",
              contributionId: "sap-inspect",
              ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
            },
          },
        );

        const virtualFiles: AbaplintVirtualFile[] = [];
        for (const item of result.items ?? []) {
          const file = metadataItemToVirtualFile(item);
          if (file) virtualFiles.push(file);
        }

        if (virtualFiles.length > 0 && !disposed) {
          const syncResult = await invoke<AbaplintSyncResult>(
            { type: "syncFiles", files: virtualFiles, replaceAll: false },
            { signal: input.signal },
          );
          addedFiles = syncResult.added + syncResult.updated;
        }
      } catch {
        // Lazy metadata loading is best-effort; caller falls back to sap.navigation.resolve.
      }

      return {
        fetchedCount: prioritized.length,
        addedFiles,
        remainingBudget: Math.max(0, maxTypeMetadataFetches - fetchedTypeCount),
      };
    },

    getFetchedTypeCount() {
      return fetchedTypeCount;
    },

    async reset() {
      attemptedTypes.clear();
      fetchedTypeCount = 0;
      await invoke<{ readonly ok: true }>({ type: "reset" });
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      rejectAllPending(new DOMException("AbaplintClient disposed", "AbortError"));
      if (worker) {
        worker.onmessage = null;
        worker.onerror = null;
        worker.terminate();
        worker = null;
      }
      if (inlineEnginePromise) {
        const pendingEngine = inlineEnginePromise;
        inlineEnginePromise = null;
        void pendingEngine.then((engine) => engine.reset()).catch(() => {});
      }
      attemptedTypes.clear();
    },
  };
}

export function useAbaplintClient(options?: AbaplintClientOptions): AbaplintClient {
  const [client] = useState<AbaplintClient>(() => createAbaplintClient(options));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- terminates the dedicated abaplint Web Worker when the owning component unmounts
  useEffect(() => {
    return () => {
      client.dispose();
    };
  }, [client]);

  return client;
}
