/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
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
import type { SapAtcFinding, SapPostAtcResult, SapPullRequest } from "@sap-ade/ui/rpc-types";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type PullRequestRef,
  type ScopedThreadRef,
} from "@t3tools/contracts";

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
import { readProjects, readThreadShell } from "../state/entities";
import { readEnvironmentScope } from "../state/session";
import { findSapBindingByWorkspaceId, normalizeWorktreePath } from "./sapBindingsStore";
import { resolveSapTurnDispatchMode } from "./sapChatBridge";
import { dispatchSapLink } from "./sapLinks";
import {
  createSapLinkDispatchContext,
  readRegisteredSapRouter,
  readSapActiveWorkspaceId,
  readSapAdeConnection,
} from "./sapRuntime";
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

export const resetSapPrActionsCachesForTests = () => resetSapPrCoordinatorCachesForTests();

const notifyErr = (title: string, error: unknown, fallback: string) =>
  toastManager.add({
    type: "error",
    title,
    description: error instanceof Error && error.message.trim() ? error.message : fallback,
  });

async function defaultInvalidateNative(environmentId: string, reference?: PullRequestRef) {
  const { pullRequestEnvironment } = await import("../state/pullRequests");
  await runAtomCommand(
    appAtomRegistry,
    pullRequestEnvironment.invalidate,
    { environmentId: environmentId as EnvironmentId, input: reference ? { reference } : {} },
    { reportFailure: false, reportDefect: false },
  );
}

function toCoordDeps(deps?: SapPrActionDeps, notifyErrors = true): SapPrCoordinatorDeps {
  return {
    readConnection: (id) => (deps?.readConnection ?? readSapAdeConnection)(id as EnvironmentId),
    createClient: deps?.createClient ?? createSapApiClient,
    invalidateNative: (id, ref) =>
      deps?.invalidateNative
        ? deps.invalidateNative(id as EnvironmentId, ref as PullRequestRef | undefined)
        : defaultInvalidateNative(id, ref as PullRequestRef | undefined),
    readActiveWorkspaceId: (id) => readSapActiveWorkspaceId(id as EnvironmentId),
    ...(notifyErrors ? { notifyError: notifyErr } : {}),
    notifySuccess: (title, description) =>
      toastManager.add({
        type: "success",
        title,
        ...(description === undefined ? {} : { description }),
      }),
    notifyInfo: (title, description) =>
      toastManager.add({
        type: "info",
        title,
        ...(description === undefined ? {} : { description }),
      }),
  };
}

const toOp = (t: SapPrActionTarget, notifyErrors = true) => ({
  environmentId: t.environmentId,
  pr: t.pr,
  reference: t.reference,
  threadId: t.threadRef?.threadId,
  deps: toCoordDeps(t.deps, notifyErrors),
});

export const invalidateNativePullRequest = (
  environmentId: EnvironmentId,
  reference?: PullRequestRef,
  options?: { readonly force?: boolean | undefined; readonly deps?: SapPrActionDeps | undefined },
) =>
  invalidateSapPrNative(environmentId, reference, {
    force: options?.force,
    invalidateNative: (id, ref) =>
      options?.deps?.invalidateNative
        ? options.deps.invalidateNative(id as EnvironmentId, ref as PullRequestRef | undefined)
        : defaultInvalidateNative(id, ref as PullRequestRef | undefined),
  });

export const hydrateSapPrDetail = (
  environmentId: EnvironmentId,
  repository: string,
  prNumber: number,
  options?: {
    readonly workspaceId?: string | undefined;
    readonly force?: boolean | undefined;
    readonly deps?: SapPrActionDeps | undefined;
  },
) =>
  hydrateSapPrDetailCore(environmentId, repository, prNumber, {
    workspaceId: options?.workspaceId,
    force: options?.force,
    deps: toCoordDeps(options?.deps),
  });

export const hydrateWorkspaceSapPrs = (
  environmentId: EnvironmentId,
  workspaceId?: string,
  options?: { readonly force?: boolean; readonly deps?: SapPrActionDeps },
) =>
  hydrateWorkspaceSapPrsCore(environmentId, workspaceId, {
    force: options?.force,
    deps: toCoordDeps(options?.deps),
  });

export const mergeSapPr = (
  t: SapPrActionTarget & {
    readonly expectedHeadCommitOid?: string | undefined;
    readonly transport?: string | undefined;
  },
) =>
  mergeSapPrCore({
    ...toOp(t),
    expectedHeadCommitOid: t.expectedHeadCommitOid,
    transport: t.transport,
  });

export const resumeSapPrMerge = (
  t: SapPrActionTarget & { readonly fromStep?: number | undefined },
) => resumeSapPrMergeCore({ ...toOp(t), fromStep: t.fromStep });

export const acceptSapPrState = (t: SapPrActionTarget & { readonly reason?: string | undefined }) =>
  acceptSapPrStateCore({ ...toOp(t), reason: t.reason });

