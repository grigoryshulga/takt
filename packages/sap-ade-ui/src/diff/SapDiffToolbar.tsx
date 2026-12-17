import { Popover } from "@base-ui/react/popover";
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
  MessageSquareShareIcon,
  MessageSquareTextIcon,
  MoreHorizontalIcon,
  PackageIcon,
  RefreshCwIcon,
  Rows2Icon,
  SearchIcon,
  SendIcon,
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
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn, SAP_SURFACE_SUBHEADER_CLASS } from "../core/ui/cn";
import { SapNavigationHistoryControls } from "../navigation/SapNavigationHistoryControls";

export const expandContextUnavailableMessage =
  "Полный контекст недоступен: снимок содержит только изменённые фрагменты";

type EnvironmentTone = NonNullable<DiffApproval["environmentTone"]>;

export interface SapDiffToolbarOverflowItem {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIcon;
  readonly checked?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly disabledReason?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly spinning?: boolean | undefined;
  readonly group: "view" | "actions";
  readonly onSelect: () => void;
}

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
  readonly environmentTone: EnvironmentTone;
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
  readonly fileCount: number;
  readonly canToggleSidebar: boolean;
  readonly sidebarOpen: boolean;
  readonly onSidebarOpenChange: (open: boolean) => void;
  readonly onExportPatch: () => void;
  readonly commentCount?: number | undefined;
  readonly readOnly?: boolean | undefined;
  readonly sendingComments?: boolean | undefined;
  readonly onSendCommentsToAgent?: (() => void) | undefined;
  readonly onInsertCommentsToComposer?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function buildDiffToolbarOverflowItems(input: {
  readonly wrap: boolean;
  readonly onWrapChange: (wrap: boolean) => void;
  readonly lineNumbers: boolean;
  readonly onLineNumbersChange: (lineNumbers: boolean) => void;
  readonly canExpandContext: boolean;
  readonly expandContext: boolean;
  readonly onExpandContextChange: (expandContext: boolean) => void;
  readonly showFind: boolean;
  readonly onToggleFind: () => void;
  readonly canOpenSource: boolean;
  readonly onOpenSource: () => void;
  readonly canRefresh: boolean;
  readonly onRefresh: () => void;
  readonly busy: boolean;
  readonly onExportPatch: () => void;
  readonly canToggleSidebar?: boolean | undefined;
  readonly sidebarOpen?: boolean | undefined;
  readonly fileCount?: number | undefined;
  readonly onToggleSidebar?: (() => void) | undefined;
}): readonly SapDiffToolbarOverflowItem[] {
  const effectiveExpandContext = input.canExpandContext && input.expandContext;
  const items: SapDiffToolbarOverflowItem[] = [
    {
      id: "wrap",
      label: "Перенос строк",
      icon: WrapTextIcon,
      checked: input.wrap,
      group: "view",
      onSelect: () => input.onWrapChange(!input.wrap),
    },
    {
      id: "line-numbers",
      label: "Номера строк",
      icon: HashIcon,
      checked: input.lineNumbers,
      group: "view",
      onSelect: () => input.onLineNumbersChange(!input.lineNumbers),
    },
    {
      id: "expand-context",
      label: effectiveExpandContext ? "Свернуть контекст" : "Раскрыть контекст",
      icon: UnfoldVerticalIcon,
      checked: effectiveExpandContext,
      disabled: !input.canExpandContext,
      disabledReason: input.canExpandContext ? undefined : expandContextUnavailableMessage,
      group: "view",
      onSelect: () => {
        if (!input.canExpandContext) return;
        input.onExpandContextChange(!effectiveExpandContext);
      },
    },
    ...(input.canToggleSidebar && input.onToggleSidebar
      ? [
          {
            id: "toggle-sidebar",
            label:
              input.fileCount !== undefined
                ? `Дерево файлов (${input.fileCount})`
                : "Дерево файлов",
            icon: FolderTreeIcon,
            checked: Boolean(input.sidebarOpen),
            group: "view" as const,
            onSelect: input.onToggleSidebar,
          },
        ]
      : []),
    {
      id: "find",
      label: input.showFind ? "Скрыть поиск в сравнении" : "Найти в сравнении",
      icon: SearchIcon,
      checked: input.showFind,
      shortcut: "Ctrl+F",
      group: "actions",
      onSelect: input.onToggleFind,
    },
  ];

  if (input.canOpenSource) {
    items.push({
      id: "open-source",
      label: "Открыть исходник",
      icon: ExternalLinkIcon,
      disabled: input.busy,
      group: "actions",
      onSelect: input.onOpenSource,
    });
  }

  items.push(
    {
      id: "refresh",
      label: "Обновить из SAP",
      icon: RefreshCwIcon,
      disabled: !input.canRefresh || input.busy,
      spinning: input.busy,
      group: "actions",
      onSelect: input.onRefresh,
    },
    {
      id: "export-patch",
      label: "Скачать .patch",
      icon: DownloadIcon,
      group: "actions",
      onSelect: input.onExportPatch,
    },
  );

  return items;
}

