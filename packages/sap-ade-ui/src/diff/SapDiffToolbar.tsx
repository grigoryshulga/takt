import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  Columns2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderTreeIcon,
  HashIcon,
  MoreHorizontalIcon,
  PackageIcon,
  RefreshCwIcon,
  Rows2Icon,
  SearchIcon,
  UnfoldVerticalIcon,
  WrapTextIcon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useState } from "react";
import { hunkCounter, type DiffApproval } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEnvSwitcher, type SapLandscapeEnvironmentsMap } from "../core/ui/SapEnvSwitcher";
import { SapInput } from "../core/ui/SapInput";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";

export const expandContextUnavailableMessage =
  "Полный контекст недоступен: снимок содержит только изменённые фрагменты";
export type SapDiffCompareBase = "GIT" | "TEST" | "PRD";

export interface SapDiffToolbarProps {
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
  readonly canNavigateBack?: boolean | undefined;
  readonly canNavigateForward?: boolean | undefined;
  readonly onNavigateBack?: (() => void) | undefined;
  readonly onNavigateForward?: (() => void) | undefined;
  readonly backHistoryLabel?: string | undefined;
  readonly forwardHistoryLabel?: string | undefined;
  readonly displayRef?: string | undefined;
  readonly title: string;
  readonly transport?: string | null | undefined;
  readonly environmentTone: NonNullable<DiffApproval["environmentTone"]>;
  readonly compareBase?: SapDiffCompareBase | undefined;
  readonly onCompareBaseChange?: ((next: SapDiffCompareBase) => void) | undefined;
  readonly compareEnvironments?: SapLandscapeEnvironmentsMap | null | undefined;
  readonly compareBusy?: boolean | undefined;
  readonly totalAdded: number;
  readonly totalDeleted: number;
  readonly layout: "split" | "unified";
  readonly onLayoutChange: (layout: "split" | "unified") => void;
  readonly wrap: boolean;
  readonly onWrapChange: (wrap: boolean) => void;
  readonly lineNumbers: boolean;
  readonly onLineNumbersChange: (lineNumbers: boolean) => void;
  readonly canExpandContext: boolean;
  readonly expandContext: boolean;
  readonly onExpandContextChange: (expandContext: boolean) => void;
  readonly findOpen: boolean;
  readonly onFindOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly matchCount: number;
  readonly activeMatch?: number | undefined;
  readonly onPreviousMatch?: (() => void) | undefined;
  readonly onNextMatch?: (() => void) | undefined;
  readonly activeHunk: number;
  readonly hunkCount: number;
  readonly onPreviousHunk: () => void;
  readonly onNextHunk: () => void;
  readonly canOpenSource: boolean;
  readonly onOpenSource: () => void;
  readonly canRefresh: boolean;
  readonly onRefresh: () => void;
  readonly busy: boolean;
  readonly fileCount?: number | undefined;
  readonly canToggleSidebar?: boolean | undefined;
  readonly sidebarOpen?: boolean | undefined;
  readonly onSidebarOpenChange?: ((open: boolean) => void) | undefined;
  readonly onExportPatch: () => void;
  readonly className?: string | undefined;
}

