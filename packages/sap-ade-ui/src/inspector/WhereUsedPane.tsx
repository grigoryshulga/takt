import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  ExternalLinkIcon,
  RefreshCwIcon,
  SearchIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SapApiClient } from "../core/sapApiClient";
import {
  formatSapLandscapeError,
  normalizeAbapObjectTarget,
  normalizeSapEnvironment,
  objectTypeCode,
  type InspectorViewDocument,
  type SapEnvironment,
  type WhereUsedEntry,
  type WhereUsedResult,
} from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { useSapHost } from "../host/SapHostContext";
import {
  WHERE_USED_DEFAULT_CONTEXT_LINES,
  WHERE_USED_DEFAULT_MAX_RESULTS,
  WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP,
  WHERE_USED_WIDE_BREAKPOINT_PX,
  buildWhereUsedFeedGroups,
  computeVirtualWindow,
  filterWhereUsedGroups,
  formatAllGroupsCollapsed,
  formatGroupForAgent,
  formatWhereUsedCalls,
  formatWhereUsedSummaryCompact,
  formatWhereUsedSummaryFull,
  pluralizeRu,
  splitHighlightedText,
  type WhereUsedObjectGroup,
} from "./WhereUsedModel";

const wideContextOptions = [
  { value: "1", label: "±1 строка" },
  { value: "3", label: "±3 строки" },
  { value: "5", label: "±5 строк" },
  { value: "10", label: "±10 строк" },
] as const;

const compactContextOptions = [
  { value: "1", label: "±1" },
  { value: "3", label: "±3" },
  { value: "5", label: "±5" },
  { value: "10", label: "±10" },
] as const;

const SKELETON_LINE_ROWS = [
  { id: "l1", width: "w-3/5" },
  { id: "l2", width: "w-4/5" },
  { id: "l3", width: "w-11/12" },
  { id: "l4", width: "w-5/6" },
  { id: "l5", width: "w-2/3" },
  { id: "l6", width: "w-3/4" },
  { id: "l7", width: "w-1/2" },
] as const;

interface RawWhereUsedSnippetPayload {
  readonly snippet?: string | undefined;
  readonly snippetStartLine?: number | undefined;
  readonly lineNumber?: number | undefined;
}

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
    hits: (Array.isArray(data.hits) ? data.hits : []).map((hit) => {
      const legacy = hit as {
        readonly name?: string | null;
        readonly snippet?: string | undefined;
        readonly snippetStartLine?: number | undefined;
        readonly lineNumber?: number | undefined;
      };
      const rawSnippets: readonly RawWhereUsedSnippetPayload[] = Array.isArray(hit.snippets)
        ? hit.snippets
        : legacy.snippet !== undefined ||
            legacy.lineNumber !== undefined ||
            legacy.snippetStartLine !== undefined
          ? [
              {
                snippet: legacy.snippet,
                snippetStartLine: legacy.snippetStartLine,
                lineNumber: legacy.lineNumber,
              },
            ]
          : [];
      return {
        objectType: hit.objectType ?? null,
        objectName: hit.objectName ?? null,
        name: legacy.name ?? null,
        include: hit.include ?? null,
        evidenceStatus: hit.evidenceStatus ?? null,
        sourceReadError: hit.sourceReadError ?? null,
        sourceLineCount: hit.sourceLineCount ?? null,
        snippets: rawSnippets.map((snippet) => ({
          snippet: snippet.snippet ?? null,
          snippetStartLine: snippet.snippetStartLine ?? null,
          lineNumber: snippet.lineNumber ?? null,
        })),
      };
    }),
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

