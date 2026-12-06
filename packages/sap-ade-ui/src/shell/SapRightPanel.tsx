import { DatabaseIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useEffect } from "react";
import type { SapConnectionConfig } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { DiffSnapshotPayload, InspectorViewDocument, TableViewDocument } from "../core/models";
import {
  useSapStore,
  selectPendingApprovalCount,
  selectWorkspaceSlice,
  type SapSurfaceMode,
} from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapDiffPane } from "../diff/index";
import { SapInspectorPane } from "../inspector/index";
import { SapOperationsPane } from "../operations/index";
import { ObjectHistoryModal, SapRepositoryPane } from "../repository/index";
import { SapTablePane } from "../table/index";
import { SapWorktreePane } from "../worktree/index";
import { useSapClient } from "./useSapClient";

interface SurfaceTab {
  readonly id: SapSurfaceMode;
  readonly label: string;
}

const surfaceTabs: readonly SurfaceTab[] = [
  { id: "worktree", label: "Worktree" },
  { id: "diff", label: "Diff SAP" },
  { id: "operations", label: "Операции" },
  { id: "repository", label: "Репозиторий" },
  { id: "inspector", label: "Инспектор" },
  { id: "table", label: "Таблица" },
];

export interface SapRightPanelProps {
  /** Canonical workspace id, for example `${environmentId}:${workspaceRoot}`; null when no worktree is open. */
  readonly workspaceId: string | null;
  readonly workspaceRoot?: string | undefined;
  readonly projectId?: string | undefined;
  readonly threadId?: string | undefined;
  readonly connection: SapConnectionConfig;
  readonly visible: boolean;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
  readonly onNavigateSettings?:
    | ((opts?: {
        readonly profileId?: string | undefined;
        readonly create?: boolean | undefined;
      }) => void)
    | undefined;
  readonly onInsertChatText?: ((text: string) => void) | undefined;
  readonly onRequestMaximize?: ((maximized: boolean) => void) | undefined;
}

