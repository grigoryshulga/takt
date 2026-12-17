import {
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  Code2Icon,
  DownloadIcon,
  FileCodeIcon,
  FileDiffIcon,
  FolderIcon,
  GitCompareIcon,
  HistoryIcon,
  LayersIcon,
  PlayIcon,
  ShieldCheckIcon,
  TableIcon,
  WaypointsIcon,
  WrenchIcon,
} from "lucide-react";
import { useState } from "react";
import { isAtcCheckableObjectType, openAtcView } from "../atc/atcModel";
import { loadDiffSnapshotPayload, type SapApiClient } from "../core/sapApiClient";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { Workspace } from "../core/models";
import { objectTypeCode, relativeTimeRu } from "../core/models";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapCard } from "../core/ui/SapCard";
import { SapCardProgressOverlay } from "../core/ui/SapCardProgressOverlay";
import { SapCheckbox } from "../core/ui/SapCheckbox";
import { cn } from "../core/ui/cn";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import {
  SapObjectActionMenu,
  supportsChangePackageObjectAction,
  type SapObjectActionGroup,
  type SapObjectActionMetadataItem,
} from "../core/ui/SapObjectActionMenu";
import { SapObjectIcon, sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import type { SapLocalFileChange, SapLocalMergeResult } from "../core/sapRpcTypes";
import { ChangePackageDialog, type ChangePackageTarget } from "./ChangePackageDialog";
import { LocalFormatBar } from "./LocalFormatBar";
import { LocalRollbackView } from "./LocalRollbackView";
import type { FooterObject } from "./ObjectFooterCard";
import { createObjectLaunchers } from "./objectLaunchers";
import {
  buildUnifiedObjectTree,
  changeKindMeta,
  collapseAllObjectsTree,
  countUnifiedObjects,
  createEmptyObjectsTreeExpansion,
  expandAllObjectsTree,
  filterUnifiedObjectTree,
  isObjectFilesExpanded,
  isPackageGroupOpen,
  syncStatusMeta,
  toggleObjectFilesExpansion,
  togglePackageGroupExpansion,
  type ObjectsTreeExpansionState,
  type UnifiedDiffStats,
  type UnifiedFileItem,
  type UnifiedObjectItem,
  type UnifiedPackageGroup,
} from "./unifiedObjectsModel";
import { useWorktreeAction } from "./useWorktreeAction";
import type { WorktreeData } from "./useWorktreeChanges";
import {
  isClassObject,
  isCustomerFunction,
  isDefinitionObject,
  isTableObject,
  isUnitObject,
  localFileName,
  mergeChangeCatalogue,
  mergeSummary,
  objectKeyOf,
  selectedChangesOf,
} from "./worktreeHelpers";
import { WorktreePublishWizard } from "./WorktreePublishWizard";

export interface WorktreeObjectsTabProps {
  readonly workspaceId: string;
  readonly workspace: Workspace;
  readonly client: SapApiClient;
  readonly nav: SapLaneNavigation;
  readonly data: WorktreeData;
  readonly filter: string;
  readonly onlyChanged?: boolean | undefined;
  readonly onOnlyChangedChange?: ((value: boolean) => void) | undefined;
}

interface MergeState {
  readonly path: string;
  readonly result: SapLocalMergeResult;
}

const sourceTypes = new Set([
  "CLAS",
  "INTF",
  "PROG",
  "INCL",
  "FUNC",
  "TABL",
  "VIEW",
  "STRU",
  "DDLS",
]);

const checkoutTypes = new Set(["CLAS", "INTF", "PROG", "INCL", "FUNC"]);

function DiffStatsLabel({ stats }: { readonly stats: UnifiedDiffStats | null }) {
  if (!stats) return null;
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono font-medium text-3xs leading-none tabular-nums"
      data-slot="sap-diff-stats"
    >
      <span className="text-diff-addition-foreground">{`+${stats.added}`}</span>
      <span className="text-diff-deletion-foreground">{`-${stats.deleted}`}</span>
    </span>
  );
}

function TransportChip({
  transport,
  onOpen,
}: {
  readonly transport: string | null;
  readonly onOpen: (number: string) => void;
}) {
  if (!transport) return null;
  return (
    <button
      aria-label={`Открыть запрос ${transport}`}
      className="inline-flex h-4.5 shrink-0 cursor-pointer items-center whitespace-nowrap rounded-sm border border-input bg-popover px-1.5 font-mono font-medium text-3xs leading-none text-foreground tabular-nums transition-colors hover:bg-accent dark:bg-input/32"
      data-slot="sap-transport-chip"
      onClick={(event) => {
        event.stopPropagation();
        onOpen(transport);
      }}
      type="button"
    >
      {transport}
    </button>
  );
}

interface FileRowProps {
  readonly file: UnifiedFileItem;
  readonly showCheckboxSlot: boolean;
  readonly checked: boolean;
  readonly actionsOpen: boolean;
  readonly busy: boolean;
  readonly canPublish: boolean;
  onToggleSelected(path: string, checked: boolean): void;
  onToggleActions(path: string): void;
  onOpenFile(path: string): void;
  onOpenDiff(change: SapLocalFileChange): void;
  onFormat(path: string): void;
  onMerge(change: SapLocalFileChange): void;
  onPublish(change: SapLocalFileChange): void;
  onOpenTransport(number: string): void;
}

