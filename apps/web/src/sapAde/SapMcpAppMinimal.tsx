/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE Minimal MCP App labels are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  ChevronRight,
  Database,
  Download,
  Maximize2,
  Search,
  Table2,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { T3SapHostProvider } from "./host/T3SapHostProvider";
import {
  formatSapTableCsv,
  type SapAbapUnitPayload,
  type SapMcpTablePayload,
  type SapSt22DumpPayload,
  type SapTransportStatusBatchPayload,
} from "./sapMcpApps";
import {
  formatIntRu,
  normalizeSapMcpAppEnv,
  pluralizeRu,
  type SapMcpAppEnv,
} from "./sapMcpAppSummary";

const ENV_BADGE_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)]/60 text-[var(--sap-env-dev-fg)]",
  TEST: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/50 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ENV_DOT_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  DEV_DATA: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

export const SAP_ABAP_UNIT_TITLE = "ABAP Unit";
export const SAP_ST22_DUMP_TITLE = "Дамп ST22";

function withUniqueKeys<T>(
  items: ReadonlyArray<T>,
  getBaseKey: (item: T) => string,
): ReadonlyArray<{ readonly item: T; readonly key: string }> {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = getBaseKey(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { item, key: count === 0 ? base : `${base}#${count}` };
  });
}
function MinimalEnvBadge({ env }: { readonly env: SapMcpAppEnv }) {
  const isDevData = env === "DEV_DATA";
  const label = isDevData ? "DEV-D" : env;
  return (
    <SapBadge
      aria-label={isDevData ? "DEV Данные (только чтение)" : label}
      className={cn(
        "h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm px-1.5 font-medium text-3xs leading-none tracking-tight",
        isDevData ? "font-mono" : "font-sans",
        ENV_BADGE_CLASSES[env],
      )}
      data-readonly={isDevData ? "true" : undefined}
      data-sap-env={env.toLowerCase()}
      data-slot="sap-mcp-app-env-badge"
      title={isDevData ? "DEV Данные (только чтение)" : undefined}
      variant="outline"
    >
      {isDevData ? (
        <Database aria-hidden className="size-2.5 shrink-0" data-slot="sap-mcp-app-env-icon" />
      ) : (
        <span
          aria-hidden
          className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASSES[env])}
          data-slot="sap-mcp-app-env-dot"
        />
      )}
      {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
      <span className="sap-cap-trim leading-none">{label}</span>
    </SapBadge>
  );
}

export interface McpAppFrameMinimalProps {
  readonly kind: string;
  readonly title: string;
  readonly env?: string | undefined;
  readonly icon?: ReactNode;
  readonly headerExtra?: ReactNode;
  readonly state?: "ready" | "loading" | "empty" | "error";
  readonly emptyMessage?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onOpenInPanel?: (() => void) | undefined;
  readonly openInPanelLabel?: string | undefined;
  readonly onFullscreen?: (() => void) | undefined;
  readonly collapsible?: boolean | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}

