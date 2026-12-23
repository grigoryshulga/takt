import { ChevronLeftIcon, ChevronRightIcon, SparklesIcon, XIcon } from "lucide-react";
import type { SapAtcPriority } from "../core/sapRpcTypes";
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

const PRIORITY_BADGE_VARIANT: Readonly<Record<SapAtcPriority, "error" | "warning" | "info">> = {
  P1: "error",
  P2: "warning",
  P3: "info",
};

/**
 * Docked bottom inspector for ATC findings on the PR Diff tab.
 * Keeps code lines unbroken and uses a uniform 1px border perimeter without thick left strips.
 */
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
  const fixAction = useAsyncAction(
    async () => {
      if (!onFixWithAgent) return;
      await onFixWithAgent(finding);
    },
    { resetDelayMs: 1800 },
  );

  const item = finding.finding;
  const displayIndex = total > 0 ? Math.min(total, Math.max(1, index + 1)) : 0;

  return (
    <aside
      aria-label="Детали замечания ATC"
      className={cn(
        "flex min-w-0 shrink-0 flex-col gap-2 border-t border-border/60 bg-card px-3 py-2.5 text-foreground",
        className,
      )}
      data-priority={item.priority}
      data-slot="sap-atc-docked-panel"
    >
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <SapBadge
            data-slot="sap-atc-panel-priority"
            size="sm"
            variant={PRIORITY_BADGE_VARIANT[item.priority]}
          >
            {item.priority}
          </SapBadge>
          <span
            className="min-w-0 flex-1 break-words font-medium text-foreground text-xs leading-snug"
            data-slot="sap-atc-panel-title"
          >
            {item.checkTitle}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <span
            className="font-mono text-2xs text-muted-foreground tabular-nums"
            data-slot="sap-atc-panel-line"
          >
            {`Строка ${finding.line}`}
          </span>
          <div className="inline-flex items-center gap-0.5" data-slot="sap-atc-panel-nav">
            <SapIconButton
              aria-label="Предыдущее замечание ATC"
              disabled={total <= 1}
              icon={ChevronLeftIcon}
              label="Предыдущее замечание ATC"
              onClick={onPrev}
              size="icon-sm"
            />
            <span
              className="min-w-8 text-center font-mono text-2xs text-muted-foreground tabular-nums"
              data-slot="sap-atc-panel-counter"
            >
              {`${displayIndex}/${total}`}
            </span>
            <SapIconButton
              aria-label="Следующее замечание ATC"
              disabled={total <= 1}
              icon={ChevronRightIcon}
              label="Следующее замечание ATC"
              onClick={onNext}
              size="icon-sm"
            />
          </div>
          <SapIconButton
            aria-label="Закрыть панель ATC"
            data-slot="sap-atc-panel-close"
            icon={XIcon}
            label="Закрыть панель ATC"
            onClick={onClose}
            size="icon-sm"
          />
        </div>
      </div>

      <p
        className="min-w-0 break-words text-muted-foreground text-xs leading-relaxed"
        data-slot="sap-atc-panel-message"
      >
        {item.message}
      </p>

      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground">
          {item.objectName || finding.path}
        </span>

        {onFixWithAgent ? (
          <SapButton
            actionStatus={fixAction.status}
            data-slot="sap-atc-fix-with-agent"
            onClick={() => void fixAction.run()}
            pending={fixAction.pending}
            pendingLabel="Отправка…"
            size="xs"
            successLabel="Отправлено"
            variant="outline"
          >
            <SparklesIcon aria-hidden className="size-3" />
            <span>Исправить с агентом</span>
          </SapButton>
        ) : null}
      </div>
    </aside>
  );
}
