import { RefreshCwIcon } from "lucide-react";
import type { ReactElement } from "react";
import type { SapWorktreePaneProps } from "../core/laneContracts";
import { normalizeWorktreeTab, type SapPanelTab, type Workspace } from "../core/models";
import { dispatchSapAgentActionViaNav, normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import { useSapStore, type WorkspaceSapSlice } from "../core/sapStore";
import { SapButton } from "../core/ui/SapButton";
import { SapLogoIcon } from "../core/ui/SapLogoIcon";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { CollisionRadarBanner } from "./CollisionRadarBanner";
import { useWorktreeData } from "./useWorktreeChanges";
import { WorktreeApprovalsTab } from "./WorktreeApprovalsTab";
import { WorktreeAttachmentCard } from "./WorktreeAttachmentCard";

export function resolveWorktreeApprovalsCount(
  slice: WorkspaceSapSlice | null,
  workspace: Workspace,
  openSapPrCount = 0,
): number {
  const safePrCount = Math.max(0, openSapPrCount);
  if (slice && slice.reportedPendingApprovals !== null) {
    return slice.reportedPendingApprovals + safePrCount;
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
    (slice?.orphanedRecoveryPlans.filter((plan) => plan.orphaned).length ?? 0) +
    safePrCount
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
  refreshNonce = 0,
}: SapWorktreePaneProps): ReactElement {
  const effectiveTab: SapPanelTab = normalizeWorktreeTab(activeTab);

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
            <SapButton
              actionStatus={refreshAction.status}
              errorLabel="Ошибка"
              onClick={() => void refreshAction.run()}
              pending={refreshAction.pending}
              pendingLabel="Обновляем…"
              size="sm"
              successLabel="Обновлено"
              variant="outline"
            >
              <RefreshCwIcon aria-hidden />
              Обновить
            </SapButton>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-background text-foreground">
      <CollisionRadarBanner
        collisions={data.collisions}
        environment={normalizeSapLandscapeEnv(workspace.profile)}
        onOpenThread={nav.openThread}
        onWarnAgent={async (collisions) => {
          const outcome = await dispatchSapAgentActionViaNav(
            nav,
            {
              kind: "worktree_collision",
              collisions,
              environment: normalizeSapLandscapeEnv(workspace.profile),
              explicit: true,
            },
            useSapStore.getState().agentDeliveryMode,
          );
          return outcome.status !== "empty";
        }}
        resolveCollisionThread={nav.resolveCollisionThread}
      />
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <WorktreeApprovalsTab
          activeView={effectiveTab}
          client={client}
          data={data}
          filter={objectFilter}
          nav={nav}
          onFilterChange={(value) => nav.openWorktreeTab(effectiveTab, value)}
          refreshNonce={refreshNonce}
          workspace={workspace}
          workspaceId={workspaceId}
        />
      </div>
    </div>
  );
}

export function SapWorktreePane(props: SapWorktreePaneProps): ReactElement {
  return <SapWorktreeContent key={props.workspaceId} {...props} />;
}

export const SapWorktreeLane = SapWorktreePane;
export const SapWorktreeView = SapWorktreePane;

export {
  TransportDetailPane,
  buildObjectSapUri,
  formatObjectsCountRu,
  type TransportDetailPaneProps,
} from "./TransportDetailPane";
export {
  ChangePackageDialog,
  executePackageChange,
  extractLockWarning,
  extractOccupancyWarning,
  formatPackageEnvLabel,
  isLocalPackageName,
  isPackageChangeWritableDev,
  previewPackageChange,
  resolvePackageTransportHint,
  type ChangePackageDialogProps,
  type ChangePackageTarget,
  type ChangePackageTransportOption,
  type PackageChangeOperationInput,
} from "./ChangePackageDialog";
