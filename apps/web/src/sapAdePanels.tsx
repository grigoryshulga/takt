/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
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
  parseSapViewSurfaceId,
  SapBadgeIndicator,
  SapCodeThemeProvider,
  SapRightPanel,
  SapSettingsPage,
  SapTransportThreadDialog,
  SapViewSurfacePane,
  useSapClient,
  useSapStore,
  type Collision,
  type SapAdeThreadIssueSummary,
  type SapAgentActionEvent,
  type SapAgentDispatchResult,
  type SapApiClient,
  type SapCollisionThreadTarget,
  type SapConnectionConfig,
  type SapLaneNavigation,
  type SapTransportThreadCreatedResult,
  type SapViewDescriptor,
} from "@sap-ade/ui";
import { useEffect, useState } from "react";

import { SidebarInset } from "./components/ui/sidebar";
import { useNewThreadHandler } from "./hooks/useHandleNewThread";
import { useRenderedAppearance } from "./hooks/useTheme";
import { DIFF_THEME_NAMES, useDiffThemeName } from "./lib/diffRendering";
import { rightPanelHostRef, useRightPanelStore } from "./rightPanelStore";
import {
  bindSapWorkspaceThread,
  notifySap,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
  retainSapActiveWorkspace,
  useResolvedSapDefaultEnvironment,
  useResolvedSapSettingsEnvironment,
  useSapActiveWorkspaceId,
  useSapAdeConnection,
} from "./sapAde";
import { refreshSapBindingsSummary } from "./sapAde/sapBindingsStore";
import { appendSapTextToComposer, dispatchSapActionToAgent } from "./sapAde/sapChatBridge";
import { readProjects, useThreadShell, useThreadShells } from "./state/entities";
import { threadEnvironment } from "./state/threads";
import { useOrchestrationCommand } from "./state/use-orchestration-command";

export function SapBadgeSlot(props: { readonly workspaceId: string }) {
  return (
    <SapBadgeIndicator
      className="pointer-events-none absolute -top-0.5 -right-1 size-[5px] ring-1 ring-background"
      size="dot"
      workspaceId={props.workspaceId}
    />
  );
}

function useResolvedSapPanelWorkspace(
  environmentId: EnvironmentId,
  threadRef: ScopedThreadRef,
  workspaceRoot: string | undefined,
): {
  readonly connection: SapConnectionConfig | null;
  readonly workspaceId: string | null;
} {
  const connection = useSapAdeConnection(environmentId);
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly workspaceId: string | null;
  }>({ key: "", workspaceId: null });
  const threadId = threadRef.threadId;
  const requestKey = `${connection?.environmentId ?? ""}\n${workspaceRoot ?? ""}\n${threadId ?? ""}`;
  const workspaceId = resolved.key === requestKey ? resolved.workspaceId : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the canonical workspace id from the SAP RPC service and binds the host thread ref
  useEffect(() => {
    if (connection === null || workspaceRoot === undefined) {
      recordSapActiveWorkspace(environmentId, null);
      return;
    }
    let active = true;
    let releaseWorkspace: (() => void) | null = null;
    void readSapWorkspaceId(connection, workspaceRoot, threadId).then((nextWorkspaceId) => {
      if (!active) return;
      if (nextWorkspaceId !== null) {
        bindSapWorkspaceThread(nextWorkspaceId, threadRef);
        releaseWorkspace = retainSapActiveWorkspace(environmentId, nextWorkspaceId, threadId);
      } else {
        recordSapActiveWorkspace(environmentId, null);
      }
      setResolved({ key: requestKey, workspaceId: nextWorkspaceId });
    });
    return () => {
      active = false;
      releaseWorkspace?.();
    };
  }, [connection, workspaceRoot, threadId, threadRef, environmentId, requestKey]);

  if (workspaceId !== null) {
    bindSapWorkspaceThread(workspaceId, threadRef);
  }

  return { connection, workspaceId };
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
        await sapClient.request("sap.uiContext.set", context);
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

export function resolveCollisionThreadFromShells(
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
  readonly workspaceRoot: string | undefined;
  readonly projectId: ProjectId | undefined;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
}) {
  const navigate = useNavigate();
  const threadShells = useThreadShells();
  const codeThemes = useSapCodeThemesValue();
  const { connection, workspaceId } = useResolvedSapPanelWorkspace(
    props.environmentId,
    props.threadRef,
    props.workspaceRoot,
  );
  const { dispatchAgentAction, sendChatMessage } = useSapAgentDispatcher(
    props.threadRef,
    workspaceId,
  );
  const workspaceRoot = props.workspaceRoot;

  if (connection === null || workspaceRoot === undefined) return null;
  return (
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
        onOpenLocalFile={(relativePath, line) => {
          props.onOpenFile(relativePath, line);
          if (line !== undefined) {
            useRightPanelStore.getState().openFile(props.threadRef, relativePath, line);
          }
        }}
        onNavigateSettings={() => void navigate({ to: "/settings/sap" })}
        onInsertChatText={(text) => {
          appendSapTextToComposer(props.threadRef, text);
        }}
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
        onOpenThread={(targetThreadId) => {
          void navigate({
            to: "/$environmentId/$threadId",
            params: { environmentId: props.environmentId, threadId: targetThreadId },
          });
        }}
        onRequestMaximize={(maximized) => {
          useRightPanelStore.getState().setMaximized(props.threadRef, maximized);
        }}
        onNotify={notifySap}
      />
    </SapCodeThemeProvider>
  );
}

export function SapViewPanelHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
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
      useSapStore.getState().openDiff(workspaceId, payload);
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
    openObjectDefinition(target) {
      if (!workspaceId) return;
      const upper = target.type.trim().toUpperCase();
      if (upper === "CLAS" || upper === "CLASS" || upper === "INTF" || upper === "INTERFACE") {
        bindSapWorkspaceThread(workspaceId, threadRef);
        useSapStore.getState().openInspector(workspaceId, {
          viewKind: "class",
          objectType: upper === "INTERFACE" ? "INTF" : upper === "CLASS" ? "CLAS" : upper,
          objectName: target.name,
        });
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
    openOperations(tab) {
      if (!workspaceId) return;
      useSapStore.getState().navigateOperations(workspaceId, tab);
      useRightPanelStore.getState().open(threadRef, "sap");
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
    openSettings() {
      void navigate({ to: "/settings/sap" });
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
    <SapViewSurfacePane
      client={sapClient}
      nav={nav}
      onInvalidViewKey={() => props.onCloseSurface()}
      viewKey={props.descriptor.viewKey}
      visible={props.visible}
      workspaceId={workspaceId}
    />
  );
}

export function SapSettingsRoutePage() {
  const { environmentId, availability } = useResolvedSapSettingsEnvironment();
  const connection = useSapAdeConnection(environmentId);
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
  return (
    <SapSettingsPage
      key={environmentId ?? undefined}
      activeWorkspaceId={activeWorkspaceId}
      connection={connection}
      onNotify={notifySap}
    />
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
    <SidebarInset className="h-dvh min-h-0 overflow-y-auto scrollbar-gutter-both">
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6 px-5 py-8">
        <SapTransportThreadDialog
          connection={connection}
          defaultProjectId={search?.projectId ?? null}
          linkedIssue={linkedIssue}
          initialTrkorr={search?.trkorr}
          onCreated={handleCreated}
          onCancel={handleCancel}
          onNavigateSettings={() => void navigate({ to: "/settings/sap" })}
        />
      </div>
    </SidebarInset>
  );
}