function FileRow({
  file,
  showCheckboxSlot,
  checked,
  actionsOpen,
  busy,
  canPublish,
  onToggleSelected,
  onToggleActions,
  onOpenFile,
  onOpenDiff,
  onFormat,
  onMerge,
  onPublish,
  onOpenTransport,
}: FileRowProps) {
  const { change } = file;
  const deleted = change.status === "deleted";
  const kindMeta = file.changeKind ? changeKindMeta(file.changeKind) : null;
  const syncMeta = syncStatusMeta(file.syncStatus);
  const fileName = localFileName(change.path);

  return (
    <div
      className="flex flex-col rounded-md transition-colors hover:bg-accent/45"
      data-slot="worktree-file-row"
    >
      <div className="group flex min-w-0 items-start gap-1.5 px-2 py-1">
        {showCheckboxSlot ? (
          file.uploadable ? (
            <div className="pt-0.5" onClick={(event) => event.stopPropagation()}>
              <SapCheckbox
                checked={checked}
                className="shrink-0"
                label={<span className="sr-only">{`Выбрать ${change.path}`}</span>}
                onCheckedChange={(next) => onToggleSelected(change.path, next)}
              />
            </div>
          ) : (
            <span aria-hidden className="w-4 shrink-0" />
          )
        ) : null}
        <button
          aria-expanded={actionsOpen}
          className="flex min-w-0 flex-1 cursor-pointer flex-col gap-0.5 text-left outline-none"
          onClick={() => onToggleActions(change.path)}
          onDoubleClick={() => {
            if (!deleted) onOpenFile(change.path);
          }}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            <FileCodeIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground leading-snug">
              {fileName}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap pl-4.5">
            {kindMeta ? (
              <SapBadge size="sm" variant={kindMeta.tone}>
                {kindMeta.label}
              </SapBadge>
            ) : null}
            <DiffStatsLabel stats={file.diffStats} />
            <SapBadge size="sm" variant={syncMeta.tone}>
              {syncMeta.label}
            </SapBadge>
            {file.syncStatus !== "local" ? (
              <TransportChip onOpen={onOpenTransport} transport={file.transport} />
            ) : null}
          </span>
        </button>
        <div
          className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
            actionsOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
          }`}
          onClick={(event) => event.stopPropagation()}
        >
          <SapIconButton
            className="size-5.5"
            disabled={busy}
            icon={FileDiffIcon}
            label={`Diff ${fileName}`}
            onClick={() => onOpenDiff(change)}
            size="icon-sm"
          />
          {!deleted ? (
            <SapIconButton
              className="size-5.5"
              disabled={busy}
              icon={Code2Icon}
              label={`Открыть ${fileName}`}
              onClick={() => onOpenFile(change.path)}
              size="icon-sm"
            />
          ) : null}
        </div>
      </div>

      {actionsOpen ? (
        <div className="flex flex-col gap-1.5 border-border/40 border-t px-2.5 py-1.5 pl-6">
          <div className="flex min-w-0 items-center gap-2 text-3xs text-muted-foreground">
            <span className="min-w-0 flex-1 truncate font-mono">{change.path}</span>
            {change.baseSha ? (
              <span className="shrink-0 font-mono tabular-nums">{change.baseSha.slice(0, 7)}</span>
            ) : null}
          </div>
          <div className="flex flex-wrap items-center justify-end gap-1">
            <SapButton
              disabled={busy}
              onClick={() => onOpenDiff(change)}
              size="xs"
              variant="outline"
            >
              Diff
            </SapButton>
            <SapButton
              disabled={busy || deleted}
              onClick={() => onFormat(change.path)}
              size="xs"
              variant="outline"
            >
              Формат
            </SapButton>
            <SapButton
              disabled={busy || deleted}
              onClick={() => onMerge(change)}
              size="xs"
              variant="outline"
            >
              Слить с SAP
            </SapButton>
            {file.uploadable && canPublish ? (
              <SapButton disabled={busy} onClick={() => onPublish(change)} size="xs">
                Загрузить…
              </SapButton>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ObjectRowProps {
  readonly item: UnifiedObjectItem;
  readonly showCheckboxSlot: boolean;
  readonly selectedPaths: ReadonlySet<string>;
  readonly filesExpanded: boolean;
  readonly expandedFilePath: string;
  readonly selectedKey: string;
  readonly menuKey: string;
  readonly workspace: Workspace;
  readonly busy: boolean;
  readonly canPublish: boolean;
  readonly selectedTransport: string;
  onSelectTransport(number: string): void;
  onToggleFiles(key: string): void;
  onToggleObjectSelected(paths: readonly string[], checked: boolean): void;
  onToggleFileSelected(path: string, checked: boolean): void;
  onToggleFileActions(path: string): void;
  onSelect(object: FooterObject, key: string): void;
  onMenuOpenChange(key: string, open: boolean): void;
  onDefaultOpen(object: FooterObject): void;
  onOpenSource(object: FooterObject): void;
  onCompare(object: FooterObject): void;
  onLocalDiff(object: FooterObject): void;
  onHistory(object: FooterObject): void;
  onCheckout(object: FooterObject, transport: string): void;
  onInspector(object: FooterObject, kind: "class" | "where" | "unit" | "fm"): void;
  onAtc(object: FooterObject): void;
  onChangePackage(object: FooterObject): void;
  onTable(object: FooterObject, mode: "data" | "struct"): void;
  onDefinition(object: FooterObject): void;
  onOpenLocalFile(path: string): void;
  onOpenFileDiff(change: SapLocalFileChange): void;
  onFormatFile(path: string): void;
  onMergeFile(change: SapLocalFileChange): void;
  onPublishFile(change: SapLocalFileChange): void;
  onOpenTransport(number: string): void;
}

function ObjectRow({
  item,
  showCheckboxSlot,
  selectedPaths,
  filesExpanded,
  expandedFilePath,
  selectedKey,
  menuKey,
  workspace,
  busy,
  canPublish,
  selectedTransport,
  onSelectTransport,
  onToggleFiles,
  onToggleObjectSelected,
  onToggleFileSelected,
  onToggleFileActions,
  onSelect,
  onMenuOpenChange,
  onDefaultOpen,
  onOpenSource,
  onCompare,
  onLocalDiff,
  onHistory,
  onCheckout,
  onInspector,
  onAtc,
  onChangePackage,
  onTable,
  onDefinition,
  onOpenLocalFile,
  onOpenFileDiff,
  onFormatFile,
  onMergeFile,
  onPublishFile,
  onOpenTransport,
}: ObjectRowProps) {
  const code = item.code;
  const comparable = !item.isNonSapFile && sourceTypes.has(code);
  const object: FooterObject = {
    name: item.name,
    type: item.type,
    comparable,
    ...(item.packageName ? { packageName: item.packageName } : {}),
  };
  const baseline = workspace.baselines?.[item.rawKey] ?? workspace.baselines?.[item.key];
  const selected = selectedKey === item.key;
  const menuOpen = menuKey === item.key;
  const deleted = item.changeKind === "deleted";
  const hasFiles = item.files.length > 0;
  const uploadablePaths = item.files
    .filter((file) => file.uploadable)
    .map((file) => file.change.path);
  const allUploadableSelected =
    uploadablePaths.length > 0 && uploadablePaths.every((path) => selectedPaths.has(path));

  const effectiveTransport =
    selectedTransport && workspace.transports.includes(selectedTransport)
      ? selectedTransport
      : baseline?.transport && workspace.transports.includes(baseline.transport)
        ? baseline.transport
        : (workspace.transports[0] ?? "");
  const canCheckout =
    comparable &&
    checkoutTypes.has(code) &&
    workspace.transports.length > 0 &&
    Boolean(effectiveTransport);

  const kindMeta = item.changeKind ? changeKindMeta(item.changeKind) : null;
  const syncMeta = syncStatusMeta(item.syncStatus);
  const firstLocalPath = item.files[0]?.change.path;

  const codeGroupItems = item.isNonSapFile
    ? [
        ...(firstLocalPath && !deleted
          ? [
              {
                id: "open-local",
                label: "Открыть файл",
                icon: Code2Icon,
                disabled: busy,
                onSelect: () => onOpenLocalFile(firstLocalPath),
              },
            ]
          : []),
        ...(item.files[0]
          ? [
              {
                id: "file-diff",
                label: "Локальный diff",
                icon: FileDiffIcon,
                disabled: busy,
                onSelect: () => onOpenFileDiff(item.files[0]!.change),
              },
            ]
          : []),
      ]
    : [
        ...(comparable
          ? [
              {
                id: "source",
                label: "Открыть исходник",
                icon: Code2Icon,
                disabled: busy || deleted,
                onSelect: () => onOpenSource(object),
              },
              ...(item.inDev
                ? [
                    {
                      id: "compare",
                      label: "Сравнить с SAP",
                      icon: GitCompareIcon,
                      disabled: busy,
                      onSelect: () => onCompare(object),
                    },
                  ]
                : []),
            ]
          : []),
        ...(item.hasLocalChanges
          ? [
              {
                id: "local-diff",
                label: "Локальный diff",
                icon: FileDiffIcon,
                disabled: busy,
                onSelect: () => {
                  if (item.files.length === 1 && item.files[0]) {
                    onOpenFileDiff(item.files[0].change);
                  } else {
                    onLocalDiff(object);
                  }
                },
              },
            ]
          : []),
        ...(comparable && item.inDev
          ? [
              {
                id: "history",
                label: "История версий",
                icon: HistoryIcon,
                disabled: busy,
                onSelect: () => onHistory(object),
              },
            ]
          : []),
        ...(canCheckout && item.inDev
          ? [
              {
                id: "checkout",
                label: "Выгрузить в worktree",
                icon: DownloadIcon,
                disabled: busy,
                onSelect: () => onCheckout(object, effectiveTransport),
              },
            ]
          : []),
        ...(hasFiles
          ? [
              {
                id: "toggle-files",
                label: filesExpanded ? "Свернуть файлы" : `Файлы (${item.files.length})`,
                icon: FileCodeIcon,
                disabled: busy,
                onSelect: () => onToggleFiles(item.key),
              },
            ]
          : []),
      ];

  const inspectorGroupItems = item.isNonSapFile
    ? []
    : [
        ...(isClassObject(code) && item.inDev
          ? [
              {
                id: "class",
                label: "Обзор класса",
                icon: LayersIcon,
                disabled: busy,
                onSelect: () => onInspector(object, "class"),
              },
            ]
          : []),
        ...(item.inDev
          ? [
              {
                id: "where",
                label: "Где используется",
                icon: WaypointsIcon,
                disabled: busy,
                onSelect: () => onInspector(object, "where"),
              },
            ]
          : []),
        ...(isUnitObject(code) && item.inDev
          ? [
              {
                id: "unit",
                label: "ABAP Unit",
                icon: PlayIcon,
                disabled: busy,
                onSelect: () => onInspector(object, "unit"),
              },
            ]
          : []),
        ...(isAtcCheckableObjectType(code) && item.inDev
          ? [
              {
                id: "atc-check",
                label: "Проверить ATC",
                icon: ShieldCheckIcon,
                disabled: busy,
                onSelect: () => onAtc(object),
              },
            ]
          : []),
        ...(isCustomerFunction(code, item.name) && item.inDev
          ? [
              {
                id: "fm",
                label: "Черновик SE37",
                icon: WrenchIcon,
                disabled: busy,
                onSelect: () => onInspector(object, "fm"),
              },
            ]
          : []),
        ...(isTableObject(code) && item.inDev
          ? [
              {
                id: "table",
                label:
                  code === "STRU" || code === "STRUCTURE" ? "Структура таблицы" : "Данные таблицы",
                icon: TableIcon,
                disabled: busy,
                onSelect: () =>
                  onTable(object, code === "STRU" || code === "STRUCTURE" ? "struct" : "data"),
              },
            ]
          : []),
        ...(isDefinitionObject(code) && item.inDev
          ? [
              {
                id: "definition",
                label: "Определение",
                icon: FileCodeIcon,
                disabled: busy,
                onSelect: () => onDefinition(object),
              },
            ]
          : []),
      ];

  const groups: readonly SapObjectActionGroup[] = [
    ...(codeGroupItems.length > 0
      ? [{ id: "code", label: "Код и сравнение", items: codeGroupItems }]
      : []),
    ...(inspectorGroupItems.length > 0
      ? [{ id: "inspector", label: "Инспектор и DDIC", items: inspectorGroupItems }]
      : []),
  ];

  const metadata: SapObjectActionMetadataItem[] = [
    ...(item.packageName ? [{ label: "Пакет", value: item.packageName, mono: true }] : []),
    ...(item.transport
      ? [{ label: "Запрос", value: item.transport, mono: true }]
      : workspace.transports.length > 0 && item.inDev
        ? [
            {
              label: workspace.transports.length === 1 ? "Запрос" : "Запросы",
              value: workspace.transports.join(" · "),
              mono: true,
            },
          ]
        : []),
    ...(baseline?.sha
      ? [
          {
            label: "Git-база",
            value:
              typeof baseline.recordedAt === "number"
                ? `${baseline.sha.slice(0, 7)} · ${relativeTimeRu(baseline.recordedAt)}`
                : baseline.sha.slice(0, 7),
            mono: true,
          },
        ]
      : []),
  ];

  const footerSlot =
    canCheckout && item.inDev && workspace.transports.length > 1 ? (
      <div className="flex flex-col gap-1">
        <span className="font-medium text-muted-foreground text-xs">Запрос для выгрузки</span>
        <SapSelect
          ariaLabel="Запрос для выгрузки"
          disabled={busy}
          onValueChange={onSelectTransport}
          options={workspace.transports.map((number) => ({ value: number, label: number }))}
          value={effectiveTransport}
        />
      </div>
    ) : undefined;

  const isTable = !item.isNonSapFile && isTableObject(code);
  const showQuickOpen = item.isNonSapFile
    ? Boolean(firstLocalPath && !deleted)
    : isTable || comparable;

  return (
    <div className="flex flex-col">
      <div
        aria-current={selected ? "true" : undefined}
        className={`group flex min-w-0 cursor-pointer items-start gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
          selected ? "bg-accent text-accent-foreground" : "hover:bg-accent/55"
        }`}
        data-slot="worktree-object-row"
        onClick={() => onSelect(object, item.key)}
        onContextMenu={(event) => {
          event.preventDefault();
          onSelect(object, item.key);
          onMenuOpenChange(item.key, true);
        }}
        onDoubleClick={() => {
          if (busy) return;
          onSelect(object, item.key);
          if (item.isNonSapFile) {
            if (firstLocalPath && !deleted) onOpenLocalFile(firstLocalPath);
          } else if (!item.inDev && firstLocalPath && !deleted) {
            onOpenLocalFile(firstLocalPath);
          } else {
            onDefaultOpen(object);
          }
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            onSelect(object, item.key);
            if (!busy) {
              if (item.isNonSapFile) {
                if (firstLocalPath && !deleted) onOpenLocalFile(firstLocalPath);
              } else if (!item.inDev && firstLocalPath && !deleted) {
                onOpenLocalFile(firstLocalPath);
              } else {
                onDefaultOpen(object);
              }
            }
          }
        }}
        role="button"
        tabIndex={0}
      >
        {hasFiles ? (
          <button
            aria-expanded={filesExpanded}
            aria-label={
              filesExpanded ? `Свернуть файлы ${item.name}` : `Показать файлы ${item.name}`
            }
            className="mt-0.5 flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground"
            onClick={(event) => {
              event.stopPropagation();
              onToggleFiles(item.key);
            }}
            type="button"
          >
            {filesExpanded ? (
              <ChevronDownIcon aria-hidden className="size-3.5" />
            ) : (
              <ChevronRightIcon aria-hidden className="size-3.5" />
            )}
          </button>
        ) : (
          <span aria-hidden className="mt-0.5 size-4 shrink-0" />
        )}

        {showCheckboxSlot ? (
          uploadablePaths.length > 0 ? (
            <div className="pt-0.5" onClick={(event) => event.stopPropagation()}>
              <SapCheckbox
                checked={allUploadableSelected}
                className="shrink-0"
                label={<span className="sr-only">{`Выбрать ${item.name}`}</span>}
                onCheckedChange={(checked) => onToggleObjectSelected(uploadablePaths, checked)}
              />
            </div>
          ) : (
            <span aria-hidden className="w-4 shrink-0" />
          )
        ) : null}

        <SapObjectIcon className="mt-0.5 size-4" type={item.isNonSapFile ? "FILE" : item.type} />

        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex min-w-0 items-center gap-1.5">
            {!item.isNonSapFile && code ? (
              <span
                className={`inline-flex h-4.5 shrink-0 items-center rounded-sm px-1 font-mono font-semibold text-3xs leading-none ${code === "CLAS" ? "bg-[var(--sap-obj-clas-surface)]" : "bg-muted/85"} ${sapObjectToneClass(code)}`}
                data-slot="sap-object-type-code"
              >
                <span className="sap-cap-trim">{code}</span>
              </span>
            ) : null}
            <span className="sap-cap-trim min-w-0 truncate font-medium font-mono text-foreground text-xs leading-none">
              {item.name}
            </span>
            {hasFiles && item.files.length > 1 ? (
              <span className="shrink-0 whitespace-nowrap text-3xs text-muted-foreground tabular-nums">
                {`${item.files.length} ф.`}
              </span>
            ) : null}
          </span>
          <span className="flex min-w-0 items-center gap-1.5 overflow-hidden whitespace-nowrap">
            {kindMeta ? (
              <SapBadge size="sm" variant={kindMeta.tone}>
                {kindMeta.label}
              </SapBadge>
            ) : null}
            <DiffStatsLabel stats={item.diffStats} />
            <SapBadge size="sm" variant={syncMeta.tone}>
              {syncMeta.label}
            </SapBadge>
            {item.inDev ? (
              <TransportChip onOpen={onOpenTransport} transport={item.transport} />
            ) : null}
            {!item.hasLocalChanges && item.description ? (
              <span className="min-w-0 truncate text-3xs text-muted-foreground">
                {item.description}
              </span>
            ) : null}
          </span>
        </span>

        <div
          className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
            selected || menuOpen
              ? "opacity-100"
              : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"
          }`}
          onClick={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          {showQuickOpen ? (
            <SapIconButton
              className="size-6"
              disabled={busy || (!isTable && deleted)}
              icon={isTable ? TableIcon : Code2Icon}
              label={
                item.isNonSapFile
                  ? `Открыть ${item.name}`
                  : isTable
                    ? code === "STRU" || code === "STRUCTURE"
                      ? "Структура таблицы"
                      : "Данные таблицы"
                    : "Открыть исходник"
              }
              onClick={() => {
                onSelect(object, item.key);
                if (item.isNonSapFile) {
                  if (firstLocalPath) onOpenLocalFile(firstLocalPath);
                } else if (isTable && item.inDev) {
                  onTable(object, code === "STRU" || code === "STRUCTURE" ? "struct" : "data");
                } else if (!item.inDev && firstLocalPath) {
                  onOpenLocalFile(firstLocalPath);
                } else {
                  onOpenSource(object);
                }
              }}
              size="icon-sm"
            />
          ) : null}
          {comparable && !isTable && item.inDev ? (
            <SapIconButton
              className="size-6"
              disabled={busy}
              icon={HistoryIcon}
              label="История версий"
              onClick={() => {
                onSelect(object, item.key);
                onHistory(object);
              }}
              size="icon-sm"
            />
          ) : null}
          {groups.length > 0 ? (
            <SapObjectActionMenu
              disabled={busy}
              footerSlot={footerSlot}
              groups={groups}
              metadata={metadata}
              objectType={item.isNonSapFile ? "FILE" : code}
              onChangePackage={
                item.inDev && !item.isNonSapFile && supportsChangePackageObjectAction(code)
                  ? () => onChangePackage(object)
                  : undefined
              }
              onOpenChange={(nextOpen) => onMenuOpenChange(item.key, nextOpen)}
              open={menuOpen}
              subtitle={item.description}
              title={item.name}
            />
          ) : null}
        </div>
      </div>

      {hasFiles && filesExpanded ? (
        <div className="ml-5 flex flex-col gap-0.5 border-border/45 border-l py-0.5 pl-1.5">
          {item.files.map((file) => (
            <FileRow
              actionsOpen={expandedFilePath === file.change.path}
              busy={busy}
              canPublish={canPublish}
              checked={selectedPaths.has(file.change.path)}
              file={file}
              key={file.change.path}
              onFormat={onFormatFile}
              onMerge={onMergeFile}
              onOpenDiff={onOpenFileDiff}
              onOpenFile={onOpenLocalFile}
              onOpenTransport={onOpenTransport}
              onPublish={onPublishFile}
              onToggleActions={onToggleFileActions}
              onToggleSelected={onToggleFileSelected}
              showCheckboxSlot={showCheckboxSlot}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function WorktreeObjectsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
  onlyChanged,
  onOnlyChangedChange,
}: WorktreeObjectsTabProps) {
  const action = useWorktreeAction(workspaceId, nav.notify);
  const launchers = createObjectLaunchers({ client, nav, workspaceId });
  const [localOnlyChanged, setLocalOnlyChanged] = useState(onlyChanged ?? false);
  const effectiveOnlyChanged = onlyChanged ?? localOnlyChanged;
  const setOnlyChanged = (value: boolean) => {
    if (onOnlyChangedChange) onOnlyChangedChange(value);
    else setLocalOnlyChanged(value);
  };

  // Packages with local edits auto-expand unless explicitly collapsed; clean packages stay collapsed unless expanded.
  const [treeExpansion, setTreeExpansion] = useState<ObjectsTreeExpansionState>(
    createEmptyObjectsTreeExpansion,
  );
  const [expandedFilePath, setExpandedFilePath] = useState("");
  const [selectedKey, setSelectedKey] = useState("");
  const [menuKey, setMenuKey] = useState("");
  const [checkoutTransport, setCheckoutTransport] = useState("");
  const [checkoutWarnings, setCheckoutWarnings] = useState<readonly string[]>([]);
  const [busyTask, setBusyTask] = useState<{
    readonly kind: string;
    readonly title: string;
    readonly subtitle?: string | undefined;
    readonly monoSubtitle?: boolean | undefined;
    readonly status?: string | undefined;
  } | null>(null);

  // Local bulk actions state (merged from WorktreeLocalTab).
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(new Set());
  const [extraCatalogue, setExtraCatalogue] = useState<Record<string, SapLocalFileChange>>({});
  const [formatPath, setFormatPath] = useState("");
  const [merge, setMerge] = useState<MergeState | null>(null);
  const [rollbackOpen, setRollbackOpen] = useState(false);
  const [publishFiles, setPublishFiles] = useState<readonly SapLocalFileChange[] | null>(null);
  const [changePackageTarget, setChangePackageTarget] = useState<ChangePackageTarget | null>(null);

  const transports = data.transports ?? [];
  const allGroups = buildUnifiedObjectTree({
    packages: data.packages,
    packageTransport: data.packageTransport,
    objectChanges: data.objectChanges,
    localList: data.localList,
    baselines: workspace.baselines,
  });
  const totalCounts = countUnifiedObjects(allGroups);
  const query = filter.trim();
  const visibleGroups = filterUnifiedObjectTree(allGroups, {
    query,
    onlyChanged: effectiveOnlyChanged,
  });
  const visibleCounts = countUnifiedObjects(visibleGroups);

  const loadedLocalFiles: SapLocalFileChange[] = [
    ...(Array.isArray(data.localList?.files) ? data.localList.files : []),
    ...(Array.isArray(data.localList?.other?.files) ? data.localList.other.files : []),
    ...(Array.isArray(data.localList?.committed?.files) ? data.localList.committed.files : []),
  ];
  const catalogue = mergeChangeCatalogue(extraCatalogue, loadedLocalFiles);
  const selectedChanges = selectedChangesOf(catalogue, selectedPaths);
  const hasLocalChanges =
    totalCounts.changedObjects > 0 ||
    (data.localList?.hasUncommitted ?? false) ||
    (data.localList?.total ?? 0) > 0;
  const showCheckboxSlot = totalCounts.preparableFiles.length > 0;
  const visiblePreparablePaths = visibleCounts.preparableFiles.map((file) => file.path);
  const allVisibleSelected =
    visiblePreparablePaths.length > 0 &&
    visiblePreparablePaths.every((path) => selectedPaths.has(path));

  const transportFor = (object: FooterObject): string => {
    const baseline =
      workspace.baselines?.[objectKeyOf(object.type, object.name)] ??
      workspace.baselines?.[objectKeyOf(objectTypeCode(object.type), object.name)];
    if (baseline?.transport && workspace.transports.includes(baseline.transport)) {
      return baseline.transport;
    }
    return workspace.transports[0] ?? "";
  };

  const select = (object: FooterObject, key: string) => {
    setSelectedKey(key);
    setCheckoutTransport(transportFor(object));
    setCheckoutWarnings([]);
    action.clear();
  };

  const refreshAfterMutation = async () => {
    await Promise.all([
      data.refreshPackages(),
      data.refreshObjectChanges(),
      data.refreshLocalList?.({ force: true }),
      data.refreshCollisions(),
    ]);
  };

  const runObjectTask = (
    taskMeta: {
      readonly kind: string;
      readonly title: string;
      readonly subtitle?: string | undefined;
      readonly monoSubtitle?: boolean | undefined;
      readonly status?: string | undefined;
    },
    fn: Parameters<typeof action.run>[0],
  ) => {
    setBusyTask(taskMeta);
    return action.run(fn).finally(() => {
      setBusyTask((current) => (current === taskMeta ? null : current));
    });
  };

  const checkout = (object: FooterObject, transport: string) =>
    runObjectTask(
      {
        kind: "checkout",
        title: "Выгрузка объекта из SAP...",
        subtitle: `${objectTypeCode(object.type)} ${object.name}`,
        monoSubtitle: true,
        status: "Синхронизация с SAP и фиксация git-базы...",
      },
      async ({ isCurrent, signal }) => {
        const result = await client.request(
          "sap.checkoutClass",
          {
            workspaceId,
            number: transport,
            object: {
              type: object.type,
              name: object.name,
              ...(object.comparable !== undefined ? { comparable: object.comparable } : {}),
            },
            openDiff: true,
          },
          { signal },
        );
        if (!isCurrent()) return;
        setCheckoutWarnings(Array.isArray(result.warnings) ? result.warnings : []);
        if (result.status === "blocked") {
          return result.diffOpenError
            ? `${result.message} Не удалось открыть diff. ${result.diffOpenError}`
            : result.message;
        }
        if (!isCurrent()) return;
        await nav.refreshShellMetrics();
        if (!isCurrent()) return;
        await refreshAfterMutation();
        if (!isCurrent()) return;
        return result.created
          ? "Объект выгружен. Git-база зафиксирована."
          : "Объект совпадает с SAP. Git-база зафиксирована.";
      },
    );

  const compare = (object: FooterObject) =>
    runObjectTask(
      {
        kind: "compare",
        title: "Сравнение объекта с SAP...",
        subtitle: `${objectTypeCode(object.type)} ${object.name}`,
        monoSubtitle: true,
        status: "Загрузка актуальной версии из SAP...",
      },
      ({ isCurrent, signal }) =>
        launchers.compare(
          object,
          checkoutTransport || transportFor(object) || undefined,
          signal,
          isCurrent,
        ),
    );

  const openLocalDiff = (object: FooterObject) =>
    runObjectTask(
      {
        kind: "local-diff",
        title: "Проверка локальных изменений...",
        subtitle: `${objectTypeCode(object.type)} ${object.name}`,
        monoSubtitle: true,
        status: "Подготовка diff...",
      },
      ({ isCurrent, signal }) => launchers.localDiff(object, signal, isCurrent),
    );

  const openAllLocalDiff = () =>
    runObjectTask(
      {
        kind: "all-diff",
        title: "Проверка локальных изменений...",
        subtitle: "Все изменённые файлы worktree",
        status: "Подготовка сводного diff...",
      },
      ({ isCurrent, signal }) => launchers.allDiff(signal, isCurrent),
    );

  const openFileDiff = (change: SapLocalFileChange) =>
    runObjectTask(
      {
        kind: "file-diff",
        title: "Проверка изменений файла...",
        subtitle: localFileName(change.path),
        monoSubtitle: true,
        status: "Подготовка локального diff...",
      },
      async ({ isCurrent, signal }) => {
        const result = await client.request(
          "sap.local.diff",
          { workspaceId, path: change.path, side: change.side },
          { signal },
        );
        if (!isCurrent()) return;
        const payload = await loadDiffSnapshotPayload(
          client,
          workspaceId,
          { path: result.path },
          { signal },
        ).catch(() => null);
        if (!isCurrent()) return;
        if (payload) nav.openDiff(payload);
        return "Локальный diff открыт.";
      },
    );

  const mergeFile = (change: SapLocalFileChange) =>
    runObjectTask(
      {
        kind: "merge",
        title: "Слияние с версией SAP...",
        subtitle: localFileName(change.path),
        monoSubtitle: true,
        status: "Проверка конфликтов и обновление файла...",
      },
      async ({ isCurrent, signal }) => {
        const result = await client.request(
          "sap.local.merge",
          { workspaceId, path: change.path },
          { signal },
        );
        if (!isCurrent()) return;
        setMerge({ path: change.path, result });
        await refreshAfterMutation();
        return mergeSummary(result).text;
      },
    );

  const selectAllPreparable = () =>
    action.run(async ({ isCurrent, signal }) => {
      const result = await client.request(
        "sap.local.list",
        {
          workspaceId,
          offset: 0,
          selection: "all",
          committedOffset: 0,
          otherOffset: 0,
        },
        { signal },
      );
      if (!isCurrent()) return;
      const selectable = Array.isArray(result.selectable)
        ? result.selectable
        : (Array.isArray(result.files) ? result.files : []).filter((file) => file.canPrepare);
      setExtraCatalogue((current) => mergeChangeCatalogue(current, selectable));
      setSelectedPaths(new Set(selectable.map((change) => change.path)));
      return selectable.length
        ? `Выбрано файлов: ${selectable.length}`
        : "Нет файлов, доступных к загрузке.";
    });

  const openSource = (object: FooterObject) =>
    action.run(({ isCurrent, signal }) => launchers.source(object, signal, isCurrent));

  const openDefault = (object: FooterObject) =>
    action.run(({ isCurrent, signal }) => launchers.defaultOpen(object, signal, isCurrent));

  const openTable = (object: FooterObject, mode: "data" | "struct") =>
    action.run(({ isCurrent, signal }) => launchers.table(object, mode, signal, isCurrent));

  const openInspector = (object: FooterObject, kind: "class" | "where" | "unit" | "fm") =>
    action.run(({ isCurrent, signal }) => launchers.inspector(object, kind, signal, isCurrent));

  const openAtc = (object: FooterObject) => {
    const code = objectTypeCode(object.type);
    if (!isAtcCheckableObjectType(code)) return;
    if (code === "DEVC") {
      openAtcView(workspaceId, nav, { scopeKind: "package", packageName: object.name });
      return;
    }
    openAtcView(workspaceId, nav, {
      scopeKind: "object",
      objectType: code,
      objectName: object.name,
    });
  };

  const expansionOpts = { query, onlyChanged: effectiveOnlyChanged };

  const isPackageOpen = (group: UnifiedPackageGroup): boolean =>
    isPackageGroupOpen(group, treeExpansion, expansionOpts);

  const togglePackage = (group: UnifiedPackageGroup) => {
    setTreeExpansion((current) => togglePackageGroupExpansion(current, group, expansionOpts));
  };

  const isObjectFilesOpen = (item: UnifiedObjectItem): boolean =>
    isObjectFilesExpanded(item, treeExpansion, expansionOpts);

  const toggleObjectFiles = (key: string) => {
    const item = visibleGroups.flatMap((group) => group.objects).find((entry) => entry.key === key);
    setTreeExpansion((current) => toggleObjectFilesExpansion(current, key, item, expansionOpts));
  };

  const collapseAll = () => {
    setTreeExpansion(collapseAllObjectsTree(allGroups));
    setExpandedFilePath("");
  };

  const expandAll = () => {
    setTreeExpansion((current) => expandAllObjectsTree(current, visibleGroups));
  };

  const canCollapseAll = visibleGroups.some((group) => isPackageOpen(group));
  const canExpandAll = visibleGroups.some(
    (group) =>
      !isPackageOpen(group) ||
      group.objects.some((item) => item.files.length > 0 && !isObjectFilesOpen(item)),
  );

  const toggleFileSelected = (path: string, checked: boolean) => {
    setSelectedPaths((current) => {
      const next = new Set(current);
      if (checked) next.add(path);
      else next.delete(path);
      return next;
    });
  };

  const toggleObjectSelected = (paths: readonly string[], checked: boolean) => {
    setSelectedPaths((current) => {
      const next = new Set(current);
      for (const path of paths) {
        if (checked) next.add(path);
        else next.delete(path);
      }
      return next;
    });
  };

  const handleMenuOpenChange = (key: string, nextOpen: boolean) => {
    setMenuKey(nextOpen ? key : "");
  };

  const packages = data.packages;
  const showInitialSkeleton =
    packages === null && (data.packagesLoading ?? !data.packagesError) && allGroups.length === 0;
  const showInitialError = packages === null && !showInitialSkeleton && allGroups.length === 0;
  const showBulkActions = hasLocalChanges || selectedChanges.length > 0;
  const remainingFiles =
    Math.max(0, (data.localList?.total ?? 0) - (data.localList?.files.length ?? 0)) +
    Math.max(0, (data.localList?.other?.total ?? 0) - (data.localList?.other?.files.length ?? 0));

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden px-3.5 py-2.5">
        {action.error ? (
          <SapAlert onDismiss={action.clearError} title="Операция не выполнена" tone="danger">
            {action.error}
          </SapAlert>
        ) : null}
        {action.uncertain ? (
          <SapAlert title="Требуется сверка" tone="danger">
            {action.uncertain}
          </SapAlert>
        ) : null}
        {action.notice ? (
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={action.noticeSeq}
            onDismiss={action.clearNotice}
            tone="success"
          >
            {action.notice}
          </SapAlert>
        ) : null}
        {checkoutWarnings.length ? (
          <SapAlert title="Доступность в SAP" tone="warning">
            {checkoutWarnings.join(" ")}
          </SapAlert>
        ) : null}
        {data.packagesError ? (
          <SapAlert title="Не удалось обновить объекты SAP" tone="warning">
            {data.packagesError}
          </SapAlert>
        ) : null}
        {data.localListError ? (
          <SapAlert title="Не удалось прочитать локальные файлы" tone="warning">
            {data.localListError}
          </SapAlert>
        ) : null}
        {data.packagesIncomplete ? (
          <SapAlert tone="warning">Не удалось проверить пакеты части объектов.</SapAlert>
        ) : null}
        {data.hierarchyIncomplete ? (
          <SapAlert tone="warning">SAP не вернул полную иерархию пакетов.</SapAlert>
        ) : null}
        {data.packageFailures.length ? (
          <SapAlert title="Не удалось обновить часть запросов" tone="warning">
            {data.packageFailures.join(" ")}
          </SapAlert>
        ) : null}

        {formatPath ? (
          <LocalFormatBar
            client={client}
            key={formatPath}
            onApplied={() => {
              void refreshAfterMutation();
            }}
            onClose={() => setFormatPath("")}
            path={formatPath}
            workspaceId={workspaceId}
          />
        ) : null}

        {merge ? (
          <SapCard padding="sm">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">
                {localFileName(merge.path)} · {mergeSummary(merge.result).text}
              </span>
              <SapButton onClick={() => setMerge(null)} size="xs" variant="ghost">
                Скрыть
              </SapButton>
            </div>
            {merge.result.conflicts > 0 ? (
              <p className="mt-1 text-2xs text-warning-foreground tabular-nums">
                Конфликтов: {merge.result.conflicts}
              </p>
            ) : null}
          </SapCard>
        ) : null}

        {rollbackOpen ? (
          <LocalRollbackView
            client={client}
            onApplied={() => {
              setSelectedPaths(new Set());
              void refreshAfterMutation();
            }}
            onClose={() => setRollbackOpen(false)}
            workspaceId={workspaceId}
          />
        ) : null}

        {publishFiles ? (
          <WorktreePublishWizard
            client={client}
            files={publishFiles}
            nav={nav}
            onClose={() => setPublishFiles(null)}
            onPublished={() => {
              setSelectedPaths(new Set());
              void nav.refreshShellMetrics();
              void refreshAfterMutation();
            }}
            profile={workspace.profile}
            transports={transports}
            workspaceId={workspaceId}
          />
        ) : null}

        <div
          className="flex shrink-0 flex-wrap items-center justify-between gap-1.5"
          data-slot="worktree-objects-toolbar"
        >
          <div className="flex min-w-0 items-center gap-1.5">
            {showCheckboxSlot ? (
              <SapCheckbox
                checked={allVisibleSelected}
                className="shrink-0"
                label={<span className="sr-only">Выбрать все файлы к загрузке</span>}
                onCheckedChange={(checked) => {
                  if (checked) void selectAllPreparable();
                  else setSelectedPaths(new Set());
                }}
              />
            ) : null}
            <button
              aria-pressed={effectiveOnlyChanged}
              className={`inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-md border px-2 font-medium text-2xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                effectiveOnlyChanged
                  ? "border-warning/40 bg-warning/8 text-warning-foreground dark:bg-warning/16"
                  : "border-border/70 bg-background text-muted-foreground hover:bg-accent/60 hover:text-foreground"
              }`}
              data-slot="worktree-only-changed-toggle"
              onClick={() => setOnlyChanged(!effectiveOnlyChanged)}
              type="button"
            >
              <span>Только с правками</span>
              {totalCounts.changedObjects > 0 ? (
                <span className="inline-flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-warning/20 px-1 text-3xs text-warning-foreground tabular-nums">
                  {totalCounts.changedObjects}
                </span>
              ) : null}
            </button>
            {visibleGroups.length > 0 ? (
              <div
                className="inline-flex shrink-0 items-center gap-0.5"
                data-slot="worktree-tree-expand-controls"
              >
                <SapIconButton
                  disabled={!canExpandAll}
                  icon={ChevronsUpDownIcon}
                  label="Развернуть всё"
                  onClick={expandAll}
                  size="icon-sm"
                  variant="ghost"
                />
                <SapIconButton
                  disabled={!canCollapseAll}
                  icon={ChevronsDownUpIcon}
                  label="Свернуть всё"
                  onClick={collapseAll}
                  size="icon-sm"
                  variant="ghost"
                />
              </div>
            ) : null}
            {query ? (
              <span
                className="shrink-0 whitespace-nowrap text-2xs text-muted-foreground tabular-nums"
                data-slot="worktree-search-count"
              >
                {`Найдено ${visibleCounts.totalObjects} из ${totalCounts.totalObjects}`}
              </span>
            ) : null}
          </div>

          {showBulkActions ? (
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {hasLocalChanges ? (
                <SapButton
                  disabled={action.busy}
                  onClick={() => void openAllLocalDiff()}
                  pending={action.busy && busyTask?.kind === "all-diff"}
                  pendingLabel="Diff…"
                  size="xs"
                  variant="outline"
                >
                  <FileDiffIcon aria-hidden className="size-3" />
                  <span>Посмотреть все изменения</span>
                </SapButton>
              ) : null}
              {hasLocalChanges ? (
                <SapButton
                  disabled={action.busy}
                  onClick={() => setRollbackOpen(true)}
                  size="xs"
                  variant="destructive-outline"
                >
                  Откатить…
                </SapButton>
              ) : null}
              {showCheckboxSlot || selectedChanges.length > 0 ? (
                <SapButton
                  disabled={action.busy || selectedChanges.length === 0 || transports.length === 0}
                  onClick={() => setPublishFiles(selectedChanges)}
                  size="xs"
                >
                  {selectedChanges.length ? `К загрузке (${selectedChanges.length})` : "К загрузке"}
                </SapButton>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="relative min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-0.5">
          <div
            className={cn(action.busy && busyTask && "pointer-events-none select-none opacity-45")}
          >
            {showInitialSkeleton ? (
              <SapSkeleton className="h-10" label="Загружаем пакеты SAP" />
            ) : showInitialError ? (
              <SapEmptyState
                action={
                  <SapButton
                    loading={Boolean(data.packagesLoading)}
                    onClick={() => {
                      void refreshAfterMutation();
                    }}
                    size="sm"
                    variant="outline"
                  >
                    Повторить
                  </SapButton>
                }
                compact
                title="Не удалось загрузить объекты SAP"
              />
            ) : visibleGroups.length === 0 ? (
              effectiveOnlyChanged && totalCounts.totalObjects > 0 && !query ? (
                <SapEmptyState
                  action={
                    <SapButton onClick={() => setOnlyChanged(false)} size="sm" variant="outline">
                      Показать все объекты
                    </SapButton>
                  }
                  compact
                  title="Локальных правок нет"
                />
              ) : (
                <SapEmptyState
                  action={
                    allGroups.length === 0 ? (
                      <SapButton
                        loading={Boolean(data.packagesLoading)}
                        onClick={() => {
                          void refreshAfterMutation();
                        }}
                        size="sm"
                        variant="outline"
                      >
                        Обновить
                      </SapButton>
                    ) : undefined
                  }
                  compact
                  title={query ? "Ничего не найдено" : "Объектов пока нет"}
                />
              )
            ) : (
              <div className="flex flex-col gap-1">
                {visibleGroups.map((group) => {
                  const open = isPackageOpen(group);
                  return (
                    <div
                      className="flex flex-col"
                      data-slot="worktree-package-group"
                      key={group.id}
                    >
                      <button
                        aria-expanded={open}
                        className="flex min-h-7.5 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60"
                        onClick={() => togglePackage(group)}
                        type="button"
                      >
                        {open ? (
                          <ChevronDownIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        ) : (
                          <ChevronRightIcon
                            aria-hidden
                            className="size-3.5 shrink-0 text-muted-foreground"
                          />
                        )}
                        <FolderIcon
                          aria-hidden
                          className={`size-3.5 shrink-0 ${
                            group.isSyntheticLocal
                              ? "text-info-foreground"
                              : "text-muted-foreground"
                          }`}
                        />
                        <span
                          className={`min-w-0 flex-1 truncate font-medium text-xs ${
                            group.isSyntheticLocal ? "" : "font-mono"
                          }`}
                        >
                          {group.name}
                        </span>
                        {group.changedCount > 0 ? (
                          <SapBadge size="sm" variant="warning">
                            {group.changedCount}
                          </SapBadge>
                        ) : null}
                        <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                          {group.objects.length}
                        </span>
                      </button>

                      {open ? (
                        <div className="ml-3 flex flex-col border-border/50 border-l pl-1.5">
                          {group.objects.map((item) => (
                            <ObjectRow
                              busy={action.busy}
                              canPublish={transports.length > 0}
                              expandedFilePath={expandedFilePath}
                              filesExpanded={isObjectFilesOpen(item)}
                              item={item}
                              key={item.key}
                              menuKey={menuKey}
                              onCheckout={(object, tr) => void checkout(object, tr)}
                              onCompare={(object) => void compare(object)}
                              onDefaultOpen={(object) => void openDefault(object)}
                              onDefinition={(object) =>
                                nav.openObjectDefinition({ name: object.name, type: object.type })
                              }
                              onFormatFile={(path) => setFormatPath(path)}
                              onHistory={(object) =>
                                nav.openHistory({ name: object.name, type: object.type })
                              }
                              onInspector={(object, kind) => void openInspector(object, kind)}
                              onAtc={openAtc}
                              onChangePackage={(object) =>
                                setChangePackageTarget({
                                  objectType: object.type,
                                  objectName: object.name,
                                  currentPackage: object.packageName,
                                })
                              }
                              onLocalDiff={(object) => void openLocalDiff(object)}
                              onMenuOpenChange={handleMenuOpenChange}
                              onMergeFile={(change) => void mergeFile(change)}
                              onOpenFileDiff={(change) => void openFileDiff(change)}
                              onOpenLocalFile={(path) => nav.openLocalFile(path)}
                              onOpenSource={(object) => void openSource(object)}
                              onOpenTransport={(tr) =>
                                nav.openTransport
                                  ? nav.openTransport({ trkorr: tr })
                                  : nav.openWorktreeTab("transports", tr)
                              }
                              onPublishFile={(change) => setPublishFiles([change])}
                              onSelect={select}
                              onSelectTransport={setCheckoutTransport}
                              onTable={(object, mode) => void openTable(object, mode)}
                              onToggleFileActions={(path) =>
                                setExpandedFilePath((current) => (current === path ? "" : path))
                              }
                              onToggleFileSelected={toggleFileSelected}
                              onToggleFiles={toggleObjectFiles}
                              onToggleObjectSelected={toggleObjectSelected}
                              selectedKey={selectedKey}
                              selectedPaths={selectedPaths}
                              selectedTransport={checkoutTransport}
                              showCheckboxSlot={showCheckboxSlot}
                              workspace={workspace}
                            />
                          ))}
                        </div>
                      ) : null}
                    </div>
                  );
                })}

                {remainingFiles > 0 ? (
                  <p className="px-2 py-1 text-3xs text-muted-foreground tabular-nums">
                    {`Показана первая страница локальных файлов (ещё ${remainingFiles}). Уточните фильтр для поиска нужного файла.`}
                  </p>
                ) : null}
              </div>
            )}
          </div>
          {action.busy && busyTask ? (
            <SapCardProgressOverlay
              monoSubtitle={busyTask.monoSubtitle}
              status={busyTask.status}
              subtitle={busyTask.subtitle}
              title={busyTask.title}
            />
          ) : null}
        </div>
      </div>
      <ChangePackageDialog
        client={client}
        defaultTransport={workspace.transports[0]}
        onChanged={() => {
          void Promise.all([
            data.refreshPackages(),
            data.refreshObjectChanges(),
            data.refreshLocalList?.({ force: true }),
            nav.refreshShellMetrics(),
          ]);
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setChangePackageTarget(null);
        }}
        open={changePackageTarget !== null}
        target={changePackageTarget}
        transports={transports
          .filter((tr) => tr.status === "D")
          .map((tr) => ({ number: tr.number, text: tr.text, status: tr.status }))}
        workspaceId={workspaceId}
      />
    </div>
  );
}
