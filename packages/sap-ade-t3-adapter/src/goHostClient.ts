// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries; Effect services wrap them at the HTTP seam.
// oxlint-disable effecttsgo/extends-native-error -- Plain Node JSON-RPC transport error surfaced at the host boundary.
// oxlint-disable effecttsgo/global-timers -- Plain Node child-process grace and timeout timers outside Effect runtime.
import * as NodeAsyncHooks from "node:async_hooks";
import * as NodeChildProcess from "node:child_process";

import type { SapAdeAgentToolDefinition } from "@sap-ade/core";
import type {
  AuditQuery,
  AuditQueryResult,
  CreateWorktreeInput,
  RpcCaller,
  SapAdeMcpRoleProfile,
  SecretStorePort,
  StatusBarItemUpdate,
  WorkspacePort,
} from "@sap-ade/core/ports";
import { redactSapPayload, redactSapSecrets } from "./ports/eventBus.ts";
import {
  runWithSapAdeRpcCaller,
  sapAdeRpcCallerStore,
  type SapAdeRpcCallerStoreValue,
} from "./ports/workspaceT3.ts";
import type { SapAdeRpcResponse } from "./protocol.ts";

export const GO_HOST_PROTOCOL_VERSION = "1.0" as const;
export const GO_HOST_MAX_FRAME_BYTES = 36 * 1024 * 1024;

const DEFAULT_INITIALIZE_TIMEOUT_MS = 15_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 300_000;
const DEFAULT_SHUTDOWN_GRACE_MS = 2_000;
const DEFAULT_CANCEL_GRACE_MS = 1_000;
const MAX_STDERR_LINES = 20;
const MAX_STDERR_LINE_CHARS = 4_096;
const OVERSIZED_PREFIX_BYTES = 1_024;
const OVERSIZED_TAIL_BYTES = 256;

const JSONRPC_INVALID_REQUEST = -32600;
const JSONRPC_METHOD_NOT_FOUND = -32601;
const JSONRPC_INVALID_PARAMS = -32602;
const JSONRPC_SERVER_ERROR = -32000;
const JSONRPC_REQUEST_CANCELLED = -32800;

export interface GoHostRpcManifestEntry {
  readonly method: string;
  readonly access: "read-only" | "operate";
  readonly stateful?: boolean | undefined;
}

export interface GoHostCapabilities {
  readonly hostStorage: boolean;
  readonly hostSettings: boolean;
  readonly focusViaCaller: boolean;
  readonly openPanel: boolean;
  readonly statusBar: boolean;
  readonly registerCommands: boolean;
}

export interface GoHostInitConfig {
  readonly mcpServerName?: string | undefined;
  readonly diffDirectory?: string | undefined;
  readonly historyDirectory?: string | undefined;
  readonly viewDirectory?: string | undefined;
  readonly contextDirectory?: string | undefined;
  readonly contextSpillThresholdBytes?: number | undefined;
  readonly contextSpillMaxFiles?: number | undefined;
  readonly contextSpillMaxAgeMs?: number | undefined;
  readonly mcpRoleProfile?: SapAdeMcpRoleProfile | undefined;
  readonly publicationGitSubdir?: string | undefined;
  readonly legacyPublicationGitSubdirs?: readonly string[] | undefined;
  readonly auditLogFile?: string | undefined;
  readonly policyFileName?: string | undefined;
}

export interface GoHostInitializeResult {
  readonly protocolVersion: string;
  readonly coreVersion: string;
  readonly rpcManifest: readonly GoHostRpcManifestEntry[];
  readonly mcpTools: readonly SapAdeAgentToolDefinition[];
  readonly commands?: readonly string[] | undefined;
}

export interface GoHostUiNotifyParams {
  readonly title: string;
  readonly body?: string | undefined;
  readonly tone?: "info" | "warning" | "error" | "success" | undefined;
}

export interface GoHostStatusBarItemUpdate extends StatusBarItemUpdate {
  readonly workspaceId?: string | undefined;
}

export interface GoHostUiStatusBarParams {
  readonly items: readonly GoHostStatusBarItemUpdate[];
}

export interface GoHostUiOpenPanelParams {
  readonly panel: "sap" | "repository" | "operations" | string;
  readonly workspaceId?: string | undefined;
  readonly threadId?: string | undefined;
}

export interface GoHostEditorOpenLocalFileParams {
  readonly workspaceId: string;
  readonly relativePath: string;
  readonly readonly?: boolean | undefined;
}

export interface GoHostEditorOpenSapViewParams {
  readonly workspaceId: string;
  readonly viewKind: "diff" | "inspector" | "table" | "history";
  readonly snapshotPath: string;
  readonly viewId?: string | undefined;
  readonly token?: string | undefined;
  readonly document?: unknown;
}

export interface GoHostLogParams {
  readonly level: "debug" | "info" | "warn" | "error" | string;
  readonly message: string;
  readonly meta?: Record<string, unknown> | undefined;
}

export interface GoHostMcpIdentity {
  readonly worktreeRoot: string;
  readonly threadId?: string | undefined;
  readonly roleProfile?: SapAdeMcpRoleProfile | undefined;
}

export class GoHostJsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;

  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "GoHostJsonRpcError";
    this.code = code;
    if (data !== undefined) {
      this.data = data;
    }
  }
}

