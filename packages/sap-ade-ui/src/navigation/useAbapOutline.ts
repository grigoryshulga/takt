import { useEffect, useState } from "react";
import { computeAbapContentHash, type AbapOutlineNode } from "../abaplint/abaplintTypes";
import type { SapApiClient } from "../core/sapApiClient";
import type {
  SapNavigationOutlineRequest,
  SapNavigationOutlineResponse,
} from "../core/sapRpcTypes";

const OUTLINE_TYPES = new Set(
  "CLAS CLASS INTF INTERFACE PROG PROGRAM REPORT REPT INCL INCLUDE FUNC FUNCTION FUGR FUNCTION_GROUP".split(
    " ",
  ),
);
const ABAP_EXT_RE = /\.(?:clas|intf|prog|rept|incl|fugr|func)(?:\.[a-z0-9_]+)?\.abap$/i;
const EMPTY: readonly AbapOutlineNode[] = [];
const cache = new Map<string, SapNavigationOutlineResponse>();

export const isOutlineObjectType = (objectType?: string, filename?: string) =>
  OUTLINE_TYPES.has((objectType ?? "").trim().toUpperCase()) ||
  Boolean(filename && ABAP_EXT_RE.test(filename.trim()));
export const clearAbapOutlineCache = () => cache.clear();
const hasWorktreeFile = (r: SapNavigationOutlineRequest) =>
  Boolean(r.filename?.trim() && r.workspaceId?.trim());
const canRequestOutline = (r: SapNavigationOutlineRequest) =>
  typeof r.source === "string" ? r.source !== "" : hasWorktreeFile(r);
const emptyOutline = (r: SapNavigationOutlineRequest): SapNavigationOutlineResponse => ({
  engine: "tree-sitter",
  ...(r.objectType ? { objectType: r.objectType } : {}),
  ...(r.objectName ? { objectName: r.objectName } : {}),
  nodes: EMPTY,
});
const keyOf = (r: SapNavigationOutlineRequest, envId = "") => {
  if (!canRequestOutline(r)) return null;
  const id = (r.filename?.trim() || r.objectName?.trim() || "").toLowerCase();
  const h =
    typeof r.source === "string"
      ? computeAbapContentHash(r.source)
      : `remote:${envId}:${r.workspaceId?.trim() ?? ""}`;
  return `${(r.objectType ?? "").trim().toUpperCase()}\0${id}\0${h}`;
};
const readCache = (k: string) => {
  const hit = cache.get(k);
  if (hit) {
    cache.delete(k);
    cache.set(k, hit);
  }
  return hit;
};

export async function fetchAbapOutline(
  client: SapApiClient,
  request: SapNavigationOutlineRequest,
  opts?: { readonly signal?: AbortSignal | undefined },
): Promise<SapNavigationOutlineResponse> {
  const key = keyOf(request, client.environmentId);
  if (!key) return emptyOutline(request);
  const hit = readCache(key);
  if (hit) return hit;
  const ws = request.workspaceId ? { workspaceId: request.workspaceId } : {};
  const res = await client.request("sap.navigation.outline", request, {
    signal: opts?.signal,
    timeoutMs: 10_000,
    caller: { surface: "editor", contributionId: "sap-inspect", ...ws },
  });
  const nodes = Array.isArray(res?.nodes) ? res.nodes : EMPTY;
  const out: SapNavigationOutlineResponse = { ...res, engine: "tree-sitter", nodes };
  if (key && !opts?.signal?.aborted) {
    cache.delete(key);
    cache.set(key, out);
    if (cache.size > 64) cache.delete(cache.keys().next().value!);
  }
  return out;
}

export interface UseAbapOutlineInput extends SapNavigationOutlineRequest {
  readonly enabled?: boolean | undefined;
  readonly client?: SapApiClient | null | undefined;
}
export interface UseAbapOutlineResult {
  readonly nodes: readonly AbapOutlineNode[];
  readonly loading: boolean;
  readonly parseMs?: number | undefined;
  readonly error: string | null;
}

export function useAbapOutline(input: UseAbapOutlineInput): UseAbapOutlineResult {
  const { enabled = true, client, workspaceId, source, filename, objectType, objectName } = input;
  const req = { workspaceId, source, filename, objectType, objectName };
  const key = enabled && client ? keyOf(req, client.environmentId) : null;
  const cached = key ? cache.get(key) : undefined;
  const [state, setState] = useState<{
    key: string;
    res?: SapNavigationOutlineResponse;
    error: string | null;
  } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads sidecar tree-sitter outline and cancels stale requests on file/source change
  useEffect(() => {
    if (!key || !client || readCache(key)) return;
    const ctrl = new AbortController();
    fetchAbapOutline(
      client,
      { workspaceId, source, filename, objectType, objectName },
      { signal: ctrl.signal },
    )
      .then((res) => !ctrl.signal.aborted && setState({ key, res, error: null }))
      .catch((err: unknown) => {
        if (!ctrl.signal.aborted)
          setState({ key, error: err instanceof Error ? err.message : "Outline error" });
      });
    return () => ctrl.abort();
  }, [client, filename, key, objectName, objectType, source, workspaceId]);
  if (!key) return { nodes: EMPTY, loading: false, error: null };
  if (cached) return { nodes: cached.nodes, loading: false, parseMs: cached.parseMs, error: null };
  if (state?.key === key)
    return {
      nodes: state.res?.nodes ?? EMPTY,
      loading: false,
      parseMs: state.res?.parseMs,
      error: state.error,
    };
  return { nodes: EMPTY, loading: true, error: null };
}
