/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type PullRequestRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import {
  createSapApiClient,
  extractSapPr,
  extractSapPrList,
  type SapApiClient,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import {
  extractAtcCheckId,
  openAtcFindingSource,
  selectPostAtcActionableFindings,
} from "@sap-ade/ui/atc-model";
import { visiblePrChecks } from "@sap-ade/ui/pr-formatting";
import type {
  SapAtcFinding,
  SapCallerContext,
  SapPostAtcResult,
  SapPrAcceptSapStateResult,
  SapPrMergeResult,
  SapPrPostAtcRerunResult,
  SapPrRecheckResult,
  SapPrReconcileResult,
  SapPrResumeMergeResult,
  SapPrSyncBaselineParams,
  SapPrSyncBaselineResult,
  SapPrUpdateResult,
  SapPullRequest,
} from "@sap-ade/ui/rpc-types";
import { selectSapPrByNumber, useSapStore } from "@sap-ade/ui/store";

import { readPullRequestListPreferences } from "../components/pullRequest/pullRequestListPreferences";
import { toastManager } from "../components/ui/toast";
import { newMessageId } from "../lib/utils";
import {
  ISSUES_PANEL_REF,
  PULL_REQUESTS_PANEL_REF,
  rightPanelHostRef,
  useRightPanelStore,
} from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import {
  createSapLinkDispatchContext,
  readRegisteredSapRouter,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
} from "./sapRuntime";
import { readProjects, readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { findSapBindingByWorkspaceId, normalizeWorktreePath } from "./sapBindingsStore";
import { resolveSapTurnDispatchMode } from "./sapChatBridge";
import { dispatchSapLink } from "./sapLinks";
import { readSapBoundThreadRef } from "./sapViewRightPanelBridge";

export interface SapPrActionDeps {
  readonly readConnection?: (environmentId: EnvironmentId) => SapConnectionConfig | null;
  readonly createClient?: (connection: SapConnectionConfig) => SapApiClient;
  readonly invalidateNative?: (
    environmentId: EnvironmentId,
    reference?: PullRequestRef,
  ) => Promise<void>;
  readonly sendTurn?: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<{ readonly _tag: "Success" | "Failure" }>;
  readonly hasOperateScope?: (environmentId: EnvironmentId) => boolean;
}

export interface SapPrActionTarget {
  readonly environmentId: EnvironmentId;
  readonly pr: Pick<SapPullRequest, "id" | "number" | "workspaceId" | "repository" | "profileId">;
  readonly reference?: PullRequestRef | undefined;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly deps?: SapPrActionDeps | undefined;
}

const INVALIDATE_COOLDOWN_MS = 400;
const DETAIL_HYDRATION_COOLDOWN_MS = 5_000;
const WORKSPACE_LIST_COOLDOWN_MS = 5_000;

const inFlightDetailHydrations = new Map<string, Promise<SapPullRequest | null>>();
const lastDetailHydrationAt = new Map<string, number>();
const inFlightWorkspaceHydrations = new Map<string, Promise<readonly SapPullRequest[]>>();
const lastWorkspaceHydrationAt = new Map<string, number>();
const inFlightInvalidations = new Map<string, Promise<void>>();
const lastInvalidationAt = new Map<string, number>();

export function resetSapPrActionsCachesForTests(): void {
  inFlightDetailHydrations.clear();
  lastDetailHydrationAt.clear();
  inFlightWorkspaceHydrations.clear();
  lastWorkspaceHydrationAt.clear();
  inFlightInvalidations.clear();
  lastInvalidationAt.clear();
}

function makeHumanSapCaller(
  workspaceId: string | undefined,
  threadId: string | undefined,
): SapCallerContext {
  return {
    surface: "panel",
    contributionId: "sap",
    ...(workspaceId ? { workspaceId } : {}),
    ...(threadId ? { threadId } : {}),
  };
}

function resolveClient(environmentId: EnvironmentId, deps?: SapPrActionDeps): SapApiClient | null {
  const connection = (deps?.readConnection ?? readSapAdeConnection)(environmentId);
  if (!connection) return null;
  return (deps?.createClient ?? createSapApiClient)(connection);
}

function errorMessageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;
}

function notifyActionError(title: string, error: unknown, fallback: string): void {
  toastManager.add({
    type: "error",
    title,
    description: errorMessageOf(error, fallback),
  });
}

const SYNC_BASELINE_ERROR_FALLBACK = "Проверьте подключение к SAP и повторите попытку.";

function extractFirstReadableLine(text: string): string | null {
  const firstLine = text.trim().split("\n")[0]?.trim() ?? "";
  if (!firstLine || /^at\s+/.test(firstLine)) return null;
  if (
    (firstLine.startsWith("{") && firstLine.endsWith("}")) ||
    (firstLine.startsWith("[") && firstLine.endsWith("]"))
  ) {
    return null;
  }
  return firstLine;
}

function parseTrailingJsonMessage(
  raw: string,
): { readonly parsed: true; readonly message: string | null } | { readonly parsed: false } {
  const start = raw.search(/[[{]/);
  if (start === -1) return { parsed: false };
  const candidateJson = raw.slice(start).trim();
  try {
    const value = JSON.parse(candidateJson) as unknown;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      for (const key of ["message", "error", "detail"]) {
        const candidate = record[key];
        if (typeof candidate === "string") {
          const line = extractFirstReadableLine(candidate);
          if (line) return { parsed: true, message: line };
        }
      }
    }
    return { parsed: true, message: null };
  } catch {
    return { parsed: false };
  }
}

function formatReadableSyncError(error: unknown): string {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = raw.trim();
  if (!trimmed) return SYNC_BASELINE_ERROR_FALLBACK;

  // Strip stack-frame lines before inspecting for JSON payloads (e.g. `{...}\n    at fn`).
  const nonStackLines = trimmed.split("\n").filter((line) => !/^\s*at\s+/.test(line));
  const body = nonStackLines.join("\n").trim();
  if (!body) return SYNC_BASELINE_ERROR_FALLBACK;

  const jsonStart = body.search(/[[{]/);
  if (jsonStart !== -1) {
    const result = parseTrailingJsonMessage(body);
    if (result.parsed) {
      if (result.message) return result.message;
      const prefix = body
        .slice(0, jsonStart)
        .trim()
        .replace(/[:\-\s]+$/, "");
      if (!prefix) return SYNC_BASELINE_ERROR_FALLBACK;
      return extractFirstReadableLine(prefix) ?? SYNC_BASELINE_ERROR_FALLBACK;
    }
  }

  return extractFirstReadableLine(body) ?? SYNC_BASELINE_ERROR_FALLBACK;
}

function buildInvalidationKey(environmentId: EnvironmentId, reference?: PullRequestRef): string {
  if (!reference) return `${environmentId}:*`;
  return `${environmentId}:${reference.projectId}:${(reference.host ?? "").toLowerCase()}:${reference.repository.toLowerCase()}#${reference.number}`;
}

export function invalidateNativePullRequest(
  environmentId: EnvironmentId,
  reference?: PullRequestRef,
  options?: { readonly force?: boolean | undefined; readonly deps?: SapPrActionDeps | undefined },
): Promise<void> {
  const key = buildInvalidationKey(environmentId, reference);
  const existing = inFlightInvalidations.get(key);
  if (existing) return existing;
  const now = Date.now();
  const last = lastInvalidationAt.get(key) ?? 0;
  if (!options?.force && now - last < INVALIDATE_COOLDOWN_MS) {
    return Promise.resolve();
  }
  lastInvalidationAt.set(key, now);

  const run = (async () => {
    try {
      if (options?.deps?.invalidateNative) {
        await options.deps.invalidateNative(environmentId, reference);
        return;
      }
      const { pullRequestEnvironment } = await import("../state/pullRequests");
      await runAtomCommand(
        appAtomRegistry,
        pullRequestEnvironment.invalidate,
        {
          environmentId,
          input: reference ? { reference } : {},
        },
        { reportFailure: false, reportDefect: false },
      );
    } finally {
      inFlightInvalidations.delete(key);
    }
  })();

  inFlightInvalidations.set(key, run);
  return run;
}

export function hydrateSapPrDetail(
  environmentId: EnvironmentId,
  repository: string,
  prNumber: number,
  options?: {
    readonly workspaceId?: string | undefined;
    readonly force?: boolean | undefined;
    readonly deps?: SapPrActionDeps | undefined;
  },
): Promise<SapPullRequest | null> {
  const key = `${environmentId}:${repository.toLowerCase()}#${prNumber}`;
  const inFlight = inFlightDetailHydrations.get(key);
  if (inFlight) return inFlight;

  const now = Date.now();
  const last = lastDetailHydrationAt.get(key) ?? 0;
  if (!options?.force && now - last < DETAIL_HYDRATION_COOLDOWN_MS) {
    return Promise.resolve(selectSapPrByNumber(useSapStore.getState(), prNumber, { repository }));
  }

  const client = resolveClient(environmentId, options?.deps);
  if (!client) return Promise.resolve(null);
  lastDetailHydrationAt.set(key, now);

  const task = (async (): Promise<SapPullRequest | null> => {
    try {
      const store = useSapStore.getState();
      const existing = selectSapPrByNumber(store, prNumber, { repository });
      const workspaceId =
        options?.workspaceId ??
        existing?.workspaceId ??
        readSapActiveWorkspaceId(environmentId) ??
        undefined;
      const caller = makeHumanSapCaller(workspaceId, undefined);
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
          .catch(() => null),
        client
          .request("sap.jobs.list", workspaceId ? { workspaceId } : {}, { caller })
          .catch(() => null),
      ]);
      const nextStore = useSapStore.getState();
      const pr = extractSapPr(prResult);
      if (pr) {
        nextStore.hydratePrs([pr]);
      }
      if (jobsResult?.jobs && Array.isArray(jobsResult.jobs)) {
        nextStore.hydrateJobs(jobsResult.jobs);
      }
      return pr;
    } finally {
      inFlightDetailHydrations.delete(key);
    }
  })();

  inFlightDetailHydrations.set(key, task);
  return task;
}

export function hydrateWorkspaceSapPrs(
  environmentId: EnvironmentId,
  workspaceId?: string,
  options?: { readonly force?: boolean; readonly deps?: SapPrActionDeps },
): Promise<readonly SapPullRequest[]> {
  const scopeKey = `${environmentId}:${workspaceId ?? "*"}`;
  const inFlight = inFlightWorkspaceHydrations.get(scopeKey);
  if (inFlight) return inFlight;

  const now = Date.now();
  const last = lastWorkspaceHydrationAt.get(scopeKey) ?? 0;
  if (!options?.force && now - last < WORKSPACE_LIST_COOLDOWN_MS) {
    return Promise.resolve([]);
  }

  const client = resolveClient(environmentId, options?.deps);
  if (!client) return Promise.resolve([]);
  lastWorkspaceHydrationAt.set(scopeKey, now);

  const task = (async (): Promise<readonly SapPullRequest[]> => {
    try {
      const caller = makeHumanSapCaller(workspaceId, undefined);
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
          .catch(() => null),
        client
          .request("sap.jobs.list", workspaceId ? { workspaceId } : {}, { caller })
          .catch(() => null),
      ]);
      const nextStore = useSapStore.getState();
      const prs = extractSapPrList(listResult);
      if (prs.length > 0) {
        nextStore.hydratePrs(prs);
      }
      if (jobsResult?.jobs && Array.isArray(jobsResult.jobs)) {
        nextStore.hydrateJobs(jobsResult.jobs);
      }
      return prs;
    } finally {
      inFlightWorkspaceHydrations.delete(scopeKey);
    }
  })();

  inFlightWorkspaceHydrations.set(scopeKey, task);
  return task;
}

