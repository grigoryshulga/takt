import { useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { readSapWorkspaceSlice, useSapStore } from "../core/sapStore";
import type { SapSourceSkippedItem } from "../core/sapRpcTypes";
import { groupSourceMatches, normalizeSapWarnings, objectTypeCode } from "../core/models";
import type { Checkout, SourceGroup } from "../core/models";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner, useScopedRecord } from "../core/ui/useScopedBanner";
import { SapButton } from "../core/ui/SapButton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";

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

function formatSkippedObject(item: SapSourceSkippedItem): string {
  if (typeof item === "string") return item.trim();
  if (!item || typeof item !== "object") return "";
  const type = typeof item.objectType === "string" ? item.objectType.trim() : "";
  const name = typeof item.objectName === "string" ? item.objectName.trim() : "";
  return [type, name].filter(Boolean).join(" ");
}

function errorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Поиск по исходному коду SAP не выполнен.";
}

function checkoutSummary(checkout: Checkout): string {
  return checkout.status === "ready"
    ? checkout.created
      ? "Объект добавлен в worktree."
      : "Объект уже есть в worktree."
    : checkout.message;
}

export function resolveInitialCodeSearchPackages(
  cached:
    | {
        readonly packages: readonly string[];
        readonly userEditedPackages?: boolean | undefined;
      }
    | undefined,
  defaultPackages: readonly string[] | undefined,
): readonly string[] {
  if (cached && (cached.packages.length > 0 || cached.userEditedPackages)) {
    return cached.packages;
  }
  return Array.from(
    new Set(
      (defaultPackages ?? [])
        .map((item) => item.trim().toUpperCase())
        .filter((item) => item.length > 0),
    ),
  ).slice(0, 10);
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
  const checkout = checkoutBanner.value;
  const setCheckout = checkoutBanner.set;
  const actionErrorBanner = useScopedBanner(workspaceId);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const controllers = useRef(new Map<string, AbortController>());

  const persistCodeSearch = (
    patch: Partial<{
      readonly query: string;
      readonly packages: readonly string[];
      readonly userEditedPackages: boolean;
      readonly regex: boolean;
      readonly limit: string;
      readonly searchedQuery: string;
      readonly matches: CodeSearchState["matches"];
      readonly skipped: readonly string[];
      readonly truncated: boolean;
    }>,
  ) => {
    useSapStore.getState().patchRepositoryState(workspaceId, { codeSearch: patch });
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- seeds code search with current worktree packages once loaded unless user edited the list
  useEffect(() => {
    if (userEditedPackages || packages.length > 0) return;
    const normalized = Array.from(
      new Set(
        (defaultPackages ?? [])
          .map((item) => item.trim().toUpperCase())
          .filter((item) => item.length > 0),
      ),
    ).slice(0, 10);
    if (normalized.length === 0) return;
    // oxlint-disable-next-line react/set-state-in-effect -- hydrates default worktree packages once from async RPC
    setPackages(normalized);
    useSapStore.getState().patchRepositoryState(workspaceId, {
      codeSearch: { packages: normalized },
    });
  }, [defaultPackages, packages.length, userEditedPackages, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight SAP code searches and checkouts when the tab unmounts
  useEffect(
    () => () => {
      for (const controller of controllers.current.values()) controller.abort();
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
    persistCodeSearch({ packages: next, userEditedPackages: true });
  };

  const removePackage = (name: string) => {
    const next = packages.filter((item) => item !== name);
    setPackages(next);
    setUserEditedPackages(true);
    persistCodeSearch({ packages: next, userEditedPackages: true });
  };

  async function find() {
    const text = query.trim();
    if (!text || packages.length === 0) return;
    const controller = new AbortController();
    controllers.current.get("search")?.abort();
    controllers.current.set("search", controller);
    setResult((previous) => ({ ...previous, pending: true, error: null }));
    setSelectedKey("");
    setCheckout(null);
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
        ? [...new Set(data.skippedObjects.map(formatSkippedObject).filter(Boolean))]
        : [];
      const matches = Array.isArray(data.matches) ? data.matches : [];
      const truncated = data.truncated === true;
      setResult({
        matches,
        skipped,
        truncated,
        pending: false,
        error: null,
        query: text,
      });
      persistCodeSearch({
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
      if (controller.signal.aborted) return;
      setResult({
        matches: [],
        skipped: [],
        truncated: false,
        pending: false,
        error: errorText(cause),
        query: text,
      });
    } finally {
      if (controllers.current.get("search") === controller) controllers.current.delete("search");
    }
  }

  async function checkoutGroup(group: SourceGroup) {
    if (checkingOut || controllers.current.has("checkout")) return;
    const controller = new AbortController();
    controllers.current.get("checkout")?.abort();
    controllers.current.set("checkout", controller);
    setActionError("");
    setCheckout(null);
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
      if (controller.signal.aborted) return;
      setCheckout({ objectName: group.objectName, outcome });
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = errorText(cause);
      if (nav?.notify) {
        nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
      } else {
        setActionError(message);
      }
    } finally {
      if (controllers.current.get("checkout") === controller) {
        controllers.current.delete("checkout");
      }
      if (!controller.signal.aborted) setCheckingOut("");
    }
  }

  const groups = groupSourceMatches(result.matches);
  const quick = suggestedPackages
    .filter((name) => name && !packages.includes(name.toUpperCase()))
    .slice(0, 6);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void find();
        }}
      >
        <SapSearchInput
          aria-label="Строка в исходниках SAP"
          className="h-8 min-w-0 flex-1 rounded-md text-xs sm:h-8"
          maxLength={512}
          onChange={(event) => {
            const nextQuery = event.currentTarget.value;
            setQuery(nextQuery);
            persistCodeSearch({ query: nextQuery });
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
            persistCodeSearch({ regex: next });
          }}
        />
        <SapSelect
          ariaLabel="Лимит совпадений"
          className="w-36"
          onValueChange={(next) => {
            setLimit(next);
            persistCodeSearch({ limit: next });
          }}
          options={matchLimits}
          value={limit}
        />
      </div>

      {packages.length > 0 ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1">
          {packages.map((name) => (
            <SapButton key={name} onClick={() => removePackage(name)} size="xs" variant="outline">
              {`${name} ×`}
            </SapButton>
          ))}
        </div>
      ) : null}

      <div className="flex min-w-0 items-center gap-2">
        <SapInput
          aria-label="Пакет SAP"
          className="h-8 min-w-0 flex-1 rounded-md font-mono text-xs sm:h-8"
          maxLength={30}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            addPackage(draft);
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

      {actionError ? (
        <SapAlert
          dismissLabel="Скрыть уведомление"
          onDismiss={actionErrorBanner.clear}
          size="compact"
          title="Действие не выполнено"
          tone="danger"
        >
          {actionError}
        </SapAlert>
      ) : null}

      {checkout ? (
        <SapAlert
          autoDismissMs={
            checkout.outcome.status === "ready" ? DEFAULT_SAP_STATUS_AUTO_DISMISS_MS : undefined
          }
          dismissKey={checkoutBanner.seq}
          dismissLabel="Скрыть уведомление"
          onDismiss={() => setCheckout(null)}
          size="compact"
          title={
            checkout.outcome.status === "ready"
              ? `Выгрузка в worktree · ${checkout.objectName}`
              : `Выгрузка недоступна · ${checkout.objectName}`
          }
          tone={checkout.outcome.status === "ready" ? "success" : "warning"}
        >
          {checkoutSummary(checkout.outcome)}
          {(() => {
            const warnings = normalizeSapWarnings(checkout.outcome.warnings);
            return warnings.length > 0 ? (
              <span className="mt-1 block">{warnings.join(" · ")}</span>
            ) : null;
          })()}
        </SapAlert>
      ) : null}

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1">
        {!result.pending && result.query && result.matches.length === 0 && !result.error ? (
          <SapEmptyState compact title="Нет совпадений" />
        ) : null}

        {groups.length > 0 ? (
          <div className="divide-y divide-border/50 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/40">
            {groups.map((group) => {
              const isSelected = group.key === selectedKey;
              const firstMatch = group.matches[0];
              const firstLine = firstMatch
                ? (firstMatch.lineNumber ??
                  (Number.isSafeInteger(firstMatch.line)
                    ? (firstMatch.line as number) + 1
                    : undefined))
                : undefined;
              return (
                <div
                  className={[
                    "min-w-0 p-2.5 transition-colors",
                    isSelected ? "bg-accent/50" : "hover:bg-accent/25",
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
                        setActionError("");
                      }}
                      type="button"
                    >
                      <SapObjectIcon className="size-4" type={group.objectType} />
                      <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs">
                        {group.objectName}
                      </span>
                      <span className="shrink-0 text-muted-foreground text-2xs tabular-nums">
                        {group.matches.length > 1 ? `· ${group.matches.length} совп.` : "· 1 совп."}
                      </span>
                    </button>

                    <div className="flex shrink-0 items-center gap-1">
                      {!isReadOnlyOverride ? (
                        <SapButton
                          disabled={Boolean(checkingOut)}
                          onClick={(event) => {
                            event.stopPropagation();
                            void checkoutGroup(group);
                          }}
                          onDoubleClick={(event) => event.stopPropagation()}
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
                        onClick={(event) => {
                          event.stopPropagation();
                          onOpenSourceInEditor(group, firstLine);
                        }}
                        onDoubleClick={(event) => event.stopPropagation()}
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
                      const line =
                        match.lineNumber ??
                        (Number.isSafeInteger(match.line) ? (match.line as number) + 1 : undefined);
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
                      <span className="pl-10 text-muted-foreground text-2xs tabular-nums">
                        {`Ещё ${group.matches.length - 10} совпадений`}
                      </span>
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
              {result.skipped.map((object) => (
                <span className="truncate font-mono text-2xs" key={object}>
                  {object}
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
          <p className="mt-2 text-muted-foreground text-2xs">
            {`${result.matches.length} совпадений в ${groups.length} объектах`}
          </p>
        ) : null}
      </div>
    </div>
  );
}
