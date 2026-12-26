import {
  ExternalLinkIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapTransportsSearchItem, SapTransportTask } from "../core/sapRpcTypes";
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

export interface OwnTaskEvaluation {
  readonly hasOwnOpenTask: boolean;
  readonly ownTaskNumber?: string | undefined;
}

export const ctsTaskTypeLabel = (type: string): string =>
  type.toUpperCase() === "S"
    ? "Разработка/коррекция"
    : type.toUpperCase() === "Q"
      ? "Настройка"
      : "Задача";

export const ctsTaskStatusLabel = (status: string): string =>
  status.toUpperCase() === "R" ? "Освобождена" : "Изменяемая";

export function parseE070TransportTasks(raw: unknown): readonly SapTransportTask[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const r = row as Record<string, unknown>;
    const number = String(r.TRKORR ?? r.number ?? "")
      .trim()
      .toUpperCase();
    if (!number) return [];
    return [
      {
        number,
        owner: String(r.AS4USER ?? r.owner ?? "")
          .trim()
          .toUpperCase(),
        status: String(r.TRSTATUS ?? r.status ?? "D")
          .trim()
          .toUpperCase(),
        type: String(r.TRFUNCTION ?? r.type ?? "S")
          .trim()
          .toUpperCase(),
        text: String(r.AS4TEXT ?? r.text ?? "").trim(),
      },
    ];
  });
}

export function evaluateOwnOpenTaskState(input: {
  readonly tasks: readonly SapTransportTask[];
  readonly viewer: string;
}): OwnTaskEvaluation {
  const viewer = input.viewer.trim().toUpperCase();
  const match = input.tasks.find(
    (t) => t.owner.trim().toUpperCase() === viewer && t.status.trim().toUpperCase() !== "R",
  );
  return { hasOwnOpenTask: Boolean(match), ...(match ? { ownTaskNumber: match.number } : {}) };
}

export function isTransportNumberQuery(value: string): boolean {
  return /^[A-Z0-9]{3}K[0-9]{5,}$/i.test(value.trim());
}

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
  const [searchResults, setSearchResults] = useState<readonly SapTransportsSearchItem[] | null>(
    null,
  );
  const [searchError, setSearchError] = useState("");

  const slice = useSapStore((s) => selectWorkspaceSlice(s, workspaceId));
  const pendingTransports = useMemo(
    () => collectPendingBatchTransportNumbers(slice?.unresolvedPlans ?? []),
    [slice?.unresolvedPlans],
  );

  const searchAction = useAsyncAction(async () => {
    const q = query.trim();
    if (!q) {
      setSearchResults(null);
      return;
    }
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
    if (!q) return list;
    return list.filter(
      (t) => t.number.toUpperCase().includes(q) || (t.text ?? "").toUpperCase().includes(q),
    );
  }, [data.transports, query]);

  const openDetail = (trkorr: string) => {
    nav.openTransport?.({ trkorr: trkorr.trim().toUpperCase() });
  };

  if (showAdd) {
    return (
      <TransportAddView
        client={client}
        onBound={() => {
          setShowAdd(false);
          void data.refreshTransports();
        }}
        onCancel={() => setShowAdd(false)}
        onCreated={() => {
          setShowAdd(false);
          void data.refreshTransports();
        }}
        onRefresh={() => void data.refreshTransports()}
        workspace={workspace}
        workspaceId={workspaceId}
      />
    );
  }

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
              setQuery(e.currentTarget.value);
              if (!e.currentTarget.value.trim()) setSearchResults(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") void searchAction.run();
            }}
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
          {searchResults.map((item) => (
            <div
              className="flex items-center justify-between gap-2 rounded-md border border-border/60 bg-card/40 px-2.5 py-2"
              key={item.trkorr}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <button
                    className="cursor-pointer font-mono font-medium text-xs hover:underline"
                    onClick={() => openDetail(item.trkorr)}
                    type="button"
                  >
                    {item.trkorr}
                  </button>
                  <SapBadge size="sm" variant="outline">
                    {item.status}
                  </SapBadge>
                  <TransportStmsBadge
                    client={client}
                    status={item.statusCode}
                    trkorr={item.trkorr}
                    workspaceId={workspaceId}
                  />
                </div>
                <div className="truncate text-2xs text-muted-foreground">
                  {item.description || item.owner}
                </div>
              </div>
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
            </div>
          ))}
        </div>
      ) : null}

      {filteredBound.length === 0 ? (
        <SapEmptyState compact title="Нет привязанных транспортов" />
      ) : (
        <div className="flex flex-col gap-1.5">
          {filteredBound.map((tr) => {
            const code = tr.number.trim().toUpperCase();
            const isPending = pendingTransports.has(code);
            return (
              <div
                className="flex flex-col gap-1.5 rounded-md border border-border/60 bg-card/40 p-2.5"
                key={code}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <button
                      className="cursor-pointer font-mono font-medium text-xs hover:underline"
                      onClick={() => openDetail(code)}
                      type="button"
                    >
                      {code}
                    </button>
                    <SapBadge size="sm" variant={tr.status === "R" ? "success" : "outline"}>
                      {transportStatusLabel(tr.status)}
                    </SapBadge>
                    <TransportStmsBadge
                      client={client}
                      status={tr.status}
                      trkorr={code}
                      workspaceId={workspaceId}
                    />
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {!isPending ? (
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
                      aria-label="Открыть транспорт"
                      onClick={() => openDetail(code)}
                      size="xs"
                      variant="ghost"
                    >
                      <ExternalLinkIcon aria-hidden className="size-3" />
                    </SapButton>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <span className="truncate">{tr.text || "Без описания"}</span>
                  <span className="shrink-0 font-mono tabular-nums">
                    {formatObjectsCountRu(tr.total ?? tr.objects.length)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
