/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { useAtomValue } from "@effect/atom-react";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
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
  useQuietThreadShells,
  useThreadShell,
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
const DDIC_TYPES = new Set(["TTYP", "TABL", "STRU", "STRUCTURE", "INTTAB", "DTEL", "DOMA"]);
const normDdicType = (upper: string) =>
  upper === "STRUCTURE" || upper === "INTTAB" ? "STRU" : upper;
const normPath = (v: string) => v.trim().replaceAll("\\", "/").replace(/\/+$/, "");

function useResolvedSapPanelWorkspace(
  environmentId: EnvironmentId,
  threadRef: ScopedThreadRef,
  workspaceRoot: string | undefined,
  options?: {
    readonly projectId?: ProjectId | undefined;
    readonly serverThreadId?: string | null | undefined;
    readonly visible?: boolean | undefined;
  },
) {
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
    const clearTimer = () => {
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
    };

    const attempt = (forceRefresh = false) => {
      if (!active) return;
      if (forceRefresh) invalidateSapWorkspaceIdCache(environmentId, workspaceRoot);
      void readSapWorkspaceId(connection, workspaceRoot, effectiveThreadId, projectId).then(
        (nextId) => {
          if (!active) return;
          if (nextId !== null) {
            resolvedId = nextId;
            clearTimer();
            bindSapWorkspaceThread(nextId, threadRef);
            releaseWorkspace?.();
            releaseWorkspace = retainSapActiveWorkspace(environmentId, nextId, threadId);
            setResolved({ key: requestKey, workspaceId: nextId });
            return;
          }
          resolvedId = null;
          recordSapActiveWorkspace(environmentId, null);
          setResolved({ key: requestKey, workspaceId: null });
          const delay = WORKSPACE_RESOLVE_RETRY_DELAYS_MS[retryAttempt];
          if (delay !== undefined) {
            retryAttempt += 1;
            clearTimer();
            retryTimer = setTimeout(() => {
              retryTimer = null;
              attempt(true);
            }, delay);
          }
        },
      );
    };
    attempt(retryNonce > 0);
    const unsub = subscribeSapEnvironmentEvents(environmentId, connection, (ev) => {
      if (
        active &&
        resolvedId === null &&
        (ev.topic === "sap.binding.changed" ||
          ev.topic === "sap.settings.changed" ||
          ev.topic === "sap.status.changed")
      ) {
        retryAttempt = 0;
        attempt(true);
      }
    });
    return () => {
      active = false;
      clearTimer();
      unsub();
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
    )
      setRetryNonce((v) => v + 1);
  }, [visible, connection, workspaceRoot, workspaceId]);

  if (workspaceId !== null) bindSapWorkspaceThread(workspaceId, threadRef);
  return {
    connection,
    workspaceId,
    resolving: connection !== null && workspaceRoot !== undefined && resolved.key !== requestKey,
  };
}