export function McpAppFrameMinimal({
  kind,
  title,
  env,
  icon,
  headerExtra,
  state = "ready",
  emptyMessage = "Записей по текущему фильтру нет.",
  errorMessage = "Не удалось загрузить данные.",
  onRetry,
  onOpenInPanel,
  openInPanelLabel = "Открыть в панели",
  onFullscreen,
  collapsible = false,
  expanded = true,
  onToggle,
  className,
  children,
}: McpAppFrameMinimalProps) {
  const normalizedEnv = normalizeSapMcpAppEnv(env);
  const isError = state === "error";
  const isLoading = state === "loading";

  const titleNode = (
    <span className="flex min-w-0 items-center gap-1.5">
      {collapsible ? (
        expanded ? (
          <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        )
      ) : null}
      {icon}
      <span className="truncate font-medium font-mono text-xs text-foreground">{title}</span>
      {headerExtra}
      {normalizedEnv ? <MinimalEnvBadge env={normalizedEnv} /> : null}
    </span>
  );

  return (
    <T3SapHostProvider reuseIfPresent>
      <div
        className={cn(
          "@container overflow-hidden rounded-lg border bg-card",
          isError ? "border-error/60" : "border-border/70",
          className,
        )}
        data-sap-mcp-app-expanded={expanded ? "true" : "false"}
        data-sap-mcp-app-frame="minimal"
        data-sap-mcp-app-kind={kind}
        data-sap-mcp-app-state={state}
      >
        <div
          className={cn(
            "relative flex h-9 min-w-0 items-center justify-between gap-2 px-2.5",
            (expanded || isError || isLoading || state === "empty") &&
              (isError ? "border-b border-error/30 bg-error-surface" : "border-b border-border/60"),
          )}
          data-sap-mcp-app-header=""
        >
          {collapsible && onToggle ? (
            <button
              aria-expanded={expanded}
              className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              data-slot="sap-mcp-app-toggle"
              onClick={onToggle}
              type="button"
            >
              {titleNode}
            </button>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-1.5">{titleNode}</div>
          )}

          <div className="flex shrink-0 items-center gap-1">
            {onOpenInPanel ? (
              <Button
                data-slot="sap-mcp-app-open-panel"
                onClick={onOpenInPanel}
                size="xs"
                type="button"
                variant="ghost-muted"
              >
                <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                <span className="hidden @[440px]:inline">{openInPanelLabel}</span>
              </Button>
            ) : null}
            {onFullscreen && !isLoading ? (
              <Button
                aria-label="На весь экран"
                data-slot="sap-mcp-app-fullscreen"
                onClick={onFullscreen}
                size="icon-xs"
                type="button"
                variant="ghost-muted"
              >
                <Maximize2 aria-hidden className="size-3.5" />
              </Button>
            ) : null}
          </div>

          {isLoading ? (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-border/60"
              data-slot="sap-mcp-app-loading-bar"
            >
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css with prefers-reduced-motion support */}
              <span className="sap-card-progress-indeterminate block h-full bg-info" />
            </span>
          ) : null}
        </div>

        {isLoading ? (
          <div
            className="flex flex-col gap-2 px-3 py-3"
            data-slot="sap-mcp-app-skeleton"
            role="status"
            aria-label="Загрузка"
          >
            <div className="h-2.5 w-3/4 rounded-sm bg-muted/70" />
            <div className="h-2.5 w-1/2 rounded-sm bg-muted/50" />
            <div className="h-2.5 w-2/3 rounded-sm bg-muted/40" />
          </div>
        ) : isError ? (
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
            data-slot="sap-mcp-app-error"
            role="alert"
          >
            <span className="min-w-0 flex-1 text-error-foreground text-xs">{errorMessage}</span>
            {onRetry ? (
              <Button
                className="shrink-0"
                data-slot="sap-mcp-app-retry"
                onClick={onRetry}
                size="xs"
                type="button"
                variant="outline"
              >
                Повторить
              </Button>
            ) : null}
          </div>
        ) : state === "empty" ? (
          <div className="px-3 py-3 text-muted-foreground text-xs" data-slot="sap-mcp-app-empty">
            {emptyMessage}
          </div>
        ) : expanded ? (
          children
        ) : null}
      </div>
    </T3SapHostProvider>
  );
}

