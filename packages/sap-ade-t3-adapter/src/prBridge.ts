// oxlint-disable effecttsgo/extends-native-error -- Plain Node RPC bridge error surfaced at the host boundary.
import type * as Ports from "@sap-ade/core/ports";
import * as Effect from "effect/Effect";

import type { SapAdeGoHostClient } from "./goHostClient.ts";
import type { SapAdeHostServicesShape } from "./hostServices.ts";
import { canonicalWorkspacePath, type SapAdeWorkspacePort } from "./ports/workspaceT3.ts";
import type { SapAdeProjectSettingsStore } from "./projectSettings.ts";
import type { SapAdePushTopic, SapAdeRpcErrorCode } from "./protocol.ts";
import { isAgentCallerSurface } from "./rpcPolicy.ts";
import { collectProjectWorkspaceMatchers, isRec, str } from "./utils.ts";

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
      readonly payload: Ports.SapPrChangedEvent & Readonly<Record<string, unknown>>;
    }
  | {
      readonly topic: "sap.job.changed";
      readonly payload: Ports.SapJobChangedEvent & Readonly<Record<string, unknown>>;
    }
  | {
      readonly topic: "sap.pr.mergeProgress";
      readonly payload: Ports.SapPrMergeProgressEvent & Readonly<Record<string, unknown>>;
    }
  | {
      readonly topic: "sap.pr.reviewSubmitted";
      readonly payload: Ports.SapPrReviewSubmittedEvent & Readonly<Record<string, unknown>>;
    };

export interface SapPrBridgeCallOptions {
  readonly caller?: Ports.RpcCaller | undefined;
  readonly signal?: AbortSignal | undefined;
}
export interface SapPrWorkspaceProfileRef {
  readonly profileId: string;
}
type TopicSub = (
  listener: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void,
) => () => void;
type ProfileResolver = (input: {
  readonly projectId?: string | undefined;
  readonly workspaceRoot: string;
}) => Promise<ReadonlyArray<SapPrWorkspaceProfileRef>>;
type RpcFn<P, R> = (params: P, options?: SapPrBridgeCallOptions) => Promise<R>;
type OptRpcFn<P, R> = (params?: P, options?: SapPrBridgeCallOptions) => Promise<R>;

export interface SapPrWorkspaceProfileResolverDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall">;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly workspace: SapAdeWorkspacePort;
  readonly host: SapAdeHostServicesShape;
  readonly subscribeTopic?: TopicSub | undefined;
}
export interface SapPrBridgeDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall">;
  readonly subscribeTopic: TopicSub;
  readonly defaultCaller?: Ports.RpcCaller | undefined;
  readonly isAgentCaller?: (() => boolean) | undefined;
  readonly resolveProfilesForWorkspace?: ProfileResolver | undefined;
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
  listPrs: OptRpcFn<Ports.SapPrListParams, Ports.SapPrListResult>;
  getPr: RpcFn<Ports.SapPrGetParams, Ports.SapPrGetResult>;
  getActivity: RpcFn<Ports.SapPrActivityParams, Ports.SapPrActivityResult>;
  getDiff: RpcFn<Ports.SapPrDiffParams, Ports.SapPrDiffResult>;
  getDiffFileContents: RpcFn<Ports.SapPrDiffFileContentsParams, Ports.SapPrDiffFileContentsResult>;
  listJobs: OptRpcFn<Ports.SapJobsListParams, Ports.SapJobsListResult>;
  recheck: RpcFn<Ports.SapPrRecheckParams, Ports.SapPrRecheckResult>;
  updatePr: RpcFn<Ports.SapPrUpdateParams, Ports.SapPrUpdateResult>;
  comment: RpcFn<Ports.SapPrCommentParams, Ports.SapPrCommentResult>;
  submitReview: RpcFn<Ports.SapPrSubmitReviewParams, Ports.SapPrSubmitReviewResult>;
  replyThread: RpcFn<Ports.SapPrReplyThreadParams, Ports.SapPrReplyThreadResult>;
  resolveThread: RpcFn<Ports.SapPrResolveThreadParams, Ports.SapPrResolveThreadResult>;
  close: RpcFn<Ports.SapPrCloseParams, Ports.SapPrCloseResult>;
  merge: RpcFn<Ports.SapPrMergeParams, Ports.SapPrMergeResult>;
  reconcile: RpcFn<Ports.SapPrReconcileParams, Ports.SapPrReconcileResult>;
  resumeMerge: RpcFn<Ports.SapPrResumeMergeParams, Ports.SapPrResumeMergeResult>;
  acceptSapState: RpcFn<Ports.SapPrAcceptSapStateParams, Ports.SapPrAcceptSapStateResult>;
  subscribePrEvents(listener: (event: SapPrBridgeEvent) => void): () => void;
  readonly resolveProfilesForWorkspace?: ProfileResolver | undefined;
}

const DEFAULT_PANEL_CALLER: Ports.RpcCaller = { surface: "panel", contributionId: "sap" };
const PR_TOPIC_SET: ReadonlySet<string> = new Set(SAP_PR_EVENT_TOPICS);

