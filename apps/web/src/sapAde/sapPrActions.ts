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
  type SapApiClient,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import {
  extractAtcCheckId,
  openAtcFindingSource,
  selectPostAtcActionableFindings,
} from "@sap-ade/ui/atc-model";
import {
  acceptSapPrStateCore,
  detachSapPrDependencyCore,
  hydrateSapPrDetailCore,
  hydrateWorkspaceSapPrsCore,
  invalidateSapPrNative,
  mergeSapPrCore,
  rebindSapPrDependencyCore,
  recheckSapPrCore,
  reconcileSapPrCore,
  rerunSapPrPostAtcCore,
  resetSapPrCoordinatorCachesForTests,
  resumeSapPrMergeCore,
  syncSapPrBaselineCore,
  type SapPrCoordinatorDeps,
} from "@sap-ade/ui/pr-data";
import { visiblePrChecks } from "@sap-ade/ui/pr-formatting";
import type {
  SapAtcFinding,
  SapPostAtcResult,
  SapPrAcceptSapStateResult,
  SapPrMergeResult,
  SapPrPostAtcRerunResult,
  SapPrRecheckResult,
  SapPrReconcileResult,
  SapPrResumeMergeResult,
  SapPrSyncBaselineResult,
  SapPrUpdateResult,
  SapPullRequest,
} from "@sap-ade/ui/rpc-types";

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

export function resetSapPrActionsCachesForTests(): void {
  resetSapPrCoordinatorCachesForTests();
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

async function defaultInvalidateNative(
  environmentId: string,
  reference?: PullRequestRef,
): Promise<void> {
  const { pullRequestEnvironment } = await import("../state/pullRequests");
  await runAtomCommand(
    appAtomRegistry,
    pullRequestEnvironment.invalidate,
    {
      environmentId: environmentId as EnvironmentId,
      input: reference ? { reference } : {},
    },
    { reportFailure: false, reportDefect: false },
  );
}

function toCoordinatorDeps(
  deps?: SapPrActionDeps,
  options?: { readonly notifyErrors?: boolean },
): SapPrCoordinatorDeps {
  return {
    readConnection: (envId) =>
      (deps?.readConnection ?? readSapAdeConnection)(envId as EnvironmentId),
    createClient: deps?.createClient ?? createSapApiClient,
    invalidateNative: (envId, reference) =>
      deps?.invalidateNative
        ? deps.invalidateNative(envId as EnvironmentId, reference as PullRequestRef | undefined)
        : defaultInvalidateNative(envId, reference as PullRequestRef | undefined),
    readActiveWorkspaceId: (envId) => readSapActiveWorkspaceId(envId as EnvironmentId),
    ...(options?.notifyErrors === false ? {} : { notifyError: notifyActionError }),
    notifySuccess: (title, description) => {
      toastManager.add({
        type: "success",
        title,
        ...(description === undefined ? {} : { description }),
      });
    },
    notifyInfo: (title, description) => {
      toastManager.add({
        type: "info",
        title,
        ...(description === undefined ? {} : { description }),
      });
    },
  };
}

export function invalidateNativePullRequest(
  environmentId: EnvironmentId,
  reference?: PullRequestRef,
  options?: { readonly force?: boolean | undefined; readonly deps?: SapPrActionDeps | undefined },
): Promise<void> {
  return invalidateSapPrNative(environmentId, reference, {
    force: options?.force,
    invalidateNative: (envId, ref) =>
      options?.deps?.invalidateNative
        ? options.deps.invalidateNative(envId as EnvironmentId, ref as PullRequestRef | undefined)
        : defaultInvalidateNative(envId, ref as PullRequestRef | undefined),
  });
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
  return hydrateSapPrDetailCore(environmentId, repository, prNumber, {
    workspaceId: options?.workspaceId,
    force: options?.force,
    deps: toCoordinatorDeps(options?.deps),
  });
}

export function hydrateWorkspaceSapPrs(
  environmentId: EnvironmentId,
  workspaceId?: string,
  options?: { readonly force?: boolean; readonly deps?: SapPrActionDeps },
): Promise<readonly SapPullRequest[]> {
  return hydrateWorkspaceSapPrsCore(environmentId, workspaceId, {
    force: options?.force,
    deps: toCoordinatorDeps(options?.deps),
  });
}

function toOperationTarget(
  target: SapPrActionTarget,
  options?: { readonly notifyErrors?: boolean },
) {
  return {
    environmentId: target.environmentId,
    pr: target.pr,
    reference: target.reference,
    threadId: target.threadRef?.threadId,
    deps: toCoordinatorDeps(target.deps, options),
  };
}

/** Unmount-safe human-only SAP PR merge (ADR-0003: never binds to a component AbortSignal). */
export function mergeSapPr(
  target: SapPrActionTarget & {
    readonly expectedHeadCommitOid?: string | undefined;
    readonly transport?: string | undefined;
  },
): Promise<SapPrMergeResult> {
  return mergeSapPrCore({
    ...toOperationTarget(target),
    expectedHeadCommitOid: target.expectedHeadCommitOid,
    transport: target.transport,
  });
}

/** Unmount-safe human-only SAP PR resume merge (ADR-0003: survives tab/thread switches). */
export function resumeSapPrMerge(
  target: SapPrActionTarget & { readonly fromStep?: number | undefined },
): Promise<SapPrResumeMergeResult> {
  return resumeSapPrMergeCore({
    ...toOperationTarget(target),
    fromStep: target.fromStep,
  });
}

export function acceptSapPrState(
  target: SapPrActionTarget & { readonly reason?: string | undefined },
): Promise<SapPrAcceptSapStateResult> {
  return acceptSapPrStateCore({
    ...toOperationTarget(target),
    reason: target.reason,
  });
}

export function syncSapPrBaseline(
  target: SapPrActionTarget & { readonly workspaceRoot?: string | undefined },
): Promise<SapPrSyncBaselineResult> {
  return syncSapPrBaselineCore({
    ...toOperationTarget(target),
    workspaceRoot: target.workspaceRoot,
  });
}

export function reconcileSapPr(target: SapPrActionTarget): Promise<SapPrReconcileResult> {
  return reconcileSapPrCore(toOperationTarget(target));
}

export function recheckSapPr(target: SapPrActionTarget): Promise<SapPrRecheckResult> {
  return recheckSapPrCore(toOperationTarget(target));
}

export function rerunSapPrPostAtc(
  target: SapPrActionTarget & { readonly variant?: string | undefined },
): Promise<SapPrPostAtcRerunResult> {
  return rerunSapPrPostAtcCore({
    ...toOperationTarget(target, { notifyErrors: false }),
    variant: target.variant,
  });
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

export function detachSapPrDependency(target: SapPrActionTarget): Promise<SapPrUpdateResult> {
  return detachSapPrDependencyCore(toOperationTarget(target));
}

export function rebindSapPrDependency(
  target: SapPrActionTarget & { readonly dependsOn?: number | string | null | undefined },
): Promise<SapPrUpdateResult | null> {
  return rebindSapPrDependencyCore({
    ...toOperationTarget(target),
    dependsOn: target.dependsOn,
  });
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
