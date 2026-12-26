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
type MutOpts<T extends MutRes> = {
  noMethod?: boolean;
  rawParams?: boolean;
  refresh?: boolean;
  mapPr?: (r: T) => Rpc.SapPullRequest | undefined;
  fmtErr?: (e: unknown) => string;
  onOk?: (t: SapPrOperationTarget) => void;
};

const mkGate = <T>(): Gate<T> => ({ inFlight: new Map(), lastAt: new Map() });
// Shared singleflight and cooldown maps (ADR-D2-06).
const [detailGate, workspaceGate, invalidateGate] = [
  mkGate<Rpc.SapPullRequest | null>(),
  mkGate<readonly Rpc.SapPullRequest[]>(),
  mkGate<void>(),
];
const stepsCache = new Map<string, Rpc.SapPrStepsView>();
const planStepCountCache = new Map<string, number>();
export const resetSapPrCoordinatorCachesForTests = () => {
  for (const g of [detailGate, workspaceGate, invalidateGate]) {
    g.inFlight.clear();
    g.lastAt.clear();
  }
  stepsCache.clear();
  planStepCountCache.clear();
};

export const buildSapPrStepsCacheKey = (input: {
  readonly environmentId: string;
  readonly workspaceId?: string | undefined;
  readonly profileId?: string | undefined;
  readonly prId: string;
  readonly headCommitOid?: string | undefined;
}) =>
  `${input.environmentId}:${input.workspaceId ?? ""}:${input.profileId ?? ""}:${input.prId}:${input.headCommitOid ?? "head"}`;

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
  name: string | null,
  rpc: RpcKey,
  params: Record<string, unknown>,
  opts: SapRequestOptions,
): Promise<R> {
  const key = name ? (`pr${name[0]!.toUpperCase()}${name.slice(1)}` as keyof SapApiClient) : null;
  const fn = key
    ? (c[key] as ((p: unknown, o: SapRequestOptions) => Promise<R>) | undefined)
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
  envId: string,
  ref?: SapPrNativeReference,
  opts?: Opt<{
    force: boolean;
    invalidateNative: (envId: string, ref?: SapPrNativeReference) => Promise<void>;
  }>,
): Promise<void> {
  if (!opts?.invalidateNative) return Promise.resolve();
  const key = ref
    ? `${envId}:${ref.projectId}:${(ref.host ?? "").toLowerCase()}:${ref.repository.toLowerCase()}#${ref.number}`
    : `${envId}:*`;
  return runGated(
    invalidateGate,
    key,
    400,
    opts.force,
    () => undefined,
    async (clear) => {
      try {
        await opts.invalidateNative!(envId, ref);
      } catch (e) {
        clear();
        throw e;
      }
    },
  );
}

async function fetchPrAndJobs<R>(
  client: SapApiClient,
  envId: string,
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
  if (prs.length) store.hydratePrs(prs, { environmentId: envId });
  if (Array.isArray(jobsRes?.jobs)) store.hydrateJobs(jobsRes.jobs, { environmentId: envId });
  if (failed) clear();
  return out;
}

export function hydrateSapPrDetailCore(
  envId: string,
  repository: string,
  prNumber: number,
  options: Opt<{ workspaceId: string; force: boolean }> & {
    readonly deps: Pick<
      SapPrCoordinatorDeps,
      "readConnection" | "createClient" | "readActiveWorkspaceId"
    >;
  },
): Promise<Rpc.SapPullRequest | null> {
  const client = getClient(envId, options.deps);
  if (!client) return Promise.resolve(null);
  return runGated(
    detailGate,
    `${envId}:${repository.toLowerCase()}#${prNumber}`,
    5_000,
    options.force,
    () =>
      selectSapPrByNumber(useSapStore.getState(), prNumber, { environmentId: envId, repository }),
    (clear) => {
      const ex = selectSapPrByNumber(useSapStore.getState(), prNumber, {
        environmentId: envId,
        repository,
      });
      const wsId =
        options.workspaceId ??
        ex?.workspaceId ??
        options.deps.readActiveWorkspaceId?.(envId) ??
        undefined;
      return fetchPrAndJobs(
        client,
        envId,
        wsId,
        "sap.pr.get",
        { prNumber, ...def({ prId: ex?.id, workspaceId: wsId }) },
        (r) => {
          const res = r as Rpc.SapPrGetResult | null;
          const pr = extractSapPr(res);
          const hydrated =
            pr && typeof res?.planStepCount === "number" && pr.planStepCount === undefined
              ? { ...pr, planStepCount: res.planStepCount }
              : pr;
          if (hydrated && typeof res?.planStepCount === "number") {
            planStepCountCache.set(`${envId}:${hydrated.id}`, res.planStepCount);
          }
          return { prs: hydrated ? [hydrated] : [], out: hydrated };
        },
        clear,
      );
    },
  );
}