function hydrateMutationResponse(result: {
  readonly pr?: SapPullRequest | undefined;
  readonly job?:
    | Parameters<ReturnType<typeof useSapStore.getState>["hydrateJobs"]>[0][number]
    | undefined;
}): void {
  const store = useSapStore.getState();
  if (result.pr) {
    store.hydratePrs([result.pr]);
  }
  if (result.job) {
    store.hydrateJobs([result.job]);
  }
}

/** Unmount-safe human-only SAP PR merge (ADR-0003: never binds to a component AbortSignal). */
export async function mergeSapPr(
  target: SapPrActionTarget & {
    readonly expectedHeadCommitOid?: string | undefined;
    readonly transport?: string | undefined;
  },
): Promise<SapPrMergeResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Публикация SAP PR", err, err.message);
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(target.expectedHeadCommitOid
      ? { expectedHeadCommitOid: target.expectedHeadCommitOid }
      : {}),
    ...(target.transport ? { transport: target.transport } : {}),
  };
  try {
    const result = client.prMerge
      ? await client.prMerge(params, { caller })
      : await client.request("sap.pr.merge", params, { caller });
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError("Не удалось запустить публикацию SAP PR", error, "Ошибка публикации в SAP.");
    throw error;
  }
}

/** Unmount-safe human-only SAP PR resume merge (ADR-0003: survives tab/thread switches). */
export async function resumeSapPrMerge(
  target: SapPrActionTarget & { readonly fromStep?: number | undefined },
): Promise<SapPrResumeMergeResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Доливка SAP PR", err, err.message);
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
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
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError("Не удалось продолжить публикацию SAP PR", error, "Ошибка доливки в SAP.");
    throw error;
  }
}

