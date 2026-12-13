import { SapBadge } from "../core/ui/SapBadge";
import { cn } from "../core/ui/cn";
import type { SapCodeNavigationPreview } from "./codeNavigation";
import type { AbapSignatureDirection, SapRichHoverCard } from "./hoverDecode";

export interface SapCodeNavigationAnchorRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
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

function directionTextClass(direction: AbapSignatureDirection): string {
  switch (direction) {
    case "IMPORTING":
      return "text-[var(--sap-obj-clas)]";
    case "EXPORTING":
      return "text-success-foreground";
    case "CHANGING":
      return "text-warning-foreground";
    case "RETURNING":
      return "text-foreground";
    case "RAISING":
    case "EXCEPTIONS":
      return "text-error-foreground";
  }
}

function messageTypeBadgeClass(type: string): string {
  switch (type.toUpperCase()) {
    case "E":
    case "A":
    case "X":
      return "border-error/45 bg-error-surface text-error-foreground";
    case "W":
      return "border-warning/45 bg-warning-surface text-warning-foreground";
    case "S":
      return "border-success/45 bg-success/15 text-success-foreground";
    case "I":
      return "border-info/45 bg-info/15 text-info-foreground";
    default:
      return "border-border bg-muted text-muted-foreground";
  }
}

function splitTypeKeyword(typeText: string): { readonly keyword: string; readonly rest: string } {
  const match =
    /^(TYPE(?:\s+(?:REF\s+TO|STANDARD\s+TABLE\s+OF|SORTED\s+TABLE\s+OF|HASHED\s+TABLE\s+OF|TABLE\s+OF|RANGE\s+OF|LINE\s+OF))?|LIKE(?:\s+(?:REF\s+TO|TABLE\s+OF|LINE\s+OF))?)\s+(.+)$/i.exec(
      typeText.trim(),
    );
  if (!match) return { keyword: "", rest: typeText };
  return { keyword: match[1]!.toUpperCase(), rest: match[2]! };
}