export function buildDiffToolbarOverflowItems(
  i: Partial<SapDiffToolbarProps> & {
    readonly showFind: boolean;
    readonly onToggleFind: () => void;
    readonly onToggleSidebar?: (() => void) | undefined;
  },
) {
  const exp = Boolean(i.canExpandContext && i.expandContext);
  const mk = (
    id: string,
    label: string,
    icon: LucideIcon,
    group: "view" | "actions",
    onSelect: () => void,
    extra: {
      checked?: boolean | undefined;
      disabled?: boolean | undefined;
      disabledReason?: string | undefined;
      shortcut?: string | undefined;
      spinning?: boolean | undefined;
    } = {},
  ) => ({ id, label, icon, group, onSelect, ...extra });
  return [
    mk("wrap", "Перенос строк", WrapTextIcon, "view", () => i.onWrapChange?.(!i.wrap), {
      checked: Boolean(i.wrap),
    }),
    mk(
      "line-numbers",
      "Номера строк",
      HashIcon,
      "view",
      () => i.onLineNumbersChange?.(!i.lineNumbers),
      { checked: Boolean(i.lineNumbers) },
    ),
    mk(
      "expand-context",
      exp ? "Свернуть контекст" : "Раскрыть контекст",
      UnfoldVerticalIcon,
      "view",
      () => i.canExpandContext && i.onExpandContextChange?.(!exp),
      {
        checked: exp,
        disabled: !i.canExpandContext,
        disabledReason: i.canExpandContext ? undefined : expandContextUnavailableMessage,
      },
    ),
    ...(i.canToggleSidebar && i.onToggleSidebar
      ? [
          mk(
            "toggle-sidebar",
            i.fileCount !== undefined ? `Дерево файлов (${i.fileCount})` : "Дерево файлов",
            FolderTreeIcon,
            "view",
            i.onToggleSidebar,
            { checked: Boolean(i.sidebarOpen) },
          ),
        ]
      : []),
    mk(
      "find",
      i.showFind ? "Скрыть поиск в сравнении" : "Найти в сравнении",
      SearchIcon,
      "actions",
      i.onToggleFind,
      { checked: i.showFind, shortcut: "Ctrl+F" },
    ),
    ...(i.canOpenSource
      ? [
          mk(
            "open-source",
            "Открыть исходник",
            ExternalLinkIcon,
            "actions",
            () => i.onOpenSource?.(),
            { disabled: i.busy },
          ),
        ]
      : []),
    mk("refresh", "Обновить из SAP", RefreshCwIcon, "actions", () => i.onRefresh?.(), {
      disabled: !i.canRefresh || i.busy,
      spinning: i.busy,
    }),
    mk("export-patch", "Скачать .patch", DownloadIcon, "actions", () => i.onExportPatch?.()),
  ];
}

