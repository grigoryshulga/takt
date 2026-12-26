/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import {
  createSapApiClient,
  extractSapPrList,
  type SapConnectionConfig,
} from "@sap-ade/ui/api-client";
import {
  formatBugReportIssueLabel,
  localizeBugReportComponent,
  validateSafeIssueUrl,
} from "@sap-ade/ui/bug-report-model";
import {
  parseSapBugReportEvent,
  registerBugReportSettingsOpener,
  useSapBugReportStore,
} from "@sap-ade/ui/bug-report-store";
import type {
  SapBackgroundJob,
  SapBugReportListResult,
  SapJobsListResult,
  SapPrListResult,
  SapPullRequest,
} from "@sap-ade/ui/rpc-types";
import { useSapStore } from "@sap-ade/ui/store";
import type { AnyRouter } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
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
import { handleSapStmsAutoSettleEvent, undoSapAutoSettle } from "./sapAutoSettleHost";
import {
  findSapBindingByWorkspaceId,
  formatSapRoute,
  normalizeWorktreePath,
  readSapBindingsSummary,
  subscribeSapBindingsSummary,
  subscribeSapEnvironmentEvents,
  type SapRawWsEvent,
} from "./sapBindingsStore";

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
  readonly fetchBugReports?: (
    envId: EnvironmentId,
    conn: SapConnectionConfig,
  ) => Promise<SapBugReportListResult>;
  readonly fetchPrs?: (envId: EnvironmentId, conn: SapConnectionConfig) => Promise<SapPrListResult>;
  readonly fetchJobs?: (
    envId: EnvironmentId,
    conn: SapConnectionConfig,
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

export const SAP_HYDRATE_PR_LIST_LIMIT = 100;
export const SAP_HYDRATE_JOBS_LIST_LIMIT = 100;

const asStr = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const asNum = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function activeRouteParams(router: AnyRouter): {
  readonly environmentId?: EnvironmentId;
  readonly threadId?: ThreadId;
} {
  return (router.state.matches.at(-1)?.params ?? {}) as {
    environmentId?: EnvironmentId;
    threadId?: ThreadId;
  };
}

function resolveThreadIdForWorkspace(
  registry: AtomRegistry.AtomRegistry,
  environmentId: EnvironmentId,
  workspaceId: string | undefined,
  worktreePath: string | undefined,
): ThreadId | null {
  const targetPath =
    worktreePath ??
    (workspaceId
      ? findSapBindingByWorkspaceId(environmentId, workspaceId)?.worktreePath
      : undefined);
  if (!targetPath) return null;
  const norm = normalizeWorktreePath(targetPath);
  return (
    registry
      .get(environmentThreadShells.environmentThreadsAtom(environmentId))
      .find((t) => t.worktreePath && normalizeWorktreePath(t.worktreePath) === norm)?.id ?? null
  );
}

function openApprovals(router: AnyRouter, workspaceId?: string) {
  if (workspaceId) useSapStore.getState().setActiveWorkspace(workspaceId);
  void router.navigate({
    to: "/pull-requests",
    search: { involvement: "all", state: "open", host: "sap-pr.local" },
  });
}

export function createSapNotificationPresenter(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
) {
  const pending = new Map<string, Notification>();
  const clearPending = () => {
    for (const n of pending.values()) n.close();
    pending.clear();
    setNotificationBadge(0);
  };

  const present = (input: SapNotificationPayload): void => {
    const { notificationMode: mode, inAppNotificationsEnabled } = getClientSettings();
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
      const isApproval =
        input.kind === "approval" ||
        (input.kind !== "general" &&
          /подтверждени|публикаци|approval/i.test(`${input.title} ${input.body}`));
      if ((input.tone !== "error" && !isApproval) || !inAppNotificationsEnabled) return;
      const params = activeRouteParams(router);
      const onRoute =
        threadId !== null &&
        params.environmentId === input.environmentId &&
        params.threadId === threadId;
      const panel = threadId
        ? useRightPanelStore.getState().byThreadKey[
            scopedThreadKey(scopeThreadRef(input.environmentId, threadId))
          ]
        : undefined;
      if (
        isApproval
          ? router.state.location?.pathname === "/pull-requests"
          : onRoute && panel?.isOpen && panel.activeSurfaceId === "sap"
      )
        return;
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
                  openApprovals(router, input.workspaceId);
                },
              },
            }
          : {}),
      });
      return;
    }

    if (hasNotificationSound(mode))
      void playNotificationSound("input", () =>
        hasNotificationSound(getClientSettings().notificationMode),
      );
    if (
      !hasDesktopNotifications(mode) ||
      typeof Notification === "undefined" ||
      Notification.permission !== "granted"
    )
      return;

    const tag = `sap-ade:${input.environmentId}:${input.workspaceId ?? "global"}`;
    try {
      pending.get(tag)?.close();
      const notification = new Notification(input.title, { body: input.body, tag, silent: true });
      pending.set(tag, notification);
      setNotificationBadge(pending.size);
      notification.onclick = () => {
        notification.close();
        pending.delete(tag);
        setNotificationBadge(pending.size);
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
        openApprovals(router, input.workspaceId);
      };
    } catch {
      // Desktop Notification rejected by browser.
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
  const knownPending = new Map<string, number>();
  const hydratedPrEnvs = new Set<EnvironmentId>();

  const notifyPendingIncrease = (
    environmentId: EnvironmentId,
    workspaceId: string,
    next: number,
    label: string,
    worktreePath?: string,
  ) => {
    const key = `${environmentId}\n${workspaceId}`;
    const prev = knownPending.get(key);
    knownPending.set(key, next);
    if (prev !== undefined && next > prev) {
      presenter.present({
        environmentId,
        workspaceId,
        worktreePath,
        title: "SAP ADE · Публикация",
        body: `${label}: ожидает публикаций: ${next}`,
        tone: "warning",
        kind: "approval",
      });
    }
  };

  const hydrateBugReports = (envId: EnvironmentId, conn: SapConnectionConfig) => {
    void (
      adapter.fetchBugReports
        ? adapter.fetchBugReports(envId, conn)
        : createSapApiClient(conn).request("sap.bugReports.list", {})
    )
      .then((res) => {
        if (res && Array.isArray(res.reports)) useSapBugReportStore.getState().hydrate(envId, res);
      })
      .catch(() => undefined);
  };

  const hydratePrsAndJobs = (envId: EnvironmentId, conn: SapConnectionConfig) => {
    const fetchPrs =
      adapter.fetchPrs ??
      ((_, c) =>
        createSapApiClient(c).request("sap.pr.list", {
          includeClosed: true,
          limit: SAP_HYDRATE_PR_LIST_LIMIT,
        }));
    const fetchJobs =
      adapter.fetchJobs ??
      ((_, c) =>
        createSapApiClient(c).request("sap.jobs.list", {
          includeFinished: true,
          limit: SAP_HYDRATE_JOBS_LIST_LIMIT,
        }));
    void Promise.all([fetchPrs(envId, conn), fetchJobs(envId, conn)])
      .then(([prsRes, jobsRes]) => {
        hydratedPrEnvs.add(envId);
        const prs = extractSapPrList(prsRes);
        if (prs.length > 0) useSapStore.getState().hydratePrs(prs, { environmentId: envId });
        if (Array.isArray(jobsRes?.jobs) && jobsRes.jobs.length > 0)
          useSapStore.getState().hydrateJobs(jobsRes.jobs, { environmentId: envId });
      })
      .catch(() => undefined);
  };

  const handleWsEvent = (environmentId: EnvironmentId, event: SapRawWsEvent) => {
    const p = event.payload;
    if (
      event.topic === "sap.bugReport.pending" ||
      event.topic === "sap.bugReport.updated" ||
      event.topic === "sap.bugReport.submitted"
    ) {
      const parsed = parseSapBugReportEvent(event.topic, p);
      if (!parsed) return;
      const record = useSapBugReportStore.getState().upsertFromEvent(environmentId, parsed);
      const envConfig = useSapBugReportStore.getState().byEnvironmentId[environmentId]?.config;
      if (
        event.topic === "sap.bugReport.submitted" &&
        parsed.mode === "auto" &&
        getClientSettings().inAppNotificationsEnabled
      ) {
        const safeUrl = validateSafeIssueUrl(record.issueUrl);
        const issueLabel = formatBugReportIssueLabel(
          record.issueIid,
          envConfig?.gitlabProject,
          safeUrl,
        );
        const componentLabel = localizeBugReportComponent(record.draft.component);
        const toastId = toastManager.add({
          type: "success",
          title: "Отчёт об ошибке отправлен автоматически",
          description: record.draft.title
            ? `${componentLabel}, ${record.draft.title}`
            : componentLabel,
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
        return;
      }
      if (event.topic === "sap.bugReport.pending" && parsed.mode === "consent") {
        const tid =
          parsed.threadId ??
          (parsed.workspaceId
            ? resolveThreadIdForWorkspace(registry, environmentId, parsed.workspaceId, undefined)
            : null);
        const params = activeRouteParams(router);
        const focused =
          typeof document !== "undefined" &&
          document.visibilityState === "visible" &&
          document.hasFocus();
        if (!(
          focused &&
          tid !== null &&
          params.environmentId === environmentId &&
          params.threadId === tid
        )) {
          presenter.present({
            environmentId,
            workspaceId: parsed.workspaceId,
            ...(tid ? { threadId: tid as ThreadId } : {}),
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
      const conn = adapter.readConnection(environmentId);
      if (conn) hydrateBugReports(environmentId, conn);
      return;
    }
    if (event.topic === "sap.ws.ready") {
      if (p.reconnected === true || !hydratedPrEnvs.has(environmentId)) {
        const conn = adapter.readConnection(environmentId);
        if (conn) hydratePrsAndJobs(environmentId, conn);
      }
      return;
    }
    if (
      event.topic === "sap.job.changed" &&
      p.job &&
      typeof p.job === "object" &&
      !Array.isArray(p.job)
    ) {
      const job = p.job as SapBackgroundJob;
      if (job.id) {
        useSapStore.getState().applyJobEvent({
          environmentId,
          job,
          workspaceId: asStr(p.workspaceId) ?? job.workspaceId,
          prId: asStr(p.prId) ?? job.prId,
          prNumber: asNum(p.prNumber) ?? job.prNumber,
        });
      }
      return;
    }
    if (event.topic === "sap.pr.mergeProgress") {
      const jobId = asStr(p.jobId);
      const prId = asStr(p.prId);
      const state = asStr(p.state);
      const prog =
        p.progress && typeof p.progress === "object" && !Array.isArray(p.progress)
          ? (p.progress as Record<string, unknown>)
          : null;
      if (jobId && prId && state && prog) {
        useSapStore.getState().applyMergeProgressEvent({
          environmentId,
          jobId,
          prId,
          prNumber: asNum(p.prNumber),
          workspaceId: asStr(p.workspaceId),
          state: state as SapBackgroundJob["state"],
          progress: {
            phase: asStr(prog.phase) ?? "executing",
            completedSteps: asNum(prog.completedSteps) ?? 0,
            totalSteps: asNum(prog.totalSteps) ?? 0,
            label: asStr(prog.label) ?? "",
            pct: asNum(prog.pct) ?? 0,
            ...(Array.isArray(prog.stepStates)
              ? { stepStates: prog.stepStates.filter((x): x is string => typeof x === "string") }
              : {}),
          },
        });
      }
      return;
    }
    if (event.topic === "sap.pr.changed") {
      const pr =
        p.pr && typeof p.pr === "object" && !Array.isArray(p.pr)
          ? (p.pr as SapPullRequest)
          : undefined;
      const prId = asStr(p.prId) ?? pr?.id;
      if (!prId) return;
      useSapStore.getState().applyPrEvent({
        environmentId,
        prId,
        ...(pr ? { pr } : {}),
        ...((asNum(p.prNumber) ?? pr?.number) ? { prNumber: asNum(p.prNumber) ?? pr?.number } : {}),
        ...((asStr(p.workspaceId) ?? pr?.workspaceId)
          ? { workspaceId: asStr(p.workspaceId) ?? pr?.workspaceId }
          : {}),
        ...((asStr(p.state) ?? pr?.state)
          ? { state: (asStr(p.state) ?? pr?.state) as SapPullRequest["state"] }
          : {}),
        ...(asStr(p.reason) ? { reason: asStr(p.reason) } : {}),
      });
      return;
    }
    if (event.topic === "sap.notification") {
      const body = asStr(p.message) ?? asStr(p.body);
      if (!body) return;
      const tone =
        p.tone === "success" || p.tone === "warning" || p.tone === "error" ? p.tone : "info";
      presenter.present({
        environmentId,
        workspaceId: asStr(p.workspaceId),
        worktreePath: asStr(p.worktreePath),
        title: asStr(p.title) ?? "SAP ADE",
        body,
        tone,
      });
      return;
    }
    if (event.topic === "sap.stms.updated") {
      const workspaceId = asStr(p.workspaceId);
      if (!workspaceId || !Array.isArray(p.route)) return;
      const binding = findSapBindingByWorkspaceId(environmentId, workspaceId);
      if (!binding?.worktreePath) return;
      const norm = normalizeWorktreePath(binding.worktreePath);
      const matchingThreads = registry
        .get(environmentThreadShells.environmentThreadsAtom(environmentId))
        .filter((t) => t.worktreePath && normalizeWorktreePath(t.worktreePath) === norm);
      if (matchingThreads.length === 0) return;
      const slice = useSapStore.getState().byWorkspaceId[workspaceId];
      const pendingApprovals = Math.max(
        binding.pendingApprovals ?? 0,
        slice?.reportedPendingApprovals ?? 0,
        slice?.unresolvedPlans.length ?? 0,
      );
      const dirtyWorktree = (slice?.newFileCount ?? 0) > 0 || p.dirtyWorktree === true;
      const route = p.route
        .map((item) => {
          if (!item || typeof item !== "object") return null;
          const r = item as Record<string, unknown>;
          const rawEnv = typeof r.env === "string" ? r.env.toUpperCase() : "";
          const env =
            rawEnv === "DEV" || rawEnv === "TEST" || rawEnv === "PRD"
              ? rawEnv
              : rawEnv === "PROD"
                ? "PRD"
                : null;
          if (!env) return null;
          const rc = asNum(r.rc) ?? null;
          const state: "ok" | "warning" | "error" | "pending" =
            r.state === "ok" ||
            r.state === "warning" ||
            r.state === "error" ||
            r.state === "pending"
              ? r.state
              : rc === null
                ? "pending"
                : rc === 0
                  ? "ok"
                  : rc <= 4
                    ? "warning"
                    : "error";
          return {
            env: env as "DEV" | "TEST" | "PRD",
            state,
            rc,
            importedAt: asStr(r.importedAt) ?? null,
          };
        })
        .filter((s): s is NonNullable<typeof s> => s !== null);
      if (route.length === 0) return;
      void handleSapStmsAutoSettleEvent({
        threads: matchingThreads.map((t) => ({
          threadId: t.id,
          agentState:
            t.status === "running"
              ? "running"
              : t.status === "starting" || t.status === "preparing" || t.status === "queued"
                ? "starting"
                : "idle",
          pendingApprovals,
          dirtyWorktree,
          worktreePath: t.worktreePath,
          status: t.archivedAt !== null ? "archived" : "open",
        })),
        route,
        apply: () => {},
      }).then((res) => {
        if (!res.executed) return;
        const toastId = toastManager.add({
          type: "info",
          title: "SAP ADE · Автозавершение ветки",
          description: `CTS перенесён в ${res.record.targetEnv} (RC ${res.record.rc}).`,
          actionProps: {
            children: "Отменить",
            onClick: () => {
              toastManager.close(toastId);
              void undoSapAutoSettle(res.record.token, () => {});
            },
          },
        });
      });
      return;
    }
    if (event.topic === "sap.agent.changed" || event.topic === "sap.status.changed") {
      const workspaceId = asStr(p.workspaceId);
      const nextCount = asNum(p.pendingApprovals);
      if (!workspaceId || nextCount === undefined) return;
      const binding = findSapBindingByWorkspaceId(environmentId, workspaceId);
      notifyPendingIncrease(
        environmentId,
        workspaceId,
        nextCount,
        binding ? `${binding.profileLabel} (${formatSapRoute(binding)})` : "SAP",
        binding?.worktreePath,
      );
    }
  };

  const syncEnv = (envId: EnvironmentId) => {
    const conn = adapter.isEnabled(registry, envId) ? adapter.readConnection(envId) : null;
    if (!conn) {
      envWatchers.get(envId)?.();
      envWatchers.delete(envId);
      return;
    }
    if (envWatchers.has(envId)) return;
    hydrateBugReports(envId, conn);
    hydratePrsAndJobs(envId, conn);
    const unsubEvents = subscribeSapEnvironmentEvents(envId, conn, (ev) =>
      handleWsEvent(envId, ev),
    );
    const unsubSummary = subscribeSapBindingsSummary(envId, conn, () => {
      for (const item of Object.values(readSapBindingsSummary(envId))) {
        if (item && typeof item.workspaceId === "string") {
          notifyPendingIncrease(
            envId,
            item.workspaceId,
            item.pendingApprovals,
            `${item.profileLabel} (${formatSapRoute(item)})`,
            item.worktreePath,
          );
        }
      }
    });
    envWatchers.set(envId, () => {
      unsubEvents();
      unsubSummary();
    });
  };

  const syncAll = () => {
    const envIds = registry.get(environmentSummaries.environmentIdsAtom);
    const active = new Set(envIds);
    for (const [envId, stop] of healthWatchers) {
      if (active.has(envId)) continue;
      stop();
      healthWatchers.delete(envId);
      envWatchers.get(envId)?.();
      envWatchers.delete(envId);
      useSapBugReportStore.getState().clearEnvironment(envId);
    }
    for (const envId of envIds) {
      if (!healthWatchers.has(envId))
        healthWatchers.set(
          envId,
          adapter.subscribeEnabled(registry, envId, () => syncEnv(envId)),
        );
      syncEnv(envId);
    }
  };

  const unregSettings = registerBugReportSettingsOpener(
    () => void router.navigate({ to: "/settings/sap/reporting" }),
  );
  const onFocus = () => presenter.clearPending();
  window.addEventListener("focus", onFocus);
  const unsubSettings = subscribeClientSettings(syncAll);
  const unsubEnvs = registry.subscribe(environmentSummaries.environmentIdsAtom, syncAll);
  syncAll();

  return () => {
    unregSettings();
    window.removeEventListener("focus", onFocus);
    unsubSettings();
    unsubEnvs();
    for (const stop of healthWatchers.values()) stop();
    for (const stop of envWatchers.values()) stop();
    healthWatchers.clear();
    envWatchers.clear();
    presenter.clearPending();
  };
}