export interface GoHostClientOptions {
  readonly executable: string;
  readonly args?: readonly string[] | undefined;
  readonly stateDir: string;
  readonly hostName?: string | undefined;
  readonly capabilities?: Partial<GoHostCapabilities> | undefined;
  readonly config?: GoHostInitConfig | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
  readonly cwd?: string | undefined;
  readonly secrets: SecretStorePort;
  readonly workspace: WorkspacePort;
  readonly onUiEvent?: ((topic: string, payload: Record<string, unknown>) => void) | undefined;
  readonly onUiNotify?: ((params: GoHostUiNotifyParams) => void) | undefined;
  readonly onUiStatusBar?: ((params: GoHostUiStatusBarParams) => void) | undefined;
  readonly onUiOpenPanel?: ((params: GoHostUiOpenPanelParams) => void) | undefined;
  readonly onEditorOpenLocalFile?: ((params: GoHostEditorOpenLocalFileParams) => void) | undefined;
  readonly onEditorOpenSapView?: ((params: GoHostEditorOpenSapViewParams) => unknown) | undefined;
  readonly onHostLog?: ((params: GoHostLogParams) => void) | undefined;
  readonly onStderr?: ((line: string) => void) | undefined;
  readonly onExit?:
    | ((info: {
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
        readonly error?: Error | undefined;
      }) => void)
    | undefined;
  readonly maxFrameBytes?: number | undefined;
  readonly initializeTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly shutdownGraceMs?: number | undefined;
  readonly cancelGraceMs?: number | undefined;
}

export interface SapAdeGoHostClient {
  readonly protocolVersion: string;
  readonly coreVersion: string;
  readonly rpcManifest: readonly GoHostRpcManifestEntry[];
  readonly mcpTools: readonly SapAdeAgentToolDefinition[];
  readonly commands?: readonly string[] | undefined;
  readonly exited: boolean;
  rpcCall(
    method: string,
    params: unknown,
    caller: RpcCaller,
    signal?: AbortSignal,
  ): Promise<SapAdeRpcResponse>;
  mcpRequest(
    identity: GoHostMcpIdentity,
    message: Record<string, unknown>,
    signal?: AbortSignal,
    timeoutMs?: number,
  ): Promise<{ readonly response: unknown }>;
  auditQuery(query?: AuditQuery, signal?: AbortSignal): Promise<AuditQueryResult>;
  settingsGetAll(signal?: AbortSignal): Promise<Record<string, unknown>>;
  settingsSet(key: string, value: unknown, signal?: AbortSignal): Promise<void>;
  executeCommand(name: string, args?: unknown, signal?: AbortSignal): Promise<unknown>;
  notifyWorkspaceChanged(event?: { readonly workspaceId?: string | undefined }): void;
  notifyWorkspaceRemoved(event: {
    readonly workspaceId?: string | undefined;
    readonly workspaceListId?: string | undefined;
  }): void;
  shutdown(): Promise<void>;
}

interface PendingRequest {
  readonly method: string;
  readonly workspaceId?: string | undefined;
  readonly callerStore?: SapAdeRpcCallerStoreValue | undefined;
  readonly runInCallerAsyncContext: <R>(fn: () => R) => R;
  readonly pendingTasks: Array<Promise<void>>;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly cleanup: () => void;
  cancelTimer?: ReturnType<typeof setTimeout> | undefined;
}

interface QueuedWrite {
  readonly data: string;
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0;

const isNotifyTone = (value: unknown): value is "info" | "warning" | "error" | "success" =>
  value === "info" || value === "warning" || value === "error" || value === "success";

const isSapViewKind = (value: unknown): value is "diff" | "inspector" | "table" | "history" =>
  value === "diff" || value === "inspector" || value === "table" || value === "history";

const createCancelledError = (): GoHostJsonRpcError =>
  new GoHostJsonRpcError(JSONRPC_REQUEST_CANCELLED, "Request cancelled");

const parseToolExecution = (value: unknown): SapAdeAgentToolDefinition["execution"] | undefined => {
  if (!isRecord(value)) return undefined;
  const taskSupport = value.taskSupport;
  if (taskSupport === "optional" || taskSupport === "required" || taskSupport === "forbidden") {
    return { taskSupport };
  }
  return undefined;
};

const parseInitializeResult = (value: unknown): GoHostInitializeResult => {
  if (!isRecord(value)) {
    throw new Error("Invalid initialize response from Go host: expected object");
  }
  if (typeof value.protocolVersion !== "string" || typeof value.coreVersion !== "string") {
    throw new Error("Invalid initialize response from Go host: missing version fields");
  }
  if (!Array.isArray(value.rpcManifest) || !Array.isArray(value.mcpTools)) {
    throw new Error("Invalid initialize response from Go host: missing manifest or tools");
  }
  const rpcManifest: GoHostRpcManifestEntry[] = [];
  for (const entry of value.rpcManifest) {
    if (
      !isRecord(entry) ||
      typeof entry.method !== "string" ||
      (entry.access !== "read-only" && entry.access !== "operate")
    ) {
      throw new Error("Invalid initialize response from Go host: malformed rpcManifest entry");
    }
    rpcManifest.push({
      method: entry.method,
      access: entry.access,
      ...(typeof entry.stateful === "boolean" ? { stateful: entry.stateful } : {}),
    });
  }
  const mcpTools: SapAdeAgentToolDefinition[] = [];
  for (const tool of value.mcpTools) {
    if (!isRecord(tool) || typeof tool.name !== "string") {
      throw new Error("Invalid initialize response from Go host: malformed mcpTools entry");
    }
    const execution = parseToolExecution(tool.execution);
    mcpTools.push({
      name: tool.name,
      ...(typeof tool.description === "string" ? { description: tool.description } : {}),
      ...(isRecord(tool.inputSchema) ? { inputSchema: tool.inputSchema } : {}),
      ...(isRecord(tool.outputSchema) ? { outputSchema: tool.outputSchema } : {}),
      ...(isRecord(tool.annotations) ? { annotations: tool.annotations } : {}),
      ...(execution === undefined ? {} : { execution }),
    });
  }
  let commands: readonly string[] | undefined;
  if (value.commands !== undefined) {
    if (!Array.isArray(value.commands) || !value.commands.every((cmd) => typeof cmd === "string")) {
      throw new Error("Invalid initialize response from Go host: malformed commands list");
    }
    commands = value.commands;
  }
  return {
    protocolVersion: value.protocolVersion,
    coreVersion: value.coreVersion,
    rpcManifest,
    mcpTools,
    ...(commands === undefined ? {} : { commands }),
  };
};

const safeInvoke = (fn: () => void): void => {
  try {
    fn();
  } catch {
    // Host UI callbacks must never tear down the stdio reader loop.
  }
};

const extractFrameIdFromFragment = (fragment: string): string | number | null => {
  const match = /"id"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|(-?\d+))/.exec(fragment);
  if (!match) return null;
  if (match[1] !== undefined) {
    try {
      const parsed: unknown = JSON.parse(`"${match[1]}"`);
      return typeof parsed === "string" ? parsed : null;
    } catch {
      return null;
    }
  }
  if (match[2] !== undefined) {
    const parsed = Number(match[2]);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
};

const collectBoundedPrefix = (
  chunks: readonly Buffer[],
  extra: Buffer,
  maxBytes: number,
): Buffer => {
  const parts: Buffer[] = [];
  let remaining = maxBytes;
  for (const chunk of chunks) {
    if (remaining <= 0) break;
    const slice = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
    if (slice.byteLength > 0) {
      parts.push(slice);
      remaining -= slice.byteLength;
    }
  }
  if (remaining > 0 && extra.byteLength > 0) {
    parts.push(extra.byteLength > remaining ? extra.subarray(0, remaining) : extra);
  }
  return parts.length === 1 ? parts[0]! : Buffer.concat(parts);
};

const collectBoundedTail = (prev: Buffer, next: Buffer, maxBytes: number): Buffer => {
  if (next.byteLength >= maxBytes) {
    return next.subarray(next.byteLength - maxBytes);
  }
  const combined = prev.byteLength === 0 ? next : Buffer.concat([prev, next]);
  return combined.byteLength > maxBytes
    ? combined.subarray(combined.byteLength - maxBytes)
    : combined;
};

export async function createSapAdeGoHostClient(
  options: GoHostClientOptions,
): Promise<SapAdeGoHostClient> {
  const maxFrameBytes = options.maxFrameBytes ?? GO_HOST_MAX_FRAME_BYTES;
  const initializeTimeoutMs = options.initializeTimeoutMs ?? DEFAULT_INITIALIZE_TIMEOUT_MS;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const shutdownGraceMs = options.shutdownGraceMs ?? DEFAULT_SHUTDOWN_GRACE_MS;
  const cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;

  const args = options.args ?? ["host", "--state-dir", options.stateDir];
  const capabilities: GoHostCapabilities = {
    hostStorage: options.capabilities?.hostStorage ?? false,
    hostSettings: options.capabilities?.hostSettings ?? false,
    focusViaCaller: options.capabilities?.focusViaCaller ?? true,
    openPanel: options.capabilities?.openPanel ?? true,
    statusBar: options.capabilities?.statusBar ?? true,
    registerCommands: options.capabilities?.registerCommands ?? false,
  };

  const child = NodeChildProcess.spawn(options.executable, [...args], {
    stdio: ["pipe", "pipe", "pipe"],
    env: options.env as NodeJS.ProcessEnv | undefined,
    cwd: options.cwd,
    windowsHide: true,
  });

  let exited = false;
  let exitInfo: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly error?: Error | undefined;
  } | null = null;
  let exitReported = false;
  let spawnError: Error | undefined;
  let shutdownPromise: Promise<void> | null = null;
  let nextRequestSeq = 0;