function downloadCsvFile(fileName: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function buildSapTableCellHref(
  tableName: string,
  columnKey: string,
  value: string,
  env?: string,
): string {
  const params = new URLSearchParams();
  params.set("mode", "data");
  if (value.trim() !== "") {
    params.set("where", `${columnKey} = '${value.replaceAll("'", "''")}'`);
  }
  if (env) {
    params.set("env", env);
  }
  return `sap://table/${encodeURIComponent(tableName)}?${params.toString()}`;
}

function buildSapObjectHref(
  objectType: string | undefined,
  objectName: string,
  line?: number,
): string {
  const safeType = (objectType?.trim() || "CLAS").toUpperCase();
  const hash = line ? `#L${line}` : "";
  return `sap://object/${encodeURIComponent(safeType)}/${encodeURIComponent(objectName)}${hash}`;
}

export interface SapMcpAppTableViewProps {
  readonly payload: SapMcpTablePayload;
  readonly pageSize?: number | undefined;
  readonly collapsible?: boolean | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly onOpenInPanel?: (() => void) | undefined;
  readonly onFullscreen?: (() => void) | undefined;
  readonly onOpenLink?: ((href: string) => void) | undefined;
  readonly onExportCsv?: ((csv: string, fileName: string) => void) | undefined;
  readonly onLoadMore?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function SapMcpAppTableView({
  payload,
  pageSize = 25,
  collapsible,
  expanded,
  onToggle,
  onOpenInPanel,
  onFullscreen,
  onOpenLink,
  onExportCsv,
  onLoadMore,
  className,
}: SapMcpAppTableViewProps) {
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<{ readonly key: string; readonly dir: "asc" | "desc" } | null>(
    null,
  );
  const [visibleCount, setVisibleCount] = useState(pageSize);

  const normalizedQuery = query.trim().toLowerCase();
  const indexedRows = payload.rows.map((row, index) => ({ row, index }));
  const baseRows =
    normalizedQuery === ""
      ? indexedRows
      : indexedRows.filter(({ row }) =>
          payload.columns.some((col) =>
            (row[col.key] ?? "").toLowerCase().includes(normalizedQuery),
          ),
        );
  const filteredRows = (() => {
    if (!sort) return baseRows;
    const colMeta = payload.columns.find((col) => col.key === sort.key);
    const direction = sort.dir === "asc" ? 1 : -1;
    return [...baseRows].sort((a, b) => {
      const av = a.row[sort.key] ?? "";
      const bv = b.row[sort.key] ?? "";
      if (colMeta?.numeric) {
        const an = Number(av.replace(/[^\d.-]/g, ""));
        const bn = Number(bv.replace(/[^\d.-]/g, ""));
        if (Number.isFinite(an) && Number.isFinite(bn)) return (an - bn) * direction;
      }
      return av.localeCompare(bv, undefined, { numeric: true }) * direction;
    });
  })();

  const visibleRows = filteredRows.slice(0, visibleCount);
  const effectiveTotal =
    normalizedQuery === "" ? Math.max(payload.totalRows, filteredRows.length) : filteredRows.length;
  const hasMore =
    visibleRows.length < filteredRows.length ||
    (onLoadMore !== undefined && normalizedQuery === "" && payload.totalRows > payload.rows.length);

  const handleSort = (key: string) => {
    setSort((prev) => {
      if (prev && prev.key === key) {
        return { key, dir: prev.dir === "asc" ? "desc" : "asc" };
      }
      return { key, dir: "asc" };
    });
  };

  const handleExport = () => {
    const csv = formatSapTableCsv(
      payload.columns,
      filteredRows.map((entry) => entry.row),
    );
    const fileName = `${payload.tableName.toLowerCase()}.csv`;
    if (onExportCsv) {
      onExportCsv(csv, fileName);
      return;
    }
    downloadCsvFile(fileName, csv);
  };

  const handleShowMore = () => {
    if (visibleRows.length < filteredRows.length) {
      setVisibleCount((prev) => prev + pageSize);
      return;
    }
    onLoadMore?.();
  };

  return (
    <McpAppFrameMinimal
      className={className}
      collapsible={collapsible}
      env={payload.env}
      expanded={expanded}
      icon={<Table2 aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      kind="table-preview"
      onFullscreen={onFullscreen}
      onOpenInPanel={onOpenInPanel}
      onToggle={onToggle}
      state={payload.rows.length === 0 ? "empty" : "ready"}
      title={payload.tableName}
    >
      <div
        className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 px-2.5 py-2"
        data-slot="sap-mcp-table-toolbar"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
          <label className="relative flex min-w-[140px] flex-1 items-center">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
            />
            <input
              aria-label="Поиск по таблице"
              className="h-7 w-full rounded-md border border-border/70 bg-background pr-2 pl-7 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring"
              data-slot="sap-mcp-table-search"
              onChange={(event) => {
                setQuery(event.target.value);
                setVisibleCount(pageSize);
              }}
              placeholder="Поиск по таблице..."
              type="search"
              value={query}
            />
          </label>
          {withUniqueKeys(payload.filters, (chip) => `${chip.key}=${chip.value}`).map(
            ({ item: chip, key }) => (
              <SapBadge
                key={key}
                className="h-5 shrink-0 rounded-sm border-transparent bg-warning/15 px-1.5 font-mono text-3xs text-warning-foreground"
                data-slot="sap-mcp-table-filter-chip"
                variant="outline"
              >
                {chip.key} = {chip.value}
              </SapBadge>
            ),
          )}
        </div>

        <Button
          className="shrink-0"
          data-slot="sap-mcp-table-export"
          onClick={handleExport}
          size="xs"
          type="button"
          variant="outline"
        >
          <Download aria-hidden className="size-3 shrink-0" />
          <span className="hidden @[440px]:inline">Экспорт</span>
          <span className="@[440px]:hidden">CSV</span>
        </Button>
      </div>

      {visibleRows.length === 0 ? (
        <div className="px-3 py-3 text-muted-foreground text-xs" data-slot="sap-mcp-app-empty">
          Записей по текущему фильтру нет.
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-border/60 text-muted-foreground">
                {payload.columns.map((col, idx) => {
                  const active = sort?.key === col.key;
                  const hideOnNarrow = idx >= 4;
                  return (
                    <th
                      className={cn(
                        "whitespace-nowrap px-2.5 py-1.5 font-medium text-2xs tracking-wide uppercase",
                        col.numeric && "text-right",
                        hideOnNarrow && "hidden @[440px]:table-cell",
                      )}
                      key={col.key}
                      scope="col"
                    >
                      <button
                        className={cn(
                          "inline-flex cursor-pointer items-center gap-0.5 transition-colors hover:text-foreground",
                          col.numeric && "ml-auto",
                        )}
                        data-slot={`sap-mcp-table-sort-${col.key}`}
                        onClick={() => handleSort(col.key)}
                        type="button"
                      >
                        <span>{col.label}</span>
                        {active ? (
                          sort.dir === "asc" ? (
                            <ArrowUp aria-hidden className="size-3 shrink-0" />
                          ) : (
                            <ArrowDown aria-hidden className="size-3 shrink-0" />
                          )
                        ) : null}
                      </button>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(({ row, index }) => (
                <tr
                  className="border-b border-border/40 last:border-b-0 hover:bg-muted/30"
                  key={index}
                >
                  {payload.columns.map((col, colIdx) => {
                    const value = row[col.key] ?? "";
                    const isKeyLink = col.link === true || colIdx === 0;
                    const hideOnNarrow = colIdx >= 4;
                    return (
                      <td
                        className={cn(
                          "whitespace-nowrap px-2.5 py-1.5 font-mono text-xs tabular-nums",
                          col.numeric && "text-right",
                          hideOnNarrow && "hidden @[440px]:table-cell",
                        )}
                        key={col.key}
                      >
                        {isKeyLink && onOpenLink ? (
                          <button
                            className="cursor-pointer text-warning-foreground hover:underline"
                            data-slot={`sap-mcp-table-cell-link-${col.key}`}
                            onClick={() =>
                              onOpenLink(
                                buildSapTableCellHref(
                                  payload.tableName,
                                  col.key,
                                  value,
                                  payload.env,
                                ),
                              )
                            }
                            type="button"
                          >
                            {value}
                          </button>
                        ) : (
                          <span
                            className={isKeyLink ? "text-warning-foreground" : "text-foreground"}
                          >
                            {value}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div
        className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-2.5 py-2 text-2xs text-muted-foreground"
        data-slot="sap-mcp-table-footer"
      >
        <span className="tabular-nums">
          Показано {formatIntRu(visibleRows.length)} из {formatIntRu(effectiveTotal)}
        </span>
        {hasMore ? (
          <Button
            data-slot="sap-mcp-table-load-more"
            onClick={handleShowMore}
            size="xs"
            type="button"
            variant="outline"
          >
            Показать ещё
          </Button>
        ) : null}
      </div>
    </McpAppFrameMinimal>
  );
}

export interface SapAbapUnitCardProps {
  readonly payload: SapAbapUnitPayload;
  readonly onOpenInPanel?: () => void;
  readonly onOpenLink?: (href: string) => void;
  readonly defaultExpanded?: boolean;
  readonly className?: string;
}

export function SapAbapUnitCard({
  payload,
  onOpenInPanel,
  onOpenLink,
  defaultExpanded = true,
  className,
}: SapAbapUnitCardProps) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const failedLabel = `${formatIntRu(payload.failedCount)} ${pluralizeRu(
    payload.failedCount,
    "ошибка",
    "ошибки",
    "ошибок",
  )}`;

  return (
    <McpAppFrameMinimal
      className={className}
      collapsible
      emptyMessage="Тесты ABAP Unit не найдены."
      env={payload.env}
      expanded={expanded}
      headerExtra={
        <span className="flex shrink-0 items-center gap-1">
          <span className="hidden truncate font-mono text-2xs text-muted-foreground @[440px]:inline">
            {payload.objectName}
          </span>
          <SapBadge
            className="h-4.5 rounded-sm border-transparent bg-success/12 px-1.5 font-sans font-medium text-3xs text-success-foreground"
            variant="outline"
          >
            {formatIntRu(payload.passedCount)} ok
          </SapBadge>
          {payload.failedCount > 0 ? (
            <SapBadge
              className="h-4.5 rounded-sm border-transparent bg-error-surface px-1.5 font-sans font-medium text-3xs text-error-foreground"
              variant="outline"
            >
              {failedLabel}
            </SapBadge>
          ) : null}
        </span>
      }
      kind="abap-unit"
      onOpenInPanel={
        onOpenInPanel ??
        (payload.openHref && onOpenLink ? () => onOpenLink(payload.openHref!) : undefined)
      }
      onToggle={() => setExpanded((prev) => !prev)}
      openInPanelLabel="Открыть в панели"
      state={payload.tests.length === 0 ? "empty" : "ready"}
      title={SAP_ABAP_UNIT_TITLE}
    >
      <div className="divide-y divide-border/50" data-slot="sap-abap-unit-list">
        {withUniqueKeys(payload.tests, (test) => `${test.name}:${test.line ?? "n"}`).map(
          ({ item: test, key }) => {
            const isFailed = test.status === "failed";
            const lineLabel = test.line ? `:${test.line}` : "Открыть";
            const fullTarget = test.target
              ? test.line
                ? `${test.target} : ${test.line}`
                : test.target
              : lineLabel;
            const resolvedHref =
              test.href ??
              (test.target
                ? buildSapObjectHref(test.objectType ?? payload.objectType, test.target, test.line)
                : undefined);
            return (
              <div
                className="flex items-start justify-between gap-2 px-3 py-2"
                data-status={test.status}
                key={key}
              >
                <div className="flex min-w-0 items-start gap-2">
                  <span
                    aria-hidden
                    className={cn(
                      "mt-1.5 size-1.5 shrink-0 rounded-full",
                      isFailed ? "bg-error" : "bg-success",
                    )}
                  />
                  <SapBadge
                    className={cn(
                      "mt-0.5 h-4 shrink-0 rounded-sm border-transparent px-1 font-mono text-3xs",
                      isFailed
                        ? "bg-error-surface text-error-foreground"
                        : "bg-success/12 text-success-foreground",
                    )}
                    variant="outline"
                  >
                    UNIT
                  </SapBadge>
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs text-foreground">{test.name}</div>
                    {test.detail ? (
                      <div className="text-2xs text-muted-foreground">{test.detail}</div>
                    ) : null}
                  </div>
                </div>

                {resolvedHref && onOpenLink ? (
                  <button
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-mono text-2xs text-warning-foreground hover:underline"
                    data-slot="sap-abap-unit-link"
                    onClick={() => onOpenLink(resolvedHref)}
                    type="button"
                  >
                    <span className="hidden @[440px]:inline">{fullTarget}</span>
                    <span className="@[440px]:hidden">{lineLabel}</span>
                    <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                  </button>
                ) : null}
              </div>
            );
          },
        )}
      </div>
    </McpAppFrameMinimal>
  );
}

export interface SapSt22DumpCardProps {
  readonly payload: SapSt22DumpPayload;
  readonly onOpenDump?: () => void;
  readonly onOpenLink?: (href: string) => void;
  readonly className?: string;
}

export function SapSt22DumpCard({
  payload,
  onOpenDump,
  onOpenLink,
  className,
}: SapSt22DumpCardProps) {
  const dumpCount = payload.dumps.length;
  const dumpLabel = `${formatIntRu(dumpCount)} ${pluralizeRu(dumpCount, "дамп", "дампа", "дампов")}`;

  return (
    <McpAppFrameMinimal
      className={className}
      emptyMessage="Дампы ST22 не найдены."
      env={payload.env}
      headerExtra={
        <span className="flex shrink-0 items-center gap-1">
          <span className="hidden truncate font-mono text-2xs text-muted-foreground @[440px]:inline">
            {payload.objectName}
          </span>
          <SapBadge
            className="h-4.5 rounded-sm border-transparent bg-error-surface px-1.5 font-sans font-medium text-3xs text-error-foreground"
            variant="outline"
          >
            {dumpLabel}
          </SapBadge>
        </span>
      }
      kind="st22-dump"
      onOpenInPanel={
        onOpenDump ??
        (payload.openHref && onOpenLink ? () => onOpenLink(payload.openHref!) : undefined)
      }
      openInPanelLabel="Открыть дамп"
      state={dumpCount === 0 ? "empty" : "ready"}
      title={SAP_ST22_DUMP_TITLE}
    >
      <div className="divide-y divide-border/50" data-slot="sap-st22-dump-list">
        {withUniqueKeys(payload.dumps, (dump) => `${dump.exception}:${dump.line ?? "n"}`).map(
          ({ item: dump, key }) => {
            const lineLabel = dump.line ? `:${dump.line}` : "Открыть";
            const fullTarget = dump.target
              ? dump.line
                ? `${dump.target} : ${dump.line}`
                : dump.target
              : lineLabel;
            const resolvedHref =
              dump.href ??
              (payload.objectName
                ? buildSapObjectHref(
                    dump.objectType ?? payload.objectType,
                    payload.objectName,
                    dump.line,
                  )
                : undefined);
            return (
              <div className="flex items-start justify-between gap-2 px-3 py-2" key={key}>
                <div className="flex min-w-0 items-start gap-2">
                  <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-error" />
                  <SapBadge
                    className="mt-0.5 h-4 shrink-0 rounded-sm border-transparent bg-error-surface px-1 font-mono text-3xs text-error-foreground"
                    variant="outline"
                  >
                    ST22
                  </SapBadge>
                  <div className="min-w-0">
                    <div className="truncate font-mono text-xs text-foreground">
                      {dump.exception}
                    </div>
                    {dump.detail ? (
                      <div className="text-2xs text-muted-foreground">{dump.detail}</div>
                    ) : null}
                  </div>
                </div>

                {resolvedHref && onOpenLink ? (
                  <button
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-mono text-2xs text-warning-foreground hover:underline"
                    data-slot="sap-st22-dump-link"
                    onClick={() => onOpenLink(resolvedHref)}
                    type="button"
                  >
                    <span className="hidden @[440px]:inline">{fullTarget}</span>
                    <span className="@[440px]:hidden">{lineLabel}</span>
                    <ArrowUpRight aria-hidden className="size-3 shrink-0" />
                  </button>
                ) : null}
              </div>
            );
          },
        )}
      </div>
    </McpAppFrameMinimal>
  );
}

const BATCH_STMS_BADGE_CLASSES: Readonly<Record<"ok" | "warning" | "error" | "pending", string>> = {
  ok: "border-transparent bg-success/12 text-success-foreground dark:bg-success/18",
  warning: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  error: "border-transparent bg-error-surface text-error-foreground",
  pending: "border-transparent bg-muted/70 text-muted-foreground",
};

const BATCH_STMS_DOT_CLASSES: Readonly<Record<"ok" | "warning" | "error" | "pending", string>> = {
  ok: "bg-success",
  warning: "bg-[var(--sap-env-test)]",
  error: "bg-error",
  pending: "bg-muted-foreground/50",
};

export interface SapTransportStatusBatchCardProps {
  readonly payload: SapTransportStatusBatchPayload;
  readonly onOpenLink?: ((href: string) => void) | undefined;
  readonly collapsible?: boolean | undefined;
  readonly expanded?: boolean | undefined;
  readonly onToggle?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function SapTransportStatusBatchCard({
  payload,
  onOpenLink,
  collapsible,
  expanded,
  onToggle,
  className,
}: SapTransportStatusBatchCardProps) {
  const count = payload.items.length;
  const countLabel = `${formatIntRu(count)} ${pluralizeRu(count, "запрос", "запроса", "запросов")}`;

  return (
    <McpAppFrameMinimal
      className={className}
      collapsible={collapsible}
      emptyMessage="Данные по транспортам не найдены."
      expanded={expanded}
      headerExtra={
        <SapBadge
          className="h-4.5 rounded-sm border-transparent bg-muted/70 px-1.5 font-sans font-medium text-3xs text-muted-foreground"
          variant="outline"
        >
          {countLabel}
        </SapBadge>
      }
      kind="transport-status"
      onToggle={onToggle}
      state={count === 0 ? "empty" : "ready"}
      title="Статус транспортов"
    >
      <div className="overflow-x-auto" data-slot="sap-transport-batch-table">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-border/60 text-2xs text-muted-foreground">
              <th className="h-7 px-3 font-medium">Транспорт</th>
              <th className="hidden h-7 px-2 font-medium @[440px]:table-cell">Описание</th>
              <th className="h-7 px-2 font-medium">STMS</th>
              <th className="hidden h-7 px-3 text-right font-medium @[440px]:table-cell">
                Объекты
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border/50">
            {withUniqueKeys(payload.items, (item) => item.trkorr).map(({ item, key }) => {
              const href = `sap://transport/${encodeURIComponent(item.trkorr)}`;
              return (
                <tr
                  className="h-8 transition-colors hover:bg-accent/50"
                  data-slot="sap-transport-batch-row"
                  data-trkorr={item.trkorr}
                  key={key}
                >
                  <td className="px-3 py-1.5 align-middle">
                    {onOpenLink ? (
                      <button
                        className="inline-flex cursor-pointer items-center gap-0.5 font-medium font-mono text-foreground text-xs hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        onClick={() => onOpenLink(href)}
                        type="button"
                      >
                        <span>{item.trkorr}</span>
                        <ArrowUpRight
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      </button>
                    ) : (
                      <span className="font-medium font-mono text-foreground text-xs">
                        {item.trkorr}
                      </span>
                    )}
                    {item.description ? (
                      <div className="truncate text-2xs text-muted-foreground @[440px]:hidden">
                        {item.description}
                      </div>
                    ) : null}
                  </td>
                  <td className="hidden max-w-[260px] truncate px-2 py-1.5 align-middle text-muted-foreground @[440px]:table-cell">
                    {item.description ?? "-"}
                  </td>
                  <td className="px-2 py-1.5 align-middle">
                    <span
                      className="inline-flex items-center gap-1"
                      data-slot="sap-transport-batch-stms"
                    >
                      {item.stages.map((stage) => (
                        <SapBadge
                          className={cn(
                            "h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
                            BATCH_STMS_BADGE_CLASSES[stage.status],
                          )}
                          data-stms-env={stage.env}
                          data-stms-status={stage.status}
                          key={stage.env}
                          title={stage.tooltip}
                          variant="outline"
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              BATCH_STMS_DOT_CLASSES[stage.status],
                            )}
                          />
                          {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
                          <span className="sap-cap-trim leading-none">{stage.env}</span>
                        </SapBadge>
                      ))}
                    </span>
                  </td>
                  <td className="hidden px-3 py-1.5 text-right align-middle text-muted-foreground tabular-nums @[440px]:table-cell">
                    {item.objectCount !== undefined ? formatIntRu(item.objectCount) : "-"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </McpAppFrameMinimal>
  );
}