export function hydrateWorkspaceSapPrsCore(
  envId: string,
  wsId: string | undefined,
  options: Opt<{ force: boolean }> & {
    readonly deps: Pick<SapPrCoordinatorDeps, "readConnection" | "createClient">;
  },
): Promise<readonly Rpc.SapPullRequest[]> {
  const client = getClient(envId, options.deps);
  if (!client) return Promise.resolve([]);
  return runGated(
    workspaceGate,
    `${envId}:${wsId ?? "*"}`,
    5_000,
    options.force,
    () => [],
    (clear) =>
      fetchPrAndJobs(
        client,
        envId,
        wsId,
        "sap.pr.list",
        { ...def({ workspaceId: wsId }), includeClosed: true },
        (r) => {
          const prs = extractSapPrList(r as Rpc.SapPrListResult | null);
          return { prs, out: prs };
        },
        clear,
      ),
  );
}

const NON_EMPTY = new Set([
  "commitOid",
  "expectedHeadCommitOid",
  "transport",
  "reason",
  "variant",
  "workspaceRoot",
]);
const SKIP = new Set([
  "environmentId",
  "pr",
  "reference",
  "threadId",
  "deps",
  "errorTitle",
  "errorFallback",
]);
function extractParams(t: SapPrOperationTarget): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(t)) {
    if (SKIP.has(k) || v === undefined) continue;
    const key = k === "reviewThreadId" ? "threadId" : k;
    if (NON_EMPTY.has(k) && typeof v === "string") {
      const trimmed = k === "variant" ? v.trim() : v;
      if (trimmed) out[key] = trimmed;
    } else out[key] = v;
  }
  return out;
}

async function runMut<T extends MutRes>(
  t: SapPrOperationTarget,
  name: string,
  errTitle: string,
  opts?: MutOpts<T>,
  fallback?: string,
): Promise<T> {
  const client = needClient(t.environmentId, t.deps, errTitle, opts?.fmtErr);
  const extra = extractParams(t);
  const base = { prId: t.pr.id, prNumber: t.pr.number, workspaceId: t.pr.workspaceId };
  const params = opts?.rawParams
    ? def({ prId: t.pr.id, profileId: t.pr.profileId || undefined, ...extra })
    : { ...base, ...extra };
  try {
    const res = await callPr<T>(
      client,
      opts?.noMethod ? null : name,
      `sap.pr.${name}` as RpcKey,
      params,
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
    opts?.onOk?.(t);
    return res;
  } catch (error) {
    const msg = opts?.fmtErr?.(error);
    t.deps.notifyError?.(errTitle, msg ? new Error(msg) : error, msg ?? fallback ?? errTitle);
    throw error;
  }
}

const mkMut =
  <E extends object, R extends MutRes>(name: string, errTitle: string, opts?: MutOpts<R>) =>
  (t: Tgt<E>) =>
    runMut<R>(t, name, errTitle, opts);
const mkRead =
  <E extends object, R>(name: string, title: string) =>
  (t: Tgt<E>, o?: ReadOpts) =>
    callPr<R>(
      needClient(t.environmentId, t.deps, title),
      name,
      `sap.pr.${name}` as RpcKey,
      { prId: t.pr.id, prNumber: t.pr.number, workspaceId: t.pr.workspaceId, ...extractParams(t) },
      { ...o, caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId) },
    );

export const loadSapPrActivityCore = mkRead<Opt<{ limit: number }>, Rpc.SapPrActivityResult>(
  "activity",
  "Загрузка активности SAP PR",
);
export const loadSapPrDiffCore = mkRead<Opt<{ commitOid: string }>, Rpc.SapPrDiffResult>(
  "diff",
  "Загрузка diff SAP PR",
);
export const loadSapPrDiffFileContentsCore = mkRead<
  { readonly path: string } & Opt<{ commitOid: string }>,
  Rpc.SapPrDiffFileContentsResult
>("diffFileContents", "Загрузка файла diff SAP PR");

