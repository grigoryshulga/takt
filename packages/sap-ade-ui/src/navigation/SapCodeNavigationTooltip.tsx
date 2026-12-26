import { SapBadge } from "../core/ui/SapBadge";
import type { SapCodeNavigationPreview } from "./codeNavigation";

export interface SapCodeNavigationAnchorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SapRichHoverCard {
  readonly kind: string;
  readonly title?: string | undefined;
  readonly text?: string | undefined;
}

export type SapCodeNavigationTooltipPreview = SapCodeNavigationPreview & {
  readonly richCard?: SapRichHoverCard | undefined;
};

export interface SapCodeNavigationTooltipProps {
  readonly preview: SapCodeNavigationTooltipPreview | null;
  readonly richCard?: SapRichHoverCard | null | undefined;
  readonly anchorRect: SapCodeNavigationAnchorRect | null;
  readonly showHighlightBox?: boolean | undefined;
}

export function SapCodeNavigationTooltip({
  preview,
  anchorRect,
  showHighlightBox = true,
}: SapCodeNavigationTooltipProps) {
  if (!preview || !anchorRect) return null;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const left = Math.max(8, Math.min(anchorRect.left, vw - 308));
  const below = anchorRect.top + anchorRect.height + 6;
  const top = below + 88 > vh ? Math.max(8, anchorRect.top - 94) : below;

  return (
    <>
      {showHighlightBox && (
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-40 rounded-[3px] border border-[var(--sap-obj-clas)] bg-[var(--sap-obj-clas-surface)]/55"
          data-slot="sap-code-nav-token-pill"
          style={{
            left: `${Math.max(0, anchorRect.left - 3)}px`,
            top: `${Math.max(0, anchorRect.top - 1)}px`,
            width: `${Math.max(8, anchorRect.width + 6)}px`,
            height: `${Math.max(14, anchorRect.height + 2)}px`,
          }}
        />
      )}
      <div
        className="pointer-events-none fixed z-50 max-w-[340px] overflow-hidden rounded-lg border border-border bg-popover px-2.5 py-1.5 text-popover-foreground shadow-md"
        data-slot="sap-code-nav-tooltip"
        role="tooltip"
        style={{ left: `${left}px`, top: `${top}px` }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <SapBadge
            className="shrink-0 font-mono text-3xs uppercase tracking-tight"
            size="sm"
            variant="outline"
          >
            {preview.badge}
          </SapBadge>
          <span className="min-w-0 truncate font-medium font-mono text-2xs text-foreground">
            {preview.title}
          </span>
        </div>
        <div className="mt-0.5 truncate font-sans text-3xs text-muted-foreground">
          {preview.subtitle}
        </div>
      </div>
    </>
  );
}
