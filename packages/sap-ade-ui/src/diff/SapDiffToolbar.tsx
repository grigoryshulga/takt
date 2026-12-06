import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  DownloadIcon,
  ExternalLinkIcon,
  HashIcon,
  RefreshCwIcon,
  Rows3Icon,
  SearchIcon,
  UnfoldVerticalIcon,
  WrapTextIcon,
} from "lucide-react";
import { hunkCounter } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapInput } from "../core/ui/SapInput";
import { cn } from "../core/ui/cn";

export interface SapDiffToolbarProps {
  readonly layout: "split" | "unified";
  readonly onLayoutChange: (layout: "split" | "unified") => void;
  readonly wrap: boolean;
  readonly onWrapChange: (wrap: boolean) => void;
  readonly lineNumbers: boolean;
  readonly onLineNumbersChange: (lineNumbers: boolean) => void;
  readonly expandContext: boolean;
  readonly onExpandContextChange: (expandContext: boolean) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly matchCount: number;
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
  readonly onExportPatch: () => void;
  readonly className?: string | undefined;
}

export function SapDiffToolbar({
  layout,
  onLayoutChange,
  wrap,
  onWrapChange,
  lineNumbers,
  onLineNumbersChange,
  expandContext,
  onExpandContextChange,
  query,
  onQueryChange,
  matchCount,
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
  onExportPatch,
  className,
}: SapDiffToolbarProps) {
  return (
    <div
      className={cn(
        "flex shrink-0 flex-col gap-1.5 border-border/64 border-b px-2 py-1.5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        <div className="flex items-center rounded-md border border-input bg-background p-0.5 dark:bg-input/32">
          <SapButton
            aria-pressed={layout === "split"}
            onClick={() => onLayoutChange("split")}
            size="xs"
            variant={layout === "split" ? "secondary" : "ghost"}
          >
            <Columns2Icon aria-hidden />
            Сплит
          </SapButton>
          <SapButton
            aria-pressed={layout === "unified"}
            onClick={() => onLayoutChange("unified")}
            size="xs"
            variant={layout === "unified" ? "secondary" : "ghost"}
          >
            <Rows3Icon aria-hidden />
            Строкой
          </SapButton>
        </div>
        <SapIconButton
          aria-pressed={wrap}
          icon={WrapTextIcon}
          label={wrap ? "Отключить перенос строк" : "Включить перенос строк"}
          onClick={() => onWrapChange(!wrap)}
          size="icon-sm"
          variant={wrap ? "secondary" : "ghost"}
        />
        <SapIconButton
          aria-pressed={lineNumbers}
          icon={HashIcon}
          label={lineNumbers ? "Скрыть номера строк" : "Показать номера строк"}
          onClick={() => onLineNumbersChange(!lineNumbers)}
          size="icon-sm"
          variant={lineNumbers ? "secondary" : "ghost"}
        />
        <SapIconButton
          aria-pressed={expandContext}
          icon={UnfoldVerticalIcon}
          label={expandContext ? "Свернуть неизменённые строки" : "Раскрыть контекст"}
          onClick={() => onExpandContextChange(!expandContext)}
          size="icon-sm"
          variant={expandContext ? "secondary" : "ghost"}
        />
        <SapButton
          disabled={!canOpenSource || busy}
          onClick={onOpenSource}
          size="xs"
          variant="ghost"
        >
          <ExternalLinkIcon aria-hidden />
          Открыть исходник
        </SapButton>
        <SapButton disabled={!canRefresh || busy} onClick={onRefresh} size="xs" variant="ghost">
          <RefreshCwIcon aria-hidden className={busy ? "animate-spin" : undefined} />
          Обновить из SAP
        </SapButton>
        <SapIconButton
          icon={DownloadIcon}
          label="Скачать .patch"
          onClick={onExportPatch}
          size="icon-sm"
        />
        <span className="min-w-0 flex-1" />
        <span className="flex items-center gap-1 text-muted-foreground text-2xs">
          <span className="tabular-nums">{hunkCounter(activeHunk, hunkCount)}</span>
          <SapButton
            aria-label="Предыдущий блок"
            disabled={activeHunk <= 0}
            onClick={onPreviousHunk}
            size="xs"
            variant="ghost"
          >
            <ChevronLeftIcon aria-hidden />
          </SapButton>
          <SapButton
            aria-label="Следующий блок"
            disabled={hunkCount === 0 || activeHunk >= hunkCount - 1}
            onClick={onNextHunk}
            size="xs"
            variant="ghost"
          >
            <ChevronRightIcon aria-hidden />
          </SapButton>
          <span aria-live="polite" className="sr-only">
            {hunkCount > 0 ? `Блок ${Math.min(activeHunk + 1, hunkCount)} из ${hunkCount}` : ""}
          </span>
        </span>
      </div>
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="relative inline-flex min-w-0 flex-1 items-center">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
          />
          <SapInput
            aria-label="Найти в сравнении"
            className="pl-7"
            id="sap-diff-find"
            onChange={(event) => onQueryChange(event.currentTarget.value)}
            placeholder="Найти в сравнении"
            type="search"
            value={query}
          />
        </span>
        {query ? (
          <SapBadge size="sm" variant="outline">
            {matchCount > 0 ? `${matchCount} совпадений` : "Нет совпадений"}
          </SapBadge>
        ) : null}
        <span className="shrink-0 text-muted-foreground text-2xs">
          {fileCount > 1 ? `${fileCount} файлов` : "1 файл"}
        </span>
      </div>
    </div>
  );
}
