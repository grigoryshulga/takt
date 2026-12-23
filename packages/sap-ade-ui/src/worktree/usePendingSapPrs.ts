import { useCallback, useEffect, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { extractSapPrList, SapRpcError, type SapApiClient } from "../core/sapApiClient";
import type { SapPullRequest } from "../core/sapRpcTypes";
import { selectOpenSapPrsForWorkspace, useSapStore } from "../core/sapStore";
import { resolvePrTransportCode } from "../pr/sapPrFormatting";

export function isSapPrListUnsupportedError(error: unknown): boolean {
  if (error instanceof SapRpcError) {
    const code = error.code.trim().toUpperCase();
    if (
      code === "METHOD_NOT_FOUND" ||
      code === "UNSUPPORTED" ||
      code === "UNSUPPORTED_METHOD" ||
      code === "NOT_IMPLEMENTED" ||
      code === "-32601"
    ) {
      return true;
    }
  }
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const lower = message.toLowerCase();
  return (
    lower.includes("unknown rpc method") ||
    lower.includes("method not found") ||
    lower.includes("unsupported method") ||
    lower.includes("not supported") ||
    (lower.includes("sap.pr.list") && lower.includes("unknown"))
  );
}

export function matchesSapPrFilter(pr: SapPullRequest, rawFilter: string): boolean {
  const query = rawFilter.trim().toLowerCase();
  if (!query) return true;
  const transport = resolvePrTransportCode(pr) ?? "";
  const haystack = [
    `pr#${pr.number}`,
    `#${pr.number}`,
    String(pr.number),
    pr.title,
    pr.branch ?? "",
    transport,
  ]
    .join("\n")
    .toLowerCase();
  return haystack.includes(query);
}

export interface UsePendingSapPrsParams {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly profileId?: string | null | undefined;
  readonly filter?: string | undefined;
  readonly refreshNonce?: number | undefined;
}

export interface UsePendingSapPrsResult {
  readonly allOpenPrs: readonly SapPullRequest[];
  readonly visiblePrs: readonly SapPullRequest[];
  readonly loading: boolean;
  readonly loaded: boolean;
  readonly error: string;
  readonly retry: () => Promise<void>;
}

export function usePendingSapPrs({
  client,
  workspaceId,
  profileId,
  filter = "",
  refreshNonce = 0,
}: UsePendingSapPrsParams): UsePendingSapPrsResult {
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const seqRef = useRef(0);
  const mountedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);

  const allOpenPrs = useSapStore(
    useShallow((state) =>
      selectOpenSapPrsForWorkspace(state, workspaceId, profileId, {
        environmentId: client.environmentId,
      }),
    ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle and aborts in-flight sap.pr.list requests on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
    };
  }, []);

  const load = useCallback(async () => {
    const seq = ++seqRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setLoading(true);
    try {
      const result = await client.request(
        "sap.pr.list",
        { workspaceId, includeClosed: true },
        { signal: controller.signal },
      );
      if (controller.signal.aborted || !mountedRef.current || seqRef.current !== seq) return;
      const prs = extractSapPrList(result);
      useSapStore.getState().hydratePrs(prs, {
        environmentId: client.environmentId,
        workspaceId,
      });
      setError("");
      setLoaded(true);
    } catch (cause) {
      if (controller.signal.aborted || !mountedRef.current || seqRef.current !== seq) return;
      if (isSapPrListUnsupportedError(cause)) {
        setError("");
        setLoaded(true);
      } else {
        setError(
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось загрузить запросы на публикацию.",
        );
        setLoaded(true);
      }
    } finally {
      if (mountedRef.current && seqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [client, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches open SAP PRs for the bound worktree on mount and manual refresh
  useEffect(() => {
    if (refreshNonce < 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- initiates async RPC read for this workspace
    void load();
  }, [load, refreshNonce]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps pending SAP PRs live with sap.pr.* and sap.job.changed events
  useEffect(() => {
    return client.subscribeEvents((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      const store = useSapStore.getState();
      if (event.topic === "sap.pr.changed") {
        store.applyPrEvent({ ...event, environmentId: client.environmentId });
        if (!event.pr) {
          void load();
        }
        return;
      }
      if (event.topic === "sap.pr.mergeProgress") {
        store.applyMergeProgressEvent({ ...event, environmentId: client.environmentId });
        return;
      }
      if (event.topic === "sap.job.changed") {
        store.applyJobEvent({ ...event, environmentId: client.environmentId });
      }
    });
  }, [client, load, workspaceId]);

  const visiblePrs = filter.trim()
    ? allOpenPrs.filter((pr) => matchesSapPrFilter(pr, filter))
    : allOpenPrs;

  return {
    allOpenPrs,
    visiblePrs,
    loading,
    loaded,
    error,
    retry: load,
  };
}
