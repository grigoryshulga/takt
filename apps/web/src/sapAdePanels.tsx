import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { SapBadgeIndicator, SapRightPanel, SapSettingsPage } from "@sap-ade/ui";
import { useEffect, useState } from "react";

import { useSettingsScope } from "./components/settings/SettingsScopeContext";
import {
  notifySap,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
  useSapActiveWorkspaceId,
  useSapAdeAvailability,
  useSapAdeConnection,
} from "./sapAde";
import { usePrimaryEnvironmentId } from "./state/environments";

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
  readonly onOpenFile: (relativePath: string) => void;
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
      setResolved({ key: requestKey, workspaceId: nextWorkspaceId });
      recordSapActiveWorkspace(environmentId, nextWorkspaceId);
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
      onOpenLocalFile={props.onOpenFile}
      onNavigateSettings={() => void navigate({ to: "/settings/sap" })}
      onNotify={notifySap}
    />
  );
}

export function SapSettingsRoutePage() {
  const settingsEnvironmentId = useSettingsScope().environment?.environmentId ?? null;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = settingsEnvironmentId ?? primaryEnvironmentId;
  const availability = useSapAdeAvailability(environmentId);
  const connection = useSapAdeConnection(environmentId);
  const activeWorkspaceId = useSapActiveWorkspaceId(environmentId);
  if (connection === null || availability !== "enabled") return null;
  return (
    <SapSettingsPage
      activeWorkspaceId={activeWorkspaceId}
      connection={connection}
      onNotify={notifySap}
    />
  );
}
