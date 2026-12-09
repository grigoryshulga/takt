import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { Collision, Workspace } from "../core/models";
import type {
  SapLocalListResult,
  SapObjectChangeEntry,
  SapPackageNode,
  SapTransportDetails,
  SapTransportObject,
} from "../core/sapRpcTypes";
import { useSapStore, type GuardedRunContext, type RequestChannel } from "../core/sapStore";
import { buildPackageTreeFromWorkspacePackages, errorText } from "./worktreeHelpers";

export interface WorktreeData {
  readonly packages: readonly SapPackageNode[] | null;
  readonly packagesLoading?: boolean | undefined;
  readonly packagesError: string;
  readonly packagesIncomplete: boolean;
  readonly hierarchyIncomplete: boolean;
  readonly packageTransport: Readonly<Record<string, string | null>>;
  readonly packageFailures: readonly string[];
  readonly transports: readonly SapTransportDetails[] | null;
  readonly transportsLoading?: boolean | undefined;
  readonly transportsError: string;
  readonly objectChanges: Readonly<Record<string, SapObjectChangeEntry>>;
  readonly localList?: SapLocalListResult | null | undefined;
  readonly localListLoading?: boolean | undefined;
  readonly localListError?: string | undefined;
  readonly collisions: readonly Collision[];
  refreshPackages(): Promise<void>;
  refreshTransports(): Promise<void>;
  refreshObjectChanges(): Promise<void>;
  refreshLocalList?:
    | ((opts?: { readonly force?: boolean | undefined }) => Promise<void>)
    | undefined;
  refreshCollisions(): Promise<void>;
}

export interface UseWorktreeDataOptions {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly workspace: Workspace | null;
  readonly activeTab: string;
  readonly visible: boolean;
}

export function attachMountRef(mounted: { current: boolean }): () => void {
  mounted.current = true;
  return () => {
    mounted.current = false;
  };
}

export function shouldAutoRecoverWorktreeTab(input: {
  readonly bound: boolean;
  readonly visible: boolean;
  readonly activeTab: string;
  readonly packages: readonly SapPackageNode[] | null;
  readonly packagesLoading: boolean;
  readonly packagesError: string;
  readonly transports: readonly SapTransportDetails[] | null;
  readonly transportsLoading: boolean;
  readonly transportsError: string;
}): { readonly recoverPackages: boolean; readonly recoverTransports: boolean } {
  if (!input.bound || !input.visible) {
    return { recoverPackages: false, recoverTransports: false };
  }
  return {
    recoverPackages:
      (input.activeTab === "objects" || input.activeTab === "local") &&
      input.packages === null &&
      !input.packagesLoading &&
      !input.packagesError,
    recoverTransports:
      input.activeTab === "transports" &&
      input.transports === null &&
      !input.transportsLoading &&
      !input.transportsError,
  };
}