const extractActiveProfileIds = (data: unknown): Map<string, string> | null => {
  if (!isRec(data)) return null;
  const raw = data.profiles;
  if (!Array.isArray(raw) && !isRec(raw)) return null;
  const ids = new Map<string, string>();
  const entries = Array.isArray(raw) ? raw.map((item) => ["", item] as const) : Object.entries(raw);
  for (const [key, item] of entries) {
    const id = (isRec(item) ? str(item.id) || str(item.profileId) : "") || key.trim();
    if (id) ids.set(id.toLowerCase(), id);
  }
  return ids;
};

export function createSapPrWorkspaceProfileResolver(
  deps: SapPrWorkspaceProfileResolverDeps,
): ProfileResolver {
  type Snap = {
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
  };
  let inFlight: Promise<Snap> | null = null;
  deps.subscribeTopic?.((t) => {
    if (t === "sap.settings.changed" || t === "sap.binding.changed" || t === "sap.pr.changed")
      inFlight = null;
  });

  const readSnapshot = (): Promise<Snap> => {
    if (inFlight) return inFlight;
    const promise = Promise.all([
      deps.goHost.rpcCall("sap.settings", {}, DEFAULT_PANEL_CALLER).catch(() => null),
      deps.workspace.listWorkspaces().catch(() => ({ workspaces: [], truncated: false })),
      Effect.runPromise(
        deps.host.listActiveThreads().pipe(Effect.catchCause(() => Effect.succeed([]))),
      ),
      deps.goHost.rpcCall("sap.bindings.summary", {}, DEFAULT_PANEL_CALLER).catch(() => null),
    ])
      .then(([sRes, wsRes, threads, sumRes]) => ({
        activeIds: sRes?.ok ? extractActiveProfileIds(sRes.data) : null,
        workspaces: wsRes.workspaces,
        threads,
        summary: sumRes?.ok && isRec(sumRes.data) ? sumRes.data : null,
      }))
      .finally(() => {
        if (inFlight === promise) inFlight = null;
      });
    return (inFlight = promise);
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
      if (canonical && !seen.has(key)) {
        seen.add(key);
        resolved.push({ profileId: canonical });
      }
    };
    add(
      deps.projectSettings.get({ projectId: input.projectId, workspaceRoot: input.workspaceRoot })
        .defaultProfileId,
    );

    let matchedSummary = false;
    if (snap.summary) {
      const { paths, wsIds } = collectProjectWorkspaceMatchers(
        input.projectId,
        input.workspaceRoot,
        snap.workspaces,
        snap.threads,
      );
      for (const [k, raw] of Object.entries(snap.summary)) {
        if (
          isRec(raw) &&
          ((k.trim() && paths.has(canonicalWorkspacePath(k))) ||
            (str(raw.workspaceId) && wsIds.has(str(raw.workspaceId))))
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

export function createSapPrBridge(deps: SapPrBridgeDeps): SapPrBridge {
  const defaultCaller = deps.defaultCaller ?? DEFAULT_PANEL_CALLER;
  const invoke = async <TResult>(
    method: string,
    params: object,
    options?: SapPrBridgeCallOptions,
    humanOnly = false,
  ): Promise<TResult> => {
    const caller = options?.caller ?? defaultCaller;
    if (humanOnly && (isAgentCallerSurface(caller) || deps.isAgentCaller?.() === true))
      throw new SapPrBridgeError(
        "ADR_0003_HUMAN_APPROVAL_REQUIRED",
        `ADR-0003: "${method}" requires direct human confirmation and cannot be invoked by an agent caller.`,
        { details: { method, surface: caller.surface } },
      );
    const res = await deps.goHost.rpcCall(
      method,
      params as Record<string, unknown>,
      caller,
      options?.signal,
    );
    if (!res.ok) throw new SapPrBridgeError(res.code, res.error, { details: res.details });
    return res.data as TResult;
  };

  return {
    listPrs: (p = {}, o) => invoke("sap.pr.list", p, o),
    getPr: (p, o) => invoke("sap.pr.get", p, o),
    getActivity: (p, o) => invoke("sap.pr.activity", p, o),
    getDiff: (p, o) => invoke("sap.pr.diff", p, o),
    getDiffFileContents: (p, o) => invoke("sap.pr.diffFileContents", p, o),
    listJobs: (p = {}, o) => invoke("sap.jobs.list", p, o),
    recheck: (p, o) => invoke("sap.pr.recheck", p, o),
    updatePr: (p, o) => invoke("sap.pr.update", p, o),
    comment: (p, o) => invoke("sap.pr.comment", p, o),
    submitReview: (p, o) => invoke("sap.pr.submitReview", p, o),
    replyThread: (p, o) => invoke("sap.pr.replyThread", p, o),
    resolveThread: (p, o) => invoke("sap.pr.resolveThread", p, o),
    close: (p, o) => invoke("sap.pr.close", p, o),
    merge: (p, o) => invoke("sap.pr.merge", p, o, true),
    reconcile: (p, o) => invoke("sap.pr.reconcile", p, o, true),
    resumeMerge: (p, o) => invoke("sap.pr.resumeMerge", p, o, true),
    acceptSapState: (p, o) => invoke("sap.pr.acceptSapState", p, o, true),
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
export type SapBackgroundJob = Ports.SapBackgroundJob;
