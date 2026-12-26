import { RefreshCwIcon } from "lucide-react";
import type { ReactElement } from "react";
import type { SapWorktreePaneProps } from "../core/laneContracts";
import { normalizeWorktreeTab } from "../core/models";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { useSapStore } from "../core/sapStore";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { useWorktreeData } from "./useWorktreeChanges";
import { WorktreeObjectsTab } from "./WorktreeObjectsTab";
import { WorktreeTransportsTab } from "./WorktreeTransportsTab";

function SapWorktreeContent({
  workspaceId,
  workspace,
  client,
  nav,
  visible,
  activeTab,
  objectFilter,
  onlyChanged,
  onOnlyChangedChange,
}: SapWorktreePaneProps): ReactElement {
  const effectiveTab = normalizeWorktreeTab(activeTab);
  const data = useWorktreeData({
    activeTab: effectiveTab,
    client,
    visible,
    workspace,
    workspaceId,
  });
  const refreshAction = useAsyncAction(async () => {
    await nav.refreshShellMetrics();
  });

  if (!workspace) {
    return (
      <SapEmptyState
        action={
          <SapButton
            actionStatus={refreshAction.status}
            onClick={() => void refreshAction.run()}
            pending={refreshAction.pending}
            size="sm"
            variant="outline"
          >
            <RefreshCwIcon aria-hidden />
            Обновить
          </SapButton>
        }
        description="Откройте локальный Git-worktree в T3 Code."
        title="Нет открытого Git-worktree"
      />
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground">
      <CollisionRadarBanner
        collisions={data.collisions}
        environment={normalizeSapLandscapeEnv(workspace.profile)}
        onOpenThread={nav.openThread}
        onWarnAgent={async (collisions) => {
          const out = await dispatchSapAgentActionViaNav(
            nav,
            {
              kind: "worktree_collision",
              collisions,
              environment: normalizeSapLandscapeEnv(workspace.profile),
              explicit: true,
            },
            useSapStore.getState().agentDeliveryMode,
          );
          return out.status !== "empty";
        }}
        resolveCollisionThread={nav.resolveCollisionThread}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {effectiveTab === "transports" ? (
          <WorktreeTransportsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        ) : (
          <WorktreeObjectsTab
            client={client}
            data={data}
            filter={objectFilter}
            nav={nav}
            onOnlyChangedChange={onOnlyChangedChange}
            onlyChanged={onlyChanged}
            workspace={workspace}
            workspaceId={workspaceId}
          />
        )}
      </div>
    </div>
  );
}

export const SapWorktreePane = (props: SapWorktreePaneProps): ReactElement => (
  <SapWorktreeContent key={props.workspaceId} {...props} />
);

export * from "./ChangePackageDialog";
export * from "./CollisionRadarBanner";
export * from "./SapTransportThreadDialog";
export * from "./TransportDetailPane";
export * from "./TransportStmsBadge";
export * from "./WorktreeObjectsTab";
export * from "./WorktreeTransportsTab";
export * from "./useWorktreeAction";
