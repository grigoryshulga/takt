import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  extractSapPr,
  extractSapPrList,
  type SapApiClient,
  type SapConnectionConfig,
  type SapRequestOptions,
} from "../core/sapApiClient";
import type * as Rpc from "../core/sapRpcTypes";
import { selectSapPrByNumber, useSapStore } from "../core/sapStore";
import { useSapHost } from "../host/SapHostContext";
import type { SapHostAdapter, SapPrNativeReference } from "../host/types";
import {
  buildSapPrViewState,
  formatReadableSapPrSyncError,
  makeHumanSapCaller,
  selectRebindAncestorCandidate,
  selectSapPrActiveJob,
  selectSapPrJobs,
  selectSapPrRecord,
  type SapPrLookup,
  type SapPrViewState,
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
  Rpc.SapPullRequest,
  "id" | "number" | "workspaceId" | "repository" | "profileId"
>;

export interface SapPrOperationTarget {
  readonly environmentId: string;
  readonly pr: SapPrOperationPrRef;
  readonly reference?: SapPrNativeReference | undefined;
  readonly threadId?: string | undefined;
  readonly deps: SapPrCoordinatorDeps;
}

type Gate<T> = { readonly inFlight: Map<string, Promise<T>>; readonly lastAt: Map<string, number> };
const makeGate = <T>(): Gate<T> => ({ inFlight: new Map(), lastAt: new Map() });
// Shared singleflight and cooldown maps (ADR-D2-06).
const detailGate = makeGate<Rpc.SapPullRequest | null>();
const workspaceGate = makeGate<readonly Rpc.SapPullRequest[]>();
const invalidateGate = makeGate<void>();

export function resetSapPrCoordinatorCachesForTests(): void {
  for (const g of [detailGate, workspaceGate, invalidateGate]) {
    g.inFlight.clear();
    g.lastAt.clear();
  }
}

const errMsg = (e: unknown, fb: string) =>
  e instanceof Error && e.message.trim() ? e.message : fb;

const defined = (obj: Record<string, unknown>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) out[k] = v;
  return out;
};

const getClient = (
  envId: string,
  deps: Pick<SapPrCoordinatorDeps, "readConnection" | "createClient">,
): SapApiClient | null => {
  const conn = deps.readConnection(envId);
  return conn ? deps.createClient(conn) : null;
};

const needClient = (envId: string, deps: SapPrCoordinatorDeps, title: string): SapApiClient => {
  const c = getClient(envId, deps);
  if (c) return c;
  const err = new Error("Подключение к серверу SAP ADE недоступно.");
  deps.notifyError?.(title, err, err.message);
  throw err;
};

const hydrate = (
  environmentId: string,
  res: {
    readonly pr?: Rpc.SapPullRequest | undefined;
    readonly job?: Rpc.SapBackgroundJob | undefined;
  },
) => {
  const s = useSapStore.getState();
  if (res.pr) s.hydratePrs([res.pr], { environmentId });
  if (res.job) s.hydrateJobs([res.job], { environmentId });
};

const baseOf = (t: SapPrOperationTarget) => ({
  prId: t.pr.id,
  prNumber: t.pr.number,
  workspaceId: t.pr.workspaceId,
});

function callPr<R>(
  c: SapApiClient,
  method: keyof SapApiClient | null,
  rpc: Parameters<SapApiClient["request"]>[0],
  params: Record<string, unknown>,
  opts: SapRequestOptions,
): Promise<R> {
  const fn = method
    ? (c[method] as ((p: unknown, o: SapRequestOptions) => Promise<R>) | undefined)
    : undefined;
  return fn ? fn.call(c, params, opts) : (c.request(rpc, params as never, opts) as Promise<R>);
}

