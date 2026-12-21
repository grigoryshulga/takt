/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  createSapApiClient,
  deriveSapAgentActionEventKey,
  extractSapPrList,
  formatBugReportIssueLabel,
  formatSapAgentActionMessage,
  isLegacyAtcPrCheck,
  localizeBugReportComponent,
  normalizeSapLandscapeEnv,
  parseSapBugReportEvent,
  registerBugReportSettingsOpener,
  selectSapPrById,
  selectSapPrByNumber,
  useSapBugReportStore,
  useSapStore,
  validateSafeIssueUrl,
  type SapAgentActionEvent,
  type SapBackgroundJob,
  type SapBugReportListResult,
  type SapConnectionConfig,
  type SapJobsListResult,
  type SapPrListResult,
  type SapPrReview,
  type SapPullRequest,
} from "@sap-ade/ui";
import type { AnyRouter } from "@tanstack/react-router";
import type { AtomRegistry } from "effect/reactivity";

import { toastManager } from "../components/ui/toast";
import { getClientSettings, subscribeClientSettings } from "../hooks/useSettings";
import { useRightPanelStore } from "../rightPanelStore";
import { environmentSummaries } from "../state/presentation";
import { environmentThreadShells } from "../state/threads";
import {
  hasDesktopNotifications,
  hasNotificationSound,
  playNotificationSound,
  setNotificationBadge,
} from "../threadNotifications";
import {
  findSapBindingByWorkspaceId,
  formatSapRoute,
  normalizeWorktreePath,
  readSapBindingsSummary,
  subscribeSapBindingsSummary,
  subscribeSapEnvironmentEvents,
  type SapRawWsEvent,
} from "./sapBindingsStore";
import { handleSapStmsAutoSettleEvent, undoSapAutoSettle } from "./sapAutoSettleHost";
import {
  acquireCrossTabCollisionLease,
  dispatchSapActionToAgent,
  releaseCrossTabCollisionLease,
} from "./sapChatBridge";

export interface SapNotificationAdapter {
  readonly readConnection: (environmentId: EnvironmentId) => SapConnectionConfig | null;
  readonly isEnabled: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
  ) => boolean;
  readonly subscribeEnabled: (
    registry: AtomRegistry.AtomRegistry,
    environmentId: EnvironmentId,
    onChange: () => void,
  ) => () => void;
  readonly sendTurn?: (args: {
    readonly environmentId: EnvironmentId;
    readonly input: StartThreadTurnInput;
  }) => Promise<{ readonly _tag: "Success" | "Failure" }>;
  readonly fetchBugReports?: (
    environmentId: EnvironmentId,
    connection: SapConnectionConfig,
  ) => Promise<SapBugReportListResult>;
  readonly fetchPrs?: (
    environmentId: EnvironmentId,
    connection: SapConnectionConfig,
  ) => Promise<SapPrListResult>;
  readonly fetchJobs?: (
    environmentId: EnvironmentId,
    connection: SapConnectionConfig,
  ) => Promise<SapJobsListResult>;
}

export interface SapNotificationPayload {
  readonly environmentId: EnvironmentId;
  readonly workspaceId?: string | undefined;
  readonly threadId?: ThreadId | undefined;
  readonly worktreePath?: string | undefined;
  readonly title: string;
  readonly body: string;
  readonly tone: "info" | "success" | "warning" | "error";
  readonly kind?: "approval" | "general" | undefined;
  readonly actionLabel?: string | undefined;
}

