import { ChevronRightIcon, FolderTreeIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import {
  entryFromNode,
  isDirectory,
  listingKey,
  pageOffset,
  repositoryCacheLimit,
  repositoryFetchLimit,
  repositoryPageSize,
  type RepoEntry,
} from "./repositoryModel";

interface ListingState {
  readonly nodes: readonly RepoEntry[] | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly limitReached: boolean;
}

const emptyListing: ListingState = {
  nodes: null,
  pending: false,
  error: null,
  limitReached: false,
};

export interface RepositoryPackagesTabProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly base: RepoEntry | null;
  readonly onBaseChange: (entry: RepoEntry | null) => void;
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onOpen: (entry: RepoEntry) => void;
  readonly selectedKey: string;
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось прочитать каталог репозитория SAP.";
}

async function fetchChildren(
  client: SapApiClient,
  workspaceId: string,
  entry: RepoEntry | null,
  signal: AbortSignal,
): Promise<{ readonly nodes: readonly RepoEntry[]; readonly limitReached: boolean }> {
  const data = await client.request(
    "sap.repository.children",
    {
      workspaceId,
      ...(entry ? { type: entry.type, name: entry.name } : {}),
      limit: repositoryFetchLimit,
    },
    {
      signal,
      timeoutMs: 75_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  return {
    nodes: (data.nodes ?? []).map(entryFromNode).filter((node) => node.name !== ""),
    limitReached: data.limitReached === true || data.truncated === true,
  };
}

export function RepositoryPackagesTab({
  workspaceId,
  client,
  base,
  onBaseChange,
  onSelect,
  onOpen,
  selectedKey,
}: RepositoryPackagesTabProps) {
  const cacheKey = (entry: RepoEntry | null) => `${workspaceId}::${listingKey(entry)}`;
  const rootKey = cacheKey(base);
  const [listings, setListings] = useState<Readonly<Record<string, ListingState>>>(() => ({
    [rootKey]: { ...emptyListing, pending: true },
  }));
  const [path, setPath] = useState<readonly RepoEntry[]>([]);
  const [offsets, setOffsets] = useState<Readonly<Record<string, number>>>({});
  const controllers = useRef(new Map<string, AbortController>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP package tree for the bound worktree when the tab mounts
  useEffect(() => {
    const key = `${workspaceId}::${listingKey(base)}`;
    const controller = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, controller);
    void fetchChildren(client, workspaceId, base, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setListings((previous) => ({
          ...previous,
          [key]: {
            nodes: data.nodes,
            pending: false,
            error: null,
            limitReached: data.limitReached,
          },
        }));
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setListings((previous) => ({
          ...previous,
          [key]: {
            nodes: previous[key]?.nodes ?? null,
            pending: false,
            error: errorText(cause),
            limitReached: false,
          },
        }));
      });
    return () => {
      controller.abort();
      if (controllers.current.get(key) === controller) controllers.current.delete(key);
    };
  }, [client, workspaceId, base]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight SAP catalog reads when the worktree tab unmounts
  useEffect(
    () => () => {
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
    },
    [],
  );

  const storeListing = (key: string, state: ListingState) => {
    setListings((previous) => {
      const next: Record<string, ListingState> = { ...previous, [key]: state };
      const visible = new Set<string>([
        key,
        cacheKey(base),
        ...path.map((entry) => cacheKey(entry)),
      ]);
      if (Object.keys(next).length > repositoryCacheLimit) {
        const oldest = Object.keys(next).find(
          (candidate) => !visible.has(candidate) && !next[candidate]?.pending,
        );
        if (oldest !== undefined) delete next[oldest];
      }
      return next;
    });
  };

  async function load(entry: RepoEntry | null, refresh = false) {
    const key = cacheKey(entry);
    const previous = listings[key] ?? emptyListing;
    if (previous.pending || (previous.nodes && !refresh)) return;
    const controller = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, controller);
    storeListing(key, {
      nodes: previous.nodes,
      pending: true,
      error: null,
      limitReached: previous.limitReached,
    });
    try {
      const data = await fetchChildren(client, workspaceId, entry, controller.signal);
      if (controller.signal.aborted) return;
      storeListing(key, {
        nodes: data.nodes,
        pending: false,
        error: null,
        limitReached: data.limitReached,
      });
      setOffsets((previousOffsets) => {
        const current = previousOffsets[key] ?? 0;
        return current > 0 && current >= data.nodes.length
          ? { ...previousOffsets, [key]: 0 }
          : previousOffsets;
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      storeListing(key, {
        nodes: previous.nodes,
        pending: false,
        error: errorText(cause),
        limitReached: previous.limitReached,
      });
    } finally {
      if (controllers.current.get(key) === controller) controllers.current.delete(key);
    }
  }

  const activeEntries: (RepoEntry | null)[] = [base, ...path];
  const activeKeys = activeEntries.map((entry) => cacheKey(entry));
  const pending = activeKeys.some(
    (key) => listings[key] === undefined || listings[key]?.pending === true,
  );
  const failedKey = [...activeKeys].reverse().find((key) => listings[key]?.error ?? "");
  const limitReached = activeKeys.some((key) => listings[key]?.limitReached === true);
  const rootListing = listings[rootKey] ?? emptyListing;

  const toggle = (depth: number, entry: RepoEntry, expanded: boolean) => {
    setPath((previous) => {
      const parents = previous.slice(0, depth);
      return expanded ? [...parents, entry] : parents;
    });
    if (expanded) void load(entry);
  };

  const changePage = (key: string, depth: number, page: number) => {
    setPath((previous) => previous.slice(0, depth));
    setOffsets((previous) => ({ ...previous, [key]: pageOffset(page, repositoryPageSize) }));
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="flex shrink-0 min-w-0 items-center gap-1.5">
        {base ? (
          <SapButton onClick={() => onBaseChange(null)} size="xs" variant="ghost">
            Все пакеты
          </SapButton>
        ) : null}
        <span className="min-w-0 flex-1 truncate font-medium font-mono text-xs text-muted-foreground">
          {base ? base.name : "Пакеты SAP"}
        </span>
        <SapIconButton
          icon={RefreshCwIcon}
          label="Обновить каталог пакетов"
          onClick={() => void load(path.at(-1) ?? base, true)}
          size="icon-sm"
        />
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
        <PackageLevel
          depth={0}
          listings={listings}
          offsets={offsets}
          onOpen={onOpen}
          onPage={changePage}
          onSelect={onSelect}
          onToggle={toggle}
          parent={base}
          path={path}
          selectedKey={selectedKey}
          workspaceId={workspaceId}
        />

        {pending ? <SapSkeleton className="mt-2 h-3 w-40" label="Читаем каталог SAP" /> : null}

        {failedKey !== undefined ? (
          <SapAlert
            action={
              <SapButton
                onClick={() =>
                  void load(activeEntries[activeKeys.indexOf(failedKey)] ?? null, true)
                }
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            className="mt-2"
            title="Не удалось прочитать каталог SAP"
            tone="danger"
          >
            {listings[failedKey]?.error}
          </SapAlert>
        ) : null}

        {!pending && rootListing.nodes !== null && rootListing.nodes.length === 0 ? (
          <SapEmptyState
            compact
            description="В этой системе нет доступных объектов в выбранном пакете."
            icon={FolderTreeIcon}
            title="Каталог пуст"
          />
        ) : null}

        {limitReached ? (
          <p className="mt-2 text-muted-foreground text-xs">
            Показана часть каталога. Остальные объекты можно найти по маске.
          </p>
        ) : null}
      </div>
    </div>
  );
}

interface PackageLevelProps {
  readonly workspaceId: string;
  readonly parent: RepoEntry | null;
  readonly depth: number;
  readonly listings: Readonly<Record<string, ListingState>>;
  readonly path: readonly RepoEntry[];
  readonly offsets: Readonly<Record<string, number>>;
  readonly selectedKey: string;
  readonly onToggle: (depth: number, entry: RepoEntry, expanded: boolean) => void;
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onOpen: (entry: RepoEntry) => void;
  readonly onPage: (key: string, depth: number, page: number) => void;
}

function PackageLevel({
  workspaceId,
  parent,
  depth,
  listings,
  path,
  offsets,
  selectedKey,
  onToggle,
  onSelect,
  onOpen,
  onPage,
}: PackageLevelProps) {
  const key = `${workspaceId}::${listingKey(parent)}`;
  const listing = listings[key] ?? emptyListing;
  const nodes = listing.nodes;
  if (nodes === null || nodes.length === 0) return null;

  const offset = offsets[key] ?? 0;
  const page = nodes.slice(offset, offset + repositoryPageSize);

  return (
    <div className="min-w-0">
      <div className="flex min-w-0 flex-col gap-0.5">
        {page.map((entry) => {
          const entryKey = listingKey(entry);
          const expanded =
            path[depth] !== undefined && listingKey(path[depth] as RepoEntry) === entryKey;
          const ancestor = path.slice(0, depth).some((branch) => listingKey(branch) === entryKey);
          const expandable = isDirectory(entry) && !ancestor;
          const selected = selectedKey === `${entry.type}:${entry.name}`;
          return (
            <div className="min-w-0" key={`${depth}:${entryKey}`}>
              <div
                className={[
                  "flex min-h-7 min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors",
                  selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                ].join(" ")}
              >
                {expandable ? (
                  <SapTooltip label={expanded ? "Свернуть пакет" : "Развернуть пакет"}>
                    <button
                      aria-label={expanded ? `Свернуть ${entry.name}` : `Развернуть ${entry.name}`}
                      className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() => onToggle(depth, entry, !expanded)}
                      type="button"
                    >
                      <ChevronRightIcon
                        aria-hidden
                        className={`size-3.5 transition-transform ${expanded ? "rotate-90" : ""}`}
                      />
                    </button>
                  </SapTooltip>
                ) : (
                  <span aria-hidden className="size-5 shrink-0" />
                )}
                <button
                  className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => onSelect(entry)}
                  type="button"
                >
                  <SapObjectIcon type={entry.type} />
                  <span className="min-w-0 truncate font-mono text-xs">{entry.name}</span>
                  <span className="shrink-0 font-mono text-muted-foreground text-2xs">
                    {entry.type}
                  </span>
                  {entry.description ? (
                    <span className="min-w-0 truncate text-muted-foreground text-2xs">
                      {entry.description}
                    </span>
                  ) : null}
                </button>
                {!expandable ? (
                  <SapButton
                    aria-label={`Открыть ${entry.name}`}
                    onClick={() => onOpen(entry)}
                    size="xs"
                    variant="ghost"
                  >
                    Открыть
                  </SapButton>
                ) : null}
              </div>
              {expanded ? (
                <div className="ml-3.5 border-border/50 border-l pl-1.5">
                  <PackageLevel
                    depth={depth + 1}
                    listings={listings}
                    offsets={offsets}
                    onOpen={onOpen}
                    onPage={onPage}
                    onSelect={onSelect}
                    onToggle={onToggle}
                    parent={entry}
                    path={path}
                    selectedKey={selectedKey}
                    workspaceId={workspaceId}
                  />
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {nodes.length > repositoryPageSize ? (
        <SapPagination
          className="mt-1"
          onPageChange={(next) => onPage(key, depth, next)}
          page={Math.floor(offset / repositoryPageSize)}
          pageCount={Math.ceil(nodes.length / repositoryPageSize)}
          pageSize={repositoryPageSize}
          total={nodes.length}
        />
      ) : null}
    </div>
  );
}