export function SapDiffToolbar(p: SapDiffToolbarProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const showFind = p.findOpen || p.query.length > 0;
  const closeFind = () => {
    p.onQueryChange("");
    p.onFindOpenChange(false);
  };
  const overflow = buildDiffToolbarOverflowItems({
    ...p,
    showFind,
    onToggleFind: () =>
      showFind
        ? closeFind()
        : (p.onFindOpenChange(true),
          requestAnimationFrame(() => document.getElementById("sap-diff-find")?.focus())),
    onToggleSidebar: p.onSidebarOpenChange
      ? () => p.onSidebarOpenChange?.(!p.sidebarOpen)
      : undefined,
  });

  return (
    <div
      className={cn("@container/diff-toolbar flex shrink-0 flex-col bg-background", p.className)}
      data-slot="sap-diff-toolbar"
    >
      <div className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between")} data-surface-subheader>
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
          data-slot="sap-diff-toolbar-identity"
        >
          {p.onNavigateBack &&
          p.onNavigateForward &&
          (p.canNavigateBack || p.canNavigateForward) ? (
            <SapNavigationHistoryControls
              backLabel={p.backHistoryLabel}
              canBack={Boolean(p.canNavigateBack)}
              canForward={Boolean(p.canNavigateForward)}
              forwardLabel={p.forwardHistoryLabel}
              onBack={p.onNavigateBack}
              onForward={p.onNavigateForward}
            />
          ) : !p.onNavigateBack && p.onBack ? (
            <SapIconButton
              className="shrink-0"
              data-slot="sap-diff-toolbar-back"
              icon={ArrowLeftIcon}
              label={p.backLabel?.trim() || "Назад"}
              onClick={p.onBack}
              size="icon-xs"
              variant="ghost"
            />
          ) : null}
          {p.displayRef?.trim() ? (
            <SapBadge
              className="shrink-0 border border-border/70 bg-muted/50 font-mono text-foreground"
              data-slot="sap-diff-toolbar-display-ref"
              size="sm"
              variant="outline"
            >
              {p.displayRef.trim()}
            </SapBadge>
          ) : null}
          <span className="min-w-0 flex-1 basis-14 truncate font-medium text-foreground text-xs leading-snug">
            {p.title}
          </span>
          {p.transport?.trim() ? (
            <SapBadge
              className="hidden min-w-0 max-w-28 shrink gap-1 overflow-hidden font-medium tabular-nums @min-[480px]/diff-toolbar:inline-flex"
              data-slot="sap-diff-toolbar-transport"
              size="sm"
              title={p.transport.trim()}
              variant="outline"
            >
              <PackageIcon aria-hidden className="size-2.5 shrink-0 opacity-75" />
              <span className="min-w-0 truncate leading-none">{p.transport.trim()}</span>
            </SapBadge>
          ) : null}
        </div>

        <div
          className="flex min-w-0 shrink-0 items-center justify-end gap-1.5"
          data-slot="sap-diff-toolbar-secondary"
        >
          {p.onCompareBaseChange ? (
            <SapEnvSwitcher
              ariaLabel="База сравнения кода"
              capability="readSource"
              disabled={p.busy || Boolean(p.compareBusy)}
              environments={p.compareEnvironments}
              includeGitBase
              onChange={p.onCompareBaseChange}
              prefixClassName="hidden @min-[700px]/diff-toolbar:inline"
              prefixLabel="база:"
              value={p.compareBase ?? "GIT"}
            />
          ) : null}
          {p.totalAdded > 0 || p.totalDeleted > 0 ? (
            <span
              className="hidden shrink-0 items-center gap-1 font-medium text-3xs tabular-nums @min-[560px]/diff-toolbar:inline-flex"
              data-slot="sap-diff-toolbar-stats"
            >
              <span className="text-diff-addition-foreground">{`+${p.totalAdded}`}</span>
              <span className="text-diff-deletion-foreground">{`-${p.totalDeleted}`}</span>
            </span>
          ) : null}
          {p.canToggleSidebar && p.onSidebarOpenChange ? (
            <SapButton
              aria-label={p.sidebarOpen ? "Скрыть дерево файлов" : "Показать дерево файлов"}
              aria-pressed={Boolean(p.sidebarOpen)}
              className={cn(
                "hidden h-6 px-1.5 text-3xs @min-[480px]/diff-toolbar:inline-flex",
                p.sidebarOpen && "bg-accent text-foreground",
              )}
              onClick={() => p.onSidebarOpenChange?.(!p.sidebarOpen)}
              size="xs"
              variant="ghost"
            >
              <FolderTreeIcon aria-hidden className="size-3" />
              {`Файлы (${p.fileCount ?? 0})`}
            </SapButton>
          ) : null}
          <div className="flex shrink-0 items-center gap-1" data-slot="sap-diff-toolbar-tools">
            <span
              className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-md border border-border/70 bg-card px-0.5"
              data-slot="sap-diff-hunk-stepper"
            >
              <SapIconButton
                disabled={p.activeHunk <= 0}
                icon={ChevronLeftIcon}
                label="Предыдущий блок"
                onClick={p.onPreviousHunk}
                size="icon-micro"
              />
              {p.hunkCount > 0 ? (
                <span className="hidden h-5 items-center px-1 font-medium text-3xs tabular-nums @min-[500px]/diff-toolbar:inline-flex">
                  {hunkCounter(p.activeHunk, p.hunkCount)}
                </span>
              ) : null}
              <SapIconButton
                disabled={p.hunkCount === 0 || p.activeHunk >= p.hunkCount - 1}
                icon={ChevronRightIcon}
                label="Следующий блок"
                onClick={p.onNextHunk}
                size="icon-micro"
              />
            </span>
            <div
              aria-label="Режим сравнения"
              className="inline-flex h-6 items-center gap-0.5 rounded-[var(--control-radius)] bg-muted/85 p-0.5"
              role="group"
            >
              {(
                [
                  ["unified", "Строкой", Rows2Icon],
                  ["split", "Сплит", Columns2Icon],
                ] as const
              ).map(([m, lbl, Icon]) => (
                <button
                  aria-label={lbl}
                  aria-pressed={p.layout === m}
                  className={cn(
                    "inline-flex size-5 cursor-pointer items-center justify-center rounded-sm",
                    p.layout === m
                      ? "bg-popover text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  key={m}
                  onClick={() => p.onLayoutChange(m)}
                  type="button"
                >
                  <Icon aria-hidden className="size-3" />
                </button>
              ))}
            </div>
            <div className="relative inline-flex">
              <button
                aria-expanded={overflowOpen}
                aria-label="Дополнительные действия"
                className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                data-slot="sap-diff-toolbar-overflow-trigger"
                onClick={() => setOverflowOpen((v) => !v)}
                type="button"
              >
                <MoreHorizontalIcon aria-hidden className="size-3.5" />
              </button>
              {overflowOpen ? (
                <div
                  className="dropdown-glass absolute top-full right-0 z-50 mt-1 w-60 max-w-[calc(100vw-2rem)] rounded-lg border border-border/70 p-1 text-popover-foreground shadow-sm"
                  data-slot="sap-diff-toolbar-overflow-menu"
                  role="menu"
                >
                  {overflow.map((item, idx) => {
                    const Icon = item.icon;
                    return (
                      <div key={item.id}>
                        {idx > 0 && overflow[idx - 1]?.group !== item.group ? (
                          <div className="my-1 border-border/50 border-t" />
                        ) : null}
                        <button
                          aria-checked={item.group === "view" ? item.checked : undefined}
                          aria-label={item.disabledReason ?? item.label}
                          className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground hover:bg-accent disabled:pointer-events-none disabled:opacity-50"
                          disabled={item.disabled}
                          onClick={() => {
                            setOverflowOpen(false);
                            item.onSelect();
                          }}
                          role={item.group === "view" ? "menuitemcheckbox" : "menuitem"}
                          type="button"
                        >
                          <Icon
                            aria-hidden
                            className={cn(
                              "size-3.5 shrink-0 text-muted-foreground",
                              item.spinning && "animate-spin",
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                          {item.shortcut ? (
                            <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                              {item.shortcut}
                            </span>
                          ) : item.checked ? (
                            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                          ) : null}
                        </button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      </div>

      {showFind ? (
        <div className="flex min-w-0 shrink-0 items-center gap-1.5 border-border/60 border-b bg-background px-2.5 py-1.5">
          <SapInput
            aria-label="Найти в сравнении"
            className="h-7 min-w-0 flex-1 rounded-md text-xs sm:h-7"
            id="sap-diff-find"
            onChange={(e) => p.onQueryChange(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                closeFind();
              } else if (e.key === "Enter" && p.matchCount > 0) {
                e.preventDefault();
                (e.shiftKey ? p.onPreviousMatch : p.onNextMatch)?.();
              }
            }}
            placeholder="Найти в сравнении"
            type="search"
            value={p.query}
          />
          {p.query ? (
            <span
              className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
              data-slot="sap-diff-find-count"
            >
              {p.matchCount > 0
                ? `${Math.min((p.activeMatch ?? 0) + 1, p.matchCount)}/${p.matchCount}`
                : "0"}
            </span>
          ) : null}
          {p.onPreviousMatch && p.onNextMatch ? (
            <SapIconButton
              disabled={p.matchCount === 0}
              icon={ChevronUpIcon}
              label="Предыдущее совпадение"
              onClick={p.onPreviousMatch}
              size="icon-sm"
            />
          ) : null}
          {p.onPreviousMatch && p.onNextMatch ? (
            <SapIconButton
              disabled={p.matchCount === 0}
              icon={ChevronDownIcon}
              label="Следующее совпадение"
              onClick={p.onNextMatch}
              size="icon-sm"
            />
          ) : null}
          <SapIconButton icon={XIcon} label="Закрыть поиск" onClick={closeFind} size="icon-sm" />
        </div>
      ) : null}
    </div>
  );
}
