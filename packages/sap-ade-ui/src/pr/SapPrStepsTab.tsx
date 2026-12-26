import {
  ListChecksIcon,
  RefreshCwIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { SapPrCommit, SapPrStepAction, SapPrStepsView } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapSelect } from "../core/ui/SapSelect";
import { SapPrListSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { useSapHost } from "../host/SapHostContext";
import { resolveCommitTitle } from "./sapPrFormatting";
import { SapPrStepList } from "./SapPrStepList";
import { filterSapPrSteps, formatStepObjectTypeLabel, STEP_ACTION_META } from "./sapPrStepModel";

export type SapPrStepsMode = "plan" | "history";

export interface SapPrStepsTabProps {
  readonly steps: SapPrStepsView | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly commits: readonly SapPrCommit[];
  readonly diffPaths: readonly string[];
  readonly mode: SapPrStepsMode;
  readonly onModeChange: (mode: SapPrStepsMode) => void;
  readonly commitFilterOid?: string | null | undefined;
  readonly onClearCommitFilter?: (() => void) | undefined;
  readonly onEnsureSteps: (force?: boolean) => Promise<unknown> | void;
  readonly onOpenCode?:
    | ((target: { readonly path: string; readonly objectName?: string | undefined }) => void)
    | undefined;
  readonly className?: string | undefined;
}

export function SapPrStepsTab(p: SapPrStepsTabProps) {
  const host = useSapHost();
  const [query, setQuery] = useState("");
  const [narrowSearchOpen, setNarrowSearchOpen] = useState(false);
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);
  const [actionFilter, setActionFilter] = useState<SapPrStepAction | "all">("all");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [onlyDeletes, setOnlyDeletes] = useState(false);

  const { steps, loading, error, onEnsureSteps } = p;
  const showSkeleton = useDelayedLoading(loading && !steps, {
    delayMs: 120,
    minVisibleMs: 250,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- lazy-loads PR steps projection once when Steps tab opens
  useEffect(() => {
    if (!steps && !loading && !error) {
      void onEnsureSteps();
    }
  }, [error, loading, onEnsureSteps, steps]);

  const allSteps = useMemo(() => {
    if (!p.steps) return [];
    return p.mode === "plan" ? p.steps.plan : p.steps.history.flatMap((h) => h.steps);
  }, [p.mode, p.steps]);

  const availableActions = useMemo(() => {
    const set = new Set<SapPrStepAction>();
    for (const s of allSteps) set.add(s.action);
    return [...set];
  }, [allSteps]);

  const availableTypes = useMemo(() => {
    const set = new Set<string>();
    for (const s of allSteps) {
      const t = formatStepObjectTypeLabel(s);
      if (t) set.add(t);
    }
    return [...set].sort();
  }, [allSteps]);

  const filter = useMemo(
    () => ({
      query,
      action: actionFilter,
      objectType: typeFilter,
      onlyDeletes,
    }),
    [actionFilter, onlyDeletes, query, typeFilter],
  );

  const filteredPlan = useMemo(
    () => filterSapPrSteps(p.steps?.plan ?? [], filter),
    [filter, p.steps?.plan],
  );

  const commitTitleByOid = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of p.commits) map.set(c.oid, resolveCommitTitle(c));
    return map;
  }, [p.commits]);

  const filteredHistory = useMemo(() => {
    if (!p.steps?.history.length) return [];
    return p.steps.history
      .filter((entry) => !p.commitFilterOid || entry.commitOid === p.commitFilterOid)
      .map((entry) => ({
        commitOid: entry.commitOid,
        title: commitTitleByOid.get(entry.commitOid) ?? entry.commitOid.slice(0, 7),
        steps: filterSapPrSteps(entry.steps, filter),
      }))
      .filter((entry) => entry.steps.length > 0);
  }, [commitTitleByOid, filter, p.commitFilterOid, p.steps?.history]);

  const legacyTouchedObjects = useMemo(() => {
    const seen = new Set<string>();
    const out: { readonly objectType: string; readonly objectName: string }[] = [];
    for (const c of p.commits) {
      for (const o of c.touchedObjects ?? []) {
        const key = `${o.objectType}:${o.objectName}`;
        if (!seen.has(key)) {
          seen.add(key);
          out.push(o);
        }
      }
    }
    return out;
  }, [p.commits]);

  const hasActiveFilter = actionFilter !== "all" || typeFilter !== "all" || onlyDeletes;
  const HostPopover = host.controls.Popover;

  const filterControls = (
    <div
      className="flex min-w-52 flex-col gap-2.5 p-1.5 text-xs"
      data-slot="sap-pr-steps-filter-panel"
    >
      {availableActions.length > 1 && (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-2xs text-muted-foreground">Действие</span>
          <SapSelect
            ariaLabel="Фильтр по действию"
            onValueChange={(v) => setActionFilter(v as SapPrStepAction | "all")}
            options={[
              { value: "all", label: "Все действия" },
              ...availableActions.map((a) => ({ value: a, label: STEP_ACTION_META[a].verb })),
            ]}
            size="compact"
            value={actionFilter}
          />
        </div>
      )}
      {availableTypes.length > 1 && (
        <div className="flex flex-col gap-1">
          <span className="font-medium text-2xs text-muted-foreground">Тип объекта</span>
          <SapSelect
            ariaLabel="Фильтр по типу объекта"
            onValueChange={setTypeFilter}
            options={[
              { value: "all", label: "Все типы" },
              ...availableTypes.map((t) => ({ value: t, label: t })),
            ]}
            size="compact"
            value={typeFilter}
          />
        </div>
      )}
      <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
        <input
          checked={onlyDeletes}
          onChange={(e) => setOnlyDeletes(e.currentTarget.checked)}
          type="checkbox"
        />
        <span>Только удаления</span>
      </label>
      {hasActiveFilter && (
        <SapButton
          onClick={() => {
            setActionFilter("all");
            setTypeFilter("all");
            setOnlyDeletes(false);
          }}
          size="xs"
          variant="ghost"
        >
          Сбросить фильтры
        </SapButton>
      )}
    </div>
  );

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        p.className,
      )}
      data-slot="sap-pr-steps-tab"
    >
      <div
        className="flex h-8 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-1.5 border-border/60 border-b px-2.5"
        data-slot="sap-pr-steps-toolbar"
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <div className="w-[148px] shrink-0" data-slot="sap-pr-steps-mode">
            <SapSelect
              ariaLabel="Режим списка операций"
              onValueChange={(v) => p.onModeChange(v === "history" ? "history" : "plan")}
              options={[
                { value: "plan", label: "План публикации" },
                { value: "history", label: "История шагов" },
              ]}
              size="compact"
              value={p.mode}
            />
          </div>
          {p.mode === "history" && p.commitFilterOid && (
            <span className="inline-flex h-6 items-center gap-1 rounded-md border border-border/60 bg-muted/40 px-1.5 font-mono text-2xs text-muted-foreground">
              <span>{p.commitFilterOid.slice(0, 7)}</span>
              {p.onClearCommitFilter && (
                <button
                  aria-label="Сбросить фильтр по коммиту"
                  className="cursor-pointer hover:text-foreground"
                  onClick={p.onClearCommitFilter}
                  type="button"
                >
                  <XIcon aria-hidden className="size-3" />
                </button>
              )}
            </span>
          )}
        </div>

        <div className="flex min-w-0 shrink-0 items-center gap-1">
          <div className="hidden w-48 items-center @[760px]/pr-workspace:flex">
            <input
              aria-label="Фильтр по шагам"
              className="h-6 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-pr-steps-search"
              onChange={(e) => setQuery(e.currentTarget.value)}
              placeholder="Фильтр по шагам…"
              type="search"
              value={query}
            />
          </div>
          <SapIconButton
            aria-label="Поиск по шагам"
            className="@[760px]/pr-workspace:hidden"
            data-slot="sap-pr-steps-search-toggle"
            icon={SearchIcon}
            label="Поиск по шагам"
            onClick={() => setNarrowSearchOpen((v) => !v)}
            size="icon-xs"
            variant={narrowSearchOpen || query ? "secondary" : "ghost"}
          />
          {HostPopover && (
            <HostPopover
              align="end"
              data-slot="sap-pr-steps-filter-popover"
              onOpenChange={setFilterPopoverOpen}
              open={filterPopoverOpen}
              side="bottom"
              trigger={
                <SapIconButton
                  aria-label="Фильтры операций"
                  data-slot="sap-pr-steps-filter-trigger"
                  icon={SlidersHorizontalIcon}
                  label="Фильтры операций"
                  size="icon-xs"
                  variant={hasActiveFilter ? "secondary" : "ghost"}
                />
              }
              width="auto"
            >
              {filterControls}
            </HostPopover>
          )}
        </div>
      </div>

      {narrowSearchOpen && (
        <div className="border-border/60 border-b px-2.5 py-1.5 @[760px]/pr-workspace:hidden">
          <input
            aria-label="Фильтр по шагам"
            autoFocus
            className="h-7 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="sap-pr-steps-search-narrow"
            onChange={(e) => setQuery(e.currentTarget.value)}
            placeholder="Поиск объекта, операции или поля…"
            type="search"
            value={query}
          />
        </div>
      )}

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {showSkeleton && (
          <div className="p-3" data-slot="sap-pr-steps-skeleton">
            <SapPrListSkeleton count={4} label="Загрузка операций SAP PR" />
          </div>
        )}

        {p.error && (
          <div className="p-3">
            <SapAlert
              action={
                <SapButton onClick={() => void p.onEnsureSteps(true)} size="xs" variant="outline">
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить</span>
                </SapButton>
              }
              size="compact"
              title="Не удалось загрузить операции"
              tone="danger"
            >
              {p.error}
            </SapAlert>
          </div>
        )}

        {!p.loading && !p.error && p.steps?.completeness === "unavailable" && (
          <div className="flex flex-col gap-3 p-3" data-slot="sap-pr-steps-unavailable">
            <p className="text-xs text-muted-foreground">
              Подробности операций для этого PR недоступны.
            </p>
            {legacyTouchedObjects.length > 0 && (
              <div className="flex flex-col gap-1">
                <span className="font-medium text-2xs text-muted-foreground">
                  Затронутые объекты
                </span>
                <ul
                  className="divide-y divide-border/50 rounded-md border border-border/60"
                  role="list"
                >
                  {legacyTouchedObjects.map((o) => (
                    <li
                      className="flex items-center gap-2 px-2.5 py-1.5 font-mono text-2xs"
                      key={`${o.objectType}:${o.objectName}`}
                    >
                      <span className="w-12 shrink-0 text-muted-foreground">{o.objectType}</span>
                      <span className="min-w-0 truncate text-foreground">{o.objectName}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {!p.loading &&
          !p.error &&
          p.steps &&
          p.steps.completeness !== "unavailable" &&
          p.mode === "plan" &&
          (filteredPlan.length > 0 ? (
            <SapPrStepList
              diffPaths={p.diffPaths}
              onOpenCode={p.onOpenCode}
              steps={filteredPlan}
              tableOnWide
            />
          ) : (
            <SapEmptyState
              compact
              description={
                p.steps.plan.length > 0
                  ? "Измените поисковый запрос или сбросьте фильтры."
                  : "Операции публикации появятся после первого коммита."
              }
              icon={ListChecksIcon}
              title={
                p.steps.plan.length > 0 ? "Подходящие операции не найдены" : "Операций пока нет"
              }
            />
          ))}

        {!p.loading &&
          !p.error &&
          p.steps &&
          p.steps.completeness !== "unavailable" &&
          p.mode === "history" &&
          (filteredHistory.length > 0 ? (
            <div className="divide-y divide-border/60" data-slot="sap-pr-steps-history">
              {filteredHistory.map((group) => (
                <section key={group.commitOid}>
                  <header className="flex items-center justify-between gap-2 bg-muted/25 px-3 py-1.5 text-2xs">
                    <span className="min-w-0 truncate font-medium text-foreground">
                      {group.title}
                    </span>
                    <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                      {group.commitOid.slice(0, 7)}
                    </span>
                  </header>
                  <SapPrStepList
                    diffPaths={p.diffPaths}
                    onOpenCode={p.onOpenCode}
                    steps={group.steps}
                    tableOnWide
                  />
                </section>
              ))}
            </div>
          ) : (
            <SapEmptyState compact icon={ListChecksIcon} title="История шагов пуста" />
          ))}
      </div>
    </div>
  );
}
