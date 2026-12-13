import { ChevronRightIcon, ListTreeIcon } from "lucide-react";
import { Fragment } from "react";
import { formatEnvLabel, normalizeSapEnvironmentTone, type SapEnvironment } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { cn } from "../core/ui/cn";
import type { AbapBreadcrumbSegment } from "./abapOutline";

export interface AbapBreadcrumbsBarProps {
  readonly objectType: string;
  readonly segments: readonly AbapBreadcrumbSegment[];
  readonly env?: SapEnvironment | undefined;
  readonly outlineOpen?: boolean | undefined;
  readonly onToggleOutline: () => void;
  readonly onSelectSegment?: ((segment: AbapBreadcrumbSegment) => void) | undefined;
  readonly className?: string | undefined;
}

const ENV_BADGE_STYLES = {
  dev: {
    pill: "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
    dot: "bg-[var(--sap-env-dev)]",
  },
  test: {
    pill: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
    dot: "bg-[var(--sap-env-test)]",
  },
  prd: {
    pill: "border-[var(--sap-env-prd)]/60 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
    dot: "bg-[var(--sap-env-prd)]",
  },
} as const;

export function AbapBreadcrumbsBar({
  objectType,
  segments,
  env,
  outlineOpen = false,
  onToggleOutline,
  onSelectSegment,
  className,
}: AbapBreadcrumbsBarProps) {
  const normalizedType = objectType.trim().toUpperCase() || "ABAP";
  const envTone = env ? normalizeSapEnvironmentTone(env) : undefined;
  const envStyle = envTone ? ENV_BADGE_STYLES[envTone] : undefined;
  const hasSymbolSegment = segments.some((segment) => segment.kind === "symbol");

  return (
    <div
      aria-label="Навигация по символам ABAP"
      className={cn(
        "flex min-w-0 shrink-0 items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2 py-1",
        className,
      )}
      data-slot="abap-breadcrumbs-bar"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        <SapBadge className="shrink-0 font-mono uppercase" size="sm" variant="outline">
          {normalizedType}
        </SapBadge>

        {segments.map((segment, index) => {
          const isSymbol = segment.kind === "symbol";
          return (
            <Fragment key={segment.id}>
              {index > 0 ? (
                <ChevronRightIcon
                  aria-hidden
                  className="size-3 shrink-0 text-muted-foreground/70"
                />
              ) : null}
              {isSymbol ? (
                <button
                  aria-expanded={outlineOpen}
                  aria-haspopup="dialog"
                  className={cn(
                    "inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-2xs transition-colors",
                    outlineOpen
                      ? "border-border bg-accent text-accent-foreground"
                      : "border-border/70 bg-muted/40 text-foreground hover:bg-muted/80",
                  )}
                  data-breadcrumb-kind="symbol"
                  data-slot="abap-breadcrumb-symbol"
                  onClick={onToggleOutline}
                  type="button"
                >
                  <span className="max-w-52 truncate font-medium">{segment.label}</span>
                  <kbd className="shrink-0 rounded bg-background/80 px-1 py-0.5 font-sans text-3xs text-muted-foreground">
                    ⌘⇧O
                  </kbd>
                </button>
              ) : segment.kind === "section" ? (
                <span
                  className="shrink-0 text-2xs text-muted-foreground"
                  data-breadcrumb-kind="section"
                >
                  {segment.label}
                </span>
              ) : (
                <button
                  className="max-w-44 shrink-0 truncate rounded px-1 py-0.5 font-medium font-mono text-2xs text-foreground transition-colors hover:bg-muted/60"
                  data-breadcrumb-kind="object"
                  onClick={() => {
                    if (onSelectSegment) {
                      onSelectSegment(segment);
                    } else {
                      onToggleOutline();
                    }
                  }}
                  type="button"
                >
                  {segment.label}
                </button>
              )}
            </Fragment>
          );
        })}

        {!hasSymbolSegment ? (
          <button
            aria-expanded={outlineOpen}
            aria-haspopup="dialog"
            className={cn(
              "ml-1 inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-2xs transition-colors",
              outlineOpen
                ? "border-border bg-accent text-accent-foreground"
                : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted/80 hover:text-foreground",
            )}
            data-slot="abap-outline-trigger"
            onClick={onToggleOutline}
            type="button"
          >
            <ListTreeIcon aria-hidden className="size-3 shrink-0" />
            <span>Outline</span>
            <kbd className="rounded bg-background/80 px-1 py-0.5 font-sans text-3xs text-muted-foreground">
              ⌘⇧O
            </kbd>
          </button>
        ) : null}
      </div>

      {env && envStyle ? (
        <span
          className={cn(
            "inline-flex h-4.5 shrink-0 items-center gap-1.5 rounded-sm border px-1.5 font-medium text-3xs leading-none tracking-tight",
            envStyle.pill,
          )}
          data-sap-env={envTone}
          data-slot="abap-breadcrumbs-env"
        >
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", envStyle.dot)} />
          <span>{formatEnvLabel(env)}</span>
        </span>
      ) : null}
    </div>
  );
}
