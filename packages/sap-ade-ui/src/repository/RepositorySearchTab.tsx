import {
  ArrowLeftIcon,
  ChevronRightIcon,
  CodeIcon,
  CopyIcon,
  DownloadIcon,
  FileDiffIcon,
  FolderOpenIcon,
  HistoryIcon,
  MessageSquarePlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldCheckIcon,
  Table2Icon,
} from "lucide-react";
import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  normalizeTableDocument,
  objectTypeCode,
  parseRepositoryQuery,
  type InspectorViewDocument,
  type TargetProfile,
} from "../core/models";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import { readSapWorkspaceSlice, useSapStore } from "../core/sapStore";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import {
  SapObjectActionMenu,
  type SapObjectActionGroup,
  type SapObjectActionItem,
} from "../core/ui/SapObjectActionMenu";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapInspectorTabSkeleton } from "../core/ui/SapSkeleton";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { isAtcCheckableObjectType, openAtcView } from "../atc/atcModel";
import { shouldRetryTableAsStructure } from "./ObjectDefinitionView";
import {
  emptyPackageBrowserState,
  loadPackageChildren,
  navigatePackageBreadcrumb,
  partitionPackageEntries,
  popPackageCrumb,
  pushPackageCrumb,
  type PackageBrowserState,
} from "./packageBrowserModel";
import { repositoryReference } from "./RepositoryReferenceBox";
import {
  canViewDefinition,
  entryFromObject,
  isClassObject,
  isPackageObject,
  isSourceObject,
  isStructureObject,
  isTableObject,
  repositoryPageSize,
  repositoryTypeOptions,
  type RepoEntry,
} from "./repositoryModel";

type Opt<T> = T | undefined;
const errorText = (cause: unknown, fb = "Поиск объектов SAP не выполнен.") =>
  cause instanceof Error && cause.message ? cause.message : fb;

