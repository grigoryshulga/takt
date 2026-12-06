import { CheckCircle2Icon, FileTextIcon, SettingsIcon } from "lucide-react";
import type { MainTab, TargetProfile } from "../core/models";
import { SapIconButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapTabs } from "../core/ui/SapTabs";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";

export interface WorktreeHeaderCounts {
  readonly objects: number;
  readonly transports: number;
  readonly local: number;
  readonly approvals: number;
}

export interface WorktreeHeaderProps {
  readonly profile: TargetProfile;
  readonly activeTab: MainTab;
  readonly counts: WorktreeHeaderCounts;
  readonly filter: string;
  readonly disabled?: boolean | undefined;
  onTabChange(tab: MainTab): void;
  onFilterChange(value: string): void;
  onCloseTask(): void;
  onOpenHistory(): void;
  onOpenSettings(): void;
}

const filterPlaceholders: Readonly<Record<MainTab, string>> = {
  objects: "Поиск по имени, типу или пакету",
  transports: "Поиск по номеру или описанию",
  local: "Поиск по файлу",
  approvals: "Поиск по объекту или запросу",
};

export function WorktreeHeader({
  profile,
  activeTab,
  counts,
  filter,
  disabled = false,
  onTabChange,
  onFilterChange,
  onCloseTask,
  onOpenHistory,
  onOpenSettings,
}: WorktreeHeaderProps) {
  return (
    <div className="flex shrink-0 flex-col gap-1.5 border-border/64 border-b px-2 py-1.5">
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-semibold text-xs">SAP Worktree</span>
        <SapTargetBadge emphasizePrd profile={profile} />
        <span className="min-w-0 flex-1" />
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
        <SapIconButton
          disabled={disabled}
          icon={SettingsIcon}
          label="Настройки SAP"
          onClick={onOpenSettings}
          size="icon-sm"
        />
      </div>
      <SapTabs
        ariaLabel="Разделы SAP Worktree"
        items={[
          { id: "objects", label: "Объекты", badge: counts.objects },
          { id: "transports", label: "Транспорты", badge: counts.transports },
          { id: "local", label: "Правки", badge: counts.local },
          { id: "approvals", label: "Подтверждения", badge: counts.approvals },
        ]}
        onValueChange={(id) => onTabChange(id as MainTab)}
        size="sm"
        value={activeTab}
      />
      <SapInput
        aria-label="Фильтр"
        disabled={disabled}
        onChange={(event) => onFilterChange(event.currentTarget.value)}
        placeholder={filterPlaceholders[activeTab]}
        type="search"
        value={filter}
      />
    </div>
  );
}
