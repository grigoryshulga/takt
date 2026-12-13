import { ChevronsDownUpIcon, ChevronsUpDownIcon, FileIcon, FilterXIcon } from "lucide-react";
import type { DiffFileEntry } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapIconButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapObjectIcon } from "../core/ui/SapObjectIcon";
import { cn } from "../core/ui/cn";
import { DeferredSyntaxBadge } from "../worktree/DeferredSyntaxBadge";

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
        "flex min-h-0 w-52 shrink-0 flex-col border-border/60 border-r bg-sidebar/75",
        className,
      )}
      data-slot="sap-diff-file-sidebar"
    >
      <div className="flex shrink-0 items-center gap-1 border-border/60 border-b px-2.5 py-1.5">
        <span className="min-w-0 flex-1 truncate font-medium font-mono text-3xs text-muted-foreground uppercase tracking-wide">
          Файлы{" "}
          <span className="tabular-nums">
            ({files.length}/{total})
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
      <div className="shrink-0 border-border/50 border-b px-2 py-1.5">
        <SapInput
          aria-label="Фильтр файлов"
          className="h-7 rounded-md px-2 text-xs sm:h-7"
          onChange={(event) => onFilterChange(event.currentTarget.value)}
          placeholder="Фильтр файлов"
          type="search"
          value={filter}
        />
      </div>
      <ul className="min-h-0 flex-1 space-y-0.5 overflow-y-auto p-1">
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
                    "flex min-w-0 items-center gap-1 rounded-md px-2 py-1 transition-colors",
                    selected
                      ? "bg-sidebar-row-selected text-foreground"
                      : "hover:bg-sidebar-row-hover",
                  )}
                >
                  <button
                    aria-current={selected ? "true" : undefined}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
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
                          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                            #{file.stepIndex}
                          </span>
                        ) : null}
                        <span
                          className={cn(
                            "min-w-0 truncate font-medium text-xs",
                            file.object && "font-mono",
                          )}
                        >
                          {title}
                        </span>
                      </span>
                      <span className="flex min-w-0 items-center gap-1 text-2xs text-muted-foreground">
                        <span className="min-w-0 truncate font-mono">{file.path}</span>
                        <span className="shrink-0">{statusLabels[file.status] ?? file.status}</span>
                      </span>
                    </span>
                    <span className="flex shrink-0 items-center gap-1 font-mono text-3xs tabular-nums">
                      <span className="text-diff-addition-foreground">+{file.added}</span>
                      <span className="text-diff-deletion-foreground">-{file.deleted}</span>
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
                {file.syntaxMode === "deferred_upstream" ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-1 pt-0.5 pr-2 pl-7">
                    <DeferredSyntaxBadge afterLabel={file.after} dependsOn={file.dependsOn} />
                    {file.dependsOn?.length ? (
                      <span className="min-w-0 truncate font-mono text-3xs text-muted-foreground">
                        {file.dependsOn.join(", ")}
                      </span>
                    ) : file.after ? (
                      <span className="min-w-0 truncate text-3xs text-muted-foreground">
                        {file.after}
                      </span>
                    ) : null}
                  </div>
                ) : file.after ? (
                  <div className="pt-0.5 pl-7">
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
    </aside>
  );
}
