import { ChevronLeftIcon, ChevronRightIcon, SparklesIcon, XIcon } from "lucide-react";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import type { MappedDiffAtcFinding } from "./diffAtcMarkers";

export interface SapAtcDockedPanelProps {
  readonly finding: MappedDiffAtcFinding;
  readonly index: number;
  readonly total: number;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
  readonly onFixWithAgent?: ((finding: MappedDiffAtcFinding) => Promise<void> | void) | undefined;
  readonly className?: string | undefined;
}

export function SapAtcDockedPanel({
  finding,
  index,
  total,
  onPrev,
  onNext,
  onClose,
  onFixWithAgent,
  className,
}: SapAtcDockedPanelProps) {
  const fix = useAsyncAction(async () => void (await onFixWithAgent?.(finding)), {
    resetDelayMs: 1800,
  });
  const { priority, checkTitle, message, objectName } = finding.finding;
  const idx = total > 0 ? Math.min(total, Math.max(1, index + 1)) : 0;

  return (
    <aside
      aria-label="Детали замечания ATC"
      className={cn(
        "flex min-w-0 shrink-0 flex-col gap-2 border-t border-border/60 bg-card px-3 py-2.5 text-foreground",
        className,
      )}
      data-priority={priority}
      data-slot="sap-atc-docked-panel"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <SapBadge
            data-slot="sap-atc-panel-priority"
            size="sm"
            variant={priority === "P1" ? "error" : priority === "P2" ? "warning" : "info"}
          >
            {priority}
          </SapBadge>
          <span
            className="min-w-0 flex-1 break-words font-medium text-xs"
            data-slot="sap-atc-panel-title"
          >
            {checkTitle}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1" data-slot="sap-atc-panel-nav">
          <span
            className="font-mono text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-atc-panel-line"
          >{`Строка ${finding.line}`}</span>
          <SapIconButton
            disabled={total <= 1}
            icon={ChevronLeftIcon}
            label="Предыдущее замечание ATC"
            onClick={onPrev}
            size="icon-sm"
          />
          <span
            className="min-w-8 text-center font-mono text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-atc-panel-counter"
          >{`${idx}/${total}`}</span>
          <SapIconButton
            disabled={total <= 1}
            icon={ChevronRightIcon}
            label="Следующее замечание ATC"
            onClick={onNext}
            size="icon-sm"
          />
          <SapIconButton
            data-slot="sap-atc-panel-close"
            icon={XIcon}
            label="Закрыть панель ATC"
            onClick={onClose}
            size="icon-sm"
          />
        </div>
      </div>
      <p
        className="min-w-0 break-words text-muted-foreground text-xs"
        data-slot="sap-atc-panel-message"
      >
        {message}
      </p>
      <div className="flex min-w-0 items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
          {objectName || finding.path}
        </span>
        {onFixWithAgent ? (
          <SapButton
            actionStatus={fix.status}
            data-slot="sap-atc-fix-with-agent"
            onClick={() => void fix.run()}
            pending={fix.pending}
            size="xs"
            variant="outline"
          >
            <SparklesIcon aria-hidden className="size-3" />
            Исправить с агентом
          </SapButton>
        ) : null}
      </div>
    </aside>
  );
}