function runGated<T>(
  gate: Gate<T>,
  key: string,
  ms: number,
  force: boolean | undefined,
  onCooldown: () => T,
  run: (clear: () => void) => Promise<T>,
): Promise<T> {
  const cur = gate.inFlight.get(key);
  if (cur) return cur;
  // oxlint-disable-next-line effecttsgo/global-date -- client-side cooldown window outside Effect runtime.
  const now = Date.now();
  if (!force && now - (gate.lastAt.get(key) ?? 0) < ms) return Promise.resolve(onCooldown());
  gate.lastAt.set(key, now);
  const task = run(() => gate.lastAt.delete(key)).finally(() => gate.inFlight.delete(key));
  gate.inFlight.set(key, task);
  return task;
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
  if (!options?.invalidateNative) return Promise.resolve();
  const key = reference
    ? `${environmentId}:${reference.projectId}:${(reference.host ?? "").toLowerCase()}:${reference.repository.toLowerCase()}#${reference.number}`
    : `${environmentId}:*`;
  return runGated(
    invalidateGate,
    key,
    400,
    options.force,
    () => undefined,
    async (clear) => {
      try {
        await options.invalidateNative!(environmentId, reference);
      } catch (e) {
        clear();
        throw e;
      }
    },
  );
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
): Promise<Rpc.SapPullRequest | null> {
  const client = getClient(environmentId, options.deps);
  if (!client) return Promise.resolve(null);
  return runGated(
    detailGate,
    `${environmentId}:${repository.toLowerCase()}#${prNumber}`,
    5_000,
    options.force,
    () => selectSapPrByNumber(useSapStore.getState(), prNumber, { environmentId, repository }),
    async (clear) => {
      const existing = selectSapPrByNumber(useSapStore.getState(), prNumber, {
        environmentId,
        repository,
      });
      const wsId =
        options.workspaceId ??
        existing?.workspaceId ??
        options.deps.readActiveWorkspaceId?.(environmentId) ??
        undefined;
      const caller = makeHumanSapCaller(wsId, undefined);
      let failed = false;
      const [prRes, jobsRes] = await Promise.all([
        client
          .request(
            "sap.pr.get",
            { prNumber, ...defined({ prId: existing?.id, workspaceId: wsId }) } as never,
            { caller },
          )
          .catch(() => ((failed = true), null)),
        client
          .request("sap.jobs.list", wsId ? { workspaceId: wsId } : {}, { caller })
          .catch(() => null),
      ]);
      const store = useSapStore.getState();
      const pr = extractSapPr(prRes);
      if (pr) store.hydratePrs([pr], { environmentId });
      if (Array.isArray(jobsRes?.jobs)) store.hydrateJobs(jobsRes.jobs, { environmentId });
      if (failed) clear();
      return pr;
    },
  );
}

export function hydrateWorkspaceSapPrsCore(
  environmentId: string,
  workspaceId: string | undefined,
  options: {
    readonly force?: boolean | undefined;
    readonly deps: Pick<SapPrCoordinatorDeps, "readConnection" | "createClient">;
  },
): Promise<readonly Rpc.SapPullRequest[]> {
  const client = getClient(environmentId, options.deps);
  if (!client) return Promise.resolve([]);
  return runGated(
    workspaceGate,
    `${environmentId}:${workspaceId ?? "*"}`,
    5_000,
    options.force,
    () => [],
    async (clear) => {
      const caller = makeHumanSapCaller(workspaceId, undefined);
      let failed = false;
      const [listRes, jobsRes] = await Promise.all([
        client
          .request("sap.pr.list", { ...defined({ workspaceId }), includeClosed: true } as never, {
            caller,
          })
          .catch(() => ((failed = true), null)),
        client
          .request("sap.jobs.list", workspaceId ? { workspaceId } : {}, { caller })
          .catch(() => null),
      ]);
      const store = useSapStore.getState();
      const prs = extractSapPrList(listRes);
      if (prs.length > 0) store.hydratePrs(prs, { environmentId });
      if (Array.isArray(jobsRes?.jobs)) store.hydrateJobs(jobsRes.jobs, { environmentId });
      if (failed) clear();
      return prs;
    },
  );
}

async function runMut<
  T extends {
    readonly pr?: Rpc.SapPullRequest | undefined;
    readonly job?: Rpc.SapBackgroundJob | undefined;
  },
>(
  t: SapPrOperationTarget,
  method: keyof SapApiClient | null,
  rpc: Parameters<SapApiClient["request"]>[0],
  extra: Record<string, unknown>,
  msgs: readonly [reqTitle: string, errTitle: string, errFallback: string],
  opts?: {
    readonly refreshIfOmitted?: boolean;
    readonly mapPr?: (r: T) => Rpc.SapPullRequest | undefined;
  },
): Promise<T> {
  const client = needClient(t.environmentId, t.deps, msgs[0]);
  try {
    const res = await callPr<T>(
      client,
      method,
      rpc,
      { ...baseOf(t), ...defined(extra) },
      {
        caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId),
      },
    );
    const nextPr = opts?.mapPr ? opts.mapPr(res) : res.pr;
    hydrate(t.environmentId, { pr: nextPr, job: res.job });
    const repo = t.pr.repository ?? t.reference?.repository;
    if (opts?.refreshIfOmitted && !nextPr && repo) {
      await hydrateSapPrDetailCore(t.environmentId, repo, t.pr.number, {
        workspaceId: t.pr.workspaceId,
        force: true,
        deps: t.deps,
      });
    }
    await invalidateSapPrNative(t.environmentId, t.reference, {
      force: true,
      invalidateNative: t.deps.invalidateNative,
    });
    return res;
  } catch (error) {
    t.deps.notifyError?.(msgs[1], error, msgs[2]);
    throw error;
  }
}

