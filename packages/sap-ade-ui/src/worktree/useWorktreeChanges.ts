// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { Collision, Workspace } from "../core/models";
import type {
  SapLocalListResult,
  SapObjectChangeEntry,
  SapPackageGroup,
  SapPackageNode,
  SapTransportDetails,
  SapTransportObject,
  SapWorkspacePackagesResult,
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

const MAX_PACKAGE_PAGES = 20;
const MAX_PACKAGE_GROUPS = 250;

function collectPackageTransports(
  nodes: readonly SapPackageNode[],
  out: Record<string, string | null>,
): void {
  for (const node of nodes) {
    if (node.transport) out[node.name] = node.transport;
    if (node.children?.length) collectPackageTransports(node.children, out);
  }
}

export async function fetchWorkspacePackageTree(
  client: SapApiClient,
  workspaceId: string,
  rootResult: SapWorkspacePackagesResult,
  context: { readonly signal: AbortSignal; readonly isCurrent: () => boolean },
): Promise<SapPackageNode[]> {
  const rootGroups: SapPackageGroup[] = Array.isArray(rootResult.groups)
    ? [...rootResult.groups]
    : [];
  const rootGroupTotal = rootResult.groupTotal ?? rootGroups.length;
  let rootPageCount = 1;
  while (
    rootGroups.length < rootGroupTotal &&
    rootPageCount < MAX_PACKAGE_PAGES &&
    context.isCurrent()
  ) {
    try {
      const nextRoot = await client.request(
        "sap.workspacePackages",
        { workspaceId, groupOffset: rootGroups.length },
        { signal: context.signal },
      );
      if (!context.isCurrent()) return [];
      const batch = Array.isArray(nextRoot.groups) ? nextRoot.groups : [];
      if (batch.length === 0) break;
      rootGroups.push(...batch);
      rootPageCount += 1;
    } catch {
      break;
    }
  }

  const objectsByGroup = new Map<string, readonly SapTransportObject[]>();
  const childGroupsByParent = new Map<string, readonly SapPackageGroup[]>();
  const visited = new Set<string>();
  const queue: string[] = [];

  if (rootResult.contents) {
    const key = rootResult.contents.name ?? "";
    const objs = Array.isArray(rootResult.contents.objects) ? rootResult.contents.objects : [];
    if (objs.length >= (rootResult.contents.total ?? objs.length)) {
      objectsByGroup.set(key, objs);
    }
  }

  const enqueue = (groups: readonly SapPackageGroup[]) => {
    for (const group of groups) {
      const key = group.name ?? "";
      if (visited.has(key) || visited.size >= MAX_PACKAGE_GROUPS) continue;
      visited.add(key);
      queue.push(key);
    }
  };
  enqueue(rootGroups);

  const loadGroup = async (groupKey: string) => {
    if (!context.isCurrent()) return;
    try {
      const firstPage = await client.request(
        "sap.workspacePackages",
        { workspaceId, packageName: groupKey },
        { signal: context.signal },
      );
      if (!context.isCurrent()) return;

      const objects: SapTransportObject[] = Array.isArray(firstPage.contents?.objects)
        ? [...firstPage.contents.objects]
        : [];
      const objectTotal = firstPage.contents?.total ?? objects.length;
      let objectPages = 1;
      while (
        objects.length < objectTotal &&
        objectPages < MAX_PACKAGE_PAGES &&
        context.isCurrent()
      ) {
        const nextPage = await client.request(
          "sap.workspacePackages",
          { workspaceId, packageName: groupKey, offset: objects.length },
          { signal: context.signal },
        );
        if (!context.isCurrent()) return;
        const batch = Array.isArray(nextPage.contents?.objects) ? nextPage.contents.objects : [];
        if (batch.length === 0) break;
        objects.push(...batch);
        objectPages += 1;
      }
      objectsByGroup.set(groupKey, objects);

      const childGroups: SapPackageGroup[] = Array.isArray(firstPage.groups)
        ? [...firstPage.groups]
        : [];
      const childTotal = firstPage.groupTotal ?? childGroups.length;
      let groupPages = 1;
      while (
        childGroups.length < childTotal &&
        groupPages < MAX_PACKAGE_PAGES &&
        context.isCurrent()
      ) {
        const nextPage = await client.request(
          "sap.workspacePackages",
          { workspaceId, packageName: groupKey, groupOffset: childGroups.length },
          { signal: context.signal },
        );
        if (!context.isCurrent()) return;
        const batch = Array.isArray(nextPage.groups) ? nextPage.groups : [];
        if (batch.length === 0) break;
        childGroups.push(...batch);
        groupPages += 1;
      }
      if (childGroups.length > 0) {
        childGroupsByParent.set(groupKey, childGroups);
        enqueue(childGroups);
      }
    } catch {
      // Keep empty group placeholder when a child page fails.
    }
  };

  while (queue.length > 0 && context.isCurrent()) {
    const wave = queue.splice(0, queue.length);
    const parallel = Math.min(4, wave.length);
    await Promise.all(
      Array.from({ length: parallel }, async (_, start) => {
        for (let index = start; index < wave.length; index += parallel) {
          const groupKey = wave[index];
          if (groupKey === undefined || !context.isCurrent()) return;
          await loadGroup(groupKey);
        }
      }),
    );
  }

  return buildPackageTreeFromWorkspacePackages(
    { ...rootResult, groups: rootGroups },
    objectsByGroup,
    childGroupsByParent,
  );
}

export const WORKTREE_PACKAGES_POLL_TTL_MS = 90_000;
export const WORKTREE_POLL_BASE_INTERVAL_MS = 60_000;
export const WORKTREE_POLL_MAX_INTERVAL_MS = 300_000;
export const WORKTREE_FOCUS_REFRESH_THROTTLE_MS = 1_000;

export function nextWorktreePollDelayMs(idleTicks: number): number {
  const step = Math.max(0, Math.floor(idleTicks));
  return Math.min(WORKTREE_POLL_MAX_INTERVAL_MS, WORKTREE_POLL_BASE_INTERVAL_MS * 2 ** step);
}

export interface WorktreePollController {
  readonly start: () => void;
  readonly stop: () => void;
  readonly resetBackoff: () => void;
  readonly handleVisibilityChange: () => void;
  readonly handleWindowFocus: () => void;
}

export function createWorktreePollController(options: {
  readonly onTick: () => void;
  readonly isVisible?: (() => boolean) | undefined;
  readonly isActive?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
}): WorktreePollController {
  const isVisible = options.isVisible ?? isWorktreeDocumentVisible;
  const isActive = options.isActive ?? (() => true);
  // oxlint-disable-next-line effecttsgo/global-date -- browser-side polling timestamp for focus/wake deduplication
  const now = options.now ?? (() => Date.now());
  let idleTicks = 0;
  let lastWakeRefreshAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wasHidden = !isVisible();

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = () => {
    clearTimer();
    if (!isVisible()) return;
    timer = setTimeout(() => {
      timer = null;
      if (!isActive() || !isVisible()) return;
      lastWakeRefreshAt = now();
      options.onTick();
      idleTicks += 1;
      scheduleNext();
    }, nextWorktreePollDelayMs(idleTicks));
  };

  const refreshOnWake = () => {
    idleTicks = 0;
    const currentNow = now();
    if (currentNow - lastWakeRefreshAt >= WORKTREE_FOCUS_REFRESH_THROTTLE_MS) {
      lastWakeRefreshAt = currentNow;
      options.onTick();
    }
    scheduleNext();
  };

  return {
    start: scheduleNext,
    stop: clearTimer,
    resetBackoff: () => {
      idleTicks = 0;
      if (isVisible()) scheduleNext();
    },
    handleVisibilityChange: () => {
      if (!isVisible()) {
        wasHidden = true;
        clearTimer();
        return;
      }
      if (!wasHidden) return;
      wasHidden = false;
      refreshOnWake();
    },
    handleWindowFocus: () => {
      if (!isVisible()) return;
      wasHidden = false;
      refreshOnWake();
    },
  };
}

export function isWorktreeDocumentVisible(): boolean {
  return typeof document === "undefined" || document.visibilityState === "visible";
}

export function shouldRefreshPackagesOnPoll(
  lastFetchedAt: number | null,
  now: number,
  ttlMs: number = WORKTREE_PACKAGES_POLL_TTL_MS,
): boolean {
  if (lastFetchedAt === null) return true;
  return now - lastFetchedAt >= ttlMs;
}

export function shouldRefreshTransportsOnOperationsChanged(input: {
  readonly activeTab: string;
  readonly transportKey: string;
  readonly lastLoadedTransportKey: string | null;
}): boolean {
  return (
    input.activeTab === "transports" ||
    input.lastLoadedTransportKey === null ||
    input.transportKey !== input.lastLoadedTransportKey
  );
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
  const packagesFetchedAtRef = useRef<number | null>(null);
  const lastLoadedTransportKeyRef = useRef<string | null>(null);
  const lastLoadedTransportGenRef = useRef<number | null>(null);
  const transportKey = (workspace?.transports ?? []).join(",");
  const activeTabRef = useRef(activeTab);
  const transportKeyRef = useRef(transportKey);
  const pollResetRef = useRef<(() => void) | null>(null);
  const bound = workspace !== null;
  const sliceGeneration = useSapStore((state) => state.byWorkspaceId[workspaceId]?.generation ?? 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest activeTab/transportKey visible to event listeners without tearing down subscriptions
  useEffect(() => {
    activeTabRef.current = activeTab;
    transportKeyRef.current = transportKey;
  }, [activeTab, transportKey]);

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
        lastLoadedTransportKeyRef.current = transportKey;
        lastLoadedTransportGenRef.current = sliceGeneration;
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
        lastLoadedTransportKeyRef.current = transportKey;
        lastLoadedTransportGenRef.current = sliceGeneration;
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
  }, [bound, client, guarded, sliceGeneration, transportKey, workspaceId]);

  const refreshPackages = useCallback(async () => {
    if (!bound) return;
    const reqId = ++packagesReqSeq.current;
    setPackagesLoading(true);
    try {
      await guarded("packages", async ({ signal, isCurrent }) => {
        const result = await client.request("sap.workspacePackages", { workspaceId }, { signal });
        if (!isCurrent() || !mounted.current) return;
        const tree = await fetchWorkspacePackageTree(client, workspaceId, result, {
          signal,
          isCurrent: () => isCurrent() && mounted.current,
        });
        if (!isCurrent() || !mounted.current) return;
        setPackages(tree);
        setPackagesIncomplete(result.incomplete === true);
        setHierarchyIncomplete(result.hierarchyIncomplete === true);
        setPackagesError("");

        const resolved: Record<string, string | null> = {};
        collectPackageTransports(tree, resolved);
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
          const updatedTree = await fetchWorkspacePackageTree(client, workspaceId, updated, {
            signal,
            isCurrent: () => isCurrent() && mounted.current,
          });
          if (!isCurrent() || !mounted.current) return;
          setPackages(updatedTree);
          setPackagesIncomplete(updated.incomplete === true);
          setHierarchyIncomplete(updated.hierarchyIncomplete === true);
          collectPackageTransports(updatedTree, resolved);
        }
        setPackageTransport(resolved);
        setPackageFailures(failures);
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side TTL timestamp for 15s polling throttle
        packagesFetchedAtRef.current = Date.now();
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound SAP transports from the RPC service (and restarts after store generation bumps)
  useEffect(() => {
    if (!bound || sliceGeneration < 0) return;
    if (
      activeTab === "transports" ||
      lastLoadedTransportKeyRef.current === null ||
      lastLoadedTransportKeyRef.current !== transportKey ||
      lastLoadedTransportGenRef.current !== sliceGeneration
    ) {
      void refreshTransports();
    }
    if (activeTab === "objects" || activeTab === "local") {
      // oxlint-disable-next-line react/set-state-in-effect -- the effect starts the RPC read that owns this state
      void refreshPackages();
    }
  }, [activeTab, bound, refreshPackages, refreshTransports, sliceGeneration, transportKey]);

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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes local edits, transports, and collision radar when SAP operations settle or branch ownership changes
  useEffect(() => {
    if (!bound) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = client.subscribeEvents((event) => {
      if (event.topic === "sap.collision.ownershipChanged") {
        if (event.workspaceId && event.workspaceId !== workspaceId) return;
        pollResetRef.current?.();
        void refreshCollisions();
        return;
      }
      if (event.topic !== "sap.operations.changed") return;
      if (event.workspaceId && event.workspaceId !== workspaceId) return;
      pollResetRef.current?.();
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        if (!mounted.current) return;
        void refreshObjectChanges();
        void refreshLocalList({ force: true });
        if (
          shouldRefreshTransportsOnOperationsChanged({
            activeTab: activeTabRef.current,
            transportKey: transportKeyRef.current,
            lastLoadedTransportKey: lastLoadedTransportKeyRef.current,
          })
        ) {
          void refreshTransports();
        }
        void refreshCollisions();
      }, 50);
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsubscribe();
    };
  }, [
    bound,
    client,
    refreshCollisions,
    refreshLocalList,
    refreshObjectChanges,
    refreshTransports,
    workspaceId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- push-first worktree sync with visibility/focus refresh and backoff safety-net polling while visible
  useEffect(() => {
    if (!bound || !visible) return;
    const runPollTick = () => {
      if (!isWorktreeDocumentVisible()) return;
      void refreshObjectChanges();
      void refreshCollisions();
      if (activeTab === "summary") {
        void refreshLocalList();
      } else if (activeTab === "objects" || activeTab === "local") {
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side TTL comparison for safety-net polling throttle
        if (shouldRefreshPackagesOnPoll(packagesFetchedAtRef.current, Date.now())) {
          void refreshPackages();
        }
        void refreshLocalList();
      }
    };

    const controller = createWorktreePollController({
      onTick: runPollTick,
      isActive: () => mounted.current,
    });
    pollResetRef.current = controller.resetBackoff;
    controller.start();

    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", controller.handleVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", controller.handleWindowFocus);
    }
    return () => {
      pollResetRef.current = null;
      controller.stop();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", controller.handleVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", controller.handleWindowFocus);
      }
    };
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
