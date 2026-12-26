import { ChevronRightIcon, ListTreeIcon } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { SapEnvironment } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapContourBadge } from "../core/ui/SapContourBadge";
import { cn } from "../core/ui/cn";
import { AbapOutlinePopover } from "./AbapOutlinePopover";
import {
  isOutlineShortcutEvent,
  resolveOutlineBreadcrumbs,
  type AbapBreadcrumbSegment,
  type AbapOutlineEntry,
} from "./abapOutline";
import { isOutlineObjectType, useAbapOutline, type UseAbapOutlineInput } from "./useAbapOutline";

type Opt<T> = T | undefined;
export interface AbapBreadcrumbsBarProps {
  readonly objectType: string;
  readonly segments: readonly AbapBreadcrumbSegment[];
  readonly env?: Opt<SapEnvironment>;
  readonly outlineOpen?: Opt<boolean>;
  readonly onToggleOutline: () => void;
  readonly onSelectSegment?: Opt<(segment: AbapBreadcrumbSegment) => void>;
  readonly className?: Opt<string>;
}
export interface AbapOutlineHeaderProps extends Omit<UseAbapOutlineInput, "enabled"> {
  readonly env?: Opt<SapEnvironment>;
  readonly activeLine?: Opt<number>;
  readonly fallbackSymbol?: Opt<string>;
  readonly containerRef?: Opt<RefObject<HTMLElement | null>>;
  readonly onJumpToLine?: Opt<(line: number) => void>;
  readonly className?: Opt<string>;
}

const BAR_CLS =
  "flex min-w-0 shrink-0 items-center justify-between gap-2 rounded-md border border-border/60 bg-background px-2 py-1";
const KBD = (
  <kbd className="shrink-0 rounded bg-background/80 px-1 py-0.5 font-sans text-3xs text-muted-foreground">
    ⌘⇧O
  </kbd>
);

export function AbapBreadcrumbsBar({
  objectType,
  segments,
  env,
  outlineOpen = false,
  onToggleOutline,
  onSelectSegment,
  className,
}: AbapBreadcrumbsBarProps) {
  const hasSymbol = segments.some((s) => s.kind === "symbol");
  const triggerCls = outlineOpen
    ? "border-border bg-accent text-accent-foreground"
    : "border-border/70 bg-muted/40 text-foreground hover:bg-muted/80";
  return (
    <div
      aria-label="Навигация по символам ABAP"
      className={cn(BAR_CLS, className)}
      data-slot="abap-breadcrumbs-bar"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]">
        <SapBadge className="shrink-0 font-mono uppercase" size="sm" variant="outline">
          {objectType.trim().toUpperCase() || "ABAP"}
        </SapBadge>
        {segments.map((seg, i) => (
          <Fragment key={seg.id}>
            {i > 0 && (
              <ChevronRightIcon aria-hidden className="size-3 shrink-0 text-muted-foreground/70" />
            )}
            {seg.kind === "symbol" ? (
              <button
                aria-expanded={outlineOpen}
                aria-haspopup="dialog"
                className={cn(
                  "inline-flex min-w-0 shrink-0 items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-2xs transition-colors",
                  triggerCls,
                )}
                data-breadcrumb-kind="symbol"
                data-slot="abap-breadcrumb-symbol"
                onClick={onToggleOutline}
                type="button"
              >
                <span className="max-w-52 truncate font-medium">{seg.label}</span>
                {KBD}
              </button>
            ) : seg.kind === "section" ? (
              <span
                className="shrink-0 text-2xs text-muted-foreground"
                data-breadcrumb-kind="section"
              >
                {seg.label}
              </span>
            ) : (
              <button
                className="max-w-44 shrink-0 truncate rounded px-1 py-0.5 font-medium font-mono text-2xs text-foreground transition-colors hover:bg-muted/60"
                data-breadcrumb-kind="object"
                onClick={() => (onSelectSegment ? onSelectSegment(seg) : onToggleOutline())}
                type="button"
              >
                {seg.label}
              </button>
            )}
          </Fragment>
        ))}
        {!hasSymbol && (
          <button
            aria-expanded={outlineOpen}
            aria-haspopup="dialog"
            className={cn(
              "ml-1 inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-2xs transition-colors",
              triggerCls,
            )}
            data-slot="abap-outline-trigger"
            onClick={onToggleOutline}
            type="button"
          >
            <ListTreeIcon aria-hidden className="size-3 shrink-0" />
            <span>Outline</span>
            {KBD}
          </button>
        )}
      </div>
      {env && <SapContourBadge env={env} size="sm" />}
    </div>
  );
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
  const [jump, setJump] = useState<{ key: string; line: number } | null>(null);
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
    return fallbackSymbol && !base.some((s) => s.kind === "symbol")
      ? [
          ...base,
          {
            id: `symbol:${fallbackSymbol}`,
            label: fallbackSymbol.toUpperCase(),
            kind: "symbol" as const,
            line: currentLine,
          },
        ]
      : base;
  }, [currentLine, fallbackSymbol, outline.nodes, resolvedName, resolvedType]);
  const toggleOpen = useCallback(() => setOpen((p) => !p), []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles Cmd/Ctrl+Shift+O for the visible focused ABAP source pane
  useEffect(() => {
    if (!supported) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isOutlineShortcutEvent(e) || !rootRef.current?.offsetParent) return;
      const active = document.activeElement,
        scope = containerRef?.current;
      if (
        active &&
        active !== document.body &&
        scope &&
        !scope.contains(active) &&
        !rootRef.current.contains(active)
      )
        return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen((p) => !p);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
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
        onSelectSegment={(s) =>
          s.line !== undefined && s.kind !== "object" ? handleJump(s.line) : toggleOpen()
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
        onSelectSymbol={(e: AbapOutlineEntry) => handleJump(e.line)}
        open={open}
      />
    </div>
  );
}
