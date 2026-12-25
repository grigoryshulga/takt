/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import {
  createSapContextSynchronizer,
  deriveSapUiModelContext,
  type SapAgentActionEvent,
  type SapAgentDispatchResult,
} from "@sap-ade/ui/agent-bridge";
import type { SapApiClient, SapConnectionConfig } from "@sap-ade/ui/api-client";
import { useSapClient } from "@sap-ade/ui/client";
import type { SapCollisionThreadTarget, SapLaneNavigation } from "@sap-ade/ui/lane-contracts";
import type { Collision } from "@sap-ade/ui/models";
import {
  restoreSapNavigationEntry,
  useNavigationHistoryShortcuts,
  type SapNavigationEntry,
} from "@sap-ade/ui/navigation";
import {
  SAP_SCOPE_ALL_ENVIRONMENTS,
  SAP_SCOPE_ALL_PROJECTS,
  SapSettingsPage,
  type SapScopeEnvironmentOption,
  type SapScopeProjectOption,
  type SapSettingsSectionId,
} from "@sap-ade/ui/settings";
import { SapBadgeIndicator, SapRightPanel, SapViewSurfacePane } from "@sap-ade/ui/shell";
import {
  selectCanNavigateBack,
  selectCanNavigateForward,
  selectNextNavigationLabel,
  selectPreviousNavigationLabel,
  useSapStore,
} from "@sap-ade/ui/store";
import type { SapAdeThreadIssueSummary, SapTransportThreadCreatedResult } from "@sap-ade/ui/types";
import { SapCodeThemeProvider } from "@sap-ade/ui/ui";
import { parseSapViewKey, parseSapViewSurfaceId, type SapViewDescriptor } from "@sap-ade/ui/views";
import { SapTransportThreadDialog } from "@sap-ade/ui/worktree";
import { useEffect, useRef, useState } from "react";

import { preloadPullRequestDetailPanel } from "./components/chat/rightPanelSurfacePreload";
import { useOptionalSettingsScope } from "./components/settings/SettingsScopeContext";
import {
  selectEnvironmentAxis,
  selectProjectAxis,
  settingsScopeEnvironmentAddress,
  settingsScopeEnvironmentLabels,
} from "./components/settings/settingsScopeAxis";
import { SidebarInset } from "./components/ui/sidebar";
import { useNewThreadHandler } from "./hooks/useHandleNewThread";
import { useRenderedAppearance } from "./hooks/useTheme";
import { DIFF_THEME_NAMES, useDiffThemeName } from "./lib/diffRendering";
import { rightPanelHostRef, useRightPanelStore } from "./rightPanelStore";
import {
  bindSapWorkspaceThread,
  invalidateSapWorkspaceIdCache,
  notifySap,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
  retainSapActiveWorkspace,
  useResolvedSapDefaultEnvironment,
  useResolvedSapSettingsEnvironment,
  useSapActiveWorkspaceId,
  useSapAdeConnection,
  useSapAdeConnections,
} from "./sapAde";
import { T3SapHostProvider } from "./sapAde/host/T3SapHostProvider";
import {
  refreshSapBindingsSummary,
  subscribeSapEnvironmentEvents,
} from "./sapAde/sapBindingsStore";
import { appendSapTextToComposer, dispatchSapActionToAgent } from "./sapAde/sapChatBridge";
import {
  readProjects,
  readThreadShell,
  useThreadShell,
  useQuietThreadShells,
} from "./state/entities";
import { useEnvironments } from "./state/environments";
import { localEnvironmentIdAtom } from "./state/primaryEnvironment";
import { threadEnvironment } from "./state/threads";
import { useOrchestrationCommand } from "./state/use-orchestration-command";

export function SapBadgeSlot(props: {
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly workspaceId: string;
}) {
  return (
    <T3SapHostProvider reuseIfPresent>
      <SapBadgeIndicator
        className="pointer-events-none absolute -top-0.5 -right-1 size-[5px] ring-1 ring-background"
        environmentId={props.environmentId}
        size="dot"
        workspaceId={props.workspaceId}
      />
    </T3SapHostProvider>
  );
}

const WORKSPACE_RESOLVE_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000] as const;

