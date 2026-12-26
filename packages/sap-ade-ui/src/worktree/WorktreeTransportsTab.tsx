import {
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapTransportsSearchResult, SapTransportTask } from "../core/sapRpcTypes";
import { selectWorkspaceSlice, useSapStore } from "../core/sapStore";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput } from "../core/ui/SapInput";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { TransportAddView } from "./TransportAddView";
import {
  bindTransportToWorktreeAction,
  formatObjectsCountRu,
  runTransportAtcAction,
} from "./TransportDetailPane";
import { TransportStmsBadge } from "./TransportStmsBadge";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  collectPendingBatchTransportNumbers,
  errorText,
  transportStatusLabel,
} from "./worktreeHelpers";

export interface WorktreeTransportsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter?: string | undefined;
}
export type TransportOwnerFilter = "own" | "all";

export function evaluateOwnOpenTaskState(input: {
  readonly tasks: readonly SapTransportTask[];
  readonly viewer: string;
}) {
  const viewer = input.viewer.trim().toUpperCase();
  const match = input.tasks.find(
    (t) => t.owner.trim().toUpperCase() === viewer && t.status.trim().toUpperCase() !== "R",
  );
  return { hasOwnOpenTask: Boolean(match), ...(match ? { ownTaskNumber: match.number } : {}) };
}

export const isTransportNumberQuery = (value: string): boolean =>
  /^[A-Z0-9]{3}K[0-9]{5,}$/i.test(value.trim());

