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
        onError: (msg) => setStatusMessage({ tone: "danger", text: msg }),
        onInfo: (msg) => setStatusMessage({ tone: "info", text: msg }),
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

  const buildMenuGroups = (obj: UnifiedObjectItem): readonly SapObjectActionGroup[] => {
    const type = objectTypeCode(obj.type);
    const target = { type, name: obj.name };
    const atcEligible = isAtcCheckableObjectType(type);
    const isPublishedInDev = obj.syncStatus === "in_dev" || obj.syncStatus === "dev_and_local";
    const items: SapObjectActionGroup["items"][number][] = [
      {
        id: "open-source",
        label: "Открыть исходник",
        icon: Code2Icon,
        onSelect: () => void launchers.openSource(target),
      },
      {
        id: "open-diff",
        label: "Открыть Diff",
        icon: FileDiffIcon,
        onSelect: () => void launchers.openDiff(target),
      },
    ];
    if (isClassObject(type)) {
      items.push({
        id: "open-class",
        label: "Обзор класса",
        icon: LayersIcon,
        onSelect: () => void launchers.openClassOverview(target),
      });
    }
    if (isTableObject(type)) {
      items.push({
        id: "open-table",
        label: "Открыть таблицу",
        icon: TableIcon,
        onSelect: () => launchers.openTable(target),
      });
    }
    if (isDefinitionObject(type)) {
      items.push({
        id: "open-ddic",
        label: "Определение DDIC",
        icon: LayersIcon,
        onSelect: () => launchers.openDefinition(target),
      });
    }
    items.push(
      {
        id: "where-used",
        label: "Где используется",
        icon: WaypointsIcon,
        onSelect: () => void launchers.openWhereUsed(target),
      },
      {
        id: "history",
        label: "История версий",
        icon: HistoryIcon,
        onSelect: () => launchers.openHistory(target),
      },
    );
    if (isUnitObject(type)) {
      items.push({
        id: "run-unit",
        label: "Запустить ABAP Unit",
        icon: PlayIcon,
        onSelect: () => void launchers.runUnit(target),
      });
    }
    if (atcEligible && isPublishedInDev) {
      items.push({
        id: "run-atc",
        label: "Проверить ATC",
        icon: ShieldCheckIcon,
        onSelect: () => void launchers.runAtc(target),
      });
    }
    return [{ id: "actions", items }];
  };

  return (
    <div
      className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto p-2.5"
      data-slot="sap-worktree-objects-tab"
    >
      <div className="flex items-center justify-between gap-2">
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

      {filtered.length === 0 ? (
        <SapEmptyState
          compact
          title={
            onlyChanged
              ? "Нет изменённых объектов"
              : (data.packages?.length ?? 0) > 0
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
                    setExpansion((prev) => togglePackageGroupExpansion(prev, group, filterOpts))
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
                      const atcEligible = isAtcCheckableObjectType(type);
                      const isPublishedInDev =
                        obj.syncStatus === "in_dev" || obj.syncStatus === "dev_and_local";
                      const hint =
                        atcEligible && !isPublishedInDev
                          ? "ATC доступна после публикации в DEV"
                          : undefined;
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
                            groups={buildMenuGroups(obj)}
                            hint={hint}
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