export async function loadSapPrStepsCore(
  t: Tgt<Opt<{ headCommitOid: string; force: boolean }>>,
  o?: ReadOpts,
): Promise<Rpc.SapPrStepsView | null> {
  const key = buildSapPrStepsCacheKey({
    environmentId: t.environmentId,
    workspaceId: t.pr.workspaceId,
    profileId: t.pr.profileId,
    prId: t.pr.id,
    headCommitOid: t.headCommitOid,
  });
  if (!t.force) {
    const cached = stepsCache.get(key);
    if (cached) return cached;
  }
  const client = needClient(t.environmentId, t.deps, "Загрузка операций SAP PR");
  const res = (await client.request(
    "sap.pr.get",
    {
      prId: t.pr.id,
      prNumber: t.pr.number,
      ...(t.pr.workspaceId ? { workspaceId: t.pr.workspaceId } : {}),
      includeSteps: true,
    } as never,
    { ...o, caller: makeHumanSapCaller(t.pr.workspaceId, t.threadId) },
  )) as Rpc.SapPrGetResult | null;
  const pr = extractSapPr(res);
  const hydrated =
    pr && typeof res?.planStepCount === "number" && pr.planStepCount === undefined
      ? { ...pr, planStepCount: res.planStepCount }
      : pr;
  if (hydrated) useSapStore.getState().hydratePrs([hydrated], { environmentId: t.environmentId });
  const steps = res?.steps ?? null;
  if (steps) stepsCache.set(key, steps);
  if (hydrated && typeof res?.planStepCount === "number") {
    planStepCountCache.set(`${t.environmentId}:${hydrated.id}`, res.planStepCount);
  }
  return steps;
}
export const commentSapPrCore = mkMut<{ readonly body: string }, Rpc.SapPrCommentResult>(
  "comment",
  "Не удалось отправить комментарий",
  { refresh: true },
);
export const submitSapPrReviewCore = mkMut<
  { readonly verdict: Rpc.SapPrReviewVerdict } & Opt<{
    body: string;
    commitOid: string;
    comments: readonly Rpc.SapPrReviewInlineInput[];
  }>,
  Rpc.SapPrSubmitReviewResult
>("submitReview", "Не удалось отправить ревью SAP PR", {
  refresh: true,
  mapPr: (r) =>
    r.pr && r.threads?.length && !r.pr.reviewThreads?.length
      ? { ...r.pr, reviewThreads: r.threads }
      : r.pr,
});
export const replySapPrThreadCore = mkMut<
  { readonly reviewThreadId: string; readonly body: string } & Opt<{
    resolve: boolean;
    commitOid: string;
  }>,
  Rpc.SapPrReplyThreadResult
>("replyThread", "Не удалось ответить в обсуждении", { refresh: true });
export const resolveSapPrThreadCore = mkMut<
  { readonly reviewThreadId: string; readonly resolved: boolean },
  Rpc.SapPrResolveThreadResult
>("resolveThread", "Не удалось обновить статус обсуждения", { refresh: true });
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
) =>
  runMut<Rpc.SapPrUpdateResult>(
    t,
    "update",
    t.errorTitle ?? "Не удалось обновить SAP PR",
    undefined,
    t.errorFallback ?? "Ошибка обновления SAP PR.",
  );
export const closeSapPrCore = mkMut<Opt<{ reason: string }>, Rpc.SapPrCloseResult>(
  "close",
  "Не удалось закрыть SAP PR",
);
/** Unmount-safe human-only SAP PR merge (ADR-0003: never binds to a component AbortSignal). */
export const mergeSapPrCore = mkMut<
  Opt<{ expectedHeadCommitOid: string; transport: string; force: boolean }>,
  Rpc.SapPrMergeResult
>("merge", "Не удалось запустить публикацию SAP PR");
/** Unmount-safe human-only SAP PR resume merge (ADR-0003: survives tab/thread switches). */
export const resumeSapPrMergeCore = mkMut<Opt<{ fromStep: number }>, Rpc.SapPrResumeMergeResult>(
  "resumeMerge",
  "Не удалось продолжить публикацию SAP PR",
);
export const acceptSapPrStateCore = mkMut<Opt<{ reason: string }>, Rpc.SapPrAcceptSapStateResult>(
  "acceptSapState",
  "Не удалось принять состояние SAP",
);
export const syncSapPrBaselineCore = mkMut<
  Opt<{ workspaceRoot: string }>,
  Rpc.SapPrSyncBaselineResult
