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

import type { SapAdeGoHostClient } from "./goHostClient.ts";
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

export interface SapPrBridgeDeps {
  readonly goHost: Pick<SapAdeGoHostClient, "rpcCall">;
  readonly subscribeTopic: (
    listener: (topic: SapAdePushTopic, payload: Record<string, unknown>) => void,
  ) => () => void;
  readonly defaultCaller?: RpcCaller | undefined;
  readonly isAgentCaller?: (() => boolean) | undefined;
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
}

const DEFAULT_PANEL_CALLER: RpcCaller = { surface: "panel", contributionId: "sap" };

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
