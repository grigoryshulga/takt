import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { mcpAppEnvironment } from "~/state/mcpApps";
import { useAtomCommand } from "~/state/use-atom-command";
import {
  extractDpopAccessToken,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
} from "./sapRuntime";

export const SAP_SPILLOVER_EXPIRED_NOTICE =
  "Полные данные в .sap-ade/context удалены (>24 ч) или недоступны.";

const SAP_SPILLOVER_ERROR_NOTICE = "Не удалось загрузить полные данные из .sap-ade/context.";

const MAX_HYDRATED_CACHE_ENTRIES = 32;
const hydratedPayloadCache = new Map<string, Record<string, unknown>>();

export function clearHydratedSapToolResultCache(): void {
  hydratedPayloadCache.clear();
}

function setCachedPayload(key: string, data: Record<string, unknown>): void {
  if (hydratedPayloadCache.has(key)) {
    hydratedPayloadCache.delete(key);
  } else if (hydratedPayloadCache.size >= MAX_HYDRATED_CACHE_ENTRIES) {
    const oldest = hydratedPayloadCache.keys().next().value;
    if (oldest !== undefined) hydratedPayloadCache.delete(oldest);
  }
  hydratedPayloadCache.set(key, data);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asNonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

type SpilledSapContextInfo =
  | { readonly isSpilled: true; readonly filePath: string | undefined }
  | { readonly isSpilled: false; readonly filePath: undefined };

function extractSpilledSapContextInfo(toolResult: unknown): SpilledSapContextInfo {
  if (!isPlainObject(toolResult)) {
    return { isSpilled: false, filePath: undefined };
  }
  const structured = toolResult.structuredContent;
  if (isPlainObject(structured) && structured.spilled === true) {
    return {
      isSpilled: true,
      filePath: asNonEmptyString(structured.filePath),
    };
  }
  const content = toolResult.content;
  if (Array.isArray(content)) {
    for (const block of content) {
      if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
        try {
          const parsed = JSON.parse(block.text) as unknown;
          if (isPlainObject(parsed) && parsed.spilled === true) {
            return {
              isSpilled: true,
              filePath: asNonEmptyString(parsed.filePath),
            };
          }
        } catch {
          // Non-JSON text block; ignore.
        }
      }
    }
  }
  return { isSpilled: false, filePath: undefined };
}

type ParsedContextReadOutcome =
  | { readonly status: "ok"; readonly data: Record<string, unknown> }
  | { readonly status: "expired" }
  | { readonly status: "error" };

function parseContextReadArtifactRecord(payload: unknown): ParsedContextReadOutcome {
  if (!isPlainObject(payload)) return { status: "error" };
  if (payload.found === false || payload.expired === true) {
    return { status: "expired" };
  }
  const inner =
    payload.found === true
      ? payload.data !== undefined && payload.data !== null
        ? payload.data
        : payload.content
      : payload;

  let resolved: unknown = inner;
  if (typeof resolved === "string") {
    try {
      resolved = JSON.parse(resolved) as unknown;
    } catch {
      return { status: "error" };
    }
  }
  if (!isPlainObject(resolved) || resolved.spilled === true) {
    return { status: "error" };
  }
  return { status: "ok", data: resolved };
}

function parseMcpContextReadToolResult(toolResult: unknown): ParsedContextReadOutcome {
  if (!isPlainObject(toolResult) || toolResult.isError === true) {
    return { status: "error" };
  }
  let payload: unknown;
  const structured = toolResult.structuredContent;
  if (isPlainObject(structured) && structured.structuredContentTruncated !== true) {
    payload = structured;
  } else if (Array.isArray(toolResult.content)) {
    for (const block of toolResult.content) {
      if (isPlainObject(block) && block.type === "text" && typeof block.text === "string") {
        const trimmed = block.text.trim();
        if (!trimmed) continue;
        try {
          payload = JSON.parse(trimmed) as unknown;
          break;
        } catch {
          payload = undefined;
        }
      }
    }
  }
  return parseContextReadArtifactRecord(payload);
}

type RpcReadAttemptOutcome = ParsedContextReadOutcome | { readonly status: "unavailable" };