function isOnActiveThreadRoute(
  router: AnyRouter,
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): boolean {
  if (threadId === null) return false;
  const params = (router.state.matches.at(-1)?.params ?? {}) as {
    readonly environmentId?: EnvironmentId;
    readonly threadId?: ThreadId;
  };
  return params.environmentId === environmentId && params.threadId === threadId;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function resolveThreadIdForWorkspace(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  workspaceId: string | undefined,
  worktreePath: string | undefined,
): ThreadId | null {
  const binding = workspaceId ? findSapBindingByWorkspaceId(environmentId, workspaceId) : null;
  const targetPath = worktreePath ?? binding?.worktreePath;
  if (!targetPath) return null;
  const normalizedTarget = normalizeWorktreePath(targetPath);
  const threads = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
  for (const thread of threads) {
    if (thread.worktreePath && normalizeWorktreePath(thread.worktreePath) === normalizedTarget) {
      return thread.id;
    }
  }
  return null;
}

function isApprovalNotification(input: SapNotificationPayload): boolean {
  if (input.kind === "approval") return true;
  if (input.kind === "general") return false;
  return /подтверждени|публикаци|approval/i.test(`${input.title} ${input.body}`);
}

function isSapPanelOpenOnActiveRoute(
  router: AnyRouter,
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
): boolean {
  if (threadId === null) return false;
  const params = (router.state.matches.at(-1)?.params ?? {}) as {
    readonly environmentId?: EnvironmentId;
    readonly threadId?: ThreadId;
  };
  if (params.environmentId !== environmentId || params.threadId !== threadId) return false;
  const key = scopedThreadKey(scopeThreadRef(environmentId, threadId));
  const panel = useRightPanelStore.getState().byThreadKey[key];
  return panel?.isOpen === true && panel.activeSurfaceId === "sap";
}

function isSapApprovalsOpenOnActiveRoute(
  router: AnyRouter,
  _environmentId: EnvironmentId,
  _threadId: ThreadId | null,
  _workspaceId: string | undefined,
): boolean {
  return router.state.location?.pathname === "/pull-requests";
}

function openApprovalsForTarget(
  router: AnyRouter,
  _environmentId: EnvironmentId,
  _threadId: ThreadId | null,
  workspaceId: string | undefined,
): void {
  if (workspaceId) {
    useSapStore.getState().setActiveWorkspace(workspaceId);
  }
  void router.navigate({
    to: "/pull-requests",
    search: {
      involvement: "all",
      state: "open",
      host: "sap-pr.local",
    },
  });
}

export const SAP_HYDRATE_PR_LIST_LIMIT = 100;
export const SAP_HYDRATE_JOBS_LIST_LIMIT = 100;

export function createSapNotificationPresenter(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
) {
  const pendingNotifications = new Map<string, Notification>();

  const clearPending = () => {
    for (const notification of pendingNotifications.values()) notification.close();
    pendingNotifications.clear();
    setNotificationBadge(0);
  };

  const present = (input: SapNotificationPayload): void => {
    const settings = getClientSettings();
    const { notificationMode: mode, inAppNotificationsEnabled } = settings;
    const threadId =
      input.threadId ??
      resolveThreadIdForWorkspace(
        registry,
        input.environmentId,
        input.workspaceId,
        input.worktreePath,
      );
    const focused = document.visibilityState === "visible" && document.hasFocus();

    if (focused) {
      if (input.tone === "info" || input.tone === "success") return;
      const approvalNotification = isApprovalNotification(input);
      if (input.tone !== "error" && !approvalNotification) return;
      const suppressed = approvalNotification
        ? isSapApprovalsOpenOnActiveRoute(router, input.environmentId, threadId, input.workspaceId)
        : isSapPanelOpenOnActiveRoute(router, input.environmentId, threadId);
      if (suppressed) return;
      if (!inAppNotificationsEnabled) return;
      const toastId = toastManager.add({
        title: input.title,
        description: input.body,
        type: input.tone,
        ...(threadId !== null || input.workspaceId
          ? {
              actionProps: {
                children: input.actionLabel ?? "Открыть публикацию",
                onClick: () => {
                  toastManager.close(toastId);
                  openApprovalsForTarget(router, input.environmentId, threadId, input.workspaceId);
                },
              },
            }
          : {}),
      });
      return;
    }

    if (hasNotificationSound(mode)) {
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    }

    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    ) {
      return;
    }

    const tag = `sap-ade:${input.environmentId}:${input.workspaceId ?? "global"}`;
    try {
      pendingNotifications.get(tag)?.close();
      const notification = new Notification(input.title, {
        body: input.body,
        tag,
        silent: true,
      });
      pendingNotifications.set(tag, notification);
      setNotificationBadge(pendingNotifications.size);
      notification.onclick = () => {
        notification.close();
        pendingNotifications.delete(tag);
        setNotificationBadge(pendingNotifications.size);
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        openApprovalsForTarget(router, input.environmentId, threadId, input.workspaceId);
      };
    } catch {
      // Browser rejected desktop Notification construction.
    }
  };

  return { present, clearPending };
}

