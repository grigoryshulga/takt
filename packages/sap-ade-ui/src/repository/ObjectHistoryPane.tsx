import {
  ArrowLeftIcon,
  ArrowLeftRightIcon,
  DownloadIcon,
  HistoryIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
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
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { useScopedRecord } from "../core/ui/useScopedBanner";
import { SapDiffCodeView } from "../diff/SapDiffCodeView";
import { parseDiffPayload } from "../diff/useDiffProvenance";

type Opt<T> = T | undefined;
export const ACTIVE_VERSION_ID = "ACTIVE";
export type HistoryCompareMode = "commit" | "active";
export interface HistoryComparisonPair {
  readonly baseId: string;
  readonly targetId: string;
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const noop = () => {};

export function formatHistoryTimestamp(at: string): string {
  const d = at.replace(/\D/g, "");
  return d.length < 12
    ? at
    : `${d.slice(6, 8)}.${d.slice(4, 6)}.${d.slice(0, 4)} ${d.slice(8, 10)}:${d.slice(10, 12)}`;
}
export const versionDisplayLabel = (id: string, versions: readonly SapHistoryVersion[]) =>
  id === ACTIVE_VERSION_ID
    ? "Активный SAP"
    : versions.find((v) => v.at === id)?.trkorr || formatHistoryTimestamp(id);

export function mergeHistoryVersions(
  existing: readonly SapHistoryVersion[],
  incoming: readonly SapHistoryVersion[],
): readonly SapHistoryVersion[] {
  const seen = new Set(existing.map((v) => v.at));
  return [...existing, ...incoming.filter((v) => !seen.has(v.at) && (seen.add(v.at), true))];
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
  const cur = versions[index];
  if (!cur) return null;
  if (mode === "active") return { baseId: cur.at, targetId: ACTIVE_VERSION_ID };
  const older = versions[index + 1];
  return older
    ? { baseId: older.at, targetId: cur.at }
    : { baseId: cur.at, targetId: ACTIVE_VERSION_ID };
}

export function selectBaseVersion(
  current: HistoryComparisonPair | null,
  baseAt: string,
  versions: readonly SapHistoryVersion[],
): HistoryComparisonPair {
  if (!current) return { baseId: baseAt, targetId: ACTIVE_VERSION_ID };
  if (current.targetId !== baseAt) return { baseId: baseAt, targetId: current.targetId };
  if (current.baseId !== baseAt) return { baseId: baseAt, targetId: current.baseId };
  const idx = versions.findIndex((v) => v.at === baseAt);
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
  if (current && current.targetId !== ACTIVE_VERSION_ID && current.targetId !== targetId)
    return { baseId: current.targetId, targetId };
  const idx = versions.findIndex((v) => v.at === targetId);
  const adj =
    (idx >= 0 ? versions[idx + 1] : undefined) ?? (idx > 0 ? versions[idx - 1] : undefined);
  return adj ? { baseId: adj.at, targetId } : { baseId: targetId, targetId: ACTIVE_VERSION_ID };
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
    readonly offset?: Opt<number>;
    readonly signal?: Opt<AbortSignal>;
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
    readonly signal?: Opt<AbortSignal>;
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
    readonly signal?: Opt<AbortSignal>;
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
  readonly target: { readonly type: string; readonly name: string };
  readonly profile?: Opt<TargetProfile>;
  readonly backLabel?: Opt<string>;
  readonly mode: HistoryCompareMode;
  readonly onModeChange: (mode: HistoryCompareMode) => void;
  readonly onBack?: Opt<() => void>;
  readonly onRefresh?: Opt<() => void>;
  readonly refreshing?: Opt<boolean>;
}

const MODE_TABS = [
  { id: "commit", label: "Изменения в версии" },
  { id: "active", label: "С активным SAP" },
];

export function ObjectHistoryHeader({
  target,
  profile,
  backLabel = "Назад",
  mode,
  onModeChange,
  onBack,
  onRefresh,
  refreshing,
}: ObjectHistoryHeaderProps) {
  return (
    <div
      className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between gap-2 overflow-hidden")}
      data-slot="sap-history-header"
      data-surface-subheader
    >
      <div className="flex min-w-0 items-center gap-1.5">
        {onBack && (
          <SapButton onClick={onBack} size="xs" variant="ghost">
            <ArrowLeftIcon aria-hidden className="size-3.5" />
            <span>{backLabel}</span>
          </SapButton>
        )}
        <SapObjectIcon type={target.type} />
        <span className="truncate font-mono font-semibold text-xs">{target.name}</span>
        {profile && <SapTargetBadge profile={profile} />}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <SapTabs
          ariaLabel="Режим сравнения версий"
          items={MODE_TABS}
          onValueChange={(v) => onModeChange(v as HistoryCompareMode)}
          size="sm"
          value={mode}
        />
        {onRefresh && (
          <SapIconButton
            disabled={refreshing}
            icon={RefreshCwIcon}
            label="Обновить историю"
            onClick={onRefresh}
            size="icon-xs"
          />
        )}
      </div>
    </div>
  );
}

export function ObjectHistoryPane(props: ObjectHistoryPaneProps) {
  if (!props.target) return <SapEmptyState compact icon={HistoryIcon} title="История версий SAP" />;
  const objectType = objectTypeCode(props.target.type),
    objectName = props.target.name.trim().toUpperCase();
  return (
    <HistoryWorkspace
      key={`${props.workspaceId}:${objectType}:${objectName}`}
      {...props}
      objectName={objectName}
      objectType={objectType}
    />
  );
}

function HistoryWorkspace({
  workspaceId,
  profile,
  client,
  nav,
  objectType,
  objectName,
}: ObjectHistoryPaneProps & { readonly objectType: string; readonly objectName: string }) {
  const [versions, setVersions] = useState<readonly SapHistoryVersion[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<HistoryCompareMode>("commit");
  const [pair, setPair] = useState<HistoryComparisonPair | null>(null);
  const [diff, setDiff] = useState<{
    key: string;
    payload: DiffSnapshotPayload | null;
    loading: boolean;
    error: string;
  }>({ key: "", payload: null, loading: false, error: "" });
  const [nonce, setNonce] = useState(0);
  const exportBanner = useScopedRecord<{
    readonly message: string;
    readonly tone: "success" | "danger";
  }>(`${workspaceId}:${objectName}`);
  const cacheRef = useRef(new Map<string, DiffSnapshotPayload>());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches object version history from SAP on mount/refresh
  useEffect(() => {
    if (nonce < 0) return;
    const ctrl = new AbortController();
    let active = true;
    void Promise.resolve().then(() => {
      if (active) {
        setLoading(true);
        setError("");
      }
    });
    void loadHistoryPage(client, { workspaceId, objectType, objectName, signal: ctrl.signal })
      .then((res) => {
        if (ctrl.signal.aborted) return;
        const list = Array.isArray(res?.moments) ? res.moments : [];
        setVersions(list);
        setTotal(res?.total ?? list.length);
        setPair((cur) => cur ?? selectInitialComparisonPair(list));
      })
      .catch(
        (cause: unknown) =>
          !ctrl.signal.aborted &&
          setError(
            cause instanceof Error && cause.message
              ? cause.message
              : "Не удалось загрузить историю версий.",
          ),
      )
      .finally(() => !ctrl.signal.aborted && setLoading(false));
    return () => {
      active = false;
      ctrl.abort();
    };
  }, [client, nonce, objectName, objectType, workspaceId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- fetches diff between selected base and target versions
  useEffect(() => {
    if (!pair) return;
    const key = historyPairCacheKey(pair);
    const cached = cacheRef.current.get(key);
    if (cached) {
      setDiff({ key, payload: cached, loading: false, error: "" });
      return;
    }
    const ctrl = new AbortController();
    setDiff({ key, payload: null, loading: true, error: "" });
    void compareHistoryVersions(client, {
      workspaceId,
      objectType,
      objectName,
      pair,
      signal: ctrl.signal,
    })
      .then((payload) => {
        if (ctrl.signal.aborted) return;
        if (payload) cacheRef.current.set(key, payload);
        setDiff({ key, payload, loading: false, error: "" });
      })
      .catch(
        (cause: unknown) =>
          !ctrl.signal.aborted &&
          setDiff({
            key,
            payload: null,
            loading: false,
            error:
              cause instanceof Error && cause.message
                ? cause.message
                : "Не удалось сравнить версии.",
          }),
      );
    return () => ctrl.abort();
  }, [client, objectName, objectType, pair, workspaceId]);

  const parsed = useMemo(
    () => (diff.payload ? parseDiffPayload(diff.payload) : null),
    [diff.payload],
  );
  const loadMore = async () => {
    try {
      const res = await loadHistoryPage(client, {
        workspaceId,
        objectType,
        objectName,
        offset: versions.length,
      });
      const list = Array.isArray(res?.moments) ? res.moments : [];
      setVersions((prev) => mergeHistoryVersions(prev, list));
      setTotal(res?.total ?? versions.length + list.length);
    } catch {
      /* ignore */
    }
  };
  const doExport = async (at: string) => {
    try {
      const res = await exportHistoryVersion(client, { workspaceId, objectType, objectName, at });
      if (res?.path) nav.openLocalFile(res.path);
      exportBanner.set({
        message: `Версия ${formatHistoryTimestamp(at)} экспортирована.`,
        tone: "success",
      });
    } catch (cause) {
      exportBanner.set({
        message:
          cause instanceof Error && cause.message
            ? cause.message
            : "Не удалось экспортировать версию.",
        tone: "danger",
      });
    }
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background text-foreground"
      data-slot="sap-history-pane"
    >
      <ObjectHistoryHeader
        mode={mode}
        onBack={nav.goBack}
        onModeChange={setMode}
        onRefresh={() => {
          cacheRef.current.clear();
          setNonce((n) => n + 1);
        }}
        profile={profile}
        refreshing={loading}
        target={{ type: objectType, name: objectName }}
      />
      {exportBanner.value && (
        <div className="shrink-0 px-3 pt-2">
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={exportBanner.seq}
            onDismiss={exportBanner.clear}
            size="compact"
            title="Экспорт версии"
            tone={exportBanner.value.tone}
          >
            {exportBanner.value.message}
          </SapAlert>
        </div>
      )}
      {error && (
        <div className="shrink-0 p-3">
          <SapAlert size="compact" title="Ошибка истории" tone="danger">
            {error}
          </SapAlert>
        </div>
      )}
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="flex w-64 shrink-0 flex-col border-border/60 border-r bg-card/30">
          <div className="flex items-center justify-between border-border/60 border-b px-3 py-1.5 text-2xs text-muted-foreground">
            <span>
              Версии ({versions.length}
              {total > versions.length ? ` / ${total}` : ""})
            </span>
            {pair && pair.targetId !== ACTIVE_VERSION_ID && (
              <SapIconButton
                icon={ArrowLeftRightIcon}
                label="Поменять A и B местами"
                onClick={() => setPair((p) => swapComparisonPair(p))}
                size="icon-xs"
                variant="ghost"
              />
            )}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border/50">
            {loading && !versions.length ? (
              <div className="p-2.5">
                <SapInspectorTabSkeleton count={4} />
              </div>
            ) : !versions.length ? (
              <SapEmptyState compact title="Версий не найдено" />
            ) : (
              versions.map((v, i) => {
                const isA = pair?.baseId === v.at,
                  isB = pair?.targetId === v.at;
                return (
                  <div
                    className={cn(
                      "flex flex-col gap-1 px-3 py-2 text-xs hover:bg-accent/40",
                      (isA || isB) && "bg-accent/55",
                    )}
                    key={v.at}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <button
                        className="min-w-0 flex-1 cursor-pointer truncate text-left font-mono font-medium"
                        onClick={() => setPair(selectRowComparisonPair(versions, i, mode))}
                        type="button"
                      >
                        {v.trkorr || formatHistoryTimestamp(v.at)}
                      </button>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          className={cn(
                            "cursor-pointer rounded border px-1 font-mono text-3xs",
                            isA
                              ? "border-primary bg-primary/15 text-primary"
                              : "border-border/60 text-muted-foreground",
                          )}
                          onClick={() => setPair((cur) => selectBaseVersion(cur, v.at, versions))}
                          type="button"
                        >
                          A
                        </button>
                        <button
                          className={cn(
                            "cursor-pointer rounded border px-1 font-mono text-3xs",
                            isB
                              ? "border-primary bg-primary/15 text-primary"
                              : "border-border/60 text-muted-foreground",
                          )}
                          onClick={() => setPair((cur) => selectTargetVersion(cur, v.at, versions))}
                          type="button"
                        >
                          B
                        </button>
                        <SapIconButton
                          icon={DownloadIcon}
                          label="Экспортировать версию"
                          onClick={() => void doExport(v.at)}
                          size="icon-xs"
                          variant="ghost"
                        />
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-1 text-3xs text-muted-foreground">
                      <span className="truncate">{v.author || ""}</span>
                      <span className="shrink-0 font-mono tabular-nums">
                        {formatHistoryTimestamp(v.at)}
                      </span>
                    </div>
                    {v.text && <p className="truncate text-2xs text-muted-foreground">{v.text}</p>}
                  </div>
                );
              })
            )}
            {versions.length < total && (
              <div className="p-2">
                <SapButton
                  className="w-full"
                  onClick={() => void loadMore()}
                  size="xs"
                  variant="outline"
                >
                  Загрузить ещё
                </SapButton>
              </div>
            )}
          </div>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {pair && (
            <div className="flex items-center gap-2 border-border/60 border-b bg-muted/20 px-3 py-1.5 text-2xs">
              <SapBadge size="sm" variant="outline">
                A: {versionDisplayLabel(pair.baseId, versions)}
              </SapBadge>
              <span className="text-muted-foreground">→</span>
              <SapBadge size="sm" variant="outline">
                B: {versionDisplayLabel(pair.targetId, versions)}
              </SapBadge>
            </div>
          )}
          <div className="min-h-0 flex-1 overflow-auto">
            {diff.loading ? (
              <div className="p-3">
                <SapDiffSkeleton />
              </div>
            ) : diff.error ? (
              <div className="p-3">
                <SapAlert size="compact" title="Ошибка сравнения" tone="danger">
                  {diff.error}
                </SapAlert>
              </div>
            ) : parsed && parsed.files.length > 0 ? (
              <SapDiffCodeView
                expandContext={false}
                files={parsed.files.map((f) => ({
                  path: f.entry.path,
                  fileDiff: f.metadata,
                  object: f.entry.object ?? { type: objectType, name: objectName },
                }))}
                hiddenPaths={EMPTY_SET}
                layout="unified"
                lineNumbers
                onRendered={noop}
                requiredPaths={parsed.files.map((f) => f.entry.path)}
                wrap={false}
              />
            ) : !pair ? (
              <SapEmptyState compact title="Выберите две версии в ленте слева для сравнения." />
            ) : (
              <SapEmptyState compact title="Изменений между версиями нет" />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