const runRead = <T>(
  t: SapPrOperationTarget,
  method: keyof SapApiClient,
  rpc: Parameters<SapApiClient["request"]>[0],
  extra: Record<string, unknown>,
  title: string,
  o?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
): Promise<T> =>
  callPr<T>(
    needClient(t.environmentId, t.deps, title),
    method,
    rpc,
    { ...baseOf(t), ...defined(extra) },
    {
      ...o,
      caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId),
    },
  );

export const loadSapPrActivityCore = (
  t: SapPrOperationTarget & { readonly limit?: number | undefined },
  o?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
) =>
  runRead<Rpc.SapPrActivityResult>(
    t,
    "prActivity",
    "sap.pr.activity",
    { limit: t.limit },
    "Загрузка активности SAP PR",
    o,
  );

export const loadSapPrDiffCore = (
  t: SapPrOperationTarget & { readonly commitOid?: string | undefined },
  o?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
) =>
  runRead<Rpc.SapPrDiffResult>(
    t,
    "prDiff",
    "sap.pr.diff",
    { commitOid: t.commitOid || undefined },
    "Загрузка diff SAP PR",
    o,
  );

export const loadSapPrDiffFileContentsCore = (
  t: SapPrOperationTarget & { readonly path: string; readonly commitOid?: string | undefined },
  o?: Pick<SapRequestOptions, "signal" | "timeoutMs">,
) =>
  runRead<Rpc.SapPrDiffFileContentsResult>(
    t,
    "prDiffFileContents",
    "sap.pr.diffFileContents",
    { path: t.path, commitOid: t.commitOid || undefined },
    "Загрузка файла diff SAP PR",
    o,
  );

export const commentSapPrCore = (t: SapPrOperationTarget & { readonly body: string }) =>
  runMut<Rpc.SapPrCommentResult>(
    t,
    "prComment",
    "sap.pr.comment",
    { body: t.body },
    [
      "Комментарий SAP PR",
      "Не удалось отправить комментарий",
      "Ошибка добавления комментария к PR.",
    ],
    { refreshIfOmitted: true },
  );

export const submitSapPrReviewCore = (
  t: SapPrOperationTarget & {
    readonly verdict: Rpc.SapPrReviewVerdict;
    readonly body?: string | undefined;
    readonly commitOid?: string | undefined;
    readonly comments?: readonly Rpc.SapPrReviewInlineInput[] | undefined;
  },
) =>
  runMut<Rpc.SapPrSubmitReviewResult>(
    t,
    "prSubmitReview",
    "sap.pr.submitReview",
    { verdict: t.verdict, body: t.body, commitOid: t.commitOid || undefined, comments: t.comments },
    ["Отправка ревью SAP PR", "Не удалось отправить ревью SAP PR", "Ошибка отправки ревью."],
    {
      refreshIfOmitted: true,
      mapPr: (r) =>
        r.pr && r.threads?.length && !r.pr.reviewThreads?.length
          ? { ...r.pr, reviewThreads: r.threads }
          : r.pr,
    },
  );

export const replySapPrThreadCore = (
  t: SapPrOperationTarget & {
    readonly reviewThreadId: string;
    readonly body: string;
    readonly resolve?: boolean | undefined;
    readonly commitOid?: string | undefined;
  },
) =>
  runMut<Rpc.SapPrReplyThreadResult>(
    t,
    "prReplyThread",
    "sap.pr.replyThread",
    {
      threadId: t.reviewThreadId,
      body: t.body,
      resolve: t.resolve,
      commitOid: t.commitOid || undefined,
    },
    [
      "Ответ в обсуждении SAP PR",
      "Не удалось ответить в обсуждении",
      "Ошибка ответа в треде ревью.",
    ],
    { refreshIfOmitted: true },
  );

export const resolveSapPrThreadCore = (
  t: SapPrOperationTarget & { readonly reviewThreadId: string; readonly resolved: boolean },
) =>
  runMut<Rpc.SapPrResolveThreadResult>(
    t,
    "prResolveThread",
    "sap.pr.resolveThread",
    { threadId: t.reviewThreadId, resolved: t.resolved },
    [
      "Статус обсуждения SAP PR",
      "Не удалось обновить статус обсуждения",
      "Ошибка изменения статуса треда ревью.",
    ],
    { refreshIfOmitted: true },
  );

