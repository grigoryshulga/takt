import {
  ChevronDownIcon,
  ChevronRightIcon,
  Code2Icon,
  FileDiffIcon,
  FolderIcon,
  HistoryIcon,
  LayersIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldCheckIcon,
  TableIcon,
  WaypointsIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { isAtcCheckableObjectType } from "../atc/atcModel";
import type { SapLaneNavigation } from "../core/laneContracts";
import { objectTypeCode, type Workspace } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapObjectActionMenu, type SapObjectActionGroup } from "../core/ui/SapObjectActionMenu";
import { SapObjectIcon, sapObjectToneClass } from "../core/ui/SapObjectIcon";
import { cn } from "../core/ui/cn";
import { createObjectLaunchers } from "./objectLaunchers";
import {
  buildUnifiedObjectTree,
  changeKindMeta,
  countUnifiedObjects,
  createEmptyObjectsTreeExpansion,
  filterUnifiedObjectTree,
  isPackageGroupOpen,
  togglePackageGroupExpansion,
  type ObjectsTreeExpansionState,
  type UnifiedObjectItem,
} from "./unifiedObjectsModel";
import type { WorktreeData } from "./useWorktreeChanges";
import { isClassObject, isDefinitionObject, isTableObject, isUnitObject } from "./worktreeHelpers";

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

