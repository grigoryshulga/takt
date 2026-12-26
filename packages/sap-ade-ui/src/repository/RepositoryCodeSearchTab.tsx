import { XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import { groupSourceMatches, objectTypeCode, type SourceGroup } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { readSapWorkspaceSlice, useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { useScopedBanner } from "../core/ui/useScopedBanner";

type Opt<T> = T | undefined;
const LIMITS = [
  { value: "50", label: "50" },
  { value: "150", label: "150" },
  { value: "500", label: "500" },
];
const normPkgs = (items?: readonly string[]) =>
  Array.from(new Set((items ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean))).slice(
    0,
    10,
  );
const matchLine = (m?: { readonly lineNumber?: Opt<number>; readonly line?: Opt<number> }) =>
  m
    ? (m.lineNumber ?? (Number.isSafeInteger(m.line) ? (m.line as number) + 1 : undefined))
    : undefined;

export interface RepositoryCodeSearchTabProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav?: Opt<SapLaneNavigation>;
  readonly suggestedPackages: readonly string[];
  readonly defaultPackages?: Opt<readonly string[]>;
  readonly readProfileId?: Opt<string | null>;
  readonly openingSourceKey?: Opt<string | null>;
  readonly onOpenSourceInEditor: (group: SourceGroup, line?: Opt<number>) => void;
}

export function resolveInitialCodeSearchPackages(
  cached:
    | { readonly packages: readonly string[]; readonly userEditedPackages?: Opt<boolean> }
    | undefined,
  defaultPackages: Opt<readonly string[]>,
): readonly string[] {
  return cached && (cached.packages.length > 0 || cached.userEditedPackages)
    ? cached.packages
    : normPkgs(defaultPackages);
}

export function RepositoryCodeSearchTab({
  workspaceId,
  client,
  nav,
  suggestedPackages,
  defaultPackages,
  readProfileId,
  openingSourceKey,
  onOpenSourceInEditor,
}: RepositoryCodeSearchTabProps) {
  const cached = readSapWorkspaceSlice(workspaceId)?.repositoryState.codeSearch;
  const [query, setQuery] = useState(() => cached?.query ?? "");
  const [packages, setPackages] = useState<readonly string[]>(() =>
    resolveInitialCodeSearchPackages(cached, defaultPackages),
  );
  const [userEdited, setUserEdited] = useState(() => cached?.userEditedPackages === true);
  const [draft, setDraft] = useState("");
  const [regex, setRegex] = useState(() => cached?.regex ?? false);
  const [limit, setLimit] = useState(() => cached?.limit ?? "150");
  const [res, setRes] = useState({
    matches: cached?.matches ?? [],
    truncated: cached?.truncated ?? false,
    pending: false,
    error: "",
  });
  const [checkingOut, setCheckingOut] = useState("");
  const banner = useScopedBanner(workspaceId);
  const delayed = useDelayedLoading(res.pending);
  const ctrlRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates default worktree packages once from async RPC
  useEffect(() => {
    if (userEdited || packages.length > 0) return;
    const norm = normPkgs(defaultPackages);
    if (!norm.length) return;
    setPackages(norm);
    useSapStore.getState().patchRepositoryState(workspaceId, { codeSearch: { packages: norm } });
  }, [defaultPackages, packages.length, userEdited, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight code search on unmount
  useEffect(
    () => () => {
      ctrlRef.current?.abort();
      ctrlRef.current = null;
    },
    [],
  );

  const updatePkgs = (next: readonly string[]) => {
    setPackages(next);
    setUserEdited(true);
    useSapStore.getState().patchRepositoryState(workspaceId, {
      codeSearch: { packages: next, userEditedPackages: true },
    });
  };
  const addPkg = (raw: string) => {
    const name = raw.trim().toUpperCase();
    setDraft("");
    if (name && !packages.includes(name) && packages.length < 10) updatePkgs([...packages, name]);
  };

  async function find() {
    const text = query.trim();
    if (!text || !packages.length) return;
    ctrlRef.current?.abort();
    const ctrl = (ctrlRef.current = new AbortController());
    setRes((r) => ({ ...r, pending: true, error: "" }));
    try {
      const data = await client.request(
        "sap.sourceSearch",
        {
          workspaceId,
          query: text,
          packages: [...packages],
          regex,
          maxResults: Number(limit) || 150,
          ...(readProfileId ? { profileId: readProfileId } : {}),
        },
        {
          signal: ctrl.signal,
          timeoutMs: 90_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (ctrl.signal.aborted) return;
      const matches = Array.isArray(data?.matches) ? data.matches : [];
      setRes({ matches, truncated: data?.truncated === true, pending: false, error: "" });
      useSapStore.getState().patchRepositoryState(workspaceId, {
        codeSearch: {
          query,
          searchedQuery: text,
          regex,
          limit,
          matches,
          skipped: [],
          truncated: data?.truncated === true,
        },
      });
    } catch (cause) {
      if (!ctrl.signal.aborted)
        setRes((r) => ({
          ...r,
          pending: false,
          error:
            cause instanceof Error && cause.message ? cause.message : "Поиск по коду не выполнен.",
        }));
    }
  }

  const checkout = async (g: SourceGroup) => {
    if (checkingOut || readProfileId) return;
    setCheckingOut(g.key);
    try {
      await client.request("sap.repository.checkout", {
        workspaceId,
        object: { type: objectTypeCode(g.objectType), name: g.objectName },
      });
      nav?.notify?.({
        title: "Выгружено",
        body: `${g.objectType} ${g.objectName}`,
        tone: "success",
      });
    } catch (cause) {
      banner.set(cause instanceof Error && cause.message ? cause.message : "Ошибка выгрузки.");
    } finally {
      setCheckingOut("");
    }
  };

  const groups = groupSourceMatches(res.matches);
  const extraSuggested = suggestedPackages.filter((p) => !packages.includes(p));

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden"
      data-slot="sap-code-search-tab"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <SapSearchInput
          aria-label="Поиск по коду ABAP"
          className="h-7 font-mono text-xs"
          onChange={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void find();
            }
          }}
          placeholder="Текст или regex в ABAP…"
          size="compact"
          value={query}
          wrapperClassName="min-w-40 flex-1"
        />
        <SapSelect
          ariaLabel="Лимит совпадений"
          className="w-20"
          onValueChange={setLimit}
          options={LIMITS}
          size="compact"
          value={limit}
        />
        <SapButton
          disabled={res.pending || !query.trim() || !packages.length}
          onClick={() => void find()}
          pending={res.pending}
          size="compact"
          variant="default"
        >
          Найти
        </SapButton>
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-2xs">
        {packages.map((pkg) => (
          <span
            className="inline-flex items-center gap-1 rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 font-mono"
            key={pkg}
          >
            {pkg}
            <button
              aria-label={`Убрать пакет ${pkg}`}
              className="cursor-pointer"
              onClick={() => updatePkgs(packages.filter((p) => p !== pkg))}
              type="button"
            >
              <XIcon className="size-2.5" />
            </button>
          </span>
        ))}
        <SapInput
          aria-label="Добавить пакет"
          className="h-6 w-28 font-mono text-2xs"
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addPkg(draft);
            }
          }}
          placeholder="+ пакет…"
          size="compact"
          value={draft}
        />
        <label className="ml-auto inline-flex items-center gap-1.5 text-muted-foreground">
          <SapSwitch checked={regex} onCheckedChange={setRegex} />
          <span>Regex</span>
        </label>
      </div>
      {extraSuggested.length > 0 && (
        <div className="flex flex-wrap gap-1 text-3xs">
          {extraSuggested.slice(0, 6).map((pkg) => (
            <button
              className="cursor-pointer rounded border border-border/60 px-1.5 py-0.5 font-mono text-muted-foreground hover:bg-accent/50"
              key={pkg}
              onClick={() => addPkg(pkg)}
              type="button"
            >
              + {pkg}
            </button>
          ))}
        </div>
      )}
      {banner.value && (
        <SapAlert
          autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
          dismissKey={banner.seq}
          onDismiss={banner.clear}
          size="compact"
          title="Ошибка"
          tone="danger"
        >
          {banner.value}
        </SapAlert>
      )}
      {res.error && (
        <SapAlert size="compact" title="Поиск не выполнен" tone="danger">
          {res.error}
        </SapAlert>
      )}
      <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto">
        {delayed && !groups.length ? (
          <SapInspectorTabSkeleton count={4} />
        ) : !groups.length ? (
          <SapEmptyState
            compact
            description="Укажите пакеты и запрос для поиска по исходному коду."
            title="Поиск по коду ABAP"
          />
        ) : (
          groups.map((g) => (
            <SapCollapsible
              defaultOpen
              key={g.key}
              title={
                <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                  <SapObjectIcon type={g.objectType} />
                  {g.objectName} ({g.matches.length})
                </span>
              }
            >
              <div className="space-y-1 p-1.5">
                <div className="flex gap-1.5">
                  <SapButton
                    disabled={openingSourceKey === g.key}
                    onClick={() => onOpenSourceInEditor(g, matchLine(g.matches[0]))}
                    size="xs"
                    variant="outline"
                  >
                    Открыть код
                  </SapButton>
                  {!readProfileId && (
                    <SapButton
                      disabled={checkingOut === g.key}
                      onClick={() => void checkout(g)}
                      size="xs"
                      variant="ghost"
                    >
                      Выгрузить
                    </SapButton>
                  )}
                </div>
                {g.matches.slice(0, 8).map((m) => {
                  const ln = matchLine(m);
                  return (
                    <button
                      className="flex w-full cursor-pointer items-baseline gap-2 rounded px-1.5 py-0.5 text-left font-mono text-2xs hover:bg-accent/50"
                      key={`${g.key}:${ln ?? ""}:${m.text ?? ""}`}
                      onClick={() => onOpenSourceInEditor(g, ln)}
                      type="button"
                    >
                      {ln !== undefined && (
                        <span className="w-10 shrink-0 text-right text-muted-foreground tabular-nums">
                          {ln}
                        </span>
                      )}
                      <span className="min-w-0 flex-1 truncate">{m.text ?? ""}</span>
                    </button>
                  );
                })}
              </div>
            </SapCollapsible>
          ))
        )}
      </div>
    </div>
  );
}