export async function acceptSapPrState(
  target: SapPrActionTarget & { readonly reason?: string | undefined },
): Promise<SapPrAcceptSapStateResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Принятие состояния SAP", err, err.message);
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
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
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError("Не удалось принять состояние SAP", error, "Ошибка принятия состояния SAP.");
    throw error;
  }
}

export async function syncSapPrBaseline(
  target: SapPrActionTarget & { readonly workspaceRoot?: string | undefined },
): Promise<SapPrSyncBaselineResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    toastManager.add({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: formatReadableSyncError(err),
    });
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const params: SapPrSyncBaselineParams = {
    prId: target.pr.id,
    ...(target.pr.profileId ? { profileId: target.pr.profileId } : {}),
    ...(target.workspaceRoot ? { workspaceRoot: target.workspaceRoot } : {}),
  };
  try {
    const result = client.prSyncBaseline
      ? await client.prSyncBaseline(params, { caller })
      : await client.request("sap.pr.syncBaseline", params, { caller });
    const nextPr = result.pr ?? result.pullRequest;
    hydrateMutationResponse(nextPr ? { pr: nextPr, job: result.job } : { job: result.job });
    const repo = target.pr.repository ?? target.reference?.repository;
    if (!nextPr && repo) {
      await hydrateSapPrDetail(target.environmentId, repo, target.pr.number, {
        workspaceId: target.pr.workspaceId,
        force: true,
        deps: target.deps,
      });
    }
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    toastManager.add({
      type: "success",
      title: "База синхронизирована с SAP",
      description: "Проверка ETag обновлена. Можно повторить слияние PR.",
    });
    return result;
  } catch (error) {
    toastManager.add({
      type: "error",
      title: "Не удалось синхронизировать с SAP",
      description: formatReadableSyncError(error),
    });
    throw error;
  }
}

