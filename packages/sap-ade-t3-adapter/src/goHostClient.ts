// oxlint-disable effecttsgo/node-builtin-import -- Host ports are plain Node boundaries.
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
  readonly panel: string;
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
  readonly level: string;
  readonly message: string;
  readonly meta?: Record<string, unknown> | undefined;
}
export interface GoHostMcpIdentity {
  readonly worktreeRoot: string;
  readonly threadId?: string | undefined;
  readonly roleProfile?: SapAdeMcpRoleProfile | undefined;
}

// oxlint-disable-next-line effecttsgo/extends-native-error -- Plain Node JSON-RPC transport error surfaced at the host boundary.
export class GoHostJsonRpcError extends Error {
  readonly code: number;
  readonly data?: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "GoHostJsonRpcError";
    this.code = code;
    if (data !== undefined) this.data = data;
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

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const nonEmpty = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const safe = (fn: () => void) => {
  try {
    fn();
  } catch {}
};

const extractId = (frag: string): string | number | null => {
  const m = /"id"\s*:\s*(?:"((?:[^"\\]|\\.)*)"|(-?\d+))/.exec(frag);
  if (!m) return null;
  if (m[1] !== undefined) {
    try {
      const p: unknown = JSON.parse(`"${m[1]}"`);
      return typeof p === "string" ? p : null;
    } catch {
      return null;
    }
  }
  const n = Number(m[2]);
  return Number.isSafeInteger(n) ? n : null;
};

