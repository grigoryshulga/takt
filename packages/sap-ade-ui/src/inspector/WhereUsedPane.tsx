import { CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import {
  formatSapLandscapeError,
  normalizeAbapObjectTarget,
  objectTypeCode,
  snippetLines,
  whereUsedEntries,
  type InspectorViewDocument,
  type SapEnvironment,
  type WhereUsedEntry,
  type WhereUsedResult,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";

const contextOptions = [
  { value: "1", label: "±1 строка" },
  { value: "3", label: "±3 строки" },
  { value: "5", label: "±5 строк" },
  { value: "10", label: "±10 строк" },
];

const connectionOptions = [
  { value: "50", label: "50 связей" },
  { value: "150", label: "150 связей" },
  { value: "500", label: "500 связей" },
];

export interface WhereUsedPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
}

function errorText(cause: unknown, targetEnv?: SapEnvironment | undefined): string {
  return formatSapLandscapeError(cause, targetEnv, "Не удалось найти использования объекта SAP.");
}

async function loadWhereUsed(
  client: SapApiClient,
  workspaceId: string,
  viewId: string | undefined,
  objectName: string,
  profileId: string | undefined,
  targetEnv: SapEnvironment | undefined,
  contextLines: number,
  maxResults: number,
  signal: AbortSignal,
): Promise<WhereUsedResult | null> {
  const requestOptions = {
    signal,
    timeoutMs: 90_000,
    caller: {
      surface: "editor" as const,
      contributionId: "sap-inspect" as const,
      workspaceId,
    },
  };
  const nonDevEnv = targetEnv && targetEnv !== "DEV" ? targetEnv : undefined;
  const data =
    viewId && !profileId && !nonDevEnv
      ? await client.request(
          "sap.view.whereUsed",
          { viewId, name: objectName, contextLines, maxResults },
          requestOptions,
        )
      : await client.request(
          "sap.whereUsed",
          {
            workspaceId,
            name: objectName,
            contextLines,
            maxResults,
            ...(profileId ? { profileId } : {}),
            ...(nonDevEnv ? { targetEnv: nonDevEnv } : {}),
          },
          requestOptions,
        );
  return {
    hits: (Array.isArray(data.hits) ? data.hits : []).map((hit) => ({
      objectType: hit.objectType ?? null,
      objectName: hit.objectName ?? null,
      name: (hit as { readonly name?: string | null }).name ?? null,
      include: hit.include ?? null,
      evidenceStatus: hit.evidenceStatus ?? null,
      sourceReadError: hit.sourceReadError ?? null,
      sourceLineCount: hit.sourceLineCount ?? null,
      snippets: (Array.isArray(hit.snippets) ? hit.snippets : []).map(
        (snippet: {
          readonly snippet?: string | undefined;
          readonly snippetStartLine?: number | undefined;
          readonly lineNumber?: number | undefined;
        }) => ({
          snippet: snippet.snippet ?? null,
          snippetStartLine: snippet.snippetStartLine ?? null,
          lineNumber: snippet.lineNumber ?? null,
        }),
      ),
    })),
  };
}

export function whereUsedEntryLabel(
  entry: Pick<WhereUsedEntry, "objectName" | "include"> & {
    readonly name?: string | null | undefined;
  },
): string {
  const objectName = entry.objectName.trim();
  if (objectName) return objectName;
  const include = entry.include.trim();
  if (include) return include;
  const fallbackName = typeof entry.name === "string" ? entry.name.trim() : "";
  return fallbackName;
}

function entryKey(entry: WhereUsedEntry): string {
  return `${entry.objectType}:${whereUsedEntryLabel(entry)}:${entry.include}:${String(entry.line ?? 0)}`;
}

export function WhereUsedPane({
  workspaceId,
  client,
  document,
  reloadToken,
  targetEnv = "DEV",
  onOpenLocalFile,
}: WhereUsedPaneProps) {
  const [contextLines, setContextLines] = useState(1);
  const [maxResults, setMaxResults] = useState(50);
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  return (
    <WhereUsedBody
      client={client}
      contextLines={contextLines}
      document={document}
      key={`${workspaceId}:${objectType}:${objectName}:${targetEnv}:${reloadToken}:${nonce}:${contextLines}:${maxResults}`}
      maxResults={maxResults}
      onContextChange={(value) => {
        setContextLines(value);
        setNonce((current) => current + 1);
      }}
      onMaxResultsChange={(value) => {
        setMaxResults(value);
        setNonce((current) => current + 1);
      }}
      onOpenLocalFile={onOpenLocalFile}
      onRetry={() => setNonce((value) => value + 1)}
      skipInitialFetch={
        document.whereUsed !== undefined && targetEnv === "DEV" && reloadToken === 0 && nonce === 0
      }
      targetEnv={targetEnv}
      workspaceId={workspaceId}
    />
  );
}

interface WhereUsedBodyProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly targetEnv: SapEnvironment;
  readonly contextLines: number;
  readonly maxResults: number;
  readonly onContextChange: (value: number) => void;
  readonly onMaxResultsChange: (value: number) => void;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
  readonly onRetry: () => void;
  readonly skipInitialFetch: boolean;
}

