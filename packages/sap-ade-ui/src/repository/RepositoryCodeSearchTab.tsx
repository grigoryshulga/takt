import { useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapSourceSkippedItem } from "../core/sapRpcTypes";
import { groupSourceMatches, objectTypeCode } from "../core/models";
import type { Checkout } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapCollapsible } from "../core/ui/SapCollapsible";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapInput, SapSearchInput } from "../core/ui/SapInput";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapSwitch } from "../core/ui/SapCheckbox";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import type { SourceGroup } from "../core/models";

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
  readonly suggestedPackages: readonly string[];
  readonly onOpenSourceInEditor: (group: SourceGroup) => void;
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

export function RepositoryCodeSearchTab({
  workspaceId,
  client,
  suggestedPackages,
  onOpenSourceInEditor,
}: RepositoryCodeSearchTabProps) {
  const [query, setQuery] = useState("");
  const [packages, setPackages] = useState<readonly string[]>([]);
  const [draft, setDraft] = useState("");
  const [regex, setRegex] = useState(false);
  const [limit, setLimit] = useState("150");
  const [result, setResult] = useState<CodeSearchState>(emptyResult);
  const [selectedKey, setSelectedKey] = useState("");
  const [checkingOut, setCheckingOut] = useState("");
  const [checkout, setCheckout] = useState<Checkout | null>(null);
  const [actionError, setActionError] = useState("");
  const controllers = useRef(new Map<string, AbortController>());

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
    setPackages((previous) => [...previous, name]);
  };

  const removePackage = (name: string) => {
    setPackages((previous) => previous.filter((item) => item !== name));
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
      setResult({
        matches: Array.isArray(data.matches) ? data.matches : [],
        skipped,
        truncated: data.truncated === true,
        pending: false,
        error: null,
        query: text,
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
    if (checkingOut) return;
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
      setCheckout(outcome);
    } catch (cause) {
      if (controller.signal.aborted) return;
      setActionError(errorText(cause));
    } finally {
      if (controllers.current.get("checkout") === controller) {
        controllers.current.delete("checkout");
      }
      if (!controller.signal.aborted) setCheckingOut("");
    }
  }

  const groups = groupSourceMatches(result.matches);
  const selected = groups.find((group) => group.key === selectedKey);
  const quick = suggestedPackages
    .filter((name) => name && !packages.includes(name.toUpperCase()))
    .slice(0, 6);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <form
        className="flex min-w-0 items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault();
          void find();
        }}
      >
        <SapSearchInput
          aria-label="Строка в исходниках SAP"
          className="h-7 min-w-0 flex-1 rounded-md text-xs sm:h-7"
          maxLength={512}
          onChange={(event) => setQuery(event.currentTarget.value)}
          placeholder="Строка или выражение в исходниках SAP"
          value={query}
        />
        <SapButton
          disabled={!query.trim() || packages.length === 0}
          size="sm"
          type="submit"
          variant="default"
        >
          Найти
        </SapButton>
      </form>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <SapSwitch checked={regex} label="RegEx" onCheckedChange={setRegex} />
        <SapSelect
          ariaLabel="Лимит совпадений"
          className="w-36"
          onValueChange={setLimit}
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

      <div className="flex min-w-0 items-center gap-1.5">
        <SapInput
          aria-label="Пакет SAP"
          className="h-7 min-w-0 flex-1 rounded-md font-mono text-xs sm:h-7"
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
          size="sm"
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

      {result.pending ? <SapSkeleton className="h-3 w-40" label="Ищем по исходникам SAP" /> : null}

      {result.error ? (
        <SapAlert
          action={
            <SapButton onClick={() => void find()} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          title="Поиск по коду не выполнен"
          tone="danger"
        >
          {result.error}
        </SapAlert>
      ) : null}

      {actionError ? (
        <SapAlert title="Действие не выполнено" tone="danger">
          {actionError}
        </SapAlert>
      ) : null}

      {checkout ? (
        <SapAlert
          title={checkout.status === "ready" ? "Выгрузка в worktree" : "Выгрузка недоступна"}
          tone={checkout.status === "ready" ? "success" : "warning"}
        >
          {checkoutSummary(checkout)}
          {(checkout.warnings ?? []).length > 0 ? (
            <span className="mt-1 block">{(checkout.warnings ?? []).join(" · ")}</span>
          ) : null}
        </SapAlert>
      ) : null}

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1">
        {!result.pending && result.query && result.matches.length === 0 && !result.error ? (
          <SapEmptyState compact title="Нет совпадений" />
        ) : null}

        <div className="flex min-w-0 flex-col gap-1.5">
          {groups.map((group) => {
            const isSelected = group.key === selectedKey;
            return (
              <div
                className={[
                  "min-w-0 rounded-xl border px-2.5 py-2 transition-colors",
                  isSelected
                    ? "border-primary/40 bg-accent/50"
                    : "border-border/60 bg-card/40 dark:bg-card",
                ].join(" ")}
                key={group.key}
              >
                <button
                  className="flex min-h-6 w-full min-w-0 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => {
                    setSelectedKey(group.key);
                    setCheckout(null);
                    setActionError("");
                  }}
                  type="button"
                >
                  <SapObjectIcon type={group.objectType} />
                  <span className="min-w-0 truncate font-medium font-mono text-xs">
                    {group.objectName}
                  </span>
                  <span className="shrink-0 font-mono text-muted-foreground text-2xs">
                    {group.objectType}
                  </span>
                  <span className="min-w-0 flex-1 truncate text-right text-muted-foreground text-2xs tabular-nums">
                    {group.matches.length > 1
                      ? `${group.matches.length} совпадений`
                      : "1 совпадение"}
                  </span>
                </button>
                <div className="mt-1.5 flex min-w-0 flex-col gap-0.5 rounded-md bg-code p-1.5">
                  {group.matches.slice(0, 10).map((match) => {
                    const line =
                      match.lineNumber ??
                      (Number.isSafeInteger(match.line) ? (match.line as number) + 1 : undefined);
                    return (
                      <div
                        className="flex min-w-0 items-baseline gap-2 font-mono text-2xs"
                        key={`${group.key}:${String(line ?? "x")}:${String(match.text ?? "").slice(0, 48)}`}
                      >
                        <span className="w-7 shrink-0 text-right text-muted-foreground tabular-nums">
                          {line ?? "-"}
                        </span>
                        <span className="min-w-0 truncate text-foreground">
                          {String(match.text ?? "").trim()}
                        </span>
                      </div>
                    );
                  })}
                  {group.matches.length > 10 ? (
                    <span className="pl-9 text-muted-foreground text-2xs tabular-nums">
                      {`Ещё ${group.matches.length - 10} совпадений`}
                    </span>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {result.skipped.length > 0 ? (
          <SapCollapsible className="mt-2" title={`Пропущено объектов: ${result.skipped.length}`}>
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

      {selected ? (
        <div className="flex shrink-0 items-center justify-end gap-1.5 border-border/60 border-t pt-2">
          <SapButton
            disabled={Boolean(checkingOut)}
            onClick={() => void checkoutGroup(selected)}
            size="sm"
            variant="ghost"
          >
            {checkingOut === selected.key ? "Добавляем…" : "В worktree"}
          </SapButton>
          <SapButton onClick={() => onOpenSourceInEditor(selected)} size="sm" variant="outline">
            Открыть в редакторе
          </SapButton>
        </div>
      ) : null}
    </div>
  );
}