function useResolvedSapPanelWorkspace(
  environmentId: EnvironmentId,
  threadRef: ScopedThreadRef,
  workspaceRoot: string | undefined,
  options?: {
    readonly projectId?: ProjectId | undefined;
    readonly serverThreadId?: string | null | undefined;
    readonly visible?: boolean | undefined;
  },
): {
  readonly connection: SapConnectionConfig | null;
  readonly workspaceId: string | null;
  readonly resolving: boolean;
} {
  const connection = useSapAdeConnection(environmentId);
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly workspaceId: string | null;
  }>({ key: "", workspaceId: null });
  const [retryNonce, setRetryNonce] = useState(0);
  const prevVisibleRef = useRef(options?.visible ?? true);
  const threadId = threadRef.threadId;
  const effectiveThreadId =
    options?.serverThreadId === undefined ? threadId : (options.serverThreadId ?? undefined);
  const projectId = options?.projectId;
  const visible = options?.visible ?? true;
  const requestKey = `${connection?.environmentId ?? ""}\n${workspaceRoot ?? ""}\n${effectiveThreadId ?? ""}\n${projectId ?? ""}`;
  const workspaceId = resolved.key === requestKey ? resolved.workspaceId : null;
  const resolving =
    connection !== null && workspaceRoot !== undefined && resolved.key !== requestKey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the canonical workspace id from the SAP RPC service, retrying boundedly and on WS binding events until a newly created first thread/worktree settles
  useEffect(() => {
    if (connection === null || workspaceRoot === undefined) {
      recordSapActiveWorkspace(environmentId, null);
      return;
    }
    let active = true;
    let resolvedId: string | null = null;
    let releaseWorkspace: (() => void) | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let retryAttempt = 0;

    const clearRetryTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const attemptResolve = (forceRefresh = false) => {
      if (!active) return;
      if (forceRefresh) {
        invalidateSapWorkspaceIdCache(environmentId, workspaceRoot);
      }
      void readSapWorkspaceId(connection, workspaceRoot, effectiveThreadId, projectId).then(
        (nextWorkspaceId) => {
          if (!active) return;
          if (nextWorkspaceId !== null) {
            resolvedId = nextWorkspaceId;
            clearRetryTimer();
            bindSapWorkspaceThread(nextWorkspaceId, threadRef);
            releaseWorkspace?.();
            releaseWorkspace = retainSapActiveWorkspace(environmentId, nextWorkspaceId, threadId);
            setResolved({ key: requestKey, workspaceId: nextWorkspaceId });
            return;
          }
          resolvedId = null;
          recordSapActiveWorkspace(environmentId, null);
          setResolved({ key: requestKey, workspaceId: null });
          const nextDelay = WORKSPACE_RESOLVE_RETRY_DELAYS_MS[retryAttempt];
          if (nextDelay !== undefined) {
            retryAttempt += 1;
            clearRetryTimer();
            retryTimer = setTimeout(() => {
              retryTimer = null;
              attemptResolve(true);
            }, nextDelay);
          }
        },
      );
    };

    attemptResolve(retryNonce > 0);

    const unsubscribe = subscribeSapEnvironmentEvents(environmentId, connection, (event) => {
      if (!active || resolvedId !== null) return;
      if (
        event.topic === "sap.binding.changed" ||
        event.topic === "sap.settings.changed" ||
        event.topic === "sap.status.changed"
      ) {
        retryAttempt = 0;
        attemptResolve(true);
      }
    });

    return () => {
      active = false;
      clearRetryTimer();
      unsubscribe();
      releaseWorkspace?.();
    };
  }, [
    connection,
    workspaceRoot,
    effectiveThreadId,
    projectId,
    threadId,
    threadRef,
    environmentId,
    requestKey,
    retryNonce,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- triggers a fresh workspace resolve when the SAP panel becomes visible while workspaceId is still unresolved
  useEffect(() => {
    const wasVisible = prevVisibleRef.current;
    prevVisibleRef.current = visible;
    if (
      !wasVisible &&
      visible &&
      connection !== null &&
      workspaceRoot !== undefined &&
      workspaceId === null
    ) {
      setRetryNonce((value) => value + 1);
    }
  }, [visible, connection, workspaceRoot, workspaceId]);

  if (workspaceId !== null) {
    bindSapWorkspaceThread(workspaceId, threadRef);
  }

  return { connection, workspaceId, resolving };
}

function useSapAgentDispatcher(
  threadRef: ScopedThreadRef,
  workspaceId: string | null,
): {
  readonly dispatchAgentAction: (event: SapAgentActionEvent) => Promise<SapAgentDispatchResult>;
  readonly sendChatMessage: (text: string) => Promise<boolean>;
} {
  const threadShell = useThreadShell(threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const dispatchAgentAction = async (event: SapAgentActionEvent): Promise<SapAgentDispatchResult> =>
    dispatchSapActionToAgent(threadRef, event, {
      workspaceId,
      threadShell,
      sendTurn: (input) => startTurn({ environmentId: threadRef.environmentId, input }),
    });

  const sendChatMessage = async (rawText: string): Promise<boolean> => {
    const text = rawText.trim();
    if (!text) return false;
    const outcome = await dispatchAgentAction({
      kind: "custom",
      markdown: text,
      explicit: true,
    });
    return outcome.status === "sent";
  };

  return { dispatchAgentAction, sendChatMessage };
}

function useSapUiContextSync(input: {
  readonly sapClient: SapApiClient;
  readonly workspaceId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly activeViewDescriptor?: SapViewDescriptor | null | undefined;
}): void {
  const { sapClient, workspaceId, threadRef, visible, activeViewDescriptor } = input;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- silently syncs debounced SAP panel focus context to the host adapter without starting an agent turn
  useEffect(() => {
    if (!visible || !workspaceId) return;
    const threadKey = scopedThreadKey(rightPanelHostRef(threadRef));
    const sync = createSapContextSynchronizer({
      debounceMs: 350,
      sync: async (context) => {
        const { environment, ...rest } = context;
        const wireEnvironment = environment === "PRD" ? ("PROD" as const) : environment;
        await sapClient.request("sap.uiContext.set", {
          ...rest,
          ...(wireEnvironment !== undefined ? { environment: wireEnvironment } : {}),
        });
      },
    });

    const scheduleCurrent = () => {
      const slice = useSapStore.getState().byWorkspaceId[workspaceId];
      const activeSurfaceId = useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId;
      const viewDescriptor =
        activeViewDescriptor ??
        (activeSurfaceId?.startsWith("sap-view:") ? parseSapViewSurfaceId(activeSurfaceId) : null);
      const context = deriveSapUiModelContext({
        workspaceId,
        threadId: threadRef.threadId,
        slice,
        activeViewDescriptor: viewDescriptor,
        lastAction: slice?.lastAgentAction,
      });
      sync.schedule(context);
    };

    scheduleCurrent();
    const unsubSap = useSapStore.subscribe(scheduleCurrent);
    const unsubPanel = useRightPanelStore.subscribe(scheduleCurrent);
    return () => {
      unsubSap();
      unsubPanel();
      sync.dispose();
    };
  }, [activeViewDescriptor, sapClient, threadRef, visible, workspaceId]);
}

function SapUiContextSyncer(props: {
  readonly connection: SapConnectionConfig;
  readonly workspaceId: string | null;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
}) {
  const sapClient = useSapClient(props.connection);
  useSapUiContextSync({
    sapClient,
    workspaceId: props.workspaceId,
    threadRef: props.threadRef,
    visible: props.visible,
  });
  return null;
}

function useSapCodeThemesValue() {
  const resolvedAppearance = useRenderedAppearance();
  const activeDiffThemeName = useDiffThemeName(resolvedAppearance);
  return {
    light: resolvedAppearance === "light" ? activeDiffThemeName : DIFF_THEME_NAMES.light,
    dark: resolvedAppearance === "dark" ? activeDiffThemeName : DIFF_THEME_NAMES.dark,
  };
}

function normalizeCollisionPath(value: string): string {
  return value.trim().replaceAll("\\", "/").replace(/\/+$/, "");
}

function collisionPathBasename(value: string): string {
  const normalized = normalizeCollisionPath(value);
  const slash = normalized.lastIndexOf("/");
  return slash >= 0 ? normalized.slice(slash + 1) : normalized;
}

function resolveCollisionThreadFromShells(
  collision: Collision,
  environmentId: EnvironmentId,
  currentThreadId: string,
  shells: ReadonlyArray<{
    readonly id: string;
    readonly environmentId: EnvironmentId;
    readonly title: string;
    readonly branch: string | null;
    readonly worktreePath: string | null;
  }>,
): SapCollisionThreadTarget | null {
  const candidates = shells.filter(
    (shell) => shell.environmentId === environmentId && shell.id !== currentThreadId,
  );
  if (candidates.length === 0) return null;

  const prefix = `${environmentId}:`;
  const rawSiblingPath = collision.siblingWorkspaceId.startsWith(prefix)
    ? collision.siblingWorkspaceId.slice(prefix.length)
    : collision.siblingWorkspaceId;
  const siblingPath = normalizeCollisionPath(rawSiblingPath);
  if (siblingPath) {
    const byWorktreePath = candidates.find(
      (shell) =>
        shell.worktreePath !== null && normalizeCollisionPath(shell.worktreePath) === siblingPath,
    );
    if (byWorktreePath) {
      return { threadId: byWorktreePath.id, title: byWorktreePath.title };
    }
  }

  const siblingBranch = collision.siblingBranch?.trim();
  if (siblingBranch) {
    const byBranch = candidates.find((shell) => shell.branch?.trim() === siblingBranch);
    if (byBranch) {
      return { threadId: byBranch.id, title: byBranch.title };
    }
  }

  const siblingName = collision.siblingName.trim();
  if (siblingName) {
    const byName = candidates.find(
      (shell) =>
        (shell.worktreePath !== null &&
          collisionPathBasename(shell.worktreePath) === siblingName) ||
        shell.branch?.trim() === siblingName,
    );
    if (byName) {
      return { threadId: byName.id, title: byName.title };
    }
  }

  return null;
}

export function SapRightPanelHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly serverThreadId?: string | null | undefined;
  readonly workspaceRoot: string | undefined;
  readonly projectId: ProjectId | undefined;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
}) {
  const navigate = useNavigate();
  const threadShells = useQuietThreadShells(true);
  const codeThemes = useSapCodeThemesValue();
  const { connection, workspaceId } = useResolvedSapPanelWorkspace(
    props.environmentId,
    props.threadRef,
    props.workspaceRoot,
    {
      projectId: props.projectId,
      serverThreadId: props.serverThreadId,
      visible: props.visible,
    },
  );
  const { dispatchAgentAction, sendChatMessage } = useSapAgentDispatcher(
    props.threadRef,
    workspaceId,
  );
  const workspaceRoot = props.workspaceRoot;

  const openLocalFile = (relativePath: string, line?: number | undefined) => {
    props.onOpenFile(relativePath, line);
    if (line !== undefined) {
      useRightPanelStore.getState().openFile(props.threadRef, relativePath, line);
    }
  };
  const openSettings = () => void navigate({ to: "/settings/sap/landscape" });
  const openThread = (targetThreadId: string) => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: props.environmentId, threadId: targetThreadId },
    });
  };
  const openPullRequests = (filter?: string | undefined) => {
    void navigate({
      to: "/pull-requests",
      search: {
        involvement: "all",
        state: "open",
        host: "sap-pr.local",
        ...(filter ? { q: filter } : {}),
      },
    });
  };
  const setRightPanelMaximized = (maximized: boolean) => {
    useRightPanelStore.getState().setMaximized(props.threadRef, maximized);
  };
  const insertComposerText = (text: string) => {
    appendSapTextToComposer(props.threadRef, text);
  };

  if (connection === null || workspaceRoot === undefined) return null;
  return (
    <T3SapHostProvider
      agent={{
        dispatchAction: dispatchAgentAction,
        insertComposerText,
        sendChatMessage,
      }}
      availability="enabled"
      environmentId={props.environmentId}
      navigation={{
        notify: notifySap,
        openLocalFile,
        openPullRequests,
        openSettings,
        openThread,
        setRightPanelMaximized,
      }}
      threadRef={props.threadRef}
    >
      <SapCodeThemeProvider value={codeThemes}>
        <SapUiContextSyncer
          connection={connection}
          threadRef={props.threadRef}
          visible={props.visible}
          workspaceId={workspaceId}
        />
        <SapRightPanel
          workspaceId={workspaceId}
          workspaceRoot={workspaceRoot}
          projectId={props.projectId ?? null}
          threadId={props.threadRef.threadId}
          connection={connection}
          hostHandlesViews
          visible={props.visible}
          onOpenLocalFile={openLocalFile}
          onNavigateSettings={openSettings}
          onInsertChatText={insertComposerText}
          onSendChatMessage={sendChatMessage}
          onDispatchAgentAction={dispatchAgentAction}
          resolveCollisionThread={(collision) =>
            resolveCollisionThreadFromShells(
              collision,
              props.environmentId,
              props.threadRef.threadId,
              threadShells,
            )
          }
          onOpenThread={openThread}
          onOpenSapPr={(pr, opts) => {
            useSapStore.getState().hydratePrs([pr], { environmentId: props.environmentId });
            preloadPullRequestDetailPanel();
            const resolvedProjectId =
              props.projectId ?? readThreadShell(props.threadRef)?.projectId;
            if (!resolvedProjectId) return;
            const repository = pr.repository || `sap-pr/${pr.profileId}`;
            useRightPanelStore.getState().openPullRequest(props.threadRef, {
              environmentId: props.environmentId,
              projectId: resolvedProjectId,
              host: "sap-pr.local",
              repository,
              number: pr.number,
              url: `https://sap-pr.local/${repository}/pull/${pr.number}`,
              ...(opts?.tab ? { detailTab: opts.tab } : {}),
            });
          }}
          onOpenPullRequests={openPullRequests}
          onRequestMaximize={setRightPanelMaximized}
          onNotify={notifySap}
        />
      </SapCodeThemeProvider>
    </T3SapHostProvider>
  );
}