>("syncBaseline", "Не удалось синхронизировать с SAP", {
  rawParams: true,
  refresh: true,
  mapPr: (r) => extractSapPr(r) ?? undefined,
  fmtErr: formatReadableSapPrSyncError,
  onOk: (t) =>
    t.deps.notifySuccess?.(
      "База синхронизирована с SAP",
      "Проверка ETag обновлена. Можно повторить слияние PR.",
    ),
});
export const reconcileSapPrCore = mkMut<object, Rpc.SapPrReconcileResult>(
  "reconcile",
  "Не удалось выполнить сверку с SAP",
);
export const recheckSapPrCore = mkMut<
  Opt<{ checks: readonly Rpc.SapPrCheckName[] }>,
  Rpc.SapPrRecheckResult
>("recheck", "Не удалось перезапустить проверки");
export const rerunSapPrPostAtcCore = mkMut<Opt<{ variant: string }>, Rpc.SapPrPostAtcRerunResult>(
  "postAtcRerun",
  "Не удалось перезапустить post-ATC",
  {
    noMethod: true,
    mapPr: (r) => extractSapPr(r) ?? undefined,
  },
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
  const envId = lookup.environmentId ?? host.environment.environmentId ?? undefined;
  const scoped: SapPrLookup = { ...lookup, ...(envId ? { environmentId: envId } : {}) };
  const pr = useSapStore((s) => (envId ? selectSapPrRecord(s, scoped) : null));
  const activeJob = useSapStore((s) => (envId ? selectSapPrActiveJob(s, scoped, pr) : null));
  return pr ? buildSapPrViewState(pr, activeJob, envId) : null;
}

