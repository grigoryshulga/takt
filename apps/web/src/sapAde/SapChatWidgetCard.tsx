/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE widget chrome copy is domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import {
  AlertTriangle,
  AppWindow,
  Bug,
  Check,
  ChevronDown,
  ChevronRight,
  CircleX,
  Database,
  Gauge,
  GitFork,
  History,
  Loader2,
  Lock,
  Play,
  Puzzle,
  RefreshCw,
  Search,
  Shield,
  Table2,
  TestTube2,
  Truck,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import type { SapMcpAppKind } from "./sapMcpApps";
import type {
  SapMcpAppEnv,
  SapMcpAppHeaderTone,
  SapMcpAppStatusBadge,
  SapMcpAppStmsStageStatus,
  SapMcpAppSummary,
} from "./sapMcpAppSummary";

export const SAP_STMS_STAGE_BADGE_CLASSES: Readonly<Record<SapMcpAppStmsStageStatus, string>> = {
  ok: "border-transparent bg-success/12 text-success-foreground dark:bg-success/18",
  warning: "border-transparent bg-warning/15 text-warning-foreground",
  error: "border-transparent bg-error-surface text-error-foreground",
  pending: "border-transparent bg-muted/70 text-muted-foreground",
};

export const SAP_STMS_STAGE_DOT_CLASSES: Readonly<Record<SapMcpAppStmsStageStatus, string>> = {
  ok: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  pending: "bg-muted-foreground/50",
};

const ENV_BADGE_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "border-transparent bg-success/12 text-success-foreground",
  DEV_DATA: "border-success/40 bg-success/10 text-success-foreground",
  TEST: "border-transparent bg-warning/15 text-warning-foreground",
  PRD: "border-error/40 bg-error-surface text-error-foreground",
};

const ENV_DOT_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "bg-success",
  DEV_DATA: "bg-success",
  TEST: "bg-warning",
  PRD: "bg-error",
};

export function getSapMcpAppOuterBorderClass(tone: SapMcpAppHeaderTone): string {
  if (tone === "error") return "border-error/35";
  if (tone === "warning") return "border-warning/35";
  return "border-border";
}

function KindIcon({
  kind,
  className,
}: {
  readonly kind: SapMcpAppKind;
  readonly className?: string;
}) {
  switch (kind) {
    case "table-preview":
    case "data-explorer":
      return <Table2 aria-hidden className={className} />;
    case "transport-status":
      return <Truck aria-hidden className={className} />;
    case "benchmark":
      return <Gauge aria-hidden className={className} />;
    case "atc-report":
      return <Shield aria-hidden className={className} />;
    case "abap-unit":
      return <TestTube2 aria-hidden className={className} />;
    case "st22-dump":
      return <Bug aria-hidden className={className} />;
    case "where-used":
      return <GitFork aria-hidden className={className} />;
    case "enhancements":
      return <Puzzle aria-hidden className={className} />;
    case "version-timeline":
      return <History aria-hidden className={className} />;
    case "locks-queue":
      return <Lock aria-hidden className={className} />;
    case "code-exec":
      return <Play aria-hidden className={className} />;
    default:
      return <AppWindow aria-hidden className={className} />;
  }
}

export function SapStmsStagePills({
  stages,
}: {
  readonly stages: ReadonlyArray<{
    readonly env: "DEV" | "TEST" | "PRD";
    readonly status: SapMcpAppStmsStageStatus;
    readonly tooltip: string;
  }>;
}) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1">
      {stages.map((stage) => (
        <SapBadge
          aria-label={stage.tooltip}
          className={cn(
            "h-4.5 gap-1 rounded-sm px-1.5 font-sans font-medium text-3xs leading-none",
            SAP_STMS_STAGE_BADGE_CLASSES[stage.status],
          )}
          key={stage.env}
          variant="outline"
        >
          <span
            aria-hidden
            className={cn("size-1.5 rounded-full", SAP_STMS_STAGE_DOT_CLASSES[stage.status])}
          />
          <span>{stage.env}</span>
        </SapBadge>
      ))}
    </span>
  );
}

function StatusPill({ status }: { readonly status: SapMcpAppStatusBadge }) {
  if (status.kind === "stms") {
    return <SapStmsStagePills stages={status.stages} />;
  }
  const cls =
    status.kind === "error"
      ? "border-transparent bg-error-surface text-error-foreground"
      : status.kind === "warning"
        ? "border-transparent bg-warning/15 text-warning-foreground"
        : status.kind === "faster"
          ? "border-transparent bg-success/12 text-success-foreground"
          : "border-transparent bg-muted/70 text-muted-foreground";
  return (
    <SapBadge
      className={cn("h-4.5 shrink-0 gap-1 rounded-sm px-1.5 font-sans font-medium text-3xs", cls)}
      variant="outline"
    >
      {status.kind === "loading" && <Loader2 aria-hidden className="size-2.5 animate-spin" />}
      {status.kind === "error" && <CircleX aria-hidden className="size-2.5" />}
      {status.kind === "warning" && <AlertTriangle aria-hidden className="size-2.5" />}
      {(status.kind === "ready" || status.kind === "faster") && (
        <Check aria-hidden className="size-2.5" />
      )}
      <span className="tabular-nums">{status.label}</span>
    </SapBadge>
  );
}

