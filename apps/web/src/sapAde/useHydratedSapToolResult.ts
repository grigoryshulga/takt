import type { McpAppCallToolResult } from "@t3tools/client-runtime/mcp-apps";
import type { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import { useEffect, useState } from "react";

import { postSapRpcJson, readSapActiveWorkspaceId, readSapAdeConnection } from "./sapRuntime";

export const SAP_SPILLOVER_EXPIRED_NOTICE =
  "Полные данные в .sap-ade/context удалены (>24 ч) или недоступны.";
const SAP_SPILLOVER_ERROR_NOTICE = "Не удалось загрузить полные данные из .sap-ade/context.";
const MCP_RESOURCE_LINK_EXPIRED_NOTICE = "Полные данные вывода инструмента недоступны или удалены.";
const MCP_RESOURCE_LINK_ERROR_NOTICE = "Не удалось загрузить полные данные вывода инструмента.";

const hydratedCache = new Map<string, Record<string, unknown>>();
export const clearHydratedSapToolResultCache = (): void => {
  hydratedCache.clear();
};

const setCached = (key: string, data: Record<string, unknown>) => {
  hydratedCache.delete(key);
  if (hydratedCache.size >= 32) {
    const oldest = hydratedCache.keys().next().value;
    if (oldest !== undefined) hydratedCache.delete(oldest);
  }
  hydratedCache.set(key, data);
};

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v.trim() : undefined;

function extractSpilledInfo(toolResult: unknown): {
  readonly isSpilled: boolean;
  readonly filePath: string | undefined;
} {
  if (!isObj(toolResult)) return { isSpilled: false, filePath: undefined };
  if (isObj(toolResult.structuredContent) && toolResult.structuredContent.spilled === true)
    return { isSpilled: true, filePath: asStr(toolResult.structuredContent.filePath) };
  if (Array.isArray(toolResult.content)) {
    let resourceLinkUri: string | undefined;
    let hasInlineJsonRecord = false;
    for (const b of toolResult.content) {
      if (isObj(b) && b.type === "text" && typeof b.text === "string") {
        try {
          const p: unknown = JSON.parse(b.text);
          if (isObj(p)) {
            if (p.spilled === true) return { isSpilled: true, filePath: asStr(p.filePath) };
            hasInlineJsonRecord = true;
          }
        } catch {}
      } else if (
        isObj(b) &&
        b.type === "resource_link" &&
        typeof b.uri === "string" &&
        b.uri.trim().startsWith("file://")
      ) {
        resourceLinkUri ??= b.uri.trim();
      }
    }
    if (!hasInlineJsonRecord && resourceLinkUri) {
      return { isSpilled: true, filePath: resourceLinkUri };
    }
  }
  return { isSpilled: false, filePath: undefined };
}

type ReadOutcome =
  | { readonly status: "ok"; readonly data: Record<string, unknown> }
  | { readonly status: "expired" | "error" | "unavailable" };

function parseArtifactRecord(payload: unknown): ReadOutcome {
  if (!isObj(payload)) return { status: "error" };
  if (payload.found === false || payload.expired === true) return { status: "expired" };
  let resolved: unknown = payload.found === true ? (payload.data ?? payload.content) : payload;
  if (typeof resolved === "string") {
    try {
      resolved = JSON.parse(resolved);
    } catch {
      return { status: "error" };
    }
  }
  return isObj(resolved) && resolved.spilled !== true
    ? { status: "ok", data: resolved }
    : { status: "error" };
}

const mergeHydrated = (
  orig: McpAppCallToolResult | undefined,
  data: Record<string, unknown>,
): McpAppCallToolResult =>
  ({
    ...(isObj(orig) ? orig : {}),
    isError: false,
    content: [],
    structuredContent: data,
  }) as McpAppCallToolResult;

export type SapHydrationState = "idle" | "loading" | "hydrated" | "expired" | "error";

export function useHydratedSapToolResult(
  toolResult: McpAppCallToolResult | undefined,
  options: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
    readonly cwd?: string | undefined;
    readonly enabled?: boolean | undefined;
  },
) {
  const enabled = options.enabled !== false;
  const { isSpilled, filePath } = extractSpilledInfo(toolResult);
  const cacheKey = filePath
    ? `${options.environmentId}\0${options.cwd ?? ""}\0${filePath}`
    : undefined;
  const [retryCount, setRetryCount] = useState(0);
  const [asyncState, setAsyncState] = useState<{
    readonly requestKey: string;
    readonly status: "hydrated" | "expired" | "error";
    readonly data?: Record<string, unknown>;
  } | null>(null);

  const requestKey = cacheKey ? `${cacheKey}\0${retryCount}` : undefined;
  const cachedData = cacheKey ? hydratedCache.get(cacheKey) : undefined;
  const shouldHydrate = enabled && isSpilled && Boolean(filePath) && !cachedData;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches full spilled JSON artifact from sidecar RPC sap.context.read
  useEffect(() => {
    if (!shouldHydrate || !filePath || !cacheKey || !requestKey) return;
    let cancelled = false;
    const ctrl = new AbortController();
    void (async () => {
      const conn = readSapAdeConnection(options.environmentId);
      let rpcOutcome: ReadOutcome = { status: "unavailable" };
      if (conn) {
        const wsId = readSapActiveWorkspaceId(options.environmentId) ?? undefined;
        const wsRoot = asStr(options.cwd);
        const env = await postSapRpcJson(
          conn,
          "sap.context.read",
          {
            params: {
              filePath,
              ...(wsId ? { workspaceId: wsId } : {}),
              ...(wsRoot ? { workspaceRoot: wsRoot } : {}),
            },
            caller: {
              surface: "panel",
              contributionId: "sap",
              ...((wsId ?? wsRoot) ? { workspaceId: wsId ?? wsRoot } : {}),
              threadId: options.threadId,
            },
          },
          { signal: ctrl.signal },
        );
        if (isObj(env) && env.ok === true) rpcOutcome = parseArtifactRecord(env.data);
      }
      if (cancelled) return;
      if (rpcOutcome.status === "ok") {
        setCached(cacheKey, rpcOutcome.data);
        setAsyncState({ requestKey, status: "hydrated", data: rpcOutcome.data });
        return;
      }
      setAsyncState({ requestKey, status: rpcOutcome.status === "expired" ? "expired" : "error" });
    })();
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [
    shouldHydrate,
    filePath,
    cacheKey,
    requestKey,
    options.environmentId,
    options.threadId,
    options.cwd,
  ]);

  const retry = () => {
    if (cacheKey) hydratedCache.delete(cacheKey);
    setRetryCount((n) => n + 1);
  };
  const makeOut = (
    hydrationState: SapHydrationState,
    data?: Record<string, unknown>,
    notice?: string,
  ) => ({
    result: data ? mergeHydrated(toolResult, data) : toolResult,
    isSpilled: enabled && isSpilled,
    hydrationState,
    isHydrating: hydrationState === "loading",
    isExpired: hydrationState === "expired",
    notice,
    filePath: enabled && isSpilled ? filePath : undefined,
    retry,
  });

  const isResourceLink = Boolean(filePath?.startsWith("file://"));
  if (!enabled || !isSpilled) return makeOut("idle");
  if (!filePath) return makeOut("expired", undefined, SAP_SPILLOVER_EXPIRED_NOTICE);
  if (cachedData) return makeOut("hydrated", cachedData);
  if (asyncState !== null && asyncState.requestKey === requestKey) {
    if (asyncState.status === "hydrated" && asyncState.data)
      return makeOut("hydrated", asyncState.data);
    return makeOut(
      asyncState.status,
      undefined,
      asyncState.status === "expired"
        ? isResourceLink
          ? MCP_RESOURCE_LINK_EXPIRED_NOTICE
          : SAP_SPILLOVER_EXPIRED_NOTICE
        : isResourceLink
          ? MCP_RESOURCE_LINK_ERROR_NOTICE
          : SAP_SPILLOVER_ERROR_NOTICE,
    );
  }
  return makeOut("loading");
}