export function SapViewPanelHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly serverThreadId?: string | null | undefined;
  readonly surfaceId: string;
  readonly workspaceRoot: string | undefined;
  readonly projectId: ProjectId | undefined;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
  readonly onCloseSurface?: (() => void) | undefined;
}) {
  const descriptor = parseSapViewSurfaceId(props.surfaceId);
  const { connection, workspaceId } = useResolvedSapPanelWorkspace(
    props.environmentId,
    props.threadRef,
    props.workspaceRoot,
    {
      projectId: props.projectId,
      serverThreadId: props.serverThreadId,
      visible: props.visible,
    },
  );
  const closeBrokenSurface = () => {
    if (props.onCloseSurface) {
      props.onCloseSurface();
    } else {
      useRightPanelStore.getState().closeSurface(props.threadRef, props.surfaceId);
    }
  };

  const isInvalid = descriptor === null;
  const { onCloseSurface, surfaceId, threadRef } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-closes unrecoverable malformed sap-view tabs after reload
  useEffect(() => {
    if (isInvalid) {
      if (onCloseSurface) {
        onCloseSurface();
      } else {
        useRightPanelStore.getState().closeSurface(threadRef, surfaceId);
      }
    }
  }, [isInvalid, onCloseSurface, surfaceId, threadRef]);

  const codeThemes = useSapCodeThemesValue();

  if (descriptor === null || connection === null || props.workspaceRoot === undefined) {
    return null;
  }

  return (
    <SapCodeThemeProvider value={codeThemes}>
      <SapViewPanelBody
        connection={connection}
        descriptor={descriptor}
        onCloseSurface={closeBrokenSurface}
        onOpenFile={props.onOpenFile}
        projectId={props.projectId}
        threadRef={props.threadRef}
        visible={props.visible}
        workspaceId={workspaceId}
        workspaceRoot={props.workspaceRoot}
      />
    </SapCodeThemeProvider>
  );
}

