import {
  extractSapPr,
  extractSapPrList,
  type SapApiClient,
  type SapRequestOptions,
  type SapConnectionConfig,
} from "../core/sapApiClient";
import type {
  SapBackgroundJob,
  SapPrAcceptSapStateResult,
  SapPrActivityResult,
  SapPrCheckName,
  SapPrCloseResult,
  SapPrCommentResult,
  SapPrDiffFileContentsResult,
  SapPrDiffResult,
  SapPrMergeResult,
  SapPrPostAtcRerunResult,
  SapPrRecheckResult,
  SapPrReconcileResult,
  SapPrReplyThreadResult,
  SapPrResolveThreadResult,
  SapPrResumeMergeResult,
  SapPrReviewInlineInput,
  SapPrReviewVerdict,
  SapPrSubmitReviewResult,
  SapPrSyncBaselineParams,
  SapPrSyncBaselineResult,
  SapPrUpdateResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { selectSapPrByNumber, useSapStore } from "../core/sapStore";
import type { SapPrNativeReference } from "../host/types";
import {
  formatReadableSapPrSyncError,
  makeHumanSapCaller,
  selectRebindAncestorCandidate,
} from "./sapPrDataModel";

export interface SapPrCoordinatorDeps {
  readonly readConnection: (environmentId: string) => SapConnectionConfig | null;
  readonly createClient: (connection: SapConnectionConfig) => SapApiClient;
  readonly invalidateNative?:
    | ((environmentId: string, reference?: SapPrNativeReference) => Promise<void>)
    | undefined;
  readonly readActiveWorkspaceId?: ((environmentId: string) => string | null) | undefined;
  readonly notifyError?: ((title: string, error: unknown, fallback: string) => void) | undefined;
  readonly notifySuccess?: ((title: string, description?: string) => void) | undefined;
  readonly notifyInfo?: ((title: string, description?: string) => void) | undefined;
}

export type SapPrOperationPrRef = Pick<
  SapPullRequest,
  "id" | "number" | "workspaceId" | "repository" | "profileId"
>;

export interface SapPrOperationTarget {
  readonly environmentId: string;
  readonly pr: SapPrOperationPrRef;
  readonly reference?: SapPrNativeReference | undefined;
  readonly threadId?: string | undefined;
  readonly deps: SapPrCoordinatorDeps;
}

const SAP_PR_INVALIDATE_COOLDOWN_MS = 400;
const SAP_PR_DETAIL_HYDRATION_COOLDOWN_MS = 5_000;
const SAP_PR_WORKSPACE_LIST_COOLDOWN_MS = 5_000;

// Shared singleflight and cooldown maps (ADR-D2-06): both `@sap-ade/ui` hooks and
// `apps/web/src/sapAde/sapPrActions.ts` share these exact maps with zero duplicate caches.
const inFlightDetailHydrations = new Map<string, Promise<SapPullRequest | null>>();
const lastDetailHydrationAt = new Map<string, number>();
const inFlightWorkspaceHydrations = new Map<string, Promise<readonly SapPullRequest[]>>();
const lastWorkspaceHydrationAt = new Map<string, number>();
const inFlightInvalidations = new Map<string, Promise<void>>();
const lastInvalidationAt = new Map<string, number>();

export function resetSapPrCoordinatorCachesForTests(): void {
  inFlightDetailHydrations.clear();
  lastDetailHydrationAt.clear();
  inFlightWorkspaceHydrations.clear();
  lastWorkspaceHydrationAt.clear();
  inFlightInvalidations.clear();
  lastInvalidationAt.clear();
}

function buildSapPrInvalidationKey(
  environmentId: string,
  reference?: SapPrNativeReference,
): string {
  if (!reference) return `${environmentId}:*`;
  return `${environmentId}:${reference.projectId}:${(reference.host ?? "").toLowerCase()}:${reference.repository.toLowerCase()}#${reference.number}`;
}

function buildSapPrDetailHydrationKey(
  environmentId: string,
  repository: string,
  prNumber: number,
): string {
  return `${environmentId}:${repository.toLowerCase()}#${prNumber}`;
}

function buildSapPrWorkspaceHydrationKey(environmentId: string, workspaceId?: string): string {
  return `${environmentId}:${workspaceId ?? "*"}`;
}

function resolveClient(
  environmentId: string,
  deps: Pick<SapPrCoordinatorDeps, "readConnection" | "createClient">,
): SapApiClient | null {
  const connection = deps.readConnection(environmentId);
  if (!connection) return null;
  return deps.createClient(connection);
}

function requireClient(
  environmentId: string,
  deps: SapPrCoordinatorDeps,
  errorTitle: string,
): SapApiClient {
  const client = resolveClient(environmentId, deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    deps.notifyError?.(errorTitle, err, err.message);
    throw err;
  }
  return client;
}

function hydrateMutationResponse(
  environmentId: string,
  result: {
    readonly pr?: SapPullRequest | undefined;
    readonly job?: SapBackgroundJob | undefined;
  },
): void {
  const store = useSapStore.getState();
  if (result.pr) {
    store.hydratePrs([result.pr], { environmentId });
  }
  if (result.job) {
    store.hydrateJobs([result.job], { environmentId });
  }
}

export function invalidateSapPrNative(
  environmentId: string,
  reference?: SapPrNativeReference,
  options?: {
    readonly force?: boolean | undefined;
    readonly invalidateNative?:
      | ((environmentId: string, reference?: SapPrNativeReference) => Promise<void>)
      | undefined;
  },
): Promise<void> {
  const key = buildSapPrInvalidationKey(environmentId, reference);
  const existing = inFlightInvalidations.get(key);
  if (existing) return existing;
  // oxlint-disable-next-line effecttsgo/global-date -- client-side invalidation cooldown window outside Effect runtime.
  const now = Date.now();
  const last = lastInvalidationAt.get(key) ?? 0;
  if (!options?.force && now - last < SAP_PR_INVALIDATE_COOLDOWN_MS) {
    return Promise.resolve();
  }
  if (!options?.invalidateNative) {
    return Promise.resolve();
  }
  lastInvalidationAt.set(key, now);

  const run = (async () => {
    try {
      await options.invalidateNative!(environmentId, reference);
    } catch (error) {
      lastInvalidationAt.delete(key);
      throw error;
    } finally {
      inFlightInvalidations.delete(key);
    }
  })();

  inFlightInvalidations.set(key, run);
  return run;
}

export function hydrateSapPrDetailCore(
  environmentId: string,
  repository: string,
  prNumber: number,
  options: {
    readonly workspaceId?: string | undefined;
    readonly force?: boolean | undefined;
    readonly deps: Pick<
      SapPrCoordinatorDeps,
      "readConnection" | "createClient" | "readActiveWorkspaceId"
    >;
  },
): Promise<SapPullRequest | null> {
  const key = buildSapPrDetailHydrationKey(environmentId, repository, prNumber);
  const inFlight = inFlightDetailHydrations.get(key);
  if (inFlight) return inFlight;

  // oxlint-disable-next-line effecttsgo/global-date -- client-side hydration cooldown window outside Effect runtime.
  const now = Date.now();
  const last = lastDetailHydrationAt.get(key) ?? 0;
  if (!options.force && now - last < SAP_PR_DETAIL_HYDRATION_COOLDOWN_MS) {
    return Promise.resolve(
      selectSapPrByNumber(useSapStore.getState(), prNumber, { environmentId, repository }),
    );
  }

  const client = resolveClient(environmentId, options.deps);
  if (!client) return Promise.resolve(null);
  lastDetailHydrationAt.set(key, now);

  const task = (async (): Promise<SapPullRequest | null> => {
    try {
      const store = useSapStore.getState();
      const existing = selectSapPrByNumber(store, prNumber, { environmentId, repository });
      const workspaceId =
        options.workspaceId ??
        existing?.workspaceId ??
        options.deps.readActiveWorkspaceId?.(environmentId) ??
        undefined;
      const caller = makeHumanSapCaller(workspaceId, undefined);
      let getFailed = false;
      const [prResult, jobsResult] = await Promise.all([
        client
          .request(
            "sap.pr.get",
            {
              prNumber,
              ...(existing?.id ? { prId: existing.id } : {}),
              ...(workspaceId ? { workspaceId } : {}),
            },
            { caller },
          )
          .catch(() => {
            getFailed = true;
            return null;
          }),
        client
          .request("sap.jobs.list", workspaceId ? { workspaceId } : {}, { caller })
          .catch(() => null),
      ]);
      const nextStore = useSapStore.getState();
      const pr = extractSapPr(prResult);
      if (pr) {
        nextStore.hydratePrs([pr], { environmentId });
      }
      if (jobsResult?.jobs && Array.isArray(jobsResult.jobs)) {
        nextStore.hydrateJobs(jobsResult.jobs, { environmentId });
      }
      if (getFailed) {
        lastDetailHydrationAt.delete(key);
      }
      return pr;
    } finally {
      inFlightDetailHydrations.delete(key);
    }
  })();

  inFlightDetailHydrations.set(key, task);
  return task;
}

export function hydrateWorkspaceSapPrsCore(
  environmentId: string,
  workspaceId: string | undefined,
  options: {
    readonly force?: boolean | undefined;
    readonly deps: Pick<SapPrCoordinatorDeps, "readConnection" | "createClient">;
  },
): Promise<readonly SapPullRequest[]> {
  const scopeKey = buildSapPrWorkspaceHydrationKey(environmentId, workspaceId);
  const inFlight = inFlightWorkspaceHydrations.get(scopeKey);
  if (inFlight) return inFlight;

  // oxlint-disable-next-line effecttsgo/global-date -- client-side hydration cooldown window outside Effect runtime.
  const now = Date.now();
  const last = lastWorkspaceHydrationAt.get(scopeKey) ?? 0;
  if (!options.force && now - last < SAP_PR_WORKSPACE_LIST_COOLDOWN_MS) {
    return Promise.resolve([]);
  }

  const client = resolveClient(environmentId, options.deps);
  if (!client) return Promise.resolve([]);
  lastWorkspaceHydrationAt.set(scopeKey, now);

  const task = (async (): Promise<readonly SapPullRequest[]> => {
    try {
      const caller = makeHumanSapCaller(workspaceId, undefined);
      let listFailed = false;
      const [listResult, jobsResult] = await Promise.all([
        client
          .request(
            "sap.pr.list",
            {
              ...(workspaceId ? { workspaceId } : {}),
              includeClosed: true,
            },
            { caller },
          )
          .catch(() => {
            listFailed = true;
            return null;
          }),
        client
          .request("sap.jobs.list", workspaceId ? { workspaceId } : {}, { caller })
          .catch(() => null),
      ]);
      const nextStore = useSapStore.getState();
      const prs = extractSapPrList(listResult);
      if (prs.length > 0) {
        nextStore.hydratePrs(prs, { environmentId });
      }
      if (jobsResult?.jobs && Array.isArray(jobsResult.jobs)) {
        nextStore.hydrateJobs(jobsResult.jobs, { environmentId });
      }
      if (listFailed) {
        lastWorkspaceHydrationAt.delete(scopeKey);
      }
      return prs;
    } finally {
      inFlightWorkspaceHydrations.delete(scopeKey);
    }
  })();

  inFlightWorkspaceHydrations.set(scopeKey, task);
  return task;
}

async function refreshPrIfOmittedAndInvalidate(
  target: SapPrOperationTarget,
  nextPr: SapPullRequest | null,
): Promise<void> {
  const repo = target.pr.repository ?? target.reference?.repository;
  if (!nextPr && repo) {
    await hydrateSapPrDetailCore(target.environmentId, repo, target.pr.number, {
      workspaceId: target.pr.workspaceId,
      force: true,
      deps: target.deps,
    });
  }
  await invalidateSapPrNative(target.environmentId, target.reference, {
    force: true,
    invalidateNative: target.deps.invalidateNative,
  });
}

export async function loadSapPrActivityCore(
  target: SapPrOperationTarget & { readonly limit?: number | undefined },
  options?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
): Promise<SapPrActivityResult> {
  const client = requireClient(target.environmentId, target.deps, "Загрузка активности SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.limit !== undefined ? { limit: target.limit } : {}),
  };
  const requestOptions: SapRequestOptions = { ...options, caller };
  return client.prActivity
    ? client.prActivity(params, requestOptions)
    : client.request("sap.pr.activity", params, requestOptions);
}

export async function loadSapPrDiffCore(
  target: SapPrOperationTarget & { readonly commitOid?: string | undefined },
  options?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
): Promise<SapPrDiffResult> {
  const client = requireClient(target.environmentId, target.deps, "Загрузка diff SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.commitOid ? { commitOid: target.commitOid } : {}),
  };
  const requestOptions: SapRequestOptions = { ...options, caller };
  return client.prDiff
    ? client.prDiff(params, requestOptions)
    : client.request("sap.pr.diff", params, requestOptions);
}

export async function loadSapPrDiffFileContentsCore(
  target: SapPrOperationTarget & {
    readonly path: string;
    readonly commitOid?: string | undefined;
  },
  options?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
): Promise<SapPrDiffFileContentsResult> {
  const client = requireClient(target.environmentId, target.deps, "Загрузка файла diff SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    path: target.path,
    ...(target.commitOid ? { commitOid: target.commitOid } : {}),
  };
  const requestOptions: SapRequestOptions = { ...options, caller };
  return client.prDiffFileContents
    ? client.prDiffFileContents(params, requestOptions)
    : client.request("sap.pr.diffFileContents", params, requestOptions);
}

export async function commentSapPrCore(
  target: SapPrOperationTarget & { readonly body: string },
): Promise<SapPrCommentResult> {
  const client = requireClient(target.environmentId, target.deps, "Комментарий SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    body: target.body,
  };
  try {
    const result = client.prComment
      ? await client.prComment(params, { caller })
      : await client.request("sap.pr.comment", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await refreshPrIfOmittedAndInvalidate(target, result.pr ?? null);
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось отправить комментарий",
      error,
      "Ошибка добавления комментария к PR.",
    );
    throw error;
  }
}

export async function submitSapPrReviewCore(
  target: SapPrOperationTarget & {
    readonly verdict: SapPrReviewVerdict;
    readonly body?: string | undefined;
    readonly commitOid?: string | undefined;
    readonly comments?: readonly SapPrReviewInlineInput[] | undefined;
  },
): Promise<SapPrSubmitReviewResult> {
  const client = requireClient(target.environmentId, target.deps, "Отправка ревью SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    verdict: target.verdict,
    ...(target.body !== undefined ? { body: target.body } : {}),
    ...(target.commitOid ? { commitOid: target.commitOid } : {}),
    ...(target.comments ? { comments: target.comments } : {}),
  };
  try {
    const result = client.prSubmitReview
      ? await client.prSubmitReview(params, { caller })
      : await client.request("sap.pr.submitReview", params, { caller });
    const nextPr =
      result.pr &&
      result.threads &&
      result.threads.length > 0 &&
      (!result.pr.reviewThreads || result.pr.reviewThreads.length === 0)
        ? { ...result.pr, reviewThreads: result.threads }
        : result.pr;
    hydrateMutationResponse(target.environmentId, nextPr ? { pr: nextPr } : {});
    await refreshPrIfOmittedAndInvalidate(target, nextPr ?? null);
    return result;
  } catch (error) {
    target.deps.notifyError?.("Не удалось отправить ревью SAP PR", error, "Ошибка отправки ревью.");
    throw error;
  }
}

export async function replySapPrThreadCore(
  target: SapPrOperationTarget & {
    readonly reviewThreadId: string;
    readonly body: string;
    readonly resolve?: boolean | undefined;
    readonly commitOid?: string | undefined;
  },
): Promise<SapPrReplyThreadResult> {
  const client = requireClient(target.environmentId, target.deps, "Ответ в обсуждении SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    threadId: target.reviewThreadId,
    body: target.body,
    ...(target.resolve !== undefined ? { resolve: target.resolve } : {}),
    ...(target.commitOid ? { commitOid: target.commitOid } : {}),
  };
  try {
    const result = client.prReplyThread
      ? await client.prReplyThread(params, { caller })
      : await client.request("sap.pr.replyThread", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await refreshPrIfOmittedAndInvalidate(target, result.pr ?? null);
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось ответить в обсуждении",
      error,
      "Ошибка ответа в треде ревью.",
    );
    throw error;
  }
}

export async function resolveSapPrThreadCore(
  target: SapPrOperationTarget & {
    readonly reviewThreadId: string;
    readonly resolved: boolean;
  },
): Promise<SapPrResolveThreadResult> {
  const client = requireClient(target.environmentId, target.deps, "Статус обсуждения SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    threadId: target.reviewThreadId,
    resolved: target.resolved,
  };
  try {
    const result = client.prResolveThread
      ? await client.prResolveThread(params, { caller })
      : await client.request("sap.pr.resolveThread", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await refreshPrIfOmittedAndInvalidate(target, result.pr ?? null);
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось обновить статус обсуждения",
      error,
      "Ошибка изменения статуса треда ревью.",
    );
    throw error;
  }
}

export async function updateSapPrCore(
  target: SapPrOperationTarget & {
    readonly title?: string | undefined;
    readonly body?: string | undefined;
    readonly isDraft?: boolean | undefined;
    readonly transport?: string | null | undefined;
    readonly dependsOn?: number | string | null | undefined;
    readonly errorTitle?: string | undefined;
    readonly errorFallback?: string | undefined;
  },
): Promise<SapPrUpdateResult> {
  const errorTitle = target.errorTitle ?? "Не удалось обновить SAP PR";
  const client = requireClient(target.environmentId, target.deps, errorTitle);
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.title !== undefined ? { title: target.title } : {}),
    ...(target.body !== undefined ? { body: target.body } : {}),
    ...(target.isDraft !== undefined ? { isDraft: target.isDraft } : {}),
    ...(target.transport !== undefined ? { transport: target.transport } : {}),
    ...(target.dependsOn !== undefined ? { dependsOn: target.dependsOn } : {}),
  };
  try {
    const result = client.prUpdate
      ? await client.prUpdate(params, { caller })
      : await client.request("sap.pr.update", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      errorTitle,
      error,
      target.errorFallback ?? "Ошибка обновления SAP PR.",
    );
    throw error;
  }
}