export function SapRightPanel({
  workspaceId,
  workspaceRoot,
  projectId,
  threadId,
  connection,
  visible,
  onOpenLocalFile,
  onNavigateSettings,
  onInsertChatText,
  onRequestMaximize,
}: SapRightPanelProps) {
  const client = useSapClient(connection);
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const pending = useSapStore((state) => selectPendingApprovalCount(state, workspaceId));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the host's active worktree in the SAP store
  useEffect(() => {
    useSapStore.getState().setActiveWorkspace(workspaceId);
  }, [workspaceId]);

  const reload = () => {
    if (!workspaceId) return;
    void useSapStore
      .getState()
      .loadWorkspaceContext(client, workspaceId, { workspaceRoot, projectId, threadId });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the SAP route bound to this worktree from the RPC service
  useEffect(() => {
    if (!workspaceId) return;
    void useSapStore
      .getState()
      .loadWorkspaceContext(client, workspaceId, { workspaceRoot, projectId, threadId });
  }, [client, workspaceId, workspaceRoot, projectId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards the SAP ADE WebSocket event stream into the shell store
  useEffect(() => {
    if (!workspaceId) return;
    return client.subscribeEvents((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      const store = useSapStore.getState();
      switch (event.topic) {
        case "sap.view.opened": {
          const document = event.document;
          if (!document) {
            store.setSurface(workspaceId, event.viewKind);
            break;
          }
          if (event.viewKind === "diff") {
            store.openDiff(workspaceId, document as DiffSnapshotPayload);
          } else if (event.viewKind === "inspector") {
            store.openInspector(workspaceId, document as InspectorViewDocument);
          } else {
            store.openTable(workspaceId, document as TableViewDocument);
          }
          break;
        }
        case "sap.openLocalFile":
          onOpenLocalFile?.(event.relativePath, event.line);
          break;
        case "sap.navigation":
          if (event.panel === "repository") {
            store.navigateRepository(workspaceId);
          } else if (event.panel === "operations") {
            store.navigateOperations(workspaceId);
          } else if (event.screen === "settings") {
            onNavigateSettings?.();
          } else if (event.screen === "approvals") {
            store.navigateWorktreeTab(workspaceId, "approvals");
          } else if (event.screen === "refresh") {
            void store.loadWorkspaceContext(client, workspaceId, {
              workspaceRoot,
              projectId,
              threadId,
            });
          } else {
            store.setSurface(workspaceId, "worktree");
          }
          break;
        case "sap.status.changed":
          store.applyStatusPatch(workspaceId, event);
          break;
        case "sap.binding.changed":
        case "sap.operations.changed":
        case "sap.agent.changed":
          void store.loadWorkspaceContext(client, workspaceId, {
            workspaceRoot,
            projectId,
            threadId,
          });
          break;
        case "sap.notification":
          break;
      }
    });
  }, [
    client,
    workspaceId,
    workspaceRoot,
    projectId,
    threadId,
    onOpenLocalFile,
    onNavigateSettings,
  ]);

  if (!workspaceId) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground" hidden={!visible}>
        <SapEmptyState
          description="Откройте рабочий каталог или тред, чтобы привязать его к профилю SAP."
          icon={DatabaseIcon}
          title="SAP не выбран"
        />
      </div>
    );
  }

  const surface = slice?.activeSurface ?? "worktree";
  const nav: SapLaneNavigation = {
    openDiff(payload) {
      useSapStore.getState().openDiff(workspaceId, payload);
    },
    openInspector(document) {
      useSapStore.getState().openInspector(workspaceId, document);
    },
    openTable(document) {
      useSapStore.getState().openTable(workspaceId, document);
    },
    openHistory(target) {
      useSapStore.getState().setHistoryTarget(workspaceId, target);
    },
    openObjectDefinition(target) {
      useSapStore.getState().navigateRepository(workspaceId, { inspectObject: target });
    },
    openWorktreeTab(tab, filterObject) {
      useSapStore.getState().navigateWorktreeTab(workspaceId, tab, filterObject);
    },
    openOperations(tab) {
      useSapStore.getState().navigateOperations(workspaceId, tab);
    },
    openRepository(initialQuery) {
      useSapStore
        .getState()
        .navigateRepository(workspaceId, initialQuery !== undefined ? { query: initialQuery } : {});
    },
    openLocalFile(relativePath, line) {
      onOpenLocalFile?.(relativePath, line);
    },
    openSettings(opts) {
      onNavigateSettings?.(opts);
    },
    insertChatReference(text) {
      onInsertChatText?.(text);
    },
    requestMaximize(maximized) {
      onRequestMaximize?.(maximized);
    },
    async refreshShellMetrics() {
      await useSapStore
        .getState()
        .loadWorkspaceContext(client, workspaceId, { workspaceRoot, projectId, threadId });
    },
  };

  const workspace = slice?.workspace ?? null;
  const attachable = slice?.attachable ?? null;
  const tabs = surfaceTabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    ...(tab.id === "worktree" && pending > 0 ? { badge: pending } : {}),
  }));

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      hidden={!visible}
    >
      <header className="flex shrink-0 flex-col gap-1.5 border-border/64 border-b px-2 py-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="font-semibold text-xs">SAP</span>
          {workspace ? (
            <SapTargetBadge emphasizePrd profile={workspace.profile} />
          ) : (
            <span className="text-muted-foreground text-2xs">Не привязано</span>
          )}
          {slice?.loadingContext ? (
            <span className="text-muted-foreground text-2xs">Загрузка…</span>
          ) : null}
          <span className="min-w-0 flex-1" />
          <SapIconButton
            icon={RefreshCwIcon}
            label="Обновить SAP"
            onClick={reload}
            size="icon-sm"
          />
          <SapIconButton
            icon={SettingsIcon}
            label="Настройки SAP"
            onClick={() => onNavigateSettings?.()}
            size="icon-sm"
          />
        </div>
        <SapTabs
          ariaLabel="Разделы SAP"
          items={tabs}
          onValueChange={(id) => {
            const next = id as SapSurfaceMode;
            useSapStore.getState().setSurface(workspaceId, next);
            if (next === "diff" || next === "table") onRequestMaximize?.(true);
          }}
          size="sm"
          value={surface}
        />
      </header>

      {slice?.contextError ? (
        <div className="shrink-0 px-2 pt-2">
          <SapAlert
            action={
              <SapButton onClick={reload} size="xs" variant="outline">
                Повторить
              </SapButton>
            }
            title="Маршрут SAP недоступен"
            tone="warning"
          >
            {slice.contextError}
          </SapAlert>
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {surface === "worktree" ? (
          <SapWorktreePane
            activeTab={slice?.worktreeTab ?? "objects"}
            attachable={attachable}
            client={client}
            nav={nav}
            objectFilter={slice?.worktreeObjectFilter ?? ""}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : surface === "diff" ? (
          <SapDiffPane
            client={client}
            nav={nav}
            onDecisionSettled={reload}
            payload={slice?.activeDiff ?? null}
            visible={visible}
            workspaceId={workspaceId}
          />
        ) : surface === "operations" ? (
          <SapOperationsPane
            attachable={attachable}
            client={client}
            initialTab={slice?.operationsInitialTab}
            nav={nav}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : surface === "repository" ? (
          <SapRepositoryPane
            attachable={attachable}
            client={client}
            initialQuery={slice?.repositoryInitialQuery}
            inspectObject={slice?.inspectObjectTarget}
            nav={nav}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : surface === "inspector" ? (
          <SapInspectorPane
            client={client}
            document={slice?.activeInspector ?? null}
            nav={nav}
            visible={visible}
            workspaceId={workspaceId}
          />
        ) : (
          <SapTablePane
            client={client}
            document={slice?.activeTable ?? null}
            nav={nav}
            visible={visible}
            workspaceId={workspaceId}
          />
        )}
      </div>

      <ObjectHistoryModal
        client={client}
        nav={nav}
        onClose={() => useSapStore.getState().setHistoryTarget(workspaceId, null)}
        profile={workspace?.profile}
        target={slice?.historyTarget ?? null}
        workspaceId={workspaceId}
      />
    </div>
  );
}