function SapViewPanelBody(props: {
  readonly connection: SapConnectionConfig;
  readonly descriptor: SapViewDescriptor;
  readonly workspaceId: string | null;
  readonly workspaceRoot: string;
  readonly projectId: ProjectId | undefined;
  readonly threadRef: ScopedThreadRef;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
  readonly onCloseSurface: () => void;
}) {
  const navigate = useNavigate();
  const { dispatchAgentAction, sendChatMessage } = useSapAgentDispatcher(
    props.threadRef,
    props.workspaceId,
  );
  const sapClient = useSapClient(props.connection);
  useSapUiContextSync({
    sapClient,
    workspaceId: props.workspaceId,
    threadRef: props.threadRef,
    visible: props.visible,
    activeViewDescriptor: props.descriptor,
  });
  const workspaceId = props.workspaceId;
  const threadRef = props.threadRef;
  const threadId = threadRef.threadId;
  const workspaceRoot = props.workspaceRoot;
  const projectId = props.projectId;
  const hasContext = useSapStore((state) => {
    if (!workspaceId) return false;
    const slice = state.byWorkspaceId[workspaceId];
    return Boolean(
      slice?.workspace || slice?.attachable || slice?.loadingContext || slice?.contextError,
    );
  });
  const canNavigateBack = useSapStore((state) => selectCanNavigateBack(state, workspaceId));
  const canNavigateForward = useSapStore((state) => selectCanNavigateForward(state, workspaceId));
  const backHistoryLabel = useSapStore((state) =>
    selectPreviousNavigationLabel(state, workspaceId),
  );
  const forwardHistoryLabel = useSapStore((state) => selectNextNavigationLabel(state, workspaceId));

  const isSupportedDdicType = (upper: string) =>
    upper === "TTYP" ||
    upper === "TABL" ||
    upper === "STRU" ||
    upper === "STRUCTURE" ||
    upper === "INTTAB" ||
    upper === "DTEL" ||
    upper === "DOMA";
  const normalizeDdicType = (upper: string) =>
    upper === "STRUCTURE" || upper === "INTTAB" ? "STRU" : upper;

  const openFileWithLine = props.onOpenFile;

  const restoreHistoryEntry = (entry: SapNavigationEntry | null) => {
    if (!entry || !workspaceId) return;
    const store = useSapStore.getState();
    bindSapWorkspaceThread(workspaceId, threadRef);
    restoreSapNavigationEntry(entry, {
      openSurface: (snapshot) => {
        store.restoreNavigationSurface(workspaceId, snapshot);
        useRightPanelStore.getState().open(threadRef, "sap");
      },
      openLocalFile: (relativePath, line) => {
        openFileWithLine(relativePath, line);
        if (line !== undefined) {
          useRightPanelStore.getState().openFile(threadRef, relativePath, line);
        }
      },
      openDiffSurface: (opts) => {
        store.restoreNavigationDiff(workspaceId, opts?.diffKey);
        useRightPanelStore.getState().open(threadRef, "sap");
      },
      openViewByKey: (viewKey, opts) => {
        const parsed = parseSapViewKey(viewKey);
        if (parsed?.kind === "class") {
          store.openInspector(
            workspaceId,
            {
              viewKind: "class",
              objectType: parsed.objectType,
              objectName: parsed.objectName,
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
              ...(opts?.method ? { initialMethod: opts.method } : {}),
              ...(opts?.line !== undefined ? { highlightLine: opts.line } : {}),
              ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
            },
            { skipHistory: true },
          );
          return;
        }
        if (parsed?.kind === "whereUsed") {
          store.openInspector(
            workspaceId,
            {
              viewKind: "whereUsed",
              ...(parsed.objectType ? { objectType: parsed.objectType } : {}),
              objectName: parsed.objectName,
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
            },
            { skipHistory: true },
          );
          return;
        }
        if (parsed?.kind === "unit") {
          store.openInspector(
            workspaceId,
            {
              viewKind: "unit",
              objectType: parsed.objectType,
              objectName: parsed.objectName,
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
            },
            { skipHistory: true },
          );
          return;
        }
        if (parsed?.kind === "fm") {
          store.openInspector(
            workspaceId,
            {
              viewKind: "fm",
              objectType: "FUNC",
              objectName: parsed.functionName,
              functionName: parsed.functionName,
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
              ...(opts?.line !== undefined ? { highlightLine: opts.line } : {}),
              ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
            },
            { skipHistory: true },
          );
          return;
        }
        if (parsed?.kind === "table") {
          store.openTable(
            workspaceId,
            {
              tableName: parsed.tableName,
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
            },
            { skipHistory: true },
          );
          return;
        }
        if (parsed?.kind === "ddic") {
          store.openDdicDefinition(
            workspaceId,
            { type: parsed.objectType, name: parsed.objectName },
            {
              ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
              skipHistory: true,
            },
          );
          return;
        }
        if (parsed?.kind === "history") {
          store.setHistoryTarget(
            workspaceId,
            { type: parsed.objectType, name: parsed.objectName },
            parsed.profileId,
          );
          return;
        }
        if (parsed?.kind === "transport") {
          store.openTransport(workspaceId, {
            trkorr: parsed.trkorr,
            ...(parsed.profileId ? { profileId: parsed.profileId } : {}),
          });
        }
      },
      openObjectDefinition: (target) => {
        const upper = target.type.trim().toUpperCase();
        if (upper === "CLAS" || upper === "CLASS" || upper === "INTF" || upper === "INTERFACE") {
          store.openInspector(
            workspaceId,
            {
              viewKind: "class",
              objectType: upper === "INTERFACE" ? "INTF" : upper === "CLASS" ? "CLAS" : upper,
              objectName: target.name,
              ...(target.method ? { initialMethod: target.method } : {}),
              ...(target.line !== undefined ? { highlightLine: target.line } : {}),
              ...(target.scrollTop !== undefined ? { scrollTop: target.scrollTop } : {}),
            },
            { skipHistory: true },
          );
          return;
        }
        if (isSupportedDdicType(upper)) {
          store.openDdicDefinition(
            workspaceId,
            { type: normalizeDdicType(upper), name: target.name },
            { skipHistory: true },
          );
          return;
        }
        store.navigateRepository(workspaceId, {
          inspectObject: { type: upper, name: target.name },
        });
        useRightPanelStore.getState().open(threadRef, "sap");
      },
    });
  };

  const handleHistoryBack = () => {
    if (!workspaceId) return;
    restoreHistoryEntry(useSapStore.getState().navigateHistoryBack(workspaceId));
  };

  const handleHistoryForward = () => {
    if (!workspaceId) return;
    restoreHistoryEntry(useSapStore.getState().navigateHistoryForward(workspaceId));
  };

  useNavigationHistoryShortcuts({
    enabled: Boolean(props.visible && workspaceId),
    canBack: canNavigateBack,
    canForward: canNavigateForward,
    onBack: handleHistoryBack,
    onForward: handleHistoryForward,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates workspace profile context when a sap-view tab mounts without the main SAP tab
  useEffect(() => {
    if (!workspaceId || hasContext) return;
    void useSapStore.getState().loadWorkspaceContext(sapClient, workspaceId, {
      workspaceRoot,
      projectId: projectId ?? undefined,
      threadId,
    });
  }, [sapClient, hasContext, projectId, threadId, workspaceId, workspaceRoot]);

  const nav: SapLaneNavigation = {
    openDiff(payload) {
      if (!workspaceId) return;
      const parsedOriginView = parseSapViewKey(props.descriptor.viewKey);
      const originEntry =
        parsedOriginView &&
        (parsedOriginView.kind === "class" ||
          parsedOriginView.kind === "fm" ||
          parsedOriginView.kind === "table" ||
          parsedOriginView.kind === "history" ||
          parsedOriginView.kind === "transport")
          ? {
              kind: "view" as const,
              viewKey: props.descriptor.viewKey,
              label: props.descriptor.title,
            }
          : undefined;
      useSapStore
        .getState()
        .openDiff(workspaceId, payload, originEntry ? { originEntry } : undefined);
      useRightPanelStore.getState().open(threadRef, "sap");
    },
    openInspector(document) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openInspector(workspaceId, document);
    },
    closeInspector() {
      if (props.descriptor.kind !== "table" && props.descriptor.kind !== "history") {
        props.onCloseSurface();
      }
    },
    openTable(document) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openTable(workspaceId, document);
    },
    closeTable() {
      if (props.descriptor.kind === "table") {
        props.onCloseSurface();
      }
    },
    navigateHistoryBack: handleHistoryBack,
    navigateHistoryForward: handleHistoryForward,
    canNavigateBack,
    canNavigateForward,
    backHistoryLabel: backHistoryLabel ?? undefined,
    forwardHistoryLabel: forwardHistoryLabel ?? undefined,
    recordNavigationEntry(entry) {
      if (!workspaceId) return;
      useSapStore.getState().pushNavigationHistory(workspaceId, entry);
    },
    updateNavigationScroll(scrollTop) {
      if (!workspaceId) return;
      useSapStore.getState().updateNavigationScroll(workspaceId, scrollTop);
    },
    openHistory(target) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().setHistoryTarget(workspaceId, target);
    },
    openDumpsList(opts) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openDumpsList(workspaceId, opts);
    },
    openDump(target) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openDump(workspaceId, target);
    },
    openAtc(target) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openAtc(workspaceId, target);
    },
    openTransport(target) {
      if (!workspaceId) return;
      bindSapWorkspaceThread(workspaceId, threadRef);
      useSapStore.getState().openTransport(workspaceId, target);
    },
    closeSapView(viewKey) {
      if (viewKey === props.descriptor.viewKey) {
        props.onCloseSurface();
        return;
      }
      if (!workspaceId) return;
      useSapStore.getState().closeSapView(workspaceId, viewKey);
    },
    openObjectDefinition(target) {
      if (!workspaceId) return;
      const upper = target.type.trim().toUpperCase();
      if (upper === "CLAS" || upper === "CLASS" || upper === "INTF" || upper === "INTERFACE") {
        bindSapWorkspaceThread(workspaceId, threadRef);
        useSapStore.getState().openInspector(workspaceId, {
          viewKind: "class",
          objectType: upper === "INTERFACE" ? "INTF" : upper === "CLASS" ? "CLAS" : upper,
          objectName: target.name,
          ...(target.profileId ? { profileId: target.profileId } : {}),
        });
        return;
      }
      if (isSupportedDdicType(upper)) {
        bindSapWorkspaceThread(workspaceId, threadRef);
        useSapStore
          .getState()
          .openDdicDefinition(
            workspaceId,
            { type: normalizeDdicType(upper), name: target.name },
            target.profileId !== undefined ? { profileId: target.profileId } : undefined,
          );
        return;
      }
      useSapStore.getState().navigateRepository(workspaceId, { inspectObject: target });
      useRightPanelStore.getState().open(threadRef, "sap");
    },
    openWorktreeTab(tab, filterObject, opts) {
      if (!workspaceId) return;
      useSapStore.getState().navigateWorktreeTab(workspaceId, tab, filterObject, opts);
      useRightPanelStore.getState().open(threadRef, "sap");
    },
    openOperations() {
      void navigate({ to: "/settings/sap" });
    },
    openRepository(initialQuery) {
      if (!workspaceId) return;
      useSapStore
        .getState()
        .navigateRepository(workspaceId, initialQuery !== undefined ? { query: initialQuery } : {});
      useRightPanelStore.getState().open(threadRef, "sap");
    },
    openLocalFile(relativePath, line) {
      props.onOpenFile(relativePath, line);
      if (line !== undefined) {
        useRightPanelStore.getState().openFile(threadRef, relativePath, line);
      }
    },
    openSettings(opts) {
      if (opts?.profileId) {
        void navigate({
          to: "/settings/sap/landscape/profiles/$profileId",
          params: { profileId: opts.profileId },
        });
        return;
      }
      void navigate({ to: "/settings/sap/landscape" });
    },
    insertChatReference(text) {
      appendSapTextToComposer(threadRef, text);
    },
    sendChatMessage,
    dispatchAgentAction,
    notify: notifySap,
    requestMaximize(maximized) {
      useRightPanelStore.getState().setMaximized(threadRef, maximized);
    },
    async refreshShellMetrics() {
      if (!workspaceId) return;
      await useSapStore.getState().loadWorkspaceContext(sapClient, workspaceId, {
        workspaceRoot,
        projectId: projectId ?? undefined,
        threadId,
      });
    },
  };

  return (
    <T3SapHostProvider
      agent={{
        dispatchAction: dispatchAgentAction,
        insertComposerText: nav.insertChatReference,
        sendChatMessage,
      }}
      availability="enabled"
      environmentId={threadRef.environmentId}
      navigation={{
        notify: notifySap,
        openLocalFile: nav.openLocalFile,
        openSettings: nav.openSettings,
        setRightPanelMaximized: nav.requestMaximize,
      }}
      threadRef={threadRef}
    >
      <SapViewSurfacePane
        client={sapClient}
        nav={nav}
        onInvalidViewKey={() => props.onCloseSurface()}
        viewKey={props.descriptor.viewKey}
        visible={props.visible}
        workspaceId={workspaceId}
      />
    </T3SapHostProvider>
  );
}

