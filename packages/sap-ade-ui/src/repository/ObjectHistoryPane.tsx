import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  DownloadIcon,
  ExternalLinkIcon,
  HistoryIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  UnfoldVerticalIcon,
  WrapTextIcon,
} from "lucide-react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ObjectHistoryPaneProps } from "../core/laneContracts";
import {
  objectTypeCode,
  readDiffDocument,
  type DiffSnapshotPayload,
  type TargetProfile,
} from "../core/models";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import type { SapHistoryVersion } from "../core/sapRpcTypes";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { useScopedRecord } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapDiffSkeleton, SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { SapDiffCodeView } from "../diff/SapDiffCodeView";
import { expandContextUnavailableMessage } from "../diff/SapDiffToolbar";
import { parseDiffPayload } from "../diff/useDiffProvenance";

const useIsomorphicLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

export const ACTIVE_VERSION_ID = "ACTIVE";

export type HistoryCompareMode = "commit" | "active";

export interface HistoryComparisonPair {
  readonly baseId: string;
  readonly targetId: string;
}

const EMPTY_HIDDEN_PATHS: ReadonlySet<string> = new Set();
const NARROW_BREAKPOINT_PX = 720;
const noop = () => {};

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || target.isContentEditable;
}

export function formatHistoryTimestamp(at: string): string {
  const digits = at.replace(/\D/g, "");
  if (digits.length < 12) return at;
  return `${digits.slice(6, 8)}.${digits.slice(4, 6)}.${digits.slice(0, 4)} ${digits.slice(8, 10)}:${digits.slice(10, 12)}`;
}

export function versionDisplayLabel(id: string, versions: readonly SapHistoryVersion[]): string {
  if (id === ACTIVE_VERSION_ID) return "Активный SAP";
  const match = versions.find((item) => item.at === id);
  if (match?.trkorr) return match.trkorr;
  return formatHistoryTimestamp(id);
}

export function mergeHistoryVersions(
  existing: readonly SapHistoryVersion[],
  incoming: readonly SapHistoryVersion[],
): readonly SapHistoryVersion[] {
  const seen = new Set(existing.map((item) => item.at));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.at)) {
      seen.add(item.at);
      merged.push(item);
    }
  }
  return merged;
}

