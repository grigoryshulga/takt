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

type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined };
type Tgt<E = object> = SapPrOperationTarget & E;
type ReadOpts = Pick<SapRequestOptions, "signal" | "timeoutMs">;
type RpcKey = Parameters<SapApiClient["request"]>[0];
type MutRes = Opt<{ pr: Rpc.SapPullRequest; job: Rpc.SapBackgroundJob }>;
type Gate<T> = { readonly inFlight: Map<string, Promise<T>>; readonly lastAt: Map<string, number> };

const mkGate = <T>(): Gate<T> => ({ inFlight: new Map(), lastAt: new Map() });
// Shared singleflight and cooldown maps (ADR-D2-06).
const detailGate = mkGate<Rpc.SapPullRequest | null>();
const workspaceGate = mkGate<readonly Rpc.SapPullRequest[]>();
const invalidateGate = mkGate<void>();

export function resetSapPrCoordinatorCachesForTests(): void {
  for (const g of [detailGate, workspaceGate, invalidateGate]) {
    g.inFlight.clear();
    g.lastAt.clear();
  }
}

const errMsg = (e: unknown, fb: string) =>
  e instanceof Error && e.message.trim() ? e.message : fb;
const def = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
const getClient = (
  envId: string,
  d: Pick<SapPrCoordinatorDeps, "readConnection" | "createClient">,
) => {
  const c = d.readConnection(envId);
  return c ? d.createClient(c) : null;
};
const needClient = (
  envId: string,
  d: SapPrCoordinatorDeps,
  title: string,
  fmt?: (e: unknown) => string,
) => {
  const c = getClient(envId, d);
  if (c) return c;
  const err = new Error("Подключение к серверу SAP ADE недоступно.");
  const msg = fmt ? fmt(err) : err.message;
  d.notifyError?.(title, fmt ? msg : err, msg);
  throw err;
};
function callPr<R>(
  c: SapApiClient,
  method: keyof SapApiClient | null,
  rpc: RpcKey,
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
  options?: Opt<{
    force: boolean;
    invalidateNative: (environmentId: string, reference?: SapPrNativeReference) => Promise<void>;
  }>,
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

async function fetchPrAndJobs<R>(
  client: SapApiClient,
  environmentId: string,
  wsId: string | undefined,
  rpc: RpcKey,
  params: Record<string, unknown>,
  extract: (r: unknown) => { prs: readonly Rpc.SapPullRequest[]; out: R },
  clear: () => void,
): Promise<R> {
  const caller = makeHumanSapCaller(wsId, undefined);
  let failed = false;
  const [res, jobsRes] = await Promise.all([
    client.request(rpc, params as never, { caller }).catch(() => ((failed = true), null)),
    client
      .request("sap.jobs.list", wsId ? { workspaceId: wsId } : {}, { caller })
      .catch(() => null),
  ]);
  const store = useSapStore.getState();
  const { prs, out } = extract(res);
  if (prs.length > 0) store.hydratePrs(prs, { environmentId });
  if (Array.isArray(jobsRes?.jobs)) store.hydrateJobs(jobsRes.jobs, { environmentId });
  if (failed) clear();
  return out;
}

export function hydrateSapPrDetailCore(
  environmentId: string,
  repository: string,
  prNumber: number,
  options: Opt<{ workspaceId: string; force: boolean }> & {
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
    (clear) => {
      const ex = selectSapPrByNumber(useSapStore.getState(), prNumber, {
        environmentId,
        repository,
      });
      const wsId =
        options.workspaceId ??
        ex?.workspaceId ??
        options.deps.readActiveWorkspaceId?.(environmentId) ??
        undefined;
      return fetchPrAndJobs(
        client,
        environmentId,
        wsId,
        "sap.pr.get",
        { prNumber, ...def({ prId: ex?.id, workspaceId: wsId }) },
        (r) => {
          const pr = extractSapPr(r as { pr?: Rpc.SapPullRequest } | null);
          return { prs: pr ? [pr] : [], out: pr };
        },
        clear,
      );
    },
  );
}

export function hydrateWorkspaceSapPrsCore(
  environmentId: string,
  workspaceId: string | undefined,
  options: Opt<{ force: boolean }> & {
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
    (clear) =>
      fetchPrAndJobs(
        client,
        environmentId,
        workspaceId,
        "sap.pr.list",
        { ...def({ workspaceId }), includeClosed: true },
        (r) => {
          const prs = extractSapPrList(r as Rpc.SapPrListResult | null);
          return { prs, out: prs };
        },
        clear,
      ),
  );
}

async function runMut<T extends MutRes>(
  t: SapPrOperationTarget,
  method: keyof SapApiClient | null,
  rpc: RpcKey,
  params: Record<string, unknown>,
  msgs: readonly [string, string, string],
  opts?: {
    rawParams?: boolean;
    refresh?: boolean;
    mapPr?: (r: T) => Rpc.SapPullRequest | undefined;
    fmtErr?: (e: unknown) => string;
    onOk?: () => void;
  },
): Promise<T> {
  const client = needClient(t.environmentId, t.deps, msgs[0], opts?.fmtErr);
  const base = { prId: t.pr.id, prNumber: t.pr.number, workspaceId: t.pr.workspaceId };
  try {
    const res = await callPr<T>(
      client,
      method,
      rpc,
      opts?.rawParams ? def(params) : { ...base, ...def(params) },
      {
        caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId),
      },
    );
    const nextPr = opts?.mapPr ? opts.mapPr(res) : res.pr;
    const s = useSapStore.getState();
    if (nextPr) s.hydratePrs([nextPr], { environmentId: t.environmentId });
    if (res.job) s.hydrateJobs([res.job], { environmentId: t.environmentId });
    const repo = t.pr.repository ?? t.reference?.repository;
    if (opts?.refresh && !nextPr && repo) {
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
    opts?.onOk?.();
    return res;
  } catch (error) {
    const msg = opts?.fmtErr?.(error);
    t.deps.notifyError?.(msgs[1], msg ? new Error(msg) : error, msg ?? msgs[2]);
    throw error;
  }
}

const runRead = <T>(
  t: SapPrOperationTarget,
  method: keyof SapApiClient,
  rpc: RpcKey,
  extra: Record<string, unknown>,
  title: string,
  o?: ReadOpts,
): Promise<T> =>
  callPr<T>(
    needClient(t.environmentId, t.deps, title),
    method,
    rpc,
    { prId: t.pr.id, prNumber: t.pr.number, workspaceId: t.pr.workspaceId, ...def(extra) },
    { ...o, caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId) },
  );