export function SapSettingsRoutePage(props?: {
  readonly section?: SapSettingsSectionId | undefined;
  readonly profileId?: string | undefined;
}) {
  const navigate = useNavigate();
  const settingsScope = useOptionalSettingsScope();
  const { environments } = useEnvironments();
  const localEnvironmentId = useAtomValue(localEnvironmentIdAtom);
  const { environmentId, availability, enabledEnvironmentIds } =
    useResolvedSapSettingsEnvironment();
  const connection = useSapAdeConnection(environmentId);
  const connectionsByEnvId = useSapAdeConnections(enabledEnvironmentIds);
  const activeWorkspaceId = useSapActiveWorkspaceId(environmentId);
  if (connection === null || availability !== "enabled") {
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        {availability === "checking"
          ? "Проверка подключения SAP ADE..."
          : "SAP ADE недоступен для подключённых окружений."}
      </div>
    );
  }

  const enabledEnvSet = new Set(enabledEnvironmentIds);
  const eligibleEnvironments = environments.filter((env) => enabledEnvSet.has(env.environmentId));
  const scopeEnvironments: readonly SapScopeEnvironmentOption[] = eligibleEnvironments.map(
    (env) => {
      const labels = settingsScopeEnvironmentLabels(env, eligibleEnvironments);
      const isLocal = env.environmentId === localEnvironmentId;
      return {
        environmentId: env.environmentId,
        label: labels.primary,
        secondary:
          eligibleEnvironments.length > 1
            ? labels.secondary || settingsScopeEnvironmentAddress(env) || undefined
            : undefined,
        isLocal,
        online: env.connection.phase === "connected",
        kind: isLocal ? "local" : "remote",
        connection: connectionsByEnvId.get(env.environmentId),
      };
    },
  );

  const scopeProjects: readonly SapScopeProjectOption[] = (settingsScope?.groups ?? []).map(
    (group) => {
      const byEnvironmentId: Record<
        string,
        { readonly projectId: string; readonly workspaceRoot?: string | undefined }
      > = {};
      for (const member of group.memberProjects) {
        byEnvironmentId[member.environmentId] = {
          projectId: member.id,
          workspaceRoot: member.workspaceRoot,
        };
      }
      return {
        id: group.projectKey,
        label: group.displayName,
        secondary: group.workspaceRoot,
        byEnvironmentId,
      };
    },
  );

  const selectedProjectId = settingsScope?.search.project ?? SAP_SCOPE_ALL_PROJECTS;
  const selectedEnvironmentId = settingsScope?.search.machine ?? SAP_SCOPE_ALL_ENVIRONMENTS;

  const handleSelectScope = settingsScope
    ? (next: { readonly projectId: string; readonly environmentId: string }) => {
        let updated = settingsScope.search;
        if (next.projectId !== selectedProjectId) {
          updated = selectProjectAxis(updated, next.projectId);
        }
        if (next.environmentId !== selectedEnvironmentId) {
          updated = selectEnvironmentAxis(updated, next.environmentId);
        }
        settingsScope.selectScope(updated);
      }
    : undefined;

  const handleNavigateSection = (
    section: SapSettingsSectionId,
    opts?: { readonly profileId?: string | undefined },
  ) => {
    if (section === "landscape" && opts?.profileId) {
      void navigate({
        to: "/settings/sap/landscape/profiles/$profileId",
        params: { profileId: opts.profileId },
        search: (prev) => prev,
      });
      return;
    }
    const target =
      section === "landscape"
        ? "/settings/sap/landscape"
        : section === "checks"
          ? "/settings/sap/checks"
          : section === "automation"
            ? "/settings/sap/automation"
            : section === "reporting"
              ? "/settings/sap/reporting"
              : "/settings/sap/advanced";
    void navigate({
      to: target,
      search: (prev) => prev,
      replace: false,
    });
  };

  return (
    <T3SapHostProvider
      availability={availability}
      environmentId={environmentId}
      navigation={{
        notify: notifySap,
        openSettings: (opts) => handleNavigateSection(opts?.section ?? "landscape", opts),
      }}
    >
      <SapSettingsPage
        key={environmentId ?? undefined}
        activeWorkspaceId={activeWorkspaceId}
        connection={connection}
        onNavigateSection={handleNavigateSection}
        onNotify={notifySap}
        onSelectScope={handleSelectScope}
        profileId={props?.profileId}
        scopeEnvironments={scopeEnvironments}
        scopeProjects={scopeProjects}
        section={props?.section}
        selectedEnvironmentId={selectedEnvironmentId}
        selectedProjectId={selectedProjectId}
      />
    </T3SapHostProvider>
  );
}

