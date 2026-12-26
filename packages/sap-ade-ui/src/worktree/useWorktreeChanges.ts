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

export function shouldAutoRecoverWorktreeTab(i: {
  readonly bound: boolean;
  readonly visible: boolean;
  readonly activeTab: string;
  readonly packages: readonly SapPackageNode[] | null;
  readonly packagesLoading: boolean;
  readonly packagesError: string;
  readonly transports: readonly SapTransportDetails[] | null;
  readonly transportsLoading: boolean;
  readonly transportsError: string;
}) {
  if (!i.bound || !i.visible) return { recoverPackages: false, recoverTransports: false };
  return {
    recoverPackages:
      (i.activeTab === "objects" || i.activeTab === "local") &&
      i.packages === null &&
      !i.packagesLoading &&
      !i.packagesError,
    recoverTransports:
      i.activeTab === "transports" &&
      i.transports === null &&
      !i.transportsLoading &&
      !i.transportsError,
  };
}

const MAX_PACKAGE_PAGES = 20;
const MAX_PACKAGE_GROUPS = 250;

function collectPackageTransports(
  nodes: readonly SapPackageNode[],
  out: Record<string, string | null>,
) {
  for (const n of nodes) {
    if (n.transport) out[n.name] = n.transport;
    if (n.children?.length) collectPackageTransports(n.children, out);
  }
}

async function runPool<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<void>,
  isCurrent: () => boolean,
) {
  const n = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: n }, async (_, start) => {
      for (let i = start; i < items.length; i += n) {
        if (!isCurrent()) return;
        await fn(items[i]!, i);
      }
    }),
  );
}

export async function fetchWorkspacePackageTree(
  client: SapApiClient,
  workspaceId: string,
  rootResult: SapWorkspacePackagesResult,
  ctx: { readonly signal: AbortSignal; readonly isCurrent: () => boolean },
): Promise<SapPackageNode[]> {
  const paginate = async <T>(
    initial: readonly T[],
    total: number | undefined,
    fetchNext: (offset: number) => Promise<readonly T[]>,
  ) => {
    const out = [...initial];
    for (
      let page = 1;
      out.length < (total ?? out.length) && page < MAX_PACKAGE_PAGES && ctx.isCurrent();
      page += 1
    ) {
      const batch = await fetchNext(out.length).catch(() => [] as T[]);
      if (!ctx.isCurrent() || batch.length === 0) break;
      out.push(...batch);
    }
    return out;
  };

  const rootGroups = await paginate(
    Array.isArray(rootResult.groups) ? rootResult.groups : [],
    rootResult.groupTotal,
    async (groupOffset) =>
      (
        await client.request(
          "sap.workspacePackages",
          { workspaceId, groupOffset },
          { signal: ctx.signal },
        )
      ).groups ?? [],
  );
  if (!ctx.isCurrent()) return [];

  const objectsByGroup = new Map<string, readonly SapTransportObject[]>();
  const childGroupsByParent = new Map<string, readonly SapPackageGroup[]>();
  const visited = new Set<string>();
  const queue: string[] = [];

  if (rootResult.contents) {
    const objs = Array.isArray(rootResult.contents.objects) ? rootResult.contents.objects : [];
    if (objs.length >= (rootResult.contents.total ?? objs.length))
      objectsByGroup.set(rootResult.contents.name ?? "", objs);
  }
  const enqueue = (groups: readonly SapPackageGroup[]) => {
    for (const g of groups) {
      const k = g.name ?? "";
      if (!visited.has(k) && visited.size < MAX_PACKAGE_GROUPS) {
        visited.add(k);
        queue.push(k);
      }
    }
  };
  enqueue(rootGroups);

  while (queue.length > 0 && ctx.isCurrent()) {
    const wave = queue.splice(0, queue.length);
    await runPool(
      wave,
      4,
      async (groupKey) => {
        try {
          const first = await client.request(
            "sap.workspacePackages",
            { workspaceId, packageName: groupKey },
            { signal: ctx.signal },
          );
          if (!ctx.isCurrent()) return;
          const objects = await paginate(
            Array.isArray(first.contents?.objects) ? first.contents.objects : [],
            first.contents?.total,
            async (offset) =>
              (
                await client.request(
                  "sap.workspacePackages",
                  { workspaceId, packageName: groupKey, offset },
                  { signal: ctx.signal },
                )
              ).contents?.objects ?? [],
          );
          if (!ctx.isCurrent()) return;
          objectsByGroup.set(groupKey, objects);
          const children = await paginate(
            Array.isArray(first.groups) ? first.groups : [],
            first.groupTotal,
            async (groupOffset) =>
              (
                await client.request(
                  "sap.workspacePackages",
                  { workspaceId, packageName: groupKey, groupOffset },
                  { signal: ctx.signal },
                )
              ).groups ?? [],
          );
          if (ctx.isCurrent() && children.length > 0) {
            childGroupsByParent.set(groupKey, children);
            enqueue(children);
          }
        } catch {
          /* keep placeholder */
        }
      },
      ctx.isCurrent,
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

export const nextWorktreePollDelayMs = (idleTicks: number): number =>
  Math.min(
    WORKTREE_POLL_MAX_INTERVAL_MS,
    WORKTREE_POLL_BASE_INTERVAL_MS * 2 ** Math.max(0, Math.floor(idleTicks)),
  );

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
  let lastWakeAt = 0;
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
      lastWakeAt = now();
      options.onTick();
      idleTicks += 1;
      scheduleNext();
    }, nextWorktreePollDelayMs(idleTicks));
  };
  const refreshOnWake = () => {
    idleTicks = 0;
    const t = now();
    if (t - lastWakeAt >= WORKTREE_FOCUS_REFRESH_THROTTLE_MS) {
      lastWakeAt = t;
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
      if (isVisible()) {
        wasHidden = false;
        refreshOnWake();
      }
    },
  };
}