export async function reconcileSapPr(target: SapPrActionTarget): Promise<SapPrReconcileResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Сверка SAP PR", err, err.message);
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
  };
  try {
    const result = client.prReconcile
      ? await client.prReconcile(params, { caller })
      : await client.request("sap.pr.reconcile", params, { caller });
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError("Не удалось выполнить сверку с SAP", error, "Ошибка сверки с SAP.");
    throw error;
  }
}

export async function recheckSapPr(target: SapPrActionTarget): Promise<SapPrRecheckResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Повторная проверка SAP PR", err, err.message);
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
  };
  try {
    const result = client.prRecheck
      ? await client.prRecheck(params, { caller })
      : await client.request("sap.pr.recheck", params, { caller });
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError("Не удалось перезапустить проверки", error, "Ошибка повторной проверки.");
    throw error;
  }
}

export async function rerunSapPrPostAtc(
  target: SapPrActionTarget & { readonly variant?: string | undefined },
): Promise<SapPrPostAtcRerunResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    throw new Error("Подключение к серверу SAP ADE недоступно.");
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const variant = target.variant?.trim();
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    ...(variant ? { variant } : {}),
  };
  const result = await client.request("sap.pr.postAtcRerun", params, { caller });
  const nextPr = result.pullRequest ?? result.pr;
  hydrateMutationResponse(nextPr ? { pr: nextPr } : result);
  await invalidateNativePullRequest(target.environmentId, target.reference, {
    force: true,
    deps: target.deps,
  });
  return result;
}

export async function openSapPrAtcFinding(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly finding: SapAtcFinding;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly deps?: SapPrActionDeps | undefined;
}): Promise<void> {
  const client = resolveClient(input.environmentId, input.deps);
  if (!client) return;
  const context = createSapLinkDispatchContext({
    environmentId: input.environmentId,
    threadRef: input.threadRef ?? undefined,
    cwd: undefined,
  });
  const nav = {
    openLocalFile: (relativePath: string, line?: number | undefined): boolean => {
      const threadRef = input.threadRef ?? null;
      if (!threadRef) return false;
      useRightPanelStore.getState().openFile(threadRef, relativePath, line);
      return true;
    },
    openObjectDefinition: (target: { readonly type: string; readonly name: string }) => {
      void dispatchSapLink(
        {
          kind: "object",
          objectType: target.type,
          objectName: target.name,
          view: "definition",
        },
        context,
      );
    },
  };
  await openAtcFindingSource({
    client,
    nav,
    workspaceId: input.workspaceId,
    profileId: input.profileId,
    finding: input.finding,
  });
}

