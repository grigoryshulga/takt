import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderTreeIcon,
  HashIcon,
  MessageSquareShareIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  SearchIcon,
  SendIcon,
  UnfoldVerticalIcon,
  WrapTextIcon,
  XIcon,
} from "lucide-react";
import { hunkCounter, normalizeDiffEnvironmentTone, type DiffApproval } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

export const expandContextUnavailableMessage =
  "Полный контекст недоступен: снимок содержит только изменённые фрагменты";

type EnvironmentTone = NonNullable<DiffApproval["environmentTone"]>;

export interface SapDiffToolbarProps {
  readonly onBack?: (() => void) | undefined;
  readonly backLabel?: string | undefined;
  readonly title: string;
  readonly environmentTone: EnvironmentTone;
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
  readonly sendingComments?: boolean | undefined;
  readonly onSendCommentsToAgent?: (() => void) | undefined;
  readonly onInsertCommentsToComposer?: (() => void) | undefined;
  readonly className?: string | undefined;
}

const envBadgeToneClasses: Readonly<Record<EnvironmentTone, string>> = {
  dev: "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)] border-transparent",
  neutral: "border-input bg-popover text-foreground dark:bg-input/32",
  prd: "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)] border-[var(--sap-env-prd)]/70",
  test: "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)] border-transparent",
};