export const loadSapPrActivityCore = (t: Tgt<Opt<{ limit: number }>>, o?: ReadOpts) =>
  runRead<Rpc.SapPrActivityResult>(
    t,
    "prActivity",
    "sap.pr.activity",
    { limit: t.limit },
    "Загрузка активности SAP PR",
    o,
  );
export const loadSapPrDiffCore = (t: Tgt<Opt<{ commitOid: string }>>, o?: ReadOpts) =>
  runRead<Rpc.SapPrDiffResult>(
    t,
    "prDiff",
    "sap.pr.diff",
    { commitOid: t.commitOid || undefined },
    "Загрузка diff SAP PR",
    o,
  );
export const loadSapPrDiffFileContentsCore = (
  t: Tgt<{ readonly path: string } & Opt<{ commitOid: string }>>,
  o?: ReadOpts,
) =>
  runRead<Rpc.SapPrDiffFileContentsResult>(
    t,
    "prDiffFileContents",
    "sap.pr.diffFileContents",
    { path: t.path, commitOid: t.commitOid || undefined },
    "Загрузка файла diff SAP PR",
    o,
  );
export const commentSapPrCore = (t: Tgt<{ readonly body: string }>) =>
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
    { refresh: true },
  );
export const submitSapPrReviewCore = (
  t: Tgt<
    { readonly verdict: Rpc.SapPrReviewVerdict } & Opt<{
      body: string;
      commitOid: string;
      comments: readonly Rpc.SapPrReviewInlineInput[];
    }>
  >,
) =>
  runMut<Rpc.SapPrSubmitReviewResult>(
    t,
    "prSubmitReview",
    "sap.pr.submitReview",
    { verdict: t.verdict, body: t.body, commitOid: t.commitOid || undefined, comments: t.comments },
    ["Отправка ревью SAP PR", "Не удалось отправить ревью SAP PR", "Ошибка отправки ревью."],
    {
      refresh: true,
      mapPr: (r) =>
        r.pr && r.threads?.length && !r.pr.reviewThreads?.length
          ? { ...r.pr, reviewThreads: r.threads }
          : r.pr,
    },
  );
