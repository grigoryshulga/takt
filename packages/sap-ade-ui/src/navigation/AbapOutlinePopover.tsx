import { SearchIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { AbaplintOutlineNode } from "../abaplint/abaplintTypes";
import { cn } from "../core/ui/cn";
import {
  filterOutlineEntries,
  groupOutlineEntries,
  hasMergedDefAndImpl,
  type AbapOutlineEntry,
  type AbapOutlineKindBadge,
} from "./abapOutline";

export interface AbapOutlinePopoverProps {
  readonly open: boolean;
  readonly nodes: readonly AbaplintOutlineNode[];
  readonly loading?: boolean | undefined;
  readonly activeLine?: number | undefined;
  readonly onSelectSymbol: (entry: AbapOutlineEntry) => void;
  readonly onClose: () => void;
  readonly ignoreOutsideRef?: RefObject<HTMLElement | null> | undefined;
  readonly className?: string | undefined;
}

const KIND_BADGE_CLASSES: Readonly<Record<AbapOutlineKindBadge, string>> = {
  I: "border-info/30 bg-info/12 text-info-foreground",
  M: "border-[var(--sap-obj-clas)]/35 bg-[var(--sap-obj-clas-surface)] text-[var(--sap-obj-clas)]",
  A: "border-warning/35 bg-warning/12 text-warning-foreground",
  T: "border-success/35 bg-success/12 text-success-foreground",
  C: "border-warning/35 bg-warning/12 text-warning-foreground",
  F: "border-[var(--sap-obj-prog)]/35 bg-[var(--sap-obj-prog)]/12 text-[var(--sap-obj-prog)]",
  E: "border-info/35 bg-info/12 text-info-foreground",
  K: "border-border bg-muted text-foreground",
};

export function AbapOutlinePopover(props: AbapOutlinePopoverProps) {
  if (!props.open) return null;
  return <AbapOutlinePopoverDialog {...props} />;
}

function AbapOutlinePopoverDialog({
  nodes,
  loading = false,
  activeLine,
  onSelectSymbol,
  onClose,
  ignoreOutsideRef,
  className,
}: AbapOutlinePopoverProps) {
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(() => {
    if (activeLine === undefined) return 0;
    const initialEntries = groupOutlineEntries(filterOutlineEntries(nodes, "")).flatMap(
      (group) => group.entries,
    );
    const matchIdx = initialEntries.findIndex(
      (entry) =>
        entry.line === activeLine ||
        (entry.endLine !== undefined && activeLine >= entry.line && activeLine <= entry.endLine),
    );
    return matchIdx >= 0 ? matchIdx : 0;
  });
  const inputRef = useRef<HTMLInputElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const filteredEntries = useMemo(() => filterOutlineEntries(nodes, query), [nodes, query]);
  const groups = useMemo(() => groupOutlineEntries(filteredEntries), [filteredEntries]);
  const orderedEntries = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  const showDefImplBadge = useMemo(() => hasMergedDefAndImpl(nodes), [nodes]);

  const safeSelectedIndex =
    orderedEntries.length === 0 ? -1 : Math.min(selectedIndex, orderedEntries.length - 1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the search input when the outline popover mounts
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes popover on outside pointer click
  useEffect(() => {
    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current) return;
      const target = event.target as Node;
      if (containerRef.current.contains(target) || ignoreOutsideRef?.current?.contains(target)) {
        return;
      }
      onClose();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, [ignoreOutsideRef, onClose]);

  const selectEntry = (entry: AbapOutlineEntry) => {
    onSelectSymbol(entry);
    onClose();
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onClose();
      return;
    }
    if (orderedEntries.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setSelectedIndex((current) => (current + 1) % orderedEntries.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setSelectedIndex((current) => (current - 1 + orderedEntries.length) % orderedEntries.length);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const target = orderedEntries[safeSelectedIndex];
      if (target) {
        selectEntry(target);
      }
    }
  };

  const entryIndexById = new Map<string, number>();
  orderedEntries.forEach((entry, idx) => {
    entryIndexById.set(entry.id, idx);
  });

  return (
    <div
      aria-label="Структура символов ABAP"
      className={cn(
        "z-50 flex w-[340px] max-w-[min(420px,calc(100vw-2rem))] flex-col overflow-hidden rounded-lg border border-border bg-popover text-popover-foreground shadow-lg",
        className,
      )}
      data-slot="abap-outline-popover"
      onKeyDown={handleKeyDown}
      ref={containerRef}
      role="dialog"
    >
      <div className="flex items-center gap-2 border-border/60 border-b px-2.5 py-2">
        <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          aria-label="Фильтр символов"
          autoFocus
          className="min-w-0 flex-1 bg-transparent text-foreground text-xs outline-none placeholder:text-muted-foreground"
          data-slot="abap-outline-search"
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setSelectedIndex(0);
          }}
          placeholder="Фильтр символов..."
          ref={inputRef}
          type="text"
          value={query}
        />
        <span
          className="inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded border border-border/70 bg-muted/60 px-1.5 font-mono text-3xs text-muted-foreground tabular-nums"
          data-slot="abap-outline-count"
        >
          {orderedEntries.length}
        </span>
      </div>

      <div
        aria-label="Список символов"
        className="max-h-[300px] overflow-y-auto py-1"
        data-slot="abap-outline-list"
        role="listbox"
      >
        {loading ? (
          <div
            className="px-3 py-6 text-center text-muted-foreground text-xs"
            data-slot="abap-outline-loading"
          >
            Анализируем структуру символов...
          </div>
        ) : orderedEntries.length === 0 ? (
          <div
            className="px-3 py-6 text-center text-muted-foreground text-xs"
            data-slot="abap-outline-empty"
          >
            {query.trim() ? "Нет совпадений по фильтру" : "Символы не найдены"}
          </div>
        ) : (
          groups.map((group) => (
            <div className="py-0.5" data-outline-section={group.id} key={group.id}>
              <div className="px-2.5 py-1 font-medium text-3xs text-muted-foreground">
                {group.label}
              </div>
              {group.entries.map((entry) => {
                const flatIndex = entryIndexById.get(entry.id) ?? -1;
                const isActive = flatIndex === safeSelectedIndex;
                return (
                  <button
                    aria-selected={isActive}
                    className={cn(
                      "flex w-full items-center gap-2 px-2.5 py-1.5 text-left transition-colors",
                      isActive
                        ? "bg-accent text-accent-foreground"
                        : "text-foreground hover:bg-muted/60",
                    )}
                    data-outline-badge={entry.badge}
                    data-outline-line={entry.line}
                    data-slot="abap-outline-item"
                    key={entry.id}
                    onClick={() => selectEntry(entry)}
                    onMouseEnter={() => {
                      if (flatIndex >= 0) setSelectedIndex(flatIndex);
                    }}
                    role="option"
                    type="button"
                  >
                    <span
                      className={cn(
                        "inline-flex size-4 shrink-0 items-center justify-center rounded border font-mono font-semibold text-3xs leading-none",
                        KIND_BADGE_CLASSES[entry.badge],
                      )}
                    >
                      {entry.badge}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-medium font-mono text-xs">
                      {entry.name}
                    </span>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                      L{entry.line}
                    </span>
                  </button>
                );
              })}
            </div>
          ))
        )}
      </div>

      <div className="flex items-center justify-between gap-2 border-border/60 border-t bg-muted/35 px-2.5 py-1.5 text-3xs text-muted-foreground">
        <span className="truncate">↑↓ навигация · ↵ к реализации · Esc закрыть</span>
        {showDefImplBadge ? (
          <span
            className="shrink-0 font-medium font-mono text-3xs text-muted-foreground"
            data-slot="abap-outline-def-impl"
          >
            Def+Impl
          </span>
        ) : null}
      </div>
    </div>
  );
}