export async function createSapAdeGoHostClient(
  options: GoHostClientOptions,
): Promise<SapAdeGoHostClient> {
  const maxFrameBytes = options.maxFrameBytes ?? GO_HOST_MAX_FRAME_BYTES;
  const initTimeoutMs = options.initializeTimeoutMs ?? 15_000;
  const reqTimeoutMs = options.requestTimeoutMs ?? 300_000;
  const shutdownGraceMs = options.shutdownGraceMs ?? 2_000;
  const cancelGraceMs = options.cancelGraceMs ?? 1_000;

  const child = NodeChildProcess.spawn(
    options.executable,
    [...(options.args ?? ["host", "--state-dir", options.stateDir])],
    {
      stdio: ["pipe", "pipe", "pipe"],
      env: options.env as NodeJS.ProcessEnv | undefined,
      cwd: options.cwd,
      windowsHide: true,
    },
  );

  let exited = false;
  let exitInfo: {
    readonly code: number | null;
    readonly signal: NodeJS.Signals | null;
    readonly error?: Error | undefined;
  } | null = null;
  let exitReported = false;
  let shutdownPromise: Promise<void> | null = null;
  let seq = 0;
  const stderrTail: string[] = [];
  let stderrBuf = "";
  const pending = new Map<
    string,
    {
      method: string;
      workspaceId?: string | undefined;
      callerStore?: SapAdeRpcCallerStoreValue | undefined;
      runInContext: <R>(fn: () => R) => R;
      tasks: Promise<void>[];
      resolve: (v: unknown) => void;
      reject: (e: Error) => void;
      cleanup: () => void;
      cancelTimer?: ReturnType<typeof setTimeout> | undefined;
    }
  >();
  const incomingCtrls = new Map<string, AbortController>();
  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((r) => {
    resolveExit = r;
  });

  const exitError = (prefix = "Go host process exited") =>
    new Error(
      [
        prefix,
        exitInfo?.error
          ? `error=${redactSapSecrets(exitInfo.error.message)}`
          : exitInfo?.code != null
            ? `code=${exitInfo.code}`
            : "",
        exitInfo?.signal ? `signal=${exitInfo.signal}` : "",
        stderrTail.length ? `stderr=${redactSapSecrets(stderrTail.join(" | "))}` : "",
      ]
        .filter(Boolean)
        .join(" "),
    );

  const markExited = (code: number | null, signal: NodeJS.Signals | null, err?: Error) => {
    if (!exited) {
      exited = true;
      exitInfo = { code, signal, ...(err ? { error: err } : {}) };
      const e = exitError();
      for (const [id, p] of pending) {
        pending.delete(id);
        if (p.cancelTimer) clearTimeout(p.cancelTimer);
        p.cleanup();
        p.reject(e);
      }
      for (const c of incomingCtrls.values()) c.abort();
      incomingCtrls.clear();
      resolveExit();
    }
    if (!exitReported && exitInfo) {
      exitReported = true;
      safe(() => options.onExit?.(exitInfo!));
    }
  };

  child.stdin.on("error", () => {});
  child.on("error", (err) => markExited(null, null, err));
  child.on("exit", (c, s) => markExited(c, s));
  child.on("close", (c, s) => markExited(c, s));

  const pushStderr = (raw: string) => {
    const r = redactSapSecrets(raw.slice(0, 4_096));
    stderrTail.push(r);
    if (stderrTail.length > 20) stderrTail.shift();
    safe(() => options.onStderr?.(r));
  };
  child.stderr.on("data", (chunk: Buffer) => {
    stderrBuf += chunk.toString("utf8");
    for (let nl = stderrBuf.indexOf("\n"); nl !== -1; nl = stderrBuf.indexOf("\n")) {
      const l = stderrBuf.slice(0, nl).replace(/\r$/, "");
      stderrBuf = stderrBuf.slice(nl + 1);
      if (l) pushStderr(l);
    }
    if (stderrBuf.length > 4_096) {
      pushStderr(stderrBuf);
      stderrBuf = "";
    }
  });
  child.stderr.on("end", () => {
    const t = stderrBuf.replace(/\r$/, "");
    stderrBuf = "";
    if (t) pushStderr(t);
  });

  let writeChain = Promise.resolve();
  const sendFrame = (frame: unknown): Promise<void> => {
    if (exited || child.stdin.destroyed || !child.stdin.writable)
      return Promise.reject(exitError("Go host stdin is not writable"));
    const serialized = JSON.stringify(frame);
    if (Buffer.byteLength(serialized, "utf8") > maxFrameBytes) {
      return Promise.reject(
        new GoHostJsonRpcError(
          -32600,
          `Outgoing frame exceeds maximum allowed size (${maxFrameBytes} bytes)`,
        ),
      );
    }
    const next = writeChain.then(
      () =>
        new Promise<void>((resolve, reject) => {
          if (exited || child.stdin.destroyed || !child.stdin.writable)
            return reject(exitError("Go host stdin is not writable"));
          const ok = child.stdin.write(`${serialized}\n`, "utf8", (e) => {
            if (e) reject(e);
            else if (ok) resolve();
          });
          if (!ok) child.stdin.once("drain", resolve);
        }),
    );
    writeChain = next.catch(() => {});
    return next;
  };

  const sendNotif = (method: string, params?: unknown) => {
    if (!exited)
      sendFrame(
        params === undefined ? { jsonrpc: "2.0", method } : { jsonrpc: "2.0", method, params },
      ).catch(() => {});
  };

  const sendReq = <T>(
    method: string,
    params: unknown,
    signal?: AbortSignal,
    timeoutMs?: number,
    callerStore?: SapAdeRpcCallerStoreValue,
    workspaceId?: string,
  ): Promise<T> => {
    if (exited) return Promise.reject(exitError());
    if (signal?.aborted) return Promise.reject(new GoHostJsonRpcError(-32800, "Request cancelled"));
    const id = `h-${++seq}`;
    const runInContext = NodeAsyncHooks.AsyncLocalStorage.snapshot();
    return new Promise<T>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const onAbort = () => {
        const entry = pending.get(id);
        if (!entry) return;
        sendNotif("$/cancelRequest", { id });
        // oxlint-disable-next-line effecttsgo/global-timers -- cancel grace timeout for sidecar JSON-RPC request
        entry.cancelTimer = setTimeout(() => {
          const cur = pending.get(id);
          if (cur) {
            pending.delete(id);
            cur.cleanup();
            cur.reject(new GoHostJsonRpcError(-32800, "Request cancelled"));
          }
        }, cancelGraceMs);
        entry.cancelTimer.unref?.();
      };
      const cleanup = () => {
        if (timer) {
          clearTimeout(timer);
          timer = undefined;
        }
        signal?.removeEventListener("abort", onAbort);
      };
      pending.set(id, {
        method,
        workspaceId,
        callerStore,
        runInContext,
        tasks: [],
        resolve: (v) => resolve(v as T),
        reject,
        cleanup,
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (timeoutMs !== undefined) {
        // oxlint-disable-next-line effecttsgo/global-timers -- per-request timeout for sidecar JSON-RPC call
        timer = setTimeout(() => {
          const cur = pending.get(id);
          if (cur) {
            pending.delete(id);
            if (cur.cancelTimer) clearTimeout(cur.cancelTimer);
            cur.cleanup();
            sendNotif("$/cancelRequest", { id });
            cur.reject(new Error(`Go host request "${method}" timed out after ${timeoutMs}ms`));
          }
        }, timeoutMs);
        timer.unref?.();
      }
      sendFrame({ jsonrpc: "2.0", id, method, params }).catch((err: unknown) => {
        const cur = pending.get(id);
        if (cur) {
          pending.delete(id);
          if (cur.cancelTimer) clearTimeout(cur.cancelTimer);
          cur.cleanup();
          cur.reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
    });
  };

  const handleReverse = async (id: string | number, method: string, params: unknown) => {
    const ctrl = new AbortController();
    incomingCtrls.set(String(id), ctrl);
    try {
      let result: unknown;
      switch (method) {
        case "host.secrets.protectionStatus":
          result = await options.secrets.protectionStatus();
          break;
        case "host.secrets.get":
          if (!isRec(params) || !nonEmpty(params.key))
            throw new GoHostJsonRpcError(-32602, "key required");
          result = { value: await options.secrets.get(params.key) };
          break;
        case "host.secrets.set":
          if (!isRec(params) || !nonEmpty(params.key) || typeof params.value !== "string")
            throw new GoHostJsonRpcError(-32602, "key and value required");
          result = await options.secrets.set(params.key, params.value);
          break;
        case "host.secrets.delete":
          if (!isRec(params) || !nonEmpty(params.key))
            throw new GoHostJsonRpcError(-32602, "key required");
          result = await options.secrets.delete(params.key);
          break;
        case "host.workspace.listProjects":
          result = await options.workspace.listProjects();
          break;
        case "host.workspace.listWorkspaces":
          result = await options.workspace.listWorkspaces();
          break;
        case "host.workspace.readFocusedContext": {
          if (sapAdeRpcCallerStore.getStore() !== undefined) {
            result = await options.workspace.readFocusedContext();
            break;
          }
          const cid = isRec(params)
            ? nonEmpty(params.requestId)
              ? params.requestId
              : nonEmpty(params.rpcRequestId)
                ? params.rpcRequestId
                : undefined
            : undefined;
          const matched = cid ? pending.get(cid)?.callerStore : undefined;
          if (matched) {
            result = await runWithSapAdeRpcCaller(matched, () =>
              options.workspace.readFocusedContext(),
            );
            break;
          }
          const stores = [...pending.values()]
            .filter((e) => e.method === "rpc.call" && e.callerStore)
            .map((e) => e.callerStore!);
          if (stores.length === 0) result = await options.workspace.readFocusedContext();
          else if (
            stores.every(
              (s) =>
                s.caller?.workspaceId === stores[0]!.caller?.workspaceId &&
                s.caller?.threadId === stores[0]!.caller?.threadId,
            )
          ) {
            result = await runWithSapAdeRpcCaller(
              {
                ...stores[0]!,
                canOperate: stores.every((s) => s.canOperate),
                isMutating: stores.some((s) => s.isMutating === true),
              },
              () => options.workspace.readFocusedContext(),
            );
          } else result = null;
          break;
        }
        case "host.workspace.createWorktree":
          if (!isRec(params) || !nonEmpty(params.projectId) || !nonEmpty(params.name))
            throw new GoHostJsonRpcError(-32602, "projectId and name required");
          result = await options.workspace.createWorktree(params as unknown as CreateWorktreeInput);
          break;
        case "host.workspace.openWorkspace":
          if (!isRec(params) || !nonEmpty(params.workspaceId))
            throw new GoHostJsonRpcError(-32602, "workspaceId required");
          result = { opened: await options.workspace.openWorkspace(params.workspaceId) };
          break;
        default:
          throw new GoHostJsonRpcError(-32601, `Unknown host callback method: ${method}`);
      }
      await sendFrame(
        ctrl.signal.aborted
          ? { jsonrpc: "2.0", id, error: { code: -32800, message: "Request cancelled" } }
          : { jsonrpc: "2.0", id, result },
      ).catch(() => {});
    } catch (err) {
      const e =
        err instanceof GoHostJsonRpcError
          ? {
              code: err.code,
              message: redactSapSecrets(err.message),
              ...(err.data !== undefined ? { data: err.data } : {}),
            }
          : {
              code: -32000,
              message: redactSapSecrets(err instanceof Error ? err.message : String(err)),
            };
      await sendFrame({ jsonrpc: "2.0", id, error: e }).catch(() => {});
    } finally {
      incomingCtrls.delete(String(id));
    }
  };

  const handleNotif = (method: string, params: unknown) => {
    if (!isRec(params)) return;
    if (
      method === "$/cancelRequest" &&
      (typeof params.id === "string" || typeof params.id === "number")
    )
      incomingCtrls.get(String(params.id))?.abort();
    else if (method === "ui.event" && typeof params.topic === "string")
      safe(() =>
        options.onUiEvent?.(
          params.topic as string,
          isRec(params.payload) ? redactSapPayload(params.payload) : {},
        ),
      );
    else if (method === "ui.notify" && typeof params.title === "string")
      safe(() =>
        options.onUiNotify?.({
          title: redactSapSecrets(params.title as string),
          ...(typeof params.body === "string" ? { body: redactSapSecrets(params.body) } : {}),
          ...(params.tone === "info" ||
          params.tone === "warning" ||
          params.tone === "error" ||
          params.tone === "success"
            ? { tone: params.tone }
            : {}),
        }),
      );
    else if (method === "ui.statusBar" && Array.isArray(params.items))
      safe(() => options.onUiStatusBar?.({ items: params.items as GoHostStatusBarItemUpdate[] }));
    else if (method === "ui.openPanel" && typeof params.panel === "string")
      safe(() => options.onUiOpenPanel?.(params as unknown as GoHostUiOpenPanelParams));
    else if (
      method === "editor.openLocalFile" &&
      typeof params.workspaceId === "string" &&
      typeof params.relativePath === "string"
    )
      safe(() =>
        options.onEditorOpenLocalFile?.(params as unknown as GoHostEditorOpenLocalFileParams),
      );
    else if (
      method === "editor.openSapView" &&
      typeof params.workspaceId === "string" &&
      typeof params.snapshotPath === "string"
    ) {
      const vp = params as unknown as GoHostEditorOpenSapViewParams;
      const cid = nonEmpty(params.requestId)
        ? params.requestId
        : nonEmpty(params.rpcRequestId)
          ? params.rpcRequestId
          : undefined;
      const calls = [...pending.values()].filter((e) => e.method === "rpc.call");
      const same = calls.filter(
        (e) =>
          e.workspaceId === vp.workspaceId || e.callerStore?.caller?.workspaceId === vp.workspaceId,
      );
      const matched =
        (cid ? pending.get(cid) : undefined) ??
        (same.length === 1
          ? same[0]
          : same.length === 0 && calls.length === 1
            ? calls[0]
            : undefined);
      safe(() => {
        const r = matched
          ? matched.runInContext(() => options.onEditorOpenSapView?.(vp))
          : options.onEditorOpenSapView?.(vp);
        if (
          r &&
          (typeof r === "object" || typeof r === "function") &&
          "then" in r &&
          typeof (r as PromiseLike<unknown>).then === "function"
        ) {
          matched?.tasks.push(
            Promise.resolve(r).then(
              () => undefined,
              () => undefined,
            ),
          );
        }
      });
    } else if (method === "host.log" && typeof params.message === "string") {
      safe(() =>
        options.onHostLog?.({
          level: typeof params.level === "string" ? params.level : "info",
          message: redactSapSecrets(params.message as string),
          ...(isRec(params.meta) ? { meta: redactSapPayload(params.meta) } : {}),
        }),
      );
    }
  };

  const failOversized = (prefix: string, tail: string) => {
    safe(() =>
      options.onHostLog?.({
        level: "error",
        message: `Incoming frame from Go host exceeded maximum allowed size (${maxFrameBytes} bytes)`,
      }),
    );
    sendFrame({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32600, message: "Frame exceeds maximum allowed size" },
    }).catch(() => {});
    const id = extractId(prefix) ?? extractId(tail);
    const key =
      id !== null && pending.has(String(id))
        ? String(id)
        : !/"method"\s*:/.test(prefix) && pending.size === 1
          ? pending.keys().next().value
          : undefined;
    const entry = key ? pending.get(key) : undefined;
    if (entry && key) {
      pending.delete(key);
      if (entry.cancelTimer) clearTimeout(entry.cancelTimer);
      entry.cleanup();
      entry.reject(
        new GoHostJsonRpcError(
          -32600,
          `FRAME_TOO_LARGE: Incoming frame from Go host exceeded maximum allowed size (${maxFrameBytes} bytes)`,
          { code: "FRAME_TOO_LARGE", maxFrameBytes },
        ),
      );
    }
  };

  let chunks: Buffer[] = [];
  let lineBytes = 0;
  let discarding = false;
  let overPrefix = "";
  let overTail = "";

  child.stdout.on("data", (chunk: Buffer) => {
    let offset = 0;
    while (offset < chunk.byteLength) {
      const nl = chunk.indexOf(0x0a, offset);
      const seg = nl === -1 ? chunk.subarray(offset) : chunk.subarray(offset, nl);
      if (nl === -1) {
        if (discarding) overTail = (overTail + seg.toString("utf8")).slice(-256);
        else if (lineBytes + seg.byteLength > maxFrameBytes) {
          discarding = true;
          const all = Buffer.concat([...chunks, seg]).toString("utf8");
          overPrefix = all.slice(0, 1_024);
          overTail = all.slice(-256);
          chunks = [];
          lineBytes = 0;
        } else if (seg.byteLength > 0) {
          chunks.push(seg);
          lineBytes += seg.byteLength;
        }
        break;
      }
      offset = nl + 1;
      if (discarding) {
        const p = overPrefix;
        const t = (overTail + seg.toString("utf8")).slice(-256);
        discarding = false;
        overPrefix = "";
        overTail = "";
        chunks = [];
        lineBytes = 0;
        failOversized(p, t);
        continue;
      }
      if (lineBytes + seg.byteLength > maxFrameBytes) {
        const all = Buffer.concat([...chunks, seg]).toString("utf8");
        chunks = [];
        lineBytes = 0;
        failOversized(all.slice(0, 1_024), all.slice(-256));
        continue;
      }
      const raw =
        chunks.length === 0 ? seg : Buffer.concat([...chunks, seg], lineBytes + seg.byteLength);
      chunks = [];
      lineBytes = 0;
      const text = raw.toString("utf8").replace(/\r$/, "");
      if (!text) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        safe(() =>
          options.onHostLog?.({
            level: "error",
            message: "Received malformed JSON frame from Go host",
          }),
        );
        continue;
      }
      if (!isRec(parsed)) continue;
      const hasId = typeof parsed.id === "string" || typeof parsed.id === "number";
      const hasMethod = typeof parsed.method === "string";
      if (hasMethod && hasId)
        void handleReverse(parsed.id as string | number, parsed.method as string, parsed.params);
      else if (hasMethod) handleNotif(parsed.method as string, parsed.params);
      else if (hasId) {
        const entry = pending.get(String(parsed.id));
        if (!entry) continue;
        pending.delete(String(parsed.id));
        if (entry.cancelTimer) clearTimeout(entry.cancelTimer);
        entry.cleanup();
        const settle = () =>
          isRec(parsed.error)
            ? entry.reject(
                new GoHostJsonRpcError(
                  typeof parsed.error.code === "number" ? parsed.error.code : -32000,
                  redactSapSecrets(
                    typeof parsed.error.message === "string"
                      ? parsed.error.message
                      : "JSON-RPC error",
                  ),
                  parsed.error.data,
                ),
              )
            : entry.resolve(parsed.result);
        if (entry.tasks.length > 0) void Promise.allSettled(entry.tasks).then(settle);
        else settle();
      }
    }
  });

  const waitExit = (ms: number) =>
    new Promise<boolean>((resolve) => {
      if (exited) return resolve(true);
      // oxlint-disable-next-line effecttsgo/global-timers -- graceful shutdown wait before SIGKILL
      const t = setTimeout(() => resolve(false), ms);
      t.unref?.();
      void exitPromise.then(() => {
        clearTimeout(t);
        resolve(true);
      });
    });
  const forceKill = async () => {
    if (exited) return;
    try {
      child.stdin.end();
    } catch {}
    try {
      child.kill("SIGTERM");
    } catch {}
    if (!(await waitExit(Math.min(shutdownGraceMs, 500))) && !exited) {
      try {
        child.kill("SIGKILL");
      } catch {}
      await waitExit(500);
    }
  };

  let init: GoHostInitializeResult;
  try {
    const raw = await sendReq<unknown>(
      "initialize",
      {
        protocolVersion: GO_HOST_PROTOCOL_VERSION,
        hostName: options.hostName ?? "T3Code",
        stateDir: options.stateDir,
        capabilities: {
          hostStorage: false,
          hostSettings: false,
          focusViaCaller: true,
          openPanel: true,
          statusBar: true,
          registerCommands: false,
          ...options.capabilities,
        },
        ...(options.config ? { config: options.config } : {}),
      },
      undefined,
      initTimeoutMs,
    );
    if (
      !isRec(raw) ||
      typeof raw.protocolVersion !== "string" ||
      typeof raw.coreVersion !== "string" ||
      !Array.isArray(raw.rpcManifest) ||
      !Array.isArray(raw.mcpTools)
    ) {
      throw new Error("Invalid initialize response from Go host");
    }
    init = raw as unknown as GoHostInitializeResult;
  } catch (err) {
    await forceKill();
    throw err;
  }

  return {
    protocolVersion: init.protocolVersion,
    coreVersion: init.coreVersion,
    rpcManifest: init.rpcManifest,
    mcpTools: init.mcpTools,
    ...(init.commands ? { commands: init.commands } : {}),
    get exited() {
      return exited;
    },
    rpcCall: (method, params, caller, signal) =>
      sendReq(
        "rpc.call",
        { method, params: params ?? {}, caller },
        signal,
        reqTimeoutMs,
        sapAdeRpcCallerStore.getStore(),
        caller.workspaceId ??
          (isRec(params) && nonEmpty(params.workspaceId) ? params.workspaceId : undefined),
      ),
    mcpRequest: (identity, message, signal, timeoutMs) =>
      sendReq("mcp.request", { identity, message }, signal, timeoutMs ?? reqTimeoutMs),
    auditQuery: (query, signal) => sendReq("audit.query", query ?? {}, signal, reqTimeoutMs),
    async settingsGetAll(signal) {
      const res = await sendReq<unknown>("settings.getAll", {}, signal, reqTimeoutMs);
      return !isRec(res)
        ? {}
        : isRec(res.values) && Object.keys(res).length === 1
          ? res.values
          : res;
    },
    async settingsSet(key, value, signal) {
      await sendReq("settings.set", { key, value }, signal, reqTimeoutMs);
    },
    executeCommand: (name, args, signal) =>
      sendReq(
        "command.execute",
        args === undefined ? { name } : { name, args },
        signal,
        reqTimeoutMs,
      ),
    notifyWorkspaceChanged: (e) => sendNotif("workspace.changed", e ?? {}),
    notifyWorkspaceRemoved: (e) => sendNotif("workspace.removed", e),
    shutdown() {
      if (shutdownPromise) return shutdownPromise;
      shutdownPromise = (async () => {
        if (exited) return;
        try {
          await sendReq("shutdown", {}, undefined, shutdownGraceMs);
        } catch {}
        if (!exited) {
          try {
            child.stdin.end();
          } catch {}
          if (!(await waitExit(shutdownGraceMs)) && !exited) await forceKill();
        }
      })();
      return shutdownPromise;
    },
  };
}
