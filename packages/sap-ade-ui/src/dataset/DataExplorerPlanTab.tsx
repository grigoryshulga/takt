import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  Table2Icon,
} from "lucide-react";
import { Fragment, useMemo, useState } from "react";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { DataExplorerEnvBadge } from "./DataExplorerEnvBadge";
import type {
  SapDataExplorerSort,
  SapDataExplorerSurface,
  SapDatasetFilter,
  SapDatasetMetadata,
  SapDatasetQueryPlanJoin,
  SapDatasetQueryPlanNode,
} from "./types";
import { buildPlanSql, formatGroupedInteger, formatIndexBadgeLabel } from "./utils";

export interface DataExplorerPlanTabProps {
  readonly meta: SapDatasetMetadata | null;
  readonly surface: SapDataExplorerSurface;
  readonly activeFilters: readonly SapDatasetFilter[];
  readonly activeSort: SapDataExplorerSort | null;
  readonly pageLimit: number;
}

function pluralizeSourcesRu(count: number): string {
  const mod100 = Math.abs(count) % 100;
  const mod10 = mod100 % 10;
  if (mod100 >= 11 && mod100 <= 14) return "источников";
  if (mod10 === 1) return "источник";
  if (mod10 >= 2 && mod10 <= 4) return "источника";
  return "источников";
}

function formatJoinTypeLabel(rawType: string): string {
  const upper = rawType.trim().toUpperCase();
  if (!upper) return "JOIN";
  return upper.endsWith("JOIN") ? upper : `${upper} JOIN`;
}

function formatJoinCondition(join: SapDatasetQueryPlanJoin): string {
  if (!join.keys || join.keys.length === 0) return "";
  return join.keys
    .map((key) => `${join.leftAlias}.${key.leftColumn} = ${join.rightAlias}.${key.rightColumn}`)
    .join(" AND ");
}

function synthesizePlanNodes(meta: SapDatasetMetadata | null): readonly SapDatasetQueryPlanNode[] {
  const explicitNodes = meta?.queryPlan?.nodes;
  if (explicitNodes && explicitNodes.length > 0) return explicitNodes;
  if (meta?.sources && meta.sources.length > 0) {
    return meta.sources.map((source) => ({
      table: source.table,
      alias: source.alias,
      env: source.env ?? meta.env,
      datasetId: source.datasetId,
      rowCount: meta.rowCount,
    }));
  }
  if (!meta) return [];
  return [
    {
      table: meta.tableName,
      env: meta.env,
      datasetId: meta.datasetId,
      rowCount: meta.rowCount,
      indexCoverage: meta.indexCoverage,
    },
  ];
}