export const updateSapPrCore = (
  t: SapPrOperationTarget & {
    readonly title?: string | undefined;
    readonly body?: string | undefined;
    readonly isDraft?: boolean | undefined;
    readonly transport?: string | null | undefined;
    readonly dependsOn?: number | string | null | undefined;
    readonly errorTitle?: string | undefined;
    readonly errorFallback?: string | undefined;
  },
) => {
  const title = t.errorTitle ?? "Не удалось обновить SAP PR";
  return runMut<Rpc.SapPrUpdateResult>(
    t,
    "prUpdate",
    "sap.pr.update",
    {
      title: t.title,
      body: t.body,
      isDraft: t.isDraft,
      transport: t.transport,
      dependsOn: t.dependsOn,
    },
    [title, title, t.errorFallback ?? "Ошибка обновления SAP PR."],
  );
};

export const closeSapPrCore = (
  t: SapPrOperationTarget & { readonly reason?: string | undefined },
) =>
  runMut<Rpc.SapPrCloseResult>(t, "prClose", "sap.pr.close", { reason: t.reason }, [
    "Закрытие SAP PR",
    "Не удалось закрыть SAP PR",
    "Ошибка закрытия PR.",
  ]);

/** Unmount-safe human-only SAP PR merge (ADR-0003: never binds to a component AbortSignal). */
export const mergeSapPrCore = (
  t: SapPrOperationTarget & {
    readonly expectedHeadCommitOid?: string | undefined;
    readonly transport?: string | undefined;
    readonly force?: boolean | undefined;
  },
) =>
  runMut<Rpc.SapPrMergeResult>(
    t,
    "prMerge",
    "sap.pr.merge",
    {
      expectedHeadCommitOid: t.expectedHeadCommitOid || undefined,
      transport: t.transport || undefined,
      force: t.force,
    },
    ["Публикация SAP PR", "Не удалось запустить публикацию SAP PR", "Ошибка публикации в SAP."],
  );

/** Unmount-safe human-only SAP PR resume merge (ADR-0003: survives tab/thread switches). */
export const resumeSapPrMergeCore = (
  t: SapPrOperationTarget & { readonly fromStep?: number | undefined },
) =>
  runMut<Rpc.SapPrResumeMergeResult>(
    t,
    "prResumeMerge",
    "sap.pr.resumeMerge",
    { fromStep: t.fromStep },
    ["Доливка SAP PR", "Не удалось продолжить публикацию SAP PR", "Ошибка доливки в SAP."],
  );

export const acceptSapPrStateCore = (
  t: SapPrOperationTarget & { readonly reason?: string | undefined },
) =>
  runMut<Rpc.SapPrAcceptSapStateResult>(
    t,
    "prAcceptSapState",
    "sap.pr.acceptSapState",
    { reason: t.reason || undefined },
    [
      "Принятие состояния SAP",
      "Не удалось принять состояние SAP",
      "Ошибка принятия состояния SAP.",
    ],
  );

export async function syncSapPrBaselineCore(
  t: SapPrOperationTarget & { readonly workspaceRoot?: string | undefined },
): Promise<Rpc.SapPrSyncBaselineResult> {
  const client = getClient(t.environmentId, t.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    const msg = formatReadableSapPrSyncError(err);
    t.deps.notifyError?.("Не удалось синхронизировать с SAP", msg, msg);
    throw err;
  }
  const params: Rpc.SapPrSyncBaselineParams = {
    prId: t.pr.id,
    ...defined({
      profileId: t.pr.profileId || undefined,
      workspaceRoot: t.workspaceRoot || undefined,
    }),
  };
  try {
    const res = await callPr<Rpc.SapPrSyncBaselineResult>(
      client,
      "prSyncBaseline",
      "sap.pr.syncBaseline",
      params as unknown as Record<string, unknown>,
      {
        caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId),
      },
    );
    const nextPr = extractSapPr(res);
    hydrate(t.environmentId, { pr: nextPr ?? undefined, job: res.job });
    const repo = t.pr.repository ?? t.reference?.repository;
    if (!nextPr && repo) {
      await hydrateSapPrDetailCore(t.environmentId, repo, t.pr.number, {
        workspaceId: t.pr.workspaceId,
        force: true,
        deps: t.deps,
      });
    }
    await invalidateSapPrNative(t.environmentId, t.reference, {
      force: true,
      invalidateNative: t.deps.invalidateNative,
    });
    t.deps.notifySuccess?.(
      "База синхронизирована с SAP",
      "Проверка ETag обновлена. Можно повторить слияние PR.",
    );
    return res;
  } catch (error) {
    const msg = formatReadableSapPrSyncError(error);
    t.deps.notifyError?.("Не удалось синхронизировать с SAP", new Error(msg), msg);
    throw error;
  }
}

export const reconcileSapPrCore = (t: SapPrOperationTarget) =>
  runMut<Rpc.SapPrReconcileResult>(t, "prReconcile", "sap.pr.reconcile", {}, [
    "Сверка SAP PR",
    "Не удалось выполнить сверку с SAP",
    "Ошибка сверки с SAP.",
  ]);

