import { CheckCircle2Icon, FileTextIcon, RefreshCwIcon } from "lucide-react";
import type { MainTab, TargetProfile } from "../core/models";
import { SapIconButton } from "../core/ui/SapButton";
import { SapSearchInput } from "../core/ui/SapInput";
import { SapTabs } from "../core/ui/SapTabs";

export interface WorktreeHeaderCounts {
  readonly objects: number;
  readonly transports: number;
  readonly local: number;
  readonly approvals: number;
}

export interface WorktreeHeaderProps {
  readonly profile?: TargetProfile | undefined;
  readonly activeTab: MainTab;
  readonly counts: WorktreeHeaderCounts;
  readonly filter: string;
  readonly disabled?: boolean | undefined;
  readonly refreshing?: boolean | undefined;
  readonly refreshLabel?: string | undefined;
  onTabChange(tab: MainTab): void;
  onFilterChange(value: string): void;
  onRefresh?(): void;
  onCloseTask(): void;
  onOpenHistory(): void;
  onOpenSettings?(): void;
}

const filterPlaceholders: Readonly<Record<MainTab, string>> = {
  objects: "Поиск по имени, файлу, пакету или запросу",
  transports: "Поиск по номеру или описанию",
  local: "Поиск по имени, файлу, пакету или запросу",
  approvals: "Поиск по объекту или запросу",
};

const defaultRefreshLabels: Readonly<Record<MainTab, string>> = {
  objects: "Обновить объекты и локальные правки",
  transports: "Обновить запросы SAP",
  local: "Обновить объекты и локальные правки",
  approvals: "Обновить подтверждения",
};

export function WorktreeHeader({
  activeTab,
  counts,
  filter,
  disabled = false,
  refreshing = false,
  refreshLabel,
  onTabChange,
  onFilterChange,
  onRefresh,
  onCloseTask,
  onOpenHistory,
}: WorktreeHeaderProps) {
  const selectedTab: MainTab = activeTab === "local" ? "objects" : activeTab;

  return (
    <div className="flex shrink-0 flex-col gap-2 border-border/60 border-b bg-background">
      <div className="flex min-w-0 items-center justify-between gap-2 px-3.5 pt-2.5">
        <SapTabs
          ariaLabel="Разделы SAP Worktree"
          className="min-w-0 flex-1"
          items={[
            {
              id: "objects",
              label: "Объекты",
              ...(counts.objects > 0 ? { badge: counts.objects } : {}),
            },
            {
              id: "transports",
              label: "Запросы",
              ...(counts.transports > 0 ? { badge: counts.transports } : {}),
            },
            {
              id: "approvals",
              label: "Подтверждения",
              ...(counts.approvals > 0
                ? { badge: counts.approvals, badgeTone: "warning" as const }
                : {}),
            },
          ]}
          onValueChange={(id) => onTabChange(id as MainTab)}
          size="sm"
          value={selectedTab}
        />
        <div className="flex shrink-0 items-center gap-1">
          {onRefresh ? (
            <SapIconButton
              disabled={disabled || refreshing}
              icon={RefreshCwIcon}
              label={refreshLabel ?? defaultRefreshLabels[selectedTab]}
              onClick={onRefresh}
              size="icon-sm"
            />
          ) : null}
          <SapIconButton
            disabled={disabled}
            icon={CheckCircle2Icon}
            label="Закрыть SAP-задачу"
            onClick={onCloseTask}
            size="icon-sm"
          />
          <SapIconButton
            disabled={disabled}
            icon={FileTextIcon}
            label="Итоги SAP-задач"
            onClick={onOpenHistory}
            size="icon-sm"
          />
        </div>
      </div>
      <div className="px-3.5 pb-2.5">
        <SapSearchInput
          aria-label="Фильтр"
          className="h-8 rounded-lg text-xs sm:h-8"
          disabled={disabled}
          onChange={(event) => onFilterChange(event.currentTarget.value)}
          placeholder={filterPlaceholders[selectedTab]}
          value={filter}
        />
      </div>
    </div>
  );
}