function renderRichCard(card: SapRichHoverCard) {
  if (card.kind === "signature") {
    return (
      <div className="min-w-[280px] max-w-[460px]" data-hover-card="signature">
        <div className="flex items-center justify-between gap-3 border-border/60 border-b px-3 py-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded border border-border/60 bg-[var(--sap-obj-clas-surface)] px-1 font-mono font-semibold text-3xs text-[var(--sap-obj-clas)]">
              {card.badge}
            </span>
            <span className="truncate font-mono font-semibold text-2xs text-foreground">
              {card.title}
            </span>
          </div>
          {card.visibility ? (
            <span className="inline-flex shrink-0 items-center rounded border border-border/60 bg-muted/60 px-1.5 py-0.5 font-sans text-3xs text-muted-foreground">
              {card.visibility}
            </span>
          ) : null}
        </div>

        {card.parameters.length > 0 ? (
          <div className="flex flex-col gap-1 px-3 py-2" data-slot="sap-hover-signature-params">
            {card.parameters.map((param) => {
              const split = splitTypeKeyword(param.typeText);
              return (
                <div
                  className="grid grid-cols-[68px_minmax(56px,auto)_minmax(72px,auto)_minmax(0,1fr)] items-baseline gap-x-2 text-2xs"
                  key={`${param.direction}:${param.name}:${param.typeText}`}
                >
                  <span
                    className={cn(
                      "font-mono text-3xs uppercase tracking-tight",
                      directionTextClass(param.direction),
                    )}
                  >
                    {param.direction}
                  </span>
                  <span className="font-medium font-mono text-foreground">{param.name}</span>
                  <span className="font-mono">
                    {split.keyword ? (
                      <span className="text-muted-foreground">{split.keyword} </span>
                    ) : null}
                    <span className="text-foreground">{split.rest}</span>
                  </span>
                  {param.description ? (
                    <span className="truncate font-sans text-muted-foreground">
                      {param.description}
                    </span>
                  ) : (
                    <span />
                  )}
                </div>
              );
            })}
          </div>
        ) : card.typeText ? (
          <div className="px-3 py-2 font-mono text-2xs text-foreground">{card.typeText}</div>
        ) : card.signatureLine ? (
          <div className="px-3 py-2 font-mono text-2xs text-muted-foreground">
            {card.signatureLine}
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 border-border/60 border-t bg-muted/35 px-3 py-1.5 text-3xs text-muted-foreground">
          <span className="truncate font-sans">
            {card.sourceLabel}
            {card.hint ? ` · ${card.hint}` : ""}
          </span>
          {card.ownerName ? (
            <span className="shrink-0 font-mono text-muted-foreground">{card.ownerName}</span>
          ) : null}
        </div>
      </div>
    );
  }

  if (card.kind === "message") {
    return (
      <div className="min-w-[260px] max-w-[420px]" data-hover-card="message">
        <div className="flex items-center justify-between gap-3 px-3 pt-2 pb-1">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="inline-flex shrink-0 items-center rounded border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
              T100
            </span>
            <span className="truncate font-mono font-semibold text-2xs text-foreground">
              {card.messageClass} / {card.messageNumber}
            </span>
            {card.messageType ? (
              <span
                className={cn(
                  "inline-flex h-4 min-w-4 shrink-0 items-center justify-center rounded border px-1 font-mono font-semibold text-3xs",
                  messageTypeBadgeClass(card.messageType),
                )}
              >
                {card.messageType}
              </span>
            ) : null}
          </div>
          <span className="shrink-0 font-sans text-3xs text-muted-foreground">
            SE91 · {card.typeLabel}
          </span>
        </div>
        <div className="flex items-baseline justify-between gap-3 px-3 pt-0.5 pb-2">
          {card.status === "found" && card.text ? (
            <p className="min-w-0 font-sans text-xs leading-snug text-foreground">{`«${card.text}»`}</p>
          ) : (
            <p className="min-w-0 font-sans text-2xs leading-snug text-muted-foreground">
              {card.reason ??
                (card.status === "unsupported"
                  ? "Расшифровка T100 недоступна"
                  : "Сообщение не найдено в T100")}
            </p>
          )}
          <span className="shrink-0 font-mono text-3xs text-muted-foreground">
            {card.languageLabel}
          </span>
        </div>
      </div>
    );
  }

  return (
    <div
      className="flex min-w-[220px] max-w-[420px] items-baseline justify-between gap-3 px-3 py-2"
      data-hover-card="textSymbol"
    >
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="inline-flex shrink-0 items-center rounded border border-border/60 bg-muted/70 px-1.5 py-0.5 font-mono text-3xs text-foreground">
          {`TEXT-${card.symbolKey}`}
        </span>
        {card.status === "found" && card.text ? (
          <span className="min-w-0 font-sans text-xs leading-snug text-foreground">
            {`«${card.text}»`}
          </span>
        ) : card.fallbackText ? (
          <span className="min-w-0 font-sans text-xs leading-snug text-muted-foreground">
            {`«${card.fallbackText}»`}
          </span>
        ) : (
          <span className="min-w-0 font-sans text-2xs leading-snug text-muted-foreground">
            {card.reason ??
              (card.status === "unsupported"
                ? "Расшифровка текстовых символов недоступна"
                : "Текстовый символ не найден")}
          </span>
        )}
      </div>
      <span className="shrink-0 font-mono text-3xs text-muted-foreground">
        {card.languageLabel}
      </span>
    </div>
  );
}

export function SapCodeNavigationTooltip({
  preview,
  richCard,
  anchorRect,
  showHighlightBox = true,
}: SapCodeNavigationTooltipProps) {
  const effectiveCard = richCard ?? preview?.richCard ?? null;
  if ((!preview && !effectiveCard) || !anchorRect) return null;

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 800;
  const estimatedWidth = effectiveCard ? 420 : 300;
  const estimatedHeight = effectiveCard?.kind === "signature" ? 160 : 88;
  const left = Math.max(8, Math.min(anchorRect.left, viewportWidth - estimatedWidth - 8));
  const preferBelowTop = anchorRect.top + anchorRect.height + 6;
  const top =
    preferBelowTop + estimatedHeight > viewportHeight
      ? Math.max(8, anchorRect.top - estimatedHeight - 6)
      : preferBelowTop;

  const isMessageHighlight = effectiveCard?.kind === "message";

  return (
    <>
      {showHighlightBox ? (
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none fixed z-40 rounded-[3px] border",
            isMessageHighlight
              ? "border-error/70 bg-error-surface/65"
              : "border-[var(--sap-obj-clas)] bg-[var(--sap-obj-clas-surface)]/55",
          )}
          data-slot="sap-code-nav-token-pill"
          style={{
            left: `${Math.max(0, anchorRect.left - 3)}px`,
            top: `${Math.max(0, anchorRect.top - 1)}px`,
            width: `${Math.max(8, anchorRect.width + 6)}px`,
            height: `${Math.max(14, anchorRect.height + 2)}px`,
          }}
        />
      ) : null}
      <div
        className={cn(
          "pointer-events-none fixed z-50 overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-md",
          effectiveCard ? "" : "max-w-[340px] px-2.5 py-1.5",
        )}
        data-slot="sap-code-nav-tooltip"
        role="tooltip"
        style={{ left: `${left}px`, top: `${top}px` }}
      >
        {effectiveCard ? (
          renderRichCard(effectiveCard)
        ) : preview ? (
          <>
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
          </>
        ) : null}
      </div>
    </>
  );
}