export const recheckSapPrCore = (
  t: SapPrOperationTarget & { readonly checks?: readonly Rpc.SapPrCheckName[] | undefined },
) =>
  runMut<Rpc.SapPrRecheckResult>(t, "prRecheck", "sap.pr.recheck", { checks: t.checks }, [
    "Повторная проверка SAP PR",
    "Не удалось перезапустить проверки",
    "Ошибка повторной проверки.",
  ]);

export const rerunSapPrPostAtcCore = (
  t: SapPrOperationTarget & { readonly variant?: string | undefined },
) =>
  runMut<Rpc.SapPrPostAtcRerunResult>(
    t,
    null,
    "sap.pr.postAtcRerun",
    { variant: t.variant?.trim() || undefined },
    [
      "Повторный запуск post-ATC",
      "Не удалось перезапустить post-ATC",
      "Ошибка повторного запуска post-ATC.",
    ],
    { mapPr: (r) => extractSapPr(r) ?? undefined },
  );

export const detachSapPrDependencyCore = (t: SapPrOperationTarget) =>
  updateSapPrCore({
    ...t,
    dependsOn: null,
    errorTitle: "Не удалось отвязать зависимость",
    errorFallback: "Ошибка обновления зависимости PR.",
  });

export async function rebindSapPrDependencyCore(
  t: SapPrOperationTarget & { readonly dependsOn?: number | string | null | undefined },
): Promise<Rpc.SapPrUpdateResult | null> {
  needClient(t.environmentId, t.deps, "Перепривязка зависимости SAP PR");
  let nextDependsOn = t.dependsOn;
  if (nextDependsOn === undefined) {
    const fullPr = selectSapPrByNumber(useSapStore.getState(), t.pr.number, {
      environmentId: t.environmentId,
      repository: t.pr.repository,
      workspaceId: t.pr.workspaceId,
    });
    const candidate = selectRebindAncestorCandidate(fullPr, t.pr.number);
    if (candidate === null) {
      t.deps.notifyInfo?.(
        "Нет родительского PR для перепривязки",
        "В стеке нет открытого предка. Используйте «Отвязать зависимость».",
      );
      return null;
    }
    nextDependsOn = candidate;
  }
  return updateSapPrCore({
    ...t,
    dependsOn: nextDependsOn,
    errorTitle: "Не удалось перепривязать зависимость",
    errorFallback: "Ошибка обновления зависимости PR.",
  });
}

export const createSapPrCoordinatorDepsFromHost = (host: SapHostAdapter): SapPrCoordinatorDeps => ({
  readConnection: host.environment.readConnection,
  createClient: host.environment.createClient,
  ...defined({
    invalidateNative: host.environment.invalidateNative,
    readActiveWorkspaceId: host.environment.readActiveWorkspaceId,
  }),
  notifyError: (title, error, fallback) =>
    host.toast.add({ type: "error", title, description: errMsg(error, fallback) }),
  notifySuccess: (title, description) =>
    host.toast.add({ type: "success", title, ...defined({ description }) }),
  notifyInfo: (title, description) =>
    host.toast.add({ type: "info", title, ...defined({ description }) }),
});

export function useSapPrState(lookup: SapPrLookup): SapPrViewState | null {
  const host = useSapHost();
  const environmentId = lookup.environmentId ?? host.environment.environmentId ?? undefined;
  const scoped: SapPrLookup = { ...lookup, ...(environmentId ? { environmentId } : {}) };
  const pr = useSapStore((s) => (environmentId ? selectSapPrRecord(s, scoped) : null));
  const activeJob = useSapStore((s) =>
    environmentId ? selectSapPrActiveJob(s, scoped, pr) : null,
  );
  return pr ? buildSapPrViewState(pr, activeJob, environmentId) : null;
}

export function useSapPrJobs(
  prId: string | null | undefined,
  explicitEnvironmentId?: string | undefined,
): readonly Rpc.SapBackgroundJob[] {
  const host = useSapHost();
  const envId = explicitEnvironmentId ?? host.environment.environmentId ?? undefined;
  return useSapStore(useShallow((s) => (envId ? selectSapPrJobs(s, prId, envId) : [])));
}

export interface UseSapPrOperationsInput {
  readonly environmentId?: string | undefined;
  readonly pr: SapPrOperationPrRef | null;
  readonly reference?: SapPrNativeReference | undefined;
  readonly threadId?: string | undefined;
}

type OpInput<F extends (t: never) => unknown> = Omit<Parameters<F>[0], keyof SapPrOperationTarget>;

