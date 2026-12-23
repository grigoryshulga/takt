import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useShallow } from "zustand/react/shallow";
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
  SapPrSyncBaselineResult,
  SapPrUpdateResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { useSapStore } from "../core/sapStore";
import { useSapHost } from "../host/SapHostContext";
import type { SapHostAdapter, SapPrNativeReference } from "../host/types";
import {
  acceptSapPrStateCore,
  closeSapPrCore,
  commentSapPrCore,
  detachSapPrDependencyCore,
  hydrateSapPrDetailCore,
  hydrateWorkspaceSapPrsCore,
  invalidateSapPrNative,
  loadSapPrActivityCore,
  loadSapPrDiffCore,
  loadSapPrDiffFileContentsCore,
  mergeSapPrCore,
  rebindSapPrDependencyCore,
  recheckSapPrCore,
  reconcileSapPrCore,
  replySapPrThreadCore,
  resolveSapPrThreadCore,
  resumeSapPrMergeCore,
  rerunSapPrPostAtcCore,
  submitSapPrReviewCore,
  syncSapPrBaselineCore,
  updateSapPrCore,
  type SapPrCoordinatorDeps,
  type SapPrOperationPrRef,
  type SapPrOperationTarget,
} from "./sapPrDataCoordinator";
import {
  buildSapPrViewState,
  selectSapPrActiveJob,
  selectSapPrJobs,
  selectSapPrRecord,
  type SapPrLookup,
  type SapPrViewState,
} from "./sapPrDataModel";

function errorMessageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

export function createSapPrCoordinatorDepsFromHost(host: SapHostAdapter): SapPrCoordinatorDeps {
  return {
    readConnection: host.environment.readConnection,
    createClient: host.environment.createClient,
    ...(host.environment.invalidateNative !== undefined
      ? { invalidateNative: host.environment.invalidateNative }
      : {}),
    ...(host.environment.readActiveWorkspaceId !== undefined
      ? { readActiveWorkspaceId: host.environment.readActiveWorkspaceId }
      : {}),
    notifyError: (title, error, fallback) => {
      host.toast.add({
        type: "error",
        title,
        description: errorMessageOf(error, fallback),
      });
    },
    notifySuccess: (title, description) => {
      host.toast.add({
        type: "success",
        title,
        ...(description === undefined ? {} : { description }),
      });
    },
    notifyInfo: (title, description) => {
      host.toast.add({
        type: "info",
        title,
        ...(description === undefined ? {} : { description }),
      });
    },
  };
}

export function useSapPrState(lookup: SapPrLookup): SapPrViewState | null {
  const host = useSapHost();
  const environmentId = lookup.environmentId ?? host.environment.environmentId ?? undefined;
  const scopedLookup: SapPrLookup = {
    ...lookup,
    ...(environmentId ? { environmentId } : {}),
  };

  // Subscribe to PR and active job separately so Zustand snapshots stay referentially stable.
  const pr = useSapStore((state) =>
    environmentId ? selectSapPrRecord(state, scopedLookup) : null,
  );
  const activeJob = useSapStore((state) =>
    environmentId ? selectSapPrActiveJob(state, scopedLookup, pr) : null,
  );

  if (!pr) return null;
  return buildSapPrViewState(pr, activeJob, environmentId);
}

export function useSapPrJobs(
  prId: string | null | undefined,
  explicitEnvironmentId?: string | undefined,
): readonly SapBackgroundJob[] {
  const host = useSapHost();
  const environmentId = explicitEnvironmentId ?? host.environment.environmentId ?? undefined;
  return useSapStore(
    useShallow((state) => (environmentId ? selectSapPrJobs(state, prId, environmentId) : [])),
  );
}

export interface UseSapPrOperationsInput {
  readonly environmentId?: string | undefined;
  readonly pr: SapPrOperationPrRef | null;
  readonly reference?: SapPrNativeReference | undefined;
  readonly threadId?: string | undefined;
}

