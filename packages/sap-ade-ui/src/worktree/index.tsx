import { DatabaseIcon, RefreshCwIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import type { MainTab } from "../core/models";
import type { SapWorktreePaneProps } from "../core/laneContracts";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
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

export function SapWorktreePane({
  workspaceId,
  workspace,
  attachable,
  client,
  nav,
  visible,
  activeTab,
  objectFilter,
}: SapWorktreePaneProps): ReactElement {
  const [taskClose, setTaskClose] = useState<"close" | "history" | null>(null);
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
        <SapEmptyState
          action={
            <SapButton onClick={() => void nav.refreshShellMetrics()} size="sm" variant="outline">
              <RefreshCwIcon aria-hidden />
              Обновить
            </SapButton>
          }
          description="Откройте локальный Git-worktree в T3 Code. Если дерево создано вне приложения, найдите его в списке worktree проекта."
          icon={DatabaseIcon}
          title="Нет открытого Git-worktree"
        />
      </div>
    );
  }

  const objects = data.packages ? packageObjects(data.packages) : [];
  const changedFiles = Object.values(data.objectChanges).filter(
    (change) => change.status !== "unchanged",
  ).length;
  const approvals = (workspace.agentRequests?.length ?? 0) + (workspace.transportCreation ? 1 : 0);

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

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <WorktreeHeader
        activeTab={activeTab}
        counts={{
          objects: objects.length,
          transports: workspace.transports.length,
          local: changedFiles,
          approvals,
        }}
        filter={objectFilter}
        onCloseTask={() => setTaskClose("close")}
        onFilterChange={(value) => nav.openWorktreeTab(activeTab, value)}
        onOpenHistory={() => setTaskClose("history")}
        onOpenSettings={() => nav.openSettings()}
        onTabChange={(tab) => nav.openWorktreeTab(tab)}
        profile={workspace.profile}
      />
      <CollisionRadarBanner collisions={data.collisions} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {renderTab(activeTab)}
      </div>
      <TaskCloseModal
        client={client}
        key={taskClose ?? "closed"}
        mode={taskClose ?? "close"}
        onClose={() => setTaskClose(null)}
        open={taskClose !== null}
        profile={workspace.profile}
        workspaceId={workspaceId}
      />
    </div>
  );
}

export function SapWorktreeLane(props: SapWorktreePaneProps): ReactElement {
  return <SapWorktreePane {...props} />;
}
