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

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const trimmedString = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const extractActiveProfileIds = (data: unknown): Map<string, string> | null => {
  if (!isPlainRecord(data)) return null;
  const rawProfiles = data.profiles;
  const ids = new Map<string, string>();
  if (Array.isArray(rawProfiles)) {
    for (const item of rawProfiles) {
      if (!isPlainRecord(item)) continue;
      const id = trimmedString(item.id) || trimmedString(item.profileId);
      if (id.length > 0) ids.set(id.toLowerCase(), id);
    }
    return ids;
  }
  if (isPlainRecord(rawProfiles)) {
    for (const [key, item] of Object.entries(rawProfiles)) {
      const id =
        (isPlainRecord(item) ? trimmedString(item.id) || trimmedString(item.profileId) : "") ||
        key.trim();
      if (id.length > 0) ids.set(id.toLowerCase(), id);
    }
    return ids;
  }
  return null;
};

/**
 * Resolves exact SAP profile IDs bound to a project without collapsing distinct profiles that
 * share the same SAP system/client scope. Coalesces concurrent in-flight snapshot reads.
 */
export function createSapPrWorkspaceProfileResolver(
  deps: SapPrWorkspaceProfileResolverDeps,
): NonNullable<SapPrBridge["resolveProfilesForWorkspace"]> {
  interface WorkspaceProfileSnapshot {
    readonly activeProfileIds: ReadonlyMap<string, string> | null;
    readonly workspaces: ReadonlyArray<{
      readonly id: string;
      readonly projectId?: string | undefined;
      readonly path?: string | undefined;
    }>;
    readonly activeThreads: ReadonlyArray<{
      readonly id?: string | undefined;
      readonly projectId: string;
      readonly deletedAt: string | null;
      readonly archivedAt: string | null;
      readonly worktreePath: string | null;
    }>;
    readonly bindingsSummary: Readonly<Record<string, unknown>> | null;
  }

  let inFlightSnapshot: Promise<WorkspaceProfileSnapshot> | null = null;
  deps.subscribeTopic?.((topic) => {
    if (
      topic === "sap.settings.changed" ||
      topic === "sap.binding.changed" ||
      topic === "sap.pr.changed"
    ) {
      inFlightSnapshot = null;
    }
  });

  const readSnapshot = (): Promise<WorkspaceProfileSnapshot> => {
    if (inFlightSnapshot !== null) return inFlightSnapshot;
    const promise = Promise.all([
      deps.goHost
        .rpcCall("sap.settings", {}, DEFAULT_PANEL_CALLER)
        .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "" })),
      deps.workspace.listWorkspaces().catch(() => ({ workspaces: [], truncated: false })),
      Effect.runPromise(
        deps.host.listActiveThreads().pipe(Effect.catchCause(() => Effect.succeed([]))),
      ),
      deps.goHost
        .rpcCall("sap.bindings.summary", {}, DEFAULT_PANEL_CALLER)
        .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "" })),
    ])
      .then(([settingsRes, workspacesRes, activeThreads, summaryRes]): WorkspaceProfileSnapshot => {
        const activeProfileIds = settingsRes.ok ? extractActiveProfileIds(settingsRes.data) : null;
        const bindingsSummary =
          summaryRes.ok && isPlainRecord(summaryRes.data) ? summaryRes.data : null;
        return {
          activeProfileIds,
          workspaces: workspacesRes.workspaces,
          activeThreads,
          bindingsSummary,
        };
      })
      .finally(() => {
        if (inFlightSnapshot === promise) {
          inFlightSnapshot = null;
        }
      });
    inFlightSnapshot = promise;
    return promise;
  };

  return async (input) => {
    const snapshot = await readSnapshot();
    const seen = new Set<string>();
    const resolved: Array<SapPrWorkspaceProfileRef> = [];

    const addProfileId = (rawProfileId: string | null | undefined) => {
      const profileId = trimmedString(rawProfileId);
      if (profileId.length === 0) return;
      const normalized = profileId.toLowerCase();
      let canonicalId = profileId;
      if (snapshot.activeProfileIds !== null) {
        const matched = snapshot.activeProfileIds.get(normalized);
        if (matched === undefined) return;
        canonicalId = matched;
      }
      if (seen.has(normalized)) return;
      seen.add(normalized);
      resolved.push({ profileId: canonicalId });
    };

    const projectConfig = deps.projectSettings.get({
      projectId: input.projectId,
      workspaceRoot: input.workspaceRoot,
    });
    if (projectConfig.defaultProfileId !== null) {
      addProfileId(projectConfig.defaultProfileId);
    }

    let matchedSummary = false;
    if (snapshot.bindingsSummary !== null) {
      const projectPaths = new Set<string>();
      const projectWorkspaceIds = new Set<string>();
      const trimmedRoot = trimmedString(input.workspaceRoot);
      if (trimmedRoot.length > 0) {
        const canonicalRoot = canonicalWorkspacePath(trimmedRoot);
        projectPaths.add(canonicalRoot);
        projectWorkspaceIds.add(workspaceIdForPath(canonicalRoot));
      }
      if (input.projectId !== undefined) {
        for (const ws of snapshot.workspaces) {
          if (ws.projectId !== input.projectId) continue;
          if (ws.id.trim().length > 0) {
            projectWorkspaceIds.add(ws.id);
          }
          const trimmedPath = trimmedString(ws.path);
          if (trimmedPath.length > 0) {
            const canonical = canonicalWorkspacePath(trimmedPath);
            projectPaths.add(canonical);
            projectWorkspaceIds.add(workspaceIdForPath(canonical));
          }
        }
        for (const thread of snapshot.activeThreads) {
          if (
            thread.projectId !== input.projectId ||
            thread.deletedAt !== null ||
            thread.archivedAt !== null ||
            thread.worktreePath === null
          ) {
            continue;
          }
          const trimmedWorktree = trimmedString(thread.worktreePath);
          if (trimmedWorktree.length === 0) continue;
          const canonical = canonicalWorkspacePath(trimmedWorktree);
          projectPaths.add(canonical);
          projectWorkspaceIds.add(workspaceIdForPath(canonical));
        }
      }

      for (const [pathKey, rawEntry] of Object.entries(snapshot.bindingsSummary)) {
        if (!isPlainRecord(rawEntry)) continue;
        const wsId = trimmedString(rawEntry.workspaceId);
        const trimmedKey = trimmedString(pathKey);
        const matchesPath =
          trimmedKey.length > 0 && projectPaths.has(canonicalWorkspacePath(trimmedKey));
        const matchesWsId = wsId.length > 0 && projectWorkspaceIds.has(wsId);
        if (!matchesPath && !matchesWsId) continue;
        matchedSummary = true;
        addProfileId(trimmedString(rawEntry.profileId));
      }
    }

    // Sidecar 1.4.0 stores manual/auto attaches as thread-scoped bindings (`thread-binding-v1-*`)
    // and returns `{}` from `sap.bindings.summary`; fall back to `sap.binding.get` per active thread.
    if (!matchedSummary && input.projectId !== undefined) {
      const threadIds: string[] = [];
      const seenThreadIds = new Set<string>();
      for (const thread of snapshot.activeThreads) {
        if (
          thread.projectId !== input.projectId ||
          thread.deletedAt !== null ||
          thread.archivedAt !== null
        ) {
          continue;
        }
        const threadId = trimmedString(thread.id);
        if (threadId.length === 0 || seenThreadIds.has(threadId)) continue;
        seenThreadIds.add(threadId);
        threadIds.push(threadId);
      }

      const BATCH_SIZE = 8;
      for (let i = 0; i < threadIds.length; i += BATCH_SIZE) {
        const batch = threadIds.slice(i, i + BATCH_SIZE);
        const results = await Promise.all(
          batch.map((threadId) =>
            deps.goHost
              .rpcCall(
                "sap.binding.get",
                { threadId },
                { surface: "panel", contributionId: "sap", threadId },
              )
              .catch(() => ({ ok: false as const, code: "rpc_error" as const, error: "" })),
          ),
        );
        for (const res of results) {
          if (!res.ok || !isPlainRecord(res.data)) continue;
          const mode = trimmedString(res.data.mode);
          if (mode.length > 0 && mode !== "bound" && mode !== "mixed") continue;
          addProfileId(trimmedString(res.data.profileId));
        }
      }
    }

    return resolved;
  };
}