export interface SapPrOperations {
  readonly environmentId: string | null;
  readonly isConnected: boolean;
  readonly canOperate: boolean;
  readonly hydrate: (opts?: {
    readonly force?: boolean | undefined;
    readonly repository?: string | undefined;
    readonly prNumber?: number | undefined;
    readonly workspaceId?: string | undefined;
  }) => Promise<Rpc.SapPullRequest | null>;
  readonly hydrateWorkspace: (
    wsId?: string | undefined,
    opts?: { readonly force?: boolean | undefined },
  ) => Promise<readonly Rpc.SapPullRequest[]>;
  readonly invalidate: (opts?: { readonly force?: boolean | undefined }) => Promise<void>;
  readonly loadActivity: (p?: {
    readonly limit?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }) => Promise<Rpc.SapPrActivityResult>;
  readonly loadDiff: (p?: {
    readonly commitOid?: string | undefined;
    readonly signal?: AbortSignal | undefined;
  }) => Promise<Rpc.SapPrDiffResult>;
  readonly loadDiffFileContents: (p: {
    readonly path: string;
    readonly commitOid?: string | undefined;
    readonly signal?: AbortSignal | undefined;
  }) => Promise<Rpc.SapPrDiffFileContentsResult>;
  readonly addComment: (body: string) => Promise<Rpc.SapPrCommentResult>;
  readonly submitReview: (
    r: OpInput<typeof submitSapPrReviewCore>,
  ) => Promise<Rpc.SapPrSubmitReviewResult>;
  readonly replyThread: (
    r: OpInput<typeof replySapPrThreadCore>,
  ) => Promise<Rpc.SapPrReplyThreadResult>;
  readonly resolveThread: (
    p: OpInput<typeof resolveSapPrThreadCore>,
  ) => Promise<Rpc.SapPrResolveThreadResult>;
  readonly updateInlineComment?:
    | ((input: {
        readonly threadId: string;
        readonly commentId: string;
        readonly body: string;
      }) => Promise<void>)
    | undefined;
  readonly deleteInlineComment?:
    | ((input: { readonly threadId: string; readonly commentId: string }) => Promise<void>)
    | undefined;
  readonly update: (
    p: Omit<OpInput<typeof updateSapPrCore>, "errorTitle" | "errorFallback">,
  ) => Promise<Rpc.SapPrUpdateResult>;
  readonly close: (reason?: string | undefined) => Promise<Rpc.SapPrCloseResult>;
  readonly merge: (o?: OpInput<typeof mergeSapPrCore>) => Promise<Rpc.SapPrMergeResult>;
  readonly resumeMerge: (fromStep?: number | undefined) => Promise<Rpc.SapPrResumeMergeResult>;
  readonly reconcile: () => Promise<Rpc.SapPrReconcileResult>;
  readonly acceptSapState: (reason?: string | undefined) => Promise<Rpc.SapPrAcceptSapStateResult>;
  readonly syncBaseline: (
    workspaceRoot?: string | undefined,
  ) => Promise<Rpc.SapPrSyncBaselineResult>;
  readonly recheck: (
    checks?: readonly Rpc.SapPrCheckName[] | undefined,
  ) => Promise<Rpc.SapPrRecheckResult>;
  readonly rerunPostAtc: (variant?: string | undefined) => Promise<Rpc.SapPrPostAtcRerunResult>;
  readonly detachDependency: () => Promise<Rpc.SapPrUpdateResult>;
  readonly rebindDependency: (
    dependsOn?: number | string | null | undefined,
  ) => Promise<Rpc.SapPrUpdateResult | null>;
}