export interface SapNewThreadRouteSearch {
  readonly projectId?: ProjectId | undefined;
  readonly trkorr?: string | undefined;
  readonly jiraKey?: string | undefined;
  readonly jiraTitle?: string | undefined;
}

export function SapNewThreadRoutePage(props: { readonly search?: SapNewThreadRouteSearch }) {
  const { environmentId, availability } = useResolvedSapDefaultEnvironment();
  const connection = useSapAdeConnection(environmentId);
  const handleNewThread = useNewThreadHandler();
  const navigate = useNavigate();
  const router = useRouter();
  const search = props.search;

  const linkedIssue: SapAdeThreadIssueSummary | null = search?.jiraKey
    ? {
        tracker: "jira",
        displayKey: search.jiraKey,
        title: search.jiraTitle || search.jiraKey,
      }
    : null;

  const handleCancel = () => {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.history.back();
      return;
    }
    void navigate({ to: "/" });
  };

  const handleCreated = async (result: SapTransportThreadCreatedResult) => {
    if (environmentId === null || connection === null) return;
    void refreshSapBindingsSummary(environmentId, connection);
    const projects = readProjects();
    const envProjects = projects.filter((project) => project.environmentId === environmentId);
    const requestedId = result.projectId ?? search?.projectId;
    const matchedProject =
      (requestedId ? envProjects.find((project) => project.id === requestedId) : undefined) ??
      envProjects[0] ??
      projects[0];
    if (!matchedProject) {
      notifySap({
        title: "SAP ADE",
        body: "Не найден проект для создания треда.",
        tone: "error",
      });
      return;
    }
    const projectRef = scopeProjectRef(matchedProject.environmentId, matchedProject.id);
    const created = await handleNewThread(projectRef, {
      worktreePath: result.worktreePath,
      branch: result.branch,
      envMode: "worktree",
    });
    if (!created) return;
    useRightPanelStore
      .getState()
      .open(scopeThreadRef(matchedProject.environmentId, created.threadId), "sap");
    const store = useSapStore.getState();
    store.setActiveWorkspace(result.workspaceId);
    store.navigateWorktreeTab(result.workspaceId, "transports", result.trkorr);
  };

  if (connection === null || availability !== "enabled") {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-8 text-sm text-muted-foreground">
          {availability === "checking"
            ? "Проверка подключения SAP ADE..."
            : "SAP ADE недоступен для текущего окружения."}
        </div>
      </SidebarInset>
    );
  }

  return (
    <T3SapHostProvider
      availability={availability}
      environmentId={environmentId}
      navigation={{
        navigateBack: handleCancel,
        notify: notifySap,
        openSettings: () => void navigate({ to: "/settings/sap/landscape" }),
      }}
    >
      <SidebarInset className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-8">
          <SapTransportThreadDialog
            connection={connection}
            defaultProjectId={search?.projectId ?? null}
            linkedIssue={linkedIssue}
            initialTrkorr={search?.trkorr}
            onCreated={handleCreated}
            onCancel={handleCancel}
            onNavigateSettings={() => void navigate({ to: "/settings/sap/landscape" })}
          />
        </div>
      </SidebarInset>
    </T3SapHostProvider>
  );
}
