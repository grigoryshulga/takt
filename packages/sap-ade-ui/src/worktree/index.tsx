import { RefreshCwIcon } from "lucide-react";
import { useState, type ReactElement } from "react";
import type { MainTab, Workspace } from "../core/models";
import type { SapWorktreePaneProps } from "../core/laneContracts";
import { selectWorkspaceSlice, useSapStore, type WorkspaceSapSlice } from "../core/sapStore";
import { SapButton } from "../core/ui/SapButton";
import { SapLogoIcon } from "../core/ui/SapLogoIcon";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { TaskCloseModal } from "./TaskCloseModal";
import { buildUnifiedObjectTree, countUnifiedObjects } from "./unifiedObjectsModel";
import { useWorktreeData } from "./useWorktreeChanges";
import { WorktreeApprovalsTab } from "./WorktreeApprovalsTab";
import { WorktreeAttachmentCard } from "./WorktreeAttachmentCard";
import { WorktreeHeader } from "./WorktreeHeader";
import { WorktreeObjectsTab } from "./WorktreeObjectsTab";
import { WorktreeTransportsTab } from "./WorktreeTransportsTab";

export function resolveWorktreeApprovalsCount(
  slice: WorkspaceSapSlice | null,
  workspace: Workspace,
): number {
  if (slice && slice.reportedPendingApprovals !== null) {
    return slice.reportedPendingApprovals;
  }
  const agentRequests = workspace.agentRequests ?? [];
  const creationDeduplicated =
    workspace.transportCreation &&
    !agentRequests.some((request) => request.id === workspace.transportCreation?.requestId);
  const agentCount = slice?.workspace
    ? Math.max(slice.activeAgentRequests, agentRequests.length)
    : agentRequests.length;
  const creationCount = slice?.workspace
    ? Math.max(slice.unresolvedTransportCreation, creationDeduplicated ? 1 : 0)
    : creationDeduplicated
      ? 1
      : 0;
  return (
    agentCount +
    creationCount +
    (slice?.unresolvedPlans.length ?? 0) +
    (slice?.orphanedRecoveryPlans.filter((plan) => plan.orphaned).length ?? 0)
  );
}

function SapWorktreeContent({
  workspaceId,
  workspace,
  attachable,
  client,
  nav,
  visible,
  activeTab,
  objectFilter,
  onlyChanged,
  onOnlyChangedChange,
  taskCloseMode,
}: SapWorktreePaneProps): ReactElement {
  const slice = useSapStore((state) => selectWorkspaceSlice(state, workspaceId));
  const [approvalsRefreshNonce, setApprovalsRefreshNonce] = useState(0);
  const [localOnlyChanged, setLocalOnlyChanged] = useState(activeTab === "local");
  const effectiveTab: MainTab = activeTab === "local" ? "objects" : activeTab;
  const effectiveOnlyChanged = activeTab === "local" ? true : (onlyChanged ?? localOnlyChanged);

  const handleOnlyChangedChange = (value: boolean) => {
    if (activeTab === "local") {
      nav.openWorktreeTab("objects", objectFilter, { onlyChanged: value });
      return;
    }
    if (onOnlyChangedChange) onOnlyChangedChange(value);
    else setLocalOnlyChanged(value);
  };

  const data = useWorktreeData({
    activeTab: effectiveTab,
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

  const unifiedGroups = buildUnifiedObjectTree({
    packages: data.packages,
    packageTransport: data.packageTransport,
    objectChanges: data.objectChanges,
    localList: data.localList,
    baselines: workspace.baselines,
  });
  const unifiedCounts = countUnifiedObjects(unifiedGroups);
  const approvals = resolveWorktreeApprovalsCount(slice, workspace);

  const handleRefresh = () => {
    switch (effectiveTab) {
      case "transports":
        void data.refreshTransports();
        void data.refreshPackages();
        void data.refreshObjectChanges();
        break;
      case "approvals":
        setApprovalsRefreshNonce((current) => current + 1);
        void nav.refreshShellMetrics();
        break;
      case "objects":
      default:
        void data.refreshPackages();
        void data.refreshObjectChanges();
        void data.refreshLocalList?.({ force: true });
        void data.refreshCollisions();
        break;
    }
  };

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
      case "approvals":
        return (
          <WorktreeApprovalsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            refreshNonce={approvalsRefreshNonce}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        );
      case "objects":
      case "local":
      default:
        return (
          <WorktreeObjectsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            onOnlyChangedChange={handleOnlyChangedChange}
            onlyChanged={effectiveOnlyChanged}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        );
    }
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground">
      <WorktreeHeader
        activeTab={effectiveTab}
        counts={{
          objects: unifiedCounts.totalObjects,
          transports: workspace.transports.length,
          local: unifiedCounts.changedObjects,
          approvals,
        }}
        filter={objectFilter}
        onCloseTask={() => nav.setTaskCloseMode("close")}
        onFilterChange={(value) => nav.openWorktreeTab(effectiveTab, value)}
        onOpenHistory={() => nav.setTaskCloseMode("history")}
        onRefresh={handleRefresh}
        onTabChange={(tab) => nav.openWorktreeTab(tab, "")}
      />
      <CollisionRadarBanner collisions={data.collisions} />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {renderTab(effectiveTab)}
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