export function useSapPrOperations(input: UseSapPrOperationsInput): SapPrOperations {
  const host = useSapHost();
  const environmentId = input.environmentId ?? host.environment.environmentId ?? null;
  const hostRef = useRef(host);
  const inputRef = useRef(input);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest host/target refs before child effects run
  useLayoutEffect(() => {
    hostRef.current = host;
    inputRef.current = input;
  }, [host, input]);

  const isConnected =
    environmentId !== null &&
    host.environment.isConnected !== false &&
    host.environment.readConnection(environmentId) !== null;
  const canOperate = environmentId !== null && host.environment.hasOperateScope(environmentId);

  return useMemo<SapPrOperations>(() => {
    const req = (): SapPrOperationTarget => {
      const cur = inputRef.current;
      const h = hostRef.current;
      const envId = cur.environmentId ?? h.environment.environmentId;
      if (!envId) throw new Error("Окружение SAP ADE не выбрано.");
      if (!cur.pr) throw new Error("Данные SAP PR ещё не загружены.");
      return {
        environmentId: envId,
        pr: cur.pr,
        reference: cur.reference,
        threadId: cur.threadId,
        deps: createSapPrCoordinatorDepsFromHost(h),
      };
    };
    return {
      environmentId,
      isConnected,
      canOperate,
      hydrate: async (opts) => {
        const cur = inputRef.current;
        const h = hostRef.current;
        const envId = cur.environmentId ?? h.environment.environmentId;
        const repo = opts?.repository ?? cur.pr?.repository ?? cur.reference?.repository;
        const prNumber = opts?.prNumber ?? cur.pr?.number ?? cur.reference?.number;
        return !envId || !repo || prNumber === undefined
          ? null
          : hydrateSapPrDetailCore(envId, repo, prNumber, {
              workspaceId: opts?.workspaceId ?? cur.pr?.workspaceId,
              force: opts?.force,
              deps: createSapPrCoordinatorDepsFromHost(h),
            });
      },
      hydrateWorkspace: async (wsId, opts) => {
        const cur = inputRef.current;
        const h = hostRef.current;
        const envId = cur.environmentId ?? h.environment.environmentId;
        return envId
          ? hydrateWorkspaceSapPrsCore(envId, wsId ?? cur.pr?.workspaceId, {
              force: opts?.force,
              deps: createSapPrCoordinatorDepsFromHost(h),
            })
          : [];
      },
      invalidate: async (opts) => {
        const cur = inputRef.current;
        const h = hostRef.current;
        const envId = cur.environmentId ?? h.environment.environmentId;
        if (envId) {
          await invalidateSapPrNative(envId, cur.reference, {
            force: opts?.force,
            invalidateNative: h.environment.invalidateNative,
          });
        }
      },
      loadActivity: (p) =>
        loadSapPrActivityCore(
          { ...req(), limit: p?.limit },
          p?.signal ? { signal: p.signal } : undefined,
        ),
      loadDiff: (p) =>
        loadSapPrDiffCore(
          { ...req(), commitOid: p?.commitOid },
          p?.signal ? { signal: p.signal } : undefined,
        ),
      loadDiffFileContents: (p) =>
        loadSapPrDiffFileContentsCore(
          { ...req(), path: p.path, commitOid: p.commitOid },
          p.signal ? { signal: p.signal } : undefined,
        ),
      addComment: (body) => commentSapPrCore({ ...req(), body }),
      submitReview: (r) => submitSapPrReviewCore({ ...req(), ...r }),
      replyThread: (r) => replySapPrThreadCore({ ...req(), ...r }),
      resolveThread: (p) => resolveSapPrThreadCore({ ...req(), ...p }),
      update: (p) => updateSapPrCore({ ...req(), ...p }),
      close: (reason) => closeSapPrCore({ ...req(), reason }),
      merge: (o) => mergeSapPrCore({ ...req(), ...o }),
      resumeMerge: (fromStep) => resumeSapPrMergeCore({ ...req(), fromStep }),
      reconcile: () => reconcileSapPrCore(req()),
      acceptSapState: (reason) => acceptSapPrStateCore({ ...req(), reason }),
      syncBaseline: (workspaceRoot) => syncSapPrBaselineCore({ ...req(), workspaceRoot }),
      recheck: (checks) => recheckSapPrCore({ ...req(), checks }),
      rerunPostAtc: (variant) => rerunSapPrPostAtcCore({ ...req(), variant }),
      detachDependency: () => detachSapPrDependencyCore(req()),
      rebindDependency: (dependsOn) => rebindSapPrDependencyCore({ ...req(), dependsOn }),
    };
  }, [canOperate, environmentId, isConnected]);
}