export const isWorktreeDocumentVisible = (): boolean =>
  typeof document === "undefined" || document.visibilityState === "visible";

export const shouldRefreshPackagesOnPoll = (
  lastFetchedAt: number | null,
  now: number,
  ttlMs: number = WORKTREE_PACKAGES_POLL_TTL_MS,
): boolean => lastFetchedAt === null || now - lastFetchedAt >= ttlMs;

export const shouldRefreshTransportsOnOperationsChanged = (i: {
  readonly activeTab: string;
  readonly transportKey: string;
  readonly lastLoadedTransportKey: string | null;
}): boolean =>
  i.activeTab === "transports" ||
  i.lastLoadedTransportKey === null ||
  i.transportKey !== i.lastLoadedTransportKey;

export function useWorktreeData({
  client,
  workspaceId,
  workspace,
  activeTab,
  visible,
}: UseWorktreeDataOptions): WorktreeData {
  const [pkg, setPkg] = useState({
    nodes: null as readonly SapPackageNode[] | null,
    loading: workspace !== null,
    error: "",
    incomplete: false,
    hierarchyIncomplete: false,
    transport: {} as Record<string, string | null>,
    failures: [] as readonly string[],
  });
  const [tr, setTr] = useState({
    items: null as readonly SapTransportDetails[] | null,
    loading: workspace !== null && (workspace.transports ?? []).length > 0,
    error: "",
  });
  const [objectChanges, setObjectChanges] = useState<
    Readonly<Record<string, SapObjectChangeEntry>>
  >({});
  const [local, setLocal] = useState({
    list: null as SapLocalListResult | null,
    loading: false,
    error: "",
  });
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);

  const mounted = useRef(true);
  const seq = useRef({ pkg: 0, tr: 0, local: 0 });
  const pkgFetchedAtRef = useRef<number | null>(null);
  const lastTrKeyRef = useRef<string | null>(null);
  const lastTrGenRef = useRef<number | null>(null);
  const transportKey = (workspace?.transports ?? []).join(",");
  const activeTabRef = useRef(activeTab);
  const transportKeyRef = useRef(transportKey);
  const pollResetRef = useRef<(() => void) | null>(null);
  const bound = workspace !== null;
  const sliceGeneration = useSapStore((s) => s.byWorkspaceId[workspaceId]?.generation ?? 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest activeTab/transportKey visible to event listeners
  useEffect(() => {
    activeTabRef.current = activeTab;
    transportKeyRef.current = transportKey;
  }, [activeTab, transportKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle across StrictMode/Activity re-mounts
  useEffect(() => attachMountRef(mounted), []);

  const guarded = useCallback(
    async <T>(channel: RequestChannel, task: (ctx: GuardedRunContext) => Promise<T>) =>
      useSapStore.getState().runGuarded(workspaceId, channel, task),
    [workspaceId],
  );

  const refreshTransports = useCallback(async () => {
    if (!bound) return;
    const reqId = ++seq.current.tr;
    const numbers = transportKey ? transportKey.split(",") : [];
    if (!numbers.length) {
      setTr((s) => ({ ...s, loading: false }));
      await guarded("transports", async () => {});
      if (mounted.current && seq.current.tr === reqId) {
        lastTrKeyRef.current = transportKey;
        lastTrGenRef.current = sliceGeneration;
        setTr({ items: [], loading: false, error: "" });
      }
      return;
    }
    setTr((s) => ({ ...s, loading: true }));
    try {
      await guarded("transports", async ({ signal, isCurrent }) => {
        const loaded: (SapTransportDetails | undefined)[] = Array.from({ length: numbers.length });
        const failures: string[] = [];
        await runPool(
          numbers,
          2,
          async (number, idx) => {
            try {
              const detail = await client.request(
                "sap.transport",
                { workspaceId, number, cacheFirst: true },
                { signal },
              );
              if (isCurrent() && mounted.current) loaded[idx] = detail;
            } catch (e) {
              if (isCurrent() && !signal.aborted)
                failures.push(`${number} · ${errorText(e, "Запрос недоступен.")}`);
            }
          },
          () => isCurrent() && mounted.current,
        );
        if (!isCurrent() || !mounted.current) return;
        lastTrKeyRef.current = transportKey;
        lastTrGenRef.current = sliceGeneration;
        setTr({
          items: loaded.filter((i): i is SapTransportDetails => i !== undefined),
          loading: false,
          error: failures.join(" "),
        });
      });
    } catch (e) {
      if (mounted.current && seq.current.tr === reqId)
        setTr((s) => ({ ...s, error: errorText(e, "Не удалось прочитать запросы SAP.") }));
    } finally {
      if (mounted.current && seq.current.tr === reqId) setTr((s) => ({ ...s, loading: false }));
    }
  }, [bound, client, guarded, sliceGeneration, transportKey, workspaceId]);

  const refreshPackages = useCallback(async () => {
    if (!bound) return;
    const reqId = ++seq.current.pkg;
    setPkg((s) => ({ ...s, loading: true }));
    try {
      await guarded("packages", async ({ signal, isCurrent }) => {
        const alive = () => isCurrent() && mounted.current;
        const result = await client.request("sap.workspacePackages", { workspaceId }, { signal });
        if (!alive()) return;
        let tree = await fetchWorkspacePackageTree(client, workspaceId, result, {
          signal,
          isCurrent: alive,
        });
        if (!alive()) return;
        let incomplete = result.incomplete === true;
        let hierarchyIncomplete = result.hierarchyIncomplete === true;
        const resolved: Record<string, string | null> = {};
        collectPackageTransports(tree, resolved);
        const failures = (Array.isArray(result.failures) ? result.failures : []).map(
          (f) => `${f.number} · ${f.message}`,
        );
        setPkg({
          nodes: tree,
          loading: true,
          error: "",
          incomplete,
          hierarchyIncomplete,
          transport: resolved,
          failures,
        });

        let refreshedAny = false;
        await runPool(
          Array.isArray(result.stale) ? result.stale : [],
          2,
          async (number) => {
            try {
              const r = await client.request(
                "sap.refreshPackageTransport",
                { workspaceId, number },
                { signal },
              );
              if (alive() && r) refreshedAny = true;
            } catch (e) {
              if (isCurrent() && !signal.aborted)
                failures.push(`${number} · ${errorText(e, "Запрос недоступен.")}`);
            }
          },
          alive,
        );
        if (!alive()) return;
        if (refreshedAny) {
          const updated = await client.request(
            "sap.workspacePackages",
            { workspaceId },
            { signal },
          );
          if (!alive()) return;
          tree = await fetchWorkspacePackageTree(client, workspaceId, updated, {
            signal,
            isCurrent: alive,
          });
          if (!alive()) return;
          incomplete = updated.incomplete === true;
          hierarchyIncomplete = updated.hierarchyIncomplete === true;
          collectPackageTransports(tree, resolved);
        }
        setPkg({
          nodes: tree,
          loading: false,
          error: "",
          incomplete,
          hierarchyIncomplete,
          transport: resolved,
          failures,
        });
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side TTL timestamp
        pkgFetchedAtRef.current = Date.now();
      });
    } catch (e) {
      if (mounted.current && seq.current.pkg === reqId)
        setPkg((s) => ({ ...s, error: errorText(e, "Не удалось прочитать пакеты SAP.") }));
    } finally {
      if (mounted.current && seq.current.pkg === reqId) setPkg((s) => ({ ...s, loading: false }));
    }
  }, [bound, client, guarded, workspaceId]);

  const refreshObjectChanges = useCallback(async () => {
    if (!bound) return;
    try {
      await guarded("local", async ({ signal, isCurrent }) => {
        const res = await client.request("sap.local.objectChanges", { workspaceId }, { signal });
        if (isCurrent() && mounted.current) setObjectChanges(res.objects ?? {});
      });
    } catch {
      /* keep snapshot */
    }
  }, [bound, client, guarded, workspaceId]);

  const refreshLocalList = useCallback(
    async (opts?: { readonly force?: boolean | undefined }) => {
      if (!bound) return;
      const reqId = ++seq.current.local;
      setLocal((s) => ({ ...s, loading: true }));
      try {
        await guarded("localList", async ({ signal, isCurrent }) => {
          const list = await client.request(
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
          if (isCurrent() && mounted.current) setLocal({ list, loading: false, error: "" });
        });
      } catch (e) {
        if (mounted.current && seq.current.local === reqId)
          setLocal((s) => ({ ...s, error: errorText(e, "Не удалось прочитать локальные файлы.") }));
      } finally {
        if (mounted.current && seq.current.local === reqId)
          setLocal((s) => ({ ...s, loading: false }));
      }
    },
    [bound, client, guarded, workspaceId],
  );

  const refreshCollisions = useCallback(async () => {
    if (!bound) return;
    try {
      await guarded("collisions", async ({ signal, isCurrent }) => {
        const r = await client.request("sap.collisions", { workspaceId }, { signal });
        if (isCurrent() && mounted.current)
          setCollisions(Array.isArray(r.collisions) ? r.collisions : []);
      });
    } catch {
      if (mounted.current) setCollisions([]);
    }
  }, [bound, client, guarded, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads bound transports and packages on tab/generation changes
  useEffect(() => {
    if (!bound || sliceGeneration < 0) return;
    if (
      activeTab === "transports" ||
      lastTrKeyRef.current === null ||
      lastTrKeyRef.current !== transportKey ||
      lastTrGenRef.current !== sliceGeneration
    )
      void refreshTransports();
    if (activeTab === "objects" || activeTab === "local") void refreshPackages();
  }, [activeTab, bound, refreshPackages, refreshTransports, sliceGeneration, transportKey]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- recovers if initial load was aborted
  useEffect(() => {
    const rec = shouldAutoRecoverWorktreeTab({
      bound,
      visible,
      activeTab,
      packages: pkg.nodes,
      packagesLoading: pkg.loading,
      packagesError: pkg.error,
      transports: tr.items,
      transportsLoading: tr.loading,
      transportsError: tr.error,
    });
    if (rec.recoverPackages) void refreshPackages();
    if (rec.recoverTransports) void refreshTransports();
  }, [
    activeTab,
    bound,
    pkg.error,
    pkg.loading,
    pkg.nodes,
    refreshPackages,
    refreshTransports,
    tr.error,
    tr.items,
    tr.loading,
    visible,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads Git status, local list, and Collision Radar
  useEffect(() => {
    if (!bound || sliceGeneration < 0) return;
    void refreshObjectChanges();
    void refreshLocalList();
    void refreshCollisions();
  }, [bound, refreshCollisions, refreshLocalList, refreshObjectChanges, sliceGeneration]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes on SAP operations/collision events
  useEffect(() => {
    if (!bound) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = client.subscribeEvents((ev) => {
      if (ev.workspaceId && ev.workspaceId !== workspaceId) return;
      if (ev.topic === "sap.collision.ownershipChanged") {
        pollResetRef.current?.();
        void refreshCollisions();
        return;
      }
      if (ev.topic !== "sap.operations.changed") return;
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
            lastLoadedTransportKey: lastTrKeyRef.current,
          })
        )
          void refreshTransports();
        void refreshCollisions();
      }, 50);
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsub();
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- backoff safety-net polling while visible
  useEffect(() => {
    if (!bound || !visible) return;
    const ctrl = createWorktreePollController({
      onTick: () => {
        if (!isWorktreeDocumentVisible()) return;
        void refreshObjectChanges();
        void refreshCollisions();
        if (activeTab === "summary") void refreshLocalList();
        else if (activeTab === "objects" || activeTab === "local") {
          // oxlint-disable-next-line effecttsgo/global-date -- browser-side TTL check
          if (shouldRefreshPackagesOnPoll(pkgFetchedAtRef.current, Date.now()))
            void refreshPackages();
          void refreshLocalList();
        }
      },
      isActive: () => mounted.current,
    });
    pollResetRef.current = ctrl.resetBackoff;
    ctrl.start();
    if (typeof document !== "undefined")
      document.addEventListener("visibilitychange", ctrl.handleVisibilityChange);
    if (typeof window !== "undefined") window.addEventListener("focus", ctrl.handleWindowFocus);
    return () => {
      pollResetRef.current = null;
      ctrl.stop();
      if (typeof document !== "undefined")
        document.removeEventListener("visibilitychange", ctrl.handleVisibilityChange);
      if (typeof window !== "undefined")
        window.removeEventListener("focus", ctrl.handleWindowFocus);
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
    packages: pkg.nodes,
    packagesLoading: pkg.loading,
    packagesError: pkg.error,
    packagesIncomplete: pkg.incomplete,
    hierarchyIncomplete: pkg.hierarchyIncomplete,
    packageTransport: pkg.transport,
    packageFailures: pkg.failures,
    transports: tr.items,
    transportsLoading: tr.loading,
    transportsError: tr.error,
    objectChanges,
    localList: local.list,
    localListLoading: local.loading,
    localListError: local.error,
    collisions,
    refreshPackages,
    refreshTransports,
    refreshObjectChanges,
    refreshLocalList,
    refreshCollisions,
  };
}