export const syncSapPrBaseline = (
  t: SapPrActionTarget & { readonly workspaceRoot?: string | undefined },
) => syncSapPrBaselineCore({ ...toOp(t), workspaceRoot: t.workspaceRoot });

export const reconcileSapPr = (t: SapPrActionTarget) => reconcileSapPrCore(toOp(t));
export const recheckSapPr = (t: SapPrActionTarget) => recheckSapPrCore(toOp(t));
export const rerunSapPrPostAtc = (
  t: SapPrActionTarget & { readonly variant?: string | undefined },
) => rerunSapPrPostAtcCore({ ...toOp(t, false), variant: t.variant });
export const detachSapPrDependency = (t: SapPrActionTarget) => detachSapPrDependencyCore(toOp(t));
export const rebindSapPrDependency = (
  t: SapPrActionTarget & { readonly dependsOn?: number | string | null | undefined },
) => rebindSapPrDependencyCore({ ...toOp(t), dependsOn: t.dependsOn });

export async function openSapPrAtcFinding(input: {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: string;
  readonly profileId?: string | undefined;
  readonly finding: SapAtcFinding;
  readonly threadRef?: ScopedThreadRef | null | undefined;
  readonly deps?: SapPrActionDeps | undefined;
}): Promise<void> {
  const conn = (input.deps?.readConnection ?? readSapAdeConnection)(input.environmentId);
  if (!conn) return;
  const client = (input.deps?.createClient ?? createSapApiClient)(conn);
  const context = createSapLinkDispatchContext({
    environmentId: input.environmentId,
    threadRef: input.threadRef ?? undefined,
    cwd: undefined,
  });
  await openAtcFindingSource({
    client,
    workspaceId: input.workspaceId,
    profileId: input.profileId,
    finding: input.finding,
    nav: {
      openLocalFile: (relativePath, line) => {
        if (!input.threadRef) return false;
        useRightPanelStore.getState().openFile(input.threadRef, relativePath, line);
        return true;
      },
      openObjectDefinition: (target) => {
        void dispatchSapLink(
          { kind: "object", objectType: target.type, objectName: target.name, view: "definition" },
          context,
        );
      },
    },
  });
}

function buildFixPrompt(
  pr: SapPullRequest,
  postAtc?: SapPostAtcResult,
  findings?: readonly SapAtcFinding[],
): string {
  if (postAtc) {
    const variant = postAtc.variant?.trim() || "DEFAULT";
    const tr =
      [
        pr.resolvedTransport,
        pr.transport,
        pr.mergeJob?.createdTransport,
        pr.mergeJob?.transport,
        pr.lastMergeJob?.createdTransport,
        pr.lastMergeJob?.transport,
      ]
        .map((x) => x?.trim())
        .find((x) => x && !x.startsWith("$"))
        ?.toUpperCase() ?? "Объекты публикации";
    const list = (findings ?? [])
      .map(
        (f) =>
          `- ${f.priority}, ${f.objectType} ${f.objectName}${f.line > 0 ? `:${f.line}` : ""}, ${extractAtcCheckId(f) || f.checkTitle?.trim() || "ATC"}: ${f.message}`,
      )
      .join("\n");
    return [
      `Исправь замечания ATC после публикации SAP PR #${pr.number} («${pr.title}»).`,
      `ATC: вариант ${variant}, транспорт ${tr}, DEV.`,
      ...(list ? [`Замечания ATC (${findings?.length ?? 0}):\n${list}`] : []),
      `Порядок: 1. Правки в worktree 2. sap_format 3. sap_check 4. Follow-up коммит в тот же SAP PR 5. Публикация в SAP 6. Post-ATC (${variant}) 7. ABAP Unit. ATC до публикации не вызывать.`,
    ].join("\n\n");
  }
  const reconcile = pr.reconcileReport ?? pr.lastReconcile;
  const mergeJob = pr.mergeJob ?? pr.lastMergeJob;
  const reason = reconcile?.conflictReason || reconcile?.summary || mergeJob?.errorMessage;
  const failed = visiblePrChecks(pr.checks).filter(
    (c) => c.status === "failure" || c.status === "action-required",
  );
  return [
    `Исправь проблемы публикации SAP PR #${pr.number} («${pr.title}»).`,
    ...(reason ? [`Причина: ${reason}`] : []),
    ...(failed.length > 0
      ? [
          `Упавшие проверки:\n${failed.map((c) => `- ${c.name ?? c.kind ?? "check"}${c.summary ? `: ${c.summary}` : ""}`).join("\n")}`,
        ]
      : []),
    "Подготовь исправление в этом же SAP PR, обнови коммит и проверь готовность к публикации.",
  ].join("\n\n");
}

