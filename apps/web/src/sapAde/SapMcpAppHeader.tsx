/* oxlint-disable t3code/no-untranslated-copy -- Russian SAP ADE MCP App header controls are domain copy outside T3Code's English i18n catalog */
import { SapBadge } from "@sap-ade/ui";
import {
  AlertTriangle,
  AppWindow,
  Check,
  ChevronDown,
  ChevronRight,
  CircleX,
  Gauge,
  Loader2,
  Maximize2,
  Package,
  Shield,
  Table2,
  Truck,
} from "lucide-react";

import { cn } from "~/lib/utils";
import type { SapMcpAppKind } from "./sapMcpApps";
import type {
  SapMcpAppEnv,
  SapMcpAppHeaderTone,
  SapMcpAppStatusBadge,
  SapMcpAppStmsStageStatus,
  SapMcpAppSummary,
} from "./sapMcpAppSummary";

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
  TEST: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-[var(--sap-env-prd)]/50 bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

const ENV_DOT_CLASSES: Readonly<Record<SapMcpAppEnv, string>> = {
  DEV: "bg-[var(--sap-env-dev)]",
  TEST: "bg-[var(--sap-env-test)]",
  PRD: "bg-[var(--sap-env-prd)]",
};

const STMS_BADGE_CLASSES: Readonly<Record<SapMcpAppStmsStageStatus, string>> = {
  ok: "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  warning: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  error: "border-transparent bg-[var(--error-surface)] text-[var(--error-foreground)]",
  pending: "border-transparent bg-muted/70 text-muted-foreground",
};

const STMS_DOT_CLASSES: Readonly<Record<SapMcpAppStmsStageStatus, string>> = {
  ok: "bg-[var(--sap-env-dev)]",
  warning: "bg-[var(--sap-env-test)]",
  error: "bg-[var(--error)]",
  pending: "bg-muted-foreground/50",
};

export function getSapMcpAppOuterBorderColor(tone: SapMcpAppHeaderTone): string | undefined {
  if (tone === "error") return "color-mix(in srgb, var(--error) 35%, var(--border))";
  if (tone === "warning") return "color-mix(in srgb, var(--warning) 35%, var(--border))";
  return undefined;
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
  return (
    <SapBadge
      className={cn(
        "h-4.5 shrink-0 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
        ENV_BADGE_CLASSES[env],
      )}
      data-sap-env={env.toLowerCase()}
      data-slot="sap-mcp-app-env-badge"
      variant="outline"
    >
      <span
        aria-hidden
        className={cn("size-1.5 shrink-0 rounded-full", ENV_DOT_CLASSES[env])}
        data-slot="sap-mcp-app-env-dot"
      />
      <span className="leading-none">{env}</span>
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
          <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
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
              <span className="leading-none">{stage.env}</span>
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

  const dividerColor =
    summary.tone === "error"
      ? "color-mix(in srgb, var(--error) 28%, var(--border))"
      : summary.tone === "warning"
        ? "color-mix(in srgb, var(--warning) 28%, var(--border))"
        : undefined;

  return (
    <div
      className={cn(
        "relative flex h-9 items-center gap-1 px-2.5 transition-colors select-none",
        headerBgClass,
        expanded && "border-b border-border/70",
      )}
      data-sap-mcp-app-header=""
      data-sap-mcp-app-tone={summary.tone}
      style={expanded && dividerColor ? { borderBottomColor: dividerColor } : undefined}
    >
      <button
        aria-expanded={expanded}
        className="flex h-full min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        data-slot="sap-mcp-app-toggle"
        onClick={onToggle}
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
        <button
          aria-label="На весь экран"
          className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-mcp-app-fullscreen"
          onClick={(event) => {
            event.stopPropagation();
            onFullscreen();
          }}
          type="button"
        >
          <Maximize2 aria-hidden className="size-3.5" />
        </button>
      ) : null}

      {isLoading ? (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-border/60"
          data-slot="sap-mcp-app-loading-bar"
        >
          <span
            className="block h-full"
            style={{
              width: "40%",
              background: "var(--info, var(--sap-env-dev))",
              animation:
                "sap-card-progress-indeterminate 1.4s cubic-bezier(0.4, 0, 0.2, 1) infinite",
            }}
          />
        </span>
      ) : null}
    </div>
  );
}
