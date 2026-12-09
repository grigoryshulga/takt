/* oxlint-disable t3code/no-untranslated-copy -- SAP ADE uses fixed Russian domain copy outside T3Code's i18n catalog */
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import {
  SapBadgeIndicator,
  SapRightPanel,
  SapSettingsPage,
  SapTransportThreadDialog,
  useSapStore,
  type SapAdeThreadIssueSummary,
  type SapTransportThreadCreatedResult,
} from "@sap-ade/ui";
import { useEffect, useState } from "react";

import { SidebarInset } from "./components/ui/sidebar";
import { useNewThreadHandler } from "./hooks/useHandleNewThread";
import { useRightPanelStore } from "./rightPanelStore";
import {
  notifySap,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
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

export function SapRightPanelHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly projectId: ProjectId | undefined;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string, line?: number | undefined) => void;
}) {
  const connection = useSapAdeConnection(props.environmentId);
  const navigate = useNavigate();
  const [resolved, setResolved] = useState<{
    readonly key: string;
    readonly workspaceId: string | null;
  }>({ key: "", workspaceId: null });
  const workspaceRoot = props.workspaceRoot;
  const threadId = props.threadRef.threadId;
  const environmentId = props.environmentId;
  const requestKey = `${connection?.environmentId ?? ""}\n${workspaceRoot ?? ""}\n${threadId ?? ""}`;
  const workspaceId = resolved.key === requestKey ? resolved.workspaceId : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the canonical workspace id from the SAP RPC service and clears the previous worktree's badge
  useEffect(() => {
    if (connection === null || workspaceRoot === undefined) {
      recordSapActiveWorkspace(environmentId, null);
      return;
    }
    let active = true;
    void readSapWorkspaceId(connection, workspaceRoot, threadId).then((nextWorkspaceId) => {
      if (!active) return;
      recordSapActiveWorkspace(environmentId, nextWorkspaceId, threadId);
      setResolved({ key: requestKey, workspaceId: nextWorkspaceId });
    });
    return () => {
      active = false;
      recordSapActiveWorkspace(environmentId, null);
    };
  }, [connection, workspaceRoot, threadId, environmentId, requestKey]);

  if (connection === null || workspaceRoot === undefined) return null;
  return (
    <SapRightPanel
      workspaceId={workspaceId}
      workspaceRoot={workspaceRoot}
      projectId={props.projectId ?? null}
      threadId={threadId}
      connection={connection}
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
      onNotify={notifySap}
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
