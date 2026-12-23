import { Popover } from "@base-ui/react/popover";
import {
  ArrowUpDownIcon,
  CheckIcon,
  ChevronDownIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "../core/ui/cn";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import {
  DEFAULT_SAP_PR_LIST_FILTERS,
  SAP_PR_CHECKS_FILTER_LABELS,
  SAP_PR_SORT_LABELS,
  SAP_PR_STATE_FILTER_LABELS,
  countActiveSapPrFilters,
  getSapPrFilterChips,
  type SapPrListChecksFilter,
  type SapPrListFacetOptions,
  type SapPrListFilterChip,
  type SapPrListFilterState,
  type SapPrListSort,
  type SapPrListStateFilter,
} from "./sapPrListFilterModel";

const WIDE_BREAKPOINT_PX = 512;

const STATE_OPTIONS: readonly SapPrListStateFilter[] = ["all", "open", "draft", "merged", "closed"];
const CHECKS_OPTIONS: readonly SapPrListChecksFilter[] = ["all", "passing", "failing"];
const SORT_OPTIONS: readonly SapPrListSort[] = ["updated", "created", "number"];

export interface SapPrListFiltersProps {
  readonly filters: SapPrListFilterState;
  readonly options: SapPrListFacetOptions;
  readonly refreshing?: boolean | undefined;
  readonly layoutMode?: "auto" | "wide" | "narrow" | undefined;
  readonly onChange: (next: SapPrListFilterState) => void;
  readonly onRefresh?: (() => void) | undefined;
  readonly className?: string | undefined;
}

const POPUP_CLASS =
  "z-50 min-w-56 max-w-72 rounded-md border border-border bg-popover p-1.5 text-popover-foreground shadow-md outline-none";

const MENU_SECTION_LABEL_CLASS =
  "px-2 pt-1.5 pb-1 font-medium text-2xs text-muted-foreground uppercase tracking-wide";

const MENU_ITEM_CLASS =
  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-sm px-2 py-1.5 text-left text-xs text-foreground transition-colors hover:bg-muted focus-visible:outline-2 focus-visible:outline-ring";

const CONTROL_BUTTON_CLASS =
  "inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--control-radius)] border border-border/70 bg-background px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring";

export function SapPrListFilters({
  filters,
  options,
  refreshing = false,
  layoutMode = "auto",
  onChange,
  onRefresh,
  className,
}: SapPrListFiltersProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [measuredNarrow, setMeasuredNarrow] = useState(false);
  const [quickStateOpen, setQuickStateOpen] = useState(false);
  const [sortOpen, setSortOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- defers ResizeObserver width updates to the next animation frame to prevent ResizeObserver loop notifications
  useEffect(() => {
    if (layoutMode !== "auto") return;
    const node = rootRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    let rafId: number | null = null;
    const applyWidth = (width: number) => {
      if (width <= 0) return;
      const next = width < WIDE_BREAKPOINT_PX;
      setMeasuredNarrow((prev) => (prev === next ? prev : next));
    };
    const scheduleUpdate = (width: number) => {
      if (width <= 0) return;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      if (typeof requestAnimationFrame === "function") {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          applyWidth(width);
        });
      } else {
        applyWidth(width);
      }
    };
    applyWidth(node.getBoundingClientRect().width);
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) scheduleUpdate(entry.contentRect.width);
    });
    observer.observe(node);
    return () => {
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
      }
      observer.disconnect();
    };
  }, [layoutMode]);

  const isNarrow = layoutMode === "narrow" ? true : layoutMode === "wide" ? false : measuredNarrow;
  const activeCount = countActiveSapPrFilters(filters);
  const chips = getSapPrFilterChips(filters);

  const patch = (partial: Partial<SapPrListFilterState>) => onChange({ ...filters, ...partial });

  const removeChip = (chip: SapPrListFilterChip) => {
    switch (chip.key) {
      case "state":
        patch({ state: "all" });
        return;
      case "transport":
        patch({ transportMode: "any", transport: undefined });
        return;
      case "object":
        patch({ objectQuery: "" });
        return;
      case "author":
        patch({ author: undefined });
        return;
      case "checks":
        patch({ checks: "all" });
        return;
    }
  };

  const resetAll = () => onChange({ ...DEFAULT_SAP_PR_LIST_FILTERS, sort: filters.sort });

  const searchBox = (
    <label className="relative flex min-w-0 flex-1 items-center">
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground"
      />
      <input
        aria-label="Поиск PR, транспорта или объекта"
        className="h-8 w-full min-w-0 rounded-[var(--control-radius)] border border-border/70 bg-background pr-7 pl-8 text-xs text-foreground placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
        data-slot="sap-pr-search-input"
        onChange={(event) => patch({ query: event.currentTarget.value })}
        placeholder="Поиск PR, транспорта или объекта…"
        role="searchbox"
        type="text"
        value={filters.query}
      />
      {filters.query ? (
        <button
          aria-label="Очистить поиск"
          className="absolute right-1.5 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
          onClick={() => patch({ query: "" })}
          type="button"
        >
          <XIcon aria-hidden className="size-3" />
        </button>
      ) : null}
    </label>
  );

  const quickStateMenu = (
    <Popover.Root onOpenChange={setQuickStateOpen} open={quickStateOpen}>
      <Popover.Trigger
        aria-label="Фильтр по состоянию"
        className={CONTROL_BUTTON_CLASS}
        data-slot="sap-pr-quick-state-trigger"
      >
        <span className="truncate">{SAP_PR_STATE_FILTER_LABELS[filters.state]}</span>
        <ChevronDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="start" sideOffset={4}>
          <Popover.Popup className={cn(POPUP_CLASS, "min-w-44")} data-slot="sap-pr-state-menu">
            {STATE_OPTIONS.map((state) => (
              <button
                aria-pressed={filters.state === state}
                className={MENU_ITEM_CLASS}
                key={state}
                onClick={() => {
                  patch({ state });
                  setQuickStateOpen(false);
                }}
                type="button"
              >
                <span>{SAP_PR_STATE_FILTER_LABELS[state]}</span>
                {filters.state === state ? (
                  <CheckIcon aria-hidden className="size-3.5 text-primary" />
                ) : null}
              </button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );

  const sortMenu = (
    <Popover.Root onOpenChange={setSortOpen} open={sortOpen}>
      <Popover.Trigger
        aria-label="Сортировка списка PR"
        className={CONTROL_BUTTON_CLASS}
        data-slot="sap-pr-sort-trigger"
      >
        <ArrowUpDownIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <span>{isNarrow ? "Сорт." : "Сортировка"}</span>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={4}>
          <Popover.Popup className={cn(POPUP_CLASS, "min-w-44")} data-slot="sap-pr-sort-menu">
            <div className={MENU_SECTION_LABEL_CLASS}>Сортировка</div>
            {SORT_OPTIONS.map((sort) => (
              <button
                aria-pressed={filters.sort === sort}
                className={MENU_ITEM_CLASS}
                key={sort}
                onClick={() => {
                  patch({ sort });
                  setSortOpen(false);
                }}
                type="button"
              >
                <span>{SAP_PR_SORT_LABELS[sort]}</span>
                {filters.sort === sort ? (
                  <CheckIcon aria-hidden className="size-3.5 text-primary" />
                ) : null}
              </button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );

  const filtersMenu = (
    <Popover.Root>
      <Popover.Trigger
        aria-label={activeCount > 0 ? `Фильтры (${activeCount})` : "Фильтры"}
        className={CONTROL_BUTTON_CLASS}
        data-slot="sap-pr-filters-trigger"
      >
        <SlidersHorizontalIcon aria-hidden className="size-3.5 text-muted-foreground" />
        <span>Фильтры</span>
        {activeCount > 0 ? (
          <span
            className="inline-flex h-4 min-w-4 items-center justify-center rounded-sm bg-muted px-1 font-mono text-2xs text-foreground tabular-nums"
            data-slot="sap-pr-filters-count"
          >
            {activeCount}
          </span>
        ) : null}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner align="end" sideOffset={4}>
          <Popover.Popup
            className={cn(POPUP_CLASS, "max-h-[70vh] w-68 overflow-y-auto")}
            data-slot="sap-pr-filters-menu"
          >
            <div className={MENU_SECTION_LABEL_CLASS}>Состояние</div>
            <div className="flex flex-col gap-0.5">
              {STATE_OPTIONS.map((state) => (
                <button
                  aria-pressed={filters.state === state}
                  className={MENU_ITEM_CLASS}
                  data-filter-state={state}
                  key={state}
                  onClick={() => patch({ state })}
                  type="button"
                >
                  <span>{SAP_PR_STATE_FILTER_LABELS[state]}</span>
                  {filters.state === state ? (
                    <CheckIcon aria-hidden className="size-3.5 text-primary" />
                  ) : null}
                </button>
              ))}
            </div>

            <div className={cn(MENU_SECTION_LABEL_CLASS, "mt-1 border-t border-border/60")}>
              Транспорт
            </div>
            <div className="flex flex-col gap-0.5">
              <button
                aria-pressed={filters.transportMode === "any"}
                className={MENU_ITEM_CLASS}
                data-filter-transport="any"
                onClick={() => patch({ transportMode: "any", transport: undefined })}
                type="button"
              >
                <span>Любой</span>
                {filters.transportMode === "any" ? (
                  <CheckIcon aria-hidden className="size-3.5 text-primary" />
                ) : null}
              </button>
              <button
                aria-pressed={filters.transportMode === "none"}
                className={MENU_ITEM_CLASS}
                data-filter-transport="none"
                onClick={() => patch({ transportMode: "none", transport: undefined })}
                type="button"
              >
                <span>Без транспорта (черновики)</span>
                {filters.transportMode === "none" ? (
                  <CheckIcon aria-hidden className="size-3.5 text-primary" />
                ) : null}
              </button>
              {options.transports.map((trkorr) => {
                const selected =
                  filters.transportMode === "specific" &&
                  filters.transport?.toUpperCase() === trkorr.toUpperCase();
                return (
                  <button
                    aria-pressed={selected}
                    className={MENU_ITEM_CLASS}
                    data-filter-transport={trkorr}
                    key={trkorr}
                    onClick={() => patch({ transportMode: "specific", transport: trkorr })}
                    type="button"
                  >
                    <span className="truncate font-mono">{trkorr}</span>
                    {selected ? <CheckIcon aria-hidden className="size-3.5 text-primary" /> : null}
                  </button>
                );
              })}
            </div>

            <div className={cn(MENU_SECTION_LABEL_CLASS, "mt-1 border-t border-border/60")}>
              Объект
            </div>
            <div className="px-1 pb-1.5">
              <div className="relative flex items-center">
                <SearchIcon
                  aria-hidden
                  className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
                />
                <input
                  aria-label="Поиск ABAP-объекта"
                  className="h-7 w-full rounded-sm border border-border/70 bg-background pr-6 pl-6.5 font-mono text-xs text-foreground placeholder:font-sans placeholder:text-muted-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  data-slot="sap-pr-object-filter-input"
                  onChange={(event) => patch({ objectQuery: event.currentTarget.value })}
                  placeholder="Любой (или имя объекта)"
                  type="text"
                  value={filters.objectQuery}
                />
                {filters.objectQuery ? (
                  <button
                    aria-label="Сбросить фильтр объекта"
                    className="absolute right-1 inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={() => patch({ objectQuery: "" })}
                    type="button"
                  >
                    <XIcon aria-hidden className="size-3" />
                  </button>
                ) : null}
              </div>
              {options.objects.length > 0 ? (
                <div className="mt-1 flex max-h-24 flex-wrap gap-1 overflow-y-auto">
                  {options.objects.slice(0, 8).map((objectName) => (
                    <button
                      className={cn(
                        "cursor-pointer rounded-sm border px-1.5 py-0.5 font-mono text-2xs transition-colors",
                        filters.objectQuery.toUpperCase() === objectName
                          ? "border-primary/50 bg-muted text-foreground"
                          : "border-border/60 text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                      )}
                      key={objectName}
                      onClick={() =>
                        patch({
                          objectQuery:
                            filters.objectQuery.toUpperCase() === objectName ? "" : objectName,
                        })
                      }
                      type="button"
                    >
                      {objectName}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div
              aria-hidden
              className="my-1 h-px bg-border/60"
              data-slot="sap-pr-filters-separator"
            />

            <div className={MENU_SECTION_LABEL_CLASS}>Автор</div>
            <div className="flex flex-col gap-0.5">
              <button
                aria-pressed={!filters.author}
                className={MENU_ITEM_CLASS}
                data-filter-author="any"
                onClick={() => patch({ author: undefined })}
                type="button"
              >
                <span>Любой</span>
                {!filters.author ? (
                  <CheckIcon aria-hidden className="size-3.5 text-primary" />
                ) : null}
              </button>
              {options.authors.map((author) => {
                const selected = filters.author?.toLowerCase() === author.toLowerCase();
                return (
                  <button
                    aria-pressed={selected}
                    className={MENU_ITEM_CLASS}
                    data-filter-author={author}
                    key={author}
                    onClick={() => patch({ author })}
                    type="button"
                  >
                    <span className="truncate">{author}</span>
                    {selected ? <CheckIcon aria-hidden className="size-3.5 text-primary" /> : null}
                  </button>
                );
              })}
            </div>

            <div className={cn(MENU_SECTION_LABEL_CLASS, "mt-1 border-t border-border/60")}>
              Проверки
            </div>
            <div className="flex flex-col gap-0.5">
              {CHECKS_OPTIONS.map((checks) => (
                <button
                  aria-pressed={filters.checks === checks}
                  className={MENU_ITEM_CLASS}
                  data-filter-checks={checks}
                  key={checks}
                  onClick={() => patch({ checks })}
                  type="button"
                >
                  <span>{SAP_PR_CHECKS_FILTER_LABELS[checks]}</span>
                  {filters.checks === checks ? (
                    <CheckIcon aria-hidden className="size-3.5 text-primary" />
                  ) : null}
                </button>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );

  const refreshButton = onRefresh ? (
    <SapIconButton
      className="size-8 border border-border/70 bg-background"
      icon={RefreshCwIcon}
      label="Обновить список PR"
      onClick={onRefresh}
      pending={refreshing}
      size="icon-sm"
    />
  ) : null;

  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2", className)}
      data-layout-mode={isNarrow ? "narrow" : "wide"}
      data-slot="sap-pr-list-filters"
      ref={rootRef}
    >
      {isNarrow ? (
        <>
          <div className="flex min-w-0 items-center gap-1.5">{searchBox}</div>
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {quickStateMenu}
            {sortMenu}
            {filtersMenu}
            <span className="flex-1" />
            {refreshButton}
          </div>
        </>
      ) : (
        <div className="flex min-w-0 items-center gap-1.5">
          {searchBox}
          {sortMenu}
          {filtersMenu}
          {refreshButton}
        </div>
      )}

      {chips.length > 0 ? (
        <div
          className="flex min-w-0 flex-wrap items-center gap-1.5"
          data-slot="sap-pr-filter-chips"
        >
          {chips.map((chip) => (
            <button
              aria-label={`Убрать фильтр ${chip.label}: ${chip.value}`}
              className="inline-flex h-6 max-w-full cursor-pointer items-center gap-1 rounded-[var(--control-radius)] border border-border/70 bg-background px-2 text-2xs text-foreground transition-colors hover:bg-muted/60"
              data-chip-key={chip.key}
              key={chip.key}
              onClick={() => removeChip(chip)}
              type="button"
            >
              <span className="shrink-0 text-muted-foreground">{`${chip.label}:`}</span>
              <span className="truncate font-medium">{chip.value}</span>
              <XIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
            </button>
          ))}
          <SapButton
            className="ml-auto"
            data-slot="sap-pr-filters-reset"
            onClick={resetAll}
            size="xs"
            variant="ghost"
          >
            Сбросить
          </SapButton>
        </div>
      ) : null}
    </div>
  );
}