export async function closeSapPrCore(
  target: SapPrOperationTarget & { readonly reason?: string | undefined },
): Promise<SapPrCloseResult> {
  const client = requireClient(target.environmentId, target.deps, "Закрытие SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.reason !== undefined ? { reason: target.reason } : {}),
  };
  try {
    const result = client.prClose
      ? await client.prClose(params, { caller })
      : await client.request("sap.pr.close", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.("Не удалось закрыть SAP PR", error, "Ошибка закрытия PR.");
    throw error;
  }
}

/** Unmount-safe human-only SAP PR merge (ADR-0003: never binds to a component AbortSignal). */
export async function mergeSapPrCore(
  target: SapPrOperationTarget & {
    readonly expectedHeadCommitOid?: string | undefined;
    readonly transport?: string | undefined;
    readonly force?: boolean | undefined;
  },
): Promise<SapPrMergeResult> {
  const client = requireClient(target.environmentId, target.deps, "Публикация SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.expectedHeadCommitOid
      ? { expectedHeadCommitOid: target.expectedHeadCommitOid }
      : {}),
    ...(target.transport ? { transport: target.transport } : {}),
    ...(target.force !== undefined ? { force: target.force } : {}),
  };
  try {
    const result = client.prMerge
      ? await client.prMerge(params, { caller })
      : await client.request("sap.pr.merge", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось запустить публикацию SAP PR",
      error,
      "Ошибка публикации в SAP.",
    );
    throw error;
  }
}