export function SapDiffToolbar({
  onBack,
  backLabel,
  canNavigateBack = false,
  canNavigateForward = false,
  onNavigateBack,
  onNavigateForward,
  backHistoryLabel,
  forwardHistoryLabel,
  displayRef,
  title,
  transport,
  compareBase = "GIT",
  onCompareBaseChange,
  compareEnvironments,
  compareBusy = false,
  totalAdded,
  totalDeleted,
  layout,
  onLayoutChange,
  wrap,
  onWrapChange,
  lineNumbers,
  onLineNumbersChange,
  canExpandContext,
  expandContext,
  onExpandContextChange,
  findOpen,
  onFindOpenChange,
  query,
  onQueryChange,
  matchCount,
  activeMatch = 0,
  onPreviousMatch,
  onNextMatch,
  activeHunk,
  hunkCount,
  onPreviousHunk,
  onNextHunk,
  canOpenSource,
  onOpenSource,
  canRefresh,
  onRefresh,
  busy,
  fileCount,
  canToggleSidebar,
  sidebarOpen,
  onSidebarOpenChange,
  onExportPatch,
  commentCount = 0,
  readOnly = false,
  sendingComments = false,
  onSendCommentsToAgent,
  onInsertCommentsToComposer,
  className,
}: SapDiffToolbarProps) {
  const [overflowOpen, setOverflowOpen] = useState(false);
  const showFind = findOpen || query.length > 0;
  const trimmedDisplayRef = displayRef?.trim() ?? "";
  const trimmedTransport = transport?.trim() ?? "";
  const trimmedBackLabel = backLabel?.trim() ?? "";
  const resolvedBackLabel = !trimmedBackLabel
    ? "Назад"
    : /^назад(?!\p{L})/iu.test(trimmedBackLabel)
      ? trimmedBackLabel
      : `Назад: ${trimmedBackLabel}`;
  const hasHistoryControls = Boolean(onNavigateBack && onNavigateForward);
  const showHistoryControls = hasHistoryControls && Boolean(canNavigateBack || canNavigateForward);
  const showStandaloneBack = !hasHistoryControls && Boolean(onBack);

  const toggleFind = () => {
    if (showFind) {
      onQueryChange("");
      onFindOpenChange(false);
    } else {
      onFindOpenChange(true);
      requestAnimationFrame(() => document.getElementById("sap-diff-find")?.focus());
    }
  };

  const overflowItems = buildDiffToolbarOverflowItems({
    wrap,
    onWrapChange,
    lineNumbers,
    onLineNumbersChange,
    canExpandContext,
    expandContext,
    onExpandContextChange,
    showFind,
    onToggleFind: toggleFind,
    canOpenSource,
    onOpenSource,
    canRefresh,
    onRefresh,
    busy,
    onExportPatch,
    canToggleSidebar,
    sidebarOpen,
    fileCount,
    onToggleSidebar: () => onSidebarOpenChange(!sidebarOpen),
  });
  const viewOverflowItems = overflowItems.filter((item) => item.group === "view");
  const actionOverflowItems = overflowItems.filter((item) => item.group === "actions");

  return (
    <div
      className={cn("@container/diff-toolbar flex shrink-0 flex-col bg-background", className)}
      data-slot="sap-diff-toolbar"
    >
      <div
        className={cn(SAP_SURFACE_SUBHEADER_CLASS, "justify-between overflow-hidden")}
        data-surface-subheader
      >
        <div
          className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden"
          data-slot="sap-diff-toolbar-identity"
        >
          {showHistoryControls && onNavigateBack && onNavigateForward ? (
            <>
              <SapNavigationHistoryControls
                backLabel={backHistoryLabel}
                canBack={canNavigateBack}
                canForward={canNavigateForward}
                forwardLabel={forwardHistoryLabel}
                onBack={onNavigateBack}
                onForward={onNavigateForward}
              />
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : showStandaloneBack && onBack ? (
            <>
              <SapIconButton
                className="shrink-0"
                data-slot="sap-diff-toolbar-back"
                icon={ArrowLeftIcon}
                label={resolvedBackLabel}
                onClick={onBack}
                size="icon-xs"
                variant="ghost"
              />
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : null}
          {trimmedDisplayRef ? (
            <SapBadge
              className="shrink-0 border border-border/70 bg-muted/50 font-mono text-foreground"
              data-slot="sap-diff-toolbar-display-ref"
              size="sm"
              variant="outline"
            >
              {trimmedDisplayRef}
            </SapBadge>
          ) : null}
          <SapTooltip label={title}>
            <span className="min-w-0 flex-1 basis-14 truncate font-medium text-foreground text-xs leading-snug">
              {title}
            </span>
          </SapTooltip>
          {trimmedTransport ? (
            <SapTooltip label={trimmedTransport}>
              <span
                className="hidden min-w-0 max-w-28 shrink items-center overflow-hidden @min-[480px]/diff-toolbar:inline-flex"
                data-slot="sap-diff-toolbar-transport"
              >
                <SapBadge
                  className="min-w-0 max-w-full shrink gap-1 overflow-hidden font-sans font-medium tracking-tight tabular-nums sm:min-w-0"
                  size="sm"
                  variant="outline"
                >
                  <PackageIcon aria-hidden className="size-2.5 shrink-0 opacity-75" />
                  <span className="min-w-0 truncate leading-none">{trimmedTransport}</span>
                </SapBadge>
              </span>
            </SapTooltip>
          ) : null}
        </div>

        <div
          className="flex min-w-0 shrink-0 items-center justify-end gap-1.5"
          data-slot="sap-diff-toolbar-secondary"
        >
          {onCompareBaseChange ? (
            <SapEnvSwitcher
              ariaLabel="База сравнения кода"
              capability="readSource"
              disabled={busy || compareBusy}
              environments={compareEnvironments}
              includeGitBase
              onChange={onCompareBaseChange}
              prefixClassName="hidden @min-[700px]/diff-toolbar:inline"
              prefixLabel="база:"
              value={compareBase}
            />
          ) : null}
          {totalAdded > 0 || totalDeleted > 0 || canToggleSidebar ? (
            <div className="hidden min-w-0 shrink-0 items-center gap-1.5 @min-[480px]/diff-toolbar:flex">
              {totalAdded > 0 || totalDeleted > 0 ? (
                <span
                  className="hidden shrink-0 items-center gap-1 rounded-sm border border-border/60 bg-background px-1.5 py-0.5 font-medium font-sans text-3xs leading-none tabular-nums @min-[560px]/diff-toolbar:inline-flex @min-[640px]/diff-toolbar:border-transparent @min-[640px]/diff-toolbar:bg-transparent @min-[640px]/diff-toolbar:p-0 @min-[640px]/diff-toolbar:text-2xs"
                  data-slot="sap-diff-toolbar-stats"
                >
                  <span className="text-diff-addition-foreground">+{totalAdded}</span>
                  <span className="text-diff-deletion-foreground">-{totalDeleted}</span>
                </span>
              ) : null}
              {canToggleSidebar ? (
                <SapTooltip
                  label={
                    sidebarOpen
                      ? `Скрыть дерево файлов (${fileCount})`
                      : `Показать дерево файлов (${fileCount})`
                  }
                >
                  <SapButton
                    aria-label={sidebarOpen ? "Скрыть дерево файлов" : "Показать дерево файлов"}
                    aria-pressed={sidebarOpen}
                    className={cn(
                      "h-5.5 px-1.5 text-3xs leading-none @min-[640px]/diff-toolbar:h-6 @min-[640px]/diff-toolbar:px-2 @min-[640px]/diff-toolbar:text-2xs",
                      sidebarOpen && "bg-accent text-foreground",
                    )}
                    onClick={() => onSidebarOpenChange(!sidebarOpen)}
                    size="xs"
                    variant="ghost"
                  >
                    <FolderTreeIcon aria-hidden className="size-3" />
                    <span className="hidden @min-[640px]/diff-toolbar:inline">{`Файлы (${fileCount})`}</span>
                    <span aria-hidden className="tabular-nums @min-[640px]/diff-toolbar:hidden">
                      {fileCount}
                    </span>
                  </SapButton>
                </SapTooltip>
              ) : null}
            </div>
          ) : null}

          <div
            className="flex shrink-0 items-center justify-end gap-1"
            data-slot="sap-diff-toolbar-tools"
          >
            <span className="inline-flex shrink-0 items-center" data-slot="sap-diff-hunk-stepper">
              <span className="inline-flex h-6 items-center gap-0.5 rounded-md border border-border/70 bg-card px-0.5">
                <SapIconButton
                  disabled={activeHunk <= 0}
                  icon={ChevronLeftIcon}
                  label="Предыдущий блок"
                  onClick={onPreviousHunk}
                  size="icon-micro"
                />
                {hunkCount > 0 ? (
                  <span className="hidden h-5 items-center justify-center px-1 font-sans font-medium text-3xs leading-none text-foreground tabular-nums @min-[500px]/diff-toolbar:inline-flex">
                    <span className="sap-cap-trim">{hunkCounter(activeHunk, hunkCount)}</span>
                  </span>
                ) : null}
                <SapIconButton
                  disabled={hunkCount === 0 || activeHunk >= hunkCount - 1}
                  icon={ChevronRightIcon}
                  label="Следующий блок"
                  onClick={onNextHunk}
                  size="icon-micro"
                />
              </span>
              <span aria-live="polite" className="sr-only">
                {hunkCount > 0 ? `Блок ${Math.min(activeHunk + 1, hunkCount)} из ${hunkCount}` : ""}
              </span>
            </span>

            <div
              aria-label="Режим сравнения"
              className="inline-flex h-6 items-center gap-0.5 rounded-[var(--control-radius)] bg-muted/85 p-0.5"
              role="group"
            >
              <SapTooltip label="Строкой">
                <button
                  aria-label="Строкой"
                  aria-pressed={layout === "unified"}
                  className={cn(
                    "inline-flex size-5 cursor-pointer items-center justify-center rounded-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    layout === "unified"
                      ? "bg-popover text-foreground shadow-xs/10 dark:bg-input/72"
                      : "text-muted-foreground hover:bg-popover/55 hover:text-foreground dark:hover:bg-input/32",
                  )}
                  onClick={() => onLayoutChange("unified")}
                  type="button"
                >
                  <Rows2Icon aria-hidden className="size-3" />
                </button>
              </SapTooltip>
              <SapTooltip label="Сплит">
                <button
                  aria-label="Сплит"
                  aria-pressed={layout === "split"}
                  className={cn(
                    "inline-flex size-5 cursor-pointer items-center justify-center rounded-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    layout === "split"
                      ? "bg-popover text-foreground shadow-xs/10 dark:bg-input/72"
                      : "text-muted-foreground hover:bg-popover/55 hover:text-foreground dark:hover:bg-input/32",
                  )}
                  onClick={() => onLayoutChange("split")}
                  type="button"
                >
                  <Columns2Icon aria-hidden className="size-3" />
                </button>
              </SapTooltip>
            </div>

            <Popover.Root onOpenChange={setOverflowOpen} open={overflowOpen}>
              <SapTooltip label="Дополнительные действия">
                <Popover.Trigger
                  aria-label="Дополнительные действия"
                  className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md border border-transparent text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground"
                  data-slot="sap-diff-toolbar-overflow-trigger"
                  type="button"
                >
                  <MoreHorizontalIcon aria-hidden className="size-3.5" />
                </Popover.Trigger>
              </SapTooltip>
              <Popover.Portal>
                <Popover.Positioner align="end" className="z-50" side="bottom" sideOffset={4}>
                  <Popover.Popup
                    className="dropdown-glass w-60 max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg p-1 text-popover-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] outline-none transition-[transform,opacity] duration-120 data-ending-style:scale-97 data-starting-style:scale-97 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)]"
                    data-slot="sap-diff-toolbar-overflow-menu"
                    role="menu"
                  >
                    <div className="flex flex-col gap-0.5">
                      {viewOverflowItems.map((item) => {
                        const Icon = item.icon;
                        const button = (
                          <button
                            aria-checked={item.checked}
                            aria-label={item.disabledReason ?? item.label}
                            className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                            disabled={item.disabled}
                            key={item.id}
                            onClick={() => {
                              setOverflowOpen(false);
                              item.onSelect();
                            }}
                            role="menuitemcheckbox"
                            type="button"
                          >
                            <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate">{item.label}</span>
                            {item.checked ? (
                              <CheckIcon aria-hidden className="size-3.5 shrink-0 text-primary" />
                            ) : null}
                          </button>
                        );
                        return item.disabled && item.disabledReason ? (
                          <SapTooltip key={item.id} label={item.disabledReason} side="left">
                            <span className="block w-full">{button}</span>
                          </SapTooltip>
                        ) : (
                          button
                        );
                      })}
                    </div>
                    <div className="my-1 border-border/50 border-t" />
                    <div className="flex flex-col gap-0.5">
                      {actionOverflowItems.map((item) => {
                        const Icon = item.icon;
                        return (
                          <button
                            className="flex min-h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-popover-foreground outline-none transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                            disabled={item.disabled}
                            key={item.id}
                            onClick={() => {
                              setOverflowOpen(false);
                              item.onSelect();
                            }}
                            role="menuitem"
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
                        );
                      })}
                    </div>
                  </Popover.Popup>
                </Popover.Positioner>
              </Popover.Portal>
            </Popover.Root>
          </div>
        </div>
      </div>

      {commentCount > 0 && !readOnly ? (
        <div
          className="flex min-w-0 shrink-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b bg-background px-2.5 py-1.5"
          data-slot="sap-diff-comments-bar"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-foreground text-xs tabular-nums">
            <MessageSquareTextIcon aria-hidden className="size-3.5 text-muted-foreground" />
            <span>{`Комментариев: ${commentCount}`}</span>
          </span>
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            {onSendCommentsToAgent ? (
              <SapButton
                disabled={sendingComments}
                onClick={onSendCommentsToAgent}
                size="xs"
                variant="default"
              >
                <SendIcon aria-hidden className="size-3" />
                {sendingComments ? "Отправка…" : "На доработку агенту"}
              </SapButton>
            ) : null}
            {onInsertCommentsToComposer ? (
              <SapButton
                disabled={sendingComments}
                onClick={onInsertCommentsToComposer}
                size="xs"
                variant="outline"
              >
                <MessageSquareShareIcon aria-hidden className="size-3" />
                Вставить в поле ввода
              </SapButton>
            ) : null}
          </div>
        </div>
      ) : null}

      {showFind ? (
        <div className="flex min-w-0 shrink-0 items-center gap-1.5 border-border/60 border-b bg-background px-2.5 py-1.5">
          <span className="relative inline-flex min-w-0 flex-1 items-center">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
            />
            <SapInput
              aria-label="Найти в сравнении"
              className="h-7 rounded-md pl-7 text-xs sm:h-7"
              id="sap-diff-find"
              onChange={(event) => onQueryChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  onQueryChange("");
                  onFindOpenChange(false);
                } else if (event.key === "Enter" && matchCount > 0) {
                  event.preventDefault();
                  if (event.shiftKey) onPreviousMatch?.();
                  else onNextMatch?.();
                }
              }}
              placeholder="Найти в сравнении"
              type="search"
              value={query}
            />
          </span>
          {query ? (
            <span
              className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
              data-slot="sap-diff-find-count"
            >
              {matchCount > 0 ? `${Math.min(activeMatch + 1, matchCount)}/${matchCount}` : "0"}
            </span>
          ) : null}
          {onPreviousMatch && onNextMatch ? (
            <span className="inline-flex shrink-0 items-center gap-0.5">
              <SapIconButton
                disabled={matchCount === 0}
                icon={ChevronUpIcon}
                label="Предыдущее совпадение"
                onClick={onPreviousMatch}
                size="icon-sm"
              />
              <SapIconButton
                disabled={matchCount === 0}
                icon={ChevronDownIcon}
                label="Следующее совпадение"
                onClick={onNextMatch}
                size="icon-sm"
              />
            </span>
          ) : null}
          <SapIconButton
            icon={XIcon}
            label="Закрыть поиск"
            onClick={() => {
              onQueryChange("");
              onFindOpenChange(false);
            }}
            size="icon-sm"
          />
        </div>
      ) : null}
    </div>
  );
}
