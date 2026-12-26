import { Popover } from "@base-ui/react/popover";
import {
  ArrowLeftIcon,
  BoxesIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  CopyIcon,
  CopyPlusIcon,
  DownloadIcon,
  FileCode2Icon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderOpenIcon,
  GitCompareArrowsIcon,
  HistoryIcon,
  RefreshCwIcon,
  SearchCodeIcon,
  ShieldCheckIcon,
  TableIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { isAtcCheckableObjectType, openAtcView } from "../atc/atcModel";
import type { SapLaneNavigation } from "../core/laneContracts";
import {
  chipQuery,
  normalizeInspectorDocument,
  normalizeSapWarnings,
  normalizeTableDocument,
  normalizeUnitObjectType,
  objectTypeCode,
  parseRepositoryQuery,
  repositoryTypeChips,
  type Checkout,
  type InspectorViewDocument,
  type RepositoryTypeGroup,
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
import { SapPagination } from "../core/ui/SapPagination";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { useScopedBanner, useScopedRecord } from "../core/ui/useScopedBanner";
import { ChangePackageDialog, type ChangePackageTarget } from "../worktree/ChangePackageDialog";
import { shouldRetryTableAsStructure } from "./ObjectDefinitionView";
import { repositoryReference } from "./RepositoryReferenceBox";
import {
  emptyPackageBrowserState,
  loadPackageChildren,
  navigatePackageBreadcrumb,
  partitionPackageEntries,
  popPackageCrumb,
  pushPackageCrumb,
  type PackageBrowserState,
  type PackageChildrenResult,
  type PackageCrumb,
} from "./packageBrowserModel";
import {
  canViewDefinition,
  entryFromObject,
  isClassObject,
  isCustomerFunction,
  isDdicDefinitionObject,
  isDirectory,
  isPackageObject,
  isSourceObject,
  isStructureObject,
  isTableObject,
  isUnitObject,
  pageOffset,
  repositoryPageSize,
  repositoryTypeOptions,
  resolveRepositoryRowAction,
  type RepoEntry,
} from "./repositoryModel";

const quickChipValues = new Set(repositoryTypeChips.map((chip) => chip.value));

function RepositoryTypeMenu({
  type,
  typeGroup,
  onSelectType,
}: {
  readonly type: string;
  readonly typeGroup: "" | RepositoryTypeGroup;
  readonly onSelectType: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const isExtra = typeGroup === "" && type !== "all" && !quickChipValues.has(type);
  const label = isExtra
    ? `Тип объекта: ${repositoryTypeOptions.find((o) => o.value === type)?.label ?? type}`
    : "Другие типы объектов";
  return (
    <Popover.Root onOpenChange={setOpen} open={open}>
      <SapTooltip label={label}>
        <Popover.Trigger
          aria-label={label}
          className={cn(
            "inline-flex h-6 shrink-0 cursor-pointer select-none items-center justify-center rounded-md border border-transparent text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isExtra
              ? "gap-1 bg-secondary px-2 font-medium text-secondary-foreground hover:bg-secondary/90 active:bg-secondary/80 data-popup-open:bg-secondary/90"
              : "w-6 text-muted-foreground hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground",
          )}
          data-slot="sap-repository-type-trigger"
          title={label}
          type="button"
        >
          {isExtra ? <span className="font-mono">{type}</span> : null}
          <ChevronDownIcon aria-hidden className={isExtra ? "size-3 shrink-0" : "size-3.5"} />
        </Popover.Trigger>
      </SapTooltip>
      <Popover.Portal>
        <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
          <Popover.Popup
            aria-label="Типы объектов репозитория"
            className="dropdown-glass max-h-72 w-56 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-lg p-1 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none transition-[transform,opacity] duration-120 data-ending-style:scale-97 data-starting-style:scale-97 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
            data-slot="sap-repository-type-menu"
            role="menu"
          >
            <div className="flex flex-col gap-0.5">
              {repositoryTypeOptions.map((opt) => {
                const selected = typeGroup === "" && type === opt.value;
                return (
                  <button
                    aria-checked={selected}
                    className={cn(
                      "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "bg-accent font-medium text-accent-foreground"
                        : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                    key={opt.value}
                    onClick={() => {
                      setOpen(false);
                      onSelectType(opt.value);
                    }}
                    role="menuitemradio"
                    type="button"
                  >
                    <CheckIcon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", selected ? "opacity-100" : "opacity-0")}
                    />
                    <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                    {opt.value !== "all" ? (
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                        {opt.value}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

interface SearchState {
  readonly query: string;
  readonly type: string;
  readonly typeGroup: "" | RepositoryTypeGroup;
  readonly entries: readonly RepoEntry[];
  readonly limitReached: boolean;
  readonly pending: boolean;
  readonly error: string | null;
}

const emptySearch: SearchState = {
  query: "",
  type: "all",
  typeGroup: "",
  entries: [],
  limitReached: false,
  pending: false,
  error: null,
};

export interface RepositorySearchTabProps {
  readonly workspaceId: string;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly profile?: TargetProfile | undefined;
  readonly readProfileId?: string | null | undefined;
  readonly initialQuery: string;
  readonly selectedKey: string;
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onOpen: (entry: RepoEntry) => void;
}

const errorText = (cause: unknown, fallback = "Поиск объектов SAP не выполнен.") =>
  cause instanceof Error && cause.message ? cause.message : fallback;

async function searchObjects(
  client: SapApiClient,
  workspaceId: string,
  query: string,
  type: string,
  typeGroup: "" | RepositoryTypeGroup,
  signal: AbortSignal,
  profileId?: string | null,
) {
  const data = await client.request(
    "sap.repository.search",
    {
      workspaceId,
      query,
      ...(type !== "all" ? { type } : {}),
      ...(typeGroup ? { typeGroup } : {}),
      ...(profileId ? { profileId } : {}),
    },
    {
      signal,
      timeoutMs: 60_000,
      caller: { surface: "panel", contributionId: "repository", workspaceId },
    },
  );
  const raw = Array.isArray(data.entries)
    ? data.entries
    : Array.isArray(data.items)
      ? data.items
      : [];
  return {
    entries: raw.map(entryFromObject).filter((e) => e.name),
    limitReached: data.limitReached === true,
  };
}

export async function openRepositoryObjectSource(
  client: SapApiClient,
  workspaceId: string,
  entry: { readonly type: string; readonly name: string },
  nav: Pick<SapLaneNavigation, "openLocalFile">,
  signal?: AbortSignal,
  opts?: { readonly line?: number | undefined; readonly profileId?: string | null | undefined },
): Promise<void> {
  const objectType = objectTypeCode(entry.type);
  const line = opts?.line;
  const profileId = opts?.profileId ?? undefined;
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
  const result = (await client.request(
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
  )) as { readonly path?: string | undefined; readonly opened?: boolean | undefined } | null;
  if (signal?.aborted) return;
  if (result?.path) {
    nav.openLocalFile(result.path, line);
    return;
  }
  if (result?.opened === false)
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
  readonly readProfileId?: string | null | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<void> {
  const { client, workspaceId, entry, nav, onOpenDefinition, readProfileId, signal } = input;
  if (isStructureObject(entry)) {
    onOpenDefinition(structureDefinitionEntry(entry));
    return;
  }
  try {
    const result = await client.request(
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
      result.document
        ? normalizeTableDocument(
            { ...result.document, ...(readProfileId ? { profileId: readProfileId } : {}) },
            result.viewId,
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
  readonly openPackage?: ((entry: RepoEntry) => void) | undefined;
  readonly openSource: (entry: RepoEntry) => void;
  readonly openDiff: (entry: RepoEntry) => void;
  readonly openHistory: (target: { readonly type: string; readonly name: string }) => void;
  readonly checkoutObject: (entry: RepoEntry) => void;
  readonly openInspector: (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => void;
  readonly openTable: (entry: RepoEntry) => void;
  readonly openAtc?: ((entry: RepoEntry) => void) | undefined;
  readonly onChangePackage?: ((entry: RepoEntry) => void) | undefined;
  readonly onOpen: (entry: RepoEntry) => void;
}

export function buildRepositoryMenuGroups(
  entry: RepoEntry,
  pendingAction: string,
  handlers: MenuActionHandlers,
  opts?: { readonly readOnlyOverride?: boolean | undefined },
): readonly SapObjectActionGroup[] {
  const objectType = objectTypeCode(entry.type);
  const pkg = isPackageObject(entry);
  const source = isSourceObject(entry);
  const structure = isStructureObject(entry);
  const disabled = Boolean(pendingAction);
  const readOnly = opts?.readOnlyOverride === true;

  const packageItems: SapObjectActionItem[] =
    pkg && handlers.openPackage
      ? [
          {
            id: "package-contents",
            label: "Содержимое пакета",
            icon: FolderOpenIcon,
            disabled,
            onSelect: () => handlers.openPackage?.(entry),
          },
        ]
      : [];

  const codeItems: SapObjectActionItem[] = source
    ? [
        {
          id: "open-source",
          label: "Открыть код",
          icon: Code2Icon,
          disabled,
          onSelect: () => handlers.openSource(entry),
        },
        ...(readOnly
          ? []
          : [
              {
                id: "open-diff",
                label: "Diff SAP",
                icon: GitCompareArrowsIcon,
                disabled,
                onSelect: () => handlers.openDiff(entry),
              },
              {
                id: "open-history",
                label: "История версий",
                icon: HistoryIcon,
                disabled,
                onSelect: () => handlers.openHistory({ type: objectType, name: entry.name }),
              },
              {
                id: "checkout",
                label:
                  pendingAction === `checkout:${objectType}:${entry.name}`
                    ? "Добавляем…"
                    : "В worktree",
                icon: DownloadIcon,
                disabled,
                onSelect: () => handlers.checkoutObject(entry),
              },
            ]),
      ]
    : [];

  const inspectorItems: SapObjectActionItem[] = [];
  if (isClassObject(entry))
    inspectorItems.push({
      id: "class-overview",
      label: "Обзор класса",
      icon: BoxesIcon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "class"),
    });
  if (!isDirectory(entry))
    inspectorItems.push({
      id: "where-used",
      label: "Где используется",
      icon: SearchCodeIcon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "whereUsed"),
    });
  if (isUnitObject(entry))
    inspectorItems.push({
      id: "abap-unit",
      label: "ABAP Unit",
      icon: FlaskConicalIcon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "unit"),
    });
  if (handlers.openAtc && isAtcCheckableObjectType(objectType))
    inspectorItems.push({
      id: "atc-check",
      label: "Проверить ATC",
      icon: ShieldCheckIcon,
      disabled,
      onSelect: () => handlers.openAtc?.(entry),
    });
  if (isCustomerFunction(entry))
    inspectorItems.push({
      id: "fm-draft",
      label: "Черновик SE37",
      icon: FileCode2Icon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "fm"),
    });
  if (structure) {
    inspectorItems.push({
      id: "open-structure",
      label: "Открыть структуру",
      icon: FileTextIcon,
      disabled,
      onSelect: () => handlers.onOpen(structureDefinitionEntry(entry)),
    });
  } else {
    if (isTableObject(entry))
      inspectorItems.push({
        id: "open-table",
        label: "Данные таблицы",
        icon: TableIcon,
        disabled,
        onSelect: () => handlers.openTable(entry),
      });
    if (isDdicDefinitionObject(entry)) {
      inspectorItems.push({
        id: "definition",
        label: "Определение",
        icon: FileTextIcon,
        disabled,
        onSelect: () => handlers.onOpen(entry),
      });
    } else if (!pkg && !source) {
      inspectorItems.push({
        id: "definition-unsupported",
        label: "Определение недоступно",
        description: "Просмотр определения недоступен для этого типа объекта",
        icon: FileTextIcon,
        disabled: true,
        onSelect: () => {},
      });
    }
  }
  return [
    { id: "package", label: "Пакет", items: packageItems },
    { id: "code", label: "Код и worktree", items: codeItems },
    { id: "inspector", label: "Инспектор и DDIC", items: inspectorItems },
  ];
}

interface RowCallbacks {
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onDoubleClick: (entry: RepoEntry) => void;
  readonly onCopyReference: (reference: string) => void;
  readonly onInsertReference: (reference: string) => void;
  readonly onOpenPackage: (entry: RepoEntry) => void;
  readonly onOpenSource: (entry: RepoEntry) => void;
  readonly onOpenDiff: (entry: RepoEntry) => void;
  readonly onOpenHistory: (target: { readonly type: string; readonly name: string }) => void;
  readonly onCheckout: (entry: RepoEntry) => void;
  readonly onOpenInspector: (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => void;
  readonly onOpenTable: (entry: RepoEntry) => void;
  readonly onOpenAtc?: ((entry: RepoEntry) => void) | undefined;
  readonly onChangePackage?: ((entry: RepoEntry) => void) | undefined;
  readonly onOpenDefinition: (entry: RepoEntry) => void;
}

function SearchResultRow({
  entry,
  selected,
  menuOpen,
  pendingAction,
  profile,
  readOnlyOverride = false,
  copiedReference,
  onMenuOpenChange,
  cb,
}: {
  readonly entry: RepoEntry;
  readonly selected: boolean;
  readonly menuOpen: boolean;
  readonly pendingAction: string;
  readonly profile?: TargetProfile | undefined;
  readonly readOnlyOverride?: boolean | undefined;
  readonly copiedReference: string;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly cb: RowCallbacks;
}) {
  const objectType = objectTypeCode(entry.type);
  const pkg = isPackageObject(entry);
  const rowAction = resolveRepositoryRowAction(entry);
  const reference = profile ? repositoryReference(entry, profile) : null;
  const groups = buildRepositoryMenuGroups(
    entry,
    pendingAction,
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
    { readOnlyOverride },
  );

  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors",
        selected || menuOpen ? "bg-accent text-accent-foreground" : "hover:bg-accent/55",
      )}
      onContextMenu={(e) => {
        e.preventDefault();
        cb.onSelect(entry);
        onMenuOpenChange(true);
      }}
      onDoubleClick={() => cb.onDoubleClick(entry)}
    >
      <button
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => {
          cb.onSelect(entry);
          if (pkg) cb.onOpenPackage(entry);
        }}
        type="button"
      >
        <SapObjectIcon className="mt-0.5 size-4" type={entry.type} />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs leading-snug">
              {entry.name}
            </span>
            {pkg ? (
              <ChevronRightIcon
                aria-hidden
                className="size-3 shrink-0 text-muted-foreground/70 transition-transform group-hover:translate-x-0.5 group-hover:text-foreground"
              />
            ) : null}
          </span>
          {entry.description ? (
            <span className="min-w-0 truncate text-muted-foreground text-xs leading-snug">
              {entry.description}
            </span>
          ) : null}
        </span>
      </button>
      <div className="flex shrink-0 items-center gap-1">
        {rowAction === "package" ? (
          <SapIconButton
            disabled={Boolean(pendingAction)}
            icon={FolderOpenIcon}
            label="Содержимое пакета"
            onClick={(e) => {
              e.stopPropagation();
              cb.onOpenPackage(entry);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            pending={pendingAction === `package:${entry.name}`}
            size="icon-sm"
          />
        ) : rowAction === "code" ? (
          <SapButton
            aria-label="Открыть код"
            className="shrink-0"
            data-slot="sap-repo-row-action-code"
            disabled={Boolean(pendingAction)}
            onClick={(e) => {
              e.stopPropagation();
              cb.onOpenSource(entry);
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            pending={pendingAction === `source:${objectType}:${entry.name}`}
            size="xs"
            variant="outline"
          >
            Код
          </SapButton>
        ) : rowAction === "definition" ? (
          <SapButton
            aria-label="Открыть определение"
            className="shrink-0"
            data-slot="sap-repo-row-action-definition"
            disabled={Boolean(pendingAction)}
            onClick={(e) => {
              e.stopPropagation();
              cb.onOpenDefinition(
                isStructureObject(entry) ? structureDefinitionEntry(entry) : entry,
              );
            }}
            onDoubleClick={(e) => e.stopPropagation()}
            size="xs"
            variant="outline"
          >
            Определение
          </SapButton>
        ) : null}
        <SapObjectActionMenu
          footerSlot={
            reference ? (
              <div className="flex flex-col gap-1.5">
                <div className="flex min-w-0 items-center justify-between gap-2">
                  <span className="shrink-0 font-medium text-muted-foreground text-xs">
                    Ссылка для чата
                  </span>
                  <span className="min-w-0 truncate font-mono text-3xs text-muted-foreground">
                    {reference}
                  </span>
                </div>
                <div className="flex items-center gap-1">
                  <SapButton
                    className="flex-1"
                    onClick={() => cb.onCopyReference(reference)}
                    size="xs"
                    variant="ghost"
                  >
                    {copiedReference === reference ? (
                      <CheckIcon aria-hidden />
                    ) : (
                      <CopyIcon aria-hidden />
                    )}
                    {copiedReference === reference ? "Скопировано" : "Копировать ссылку"}
                  </SapButton>
                  <SapButton
                    className="flex-1"
                    onClick={() => {
                      cb.onInsertReference(reference);
                      onMenuOpenChange(false);
                    }}
                    size="xs"
                    variant="outline"
                  >
                    <CopyPlusIcon aria-hidden />
                    Вставить в чат
                  </SapButton>
                </div>
              </div>
            ) : undefined
          }
          groups={groups}
          metadata={[
            { label: "Пакет", value: entry.packageName, mono: true },
            { label: "Тип", value: objectType, mono: true },
            { label: "Описание", value: entry.description },
          ]}
          objectType={objectType}
          onChangePackage={
            !readOnlyOverride && cb.onChangePackage ? () => cb.onChangePackage?.(entry) : undefined
          }
          onOpenChange={(next) => {
            if (next) cb.onSelect(entry);
            onMenuOpenChange(next);
          }}
          open={menuOpen}
          subtitle={entry.description || undefined}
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
  readonly selectedKey: string;
  readonly openMenuKey: string | null;
  readonly pendingAction: string;
  readonly profile?: TargetProfile | undefined;
  readonly readOnlyOverride?: boolean | undefined;
  readonly copiedReference: string;
  readonly onFilterChange: (value: string) => void;
  readonly onOffsetChange: (nextOffset: number) => void;
  readonly onBack: () => void;
  readonly onExitToSearch: () => void;
  readonly onNavigateBreadcrumb: (index: number) => void;
  readonly onRefresh: () => void;
  readonly onMenuOpenChange: (key: string | null) => void;
}

export function PackageContentsView(props: PackageContentsViewProps) {
  const {
    state,
    filter,
    offset,
    selectedKey,
    openMenuKey,
    pendingAction,
    profile,
    readOnlyOverride = false,
    copiedReference,
  } = props;
  const currentCrumb = state.path.at(-1);
  const partitioned = partitionPackageEntries(state.entries, filter);
  const safeOffset = offset < partitioned.all.length ? offset : 0;
  const page = partitioned.all.slice(safeOffset, safeOffset + repositoryPageSize);
  const showSections = partitioned.subpackages.length > 0 && partitioned.objects.length > 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-slot="sap-package-browser">
      <div
        className="flex shrink-0 flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-muted/25 px-2 py-1.5"
        data-slot="sap-package-breadcrumbs"
      >
        <SapIconButton
          icon={ArrowLeftIcon}
          label={state.path.length > 1 ? "На уровень выше" : "К результатам поиска"}
          onClick={props.onBack}
          size="icon-sm"
        />
        <nav
          aria-label="Путь пакета"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-2xs"
        >
          <SapTooltip label="Вернуться к результатам поиска">
            <button
              className="cursor-pointer rounded px-1.5 py-0.5 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={props.onExitToSearch}
              type="button"
            >
              Результаты поиска
            </button>
          </SapTooltip>
          {state.path.map((crumb, index) => (
            <span className="flex min-w-0 items-center gap-1" key={crumb.name}>
              <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/60" />
              {index === state.path.length - 1 ? (
                <span className="inline-flex min-w-0 items-center gap-1 font-medium font-mono text-foreground">
                  <SapObjectIcon className="size-3.5" type="DEVC" />
                  <span className="max-w-44 truncate">{crumb.name}</span>
                </span>
              ) : (
                <SapTooltip label={crumb.description || crumb.name}>
                  <button
                    className="max-w-36 cursor-pointer truncate rounded px-1 py-0.5 font-mono text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    onClick={() => props.onNavigateBreadcrumb(index)}
                    type="button"
                  >
                    {crumb.name}
                  </button>
                </SapTooltip>
              )}
            </span>
          ))}
        </nav>
        <div className="flex shrink-0 items-center gap-1">
          {!state.pending && !state.error ? (
            <SapBadge className="tabular-nums" size="sm" variant="outline">
              {state.entries.length}
            </SapBadge>
          ) : null}
          <SapIconButton
            disabled={state.pending}
            icon={RefreshCwIcon}
            label="Обновить содержимое пакета"
            onClick={props.onRefresh}
            pending={state.pending}
            size="icon-sm"
          />
        </div>
      </div>
      {currentCrumb?.description ? (
        <p className="shrink-0 truncate px-1 text-2xs text-muted-foreground">
          {currentCrumb.description}
        </p>
      ) : null}
      {!state.pending && !state.error && state.entries.length > 0 ? (
        <div className="flex shrink-0 items-center gap-2">
          <SapSearchInput
            aria-label="Фильтр объектов пакета"
            className="h-7 min-w-0 flex-1 rounded-md text-xs"
            onChange={(e) => {
              props.onFilterChange(e.currentTarget.value);
              props.onOffsetChange(0);
            }}
            placeholder="Фильтр в пакете…"
            size="compact"
            value={filter}
          />
          <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
            {partitioned.subpackages.length > 0 ? `DEVC ${partitioned.subpackages.length} · ` : ""}
            {partitioned.objects.length}
          </span>
        </div>
      ) : null}
      {state.error ? (
        <SapAlert
          action={
            <SapButton
              disabled={state.pending}
              onClick={props.onRefresh}
              pending={state.pending}
              pendingLabel="Повторяем…"
              size="xs"
              variant="outline"
            >
              Повторить
            </SapButton>
          }
          size="compact"
          title="Не удалось загрузить пакет"
          tone="danger"
        >
          {state.error}
        </SapAlert>
      ) : null}
      {state.pending ? <SapTreeListSkeleton label="Загружаем содержимое пакета" /> : null}
      {!state.pending && !state.error && state.entries.length === 0 ? (
        <SapEmptyState compact title="Пакет пуст" />
      ) : null}
      {!state.pending &&
      !state.error &&
      state.entries.length > 0 &&
      partitioned.all.length === 0 ? (
        <SapEmptyState compact title="Нет совпадений в пакете" />
      ) : null}
      {!state.pending && !state.error && page.length > 0 ? (
        <div
          className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5"
          data-slot="sap-package-contents-list"
        >
          <div className="flex min-w-0 flex-col divide-y divide-border/35">
            {page.map((entry, idx) => {
              const key = `${entry.type}:${entry.name}`;
              const isPkg = isPackageObject(entry);
              const prevIsPkg = idx > 0 ? isPackageObject(page[idx - 1]) : null;
              const sectionLabel = showSections
                ? isPkg && prevIsPkg !== true
                  ? `Подпакеты (${partitioned.subpackages.length})`
                  : !isPkg && prevIsPkg !== false
                    ? `Объекты (${partitioned.objects.length})`
                    : null
                : null;
              return (
                <div className="py-0.5 first:pt-0 last:pb-0" key={key}>
                  {sectionLabel ? (
                    <div className="flex items-center gap-2 px-2 pt-1.5 pb-1 font-medium text-muted-foreground text-xs first:pt-0.5">
                      <span className="shrink-0">{sectionLabel}</span>
                      <span aria-hidden className="h-px flex-1 bg-border/50" />
                    </div>
                  ) : null}
                  <SearchResultRow
                    cb={props}
                    copiedReference={copiedReference}
                    entry={entry}
                    menuOpen={openMenuKey === key}
                    onMenuOpenChange={(next) => props.onMenuOpenChange(next ? key : null)}
                    pendingAction={pendingAction}
                    {...(profile ? { profile } : {})}
                    readOnlyOverride={readOnlyOverride}
                    selected={selectedKey === key}
                  />
                </div>
              );
            })}
          </div>
          {partitioned.all.length > repositoryPageSize ? (
            <SapPagination
              className="mt-2"
              onPageChange={(next) => props.onOffsetChange(pageOffset(next, repositoryPageSize))}
              page={Math.floor(safeOffset / repositoryPageSize)}
              pageCount={Math.ceil(partitioned.all.length / repositoryPageSize)}
              pageSize={repositoryPageSize}
              total={partitioned.all.length}
            />
          ) : null}
          {state.limitReached ? (
            <p className="mt-2 text-muted-foreground text-xs">Достигнут лимит выдачи пакета.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function RepositorySearchTab({
  workspaceId,
  client,
  nav,
  profile,
  readProfileId,
  initialQuery,
  selectedKey,
  onSelect,
  onOpen,
}: RepositorySearchTabProps) {
  const isReadOnlyOverride = Boolean(readProfileId);
  const cached = readSapWorkspaceSlice(workspaceId)?.repositoryState.search;
  const useCache =
    Boolean(cached) && (!initialQuery.trim() || initialQuery.trim() === cached?.query);
  const [mask, setMask] = useState(() => (useCache ? (cached?.mask ?? "") : initialQuery));
  const [type, setType] = useState(() => (useCache ? (cached?.type ?? "all") : "all"));
  const [typeGroup, setTypeGroup] = useState<"" | RepositoryTypeGroup>(() =>
    useCache ? (cached?.typeGroup ?? "") : "",
  );
  const [search, setSearch] = useState<SearchState>(() =>
    useCache && cached
      ? {
          query: cached.query,
          type: cached.type,
          typeGroup: cached.typeGroup,
          entries: cached.entries.map(entryFromObject),
          limitReached: cached.limitReached,
          pending: false,
          error: null,
        }
      : { ...emptySearch, pending: initialQuery.trim() !== "" },
  );
  const [offset, setOffset] = useState(() => (useCache ? (cached?.offset ?? 0) : 0));
  const showDelayedSearchSkeleton = useDelayedLoading(search.pending);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState("");
  const actionErrorBanner = useScopedBanner(workspaceId);
  const checkoutBanner = useScopedRecord<{
    readonly objectName: string;
    readonly outcome: Checkout;
  }>(workspaceId);
  const [copiedReference, setCopiedReference] = useState("");
  const [packageView, setPackageView] = useState<PackageBrowserState>(emptyPackageBrowserState);
  const [packageFilter, setPackageFilter] = useState("");
  const [packageOffset, setPackageOffset] = useState(0);
  const [changePackageTarget, setChangePackageTarget] = useState<ChangePackageTarget | null>(null);
  const packageCacheRef = useRef(new Map<string, PackageChildrenResult>());
  const controllers = useRef(new Map<string, AbortController>());

  const persistSearch = (
    patch: Parameters<ReturnType<typeof useSapStore.getState>["patchRepositoryState"]>[1]["search"],
  ) => {
    if (patch) useSapStore.getState().patchRepositoryState(workspaceId, { search: patch });
  };
  const track = (key: string) => {
    const c = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, c);
    return c;
  };
  const release = (key: string, c: AbortController) => {
    if (controllers.current.get(key) === c) controllers.current.delete(key);
  };

  async function runAction(key: string, task: (signal: AbortSignal) => Promise<void>) {
    if (pendingAction || controllers.current.has("action")) return;
    const c = track("action");
    setPendingAction(key);
    actionErrorBanner.set("");
    try {
      await task(c.signal);
    } catch (cause) {
      if (!c.signal.aborted) {
        const message = errorText(cause, "Не удалось выполнить действие с объектом SAP.");
        if (nav.notify)
          nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
        else actionErrorBanner.set(message);
      }
    } finally {
      release("action", c);
      if (!c.signal.aborted) setPendingAction("");
    }
  }

  const openSource = (entry: RepoEntry) =>
    void runAction(`source:${objectTypeCode(entry.type)}:${entry.name}`, (signal) =>
      openRepositoryObjectSource(client, workspaceId, entry, nav, signal, {
        profileId: readProfileId,
      }),
    );
  const checkoutObject = (entry: RepoEntry) =>
    void runAction(`checkout:${objectTypeCode(entry.type)}:${entry.name}`, async (signal) => {
      checkoutBanner.set(null);
      const outcome = await client.request(
        "sap.repository.checkout",
        { workspaceId, object: { type: objectTypeCode(entry.type), name: entry.name } },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (!signal.aborted) checkoutBanner.set({ objectName: entry.name, outcome });
    });
  const openDiff = (entry: RepoEntry) =>
    void runAction(`diff:${objectTypeCode(entry.type)}:${entry.name}`, (signal) =>
      openRepositoryObjectDiff(client, workspaceId, entry, nav, signal),
    );
  const openTable = (entry: RepoEntry) => {
    if (isStructureObject(entry)) {
      onOpen(structureDefinitionEntry(entry));
      return;
    }
    void runAction(`table:${objectTypeCode(entry.type)}:${entry.name}`, (signal) =>
      openRepositoryTableOrStructure({
        client,
        workspaceId,
        entry,
        nav,
        onOpenDefinition: onOpen,
        readProfileId,
        signal,
      }),
    );
  };
  const openInspector = (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => {
    const objectType = objectTypeCode(entry.type);
    const resolvedType = viewKind === "unit" ? normalizeUnitObjectType(objectType) : objectType;
    void runAction(`inspector:${viewKind}:${objectType}:${entry.name}`, async (signal) => {
      const result = await client.request(
        "sap.view.openInspector",
        { workspaceId, kind: viewKind, name: entry.name, objectType: resolvedType },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      nav.openInspector(
        result.document
          ? normalizeInspectorDocument(result.document, result.viewId)
          : {
              viewKind,
              objectType: resolvedType,
              objectName: entry.name,
              ...(viewKind === "fm" ? { functionName: entry.name } : {}),
            },
      );
    });
  };
  const openAtc = (entry: RepoEntry) => {
    const objectType = objectTypeCode(entry.type);
    if (!isAtcCheckableObjectType(objectType)) return;
    openAtcView(
      workspaceId,
      nav,
      objectType === "DEVC"
        ? {
            scopeKind: "package",
            packageName: entry.name,
            ...(readProfileId ? { profileId: readProfileId } : {}),
          }
        : {
            scopeKind: "object",
            objectType,
            objectName: entry.name,
            ...(readProfileId ? { profileId: readProfileId } : {}),
          },
    );
  };

  const loadPackagePath = async (
    nextPath: readonly PackageCrumb[],
    opts?: { readonly force?: boolean },
  ) => {
    setPackageFilter("");
    setPackageOffset(0);
    setOpenMenuKey(null);
    if (nextPath.length === 0) {
      controllers.current.get("package")?.abort();
      controllers.current.delete("package");
      setPackageView(emptyPackageBrowserState);
      return;
    }
    const target = nextPath.at(-1)!;
    const cacheKey = target.name.toUpperCase();
    const cachedPkg = !opts?.force ? packageCacheRef.current.get(cacheKey) : undefined;
    if (cachedPkg) {
      controllers.current.get("package")?.abort();
      controllers.current.delete("package");
      setPackageView({
        path: nextPath,
        entries: cachedPkg.entries,
        limitReached: cachedPkg.limitReached,
        pending: false,
        error: null,
      });
      return;
    }
    const c = track("package");
    setPackageView({
      path: nextPath,
      entries: [],
      limitReached: false,
      pending: true,
      error: null,
    });
    try {
      const data = await loadPackageChildren(client, workspaceId, target.name, c.signal);
      if (c.signal.aborted) return;
      packageCacheRef.current.set(cacheKey, data);
      setPackageView({
        path: nextPath,
        entries: data.entries,
        limitReached: data.limitReached,
        pending: false,
        error: null,
      });
    } catch (cause) {
      if (!c.signal.aborted)
        setPackageView({
          path: nextPath,
          entries: [],
          limitReached: false,
          pending: false,
          error: errorText(cause, "Не удалось загрузить содержимое пакета."),
        });
    } finally {
      release("package", c);
    }
  };

  const openPackage = (entry: RepoEntry) => {
    if (!isPackageObject(entry)) return;
    const nextPath = pushPackageCrumb(packageView.path, entry);
    if (nextPath !== packageView.path || packageView.error) void loadPackagePath(nextPath);
  };

  const handleRowDoubleClick = (entry: RepoEntry) => {
    onSelect(entry);
    const action = resolveRepositoryDoubleClickAction(entry);
    if (action === "package") openPackage(entry);
    else if (action === "source") openSource(entry);
    else if (action === "table") openTable(entry);
    else if (action === "definition")
      onOpen(isStructureObject(entry) ? structureDefinitionEntry(entry) : entry);
  };

  async function run(
    raw: string,
    nextType = type,
    nextGroup: "" | RepositoryTypeGroup = typeGroup,
    usePrefix = true,
  ) {
    const parsed = parseRepositoryQuery(raw);
    const effectiveQuery = (usePrefix ? parsed.query : parsed.query || raw.trim()).trim();
    if (!effectiveQuery) return;
    const effectiveType = parsed.prefix && usePrefix ? parsed.type : nextType;
    const effectiveGroup: "" | RepositoryTypeGroup =
      parsed.prefix && usePrefix ? (parsed.typeGroup ?? "") : nextGroup;
    if (parsed.prefix && usePrefix) {
      setType(effectiveType);
      setTypeGroup(effectiveGroup);
    }
    const c = track("search");
    controllers.current.get("package")?.abort();
    controllers.current.delete("package");
    setPackageView(emptyPackageBrowserState);
    setPackageFilter("");
    setPackageOffset(0);
    setSearch({
      query: effectiveQuery,
      type: effectiveType,
      typeGroup: effectiveGroup,
      entries: [],
      limitReached: false,
      pending: true,
      error: null,
    });
    setOffset(0);
    setOpenMenuKey(null);
    persistSearch({
      mask: raw,
      type: effectiveType,
      typeGroup: effectiveGroup,
      query: effectiveQuery,
      offset: 0,
    });
    try {
      const data = await searchObjects(
        client,
        workspaceId,
        effectiveQuery,
        effectiveType,
        effectiveGroup,
        c.signal,
        readProfileId,
      );
      if (c.signal.aborted) return;
      setSearch({
        query: effectiveQuery,
        type: effectiveType,
        typeGroup: effectiveGroup,
        entries: data.entries,
        limitReached: data.limitReached,
        pending: false,
        error: null,
      });
      persistSearch({
        mask: raw,
        type: effectiveType,
        typeGroup: effectiveGroup,
        query: effectiveQuery,
        entries: data.entries,
        limitReached: data.limitReached,
        offset: 0,
      });
    } catch (cause) {
      if (!c.signal.aborted)
        setSearch({
          query: effectiveQuery,
          type: effectiveType,
          typeGroup: effectiveGroup,
          entries: [],
          limitReached: false,
          pending: false,
          error: errorText(cause),
        });
    } finally {
      release("search", c);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs initial repository search requested by navigation
  useEffect(() => {
    if (!initialQuery.trim()) return;
    const parsed = parseRepositoryQuery(initialQuery);
    const q = parsed.query.trim();
    if (!q) return;
    const existing = useSapStore.getState().byWorkspaceId[workspaceId]?.repositoryState.search;
    if (
      existing &&
      existing.query === q &&
      existing.type === parsed.type &&
      existing.typeGroup === (parsed.typeGroup ?? "") &&
      existing.entries.length > 0
    )
      return;
    const effectiveGroup: "" | RepositoryTypeGroup = parsed.typeGroup ?? "";
    const c = new AbortController();
    controllers.current.get("search")?.abort();
    controllers.current.set("search", c);
    void searchObjects(client, workspaceId, q, parsed.type, effectiveGroup, c.signal, readProfileId)
      .then((data) => {
        if (c.signal.aborted) return;
        setType(parsed.type);
        setTypeGroup(effectiveGroup);
        setMask(q);
        setSearch({
          query: q,
          type: parsed.type,
          typeGroup: effectiveGroup,
          entries: data.entries,
          limitReached: data.limitReached,
          pending: false,
          error: null,
        });
        useSapStore.getState().patchRepositoryState(workspaceId, {
          search: {
            mask: q,
            type: parsed.type,
            typeGroup: effectiveGroup,
            query: q,
            entries: data.entries,
            limitReached: data.limitReached,
            offset: 0,
          },
        });
      })
      .catch((cause: unknown) => {
        if (!c.signal.aborted)
          setSearch({
            query: q,
            type: parsed.type,
            typeGroup: effectiveGroup,
            entries: [],
            limitReached: false,
            pending: false,
            error: errorText(cause),
          });
      })
      .finally(() => {
        if (controllers.current.get("search") === c) controllers.current.delete("search");
      });
    return () => {
      c.abort();
      if (controllers.current.get("search") === c) controllers.current.delete("search");
    };
  }, [client, workspaceId, initialQuery, readProfileId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight repository requests on unmount
  useEffect(
    () => () => {
      for (const c of controllers.current.values()) c.abort();
      controllers.current.clear();
    },
    [],
  );

  const rowCallbacks: RowCallbacks = {
    onSelect,
    onDoubleClick: handleRowDoubleClick,
    onCopyReference: (ref) =>
      void copyToClipboard(ref).then((ok) => setCopiedReference(ok ? ref : "")),
    onInsertReference: (ref) => nav.insertChatReference(ref),
    onOpenPackage: openPackage,
    onOpenSource: openSource,
    onOpenDiff: openDiff,
    onOpenHistory: (t) => nav.openHistory(t),
    onCheckout: checkoutObject,
    onOpenInspector: openInspector,
    onOpenTable: openTable,
    onOpenAtc: openAtc,
    onOpenDefinition: onOpen,
    onChangePackage: (e) =>
      setChangePackageTarget({
        objectType: objectTypeCode(e.type),
        objectName: e.name,
        currentPackage: e.packageName,
      }),
  };

  const page = search.entries.slice(offset, offset + repositoryPageSize);
  const checkout = checkoutBanner.value;
  const warnings = checkout ? normalizeSapWarnings(checkout.outcome.warnings) : [];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(mask);
        }}
      >
        <SapSearchInput
          aria-label="Имя или маска"
          className="h-8 min-w-0 flex-1 rounded-md text-xs sm:h-8"
          maxLength={60}
          onChange={(e) => {
            setMask(e.currentTarget.value);
            persistSearch({ mask: e.currentTarget.value });
          }}
          placeholder="Имя или маска, например cl:zcl_order"
          value={mask}
        />
        <SapButton
          disabled={!mask.trim() || search.pending}
          pending={search.pending}
          pendingLabel="Ищем…"
          size="default"
          type="submit"
          variant="default"
        >
          Найти
        </SapButton>
      </form>
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {repositoryTypeChips.map((chip) => {
          const active =
            chip.value === "DDIC"
              ? typeGroup === "DDIC"
              : chip.value === "all"
                ? type === "all" && typeGroup === ""
                : type === chip.value && typeGroup === "";
          return (
            <SapButton
              key={chip.value}
              onClick={() => {
                const next = chipQuery(chip.value, mask);
                setType(next.type);
                setTypeGroup(next.typeGroup ?? "");
                setOffset(0);
                persistSearch({ type: next.type, typeGroup: next.typeGroup ?? "", offset: 0 });
                if (mask.trim()) void run(mask, next.type, next.typeGroup ?? "", false);
              }}
              size="xs"
              variant={active ? "secondary" : "ghost"}
            >
              {chip.label}
            </SapButton>
          );
        })}
        <RepositoryTypeMenu
          onSelectType={(val) => {
            setType(val);
            setTypeGroup("");
            setOffset(0);
            persistSearch({ type: val, typeGroup: "", offset: 0 });
            if (mask.trim()) void run(mask, val, "", false);
          }}
          type={type}
          typeGroup={typeGroup}
        />
      </div>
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
      {packageView.path.length > 0 ? (
        <PackageContentsView
          {...rowCallbacks}
          copiedReference={copiedReference}
          filter={packageFilter}
          offset={packageOffset}
          onBack={() => void loadPackagePath(popPackageCrumb(packageView.path))}
          onExitToSearch={() => void loadPackagePath([])}
          onFilterChange={setPackageFilter}
          onMenuOpenChange={setOpenMenuKey}
          onNavigateBreadcrumb={(i) =>
            void loadPackagePath(navigatePackageBreadcrumb(packageView.path, i))
          }
          onOffsetChange={setPackageOffset}
          onRefresh={() => void loadPackagePath(packageView.path, { force: true })}
          openMenuKey={openMenuKey}
          pendingAction={pendingAction}
          {...(profile ? { profile } : {})}
          readOnlyOverride={isReadOnlyOverride}
          selectedKey={selectedKey}
          state={packageView}
        />
      ) : (
        <>
          {search.error ? (
            <SapAlert
              action={
                <SapButton
                  disabled={search.pending}
                  onClick={() => void run(search.query)}
                  pending={search.pending}
                  pendingLabel="Повторяем…"
                  size="xs"
                  variant="outline"
                >
                  Повторить
                </SapButton>
              }
              size="compact"
              title="Поиск не выполнен"
              tone="danger"
            >
              {search.error}
            </SapAlert>
          ) : null}
          {(search.pending && page.length === 0) ||
          (showDelayedSearchSkeleton && page.length > 0) ? (
            <SapTreeListSkeleton count={page.length > 0 ? 4 : 6} label="Ищем объекты SAP" />
          ) : null}
          {!search.pending && search.entries.length === 0 && search.query && !search.error ? (
            <SapEmptyState compact title="Нет совпадений" />
          ) : null}
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
            <div className="flex min-w-0 flex-col divide-y divide-border/35">
              {page.map((entry) => {
                const key = `${entry.type}:${entry.name}`;
                return (
                  <div className="py-0.5 first:pt-0 last:pb-0" key={key}>
                    <SearchResultRow
                      cb={rowCallbacks}
                      copiedReference={copiedReference}
                      entry={entry}
                      menuOpen={openMenuKey === key}
                      onMenuOpenChange={(next) => setOpenMenuKey(next ? key : null)}
                      pendingAction={pendingAction}
                      {...(profile ? { profile } : {})}
                      readOnlyOverride={isReadOnlyOverride}
                      selected={selectedKey === key}
                    />
                  </div>
                );
              })}
            </div>
            {search.entries.length > repositoryPageSize ? (
              <SapPagination
                className="mt-2"
                onPageChange={(next) => {
                  const nextOffset = pageOffset(next, repositoryPageSize);
                  setOffset(nextOffset);
                  persistSearch({ offset: nextOffset });
                }}
                page={Math.floor(offset / repositoryPageSize)}
                pageCount={Math.ceil(search.entries.length / repositoryPageSize)}
                pageSize={repositoryPageSize}
                total={search.entries.length}
              />
            ) : null}
            {search.limitReached ? (
              <p className="mt-2 text-muted-foreground text-xs">
                Достигнут лимит выдачи. Уточните маску или тип объекта.
              </p>
            ) : null}
          </div>
        </>
      )}
      <ChangePackageDialog
        client={client}
        onChanged={() => {
          if (packageView.path.length > 0) void loadPackagePath(packageView.path, { force: true });
          else if (search.query) void run(search.query);
        }}
        onOpenChange={(open) => {
          if (!open) setChangePackageTarget(null);
        }}
        open={changePackageTarget !== null}
        profileId={readProfileId ?? undefined}
        target={changePackageTarget}
        workspaceId={workspaceId}
      />
    </div>
  );
}
