import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import {
  createSapApiClient,
  SapProfileSwitcher,
  useSapStore,
  type SapApiClient,
  type SapConnectionConfig,
  type SapProfileBlockActionKind,
  type SapProfileNotification,
} from "@sap-ade/ui";
import { useGT } from "gt-react";
import { Component, Suspense, type ErrorInfo, type ReactNode } from "react";

import { toastManager } from "../components/ui/toast";
import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { useRightPanelStore } from "../rightPanelStore";
import { useEnvironmentScope } from "../state/session";
import { readSapBoundWorkspaceId } from "./sapViewRightPanelBridge";

export interface SapProfileContext {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly isServerThread: boolean;
}

export interface SapProfileSlotProps {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly worktreePath: string | null;
  readonly connection: SapConnectionConfig;
}

const clientsByConnection = new WeakMap<SapConnectionConfig, SapApiClient>();

function getStableSapClient(connection: SapConnectionConfig): SapApiClient {
  const cached = clientsByConnection.get(connection);
  if (cached) return cached;
  const created = createSapApiClient(connection);
  clientsByConnection.set(connection, created);
  return created;
}

interface ErrorBoundaryState {
  readonly hasError: boolean;
}

class SapProfileErrorBoundary extends Component<
  { readonly children: ReactNode },
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  override componentDidCatch(_error: Error, _info: ErrorInfo): void {
    // Isolate SAP profile UI failures so native Git controls remain visible.
  }

  override render(): ReactNode {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

export function SapProfileSlot({
  environmentId,
  threadId,
  projectId,
  worktreePath,
  connection,
}: SapProfileSlotProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const handleNewThread = useNewThreadHandler();
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const client = getStableSapClient(connection);
  const threadRef = scopeThreadRef(environmentId, threadId);
  const boundWorkspaceId = readSapBoundWorkspaceId(threadRef);
  const workspaceId = boundWorkspaceId ?? worktreePath ?? undefined;

  const onOpenSettings = () => {
    void navigate({ to: "/settings/sap" });
  };

  const onNewThread = async (): Promise<boolean> => {
    try {
      const opened = await handleNewThread(
        scopeProjectRef(environmentId, projectId),
        worktreePath ? { worktreePath } : {},
      );
      return opened !== null;
    } catch {
      return false;
    }
  };

  const onBlockAction = (action: SapProfileBlockActionKind) => {
    if (action === "open_settings") {
      void navigate({ to: "/settings/sap" });
      return;
    }
    if (action === "reopen_thread") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId },
      });
      return;
    }
    useRightPanelStore.getState().open(threadRef, "sap");
    if (!workspaceId) return;
    const store = useSapStore.getState();
    if (action === "open_operation" || action === "open_plan" || action === "open_history") {
      store.navigateOperations(workspaceId);
    } else if (action === "check_transport") {
      store.setSurface(workspaceId, "worktree");
    } else if (action === "open_pr" || action === "assign_owner" || action === "assign_new_owner") {
      store.navigateOperations(workspaceId);
    }
  };

  const onNotify = (notification: SapProfileNotification) => {
    toastManager.add({
      title: notification.title,
      ...(notification.description === undefined ? {} : { description: notification.description }),
      type: notification.tone,
    });
  };

  return (
    <SapProfileErrorBoundary>
      <Suspense fallback={null}>
        <div className="flex min-w-0 flex-col px-1 py-0.5" data-slot="sap-profile-slot">
          <SapProfileSwitcher
            caller={{
              surface: "panel",
              contributionId: "sap",
              threadId,
              ...(workspaceId ? { workspaceId } : {}),
            }}
            canCreateThread={canOperate}
            canOperate={canOperate}
            client={client}
            environmentId={environmentId}
            onBlockAction={onBlockAction}
            onNewThread={onNewThread}
            onNotify={onNotify}
            onOpenSettings={onOpenSettings}
            readOnlyReason={
              canOperate ? undefined : gt`Read-only: insufficient permissions to change profile`
            }
            threadId={threadId}
            workspaceId={workspaceId}
          />
        </div>
      </Suspense>
    </SapProfileErrorBoundary>
  );
}
