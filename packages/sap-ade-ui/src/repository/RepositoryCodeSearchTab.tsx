import { useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { readSapWorkspaceSlice, useSapStore } from "../core/sapStore";
import type { SapSourceSkippedItem } from "../core/sapRpcTypes";
import {
  groupSourceMatches,
  normalizeSapWarnings,
  objectTypeCode,
  type Checkout,
  type SourceGroup,
} from "../core/models";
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
import { useScopedBanner, useScopedRecord } from "../core/ui/useScopedBanner";

const matchLimits = [
  { value: "50", label: "50 совпадений" },
  { value: "150", label: "150 совпадений" },
  { value: "500", label: "500 совпадений" },
];

interface CodeSearchState {
  readonly matches: readonly {
    readonly objectType: string;
    readonly objectName: string;
    readonly line?: number | undefined;
    readonly lineNumber?: number | undefined;
    readonly text?: string | undefined;
  }[];
  readonly skipped: readonly string[];
  readonly truncated: boolean;
  readonly pending: boolean;
  readonly error: string | null;
  readonly query: string;
}

const emptyResult: CodeSearchState = {
  matches: [],
  skipped: [],
  truncated: false,
  pending: false,
  error: null,
  query: "",
};

export interface RepositoryCodeSearchTabProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav?: SapLaneNavigation | undefined;
  readonly suggestedPackages: readonly string[];
  readonly defaultPackages?: readonly string[] | undefined;
  readonly readProfileId?: string | null | undefined;
  readonly openingSourceKey?: string | null | undefined;
  readonly onOpenSourceInEditor: (group: SourceGroup, line?: number | undefined) => void;
}

const formatSkipped = (item: SapSourceSkippedItem) =>
  typeof item === "string"
    ? item.trim()
    : [
        typeof item?.objectType === "string" ? item.objectType.trim() : "",
        typeof item?.objectName === "string" ? item.objectName.trim() : "",
      ]
        .filter(Boolean)
        .join(" ");

const errorText = (cause: unknown) =>
  cause instanceof Error && cause.message
    ? cause.message
    : "Поиск по исходному коду SAP не выполнен.";

const normalizePkgs = (items?: readonly string[]) =>
  Array.from(new Set((items ?? []).map((s) => s.trim().toUpperCase()).filter(Boolean))).slice(
    0,
    10,
  );

export function resolveInitialCodeSearchPackages(
  cached:
    | { readonly packages: readonly string[]; readonly userEditedPackages?: boolean | undefined }
    | undefined,
  defaultPackages: readonly string[] | undefined,
): readonly string[] {
  return cached && (cached.packages.length > 0 || cached.userEditedPackages)
    ? cached.packages
    : normalizePkgs(defaultPackages);
}

