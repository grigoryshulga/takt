import { useNavigate } from "@tanstack/react-router";
import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  type DeviceHubAccess,
  withDeviceHubQuery,
} from "@t3tools/client-runtime/state/deviceHubAccess";
import type { EnvironmentId, ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { SapBadgeIndicator, SapRightPanel, SapSettingsPage, SapTabButton } from "@sap-ade/ui";
import { DatabaseIcon } from "lucide-react";
import { useEffect, useState, type ComponentType } from "react";

import { useSettingsScope } from "./components/settings/SettingsScopeContext";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "./components/ui/sidebar";
import { toastManager } from "./components/ui/toast";
import { useRightPanelStore } from "./rightPanelStore";
import { useDeviceHubAccess } from "./state/device";
import { usePrimaryEnvironmentId } from "./state/environments";

type SapAdeAvailability = "checking" | "enabled" | "disabled";

export type SapSurfaceAction = {
  readonly label: string;
  readonly icon: ComponentType<{ className?: string }>;
  readonly shortcut: string;
  readonly available: boolean;
  readonly disabledReason: string;
  readonly onClick: () => void;
};

function useSapAdeConnection(environmentId: EnvironmentId | null): DeviceHubAccess | null {
  return useDeviceHubAccess(environmentId);
}

function useSapAdeAvailability(environmentId: EnvironmentId | null): SapAdeAvailability {
  const connection = useSapAdeConnection(environmentId);
  const [availability, setAvailability] = useState<SapAdeAvailability>("checking");
  const healthUrl =
    connection === null ? null : withDeviceHubQuery(`${connection.httpBase}/health`, connection);
  const credentials = connection?.credentials === true;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes the SAP health endpoint on the host server, an external system
  useEffect(() => {
    if (healthUrl === null) return;
    let active = true;
    void fetch(healthUrl, { credentials: credentials ? "include" : "omit" })
      .then((response) => {
        if (active) setAvailability(response.ok ? "enabled" : "disabled");
      })
      .catch(() => {
        if (active) setAvailability("disabled");
      });
    return () => {
      active = false;
    };
  }, [healthUrl, credentials]);

  return availability;
}

function notifySap(input: string | { readonly title: string; readonly description?: string }) {
  if (typeof input === "string") {
    toastManager.add({ title: input });
    return;
  }
  toastManager.add({
    title: input.title,
    ...(input.description === undefined ? {} : { description: input.description }),
  });
}

export function SapTabSurfaceIcon(props: {
  readonly environmentId?: EnvironmentId | null;
  readonly className?: string;
}) {
  const connection = useSapAdeConnection(props.environmentId ?? null);
  if (connection === null) return <DatabaseIcon className={props.className ?? "size-3 shrink-0"} />;
  return (
    <span className="relative inline-flex shrink-0">
      <SapTabButton connection={connection} workspaceId="" pendingCount={0} />
      <SapBadgeIndicator count={0} tone="warning" />
    </span>
  );
}

export function useSapSurfaceAction(
  environmentId: EnvironmentId | null,
  selectionScope: string | null | undefined,
): SapSurfaceAction | null {
  const availability = useSapAdeAvailability(environmentId);
  const ref = selectionScope == null ? null : parseScopedThreadKey(selectionScope);
  if (availability !== "enabled" || ref === null) return null;
  return {
    label: "SAP",
    icon: SapTabSurfaceIcon,
    shortcut: "A",
    available: true,
    disabledReason: "",
    onClick: () => useRightPanelStore.getState().open(ref, "sap"),
  };
}

export function SapRightPanelHost(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly workspaceRoot: string | undefined;
  readonly projectId: ProjectId | undefined;
  readonly visible: boolean;
  readonly onOpenFile: (relativePath: string) => void;
}) {
  const availability = useSapAdeAvailability(props.environmentId);
  const connection = useSapAdeConnection(props.environmentId);
  if (connection === null || availability !== "enabled" || props.workspaceRoot === undefined) {
    return null;
  }
  return (
    <SapRightPanel
      connection={connection}
      workspaceId={props.workspaceRoot}
      workspaceRoot={props.workspaceRoot}
      projectId={props.projectId ?? null}
      threadId={props.threadRef.threadId}
      visible={props.visible}
      onOpenFile={props.onOpenFile}
      onNotify={notifySap}
    />
  );
}

export function SapSettingsRoutePage() {
  const environment = useSettingsScope().environment;
  const environmentId = environment?.environmentId ?? null;
  const availability = useSapAdeAvailability(environmentId);
  const connection = useSapAdeConnection(environmentId);
  if (connection === null || availability !== "enabled") return null;
  return <SapSettingsPage connection={connection} onNotify={notifySap} />;
}

export function SapSettingsNavSlot(props: {
  readonly activePath: string;
  readonly compactSearchOpen: boolean;
}) {
  const environmentId = usePrimaryEnvironmentId();
  const availability = useSapAdeAvailability(environmentId);
  const navigate = useNavigate();
  if (availability !== "enabled") return null;
  const isActive = props.activePath === "/settings/sap";
  return (
    <SidebarMenu className="mt-1">
      <SidebarMenuItem>
        <SidebarMenuButton
          aria-current={isActive ? "page" : undefined}
          isActive={isActive}
          onClick={() => void navigate({ to: "/settings/sap" })}
        >
          <DatabaseIcon />
          <span className={props.compactSearchOpen ? undefined : "max-md:sr-only"}>SAP</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