function useSapAgentDispatcher(threadRef: ScopedThreadRef, workspaceId: string | null) {
  const threadShell = useThreadShell(threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const dispatchAgentAction = (event: SapAgentActionEvent): Promise<SapAgentDispatchResult> =>
    dispatchSapActionToAgent(threadRef, event, {
      workspaceId,
      threadShell,
      sendTurn: (input) => startTurn({ environmentId: threadRef.environmentId, input }),
    });
  const sendChatMessage = async (rawText: string): Promise<boolean> => {
    const text = rawText.trim();
    return text
      ? (await dispatchAgentAction({ kind: "custom", markdown: text, explicit: true })).status ===
          "sent"
      : false;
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
      sync: async ({ environment, ...rest }) => {
        const wireEnv = environment === "PRD" ? ("PROD" as const) : environment;
        await sapClient.request("sap.uiContext.set", {
          ...rest,
          ...(wireEnv !== undefined ? { environment: wireEnv } : {}),
        });
      },
    });
    const schedule = () => {
      const slice = useSapStore.getState().byWorkspaceId[workspaceId];
      const activeId = useRightPanelStore.getState().byThreadKey[threadKey]?.activeSurfaceId;
      sync.schedule(
        deriveSapUiModelContext({
          workspaceId,
          threadId: threadRef.threadId,
          slice,
          activeViewDescriptor:
            activeViewDescriptor ??
            (activeId?.startsWith("sap-view:") ? parseSapViewSurfaceId(activeId) : null),
          lastAction: slice?.lastAgentAction,
        }),
      );
    };
    schedule();
    const u1 = useSapStore.subscribe(schedule);
    const u2 = useRightPanelStore.subscribe(schedule);
    return () => {
      u1();
      u2();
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
  useSapUiContextSync({
    sapClient: useSapClient(props.connection),
    workspaceId: props.workspaceId,
    threadRef: props.threadRef,
    visible: props.visible,
  });
  return null;
}

function useSapCodeThemesValue() {
  const app = useRenderedAppearance();
  const active = useDiffThemeName(app);
  return {
    light: app === "light" ? active : DIFF_THEME_NAMES.light,
    dark: app === "dark" ? active : DIFF_THEME_NAMES.dark,
  };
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
  const cands = shells.filter((s) => s.environmentId === environmentId && s.id !== currentThreadId);
  if (cands.length === 0) return null;
  const prefix = `${environmentId}:`;
  const siblingPath = normPath(
    collision.siblingWorkspaceId.startsWith(prefix)
      ? collision.siblingWorkspaceId.slice(prefix.length)
      : collision.siblingWorkspaceId,
  );
  const siblingBranch = collision.siblingBranch?.trim();
  const siblingName = collision.siblingName.trim();
  const hit =
    (siblingPath
      ? cands.find((s) => s.worktreePath !== null && normPath(s.worktreePath) === siblingPath)
      : undefined) ??
    (siblingBranch ? cands.find((s) => s.branch?.trim() === siblingBranch) : undefined) ??
    (siblingName
      ? cands.find(
          (s) =>
            (s.worktreePath !== null &&
              normPath(s.worktreePath).split("/").at(-1) === siblingName) ||
            s.branch?.trim() === siblingName,
        )
      : undefined);
  return hit ? { threadId: hit.id, title: hit.title } : null;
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
    { projectId: props.projectId, serverThreadId: props.serverThreadId, visible: props.visible },
  );
  const { dispatchAgentAction, sendChatMessage } = useSapAgentDispatcher(
    props.threadRef,
    workspaceId,
  );

  const openLocalFile = (relativePath: string, line?: number) => {
    props.onOpenFile(relativePath, line);
    if (line !== undefined)
      useRightPanelStore.getState().openFile(props.threadRef, relativePath, line);
  };
  const openSettings = () => void navigate({ to: "/settings/sap/landscape" });
  const openThread = (targetThreadId: string) =>
    void navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: props.environmentId, threadId: targetThreadId },
    });
  const openPullRequests = (filter?: string) =>
    void navigate({
      to: "/pull-requests",
      search: {
        involvement: "all",
        state: "open",
        host: "sap-pr.local",
        ...(filter ? { q: filter } : {}),
      },
    });
  const setRightPanelMaximized = (m: boolean) =>
    useRightPanelStore.getState().setMaximized(props.threadRef, m);
  const insertComposerText = (text: string) => appendSapTextToComposer(props.threadRef, text);

  if (connection === null || props.workspaceRoot === undefined) return null;
  return (
    <T3SapHostProvider
      agent={{ dispatchAction: dispatchAgentAction, insertComposerText, sendChatMessage }}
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
          connection={connection}
          hostHandlesViews
          onDispatchAgentAction={dispatchAgentAction}
          onInsertChatText={insertComposerText}
          onNavigateSettings={openSettings}
          onNotify={notifySap}
          onOpenLocalFile={openLocalFile}
          onOpenPullRequests={openPullRequests}
          onOpenSapPr={(pr, opts) => {
            useSapStore.getState().hydratePrs([pr], { environmentId: props.environmentId });
            preloadPullRequestDetailPanel();
            const pid = props.projectId ?? readThreadShell(props.threadRef)?.projectId;
            if (!pid) return;
            const repo = pr.repository || `sap-pr/${pr.profileId}`;
            useRightPanelStore.getState().openPullRequest(props.threadRef, {
              environmentId: props.environmentId,
              projectId: pid,
              host: "sap-pr.local",
              repository: repo,
              number: pr.number,
              url: `https://sap-pr.local/${repo}/pull/${pr.number}`,
              ...(opts?.tab ? { detailTab: opts.tab } : {}),
            });
          }}
          onOpenThread={openThread}
          onRequestMaximize={setRightPanelMaximized}
          onSendChatMessage={sendChatMessage}
          projectId={props.projectId ?? null}
          resolveCollisionThread={(c) =>
            resolveCollisionThreadFromShells(
              c,
              props.environmentId,
              props.threadRef.threadId,
              threadShells,
            )
          }
          threadId={props.threadRef.threadId}
          visible={props.visible}
          workspaceId={workspaceId}
          workspaceRoot={props.workspaceRoot}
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
    { projectId: props.projectId, serverThreadId: props.serverThreadId, visible: props.visible },
  );
  const closeBroken = () =>
    props.onCloseSurface
      ? props.onCloseSurface()
      : useRightPanelStore.getState().closeSurface(props.threadRef, props.surfaceId);
  const isInvalid = descriptor === null;
  const { onCloseSurface, surfaceId, threadRef } = props;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-closes unrecoverable malformed sap-view tabs after reload
  useEffect(() => {
    if (isInvalid) {
      if (onCloseSurface) onCloseSurface();
      else useRightPanelStore.getState().closeSurface(threadRef, surfaceId);
    }
  }, [isInvalid, onCloseSurface, surfaceId, threadRef]);

  const codeThemes = useSapCodeThemesValue();
  if (descriptor === null || connection === null || props.workspaceRoot === undefined) return null;
  return (
    <SapCodeThemeProvider value={codeThemes}>
      <SapViewPanelBody
        connection={connection}
        descriptor={descriptor}
        onCloseSurface={closeBroken}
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
  const { workspaceId, threadRef, workspaceRoot, projectId } = props;
  const threadId = threadRef.threadId;
  const hasContext = useSapStore((s) => {
    const sl = workspaceId ? s.byWorkspaceId[workspaceId] : undefined;
    return Boolean(sl?.workspace || sl?.attachable || sl?.loadingContext || sl?.contextError);
  });
  const canNavigateBack = useSapStore((s) => selectCanNavigateBack(s, workspaceId));
  const canNavigateForward = useSapStore((s) => selectCanNavigateForward(s, workspaceId));
  const backHistoryLabel = useSapStore((s) => selectPreviousNavigationLabel(s, workspaceId));
  const forwardHistoryLabel = useSapStore((s) => selectNextNavigationLabel(s, workspaceId));

  const openObjDef = (
    target: {
      readonly type: string;
      readonly name: string;
      readonly profileId?: string | null | undefined;
      readonly method?: string | undefined;
      readonly line?: number | undefined;
      readonly scrollTop?: number | undefined;
    },
    skipHistory = false,
  ) => {
    if (!workspaceId) return;
    const store = useSapStore.getState();
    const upper = target.type.trim().toUpperCase();
    if (upper === "CLAS" || upper === "CLASS" || upper === "INTF" || upper === "INTERFACE") {
      bindSapWorkspaceThread(workspaceId, threadRef);
      store.openInspector(
        workspaceId,
        {
          viewKind: "class",
          objectType: upper === "INTERFACE" ? "INTF" : upper === "CLASS" ? "CLAS" : upper,
          objectName: target.name,
          ...(target.profileId ? { profileId: target.profileId } : {}),
          ...(target.method ? { initialMethod: target.method } : {}),
          ...(target.line !== undefined ? { highlightLine: target.line } : {}),
          ...(target.scrollTop !== undefined ? { scrollTop: target.scrollTop } : {}),
        },
        skipHistory ? { skipHistory: true } : undefined,
      );
      return;
    }
    if (DDIC_TYPES.has(upper)) {
      bindSapWorkspaceThread(workspaceId, threadRef);
      store.openDdicDefinition(
        workspaceId,
        { type: normDdicType(upper), name: target.name },
        {
          ...(target.profileId ? { profileId: target.profileId } : {}),
          ...(skipHistory ? { skipHistory: true } : {}),
        },
      );
      return;
    }
    store.navigateRepository(workspaceId, { inspectObject: { type: upper, name: target.name } });
    useRightPanelStore.getState().open(threadRef, "sap");
  };

  const restoreHistoryEntry = (entry: SapNavigationEntry | null) => {
    if (!entry || !workspaceId) return;
    const store = useSapStore.getState();
    bindSapWorkspaceThread(workspaceId, threadRef);
    restoreSapNavigationEntry(entry, {
      openSurface: (snap) => {
        store.restoreNavigationSurface(workspaceId, snap);
        useRightPanelStore.getState().open(threadRef, "sap");
      },
      openLocalFile: (rel, line) => {
        props.onOpenFile(rel, line);
        if (line !== undefined) useRightPanelStore.getState().openFile(threadRef, rel, line);
      },
      openDiffSurface: (opts) => {
        store.restoreNavigationDiff(workspaceId, opts?.diffKey);
        useRightPanelStore.getState().open(threadRef, "sap");
      },
      openObjectDefinition: (target) => openObjDef(target, true),
      openViewByKey: (viewKey, opts) => {
        const p = parseSapViewKey(viewKey);
        if (!p) return;
        const prof = p.profileId ? { profileId: p.profileId } : {};
        if (p.kind === "class")
          store.openInspector(
            workspaceId,
            {
              viewKind: "class",
              objectType: p.objectType,
              objectName: p.objectName,
              ...prof,
              ...(opts?.method ? { initialMethod: opts.method } : {}),
              ...(opts?.line !== undefined ? { highlightLine: opts.line } : {}),
              ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
            },
            { skipHistory: true },
          );
        else if (p.kind === "whereUsed")
          store.openInspector(
            workspaceId,
            {
              viewKind: "whereUsed",
              ...(p.objectType ? { objectType: p.objectType } : {}),
              objectName: p.objectName,
              ...prof,
            },
            { skipHistory: true },
          );
        else if (p.kind === "unit")
          store.openInspector(
            workspaceId,
            { viewKind: "unit", objectType: p.objectType, objectName: p.objectName, ...prof },
            { skipHistory: true },
          );
        else if (p.kind === "fm")
          store.openInspector(
            workspaceId,
            {
              viewKind: "fm",
              objectType: "FUNC",
              objectName: p.functionName,
              functionName: p.functionName,
              ...prof,
              ...(opts?.line !== undefined ? { highlightLine: opts.line } : {}),
              ...(opts?.scrollTop !== undefined ? { scrollTop: opts.scrollTop } : {}),
            },
            { skipHistory: true },
          );
        else if (p.kind === "table")
          store.openTable(workspaceId, { tableName: p.tableName, ...prof }, { skipHistory: true });
        else if (p.kind === "ddic")
          store.openDdicDefinition(
            workspaceId,
            { type: p.objectType, name: p.objectName },
            { ...prof, skipHistory: true },
          );
        else if (p.kind === "history")
          store.setHistoryTarget(
            workspaceId,
            { type: p.objectType, name: p.objectName },
            p.profileId,
          );
        else if (p.kind === "transport")
          store.openTransport(workspaceId, { trkorr: p.trkorr, ...prof });
      },
    });
  };

  const handleHistoryBack = () => {
    if (workspaceId) restoreHistoryEntry(useSapStore.getState().navigateHistoryBack(workspaceId));
  };
  const handleHistoryForward = () => {
    if (workspaceId)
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

  const withWs =
    <A extends unknown[]>(fn: (wsId: string, ...args: A) => void) =>
    (...args: A) => {
      if (workspaceId) {
        bindSapWorkspaceThread(workspaceId, threadRef);
        fn(workspaceId, ...args);
      }
    };
  const nav: SapLaneNavigation = {
    openDiff(payload) {
      if (!workspaceId) return;
      const orig = parseSapViewKey(props.descriptor.viewKey);
      const originEntry =
        orig && ["class", "fm", "table", "history", "transport"].includes(orig.kind)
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
    openInspector: withWs((wsId, doc) => useSapStore.getState().openInspector(wsId, doc)),
    closeInspector: () => {
      if (props.descriptor.kind !== "table" && props.descriptor.kind !== "history")
        props.onCloseSurface();
    },
    openTable: withWs((wsId, doc) => useSapStore.getState().openTable(wsId, doc)),
    closeTable: () => {
      if (props.descriptor.kind === "table") props.onCloseSurface();
    },
    navigateHistoryBack: handleHistoryBack,
    navigateHistoryForward: handleHistoryForward,
    canNavigateBack,
    canNavigateForward,
    backHistoryLabel: backHistoryLabel ?? undefined,
    forwardHistoryLabel: forwardHistoryLabel ?? undefined,
    recordNavigationEntry: (e) => {
      if (workspaceId) useSapStore.getState().pushNavigationHistory(workspaceId, e);
    },
    updateNavigationScroll: (s) => {
      if (workspaceId) useSapStore.getState().updateNavigationScroll(workspaceId, s);
    },
    openHistory: withWs((wsId, t) => useSapStore.getState().setHistoryTarget(wsId, t)),
    openDumpsList: withWs((wsId, o) => useSapStore.getState().openDumpsList(wsId, o)),
    openDump: withWs((wsId, t) => useSapStore.getState().openDump(wsId, t)),
    openAtc: withWs((wsId, t) => useSapStore.getState().openAtc(wsId, t)),
    openTransport: withWs((wsId, t) => useSapStore.getState().openTransport(wsId, t)),
    closeSapView: (vk) => {
      if (vk === props.descriptor.viewKey) props.onCloseSurface();
      else if (workspaceId) useSapStore.getState().closeSapView(workspaceId, vk);
    },
    openObjectDefinition: (t) => openObjDef(t, false),
    openWorktreeTab: (tab, filter, opts) => {
      if (workspaceId) {
        useSapStore.getState().navigateWorktreeTab(workspaceId, tab, filter, opts);
        useRightPanelStore.getState().open(threadRef, "sap");
      }
    },
    openOperations: () => void navigate({ to: "/settings/sap" }),
    openRepository: (q) => {
      if (workspaceId) {
        useSapStore.getState().navigateRepository(workspaceId, q !== undefined ? { query: q } : {});
        useRightPanelStore.getState().open(threadRef, "sap");
      }
    },
    openLocalFile: (rel, line) => {
      props.onOpenFile(rel, line);
      if (line !== undefined) useRightPanelStore.getState().openFile(threadRef, rel, line);
    },
    openSettings: (opts) =>
      void (opts?.profileId
        ? navigate({
            to: "/settings/sap/landscape/profiles/$profileId",
            params: { profileId: opts.profileId },
          })
        : navigate({ to: "/settings/sap/landscape" })),
    insertChatReference: (text) => appendSapTextToComposer(threadRef, text),
    sendChatMessage,
    dispatchAgentAction,
    notify: notifySap,
    requestMaximize: (m) => useRightPanelStore.getState().setMaximized(threadRef, m),
    refreshShellMetrics: async () => {
      if (workspaceId)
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

const SECTION_ROUTES: Record<
  SapSettingsSectionId,
  | "/settings/sap/landscape"
  | "/settings/sap/checks"
  | "/settings/sap/automation"
  | "/settings/sap/reporting"
  | "/settings/sap/advanced"
> = {
  landscape: "/settings/sap/landscape",
  checks: "/settings/sap/checks",
  automation: "/settings/sap/automation",
  reporting: "/settings/sap/reporting",
  advanced: "/settings/sap/advanced",
};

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
  if (connection === null || availability !== "enabled")
    return (
      <div className="flex flex-1 items-center justify-center p-6 text-sm text-muted-foreground">
        {availability === "checking"
          ? "Проверка подключения SAP ADE..."
          : "SAP ADE недоступен для подключённых окружений."}
      </div>
    );

  const enabledEnvSet = new Set(enabledEnvironmentIds);
  const eligible = environments.filter((e) => enabledEnvSet.has(e.environmentId));
  const scopeEnvironments: readonly SapScopeEnvironmentOption[] = eligible.map((env) => {
    const labels = settingsScopeEnvironmentLabels(env, eligible);
    const isLocal = env.environmentId === localEnvironmentId;
    return {
      environmentId: env.environmentId,
      label: labels.primary,
      secondary:
        eligible.length > 1
          ? labels.secondary || settingsScopeEnvironmentAddress(env) || undefined
          : undefined,
      isLocal,
      online: env.connection.phase === "connected",
      kind: isLocal ? "local" : "remote",
      connection: connectionsByEnvId.get(env.environmentId),
    };
  });
  const scopeProjects: readonly SapScopeProjectOption[] = (settingsScope?.groups ?? []).map(
    (g) => ({
      id: g.projectKey,
      label: g.displayName,
      secondary: g.workspaceRoot,
      byEnvironmentId: Object.fromEntries(
        g.memberProjects.map((m) => [
          m.environmentId,
          { projectId: m.id, workspaceRoot: m.workspaceRoot },
        ]),
      ),
    }),
  );
  const selectedProjectId = settingsScope?.search.project ?? SAP_SCOPE_ALL_PROJECTS;
  const selectedEnvironmentId = settingsScope?.search.machine ?? SAP_SCOPE_ALL_ENVIRONMENTS;

  const handleNavigateSection = (
    section: SapSettingsSectionId,
    opts?: { readonly profileId?: string | undefined },
  ) => {
    if (section === "landscape" && opts?.profileId)
      void navigate({
        to: "/settings/sap/landscape/profiles/$profileId",
        params: { profileId: opts.profileId },
        search: (prev) => prev,
      });
    else void navigate({ to: SECTION_ROUTES[section], search: (prev) => prev, replace: false });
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
        activeWorkspaceId={activeWorkspaceId}
        connection={connection}
        key={environmentId ?? undefined}
        onNavigateSection={handleNavigateSection}
        onNotify={notifySap}
        onSelectScope={
          settingsScope
            ? (next) => {
                let updated = settingsScope.search;
                if (next.projectId !== selectedProjectId)
                  updated = selectProjectAxis(updated, next.projectId);
                if (next.environmentId !== selectedEnvironmentId)
                  updated = selectEnvironmentAxis(updated, next.environmentId);
                settingsScope.selectScope(updated);
              }
            : undefined
        }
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
    ? { tracker: "jira", displayKey: search.jiraKey, title: search.jiraTitle || search.jiraKey }
    : null;
  const handleCancel = () => {
    if (typeof window !== "undefined" && window.history.length > 1) router.history.back();
    else void navigate({ to: "/" });
  };

  const handleCreated = async (result: SapTransportThreadCreatedResult) => {
    if (environmentId === null || connection === null) return;
    void refreshSapBindingsSummary(environmentId, connection);
    const projects = readProjects();
    const envProjects = projects.filter((p) => p.environmentId === environmentId);
    const requestedId = result.projectId ?? search?.projectId;
    const matched =
      (requestedId ? envProjects.find((p) => p.id === requestedId) : undefined) ??
      envProjects[0] ??
      projects[0];
    if (!matched) {
      notifySap({ title: "SAP ADE", body: "Не найден проект для создания треда.", tone: "error" });
      return;
    }
    const created = await handleNewThread(scopeProjectRef(matched.environmentId, matched.id), {
      worktreePath: result.worktreePath,
      branch: result.branch,
      envMode: "worktree",
    });
    if (!created) return;
    useRightPanelStore
      .getState()
      .open(scopeThreadRef(matched.environmentId, created.threadId), "sap");
    const store = useSapStore.getState();
    store.setActiveWorkspace(result.workspaceId);
    store.navigateWorktreeTab(result.workspaceId, "transports", result.trkorr);
  };

  if (connection === null || availability !== "enabled")
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both">
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-8 text-sm text-muted-foreground">
          {availability === "checking"
            ? "Проверка подключения SAP ADE..."
            : "SAP ADE недоступен для текущего окружения."}
        </div>
      </SidebarInset>
    );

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
            initialTrkorr={search?.trkorr}
            linkedIssue={linkedIssue}
            onCancel={handleCancel}
            onCreated={handleCreated}
            onNavigateSettings={() => void navigate({ to: "/settings/sap/landscape" })}
          />
        </div>
      </SidebarInset>
    </T3SapHostProvider>
  );
}
