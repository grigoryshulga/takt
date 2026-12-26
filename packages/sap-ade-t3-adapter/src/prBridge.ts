// oxlint-disable effecttsgo/extends-native-error -- Plain Node RPC bridge error surfaced at the host boundary.
import type {
  RpcCaller,
  SapBackgroundJob,
  SapJobChangedEvent,
  SapJobsListParams,
  SapJobsListResult,
  SapPrAcceptSapStateParams,
  SapPrAcceptSapStateResult,
  SapPrActivityParams,
  SapPrActivityResult,
  SapPrChangedEvent,
  SapPrCloseParams,
  SapPrCloseResult,
  SapPrCommentParams,
  SapPrCommentResult,
  SapPrDiffFileContentsParams,
  SapPrDiffFileContentsResult,
  SapPrDiffParams,
  SapPrDiffResult,
  SapPrGetParams,
  SapPrGetResult,
  SapPrListParams,
  SapPrListResult,
  SapPrMergeParams,
  SapPrMergeProgressEvent,
  SapPrMergeResult,
  SapPrRecheckParams,
  SapPrRecheckResult,
  SapPrReconcileParams,
  SapPrReconcileResult,
  SapPrReplyThreadParams,
  SapPrReplyThreadResult,
  SapPrResolveThreadParams,
  SapPrResolveThreadResult,
  SapPrResumeMergeParams,
  SapPrResumeMergeResult,
  SapPrReviewSubmittedEvent,
  SapPrSubmitReviewParams,
  SapPrSubmitReviewResult,
  SapPrUpdateParams,
  SapPrUpdateResult,
} from "@sap-ade/core/ports";
import * as Effect from "effect/Effect";

import type { SapAdeGoHostClient } from "./goHostClient.ts";
import type { SapAdeHostServicesShape } from "./hostServices.ts";
import {
  canonicalWorkspacePath,
  workspaceIdForPath,
  type SapAdeWorkspacePort,
} from "./ports/workspaceT3.ts";
import type { SapAdeProjectSettingsStore } from "./projectSettings.ts";
import type { SapAdePushTopic, SapAdeRpcErrorCode } from "./protocol.ts";
import { isAgentCallerSurface } from "./rpcPolicy.ts";

export const SAP_PR_EVENT_TOPICS = [
  "sap.pr.changed",
  "sap.job.changed",
  "sap.pr.mergeProgress",
  "sap.pr.reviewSubmitted",
] as const;
export type SapPrEventTopic = (typeof SAP_PR_EVENT_TOPICS)[number];

export type SapPrBridgeEvent =
  | {
      readonly topic: "sap.pr.changed";
      readonly payload: SapPrChangedEvent & Readonly<Record<string, unknown>>;
    }
  | {
      readonly topic: "sap.job.changed";
      readonly payload: SapJobChangedEvent & Readonly<Record<string, unknown>>;
    }
  | {
      readonly topic: "sap.pr.mergeProgress";
      readonly payload: SapPrMergeProgressEvent & Readonly<Record<string, unknown>>;
    }
  | {
      readonly topic: "sap.pr.reviewSubmitted";
      readonly payload: SapPrReviewSubmittedEvent & Readonly<Record<string, unknown>>;
    };

export interface SapPrBridgeCallOptions {
  readonly caller?: RpcCaller | undefined;
  readonly signal?: AbortSignal | undefined;
}
export interface SapPrWorkspaceProfileRef {
  readonly profileId: string;
}

export interface SapPrWorkspaceProfileResolverDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall">;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly workspace: SapAdeWorkspacePort;
  readonly host: SapAdeHostServicesShape;
  readonly subscribeTopic?:
    | ((listener: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void) => () => void)
    | undefined;
}

export interface SapPrBridgeDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall">;
  readonly subscribeTopic: (
    listener: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void,
  ) => () => void;
  readonly defaultCaller?: RpcCaller | undefined;
  readonly isAgentCaller?: (() => boolean) | undefined;
  readonly resolveProfilesForWorkspace?:
    | ((input: {
        readonly projectId?: string | undefined;
        readonly workspaceRoot: string;
      }) => Promise<ReadonlyArray<SapPrWorkspaceProfileRef>>)
    | undefined;
}