const toSapPrBridgeEvent = (
  topic: SapAdePushTopic,
  payload: Record<string, unknown>,
): SapPrBridgeEvent | null => {
  switch (topic) {
    case "sap.pr.changed":
      return {
        topic,
        payload: payload as SapPrChangedEvent & Readonly<Record<string, unknown>>,
      };
    case "sap.job.changed":
      return {
        topic,
        payload: payload as SapJobChangedEvent & Readonly<Record<string, unknown>>,
      };
    case "sap.pr.mergeProgress":
      return {
        topic,
        payload: payload as SapPrMergeProgressEvent & Readonly<Record<string, unknown>>,
      };
    case "sap.pr.reviewSubmitted":
      return {
        topic,
        payload: payload as SapPrReviewSubmittedEvent & Readonly<Record<string, unknown>>,
      };
    default:
      return null;
  }
};

/**
 * Deep facade over `GoHostClient` and push-topic subscriptions for SAP Pull Requests and
 * background jobs. Enforces ADR-0003 human-only guards before any merge/reconcile/resume/accept
 * RPC reaches the Go sidecar.
 */
export function createSapPrBridge(deps: SapPrBridgeDeps): SapPrBridge {
  const defaultCaller = deps.defaultCaller ?? DEFAULT_PANEL_CALLER;

  const resolveCaller = (options?: SapPrBridgeCallOptions): RpcCaller =>
    options?.caller ?? defaultCaller;

  const assertHumanCaller = (method: string, caller: RpcCaller): void => {
    if (isAgentCallerSurface(caller) || deps.isAgentCaller?.() === true) {
      throw new SapPrBridgeError(
        "ADR_0003_HUMAN_APPROVAL_REQUIRED",
        `ADR-0003: "${method}" requires direct human confirmation and cannot be invoked by an agent caller.`,
        { details: { method, surface: caller.surface } },
      );
    }
  };

  const invoke = async <TResult>(
    method: string,
    params: object,
    options?: SapPrBridgeCallOptions,
    humanOnly = false,
  ): Promise<TResult> => {
    const caller = resolveCaller(options);
    if (humanOnly) {
      assertHumanCaller(method, caller);
    }
    const response = await deps.goHost.rpcCall(
      method,
      params as Record<string, unknown>,
      caller,
      options?.signal,
    );
    if (!response.ok) {
      throw new SapPrBridgeError(response.code, response.error, {
        details: response.details,
      });
    }
    return response.data as TResult;
  };

  return {
    listPrs: (params = {}, options) => invoke<SapPrListResult>("sap.pr.list", params, options),
    getPr: (params, options) => invoke<SapPrGetResult>("sap.pr.get", params, options),
    getActivity: (params, options) =>
      invoke<SapPrActivityResult>("sap.pr.activity", params, options),
    getDiff: (params, options) => invoke<SapPrDiffResult>("sap.pr.diff", params, options),
    getDiffFileContents: (params, options) =>
      invoke<SapPrDiffFileContentsResult>("sap.pr.diffFileContents", params, options),
    listJobs: (params = {}, options) => invoke<SapJobsListResult>("sap.jobs.list", params, options),
    recheck: (params, options) => invoke<SapPrRecheckResult>("sap.pr.recheck", params, options),
    updatePr: (params, options) => invoke<SapPrUpdateResult>("sap.pr.update", params, options),
    comment: (params, options) => invoke<SapPrCommentResult>("sap.pr.comment", params, options),
    submitReview: (params, options) =>
      invoke<SapPrSubmitReviewResult>("sap.pr.submitReview", params, options),
    replyThread: (params, options) =>
      invoke<SapPrReplyThreadResult>("sap.pr.replyThread", params, options),
    resolveThread: (params, options) =>
      invoke<SapPrResolveThreadResult>("sap.pr.resolveThread", params, options),
    close: (params, options) => invoke<SapPrCloseResult>("sap.pr.close", params, options),
    merge: (params, options) => invoke<SapPrMergeResult>("sap.pr.merge", params, options, true),
    reconcile: (params, options) =>
      invoke<SapPrReconcileResult>("sap.pr.reconcile", params, options, true),
    resumeMerge: (params, options) =>
      invoke<SapPrResumeMergeResult>("sap.pr.resumeMerge", params, options, true),
    acceptSapState: (params, options) =>
      invoke<SapPrAcceptSapStateResult>("sap.pr.acceptSapState", params, options, true),

    ...(deps.resolveProfilesForWorkspace === undefined
      ? {}
      : { resolveProfilesForWorkspace: deps.resolveProfilesForWorkspace }),

    subscribePrEvents(listener: (event: SapPrBridgeEvent) => void): () => void {
      let active = true;
      const unsubscribeRaw = deps.subscribeTopic((topic, payload) => {
        if (!active) return;
        const event = toSapPrBridgeEvent(topic, payload);
        if (event === null) return;
        try {
          listener(event);
        } catch {
          // Isolate listener errors so one faulty consumer never breaks sibling subscribers.
        }
      });
      return () => {
        if (!active) return;
        active = false;
        unsubscribeRaw();
      };
    },
  };
}

let activeSapPrBridge: SapPrBridge | null = null;

export function registerActiveSapPrBridge(bridge: SapPrBridge | null): void {
  activeSapPrBridge = bridge;
}

export function getActiveSapPrBridge(): SapPrBridge | null {
  return activeSapPrBridge;
}

export type { SapBackgroundJob };
