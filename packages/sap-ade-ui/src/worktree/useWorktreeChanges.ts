import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { Collision, Workspace } from "../core/models";
import type { SapObjectChange, SapPackageNode, SapTransportDetails } from "../core/sapRpcTypes";
import { collectPackageNames, errorText, mapObjectChanges } from "./worktreeHelpers";

export interface WorktreeData {
  readonly packages: readonly SapPackageNode[] | null;
  readonly packagesError: string;
  readonly packagesIncomplete: boolean;
  readonly hierarchyIncomplete: boolean;
  readonly packageTransport: Readonly<Record<string, string | null>>;
  readonly packageFailures: readonly string[];
  readonly transports: readonly SapTransportDetails[] | null;
  readonly transportsError: string;
  readonly objectChanges: Readonly<Record<string, SapObjectChange>>;
  readonly collisions: readonly Collision[];
  refreshPackages(): Promise<void>;
  refreshTransports(): Promise<void>;
  refreshObjectChanges(): Promise<void>;
  refreshCollisions(): Promise<void>;
}

export interface UseWorktreeDataOptions {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly workspace: Workspace | null;
  readonly activeTab: string;
  readonly visible: boolean;
}

export function useWorktreeData({
  client,
  workspaceId,
  workspace,
  activeTab,
  visible,
}: UseWorktreeDataOptions): WorktreeData {
  const [packages, setPackages] = useState<readonly SapPackageNode[] | null>(null);
  const [packagesError, setPackagesError] = useState("");
  const [packagesIncomplete, setPackagesIncomplete] = useState(false);
  const [hierarchyIncomplete, setHierarchyIncomplete] = useState(false);
  const [packageTransport, setPackageTransport] = useState<Record<string, string | null>>({});
  const [packageFailures, setPackageFailures] = useState<readonly string[]>([]);
  const [transports, setTransports] = useState<readonly SapTransportDetails[] | null>(null);
  const [transportsError, setTransportsError] = useState("");
  const [objectChanges, setObjectChanges] = useState<Readonly<Record<string, SapObjectChange>>>({});
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);

  const packagesToken = useRef(0);
  const transportsToken = useRef(0);
  const changesToken = useRef(0);
  const collisionsToken = useRef(0);

  const refreshTransports = useCallback(async () => {
    if (!workspace) return;
    const numbers = workspace.transports;
    if (numbers.length === 0) {
      setTransports([]);
      setTransportsError("");
      return;
    }
    const token = ++transportsToken.current;
    try {
      const result = await client.request("sap.transportPackages", { workspaceId, numbers });
      if (transportsToken.current !== token) return;
      setTransports(result.transports);
      setTransportsError("");
    } catch (error) {
      if (transportsToken.current === token) {
        setTransportsError(errorText(error, "Не удалось прочитать запросы SAP."));
      }
    }
  }, [client, workspace, workspaceId]);

  const refreshPackages = useCallback(async () => {
    if (!workspace) return;
    const token = ++packagesToken.current;
    try {
      const result = await client.request("sap.workspacePackages", { workspaceId });
      if (packagesToken.current !== token) return;
      setPackages(result.packages);
      setPackagesIncomplete(result.incomplete === true);
      setHierarchyIncomplete(result.hierarchyIncomplete === true);
      setPackagesError("");
      const names = collectPackageNames(result.packages);
      const resolved: Record<string, string | null> = {};
      const failures: string[] = [];
      const parallel = Math.min(2, names.length);
      await Promise.all(
        Array.from({ length: parallel }, async (_, start) => {
          for (let index = start; index < names.length; index += parallel) {
            const name = names[index];
            if (name === undefined || packagesToken.current !== token) return;
            try {
              const transport = await client.request("sap.refreshPackageTransport", {
                workspaceId,
                packageName: name,
              });
              if (packagesToken.current !== token) return;
              resolved[transport.packageName] = transport.transport;
            } catch (error) {
              if (packagesToken.current === token) {
                failures.push(`${name} · ${errorText(error, "Запрос пакета недоступен.")}`);
              }
            }
          }
        }),
      );
      if (packagesToken.current !== token) return;
      setPackageTransport(resolved);
      setPackageFailures(failures);
    } catch (error) {
      if (packagesToken.current === token) {
        setPackagesError(errorText(error, "Не удалось прочитать пакеты SAP."));
      }
    }
  }, [client, workspace, workspaceId]);

  const refreshObjectChanges = useCallback(async () => {
    const token = ++changesToken.current;
    try {
      const result = await client.request("sap.local.objectChanges", { workspaceId });
      if (changesToken.current !== token) return;
      setObjectChanges(mapObjectChanges(result.changes));
    } catch {
      // Keep the previous Git snapshot while the worktree is unavailable.
    }
  }, [client, workspaceId]);

  const refreshCollisions = useCallback(async () => {
    const token = ++collisionsToken.current;
    try {
      const report = await client.request("sap.collisions", { workspaceId });
      if (collisionsToken.current !== token) return;
      setCollisions(report.collisions);
    } catch {
      if (collisionsToken.current === token) setCollisions([]);
    }
  }, [client, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound SAP transports and the package tree from the RPC service
  useEffect(() => {
    if (!workspace) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void refreshTransports();
    void refreshPackages();
  }, [refreshPackages, refreshTransports, workspace]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Git object status and Collision Radar from the RPC service
  useEffect(() => {
    if (!workspace) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void refreshObjectChanges();
    void refreshCollisions();
  }, [refreshCollisions, refreshObjectChanges, workspace]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Collision Radar is refreshed when the Правки tab becomes active
  useEffect(() => {
    if (!workspace || activeTab !== "local") return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void refreshCollisions();
  }, [activeTab, refreshCollisions, workspace]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps visible worktree status in sync with SAP every 15 seconds
  useEffect(() => {
    if (!workspace || !visible) return;
    const timer = setInterval(() => {
      void refreshObjectChanges();
      void refreshCollisions();
      if (activeTab === "objects") void refreshPackages();
    }, 15_000);
    return () => clearInterval(timer);
  }, [activeTab, refreshCollisions, refreshObjectChanges, refreshPackages, visible, workspace]);

  return {
    packages,
    packagesError,
    packagesIncomplete,
    hierarchyIncomplete,
    packageTransport,
    packageFailures,
    transports,
    transportsError,
    objectChanges,
    collisions,
    refreshPackages,
    refreshTransports,
    refreshObjectChanges,
    refreshCollisions,
  };
}