export class SapPrBridgeError extends Error {
  readonly code: SapAdeRpcErrorCode;
  readonly details?: Readonly<Record<string, unknown>> | undefined;
  override readonly cause?: unknown;
  constructor(
    code: SapAdeRpcErrorCode,
    message: string,
    options?: {
      readonly details?: Readonly<Record<string, unknown>> | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(message);
    this.name = "SapPrBridgeError";
    this.code = code;
    this.details = options?.details;
    this.cause = options?.cause;
  }
}

export interface SapPrBridge {
  listPrs(params?: SapPrListParams, options?: SapPrBridgeCallOptions): Promise<SapPrListResult>;
  getPr(params: SapPrGetParams, options?: SapPrBridgeCallOptions): Promise<SapPrGetResult>;
  getActivity(
    params: SapPrActivityParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrActivityResult>;
  getDiff(params: SapPrDiffParams, options?: SapPrBridgeCallOptions): Promise<SapPrDiffResult>;
  getDiffFileContents(
    params: SapPrDiffFileContentsParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrDiffFileContentsResult>;
  listJobs(
    params?: SapJobsListParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapJobsListResult>;
  recheck(
    params: SapPrRecheckParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrRecheckResult>;
  updatePr(params: SapPrUpdateParams, options?: SapPrBridgeCallOptions): Promise<SapPrUpdateResult>;
  comment(
    params: SapPrCommentParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrCommentResult>;
  submitReview(
    params: SapPrSubmitReviewParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrSubmitReviewResult>;
  replyThread(
    params: SapPrReplyThreadParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrReplyThreadResult>;
  resolveThread(
    params: SapPrResolveThreadParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrResolveThreadResult>;
  close(params: SapPrCloseParams, options?: SapPrBridgeCallOptions): Promise<SapPrCloseResult>;
  merge(params: SapPrMergeParams, options?: SapPrBridgeCallOptions): Promise<SapPrMergeResult>;
  reconcile(
    params: SapPrReconcileParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrReconcileResult>;
  resumeMerge(
    params: SapPrResumeMergeParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrResumeMergeResult>;
  acceptSapState(
    params: SapPrAcceptSapStateParams,
    options?: SapPrBridgeCallOptions,
  ): Promise<SapPrAcceptSapStateResult>;
  subscribePrEvents(listener: (event: SapPrBridgeEvent) => void): () => void;
  readonly resolveProfilesForWorkspace?:
    | ((input: {
        readonly projectId?: string | undefined;
        readonly workspaceRoot: string;
      }) => Promise<ReadonlyArray<SapPrWorkspaceProfileRef>>)
    | undefined;
}

const DEFAULT_PANEL_CALLER: RpcCaller = { surface: "panel", contributionId: "sap" };
const PR_TOPIC_SET: ReadonlySet<string> = new Set(SAP_PR_EVENT_TOPICS);
const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

const extractActiveProfileIds = (data: unknown): Map<string, string> | null => {
  if (!isRec(data)) return null;
  const raw = data.profiles;
  const ids = new Map<string, string>();
  if (Array.isArray(raw)) {
    for (const item of raw) {
      const id = isRec(item) ? str(item.id) || str(item.profileId) : "";
      if (id) ids.set(id.toLowerCase(), id);
    }
    return ids;
  }
  if (isRec(raw)) {
    for (const [key, item] of Object.entries(raw)) {
      const id = (isRec(item) ? str(item.id) || str(item.profileId) : "") || key.trim();
      if (id) ids.set(id.toLowerCase(), id);
    }
    return ids;
  }
  return null;
};

export function createSapPrWorkspaceProfileResolver(
  deps: SapPrWorkspaceProfileResolverDeps,
): NonNullable<SapPrBridge["resolveProfilesForWorkspace"]> {
  let inFlight: Promise<{
    readonly activeIds: ReadonlyMap<string, string> | null;
    readonly workspaces: ReadonlyArray<{
      readonly id: string;
      readonly projectId?: string | undefined;
      readonly path?: string | undefined;
    }>;
    readonly threads: ReadonlyArray<{
      readonly id?: string | undefined;
      readonly projectId: string;
      readonly deletedAt: string | null;
      readonly archivedAt: string | null;
      readonly worktreePath: string | null;
    }>;
    readonly summary: Readonly<Record<string, unknown>> | null;
  }> | null = null;

  deps.subscribeTopic?.((topic) => {
    if (
      topic === "sap.settings.changed" ||
      topic === "sap.binding.changed" ||
      topic === "sap.pr.changed"
    )
      inFlight = null;
  });

  const readSnapshot = () => {
    if (inFlight) return inFlight;
    const promise = Promise.all([
      deps.goHost.rpcCall("sap.settings", {}, DEFAULT_PANEL_CALLER).catch(() => null),
      deps.workspace.listWorkspaces().catch(() => ({ workspaces: [], truncated: false })),
      Effect.runPromise(
        deps.host.listActiveThreads().pipe(Effect.catchCause(() => Effect.succeed([]))),
      ),
      deps.goHost.rpcCall("sap.bindings.summary", {}, DEFAULT_PANEL_CALLER).catch(() => null),
    ])
      .then(([settingsRes, wsRes, threads, summaryRes]) => ({
        activeIds: settingsRes?.ok ? extractActiveProfileIds(settingsRes.data) : null,
        workspaces: wsRes.workspaces,
        threads,
        summary: summaryRes?.ok && isRec(summaryRes.data) ? summaryRes.data : null,
      }))
      .finally(() => {
        if (inFlight === promise) inFlight = null;
      });
    inFlight = promise;
    return promise;
  };

  return async (input) => {
    const snap = await readSnapshot();
    const seen = new Set<string>();
    const resolved: SapPrWorkspaceProfileRef[] = [];
    const add = (raw?: string | null) => {
      const id = str(raw);
      if (!id) return;
      const key = id.toLowerCase();
      const canonical = snap.activeIds ? snap.activeIds.get(key) : id;
      if (!canonical || seen.has(key)) return;
      seen.add(key);
      resolved.push({ profileId: canonical });
    };
    add(
      deps.projectSettings.get({ projectId: input.projectId, workspaceRoot: input.workspaceRoot })
        .defaultProfileId,
    );

    let matchedSummary = false;
    if (snap.summary) {
      const paths = new Set<string>();
      const wsIds = new Set<string>();
      const addPath = (p?: string | null) => {
        const t = str(p);
        if (!t) return;
        const c = canonicalWorkspacePath(t);
        paths.add(c);
        wsIds.add(workspaceIdForPath(c));
      };
      addPath(input.workspaceRoot);
      if (input.projectId !== undefined) {
        for (const ws of snap.workspaces)
          if (ws.projectId === input.projectId) {
            if (ws.id.trim()) wsIds.add(ws.id);
            addPath(ws.path);
          }
        for (const t of snap.threads)
          if (t.projectId === input.projectId && !t.deletedAt && !t.archivedAt)
            addPath(t.worktreePath);
      }
      for (const [k, raw] of Object.entries(snap.summary)) {
        if (!isRec(raw)) continue;
        if (
          (k.trim() && paths.has(canonicalWorkspacePath(k))) ||
          (str(raw.workspaceId) && wsIds.has(str(raw.workspaceId)))
        ) {
          matchedSummary = true;
          add(str(raw.profileId));
        }
      }
    }

    if (!matchedSummary && input.projectId !== undefined) {
      const threadIds = [
        ...new Set(
          snap.threads
            .filter((t) => t.projectId === input.projectId && !t.deletedAt && !t.archivedAt)
            .map((t) => str(t.id))
            .filter(Boolean),
        ),
      ];
      for (let i = 0; i < threadIds.length; i += 8) {
        const results = await Promise.all(
          threadIds
            .slice(i, i + 8)
            .map((threadId) =>
              deps.goHost
                .rpcCall(
                  "sap.binding.get",
                  { threadId },
                  { surface: "panel", contributionId: "sap", threadId },
                )
                .catch(() => null),
            ),
        );
        for (const res of results) {
          if (!res?.ok || !isRec(res.data)) continue;
          const mode = str(res.data.mode);
          if (!mode || mode === "bound" || mode === "mixed") add(str(res.data.profileId));
        }
      }
    }
    return resolved;
  };
}

/** Deep facade over GoHostClient for SAP Pull Requests. Enforces ADR-0003 human-only guards. */
export function createSapPrBridge(deps: SapPrBridgeDeps): SapPrBridge {
  const defaultCaller = deps.defaultCaller ?? DEFAULT_PANEL_CALLER;
  const invoke = async <TResult>(
    method: string,
    params: object,
    options?: SapPrBridgeCallOptions,
    humanOnly = false,
  ): Promise<TResult> => {
    const caller = options?.caller ?? defaultCaller;
    if (humanOnly && (isAgentCallerSurface(caller) || deps.isAgentCaller?.() === true)) {
      throw new SapPrBridgeError(
        "ADR_0003_HUMAN_APPROVAL_REQUIRED",
        `ADR-0003: "${method}" requires direct human confirmation and cannot be invoked by an agent caller.`,
        { details: { method, surface: caller.surface } },
      );
    }
    const response = await deps.goHost.rpcCall(
      method,
      params as Record<string, unknown>,
      caller,
      options?.signal,
    );
    if (!response.ok)
      throw new SapPrBridgeError(response.code, response.error, { details: response.details });
    return response.data as TResult;
  };

  return {
    listPrs: (params = {}, o) => invoke("sap.pr.list", params, o),
    getPr: (params, o) => invoke("sap.pr.get", params, o),
    getActivity: (params, o) => invoke("sap.pr.activity", params, o),
    getDiff: (params, o) => invoke("sap.pr.diff", params, o),
    getDiffFileContents: (params, o) => invoke("sap.pr.diffFileContents", params, o),
    listJobs: (params = {}, o) => invoke("sap.jobs.list", params, o),
    recheck: (params, o) => invoke("sap.pr.recheck", params, o),
    updatePr: (params, o) => invoke("sap.pr.update", params, o),
    comment: (params, o) => invoke("sap.pr.comment", params, o),
    submitReview: (params, o) => invoke("sap.pr.submitReview", params, o),
    replyThread: (params, o) => invoke("sap.pr.replyThread", params, o),
    resolveThread: (params, o) => invoke("sap.pr.resolveThread", params, o),
    close: (params, o) => invoke("sap.pr.close", params, o),
    merge: (params, o) => invoke("sap.pr.merge", params, o, true),
    reconcile: (params, o) => invoke("sap.pr.reconcile", params, o, true),
    resumeMerge: (params, o) => invoke("sap.pr.resumeMerge", params, o, true),
    acceptSapState: (params, o) => invoke("sap.pr.acceptSapState", params, o, true),
    ...(deps.resolveProfilesForWorkspace
      ? { resolveProfilesForWorkspace: deps.resolveProfilesForWorkspace }
      : {}),
    subscribePrEvents(listener) {
      let active = true;
      const unsub = deps.subscribeTopic((topic, payload) => {
        if (!active || !PR_TOPIC_SET.has(topic)) return;
        try {
          listener({ topic, payload } as SapPrBridgeEvent);
        } catch {}
      });
      return () => {
        if (active) {
          active = false;
          unsub();
        }
      };
    },
  };
}

let activeSapPrBridge: SapPrBridge | null = null;
export const registerActiveSapPrBridge = (bridge: SapPrBridge | null): void => {
  activeSapPrBridge = bridge;
};
export const getActiveSapPrBridge = (): SapPrBridge | null => activeSapPrBridge;
export type { SapBackgroundJob };
