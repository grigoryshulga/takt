import { RefreshCwIcon } from "lucide-react";
import type { ReactElement } from "react";
import type { MainTab } from "../core/models";
import type { SapWorktreePaneProps } from "../core/laneContracts";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapButton } from "../core/ui/SapButton";
import { SapLogoIcon } from "../core/ui/SapLogoIcon";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { TaskCloseModal } from "./TaskCloseModal";
import { useWorktreeData } from "./useWorktreeChanges";
import { packageObjects } from "./worktreeHelpers";
import { WorktreeApprovalsTab } from "./WorktreeApprovalsTab";
import { WorktreeAttachmentCard } from "./WorktreeAttachmentCard";
import { WorktreeHeader } from "./WorktreeHeader";
import { WorktreeLocalTab } from "./WorktreeLocalTab";
import { WorktreeObjectsTab } from "./WorktreeObjectsTab";
import { WorktreeTransportsTab } from "./WorktreeTransportsTab";

function SapWorktreeContent({
  workspaceId,
  workspace,
  attachable,
  client,
  nav,
  visible,
  activeTab,
  objectFilter,
  taskCloseMode,
}: SapWorktreePaneProps): ReactElement {
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const data = useWorktreeData({
    activeTab,
    client,
    visible,
    workspace,
    workspaceId,
  });

  if (!workspace) {
    if (attachable) {
      return (
        <div className="flex h-full min-h-0 flex-col">
          <WorktreeAttachmentCard
            attachable={attachable}
            client={client}
            nav={nav}
            onAttached={() => {
              void nav.refreshShellMetrics();
            }}
            workspaceId={workspaceId}
          />
        </div>
      );
    }
    return (
      <div className="flex h-full min-h-0 flex-col">
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto scrollbar-gutter-both p-6 text-balance text-center"
          data-slot="sap-empty-state"
        >
          <SapLogoIcon className="size-7 text-muted-foreground/60" />
          <div className="flex max-w-sm flex-col items-center gap-1">
            <div className="font-medium text-foreground text-sm">Нет открытого Git-worktree</div>
            <p className="text-muted-foreground text-xs">
              Откройте локальный Git-worktree в T3 Code. Если дерево создано вне приложения, найдите
              его в списке worktree проекта.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <SapButton onClick={() => void nav.refreshShellMetrics()} size="sm" variant="outline">
              <RefreshCwIcon aria-hidden />
              Обновить
            </SapButton>
          </div>
        </div>
      </div>
    );
  }

  const objects = data.packages ? packageObjects(data.packages) : [];
  const changedFiles = Object.values(data.objectChanges).filter(
    (change) => change.state === "uncommitted",
  ).length;
  const agentRequests = workspace.agentRequests ?? [];
  const creationDeduplicated =
    workspace.transportCreation &&
    !agentRequests.some((request) => request.id === workspace.transportCreation?.requestId);
  const approvals =
    agentRequests.length +
    (creationDeduplicated ? 1 : 0) +
    (slice?.unresolvedPlans.length ?? 0) +
    (slice?.orphanedRecoveryPlans.filter((plan) => plan.orphaned).length ?? 0);

  const renderTab = (tab: MainTab): ReactElement => {
    switch (tab) {
      case "transports":
        return (
          <WorktreeTransportsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        );
      case "local":
        return (
          <WorktreeLocalTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        );
      case "approvals":
        return (
          <WorktreeApprovalsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        );
      case "objects":
      default:
        return (
          <WorktreeObjectsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        );
    }
  };

  const showObjectsSubBar =
    (activeTab === "objects" || activeTab === "local") &&
    (changedFiles > 0 || activeTab === "local");

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground">
      <WorktreeHeader
        activeTab={activeTab}
        counts={{
          objects: objects.length,
          transports: workspace.transports.length,
          local: changedFiles,
          approvals,
        }}
        filter={objectFilter}
        onCloseTask={() => nav.setTaskCloseMode("close")}
        onFilterChange={(value) => nav.openWorktreeTab(activeTab, value)}
        onOpenHistory={() => nav.setTaskCloseMode("history")}
        onTabChange={(tab) => nav.openWorktreeTab(tab, "")}
      />
      <CollisionRadarBanner collisions={data.collisions} />
      {showObjectsSubBar ? (
        <div
          aria-label="Режим вкладки Объекты"
          className="flex shrink-0 items-center justify-between gap-2 border-border/50 border-b bg-muted/20 px-3.5 py-1.5"
          role="tablist"
        >
          <div className="inline-flex min-w-0 items-center gap-0.5 rounded-md bg-input/40 p-0.5">
            <button
              aria-selected={activeTab === "objects"}
              className={`inline-flex h-5.5 cursor-pointer items-center gap-1 rounded px-2 font-medium text-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                activeTab === "objects"
                  ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => nav.openWorktreeTab("objects", "")}
              role="tab"
              type="button"
            >
              <span>Все объекты</span>
              {objects.length > 0 ? (
                <span className="text-muted-foreground tabular-nums">{objects.length}</span>
              ) : null}
            </button>
            <button
              aria-selected={activeTab === "local"}
              className={`inline-flex h-5.5 cursor-pointer items-center gap-1 rounded px-2 font-medium text-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
                activeTab === "local"
                  ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                  : "text-muted-foreground hover:text-foreground"
              }`}
              onClick={() => nav.openWorktreeTab("local", "")}
              role="tab"
              type="button"
            >
              <span>Локальные правки</span>
              {changedFiles > 0 ? (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-warning/16 px-1 text-3xs text-warning-foreground tabular-nums">
                  {changedFiles}
                </span>
              ) : null}
            </button>
          </div>
        </div>
      ) : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {renderTab(activeTab)}
      </div>
      <TaskCloseModal
        client={client}
        key={`${workspaceId}:${taskCloseMode ?? "closed"}`}
        mode={taskCloseMode ?? "close"}
        onClose={() => nav.setTaskCloseMode(null)}
        open={taskCloseMode !== null}
        profile={workspace.profile}
        workspaceId={workspaceId}
      />
    </div>
  );
}

export function SapWorktreePane(props: SapWorktreePaneProps): ReactElement {
  return <SapWorktreeContent key={props.workspaceId} {...props} />;
}

export const SapWorktreeLane = SapWorktreePane;
export const SapWorktreeView = SapWorktreePane;