export interface SapPrOperations {
  readonly environmentId: string | null;
  readonly isConnected: boolean;
  readonly canOperate: boolean;
  readonly hydrate: (options?: {
    readonly force?: boolean | undefined;
    readonly repository?: string | undefined;
    readonly prNumber?: number | undefined;
    readonly workspaceId?: string | undefined;
  }) => Promise<SapPullRequest | null>;
  readonly hydrateWorkspace: (
    workspaceId?: string | undefined,
    options?: { readonly force?: boolean | undefined },
  ) => Promise<readonly SapPullRequest[]>;
  readonly invalidate: (options?: { readonly force?: boolean | undefined }) => Promise<void>;
  readonly loadActivity: (params?: {
    readonly limit?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  }) => Promise<SapPrActivityResult>;
  readonly loadDiff: (params?: {
    readonly commitOid?: string | undefined;
    readonly signal?: AbortSignal | undefined;
  }) => Promise<SapPrDiffResult>;
  readonly loadDiffFileContents: (params: {
    readonly path: string;
    readonly commitOid?: string | undefined;
    readonly signal?: AbortSignal | undefined;
  }) => Promise<SapPrDiffFileContentsResult>;
  readonly addComment: (body: string) => Promise<SapPrCommentResult>;
  readonly submitReview: (input: {
    readonly verdict: SapPrReviewVerdict;
    readonly body?: string | undefined;
    readonly commitOid?: string | undefined;
    readonly comments?: readonly SapPrReviewInlineInput[] | undefined;
  }) => Promise<SapPrSubmitReviewResult>;
  readonly replyThread: (input: {
    readonly reviewThreadId: string;
    readonly body: string;
    readonly resolve?: boolean | undefined;
    readonly commitOid?: string | undefined;
  }) => Promise<SapPrReplyThreadResult>;
  readonly resolveThread: (input: {
    readonly reviewThreadId: string;
    readonly resolved: boolean;
  }) => Promise<SapPrResolveThreadResult>;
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
  readonly update: (input: {
    readonly title?: string | undefined;
    readonly body?: string | undefined;
    readonly isDraft?: boolean | undefined;
    readonly transport?: string | null | undefined;
    readonly dependsOn?: number | string | null | undefined;
  }) => Promise<SapPrUpdateResult>;
  readonly close: (reason?: string | undefined) => Promise<SapPrCloseResult>;
  readonly merge: (input?: {
    readonly expectedHeadCommitOid?: string | undefined;
    readonly transport?: string | undefined;
    readonly force?: boolean | undefined;
  }) => Promise<SapPrMergeResult>;
  readonly resumeMerge: (fromStep?: number | undefined) => Promise<SapPrResumeMergeResult>;
  readonly reconcile: () => Promise<SapPrReconcileResult>;
  readonly acceptSapState: (reason?: string | undefined) => Promise<SapPrAcceptSapStateResult>;
  readonly syncBaseline: (workspaceRoot?: string | undefined) => Promise<SapPrSyncBaselineResult>;
  readonly recheck: (checks?: readonly SapPrCheckName[] | undefined) => Promise<SapPrRecheckResult>;
  readonly rerunPostAtc: (variant?: string | undefined) => Promise<SapPrPostAtcRerunResult>;
  readonly detachDependency: () => Promise<SapPrUpdateResult>;
  readonly rebindDependency: (
    dependsOn?: number | string | null | undefined,
  ) => Promise<SapPrUpdateResult | null>;
}