/** Unmount-safe human-only SAP PR resume merge (ADR-0003: survives tab/thread switches). */
export async function resumeSapPrMergeCore(
  target: SapPrOperationTarget & { readonly fromStep?: number | undefined },
): Promise<SapPrResumeMergeResult> {
  const client = requireClient(target.environmentId, target.deps, "Доливка SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.fromStep !== undefined ? { fromStep: target.fromStep } : {}),
  };
  try {
    const result = client.prResumeMerge
      ? await client.prResumeMerge(params, { caller })
      : await client.request("sap.pr.resumeMerge", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось продолжить публикацию SAP PR",
      error,
      "Ошибка доливки в SAP.",
    );
    throw error;
  }
}

export async function acceptSapPrStateCore(
  target: SapPrOperationTarget & { readonly reason?: string | undefined },
): Promise<SapPrAcceptSapStateResult> {
  const client = requireClient(target.environmentId, target.deps, "Принятие состояния SAP");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.reason ? { reason: target.reason } : {}),
  };
  try {
    const result = client.prAcceptSapState
      ? await client.prAcceptSapState(params, { caller })
      : await client.request("sap.pr.acceptSapState", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось принять состояние SAP",
      error,
      "Ошибка принятия состояния SAP.",
    );
    throw error;
  }
}