export async function detachSapPrDependency(target: SapPrActionTarget): Promise<SapPrUpdateResult> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Отвязка зависимости SAP PR", err, err.message);
    throw err;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    dependsOn: null,
  };
  try {
    const result = client.prUpdate
      ? await client.prUpdate(params, { caller })
      : await client.request("sap.pr.update", params, { caller });
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError(
      "Не удалось отвязать зависимость",
      error,
      "Ошибка обновления зависимости PR.",
    );
    throw error;
  }
}

export async function rebindSapPrDependency(
  target: SapPrActionTarget & { readonly dependsOn?: number | string | null | undefined },
): Promise<SapPrUpdateResult | null> {
  const client = resolveClient(target.environmentId, target.deps);
  if (!client) {
    const err = new Error("Подключение к серверу SAP ADE недоступно.");
    notifyActionError("Перепривязка зависимости SAP PR", err, err.message);
    throw err;
  }
  const fullPr =
    selectSapPrByNumber(useSapStore.getState(), target.pr.number, {
      repository: target.pr.repository,
      workspaceId: target.pr.workspaceId,
    }) ?? null;
  let nextDependsOn = target.dependsOn;
  if (nextDependsOn === undefined) {
    const currentDepth = fullPr?.stack?.membership?.depth ?? Number.POSITIVE_INFINITY;
    const childIdSet = new Set(fullPr?.stack?.membership?.childPrIds ?? []);
    const closedParentNumber = fullPr?.stack?.membership?.parentPrNumber ?? fullPr?.dependsOnNumber;
    const ancestorCandidates = (fullPr?.stack?.layers ?? [])
      .filter(
        (layer) =>
          layer.prNumber !== target.pr.number &&
          layer.prNumber !== closedParentNumber &&
          layer.depth < currentDepth &&
          !childIdSet.has(layer.prId) &&
          layer.state === "open",
      )
      .sort((a, b) => b.depth - a.depth);
    if (ancestorCandidates.length === 0) {
      toastManager.add({
        type: "info",
        title: "Нет родительского PR для перепривязки",
        description: "В стеке нет открытого предка. Используйте «Отвязать зависимость».",
      });
      return null;
    }
    nextDependsOn = ancestorCandidates[0]!.prNumber;
  }
  const caller = makeHumanSapCaller(target.pr.workspaceId, target.threadRef?.threadId);
  const params = {
    prId: target.pr.id,
    prNumber: target.pr.number,
    workspaceId: target.pr.workspaceId,
    dependsOn: nextDependsOn,
  };
  try {
    const result = client.prUpdate
      ? await client.prUpdate(params, { caller })
      : await client.request("sap.pr.update", params, { caller });
    hydrateMutationResponse(result);
    await invalidateNativePullRequest(target.environmentId, target.reference, {
      force: true,
      deps: target.deps,
    });
    return result;
  } catch (error) {
    notifyActionError(
      "Не удалось перепривязать зависимость",
      error,
      "Ошибка обновления зависимости PR.",
    );
    throw error;
  }
}

function resolvePrTransportLabel(pr: SapPullRequest): string {
  const candidates = [
    pr.resolvedTransport,
    pr.transport,
    pr.mergeJob?.createdTransport,
    pr.mergeJob?.transport,
    pr.lastMergeJob?.createdTransport,
    pr.lastMergeJob?.transport,
  ];
  for (const raw of candidates) {
    const trimmed = raw?.trim();
    if (!trimmed || trimmed.startsWith("$")) continue;
    return trimmed.toUpperCase();
  }
  return "Объекты публикации";
}

function formatAtcFindingRule(finding: SapAtcFinding): string {
  return extractAtcCheckId(finding) || finding.checkTitle?.trim() || "ATC";
}