export interface SapChatWidgetCardProps {
  readonly kind: SapMcpAppKind;
  readonly summary: SapMcpAppSummary;
  readonly state: "loading" | "ready" | "empty" | "error";
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly filterValue?: string | undefined;
  readonly onFilterChange?: ((value: string) => void) | undefined;
  readonly filterPlaceholder?: string | undefined;
  readonly headerActions?: ReactNode;
  readonly onRefresh?: (() => void) | undefined;
  readonly refreshing?: boolean | undefined;
  readonly notice?: string | undefined;
  readonly errorMessage?: string | undefined;
  readonly emptyMessage?: string | undefined;
  readonly children?: ReactNode;
}

export function SapChatWidgetCard({
  kind,
  summary,
  state,
  expanded,
  onToggle,
  filterValue,
  onFilterChange,
  filterPlaceholder = "Фильтр…",
  headerActions,
  onRefresh,
  refreshing = false,
  notice,
  errorMessage,
  emptyMessage = "Нет данных.",
  children,
}: SapChatWidgetCardProps) {
  return (
    <div
      className={cn(
        "min-w-0 overflow-hidden rounded-lg border bg-background text-foreground",
        getSapMcpAppOuterBorderClass(summary.tone),
      )}
      data-sap-mcp-app-expanded={expanded ? "true" : "false"}
      data-sap-mcp-app-frame="native"
      data-sap-mcp-app-kind={kind}
      data-sap-mcp-app-state={state}
    >
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-border/60 border-b px-2.5 py-1.5"
        data-sap-mcp-app-header=""
        data-sap-mcp-app-tone={summary.tone}
      >
        <button
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={onToggle}
          type="button"
        >
          {expanded ? (
            <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <KindIcon className="size-3.5 shrink-0 text-muted-foreground" kind={kind} />
          <span className="truncate font-medium text-xs">{summary.title}</span>
          {summary.subtitle ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">
              {summary.subtitle}
            </span>
          ) : null}
        </button>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          {summary.showEnvBadge && summary.env ? (
            <SapBadge
              className={cn(
                "h-4.5 shrink-0 gap-1 rounded-sm px-1.5 font-medium text-3xs leading-none",
                ENV_BADGE_CLASSES[summary.env],
              )}
              data-sap-env={summary.env.toLowerCase()}
              data-slot="sap-mcp-app-env-badge"
              variant="outline"
            >
              {summary.env === "DEV_DATA" ? (
                <Database aria-hidden className="size-2.5 shrink-0" />
              ) : (
                <span
                  aria-hidden
                  className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASSES[summary.env])}
                />
              )}
              <span>{summary.env === "DEV_DATA" ? "DEV-D" : summary.env}</span>
            </SapBadge>
          ) : null}
          <StatusPill status={summary.status} />
          {onRefresh ? (
            <Button
              aria-label="Обновить"
              disabled={refreshing}
              onClick={onRefresh}
              size="icon-xs"
              variant="ghost"
            >
              <RefreshCw className={cn("size-3", refreshing && "animate-spin")} />
            </Button>
          ) : null}
          {headerActions}
        </div>
      </div>

      {expanded ? (
        <div className="min-w-0 space-y-2 p-2.5" data-sap-mcp-app-body="">
          {notice ? (
            <div className="rounded-md border border-border/70 bg-muted/40 px-2.5 py-1.5 text-2xs text-muted-foreground">
              {notice}
            </div>
          ) : null}

          {onFilterChange ? (
            <label className="relative flex min-w-0 items-center">
              <Search
                aria-hidden
                className="pointer-events-none absolute left-2 size-3 text-muted-foreground"
              />
              <input
                aria-label={filterPlaceholder}
                className="h-6 w-full rounded-md border border-border/70 bg-background pr-2 pl-6.5 text-2xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/60"
                data-slot="sap-mcp-app-filter-input"
                onChange={(e) => onFilterChange(e.target.value)}
                placeholder={filterPlaceholder}
                type="search"
                value={filterValue ?? ""}
              />
            </label>
          ) : null}

          {state === "loading" ? (
            <div className="flex items-center gap-2 py-2 text-2xs text-muted-foreground">
              <Loader2 aria-hidden className="size-3.5 animate-spin" />
              <span>Загрузка данных…</span>
            </div>
          ) : state === "error" ? (
            <div className="rounded-md border border-error/40 bg-error-surface px-2.5 py-2 text-2xs text-error-foreground">
              {errorMessage ?? "Не удалось загрузить данные виджета."}
            </div>
          ) : state === "empty" ? (
            <div className="py-1.5 text-2xs text-muted-foreground">{emptyMessage}</div>
          ) : (
            children
          )}
        </div>
      ) : null}
    </div>
  );
}