export function DataExplorerPlanTab({
  meta,
  surface,
  activeFilters,
  activeSort,
  pageLimit,
}: DataExplorerPlanTabProps) {
  const isWide = surface === "fullscreen";
  const [sqlExpanded, setSqlExpanded] = useState(isWide);
  const [copiedSql, setCopiedSql] = useState(false);

  const plan = meta?.queryPlan ?? null;
  const nodes = useMemo(() => synthesizePlanNodes(meta), [meta]);
  const joins = plan?.joins ?? [];
  const sqlText = useMemo(() => buildPlanSql(plan, meta), [meta, plan]);
  const sqlLines = useMemo(
    () =>
      sqlText.split("\n").map((text, index) => ({
        id: `sql-line-${index + 1}`,
        lineNumber: index + 1,
        text,
      })),
    [sqlText],
  );

  const hasPushdown = useMemo(
    () =>
      nodes.some((node) => Boolean(node.where?.trim()) || Boolean(node.inFilterSummary?.trim())),
    [nodes],
  );

  const pipelineSteps = useMemo(() => {
    const steps: { readonly id: string; readonly label: string; readonly accent?: boolean }[] = [];
    const totalWhereCount = activeFilters.length + (plan?.where?.length ?? 0);
    if (totalWhereCount > 0) {
      steps.push({
        id: "filter",
        label: isWide ? `Фильтр клиента (${totalWhereCount})` : `Фильтр (${totalWhereCount})`,
        accent: true,
      });
    }
    if (plan?.groupBy && plan.groupBy.length > 0) {
      steps.push({
        id: "groupby",
        label: `GROUP BY ${plan.groupBy.join(", ")}`,
      });
    }
    if (plan?.having && plan.having.length > 0) {
      steps.push({
        id: "having",
        label: `HAVING (${plan.having.length})`,
      });
    }
    if (activeSort) {
      const arrow = activeSort.dir === "asc" ? "↑" : "↓";
      steps.push({
        id: "sort",
        label: isWide
          ? `Сортировка ${activeSort.column} ${activeSort.dir.toUpperCase()}`
          : `Сорт. ${activeSort.column} ${arrow}`,
      });
    } else if (plan?.orderBy && plan.orderBy.length > 0) {
      steps.push({
        id: "orderby",
        label: `Сорт. ${plan.orderBy.join(", ")}`,
      });
    }
    steps.push({
      id: "limit",
      label: isWide ? `Лимит ${pageLimit} строк` : `Лимит ${pageLimit}`,
    });
    return steps;
  }, [activeFilters.length, activeSort, isWide, pageLimit, plan]);

  const handleCopySql = () => {
    void globalThis.navigator?.clipboard?.writeText(sqlText);
    setCopiedSql(true);
    // oxlint-disable-next-line effecttsgo/global-timers -- transient copy confirmation feedback
    globalThis.setTimeout(() => setCopiedSql(false), 1800);
  };

  return (
    <div
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
      data-plan-layout={isWide ? "horizontal" : "vertical"}
      data-slot="dataset-plan-tab"
    >
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3 scrollbar-gutter-both">
        {/* Source cards + explicit JOIN connectors */}
        <div
          className={cn(
            "flex min-w-0",
            isWide ? "flex-row flex-wrap items-stretch gap-2.5" : "flex-col items-stretch",
          )}
          data-slot="dataset-plan-flow"
        >
          {nodes.map((node, index) => {
            const indexBadge = formatIndexBadgeLabel(node.indexCoverage);
            const pushdownText = [
              node.where?.trim() ? `WHERE ${node.where.trim()}` : "",
              node.inFilterSummary?.trim() ? node.inFilterSummary.trim() : "",
            ]
              .filter(Boolean)
              .join(" AND ");
            const joinAfter = joins[index];

            return (
              <Fragment key={`${node.table}-${node.alias ?? index}`}>
                <div
                  className={cn(
                    "flex min-w-0 flex-col gap-2 rounded-lg border border-border/60 bg-card p-3",
                    isWide && "min-w-60 flex-1",
                  )}
                  data-plan-node={node.table}
                  data-slot="dataset-plan-node"
                >
                  <div className="flex min-w-0 items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <Table2Icon
                        aria-hidden
                        className="size-3.5 shrink-0 text-[var(--sap-obj-tabl)]"
                      />
                      <span className="truncate font-mono font-semibold text-foreground text-xs">
                        {node.table}
                      </span>
                      {node.alias ? (
                        <span className="shrink-0 rounded-sm border border-border/60 bg-muted/60 px-1.5 py-0.5 font-mono text-3xs text-muted-foreground">
                          {node.alias}
                        </span>
                      ) : null}
                      <DataExplorerEnvBadge env={node.env ?? meta?.env} />
                    </div>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                      {formatGroupedInteger(node.rowCount)} строк
                    </span>
                  </div>

                  {pushdownText ? (
                    <div
                      className="overflow-x-auto rounded-md border border-border/50 bg-muted/45 px-2.5 py-1.5 font-mono text-2xs text-[var(--sap-env-dev-fg)]"
                      data-slot="dataset-plan-pushdown"
                    >
                      {pushdownText}
                    </div>
                  ) : (
                    <div className="rounded-md border border-border/40 bg-muted/25 px-2.5 py-1 text-2xs text-muted-foreground">
                      Выборка без pushdown-условия WHERE
                    </div>
                  )}

                  {indexBadge ? (
                    <div className="flex items-center gap-2 text-2xs">
                      <span className="text-muted-foreground">Индекс SAP</span>
                      <SapBadge
                        className={cn(
                          "h-5 rounded-sm px-1.5 font-mono text-3xs",
                          indexBadge.tone === "success"
                            ? "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]"
                            : indexBadge.tone === "warning"
                              ? "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]"
                              : "border-border/60 bg-muted text-muted-foreground",
                        )}
                        data-slot="dataset-plan-index"
                        variant="outline"
                      >
                        {indexBadge.label}
                      </SapBadge>
                    </div>
                  ) : null}
                </div>

                {/* Join connector pill between source cards */}
                {index < nodes.length - 1 ? (
                  <div
                    className={cn(
                      "flex items-center justify-center",
                      isWide ? "shrink-0 flex-col px-0.5" : "flex-col",
                    )}
                    data-slot="dataset-plan-join"
                  >
                    {!isWide ? <span aria-hidden className="h-2.5 w-px bg-border/80" /> : null}
                    <div
                      className={cn(
                        "flex items-center justify-center gap-2 rounded-md border border-border/60 bg-card px-2.5 py-1.5",
                        isWide && "flex-col gap-1.5 px-3 py-2 text-center",
                      )}
                    >
                      <SapBadge
                        className="h-5 rounded-sm border-[var(--sap-env-dev)]/45 bg-[var(--sap-env-dev-surface)] px-1.5 font-mono text-3xs font-medium text-[var(--sap-env-dev-fg)]"
                        variant="outline"
                      >
                        {joinAfter ? formatJoinTypeLabel(joinAfter.type) : "JOIN"}
                      </SapBadge>
                      {joinAfter && formatJoinCondition(joinAfter) ? (
                        <span className="font-mono text-2xs text-foreground">
                          {formatJoinCondition(joinAfter)}
                        </span>
                      ) : null}
                    </div>
                    {!isWide ? <span aria-hidden className="h-2.5 w-px bg-border/80" /> : null}
                  </div>
                ) : null}
              </Fragment>
            );
          })}
        </div>

        {/* Post-JOIN pipeline strip */}
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-card px-3 py-2",
            !isWide && "flex-col items-start gap-1.5",
          )}
          data-slot="dataset-plan-pipeline"
        >
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            <span className="text-2xs text-muted-foreground">
              {isWide ? "Конвейер после JOIN" : "Постобработка после JOIN"}
            </span>
            {pipelineSteps.map((step, index) => (
              <Fragment key={step.id}>
                {index > 0 ? (
                  <ArrowRightIcon
                    aria-hidden
                    className="size-3 shrink-0 text-muted-foreground/70"
                  />
                ) : null}
                <span
                  className={cn(
                    "inline-flex h-5.5 items-center rounded-sm border px-1.5 font-mono text-3xs",
                    step.accent
                      ? "border-[var(--sap-env-dev)]/55 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]"
                      : "border-border/60 bg-muted/50 text-foreground",
                  )}
                >
                  {step.label}
                </span>
              </Fragment>
            ))}
          </div>
          {isWide && meta?.elapsedMs !== undefined ? (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              Время выполнения: {meta.elapsedMs} мс
            </span>
          ) : null}
        </div>

        {/* Polish #3: Collapsible SQL block — strictly "Сформированный SQL-запрос", NO internal DB engine name */}
        <div
          className="flex min-w-0 flex-col overflow-hidden rounded-lg border border-border/60 bg-card"
          data-slot="dataset-plan-sql-card"
        >
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <button
              aria-expanded={sqlExpanded}
              className="inline-flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-medium text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              data-slot="dataset-plan-sql-toggle"
              onClick={() => setSqlExpanded((prev) => !prev)}
              type="button"
            >
              {sqlExpanded ? (
                <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <span className="truncate">Сформированный SQL-запрос</span>
            </button>
            <SapButton
              className="h-6.5 gap-1 px-2 text-2xs"
              data-slot="dataset-plan-sql-copy"
              onClick={handleCopySql}
              size="xs"
              variant="outline"
            >
              {copiedSql ? (
                <>
                  <CheckIcon aria-hidden className="size-3 text-[var(--sap-env-dev-fg)]" />
                  <span>Скопировано</span>
                </>
              ) : (
                <>
                  <CopyIcon aria-hidden className="size-3" />
                  <span>Копировать</span>
                </>
              )}
            </SapButton>
          </div>

          {sqlExpanded ? (
            <div
              className="overflow-x-auto border-t border-border/60 bg-muted/25 px-3 py-2.5 font-mono text-2xs leading-relaxed"
              data-slot="dataset-plan-sql-body"
            >
              <pre className="m-0 flex flex-col gap-0.5">
                {sqlLines.map((line) => (
                  <div className="flex min-w-0 gap-3" key={line.id}>
                    <span className="w-5 shrink-0 select-none text-right text-muted-foreground/60 tabular-nums">
                      {line.lineNumber}
                    </span>
                    <code className="whitespace-pre text-foreground">{line.text}</code>
                  </div>
                ))}
              </pre>
            </div>
          ) : null}
        </div>
      </div>

      {/* Footer */}
      <div className="flex h-8 shrink-0 items-center justify-between gap-2 border-t border-border/60 bg-muted/20 px-3 text-2xs text-muted-foreground tabular-nums">
        <span>
          {isWide
            ? `${nodes.length} ${nodes.length === 1 ? "таблица" : nodes.length < 5 ? "таблицы" : "таблиц"} в плане запроса`
            : `${nodes.length} ${pluralizeSourcesRu(nodes.length)}`}
        </span>
        {isWide && hasPushdown ? (
          <SapBadge
            className="h-5 rounded-sm border-transparent bg-[var(--sap-env-dev-surface)] px-2 text-3xs font-medium text-[var(--sap-env-dev-fg)]"
            variant="outline"
          >
            Pushdown подтверждён
          </SapBadge>
        ) : meta?.elapsedMs !== undefined ? (
          <span className="rounded-sm border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-3xs">
            {meta.elapsedMs} мс
          </span>
        ) : null}
      </div>
    </div>
  );
}