  const stderrTail: string[] = [];
  let stderrPartial = "";

  const pending = new Map<string, PendingRequest>();
  const incomingControllers = new Map<string, AbortController>();
  const writeQueue: QueuedWrite[] = [];
  let drainingWrites = false;

  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const buildExitError = (prefix = "Go host process exited"): Error => {
    const parts: string[] = [prefix];
    if (exitInfo?.error !== undefined) {
      parts.push(`error=${redactSapSecrets(exitInfo.error.message)}`);
    } else if (exitInfo !== null) {
      if (exitInfo.code !== null) parts.push(`code=${exitInfo.code}`);
      if (exitInfo.signal !== null) parts.push(`signal=${exitInfo.signal}`);
    }
    if (stderrTail.length > 0) {
      parts.push(`stderr=${redactSapSecrets(stderrTail.join(" | "))}`);
    }
    return new Error(parts.join(" "));
  };

  const failPendingAndWrites = (error: Error): void => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      if (entry.cancelTimer !== undefined) clearTimeout(entry.cancelTimer);
      entry.cleanup();
      entry.reject(error);
    }
    for (const controller of incomingControllers.values()) {
      controller.abort();
    }
    incomingControllers.clear();
    while (writeQueue.length > 0) {
      const queued = writeQueue.shift();
      queued?.reject(error);
    }
  };

  const markExited = (code: number | null, signal: NodeJS.Signals | null, error?: Error): void => {
    if (!exited) {
      exited = true;
      exitInfo = {
        code,
        signal,
        ...(error !== undefined
          ? { error }
          : spawnError !== undefined
            ? { error: spawnError }
            : {}),
      };
      failPendingAndWrites(buildExitError());
      resolveExit();
    }
    if (!exitReported && exitInfo !== null) {
      exitReported = true;
      safeInvoke(() => options.onExit?.(exitInfo!));
    }
  };

  child.stdin.on("error", () => {
    // Broken pipe / EPIPE is surfaced via write queue rejection and process exit.
  });

  child.on("error", (err) => {
    spawnError = err;
    markExited(null, null, err);
  });

  child.on("exit", (code, signal) => {
    markExited(code, signal);
  });

  child.on("close", (code, signal) => {
    markExited(code, signal);
  });

  const recordStderrLine = (rawLine: string): void => {
    const trimmed =
      rawLine.length > MAX_STDERR_LINE_CHARS ? rawLine.slice(0, MAX_STDERR_LINE_CHARS) : rawLine;
    const redacted = redactSapSecrets(trimmed);
    stderrTail.push(redacted);
    if (stderrTail.length > MAX_STDERR_LINES) {
      stderrTail.shift();
    }
    safeInvoke(() => options.onStderr?.(redacted));
  };

  child.stderr.on("data", (chunk: Buffer) => {
    stderrPartial += chunk.toString("utf8");
    let newlineIndex = stderrPartial.indexOf("\n");
    while (newlineIndex !== -1) {
      const line = stderrPartial.slice(0, newlineIndex).replace(/\r$/, "");
      stderrPartial = stderrPartial.slice(newlineIndex + 1);
      if (line.length > 0) recordStderrLine(line);
      newlineIndex = stderrPartial.indexOf("\n");
    }
    if (stderrPartial.length > MAX_STDERR_LINE_CHARS) {
      recordStderrLine(stderrPartial);
      stderrPartial = "";
    }
  });

  child.stderr.on("end", () => {
    const tail = stderrPartial.replace(/\r$/, "");
    stderrPartial = "";
    if (tail.length > 0) recordStderrLine(tail);
  });

  const writeOneChunk = (data: string): Promise<void> =>
    new Promise<void>((resolve, reject) => {
      if (exited || child.stdin.destroyed || !child.stdin.writable) {
        reject(buildExitError("Go host stdin is not writable"));
        return;
      }
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        child.stdin.off("error", onError);
        child.stdin.off("close", onClose);
        child.stdin.off("drain", onDrain);
        if (err !== undefined) {
          reject(err);
        } else {
          resolve();
        }
      };
      const onError = (err: Error) => finish(err);
      const onClose = () => finish(buildExitError("Go host stdin closed while writing"));
      const onDrain = () => finish();

      child.stdin.once("error", onError);
      child.stdin.once("close", onClose);
      let writeReturned = false;
      let needsDrain = false;
      let writeCompleted = false;
      const ok = child.stdin.write(data, "utf8", (err) => {
        if (err) {
          finish(err);
          return;
        }
        writeCompleted = true;
        if (writeReturned && !needsDrain) {
          finish();
        }
      });
      writeReturned = true;
      if (!ok) {
        needsDrain = true;
        child.stdin.once("drain", onDrain);
      } else if (writeCompleted) {
        finish();
      }
    });

  const drainWriteQueue = async (): Promise<void> => {
    if (drainingWrites) return;
    drainingWrites = true;
    try {
      while (writeQueue.length > 0) {
        const item = writeQueue.shift()!;
        try {
          await writeOneChunk(item.data);
          item.resolve();
        } catch (err) {
          item.reject(err instanceof Error ? err : new Error(String(err)));
        }
      }
    } finally {
      drainingWrites = false;
      if (writeQueue.length > 0) {
        void drainWriteQueue();
      }
    }
  };

  const enqueueFrame = (frame: unknown): Promise<void> => {
    if (exited) {
      return Promise.reject(buildExitError());
    }
    const serialized = JSON.stringify(frame);
    if (Buffer.byteLength(serialized, "utf8") > maxFrameBytes) {
      return Promise.reject(
        new GoHostJsonRpcError(
          JSONRPC_INVALID_REQUEST,
          `Outgoing frame exceeds maximum allowed size (${maxFrameBytes} bytes)`,
        ),
      );
    }
    return new Promise<void>((resolve, reject) => {
      writeQueue.push({ data: `${serialized}\n`, resolve, reject });
      void drainWriteQueue();
    });
  };

  const sendNotification = (method: string, params?: unknown): void => {
    if (exited) return;
    const frame =
      params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params };
    enqueueFrame(frame).catch(() => {
      // Best-effort notification; transport closure is handled via process exit.
    });
  };

  const sendRequest = <T>(
    method: string,
    params: unknown,
    signal?: AbortSignal,
    timeoutMs?: number,
    callerStore?: SapAdeRpcCallerStoreValue | undefined,
    workspaceId?: string | undefined,
  ): Promise<T> => {
    if (exited) {
      return Promise.reject(buildExitError());
    }
    if (signal?.aborted) {
      return Promise.reject(createCancelledError());
    }

    const id = `h-${++nextRequestSeq}`;
    const frame = { jsonrpc: "2.0", id, method, params };
    const serialized = JSON.stringify(frame);
    if (Buffer.byteLength(serialized, "utf8") > maxFrameBytes) {
      return Promise.reject(
        new GoHostJsonRpcError(
          JSONRPC_INVALID_REQUEST,
          `Outgoing frame exceeds maximum allowed size (${maxFrameBytes} bytes)`,
        ),
      );
    }

    const runInCallerAsyncContext = NodeAsyncHooks.AsyncLocalStorage.snapshot();

    return new Promise<T>((resolve, reject) => {
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

      const onAbort = () => {
        const entry = pending.get(id);
        if (entry === undefined) return;
        sendNotification("$/cancelRequest", { id });
        entry.cancelTimer = setTimeout(() => {
          const current = pending.get(id);
          if (current === undefined) return;
          pending.delete(id);
          current.cleanup();
          current.reject(createCancelledError());
        }, cancelGraceMs);
        entry.cancelTimer.unref?.();
      };

      const cleanup = () => {
        if (timeoutHandle !== undefined) {
          clearTimeout(timeoutHandle);
          timeoutHandle = undefined;
        }
        signal?.removeEventListener("abort", onAbort);
      };

      const entry: PendingRequest = {
        method,
        ...(workspaceId === undefined ? {} : { workspaceId }),
        ...(callerStore === undefined ? {} : { callerStore }),
        runInCallerAsyncContext,
        pendingTasks: [],
        resolve: (value) => resolve(value as T),
        reject,
        cleanup,
      };
      pending.set(id, entry);

      if (signal !== undefined) {
        signal.addEventListener("abort", onAbort, { once: true });
      }

      if (timeoutMs !== undefined) {
        timeoutHandle = setTimeout(() => {
          const current = pending.get(id);
          if (current === undefined) return;
          pending.delete(id);
          if (current.cancelTimer !== undefined) clearTimeout(current.cancelTimer);
          current.cleanup();
          sendNotification("$/cancelRequest", { id });
          current.reject(new Error(`Go host request "${method}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
        timeoutHandle.unref?.();
      }

      new Promise<void>((writeResolve, writeReject) => {
        writeQueue.push({ data: `${serialized}\n`, resolve: writeResolve, reject: writeReject });
        void drainWriteQueue();
      }).catch((err: unknown) => {
        const current = pending.get(id);
        if (current === undefined) return;
        pending.delete(id);
        if (current.cancelTimer !== undefined) clearTimeout(current.cancelTimer);
        current.cleanup();
        current.reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  };

  const resolveReverseCallerStore = (
    params: unknown,
  ):
    | { readonly mode: "use"; readonly store: SapAdeRpcCallerStoreValue }
    | { readonly mode: "direct" }
    | { readonly mode: "ambiguous" } => {
    if (sapAdeRpcCallerStore.getStore() !== undefined) {
      return { mode: "direct" };
    }
    if (isRecord(params)) {
      const correlatedId = isNonEmptyString(params.requestId)
        ? params.requestId
        : isNonEmptyString(params.rpcRequestId)
          ? params.rpcRequestId
          : undefined;
      if (correlatedId !== undefined) {
        const matched = pending.get(correlatedId);
        if (matched?.callerStore !== undefined) {
          return { mode: "use", store: matched.callerStore };
        }
      }
    }
    const activeStores: SapAdeRpcCallerStoreValue[] = [];
    for (const entry of pending.values()) {
      if (entry.method === "rpc.call" && entry.callerStore !== undefined) {
        activeStores.push(entry.callerStore);
      }
    }
    if (activeStores.length === 0) {
      return { mode: "direct" };
    }
    const first = activeStores[0]!;
    if (activeStores.length === 1) {
      return { mode: "use", store: first };
    }
    const firstWorkspaceId = first.caller?.workspaceId;
    const firstThreadId = first.caller?.threadId;
    const sameTarget = activeStores.every(
      (store) =>
        store.caller?.workspaceId === firstWorkspaceId && store.caller?.threadId === firstThreadId,
    );
    if (!sameTarget) {
      return { mode: "ambiguous" };
    }
    return {
      mode: "use",
      store: {
        ...first,
        canOperate: activeStores.every((store) => store.canOperate),
        isMutating: activeStores.some((store) => store.isMutating === true),
      },
    };
  };

  const dispatchReverseMethod = async (method: string, params: unknown): Promise<unknown> => {
    switch (method) {
      case "host.secrets.protectionStatus":
        return await options.secrets.protectionStatus();

      case "host.secrets.get": {
        if (!isRecord(params) || !isNonEmptyString(params.key)) {
          throw new GoHostJsonRpcError(
            JSONRPC_INVALID_PARAMS,
            "host.secrets.get requires a non-empty string key",
          );
        }
        return { value: await options.secrets.get(params.key) };
      }

      case "host.secrets.set": {
        if (
          !isRecord(params) ||
          !isNonEmptyString(params.key) ||
          typeof params.value !== "string"
        ) {
          throw new GoHostJsonRpcError(
            JSONRPC_INVALID_PARAMS,
            "host.secrets.set requires non-empty string key and string value",
          );
        }
        return await options.secrets.set(params.key, params.value);
      }

      case "host.secrets.delete": {
        if (!isRecord(params) || !isNonEmptyString(params.key)) {
          throw new GoHostJsonRpcError(
            JSONRPC_INVALID_PARAMS,
            "host.secrets.delete requires a non-empty string key",
          );
        }
        return await options.secrets.delete(params.key);
      }

      case "host.workspace.listProjects":
        return await options.workspace.listProjects();

      case "host.workspace.listWorkspaces":
        return await options.workspace.listWorkspaces();

      case "host.workspace.readFocusedContext": {
        const resolved = resolveReverseCallerStore(params);
        if (resolved.mode === "ambiguous") return null;
        if (resolved.mode === "use") {
          return await runWithSapAdeRpcCaller(resolved.store, () =>
            options.workspace.readFocusedContext(),
          );
        }
        return await options.workspace.readFocusedContext();
      }

      case "host.workspace.createWorktree": {
        if (
          !isRecord(params) ||
          !isNonEmptyString(params.projectId) ||
          !isNonEmptyString(params.name) ||
          (params.hostId !== undefined && typeof params.hostId !== "string") ||
          (params.baseBranch !== undefined && typeof params.baseBranch !== "string")
        ) {
          throw new GoHostJsonRpcError(
            JSONRPC_INVALID_PARAMS,
            "host.workspace.createWorktree requires projectId and name strings",
          );
        }
        const input: CreateWorktreeInput = {
          projectId: params.projectId,
          name: params.name,
          ...(params.hostId !== undefined ? { hostId: params.hostId } : {}),
          ...(params.baseBranch !== undefined ? { baseBranch: params.baseBranch } : {}),
        };
        return await options.workspace.createWorktree(input);
      }

      case "host.workspace.openWorkspace": {
        if (!isRecord(params) || !isNonEmptyString(params.workspaceId)) {
          throw new GoHostJsonRpcError(
            JSONRPC_INVALID_PARAMS,
            "host.workspace.openWorkspace requires a non-empty string workspaceId",
          );
        }
        return { opened: await options.workspace.openWorkspace(params.workspaceId) };
      }

      default:
        throw new GoHostJsonRpcError(
          JSONRPC_METHOD_NOT_FOUND,
          `Unknown host callback method: ${method}`,
        );
    }
  };

  const handleReverseRequest = async (
    id: string | number,
    method: string,
    params: unknown,
  ): Promise<void> => {
    const idKey = String(id);
    const controller = new AbortController();
    incomingControllers.set(idKey, controller);
    try {
      const result = await dispatchReverseMethod(method, params);
      if (controller.signal.aborted) {
        await enqueueFrame({
          jsonrpc: "2.0",
          id,
          error: { code: JSONRPC_REQUEST_CANCELLED, message: "Request cancelled" },
        }).catch(() => undefined);
        return;
      }
      await enqueueFrame({ jsonrpc: "2.0", id, result }).catch(() => undefined);
    } catch (err) {
      const rpcError =
        err instanceof GoHostJsonRpcError
          ? {
              code: err.code,
              message: redactSapSecrets(err.message),
              ...(err.data !== undefined ? { data: err.data } : {}),
            }
          : {
              code: JSONRPC_SERVER_ERROR,
              message: redactSapSecrets(err instanceof Error ? err.message : String(err)),
            };
      await enqueueFrame({ jsonrpc: "2.0", id, error: rpcError }).catch(() => undefined);
    } finally {
      incomingControllers.delete(idKey);
    }
  };

  const handleNotification = (method: string, params: unknown): void => {
    switch (method) {
      case "$/cancelRequest": {
        if (isRecord(params) && (typeof params.id === "string" || typeof params.id === "number")) {
          incomingControllers.get(String(params.id))?.abort();
        }
        return;
      }

      case "ui.event": {
        if (isRecord(params) && typeof params.topic === "string") {
          const payload = isRecord(params.payload) ? redactSapPayload(params.payload) : {};
          safeInvoke(() => options.onUiEvent?.(params.topic as string, payload));
        }
        return;
      }

      case "ui.notify": {
        if (isRecord(params) && typeof params.title === "string") {
          const notifyParams: GoHostUiNotifyParams = {
            title: redactSapSecrets(params.title),
            ...(typeof params.body === "string" ? { body: redactSapSecrets(params.body) } : {}),
            ...(isNotifyTone(params.tone) ? { tone: params.tone } : {}),
          };
          safeInvoke(() => options.onUiNotify?.(notifyParams));
        }
        return;
      }

      case "ui.statusBar": {
        if (isRecord(params) && Array.isArray(params.items)) {
          const items: GoHostStatusBarItemUpdate[] = [];
          for (const rawItem of params.items) {
            if (
              !isRecord(rawItem) ||
              typeof rawItem.id !== "string" ||
              typeof rawItem.visible !== "boolean"
            ) {
              continue;
            }
            items.push({
              id: rawItem.id,
              visible: rawItem.visible,
              ...(typeof rawItem.text === "string" ? { text: rawItem.text } : {}),
              ...(typeof rawItem.tooltip === "string" ? { tooltip: rawItem.tooltip } : {}),
              ...(typeof rawItem.tone === "string" ? { tone: rawItem.tone } : {}),
              ...(typeof rawItem.command === "string" ? { command: rawItem.command } : {}),
              ...(typeof rawItem.workspaceId === "string"
                ? { workspaceId: rawItem.workspaceId }
                : {}),
            });
          }
          const statusBarParams: GoHostUiStatusBarParams = { items };
          safeInvoke(() => options.onUiStatusBar?.(statusBarParams));
        }
        return;
      }

      case "ui.openPanel": {
        if (isRecord(params) && typeof params.panel === "string") {
          const openPanelParams: GoHostUiOpenPanelParams = {
            panel: params.panel,
            ...(typeof params.workspaceId === "string" ? { workspaceId: params.workspaceId } : {}),
            ...(typeof params.threadId === "string" ? { threadId: params.threadId } : {}),
          };
          safeInvoke(() => options.onUiOpenPanel?.(openPanelParams));
        }
        return;
      }

      case "editor.openLocalFile": {
        if (
          isRecord(params) &&
          typeof params.workspaceId === "string" &&
          typeof params.relativePath === "string"
        ) {
          const openFileParams: GoHostEditorOpenLocalFileParams = {
            workspaceId: params.workspaceId,
            relativePath: params.relativePath,
            ...(typeof params.readonly === "boolean" ? { readonly: params.readonly } : {}),
          };
          safeInvoke(() => options.onEditorOpenLocalFile?.(openFileParams));
        }
        return;
      }

      case "editor.openSapView": {
        if (
          isRecord(params) &&
          typeof params.workspaceId === "string" &&
          isSapViewKind(params.viewKind) &&
          typeof params.snapshotPath === "string"
        ) {
          const openViewParams: GoHostEditorOpenSapViewParams = {
            workspaceId: params.workspaceId,
            viewKind: params.viewKind,
            snapshotPath: params.snapshotPath,
            ...(typeof params.viewId === "string" ? { viewId: params.viewId } : {}),
            ...(typeof params.token === "string" ? { token: params.token } : {}),
            ...(params.document !== undefined ? { document: params.document } : {}),
          };
          const correlatedId = isNonEmptyString(params.requestId)
            ? params.requestId
            : isNonEmptyString(params.rpcRequestId)
              ? params.rpcRequestId
              : undefined;
          let matched: PendingRequest | undefined =
            correlatedId !== undefined ? pending.get(correlatedId) : undefined;
          if (matched === undefined) {
            const activeRpcCalls: PendingRequest[] = [];
            for (const entry of pending.values()) {
              if (entry.method === "rpc.call") activeRpcCalls.push(entry);
            }
            const sameWorkspace = activeRpcCalls.filter(
              (entry) =>
                entry.workspaceId === openViewParams.workspaceId ||
                entry.callerStore?.caller?.workspaceId === openViewParams.workspaceId,
            );
            if (sameWorkspace.length === 1) {
              matched = sameWorkspace[0];
            } else if (sameWorkspace.length === 0 && activeRpcCalls.length === 1) {
              matched = activeRpcCalls[0];
            }
          }
          const toPendingTask = (value: unknown): Promise<void> | undefined => {
            if (
              value !== null &&
              (typeof value === "object" || typeof value === "function") &&
              "then" in value &&
              typeof (value as PromiseLike<unknown>).then === "function"
            ) {
              return Promise.resolve(value).then(
                () => undefined,
                () => undefined,
              );
            }
            return undefined;
          };
          if (matched !== undefined) {
            let task: Promise<void> | undefined;
            try {
              task = toPendingTask(
                matched.runInCallerAsyncContext(() =>
                  options.onEditorOpenSapView?.(openViewParams),
                ),
              );
            } catch {
              task = undefined;
            }
            if (task !== undefined) {
              matched.pendingTasks.push(task);
            }
          } else {
            safeInvoke(() => {
              const task = toPendingTask(options.onEditorOpenSapView?.(openViewParams));
              if (task !== undefined) {
                void task;
              }
            });
          }
        }
        return;
      }

      case "host.log": {
        if (isRecord(params) && typeof params.message === "string") {
          const logParams: GoHostLogParams = {
            level: typeof params.level === "string" ? params.level : "info",
            message: redactSapSecrets(params.message),
            ...(isRecord(params.meta) ? { meta: redactSapPayload(params.meta) } : {}),
          };
          safeInvoke(() => options.onHostLog?.(logParams));
        }
        return;
      }

      default:
        return;
    }
  };

  const handleIncomingMessage = (rawLine: string): void => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(rawLine);
    } catch {
      safeInvoke(() =>
        options.onHostLog?.({
          level: "error",
          message: "Received malformed JSON frame from Go host",
        }),
      );
      return;
    }

    if (!isRecord(parsed)) return;

    const hasId =
      parsed.id !== undefined &&
      parsed.id !== null &&
      (typeof parsed.id === "string" || typeof parsed.id === "number");
    const hasMethod = typeof parsed.method === "string";

    if (hasMethod && hasId) {
      void handleReverseRequest(
        parsed.id as string | number,
        parsed.method as string,
        parsed.params,
      );
      return;
    }

    if (hasMethod && !hasId) {
      handleNotification(parsed.method as string, parsed.params);
      return;
    }

    if (hasId && !hasMethod) {
      const idKey = String(parsed.id);
      const entry = pending.get(idKey);
      if (entry === undefined) return;
      pending.delete(idKey);
      if (entry.cancelTimer !== undefined) clearTimeout(entry.cancelTimer);
      entry.cleanup();

      const settle = () => {
        if (isRecord(parsed.error)) {
          const code =
            typeof parsed.error.code === "number" ? parsed.error.code : JSONRPC_SERVER_ERROR;
          const message = redactSapSecrets(
            typeof parsed.error.message === "string" ? parsed.error.message : "JSON-RPC error",
          );
          entry.reject(new GoHostJsonRpcError(code, message, parsed.error.data));
        } else {
          entry.resolve(parsed.result);
        }
      };

      if (entry.pendingTasks.length > 0) {
        void Promise.allSettled(entry.pendingTasks).then(settle);
      } else {
        settle();
      }
    }
  };

  const handleOversizedIncomingFrame = (prefix: string, tail: string): void => {
    safeInvoke(() =>
      options.onHostLog?.({
        level: "error",
        message: `Incoming frame from Go host exceeded maximum allowed size (${maxFrameBytes} bytes)`,
      }),
    );
    enqueueFrame({
      jsonrpc: "2.0",
      id: null,
      error: {
        code: JSONRPC_INVALID_REQUEST,
        message: "Frame exceeds maximum allowed size",
      },
    }).catch(() => undefined);

    const extractedId = extractFrameIdFromFragment(prefix) ?? extractFrameIdFromFragment(tail);
    let targetIdKey: string | undefined;
    if (extractedId !== null && pending.has(String(extractedId))) {
      targetIdKey = String(extractedId);
    } else if (!/"method"\s*:/.test(prefix) && pending.size === 1) {
      targetIdKey = pending.keys().next().value;
    }

    if (targetIdKey !== undefined) {
      const entry = pending.get(targetIdKey);
      if (entry !== undefined) {
        pending.delete(targetIdKey);
        if (entry.cancelTimer !== undefined) clearTimeout(entry.cancelTimer);
        entry.cleanup();
        entry.reject(
          new GoHostJsonRpcError(
            JSONRPC_INVALID_REQUEST,
            `FRAME_TOO_LARGE: Incoming frame from Go host exceeded maximum allowed size (${maxFrameBytes} bytes)`,
            { code: "FRAME_TOO_LARGE", maxFrameBytes },
          ),
        );
      }
    }
  };

  // Accumulate raw bytes with a hard cap so an oversized frame cannot exhaust host memory.
  let lineChunks: Buffer[] = [];
  let lineBytes = 0;
  let discardingOversized = false;
  let oversizedPrefix: Buffer = Buffer.alloc(0);
  let oversizedTail: Buffer = Buffer.alloc(0);

  child.stdout.on("data", (chunk: Buffer) => {
    let offset = 0;
    while (offset < chunk.byteLength) {
      const nlIndex = chunk.indexOf(0x0a, offset);
      if (nlIndex === -1) {
        const rest = chunk.subarray(offset);
        if (discardingOversized) {
          oversizedTail = collectBoundedTail(oversizedTail, rest, OVERSIZED_TAIL_BYTES);
        } else if (lineBytes + rest.byteLength > maxFrameBytes) {
          discardingOversized = true;
          oversizedPrefix = collectBoundedPrefix(lineChunks, rest, OVERSIZED_PREFIX_BYTES);
          const seed = lineChunks.length === 0 ? rest : Buffer.concat([...lineChunks, rest]);
          oversizedTail = collectBoundedTail(Buffer.alloc(0), seed, OVERSIZED_TAIL_BYTES);
          lineChunks = [];
          lineBytes = 0;
        } else if (rest.byteLength > 0) {
          lineChunks.push(rest);
          lineBytes += rest.byteLength;
        }
        break;
      }

      const segment = chunk.subarray(offset, nlIndex);
      offset = nlIndex + 1;

      if (discardingOversized) {
        const finalTail = collectBoundedTail(oversizedTail, segment, OVERSIZED_TAIL_BYTES);
        const prefixText = oversizedPrefix.toString("utf8");
        const tailText = finalTail.toString("utf8");
        discardingOversized = false;
        oversizedPrefix = Buffer.alloc(0);
        oversizedTail = Buffer.alloc(0);
        lineChunks = [];
        lineBytes = 0;
        handleOversizedIncomingFrame(prefixText, tailText);
        continue;
      }

      if (lineBytes + segment.byteLength > maxFrameBytes) {
        const prefixBuf = collectBoundedPrefix(lineChunks, segment, OVERSIZED_PREFIX_BYTES);
        const seed =
          lineChunks.length === 0
            ? segment
            : Buffer.concat([...lineChunks, segment], lineBytes + segment.byteLength);
        const tailBuf = collectBoundedTail(Buffer.alloc(0), seed, OVERSIZED_TAIL_BYTES);
        lineChunks = [];
        lineBytes = 0;
        handleOversizedIncomingFrame(prefixBuf.toString("utf8"), tailBuf.toString("utf8"));
        continue;
      }

      const raw =
        lineChunks.length === 0
          ? segment
          : Buffer.concat([...lineChunks, segment], lineBytes + segment.byteLength);
      lineChunks = [];
      lineBytes = 0;

      const trimmed =
        raw.byteLength > 0 && raw[raw.byteLength - 1] === 0x0d
          ? raw.subarray(0, raw.byteLength - 1)
          : raw;
      if (trimmed.byteLength === 0) continue;

      handleIncomingMessage(trimmed.toString("utf8"));
    }
  });

  const waitForExitWithTimeout = (timeoutMs: number): Promise<boolean> =>
    new Promise<boolean>((resolve) => {
      if (exited) {
        resolve(true);
        return;
      }
      const timer = setTimeout(() => resolve(false), timeoutMs);
      timer.unref?.();
      void exitPromise.then(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });

  const forceTerminate = async (): Promise<void> => {
    if (exited) return;
    try {
      child.stdin.end();
    } catch {
      // Ignore already-closed stdin.
    }
    try {
      child.kill("SIGTERM");
    } catch {
      // Ignore if process already exited.
    }
    const exitedAfterTerm = await waitForExitWithTimeout(Math.min(shutdownGraceMs, 500));
    if (!exitedAfterTerm && !exited) {
      try {
        child.kill("SIGKILL");
      } catch {
        // Ignore if process already exited.
      }
      await waitForExitWithTimeout(500);
    }
  };

  let initResult: GoHostInitializeResult;
  try {
    const rawInit = await sendRequest<unknown>(
      "initialize",
      {
        protocolVersion: GO_HOST_PROTOCOL_VERSION,
        hostName: options.hostName ?? "T3Code",
        stateDir: options.stateDir,
        capabilities,
        ...(options.config !== undefined ? { config: options.config } : {}),
      },
      undefined,
      initializeTimeoutMs,
    );
    initResult = parseInitializeResult(rawInit);
  } catch (err) {
    await forceTerminate();
    throw err;
  }

  const shutdown = (): Promise<void> => {
    if (shutdownPromise !== null) return shutdownPromise;
    shutdownPromise = (async () => {
      if (exited) return;
      try {
        await sendRequest("shutdown", {}, undefined, shutdownGraceMs);
      } catch {
        // Proceed with closing stdin and terminating even if shutdown RPC failed or timed out.
      }
      if (!exited) {
        try {
          child.stdin.end();
        } catch {
          // Ignore already-closed stdin.
        }
        const exitedCleanly = await waitForExitWithTimeout(shutdownGraceMs);
        if (!exitedCleanly && !exited) {
          await forceTerminate();
        }
      }
    })();
    return shutdownPromise;
  };

  return {
    protocolVersion: initResult.protocolVersion,
    coreVersion: initResult.coreVersion,
    rpcManifest: initResult.rpcManifest,
    mcpTools: initResult.mcpTools,
    ...(initResult.commands === undefined ? {} : { commands: initResult.commands }),
    get exited(): boolean {
      return exited;
    },

    rpcCall(
      method: string,
      params: unknown,
      caller: RpcCaller,
      signal?: AbortSignal,
    ): Promise<SapAdeRpcResponse> {
      const callerStore = sapAdeRpcCallerStore.getStore();
      const workspaceId =
        caller.workspaceId ??
        (isRecord(params) && isNonEmptyString(params.workspaceId) ? params.workspaceId : undefined);
      return sendRequest<SapAdeRpcResponse>(
        "rpc.call",
        { method, params: params ?? {}, caller },
        signal,
        requestTimeoutMs,
        callerStore,
        workspaceId,
      );
    },

    mcpRequest(
      identity: GoHostMcpIdentity,
      message: Record<string, unknown>,
      signal?: AbortSignal,
      timeoutMs?: number,
    ): Promise<{ readonly response: unknown }> {
      return sendRequest<{ readonly response: unknown }>(
        "mcp.request",
        { identity, message },
        signal,
        timeoutMs ?? requestTimeoutMs,
      );
    },

    auditQuery(query?: AuditQuery, signal?: AbortSignal): Promise<AuditQueryResult> {
      return sendRequest<AuditQueryResult>("audit.query", query ?? {}, signal, requestTimeoutMs);
    },

    async settingsGetAll(signal?: AbortSignal): Promise<Record<string, unknown>> {
      const result = await sendRequest<unknown>("settings.getAll", {}, signal, requestTimeoutMs);
      if (!isRecord(result)) return {};
      if (isRecord(result.values) && Object.keys(result).length === 1) {
        return result.values;
      }
      return result;
    },

    async settingsSet(key: string, value: unknown, signal?: AbortSignal): Promise<void> {
      await sendRequest("settings.set", { key, value }, signal, requestTimeoutMs);
    },

    executeCommand(name: string, args?: unknown, signal?: AbortSignal): Promise<unknown> {
      return sendRequest(
        "command.execute",
        args === undefined ? { name } : { name, args },
        signal,
        requestTimeoutMs,
      );
    },

    notifyWorkspaceChanged(event?: { readonly workspaceId?: string | undefined }): void {
      sendNotification("workspace.changed", event ?? {});
    },

    notifyWorkspaceRemoved(event: {
      readonly workspaceId?: string | undefined;
      readonly workspaceListId?: string | undefined;
    }): void {
      sendNotification("workspace.removed", event);
    },

    shutdown,
  };
}
