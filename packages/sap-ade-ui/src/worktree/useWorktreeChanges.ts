// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Collision, Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type {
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
  readonly collisions: readonly Collision[];
  refreshPackages(): Promise<void>;
  refreshTransports(): Promise<void>;
  refreshObjectChanges(): Promise<void>;
  refreshCollisions(): Promise<void>;
}

const MAX_PAGES = 20;
const MAX_GROUPS = 250;

function collectTransports(nodes: readonly SapPackageNode[], out: Record<string, string | null>) {
  for (const n of nodes) {
    if (n.transport) out[n.name] = n.transport;
    if (n.children?.length) collectTransports(n.children, out);
  }
}

async function runPool<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, idx: number) => Promise<void>,
  alive: () => boolean,
) {
  const n = Math.min(limit, items.length);
  await Promise.all(
    Array.from({ length: n }, async (_, s) => {
      for (let i = s; i < items.length && alive(); i += n) await fn(items[i]!, i);
    }),
  );
}

async function fetchPackageTree(
  client: SapApiClient,
  workspaceId: string,
  root: SapWorkspacePackagesResult,
  signal: AbortSignal,
  alive: () => boolean,
): Promise<SapPackageNode[]> {
  const req = (p: { packageName?: string; offset?: number; groupOffset?: number }) =>
    client.request("sap.workspacePackages", { workspaceId, ...p }, { signal });
  const paginate = async <T>(
    init: readonly T[] | undefined,
    total: number | undefined,
    next: (off: number) => Promise<readonly T[] | undefined>,
  ) => {
    const out = Array.isArray(init) ? [...init] : [];
    for (let p = 1; out.length < (total ?? out.length) && p < MAX_PAGES && alive(); p += 1) {
      const batch = await next(out.length).catch(() => []);
      if (!alive() || !batch?.length) break;
      out.push(...batch);
    }
    return out;
  };

  const rootGroups = await paginate(
    root.groups,
    root.groupTotal,
    async (groupOffset) => (await req({ groupOffset })).groups,
  );
  if (!alive()) return [];
  const objectsByGroup = new Map<string, readonly SapTransportObject[]>();
  const childGroups = new Map<string, readonly SapPackageGroup[]>();
  const visited = new Set<string>();
  const queue: string[] = [];

  if (root.contents) {
    const objs = Array.isArray(root.contents.objects) ? root.contents.objects : [];
    if (objs.length >= (root.contents.total ?? objs.length))
      objectsByGroup.set(root.contents.name ?? "", objs);
  }
  const enqueue = (groups: readonly SapPackageGroup[]) => {
    for (const g of groups) {
      const k = g.name ?? "";
      if (!visited.has(k) && visited.size < MAX_GROUPS) {
        visited.add(k);
        queue.push(k);
      }
    }
  };
  enqueue(rootGroups);

  while (queue.length > 0 && alive()) {
    await runPool(
      queue.splice(0, queue.length),
      4,
      async (k) => {
        try {
          const first = await req({ packageName: k });
          if (!alive()) return;
          const objs = await paginate(
            first.contents?.objects,
            first.contents?.total,
            async (offset) => (await req({ packageName: k, offset })).contents?.objects,
          );
          if (!alive()) return;
          objectsByGroup.set(k, objs);
          const kids = await paginate(
            first.groups,
            first.groupTotal,
            async (groupOffset) => (await req({ packageName: k, groupOffset })).groups,
          );
          if (alive() && kids.length) {
            childGroups.set(k, kids);
            enqueue(kids);
          }
        } catch {
          /* keep placeholder */
        }
      },
      alive,
    );
  }
  return buildPackageTreeFromWorkspacePackages(
    { ...root, groups: rootGroups },
    objectsByGroup,
    childGroups,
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

export function createWorktreePollController(options: {
  readonly onTick: () => void;
  readonly isVisible?: (() => boolean) | undefined;
  readonly isActive?: (() => boolean) | undefined;
  readonly now?: (() => number) | undefined;
}) {
  const isVisible = options.isVisible ?? isWorktreeDocumentVisible;
  const isActive = options.isActive ?? (() => true);
  // oxlint-disable-next-line effecttsgo/global-date -- browser-side polling timestamp for focus/wake deduplication
  const now = options.now ?? (() => Date.now());
  let idleTicks = 0;
  let lastWakeAt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let wasHidden = !isVisible();

  const stop = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const start = () => {
    stop();
    if (!isVisible()) return;
    timer = setTimeout(() => {
      timer = null;
      if (!isActive() || !isVisible()) return;
      lastWakeAt = now();
      options.onTick();
      idleTicks += 1;
      start();
    }, nextWorktreePollDelayMs(idleTicks));
  };
  const wake = () => {
    idleTicks = 0;
    const t = now();
    if (t - lastWakeAt >= WORKTREE_FOCUS_REFRESH_THROTTLE_MS) {
      lastWakeAt = t;
      options.onTick();
    }
    start();
  };

  return {
    start,
    stop,
    resetBackoff: () => {
      idleTicks = 0;
      if (isVisible()) start();
    },
    handleVisibilityChange: () => {
      if (!isVisible()) {
        wasHidden = true;
        stop();
      } else if (wasHidden) {
        wasHidden = false;
        wake();
      }
    },
    handleWindowFocus: () => {
      if (isVisible()) {
        wasHidden = false;
        wake();
      }
    },
  };
}

export function useWorktreeData({
  client,
  workspaceId,
  workspace,
  activeTab,
  visible,
}: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly workspace: Workspace | null;
  readonly activeTab: string;
  readonly visible: boolean;
}): WorktreeData {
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
  const [collisions, setCollisions] = useState<readonly Collision[]>([]);

  const mounted = useRef(true);
  const seq = useRef({ pkg: 0, tr: 0 });
  const pkgFetchedAt = useRef<number | null>(null);
  const lastTr = useRef<{ key: string | null; gen: number | null }>({ key: null, gen: null });
  const transportKey = (workspace?.transports ?? []).join(",");
  const refs = useRef({ activeTab, transportKey, pollReset: null as (() => void) | null });
  const bound = workspace !== null;
  const sliceGen = useSapStore((s) => s.byWorkspaceId[workspaceId]?.generation ?? 0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest tab/transportKey for event listeners
  useEffect(() => {
    refs.current.activeTab = activeTab;
    refs.current.transportKey = transportKey;
  }, [activeTab, transportKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifecycle across StrictMode re-mounts
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const guarded = useCallback(
    <T>(ch: RequestChannel, task: (ctx: GuardedRunContext) => Promise<T>) =>
      useSapStore.getState().runGuarded(workspaceId, ch, task),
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
        lastTr.current = { key: transportKey, gen: sliceGen };
        setTr({ items: [], loading: false, error: "" });
      }
      return;
    }
    setTr((s) => ({ ...s, loading: true }));
    try {
      await guarded("transports", async ({ signal, isCurrent }) => {
        const loaded: (SapTransportDetails | undefined)[] = Array.from({ length: numbers.length });
        const failures: string[] = [];
        const alive = () => isCurrent() && mounted.current;
        await runPool(
          numbers,
          2,
          async (number, idx) => {
            try {
              const d = await client.request(
                "sap.transport",
                { workspaceId, number, cacheFirst: true },
                { signal },
              );
              if (alive()) loaded[idx] = d;
            } catch (e) {
              if (isCurrent() && !signal.aborted)
                failures.push(`${number} · ${errorText(e, "Запрос недоступен.")}`);
            }
          },
          alive,
        );
        if (!alive()) return;
        lastTr.current = { key: transportKey, gen: sliceGen };
        setTr({
          items: loaded.filter((i): i is SapTransportDetails => Boolean(i)),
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
  }, [bound, client, guarded, sliceGen, transportKey, workspaceId]);

  const refreshPackages = useCallback(async () => {
    if (!bound) return;
    const reqId = ++seq.current.pkg;
    setPkg((s) => ({ ...s, loading: true }));
    try {
      await guarded("packages", async ({ signal, isCurrent }) => {
        const alive = () => isCurrent() && mounted.current;
        const loadTree = async () => {
          const res = await client.request("sap.workspacePackages", { workspaceId }, { signal });
          if (!alive()) return null;
          const nodes = await fetchPackageTree(client, workspaceId, res, signal, alive);
          return alive() ? { res, nodes } : null;
        };
        const first = await loadTree();
        if (!first) return;
        let { res, nodes } = first;
        const transport: Record<string, string | null> = {};
        collectTransports(nodes, transport);
        const failures = (Array.isArray(res.failures) ? res.failures : []).map(
          (f) => `${f.number} · ${f.message}`,
        );
        const commit = (loading: boolean) =>
          setPkg({
            nodes,
            loading,
            error: "",
            incomplete: res.incomplete === true,
            hierarchyIncomplete: res.hierarchyIncomplete === true,
            transport,
            failures,
          });
        commit(true);
        let refreshed = false;
        await runPool(
          Array.isArray(res.stale) ? res.stale : [],
          2,
          async (number) => {
            try {
              if (
                alive() &&
                (await client.request(
                  "sap.refreshPackageTransport",
                  { workspaceId, number },
                  { signal },
                ))
              )
                refreshed = true;
            } catch (e) {
              if (isCurrent() && !signal.aborted)
                failures.push(`${number} · ${errorText(e, "Запрос недоступен.")}`);
            }
          },
          alive,
        );
        if (!alive()) return;
        if (refreshed) {
          const second = await loadTree();
          if (!second) return;
          ({ res, nodes } = second);
          collectTransports(nodes, transport);
        }
        commit(false);
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side TTL timestamp
        pkgFetchedAt.current = Date.now();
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
    await guarded("local", async ({ signal, isCurrent }) => {
      const r = await client.request("sap.local.objectChanges", { workspaceId }, { signal });
      if (isCurrent() && mounted.current) setObjectChanges(r.objects ?? {});
    }).catch(() => undefined);
  }, [bound, client, guarded, workspaceId]);

  const refreshCollisions = useCallback(async () => {
    if (!bound) return;
    await guarded("collisions", async ({ signal, isCurrent }) => {
      const r = await client.request("sap.collisions", { workspaceId }, { signal });
      if (isCurrent() && mounted.current)
        setCollisions(Array.isArray(r.collisions) ? r.collisions : []);
    }).catch(() => {
      if (mounted.current) setCollisions([]);
    });
  }, [bound, client, guarded, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads data on tab/generation changes and recovers aborted tabs
  useEffect(() => {
    if (!bound || sliceGen < 0) return;
    if (
      activeTab === "transports" ||
      lastTr.current.key !== transportKey ||
      lastTr.current.gen !== sliceGen
    )
      void refreshTransports();
    if (activeTab === "objects" || activeTab === "local") void refreshPackages();
    void refreshObjectChanges();
    void refreshCollisions();
  }, [
    activeTab,
    bound,
    refreshCollisions,
    refreshObjectChanges,
    refreshPackages,
    refreshTransports,
    sliceGen,
    transportKey,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes on SAP operations/collision events
  useEffect(() => {
    if (!bound) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsub = client.subscribeEvents((ev) => {
      if (ev.workspaceId && ev.workspaceId !== workspaceId) return;
      if (ev.topic === "sap.collision.ownershipChanged") {
        refs.current.pollReset?.();
        void refreshCollisions();
      } else if (ev.topic === "sap.operations.changed") {
        refs.current.pollReset?.();
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          if (!mounted.current) return;
          void refreshObjectChanges();
          if (
            shouldRefreshTransportsOnOperationsChanged({
              activeTab: refs.current.activeTab,
              transportKey: refs.current.transportKey,
              lastLoadedTransportKey: lastTr.current.key,
            })
          )
            void refreshTransports();
          void refreshCollisions();
        }, 50);
      }
    });
    return () => {
      if (timer !== null) clearTimeout(timer);
      unsub();
    };
  }, [bound, client, refreshCollisions, refreshObjectChanges, refreshTransports, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- backoff safety-net polling while visible
  useEffect(() => {
    if (!bound || !visible) return;
    const ctrl = createWorktreePollController({
      onTick: () => {
        if (!isWorktreeDocumentVisible()) return;
        void refreshObjectChanges();
        void refreshCollisions();
        // oxlint-disable-next-line effecttsgo/global-date -- browser-side TTL check
        const now = Date.now();
        if (
          (activeTab === "objects" || activeTab === "local") &&
          shouldRefreshPackagesOnPoll(pkgFetchedAt.current, now)
        )
          void refreshPackages();
      },
      isActive: () => mounted.current,
    });
    refs.current.pollReset = ctrl.resetBackoff;
    ctrl.start();
    const doc = typeof document !== "undefined" ? document : null;
    const win = typeof window !== "undefined" ? window : null;
    doc?.addEventListener("visibilitychange", ctrl.handleVisibilityChange);
    win?.addEventListener("focus", ctrl.handleWindowFocus);
    return () => {
      refs.current.pollReset = null;
      ctrl.stop();
      doc?.removeEventListener("visibilitychange", ctrl.handleVisibilityChange);
      win?.removeEventListener("focus", ctrl.handleWindowFocus);
    };
  }, [activeTab, bound, refreshCollisions, refreshObjectChanges, refreshPackages, visible]);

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
    collisions,
    refreshPackages,
    refreshTransports,
    refreshObjectChanges,
    refreshCollisions,
  };
}
