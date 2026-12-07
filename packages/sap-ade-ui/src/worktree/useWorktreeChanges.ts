import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { Collision, Workspace } from "../core/models";
import type {
  SapObjectChangeEntry,
  SapPackageNode,
  SapTransportDetails,
  SapTransportObject,
} from "../core/sapRpcTypes";
import { useSapStore, type GuardedRunContext, type RequestChannel } from "../core/sapStore";
import { buildPackageTreeFromWorkspacePackages, errorText } from "./worktreeHelpers";

export interface WorktreeData {
  readonly packages: readonly SapPackageNode[] | null;
  readonly packagesError: string;
  readonly packagesIncomplete: boolean;
  readonly hierarchyIncomplete: boolean;
  readonly packageTransport: Readonly<Record<string, string | null>>;
  readonly packageFailures: readonly string[];
  readonly transports: readonly SapTransportDetails[] | null;
  readonly transportsError: string;
  readonly objectChanges: Readonly<Record<string, SapObjectChangeEntry>>;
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
  const [objectChanges, setObjectChanges] = useState<
    Readonly<Record<string, SapObjectChangeEntry>>
  >({});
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
        const loaded: (SapTransportDetails | undefined)[] = Array.from({ length: numbers.length });
        const failures: string[] = [];
        const parallel = Math.min(2, numbers.length);
        await Promise.all(
          Array.from({ length: parallel }, async (_, start) => {
            for (let index = start; index < numbers.length; index += parallel) {
              const number = numbers[index];
              if (!number || !isCurrent()) return;
              try {
                const detail = await client.request(
                  "sap.transport",
                  { workspaceId, number, cacheFirst: true },
                  { signal },
                );
                if (!isCurrent() || !mounted.current) return;
                loaded[index] = detail;
              } catch (error) {
                if (isCurrent() && !signal.aborted) {
                  failures.push(`${number} · ${errorText(error, "Запрос недоступен.")}`);
                }
              }
            }
          }),
        );
        if (!isCurrent() || !mounted.current) return;
        setTransports(loaded.filter((item): item is SapTransportDetails => item !== undefined));
        setTransportsError(failures.join(" "));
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
        const groups = Array.isArray(result.groups) ? result.groups : [];
        const objectsByGroup = new Map<string, readonly SapTransportObject[]>();
        if (result.contents) {
          objectsByGroup.set(
            result.contents.name ?? "",
            Array.isArray(result.contents.objects) ? result.contents.objects : [],
          );
        }
        const missingGroups = groups.filter((group) => !objectsByGroup.has(group.name ?? ""));
        const groupParallel = Math.min(2, missingGroups.length);
        await Promise.all(
          Array.from({ length: groupParallel }, async (_, start) => {
            for (let index = start; index < missingGroups.length; index += groupParallel) {
              const group = missingGroups[index];
              if (!group || !isCurrent()) return;
              try {
                const page = await client.request(
                  "sap.workspacePackages",
                  { workspaceId, packageName: group.name },
                  { signal },
                );
                if (!isCurrent() || !mounted.current) return;
                objectsByGroup.set(
                  group.name ?? "",
                  Array.isArray(page.contents?.objects) ? page.contents.objects : [],
                );
              } catch {
                // Keep empty group placeholder when a child page fails.
              }
            }
          }),
        );
        if (!isCurrent() || !mounted.current) return;
        const tree = buildPackageTreeFromWorkspacePackages(result, objectsByGroup);
        setPackages(tree);
        setPackagesIncomplete(result.incomplete === true);
        setHierarchyIncomplete(result.hierarchyIncomplete === true);
        setPackagesError("");

        const resolved: Record<string, string | null> = {};
        for (const node of tree) {
          if (node.transport) resolved[node.name] = node.transport;
        }
        const failures: string[] = (Array.isArray(result.failures) ? result.failures : []).map(
          (failure) => `${failure.number} · ${failure.message}`,
        );
        const staleNumbers = Array.isArray(result.stale) ? result.stale : [];
        const parallel = Math.min(2, staleNumbers.length);
        let refreshedAny = false;
        await Promise.all(
          Array.from({ length: parallel }, async (_, start) => {
            for (let index = start; index < staleNumbers.length; index += parallel) {
              const number = staleNumbers[index];
              if (!number || !isCurrent()) return;
              try {
                const refreshed = await client.request(
                  "sap.refreshPackageTransport",
                  { workspaceId, number },
                  { signal },
                );
                if (!isCurrent() || !mounted.current) return;
                if (refreshed) refreshedAny = true;
              } catch (error) {
                if (isCurrent() && !signal.aborted) {
                  failures.push(`${number} · ${errorText(error, "Запрос недоступен.")}`);
                }
              }
            }
          }),
        );
        if (!isCurrent() || !mounted.current) return;
        if (refreshedAny) {
          const updated = await client.request(
            "sap.workspacePackages",
            { workspaceId },
            { signal },
          );
          if (!isCurrent() || !mounted.current) return;
          if (updated.contents) {
            objectsByGroup.set(
              updated.contents.name ?? "",
              Array.isArray(updated.contents.objects) ? updated.contents.objects : [],
            );
          }
          const updatedTree = buildPackageTreeFromWorkspacePackages(updated, objectsByGroup);
          setPackages(updatedTree);
          setPackagesIncomplete(updated.incomplete === true);
          setHierarchyIncomplete(updated.hierarchyIncomplete === true);
          for (const node of updatedTree) {
            if (node.transport) resolved[node.name] = node.transport;
          }
        }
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
        setObjectChanges(result.objects ?? {});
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
        setCollisions(Array.isArray(report.collisions) ? report.collisions : []);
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