function useScopedAsync<T, A extends unknown[]>(
  scopeKey: string,
  enabled: boolean,
  fetcher: (signal: AbortSignal, ...args: A) => Promise<T>,
  fallbackError: string,
) {
  const [snap, setSnap] = useState<{
    key: string;
    data: T | null;
    loading: boolean;
    error: string | null;
  }>({
    key: "",
    data: null,
    loading: false,
    error: null,
  });
  const abortRef = useRef<AbortController | null>(null);
  const seqRef = useRef(0);
  const keyRef = useRef(scopeKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks active scope key for async response freshness
  useLayoutEffect(() => {
    keyRef.current = scopeKey;
  }, [scopeKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight fetch on unmount or scope key change
  useEffect(
    () => () => {
      abortRef.current?.abort();
      abortRef.current = null;
      setSnap((p) => (p.key === scopeKey && p.loading ? { ...p, loading: false } : p));
    },
    [scopeKey],
  );

  const run = useCallback(
    async (...args: A): Promise<T | null> => {
      if (!scopeKey || !enabled) return null;
      const targetKey = scopeKey;
      const seq = ++seqRef.current;
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      setSnap((p) => ({
        key: targetKey,
        data: p.key === targetKey ? p.data : null,
        loading: true,
        error: null,
      }));
      try {
        const data = await fetcher(ctrl.signal, ...args);
        if (seqRef.current !== seq || keyRef.current !== targetKey) return null;
        if (ctrl.signal.aborted) {
          setSnap((p) => (p.key === targetKey && p.loading ? { ...p, loading: false } : p));
          return null;
        }
        setSnap({ key: targetKey, data, loading: false, error: null });
        return data;
      } catch (error) {
        if (seqRef.current !== seq || keyRef.current !== targetKey) return null;
        if (ctrl.signal.aborted) {
          setSnap((p) => (p.key === targetKey && p.loading ? { ...p, loading: false } : p));
          return null;
        }
        setSnap((p) => ({
          key: targetKey,
          data: p.key === targetKey ? p.data : null,
          loading: false,
          error: errMsg(error, fallbackError),
        }));
        return null;
      }
    },
    [enabled, fallbackError, fetcher, scopeKey],
  );

  const active = snap.key === scopeKey ? snap : null;
  return {
    data: active?.data ?? null,
    loading: active?.loading ?? false,
    error: active?.error ?? null,
    run,
  };
}

export interface UseSapPrWorkspaceDataInput {
  readonly environmentId?: string | undefined;
  readonly repository: string;
  readonly prNumber: number;
  readonly prId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly workspaceId?: string | undefined;
  readonly reference?: SapPrNativeReference | undefined;
  readonly threadId?: string | undefined;
  readonly commitOid?: string | undefined;
  readonly autoHydrate?: boolean | undefined;
}

export function useSapPrWorkspaceData(input: UseSapPrWorkspaceDataInput) {
  const host = useSapHost();
  const environmentId = input.environmentId ?? host.environment.environmentId ?? null;
  const autoHydrate = input.autoHydrate ?? true;

  const view = useSapPrState({
    ...defined({
      environmentId: environmentId ?? undefined,
      prId: input.prId,
      profileId: input.profileId,
      workspaceId: input.workspaceId,
    }),
    repository: input.repository,
    prNumber: input.prNumber,
  });

  const operations = useSapPrOperations({
    ...(environmentId ? { environmentId } : {}),
    pr: view?.pr ?? null,
    reference: input.reference,
    threadId: input.threadId,
  });

  const prKey = environmentId
    ? `${environmentId}:${input.repository.toLowerCase()}#${input.prNumber}`
    : "";
  const diffKey = prKey ? `${prKey}@${input.commitOid ?? "head"}` : "";
  const [settledKey, setSettledKey] = useState<string | null>(null);
  const hostRef = useRef(host);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest host adapter for cold hydration
  useLayoutEffect(() => {
    hostRef.current = host;
  }, [host]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cold-hydrates SAP PR detail once per (environmentId, repository, prNumber) when connected
  useEffect(() => {
    if (!autoHydrate || !environmentId || !prKey || !operations.isConnected) return;
    let cancelled = false;
    void hydrateSapPrDetailCore(environmentId, input.repository, input.prNumber, {
      workspaceId: input.workspaceId,
      deps: createSapPrCoordinatorDepsFromHost(hostRef.current),
    }).finally(() => {
      if (!cancelled) setSettledKey(prKey);
    });
    return () => {
      cancelled = true;
    };
  }, [
    autoHydrate,
    environmentId,
    input.prNumber,
    input.repository,
    input.workspaceId,
    operations.isConnected,
    prKey,
  ]);

  const hasPr = view !== null;
  const { loadDiff, loadActivity } = operations;
  const fetchDiff = useCallback(
    (signal: AbortSignal) => loadDiff({ commitOid: input.commitOid, signal }),
    [input.commitOid, loadDiff],
  );
  const fetchActivity = useCallback(
    (signal: AbortSignal, limit?: number) => loadActivity({ limit, signal }),
    [loadActivity],
  );

  const diffState = useScopedAsync(diffKey, hasPr, fetchDiff, "Не удалось загрузить diff SAP PR.");
  const activityState = useScopedAsync(
    prKey,
    hasPr,
    fetchActivity,
    "Не удалось загрузить активность SAP PR.",
  );

  return {
    environmentId,
    isConnected: operations.isConnected,
    canOperate: operations.canOperate,
    view,
    loading:
      autoHydrate && operations.isConnected && prKey.length > 0 && settledKey !== prKey && !hasPr,
    diff: diffState.data,
    diffLoading: diffState.loading,
    diffError: diffState.error,
    activity: activityState.data,
    activityLoading: activityState.loading,
    activityError: activityState.error,
    refreshDiff: diffState.run,
    refreshActivity: activityState.run,
    operations,
  };
}

export type UseSapPrWorkspaceDataResult = ReturnType<typeof useSapPrWorkspaceData>;
