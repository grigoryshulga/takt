import { LoaderCircleIcon, RefreshCwIcon, SettingsIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { loadDiffSnapshotPayload, type SapConnectionConfig } from "../core/sapApiClient";
import type { SapLaneNavigation, SapUiNotification } from "../core/laneContracts";
import {
  normalizeInspectorDocument,
  normalizeTableDocument,
  objectTypeCode,
  type DiffSnapshotPayload,
  type InspectorViewDocument,
  type TableViewDocument,
} from "../core/models";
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
  readonly projectId?: string | null | undefined;
  readonly threadId?: string | undefined;
  readonly connection: SapConnectionConfig;
  readonly visible: boolean;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
  readonly onOpenFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
  readonly onNavigateSettings?:
    | ((opts?: {
        readonly profileId?: string | undefined;
        readonly create?: boolean | undefined;
      }) => void)
    | undefined;
  readonly onNotify?: ((notification: SapUiNotification) => void) | undefined;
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
  onOpenFile,
  onNavigateSettings,
  onNotify,
  onInsertChatText,
  onRequestMaximize,
}: SapRightPanelProps) {
  const client = useSapClient(connection);
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const pending = useSapStore((state) => selectPendingApprovalCount(state, workspaceId));
  const callbacksRef = useRef<{
    onOpenLocalFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
    onOpenFile?: ((relativePath: string, line?: number | undefined) => void) | undefined;
    onNavigateSettings?: SapRightPanelProps["onNavigateSettings"];
  }>({});
  const onNotifyRef = useRef<SapRightPanelProps["onNotify"]>(onNotify);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps WS handlers on the host's latest callbacks without reconnecting
  useEffect(() => {
    callbacksRef.current = {
      onOpenLocalFile,
      onOpenFile,
      onNavigateSettings,
    };
    onNotifyRef.current = onNotify;
  }, [onOpenLocalFile, onOpenFile, onNavigateSettings, onNotify]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mirrors the host's active worktree in the SAP store
  useEffect(() => {
    useSapStore.getState().setActiveWorkspace(workspaceId);
  }, [workspaceId]);

  const reload = () => {
    if (!workspaceId) return;
    void useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
      workspaceRoot,
      projectId: projectId ?? undefined,
      threadId,
    });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the SAP route bound to this worktree from the RPC service
  useEffect(() => {
    if (!workspaceId) return;
    void useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
      workspaceRoot,
      projectId: projectId ?? undefined,
      threadId,
    });
  }, [client, workspaceId, workspaceRoot, projectId, threadId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards the SAP ADE WebSocket event stream into the shell store
  useEffect(() => {
    if (!workspaceId) return;
    const loadSnapshot = (token: string) => {
      void useSapStore.getState().runGuarded(workspaceId, "diff", async ({ isCurrent, signal }) => {
        try {
          const payload = await loadDiffSnapshotPayload(client, workspaceId, { token }, { signal });
          if (!isCurrent() || !payload) return;
          useSapStore.getState().openDiff(workspaceId, {
            ...payload,
            state: payload.state ?? "confirmed",
          });
        } catch {
          // Keep the cleared diff surface without a stale document.
        }
      });
    };
    return client.subscribeEvents((event) => {
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      const store = useSapStore.getState();
      switch (event.topic) {
        case "sap.view.opened": {
          const document = event.document;
          if (event.viewKind === "diff") {
            if (document) {
              const payload = document as DiffSnapshotPayload;
              store.openDiff(workspaceId, {
                ...payload,
                ...(event.token ? { token: event.token } : {}),
                ...(event.contentBytes !== undefined ? { contentBytes: event.contentBytes } : {}),
                ...(event.contentDigest ? { contentDigest: event.contentDigest } : {}),
              });
            } else {
              store.clearDiff(workspaceId);
              if (event.token) loadSnapshot(event.token);
            }
            break;
          }
          if (!document) {
            store.setSurface(workspaceId, event.viewKind);
            break;
          }
          if (event.viewKind === "inspector") {
            store.openInspector(
              workspaceId,
              normalizeInspectorDocument(
                document as Partial<InspectorViewDocument>,
                event.viewId || undefined,
              ),
            );
          } else {
            store.openTable(
              workspaceId,
              normalizeTableDocument(
                document as Partial<TableViewDocument>,
                event.viewId || undefined,
              ),
            );
          }
          break;
        }
        case "sap.openLocalFile": {
          const openLocal = callbacksRef.current.onOpenLocalFile ?? callbacksRef.current.onOpenFile;
          openLocal?.(event.relativePath, event.line);
          break;
        }
        case "sap.navigation":
          if (event.panel === "repository") {
            store.navigateRepository(workspaceId);
          } else if (event.panel === "operations") {
            store.navigateOperations(workspaceId);
          } else if (event.screen === "settings") {
            callbacksRef.current.onNavigateSettings?.();
          } else if (event.screen === "approvals") {
            store.navigateWorktreeTab(workspaceId, "approvals");
          } else if (event.screen === "close") {
            store.setTaskCloseMode(workspaceId, "close");
          } else if (event.screen === "refresh") {
            void store.loadWorkspaceContext(client, workspaceId, {
              workspaceRoot,
              projectId: projectId ?? undefined,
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
            projectId: projectId ?? undefined,
            threadId,
          });
          break;
        case "sap.notification": {
          const notification: SapUiNotification = {
            title: event.title ?? "SAP",
            ...(event.message ? { body: event.message } : {}),
            ...(event.tone ? { tone: event.tone } : {}),
          };
          onNotifyRef.current?.(notification);
          break;
        }
      }
    });
  }, [client, workspaceId, workspaceRoot, projectId, threadId]);

  if (!workspaceId) {
    return (
      <div className="flex h-full min-h-0 flex-col bg-background text-foreground" hidden={!visible}>
        <SapEmptyState compact title="Каталог не выбран" />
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
      const code = objectTypeCode(target.type);
      if (code === "CLAS" || code === "INTF") {
        useSapStore.getState().openInspector(workspaceId, {
          viewKind: "class",
          objectType: code,
          objectName: target.name,
        });
        return;
      }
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
      (onOpenLocalFile ?? onOpenFile)?.(relativePath, line);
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
    setTaskCloseMode(mode) {
      useSapStore.getState().setTaskCloseMode(workspaceId, mode);
    },
    async refreshShellMetrics() {
      await useSapStore.getState().loadWorkspaceContext(client, workspaceId, {
        workspaceRoot,
        projectId: projectId ?? undefined,
        threadId,
      });
    },
  };

  const workspace = slice?.workspace ?? null;
  const attachable = slice?.attachable ?? null;
  const tabs = surfaceTabs.map((tab) => ({
    id: tab.id,
    label: tab.label,
    ...(tab.id === "worktree" && pending > 0
      ? { badge: pending, badgeTone: "warning" as const }
      : {}),
  }));

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground"
      hidden={!visible}
    >
      <header
        className="flex min-h-10 shrink-0 flex-wrap items-center gap-1.5 border-border/60 border-b bg-background px-2 py-1"
        data-surface-subheader
      >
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
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {workspace ? <SapTargetBadge emphasizePrd profile={workspace.profile} /> : null}
          {slice?.loadingContext ? (
            <LoaderCircleIcon
              aria-label="Загрузка SAP"
              className="size-3.5 shrink-0 animate-spin text-muted-foreground"
            />
          ) : null}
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
            key={workspaceId}
            nav={nav}
            objectFilter={slice?.worktreeObjectFilter ?? ""}
            taskCloseMode={slice?.taskCloseMode ?? null}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : surface === "diff" ? (
          <SapDiffPane
            client={client}
            key={workspaceId}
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
            key={workspaceId}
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
            key={workspaceId}
            nav={nav}
            visible={visible}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : surface === "inspector" ? (
          <SapInspectorPane
            client={client}
            document={slice?.activeInspector ?? null}
            key={workspaceId}
            nav={nav}
            visible={visible}
            workspaceId={workspaceId}
          />
        ) : (
          <SapTablePane
            client={client}
            document={slice?.activeTable ?? null}
            key={workspaceId}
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
