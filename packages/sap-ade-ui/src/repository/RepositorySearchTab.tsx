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
import { useScopedBanner, useScopedRecord } from "../core/ui/useScopedBanner";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSearchInput } from "../core/ui/SapInput";
import {
  SapObjectActionMenu,
  type SapObjectActionGroup,
  type SapObjectActionItem,
  type SapObjectActionMetadataItem,
} from "../core/ui/SapObjectActionMenu";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { SapPagination } from "../core/ui/SapPagination";
import { SapTreeListSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { ChangePackageDialog, type ChangePackageTarget } from "../worktree/ChangePackageDialog";
import { cn } from "../core/ui/cn";
import { copyToClipboard } from "../core/ui/fileActions";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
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
import { shouldRetryTableAsStructure } from "./ObjectDefinitionView";
import { repositoryReference } from "./RepositoryReferenceBox";
import {
  canViewDefinition,
  entryFromObject,
  isClassObject,
  isCustomerFunction,
  isDirectory,
  isPackageObject,
  isSourceObject,
  isStructureObject,
  isTableObject,
  isUnitObject,
  pageOffset,
  repositoryPageSize,
  repositoryTypeOptions,
  type RepoEntry,
} from "./repositoryModel";

const quickChipValues = new Set(repositoryTypeChips.map((chip) => chip.value));

interface RepositoryTypeMenuProps {
  readonly type: string;
  readonly typeGroup: "" | RepositoryTypeGroup;
  readonly onSelectType: (value: string) => void;
}

function RepositoryTypeMenu({ type, typeGroup, onSelectType }: RepositoryTypeMenuProps) {
  const [open, setOpen] = useState(false);
  const isExtraType = typeGroup === "" && type !== "all" && !quickChipValues.has(type);
  const selectedOption = repositoryTypeOptions.find((option) => option.value === type);
  const triggerLabel = isExtraType
    ? `Тип объекта: ${selectedOption?.label ?? type}`
    : "Другие типы объектов";

  return (
    <Popover.Root onOpenChange={setOpen} open={open}>
      <SapTooltip label={triggerLabel}>
        <Popover.Trigger
          aria-label={triggerLabel}
          className={cn(
            "inline-flex h-6 shrink-0 cursor-pointer select-none items-center justify-center rounded-md border border-transparent text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isExtraType
              ? "gap-1 bg-secondary px-2 font-medium text-secondary-foreground hover:bg-secondary/90 active:bg-secondary/80 data-popup-open:bg-secondary/90"
              : "w-6 text-muted-foreground hover:bg-accent hover:text-foreground data-popup-open:bg-accent data-popup-open:text-foreground",
          )}
          data-slot="sap-repository-type-trigger"
          title={triggerLabel}
          type="button"
        >
          {isExtraType ? <span className="font-mono">{type}</span> : null}
          <ChevronDownIcon aria-hidden className={isExtraType ? "size-3 shrink-0" : "size-3.5"} />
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
              {repositoryTypeOptions.map((option) => {
                const selected = typeGroup === "" && type === option.value;
                return (
                  <button
                    aria-checked={selected}
                    className={cn(
                      "flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1 text-left text-xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "bg-accent font-medium text-accent-foreground"
                        : "text-popover-foreground hover:bg-accent hover:text-accent-foreground",
                    )}
                    key={option.value}
                    onClick={() => {
                      setOpen(false);
                      onSelectType(option.value);
                    }}
                    role="menuitemradio"
                    type="button"
                  >
                    <CheckIcon
                      aria-hidden
                      className={cn("size-3.5 shrink-0", selected ? "opacity-100" : "opacity-0")}
                    />
                    <span className="min-w-0 flex-1 truncate">{option.label}</span>
                    {option.value !== "all" ? (
                      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                        {option.value}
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

function errorText(cause: unknown, fallback = "Поиск объектов SAP не выполнен."): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function checkoutSummary(checkout: Checkout): string {
  return checkout.status === "ready"
    ? checkout.created
      ? "Объект добавлен в worktree."
      : "Объект уже есть в worktree."
    : checkout.message;
}

interface SearchObjectsResult {
  readonly entries: readonly RepoEntry[];
  readonly limitReached: boolean;
}

async function searchObjects(
  client: SapApiClient,
  workspaceId: string,
  query: string,
  type: string,
  typeGroup: "" | RepositoryTypeGroup,
  signal: AbortSignal,
  profileId?: string | null | undefined,
): Promise<SearchObjectsResult> {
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
    entries: raw.map(entryFromObject).filter((entry) => entry.name),
    limitReached: data.limitReached === true,
  };
}

export async function openRepositoryObjectSource(
  client: SapApiClient,
  workspaceId: string,
  entry: { readonly type: string; readonly name: string },
  nav: Pick<SapLaneNavigation, "openLocalFile">,
  signal?: AbortSignal,
  opts?: {
    readonly line?: number | undefined;
    readonly profileId?: string | null | undefined;
  },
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
  if (result?.opened === false) {
    throw new Error("Не удалось открыть исходный код объекта в редакторе.");
  }
}

export async function openRepositoryObjectDiff(
  client: SapApiClient,
  workspaceId: string,
  entry: { readonly type: string; readonly name: string },
  nav: Pick<SapLaneNavigation, "openDiff">,
  signal?: AbortSignal,
): Promise<void> {
  const objectType = objectTypeCode(entry.type);
  const opened = await client.request(
    "sap.openDiff",
    { workspaceId, object: { type: objectType, name: entry.name } },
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
  if (!payload) {
    throw new Error("Не удалось загрузить снимок Diff SAP.");
  }
  nav.openDiff(payload);
}

export function structureDefinitionEntry(entry: RepoEntry): RepoEntry {
  return { ...entry, type: "STRU" };
}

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
  const objectType = objectTypeCode(entry.type);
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
    if (result.document) {
      nav.openTable(
        normalizeTableDocument(
          {
            ...result.document,
            ...(readProfileId ? { profileId: readProfileId } : {}),
          },
          result.viewId,
        ),
      );
      return;
    }
    nav.openTable({
      tableName: entry.name,
      ...(readProfileId ? { profileId: readProfileId } : {}),
    });
  } catch (cause) {
    if (signal?.aborted) return;
    if (shouldRetryTableAsStructure(objectType, cause)) {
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
  if (canViewDefinition(entry)) return "definition";
  return null;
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
  const table = isTableObject(entry);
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
  if (isClassObject(entry)) {
    inspectorItems.push({
      id: "class-overview",
      label: "Обзор класса",
      icon: BoxesIcon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "class"),
    });
  }
  if (!isDirectory(entry)) {
    inspectorItems.push({
      id: "where-used",
      label: "Где используется",
      icon: SearchCodeIcon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "whereUsed"),
    });
  }
  if (isUnitObject(entry)) {
    inspectorItems.push({
      id: "abap-unit",
      label: "ABAP Unit",
      icon: FlaskConicalIcon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "unit"),
    });
  }
  if (handlers.openAtc && isAtcCheckableObjectType(objectType)) {
    inspectorItems.push({
      id: "atc-check",
      label: "Проверить ATC",
      icon: ShieldCheckIcon,
      disabled,
      onSelect: () => handlers.openAtc?.(entry),
    });
  }
  if (isCustomerFunction(entry)) {
    inspectorItems.push({
      id: "fm-draft",
      label: "Черновик SE37",
      icon: FileCode2Icon,
      disabled,
      onSelect: () => handlers.openInspector(entry, "fm"),
    });
  }
  if (structure) {
    inspectorItems.push({
      id: "open-structure",
      label: "Открыть структуру",
      icon: FileTextIcon,
      disabled,
      onSelect: () => handlers.onOpen(structureDefinitionEntry(entry)),
    });
  } else {
    if (table) {
      inspectorItems.push({
        id: "open-table",
        label: "Данные таблицы",
        icon: TableIcon,
        disabled,
        onSelect: () => handlers.openTable(entry),
      });
    }
    if (canViewDefinition(entry)) {
      inspectorItems.push({
        id: "definition",
        label: "Определение",
        icon: FileTextIcon,
        disabled,
        onSelect: () => handlers.onOpen(entry),
      });
    }
  }

  return [
    { id: "package", label: "Пакет", items: packageItems },
    { id: "code", label: "Код и worktree", items: codeItems },
    { id: "inspector", label: "Инспектор и DDIC", items: inspectorItems },
  ];
}

interface SearchResultRowProps {
  readonly entry: RepoEntry;
  readonly selected: boolean;
  readonly menuOpen: boolean;
  readonly pendingAction: string;
  readonly profile?: TargetProfile | undefined;
  readonly readOnlyOverride?: boolean | undefined;
  readonly copiedReference: string;
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onDoubleClick: (entry: RepoEntry) => void;
  readonly onMenuOpenChange: (open: boolean) => void;
  readonly onCopyReference: (reference: string) => void;
  readonly onInsertReference: (reference: string) => void;
  readonly onOpenPackage: (entry: RepoEntry) => void;
  readonly onOpenSource: (entry: RepoEntry) => void;
  readonly onOpenDiff: (entry: RepoEntry) => void;
  readonly onOpenHistory: (target: { readonly type: string; readonly name: string }) => void;
  readonly onCheckout: (entry: RepoEntry) => void;
  readonly onOpenInspector: (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => void;
  readonly onOpenTable: (entry: RepoEntry) => void;
  readonly onOpenAtc: (entry: RepoEntry) => void;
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
  onSelect,
  onDoubleClick,
  onMenuOpenChange,
  onCopyReference,
  onInsertReference,
  onOpenPackage,
  onOpenSource,
  onOpenDiff,
  onOpenHistory,
  onCheckout,
  onOpenInspector,
  onOpenTable,
  onOpenAtc,
  onChangePackage,
  onOpenDefinition,
}: SearchResultRowProps) {
  const objectType = objectTypeCode(entry.type);
  const pkg = isPackageObject(entry);
  const source = isSourceObject(entry);
  const structure = isStructureObject(entry);
  const table = isTableObject(entry);
  const reference = profile ? repositoryReference(entry, profile) : null;
  const metadata: SapObjectActionMetadataItem[] = [
    { label: "Пакет", value: entry.packageName, mono: true },
    { label: "Тип", value: objectType, mono: true },
    { label: "Описание", value: entry.description },
  ];
  const groups = buildRepositoryMenuGroups(
    entry,
    pendingAction,
    {
      openPackage: onOpenPackage,
      openSource: onOpenSource,
      openDiff: onOpenDiff,
      openHistory: onOpenHistory,
      checkoutObject: onCheckout,
      openInspector: onOpenInspector,
      openTable: onOpenTable,
      openAtc: onOpenAtc,
      onOpen: onOpenDefinition,
    },
    { readOnlyOverride },
  );

  return (
    <div
      className={[
        "group flex min-w-0 items-center gap-2.5 rounded-lg px-2.5 py-2 transition-colors",
        selected || menuOpen ? "bg-accent text-accent-foreground" : "hover:bg-accent/55",
      ].join(" ")}
      onContextMenu={(event) => {
        event.preventDefault();
        onSelect(entry);
        onMenuOpenChange(true);
      }}
      onDoubleClick={() => onDoubleClick(entry)}
    >
      <button
        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => {
          onSelect(entry);
          if (pkg) onOpenPackage(entry);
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

      <div className="flex shrink-0 items-center gap-0.5">
        <div
          className={[
            "flex items-center gap-0.5 transition-opacity",
            selected || menuOpen
              ? "opacity-100"
              : "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100",
          ].join(" ")}
        >
          {pkg ? (
            <SapIconButton
              disabled={Boolean(pendingAction)}
              icon={FolderOpenIcon}
              label="Содержимое пакета"
              onClick={(event) => {
                event.stopPropagation();
                onOpenPackage(entry);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              pending={pendingAction === `package:${entry.name}`}
              size="icon-sm"
            />
          ) : source ? (
            <SapIconButton
              disabled={Boolean(pendingAction)}
              icon={Code2Icon}
              label="Открыть код"
              onClick={(event) => {
                event.stopPropagation();
                onOpenSource(entry);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              pending={pendingAction === `source:${objectType}:${entry.name}`}
              size="icon-sm"
            />
          ) : structure ? (
            <SapIconButton
              disabled={Boolean(pendingAction)}
              icon={FileTextIcon}
              label="Открыть структуру"
              onClick={(event) => {
                event.stopPropagation();
                onOpenDefinition(structureDefinitionEntry(entry));
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              size="icon-sm"
            />
          ) : table ? (
            <SapIconButton
              disabled={Boolean(pendingAction)}
              icon={TableIcon}
              label="Открыть таблицу"
              onClick={(event) => {
                event.stopPropagation();
                onOpenTable(entry);
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              pending={pendingAction === `table:${entry.name}`}
              size="icon-sm"
            />
          ) : null}
          {source ? (
            <SapIconButton
              disabled={Boolean(pendingAction)}
              icon={HistoryIcon}
              label="История версий"
              onClick={(event) => {
                event.stopPropagation();
                onOpenHistory({ type: objectType, name: entry.name });
              }}
              onDoubleClick={(event) => event.stopPropagation()}
              size="icon-sm"
            />
          ) : null}
        </div>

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
                    onClick={() => onCopyReference(reference)}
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
                      onInsertReference(reference);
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
          metadata={metadata}
          objectType={objectType}
          onChangePackage={
            !readOnlyOverride && onChangePackage ? () => onChangePackage(entry) : undefined
          }
          onOpenChange={(next) => {
            if (next) onSelect(entry);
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

export interface PackageContentsViewProps {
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
  readonly onSelect: (entry: RepoEntry) => void;
  readonly onDoubleClick: (entry: RepoEntry) => void;
  readonly onMenuOpenChange: (key: string | null) => void;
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

export function PackageContentsView({
  state,
  filter,
  offset,
  selectedKey,
  openMenuKey,
  pendingAction,
  profile,
  readOnlyOverride = false,
  copiedReference,
  onFilterChange,
  onOffsetChange,
  onBack,
  onExitToSearch,
  onNavigateBreadcrumb,
  onRefresh,
  onSelect,
  onDoubleClick,
  onMenuOpenChange,
  onCopyReference,
  onInsertReference,
  onOpenPackage,
  onOpenSource,
  onOpenDiff,
  onOpenHistory,
  onCheckout,
  onOpenInspector,
  onOpenTable,
  onOpenAtc,
  onChangePackage,
  onOpenDefinition,
}: PackageContentsViewProps) {
  const currentCrumb = state.path[state.path.length - 1];
  const partitioned = partitionPackageEntries(state.entries, filter);
  const safeOffset = offset < partitioned.all.length ? offset : 0;
  const page = partitioned.all.slice(safeOffset, safeOffset + repositoryPageSize);
  const showSectionHeaders = partitioned.subpackages.length > 0 && partitioned.objects.length > 0;

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2" data-slot="sap-package-browser">
      <div
        className="flex shrink-0 flex-wrap items-center gap-1 rounded-lg border border-border/60 bg-muted/25 px-2 py-1.5"
        data-slot="sap-package-breadcrumbs"
      >
        <SapIconButton
          icon={ArrowLeftIcon}
          label={state.path.length > 1 ? "На уровень выше" : "К результатам поиска"}
          onClick={onBack}
          size="icon-sm"
        />
        <nav
          aria-label="Путь пакета"
          className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-2xs"
        >
          <SapTooltip label="Вернуться к результатам поиска">
            <button
              className="cursor-pointer rounded px-1.5 py-0.5 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              onClick={onExitToSearch}
              type="button"
            >
              Результаты поиска
            </button>
          </SapTooltip>
          {state.path.map((crumb, index) => {
            const isLast = index === state.path.length - 1;
            return (
              <span className="flex min-w-0 items-center gap-1" key={crumb.name}>
                <ChevronRightIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground/60"
                />
                {isLast ? (
                  <span className="inline-flex min-w-0 items-center gap-1 font-medium font-mono text-foreground">
                    <SapObjectIcon className="size-3.5" type="DEVC" />
                    <span className="max-w-44 truncate">{crumb.name}</span>
                  </span>
                ) : (
                  <SapTooltip label={crumb.description || crumb.name}>
                    <button
                      className="max-w-36 cursor-pointer truncate rounded px-1 py-0.5 font-mono text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                      onClick={() => onNavigateBreadcrumb(index)}
                      type="button"
                    >
                      {crumb.name}
                    </button>
                  </SapTooltip>
                )}
              </span>
            );
          })}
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
            onClick={onRefresh}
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
            onChange={(event) => {
              onFilterChange(event.currentTarget.value);
              onOffsetChange(0);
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
              onClick={onRefresh}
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
              const prevEntry = idx > 0 ? page[idx - 1] : undefined;
              const prevIsPkg = prevEntry ? isPackageObject(prevEntry) : null;
              const sectionLabel = showSectionHeaders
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
                    copiedReference={copiedReference}
                    entry={entry}
                    menuOpen={openMenuKey === key}
                    onCheckout={onCheckout}
                    onCopyReference={onCopyReference}
                    onDoubleClick={onDoubleClick}
                    onInsertReference={onInsertReference}
                    onMenuOpenChange={(next) => onMenuOpenChange(next ? key : null)}
                    onOpenDefinition={onOpenDefinition}
                    onOpenDiff={onOpenDiff}
                    onOpenHistory={onOpenHistory}
                    onOpenInspector={onOpenInspector}
                    onOpenPackage={onOpenPackage}
                    onOpenSource={onOpenSource}
                    onOpenTable={onOpenTable}
                    onOpenAtc={(targetEntry) => onOpenAtc?.(targetEntry)}
                    onChangePackage={onChangePackage}
                    onSelect={onSelect}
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
              onPageChange={(next) => onOffsetChange(pageOffset(next, repositoryPageSize))}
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
  const shouldUseCache =
    Boolean(cached) && (!initialQuery.trim() || initialQuery.trim() === cached?.query);
  const [mask, setMask] = useState(() => (shouldUseCache ? (cached?.mask ?? "") : initialQuery));
  const [type, setType] = useState(() => (shouldUseCache ? (cached?.type ?? "all") : "all"));
  const [typeGroup, setTypeGroup] = useState<"" | RepositoryTypeGroup>(() =>
    shouldUseCache ? (cached?.typeGroup ?? "") : "",
  );
  const [search, setSearch] = useState<SearchState>(() =>
    shouldUseCache && cached
      ? {
          query: cached.query,
          type: cached.type,
          typeGroup: cached.typeGroup,
          entries: cached.entries.map(entryFromObject),
          limitReached: cached.limitReached,
          pending: false,
          error: null,
        }
      : {
          ...emptySearch,
          pending: initialQuery.trim() !== "",
        },
  );
  const [offset, setOffset] = useState(() => (shouldUseCache ? (cached?.offset ?? 0) : 0));
  const showDelayedSearchSkeleton = useDelayedLoading(search.pending);
  const [openMenuKey, setOpenMenuKey] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState("");
  const actionErrorBanner = useScopedBanner(workspaceId);
  const actionError = actionErrorBanner.value;
  const setActionError = (next: string | null) => actionErrorBanner.set(next ?? "");
  const checkoutResultBanner = useScopedRecord<{
    readonly objectName: string;
    readonly outcome: Checkout;
  }>(workspaceId);
  const checkoutResult = checkoutResultBanner.value;
  const setCheckoutResult = checkoutResultBanner.set;
  const [copiedReference, setCopiedReference] = useState("");
  const [packageView, setPackageView] = useState<PackageBrowserState>(emptyPackageBrowserState);
  const [packageFilter, setPackageFilter] = useState("");
  const [packageOffset, setPackageOffset] = useState(0);
  const [changePackageTarget, setChangePackageTarget] = useState<ChangePackageTarget | null>(null);
  const packageCacheRef = useRef(new Map<string, PackageChildrenResult>());
  const controllers = useRef(new Map<string, AbortController>());

  const persistSearch = (
    patch: Partial<{
      readonly mask: string;
      readonly type: string;
      readonly typeGroup: "" | RepositoryTypeGroup;
      readonly query: string;
      readonly entries: readonly RepoEntry[];
      readonly limitReached: boolean;
      readonly offset: number;
    }>,
  ) => {
    useSapStore.getState().patchRepositoryState(workspaceId, { search: patch });
  };

  const track = (key: string) => {
    const controller = new AbortController();
    controllers.current.get(key)?.abort();
    controllers.current.set(key, controller);
    return controller;
  };

  const release = (key: string, controller: AbortController) => {
    if (controllers.current.get(key) === controller) controllers.current.delete(key);
  };

  async function runAction(key: string, task: (signal: AbortSignal) => Promise<void>) {
    if (pendingAction || controllers.current.has("action")) return;
    const controller = track("action");
    setPendingAction(key);
    setActionError(null);
    try {
      await task(controller.signal);
    } catch (cause) {
      if (controller.signal.aborted) return;
      const message = errorText(cause, "Не удалось выполнить действие с объектом SAP.");
      if (nav.notify) {
        nav.notify({ title: "Действие не выполнено", body: message, tone: "error" });
      } else {
        setActionError(message);
      }
    } finally {
      release("action", controller);
      if (!controller.signal.aborted) setPendingAction("");
    }
  }

  const openSource = (entry: RepoEntry) => {
    const objectType = objectTypeCode(entry.type);
    void runAction(`source:${objectType}:${entry.name}`, async (signal) => {
      await openRepositoryObjectSource(client, workspaceId, entry, nav, signal, {
        profileId: readProfileId,
      });
    });
  };

  const checkoutObject = (entry: RepoEntry) => {
    const objectType = objectTypeCode(entry.type);
    void runAction(`checkout:${objectType}:${entry.name}`, async (signal) => {
      setCheckoutResult(null);
      const outcome = await client.request(
        "sap.repository.checkout",
        { workspaceId, object: { type: objectType, name: entry.name } },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      setCheckoutResult({ objectName: entry.name, outcome });
    });
  };

  const openDiff = (entry: RepoEntry) => {
    const objectType = objectTypeCode(entry.type);
    void runAction(`diff:${objectType}:${entry.name}`, async (signal) => {
      await openRepositoryObjectDiff(client, workspaceId, entry, nav, signal);
    });
  };

  const openTable = (entry: RepoEntry) => {
    if (isStructureObject(entry)) {
      onOpen(structureDefinitionEntry(entry));
      return;
    }
    const objectType = objectTypeCode(entry.type);
    void runAction(`table:${objectType}:${entry.name}`, async (signal) => {
      await openRepositoryTableOrStructure({
        client,
        workspaceId,
        entry,
        nav,
        onOpenDefinition: onOpen,
        readProfileId,
        signal,
      });
    });
  };

  const openInspector = (entry: RepoEntry, viewKind: InspectorViewDocument["viewKind"]) => {
    const objectType = objectTypeCode(entry.type);
    const resolvedObjectType =
      viewKind === "unit" ? normalizeUnitObjectType(objectType) : objectType;
    void runAction(`inspector:${viewKind}:${objectType}:${entry.name}`, async (signal) => {
      const result = await client.request(
        "sap.view.openInspector",
        {
          workspaceId,
          kind: viewKind,
          name: entry.name,
          objectType: resolvedObjectType,
        },
        {
          signal,
          timeoutMs: 120_000,
          caller: { surface: "panel", contributionId: "repository", workspaceId },
        },
      );
      if (signal.aborted) return;
      if (result.document) {
        nav.openInspector(normalizeInspectorDocument(result.document, result.viewId));
        return;
      }
      nav.openInspector({
        viewKind,
        objectType: resolvedObjectType,
        objectName: entry.name,
        ...(viewKind === "fm" ? { functionName: entry.name } : {}),
      });
    });
  };

  const openAtc = (entry: RepoEntry) => {
    const objectType = objectTypeCode(entry.type);
    if (!isAtcCheckableObjectType(objectType)) return;
    if (objectType === "DEVC") {
      openAtcView(workspaceId, nav, {
        scopeKind: "package",
        packageName: entry.name,
        ...(readProfileId ? { profileId: readProfileId } : {}),
      });
      return;
    }
    openAtcView(workspaceId, nav, {
      scopeKind: "object",
      objectType,
      objectName: entry.name,
      ...(readProfileId ? { profileId: readProfileId } : {}),
    });
  };

  const loadPackagePath = async (
    nextPath: readonly PackageCrumb[],
    opts?: { readonly force?: boolean | undefined },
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
    const target = nextPath[nextPath.length - 1];
    if (!target) return;
    const cacheKey = target.name.toUpperCase();
    if (!opts?.force) {
      const cachedPackage = packageCacheRef.current.get(cacheKey);
      if (cachedPackage) {
        controllers.current.get("package")?.abort();
        controllers.current.delete("package");
        setPackageView({
          path: nextPath,
          entries: cachedPackage.entries,
          limitReached: cachedPackage.limitReached,
          pending: false,
          error: null,
        });
        return;
      }
    }
    const controller = track("package");
    setPackageView({
      path: nextPath,
      entries: [],
      limitReached: false,
      pending: true,
      error: null,
    });
    try {
      const data = await loadPackageChildren(client, workspaceId, target.name, controller.signal);
      if (controller.signal.aborted) return;
      packageCacheRef.current.set(cacheKey, data);
      setPackageView({
        path: nextPath,
        entries: data.entries,
        limitReached: data.limitReached,
        pending: false,
        error: null,
      });
    } catch (cause) {
      if (controller.signal.aborted) return;
      setPackageView({
        path: nextPath,
        entries: [],
        limitReached: false,
        pending: false,
        error: errorText(cause, "Не удалось загрузить содержимое пакета."),
      });
    } finally {
      release("package", controller);
    }
  };

  const openPackage = (entry: RepoEntry) => {
    if (!isPackageObject(entry)) return;
    const nextPath = pushPackageCrumb(packageView.path, entry);
    if (nextPath === packageView.path && !packageView.error) return;
    void loadPackagePath(nextPath);
  };

  const handleRowDoubleClick = (entry: RepoEntry) => {
    onSelect(entry);
    const action = resolveRepositoryDoubleClickAction(entry);
    if (action === "package") {
      openPackage(entry);
      return;
    }
    if (action === "source") {
      openSource(entry);
      return;
    }
    if (action === "table") {
      openTable(entry);
      return;
    }
    if (action === "definition") {
      onOpen(isStructureObject(entry) ? structureDefinitionEntry(entry) : entry);
    }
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
    const controller = track("search");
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
        controller.signal,
        readProfileId,
      );
      if (controller.signal.aborted) return;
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
      if (controller.signal.aborted) return;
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
      release("search", controller);
    }
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the repository search requested by a SAP navigation event
  useEffect(() => {
    if (!initialQuery.trim()) return;
    const parsed = parseRepositoryQuery(initialQuery);
    const query = parsed.query.trim();
    if (!query) return;
    const existing = useSapStore.getState().byWorkspaceId[workspaceId]?.repositoryState.search;
    if (
      existing &&
      existing.query === query &&
      existing.type === parsed.type &&
      existing.typeGroup === (parsed.typeGroup ?? "") &&
      existing.entries.length > 0
    ) {
      return;
    }
    const effectiveType = parsed.type;
    const effectiveGroup: "" | RepositoryTypeGroup = parsed.typeGroup ?? "";
    const controller = new AbortController();
    controllers.current.get("search")?.abort();
    controllers.current.set("search", controller);
    void searchObjects(
      client,
      workspaceId,
      query,
      effectiveType,
      effectiveGroup,
      controller.signal,
      readProfileId,
    )
      .then((data) => {
        if (controller.signal.aborted) return;
        setType(effectiveType);
        setTypeGroup(effectiveGroup);
        setMask(query);
        setSearch({
          query,
          type: effectiveType,
          typeGroup: effectiveGroup,
          entries: data.entries,
          limitReached: data.limitReached,
          pending: false,
          error: null,
        });
        useSapStore.getState().patchRepositoryState(workspaceId, {
          search: {
            mask: query,
            type: effectiveType,
            typeGroup: effectiveGroup,
            query,
            entries: data.entries,
            limitReached: data.limitReached,
            offset: 0,
          },
        });
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setSearch({
          query,
          type: effectiveType,
          typeGroup: effectiveGroup,
          entries: [],
          limitReached: false,
          pending: false,
          error: errorText(cause),
        });
      })
      .finally(() => {
        if (controllers.current.get("search") === controller) controllers.current.delete("search");
      });
    return () => {
      controller.abort();
      if (controllers.current.get("search") === controller) controllers.current.delete("search");
    };
  }, [client, workspaceId, initialQuery, readProfileId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight SAP object searches and actions when the tab unmounts
  useEffect(
    () => () => {
      for (const controller of controllers.current.values()) controller.abort();
      controllers.current.clear();
    },
    [],
  );

  const page = search.entries.slice(offset, offset + repositoryPageSize);
  const trimmed = mask.trim();

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2.5">
      <form
        className="flex min-w-0 items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void run(mask);
        }}
      >
        <SapSearchInput
          aria-label="Имя или маска"
          className="h-8 min-w-0 flex-1 rounded-md text-xs sm:h-8"
          maxLength={60}
          onChange={(event) => {
            const nextMask = event.currentTarget.value;
            setMask(nextMask);
            persistSearch({ mask: nextMask });
          }}
          placeholder="Имя или маска, например cl:zcl_order"
          value={mask}
        />
        <SapButton
          disabled={!trimmed || search.pending}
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
          onSelectType={(value) => {
            setType(value);
            setTypeGroup("");
            setOffset(0);
            persistSearch({ type: value, typeGroup: "", offset: 0 });
            if (mask.trim()) void run(mask, value, "", false);
          }}
          type={type}
          typeGroup={typeGroup}
        />
      </div>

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

      {checkoutResult ? (
        <SapAlert
          autoDismissMs={
            checkoutResult.outcome.status === "ready"
              ? DEFAULT_SAP_STATUS_AUTO_DISMISS_MS
              : undefined
          }
          dismissKey={checkoutResultBanner.seq}
          dismissLabel="Скрыть уведомление"
          onDismiss={() => setCheckoutResult(null)}
          size="compact"
          title={
            checkoutResult.outcome.status === "ready"
              ? `Выгрузка в worktree · ${checkoutResult.objectName}`
              : `Выгрузка недоступна · ${checkoutResult.objectName}`
          }
          tone={checkoutResult.outcome.status === "ready" ? "success" : "warning"}
        >
          {checkoutSummary(checkoutResult.outcome)}
          {(checkoutResult.outcome.warnings ?? []).length > 0 ? (
            <span className="mt-1 block">
              {(checkoutResult.outcome.warnings ?? []).join(" · ")}
            </span>
          ) : null}
        </SapAlert>
      ) : null}

      {packageView.path.length > 0 ? (
        <PackageContentsView
          copiedReference={copiedReference}
          filter={packageFilter}
          offset={packageOffset}
          onBack={() => void loadPackagePath(popPackageCrumb(packageView.path))}
          onCheckout={checkoutObject}
          onCopyReference={(reference) => {
            void copyToClipboard(reference).then((ok) => setCopiedReference(ok ? reference : ""));
          }}
          onDoubleClick={handleRowDoubleClick}
          onExitToSearch={() => void loadPackagePath([])}
          onFilterChange={setPackageFilter}
          onInsertReference={(reference) => nav.insertChatReference(reference)}
          onMenuOpenChange={setOpenMenuKey}
          onNavigateBreadcrumb={(index) =>
            void loadPackagePath(navigatePackageBreadcrumb(packageView.path, index))
          }
          onOffsetChange={setPackageOffset}
          onOpenDefinition={onOpen}
          onOpenDiff={openDiff}
          onOpenHistory={(target) => nav.openHistory(target)}
          onOpenInspector={openInspector}
          onOpenPackage={openPackage}
          onOpenSource={openSource}
          onOpenTable={openTable}
          onOpenAtc={openAtc}
          onChangePackage={(entry) =>
            setChangePackageTarget({
              objectType: objectTypeCode(entry.type),
              objectName: entry.name,
              currentPackage: entry.packageName,
            })
          }
          onRefresh={() => void loadPackagePath(packageView.path, { force: true })}
          onSelect={onSelect}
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
                      copiedReference={copiedReference}
                      entry={entry}
                      menuOpen={openMenuKey === key}
                      onCheckout={checkoutObject}
                      onCopyReference={(reference) => {
                        void copyToClipboard(reference).then((ok) =>
                          setCopiedReference(ok ? reference : ""),
                        );
                      }}
                      onDoubleClick={handleRowDoubleClick}
                      onInsertReference={(reference) => nav.insertChatReference(reference)}
                      onMenuOpenChange={(next) => setOpenMenuKey(next ? key : null)}
                      onOpenDefinition={onOpen}
                      onOpenDiff={openDiff}
                      onOpenHistory={(target) => nav.openHistory(target)}
                      onOpenInspector={openInspector}
                      onOpenPackage={openPackage}
                      onOpenSource={openSource}
                      onOpenTable={openTable}
                      onOpenAtc={openAtc}
                      onChangePackage={(targetEntry) =>
                        setChangePackageTarget({
                          objectType: objectTypeCode(targetEntry.type),
                          objectName: targetEntry.name,
                          currentPackage: targetEntry.packageName,
                        })
                      }
                      onSelect={onSelect}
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
          if (packageView.path.length > 0) {
            void loadPackagePath(packageView.path, { force: true });
          } else if (search.query) {
            void run(search.query);
          }
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setChangePackageTarget(null);
        }}
        open={changePackageTarget !== null}
        profileId={readProfileId ?? undefined}
        target={changePackageTarget}
        workspaceId={workspaceId}
      />
    </div>
  );
}