export function selectInitialComparisonPair(
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair | null {
  const latest = versions[0];
  if (!latest) return null;
  return { baseId: latest.at, targetId: ACTIVE_VERSION_ID };
}

export function selectRowComparisonPair(
  versions: readonly SapHistoryVersion[],
  index: number,
  mode: HistoryCompareMode,
): HistoryComparisonPair | null {
  const current = versions[index];
  if (!current) return null;
  if (mode === "active") {
    return { baseId: current.at, targetId: ACTIVE_VERSION_ID };
  }
  const older = versions[index + 1];
  if (older) {
    return { baseId: older.at, targetId: current.at };
  }
  return { baseId: current.at, targetId: ACTIVE_VERSION_ID };
}

export function selectBaseVersion(
  current: HistoryComparisonPair | null,
  baseAt: string,
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair {
  if (!current) {
    return { baseId: baseAt, targetId: ACTIVE_VERSION_ID };
  }
  if (current.targetId !== baseAt) {
    return { baseId: baseAt, targetId: current.targetId };
  }
  if (current.baseId !== baseAt) {
    return { baseId: baseAt, targetId: current.baseId };
  }
  const idx = versions.findIndex((item) => item.at === baseAt);
  const newer = idx > 0 ? versions[idx - 1] : undefined;
  return { baseId: baseAt, targetId: newer?.at ?? ACTIVE_VERSION_ID };
}

export function selectTargetVersion(
  current: HistoryComparisonPair | null,
  targetId: string,
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair | null {
  if (targetId === ACTIVE_VERSION_ID) {
    const fallbackBase = current?.baseId ?? versions[0]?.at;
    return fallbackBase ? { baseId: fallbackBase, targetId: ACTIVE_VERSION_ID } : null;
  }
  if (current && current.baseId !== targetId) {
    return { baseId: current.baseId, targetId };
  }
  if (current && current.targetId !== ACTIVE_VERSION_ID && current.targetId !== targetId) {
    return { baseId: current.targetId, targetId };
  }
  const idx = versions.findIndex((item) => item.at === targetId);
  const older = idx >= 0 ? versions[idx + 1] : undefined;
  if (older) {
    return { baseId: older.at, targetId };
  }
  const newer = idx > 0 ? versions[idx - 1] : undefined;
  if (newer) {
    return { baseId: newer.at, targetId };
  }
  return { baseId: targetId, targetId: ACTIVE_VERSION_ID };
}

export function swapComparisonPair(
  pair: HistoryComparisonPair | null,
): HistoryComparisonPair | null {
  if (!pair || pair.targetId === ACTIVE_VERSION_ID) return pair;
  return { baseId: pair.targetId, targetId: pair.baseId };
}

export function historyPairCacheKey(pair: HistoryComparisonPair): string {
  return `${pair.baseId}..${pair.targetId}`;
}

export async function loadHistoryPage(
  client: SapApiClient,
  input: {
    readonly workspaceId: string;
    readonly objectType: string;
    readonly objectName: string;
    readonly offset?: number | undefined;
    readonly signal?: AbortSignal | undefined;
  },
) {
  return client.request(
    "sap.history.list",
    {
      workspaceId: input.workspaceId,
      object: { type: input.objectType, name: input.objectName },
      ...(input.offset !== undefined && input.offset > 0 ? { offset: input.offset } : {}),
    },
    {
      signal: input.signal,
      timeoutMs: 45_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
    },
  );
}

export async function compareHistoryVersions(
  client: SapApiClient,
  input: {
    readonly workspaceId: string;
    readonly objectType: string;
    readonly objectName: string;
    readonly pair: HistoryComparisonPair;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<DiffSnapshotPayload | null> {
  const opened = await client.request(
    "sap.history.compare",
    {
      workspaceId: input.workspaceId,
      object: { type: input.objectType, name: input.objectName },
      at: input.pair.baseId,
      toAt: input.pair.targetId,
      openInEditor: false,
    },
    {
      signal: input.signal,
      timeoutMs: 120_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
    },
  );
  if (input.signal?.aborted) return null;
  if (typeof opened.rawText === "string" && opened.rawText.length > 0) {
    const doc = readDiffDocument(opened.rawText);
    return {
      ...doc,
      rawText: opened.rawText,
      path: opened.path,
      ...(opened.contentBytes !== undefined ? { contentBytes: opened.contentBytes } : {}),
      ...(opened.contentDigest ? { contentDigest: opened.contentDigest } : {}),
    };
  }
  return loadDiffSnapshotPayload(
    client,
    input.workspaceId,
    { path: opened.path },
    { signal: input.signal },
  );
}

export async function exportHistoryVersion(
  client: SapApiClient,
  input: {
    readonly workspaceId: string;
    readonly objectType: string;
    readonly objectName: string;
    readonly at: string;
    readonly signal?: AbortSignal | undefined;
  },
) {
  return client.request(
    "sap.history.export",
    {
      workspaceId: input.workspaceId,
      object: { type: input.objectType, name: input.objectName },
      at: input.at,
    },
    {
      signal: input.signal,
      timeoutMs: 120_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId: input.workspaceId },
    },
  );
}

export interface ObjectHistoryHeaderProps {
  readonly target: { readonly type: string; readonly name: string } | null;
  readonly profile?: TargetProfile | undefined;
  readonly hideTitle?: boolean | undefined;
  readonly backLabel?: string | undefined;
  readonly onBack?: (() => void) | undefined;
  readonly mode?: HistoryCompareMode | undefined;
  readonly onModeChange?: ((mode: HistoryCompareMode) => void) | undefined;
  readonly loading?: boolean | undefined;
  readonly onRefresh?: (() => void) | undefined;
}

export function ObjectHistoryHeader({
  target,
  profile,
  hideTitle = false,
  backLabel,
  onBack,
  mode = "commit",
  onModeChange,
  loading = false,
  onRefresh,
}: ObjectHistoryHeaderProps) {
  return (
    <div
      className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between overflow-hidden")}
      data-surface-subheader
    >
      <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
        {onBack ? (
          <>
            <SapButton
              className="max-w-36 shrink-0 px-2"
              data-history-back
              onClick={onBack}
              size="xs"
              variant="ghost"
            >
              <ArrowLeftIcon aria-hidden className="size-3.5" />
              <span className="truncate">{backLabel || "Назад"}</span>
            </SapButton>
            <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
          </>
        ) : null}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          {target ? (
            <SapObjectIcon type={target.type} />
          ) : (
            <HistoryIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          {target ? (
            <SapBadge size="sm" variant="outline">
              {target.type}
            </SapBadge>
          ) : null}
          {hideTitle && target ? (
            <span className="truncate text-muted-foreground text-xs">История версий</span>
          ) : (
            <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs">
              {target ? target.name : "История версий"}
            </span>
          )}
          {profile ? <SapTargetBadge profile={profile} /> : null}
        </div>
      </div>

      {target ? (
        <div className="flex shrink-0 items-center gap-1.5">
          {onModeChange ? (
            <div
              aria-label="Режим сравнения версий"
              className="inline-flex items-center gap-0.5 rounded-lg bg-input/40 p-0.5"
              role="group"
            >
              <button
                aria-pressed={mode === "commit"}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  mode === "commit"
                    ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                    : "text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32",
                )}
                onClick={() => onModeChange("commit")}
                type="button"
              >
                Изменения в версии
              </button>
              <button
                aria-pressed={mode === "active"}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  mode === "active"
                    ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                    : "text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32",
                )}
                onClick={() => onModeChange("active")}
                type="button"
              >
                С активным SAP
              </button>
            </div>
          ) : null}
          {onRefresh ? (
            <SapIconButton
              disabled={loading}
              icon={RefreshCwIcon}
              label="Обновить историю"
              onClick={onRefresh}
              pending={loading}
              size="icon-xs"
            />
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ObjectHistoryPane({
  workspaceId,
  target,
  profile,
  hideTitle = false,
  client,
  nav,
  onBack,
  backLabel,
}: ObjectHistoryPaneProps) {
  const [reloadNonce, setReloadNonce] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Escape shortcut to return from inline history view when onBack is supplied
  useEffect(() => {
    if (!onBack) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      onBack();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [onBack]);

  if (!target) {
    return (
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
        <ObjectHistoryHeader
          backLabel={backLabel}
          hideTitle={hideTitle}
          onBack={onBack}
          profile={profile}
          target={null}
        />
        <SapEmptyState
          compact
          description="Выберите объект SAP для просмотра истории версий."
          title="Объект не выбран"
        />
      </div>
    );
  }

  const objectType = objectTypeCode(target.type);
  const bodyKey = `${workspaceId}:${objectType}:${target.name}:${reloadNonce}`;

  return (
    <ObjectHistoryWorkspace
      backLabel={backLabel}
      client={client}
      hideTitle={hideTitle}
      key={bodyKey}
      nav={nav}
      objectType={objectType}
      onBack={onBack}
      onReload={() => setReloadNonce((value) => value + 1)}
      profile={profile}
      target={target}
      workspaceId={workspaceId}
    />
  );
}

interface ObjectHistoryWorkspaceProps {
  readonly workspaceId: string;
  readonly target: { readonly type: string; readonly name: string };
  readonly objectType: string;
  readonly profile?: TargetProfile | undefined;
  readonly hideTitle: boolean;
  readonly client: SapApiClient;
  readonly nav: ObjectHistoryPaneProps["nav"];
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
  readonly onReload: () => void;
}

function ObjectHistoryWorkspace({
  workspaceId,
  target,
  objectType,
  profile,
  hideTitle,
  client,
  nav,
  onBack,
  backLabel,
  onReload,
}: ObjectHistoryWorkspaceProps) {
  const [versions, setVersions] = useState<readonly SapHistoryVersion[]>([]);
  const [total, setTotal] = useState(0);
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);

  const [mode, setMode] = useState<HistoryCompareMode>("commit");
  const [pair, setPair] = useState<HistoryComparisonPair | null>(null);
  const [compareNonce, setCompareNonce] = useState(0);

  const [diffCache, setDiffCache] = useState<Readonly<Record<string, DiffSnapshotPayload>>>({});
  const [diffErrorState, setDiffErrorState] = useState<{
    readonly key: string;
    readonly message: string;
  } | null>(null);

  const [layout, setLayout] = useState<"split" | "unified">("unified");
  const [expandContext, setExpandContext] = useState(false);
  const [wrap, setWrap] = useState(false);

  const [exportingAt, setExportingAt] = useState<string | null>(null);
  const exportScopeKey = `${workspaceId}\0${objectType}\0${target.name}`;
  const exportNoticeBanner = useScopedRecord<{
    readonly tone: "success" | "danger";
    readonly message: string;
  }>(exportScopeKey);
  const exportNotice = exportNoticeBanner.value;
  const setExportNotice = exportNoticeBanner.set;

  const [narrow, setNarrow] = useState(false);
  const [timelineExpanded, setTimelineExpanded] = useState(true);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);
  const loadMoreControllerRef = useRef<AbortController | null>(null);

  const activeCacheKey = pair ? historyPairCacheKey(pair) : null;
  const activeAttemptKey = activeCacheKey ? `${activeCacheKey}#${compareNonce}` : null;
  const diffPayload = activeCacheKey ? (diffCache[activeCacheKey] ?? null) : null;
  const diffError =
    activeAttemptKey && diffErrorState?.key === activeAttemptKey ? diffErrorState.message : null;
  const diffLoading = Boolean(pair && !diffPayload && !diffError);

  useIsomorphicLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const width = element.getBoundingClientRect().width;
    if (width > 0) {
      const next = width < NARROW_BREAKPOINT_PX;
      setNarrow((prev) => (prev === next ? prev : next));
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- defers ResizeObserver width updates to the next animation frame to prevent ResizeObserver loop notifications
  useEffect(() => {
    const element = containerRef.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    let rafId: number | null = null;
    const scheduleUpdate = (width: number) => {
      if (width <= 0) return;
      const next = width < NARROW_BREAKPOINT_PX;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setNarrow((prev) => (prev === next ? prev : next));
        });
      } else {
        setNarrow((prev) => (prev === next ? prev : next));
      }
    };
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) scheduleUpdate(entry.contentRect.width);
    });
    observer.observe(element);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      observer.disconnect();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight export or pagination requests when the history pane unmounts
  useEffect(
    () => () => {
      exportControllerRef.current?.abort();
      exportControllerRef.current = null;
      loadMoreControllerRef.current?.abort();
      loadMoreControllerRef.current = null;
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the initial SAP version history list for the selected object
  useEffect(() => {
    const controller = new AbortController();
    void loadHistoryPage(client, {
      workspaceId,
      objectType,
      objectName: target.name,
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const list = Array.isArray(data.moments) ? data.moments : [];
        setVersions(list);
        setTotal(Math.max(typeof data.total === "number" ? data.total : 0, list.length));
        setPair(selectInitialComparisonPair(list));
        setListError(null);
        setListLoading(false);
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setListError(
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось загрузить историю версий SAP.",
        );
        setListLoading(false);
      });
    return () => controller.abort();
  }, [client, objectType, target.name, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches and caches inline diff snapshots for the selected A/B version pair
  useEffect(() => {
    if (!pair || !activeCacheKey || !activeAttemptKey) return;
    if (diffCache[activeCacheKey]) return;

    const controller = new AbortController();

    void compareHistoryVersions(client, {
      workspaceId,
      objectType,
      objectName: target.name,
      pair,
      signal: controller.signal,
    })
      .then((payload) => {
        if (controller.signal.aborted) return;
        if (!payload) {
          setDiffErrorState({
            key: activeAttemptKey,
            message: "Сервер не вернул снимок сравнения.",
          });
          return;
        }
        setDiffCache((prev) => ({ ...prev, [activeCacheKey]: payload }));
        setDiffErrorState((prev) => (prev?.key === activeAttemptKey ? null : prev));
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setDiffErrorState({
          key: activeAttemptKey,
          message:
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось сравнить выбранные версии SAP.",
        });
      });

    return () => controller.abort();
  }, [
    activeAttemptKey,
    activeCacheKey,
    client,
    diffCache,
    objectType,
    pair,
    target.name,
    workspaceId,
  ]);

  const parsedState = useMemo(() => {
    if (!diffPayload) return null;
    try {
      return { parsed: parseDiffPayload(diffPayload), error: null };
    } catch (cause) {
      return {
        parsed: null,
        error:
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось разобрать снимок сравнения.",
      };
    }
  }, [diffPayload]);

  const diffTotals = useMemo(() => {
    const files = parsedState?.parsed?.files ?? [];
    return files.reduce(
      (acc, file) => ({
        added: acc.added + file.entry.added,
        deleted: acc.deleted + file.entry.deleted,
      }),
      { added: 0, deleted: 0 },
    );
  }, [parsedState]);

  const renderedDiffFiles = useMemo(
    () =>
      (parsedState?.parsed?.files ?? []).map((file) => ({
        fileDiff: file.metadata,
        path: file.entry.path,
        object:
          file.entry.object ?? (target ? { type: target.type, name: target.name } : undefined),
      })),
    [parsedState, target],
  );

  const requiredPaths = useMemo(
    () => renderedDiffFiles.map((file) => file.path),
    [renderedDiffFiles],
  );

  const handleModeChange = useCallback(
    (nextMode: HistoryCompareMode) => {
      setMode(nextMode);
      if (versions.length === 0) return;
      setPair((previous) => {
        if (nextMode === "active") {
          const anchor =
            previous && previous.targetId !== ACTIVE_VERSION_ID
              ? previous.targetId
              : (previous?.baseId ?? versions[0]?.at);
          return anchor ? { baseId: anchor, targetId: ACTIVE_VERSION_ID } : null;
        }
        const anchorIndex = previous
          ? versions.findIndex(
              (item) =>
                item.at ===
                (previous.targetId !== ACTIVE_VERSION_ID ? previous.targetId : previous.baseId),
            )
          : 0;
        return selectRowComparisonPair(versions, anchorIndex >= 0 ? anchorIndex : 0, "commit");
      });
    },
    [versions],
  );

  const handleLoadMore = useCallback(() => {
    if (loadingMore || versions.length >= total) return;
    loadMoreControllerRef.current?.abort();
    const controller = new AbortController();
    loadMoreControllerRef.current = controller;
    setLoadingMore(true);

    void loadHistoryPage(client, {
      workspaceId,
      objectType,
      objectName: target.name,
      offset: versions.length,
      signal: controller.signal,
    })
      .then((data) => {
        if (controller.signal.aborted) return;
        const incoming = Array.isArray(data.moments) ? data.moments : [];
        setVersions((previous) => {
          const merged = mergeHistoryVersions(previous, incoming);
          setTotal((prevTotal) =>
            Math.max(prevTotal, typeof data.total === "number" ? data.total : 0, merged.length),
          );
          return merged;
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setExportNotice({
          tone: "danger",
          message:
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось загрузить дополнительные версии.",
        });
      })
      .finally(() => {
        if (loadMoreControllerRef.current === controller) {
          loadMoreControllerRef.current = null;
          setLoadingMore(false);
        }
      });
  }, [
    client,
    loadingMore,
    objectType,
    setExportNotice,
    target.name,
    total,
    versions.length,
    workspaceId,
  ]);

  const handleExport = useCallback(
    (version: SapHistoryVersion) => {
      exportControllerRef.current?.abort();
      const controller = new AbortController();
      exportControllerRef.current = controller;
      setExportingAt(version.at);
      setExportNotice(null);

      void exportHistoryVersion(client, {
        workspaceId,
        objectType,
        objectName: target.name,
        at: version.at,
        signal: controller.signal,
      })
        .then((result) => {
          if (controller.signal.aborted) return;
          const message = result.path
            ? `Версия сохранена в ${result.path}`
            : "Версия успешно выгружена.";
          setExportNotice({ tone: "success", message });
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          const message =
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось выгрузить версию SAP.";
          if (nav.notify) {
            nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
          } else {
            setExportNotice({ tone: "danger", message });
          }
        })
        .finally(() => {
          if (exportControllerRef.current === controller) {
            exportControllerRef.current = null;
            setExportingAt(null);
          }
        });
    },
    [client, nav, objectType, setExportNotice, target.name, workspaceId],
  );

  const aRowIndex = useMemo(() => {
    if (!pair) return -1;
    const idx = versions.findIndex((item) => item.at === pair.baseId);
    return idx >= 0 ? idx + 1 : -1;
  }, [pair, versions]);

  const bRowIndex = useMemo(() => {
    if (!pair) return -1;
    if (pair.targetId === ACTIVE_VERSION_ID) return 0;
    const idx = versions.findIndex((item) => item.at === pair.targetId);
    return idx >= 0 ? idx + 1 : -1;
  }, [pair, versions]);

  const rangeMin = aRowIndex >= 0 && bRowIndex >= 0 ? Math.min(aRowIndex, bRowIndex) : -1;
  const rangeMax = aRowIndex >= 0 && bRowIndex >= 0 ? Math.max(aRowIndex, bRowIndex) : -1;

  const effectiveLayout = narrow ? "unified" : layout;
  const canExpandContext = Boolean(
    parsedState?.parsed?.files.some((file) => !file.metadata.isPartial),
  );
  const effectiveExpandContext = canExpandContext && expandContext;
  const canSwap = Boolean(pair && pair.targetId !== ACTIVE_VERSION_ID);
  const isIdenticalDiff = Boolean(
    parsedState?.parsed &&
    (parsedState.parsed.files.length === 0 ||
      parsedState.parsed.document.patch.trim().length === 0),
  );

  const timelineContent = (
    <div className="flex min-h-0 flex-1 flex-col">
      {exportNotice ? (
        <div className="shrink-0 border-border/50 border-b px-2.5 py-2">
          <SapAlert
            autoDismissMs={
              exportNotice.tone === "success" ? DEFAULT_SAP_STATUS_AUTO_DISMISS_MS : undefined
            }
            dismissKey={exportNoticeBanner.seq}
            dismissLabel="Скрыть уведомление"
            onDismiss={() => setExportNotice(null)}
            size="compact"
            tone={exportNotice.tone}
          >
            <span className="break-all font-mono text-2xs">{exportNotice.message}</span>
          </SapAlert>
        </div>
      ) : null}

      {listLoading ? (
        <SapInspectorTabSkeleton label="Читаем историю версий SAP" />
      ) : listError ? (
        <div className="p-3">
          <SapAlert
            action={
              <SapButton
                disabled={listLoading}
                onClick={onReload}
                pending={listLoading}
                pendingLabel="Повторяем…"
                size="xs"
                variant="outline"
              >
                Повторить
              </SapButton>
            }
            size="compact"
            title="Не удалось загрузить историю"
            tone="danger"
          >
            {listError}
          </SapAlert>
        </div>
      ) : versions.length === 0 ? (
        <SapEmptyState
          compact
          description="В системе SAP не найдено сохранённых версий для этого объекта."
          title="Версий нет"
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2 py-2">
          {/* Pinned virtual ACTIVE SAP entry */}
          {(() => {
            const isB = pair?.targetId === ACTIVE_VERSION_ID;
            const bottomInRange = rangeMin === 0 && rangeMax > 0;
            return (
              <div
                className={cn(
                  "group relative flex cursor-pointer items-stretch gap-2.5 rounded-lg px-2 py-2 transition-colors",
                  isB ? "bg-success/8 dark:bg-success/16" : "hover:bg-accent/55",
                )}
                data-history-row="ACTIVE"
                onClick={() =>
                  setPair((prev) => selectTargetVersion(prev, ACTIVE_VERSION_ID, versions))
                }
                role="button"
                tabIndex={0}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setPair((prev) => selectTargetVersion(prev, ACTIVE_VERSION_ID, versions));
                  }
                }}
              >
                <div className="relative flex w-4 shrink-0 flex-col items-center">
                  <span aria-hidden className="h-2.5 w-0.5 shrink-0 bg-transparent" />
                  <span
                    aria-hidden
                    className={cn(
                      "z-10 size-2.5 shrink-0 rounded-full bg-success ring-2",
                      isB ? "ring-success/35" : "ring-success/20",
                    )}
                  />
                  <span
                    aria-hidden
                    className={cn(
                      "mt-0.5 w-0.5 flex-1",
                      bottomInRange ? "bg-primary/60" : "bg-border/60",
                    )}
                  />
                </div>

                <div className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium text-foreground text-xs">Активный SAP</div>
                    <div className="truncate text-2xs text-muted-foreground">
                      Текущая активная версия
                    </div>
                  </div>

                  <button
                    aria-label="Выбрать Активный SAP как цель B"
                    aria-pressed={isB}
                    className={cn(
                      "inline-flex h-5 min-w-5 shrink-0 cursor-pointer items-center justify-center rounded border px-1.5 font-mono font-semibold text-3xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      isB
                        ? "border-success/50 bg-success/15 text-success-foreground"
                        : "border-border/70 bg-background text-muted-foreground hover:border-success/40 hover:text-foreground",
                    )}
                    data-history-pick-b="ACTIVE"
                    onClick={(event) => {
                      event.stopPropagation();
                      setPair((prev) => selectTargetVersion(prev, ACTIVE_VERSION_ID, versions));
                    }}
                    type="button"
                  >
                    B
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Historical SAP versions */}
          {versions.map((version, index) => {
            const rowIndex = index + 1;
            const isA = pair?.baseId === version.at;
            const isB = pair?.targetId === version.at;
            const inRange = rangeMin >= 0 && rowIndex >= rangeMin && rowIndex <= rangeMax;
            const topInRange = rangeMin >= 0 && rowIndex > rangeMin && rowIndex <= rangeMax;
            const bottomInRange = rangeMin >= 0 && rowIndex >= rangeMin && rowIndex < rangeMax;
            const isLast = index === versions.length - 1;
            const parts = version.parts ?? [];
            const isExporting = exportingAt === version.at;

            return (
              <div
                className={cn(
                  "group relative flex cursor-pointer items-stretch gap-2.5 rounded-lg px-2 py-2 transition-colors",
                  isA || isB
                    ? "bg-accent/80 text-foreground"
                    : inRange
                      ? "bg-primary/[0.04] hover:bg-accent/60"
                      : "hover:bg-accent/55",
                )}
                data-history-row={version.at}
                key={version.at}
                onClick={() => setPair(selectRowComparisonPair(versions, index, mode))}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    setPair(selectRowComparisonPair(versions, index, mode));
                  }
                }}
                role="button"
                tabIndex={0}
              >
                {/* Vertical git timeline rail */}
                <div className="relative flex w-4 shrink-0 flex-col items-center">
                  <span
                    aria-hidden
                    className={cn(
                      "mb-0.5 h-2.5 w-0.5 shrink-0",
                      topInRange ? "bg-primary/60" : "bg-border/60",
                    )}
                  />
                  <span
                    aria-hidden
                    className={cn(
                      "z-10 size-2.5 shrink-0 rounded-full border-2 transition-colors",
                      isA
                        ? "border-info bg-info ring-2 ring-info/25"
                        : isB
                          ? "border-success bg-success ring-2 ring-success/25"
                          : inRange
                            ? "border-primary/70 bg-primary/30"
                            : "border-muted-foreground/50 bg-background group-hover:border-foreground/70",
                    )}
                  />
                  {!isLast ? (
                    <span
                      aria-hidden
                      className={cn(
                        "mt-0.5 w-0.5 flex-1",
                        bottomInRange ? "bg-primary/60" : "bg-border/60",
                      )}
                    />
                  ) : null}
                </div>

                {/* Version content */}
                <div className="flex min-w-0 flex-1 flex-col gap-1">
                  <div className="flex min-w-0 items-center justify-between gap-1.5">
                    <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs">
                      {version.trkorr || formatHistoryTimestamp(version.at)}
                    </span>

                    <div className="flex shrink-0 items-center gap-1">
                      <SapTooltip label="Выгрузить версию">
                        <button
                          aria-busy={isExporting || undefined}
                          aria-label={`Выгрузить версию ${version.trkorr || version.at}`}
                          className={cn(
                            "inline-flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-background/80 hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                            isExporting ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                          )}
                          disabled={exportingAt !== null}
                          onClick={(event) => {
                            event.stopPropagation();
                            handleExport(version);
                          }}
                          type="button"
                        >
                          {isExporting ? (
                            <LoaderCircleIcon aria-hidden className="size-3 sap-spinner" />
                          ) : (
                            <DownloadIcon aria-hidden className="size-3" />
                          )}
                        </button>
                      </SapTooltip>

                      <button
                        aria-label={`Выбрать ${version.trkorr || version.at} как базу A`}
                        aria-pressed={isA}
                        className={cn(
                          "inline-flex h-5 min-w-5 cursor-pointer items-center justify-center rounded border px-1.5 font-mono font-semibold text-3xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isA
                            ? "border-info/50 bg-info/15 text-info-foreground"
                            : "border-border/70 bg-background text-muted-foreground hover:border-info/40 hover:text-foreground",
                        )}
                        data-history-pick-a={version.at}
                        onClick={(event) => {
                          event.stopPropagation();
                          setPair((prev) => selectBaseVersion(prev, version.at, versions));
                        }}
                        type="button"
                      >
                        A
                      </button>

                      <button
                        aria-label={`Выбрать ${version.trkorr || version.at} как цель B`}
                        aria-pressed={isB}
                        className={cn(
                          "inline-flex h-5 min-w-5 cursor-pointer items-center justify-center rounded border px-1.5 font-mono font-semibold text-3xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isB
                            ? "border-success/50 bg-success/15 text-success-foreground"
                            : "border-border/70 bg-background text-muted-foreground hover:border-success/40 hover:text-foreground",
                        )}
                        data-history-pick-b={version.at}
                        onClick={(event) => {
                          event.stopPropagation();
                          setPair((prev) => selectTargetVersion(prev, version.at, versions));
                        }}
                        type="button"
                      >
                        B
                      </button>
                    </div>
                  </div>

                  <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-2xs text-muted-foreground">
                    <span className="tabular-nums">{formatHistoryTimestamp(version.at)}</span>
                    {version.author ? (
                      <>
                        <span aria-hidden>·</span>
                        <span className="truncate font-mono">{version.author}</span>
                      </>
                    ) : null}
                  </div>

                  {version.text ? (
                    <p className="line-clamp-2 text-2xs text-muted-foreground/90 leading-snug">
                      {version.text}
                    </p>
                  ) : null}

                  {!version.wholeObject && parts.length > 0 ? (
                    <div className="truncate font-mono text-3xs text-muted-foreground/80">
                      Части: {parts.join(", ")}
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })}

          {versions.length < total ? (
            <div className="mt-2 px-1 pb-1">
              <SapButton
                className="w-full"
                onClick={handleLoadMore}
                pending={loadingMore}
                pendingLabel="Загружаем…"
                size="xs"
                variant="outline"
              >
                {`Загрузить ещё (${versions.length} из ${total})`}
              </SapButton>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
      <ObjectHistoryHeader
        backLabel={backLabel}
        hideTitle={hideTitle}
        loading={listLoading}
        mode={mode}
        onBack={onBack}
        onModeChange={handleModeChange}
        onRefresh={onReload}
        profile={profile}
        target={target}
      />

      <div
        className={cn("flex min-h-0 min-w-0 flex-1", narrow ? "flex-col" : "flex-row")}
        ref={containerRef}
      >
        {/* Timeline sidebar / collapsible top drawer */}
        {narrow ? (
          <div className="flex shrink-0 flex-col border-border/60 border-b bg-background">
            <button
              aria-expanded={timelineExpanded}
              className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 px-3 text-left text-xs font-medium text-foreground hover:bg-accent/50"
              onClick={() => setTimelineExpanded((open) => !open)}
              type="button"
            >
              <span>
                Версии
                {versions.length > 0
                  ? ` (${versions.length}${total > versions.length ? ` из ${total}` : ""})`
                  : ""}
              </span>
              {timelineExpanded ? (
                <ChevronUpIcon aria-hidden className="size-3.5 text-muted-foreground" />
              ) : (
                <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
              )}
            </button>
            {timelineExpanded ? (
              <div className="flex max-h-64 min-h-0 flex-col border-border/40 border-t">
                {timelineContent}
              </div>
            ) : null}
          </div>
        ) : (
          <aside className="flex min-h-0 w-72 shrink-0 flex-col border-border/60 border-r bg-background xl:w-80">
            {timelineContent}
          </aside>
        )}

        {/* Inline live diff area */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          {/* Comparison summary bar */}
          <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-background/80 px-3 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {pair ? (
                <>
                  <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-2xs text-foreground">
                    <span className="font-semibold text-info-foreground">A</span>
                    <span className="truncate">{versionDisplayLabel(pair.baseId, versions)}</span>
                  </span>

                  {canSwap ? (
                    <SapIconButton
                      icon={ArrowLeftRightIcon}
                      label="Поменять A и B местами"
                      onClick={() => setPair((prev) => swapComparisonPair(prev))}
                      size="icon-sm"
                    />
                  ) : (
                    <span aria-hidden className="text-muted-foreground text-xs">
                      →
                    </span>
                  )}

                  <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-success/35 bg-success/10 px-1.5 py-0.5 font-mono text-2xs text-foreground">
                    <span className="font-semibold text-success-foreground">B</span>
                    <span className="truncate">{versionDisplayLabel(pair.targetId, versions)}</span>
                  </span>

                  {!diffLoading &&
                  !diffError &&
                  (diffTotals.added > 0 || diffTotals.deleted > 0) ? (
                    <span className="ml-1 inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
                      <span className="text-[var(--color-diff-addition-foreground)]">
                        +{diffTotals.added}
                      </span>
                      <span className="text-[var(--color-diff-deletion-foreground)]">
                        -{diffTotals.deleted}
                      </span>
                    </span>
                  ) : null}
                </>
              ) : (
                <span className="text-muted-foreground text-xs">Выберите версии для сравнения</span>
              )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1">
              {!narrow ? (
                <div
                  aria-label="Режим отображения diff"
                  className="inline-flex items-center gap-0.5 rounded-lg bg-input/40 p-0.5"
                  role="group"
                >
                  <button
                    aria-pressed={effectiveLayout === "unified"}
                    className={cn(
                      "inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      effectiveLayout === "unified"
                        ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                        : "text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32",
                    )}
                    onClick={() => setLayout("unified")}
                    type="button"
                  >
                    Строкой
                  </button>
                  <button
                    aria-pressed={effectiveLayout === "split"}
                    className={cn(
                      "inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      effectiveLayout === "split"
                        ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
                        : "text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32",
                    )}
                    onClick={() => setLayout("split")}
                    type="button"
                  >
                    Сплит
                  </button>
                </div>
              ) : null}

              {canExpandContext ? (
                <SapIconButton
                  aria-pressed={effectiveExpandContext}
                  className={effectiveExpandContext ? "bg-accent text-foreground" : undefined}
                  icon={UnfoldVerticalIcon}
                  label={effectiveExpandContext ? "Свернуть контекст" : "Контекст"}
                  onClick={() => setExpandContext((prev) => !prev)}
                  size="icon-sm"
                />
              ) : (
                <SapTooltip label={expandContextUnavailableMessage}>
                  <span className="inline-flex">
                    <SapIconButton
                      aria-pressed={false}
                      disabled
                      icon={UnfoldVerticalIcon}
                      label={expandContextUnavailableMessage}
                      size="icon-sm"
                    />
                  </span>
                </SapTooltip>
              )}
              <SapIconButton
                aria-pressed={wrap}
                className={wrap ? "bg-accent text-foreground" : undefined}
                icon={WrapTextIcon}
                label={wrap ? "Отключить перенос" : "Перенос"}
                onClick={() => setWrap((prev) => !prev)}
                size="icon-sm"
              />

              <SapButton
                disabled={!diffPayload || diffLoading}
                onClick={() => {
                  if (diffPayload) nav.openDiff(diffPayload);
                }}
                size="xs"
                variant="outline"
              >
                <ExternalLinkIcon aria-hidden className="size-3" />
                <span>Открыть в Diff SAP</span>
              </SapButton>
            </div>
          </div>

          {/* Diff content */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {diffLoading ? (
              <div className="p-4">
                <SapDiffSkeleton label="Сравниваем выбранные версии SAP" />
              </div>
            ) : diffError ? (
              <div className="p-4">
                <SapAlert
                  action={
                    <SapButton
                      disabled={diffLoading}
                      onClick={() => setCompareNonce((value) => value + 1)}
                      pending={diffLoading}
                      pendingLabel="Повторяем…"
                      size="xs"
                      variant="outline"
                    >
                      Повторить
                    </SapButton>
                  }
                  size="compact"
                  title="Не удалось сравнить версии"
                  tone="danger"
                >
                  {diffError}
                </SapAlert>
              </div>
            ) : parsedState?.error ? (
              <div className="p-4">
                <SapAlert size="compact" title="Снимок сравнения недоступен" tone="danger">
                  {parsedState.error}
                </SapAlert>
              </div>
            ) : !pair ? (
              <SapEmptyState
                compact
                description="Выберите две версии в ленте слева для сравнения."
                title="Нет выбранного сравнения"
              />
            ) : isIdenticalDiff ? (
              <SapEmptyState
                description={`Между ${versionDisplayLabel(pair.baseId, versions)} и ${versionDisplayLabel(pair.targetId, versions)} нет отличий.`}
                title="Версии идентичны"
              />
            ) : parsedState?.parsed ? (
              <SapDiffCodeView
                client={client}
                expandContext={effectiveExpandContext}
                files={renderedDiffFiles}
                hiddenPaths={EMPTY_HIDDEN_PATHS}
                layout={effectiveLayout}
                lineNumbers
                nav={nav}
                onRendered={noop}
                requiredPaths={requiredPaths}
                workspaceId={workspaceId}
                wrap={wrap}
              />
            ) : (
              <SapEmptyState compact title="Выберите версии для сравнения" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