export const replySapPrThreadCore = (
  t: Tgt<
    { readonly reviewThreadId: string; readonly body: string } & Opt<{
      resolve: boolean;
      commitOid: string;
    }>
  >,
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
    { refresh: true },
  );
export const resolveSapPrThreadCore = (
  t: Tgt<{ readonly reviewThreadId: string; readonly resolved: boolean }>,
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
    { refresh: true },
  );
export const updateSapPrCore = (
  t: Tgt<
    Opt<{
      title: string;
      body: string;
      isDraft: boolean;
      transport: string | null;
      dependsOn: number | string | null;
      errorTitle: string;
      errorFallback: string;
    }>
  >,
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
export const closeSapPrCore = (t: Tgt<Opt<{ reason: string }>>) =>
  runMut<Rpc.SapPrCloseResult>(t, "prClose", "sap.pr.close", { reason: t.reason }, [
    "Закрытие SAP PR",
    "Не удалось закрыть SAP PR",
    "Ошибка закрытия PR.",
  ]);
/** Unmount-safe human-only SAP PR merge (ADR-0003: never binds to a component AbortSignal). */
export const mergeSapPrCore = (
  t: Tgt<Opt<{ expectedHeadCommitOid: string; transport: string; force: boolean }>>,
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
export const resumeSapPrMergeCore = (t: Tgt<Opt<{ fromStep: number }>>) =>
  runMut<Rpc.SapPrResumeMergeResult>(
    t,
    "prResumeMerge",
    "sap.pr.resumeMerge",
    { fromStep: t.fromStep },
    ["Доливка SAP PR", "Не удалось продолжить публикацию SAP PR", "Ошибка доливки в SAP."],
  );
export const acceptSapPrStateCore = (t: Tgt<Opt<{ reason: string }>>) =>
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
export const syncSapPrBaselineCore = (t: Tgt<Opt<{ workspaceRoot: string }>>) =>
  runMut<Rpc.SapPrSyncBaselineResult>(
    t,
    "prSyncBaseline",
    "sap.pr.syncBaseline",
    {
      prId: t.pr.id,
      profileId: t.pr.profileId || undefined,
      workspaceRoot: t.workspaceRoot || undefined,
    },
    [
      "Не удалось синхронизировать с SAP",
      "Не удалось синхронизировать с SAP",
      "Не удалось синхронизировать с SAP",
    ],
    {
      rawParams: true,
      refresh: true,
      mapPr: (r) => extractSapPr(r) ?? undefined,
      fmtErr: formatReadableSapPrSyncError,
      onOk: () =>
        t.deps.notifySuccess?.(
          "База синхронизирована с SAP",
          "Проверка ETag обновлена. Можно повторить слияние PR.",
        ),
    },
  );
export const reconcileSapPrCore = (t: SapPrOperationTarget) =>
  runMut<Rpc.SapPrReconcileResult>(t, "prReconcile", "sap.pr.reconcile", {}, [
    "Сверка SAP PR",
    "Не удалось выполнить сверку с SAP",
    "Ошибка сверки с SAP.",
  ]);
export const recheckSapPrCore = (t: Tgt<Opt<{ checks: readonly Rpc.SapPrCheckName[] }>>) =>
  runMut<Rpc.SapPrRecheckResult>(t, "prRecheck", "sap.pr.recheck", { checks: t.checks }, [
    "Повторная проверка SAP PR",
    "Не удалось перезапустить проверки",
    "Ошибка повторной проверки.",
  ]);
export const rerunSapPrPostAtcCore = (t: Tgt<Opt<{ variant: string }>>) =>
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
  t: Tgt<Opt<{ dependsOn: number | string | null }>>,
): Promise<Rpc.SapPrUpdateResult | null> {
  needClient(t.environmentId, t.deps, "Перепривязка зависимости SAP PR");
  let next = t.dependsOn;
  if (next === undefined) {
    const full = selectSapPrByNumber(useSapStore.getState(), t.pr.number, {
      environmentId: t.environmentId,
      repository: t.pr.repository,
      workspaceId: t.pr.workspaceId,
    });
    const cand = selectRebindAncestorCandidate(full, t.pr.number);
    if (cand === null) {
      t.deps.notifyInfo?.(
        "Нет родительского PR для перепривязки",
        "В стеке нет открытого предка. Используйте «Отвязать зависимость».",
      );
      return null;
    }
    next = cand;
  }
  return updateSapPrCore({
    ...t,
    dependsOn: next,
    errorTitle: "Не удалось перепривязать зависимость",
    errorFallback: "Ошибка обновления зависимости PR.",
  });
}

export const createSapPrCoordinatorDepsFromHost = (host: SapHostAdapter): SapPrCoordinatorDeps => ({
  readConnection: host.environment.readConnection,
  createClient: host.environment.createClient,
  ...def({
    invalidateNative: host.environment.invalidateNative,
    readActiveWorkspaceId: host.environment.readActiveWorkspaceId,
  }),
  notifyError: (title, error, fallback) =>
    host.toast.add({ type: "error", title, description: errMsg(error, fallback) }),
  notifySuccess: (title, description) =>
    host.toast.add({ type: "success", title, ...def({ description }) }),
  notifyInfo: (title, description) =>
    host.toast.add({ type: "info", title, ...def({ description }) }),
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
  explicitEnvironmentId?: string,
): readonly Rpc.SapBackgroundJob[] {
  const host = useSapHost();
  const envId = explicitEnvironmentId ?? host.environment.environmentId ?? undefined;
  return useSapStore(useShallow((s) => (envId ? selectSapPrJobs(s, prId, envId) : [])));
}

export interface UseSapPrOperationsInput extends Opt<{
  environmentId: string;
  reference: SapPrNativeReference;
  threadId: string;
}> {
  readonly pr: SapPrOperationPrRef | null;
}
type OpInput<F extends (t: never) => unknown> = Omit<Parameters<F>[0], keyof SapPrOperationTarget>;

export function useSapPrOperations(input: UseSapPrOperationsInput) {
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

  return useMemo(() => {
    const req = (): SapPrOperationTarget => {
      const [cur, h] = [inputRef.current, hostRef.current];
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
      hydrate: async (
        opts?: Opt<{ force: boolean; repository: string; prNumber: number; workspaceId: string }>,
      ) => {
        const [cur, h] = [inputRef.current, hostRef.current];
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
      hydrateWorkspace: async (wsId?: string, opts?: Opt<{ force: boolean }>) => {
        const [cur, h] = [inputRef.current, hostRef.current];
        const envId = cur.environmentId ?? h.environment.environmentId;
        return envId
          ? hydrateWorkspaceSapPrsCore(envId, wsId ?? cur.pr?.workspaceId, {
              force: opts?.force,
              deps: createSapPrCoordinatorDepsFromHost(h),
            })
          : [];
      },
      invalidate: async (opts?: Opt<{ force: boolean }>) => {
        const [cur, h] = [inputRef.current, hostRef.current];
        const envId = cur.environmentId ?? h.environment.environmentId;
        if (envId)
          await invalidateSapPrNative(envId, cur.reference, {
            force: opts?.force,
            invalidateNative: h.environment.invalidateNative,
          });
      },
      loadActivity: (p?: Opt<{ limit: number; signal: AbortSignal }>) =>
        loadSapPrActivityCore(
          { ...req(), limit: p?.limit },
          p?.signal ? { signal: p.signal } : undefined,
        ),
      loadDiff: (p?: Opt<{ commitOid: string; signal: AbortSignal }>) =>
        loadSapPrDiffCore(
          { ...req(), commitOid: p?.commitOid },
          p?.signal ? { signal: p.signal } : undefined,
        ),
      loadDiffFileContents: (
        p: { readonly path: string } & Opt<{ commitOid: string; signal: AbortSignal }>,
      ) =>
        loadSapPrDiffFileContentsCore(
          { ...req(), path: p.path, commitOid: p.commitOid },
          p?.signal ? { signal: p.signal } : undefined,
        ),
      addComment: (body: string) => commentSapPrCore({ ...req(), body }),
      submitReview: (r: OpInput<typeof submitSapPrReviewCore>) =>
        submitSapPrReviewCore({ ...req(), ...r }),
      replyThread: (r: OpInput<typeof replySapPrThreadCore>) =>
        replySapPrThreadCore({ ...req(), ...r }),
      resolveThread: (p: OpInput<typeof resolveSapPrThreadCore>) =>
        resolveSapPrThreadCore({ ...req(), ...p }),
      update: (p: Omit<OpInput<typeof updateSapPrCore>, "errorTitle" | "errorFallback">) =>
        updateSapPrCore({ ...req(), ...p }),
      close: (reason?: string) => closeSapPrCore({ ...req(), reason }),
      merge: (o?: OpInput<typeof mergeSapPrCore>) => mergeSapPrCore({ ...req(), ...o }),
      resumeMerge: (fromStep?: number) => resumeSapPrMergeCore({ ...req(), fromStep }),
      reconcile: () => reconcileSapPrCore(req()),
      acceptSapState: (reason?: string) => acceptSapPrStateCore({ ...req(), reason }),
      syncBaseline: (workspaceRoot?: string) => syncSapPrBaselineCore({ ...req(), workspaceRoot }),
      recheck: (checks?: readonly Rpc.SapPrCheckName[]) => recheckSapPrCore({ ...req(), checks }),
      rerunPostAtc: (variant?: string) => rerunSapPrPostAtcCore({ ...req(), variant }),
      detachDependency: () => detachSapPrDependencyCore(req()),
      rebindDependency: (dependsOn?: number | string | null) =>
        rebindSapPrDependencyCore({ ...req(), dependsOn }),
      updateInlineComment: undefined as
        | ((i: {
            readonly threadId: string;
            readonly commentId: string;
            readonly body: string;
          }) => Promise<void>)
        | undefined,
      deleteInlineComment: undefined as
        | ((i: { readonly threadId: string; readonly commentId: string }) => Promise<void>)
        | undefined,
    };
  }, [canOperate, environmentId, isConnected]);
}
export type SapPrOperations = ReturnType<typeof useSapPrOperations>;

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
  }>({ key: "", data: null, loading: false, error: null });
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
      const [targetKey, seq, ctrl] = [scopeKey, ++seqRef.current, new AbortController()];
      abortRef.current?.abort();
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
        setSnap((p) =>
          ctrl.signal.aborted
            ? p.key === targetKey && p.loading
              ? { ...p, loading: false }
              : p
            : {
                key: targetKey,
                data: p.key === targetKey ? p.data : null,
                loading: false,
                error: errMsg(error, fallbackError),
              },
        );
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

export interface UseSapPrWorkspaceDataInput extends Opt<{
  environmentId: string;
  prId: string;
  profileId: string;
  workspaceId: string;
  reference: SapPrNativeReference;
  threadId: string;
  commitOid: string;
  autoHydrate: boolean;
}> {
  readonly repository: string;
  readonly prNumber: number;
}

export function useSapPrWorkspaceData(input: UseSapPrWorkspaceDataInput) {
  const host = useSapHost();
  const environmentId = input.environmentId ?? host.environment.environmentId ?? null;
  const autoHydrate = input.autoHydrate ?? true;
  const view = useSapPrState({
    ...def({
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
