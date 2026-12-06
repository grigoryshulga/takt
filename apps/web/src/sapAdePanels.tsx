import { useNavigate } from "@tanstack/react-router";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { SapBadgeIndicator, SapRightPanel, SapSettingsPage } from "@sap-ade/ui";
import { useEffect, useState } from "react";

import { useSettingsScope } from "./components/settings/SettingsScopeContext";
import {
  notifySap,
  readSapWorkspaceId,
  recordSapActiveWorkspace,
  useSapAdeAvailability,
  useSapAdeConnection,
} from "./sapAde";
import { usePrimaryEnvironmentId } from "./state/environments";

export function SapBadgeSlot(props: { readonly workspaceId: string }) {
  return <SapBadgeIndicator workspaceId={props.workspaceId} size="dot" />;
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
  const [workspaceId, setWorkspaceId] = useState<string | null>(null);
  const workspaceRoot = props.workspaceRoot;
  const threadId = props.threadRef.threadId;
  const environmentId = props.environmentId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves the canonical workspace id from the SAP RPC service
  useEffect(() => {
    if (connection === null || workspaceRoot === undefined) return;
    let active = true;
    void readSapWorkspaceId(connection, workspaceRoot, threadId).then((resolved) => {
      if (!active) return;
      setWorkspaceId(resolved);
      recordSapActiveWorkspace(environmentId, resolved);
    });
    return () => {
      active = false;
    };
  }, [connection, workspaceRoot, threadId, environmentId]);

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
  if (connection === null || availability !== "enabled") return null;
  return <SapSettingsPage connection={connection} onNotify={notifySap} />;
}