function WhereUsedFeedSkeleton({ count = 2 }: { readonly count?: number | undefined }) {
  const cards = Array.from({ length: Math.max(1, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label="Загрузка использований Where Used"
      className="flex min-w-0 flex-col gap-2"
      data-slot="sap-inspector-tab-skeleton"
      data-where-used-skeleton="true"
      role="status"
    >
      {cards.map((cardIndex) => (
        <div
          className="overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/30"
          key={cardIndex}
        >
          <div className="flex items-center gap-2 border-b border-border/60 bg-muted/25 px-2.5 py-2">
            <SapSkeleton className="h-4 w-10 shrink-0" />
            <SapSkeleton className="h-4 w-40" />
          </div>
          <div className="flex flex-col gap-1.5 bg-code px-2.5 py-2">
            {SKELETON_LINE_ROWS.map((row) => (
              <div className="flex items-center gap-2.5" key={row.id}>
                <SapSkeleton className="h-3 w-7 shrink-0" />
                <SapSkeleton className={cn("h-3", row.width)} />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function renderHighlightedCode(text: string, query: string) {
  const segments = splitHighlightedText(text, query);
  if (segments.length === 1 && !segments[0]?.match) {
    return text;
  }
  return segments.map((segment) =>
    segment.match ? (
      <mark
        className="rounded-xs bg-warning/25 px-0.5 font-semibold text-warning-foreground"
        data-slot="where-used-match"
        key={`m:${segment.offset}`}
      >
        {segment.text}
      </mark>
    ) : (
      <span key={`t:${segment.offset}`}>{segment.text}</span>
    ),
  );
}

export function WhereUsedPane({
  workspaceId,
  client,
  document,
  reloadToken,
  targetEnv = "DEV",
  onOpenLocalFile,
  onSendToAgent,
}: WhereUsedPaneProps) {
  const [contextLines, setContextLines] = useState(WHERE_USED_DEFAULT_CONTEXT_LINES);
  const [nonce, setNonce] = useState(0);
  const objectType = objectTypeCode(document.objectType ?? "CLAS");
  const objectName = document.objectName ?? "";
  return (
    <WhereUsedBody
      client={client}
      contextLines={contextLines}
      document={document}
      key={`${workspaceId}:${objectType}:${objectName}:${targetEnv}:${reloadToken}:${nonce}:${contextLines}`}
      onContextChange={(value) => {
        setContextLines(value);
        setNonce((current) => current + 1);
      }}
      onOpenLocalFile={onOpenLocalFile}
      onRefresh={() => setNonce((value) => value + 1)}
      onSendToAgent={onSendToAgent}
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
  readonly onContextChange: (value: number) => void;
  readonly onOpenLocalFile?:
    | ((relativePath: string, line?: number | undefined) => void)
    | undefined;
  readonly onRefresh: () => void;
  readonly onSendToAgent?: ((text: string) => Promise<void> | void) | undefined;
  readonly skipInitialFetch: boolean;
}

function WhereUsedBody({
  workspaceId,
  client,
  document,
  targetEnv,
  contextLines,
  onContextChange,
  onOpenLocalFile,
  onRefresh,
  onSendToAgent,
  skipInitialFetch,
}: WhereUsedBodyProps) {
  const host = useSapHost();
  const objectName = document.objectName ?? "";
  const canonicalEnv = normalizeSapEnvironment(targetEnv);

  const [result, setResult] = useState<WhereUsedResult | null>(document.whereUsed ?? null);
  const [pending, setPending] = useState(!skipInitialFetch);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [expandedSnippetGroups, setExpandedSnippetGroups] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [busy, setBusy] = useState(false);
  const [activeAgentGroupId, setActiveAgentGroupId] = useState<string | null>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [measuredHeights, setMeasuredHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  const rootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const busyRef = useRef(false);
  const actionController = useRef<AbortController | null>(null);
  const scrollRafRef = useRef<number | null>(null);

  const bannerScopeKey = `${workspaceId}\0${document.objectType ?? ""}\0${objectName}\0${targetEnv}`;
  const actionErrorBanner = useScopedBanner(bannerScopeKey);
  const actionError = actionErrorBanner.value;
  const setActionError = actionErrorBanner.set;
  const showDelayedSkeleton = useDelayedLoading(pending);

  const isWide = containerWidth >= WHERE_USED_WIDE_BREAKPOINT_PX;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks pane container width via ResizeObserver (rAF-deferred) for the responsive wide/narrow layout switch
  useEffect(() => {
    const node = rootRef.current;
    if (!node) return;
    let rafId: number | null = null;
    const measure = () => {
      const nextWidth = Math.round(node.getBoundingClientRect().width);
      setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks scroll viewport height via ResizeObserver (rAF-deferred) for virtualized feeds (>100 hits)
  useEffect(() => {
    const node = scrollContainerRef.current;
    if (!node) return;
    let rafId: number | null = null;
    const measure = () => {
      const nextHeight = Math.round(node.clientHeight);
      setViewportHeight((prev) => (prev === nextHeight ? prev : nextHeight));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(measure);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (rafId !== null) cancelAnimationFrame(rafId);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up pending RPC abort controller and scroll rAF on unmount
  useEffect(
    () => () => {
      actionController.current?.abort();
      actionController.current = null;
      busyRef.current = false;
      if (scrollRafRef.current !== null) {
        cancelAnimationFrame(scrollRafRef.current);
      }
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
      WHERE_USED_DEFAULT_MAX_RESULTS,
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
    skipInitialFetch,
  ]);

  const allGroups = useMemo(() => buildWhereUsedFeedGroups(result), [result]);
  const filtered = useMemo(() => filterWhereUsedGroups(allGroups, filter), [allGroups, filter]);

  const allCollapsed =
    filtered.groups.length > 0 && filtered.groups.every((group) => collapsedIds.has(group.id));

  const virtualWindow = useMemo(
    () =>
      computeVirtualWindow({
        groups: filtered.groups,
        collapsedIds,
        measuredHeights,
        expandedSnippetGroups,
        scrollTop,
        viewportHeight,
      }),
    [
      filtered.groups,
      collapsedIds,
      measuredHeights,
      expandedSnippetGroups,
      scrollTop,
      viewportHeight,
    ],
  );

  const visibleGroups = virtualWindow.virtualized
    ? filtered.groups.slice(virtualWindow.startIndex, virtualWindow.endIndex + 1)
    : filtered.groups;

  const toggleGroup = (groupId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(groupId)) {
        next.delete(groupId);
      } else {
        next.add(groupId);
      }
      return next;
    });
  };

  const toggleAllGroups = () => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
      return;
    }
    setCollapsedIds(new Set(filtered.groups.map((group) => group.id)));
  };

  const measureGroupNode = useCallback((groupId: string, node: HTMLDivElement | null) => {
    if (!node) return;
    const height = Math.round(node.getBoundingClientRect().height + 8);
    if (height <= 0) return;
    setMeasuredHeights((prev) => {
      if (prev.get(groupId) === height) return prev;
      const next = new Map(prev);
      next.set(groupId, height);
      return next;
    });
  }, []);

  const handleFeedScroll = () => {
    const node = scrollContainerRef.current;
    if (!node) return;
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      setScrollTop(node.scrollTop);
    });
  };

  const agentDispatchAction = useAsyncAction(
    async (group: WhereUsedObjectGroup) => {
      const payloadText = formatGroupForAgent(objectName || group.objectName, group, canonicalEnv);
      if (onSendToAgent) {
        await onSendToAgent(payloadText);
        return;
      }
      if (host.agent.sendChatMessage) {
        const sent = await host.agent.sendChatMessage(payloadText);
        if (sent !== false) return;
      }
      if (host.agent.insertComposerText) {
        host.agent.insertComposerText(payloadText);
        return;
      }
      const copied = await copyToClipboard(payloadText);
      if (!copied) throw new Error("copy failed");
    },
    { resetDelayMs: 1800 },
  );

  const dispatchGroupToAgent = (group: WhereUsedObjectGroup) => {
    setActiveAgentGroupId(group.id);
    void agentDispatchAction.run(group);
  };

  const openInEditor = async (group: WhereUsedObjectGroup, explicitLine?: number | undefined) => {
    if (busyRef.current) return;
    const targetName = whereUsedEntryLabel({
      objectName: group.objectName,
      include: group.include,
    });
    if (!targetName) return;
    const defaultLine = group.snippets[0]?.lineNumber ?? group.fallbackLineNumber ?? undefined;
    const targetLine =
      explicitLine !== undefined && Number.isFinite(explicitLine) ? explicitLine : defaultLine;

    actionController.current?.abort();
    const controller = new AbortController();
    actionController.current = controller;
    busyRef.current = true;
    setBusy(true);
    setActionError("");
    try {
      const normalized = normalizeAbapObjectTarget(
        group.objectType || (group.include ? "INCL" : ""),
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
      const opened = (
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
      if (opened?.path) {
        onOpenLocalFile?.(opened.path, targetLine);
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

  const hasFilter = filter.trim().length > 0;
  const summaryFullText = formatWhereUsedSummaryFull(
    filtered.matchedOccurrences,
    filtered.matchedGroups,
  );
  const summaryCompactText = formatWhereUsedSummaryCompact(
    filtered.matchedOccurrences,
    filtered.matchedGroups,
    filtered.totalOccurrences,
    hasFilter,
  );
  const collapseAllLabel = allCollapsed ? "Развернуть все" : "Свернуть все";
  const showSkeleton =
    (pending && allGroups.length === 0) || (showDelayedSkeleton && allGroups.length > 0);
  const hasDirectAgentAction = Boolean(
    onSendToAgent || host.agent.sendChatMessage || host.agent.insertComposerText,
  );
  const agentSuccessLabel = hasDirectAgentAction ? "Отправлено" : "Скопировано";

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
            className={cn(
              "h-7 rounded-md text-xs [&::-webkit-search-cancel-button]:hidden",
              hasFilter && "pr-6",
            )}
            data-slot="where-used-search-input"
            onChange={(event) => {
              setFilter(event.currentTarget.value);
              setScrollTop(0);
              if (scrollContainerRef.current) {
                scrollContainerRef.current.scrollTop = 0;
              }
            }}
            placeholder="Поиск объекта и кода..."
            size="compact"
            value={filter}
          />
          {hasFilter ? (
            <button
              aria-label="Очистить поиск"
              className="absolute right-1.5 inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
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
            disabled={pending}
            onValueChange={(value) => onContextChange(Number(value))}
            options={isWide ? wideContextOptions : compactContextOptions}
            size="compact"
            value={String(contextLines)}
          />

          {isWide ? (
            <span
              className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/60 bg-muted/30 px-2 font-mono text-2xs text-muted-foreground tabular-nums"
              data-slot="where-used-summary-badge"
            >
              {summaryFullText}
            </span>
          ) : (
            <SapTooltip label={summaryFullText}>
              <span
                className="inline-flex h-7 shrink-0 items-center rounded-md border border-border/60 bg-muted/30 px-1.5 font-mono text-3xs text-muted-foreground tabular-nums"
                data-slot="where-used-summary-badge"
              >
                {summaryCompactText}
              </span>
            </SapTooltip>
          )}

          {isWide ? (
            <SapButton
              className={cn(
                "h-7 shrink-0 gap-1 px-2 text-2xs",
                allCollapsed && "border-primary/45 bg-primary/10 text-primary hover:bg-primary/15",
              )}
              data-slot="where-used-toggle-all"
              disabled={filtered.groups.length === 0 || pending}
              onClick={toggleAllGroups}
              size="xs"
              variant="outline"
            >
              {allCollapsed ? (
                <ChevronsUpDownIcon aria-hidden className="size-3" />
              ) : (
                <ChevronsDownUpIcon aria-hidden className="size-3" />
              )}
              <span>{collapseAllLabel}</span>
            </SapButton>
          ) : (
            <SapTooltip label={collapseAllLabel}>
              <button
                aria-label={collapseAllLabel}
                className={cn(
                  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50",
                  allCollapsed
                    ? "border-primary/45 bg-primary/10 text-primary hover:bg-primary/15"
                    : "border-border/60 bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
                data-slot="where-used-toggle-all"
                disabled={filtered.groups.length === 0 || pending}
                onClick={toggleAllGroups}
                type="button"
              >
                {allCollapsed ? (
                  <ChevronsUpDownIcon aria-hidden className="size-3.5" />
                ) : (
                  <ChevronsDownUpIcon aria-hidden className="size-3.5" />
                )}
              </button>
            </SapTooltip>
          )}

          {isWide ? (
            <SapButton
              className="h-7 shrink-0 gap-1 px-2 text-2xs"
              data-slot="where-used-refresh"
              disabled={pending}
              onClick={onRefresh}
              pending={pending}
              pendingLabel="Обновление…"
              size="xs"
              variant="outline"
            >
              <RefreshCwIcon aria-hidden className="size-3" />
              <span>Обновить</span>
            </SapButton>
          ) : pending ? (
            <span
              aria-label="Обновление…"
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-primary/45 bg-primary/10 px-2 font-medium text-2xs text-primary"
              data-slot="where-used-refresh"
              role="status"
            >
              <RefreshCwIcon aria-hidden className="size-3 sap-spinner" />
              <span>Обновление…</span>
            </span>
          ) : (
            <SapTooltip label="Обновить">
              <button
                aria-label="Обновить"
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md border border-border/60 bg-background text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                data-slot="where-used-refresh"
                onClick={onRefresh}
                type="button"
              >
                <RefreshCwIcon aria-hidden className="size-3.5" />
              </button>
            </SapTooltip>
          )}
        </div>

        {pending ? (
          <div
            aria-hidden="true"
            className="sap-progress-track top-auto bottom-0"
            data-slot="where-used-progress-track"
          >
            <div className="sap-progress-fill sap-card-progress-indeterminate" />
          </div>
        ) : null}
      </div>

      {error ? (
        <SapAlert
          action={
            <SapButton
              disabled={pending}
              onClick={onRefresh}
              pending={pending}
              pendingLabel="Повторяем…"
              size="xs"
              variant="outline"
            >
              <RefreshCwIcon aria-hidden className="size-3" />
              Повторить
            </SapButton>
          }
          onDismiss={() => setError(null)}
          size="compact"
          title="Не удалось загрузить Where Used"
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

      {showSkeleton ? (
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both">
          <WhereUsedFeedSkeleton count={allGroups.length > 0 ? 1 : 2} />
        </div>
      ) : null}

      {!pending && !error && allGroups.length === 0 ? (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-2 px-4 py-8 text-center"
          data-slot="where-used-empty"
        >
          <p className="font-semibold text-foreground text-xs">Использования не найдены</p>
          <p className="max-w-xs text-muted-foreground text-2xs">
            {objectName
              ? `Объект ${objectName} не вызывается в выбранном контуре ${canonicalEnv}.`
              : `Ссылки в выбранном контуре ${canonicalEnv} не найдены.`}
          </p>
        </div>
      ) : null}

      {!showSkeleton && allGroups.length > 0 && filtered.groups.length === 0 ? (
        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center gap-2.5 px-4 py-8 text-center"
          data-slot="where-used-search-empty"
        >
          <SearchIcon aria-hidden className="size-5 text-muted-foreground" />
          <div className="flex max-w-xs flex-col gap-1">
            <p className="font-semibold text-foreground text-xs">
              {`По запросу «${filter.trim()}» совпадений нет`}
            </p>
            <p className="text-muted-foreground text-2xs">
              {`Поиск проверяет имена вызывающих объектов и текст сниппетов ±${contextLines} ${pluralizeRu(contextLines, "строка", "строки", "строк")}.`}
            </p>
          </div>
          <SapButton
            data-slot="where-used-reset-search"
            onClick={() => setFilter("")}
            size="xs"
            variant="accent"
          >
            Сбросить поиск
          </SapButton>
        </div>
      ) : null}

      {!showSkeleton && filtered.groups.length > 0 ? (
        <div
          className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both"
          data-slot="where-used-feed"
          data-virtualized={virtualWindow.virtualized ? "true" : "false"}
          onScroll={virtualWindow.virtualized ? handleFeedScroll : undefined}
          ref={scrollContainerRef}
        >
          {virtualWindow.virtualized && virtualWindow.topSpacerHeight > 0 ? (
            <div aria-hidden="true" style={{ height: `${virtualWindow.topSpacerHeight}px` }} />
          ) : null}

          <div className="flex min-w-0 flex-col gap-2">
            {visibleGroups.map((group) => {
              const isCollapsed = collapsedIds.has(group.id);
              const displayLabel = group.objectName || group.include || group.typeCode;
              const tooltipLabel =
                group.include && group.include !== group.objectName
                  ? `${group.typeCode ? `${group.typeCode} ` : ""}${displayLabel} (${group.include})`
                  : `${group.typeCode ? `${group.typeCode} ` : ""}${displayLabel}`;
              const isAgentSuccess =
                activeAgentGroupId === group.id && agentDispatchAction.status === "success";
              const isAgentError =
                activeAgentGroupId === group.id && agentDispatchAction.status === "error";
              const snippetLimit = expandedSnippetGroups.has(group.id)
                ? group.snippets.length
                : WHERE_USED_MAX_INLINE_SNIPPETS_PER_GROUP;
              const shownSnippets = group.snippets.slice(0, snippetLimit);
              const hiddenSnippetCount = Math.max(0, group.snippets.length - shownSnippets.length);
              const hasFallbackRow = Boolean(group.sourceReadError) || group.snippets.length === 0;

              return (
                <section
                  className="min-w-0 overflow-hidden rounded-[var(--control-radius)] border border-border/60 bg-card/30"
                  data-expanded={isCollapsed ? "false" : "true"}
                  data-object-name={displayLabel}
                  data-object-type={group.typeCode}
                  data-slot="where-used-group"
                  key={group.id}
                  ref={
                    virtualWindow.virtualized
                      ? (node) => measureGroupNode(group.id, node as HTMLDivElement | null)
                      : undefined
                  }
                >
                  <div
                    className={cn(
                      "flex min-w-0 items-center justify-between gap-1.5 bg-muted/25 px-2 py-1.5",
                      !isCollapsed && "border-b border-border/60",
                    )}
                    data-slot="where-used-group-header"
                  >
                    <button
                      aria-expanded={!isCollapsed}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      data-slot="where-used-group-toggle"
                      onClick={() => toggleGroup(group.id)}
                      type="button"
                    >
                      {isCollapsed ? (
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
                            "inline-flex h-4.5 shrink-0 items-center rounded-sm px-1.5 font-mono font-semibold text-3xs leading-none",
                            group.typeCode === "CLAS"
                              ? "bg-[var(--sap-obj-clas-surface)]"
                              : "bg-muted",
                            sapObjectToneClass(group.typeCode),
                          )}
                          data-slot="where-used-type-badge"
                        >
                          <span className="sap-cap-trim">{group.typeCode}</span>
                        </span>
                      ) : null}
                      <SapTooltip label={tooltipLabel}>
                        <span
                          className="min-w-0 flex-1 truncate font-mono font-semibold text-xs text-foreground"
                          data-slot="where-used-object-name"
                        >
                          {displayLabel}
                        </span>
                      </SapTooltip>
                    </button>

                    {isWide ? (
                      <div
                        className="flex shrink-0 items-center gap-1.5"
                        data-slot="where-used-group-actions-wide"
                      >
                        <SapTargetBadge
                          className="h-5"
                          hideDot
                          profile={{ system: canonicalEnv, client: "", label: canonicalEnv }}
                        />
                        <span
                          className="inline-flex h-5 items-center rounded-sm border border-border/60 bg-muted/40 px-1.5 font-mono text-3xs text-muted-foreground tabular-nums"
                          data-slot="where-used-group-count"
                        >
                          {formatWhereUsedCalls(group.occurrenceCount)}
                        </span>
                        <SapButton
                          className="h-6 px-2 text-2xs"
                          data-slot="where-used-open-button"
                          disabled={busy}
                          onClick={() => void openInEditor(group)}
                          size="xs"
                          variant="outline"
                        >
                          Открыть
                        </SapButton>
                        <SapButton
                          className={cn(
                            "h-6 px-2 text-2xs",
                            !isAgentSuccess &&
                              !isAgentError &&
                              "border-primary/45 bg-primary/10 text-primary hover:bg-primary/15",
                          )}
                          data-slot="where-used-agent-button"
                          onClick={() => void dispatchGroupToAgent(group)}
                          size="xs"
                          variant="outline"
                        >
                          {isAgentSuccess ? (
                            <>
                              <CheckIcon aria-hidden className="size-3" />
                              <span>{agentSuccessLabel}</span>
                            </>
                          ) : isAgentError ? (
                            <span>Ошибка</span>
                          ) : (
                            <span>Для агента</span>
                          )}
                        </SapButton>
                      </div>
                    ) : (
                      <div
                        className="flex shrink-0 items-center gap-1"
                        data-slot="where-used-group-actions-narrow"
                      >
                        <span
                          className="inline-flex h-[22px] min-w-[22px] items-center justify-center rounded-sm border border-border/60 bg-muted/40 px-1.5 font-mono text-3xs text-muted-foreground tabular-nums"
                          data-slot="where-used-group-count"
                        >
                          {group.occurrenceCount}
                        </span>
                        <SapTooltip label="Открыть в редакторе">
                          <button
                            aria-label="Открыть в редакторе"
                            className="inline-flex size-[22px] shrink-0 cursor-pointer items-center justify-center rounded-sm border border-border/60 bg-background/70 text-muted-foreground transition-colors outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                            data-slot="where-used-open-button"
                            disabled={busy}
                            onClick={() => void openInEditor(group)}
                            type="button"
                          >
                            <ExternalLinkIcon aria-hidden className="size-3" />
                          </button>
                        </SapTooltip>
                        <SapTooltip label={isAgentSuccess ? agentSuccessLabel : "Для агента"}>
                          <button
                            aria-label="Для агента"
                            className={cn(
                              "inline-flex size-[22px] shrink-0 cursor-pointer items-center justify-center rounded-sm border transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                              isAgentSuccess
                                ? "border-success/40 bg-success/12 text-success-foreground"
                                : isAgentError
                                  ? "border-error/40 bg-error/12 text-error-foreground"
                                  : "border-primary/45 bg-primary/10 text-primary hover:bg-primary/15",
                            )}
                            data-slot="where-used-agent-button"
                            onClick={() => void dispatchGroupToAgent(group)}
                            type="button"
                          >
                            {isAgentSuccess ? (
                              <CheckIcon aria-hidden className="size-3" />
                            ) : (
                              <SparklesIcon aria-hidden className="size-3" />
                            )}
                          </button>
                        </SapTooltip>
                      </div>
                    )}
                  </div>

                  {!isCollapsed ? (
                    <div className="min-w-0 divide-y divide-border/60">
                      {shownSnippets.map((snippet) => (
                        <div
                          className="min-w-0 overflow-x-auto bg-code py-1 font-mono text-2xs leading-[1.45] tabular-nums"
                          data-slot="where-used-snippet"
                          key={snippet.id}
                        >
                          {snippet.lines.map((line) => (
                            <button
                              aria-busy={busy || undefined}
                              aria-label={`${displayLabel}:${line.number}`}
                              className={cn(
                                "flex w-max min-w-full cursor-pointer items-baseline text-left transition-colors outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:opacity-60",
                                line.highlight && "bg-accent font-medium text-foreground",
                              )}
                              data-highlighted={line.highlight ? "true" : undefined}
                              data-line-number={line.number}
                              data-slot="where-used-snippet-line"
                              disabled={busy}
                              key={`${snippet.id}:${line.number}`}
                              onClick={() => void openInEditor(group, line.number)}
                              type="button"
                            >
                              <span
                                className={cn(
                                  "inline-block w-10 shrink-0 select-none border-r border-border/40 pr-2.5 pl-2 text-right font-mono text-2xs tabular-nums",
                                  line.highlight
                                    ? "font-semibold text-primary"
                                    : "text-muted-foreground/75",
                                )}
                              >
                                {line.number}
                              </span>
                              <span className="whitespace-pre px-2.5 py-[1px] font-mono text-2xs">
                                {renderHighlightedCode(line.text, filter)}
                              </span>
                            </button>
                          ))}
                        </div>
                      ))}

                      {hiddenSnippetCount > 0 ? (
                        <div className="flex items-center justify-center bg-muted/20 px-2.5 py-1.5">
                          <SapButton
                            data-slot="where-used-show-more-snippets"
                            onClick={() =>
                              setExpandedSnippetGroups((prev) => {
                                const next = new Set(prev);
                                next.add(group.id);
                                return next;
                              })
                            }
                            size="xs"
                            variant="ghost"
                          >
                            {`Показать ещё ${hiddenSnippetCount} ${pluralizeRu(hiddenSnippetCount, "вхождение", "вхождения", "вхождений")}`}
                          </SapButton>
                        </div>
                      ) : null}

                      {hasFallbackRow ? (
                        <div
                          className="flex min-w-0 items-center justify-between gap-2 bg-warning-surface px-2.5 py-2 text-2xs text-warning-foreground"
                          data-slot="where-used-fallback"
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
                            <span className="min-w-0 truncate">
                              {group.sourceReadError || "Исходный код недоступен"}
                            </span>
                          </span>
                          {group.fallbackLineNumber !== null ? (
                            <button
                              className="shrink-0 cursor-pointer rounded-sm border border-warning/40 px-1.5 py-0.5 font-mono text-3xs text-warning-foreground tabular-nums transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                              data-slot="where-used-fallback-line"
                              disabled={busy}
                              onClick={() =>
                                void openInEditor(group, group.fallbackLineNumber ?? undefined)
                              }
                              type="button"
                            >
                              {`стр. ${group.fallbackLineNumber}`}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              );
            })}
          </div>

          {virtualWindow.virtualized && virtualWindow.bottomSpacerHeight > 0 ? (
            <div aria-hidden="true" style={{ height: `${virtualWindow.bottomSpacerHeight}px` }} />
          ) : null}
        </div>
      ) : null}

      {!showSkeleton && !error && allGroups.length > 0 && filtered.groups.length > 0 ? (
        <div
          className="flex min-w-0 shrink-0 items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-2xs text-muted-foreground tabular-nums"
          data-slot="where-used-footer"
        >
          <span className="min-w-0 truncate">
            {virtualWindow.virtualized
              ? `Показано ${virtualWindow.firstOccurrence}–${virtualWindow.lastOccurrence} из ${virtualWindow.totalOccurrences} вхождений`
              : allCollapsed
                ? formatAllGroupsCollapsed(filtered.groups.length)
                : hasFilter
                  ? isWide
                    ? `Фильтр «${filter.trim()}»: показаны все совпадения по имени и коду`
                    : `Фильтр «${filter.trim()}»: ${summaryFullText}`
                  : summaryFullText}
          </span>
          {virtualWindow.virtualized ? (
            <span
              className="shrink-0 rounded-sm border border-border/60 bg-muted/30 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground"
              data-slot="where-used-virtualized-badge"
            >
              Виртуализация
            </span>
          ) : (
            <span className="shrink-0 text-muted-foreground/85">
              {isWide ? "Клик по любой строке открывает редактор" : "Клик по строке → редактор"}
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
