/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import {
  createSapApiClient,
  deriveSapAgentActionEventKey,
  extractSapPrList,
  formatBugReportIssueLabel,
  localizeBugReportComponent,
  normalizeSapLandscapeEnv,
  parseSapBugReportEvent,
  selectSapPrById,
  selectSapPrByNumber,
  useSapBugReportStore,
  useSapStore,
  validateSafeIssueUrl,
  WORKTREE_COLLISION_DEDUP_WINDOW_MS,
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
import { dispatchSapActionToAgent } from "./sapChatBridge";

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

const COLLISION_DEDUP_STORAGE_PREFIX = "takt:sap:collision-dedup:";

function acquireCrossTabCollisionLease(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  eventKey: string,
  ttlMs = WORKTREE_COLLISION_DEDUP_WINDOW_MS,
): { readonly acquired: boolean; readonly storageKey: string } {
  const storageKey = `${COLLISION_DEDUP_STORAGE_PREFIX}${environmentId}:${threadId}:${eventKey}`;
  if (typeof globalThis.localStorage === "undefined") {
    return { acquired: true, storageKey };
  }
  try {
    const storage = globalThis.localStorage;
    const now = Date.now();
    const expiredKeys: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (!key || !key.startsWith(COLLISION_DEDUP_STORAGE_PREFIX)) continue;
      const raw = storage.getItem(key);
      const expiresAt = raw ? Number(raw) : Number.NaN;
      if (!Number.isFinite(expiresAt) || expiresAt <= now) {
        expiredKeys.push(key);
      }
    }
    for (const key of expiredKeys) {
      storage.removeItem(key);
    }
    const existingRaw = storage.getItem(storageKey);
    const existingExpiresAt = existingRaw ? Number(existingRaw) : Number.NaN;
    if (Number.isFinite(existingExpiresAt) && existingExpiresAt > now) {
      return { acquired: false, storageKey };
    }
    storage.setItem(storageKey, String(now + ttlMs));
    return { acquired: true, storageKey };
  } catch {
    return { acquired: true, storageKey };
  }
}

function releaseCrossTabCollisionLease(storageKey: string): void {
  if (typeof globalThis.localStorage === "undefined") return;
  try {
    globalThis.localStorage.removeItem(storageKey);
  } catch {
    // Ignore storage access failures.
  }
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
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  workspaceId: string | undefined,
): boolean {
  if (!isSapPanelOpenOnActiveRoute(router, environmentId, threadId)) return false;
  const store = useSapStore.getState();
  const resolvedWorkspaceId = workspaceId ?? store.activeWorkspaceId;
  if (!resolvedWorkspaceId) return false;
  const slice = store.byWorkspaceId[resolvedWorkspaceId];
  return (
    slice?.activeSurface === "worktree" &&
    (slice.worktreeTab === "pending" || slice.worktreeTab === "approvals")
  );
}

function openApprovalsForTarget(
  router: AnyRouter,
  environmentId: EnvironmentId,
  threadId: ThreadId | null,
  workspaceId: string | undefined,
): void {
  if (threadId !== null) {
    const threadRef = scopeThreadRef(environmentId, threadId);
    void router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId },
    });
    useRightPanelStore.getState().open(threadRef, "sap");
  }
  if (workspaceId) {
    const store = useSapStore.getState();
    store.setActiveWorkspace(workspaceId);
    store.navigateWorktreeTab(workspaceId, "pending", "");
  }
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
          agentSignal: parsed.agentSignal,
          explicit: true,
        };
        const eventKey = deriveSapAgentActionEventKey(actionEvent, "");
        const lease = acquireCrossTabCollisionLease(environmentId, targetThread.id, eventKey);
        if (lease.acquired) {
          void dispatchSapActionToAgent(
            scopeThreadRef(environmentId, targetThread.id),
            actionEvent,
            {
              workspaceId: parsed.workspaceId,
              threadShell: targetThread,
              ...(adapter.sendTurn
                ? { sendTurn: (input) => adapter.sendTurn!({ environmentId, input }) }
                : {}),
              allowComposerFallback: false,
            },
          ).then((result) => {
            if (
              result.status === "context_only" &&
              (result.reason === "dispatch_failed" ||
                result.reason === "dispatch_error" ||
                result.reason === "thread_not_ready")
            ) {
              releaseCrossTabCollisionLease(lease.storageKey);
            }
          });
        }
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
            title: "SAP ADE · Отчёт об ошибке",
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

      const sendPrActionToAgent = (actionEvent: SapAgentActionEvent) => {
        const eventKey = deriveSapAgentActionEventKey(actionEvent, "");
        const lease = acquireCrossTabCollisionLease(
          environmentId,
          targetThread.id,
          eventKey,
          30_000,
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
        const prevFailedIds = new Set(
          (previousPr?.checks ?? [])
            .filter((c) => c.status === "failure" || c.status === "action-required")
            .map((c) => c.id ?? c.kind ?? c.name ?? ""),
        );
        const newlyFailedRequired = rawPr.checks.filter(
          (c) =>
            (c.required === true || c.blocking === true) &&
            (c.status === "failure" || c.status === "action-required") &&
            !prevFailedIds.has(c.id ?? c.kind ?? c.name ?? ""),
        );
        if (newlyFailedRequired.length > 0) {
          sendPrActionToAgent({
            kind: "sap_pr_checks_failed",
            prId,
            ...(prNumber !== undefined ? { prNumber } : {}),
            failedChecks: newlyFailedRequired.map((c) => ({
              name: c.name ?? c.kind ?? "check",
              summary: c.summary ?? c.description,
            })),
            explicit: true,
          });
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
          description: `CTS перенесён в ${result.record.targetEnv === "PRD" ? "PROD" : result.record.targetEnv} (RC ${result.record.rc}).`,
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

  const onWindowFocus = () => presenter.clearPending();
  window.addEventListener("focus", onWindowFocus);
  const unsubSettings = subscribeClientSettings(syncAllEnvironments);
  const unsubEnvs = registry.subscribe(
    environmentSummaries.environmentIdsAtom,
    syncAllEnvironments,
  );
  syncAllEnvironments();

  return () => {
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