function WhereUsedBody({
  workspaceId,
  client,
  document,
  targetEnv,
  contextLines,
  maxResults,
  onContextChange,
  onMaxResultsChange,
  onOpenLocalFile,
  onRetry,
  skipInitialFetch,
}: WhereUsedBodyProps) {
  const objectName = document.objectName ?? "";
  const [result, setResult] = useState<WhereUsedResult | null>(document.whereUsed ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const bannerScopeKey = `${workspaceId}\0${document.objectType ?? ""}\0${objectName}\0${targetEnv}`;
  const actionErrorBanner = useScopedBanner(bannerScopeKey);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const showDelayedSkeleton = useDelayedLoading(pending);
  const actionController = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts the in-flight SAP editor open when the pane unmounts
  useEffect(
    () => () => {
      actionController.current?.abort();
      actionController.current = null;
      busyRef.current = false;
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the SAP where-used index for the inspected object from the RPC service
  useEffect(() => {
    if (skipInitialFetch) return;
    const controller = new AbortController();
    void loadWhereUsed(
      client,
      workspaceId,
      document.viewId,
      objectName,
      document.profileId,
      targetEnv,
      contextLines,
      maxResults,
      controller.signal,
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setResult(data);
        setError(null);
        setPending(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorText(cause, targetEnv));
        setPending(false);
      });
    return () => controller.abort();
  }, [
    client,
    workspaceId,
    document.viewId,
    document.profileId,
    objectName,
    targetEnv,
    contextLines,
    maxResults,
    skipInitialFetch,
  ]);

  const entries = whereUsedEntries(result);
  const needle = filter.trim().toLocaleLowerCase();
  const visible = needle
    ? entries.filter((entry) =>
        `${entry.objectName} ${entry.objectType} ${entry.include} ${entry.evidenceStatus ?? ""} ${entry.sourceReadError ?? ""}`
          .toLocaleLowerCase()
          .includes(needle),
      )
    : entries;
  const selected = visible.find((entry) => entryKey(entry) === selectedKey) ?? visible[0];
  const lines = selected?.snippet ? snippetLines(selected.snippet, selected.line) : [];

  const copyForAgentAction = useAsyncAction(
    async (entry: WhereUsedEntry) => {
      const targetName = whereUsedEntryLabel(entry);
      const text = [
        `Использование ${objectName} в ${targetName}:${entry.line ?? "?"}`,
        ...(entry.evidenceStatus ? [`Доказательство: ${entry.evidenceStatus}`] : []),
        ...(entry.sourceReadError ? [`Ошибка чтения: ${entry.sourceReadError}`] : []),
        ...(entry.snippet
          ? snippetLines(entry.snippet, entry.line).map((line) => `${line.number}: ${line.text}`)
          : []),
      ].join("\n");
      const ok = await copyToClipboard(text);
      if (!ok) throw new Error("copy failed");
    },
    { resetDelayMs: 1800 },
  );

  const openInEditor = async (entry: WhereUsedEntry, explicitLine?: number | undefined) => {
    if (busyRef.current) return;
    const targetName = whereUsedEntryLabel(entry);
    if (!targetName) return;
    const targetLine =
      explicitLine ?? (entry.line !== null && Number.isFinite(entry.line) ? entry.line : undefined);
    actionController.current?.abort();
    const controller = new AbortController();
    actionController.current = controller;
    busyRef.current = true;
    setBusy(true);
    setActionError("");
    try {
      const normalized = normalizeAbapObjectTarget(
        entry.objectType || (entry.include ? "INCL" : ""),
        targetName,
      );
      const object = {
        type: normalized.type,
        name: normalized.name,
      };
      if (!document.viewId && targetLine !== undefined) {
        try {
          const local = await client.request(
            "sap.openLocal",
            { workspaceId, object },
            {
              signal: controller.signal,
              timeoutMs: 30_000,
              caller: { surface: "panel", contributionId: "sap", workspaceId },
            },
          );
          if (controller.signal.aborted) return;
          if (local?.path) {
            onOpenLocalFile?.(local.path, targetLine);
            return;
          }
        } catch {
          if (controller.signal.aborted) return;
        }
      }
      const result = (
        document.viewId
          ? await client.request(
              "sap.view.openSource",
              { viewId: document.viewId, object },
              {
                signal: controller.signal,
                timeoutMs: 75_000,
                caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
              },
            )
          : await client.request(
              "sap.repository.openSource",
              { workspaceId, object },
              {
                signal: controller.signal,
                timeoutMs: 75_000,
                caller: { surface: "panel", contributionId: "repository", workspaceId },
              },
            )
      ) as { readonly path?: string | undefined } | null;
      if (controller.signal.aborted) return;
      if (result?.path) {
        onOpenLocalFile?.(result.path, targetLine);
      }
    } catch (cause) {
      if (controller.signal.aborted) return;
      setActionError(
        cause instanceof Error && cause.message
          ? cause.message
          : "Не удалось открыть исходник в редакторе.",
      );
    } finally {
      if (actionController.current === controller) {
        actionController.current = null;
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-2 rounded-[var(--control-radius)] border border-border/50 bg-muted/25 px-2.5 py-1.5">
        <SapSelect
          ariaLabel="Строк контекста"
          className="w-28"
          disabled={pending}
          onValueChange={(value) => onContextChange(Number(value))}
          options={contextOptions}
          size="compact"
          value={String(contextLines)}
        />
        <SapSelect
          ariaLabel="Лимит связей"
          className="w-28"
          disabled={pending}
          onValueChange={(value) => onMaxResultsChange(Number(value))}
          options={connectionOptions}
          size="compact"
          value={String(maxResults)}
        />
        <span className="min-w-0 flex-1" />
        <span className="font-mono text-3xs text-muted-foreground tabular-nums">
          {`${entries.length} связей`}
        </span>
      </div>

      {(pending && entries.length === 0) || (showDelayedSkeleton && entries.length > 0) ? (
        <SapInspectorTabSkeleton
          count={entries.length > 0 ? 3 : 5}
          label={
            objectName ? `Ищем использования ${objectName} в SAP…` : "Ищем использования в SAP…"
          }
        />
      ) : null}

      {error ? (
        <SapAlert
          action={
            <SapButton
              disabled={pending}
              onClick={onRetry}
              pending={pending}
              pendingLabel="Повторяем…"
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
          }
          onDismiss={() => setError(null)}
          size="compact"
          title="Не удалось найти использования"
          tone="danger"
        >
          {error}
        </SapAlert>
      ) : null}

      {actionError ? (
        <SapAlert
          onDismiss={actionErrorBanner.clear}
          size="compact"
          title="Действие не выполнено"
          tone="danger"
        >
          {actionError}
        </SapAlert>
      ) : null}

      {!pending && !error && entries.length === 0 ? (
        <SapEmptyState compact title="Ссылок нет" />
      ) : null}

      {entries.length > 0 ? (
        <div className="flex min-h-0 min-w-0 flex-1 gap-3.5">
          <div className="flex min-h-0 w-[38%] min-w-0 flex-col gap-2 rounded-lg border border-border/50 bg-sidebar/55 p-2.5">
            <SapSearchInput
              aria-label="Фильтр вызывающих объектов"
              className="h-7 rounded-md text-xs"
              onChange={(event) => setFilter(event.currentTarget.value)}
              placeholder="Фильтр вызывающих"
              size="compact"
              value={filter}
            />
            <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
              <div className="flex min-w-0 flex-col gap-1">
                {visible.map((entry) => {
                  const key = entryKey(entry);
                  const active = selected !== undefined && entryKey(selected) === key;
                  const typeCode = entry.objectType ? objectTypeCode(entry.objectType) : "";
                  return (
                    <button
                      className={cn(
                        "flex min-h-8 min-w-0 cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        active
                          ? "bg-sidebar-row-selected font-medium text-foreground"
                          : "text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
                      )}
                      data-slot="where-used-caller-row"
                      key={key}
                      onClick={() => {
                        setSelectedKey(key);
                        copyForAgentAction.reset();
                      }}
                      onDoubleClick={() => void openInEditor(entry)}
                      type="button"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-1.5">
                        {typeCode ? (
                          <span
                            className={cn(
                              "inline-flex h-4.5 shrink-0 items-center rounded-sm px-1.5 font-semibold font-mono text-3xs leading-none",
                              typeCode === "CLAS" ? "bg-[var(--sap-obj-clas-surface)]" : "bg-muted",
                              sapObjectToneClass(typeCode),
                            )}
                          >
                            <span className="sap-cap-trim">{typeCode}</span>
                          </span>
                        ) : null}
                        <span className="sap-cap-trim min-w-0 flex-1 truncate font-mono text-2xs leading-none">
                          {whereUsedEntryLabel(entry)}
                        </span>
                      </span>
                      <span className="shrink-0 font-mono text-3xs text-placeholder tabular-nums">
                        {entry.line !== null ? `:${entry.line}` : typeCode}
                      </span>
                    </button>
                  );
                })}
              </div>
              {visible.length === 0 ? (
                <p className="px-2.5 py-2.5 text-muted-foreground text-xs">
                  Нет совпадений с фильтром.
                </p>
              ) : null}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5 overflow-y-auto scrollbar-gutter-both pr-0.5">
            {selected ? (
              <>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-[160px] flex-1 flex-col gap-0.5">
                    <span className="truncate font-mono font-semibold text-foreground text-xs">
                      {whereUsedEntryLabel(selected)}
                    </span>
                    <span className="truncate font-mono text-3xs text-muted-foreground tabular-nums">
                      {selected.line !== null
                        ? `строка ${selected.line} · ${selected.objectType}`
                        : selected.objectType}
                    </span>
                  </div>
                  <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                    <SapButton
                      actionStatus={copyForAgentAction.status}
                      errorLabel="Ошибка"
                      onClick={() => void copyForAgentAction.run(selected)}
                      pending={copyForAgentAction.pending}
                      pendingLabel="Копируем…"
                      size="xs"
                      successLabel="Скопировано"
                      variant="ghost"
                    >
                      <CopyIcon aria-hidden className="size-3" />
                      Для агента
                    </SapButton>
                    <SapButton
                      disabled={busy}
                      onClick={() => void openInEditor(selected)}
                      pending={busy}
                      pendingLabel="Открываем…"
                      size="xs"
                      variant="outline"
                    >
                      <ExternalLinkIcon aria-hidden className="size-3" />
                      Открыть в редакторе
                    </SapButton>
                  </div>
                </div>

                {selected.snippet ? (
                  <pre className="min-w-0 overflow-x-auto rounded-[var(--control-radius)] border border-border/60 bg-code p-2.5 font-mono text-2xs tabular-nums">
                    {lines.map((line) => (
                      <button
                        aria-busy={busy || undefined}
                        className={cn(
                          "flex w-full cursor-pointer items-baseline gap-2.5 rounded-sm px-1.5 py-0.5 text-left outline-none transition-colors hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60",
                          line.highlight && "bg-accent font-medium text-foreground",
                        )}
                        data-highlighted={line.highlight ? "true" : undefined}
                        disabled={busy}
                        key={line.number}
                        onClick={() => void openInEditor(selected, line.number)}
                        type="button"
                      >
                        <span
                          className={cn(
                            "inline-block w-7 shrink-0 select-none text-right tabular-nums",
                            line.highlight ? "text-accent-foreground" : "text-placeholder",
                          )}
                        >
                          {line.number}
                        </span>
                        <span className="min-w-0 whitespace-pre">{line.text}</span>
                      </button>
                    ))}
                  </pre>
                ) : (
                  <p className="text-muted-foreground text-xs">
                    Исходник для этого вызова не прочитан.
                  </p>
                )}

                {selected.evidenceStatus ? (
                  <p className="font-mono text-3xs text-muted-foreground">
                    {`Доказательство: ${selected.evidenceStatus}`}
                  </p>
                ) : null}
                {selected.sourceReadError ? (
                  <SapAlert size="compact" title="Исходник не прочитан" tone="warning">
                    {selected.sourceReadError}
                  </SapAlert>
                ) : null}
              </>
            ) : (
              <p className="text-muted-foreground text-xs">Выберите вызов.</p>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