export function WorktreeObjectsTab({
  workspaceId,
  workspace,
  client,
  nav,
  data,
  filter,
  onlyChanged = false,
  onOnlyChangedChange,
}: WorktreeObjectsTabProps) {
  const [expansion, setExpansion] = useState<ObjectsTreeExpansionState>(
    createEmptyObjectsTreeExpansion,
  );
  const [statusMessage, setStatusMessage] = useState<{
    tone: "info" | "danger";
    text: string;
  } | null>(null);

  const launchers = useMemo(
    () =>
      createObjectLaunchers({
        client,
        nav,
        workspaceId,
        onError: (text) => setStatusMessage({ tone: "danger", text }),
        onInfo: (text) => setStatusMessage({ tone: "info", text }),
      }),
    [client, nav, workspaceId],
  );

  const tree = useMemo(
    () =>
      buildUnifiedObjectTree({
        packages: data.packages,
        objectChanges: data.objectChanges,
        packageTransport: data.packageTransport,
        baselines: workspace.baselines,
      }),
    [data.objectChanges, data.packageTransport, data.packages, workspace.baselines],
  );
  const filterOpts = useMemo(() => ({ query: filter, onlyChanged }), [filter, onlyChanged]);
  const filtered = useMemo(() => filterUnifiedObjectTree(tree, filterOpts), [filterOpts, tree]);
  const counts = useMemo(() => countUnifiedObjects(filtered), [filtered]);

  const menuFor = (obj: UnifiedObjectItem): readonly SapObjectActionGroup[] => {
    const type = objectTypeCode(obj.type);
    const t = { type, name: obj.name };
    const inDev = obj.syncStatus === "in_dev" || obj.syncStatus === "dev_and_local";
    const defs = [
      ["open-source", "Открыть исходник", Code2Icon, () => void launchers.openSource(t), true],
      ["open-diff", "Открыть Diff", FileDiffIcon, () => void launchers.openDiff(t), true],
      [
        "open-class",
        "Обзор класса",
        LayersIcon,
        () => void launchers.openClassOverview(t),
        isClassObject(type),
      ],
      [
        "open-table",
        "Открыть таблицу",
        TableIcon,
        () => launchers.openTable(t),
        isTableObject(type),
      ],
      [
        "open-ddic",
        "Определение DDIC",
        LayersIcon,
        () => launchers.openDefinition(t),
        isDefinitionObject(type),
      ],
      [
        "where-used",
        "Где используется",
        WaypointsIcon,
        () => void launchers.openWhereUsed(t),
        true,
      ],
      ["history", "История версий", HistoryIcon, () => launchers.openHistory(t), true],
      [
        "run-unit",
        "Запустить ABAP Unit",
        PlayIcon,
        () => void launchers.runUnit(t),
        isUnitObject(type),
      ],
      [
        "run-atc",
        "Проверить ATC",
        ShieldCheckIcon,
        () => void launchers.runAtc(t),
        isAtcCheckableObjectType(type) && inDev,
      ],
    ] as const;
    return [
      {
        id: "actions",
        items: defs
          .filter((d) => d[4])
          .map(([id, label, icon, onSelect]) => ({ id, label, icon, onSelect })),
      },
    ];
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5"
      data-slot="sap-worktree-objects-tab"
    >
      <div className="flex items-center justify-between gap-2" data-slot="worktree-objects-toolbar">
        <div className="flex items-center gap-1.5 font-mono text-2xs text-muted-foreground tabular-nums">
          <span>{`Объектов: ${counts.totalObjects}`}</span>
          {counts.changedObjects > 0 ? (
            <SapBadge size="sm" variant="outline">{`Изм.: ${counts.changedObjects}`}</SapBadge>
          ) : null}
        </div>
        <div className="flex items-center gap-1">
          {onOnlyChangedChange ? (
            <SapButton
              aria-pressed={onlyChanged}
              onClick={() => onOnlyChangedChange(!onlyChanged)}
              size="xs"
              variant={onlyChanged ? "secondary" : "ghost"}
            >
              Изменённые
            </SapButton>
          ) : null}
          <SapButton
            aria-label="Обновить объекты"
            onClick={() => void data.refreshPackages()}
            size="xs"
            variant="ghost"
          >
            <RefreshCwIcon aria-hidden className="size-3.5" />
          </SapButton>
        </div>
      </div>

      {data.packagesError ? (
        <SapAlert size="compact" tone="danger">
          {data.packagesError}
        </SapAlert>
      ) : null}
      {statusMessage ? (
        <SapAlert onDismiss={() => setStatusMessage(null)} size="compact" tone={statusMessage.tone}>
          {statusMessage.text}
        </SapAlert>
      ) : null}

      {!filtered.length ? (
        <SapEmptyState
          compact
          title={
            onlyChanged
              ? "Нет изменённых объектов"
              : data.packages?.length
                ? "Объекты не найдены"
                : "Пакеты не привязаны"
          }
        />
      ) : (
        <div className="flex flex-col gap-1.5">
          {filtered.map((group) => {
            const open = isPackageGroupOpen(group, expansion, filterOpts);
            return (
              <div className="rounded-md border border-border/60 bg-card/30" key={group.id}>
                <button
                  className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-muted/40"
                  onClick={() =>
                    setExpansion((p) => togglePackageGroupExpansion(p, group, filterOpts))
                  }
                  type="button"
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    {open ? (
                      <ChevronDownIcon aria-hidden className="size-3.5 shrink-0" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3.5 shrink-0" />
                    )}
                    <FolderIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="truncate font-mono font-medium">{group.name}</span>
                  </span>
                  <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
                    {group.objects.length}
                  </span>
                </button>
                {open ? (
                  <div className="divide-y divide-border/40 border-t border-border/50">
                    {group.objects.map((obj) => {
                      const type = objectTypeCode(obj.type);
                      const glyph = obj.changeKind ? changeKindMeta(obj.changeKind) : null;
                      const inDev =
                        obj.syncStatus === "in_dev" || obj.syncStatus === "dev_and_local";
                      return (
                        <div
                          className="flex min-w-0 items-center justify-between gap-2 px-2.5 py-1.5 hover:bg-accent/40"
                          key={obj.key}
                        >
                          <button
                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                            onClick={() => void launchers.openSource({ type, name: obj.name })}
                            type="button"
                          >
                            <SapObjectIcon
                              className={cn("size-3.5 shrink-0", sapObjectToneClass(type))}
                              type={type}
                            />
                            <span className="truncate font-mono text-xs">{obj.name}</span>
                            <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                              {type}
                            </span>
                            {glyph ? (
                              <SapBadge size="sm" variant="outline">
                                {glyph.label}
                              </SapBadge>
                            ) : null}
                          </button>
                          <SapObjectActionMenu
                            groups={menuFor(obj)}
                            hint={
                              isAtcCheckableObjectType(type) && !inDev
                                ? "ATC доступна после публикации в DEV"
                                : undefined
                            }
                            objectType={type}
                            title={obj.name}
                          />
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