export function SapDiffToolbar({
  onBack,
  backLabel,
  title,
  environmentTone,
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
  sendingComments = false,
  onSendCommentsToAgent,
  onInsertCommentsToComposer,
  className,
}: SapDiffToolbarProps) {
  const showFind = findOpen || query.length > 0;
  const effectiveExpandContext = canExpandContext && expandContext;
  const normalizedTone = normalizeDiffEnvironmentTone(environmentTone);

  return (
    <div
      className={cn("@container/diff-toolbar flex shrink-0 flex-col bg-background", className)}
      data-slot="sap-diff-toolbar"
    >
      <div
        className="grid grid-cols-[minmax(0,1fr)_auto] items-center border-border/60 border-b bg-background @min-[580px]/diff-toolbar:flex @min-[580px]/diff-toolbar:min-h-10 @min-[580px]/diff-toolbar:flex-nowrap @min-[580px]/diff-toolbar:items-center @min-[580px]/diff-toolbar:gap-2 @min-[580px]/diff-toolbar:px-2.5 @min-[580px]/diff-toolbar:py-1.5"
        data-surface-subheader
      >
        <div
          className="col-start-1 row-start-1 flex min-w-0 items-center gap-1.5 py-1.5 pr-1.5 pl-2.5 @min-[580px]/diff-toolbar:order-1 @min-[580px]/diff-toolbar:p-0"
          data-slot="sap-diff-toolbar-identity"
        >
          {onBack ? (
            <>
              <SapButton className="shrink-0 px-1.5" onClick={onBack} size="xs" variant="ghost">
                <ArrowLeftIcon aria-hidden className="size-3.5" />
                <span className="hidden @min-[440px]/diff-toolbar:inline">
                  {backLabel ?? "Назад"}
                </span>
              </SapButton>
              <span aria-hidden className="h-4 w-px shrink-0 bg-border/70" />
            </>
          ) : null}
          <SapTooltip label={title}>
            <span className="min-w-0 truncate font-medium font-mono text-foreground text-xs">
              {title}
            </span>
          </SapTooltip>
          {normalizedTone !== "neutral" ? (
            <SapBadge
              className={cn("font-mono", envBadgeToneClasses[normalizedTone])}
              size="sm"
              variant="outline"
            >
              {normalizedTone.toUpperCase()}
            </SapBadge>
          ) : null}
        </div>

        <span
          className="col-start-2 row-start-1 inline-flex shrink-0 items-center gap-0.5 justify-self-end py-1.5 pr-2.5 @min-[580px]/diff-toolbar:order-3 @min-[580px]/diff-toolbar:ml-auto @min-[580px]/diff-toolbar:p-0"
          data-slot="sap-diff-hunk-stepper"
        >
          <span className="inline-flex items-center gap-0.5 rounded-md border border-border/70 bg-card px-1 py-0.5">
            <SapIconButton
              className="size-5"
              disabled={activeHunk <= 0}
              icon={ChevronLeftIcon}
              label="Предыдущий блок"
              onClick={onPreviousHunk}
              size="icon-sm"
            />
            {hunkCount > 0 ? (
              <span className="px-1 font-medium font-mono text-3xs text-foreground tabular-nums">
                {hunkCounter(activeHunk, hunkCount)}
              </span>
            ) : null}
            <SapIconButton
              className="size-5"
              disabled={hunkCount === 0 || activeHunk >= hunkCount - 1}
              icon={ChevronRightIcon}
              label="Следующий блок"
              onClick={onNextHunk}
              size="icon-sm"
            />
          </span>
          <span aria-live="polite" className="sr-only">
            {hunkCount > 0 ? `Блок ${Math.min(activeHunk + 1, hunkCount)} из ${hunkCount}` : ""}
          </span>
        </span>

        <div
          className="col-span-2 row-start-2 flex min-w-0 items-center justify-between gap-1.5 border-border/50 border-t bg-card/60 px-2.5 py-1 @min-[580px]/diff-toolbar:contents"
          data-slot="sap-diff-toolbar-secondary"
        >
          <div className="flex min-w-0 shrink-0 items-center gap-1.5 @min-[580px]/diff-toolbar:order-2">
            {totalAdded > 0 || totalDeleted > 0 ? (
              <span
                className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-border/60 bg-background px-1.5 py-0.5 font-medium font-mono text-3xs leading-none tabular-nums @min-[580px]/diff-toolbar:border-transparent @min-[580px]/diff-toolbar:bg-transparent @min-[580px]/diff-toolbar:p-0 @min-[580px]/diff-toolbar:text-2xs"
                data-slot="sap-diff-toolbar-stats"
              >
                <span className="text-diff-addition-foreground">+{totalAdded}</span>
                <span className="text-diff-deletion-foreground">-{totalDeleted}</span>
              </span>
            ) : null}
            {canToggleSidebar ? (
              <SapButton
                aria-label={sidebarOpen ? "Скрыть дерево файлов" : "Показать дерево файлов"}
                aria-pressed={sidebarOpen}
                className={cn(
                  "h-5.5 px-1.5 text-3xs @min-[580px]/diff-toolbar:h-6 @min-[580px]/diff-toolbar:px-2 @min-[580px]/diff-toolbar:text-2xs",
                  sidebarOpen && "bg-accent text-foreground",
                )}
                onClick={() => onSidebarOpenChange(!sidebarOpen)}
                size="xs"
                variant="ghost"
              >
                <FolderTreeIcon aria-hidden className="size-3" />
                <span>{`Файлы (${fileCount})`}</span>
              </SapButton>
            ) : null}
          </div>

          <div
            className="flex shrink-0 flex-wrap items-center justify-end gap-1 @min-[580px]/diff-toolbar:order-4"
            data-slot="sap-diff-toolbar-tools"
          >
            <div
              aria-label="Режим сравнения"
              className="inline-flex items-center gap-0.5 rounded-[var(--control-radius)] bg-muted/85 p-0.5"
              role="group"
            >
              <button
                aria-pressed={layout === "unified"}
                className={cn(
                  "inline-flex h-5.5 cursor-pointer items-center rounded-sm px-2 font-medium text-3xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[580px]/diff-toolbar:h-6 @min-[580px]/diff-toolbar:rounded-md @min-[580px]/diff-toolbar:text-2xs",
                  layout === "unified"
                    ? "bg-popover text-foreground shadow-xs/10 dark:bg-input/72"
                    : "text-muted-foreground hover:bg-popover/55 hover:text-foreground dark:hover:bg-input/32",
                )}
                onClick={() => onLayoutChange("unified")}
                type="button"
              >
                Строкой
              </button>
              <button
                aria-pressed={layout === "split"}
                className={cn(
                  "inline-flex h-5.5 cursor-pointer items-center rounded-sm px-2 font-medium text-3xs outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring @min-[580px]/diff-toolbar:h-6 @min-[580px]/diff-toolbar:rounded-md @min-[580px]/diff-toolbar:text-2xs",
                  layout === "split"
                    ? "bg-popover text-foreground shadow-xs/10 dark:bg-input/72"
                    : "text-muted-foreground hover:bg-popover/55 hover:text-foreground dark:hover:bg-input/32",
                )}
                onClick={() => onLayoutChange("split")}
                type="button"
              >
                Сплит
              </button>
            </div>

            <SapIconButton
              aria-pressed={wrap}
              className={wrap ? "bg-accent text-foreground" : undefined}
              icon={WrapTextIcon}
              label={wrap ? "Отключить перенос строк" : "Включить перенос строк"}
              onClick={() => onWrapChange(!wrap)}
              size="icon-sm"
            />
            <SapIconButton
              aria-pressed={lineNumbers}
              className={lineNumbers ? "bg-accent text-foreground" : undefined}
              icon={HashIcon}
              label={lineNumbers ? "Скрыть номера строк" : "Показать номера строк"}
              onClick={() => onLineNumbersChange(!lineNumbers)}
              size="icon-sm"
            />
            {canExpandContext ? (
              <SapIconButton
                aria-pressed={effectiveExpandContext}
                className={effectiveExpandContext ? "bg-accent text-foreground" : undefined}
                icon={UnfoldVerticalIcon}
                label={
                  effectiveExpandContext ? "Свернуть неизменённые строки" : "Раскрыть контекст"
                }
                onClick={() => onExpandContextChange(!effectiveExpandContext)}
                size="icon-sm"
              />
            ) : (
              <SapTooltip label={expandContextUnavailableMessage}>
                <span className="inline-flex">
                  <SapIconButton
                    aria-pressed={false}
                    disabled
                    icon={UnfoldVerticalIcon}
                    label={expandContextUnavailableMessage}
                    size="icon-sm"
                  />
                </span>
              </SapTooltip>
            )}
            <SapIconButton
              aria-pressed={showFind}
              className={showFind ? "bg-accent text-foreground" : undefined}
              icon={SearchIcon}
              label={showFind ? "Скрыть поиск в сравнении" : "Найти в сравнении"}
              onClick={() => {
                if (showFind) {
                  onQueryChange("");
                  onFindOpenChange(false);
                } else {
                  onFindOpenChange(true);
                  requestAnimationFrame(() => document.getElementById("sap-diff-find")?.focus());
                }
              }}
              size="icon-sm"
            />
            {canOpenSource ? (
              <SapIconButton
                disabled={busy}
                icon={ExternalLinkIcon}
                label="Открыть исходник"
                onClick={onOpenSource}
                size="icon-sm"
              />
            ) : null}
            <SapIconButton
              className={busy ? "[&_svg]:animate-spin" : undefined}
              disabled={!canRefresh || busy}
              icon={RefreshCwIcon}
              label="Обновить из SAP"
              onClick={onRefresh}
              size="icon-sm"
            />
            <SapIconButton
              icon={DownloadIcon}
              label="Скачать .patch"
              onClick={onExportPatch}
              size="icon-sm"
            />
          </div>
        </div>
      </div>

      {commentCount > 0 ? (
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
