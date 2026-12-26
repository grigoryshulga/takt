import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

export interface SapNavigationHistoryControlsProps {
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
  readonly backLabel?: string | undefined;
  readonly forwardLabel?: string | undefined;
  readonly showShortcutHint?: boolean | undefined;
  readonly className?: string | undefined;
}

const BTN_CLS =
  "inline-flex h-full w-6 cursor-pointer items-center justify-center text-foreground transition-colors outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:cursor-default disabled:text-muted-foreground/45";

export function SapNavigationHistoryControls({
  canBack,
  canForward,
  onBack,
  onForward,
  backLabel,
  forwardLabel,
  showShortcutHint = false,
  className,
}: SapNavigationHistoryControlsProps) {
  const backTip = backLabel ? `Назад: ${backLabel} (Alt+←)` : "Назад (Alt+←)";
  const fwdTip = forwardLabel ? `Вперёд: ${forwardLabel} (Alt+→)` : "Вперёд (Alt+→)";

  return (
    <div
      className={cn("inline-flex shrink-0 items-center gap-1.5", className)}
      data-slot="sap-nav-history-controls"
    >
      <div
        aria-label="История навигации"
        className="inline-flex h-6 shrink-0 items-center overflow-hidden rounded-md border border-border bg-card/85 shadow-xs/5"
        role="group"
      >
        <SapTooltip label={backTip}>
          <button
            aria-label={backTip}
            className={BTN_CLS}
            data-slot="sap-nav-history-back"
            disabled={!canBack}
            onClick={onBack}
            type="button"
          >
            <ArrowLeftIcon aria-hidden className="size-3" />
          </button>
        </SapTooltip>
        <span aria-hidden className="h-3.5 w-px shrink-0 bg-border/80" />
        <SapTooltip label={fwdTip}>
          <button
            aria-label={fwdTip}
            className={BTN_CLS}
            data-slot="sap-nav-history-forward"
            disabled={!canForward}
            onClick={onForward}
            type="button"
          >
            <ArrowRightIcon aria-hidden className="size-3" />
          </button>
        </SapTooltip>
      </div>
      {showShortcutHint && (
        <span
          aria-hidden="true"
          className="hidden shrink-0 select-none font-mono text-3xs text-muted-foreground/75 @[540px]:inline"
          data-slot="sap-nav-history-hint"
        >
          Alt+←/→
        </span>
      )}
    </div>
  );
}