export function useSapPrOperations(input: UseSapPrOperationsInput): SapPrOperations {
  const host = useSapHost();
  const environmentId = input.environmentId ?? host.environment.environmentId ?? null;
  const hostRef = useRef(host);
  const inputRef = useRef(input);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest host/target refs before child effects run without mutating refs during render
  useLayoutEffect(() => {
    hostRef.current = host;
    inputRef.current = input;
  }, [host, input]);

  const isConnected =
    environmentId !== null &&
    host.environment.isConnected !== false &&
    host.environment.readConnection(environmentId) !== null;
  const canOperate = environmentId !== null && host.environment.hasOperateScope(environmentId);

  const requireTarget = useCallback((): SapPrOperationTarget => {
    const currentInput = inputRef.current;
    const currentHost = hostRef.current;
    const resolvedEnvId = currentInput.environmentId ?? currentHost.environment.environmentId;
    if (!resolvedEnvId) {
      throw new Error("Окружение SAP ADE не выбрано.");
    }
    if (!currentInput.pr) {
      throw new Error("Данные SAP PR ещё не загружены.");
    }
    return {
      environmentId: resolvedEnvId,
      pr: currentInput.pr,
      reference: currentInput.reference,
      threadId: currentInput.threadId,
      deps: createSapPrCoordinatorDepsFromHost(currentHost),
    };
  }, []);

  const hydrate = useCallback<SapPrOperations["hydrate"]>(async (options) => {
    const currentInput = inputRef.current;
    const currentHost = hostRef.current;
    const resolvedEnvId = currentInput.environmentId ?? currentHost.environment.environmentId;
    const repo =
      options?.repository ?? currentInput.pr?.repository ?? currentInput.reference?.repository;
    const prNumber = options?.prNumber ?? currentInput.pr?.number ?? currentInput.reference?.number;
    if (!resolvedEnvId || !repo || prNumber === undefined) return null;
    return hydrateSapPrDetailCore(resolvedEnvId, repo, prNumber, {
      workspaceId: options?.workspaceId ?? currentInput.pr?.workspaceId,
      force: options?.force,
      deps: createSapPrCoordinatorDepsFromHost(currentHost),
    });
  }, []);

  const hydrateWorkspace = useCallback<SapPrOperations["hydrateWorkspace"]>(
    async (workspaceId, options) => {
      const currentInput = inputRef.current;
      const currentHost = hostRef.current;
      const resolvedEnvId = currentInput.environmentId ?? currentHost.environment.environmentId;
      if (!resolvedEnvId) return [];
      return hydrateWorkspaceSapPrsCore(
        resolvedEnvId,
        workspaceId ?? currentInput.pr?.workspaceId,
        {
          force: options?.force,
          deps: createSapPrCoordinatorDepsFromHost(currentHost),
        },
      );
    },
    [],
  );

  const invalidate = useCallback<SapPrOperations["invalidate"]>(async (options) => {
    const currentInput = inputRef.current;
    const currentHost = hostRef.current;
    const resolvedEnvId = currentInput.environmentId ?? currentHost.environment.environmentId;
    if (!resolvedEnvId) return;
    await invalidateSapPrNative(resolvedEnvId, currentInput.reference, {
      force: options?.force,
      invalidateNative: currentHost.environment.invalidateNative,
    });
  }, []);

  const loadActivity = useCallback<SapPrOperations["loadActivity"]>(
    async (params) => {
      const target = requireTarget();
      return loadSapPrActivityCore(
        { ...target, ...(params?.limit !== undefined ? { limit: params.limit } : {}) },
        params?.signal ? { signal: params.signal } : undefined,
      );
    },
    [requireTarget],
  );

  const loadDiff = useCallback<SapPrOperations["loadDiff"]>(
    async (params) => {
      const target = requireTarget();
      return loadSapPrDiffCore(
        { ...target, ...(params?.commitOid ? { commitOid: params.commitOid } : {}) },
        params?.signal ? { signal: params.signal } : undefined,
      );
    },
    [requireTarget],
  );

  const loadDiffFileContents = useCallback<SapPrOperations["loadDiffFileContents"]>(
    async (params) => {
      const target = requireTarget();
      return loadSapPrDiffFileContentsCore(
        {
          ...target,
          path: params.path,
          ...(params.commitOid ? { commitOid: params.commitOid } : {}),
        },
        params.signal ? { signal: params.signal } : undefined,
      );
    },
    [requireTarget],
  );

  const addComment = useCallback<SapPrOperations["addComment"]>(
    async (body) => commentSapPrCore({ ...requireTarget(), body }),
    [requireTarget],
  );

  const submitReview = useCallback<SapPrOperations["submitReview"]>(
    async (review) => submitSapPrReviewCore({ ...requireTarget(), ...review }),
    [requireTarget],
  );

  const replyThread = useCallback<SapPrOperations["replyThread"]>(
    async (reply) => replySapPrThreadCore({ ...requireTarget(), ...reply }),
    [requireTarget],
  );

  const resolveThread = useCallback<SapPrOperations["resolveThread"]>(
    async (params) => resolveSapPrThreadCore({ ...requireTarget(), ...params }),
    [requireTarget],
  );

  const update = useCallback<SapPrOperations["update"]>(
    async (patch) => updateSapPrCore({ ...requireTarget(), ...patch }),
    [requireTarget],
  );

  const close = useCallback<SapPrOperations["close"]>(
    async (reason) => closeSapPrCore({ ...requireTarget(), reason }),
    [requireTarget],
  );

  const merge = useCallback<SapPrOperations["merge"]>(
    async (opts) => mergeSapPrCore({ ...requireTarget(), ...opts }),
    [requireTarget],
  );

  const resumeMerge = useCallback<SapPrOperations["resumeMerge"]>(
    async (fromStep) => resumeSapPrMergeCore({ ...requireTarget(), fromStep }),
    [requireTarget],
  );

  const reconcile = useCallback<SapPrOperations["reconcile"]>(
    async () => reconcileSapPrCore(requireTarget()),
    [requireTarget],
  );

  const acceptSapState = useCallback<SapPrOperations["acceptSapState"]>(
    async (reason) => acceptSapPrStateCore({ ...requireTarget(), reason }),
    [requireTarget],
  );

  const syncBaseline = useCallback<SapPrOperations["syncBaseline"]>(
    async (workspaceRoot) => syncSapPrBaselineCore({ ...requireTarget(), workspaceRoot }),
    [requireTarget],
  );

  const recheck = useCallback<SapPrOperations["recheck"]>(
    async (checks) => recheckSapPrCore({ ...requireTarget(), checks }),
    [requireTarget],
  );

  const rerunPostAtc = useCallback<SapPrOperations["rerunPostAtc"]>(
    async (variant) => rerunSapPrPostAtcCore({ ...requireTarget(), variant }),
    [requireTarget],
  );

  const detachDependency = useCallback<SapPrOperations["detachDependency"]>(
    async () => detachSapPrDependencyCore(requireTarget()),
    [requireTarget],
  );

  const rebindDependency = useCallback<SapPrOperations["rebindDependency"]>(
    async (dependsOn) => rebindSapPrDependencyCore({ ...requireTarget(), dependsOn }),
    [requireTarget],
  );

  return useMemo(
    () => ({
      environmentId,
      isConnected,
      canOperate,
      hydrate,
      hydrateWorkspace,
      invalidate,
      loadActivity,
      loadDiff,
      loadDiffFileContents,
      addComment,
      submitReview,
      replyThread,
      resolveThread,
      update,
      close,
      merge,
      resumeMerge,
      reconcile,
      acceptSapState,
      syncBaseline,
      recheck,
      rerunPostAtc,
      detachDependency,
      rebindDependency,
    }),
    [
      acceptSapState,
      addComment,
      canOperate,
      close,
      detachDependency,
      environmentId,
      hydrate,
      hydrateWorkspace,
      invalidate,
      isConnected,
      loadActivity,
      loadDiff,
      loadDiffFileContents,
      merge,
      rebindDependency,
      recheck,
      reconcile,
      replyThread,
      rerunPostAtc,
      resolveThread,
      resumeMerge,
      submitReview,
      syncBaseline,
      update,
    ],
  );
}