function buildPostAtcFixPrompt(
  pr: SapPullRequest,
  postAtc: SapPostAtcResult,
  findings: readonly SapAtcFinding[],
): string {
  const variant = postAtc.variant?.trim() || "DEFAULT";
  const transport = resolvePrTransportLabel(pr);
  const lines: string[] = [
    `Исправь замечания ATC после публикации SAP PR #${pr.number} («${pr.title}»).`,
    `ATC: вариант ${variant} · транспорт ${transport} · DEV.`,
  ];
  if (findings.length > 0) {
    const formatted = findings
      .map((finding) => {
        const location = `${finding.objectType} ${finding.objectName}${
          finding.line > 0 ? `:${finding.line}` : ""
        }`;
        return `- ${finding.priority} · ${location} · ${formatAtcFindingRule(finding)} · ${finding.message}`;
      })
      .join("\n");
    lines.push(`Замечания ATC (${findings.length}):\n${formatted}`);
  }
  lines.push(
    [
      "Порядок исправления:",
      "1. Внеси локальные правки в worktree.",
      "2. Запусти sap_format.",
      "3. Запусти sap_check.",
      "4. Закоммить изменения в тот же SAP PR (follow-up коммит).",
      "5. Опубликуй изменения в SAP.",
      `6. Дождись результата post-ATC тем же вариантом ATC (${variant}).`,
      "7. Запусти ABAP Unit.",
      "",
      "ATC до публикации не вызывать.",
    ].join("\n"),
  );
  return lines.join("\n\n");
}

function buildFixSapPrPrompt(pr: SapPullRequest): string {
  const lines: string[] = [`Исправь проблемы публикации SAP PR #${pr.number} («${pr.title}»).`];
  const reconcile = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const reason =
    reconcile?.conflictReason || reconcile?.summary || mergeJob?.errorMessage || undefined;
  if (reason) {
    lines.push(`Причина: ${reason}`);
  }
  const rawRemainingSteps = reconcile?.remainingSteps;
  if (Array.isArray(rawRemainingSteps) && rawRemainingSteps.length > 0) {
    const formatted = rawRemainingSteps
      .map((step, index) => {
        const label =
          (typeof step.label === "string" && step.label.trim()) ||
          (typeof step.title === "string" && step.title.trim()) ||
          (typeof step.summary === "string" && step.summary.trim()) ||
          (typeof step.target === "string" && step.target.trim()) ||
          `Шаг ${index + 1}`;
        return `- ${label}`;
      })
      .join("\n");
    lines.push(`Невыполненные шаги (${rawRemainingSteps.length}):\n${formatted}`);
  } else if (typeof rawRemainingSteps === "number" && Number.isFinite(rawRemainingSteps)) {
    const remainingCount = Math.max(0, Math.trunc(rawRemainingSteps));
    if (remainingCount > 0) {
      lines.push(`Невыполненные шаги: ${remainingCount}`);
    }
  }
  const unknownSteps = reconcile?.unknownSteps;
  if (typeof unknownSteps === "number" && Number.isFinite(unknownSteps) && unknownSteps > 0) {
    lines.push(
      `Шаги с неизвестным исходом: ${Math.trunc(unknownSteps)} (сначала выполните сверку с SAP).`,
    );
  }
  const failedChecks = visiblePrChecks(pr.checks).filter(
    (check) => check.status === "failure" || check.status === "action-required",
  );
  if (failedChecks.length > 0) {
    const formattedChecks = failedChecks
      .map((check) => {
        const name = check.name ?? check.kind ?? "check";
        const summary = check.summary ?? check.description;
        return summary ? `- ${name}: ${summary}` : `- ${name}`;
      })
      .join("\n");
    lines.push(`Упавшие проверки:\n${formattedChecks}`);
  }
  lines.push(
    "Подготовь исправление в этом же SAP PR, обнови коммит и проверь готовность к публикации.",
  );
  return lines.join("\n\n");
}

async function resolveLinkedThreadRef(
  environmentId: EnvironmentId,
  pr: SapPullRequest,
  explicitThreadRef?: ScopedThreadRef | null,
): Promise<ScopedThreadRef | null> {
  if (explicitThreadRef) return explicitThreadRef;
  if (pr.workspaceId) {
    const bound = readSapBoundThreadRef(pr.workspaceId);
    if (bound && bound.environmentId === environmentId) {
      const shell = readThreadShell(bound);
      if (shell && shell.archivedAt === null) return bound;
    }
  }
  const binding = pr.workspaceId
    ? findSapBindingByWorkspaceId(environmentId, pr.workspaceId)
    : null;
  const targetPath = pr.worktreePath ?? binding?.worktreePath;
  if (!targetPath) return null;
  const normalizedTarget = normalizeWorktreePath(targetPath);
  const { environmentThreadShells } = await import("../state/threads");
  const threads = appAtomRegistry.get(
    environmentThreadShells.environmentThreadsAtom(environmentId),
  );
  for (const thread of threads) {
    if (
      thread.archivedAt === null &&
      thread.worktreePath &&
      normalizeWorktreePath(thread.worktreePath) === normalizedTarget
    ) {
      return scopeThreadRef(environmentId, thread.id);
    }
  }
  return null;
}

