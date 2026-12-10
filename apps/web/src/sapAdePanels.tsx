/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import {
  parseSapViewSurfaceId,
  SapBadgeIndicator,
  SapRightPanel,
  SapSettingsPage,
  SapTransportThreadDialog,
  SapViewSurfacePane,
  useSapClient,
  useSapStore,
  type SapAdeThreadIssueSummary,
  type SapConnectionConfig,
  type SapLaneNavigation,
  type SapTransportThreadCreatedResult,
  type SapViewDescriptor,
} from "@sap-ade/ui";
import { useEffect, useState } from "react";

import { SidebarInset } from "./components/ui/sidebar";
import { useNewThreadHandler } from "./hooks/useHandleNewThread";
import { useRightPanelStore } from "./rightPanelStore";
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
import { appendSapTextToComposer } from "./sapAde/sapChatBridge";
import { readProjects } from "./state/entities";

export function SapBadgeSlot(props: { readonly workspaceId: string }) {
  return (
    <SapBadgeIndicator
      className="pointer-events-none absolute -top-0.5 -right-0.5 ring-1 ring-background"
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

export function SapRightPanelHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly projectId: ProjectId | undefined;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
}) {
  const navigate = useNavigate();
  const { connection, workspaceId } = useResolvedSapPanelWorkspace(
    props.environmentId,
    props.threadRef,
    props.workspaceRoot,
  );
  const workspaceRoot = props.workspaceRoot;

  if (connection === null || workspaceRoot === undefined) return null;
  return (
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
      onRequestMaximize={(maximized) => {
        useRightPanelStore.getState().setMaximized(props.threadRef, maximized);
      }}
      onNotify={notifySap}
    />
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-closes unrecoverable malformed sap-view tabs after reload
  useEffect(() => {
    if (descriptor === null) {
      if (props.onCloseSurface) {
        props.onCloseSurface();
      } else {
        useRightPanelStore.getState().closeSurface(props.threadRef, props.surfaceId);
      }
    }
  }, [descriptor, props]);

  if (descriptor === null || connection === null || props.workspaceRoot === undefined) {
    return null;
  }

  return (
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
  const client = useSapClient(props.connection);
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
    void useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
      workspaceRoot,
      projectId: projectId ?? undefined,
      threadId,
    });
  }, [client, hasContext, projectId, threadId, workspaceId, workspaceRoot]);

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
    notify: notifySap,
    requestMaximize(maximized) {
      useRightPanelStore.getState().setMaximized(threadRef, maximized);
    },
    setTaskCloseMode(mode) {
      if (!workspaceId) return;
      useSapStore.getState().setTaskCloseMode(workspaceId, mode);
      useRightPanelStore.getState().open(threadRef, "sap");
    },
    async refreshShellMetrics() {
      if (!workspaceId) return;
      await useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
        workspaceRoot,
        projectId: projectId ?? undefined,
        threadId,
      });
    },
  };

  return (
    <SapViewSurfacePane
      client={client}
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
        tone: "warning",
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