export async function syncSapPrBaselineCore(
  target: SapPrOperationTarget & { readonly workspaceRoot?: string | undefined },
): Promise<SapPrSyncBaselineResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    target.deps.notifyError?.(
      "Не удалось синхронизировать с SAP",
      formatReadableSapPrSyncError(err),
      formatReadableSapPrSyncError(err),
    );
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params: SapPrSyncBaselineParams = {
    prId: target.pr.id,
    ...(target.pr.profileId ? { profileId: target.pr.profileId } : {}),
    ...(target.workspaceRoot ? { workspaceRoot: target.workspaceRoot } : {}),
  };
  try {
    const result = client.prSyncBaseline
      ? await client.prSyncBaseline(params, { caller })
      : await client.request("sap.pr.syncBaseline", params, { caller });
    const nextPr = extractSapPr(result);
    hydrateMutationResponse(
      target.environmentId,
      nextPr ? { pr: nextPr, job: result.job } : { job: result.job },
    );
    await refreshPrIfOmittedAndInvalidate(target, nextPr);
    target.deps.notifySuccess?.(
      "База синхронизирована с SAP",
      "Проверка ETag обновлена. Можно повторить слияние PR.",
    );
    return result;
  } catch (error) {
    const readable = formatReadableSapPrSyncError(error);
    target.deps.notifyError?.("Не удалось синхронизировать с SAP", new Error(readable), readable);
    throw error;
  }
}