const matchLine = (m?: {
  readonly lineNumber?: number | undefined;
  readonly line?: number | undefined;
}) =>
  m
    ? (m.lineNumber ?? (Number.isSafeInteger(m.line) ? (m.line as number) + 1 : undefined))
    : undefined;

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
  const isReadOnlyOverride = Boolean(readProfileId);
  const cached = readSapWorkspaceSlice(workspaceId)?.repositoryState.codeSearch;
  const [query, setQuery] = useState(() => cached?.query ?? "");
  const [packages, setPackages] = useState<readonly string[]>(() =>
    resolveInitialCodeSearchPackages(cached, defaultPackages),
  );
  const [userEditedPackages, setUserEditedPackages] = useState(
    () => cached?.userEditedPackages === true,
  );
  const [draft, setDraft] = useState("");
  const [regex, setRegex] = useState(() => cached?.regex ?? false);
  const [limit, setLimit] = useState(() => cached?.limit ?? "150");
  const [result, setResult] = useState<CodeSearchState>(() =>
    cached
      ? {
          matches: cached.matches,
          skipped: cached.skipped,
          truncated: cached.truncated,
          pending: false,
          error: null,
          query: cached.searchedQuery,
        }
      : emptyResult,
  );
  const [selectedKey, setSelectedKey] = useState("");
  const showDelayedSkeleton = useDelayedLoading(result.pending);
  const [checkingOut, setCheckingOut] = useState("");
  const checkoutBanner = useScopedRecord<{
    readonly objectName: string;
    readonly outcome: Checkout;
  }>(workspaceId);
  const actionErrorBanner = useScopedBanner(workspaceId);
  const controllers = useRef(new Map<string, AbortController>());

  const persist = (
    patch: Parameters<
      ReturnType<typeof useSapStore.getState>["patchRepositoryState"]
    >[1]["codeSearch"],
  ) => {
    if (patch) useSapStore.getState().patchRepositoryState(workspaceId, { codeSearch: patch });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hydrates default worktree packages once from async RPC
  useEffect(() => {
    if (userEditedPackages || packages.length > 0) return;
    const normalized = normalizePkgs(defaultPackages);
    if (normalized.length === 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- hydrates default worktree packages once from async RPC
    setPackages(normalized);
    useSapStore
      .getState()
      .patchRepositoryState(workspaceId, { codeSearch: { packages: normalized } });
  }, [defaultPackages, packages.length, userEditedPackages, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight code search/checkout requests on unmount
  useEffect(
    () => () => {
      for (const c of controllers.current.values()) c.abort();
      controllers.current.clear();
    },
    [],
  );

  const addPackage = (raw: string) => {
    const name = raw.trim().toUpperCase();
    setDraft("");
    if (!name || packages.includes(name) || packages.length >= 10) return;
    const next = [...packages, name];
    setPackages(next);
    setUserEditedPackages(true);
    persist({ packages: next, userEditedPackages: true });
  };

  const removePackage = (name: string) => {
    const next = packages.filter((item) => item !== name);
    setPackages(next);
    setUserEditedPackages(true);
    persist({ packages: next, userEditedPackages: true });
  };

  async function find() {
    const text = query.trim();
    if (!text || packages.length === 0) return;
    const controller = new AbortController();
    controllers.current.get("search")?.abort();
    controllers.current.set("search", controller);
    setResult((prev) => ({ ...prev, pending: true, error: null }));
    setSelectedKey("");
    checkoutBanner.set(null);
    try {
      const data = await client.request(
        "sap.sourceSearch",
        {
          workspaceId,
          query: text,
          packages,
          regex,
          maxResults: Number(limit),
          ...(readProfileId ? { profileId: readProfileId } : {}),
        },
        {
          signal: controller.signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (controller.signal.aborted) return;
      const skipped = Array.isArray(data.skippedObjects)
        ? [...new Set(data.skippedObjects.map(formatSkipped).filter(Boolean))]
        : [];
      const matches = Array.isArray(data.matches) ? data.matches : [];
      const truncated = data.truncated === true;
      setResult({ matches, skipped, truncated, pending: false, error: null, query: text });
      persist({
        query: text,
        packages,
        regex,
        limit,
        searchedQuery: text,
        matches,
        skipped,
        truncated,
      });
    } catch (cause) {
      if (!controller.signal.aborted)
        setResult({ ...emptyResult, error: errorText(cause), query: text });
    } finally {
      if (controllers.current.get("search") === controller) controllers.current.delete("search");
    }
  }

  async function checkoutGroup(group: SourceGroup) {
    if (checkingOut || controllers.current.has("checkout")) return;
    const controller = new AbortController();
    controllers.current.set("checkout", controller);
    actionErrorBanner.set("");
    checkoutBanner.set(null);
    setCheckingOut(group.key);
    try {
      const outcome = await client.request(
        "sap.repository.checkout",
        { workspaceId, object: { type: objectTypeCode(group.objectType), name: group.objectName } },
        {
          signal: controller.signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (!controller.signal.aborted) checkoutBanner.set({ objectName: group.objectName, outcome });
    } catch (cause) {
      if (!controller.signal.aborted) {
        const message = errorText(cause);
        if (nav?.notify)
          nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
        else actionErrorBanner.set(message);
      }
    } finally {
      if (controllers.current.get("checkout") === controller)
        controllers.current.delete("checkout");
      if (!controller.signal.aborted) setCheckingOut("");
    }
  }

  const groups = groupSourceMatches(result.matches);
  const quick = suggestedPackages
    .filter((name) => name && !packages.includes(name.toUpperCase()))
    .slice(0, 6);
  const checkout = checkoutBanner.value;
  const warnings = checkout ? normalizeSapWarnings(checkout.outcome.warnings) : [];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <SapSearchInput
          aria-label="Строка в исходниках SAP"
          className="h-8 min-w-0 flex-1 rounded-md text-xs sm:h-8"
          maxLength={512}
          onChange={(e) => {
            setQuery(e.currentTarget.value);
            persist({ query: e.currentTarget.value });
          }}
          placeholder="Строка или выражение в исходниках SAP"
          value={query}
        />
        <SapButton
          disabled={!query.trim() || packages.length === 0 || result.pending}
          pending={result.pending}
          pendingLabel="Ищем…"
          size="default"
          type="submit"
          variant="default"
        >
          Найти
        </SapButton>
      </form>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SapSwitch
          checked={regex}
          label="RegEx"
          onCheckedChange={(next) => {
            setRegex(next);
            persist({ regex: next });
          }}
        />
        <SapSelect
          ariaLabel="Лимит совпадений"
          className="w-36"
          onValueChange={(next) => {
            setLimit(next);
            persist({ limit: next });
          }}
          options={matchLimits}
          value={limit}
        />
      </div>
      {packages.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {packages.map((name) => (
            <SapButton
              key={name}
              onClick={() => removePackage(name)}
              size="xs"
              variant="outline"
            >{`${name} ×`}</SapButton>
          ))}
        </div>
      ) : null}
      <div className="flex min-w-0 items-center gap-2">
        <SapInput
          aria-label="Пакет SAP"
          className="h-8 min-w-0 flex-1 rounded-md font-mono text-xs sm:h-8"
          maxLength={30}
          onChange={(e) => setDraft(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              addPackage(draft);
            }
          }}
          placeholder="Добавить пакет"
          value={draft}
        />
        <SapButton
          disabled={!draft.trim()}
          onClick={() => addPackage(draft)}
          size="default"
          variant="outline"
        >
          Добавить
        </SapButton>
      </div>
      {quick.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {quick.map((name) => (
            <SapButton key={name} onClick={() => addPackage(name)} size="xs" variant="ghost">
              {name}
            </SapButton>
          ))}
        </div>
      ) : null}
      {(result.pending && groups.length === 0) || (showDelayedSkeleton && groups.length > 0) ? (
        <SapInspectorTabSkeleton count={groups.length > 0 ? 3 : 5} label="Ищем по исходникам SAP" />
      ) : null}
      {result.error ? (
        <SapAlert
          action={
            <SapButton
              disabled={result.pending}
              onClick={() => void find()}
              pending={result.pending}
              pendingLabel="Повторяем…"
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
          }
          size="compact"
          title="Поиск по коду не выполнен"
          tone="danger"
        >
          {result.error}
        </SapAlert>
      ) : null}
      {actionErrorBanner.value ? (
        <SapAlert
          dismissLabel="Скрыть уведомление"
          onDismiss={actionErrorBanner.clear}
          size="compact"
          title="Действие не выполнено"
          tone="danger"
        >
          {actionErrorBanner.value}
        </SapAlert>
      ) : null}
      {checkout ? (
        <SapAlert
          autoDismissMs={
            checkout.outcome.status === "ready" ? DEFAULT_SAP_STATUS_AUTO_DISMISS_MS : undefined
          }
          dismissKey={checkoutBanner.seq}
          dismissLabel="Скрыть уведомление"
          onDismiss={() => checkoutBanner.set(null)}
          size="compact"
          title={`${checkout.outcome.status === "ready" ? "Выгрузка в worktree" : "Выгрузка недоступна"} · ${checkout.objectName}`}
          tone={checkout.outcome.status === "ready" ? "success" : "warning"}
        >
          {checkout.outcome.status === "ready"
            ? checkout.outcome.created
              ? "Объект добавлен в worktree."
              : "Объект уже есть в worktree."
            : checkout.outcome.message}
          {warnings.length > 0 ? <span className="mt-1 block">{warnings.join(" · ")}</span> : null}
        </SapAlert>
      ) : null}
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1">
        {!result.pending && result.query && result.matches.length === 0 && !result.error ? (
          <SapEmptyState compact title="Нет совпадений" />
        ) : null}
        {groups.length > 0 ? (
          <div className="divide-y divide-border/50 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40">
            {groups.map((group) => {
              const firstLine = matchLine(group.matches[0]);
              return (
                <div
                  className={[
                    "min-w-0 p-2.5 transition-colors",
                    group.key === selectedKey ? "bg-accent/50" : "hover:bg-accent/25",
                  ].join(" ")}
                  key={group.key}
                >
                  <div
                    className="flex min-h-6 min-w-0 items-center gap-2"
                    onDoubleClick={() => onOpenSourceInEditor(group, firstLine)}
                  >
                    <button
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() => {
                        setSelectedKey(group.key);
                        actionErrorBanner.set("");
                      }}
                      type="button"
                    >
                      <SapObjectIcon className="size-4" type={group.objectType} />
                      <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs">
                        {group.objectName}
                      </span>
                      <span className="shrink-0 text-muted-foreground text-2xs tabular-nums">{`· ${group.matches.length} совп.`}</span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      {!isReadOnlyOverride ? (
                        <SapButton
                          disabled={Boolean(checkingOut)}
                          onClick={(e) => {
                            e.stopPropagation();
                            void checkoutGroup(group);
                          }}
                          onDoubleClick={(e) => e.stopPropagation()}
                          pending={checkingOut === group.key}
                          pendingLabel="Добавляем…"
                          size="xs"
                          variant="ghost"
                        >
                          В worktree
                        </SapButton>
                      ) : null}
                      <SapButton
                        disabled={Boolean(openingSourceKey)}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenSourceInEditor(group, firstLine);
                        }}
                        onDoubleClick={(e) => e.stopPropagation()}
                        pending={openingSourceKey === group.key}
                        pendingLabel="Открываем…"
                        size="xs"
                        variant="outline"
                      >
                        Открыть
                      </SapButton>
                    </div>
                  </div>
                  <div className="mt-2 flex min-w-0 flex-col gap-0.5 rounded-lg bg-code p-2">
                    {group.matches.slice(0, 10).map((match) => {
                      const line = matchLine(match);
                      return (
                        <button
                          aria-busy={openingSourceKey === group.key || undefined}
                          className="flex min-w-0 cursor-pointer items-baseline gap-2 rounded-xs px-1 py-0.5 text-left font-mono text-2xs transition-colors hover:bg-accent/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60"
                          disabled={Boolean(openingSourceKey)}
                          key={`${group.key}:${String(line ?? "x")}:${String(match.text ?? "").slice(0, 48)}`}
                          onClick={() => onOpenSourceInEditor(group, line)}
                          onDoubleClick={() => onOpenSourceInEditor(group, line)}
                          type="button"
                        >
                          <span className="w-7 shrink-0 text-right text-muted-foreground tabular-nums">
                            {line ?? "-"}
                          </span>
                          <span className="min-w-0 truncate text-foreground">
                            {String(match.text ?? "").trim()}
                          </span>
                        </button>
                      );
                    })}
                    {group.matches.length > 10 ? (
                      <span className="pl-10 text-muted-foreground text-2xs tabular-nums">{`Ещё ${group.matches.length - 10} совпадений`}</span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}
        {result.skipped.length > 0 ? (
          <SapCollapsible className="mt-2.5" title={`Пропущено объектов: ${result.skipped.length}`}>
            <div className="flex min-w-0 flex-col gap-0.5 py-1">
              {result.skipped.map((obj) => (
                <span className="truncate font-mono text-2xs" key={obj}>
                  {obj}
                </span>
              ))}
            </div>
          </SapCollapsible>
        ) : null}
        {result.truncated ? (
          <p className="mt-2 text-muted-foreground text-2xs">
            Достигнут лимит выдачи. Сузьте строку или увеличьте лимит совпадений.
          </p>
        ) : null}
        {groups.length > 0 ? (
          <p className="mt-2 text-muted-foreground text-2xs">{`${result.matches.length} совпадений в ${groups.length} объектах`}</p>
        ) : null}
      </div>
    </div>
  );
}
