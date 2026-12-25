import { AlertTriangleIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPrListSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import { TransportStmsRouteBadges } from "../worktree/TransportStmsBadge";
import { formatSapPrEnv, resolvePrTransportCode } from "./sapPrFormatting";
import {
  DEFAULT_SAP_PR_LIST_FILTERS,
  EMPTY_DRAFT_TRANSPORT_HINT,
  collectSapPrFilterOptions,
  countActiveSapPrFilters,
  filterAndSortSapPrList,
  formatSapPrListTimestamp,
  formatSapPrStateLabel,
  groupSapPrList,
  isSapPrDraft,
  shouldShowPendingTransportHint,
  type SapPrListFilterState,
  type SapPrListItemView,
} from "./sapPrListFilterModel";
import { SapPrListFilters } from "./SapPrListFilters";

export interface SapPrListPanelProps {
  readonly items: readonly SapPrListItemView[];
  readonly loading?: boolean | undefined;
  readonly loadingLabel?: string | undefined;
  readonly loadingPct?: number | undefined;
  readonly error?: string | null | undefined;
  readonly refreshing?: boolean | undefined;
  readonly layoutMode?: "auto" | "wide" | "narrow" | undefined;
  readonly filters?: SapPrListFilterState | undefined;
  readonly onFiltersChange?: ((next: SapPrListFilterState) => void) | undefined;
  readonly onRefresh?: (() => void) | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onCreateDraft?: (() => Promise<void> | void) | undefined;
  readonly onSelectPr?: ((item: SapPrListItemView) => void) | undefined;
  readonly onOpenSuccessor?: ((prNumber: number) => void) | undefined;
  readonly selectedPrNumber?: number | null | undefined;
  readonly className?: string | undefined;
}

function makeEnvProfile(env: "DEV" | "TEST" | "PRD") {
  return {
    id: env.toLowerCase(),
    system: env,
    client: "",
    label: env,
  };
}

function PrStatusSvg({
  kind,
  className,
}: {
  readonly kind: "open" | "draft" | "merged" | "closed";
  readonly className?: string | undefined;
}) {
  if (kind === "merged") {
    return (
      <svg
        aria-hidden="true"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.75"
        viewBox="0 0 16 16"
      >
        <circle cx="4.5" cy="3.5" r="1.75" />
        <circle cx="4.5" cy="12.5" r="1.75" />
        <circle cx="11.5" cy="11.5" r="1.75" />
        <path d="M4.5 5.25v5.5M4.5 6.5c1.5 2 3.5 3.5 5.25 4.25" />
      </svg>
    );
  }
  if (kind === "closed") {
    return (
      <svg
        aria-hidden="true"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.75"
        viewBox="0 0 16 16"
      >
        <circle cx="4.5" cy="3.5" r="1.75" />
        <circle cx="4.5" cy="12.5" r="1.75" />
        <circle cx="11.5" cy="12.5" r="1.75" />
        <path d="M4.5 5.25v5.5M9.75 2.75l3.5 3.5M13.25 2.75l-3.5 3.5M11.5 8v2.75" />
      </svg>
    );
  }
  if (kind === "draft") {
    return (
      <svg
        aria-hidden="true"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeDasharray="2 2"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.75"
        viewBox="0 0 16 16"
      >
        <circle cx="4.5" cy="3.5" r="1.75" />
        <circle cx="4.5" cy="12.5" r="1.75" />
        <circle cx="11.5" cy="12.5" r="1.75" />
        <path d="M4.5 5.25v5.5M11.5 5.25v5.5" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      viewBox="0 0 16 16"
    >
      <circle cx="4.5" cy="3.5" r="1.75" />
      <circle cx="4.5" cy="12.5" r="1.75" />
      <circle cx="11.5" cy="12.5" r="1.75" />
      <path d="M4.5 5.25v5.5M8.5 3.5h1.25A1.75 1.75 0 0 1 11.5 5.25v5.5" />
    </svg>
  );
}

function PrRowGlyph({ item }: { readonly item: SapPrListItemView }) {
  if (item.supersededByNumber !== undefined || item.state === "closed") {
    return <PrStatusSvg className="size-4 shrink-0 text-muted-foreground" kind="closed" />;
  }
  if (item.state === "merged") {
    return <PrStatusSvg className="size-4 shrink-0 text-success-foreground" kind="merged" />;
  }
  if (item.state === "needs_attention") {
    return <AlertTriangleIcon aria-hidden className="size-4 shrink-0 text-warning-foreground" />;
  }
  if (isSapPrDraft(item)) {
    return <PrStatusSvg className="size-4 shrink-0 text-muted-foreground" kind="draft" />;
  }
  return <PrStatusSvg className="size-4 shrink-0 text-foreground" kind="open" />;
}

/**
 * Native SAP Pull Requests list surface aligned with Takt Classic Figma frames `72a` (wide >=512px)
 * and `74` (narrow 380-400px). Keeps flat single-layer 1px dividers, clean DEV/TEST/PRD labels,
 * color-only STMS route badges, and explicit empty-draft copy without sandbox UI.
 */
export function SapPrListPanel({
  items,
  loading = false,
  loadingLabel = "Загружаем Pull Requests…",
  loadingPct,
  error = null,
  refreshing = false,
  layoutMode = "auto",
  filters: controlledFilters,
  onFiltersChange,
  onRefresh,
  onRetry,
  onCreateDraft,
  onSelectPr,
  onOpenSuccessor,
  selectedPrNumber = null,
  className,
}: SapPrListPanelProps) {
  const [internalFilters, setInternalFilters] = useState<SapPrListFilterState>(
    DEFAULT_SAP_PR_LIST_FILTERS,
  );
  const filters = controlledFilters ?? internalFilters;
  const setFilters = onFiltersChange ?? setInternalFilters;
  const showSkeleton = useDelayedLoading(loading, { delayMs: 120, minVisibleMs: 250 });

  const createDraftAction = useAsyncAction(async () => {
    await onCreateDraft?.();
  });

  const options = collectSapPrFilterOptions(items);
  const filtered = filterAndSortSapPrList(items, filters);
  const groups = groupSapPrList(filtered);
  const hasFilters = countActiveSapPrFilters(filters) > 0 || filters.query.trim().length > 0;
  const pctValue =
    typeof loadingPct === "number" ? Math.min(100, Math.max(0, Math.round(loadingPct))) : null;

  return (
    <section
      aria-label="Pull Requests"
      className={cn(
        "sap-panel-surface flex h-full min-h-0 min-w-0 flex-col overflow-hidden text-foreground",
        className,
      )}
      data-slot="sap-pr-list-panel"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3 py-2.5">
        <h2 className="min-w-0 truncate font-semibold text-sm text-foreground">Pull Requests</h2>
        {onCreateDraft ? (
          <SapButton
            actionStatus={createDraftAction.status}
            data-slot="sap-pr-create-draft"
            onClick={() => void createDraftAction.run()}
            pending={createDraftAction.pending}
            pendingLabel="Создаём…"
            size="compact"
            variant="default"
          >
            <PlusIcon aria-hidden className="size-3.5" />
            <span>Создать черновик</span>
          </SapButton>
        ) : null}
      </header>

      <div className="shrink-0 border-b border-border/60 px-3 py-2.5">
        <SapPrListFilters
          filters={filters}
          layoutMode={layoutMode}
          onChange={setFilters}
          onRefresh={onRefresh}
          options={options}
          refreshing={refreshing}
        />
      </div>

      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {loading && items.length === 0 ? (
          <div className="flex flex-col gap-3 p-3" data-slot="sap-pr-list-loading">
            <div className="flex flex-col gap-1.5 rounded-[var(--control-radius)] border border-border/60 bg-card/40 p-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="truncate font-medium text-foreground">{loadingLabel}</span>
                {pctValue !== null ? (
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    {`${pctValue}%`}
                  </span>
                ) : null}
              </div>
              <div
                aria-label={loadingLabel}
                aria-valuemax={100}
                aria-valuemin={0}
                aria-valuenow={pctValue ?? undefined}
                className="relative h-0.5 w-full overflow-hidden rounded-full bg-border/60"
                role="progressbar"
              >
                <div
                  className={cn(
                    "sap-progress-fill h-full",
                    pctValue === null && "sap-card-progress-indeterminate",
                  )}
                  style={pctValue === null ? undefined : { width: `${pctValue}%` }}
                />
              </div>
            </div>
            {showSkeleton ? <SapPrListSkeleton count={4} /> : null}
          </div>
        ) : error && items.length === 0 ? (
          <div className="p-3" data-slot="sap-pr-list-error">
            <SapAlert
              action={
                onRetry ? (
                  <SapButton onClick={onRetry} size="xs" variant="outline">
                    Повторить
                  </SapButton>
                ) : undefined
              }
              title="Не удалось загрузить список PR"
              tone="danger"
            >
              {error}
            </SapAlert>
          </div>
        ) : filtered.length === 0 ? (
          <SapEmptyState
            action={
              hasFilters ? (
                <SapButton
                  onClick={() => setFilters({ ...DEFAULT_SAP_PR_LIST_FILTERS, sort: filters.sort })}
                  size="xs"
                  variant="outline"
                >
                  Сбросить фильтры
                </SapButton>
              ) : undefined
            }
            description={
              hasFilters
                ? "Попробуйте изменить строку поиска или сбросить активные фильтры."
                : "Создайте черновик или попросите агента подготовить изменения"
            }
            title={hasFilters ? "Совпадений не найдено" : "Нет активных SAP PR"}
          />
        ) : (
          <div className="flex flex-col gap-3 py-2" data-slot="sap-pr-list-groups">
            {groups.map((group) => (
              <section
                aria-label={group.title}
                className="flex min-w-0 flex-col"
                data-group-id={group.id}
                key={group.id}
              >
                <div className="flex items-center gap-2 px-3 pb-1 text-2xs font-medium text-muted-foreground">
                  <span>{group.title}</span>
                  <span className="font-mono tabular-nums">{group.items.length}</span>
                </div>
                <div className="divide-y divide-border/50 border-y border-border/60">
                  {group.items.map((item) => {
                    const isDraft = isSapPrDraft(item);
                    const isSuperseded = item.supersededByNumber !== undefined;
                    const env = formatSapPrEnv(item.baseEnv);
                    const transport = resolvePrTransportCode(item);
                    const pendingTransportHint = shouldShowPendingTransportHint(item);
                    const timestamp = formatSapPrListTimestamp(item.updatedAt || item.createdAt);
                    const stateLabel = formatSapPrStateLabel(
                      item.state,
                      item.isDraft,
                      item.supersededByNumber,
                    );
                    const isSelected = selectedPrNumber === item.number;

                    return (
                      <div
                        className={cn(
                          "flex min-w-0 items-start gap-2.5 px-3 py-2.5 text-left transition-colors",
                          isSelected ? "bg-muted/50" : "hover:bg-muted/30",
                        )}
                        data-pr-number={item.number}
                        data-pr-state={item.state}
                        data-slot="sap-pr-list-row"
                        key={`${item.profileId}:${item.number}`}
                      >
                        <div className="mt-0.5 shrink-0">
                          <PrRowGlyph item={item} />
                        </div>

                        <div className="flex min-w-0 flex-1 flex-col gap-1">
                          <div className="flex min-w-0 items-baseline justify-between gap-2">
                            <button
                              className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-1.5 text-left focus-visible:outline-2 focus-visible:outline-ring"
                              onClick={() => onSelectPr?.(item)}
                              type="button"
                            >
                              <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                                {`#${item.number}`}
                              </span>
                              <span className="min-w-0 truncate font-medium text-sm text-foreground">
                                {item.title}
                              </span>
                            </button>
                            {timestamp ? (
                              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                                {timestamp}
                              </span>
                            ) : null}
                          </div>

                          <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs text-muted-foreground">
                            {item.state === "needs_attention" ? (
                              <SapBadge size="sm" variant="warning">
                                {stateLabel}
                              </SapBadge>
                            ) : isDraft ? (
                              <SapBadge size="sm" variant="outline">
                                {stateLabel}
                              </SapBadge>
                            ) : isSuperseded ? (
                              <SapBadge size="sm" variant="secondary">
                                {stateLabel}
                              </SapBadge>
                            ) : item.state === "merged" ? (
                              <SapBadge size="sm" variant="success">
                                {stateLabel}
                              </SapBadge>
                            ) : item.state === "closed" ? (
                              <SapBadge size="sm" variant="secondary">
                                {stateLabel}
                              </SapBadge>
                            ) : item.state === "merging" ||
                              item.state === "reconciling" ||
                              item.state === "checkpoint_pending" ? (
                              <>
                                <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
                                <SapBadge size="sm" variant="info">
                                  {stateLabel}
                                </SapBadge>
                              </>
                            ) : (
                              <SapTargetBadge hideDot profile={makeEnvProfile(env)} />
                            )}

                            {pendingTransportHint ? (
                              <span
                                className="min-w-0 truncate text-2xs text-muted-foreground"
                                data-slot="sap-pr-empty-draft-hint"
                              >
                                {EMPTY_DRAFT_TRANSPORT_HINT}
                              </span>
                            ) : null}

                            {!pendingTransportHint && transport ? (
                              <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                                {transport}
                              </span>
                            ) : null}

                            {item.unitSummary ? (
                              <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                                {item.unitSummary}
                              </span>
                            ) : null}

                            {item.progressLabel ? (
                              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                                {item.progressLabel}
                              </span>
                            ) : null}

                            {item.state === "merged" &&
                            item.stmsRoute &&
                            item.stmsRoute.length > 0 ? (
                              <TransportStmsRouteBadges
                                route={item.stmsRoute}
                                status={transport ? "R" : undefined}
                              />
                            ) : null}

                            {isSuperseded && item.supersededByNumber !== undefined ? (
                              onOpenSuccessor ? (
                                <button
                                  className="inline-flex shrink-0 cursor-pointer items-center font-medium text-primary text-2xs hover:underline"
                                  data-slot="sap-pr-successor-link"
                                  onClick={() => onOpenSuccessor(item.supersededByNumber!)}
                                  type="button"
                                >
                                  {`Преемник #${item.supersededByNumber}`}
                                </button>
                              ) : (
                                <span className="shrink-0 font-medium text-warning-foreground text-2xs">
                                  {`Преемник #${item.supersededByNumber}`}
                                </span>
                              )
                            ) : null}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
