import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import {
  formatSapLandscapeError,
  normalizeAbapObjectTarget,
  normalizeSapEnvironment,
  objectTypeCode,
  type InspectorViewDocument,
  type SapEnvironment,
  type WhereUsedResult,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useSapHost } from "../host/SapHostContext";
import * as WU from "./WhereUsedModel";

export interface WhereUsedPaneProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly document: InspectorViewDocument;
  readonly reloadToken: number;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
  readonly onSendToAgent?: ((text: string) => Promise<void> | void) | undefined;
}

export function WhereUsedPane({
  workspaceId,
  client,
  document,
  reloadToken,
  targetEnv,
  onOpenLocalFile,
  onSendToAgent,
}: WhereUsedPaneProps) {
  const host = useSapHost();
  const objectName = (document.objectName ?? "").trim();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [heights, setHeights] = useState<ReadonlyMap<string, number>>(() => new Map());
  const skipRef = useRef(Boolean(document.whereUsed));
  const [ctxLines, setCtxLines] = useState(WU.WHERE_USED_DEFAULT_CONTEXT_LINES);
  const [state, setState] = useState<{
    result: WhereUsedResult | null;
    pending: boolean;
    error: string;
  }>({
    result: document.whereUsed ?? null,
    pending: !document.whereUsed && Boolean(objectName),
    error: "",
  });
  const [nonce, setNonce] = useState(0);
  const [isWide, setIsWide] = useState(false);
  const [filter, setFilter] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(640);
  const [sentId, setSentId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads Where Used hits
  useEffect(() => {
    if (!objectName) return;
    if (
      skipRef.current &&
      reloadToken === 0 &&
      nonce === 0 &&
      ctxLines === WU.WHERE_USED_DEFAULT_CONTEXT_LINES
    ) {
      skipRef.current = false;
      return;
    }
    const ctrl = new AbortController();
    setState((s) => ({ ...s, pending: true, error: "" }));
    const nonDev = targetEnv && targetEnv !== "DEV" ? targetEnv : undefined;
    const base = {
      name: objectName,
      contextLines: ctxLines,
      maxResults: WU.WHERE_USED_DEFAULT_MAX_RESULTS,
    };
    const req =
      document.viewId && !document.profileId && !nonDev
        ? client.request(
            "sap.view.whereUsed",
            { viewId: document.viewId, ...base },
            { signal: ctrl.signal, timeoutMs: 90_000 },
          )
        : client.request(
            "sap.whereUsed",
            {
              workspaceId,
              ...base,
              ...(document.profileId ? { profileId: document.profileId } : {}),
              ...(nonDev ? { targetEnv: nonDev } : {}),
            },
            { signal: ctrl.signal, timeoutMs: 90_000 },
          );
    void req
      .then(
        (data) =>
          !ctrl.signal.aborted &&
          setState({
            result: { hits: Array.isArray(data.hits) ? data.hits : [] },
            pending: false,
            error: "",
          }),
      )
      .catch(
        (c) =>
          !ctrl.signal.aborted &&
          setState((s) => ({
            ...s,
            pending: false,
            error: formatSapLandscapeError(c, targetEnv, "Не удалось загрузить Where Used."),
          })),
      );
    return () => ctrl.abort();
  }, [
    client,
    ctxLines,
    document.profileId,
    document.viewId,
    nonce,
    objectName,
    reloadToken,
    targetEnv,
    workspaceId,
  ]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pane width for wide/narrow layout
  useEffect(() => {
    const el = rootRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const sync = () => {
      const w = el.getBoundingClientRect().width;
      if (w > 0) setIsWide(w >= WU.WHERE_USED_WIDE_BREAKPOINT_PX);
      const sh = scrollRef.current?.clientHeight ?? 0;
      if (sh > 0) setViewportH(sh);
    };
    sync();
    const obs = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(sync);
    });
    obs.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      obs.disconnect();
    };
  }, []);

  const allGroups = WU.buildWhereUsedFeedGroups(state.result);
  const filtered = WU.filterWhereUsedGroups(allGroups, filter);
  const allCollapsed =
    filtered.groups.length > 0 && filtered.groups.every((g) => collapsedIds.has(g.id));
  const vwin = WU.computeVirtualWindow({
    groups: filtered.groups,
    collapsedIds,
    measuredHeights: heights,
    expandedSnippetGroups: expanded,
    scrollTop,
    viewportHeight: viewportH,
  });
  const visibleGroups = vwin.virtualized
    ? filtered.groups.slice(vwin.startIndex, vwin.endIndex + 1)
    : filtered.groups;
  const canonicalEnv = normalizeSapEnvironment(targetEnv ?? "DEV");

  const sendToAgent = async (group: WU.WhereUsedObjectGroup) => {
    const text = WU.formatGroupForAgent(objectName, group, canonicalEnv);
    if (onSendToAgent) await onSendToAgent(text);
    else if (host.agent.sendChatMessage) await host.agent.sendChatMessage(text);
    else if (host.agent.insertComposerText) host.agent.insertComposerText(text);
    else await copyToClipboard(text);
    setSentId(group.id);
    // oxlint-disable-next-line effecttsgo/global-timers -- UI confirmation reset timer
    setTimeout(() => setSentId((c) => (c === group.id ? null : c)), 1800);
  };

  const openInEditor = (group: WU.WhereUsedObjectGroup, line?: number) => {
    const t = normalizeAbapObjectTarget(
      group.typeCode || "PROG",
      group.objectName || group.include,
    );
    const object = { type: objectTypeCode(t.type), name: t.name };
    void (
      (document.viewId
        ? client.request("sap.view.openSource", { viewId: document.viewId, object })
        : client.request("sap.repository.openSource", { workspaceId, object })) as Promise<{
        path?: string;
      } | null>
    )
      .then((res) => res?.path && onOpenLocalFile?.(res.path, line))
      .catch(() => undefined);
  };

  const summaryFull = WU.formatWhereUsedSummaryFull(
    filtered.matchedOccurrences,
    filtered.matchedGroups,
  );
  const summaryCompact = WU.formatWhereUsedSummaryCompact(
    filtered.matchedOccurrences,
    filtered.matchedGroups,
    filtered.totalOccurrences,
    filter.trim().length > 0,
  );
  const showSkeleton = state.pending && !allGroups.length;
  const agentDone =
    onSendToAgent || host.agent.sendChatMessage || host.agent.insertComposerText
      ? "Отправлено"
      : "Скопировано";

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-2"
      data-layout={isWide ? "wide" : "narrow"}
      data-slot="where-used-pane"
      ref={rootRef}
    >
      <div
        className="relative flex min-w-0 shrink-0 flex-wrap items-center gap-1.5 overflow-hidden border-b border-border/60 pb-2"
        data-slot="where-used-toolbar"
      >
        <div className="relative flex min-w-[160px] flex-1 items-center">
          <SapSearchInput
            aria-label="Поиск объекта и кода"
            className={cn("h-7 rounded-md text-xs", filter.trim() && "pr-6")}
            data-slot="where-used-search-input"
            onChange={(e) => {
              setFilter(e.currentTarget.value);
              setScrollTop(0);
              if (scrollRef.current) scrollRef.current.scrollTop = 0;
            }}
            placeholder="Поиск объекта и кода..."
            size="compact"
            value={filter}
          />
          {filter.trim() ? (
            <button
              aria-label="Очистить поиск"
              className="absolute right-1.5 inline-flex size-4 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
              data-slot="where-used-search-clear"
              onClick={() => setFilter("")}
              type="button"
            >
              <XIcon aria-hidden className="size-3" />
            </button>
          ) : null}
        </div>
        <div
          className="flex min-w-0 shrink-0 flex-wrap items-center gap-1.5"
          data-slot="where-used-toolbar-actions"
        >
          <SapSelect
            ariaLabel="Строк контекста"
            className={cn("shrink-0", isWide ? "w-[106px]" : "w-[62px]")}
            disabled={state.pending}
            onValueChange={(v) => setCtxLines(Number(v))}
            options={([1, 3, 5, 10] as const).map((n) => ({
              value: String(n),
              label: isWide ? `±${n} ${WU.pluralizeRu(n, "строка", "строки", "строк")}` : `±${n}`,
            }))}
            size="compact"
            value={String(ctxLines)}
          />
          <span
            className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/60 bg-muted/30 px-2 font-mono text-2xs text-muted-foreground tabular-nums"
            data-slot="where-used-summary-badge"
          >
            {isWide ? summaryFull : summaryCompact}
          </span>
          <SapButton
            aria-label={allCollapsed ? "Развернуть все" : "Свернуть все"}
            className="h-7 shrink-0 px-2 text-2xs"
            data-slot="where-used-toggle-all"
            onClick={() =>
              setCollapsedIds(allCollapsed ? new Set() : new Set(filtered.groups.map((g) => g.id)))
            }
            size="xs"
            variant="outline"
          >
            {allCollapsed ? (
              <ChevronsUpDownIcon aria-hidden className="size-3.5" />
            ) : (
              <ChevronsDownUpIcon aria-hidden className="size-3.5" />
            )}
            {isWide ? (allCollapsed ? "Развернуть все" : "Свернуть все") : null}
          </SapButton>
          <SapButton
            aria-label="Обновить Where Used"
            className="h-7 shrink-0 px-2 text-2xs"
            data-slot="where-used-refresh"
            disabled={state.pending}
            onClick={() => setNonce((n) => n + 1)}
            pending={state.pending}
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
        {state.pending ? (
          <div
            className="absolute right-0 bottom-0 left-0 h-0.5 bg-primary/40"
            data-slot="where-used-progress-track"
          />
        ) : null}
      </div>

      {showSkeleton ? (
        <div
          className="flex flex-col gap-2"
          data-slot="sap-inspector-tab-skeleton"
          data-where-used-skeleton="true"
        >
          <span className="sr-only">Обновление…</span>
          <SapSkeleton className="h-20 w-full rounded-md" />
        </div>
      ) : state.error ? (
        <SapAlert
          action={
            <SapButton onClick={() => setNonce((n) => n + 1)} size="xs" variant="outline">
              Повторить
            </SapButton>
          }
          size="compact"
          title="Не удалось загрузить Where Used"
          tone="danger"
        >
          {state.error}
        </SapAlert>
      ) : !allGroups.length || !filtered.groups.length ? (
        <div
          className="flex flex-col items-center gap-2 py-6 text-center text-xs text-muted-foreground"
          data-slot={allGroups.length ? "where-used-search-empty" : "where-used-empty"}
        >
          {allGroups.length
            ? "Совпадений не найдено."
            : `Использования не найдены для ${objectName || "объекта"}.`}
          {allGroups.length ? (
            <SapButton
              data-slot="where-used-reset-search"
              onClick={() => setFilter("")}
              size="xs"
              variant="outline"
            >
              Сбросить поиск
            </SapButton>
          ) : null}
        </div>
      ) : (
        <div
          className="min-h-0 flex-1 overflow-y-auto"
          data-slot="where-used-feed"
          data-virtualized={vwin.virtualized ? "true" : "false"}
          onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
          ref={scrollRef}
        >
          {vwin.virtualized && vwin.topSpacerHeight > 0 ? (
            <div aria-hidden style={{ height: vwin.topSpacerHeight }} />
          ) : null}
          <div className="flex min-w-0 flex-col gap-2">
            {visibleGroups.map((group) => {
              const collapsed = collapsedIds.has(group.id);
              const label = group.objectName || group.include || group.typeCode;
              const ok = sentId === group.id;
              const shown = group.snippets.slice(
                0,
                expanded.has(group.id)
                  ? group.snippets.length
                  : WU.WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP,
              );
              const hidden = Math.max(0, group.snippets.length - shown.length);
              return (
                <section
                  className="min-w-0 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/30"
                  data-expanded={collapsed ? "false" : "true"}
                  data-object-name={label}
                  data-object-type={group.typeCode}
                  data-slot="where-used-group"
                  key={group.id}
                  ref={
                    vwin.virtualized
                      ? (n) => {
                          if (!n) return;
                          const h = Math.round(n.getBoundingClientRect().height);
                          setHeights((p) =>
                            p.get(group.id) === h ? p : new Map(p).set(group.id, h),
                          );
                        }
                      : undefined
                  }
                >
                  <div
                    className={cn(
                      "flex min-w-0 items-center justify-between gap-1.5 bg-muted/25 px-2 py-1.5",
                      !collapsed && "border-b border-border/60",
                    )}
                    data-slot="where-used-group-header"
                  >
                    <button
                      aria-expanded={!collapsed}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                      data-slot="where-used-group-toggle"
                      onClick={() =>
                        setCollapsedIds((p) => {
                          const n = new Set(p);
                          return n.has(group.id) ? (n.delete(group.id), n) : n.add(group.id);
                        })
                      }
                      type="button"
                    >
                      {collapsed ? (
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronDownIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-muted-foreground"
                        />
                      )}
                      {group.typeCode ? (
                        <span
                          className={cn(
                            "inline-flex h-4.5 shrink-0 items-center rounded-sm bg-muted px-1.5 font-mono font-semibold text-3xs",
                            sapObjectToneClass(group.typeCode),
                          )}
                          data-slot="where-used-type-badge"
                        >
                          {group.typeCode}
                        </span>
                      ) : null}
                      <span
                        className="min-w-0 flex-1 truncate font-mono font-semibold text-xs text-foreground"
                        data-slot="where-used-object-name"
                      >
                        {label}
                      </span>
                    </button>
                    <div
                      className="flex shrink-0 items-center gap-1"
                      data-slot={
                        isWide ? "where-used-group-actions-wide" : "where-used-group-actions-narrow"
                      }
                    >
                      {isWide ? (
                        <SapTargetBadge
                          className="h-5"
                          hideDot
                          profile={{ system: canonicalEnv, client: "", label: canonicalEnv }}
                        />
                      ) : null}
                      <span
                        className="inline-flex h-5 items-center rounded-sm border border-border/60 bg-muted/40 px-1.5 font-mono text-3xs text-muted-foreground tabular-nums"
                        data-slot="where-used-group-count"
                      >
                        {isWide
                          ? WU.formatWhereUsedCalls(group.occurrenceCount)
                          : group.occurrenceCount}
                      </span>
                      <button
                        aria-label="Открыть в редакторе"
                        className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-sm border border-border/60 px-1.5 text-2xs text-muted-foreground hover:text-foreground"
                        data-slot="where-used-open-button"
                        onClick={() => openInEditor(group)}
                        type="button"
                      >
                        {isWide ? "Открыть" : <ExternalLinkIcon aria-hidden className="size-3" />}
                      </button>
                      <button
                        aria-label="Для агента"
                        className="inline-flex h-[22px] cursor-pointer items-center gap-1 rounded-sm border border-primary/45 bg-primary/10 px-1.5 text-2xs text-primary"
                        data-slot="where-used-agent-button"
                        onClick={() => void sendToAgent(group)}
                        type="button"
                      >
                        {isWide ? (
                          ok ? (
                            agentDone
                          ) : (
                            "Для агента"
                          )
                        ) : ok ? (
                          <CheckIcon aria-hidden className="size-3" />
                        ) : (
                          <SparklesIcon aria-hidden className="size-3" />
                        )}
                      </button>
                    </div>
                  </div>
                  {!collapsed ? (
                    <div className="min-w-0 divide-y divide-border/60">
                      {shown.map((s) => (
                        <div
                          className="min-w-0 overflow-x-auto bg-code py-1 font-mono text-2xs leading-[1.45] tabular-nums"
                          data-slot="where-used-snippet"
                          key={s.id}
                        >
                          {s.lines.map((line) => (
                            <button
                              aria-label={`${label}:${line.number}`}
                              className={cn(
                                "flex w-max min-w-full cursor-pointer items-baseline text-left hover:bg-accent/60",
                                line.highlight && "bg-accent font-medium text-foreground",
                              )}
                              data-highlighted={line.highlight ? "true" : undefined}
                              data-line-number={line.number}
                              data-slot="where-used-snippet-line"
                              key={`${s.id}:${line.number}`}
                              onClick={() => openInEditor(group, line.number)}
                              type="button"
                            >
                              <span
                                className={cn(
                                  "inline-block w-10 shrink-0 select-none border-r border-border/40 pr-2.5 pl-2 text-right",
                                  line.highlight
                                    ? "font-semibold text-primary"
                                    : "text-muted-foreground/75",
                                )}
                              >
                                {line.number}
                              </span>
                              <span className="whitespace-pre px-2.5 py-[1px]">
                                {WU.splitHighlightedText(line.text, filter).map((seg) =>
                                  seg.match ? (
                                    <mark
                                      className="rounded-xs bg-warning/25 px-0.5 font-semibold text-warning-foreground"
                                      data-slot="where-used-match"
                                      key={`m:${seg.offset}`}
                                    >
                                      {seg.text}
                                    </mark>
                                  ) : (
                                    <span key={`t:${seg.offset}`}>{seg.text}</span>
                                  ),
                                )}
                              </span>
                            </button>
                          ))}
                        </div>
                      ))}
                      {hidden > 0 ? (
                        <SapButton
                          className="w-full"
                          data-slot="where-used-show-more-snippets"
                          onClick={() => setExpanded((p) => new Set(p).add(group.id))}
                          size="xs"
                          variant="ghost"
                        >{`Показать ещё ${hidden} ${WU.pluralizeRu(hidden, "вхождение", "вхождения", "вхождений")}`}</SapButton>
                      ) : null}
                      {group.sourceReadError || !group.snippets.length ? (
                        <div
                          className="flex min-w-0 items-center justify-between gap-2 bg-warning-surface px-2.5 py-2 text-2xs text-warning-foreground"
                          data-slot="where-used-fallback"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
                            <span className="truncate">
                              {group.sourceReadError || "Исходный код недоступен"}
                            </span>
                          </span>
                          {group.fallbackLineNumber !== null ? (
                            <button
                              className="shrink-0 cursor-pointer rounded-sm border border-warning/40 px-1.5 py-0.5 font-mono text-3xs tabular-nums"
                              data-slot="where-used-fallback-line"
                              onClick={() =>
                                openInEditor(group, group.fallbackLineNumber ?? undefined)
                              }
                              type="button"
                            >{`стр. ${group.fallbackLineNumber}`}</button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>
          {vwin.virtualized && vwin.bottomSpacerHeight > 0 ? (
            <div aria-hidden style={{ height: vwin.bottomSpacerHeight }} />
          ) : null}
        </div>
      )}

      {!showSkeleton && !state.error && filtered.groups.length > 0 ? (
        <div
          className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-2xs text-muted-foreground tabular-nums"
          data-slot="where-used-footer"
        >
          <span className="min-w-0 truncate">
            {vwin.virtualized
              ? `Показано ${vwin.firstOccurrence}–${vwin.lastOccurrence} из ${vwin.totalOccurrences} вхождений`
              : allCollapsed
                ? WU.formatAllGroupsCollapsed(filtered.groups.length)
                : summaryFull}
          </span>
          {vwin.virtualized ? (
            <span
              className="shrink-0 rounded-sm border border-border/60 bg-muted/30 px-1.5 py-0.5 font-mono text-3xs"
              data-slot="where-used-virtualized-badge"
            >
              Виртуализация
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