export async function reconcileSapPrCore(
  target: SapPrOperationTarget,
): Promise<SapPrReconcileResult> {
  const client = requireClient(target.environmentId, target.deps, "Сверка SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
  };
  try {
    const result = client.prReconcile
      ? await client.prReconcile(params, { caller })
      : await client.request("sap.pr.reconcile", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.("Не удалось выполнить сверку с SAP", error, "Ошибка сверки с SAP.");
    throw error;
  }
}

export async function recheckSapPrCore(
  target: SapPrOperationTarget & { readonly checks?: readonly SapPrCheckName[] | undefined },
): Promise<SapPrRecheckResult> {
  const client = requireClient(target.environmentId, target.deps, "Повторная проверка SAP PR");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.checks ? { checks: target.checks } : {}),
  };
  try {
    const result = client.prRecheck
      ? await client.prRecheck(params, { caller })
      : await client.request("sap.pr.recheck", params, { caller });
    hydrateMutationResponse(target.environmentId, result);
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось перезапустить проверки",
      error,
      "Ошибка повторной проверки.",
    );
    throw error;
  }
}

export async function rerunSapPrPostAtcCore(
  target: SapPrOperationTarget & { readonly variant?: string | undefined },
): Promise<SapPrPostAtcRerunResult> {
  const client = requireClient(target.environmentId, target.deps, "Повторный запуск post-ATC");
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadId);
  const variant = target.variant?.trim();
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(variant ? { variant } : {}),
  };
  try {
    const result = await client.request("sap.pr.postAtcRerun", params, { caller });
    const nextPr = extractSapPr(result);
    hydrateMutationResponse(target.environmentId, nextPr ? { pr: nextPr } : {});
    await invalidateSapPrNative(target.environmentId, target.reference, {
      force: true,
      invalidateNative: target.deps.invalidateNative,
    });
    return result;
  } catch (error) {
    target.deps.notifyError?.(
      "Не удалось перезапустить post-ATC",
      error,
      "Ошибка повторного запуска post-ATC.",
    );
    throw error;
  }
}