interface ScopedAsyncSnapshot<T> {
  readonly key: string;
  readonly data: T | null;
  readonly loading: boolean;
  readonly error: string | null;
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

export interface UseSapPrWorkspaceDataResult {
  readonly environmentId: string | null;
  readonly isConnected: boolean;
  readonly canOperate: boolean;
  readonly view: SapPrViewState | null;
  readonly loading: boolean;
  readonly diff: SapPrDiffResult | null;
  readonly diffLoading: boolean;
  readonly diffError: string | null;
  readonly activity: SapPrActivityResult | null;
  readonly activityLoading: boolean;
  readonly activityError: string | null;
  readonly refreshDiff: () => Promise<SapPrDiffResult | null>;
  readonly refreshActivity: (limit?: number | undefined) => Promise<SapPrActivityResult | null>;
  readonly operations: SapPrOperations;
}

export function useSapPrWorkspaceData(
  input: UseSapPrWorkspaceDataInput,
): UseSapPrWorkspaceDataResult {
  const host = useSapHost();
  const environmentId = input.environmentId ?? host.environment.environmentId ?? null;
  const autoHydrate = input.autoHydrate ?? true;

  const view = useSapPrState({
    ...(environmentId ? { environmentId } : {}),
    repository: input.repository,
    prNumber: input.prNumber,
    ...(input.prId ? { prId: input.prId } : {}),
    ...(input.profileId ? { profileId: input.profileId } : {}),
    ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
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

  const [settledHydrationKey, setSettledHydrationKey] = useState<string | null>(null);

  const [diffSnapshot, setDiffSnapshot] = useState<ScopedAsyncSnapshot<SapPrDiffResult>>({
    key: "",
    data: null,
    loading: false,
    error: null,
  });
  const [activitySnapshot, setActivitySnapshot] = useState<
    ScopedAsyncSnapshot<SapPrActivityResult>
  >({
    key: "",
    data: null,
    loading: false,
    error: null,
  });
  const diffAbortRef = useRef<AbortController | null>(null);
  const activityAbortRef = useRef<AbortController | null>(null);
  const diffSeqRef = useRef(0);
  const activitySeqRef = useRef(0);
  const activePrKeyRef = useRef(prKey);
  const activeDiffKeyRef = useRef(diffKey);
  const hostRef = useRef(host);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest keys and host adapter before child effects run for async response freshness checks
  useLayoutEffect(() => {
    activePrKeyRef.current = prKey;
    activeDiffKeyRef.current = diffKey;
    hostRef.current = host;
  }, [diffKey, host, prKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cold-hydrates SAP PR detail once per (environmentId, repository, prNumber) when connected (singleflight-deduped)
  useEffect(() => {
    if (!autoHydrate || !environmentId || !prKey || !operations.isConnected) return;
    let cancelled = false;
    void hydrateSapPrDetailCore(environmentId, input.repository, input.prNumber, {
      workspaceId: input.workspaceId,
      deps: createSapPrCoordinatorDepsFromHost(hostRef.current),
    }).finally(() => {
      if (!cancelled) {
        setSettledHydrationKey(prKey);
      }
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight diff fetch on unmount or commit/PR/environment change without touching activity requests
  useEffect(() => {
    return () => {
      diffAbortRef.current?.abort();
      diffAbortRef.current = null;
      setDiffSnapshot((prev) =>
        prev.key === diffKey && prev.loading ? { ...prev, loading: false } : prev,
      );
    };
  }, [diffKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight activity fetch on unmount or PR/environment change without touching diff requests
  useEffect(() => {
    return () => {
      activityAbortRef.current?.abort();
      activityAbortRef.current = null;
      setActivitySnapshot((prev) =>
        prev.key === prKey && prev.loading ? { ...prev, loading: false } : prev,
      );
    };
  }, [prKey]);

  const { loadDiff, loadActivity } = operations;
  const hasPr = view !== null;

  const refreshDiff = useCallback(async (): Promise<SapPrDiffResult | null> => {
    if (!diffKey || !hasPr) return null;
    const targetKey = diffKey;
    const seq = ++diffSeqRef.current;
    diffAbortRef.current?.abort();
    const controller = new AbortController();
    diffAbortRef.current = controller;
    setDiffSnapshot((prev) => ({
      key: targetKey,
      data: prev.key === targetKey ? prev.data : null,
      loading: true,
      error: null,
    }));
    try {
      const result = await loadDiff({
        commitOid: input.commitOid,
        signal: controller.signal,
      });
      if (diffSeqRef.current !== seq || activeDiffKeyRef.current !== targetKey) {
        return null;
      }
      if (controller.signal.aborted) {
        setDiffSnapshot((prev) =>
          prev.key === targetKey && prev.loading ? { ...prev, loading: false } : prev,
        );
        return null;
      }
      setDiffSnapshot({ key: targetKey, data: result, loading: false, error: null });
      return result;
    } catch (error) {
      if (diffSeqRef.current !== seq || activeDiffKeyRef.current !== targetKey) {
        return null;
      }
      if (controller.signal.aborted) {
        setDiffSnapshot((prev) =>
          prev.key === targetKey && prev.loading ? { ...prev, loading: false } : prev,
        );
        return null;
      }
      setDiffSnapshot((prev) => ({
        key: targetKey,
        data: prev.key === targetKey ? prev.data : null,
        loading: false,
        error: errorMessageOf(error, "Не удалось загрузить diff SAP PR."),
      }));
      return null;
    }
  }, [diffKey, hasPr, input.commitOid, loadDiff]);

  const refreshActivity = useCallback(
    async (limit?: number | undefined): Promise<SapPrActivityResult | null> => {
      if (!prKey || !hasPr) return null;
      const targetKey = prKey;
      const seq = ++activitySeqRef.current;
      activityAbortRef.current?.abort();
      const controller = new AbortController();
      activityAbortRef.current = controller;
      setActivitySnapshot((prev) => ({
        key: targetKey,
        data: prev.key === targetKey ? prev.data : null,
        loading: true,
        error: null,
      }));
      try {
        const result = await loadActivity({
          ...(limit !== undefined ? { limit } : {}),
          signal: controller.signal,
        });
        if (activitySeqRef.current !== seq || activePrKeyRef.current !== targetKey) {
          return null;
        }
        if (controller.signal.aborted) {
          setActivitySnapshot((prev) =>
            prev.key === targetKey && prev.loading ? { ...prev, loading: false } : prev,
          );
          return null;
        }
        setActivitySnapshot({ key: targetKey, data: result, loading: false, error: null });
        return result;
      } catch (error) {
        if (activitySeqRef.current !== seq || activePrKeyRef.current !== targetKey) {
          return null;
        }
        if (controller.signal.aborted) {
          setActivitySnapshot((prev) =>
            prev.key === targetKey && prev.loading ? { ...prev, loading: false } : prev,
          );
          return null;
        }
        setActivitySnapshot((prev) => ({
          key: targetKey,
          data: prev.key === targetKey ? prev.data : null,
          loading: false,
          error: errorMessageOf(error, "Не удалось загрузить активность SAP PR."),
        }));
        return null;
      }
    },
    [hasPr, loadActivity, prKey],
  );

  const loading =
    autoHydrate &&
    operations.isConnected &&
    prKey.length > 0 &&
    settledHydrationKey !== prKey &&
    view === null;
  const activeDiff = diffSnapshot.key === diffKey ? diffSnapshot : null;
  const activeActivity = activitySnapshot.key === prKey ? activitySnapshot : null;

  return {
    environmentId,
    isConnected: operations.isConnected,
    canOperate: operations.canOperate,
    view,
    loading,
    diff: activeDiff?.data ?? null,
    diffLoading: activeDiff?.loading ?? false,
    diffError: activeDiff?.error ?? null,
    activity: activeActivity?.data ?? null,
    activityLoading: activeActivity?.loading ?? false,
    activityError: activeActivity?.error ?? null,
    refreshDiff,
    refreshActivity,
    operations,
  };
}
