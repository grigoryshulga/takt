import { CheckCircle2Icon, FileTextIcon } from "lucide-react";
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
  onTabChange(tab: MainTab): void;
  onFilterChange(value: string): void;
  onCloseTask(): void;
  onOpenHistory(): void;
  onOpenSettings?(): void;
}

const filterPlaceholders: Readonly<Record<MainTab, string>> = {
  objects: "Поиск по имени, типу или пакету",
  transports: "Поиск по номеру или описанию",
  local: "Поиск по файлу",
  approvals: "Поиск по объекту или запросу",
};

export function WorktreeHeader({
  activeTab,
  counts,
  filter,
  disabled = false,
  onTabChange,
  onFilterChange,
  onCloseTask,
  onOpenHistory,
}: WorktreeHeaderProps) {
  const selectedTab: MainTab = activeTab === "local" ? "objects" : activeTab;

  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-border/60 border-b bg-background">
      <div className="flex min-w-0 items-center justify-between gap-1.5 px-2.5 pt-1.5">
        <SapTabs
          ariaLabel="Разделы SAP Worktree"
          className="min-w-0 flex-1"
          items={[
            {
              id: "objects",
              label: "Объекты",
              ...(counts.local > 0 ? { badge: counts.local } : {}),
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
        <div className="flex shrink-0 items-center gap-0.5">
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
      <div className="px-2.5 pb-1.5">
        <SapSearchInput
          aria-label="Фильтр"
          className="h-7 rounded-md text-xs sm:h-7"
          disabled={disabled}
          onChange={(event) => onFilterChange(event.currentTarget.value)}
          placeholder={filterPlaceholders[activeTab]}
          value={filter}
        />
      </div>
    </div>
  );
}