/**
 * Zero Human Proxying: sends a structured fix prompt directly to the linked thread via
 * `threadEnvironment.startTurn` without leaving stale drafts in the composer.
 */
export async function fixSapPrWithAgent(input: {
  readonly environmentId: EnvironmentId;
  readonly pr: SapPullRequest;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly deps?: SapPrActionDeps | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly findings?: readonly SapAtcFinding[] | undefined;
}): Promise<{ readonly ok: boolean; readonly reason?: string }> {
  const targetRef = await resolveLinkedThreadRef(input.environmentId, input.pr, input.threadRef);
  if (!targetRef) {
    toastManager.add({
      type: "warning",
      title: "Связанный тред не найден",
      description: `Откройте тред worktree для SAP PR #${input.pr.number}, чтобы передать ошибку агенту.`,
    });
    return { ok: false, reason: "missing_thread" };
  }

  const canOperate = (
    input.deps?.hasOperateScope ??
    ((envId: EnvironmentId) => readEnvironmentScope(envId, AuthOrchestrationOperateScope))
  )(targetRef.environmentId);
  if (!canOperate) {
    toastManager.add({
      type: "error",
      title: "Недостаточно прав",
      description: "Нет прав на запуск хода агента в этом окружении.",
    });
    return { ok: false, reason: "forbidden" };
  }

  const threadShell = readThreadShell(targetRef);
  const dispatchMode = resolveSapTurnDispatchMode(threadShell);
  const postAtc = input.postAtc;
  const postAtcFindings = input.findings?.length
    ? input.findings
    : postAtc
      ? selectPostAtcActionableFindings(postAtc)
      : [];
  const promptText = postAtc
    ? buildPostAtcFixPrompt(input.pr, postAtc, postAtcFindings)
    : buildFixSapPrPrompt(input.pr);
  const turnInput: StartThreadTurnInput = {
    threadId: targetRef.threadId,
    message: {
      messageId: newMessageId(),
      role: "user",
      text: promptText,
      attachments: [],
    },
    ...(threadShell?.modelSelection === undefined
      ? {}
      : { modelSelection: threadShell.modelSelection }),
    runtimeMode: threadShell?.runtimeMode ?? "full-access",
    interactionMode: threadShell?.interactionMode ?? "default",
    dispatchMode,
    createdAt: new Date().toISOString(),
  };

  try {
    const result = input.deps?.sendTurn
      ? await input.deps.sendTurn({ environmentId: targetRef.environmentId, input: turnInput })
      : await import("../state/threads").then(({ threadEnvironment }) =>
          runAtomCommand(
            appAtomRegistry,
            threadEnvironment.startTurn,
            { environmentId: targetRef.environmentId, input: turnInput },
            { reportFailure: false },
          ),
        );
    if (result._tag !== "Success") {
      toastManager.add({
        type: "error",
        title: "Не удалось отправить задачу агенту",
        description: `Повторите попытку для SAP PR #${input.pr.number}.`,
      });
      return { ok: false, reason: "dispatch_failed" };
    }
    toastManager.add({
      type: "success",
      title: postAtc ? "Замечания ATC переданы агенту" : "Передано агенту",
      description: postAtc
        ? `Замечания ATC по SAP PR #${input.pr.number} отправлены в тред.`
        : `Контекст SAP PR #${input.pr.number} отправлен напрямую в тред.`,
    });
    return { ok: true };
  } catch (error) {
    notifyActionError("Не удалось отправить задачу агенту", error, "Ошибка запуска хода агента.");
    return { ok: false, reason: "dispatch_error" };
  }
}

export function openSapPrTransport(input: {
  readonly environmentId: EnvironmentId;
  readonly trkorr: string;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly cwd?: string | undefined;
}): void {
  const trkorr = input.trkorr.trim().toUpperCase();
  if (!trkorr) return;
  const context = createSapLinkDispatchContext({
    environmentId: input.environmentId,
    threadRef: input.threadRef ?? undefined,
    cwd: input.cwd,
  });
  void dispatchSapLink({ kind: "transport", trkorr, tab: "transports" }, context);
}