export function useWorktreeData({
  client,
  workspaceId,
  workspace,
  activeTab,
  visible,
}: UseWorktreeDataOptions): WorktreeData {
  const [packages, setPackages] = useState<readonly SapPackageNode[] | null>(null);
  const [packagesLoading, setPackagesLoading] = useState(() => workspace !== null);
  const [packagesError, setPackagesError] = useState("");
  const [packagesIncomplete, setPackagesIncomplete] = useState(false);
  const [hierarchyIncomplete, setHierarchyIncomplete] = useState(false);
  const [packageTransport, setPackageTransport] = useState<Record<string, string | null>>({});
  const [packageFailures, setPackageFailures] = useState<readonly string[]>([]);
  const [transports, setTransports] = useState<readonly SapTransportDetails[] | null>(null);
  const [transportsLoading, setTransportsLoading] = useState(
    () => workspace !== null && (workspace.transports ?? []).length > 0,
  );
  const [transportsError, setTransportsError] = useState("");
  const [objectChanges, setObjectChanges] = useState<
    Readonly<Record<string, SapObjectChangeEntry>>
  >({});
  const [localList, setLocalList] = useState<SapLocalListResult | null>(null);
  const [localListLoading, setLocalListLoading] = useState(false);
  const [localListError, setLocalListError] = useState("");
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);

  const mounted = useRef(true);
  const packagesReqSeq = useRef(0);
  const transportsReqSeq = useRef(0);
  const localListReqSeq = useRef(0);
  const transportKey = (workspace?.transports ?? []).join(",");
  const bound = workspace !== null;
  const sliceGeneration = useSapStore((state) => state.byWorkspaceId[workspaceId]?.generation ?? 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle across StrictMode/Activity re-mounts
  useEffect(() => attachMountRef(mounted), []);

  const guarded = useCallback(
    async <T>(
      channel: RequestChannel,
      task: (context: GuardedRunContext) => Promise<T>,
    ): Promise<T | undefined> => useSapStore.getState().runGuarded(workspaceId, channel, task),
    [workspaceId],
  );

  const refreshTransports = useCallback(async () => {
    if (!bound) return;
    const reqId = ++transportsReqSeq.current;
    const numbers = transportKey ? transportKey.split(",") : [];
    if (numbers.length === 0) {
      setTransportsLoading(false);
      await guarded("transports", async () => {});
      if (mounted.current && transportsReqSeq.current === reqId) {
        setTransports([]);
        setTransportsError("");
      }
      return;
    }
    setTransportsLoading(true);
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
      if (mounted.current && transportsReqSeq.current === reqId) {
        setTransportsError(errorText(error, "Не удалось прочитать запросы SAP."));
      }
    } finally {
      if (mounted.current && transportsReqSeq.current === reqId) {
        setTransportsLoading(false);
      }
    }
  }, [bound, client, guarded, transportKey, workspaceId]);

  const refreshPackages = useCallback(async () => {
    if (!bound) return;
    const reqId = ++packagesReqSeq.current;
    setPackagesLoading(true);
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
      if (mounted.current && packagesReqSeq.current === reqId) {
        setPackagesError(errorText(error, "Не удалось прочитать пакеты SAP."));
      }
    } finally {
      if (mounted.current && packagesReqSeq.current === reqId) {
        setPackagesLoading(false);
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

  const refreshLocalList = useCallback(
    async (opts?: { readonly force?: boolean | undefined }) => {
      if (!bound) return;
      const reqId = ++localListReqSeq.current;
      setLocalListLoading(true);
      try {
        await guarded("localList", async ({ signal, isCurrent }) => {
          const result = await client.request(
            "sap.local.list",
            {
              workspaceId,
              offset: 0,
              otherOffset: 0,
              committedOffset: 0,
              ...(opts?.force ? { force: true } : {}),
            },
            { signal },
          );
          if (!isCurrent() || !mounted.current) return;
          setLocalList(result);
          setLocalListError("");
        });
      } catch (error) {
        if (mounted.current && localListReqSeq.current === reqId) {
          setLocalListError(errorText(error, "Не удалось прочитать локальные файлы."));
        }
      } finally {
        if (mounted.current && localListReqSeq.current === reqId) {
          setLocalListLoading(false);
        }
      }
    },
    [bound, client, guarded, workspaceId],
  );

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound SAP transports and the package tree from the RPC service (and restarts after store generation bumps)
  useEffect(() => {
    if (!bound || sliceGeneration < 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void refreshTransports();
    void refreshPackages();
  }, [bound, refreshPackages, refreshTransports, sliceGeneration]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recovers if an initial Objects or Transports load was aborted before populating data
  useEffect(() => {
    const recovery = shouldAutoRecoverWorktreeTab({
      bound,
      visible,
      activeTab,
      packages,
      packagesLoading,
      packagesError,
      transports,
      transportsLoading,
      transportsError,
    });
    if (recovery.recoverPackages) {
      // oxlint-disable-next-line react/set-state-in-effect -- restarts a cancelled initial RPC read when returning to the Objects tab
      void refreshPackages();
    }
    if (recovery.recoverTransports) {
      void refreshTransports();
    }
  }, [
    activeTab,
    bound,
    packages,
    packagesError,
    packagesLoading,
    refreshPackages,
    refreshTransports,
    transports,
    transportsError,
    transportsLoading,
    visible,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Git object status, local file list, and Collision Radar from the RPC service
  useEffect(() => {
    if (!bound || sliceGeneration < 0) return;
    void refreshObjectChanges();
    // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
    void refreshLocalList();
    void refreshCollisions();
  }, [bound, refreshCollisions, refreshLocalList, refreshObjectChanges, sliceGeneration]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps visible worktree status in sync with SAP every 15 seconds
  useEffect(() => {
    if (!bound || !visible) return;
    const timer = setInterval(() => {
      void refreshObjectChanges();
      void refreshCollisions();
      if (activeTab === "objects" || activeTab === "local") {
        void refreshPackages();
        void refreshLocalList();
      }
    }, 15_000);
    return () => clearInterval(timer);
  }, [
    activeTab,
    bound,
    refreshCollisions,
    refreshLocalList,
    refreshObjectChanges,
    refreshPackages,
    visible,
  ]);

  return {
    packages,
    packagesLoading,
    packagesError,
    packagesIncomplete,
    hierarchyIncomplete,
    packageTransport,
    packageFailures,
    transports,
    transportsLoading,
    transportsError,
    objectChanges,
    localList,
    localListLoading,
    localListError,
    collisions,
    refreshPackages,
    refreshTransports,
    refreshObjectChanges,
    refreshLocalList,
    refreshCollisions,
  };
}
