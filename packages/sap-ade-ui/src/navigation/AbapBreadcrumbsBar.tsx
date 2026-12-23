import { ChevronRightIcon, ListTreeIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { formatEnvLabel, normalizeSapEnvironmentTone, type SapEnvironment } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { cn } from "../core/ui/cn";
import { AbapOutlinePopover } from "./AbapOutlinePopover";
import {
  isOutlineShortcutEvent,
  resolveOutlineBreadcrumbs,
  type AbapBreadcrumbSegment,
  type AbapOutlineEntry,
} from "./abapOutline";
import { isOutlineObjectType, useAbapOutline, type UseAbapOutlineInput } from "./useAbapOutline";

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

export interface AbapOutlineHeaderProps extends Omit<UseAbapOutlineInput, "enabled"> {
  readonly env?: SapEnvironment | undefined;
  readonly activeLine?: number | undefined;
  readonly fallbackSymbol?: string | undefined;
  readonly containerRef?: RefObject<HTMLElement | null> | undefined;
  readonly onJumpToLine?: ((line: number) => void) | undefined;
  readonly className?: string | undefined;
}

export function AbapOutlineHeader({
  env,
  activeLine = 1,
  fallbackSymbol,
  containerRef,
  onJumpToLine,
  className,
  ...req
}: AbapOutlineHeaderProps) {
  const { client, objectType, objectName, filename } = req;
  const supported = Boolean(client && isOutlineObjectType(objectType, filename));
  const [open, setOpen] = useState(false);
  const [jump, setJump] = useState<{ readonly key: string; readonly line: number } | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const idKey = `${objectType ?? ""}:${objectName ?? ""}:${filename ?? ""}`;
  const currentLine = jump?.key === idKey ? jump.line : activeLine;
  const outline = useAbapOutline({ ...req, enabled: supported });
  const resolvedType = (objectType ?? "ABAP").trim().toUpperCase();
  const resolvedName = (objectName ?? filename ?? "").trim().toUpperCase();
  const segments = useMemo(() => {
    const base = resolveOutlineBreadcrumbs(outline.nodes, currentLine, {
      objectType: resolvedType,
      objectName: resolvedName || undefined,
    });
    if (!fallbackSymbol || base.some((s) => s.kind === "symbol")) return base;
    return [
      ...base,
      {
        id: `symbol:${fallbackSymbol}`,
        label: fallbackSymbol.toUpperCase(),
        kind: "symbol" as const,
        line: currentLine,
      },
    ];
  }, [currentLine, fallbackSymbol, outline.nodes, resolvedName, resolvedType]);
  const toggleOpen = useCallback(() => setOpen((prev) => !prev), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles Cmd/Ctrl+Shift+O for the visible focused ABAP source pane
  useEffect(() => {
    if (!supported) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isOutlineShortcutEvent(event) || !rootRef.current?.offsetParent) return;
      const activeEl = document.activeElement;
      const scopeEl = containerRef?.current;
      if (
        activeEl &&
        activeEl !== document.body &&
        scopeEl &&
        !scopeEl.contains(activeEl) &&
        !rootRef.current.contains(activeEl)
      )
        return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [containerRef, supported]);

  if (!supported) return null;
  const handleJump = (line: number) => {
    setJump({ key: idKey, line });
    onJumpToLine?.(line);
  };

  return (
    <div
      className={cn("relative min-w-0 shrink-0", className)}
      data-slot="abap-outline-header"
      ref={rootRef}
    >
      <AbapBreadcrumbsBar
        env={env}
        objectType={resolvedType}
        onSelectSegment={(seg) =>
          seg.line !== undefined && seg.kind !== "object" ? handleJump(seg.line) : toggleOpen()
        }
        onToggleOutline={toggleOpen}
        outlineOpen={open}
        segments={segments}
      />
      <AbapOutlinePopover
        activeLine={currentLine}
        className="absolute top-full left-0 mt-1"
        ignoreOutsideRef={rootRef}
        loading={outline.loading}
        nodes={outline.nodes}
        onClose={() => setOpen(false)}
        onSelectSymbol={(entry: AbapOutlineEntry) => handleJump(entry.line)}
        open={open}
      />
    </div>
  );
}
