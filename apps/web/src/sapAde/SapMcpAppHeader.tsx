/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE MCP App header controls are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui/ui";
import {
  AlertTriangle,
  AppWindow,
  Check,
  ChevronDown,
  ChevronRight,
  CircleX,
  Database,
  Gauge,
  Loader2,
  Maximize2,
  Package,
  Shield,
  Table2,
  Truck,
} from "lucide-react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { T3SapHostProvider } from "~/sapAde/host/T3SapHostProvider";
import type { SapMcpAppKind } from "./sapMcpApps";
import type {
  SapMcpAppEnv,
  SapMcpAppHeaderTone,
  SapMcpAppStatusBadge,
  SapMcpAppStmsStageStatus,
  SapMcpAppSummary,
} from "./sapMcpAppSummary";
import { preloadSapPanelsChunk } from "./sapViewRightPanelBridge";

export interface SapMcpAppHeaderProps {
  readonly kind: SapMcpAppKind;
  readonly summary: SapMcpAppSummary;
  readonly expanded: boolean;
  readonly canFullscreen: boolean;
  readonly onToggle: () => void;
  readonly onFullscreen: () => void;
}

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

const STMS_BADGE_CLASSES: Readonly<Record<SapMcpAppStmsStageStatus, string>> = {
  ok: "border-transparent bg-success/12 text-success-foreground dark:bg-success/18",
  warning: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  error: "border-transparent bg-error-surface text-error-foreground",
  pending: "border-transparent bg-muted/70 text-muted-foreground",
};

const STMS_DOT_CLASSES: Readonly<Record<SapMcpAppStmsStageStatus, string>> = {
  ok: "bg-success",
  warning: "bg-[var(--sap-env-test)]",
  error: "bg-error",
  pending: "bg-muted-foreground/50",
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
    case "publish-batch":
      return <Package aria-hidden className={className} />;
    default:
      return <AppWindow aria-hidden className={className} />;
  }
}

function EnvPill({ env }: { readonly env: SapMcpAppEnv }) {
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

function StatusIndicator({ status }: { readonly status: SapMcpAppStatusBadge }) {
  switch (status.kind) {
    case "ready":
    case "faster":
      return (
        <span
          className="inline-flex shrink-0 items-center gap-1 font-medium text-xs text-success-foreground"
          data-slot="sap-mcp-app-status"
          data-status-kind={status.kind}
        >
          <Check aria-hidden className="size-3.5 shrink-0" />
          <span>{status.label}</span>
        </span>
      );
    case "error":
      return (
        <span
          className="inline-flex shrink-0 items-center gap-1 font-medium text-xs text-error-foreground"
          data-slot="sap-mcp-app-status"
          data-status-kind="error"
        >
          <CircleX aria-hidden className="size-3.5 shrink-0" />
          <span>{status.label}</span>
        </span>
      );
    case "warning":
      return (
        <span
          className="inline-flex shrink-0 items-center gap-1 font-medium text-xs text-warning-foreground"
          data-slot="sap-mcp-app-status"
          data-status-kind="warning"
        >
          <AlertTriangle aria-hidden className="size-3.5 shrink-0" />
          <span>{status.label}</span>
        </span>
      );
    case "loading":
      return (
        <span
          className="inline-flex shrink-0 items-center gap-1.5 font-medium text-xs text-info-foreground"
          data-slot="sap-mcp-app-status"
          data-status-kind="loading"
        >
          <Loader2
            aria-hidden
            className="size-3.5 shrink-0 animate-spin motion-reduce:animate-none"
          />
          <span>{status.label}</span>
        </span>
      );
    case "stms":
      return (
        <span
          className="inline-flex shrink-0 items-center gap-1"
          data-slot="sap-mcp-app-stms"
          data-status-kind="stms"
        >
          {status.stages.map((stage) => (
            <SapBadge
              key={stage.env}
              className={cn(
                "h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
                STMS_BADGE_CLASSES[stage.status],
              )}
              data-slot="sap-mcp-app-stms-stage"
              data-stms-env={stage.env}
              data-stms-status={stage.status}
              title={stage.tooltip}
              variant="outline"
            >
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", STMS_DOT_CLASSES[stage.status])}
              />
              {/* oxlint-disable-next-line shadcn/no-unknown-classes -- defined in packages/sap-ade-ui/src/styles/sap-ade.css */}
              <span className="sap-cap-trim leading-none">{stage.env}</span>
            </SapBadge>
          ))}
        </span>
      );
  }
}

export function SapMcpAppHeader({
  kind,
  summary,
  expanded,
  canFullscreen,
  onToggle,
  onFullscreen,
}: SapMcpAppHeaderProps) {
  const isLoading = summary.tone === "loading";

  const iconToneClass =
    summary.tone === "error"
      ? "text-error-foreground"
      : summary.tone === "warning"
        ? "text-warning-foreground"
        : "text-muted-foreground";

  const headerBgClass =
    summary.tone === "error"
      ? "bg-error-surface"
      : summary.tone === "warning"
        ? "bg-warning-surface"
        : "bg-transparent hover:bg-muted/40";

  const expandedDividerClass =
    summary.tone === "error"
      ? "border-b border-b-error/30"
      : summary.tone === "warning"
        ? "border-b border-b-warning/30"
        : "border-b border-border/70";

  return (
    <T3SapHostProvider reuseIfPresent>
      <div
        className={cn(
          "relative flex h-9 items-center gap-1 px-2.5 transition-colors select-none",
          headerBgClass,
          expanded && expandedDividerClass,
        )}
        data-sap-mcp-app-header=""
        data-sap-mcp-app-tone={summary.tone}
      >
        <button
          aria-expanded={expanded}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-mcp-app-toggle"
          onClick={onToggle}
          onFocus={preloadSapPanelsChunk}
          onMouseEnter={preloadSapPanelsChunk}
          type="button"
        >
          <span className="flex min-w-0 items-center gap-1.5">
            {expanded ? (
              <ChevronDown aria-hidden className={cn("size-3.5 shrink-0", iconToneClass)} />
            ) : (
              <ChevronRight aria-hidden className={cn("size-3.5 shrink-0", iconToneClass)} />
            )}
            <KindIcon className={cn("size-3.5 shrink-0", iconToneClass)} kind={kind} />
            <span className="truncate font-medium text-xs text-foreground">{summary.title}</span>
            {summary.subtitle ? (
              <span className="shrink-0 truncate text-xs text-muted-foreground tabular-nums">
                {summary.subtitle}
              </span>
            ) : null}
            {summary.showEnvBadge && summary.env ? <EnvPill env={summary.env} /> : null}
          </span>

          <span className="flex shrink-0 items-center gap-1.5">
            <StatusIndicator status={summary.status} />
          </span>
        </button>

        {canFullscreen && !isLoading ? (
          <Button
            aria-label="На весь экран"
            data-slot="sap-mcp-app-fullscreen"
            onClick={(event) => {
              event.stopPropagation();
              onFullscreen();
            }}
            size="icon-xs"
            type="button"
            variant="ghost-muted"
          >
            <Maximize2 aria-hidden className="size-3.5" />
          </Button>
        ) : null}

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
    </T3SapHostProvider>
  );
}