export function useSapPrJobs(prId: string | null | undefined, explicitEnvId?: string) {
  const host = useSapHost();
  const envId = explicitEnvId ?? host.environment.environmentId ?? undefined;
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
  const ref = useRef({ host, input });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest host/target refs before child effects run
  useLayoutEffect(() => {
    ref.current = { host, input };
  }, [host, input]);

  const isConnected =
    environmentId !== null &&
    host.environment.isConnected !== false &&
    host.environment.readConnection(environmentId) !== null;
  const canOperate = environmentId !== null && host.environment.hasOperateScope(environmentId);

  return useMemo(() => {
    const req = (): SapPrOperationTarget => {
      const { input: cur, host: h } = ref.current;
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
    const sig = (s?: AbortSignal) => (s ? { signal: s } : undefined);
    return {
      environmentId,
      isConnected,
      canOperate,
      hydrate: async (
        o?: Opt<{ force: boolean; repository: string; prNumber: number; workspaceId: string }>,
      ) => {
        const { input: c, host: h } = ref.current;
        const envId = c.environmentId ?? h.environment.environmentId;
        const [repo, num] = [
          o?.repository ?? c.pr?.repository ?? c.reference?.repository,
          o?.prNumber ?? c.pr?.number ?? c.reference?.number,
        ];
        return !envId || !repo || num === undefined
          ? null
          : hydrateSapPrDetailCore(envId, repo, num, {
              workspaceId: o?.workspaceId ?? c.pr?.workspaceId,
              force: o?.force,
              deps: createSapPrCoordinatorDepsFromHost(h),
            });
      },
      hydrateWorkspace: async (wsId?: string, o?: Opt<{ force: boolean }>) => {
        const { input: c, host: h } = ref.current;
        const envId = c.environmentId ?? h.environment.environmentId;
        return envId
          ? hydrateWorkspaceSapPrsCore(envId, wsId ?? c.pr?.workspaceId, {
              force: o?.force,
              deps: createSapPrCoordinatorDepsFromHost(h),
            })
          : [];
      },
      invalidate: async (o?: Opt<{ force: boolean }>) => {
        const { input: c, host: h } = ref.current;
        const envId = c.environmentId ?? h.environment.environmentId;
        if (envId)
          await invalidateSapPrNative(envId, c.reference, {
            force: o?.force,
            invalidateNative: h.environment.invalidateNative,
          });
      },
      loadActivity: (p?: Opt<{ limit: number; signal: AbortSignal }>) =>
        loadSapPrActivityCore({ ...req(), limit: p?.limit }, sig(p?.signal)),
      loadDiff: (p?: Opt<{ commitOid: string; signal: AbortSignal }>) =>
        loadSapPrDiffCore({ ...req(), commitOid: p?.commitOid }, sig(p?.signal)),
      loadDiffFileContents: (
        p: { readonly path: string } & Opt<{ commitOid: string; signal: AbortSignal }>,
      ) =>
        loadSapPrDiffFileContentsCore(
          { ...req(), path: p.path, commitOid: p.commitOid },
          sig(p.signal),
        ),
      loadSteps: (p?: Opt<{ headCommitOid: string; force: boolean; signal: AbortSignal }>) =>
        loadSapPrStepsCore(
          { ...req(), headCommitOid: p?.headCommitOid, force: p?.force },
          sig(p?.signal),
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
  key: string,
  enabled: boolean,
  fetcher: (signal: AbortSignal, ...args: A) => Promise<T>,
  fallback: string,
) {
  const [snap, setSnap] = useState<{
    key: string;
    data: T | null;
    loading: boolean;
    error: string | null;
  }>({ key: "", data: null, loading: false, error: null });
  const ref = useRef<{ ctrl: AbortController | null; seq: number; key: string }>({
    ctrl: null,
    seq: 0,
    key,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks active scope key for async response freshness
  useLayoutEffect(() => {
    ref.current.key = key;
  }, [key]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight fetch on unmount or scope key change
  useEffect(
    () => () => {
      ref.current.ctrl?.abort();
      ref.current.ctrl = null;
      setSnap((p) => (p.key === key && p.loading ? { ...p, loading: false } : p));
    },
    [key],
  );
  const run = useCallback(
    async (...args: A): Promise<T | null> => {
      if (!key || !enabled) return null;
      const [seq, ctrl] = [++ref.current.seq, new AbortController()];
      ref.current.ctrl?.abort();
      ref.current.ctrl = ctrl;
      setSnap((p) => ({ key, data: p.key === key ? p.data : null, loading: true, error: null }));
      try {
        const data = await fetcher(ctrl.signal, ...args);
        if (ref.current.seq !== seq || ref.current.key !== key) return null;
        setSnap((p) =>
          ctrl.signal.aborted
            ? { ...p, loading: false }
            : { key, data, loading: false, error: null },
        );
        return ctrl.signal.aborted ? null : data;
      } catch (e) {
        if (ref.current.seq !== seq || ref.current.key !== key) return null;
        setSnap((p) =>
          ctrl.signal.aborted
            ? { ...p, loading: false }
            : {
                key,
                data: p.key === key ? p.data : null,
                loading: false,
                error: errMsg(e, fallback),
              },
        );
        return null;
      }
    },
    [enabled, fallback, fetcher, key],
  );
  const a = snap.key === key ? snap : null;
  return { data: a?.data ?? null, loading: a?.loading ?? false, error: a?.error ?? null, run };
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
    }).finally(() => !cancelled && setSettledKey(prKey));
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
  const { loadDiff, loadActivity, loadSteps } = operations;
  const headOid = view?.pr.headCommitOid ?? view?.pr.commits.at(-1)?.oid ?? "head";
  const diffState = useScopedAsync(
    prKey ? `${prKey}@${input.commitOid ?? "head"}` : "",
    hasPr,
    useCallback(
      (signal: AbortSignal) => loadDiff({ commitOid: input.commitOid, signal }),
      [input.commitOid, loadDiff],
    ),
    "Не удалось загрузить diff SAP PR.",
  );
  const activityState = useScopedAsync(
    prKey,
    hasPr,
    useCallback(
      (signal: AbortSignal, limit?: number) => loadActivity({ limit, signal }),
      [loadActivity],
    ),
    "Не удалось загрузить активность SAP PR.",
  );
  const stepsScopeKey = prKey && view?.pr ? `${prKey}:steps:${headOid}` : "";
  const stepsState = useScopedAsync(
    stepsScopeKey,
    hasPr,
    useCallback(
      (signal: AbortSignal, force?: boolean) =>
        loadSteps({ headCommitOid: headOid, force, signal }),
      [headOid, loadSteps],
    ),
    "Не удалось загрузить список операций SAP PR.",
  );

  const cachedStepsKey =
    environmentId && view?.pr
      ? buildSapPrStepsCacheKey({
          environmentId,
          workspaceId: view.pr.workspaceId,
          profileId: view.pr.profileId,
          prId: view.pr.id,
          headCommitOid: headOid,
        })
      : "";
  const cachedPlanCount =
    environmentId && view?.pr
      ? planStepCountCache.get(`${environmentId}:${view.pr.id}`)
      : undefined;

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
    steps: stepsState.data ?? (cachedStepsKey ? (stepsCache.get(cachedStepsKey) ?? null) : null),
    planStepCount: view?.pr.planStepCount ?? cachedPlanCount,
    stepsLoading: stepsState.loading,
    stepsError: stepsState.error,
    refreshDiff: diffState.run,
    refreshActivity: activityState.run,
    refreshSteps: stepsState.run,
    operations,
  };
}
export type UseSapPrWorkspaceDataResult = ReturnType<typeof useSapPrWorkspaceData>;
