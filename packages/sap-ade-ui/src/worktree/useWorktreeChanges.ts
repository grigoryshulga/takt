import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { Collision, Workspace } from "../core/models";
import type { SapObjectChange, SapPackageNode, SapTransportDetails } from "../core/sapRpcTypes";
import { useSapStore, type GuardedRunContext, type RequestChannel } from "../core/sapStore";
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

  const mounted = useRef(true);
  const transportKey = (workspace?.transports ?? []).join(",");
  const bound = workspace !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the unmount guard when this keyed worktree lane closes
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  const guarded = useCallback(
    async <T>(
      channel: RequestChannel,
      task: (context: GuardedRunContext) => Promise<T>,
    ): Promise<T | undefined> => useSapStore.getState().runGuarded(workspaceId, channel, task),
    [workspaceId],
  );

  const refreshTransports = useCallback(async () => {
    if (!bound) return;
    const numbers = transportKey ? transportKey.split(",") : [];
    if (numbers.length === 0) {
      await guarded("transports", async () => {});
      setTransports([]);
      setTransportsError("");
      return;
    }
    try {
      await guarded("transports", async ({ signal, isCurrent }) => {
        const result = await client.request(
          "sap.transportPackages",
          { workspaceId, numbers },
          { signal },
        );
        if (!isCurrent() || !mounted.current) return;
        setTransports(result.transports);
        setTransportsError("");
      });
    } catch (error) {
      if (mounted.current) {
        setTransportsError(errorText(error, "Не удалось прочитать запросы SAP."));
      }
    }
  }, [bound, client, guarded, transportKey, workspaceId]);

  const refreshPackages = useCallback(async () => {
    if (!bound) return;
    try {
      await guarded("packages", async ({ signal, isCurrent }) => {
        const result = await client.request("sap.workspacePackages", { workspaceId }, { signal });
        if (!isCurrent() || !mounted.current) return;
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
              if (name === undefined || !isCurrent()) return;
              try {
                const transport = await client.request(
                  "sap.refreshPackageTransport",
                  { workspaceId, packageName: name },
                  { signal },
                );
                if (!isCurrent() || !mounted.current) return;
                resolved[transport.packageName] = transport.transport;
              } catch (error) {
                if (isCurrent() && !signal.aborted) {
                  failures.push(`${name} · ${errorText(error, "Запрос пакета недоступен.")}`);
                }
              }
            }
          }),
        );
        if (!isCurrent() || !mounted.current) return;
        setPackageTransport(resolved);
        setPackageFailures(failures);
      });
    } catch (error) {
      if (mounted.current) {
        setPackagesError(errorText(error, "Не удалось прочитать пакеты SAP."));
      }
    }
  }, [bound, client, guarded, workspaceId]);

  const refreshObjectChanges = useCallback(async () => {
    if (!bound) return;
    try {
      await guarded("local", async ({ signal, isCurrent }) => {
        const result = await client.request("sap.local.objectChanges", { workspaceId }, { signal });
        if (!isCurrent() || !mounted.current) return;
        setObjectChanges(mapObjectChanges(result.changes));
      });
    } catch {
      // Keep the previous Git snapshot while the worktree is unavailable.
    }
  }, [bound, client, guarded, workspaceId]);

  const refreshCollisions = useCallback(async () => {
    if (!bound) return;
    try {
      await guarded("collisions", async ({ signal, isCurrent }) => {
        const report = await client.request("sap.collisions", { workspaceId }, { signal });
        if (!isCurrent() || !mounted.current) return;
        setCollisions(report.collisions);
      });
    } catch {
      if (mounted.current) setCollisions([]);
    }
  }, [bound, client, guarded, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound SAP transports and the package tree from the RPC service
  useEffect(() => {
    if (!bound) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void refreshTransports();
    void refreshPackages();
  }, [bound, refreshPackages, refreshTransports]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Git object status and Collision Radar from the RPC service
  useEffect(() => {
    if (!bound) return;
    void refreshObjectChanges();
    void refreshCollisions();
  }, [bound, refreshCollisions, refreshObjectChanges]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Collision Radar is refreshed when the Правки tab becomes active
  useEffect(() => {
    if (!bound || activeTab !== "local") return;
    void refreshCollisions();
  }, [activeTab, bound, refreshCollisions]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps visible worktree status in sync with SAP every 15 seconds
  useEffect(() => {
    if (!bound || !visible) return;
    const timer = setInterval(() => {
      void refreshObjectChanges();
      void refreshCollisions();
      if (activeTab === "objects") void refreshPackages();
    }, 15_000);
    return () => clearInterval(timer);
  }, [activeTab, bound, refreshCollisions, refreshObjectChanges, refreshPackages, visible]);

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
