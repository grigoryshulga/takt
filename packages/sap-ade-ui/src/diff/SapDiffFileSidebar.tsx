import { ChevronsDownUpIcon, ChevronsUpDownIcon, FileIcon, FilterXIcon } from "lucide-react";
import type { DiffFileEntry } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { cn } from "../core/ui/cn";

const statusLabels: Readonly<Record<string, string>> = {
  added: "Добавлен",
  deleted: "Удалён",
  modified: "Изменён",
  renamed: "Переименован",
  unchanged: "Без изменений",
};

function fileTitle(file: DiffFileEntry): string {
  const object = file.object;
  if (!object) return file.path;
  return [object.name, file.block].filter(Boolean).join(" · ");
}

export interface SapDiffFileSidebarProps {
  readonly files: readonly DiffFileEntry[];
  readonly total: number;
  readonly selectedPath: string | null;
  readonly onSelect: (path: string) => void;
  readonly collapsedPaths: ReadonlySet<string>;
  readonly onToggleCollapse: (path: string) => void;
  readonly onCollapseAll: (collapsed: boolean) => void;
  readonly filter: string;
  readonly onFilterChange: (filter: string) => void;
  readonly className?: string | undefined;
}

export function SapDiffFileSidebar({
  files,
  total,
  selectedPath,
  onSelect,
  collapsedPaths,
  onToggleCollapse,
  onCollapseAll,
  filter,
  onFilterChange,
  className,
}: SapDiffFileSidebarProps) {
  const allCollapsed = files.length > 0 && files.every((file) => collapsedPaths.has(file.path));
  return (
    <aside
      className={cn(
        "flex min-h-0 w-60 shrink-0 flex-col gap-1 border-border/64 border-r bg-card/40",
        className,
      )}
    >
      <div className="flex items-center gap-1 px-2 pt-2">
        <span className="min-w-0 flex-1 truncate font-medium text-xs">
          Файлы{" "}
          <span className="text-muted-foreground tabular-nums">
            {files.length}/{total}
          </span>
        </span>
        {filter ? (
          <SapIconButton
            icon={FilterXIcon}
            label="Сбросить фильтр"
            onClick={() => onFilterChange("")}
            size="icon-sm"
          />
        ) : null}
        <SapIconButton
          icon={allCollapsed ? ChevronsUpDownIcon : ChevronsDownUpIcon}
          label={allCollapsed ? "Развернуть все файлы" : "Свернуть все файлы"}
          onClick={() => onCollapseAll(!allCollapsed)}
          size="icon-sm"
        />
      </div>
      <div className="px-2">
        <SapInput
          aria-label="Фильтр файлов"
          onChange={(event) => onFilterChange(event.currentTarget.value)}
          placeholder="Фильтр файлов"
          type="search"
          value={filter}
        />
      </div>
      <ul className="min-h-0 flex-1 overflow-y-auto px-1 pb-2">
        {files.length === 0 ? (
          <li className="px-2 py-3 text-muted-foreground text-xs">Файлы не найдены.</li>
        ) : (
          files.map((file) => {
            const collapsed = collapsedPaths.has(file.path);
            const selected = file.path === selectedPath;
            const title = fileTitle(file);
            return (
              <li className="min-w-0" key={file.path}>
                <div
                  className={cn(
                    "flex min-w-0 items-center gap-1 rounded-md px-1",
                    selected ? "bg-accent" : "hover:bg-accent/60",
                  )}
                >
                  <button
                    aria-current={selected ? "true" : undefined}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onSelect(file.path)}
                    type="button"
                  >
                    {file.object ? (
                      <SapObjectIcon type={file.object.type} />
                    ) : (
                      <FileIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex min-w-0 items-center gap-1">
                        {file.stepIndex ? (
                          <span className="shrink-0 text-muted-foreground text-2xs tabular-nums">
                            #{file.stepIndex}
                          </span>
                        ) : null}
                        <span className="min-w-0 truncate font-medium text-xs">{title}</span>
                      </span>
                      <span className="flex min-w-0 items-center gap-1 text-muted-foreground text-2xs">
                        <span className="min-w-0 truncate">{file.path}</span>
                        <span className="shrink-0 text-2xs">
                          {statusLabels[file.status] ?? file.status}
                        </span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 tabular-nums">
                      <span className="text-success-foreground text-2xs">+{file.added}</span>
                      <span className="text-error-foreground text-2xs">-{file.deleted}</span>
                    </span>
                  </button>
                  <button
                    aria-expanded={!collapsed}
                    aria-label={collapsed ? `Развернуть ${file.path}` : `Свернуть ${file.path}`}
                    className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onToggleCollapse(file.path)}
                    type="button"
                  >
                    <ChevronsUpDownIcon aria-hidden className="size-3" />
                  </button>
                </div>
                {file.after ? (
                  <div className="pl-7">
                    <SapBadge size="sm" variant="warning">
                      {file.after}
                    </SapBadge>
                  </div>
                ) : null}
              </li>
            );
          })
        )}
      </ul>
      {files.length > 0 ? (
        <div className="shrink-0 border-border/64 border-t p-1.5">
          <SapButton
            className="w-full"
            onClick={() => onCollapseAll(!allCollapsed)}
            size="xs"
            variant="ghost"
          >
            {allCollapsed ? "Развернуть все" : "Свернуть все"}
          </SapButton>
        </div>
      ) : null}
    </aside>
  );
}