export async function openRepositoryObjectSource(
  client: SapApiClient,
  workspaceId: string,
  entry: { readonly type: string; readonly name: string },
  nav: Pick<SapLaneNavigation, "openLocalFile">,
  signal?: AbortSignal,
  opts?: { readonly line?: Opt<number>; readonly profileId?: Opt<string | null> },
): Promise<void> {
  const objectType = objectTypeCode(entry.type),
    line = opts?.line,
    profileId = opts?.profileId ?? undefined;
  if (line !== undefined && !profileId) {
    try {
      const local = await client.request(
        "sap.openLocal",
        { workspaceId, object: { type: objectType, name: entry.name } },
        {
          ...(signal ? { signal } : {}),
          timeoutMs: 30_000,
          caller: { surface: "panel", contributionId: "sap", workspaceId },
        },
      );
      if (signal?.aborted) return;
      if (local?.path) {
        nav.openLocalFile(local.path, line);
        return;
      }
    } catch {
      if (signal?.aborted) return;
    }
  }
  const res = (await client.request(
    "sap.repository.openSource",
    {
      workspaceId,
      object: { type: objectType, name: entry.name },
      ...(profileId ? { profileId } : {}),
    },
    {
      ...(signal ? { signal } : {}),
      timeoutMs: 75_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  )) as { readonly path?: Opt<string>; readonly opened?: Opt<boolean> } | null;
  if (signal?.aborted) return;
  if (res?.path) {
    nav.openLocalFile(res.path, line);
    return;
  }
  if (res?.opened === false)
    throw new Error("Не удалось открыть исходный код объекта в редакторе.");
}

export async function openRepositoryObjectDiff(
  client: SapApiClient,
  workspaceId: string,
  entry: { readonly type: string; readonly name: string },
  nav: Pick<SapLaneNavigation, "openDiff">,
  signal?: AbortSignal,
): Promise<void> {
  const opened = await client.request(
    "sap.openDiff",
    { workspaceId, object: { type: objectTypeCode(entry.type), name: entry.name } },
    {
      ...(signal ? { signal } : {}),
      timeoutMs: 120_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  if (signal?.aborted) return;
  const payload = await loadDiffSnapshotPayload(
    client,
    workspaceId,
    { path: opened.path },
    signal ? { signal } : undefined,
  );
  if (signal?.aborted) return;
  if (!payload) throw new Error("Не удалось загрузить снимок Diff SAP.");
  nav.openDiff(payload);
}

export const structureDefinitionEntry = (entry: RepoEntry): RepoEntry => ({
  ...entry,
  type: "STRU",
});

export async function openRepositoryTableOrStructure(input: {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly entry: RepoEntry;
  readonly nav: Pick<SapLaneNavigation, "openTable">;
  readonly onOpenDefinition: (entry: RepoEntry) => void;
  readonly readProfileId?: Opt<string | null>;
  readonly signal?: Opt<AbortSignal>;
}): Promise<void> {
  const { client, workspaceId, entry, nav, onOpenDefinition, readProfileId, signal } = input;
  if (isStructureObject(entry)) {
    onOpenDefinition(structureDefinitionEntry(entry));
    return;
  }
  try {
    const res = await client.request(
      "sap.view.openTable",
      {
        workspaceId,
        name: entry.name,
        mode: "data",
        maxRows: 100,
        ...(readProfileId ? { profileId: readProfileId } : {}),
      },
      {
        ...(signal ? { signal } : {}),
        timeoutMs: 120_000,
        caller: { surface: "panel", contributionId: "repository", workspaceId },
      },
    );
    if (signal?.aborted) return;
    nav.openTable(
      res.document
        ? normalizeTableDocument(
            { ...res.document, ...(readProfileId ? { profileId: readProfileId } : {}) },
            res.viewId,
          )
        : { tableName: entry.name, ...(readProfileId ? { profileId: readProfileId } : {}) },
    );
  } catch (cause) {
    if (signal?.aborted) return;
    if (shouldRetryTableAsStructure(objectTypeCode(entry.type), cause)) {
      onOpenDefinition(structureDefinitionEntry(entry));
      return;
    }
    throw cause;
  }
}

export function resolveRepositoryDoubleClickAction(
  entry: RepoEntry,
): "package" | "source" | "table" | "definition" | null {
  if (isPackageObject(entry)) return "package";
  if (isSourceObject(entry)) return "source";
  if (isStructureObject(entry)) return "definition";
  if (isTableObject(entry)) return "table";
  return canViewDefinition(entry) ? "definition" : null;
}

export interface MenuActionHandlers {
  readonly openPackage?: Opt<(entry: RepoEntry) => void>;
  readonly openSource: (entry: RepoEntry) => void;
  readonly openDiff: (entry: RepoEntry) => void;
  readonly openHistory: (target: { readonly type: string; readonly name: string }) => void;
  readonly checkoutObject: (entry: RepoEntry) => void;
  readonly openInspector: (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => void;
  readonly openTable: (entry: RepoEntry) => void;
  readonly openAtc?: Opt<(entry: RepoEntry) => void>;
  readonly onChangePackage?: Opt<(entry: RepoEntry) => void>;
  readonly onOpen: (entry: RepoEntry) => void;
}

export function buildRepositoryMenuGroups(
  entry: RepoEntry,
  pendingAction: string,
  h: MenuActionHandlers,
  opts?: { readonly readOnlyOverride?: Opt<boolean> },
): readonly SapObjectActionGroup[] {
  const code = objectTypeCode(entry.type),
    disabled = Boolean(pendingAction),
    ro = opts?.readOnlyOverride === true;
  const openItems: SapObjectActionItem[] = [
    ...(isPackageObject(entry) && h.openPackage
      ? [
          {
            id: "open-package",
            label: "Открыть пакет",
            icon: FolderOpenIcon,
            disabled,
            onSelect: () => h.openPackage?.(entry),
          },
        ]
      : []),
    ...(isSourceObject(entry)
      ? [
          {
            id: "open-source",
            label: "Открыть код",
            icon: CodeIcon,
            disabled,
            onSelect: () => h.openSource(entry),
          },
        ]
      : []),
    ...(isTableObject(entry)
      ? [
          {
            id: "open-table",
            label: "Данные (SE16)",
            icon: Table2Icon,
            disabled,
            onSelect: () => h.openTable(entry),
          },
        ]
      : []),
    ...(canViewDefinition(entry)
      ? [
          {
            id: "open-definition",
            label: "Открыть описание",
            icon: SearchIcon,
            disabled,
            onSelect: () => h.onOpen(entry),
          },
        ]
      : []),
    ...(isClassObject(entry)
      ? [
          {
            id: "open-class",
            label: "Обзор класса",
            icon: CodeIcon,
            disabled,
            onSelect: () => h.openInspector(entry, "class"),
          },
        ]
      : []),
  ];
  const toolItems: SapObjectActionItem[] = [
    ...(isSourceObject(entry)
      ? [
          {
            id: "open-diff",
            label: "Diff с SAP",
            icon: FileDiffIcon,
            disabled,
            onSelect: () => h.openDiff(entry),
          },
          {
            id: "open-history",
            label: "История версий",
            icon: HistoryIcon,
            disabled,
            onSelect: () => h.openHistory({ type: code, name: entry.name }),
          },
        ]
      : []),
    ...(isAtcCheckableObjectType(code) && h.openAtc
      ? [
          {
            id: "open-atc",
            label: "Проверить ATC",
            icon: ShieldCheckIcon,
            disabled,
            onSelect: () => h.openAtc?.(entry),
          },
        ]
      : []),
    ...(!ro
      ? [
          {
            id: "checkout",
            label: "Выгрузить в worktree",
            icon: DownloadIcon,
            disabled,
            onSelect: () => h.checkoutObject(entry),
          },
        ]
      : []),
  ];
  return [
    ...(openItems.length ? [{ id: "open", label: "Открыть", items: openItems }] : []),
    ...(toolItems.length ? [{ id: "tools", label: "Инструменты", items: toolItems }] : []),
  ];
}

interface RowCallbacks {
  readonly selectedKey: string;
  readonly openMenuKey: string | null;
  readonly pendingAction: string;
  readonly copiedReference: string;
  readonly profile?: Opt<TargetProfile>;
  readonly readOnlyOverride?: Opt<boolean>;
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onDoubleClick: (entry: RepoEntry) => void;
  readonly onMenuOpenChange: (key: string | null) => void;
  readonly onOpenPackage: (entry: RepoEntry) => void;
  readonly onOpenSource: (entry: RepoEntry) => void;
  readonly onOpenDiff: (entry: RepoEntry) => void;
  readonly onOpenHistory: (target: { readonly type: string; readonly name: string }) => void;
  readonly onCheckout: (entry: RepoEntry) => void;
  readonly onOpenInspector: (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => void;
  readonly onOpenTable: (entry: RepoEntry) => void;
  readonly onOpenAtc?: Opt<(entry: RepoEntry) => void>;
  readonly onOpenDefinition: (entry: RepoEntry) => void;
  readonly onCopyReference: (ref: string) => void;
  readonly onInsertReference: (ref: string) => void;
}

function RepoRow({ entry, cb }: { entry: RepoEntry; cb: RowCallbacks }) {
  const key = `${entry.type}:${entry.name}`;
  const selected = cb.selectedKey === key;
  const ref = cb.profile ? repositoryReference(entry, cb.profile) : null;
  const groups = buildRepositoryMenuGroups(
    entry,
    cb.pendingAction,
    {
      openPackage: cb.onOpenPackage,
      openSource: cb.onOpenSource,
      openDiff: cb.onOpenDiff,
      openHistory: cb.onOpenHistory,
      checkoutObject: cb.onCheckout,
      openInspector: cb.onOpenInspector,
      openTable: cb.onOpenTable,
      openAtc: cb.onOpenAtc,
      onOpen: cb.onOpenDefinition,
    },
    { readOnlyOverride: cb.readOnlyOverride },
  );
  const allGroups: readonly SapObjectActionGroup[] = ref
    ? [
        ...groups,
        {
          id: "ref",
          label: "Ссылка",
          items: [
            {
              id: "copy-ref",
              label: cb.copiedReference === ref ? "Скопировано" : "Копировать ссылку",
              icon: CopyIcon,
              onSelect: () => cb.onCopyReference(ref),
            },
            {
              id: "chat-ref",
              label: "Вставить в чат",
              icon: MessageSquarePlusIcon,
              onSelect: () => cb.onInsertReference(ref),
            },
          ],
        },
      ]
    : groups;

  return (
    <div
      className={cn(
        "group flex min-w-0 items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-xs transition-colors",
        selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/45",
      )}
      data-slot="sap-repo-row"
      onClick={() => cb.onSelect(entry)}
      onDoubleClick={() => cb.onDoubleClick(entry)}
    >
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <SapObjectIcon type={isStructureObject(entry) ? "STRU" : entry.type} />
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="truncate font-mono font-medium">{entry.name}</span>
            {entry.packageName && (
              <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                {entry.packageName}
              </span>
            )}
          </div>
          {entry.description && (
            <p className="truncate text-2xs text-muted-foreground">{entry.description}</p>
          )}
        </div>
      </div>
      <div className="shrink-0" onClick={(e) => e.stopPropagation()}>
        <SapObjectActionMenu
          groups={allGroups}
          onOpenChange={(o) => cb.onMenuOpenChange(o ? key : null)}
          open={cb.openMenuKey === key}
          title={entry.name}
        />
      </div>
    </div>
  );
}

export interface PackageContentsViewProps extends RowCallbacks {
  readonly state: PackageBrowserState;
  readonly filter: string;
  readonly offset: number;
  readonly onFilterChange: (next: string) => void;
  readonly onOffsetChange: (next: number) => void;
  readonly onBack: () => void;
  readonly onExitToSearch: () => void;
  readonly onNavigateBreadcrumb: (index: number) => void;
  readonly onRefresh: () => void;
}

export function PackageContentsView(p: PackageContentsViewProps) {
  const part = useMemo(
    () => partitionPackageEntries(p.state.entries, p.filter),
    [p.filter, p.state.entries],
  );
  const page = part.all.slice(p.offset, p.offset + repositoryPageSize);
  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden"
      data-slot="sap-package-browser"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-1 text-xs">
          <SapButton onClick={p.onBack} size="xs" variant="ghost">
            <ArrowLeftIcon aria-hidden className="size-3.5" />
            Назад
          </SapButton>
          {p.state.path.map((c, i) => (
            <Fragment key={c.name}>
              {i > 0 && <ChevronRightIcon aria-hidden className="size-3 text-muted-foreground" />}
              <button
                className="cursor-pointer rounded px-1 font-mono font-medium hover:bg-accent/60"
                onClick={() => p.onNavigateBreadcrumb(i)}
                type="button"
              >
                {c.name}
              </button>
            </Fragment>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <SapIconButton
            disabled={p.state.pending}
            icon={RefreshCwIcon}
            label="Обновить пакет"
            onClick={p.onRefresh}
            size="icon-xs"
          />
          <SapButton onClick={p.onExitToSearch} size="xs" variant="ghost">
            К поиску
          </SapButton>
        </div>
      </div>
      <SapSearchInput
        aria-label="Фильтр пакета"
        className="h-7 text-xs"
        onChange={(e) => {
          p.onFilterChange(e.currentTarget.value);
          p.onOffsetChange(0);
        }}
        placeholder="Фильтр объектов в пакете…"
        size="compact"
        value={p.filter}
      />
      {p.state.error && (
        <SapAlert size="compact" title="Ошибка загрузки пакета" tone="danger">
          {p.state.error}
        </SapAlert>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border/40">
        {p.state.pending && !p.state.entries.length ? (
          <SapInspectorTabSkeleton count={5} />
        ) : !page.length ? (
          <SapEmptyState compact title="В пакете нет объектов" />
        ) : (
          page.map((entry) => <RepoRow cb={p} entry={entry} key={`${entry.type}:${entry.name}`} />)
        )}
      </div>
      {part.all.length > repositoryPageSize && (
        <div className="flex items-center justify-between text-2xs text-muted-foreground">
          <span>
            {p.offset + 1}–{Math.min(p.offset + repositoryPageSize, part.all.length)} из{" "}
            {part.all.length}
          </span>
          <div className="flex gap-1">
            <SapButton
              disabled={p.offset === 0}
              onClick={() => p.onOffsetChange(Math.max(0, p.offset - repositoryPageSize))}
              size="xs"
              variant="outline"
            >
              Назад
            </SapButton>
            <SapButton
              disabled={p.offset + repositoryPageSize >= part.all.length}
              onClick={() => p.onOffsetChange(p.offset + repositoryPageSize)}
              size="xs"
              variant="outline"
            >
              Далее
            </SapButton>
          </div>
        </div>
      )}
    </div>
  );
}

export interface RepositorySearchTabProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly initialQuery?: Opt<string>;
  readonly selectedKey?: Opt<string>;
  readonly profile?: Opt<TargetProfile>;
  readonly readProfileId?: Opt<string | null>;
  readonly onSelect?: Opt<(entry: RepoEntry) => void>;
  readonly onOpen: (entry: RepoEntry) => void;
}

export function RepositorySearchTab({
  workspaceId,
  client,
  nav,
  initialQuery = "",
  selectedKey = "",
  profile,
  readProfileId,
  onSelect,
  onOpen,
}: RepositorySearchTabProps) {
  const cached = readSapWorkspaceSlice(workspaceId)?.repositoryState?.search;
  const [query, setQuery] = useState(() => initialQuery || cached?.query || "");
  const [typeFilter, setTypeFilter] = useState(() => cached?.typeGroup || "all");
  const [page, setPage] = useState(0);
  const [searchState, setSearchState] = useState<{
    entries: readonly RepoEntry[];
    total: number;
    pending: boolean;
    error: string;
  }>({
    entries: (cached?.entries ?? []).map(entryFromObject),
    total: cached?.entries?.length ?? 0,
    pending: false,
    error: "",
  });
  const [pkgState, setPkgState] = useState<PackageBrowserState>(emptyPackageBrowserState);
  const [pkgFilter, setPkgFilter] = useState("");
  const [pkgOffset, setPkgOffset] = useState(0);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState("");
  const [copiedRef, setCopiedRef] = useState("");
  const banner = useScopedBanner(workspaceId);
  const delayed = useDelayedLoading(searchState.pending);
  const ctrlRef = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight search/package requests on unmount
  useEffect(
    () => () => {
      ctrlRef.current?.abort();
      ctrlRef.current = null;
    },
    [],
  );

  async function runSearch(nextQuery = query, nextType = typeFilter, nextPage = 0) {
    const parsed = parseRepositoryQuery(nextQuery);
    const q = parsed.query.trim();
    if (!q) return;
    ctrlRef.current?.abort();
    const ctrl = (ctrlRef.current = new AbortController());
    const effType = parsed.type || (nextType === "all" ? "" : nextType);
    setSearchState((s) => ({ ...s, pending: true, error: "" }));
    setPage(nextPage);
    try {
      const res = await client.request(
        "sap.repository.search",
        {
          workspaceId,
          query: q,
          ...(effType ? { type: effType } : {}),
          ...(readProfileId ? { profileId: readProfileId } : {}),
        },
        {
          signal: ctrl.signal,
          timeoutMs: 45_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (ctrl.signal.aborted) return;
      const raw = res?.entries ?? res?.items ?? [];
      const entries = (Array.isArray(raw) ? raw : []).map(entryFromObject).filter((e) => e.name);
      setSearchState({ entries, total: entries.length, pending: false, error: "" });
      useSapStore.getState().patchRepositoryState(workspaceId, {
        search: {
          query: nextQuery,
          typeGroup: nextType === "DDIC" ? "DDIC" : "",
          entries,
          limitReached: Boolean(res?.limitReached),
        },
      });
    } catch (cause) {
      if (!ctrl.signal.aborted)
        setSearchState((s) => ({ ...s, pending: false, error: errorText(cause) }));
    }
  }

  async function openPkg(
    name: string,
    desc = "",
    nextPath?: readonly { name: string; description: string }[],
  ) {
    ctrlRef.current?.abort();
    const ctrl = (ctrlRef.current = new AbortController());
    const path = nextPath ?? pushPackageCrumb(pkgState.path, { name, description: desc });
    setPkgState((s) => ({ ...s, path, pending: true, error: null }));
    setPkgFilter("");
    setPkgOffset(0);
    try {
      const res = await loadPackageChildren(client, workspaceId, name, ctrl.signal);
      if (!ctrl.signal.aborted)
        setPkgState({
          path,
          entries: res.entries,
          limitReached: res.limitReached,
          pending: false,
          error: null,
        });
    } catch (cause) {
      if (!ctrl.signal.aborted)
        setPkgState((s) => ({
          ...s,
          pending: false,
          error: errorText(cause, "Не удалось загрузить пакет."),
        }));
    }
  }

  const runAction = async (label: string, fn: () => Promise<void>) => {
    if (pendingAction) return;
    setPendingAction(label);
    banner.set("");
    try {
      await fn();
    } catch (cause) {
      banner.set(errorText(cause, "Действие не выполнено."));
    } finally {
      setPendingAction("");
    }
  };

  const cb: RowCallbacks = {
    selectedKey,
    openMenuKey,
    pendingAction,
    copiedReference: copiedRef,
    profile,
    readOnlyOverride: Boolean(readProfileId),
    onSelect: (e) => onSelect?.(e),
    onMenuOpenChange: setOpenMenuKey,
    onOpenPackage: (e) => void openPkg(e.name, e.description),
    onOpenSource: (e) =>
      void runAction(e.name, () =>
        openRepositoryObjectSource(
          client,
          workspaceId,
          e,
          nav,
          undefined,
          readProfileId ? { profileId: readProfileId } : undefined,
        ),
      ),
    onOpenDiff: (e) =>
      void runAction(e.name, () => openRepositoryObjectDiff(client, workspaceId, e, nav)),
    onOpenHistory: (t) => nav.openHistory(t),
    onCheckout: (e) =>
      void runAction(e.name, async () => {
        await client.request("sap.repository.checkout", {
          workspaceId,
          object: { type: objectTypeCode(e.type), name: e.name },
        });
        nav.notify?.({ title: "Выгружено", body: `${e.type} ${e.name}`, tone: "success" });
      }),
    onOpenInspector: (e, viewKind) =>
      nav.openInspector({
        viewKind,
        objectType: objectTypeCode(e.type),
        objectName: e.name,
        ...(readProfileId ? { profileId: readProfileId } : {}),
      }),
    onOpenTable: (e) =>
      void runAction(e.name, () =>
        openRepositoryTableOrStructure({
          client,
          workspaceId,
          entry: e,
          nav,
          onOpenDefinition: onOpen,
          readProfileId,
        }),
      ),
    onOpenAtc: (e) =>
      openAtcView(workspaceId, nav, {
        scopeKind: objectTypeCode(e.type) === "DEVC" ? "package" : "object",
        ...(objectTypeCode(e.type) === "DEVC"
          ? { packageName: e.name }
          : { objectType: objectTypeCode(e.type), objectName: e.name }),
      }),
    onOpenDefinition: onOpen,
    onDoubleClick: (e) => {
      const act = resolveRepositoryDoubleClickAction(e);
      if (act === "package") cb.onOpenPackage(e);
      else if (act === "source") cb.onOpenSource(e);
      else if (act === "table") cb.onOpenTable(e);
      else if (act === "definition") onOpen(e);
    },
    onCopyReference: (r) => {
      void copyToClipboard(r);
      setCopiedRef(r);
    },
    onInsertReference: (r) => nav.insertChatReference(r),
  };

  if (pkgState.path.length > 0) {
    const curPkg = pkgState.path.at(-1)!;
    return (
      <PackageContentsView
        {...cb}
        filter={pkgFilter}
        offset={pkgOffset}
        onBack={() => {
          const next = popPackageCrumb(pkgState.path);
          if (next.length) void openPkg(next.at(-1)!.name, next.at(-1)!.description, next);
          else setPkgState(emptyPackageBrowserState);
        }}
        onExitToSearch={() => setPkgState(emptyPackageBrowserState)}
        onFilterChange={setPkgFilter}
        onNavigateBreadcrumb={(idx) => {
          const next = navigatePackageBreadcrumb(pkgState.path, idx);
          if (next.length) void openPkg(next.at(-1)!.name, next.at(-1)!.description, next);
        }}
        onOffsetChange={setPkgOffset}
        onRefresh={() => void openPkg(curPkg.name, curPkg.description, pkgState.path)}
        state={pkgState}
      />
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-hidden"
      data-slot="sap-repository-search-tab"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1.5">
        <SapSearchInput
          aria-label="Поиск объектов SAP"
          className="h-7 text-xs"
          onChange={(e) => setQuery(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void runSearch(query, typeFilter, 0);
            }
          }}
          placeholder="Имя объекта (cl:, tb:, dt:)…"
          size="compact"
          value={query}
          wrapperClassName="min-w-40 flex-1"
        />
        <SapSelect
          ariaLabel="Тип объекта"
          className="w-36"
          onValueChange={(v) => {
            setTypeFilter(v);
            if (query.trim()) void runSearch(query, v, 0);
          }}
          options={repositoryTypeOptions}
          size="compact"
          value={typeFilter}
        />
        <SapButton
          disabled={searchState.pending || !query.trim()}
          onClick={() => void runSearch(query, typeFilter, 0)}
          pending={searchState.pending}
          size="compact"
          variant="default"
        >
          Найти
        </SapButton>
      </div>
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
      {searchState.error && (
        <SapAlert size="compact" title="Поиск не выполнен" tone="danger">
          {searchState.error}
        </SapAlert>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto divide-y divide-border/40">
        {delayed && !searchState.entries.length ? (
          <SapInspectorTabSkeleton count={5} />
        ) : !searchState.entries.length ? (
          <SapEmptyState
            compact
            description="Введите имя объекта или префикс (cl:, tb:, dt:, fm:)."
            icon={SearchIcon}
            title="Поиск по репозиторию SAP"
          />
        ) : (
          searchState.entries.map((e) => <RepoRow cb={cb} entry={e} key={`${e.type}:${e.name}`} />)
        )}
      </div>
      {searchState.total > repositoryPageSize && (
        <div className="flex items-center justify-between text-2xs text-muted-foreground">
          <SapBadge size="sm" variant="secondary">
            {searchState.total} объектов
          </SapBadge>
          <div className="flex gap-1">
            <SapButton
              disabled={page === 0 || searchState.pending}
              onClick={() => void runSearch(query, typeFilter, page - 1)}
              size="xs"
              variant="outline"
            >
              Назад
            </SapButton>
            <SapButton
              disabled={(page + 1) * repositoryPageSize >= searchState.total || searchState.pending}
              onClick={() => void runSearch(query, typeFilter, page + 1)}
              size="xs"
              variant="outline"
            >
              Далее
            </SapButton>
          </div>
        </div>
      )}
    </div>
  );
}