async function resolveLinkedThreadRef(
  environmentId: EnvironmentId,
  pr: SapPullRequest,
  explicit?: ScopedThreadRef | null,
): Promise<ScopedThreadRef | null> {
  if (explicit) return explicit;
  if (pr.workspaceId) {
    const bound = readSapBoundThreadRef(pr.workspaceId);
    if (
      bound &&
      bound.environmentId === environmentId &&
      readThreadShell(bound)?.archivedAt === null
    )
      return bound;
  }
  const targetPath =
    pr.worktreePath ??
    (pr.workspaceId
      ? findSapBindingByWorkspaceId(environmentId, pr.workspaceId)?.worktreePath
      : undefined);
  if (!targetPath) return null;
  const norm = normalizeWorktreePath(targetPath);
  const { environmentThreadShells } = await import("../state/threads");
  const match = appAtomRegistry
    .get(environmentThreadShells.environmentThreadsAtom(environmentId))
    .find(
      (t) =>
        t.archivedAt === null && t.worktreePath && normalizeWorktreePath(t.worktreePath) === norm,
    );
  return match ? scopeThreadRef(environmentId, match.id) : null;
}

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
      description: "Нет прав на запуск хода агента.",
    });
    return { ok: false, reason: "forbidden" };
  }
  const shell = readThreadShell(targetRef);
  const findings = input.findings?.length
    ? input.findings
    : input.postAtc
      ? selectPostAtcActionableFindings(input.postAtc)
      : [];
  const turnInput: StartThreadTurnInput = {
    threadId: targetRef.threadId,
    message: {
      messageId: newMessageId(),
      role: "user",
      text: buildFixPrompt(input.pr, input.postAtc, findings),
      attachments: [],
    },
    ...(shell?.modelSelection === undefined ? {} : { modelSelection: shell.modelSelection }),
    runtimeMode: shell?.runtimeMode ?? "full-access",
    interactionMode: shell?.interactionMode ?? "default",
    dispatchMode: resolveSapTurnDispatchMode(shell),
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
      title: input.postAtc ? "Замечания ATC переданы агенту" : "Передано агенту",
      description: `Контекст SAP PR #${input.pr.number} отправлен в тред.`,
    });
    return { ok: true };
  } catch (error) {
    notifyErr("Не удалось отправить задачу агенту", error, "Ошибка запуска хода агента.");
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
  void dispatchSapLink(
    { kind: "transport", trkorr, tab: "transports" },
    createSapLinkDispatchContext({
      environmentId: input.environmentId,
      threadRef: input.threadRef ?? undefined,
      cwd: input.cwd,
    }),
  );
}

const SYNTHETIC_PR_RE = /^\/(.+?)\/pull\/([1-9]\d*)(?:\/.*)?$/i;
const SYNTHETIC_TR_RE = /^\/(?:[^/]+\/)*([A-Z0-9_]{4,20})\/?$/i;
const isSentinel = (ref: ScopedThreadRef | null | undefined) =>
  Boolean(
    ref &&
    (ref.environmentId === PULL_REQUESTS_PANEL_REF.environmentId ||
      ref.environmentId === ISSUES_PANEL_REF.environmentId),
  );

export function tryOpenSyntheticSapUrl(
  url: string,
  threadRef?: ScopedThreadRef | null | undefined,
): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  const host = parsed.hostname.toLowerCase();
  if (host === "sap-pr.local") {
    const m = SYNTHETIC_PR_RE.exec(parsed.pathname);
    if (m) {
      const repository = m[1]!;
      const prNumber = Number.parseInt(m[2]!, 10);
      const hostRef =
        threadRef && !isSentinel(threadRef) ? rightPanelHostRef(threadRef) : undefined;
      const projectId =
        (hostRef
          ? (readThreadShell(hostRef)?.projectId ??
            readProjects().find((p) => p.environmentId === hostRef.environmentId)?.id)
          : undefined) ?? readProjects()[0]?.id;
      const envId = hostRef?.environmentId ?? readProjects()[0]?.environmentId;
      if (projectId) {
        useRightPanelStore.getState().openPullRequest(hostRef ?? PULL_REQUESTS_PANEL_REF, {
          ...(envId ? { environmentId: envId } : {}),
          projectId,
          host: "sap-pr.local",
          repository,
          number: prNumber,
          url: url.trim(),
        });
        if (hostRef || isSentinel(threadRef)) return true;
      }
    }
    void readRegisteredSapRouter()?.navigate({
      to: "/pull-requests",
      search: readPullRequestListPreferences(),
    });
    return true;
  }
  if (host === "sap-transport.local") {
    const m = SYNTHETIC_TR_RE.exec(parsed.pathname);
    if (m) {
      const hostRef =
        threadRef && !isSentinel(threadRef) ? rightPanelHostRef(threadRef) : undefined;
      const environmentId = hostRef?.environmentId ?? readProjects()[0]?.environmentId;
      if (environmentId)
        openSapPrTransport({ environmentId, trkorr: m[1]!.toUpperCase(), threadRef: hostRef });
    }
    return true;
  }
  return false;
}