async function readContextViaSidecarRpc(input: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly cwd?: string | undefined;
  readonly filePath: string;
  readonly signal: AbortSignal;
}): Promise<RpcReadAttemptOutcome> {
  const connection = readSapAdeConnection(input.environmentId);
  if (connection === null) {
    return { status: "unavailable" };
  }
  const workspaceId = readSapActiveWorkspaceId(input.environmentId) ?? undefined;
  const workspaceRoot = asNonEmptyString(input.cwd);
  const url = `${connection.httpBaseUrl}/api/sap-ade/rpc/sap.context.read`;
  const callerWorkspaceId = workspaceId ?? workspaceRoot;
  const body = JSON.stringify({
    params: {
      filePath: input.filePath,
      ...(workspaceId ? { workspaceId } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
    },
    caller: {
      surface: "panel",
      contributionId: "sap",
      ...(callerWorkspaceId ? { workspaceId: callerWorkspaceId } : {}),
      threadId: input.threadId,
    },
  });

  let headers = (await connection.getAuthHeaders?.({ method: "POST", url })) ?? {};
  let response = await fetch(url, {
    method: "POST",
    ...(connection.credentials === undefined ? {} : { credentials: connection.credentials }),
    headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body,
    signal: input.signal,
  }).catch(() => null);

  if (response?.status === 401 && !input.signal.aborted) {
    const rejectedAccessToken = extractDpopAccessToken(headers);
    if (rejectedAccessToken !== undefined) {
      const refreshed =
        (await connection.getAuthHeaders?.({
          method: "POST",
          url,
          rejectedAccessToken,
        })) ?? {};
      const refreshedToken = extractDpopAccessToken(refreshed);
      if (refreshedToken !== undefined && refreshedToken !== rejectedAccessToken) {
        headers = refreshed;
        response = await fetch(url, {
          method: "POST",
          ...(connection.credentials === undefined ? {} : { credentials: connection.credentials }),
          headers: { "content-type": "application/json", accept: "application/json", ...headers },
          body,
          signal: input.signal,
        }).catch(() => null);
      }
    }
  }

  if (response?.ok !== true) {
    return { status: "unavailable" };
  }
  const envelope = (await response.json().catch(() => null)) as {
    readonly ok?: boolean;
    readonly data?: unknown;
  } | null;
  if (!isPlainObject(envelope) || envelope.ok !== true) {
    return { status: "unavailable" };
  }
  return parseContextReadArtifactRecord(envelope.data);
}

function mergeHydratedToolResult(
  originalResult: McpAppCallToolResult | undefined,
  hydratedData: Record<string, unknown>,
): McpAppCallToolResult {
  const base = isPlainObject(originalResult) ? originalResult : {};
  return {
    ...base,
    isError: false,
    content: [],
    structuredContent: hydratedData,
  } as McpAppCallToolResult;
}

export type SapHydrationState = "idle" | "loading" | "hydrated" | "expired" | "error";

interface UseHydratedSapToolResultOptions {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly cwd?: string | undefined;
  readonly enabled?: boolean | undefined;
}

interface UseHydratedSapToolResultOutput {
  readonly result: McpAppCallToolResult | undefined;
  readonly isSpilled: boolean;
  readonly hydrationState: SapHydrationState;
  readonly isHydrating: boolean;
  readonly isExpired: boolean;
  readonly notice: string | undefined;
  readonly filePath: string | undefined;
  readonly retry: () => void;
}

interface AsyncHydrationState {
  readonly requestKey: string;
  readonly status: "hydrated" | "expired" | "error";
  readonly data?: Record<string, unknown> | undefined;
}

export function useHydratedSapToolResult(
  toolResult: McpAppCallToolResult | undefined,
  options: UseHydratedSapToolResultOptions,
): UseHydratedSapToolResultOutput {
  const enabled = options.enabled !== false;
  const spilledInfo = extractSpilledSapContextInfo(toolResult);
  const filePath = spilledInfo.filePath;
  const cacheKey = filePath
    ? `${options.environmentId}\0${options.cwd ?? ""}\0${filePath}`
    : undefined;

  const [retryCount, setRetryCount] = useState(0);
  const [asyncState, setAsyncState] = useState<AsyncHydrationState | null>(null);
  const callTool = useAtomCommand(mcpAppEnvironment.callTool, { reportFailure: false });
  const runCallTool = useStableCallback(callTool);

  const requestKey = cacheKey ? `${cacheKey}\0${retryCount}` : undefined;
  const cachedData = cacheKey ? hydratedPayloadCache.get(cacheKey) : undefined;
  const shouldHydrate = enabled && spilledInfo.isSpilled && Boolean(filePath) && !cachedData;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches full spilled JSON artifact from sidecar RPC sap.context.read (with fallback to app-only MCP tool sap_ui_context_read)
  useEffect(() => {
    if (!shouldHydrate || !filePath || !cacheKey || !requestKey) return;
    let cancelled = false;
    const controller = new AbortController();

    void (async () => {
      const rpcOutcome = await readContextViaSidecarRpc({
        environmentId: options.environmentId,
        threadId: options.threadId,
        cwd: options.cwd,
        filePath,
        signal: controller.signal,
      });
      if (cancelled) return;
      if (rpcOutcome.status === "ok") {
        setCachedPayload(cacheKey, rpcOutcome.data);
        setAsyncState({ requestKey, status: "hydrated", data: rpcOutcome.data });
        return;
      }

      const fallbackRes = await runCallTool({
        environmentId: options.environmentId,
        input: {
          threadId: options.threadId,
          itemId: options.itemId,
          name: "sap_ui_context_read",
          arguments: { filePath },
        },
      }).catch(() => null);
      if (cancelled) return;

      if (fallbackRes && fallbackRes._tag === "Success") {
        const parsedFallback = parseMcpContextReadToolResult(fallbackRes.value);
        if (parsedFallback.status === "ok") {
          setCachedPayload(cacheKey, parsedFallback.data);
          setAsyncState({ requestKey, status: "hydrated", data: parsedFallback.data });
          return;
        }
        if (parsedFallback.status === "expired") {
          setAsyncState({ requestKey, status: "expired" });
          return;
        }
      }

      setAsyncState({
        requestKey,
        status: rpcOutcome.status === "expired" ? "expired" : "error",
      });
    })();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    shouldHydrate,
    filePath,
    cacheKey,
    requestKey,
    options.environmentId,
    options.threadId,
    options.itemId,
    options.cwd,
    runCallTool,
  ]);

  const retry = () => {
    if (cacheKey) {
      hydratedPayloadCache.delete(cacheKey);
    }
    setRetryCount((prev) => prev + 1);
  };

  if (!enabled || !spilledInfo.isSpilled) {
    return {
      result: toolResult,
      isSpilled: false,
      hydrationState: "idle",
      isHydrating: false,
      isExpired: false,
      notice: undefined,
      filePath: undefined,
      retry,
    };
  }

  if (!filePath) {
    return {
      result: toolResult,
      isSpilled: true,
      hydrationState: "expired",
      isHydrating: false,
      isExpired: true,
      notice: SAP_SPILLOVER_EXPIRED_NOTICE,
      filePath: undefined,
      retry,
    };
  }

  if (cachedData) {
    return {
      result: mergeHydratedToolResult(toolResult, cachedData),
      isSpilled: true,
      hydrationState: "hydrated",
      isHydrating: false,
      isExpired: false,
      notice: undefined,
      filePath,
      retry,
    };
  }

  if (asyncState !== null && asyncState.requestKey === requestKey) {
    if (asyncState.status === "hydrated" && asyncState.data) {
      return {
        result: mergeHydratedToolResult(toolResult, asyncState.data),
        isSpilled: true,
        hydrationState: "hydrated",
        isHydrating: false,
        isExpired: false,
        notice: undefined,
        filePath,
        retry,
      };
    }
    if (asyncState.status === "expired") {
      return {
        result: toolResult,
        isSpilled: true,
        hydrationState: "expired",
        isHydrating: false,
        isExpired: true,
        notice: SAP_SPILLOVER_EXPIRED_NOTICE,
        filePath,
        retry,
      };
    }
    return {
      result: toolResult,
      isSpilled: true,
      hydrationState: "error",
      isHydrating: false,
      isExpired: false,
      notice: SAP_SPILLOVER_ERROR_NOTICE,
      filePath,
      retry,
    };
  }

  return {
    result: toolResult,
    isSpilled: true,
    hydrationState: "loading",
    isHydrating: true,
    isExpired: false,
    notice: undefined,
    filePath,
    retry,
  };
}
