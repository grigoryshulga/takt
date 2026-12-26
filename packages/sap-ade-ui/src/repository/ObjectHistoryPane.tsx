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
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapDiffSkeleton, SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { useScopedRecord } from "../core/ui/useScopedBanner";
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

const isTypingTarget = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (["input", "textarea", "select"].includes(target.tagName.toLowerCase()) ||
    target.isContentEditable);

export function formatHistoryTimestamp(at: string): string {
  const d = at.replace(/\D/g, "");
  return d.length < 12
    ? at
    : `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)} ${d.slice(8, 10)}:${d.slice(10, 12)}`;
}

export function versionDisplayLabel(id: string, versions: readonly SapHistoryVersion[]): string {
  if (id === ACTIVE_VERSION_ID) return "Активный SAP";
  return versions.find((item) => item.at === id)?.trkorr || formatHistoryTimestamp(id);
}

export function mergeHistoryVersions(
  existing: readonly SapHistoryVersion[],
  incoming: readonly SapHistoryVersion[],
): readonly SapHistoryVersion[] {
  const seen = new Set(existing.map((item) => item.at));
  return [
    ...existing,
    ...incoming.filter((item) => !seen.has(item.at) && (seen.add(item.at), true)),
  ];
}

export const selectInitialComparisonPair = (
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair | null =>
  versions[0] ? { baseId: versions[0].at, targetId: ACTIVE_VERSION_ID } : null;

export function selectRowComparisonPair(
  versions: readonly SapHistoryVersion[],
  index: number,
  mode: HistoryCompareMode,
): HistoryComparisonPair | null {
  const current = versions[index];
  if (!current) return null;
  if (mode === "active") return { baseId: current.at, targetId: ACTIVE_VERSION_ID };
  const older = versions[index + 1];
  return older
    ? { baseId: older.at, targetId: current.at }
    : { baseId: current.at, targetId: ACTIVE_VERSION_ID };
}

export function selectBaseVersion(
  current: HistoryComparisonPair | null,
  baseAt: string,
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair {
  if (!current) return { baseId: baseAt, targetId: ACTIVE_VERSION_ID };
  if (current.targetId !== baseAt) return { baseId: baseAt, targetId: current.targetId };
  if (current.baseId !== baseAt) return { baseId: baseAt, targetId: current.baseId };
  const idx = versions.findIndex((item) => item.at === baseAt);
  return {
    baseId: baseAt,
    targetId: (idx > 0 ? versions[idx - 1]?.at : undefined) ?? ACTIVE_VERSION_ID,
  };
}

export function selectTargetVersion(
  current: HistoryComparisonPair | null,
  targetId: string,
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair | null {
  if (targetId === ACTIVE_VERSION_ID) {
    const base = current?.baseId ?? versions[0]?.at;
    return base ? { baseId: base, targetId: ACTIVE_VERSION_ID } : null;
  }
  if (current && current.baseId !== targetId) return { baseId: current.baseId, targetId };
  if (current && current.targetId !== ACTIVE_VERSION_ID && current.targetId !== targetId) {
    return { baseId: current.targetId, targetId };
  }
  const idx = versions.findIndex((item) => item.at === targetId);
  const adjacent =
    (idx >= 0 ? versions[idx + 1] : undefined) ?? (idx > 0 ? versions[idx - 1] : undefined);
  return adjacent
    ? { baseId: adjacent.at, targetId }
    : { baseId: targetId, targetId: ACTIVE_VERSION_ID };
}

export const swapComparisonPair = (
  pair: HistoryComparisonPair | null,
): HistoryComparisonPair | null =>
  !pair || pair.targetId === ACTIVE_VERSION_ID
    ? pair
    : { baseId: pair.targetId, targetId: pair.baseId };

export const historyPairCacheKey = (pair: HistoryComparisonPair) =>
  `${pair.baseId}..${pair.targetId}`;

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
      ...(input.offset && input.offset > 0 ? { offset: input.offset } : {}),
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
    return {
      ...readDiffDocument(opened.rawText),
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

function SegmentedToggle<T extends string>({
  ariaLabel,
  value,
  options,
  onChange,
}: {
  readonly ariaLabel: string;
  readonly value: T;
  readonly options: readonly { readonly value: T; readonly label: string }[];
  readonly onChange: (next: T) => void;
}) {
  return (
    <div
      aria-label={ariaLabel}
      className="inline-flex items-center gap-0.5 rounded-lg bg-input/40 p-0.5"
      role="group"
    >
      {options.map((opt) => (
        <button
          aria-pressed={value === opt.value}
          className={cn(
            "inline-flex h-6 cursor-pointer items-center rounded-md px-2 font-medium text-2xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            value === opt.value
              ? "bg-background text-foreground shadow-xs/10 dark:bg-input/72"
              : "text-muted-foreground hover:bg-background/55 hover:text-foreground dark:hover:bg-input/32",
          )}
          key={opt.value}
          onClick={() => onChange(opt.value)}
          type="button"
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
}

function PickBadge({
  roleLabel,
  active,
  ariaLabel,
  attrName,
  attrVal,
  tone,
  onClick,
}: {
  readonly roleLabel: "A" | "B";
  readonly active: boolean;
  readonly ariaLabel: string;
  readonly attrName: "data-history-pick-a" | "data-history-pick-b";
  readonly attrVal: string;
  readonly tone: "info" | "success";
  readonly onClick: () => void;
}) {
  return (
    <button
      aria-label={ariaLabel}
      aria-pressed={active}
      className={cn(
        "inline-flex h-5 min-w-5 shrink-0 cursor-pointer items-center justify-center rounded border px-1.5 font-mono font-semibold text-3xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? tone === "info"
            ? "border-info/50 bg-info/15 text-info-foreground"
            : "border-success/50 bg-success/15 text-success-foreground"
          : tone === "info"
            ? "border-border/70 bg-background text-muted-foreground hover:border-info/40 hover:text-foreground"
            : "border-border/70 bg-background text-muted-foreground hover:border-success/40 hover:text-foreground",
      )}
      {...{ [attrName]: attrVal }}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      type="button"
    >
      {roleLabel}
    </button>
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
            <SegmentedToggle
              ariaLabel="Режим сравнения версий"
              onChange={onModeChange}
              options={[
                { value: "commit", label: "Изменения в версии" },
                { value: "active", label: "С активным SAP" },
              ]}
              value={mode}
            />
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- binds Escape shortcut to return from inline history view
  useEffect(() => {
    if (!onBack) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape" || isTypingTarget(event.target)) return;
      event.preventDefault();
      onBack();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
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
  return (
    <ObjectHistoryWorkspace
      backLabel={backLabel}
      client={client}
      hideTitle={hideTitle}
      key={`${workspaceId}:${objectType}:${target.name}:${reloadNonce}`}
      nav={nav}
      objectType={objectType}
      onBack={onBack}
      onReload={() => setReloadNonce((v) => v + 1)}
      profile={profile}
      target={target}
      workspaceId={workspaceId}
    />
  );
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
}: {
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
}) {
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
  const exportNoticeBanner = useScopedRecord<{
    readonly tone: "success" | "danger";
    readonly message: string;
  }>(`${workspaceId}\0${objectType}\0${target.name}`);
  const [narrow, setNarrow] = useState(false);
  const [timelineExpanded, setTimelineExpanded] = useState(true);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const exportCtrlRef = useRef<AbortController | null>(null);
  const moreCtrlRef = useRef<AbortController | null>(null);

  const activeCacheKey = pair ? historyPairCacheKey(pair) : null;
  const activeAttemptKey = activeCacheKey ? `${activeCacheKey}#${compareNonce}` : null;
  const diffPayload = activeCacheKey ? (diffCache[activeCacheKey] ?? null) : null;
  const diffError =
    activeAttemptKey && diffErrorState?.key === activeAttemptKey ? diffErrorState.message : null;
  const diffLoading = Boolean(pair && !diffPayload && !diffError);

  useIsomorphicLayoutEffect(() => {
    const width = containerRef.current?.getBoundingClientRect().width ?? 0;
    if (width > 0)
      setNarrow((prev) =>
        prev === width < NARROW_BREAKPOINT_PX ? prev : width < NARROW_BREAKPOINT_PX,
      );
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks container width for responsive narrow layout
  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    let rafId: number | null = null;
    const observer = new ResizeObserver((entries) => {
      const width = entries[0]?.contentRect.width ?? 0;
      if (width <= 0) return;
      const next = width < NARROW_BREAKPOINT_PX;
      if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          setNarrow((p) => (p === next ? p : next));
        });
      } else setNarrow((p) => (p === next ? p : next));
    });
    observer.observe(el);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight export/pagination requests on unmount
  useEffect(
    () => () => {
      exportCtrlRef.current?.abort();
      moreCtrlRef.current?.abort();
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads initial version history list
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches and caches inline diff snapshot for selected A/B pair
  useEffect(() => {
    if (!pair || !activeCacheKey || !activeAttemptKey || diffCache[activeCacheKey]) return;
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

  const diffTotals = useMemo(
    () =>
      (parsedState?.parsed?.files ?? []).reduce(
        (a, f) => ({ added: a.added + f.entry.added, deleted: a.deleted + f.entry.deleted }),
        { added: 0, deleted: 0 },
      ),
    [parsedState],
  );
  const renderedDiffFiles = useMemo(
    () =>
      (parsedState?.parsed?.files ?? []).map((f) => ({
        fileDiff: f.metadata,
        path: f.entry.path,
        object: f.entry.object ?? { type: target.type, name: target.name },
      })),
    [parsedState, target],
  );
  const requiredPaths = useMemo(() => renderedDiffFiles.map((f) => f.path), [renderedDiffFiles]);

  const handleModeChange = useCallback(
    (nextMode: HistoryCompareMode) => {
      setMode(nextMode);
      if (versions.length === 0) return;
      setPair((prev) => {
        if (nextMode === "active") {
          const anchor =
            prev && prev.targetId !== ACTIVE_VERSION_ID
              ? prev.targetId
              : (prev?.baseId ?? versions[0]?.at);
          return anchor ? { baseId: anchor, targetId: ACTIVE_VERSION_ID } : null;
        }
        const idx = prev
          ? versions.findIndex(
              (item) =>
                item.at === (prev.targetId !== ACTIVE_VERSION_ID ? prev.targetId : prev.baseId),
            )
          : 0;
        return selectRowComparisonPair(versions, idx >= 0 ? idx : 0, "commit");
      });
    },
    [versions],
  );

  const handleLoadMore = useCallback(() => {
    if (loadingMore || versions.length >= total) return;
    moreCtrlRef.current?.abort();
    const controller = new AbortController();
    moreCtrlRef.current = controller;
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
        setVersions((prev) => {
          const merged = mergeHistoryVersions(prev, incoming);
          setTotal((t) =>
            Math.max(t, typeof data.total === "number" ? data.total : 0, merged.length),
          );
          return merged;
        });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          exportNoticeBanner.set({
            tone: "danger",
            message:
              cause instanceof Error && cause.message
                ? cause.message
                : "Не удалось загрузить дополнительные версии.",
          });
      })
      .finally(() => {
        if (moreCtrlRef.current === controller) {
          moreCtrlRef.current = null;
          setLoadingMore(false);
        }
      });
  }, [
    client,
    exportNoticeBanner,
    loadingMore,
    objectType,
    target.name,
    total,
    versions.length,
    workspaceId,
  ]);

  const handleExport = useCallback(
    (version: SapHistoryVersion) => {
      exportCtrlRef.current?.abort();
      const controller = new AbortController();
      exportCtrlRef.current = controller;
      setExportingAt(version.at);
      exportNoticeBanner.set(null);
      void exportHistoryVersion(client, {
        workspaceId,
        objectType,
        objectName: target.name,
        at: version.at,
        signal: controller.signal,
      })
        .then((res) => {
          if (!controller.signal.aborted)
            exportNoticeBanner.set({
              tone: "success",
              message: res.path ? `Версия сохранена в ${res.path}` : "Версия успешно выгружена.",
            });
        })
        .catch((cause: unknown) => {
          if (controller.signal.aborted) return;
          const message =
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось выгрузить версию SAP.";
          if (nav.notify)
            nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
          else exportNoticeBanner.set({ tone: "danger", message });
        })
        .finally(() => {
          if (exportCtrlRef.current === controller) {
            exportCtrlRef.current = null;
            setExportingAt(null);
          }
        });
    },
    [client, exportNoticeBanner, nav, objectType, target.name, workspaceId],
  );

  const aIdx = pair ? versions.findIndex((v) => v.at === pair.baseId) : -1;
  const bIdx = pair
    ? pair.targetId === ACTIVE_VERSION_ID
      ? -2
      : versions.findIndex((v) => v.at === pair.targetId)
    : -1;
  const aRow = aIdx >= 0 ? aIdx + 1 : -1;
  const bRow = bIdx === -2 ? 0 : bIdx >= 0 ? bIdx + 1 : -1;
  const rangeMin = aRow >= 0 && bRow >= 0 ? Math.min(aRow, bRow) : -1;
  const rangeMax = aRow >= 0 && bRow >= 0 ? Math.max(aRow, bRow) : -1;
  const effectiveLayout = narrow ? "unified" : layout;
  const canExpandContext = Boolean(parsedState?.parsed?.files.some((f) => !f.metadata.isPartial));
  const effectiveExpandContext = canExpandContext && expandContext;
  const isIdenticalDiff = Boolean(
    parsedState?.parsed &&
    (parsedState.parsed.files.length === 0 ||
      parsedState.parsed.document.patch.trim().length === 0),
  );

  const timelineContent = (
    <div className="flex min-h-0 flex-1 flex-col">
      {exportNoticeBanner.value ? (
        <div className="shrink-0 border-border/50 border-b px-2.5 py-2">
          <SapAlert
            autoDismissMs={
              exportNoticeBanner.value.tone === "success"
                ? DEFAULT_SAP_STATUS_AUTO_DISMISS_MS
                : undefined
            }
            dismissKey={exportNoticeBanner.seq}
            dismissLabel="Скрыть уведомление"
            onDismiss={() => exportNoticeBanner.set(null)}
            size="compact"
            tone={exportNoticeBanner.value.tone}
          >
            <span className="break-all font-mono text-2xs">{exportNoticeBanner.value.message}</span>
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
          <div
            className={cn(
              "group relative flex cursor-pointer items-stretch gap-2.5 rounded-lg px-2 py-2 transition-colors",
              pair?.targetId === ACTIVE_VERSION_ID
                ? "bg-success/8 dark:bg-success/16"
                : "hover:bg-accent/55",
            )}
            data-history-row="ACTIVE"
            onClick={() =>
              setPair((prev) => selectTargetVersion(prev, ACTIVE_VERSION_ID, versions))
            }
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                setPair((prev) => selectTargetVersion(prev, ACTIVE_VERSION_ID, versions));
              }
            }}
            role="button"
            tabIndex={0}
          >
            <div className="relative flex w-4 shrink-0 flex-col items-center">
              <span aria-hidden className="h-2.5 w-0.5 shrink-0 bg-transparent" />
              <span
                aria-hidden
                className={cn(
                  "z-10 size-2.5 shrink-0 rounded-full bg-success ring-2",
                  pair?.targetId === ACTIVE_VERSION_ID ? "ring-success/35" : "ring-success/20",
                )}
              />
              <span
                aria-hidden
                className={cn(
                  "mt-0.5 w-0.5 flex-1",
                  rangeMin === 0 && rangeMax > 0 ? "bg-primary/60" : "bg-border/60",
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
              <PickBadge
                active={pair?.targetId === ACTIVE_VERSION_ID}
                ariaLabel="Выбрать Активный SAP как цель B"
                attrName="data-history-pick-b"
                attrVal="ACTIVE"
                onClick={() =>
                  setPair((prev) => selectTargetVersion(prev, ACTIVE_VERSION_ID, versions))
                }
                roleLabel="B"
                tone="success"
              />
            </div>
          </div>

          {versions.map((version, index) => {
            const rowIndex = index + 1;
            const isA = pair?.baseId === version.at;
            const isB = pair?.targetId === version.at;
            const inRange = rangeMin >= 0 && rowIndex >= rangeMin && rowIndex <= rangeMax;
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
                onKeyDown={(e) => {
                  if (e.key === "Enter" || e.key === " ") {
                    e.preventDefault();
                    setPair(selectRowComparisonPair(versions, index, mode));
                  }
                }}
                role="button"
                tabIndex={0}
              >
                <div className="relative flex w-4 shrink-0 flex-col items-center">
                  <span
                    aria-hidden
                    className={cn(
                      "mb-0.5 h-2.5 w-0.5 shrink-0",
                      rangeMin >= 0 && rowIndex > rangeMin && rowIndex <= rangeMax
                        ? "bg-primary/60"
                        : "bg-border/60",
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
                  {index < versions.length - 1 ? (
                    <span
                      aria-hidden
                      className={cn(
                        "mt-0.5 w-0.5 flex-1",
                        rangeMin >= 0 && rowIndex >= rangeMin && rowIndex < rangeMax
                          ? "bg-primary/60"
                          : "bg-border/60",
                      )}
                    />
                  ) : null}
                </div>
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
                          onClick={(e) => {
                            e.stopPropagation();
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
                      <PickBadge
                        active={isA}
                        ariaLabel={`Выбрать ${version.trkorr || version.at} как базу A`}
                        attrName="data-history-pick-a"
                        attrVal={version.at}
                        onClick={() =>
                          setPair((prev) => selectBaseVersion(prev, version.at, versions))
                        }
                        roleLabel="A"
                        tone="info"
                      />
                      <PickBadge
                        active={isB}
                        ariaLabel={`Выбрать ${version.trkorr || version.at} как цель B`}
                        attrName="data-history-pick-b"
                        attrVal={version.at}
                        onClick={() =>
                          setPair((prev) => selectTargetVersion(prev, version.at, versions))
                        }
                        roleLabel="B"
                        tone="success"
                      />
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
                  {!version.wholeObject && (version.parts?.length ?? 0) > 0 ? (
                    <div className="truncate font-mono text-3xs text-muted-foreground/80">
                      Части: {version.parts!.join(", ")}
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
        {narrow ? (
          <div className="flex shrink-0 flex-col border-border/60 border-b bg-background">
            <button
              aria-expanded={timelineExpanded}
              className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 px-3 text-left font-medium text-foreground text-xs hover:bg-accent/50"
              onClick={() => setTimelineExpanded((o) => !o)}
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

        <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
          <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-background/80 px-3 py-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {pair ? (
                <>
                  <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-info/35 bg-info/10 px-1.5 py-0.5 font-mono text-2xs text-foreground">
                    <span className="font-semibold text-info-foreground">A</span>
                    <span className="truncate">{versionDisplayLabel(pair.baseId, versions)}</span>
                  </span>
                  {pair.targetId !== ACTIVE_VERSION_ID ? (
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
                <SegmentedToggle
                  ariaLabel="Режим отображения diff"
                  onChange={setLayout}
                  options={[
                    { value: "unified", label: "Строкой" },
                    { value: "split", label: "Сплит" },
                  ]}
                  value={effectiveLayout}
                />
              ) : null}
              {canExpandContext ? (
                <SapIconButton
                  aria-pressed={effectiveExpandContext}
                  className={effectiveExpandContext ? "bg-accent text-foreground" : undefined}
                  icon={UnfoldVerticalIcon}
                  label={effectiveExpandContext ? "Свернуть контекст" : "Контекст"}
                  onClick={() => setExpandContext((p) => !p)}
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
                onClick={() => setWrap((p) => !p)}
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
                      onClick={() => setCompareNonce((v) => v + 1)}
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