const SYNTHETIC_SAP_PR_PATH_RE = /^\/(.+?)\/pull\/([1-9]\d*)(?:\/.*)?$/i;
const SYNTHETIC_SAP_TRANSPORT_PATH_RE = /^\/(?:[^/]+\/)*([A-Z0-9_]{4,20})\/?$/i;

function isSentinelPanelRef(ref: ScopedThreadRef | null | undefined): boolean {
  if (!ref) return false;
  return (
    ref.environmentId === PULL_REQUESTS_PANEL_REF.environmentId ||
    ref.environmentId === ISSUES_PANEL_REF.environmentId
  );
}

function resolveProjectIdForSyntheticPr(threadRef: ScopedThreadRef | null | undefined): {
  readonly environmentId?: EnvironmentId;
  readonly projectId?: ProjectId;
  readonly hostThreadRef?: ScopedThreadRef;
} {
  if (threadRef && !isSentinelPanelRef(threadRef)) {
    const hostRef = rightPanelHostRef(threadRef);
    const shell = readThreadShell(hostRef);
    if (shell?.projectId) {
      return {
        environmentId: hostRef.environmentId,
        projectId: shell.projectId,
        hostThreadRef: hostRef,
      };
    }
    const envProject = readProjects().find((p) => p.environmentId === hostRef.environmentId);
    if (envProject) {
      return {
        environmentId: hostRef.environmentId,
        projectId: envProject.id,
        hostThreadRef: hostRef,
      };
    }
    return { environmentId: hostRef.environmentId, hostThreadRef: hostRef };
  }
  const firstProject = readProjects()[0];
  if (firstProject) {
    return { environmentId: firstProject.environmentId, projectId: firstProject.id };
  }
  return {};
}

/**
 * Intercepts ALL synthetic `sap-pr.local` and `sap-transport.local` URLs before they can reach
 * a system browser or web preview, opening the SAP PR or CTS transport natively inside Takt.
 */
export function tryOpenSyntheticSapUrl(
  url: string,
  threadRef?: ScopedThreadRef | null | undefined,
): boolean {
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();

  if (host === "sap-pr.local") {
    const prMatch = SYNTHETIC_SAP_PR_PATH_RE.exec(parsed.pathname);
    if (prMatch) {
      const repository = prMatch[1]!;
      const prNumber = Number.parseInt(prMatch[2]!, 10);
      if (Number.isSafeInteger(prNumber) && prNumber > 0) {
        const resolved = resolveProjectIdForSyntheticPr(threadRef);
        if (resolved.hostThreadRef && resolved.projectId) {
          useRightPanelStore.getState().openPullRequest(resolved.hostThreadRef, {
            environmentId: resolved.hostThreadRef.environmentId,
            projectId: resolved.projectId,
            host: "sap-pr.local",
            repository,
            number: prNumber,
            url: trimmed,
          });
          return true;
        }
        if (resolved.projectId) {
          useRightPanelStore.getState().openPullRequest(PULL_REQUESTS_PANEL_REF, {
            ...(resolved.environmentId ? { environmentId: resolved.environmentId } : {}),
            projectId: resolved.projectId,
            host: "sap-pr.local",
            repository,
            number: prNumber,
            url: trimmed,
          });
          if (threadRef && isSentinelPanelRef(threadRef)) {
            return true;
          }
        }
      }
    }
    const router = readRegisteredSapRouter();
    if (router) {
      void router.navigate({ to: "/pull-requests", search: readPullRequestListPreferences() });
    }
    return true;
  }

  if (host === "sap-transport.local") {
    const transportMatch = SYNTHETIC_SAP_TRANSPORT_PATH_RE.exec(parsed.pathname);
    if (transportMatch) {
      const trkorr = transportMatch[1]!.toUpperCase();
      const realThreadRef =
        threadRef && !isSentinelPanelRef(threadRef) ? rightPanelHostRef(threadRef) : undefined;
      const environmentId = realThreadRef?.environmentId ?? readProjects()[0]?.environmentId;
      if (environmentId) {
        openSapPrTransport({
          environmentId,
          trkorr,
          threadRef: realThreadRef,
        });
      }
    }
    return true;
  }

  return false;
}