export function WorktreeTransportsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter = "",
}: WorktreeTransportsTabProps) {
  const [query, setQuery] = useState(filter);
  const [ownerFilter, setOwnerFilter] = useState<TransportOwnerFilter>("own");
  const [showAdd, setShowAdd] = useState(false);
  const [searchResults, setSearchResults] = useState<
    readonly SapTransportsSearchResult["items"][number][] | null
  >(null);
  const [searchError, setSearchError] = useState("");

  const slice = useSapStore((s) => selectWorkspaceSlice(s, workspaceId));
  const pendingTransports = useMemo(
    () => collectPendingBatchTransportNumbers(slice?.unresolvedPlans ?? []),
    [slice?.unresolvedPlans],
  );

  const searchAction = useAsyncAction(async () => {
    const q = query.trim();
    if (!q) return setSearchResults(null);
    setSearchError("");
    try {
      const res = await client.request("sap.transports.search", {
        workspaceId,
        query: q,
        owner: ownerFilter === "own" ? "self" : "all",
      });
      setSearchResults(res.items ?? []);
    } catch (err) {
      setSearchError(errorText(err, "Не удалось выполнить поиск транспортов."));
    }
  });

  const filteredBound = useMemo(() => {
    const list = data.transports ?? [];
    const q = query.trim().toUpperCase();
    return q
      ? list.filter(
          (t) => t.number.toUpperCase().includes(q) || (t.text ?? "").toUpperCase().includes(q),
        )
      : list;
  }, [data.transports, query]);

  const openDetail = (trkorr: string) =>
    nav.openTransport?.({ trkorr: trkorr.trim().toUpperCase() });

  if (showAdd) {
    const done = () => {
      setShowAdd(false);
      void data.refreshTransports();
    };
    return (
      <TransportAddView
        client={client}
        onBound={done}
        onCancel={() => setShowAdd(false)}
        onCreated={done}
        onRefresh={() => void data.refreshTransports()}
        workspace={workspace}
        workspaceId={workspaceId}
      />
    );
  }

  const renderCard = (row: {
    code: string;
    badge: string;
    badgeTone?: "success" | "outline";
    stmsStatus?: string;
    subtitle: string;
    count?: number;
    slot?: string;
    actions: ReactNode;
  }) => (
    <div
      className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/40 p-2.5"
      data-cts-trkorr={row.code}
      data-slot={row.slot}
      key={row.code}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <button
            className="cursor-pointer font-mono font-medium text-xs hover:underline"
            onClick={() => openDetail(row.code)}
            type="button"
          >
            {row.code}
          </button>
          <SapBadge size="sm" variant={row.badgeTone ?? "outline"}>
            {row.badge}
          </SapBadge>
          <TransportStmsBadge
            client={client}
            status={row.stmsStatus}
            trkorr={row.code}
            workspaceId={workspaceId}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">{row.actions}</div>
      </div>
      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
        <span className="truncate">{row.subtitle}</span>
        {row.count !== undefined ? (
          <span className="shrink-0 font-mono tabular-nums">{formatObjectsCountRu(row.count)}</span>
        ) : null}
      </div>
    </div>
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5"
      data-slot="sap-worktree-transports-tab"
    >
      <div className="flex items-center gap-1.5">
        <span className="relative flex min-w-0 flex-1 items-center">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
          />
          <SapInput
            aria-label="Поиск транспорта CTS"
            className="h-7 pl-7 text-xs"
            onChange={(e) => {
              const v = e.currentTarget.value;
              setQuery(v);
              if (!v.trim()) setSearchResults(null);
            }}
            onKeyDown={(e) => e.key === "Enter" && void searchAction.run()}
            placeholder="Номер запроса или текст…"
            value={query}
          />
        </span>
        <SapButton
          onClick={() => setOwnerFilter((f) => (f === "own" ? "all" : "own"))}
          size="xs"
          variant="outline"
        >
          {ownerFilter === "own" ? "Мои" : "Все"}
        </SapButton>
        <SapButton
          onClick={() => void searchAction.run()}
          pending={searchAction.pending}
          size="xs"
          variant="outline"
        >
          Найти
        </SapButton>
        <SapButton
          aria-label="Добавить транспорт"
          onClick={() => setShowAdd(true)}
          size="xs"
          variant="ghost"
        >
          <PlusIcon aria-hidden className="size-3.5" />
        </SapButton>
        <SapButton
          aria-label="Обновить транспорты"
          onClick={() => void data.refreshTransports()}
          size="xs"
          variant="ghost"
        >
          <RefreshCwIcon aria-hidden className="size-3.5" />
        </SapButton>
      </div>

      {data.transportsError || searchError ? (
        <SapAlert size="compact" tone="danger">
          {data.transportsError || searchError}
        </SapAlert>
      ) : null}

      {searchResults ? (
        <div className="flex flex-col gap-1.5" data-slot="sap-transports-search-results">
          <div className="text-2xs text-muted-foreground">{`Найдено в SAP: ${searchResults.length}`}</div>
          {searchResults.map((item) =>
            renderCard({
              code: item.trkorr,
              badge: item.status,
              stmsStatus: item.statusCode,
              subtitle: item.description || item.owner,
              actions: (
                <SapButton
                  onClick={() =>
                    void bindTransportToWorktreeAction({
                      client,
                      workspaceId,
                      trkorr: item.trkorr,
                      nav,
                    }).then(() => data.refreshTransports())
                  }
                  size="xs"
                  variant="outline"
                >
                  Привязать
                </SapButton>
              ),
            }),
          )}
        </div>
      ) : null}

      {filteredBound.length === 0 ? (
        <SapEmptyState compact title="Нет привязанных транспортов" />
      ) : (
        <div className="flex flex-col gap-1.5">
          {filteredBound.map((tr) => {
            const code = tr.number.trim().toUpperCase();
            return renderCard({
              code,
              badge: transportStatusLabel(tr.status),
              badgeTone: tr.status === "R" ? "success" : "outline",
              stmsStatus: tr.status,
              subtitle: tr.text || "Без описания",
              count: tr.total ?? tr.objects.length,
              slot: "bound-transport-card",
              actions: (
                <>
                  {!pendingTransports.has(code) ? (
                    <SapButton
                      data-slot="sap-cts-check-atc"
                      onClick={() =>
                        void runTransportAtcAction({ client, workspaceId, trkorr: code, nav })
                      }
                      size="xs"
                      variant="ghost"
                    >
                      <ShieldCheckIcon aria-hidden className="size-3" />
                    </SapButton>
                  ) : null}
                  <SapButton
                    aria-label={`Открыть CTS-запрос ${code}`}
                    data-slot="sap-cts-open-detail"
                    onClick={() => openDetail(code)}
                    size="xs"
                    variant="ghost"
                  >
                    <ExternalLinkIcon aria-hidden className="size-3" />
                  </SapButton>
                </>
              ),
            });
          })}
        </div>
      )}
    </div>
  );
}
