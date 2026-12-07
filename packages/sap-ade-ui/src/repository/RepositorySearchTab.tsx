import { SearchIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  chipQuery,
  parseRepositoryQuery,
  repositoryTypeChips,
  type RepositoryTypeGroup,
} from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import {
  entryFromObject,
  isDirectory,
  pageOffset,
  repositoryPageSize,
  repositoryTypeOptions,
  type RepoEntry,
} from "./repositoryModel";

interface SearchState {
  readonly query: string;
  readonly type: string;
  readonly typeGroup: "" | RepositoryTypeGroup;
  readonly entries: readonly RepoEntry[];
  readonly limitReached: boolean;
  readonly pending: boolean;
  readonly error: string | null;
}

const emptySearch: SearchState = {
  query: "",
  type: "all",
  typeGroup: "",
  entries: [],
  limitReached: false,
  pending: false,
  error: null,
};

export interface RepositorySearchTabProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly initialQuery: string;
  readonly selectedKey: string;
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onOpen: (entry: RepoEntry) => void;
  readonly onOpenDirectory: (entry: RepoEntry) => void;
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Поиск объектов SAP не выполнен.";
}

interface SearchObjectsResult {
  readonly entries: readonly RepoEntry[];
  readonly limitReached: boolean;
}

async function searchObjects(
  client: SapApiClient,
  workspaceId: string,
  query: string,
  type: string,
  typeGroup: "" | RepositoryTypeGroup,
  signal: AbortSignal,
): Promise<SearchObjectsResult> {
  const data = await client.request(
    "sap.repository.search",
    {
      workspaceId,
      query,
      ...(type !== "all" ? { type } : {}),
      ...(typeGroup ? { typeGroup } : {}),
    },
    {
      signal,
      timeoutMs: 60_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  const raw = Array.isArray(data.entries)
    ? data.entries
    : Array.isArray(data.items)
      ? data.items
      : [];
  return {
    entries: raw.map(entryFromObject).filter((entry) => entry.name),
    limitReached: data.limitReached === true,
  };
}

export function RepositorySearchTab({
  workspaceId,
  client,
  initialQuery,
  selectedKey,
  onSelect,
  onOpen,
  onOpenDirectory,
}: RepositorySearchTabProps) {
  const [mask, setMask] = useState(initialQuery);
  const [type, setType] = useState("all");
  const [typeGroup, setTypeGroup] = useState<"" | RepositoryTypeGroup>("");
  const [search, setSearch] = useState<SearchState>(() => ({
    ...emptySearch,
    pending: initialQuery.trim() !== "",
  }));
  const [offset, setOffset] = useState(0);
  const controllers = useRef(new Map<string, AbortController>());

  const track = (key: string) => {
    const controller = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, controller);
    return controller;
  };

  const release = (key: string, controller: AbortController) => {
    if (controllers.current.get(key) === controller) controllers.current.delete(key);
  };

  async function run(
    raw: string,
    nextType = type,
    nextGroup: "" | RepositoryTypeGroup = typeGroup,
    usePrefix = true,
  ) {
    const parsed = parseRepositoryQuery(raw);
    const effectiveQuery = (usePrefix ? parsed.query : parsed.query || raw.trim()).trim();
    if (!effectiveQuery) return;
    const effectiveType = parsed.prefix && usePrefix ? parsed.type : nextType;
    const effectiveGroup: "" | RepositoryTypeGroup =
      parsed.prefix && usePrefix ? (parsed.typeGroup ?? "") : nextGroup;
    if (parsed.prefix && usePrefix) {
      setType(effectiveType);
      setTypeGroup(effectiveGroup);
    }
    const controller = track("search");
    setSearch({
      query: effectiveQuery,
      type: effectiveType,
      typeGroup: effectiveGroup,
      entries: [],
      limitReached: false,
      pending: true,
      error: null,
    });
    setOffset(0);
    try {
      const data = await searchObjects(
        client,
        workspaceId,
        effectiveQuery,
        effectiveType,
        effectiveGroup,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      setSearch({
        query: effectiveQuery,
        type: effectiveType,
        typeGroup: effectiveGroup,
        entries: data.entries,
        limitReached: data.limitReached,
        pending: false,
        error: null,
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      setSearch({
        query: effectiveQuery,
        type: effectiveType,
        typeGroup: effectiveGroup,
        entries: [],
        limitReached: false,
        pending: false,
        error: errorText(cause),
      });
    } finally {
      release("search", controller);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the repository search requested by a SAP navigation event
  useEffect(() => {
    if (!initialQuery.trim()) return;
    const parsed = parseRepositoryQuery(initialQuery);
    const query = parsed.query.trim();
    if (!query) return;
    const effectiveType = parsed.type;
    const effectiveGroup: "" | RepositoryTypeGroup = parsed.typeGroup ?? "";
    const controller = new AbortController();
    controllers.current.get("search")?.abort();
    controllers.current.set("search", controller);
    void searchObjects(client, workspaceId, query, effectiveType, effectiveGroup, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setType(effectiveType);
        setTypeGroup(effectiveGroup);
        setMask(query);
        setSearch({
          query,
          type: effectiveType,
          typeGroup: effectiveGroup,
          entries: data.entries,
          limitReached: data.limitReached,
          pending: false,
          error: null,
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setSearch({
          query,
          type: effectiveType,
          typeGroup: effectiveGroup,
          entries: [],
          limitReached: false,
          pending: false,
          error: errorText(cause),
        });
      })
      .finally(() => {
        if (controllers.current.get("search") === controller) controllers.current.delete("search");
      });
    return () => {
      controller.abort();
      if (controllers.current.get("search") === controller) controllers.current.delete("search");
    };
  }, [client, workspaceId, initialQuery]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight SAP object searches when the tab unmounts
  useEffect(
    () => () => {
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
    },
    [],
  );

  const page = search.entries.slice(offset, offset + repositoryPageSize);
  const trimmed = mask.trim();

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <form
        className="flex min-w-0 items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void run(mask);
        }}
      >
        <SapSearchInput
          aria-label="Имя или маска"
          className="h-7 min-w-0 flex-1 rounded-md text-xs sm:h-7"
          maxLength={60}
          onChange={(event) => setMask(event.currentTarget.value)}
          placeholder="Имя или маска, например cl:zcl_order"
          value={mask}
        />
        <SapButton disabled={!trimmed} size="sm" type="submit" variant="default">
          <SearchIcon aria-hidden />
          Найти
        </SapButton>
      </form>

      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {repositoryTypeChips.map((chip) => {
          const active =
            chip.value === "DDIC"
              ? typeGroup === "DDIC"
              : chip.value === "all"
                ? type === "all" && typeGroup === ""
                : type === chip.value && typeGroup === "";
          return (
            <SapButton
              key={chip.value}
              onClick={() => {
                const next = chipQuery(chip.value, mask);
                setType(next.type);
                setTypeGroup(next.typeGroup ?? "");
                setOffset(0);
                if (mask.trim()) void run(mask, next.type, next.typeGroup ?? "", false);
              }}
              size="xs"
              variant={active ? "secondary" : "ghost"}
            >
              {chip.label}
            </SapButton>
          );
        })}
      </div>

      <SapSelect
        ariaLabel="Тип объекта"
        onValueChange={(value) => {
          setType(value);
          setTypeGroup("");
          if (search.entries.length > 0 && mask.trim()) void run(mask, value, "", false);
        }}
        options={repositoryTypeOptions}
        value={type}
      />

      {search.error ? (
        <SapAlert
          action={
            <SapButton onClick={() => void run(search.query)} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          title="Поиск не выполнен"
          tone="danger"
        >
          {search.error}
        </SapAlert>
      ) : null}

      {search.pending ? <SapSkeleton className="h-3 w-44" label="Ищем объекты SAP" /> : null}

      {!search.pending && search.entries.length === 0 && search.query && !search.error ? (
        <SapEmptyState
          compact
          description={`По маске «${search.query}» ничего не найдено. Уточните маску или тип объекта.`}
          icon={SearchIcon}
          title="Нет результатов"
        />
      ) : null}

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
        <div className="flex min-w-0 flex-col gap-0.5">
          {page.map((entry) => {
            const key = `${entry.type}:${entry.name}`;
            const selected = selectedKey === key;
            return (
              <div
                className={[
                  "flex min-h-7 min-w-0 items-center gap-1 rounded-md px-2 py-1 transition-colors",
                  selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/60",
                ].join(" ")}
                key={key}
              >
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
                  {entry.packageName ? (
                    <span className="shrink-0 font-mono text-muted-foreground text-2xs">
                      {entry.packageName}
                    </span>
                  ) : null}
                  {entry.description ? (
                    <span className="min-w-0 truncate text-muted-foreground text-2xs">
                      {entry.description}
                    </span>
                  ) : null}
                </button>
                {isDirectory(entry) ? (
                  <SapButton onClick={() => onOpenDirectory(entry)} size="xs" variant="ghost">
                    Открыть
                  </SapButton>
                ) : (
                  <SapButton onClick={() => onOpen(entry)} size="xs" variant="ghost">
                    Открыть
                  </SapButton>
                )}
              </div>
            );
          })}
        </div>
        {search.entries.length > repositoryPageSize ? (
          <SapPagination
            className="mt-1"
            onPageChange={(next) => setOffset(pageOffset(next, repositoryPageSize))}
            page={Math.floor(offset / repositoryPageSize)}
            pageCount={Math.ceil(search.entries.length / repositoryPageSize)}
            pageSize={repositoryPageSize}
            total={search.entries.length}
          />
        ) : null}
        {search.limitReached ? (
          <p className="mt-1 text-muted-foreground text-xs">
            Достигнут лимит выдачи. Уточните маску или тип объекта.
          </p>
        ) : null}
      </div>
    </div>
  );
}