export async function detachSapPrDependencyCore(
  target: SapPrOperationTarget,
): Promise<SapPrUpdateResult> {
  return updateSapPrCore({
    ...target,
    dependsOn: null,
    errorTitle: "Не удалось отвязать зависимость",
    errorFallback: "Ошибка обновления зависимости PR.",
  });
}

export async function rebindSapPrDependencyCore(
  target: SapPrOperationTarget & { readonly dependsOn?: number | string | null | undefined },
): Promise<SapPrUpdateResult | null> {
  requireClient(target.environmentId, target.deps, "Перепривязка зависимости SAP PR");
  const fullPr = selectSapPrByNumber(useSapStore.getState(), target.pr.number, {
    environmentId: target.environmentId,
    repository: target.pr.repository,
    workspaceId: target.pr.workspaceId,
  });
  let nextDependsOn = target.dependsOn;
  if (nextDependsOn === undefined) {
    const candidate = selectRebindAncestorCandidate(fullPr, target.pr.number);
    if (candidate === null) {
      target.deps.notifyInfo?.(
        "Нет родительского PR для перепривязки",
        "В стеке нет открытого предка. Используйте «Отвязать зависимость».",
      );
      return null;
    }
    nextDependsOn = candidate;
  }
  return updateSapPrCore({
    ...target,
    dependsOn: nextDependsOn,
    errorTitle: "Не удалось перепривязать зависимость",
    errorFallback: "Ошибка обновления зависимости PR.",
  });
}