export function startSapNotificationsWithAdapter(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  adapter: SapNotificationAdapter,
): () => void {
  const presenter = createSapNotificationPresenter(registry, router);
  const envWatchers = new Map<EnvironmentId, () => void>();
  const healthWatchers = new Map<EnvironmentId, () => void>();
  const knownPendingByWorkspace = new Map<string, number>();
  const notifiedFailedPrChecks = new Set<string>();

  const seedApprovalCounts = (environmentId: EnvironmentId) => {
    const summary = readSapBindingsSummary(environmentId);
    for (const item of Object.values(summary)) {
      if (!item || typeof item.workspaceId !== "string") continue;
      const key = `${environmentId}\n${item.workspaceId}`;
      const previous = knownPendingByWorkspace.get(key);
      knownPendingByWorkspace.set(key, item.pendingApprovals);
      if (previous !== undefined && item.pendingApprovals > previous) {
        presenter.present({
          environmentId,
          workspaceId: item.workspaceId,
          worktreePath: item.worktreePath,
          title: "SAP ADE · Публикация",
          body: `${item.profileLabel} (${formatSapRoute(item)}): ожидает публикаций: ${item.pendingApprovals}`,
          tone: "warning",
          kind: "approval",
        });
      }
    }
  };

  const hydrateBugReports = (environmentId: EnvironmentId, connection: SapConnectionConfig) => {
    const loader = adapter.fetchBugReports
      ? adapter.fetchBugReports(environmentId, connection)
      : createSapApiClient(connection).request("sap.bugReports.list", {});
    void loader
      .then((result) => {
        if (result && Array.isArray(result.reports)) {
          useSapBugReportStore.getState().hydrate(environmentId, result);
        }
      })
      .catch(() => {
        // Ignore when sidecar does not support bugReports.list yet or is offline.
      });
  };

  const handleWsEvent = (environmentId: EnvironmentId, event: SapRawWsEvent) => {
    if (
      event.topic === "sap.bugReport.pending" ||
      event.topic === "sap.bugReport.updated" ||
      event.topic === "sap.bugReport.submitted"
    ) {
      const parsed = parseSapBugReportEvent(event.topic, event.payload);
      if (!parsed) return;
      const record = useSapBugReportStore.getState().upsertFromEvent(environmentId, parsed);
      const envConfig = useSapBugReportStore.getState().byEnvironmentId[environmentId]?.config;

      const threads = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
      let targetThread = parsed.threadId
        ? threads.find((thread) => thread.id === parsed.threadId)
        : undefined;
      if (!targetThread && parsed.workspaceId) {
        const fallbackThreadId = resolveThreadIdForWorkspace(
          registry,
          environmentId,
          parsed.workspaceId,
          undefined,
        );
        if (fallbackThreadId !== null) {
          targetThread = threads.find((thread) => thread.id === fallbackThreadId);
        }
      }

      if (parsed.agentSignal && targetThread && targetThread.archivedAt === null) {
        const actionEvent: SapAgentActionEvent = {
          kind: "bug_report_decision",
          reportId: parsed.reportId,
          status: parsed.status,
          ...(record.draft.title ? { title: record.draft.title } : {}),
          ...(parsed.issueIid !== undefined ? { issueIid: parsed.issueIid } : {}),
          ...(parsed.issueUrl ? { issueUrl: parsed.issueUrl } : {}),
          ...(parsed.reason ? { reason: parsed.reason } : {}),
          ...(parsed.error ? { error: parsed.error } : {}),
          ...(parsed.updatedAt ? { updatedAt: parsed.updatedAt } : {}),
          agentSignal: parsed.agentSignal,
          explicit: true,
        };
        void dispatchSapActionToAgent(scopeThreadRef(environmentId, targetThread.id), actionEvent, {
          workspaceId: parsed.workspaceId,
          threadShell: targetThread,
          ...(adapter.sendTurn
            ? { sendTurn: (input) => adapter.sendTurn!({ environmentId, input }) }
            : {}),
          allowComposerFallback: false,
        });
      }

      if (event.topic === "sap.bugReport.submitted" && parsed.mode === "auto") {
        const settings = getClientSettings();
        if (settings.inAppNotificationsEnabled) {
          const safeUrl = validateSafeIssueUrl(record.issueUrl);
          const issueLabel = formatBugReportIssueLabel(
            record.issueIid,
            envConfig?.gitlabProject,
            safeUrl,
          );
          const componentLabel = localizeBugReportComponent(record.draft.component);
          const description = record.draft.title
            ? `${componentLabel}, ${record.draft.title}`
            : componentLabel;
          const toastId = toastManager.add({
            type: "success",
            title: "Отчёт об ошибке отправлен автоматически",
            description,
            actionProps: {
              children: "Настройки",
              onClick: () => {
                toastManager.close(toastId);
                void router.navigate({ to: "/settings/sap/reporting" });
              },
            },
            data: {
              actionLayout: "stacked-end",
              actionVariant: "outline",
              ...(safeUrl
                ? {
                    secondaryActionProps: {
                      children: `${issueLabel} ↗`,
                      className:
                        "border-emerald-600/30 bg-emerald-600/10 font-mono text-emerald-700 hover:bg-emerald-600/18 dark:border-emerald-400/30 dark:bg-emerald-400/12 dark:text-emerald-300 dark:hover:bg-emerald-400/20",
                      onClick: () => {
                        toastManager.close(toastId);
                        window.open(safeUrl, "_blank", "noopener,noreferrer");
                      },
                    },
                    secondaryActionVariant: "outline",
                  }
                : {}),
            },
          });
        }
        return;
      }

      if (event.topic === "sap.bugReport.pending" && parsed.mode === "consent") {
        const targetThreadId = targetThread?.id ?? null;
        const focused =
          typeof document !== "undefined" &&
          document.visibilityState === "visible" &&
          document.hasFocus();
        const alreadyViewingThread =
          focused && isOnActiveThreadRoute(router, environmentId, targetThreadId);
        if (!alreadyViewingThread) {
          presenter.present({
            environmentId,
            workspaceId: parsed.workspaceId,
            ...(targetThreadId ? { threadId: targetThreadId } : {}),
            title: "Отчёт об ошибке SAP ADE",
            body: record.draft.title || "Ожидает подтверждения отправки отчёта об ошибке",
            tone: "warning",
            kind: "approval",
            actionLabel: "Открыть отчёт",
          });
        }
      }
      return;
    }

    if (event.topic === "sap.settings.changed") {
      const connection = adapter.readConnection(environmentId);
      if (connection) {
        hydrateBugReports(environmentId, connection);
      }
      return;
    }

    if (event.topic === "sap.ws.ready") {
      if (event.payload.reconnected === true || !hydratedPrEnvs.has(environmentId)) {
        const connection = adapter.readConnection(environmentId);
        if (connection) {
          hydratePrsAndJobs(environmentId, connection);
        }
      }
      return;
    }

    if (event.topic === "sap.job.changed") {
      const rawJob = event.payload.job;
      if (rawJob && typeof rawJob === "object" && !Array.isArray(rawJob)) {
        const job = rawJob as SapBackgroundJob;
        if (typeof job.id === "string" && job.id.length > 0) {
          useSapStore.getState().applyJobEvent({
            job,
            workspaceId: asString(event.payload.workspaceId) ?? job.workspaceId,
            prId: asString(event.payload.prId) ?? job.prId,
            prNumber: asNumber(event.payload.prNumber) ?? job.prNumber,
          });
        }
      }
      return;
    }

    if (event.topic === "sap.pr.mergeProgress") {
      const jobId = asString(event.payload.jobId);
      const prId = asString(event.payload.prId);
      const state = asString(event.payload.state);
      const progress = event.payload.progress;
      if (
        jobId &&
        prId &&
        state &&
        progress &&
        typeof progress === "object" &&
        !Array.isArray(progress)
      ) {
        const record = progress as Record<string, unknown>;
        useSapStore.getState().applyMergeProgressEvent({
          jobId,
          prId,
          prNumber: asNumber(event.payload.prNumber),
          workspaceId: asString(event.payload.workspaceId),
          state: state as SapBackgroundJob["state"],
          progress: {
            phase: asString(record.phase) ?? "executing",
            completedSteps: asNumber(record.completedSteps) ?? 0,
            totalSteps: asNumber(record.totalSteps) ?? 0,
            label: asString(record.label) ?? "",
            pct: asNumber(record.pct) ?? 0,
            ...(Array.isArray(record.stepStates)
              ? {
                  stepStates: record.stepStates.filter(
                    (item): item is string => typeof item === "string",
                  ),
                }
              : {}),
          },
        });
      }
      return;
    }

    if (event.topic === "sap.pr.changed") {
      const rawPr =
        event.payload.pr && typeof event.payload.pr === "object" && !Array.isArray(event.payload.pr)
          ? (event.payload.pr as SapPullRequest)
          : undefined;
      const prId = asString(event.payload.prId) ?? rawPr?.id;
      if (!prId) return;
      const prNumber = asNumber(event.payload.prNumber) ?? rawPr?.number;
      const workspaceId = asString(event.payload.workspaceId) ?? rawPr?.workspaceId;
      const nextState = (asString(event.payload.state) ?? rawPr?.state) as
        | SapPullRequest["state"]
        | undefined;
      const reason = asString(event.payload.reason);

      const storeBefore = useSapStore.getState();
      const previousPr = selectSapPrById(storeBefore, prId);
      const explicitStateField = asString(event.payload.state);

      useSapStore.getState().applyPrEvent({
        prId,
        ...(rawPr ? { pr: rawPr } : {}),
        ...(prNumber !== undefined ? { prNumber } : {}),
        ...(workspaceId ? { workspaceId } : {}),
        ...(nextState ? { state: nextState } : {}),
        ...(reason ? { reason } : {}),
      });

      const resolvedWorkspaceId = workspaceId ?? previousPr?.workspaceId;
      const worktreePath = rawPr?.worktreePath ?? previousPr?.worktreePath;
      const targetThreadId = resolveThreadIdForWorkspace(
        registry,
        environmentId,
        resolvedWorkspaceId,
        worktreePath,
      );
      if (targetThreadId === null) return;
      const threads = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
      const targetThread = threads.find((thread) => thread.id === targetThreadId);
      if (!targetThread || targetThread.archivedAt !== null) return;

      const sendPrActionToAgent = (actionEvent: SapAgentActionEvent, onRollback?: () => void) => {
        const renderedText = formatSapAgentActionMessage(actionEvent).trim();
        if (!renderedText) {
          onRollback?.();
          return;
        }
        const eventKey = deriveSapAgentActionEventKey(actionEvent, renderedText);
        const leaseTtlMs =
          actionEvent.kind === "sap_pr_checks_failed" && actionEvent.commitId?.trim()
            ? 60 * 60_000
            : 30_000;
        const lease = acquireCrossTabCollisionLease(
          environmentId,
          targetThread.id,
          eventKey,
          leaseTtlMs,
        );
        if (!lease.acquired) return;
        void dispatchSapActionToAgent(scopeThreadRef(environmentId, targetThread.id), actionEvent, {
          ...(resolvedWorkspaceId ? { workspaceId: resolvedWorkspaceId } : {}),
          threadShell: targetThread,
          ...(adapter.sendTurn
            ? { sendTurn: (input) => adapter.sendTurn!({ environmentId, input }) }
            : {}),
          allowComposerFallback: false,
        }).then((result) => {
          if (
            result.status === "context_only" &&
            (result.reason === "dispatch_failed" ||
              result.reason === "dispatch_error" ||
              result.reason === "thread_not_ready")
          ) {
            releaseCrossTabCollisionLease(lease.storageKey);
            onRollback?.();
          }
        });
      };

      if (
        (nextState === "merged" || nextState === "needs_attention" || nextState === "closed") &&
        ((previousPr !== null && previousPr.state !== nextState) ||
          (previousPr === null && explicitStateField !== undefined))
      ) {
        sendPrActionToAgent({
          kind: "sap_pr_state_changed",
          prId,
          ...(prNumber !== undefined ? { prNumber } : {}),
          state: nextState,
          title: rawPr?.title ?? previousPr?.title,
          transport: rawPr?.resolvedTransport ?? rawPr?.transport ?? previousPr?.resolvedTransport,
          reason:
            reason ??
            rawPr?.reconcileReport?.conflictReason ??
            rawPr?.lastReconcile?.conflictReason ??
            rawPr?.mergeJob?.errorMessage,
          explicit: true,
        });
      }

      if (previousPr !== null && rawPr?.checks && rawPr.checks.length > 0) {
        const checkFailureKey = (check: {
          readonly id?: string | undefined;
          readonly kind?: string | undefined;
          readonly name?: string | undefined;
        }) =>
          (asString(check.kind) ?? asString(check.name) ?? asString(check.id) ?? "").toLowerCase();
        const fallbackCommitId = (pr: SapPullRequest) =>
          asString(pr.headCommitOid) ??
          (Array.isArray(pr.commits) ? asString(pr.commits.at(-1)?.oid) : undefined);
        const prevCommitFallback = fallbackCommitId(previousPr);
        const nextCommitFallback = fallbackCommitId(rawPr);
        const prevFailedKeys = new Set(
          (previousPr.checks ?? [])
            .filter((c) => c.status === "failure" || c.status === "action-required")
            .map((c) => {
              const key = checkFailureKey(c);
              if (!key) return "";
              const commitId = asString(c.commitOid) ?? prevCommitFallback ?? "";
              return `${commitId}\n${key}`;
            })
            .filter(Boolean),
        );
        const failedByCommit = new Map<
          string,
          {
            readonly commitId: string | undefined;
            readonly keys: string[];
            readonly checks: Array<{
              readonly name: string;
              readonly summary?: string | undefined;
            }>;
          }
        >();
        for (const c of rawPr.checks) {
          if (
            isLegacyAtcPrCheck(c) ||
            !(c.required === true || c.blocking === true) ||
            !(c.status === "failure" || c.status === "action-required")
          ) {
            continue;
          }
          const checkKey = checkFailureKey(c);
          if (!checkKey) continue;
          const commitId = asString(c.commitOid) ?? nextCommitFallback;
          if (prevFailedKeys.has(`${commitId ?? ""}\n${checkKey}`)) continue;
          const notifiedKey = `${environmentId}\n${targetThread.id}\n${prId}\n${commitId ?? ""}\n${checkKey}`;
          if (notifiedFailedPrChecks.has(notifiedKey)) continue;
          notifiedFailedPrChecks.add(notifiedKey);
          const groupKey = commitId ?? "";
          let group = failedByCommit.get(groupKey);
          if (!group) {
            group = { commitId, keys: [], checks: [] };
            failedByCommit.set(groupKey, group);
          }
          group.keys.push(notifiedKey);
          group.checks.push({
            name: checkKey,
            summary: c.summary ?? c.description,
          });
        }
        for (const group of failedByCommit.values()) {
          if (group.checks.length === 0) continue;
          sendPrActionToAgent(
            {
              kind: "sap_pr_checks_failed",
              prId,
              ...(prNumber !== undefined ? { prNumber } : {}),
              ...(group.commitId ? { commitId: group.commitId } : {}),
              failedChecks: group.checks,
              explicit: true,
            },
            () => {
              for (const notifiedKey of group.keys) {
                notifiedFailedPrChecks.delete(notifiedKey);
              }
            },
          );
        }
      }
      return;
    }

    if (event.topic === "sap.pr.reviewSubmitted") {
      const prId = asString(event.payload.prId);
      const rawReview = event.payload.review;
      if (!prId || !rawReview || typeof rawReview !== "object" || Array.isArray(rawReview)) {
        return;
      }
      const review = rawReview as SapPrReview;
      const prNumber = asNumber(event.payload.prNumber);
      const storedPr =
        selectSapPrById(useSapStore.getState(), prId) ??
        (prNumber !== undefined && asString(event.payload.workspaceId)
          ? selectSapPrByNumber(useSapStore.getState(), prNumber, {
              workspaceId: asString(event.payload.workspaceId),
            })
          : null);
      const workspaceId = asString(event.payload.workspaceId) ?? storedPr?.workspaceId;
      const targetThreadId = resolveThreadIdForWorkspace(
        registry,
        environmentId,
        workspaceId,
        storedPr?.worktreePath,
      );
      if (targetThreadId === null) return;
      const threads = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
      const targetThread = threads.find((thread) => thread.id === targetThreadId);
      if (!targetThread || targetThread.archivedAt !== null) return;

      const actionEvent: SapAgentActionEvent = {
        kind: "sap_pr_review_submitted",
        prId,
        ...(prNumber !== undefined ? { prNumber } : storedPr ? { prNumber: storedPr.number } : {}),
        verdict: review.verdict,
        ...(review.body ? { body: review.body } : {}),
        ...(review.id ? { reviewId: review.id } : {}),
        ...(review.comments && review.comments.length > 0
          ? {
              inlineComments: review.comments.map((item) => ({
                path: item.path,
                line: item.line,
                body: item.body,
              })),
            }
          : {}),
        explicit: true,
      };
      const eventKey = deriveSapAgentActionEventKey(actionEvent, "");
      const lease = acquireCrossTabCollisionLease(environmentId, targetThread.id, eventKey, 30_000);
      if (!lease.acquired) return;
      void dispatchSapActionToAgent(scopeThreadRef(environmentId, targetThread.id), actionEvent, {
        ...(workspaceId ? { workspaceId } : {}),
        threadShell: targetThread,
        ...(adapter.sendTurn
          ? { sendTurn: (input) => adapter.sendTurn!({ environmentId, input }) }
          : {}),
        allowComposerFallback: false,
      }).then((result) => {
        if (
          result.status === "context_only" &&
          (result.reason === "dispatch_failed" ||
            result.reason === "dispatch_error" ||
            result.reason === "thread_not_ready")
        ) {
          releaseCrossTabCollisionLease(lease.storageKey);
        }
      });
      return;
    }

    if (event.topic === "sap.collision.ownershipChanged") {
      const transition = event.payload.transition;
      const severity = event.payload.severity;
      const reason = event.payload.reason;
      const workspaceId = asString(event.payload.workspaceId);
      const objectKey = asString(event.payload.objectKey);
      const objectType = asString(event.payload.objectType);
      const objectName = asString(event.payload.objectName);
      const agentSignal = asString(event.payload.agentSignal);
      if (
        (transition !== "claimed" && transition !== "released") ||
        (severity !== "error" && severity !== "warning" && severity !== "none") ||
        (reason !== "batch_prepared" && reason !== "published" && reason !== "cancelled") ||
        !workspaceId ||
        !objectKey ||
        !objectType ||
        !objectName ||
        !agentSignal
      ) {
        return;
      }
      const threads = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
      const requestedThreadId = asString(event.payload.targetThreadId);
      let targetThread = requestedThreadId
        ? threads.find((thread) => thread.id === requestedThreadId)
        : undefined;
      if (!targetThread) {
        const fallbackThreadId = resolveThreadIdForWorkspace(
          registry,
          environmentId,
          workspaceId,
          undefined,
        );
        if (fallbackThreadId !== null) {
          targetThread = threads.find((thread) => thread.id === fallbackThreadId);
        }
      }
      if (!targetThread || targetThread.archivedAt !== null) return;

      const methods = Array.isArray(event.payload.methods)
        ? event.payload.methods.filter(
            (item): item is string => typeof item === "string" && item.trim().length > 0,
          )
        : undefined;
      const ownerThreadId = asString(event.payload.ownerThreadId);
      const ownerWorkspaceId = asString(event.payload.ownerWorkspaceId);
      const ownerWorktreePath = asString(event.payload.ownerWorktreePath);
      const ownerBatchId = asString(event.payload.ownerBatchId);
      const ownerDisplayRef = asString(event.payload.ownerDisplayRef);
      const ownerBranch = asString(event.payload.ownerBranch);
      const ownerName = asString(event.payload.ownerName);
      const binding = findSapBindingByWorkspaceId(environmentId, workspaceId);
      const environment = normalizeSapLandscapeEnv(binding?.environmentTone ?? binding?.systemId);

      const actionEvent: SapAgentActionEvent = {
        kind: "worktree_collision_ownership",
        transition,
        severity,
        reason,
        objectKey,
        objectType,
        objectName,
        ...(methods && methods.length > 0 ? { methods } : {}),
        ...(ownerThreadId ? { ownerThreadId } : {}),
        ...(ownerWorkspaceId ? { ownerWorkspaceId } : {}),
        ...(ownerWorktreePath ? { ownerWorktreePath } : {}),
        ...(ownerBatchId ? { ownerBatchId } : {}),
        ...(ownerDisplayRef ? { ownerDisplayRef } : {}),
        ...(ownerBranch ? { ownerBranch } : {}),
        ...(ownerName ? { ownerName } : {}),
        agentSignal,
        ...(environment ? { environment } : {}),
        explicit: true,
      };
      const eventKey = deriveSapAgentActionEventKey(actionEvent, "");
      const lease = acquireCrossTabCollisionLease(environmentId, targetThread.id, eventKey);
      if (!lease.acquired) return;

      void dispatchSapActionToAgent(scopeThreadRef(environmentId, targetThread.id), actionEvent, {
        workspaceId,
        threadShell: targetThread,
        ...(adapter.sendTurn
          ? { sendTurn: (input) => adapter.sendTurn!({ environmentId, input }) }
          : {}),
        allowComposerFallback: false,
      }).then((result) => {
        if (
          result.status === "context_only" &&
          (result.reason === "dispatch_failed" ||
            result.reason === "dispatch_error" ||
            result.reason === "thread_not_ready")
        ) {
          releaseCrossTabCollisionLease(lease.storageKey);
        }
      });
      return;
    }

    if (event.topic === "sap.notification") {
      const body = asString(event.payload.message) ?? asString(event.payload.body);
      if (!body) return;
      const title = asString(event.payload.title) ?? "SAP ADE";
      const workspaceId = asString(event.payload.workspaceId);
      const worktreePath = asString(event.payload.worktreePath);
      const rawTone = event.payload.tone;
      const tone =
        rawTone === "info" || rawTone === "success" || rawTone === "warning" || rawTone === "error"
          ? rawTone
          : "info";
      presenter.present({ environmentId, workspaceId, worktreePath, title, body, tone });
      return;
    }

    if (event.topic === "sap.stms.updated") {
      const workspaceId = asString(event.payload.workspaceId);
      const rawRoute = Array.isArray(event.payload.route) ? event.payload.route : null;
      if (!workspaceId || !rawRoute) return;
      const binding = findSapBindingByWorkspaceId(environmentId, workspaceId);
      const targetPath = binding?.worktreePath;
      if (!targetPath) return;
      const normalizedTarget = normalizeWorktreePath(targetPath);
      const threads = registry.get(environmentThreadShells.environmentThreadsAtom(environmentId));
      const matchingThreads = threads.filter(
        (thread) =>
          thread.worktreePath !== null &&
          normalizeWorktreePath(thread.worktreePath) === normalizedTarget,
      );
      if (matchingThreads.length === 0) return;
      const slice = useSapStore.getState().byWorkspaceId[workspaceId];
      const pendingApprovals = Math.max(
        binding.pendingApprovals ?? 0,
        slice?.reportedPendingApprovals ?? 0,
        slice?.unresolvedPlans.length ?? 0,
      );
      const dirtyWorktree = (slice?.newFileCount ?? 0) > 0 || event.payload.dirtyWorktree === true;
      const route = rawRoute
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const record = item as Record<string, unknown>;
          const rawEnv = typeof record.env === "string" ? record.env.toUpperCase() : "";
          const env =
            rawEnv === "DEV" || rawEnv === "TEST" || rawEnv === "PRD"
              ? (rawEnv as "DEV" | "TEST" | "PRD")
              : rawEnv === "PROD"
                ? ("PRD" as const)
                : null;
          if (!env) return null;
          const rc = typeof record.rc === "number" && Number.isFinite(record.rc) ? record.rc : null;
          const importedAt = typeof record.importedAt === "string" ? record.importedAt : null;
          const rawState = typeof record.state === "string" ? record.state : "";
          const state: "ok" | "warning" | "error" | "pending" =
            rawState === "ok" ||
            rawState === "warning" ||
            rawState === "error" ||
            rawState === "pending"
              ? rawState
              : rc === null
                ? "pending"
                : rc === 0
                  ? "ok"
                  : rc <= 4
                    ? "warning"
                    : "error";
          return { env, state, rc, importedAt };
        })
        .filter((stage): stage is NonNullable<typeof stage> => stage !== null);
      if (route.length === 0) return;
      void handleSapStmsAutoSettleEvent({
        threads: matchingThreads.map((thread) => ({
          threadId: thread.id,
          agentState:
            thread.status === "running"
              ? "running"
              : thread.status === "starting" ||
                  thread.status === "preparing" ||
                  thread.status === "queued"
                ? "starting"
                : "idle",
          pendingApprovals,
          dirtyWorktree,
          worktreePath: thread.worktreePath,
          status: thread.archivedAt !== null ? "archived" : "open",
        })),
        route,
        apply: () => {},
      }).then((result) => {
        if (!result.executed) return;
        const undoToken = result.record.token;
        const toastId = toastManager.add({
          type: "info",
          title: "SAP ADE · Автозавершение ветки",
          description: `CTS перенесён в ${result.record.targetEnv} (RC ${result.record.rc}).`,
          actionProps: {
            children: "Отменить",
            onClick: () => {
              toastManager.close(toastId);
              void undoSapAutoSettle(undoToken, () => {});
            },
          },
        });
      });
      return;
    }

    if (event.topic === "sap.agent.changed" || event.topic === "sap.status.changed") {
      const workspaceId = asString(event.payload.workspaceId);
      const nextCount = asNumber(event.payload.pendingApprovals);
      if (!workspaceId || nextCount === undefined) return;
      const key = `${environmentId}\n${workspaceId}`;
      const previous = knownPendingByWorkspace.get(key) ?? 0;
      knownPendingByWorkspace.set(key, nextCount);
      if (nextCount > previous) {
        const binding = findSapBindingByWorkspaceId(environmentId, workspaceId);
        const label = binding ? `${binding.profileLabel} (${formatSapRoute(binding)})` : "SAP";
        presenter.present({
          environmentId,
          workspaceId,
          worktreePath: binding?.worktreePath,
          title: "SAP ADE · Публикация",
          body: `${label}: ожидает публикаций: ${nextCount}`,
          tone: "warning",
          kind: "approval",
        });
      }
    }
  };

  const hydratedPrEnvs = new Set<EnvironmentId>();

  const hydratePrsAndJobs = (environmentId: EnvironmentId, connection: SapConnectionConfig) => {
    const fetchPrs =
      adapter.fetchPrs ??
      ((_envId: EnvironmentId, conn: SapConnectionConfig) =>
        createSapApiClient(conn).request("sap.pr.list", {
          includeClosed: true,
          limit: SAP_HYDRATE_PR_LIST_LIMIT,
        }));
    const fetchJobs =
      adapter.fetchJobs ??
      ((_envId: EnvironmentId, conn: SapConnectionConfig) =>
        createSapApiClient(conn).request("sap.jobs.list", {
          includeFinished: true,
          limit: SAP_HYDRATE_JOBS_LIST_LIMIT,
        }));

    void Promise.all([fetchPrs(environmentId, connection), fetchJobs(environmentId, connection)])
      .then(([prsRes, jobsRes]) => {
        hydratedPrEnvs.add(environmentId);
        const prs = extractSapPrList(prsRes);
        if (prs.length > 0) {
          useSapStore.getState().hydratePrs(prs);
        }
        if (Array.isArray(jobsRes?.jobs) && jobsRes.jobs.length > 0) {
          useSapStore.getState().hydrateJobs(jobsRes.jobs);
        }
      })
      .catch(() => {
        // Best-effort startup/reconnect hydration; retried on WS ready.
      });
  };

  const syncEnvironmentWatcher = (environmentId: EnvironmentId) => {
    const enabled = adapter.isEnabled(registry, environmentId);
    const connection = enabled ? adapter.readConnection(environmentId) : null;
    if (!enabled || !connection) {
      envWatchers.get(environmentId)?.();
      envWatchers.delete(environmentId);
      return;
    }
    if (envWatchers.has(environmentId)) return;
    hydrateBugReports(environmentId, connection);
    hydratePrsAndJobs(environmentId, connection);
    const unsubEvents = subscribeSapEnvironmentEvents(environmentId, connection, (event) =>
      handleWsEvent(environmentId, event),
    );
    const unsubSummary = subscribeSapBindingsSummary(environmentId, connection, () =>
      seedApprovalCounts(environmentId),
    );
    envWatchers.set(environmentId, () => {
      unsubEvents();
      unsubSummary();
    });
  };

  const syncAllEnvironments = () => {
    const envIds = registry.get(environmentSummaries.environmentIdsAtom);
    const activeSet = new Set(envIds);

    for (const [envId, stop] of healthWatchers) {
      if (activeSet.has(envId)) continue;
      stop();
      healthWatchers.delete(envId);
      envWatchers.get(envId)?.();
      envWatchers.delete(envId);
      useSapBugReportStore.getState().clearEnvironment(envId);
    }

    for (const envId of envIds) {
      if (!healthWatchers.has(envId)) {
        healthWatchers.set(
          envId,
          adapter.subscribeEnabled(registry, envId, () => syncEnvironmentWatcher(envId)),
        );
      }
      syncEnvironmentWatcher(envId);
    }
  };

  const unregisterBugReportSettingsOpener = registerBugReportSettingsOpener(() => {
    void router.navigate({ to: "/settings/sap/reporting" });
  });
  const onWindowFocus = () => presenter.clearPending();
  window.addEventListener("focus", onWindowFocus);
  const unsubSettings = subscribeClientSettings(syncAllEnvironments);
  const unsubEnvs = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    syncAllEnvironments,
  );
  syncAllEnvironments();

  return () => {
    unregisterBugReportSettingsOpener();
    window.removeEventListener("focus", onWindowFocus);
    unsubSettings();
    unsubEnvs();
    for (const stop of healthWatchers.values()) stop();
    healthWatchers.clear();
    for (const stop of envWatchers.values()) stop();
    envWatchers.clear();
    presenter.clearPending();
  };
}
