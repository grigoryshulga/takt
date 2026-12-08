import { LoaderCircleIcon, PackageIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { DiffStats, PlanState, TargetProfile } from "../core/models";
import { operationName, planOutcomes } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

const stateVariant = {
  accent: "outline",
  danger: "error",
  neutral: "outline",
  success: "success",
  warning: "warning",
} as const;

type BadgeVariant = (typeof stateVariant)[keyof typeof stateVariant];

const toneOf = (state: PlanState): "default" | "danger" | "warning" => {
  const tone = planOutcomes[state].tone;
  if (tone === "danger") return "danger";
  if (tone === "warning") return "warning";
  return "default";
};

export interface ApprovalMetaItem {
  readonly label: string;
  readonly value: ReactNode;
  readonly mono?: boolean | undefined;
}

export interface ApprovalTransportChip {
  readonly number: string;
  readonly onOpen?: (() => void) | undefined;
}

export interface ApprovalSubmittingState {
  readonly label: string;
  readonly detail?: string | undefined;
  readonly pct?: number | undefined;
}

export interface MrApprovalCardProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly planName?: string | undefined;
  readonly state?: PlanState | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly showTarget?: boolean | undefined;
  readonly danger?: boolean | undefined;
  readonly age?: string | undefined;
  readonly transportChip?: ApprovalTransportChip | undefined;
  readonly submitting?: ApprovalSubmittingState | undefined;
  readonly orphaned?: boolean | undefined;
  readonly routeProven?: boolean | undefined;
  readonly orphanedWorkspaceId?: string | undefined;
  readonly meta?: readonly ApprovalMetaItem[] | undefined;
  readonly stats?: DiffStats | undefined;
  readonly footer?: ReactNode;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
}

export function DiffStatsInline({ stats }: { readonly stats?: DiffStats | undefined }) {
  if (!stats || (stats.added === 0 && stats.deleted === 0)) return null;
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-muted/40 px-2 py-1 font-mono text-xs tabular-nums">
      <span className="font-medium text-emerald-600 dark:text-emerald-400">+{stats.added}</span>
      <span className="font-medium text-rose-600 dark:text-rose-400">-{stats.deleted}</span>
    </span>
  );
}

export function MrApprovalCard({
  title,
  description,
  planName,
  state,
  profile,
  showTarget = false,
  danger = false,
  age,
  transportChip,
  submitting,
  orphaned = false,
  routeProven = false,
  orphanedWorkspaceId,
  meta,
  stats,
  footer,
  actions,
  children,
}: MrApprovalCardProps) {
  const showStateBadge = Boolean(state && state !== "pending");
  const variant: BadgeVariant | undefined = state
    ? stateVariant[planOutcomes[state].tone]
    : undefined;
  const cardTone: "default" | "danger" | "warning" = danger
    ? "danger"
    : orphaned
      ? routeProven
        ? "warning"
        : "danger"
      : state
        ? toneOf(state)
        : "default";

  const hasStats = Boolean(stats && (stats.added > 0 || stats.deleted > 0));
  const hasTransport = Boolean(transportChip?.number);
  const clickableTransport = Boolean(
    transportChip?.number && transportChip.number !== "$TMP" && transportChip.onOpen,
  );
  const subtitleText = description || (planName ? operationName(planName) : "");
  const compactMetaPill = meta?.length === 1 ? meta[0] : undefined;
  const multiRowMeta = meta && meta.length > 1 ? meta : undefined;
  const hasPillRow = hasStats || hasTransport || Boolean(compactMetaPill);

  return (
    <div
      className={cn(
        "relative min-w-0 overflow-hidden rounded-2xl border border-border/60 bg-card/85 p-4 text-card-foreground shadow-xs transition-colors hover:border-border/80 dark:bg-card",
        cardTone === "danger" && "border-error/36 border-l-2 border-l-error/70",
        cardTone === "warning" && "border-warning/36 border-l-2 border-l-warning/70",
        submitting && "border-primary/40",
      )}
      data-slot="sap-card"
      data-tone={cardTone}
    >
      {submitting ? (
        <div className="sap-progress-track absolute top-0 right-0 left-0 h-0.5 bg-muted/60">
          <div
            className="sap-progress-fill h-full bg-primary transition-[width] duration-150"
            style={{
              width: `${Math.max(8, Math.min(100, Math.round(submitting.pct ?? 35)))}%`,
            }}
          />
        </div>
      ) : null}

      <div className="flex min-w-0 items-start justify-between gap-3">
        <span className="min-w-0 font-semibold text-foreground text-sm leading-snug tracking-tight">
          {title}
        </span>
        {showTarget || showStateBadge || age ? (
          <div className="flex shrink-0 items-center gap-1.5">
            {showTarget && profile ? <SapTargetBadge emphasizePrd profile={profile} /> : null}
            {showStateBadge && state ? (
              <SapBadge size="sm" variant={variant}>
                {planOutcomes[state].label}
              </SapBadge>
            ) : null}
            {age ? (
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">{age}</span>
            ) : null}
          </div>
        ) : null}
      </div>

      {subtitleText ? (
        <p className="mt-1.5 break-words text-muted-foreground text-xs leading-relaxed">
          {subtitleText}
        </p>
      ) : null}

      {hasPillRow ? (
        <div className="mt-3 flex min-w-0 flex-wrap items-center gap-2">
          {transportChip?.number ? (
            clickableTransport ? (
              <SapTooltip label={`Открыть запрос ${transportChip.number}`}>
                <button
                  className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1 font-mono text-foreground text-xs transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={transportChip.onOpen}
                  type="button"
                >
                  <PackageIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                  <span>{transportChip.number}</span>
                </button>
              </SapTooltip>
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-border/60 bg-muted/40 px-2.5 py-1 font-mono text-foreground text-xs">
                <PackageIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                <span>{transportChip.number}</span>
              </span>
            )
          ) : null}
          <DiffStatsInline stats={stats} />
          {compactMetaPill ? (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-border/50 bg-muted/35 px-2.5 py-1 text-xs">
              <span className="shrink-0 text-muted-foreground">{compactMetaPill.label}:</span>
              <span
                className={cn(
                  "min-w-0 truncate text-foreground",
                  compactMetaPill.mono ? "font-mono" : "font-medium",
                )}
              >
                {compactMetaPill.value}
              </span>
            </span>
          ) : null}
        </div>
      ) : null}

      {submitting ? (
        <div className="mt-3 flex items-center gap-2.5 rounded-xl border border-primary/25 bg-primary/5 px-3 py-2.5 text-xs">
          <LoaderCircleIcon aria-hidden className="size-4 shrink-0 animate-spin text-primary" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-foreground">{submitting.label}</div>
            {submitting.detail ? (
              <div className="truncate text-2xs text-muted-foreground">{submitting.detail}</div>
            ) : null}
          </div>
          {submitting.pct !== undefined ? (
            <span className="shrink-0 font-mono text-muted-foreground text-xs tabular-nums">
              {Math.round(submitting.pct)}%
            </span>
          ) : null}
        </div>
      ) : null}

      {orphaned ? (
        <p className="mt-2.5 text-2xs text-warning-foreground">
          Исходное worktree удалено
          {orphanedWorkspaceId ? `: ${orphanedWorkspaceId}` : ""}
        </p>
      ) : null}
      {orphaned && !routeProven ? (
        <SapAlert className="mt-2.5" tone="warning">
          Выберите исходный профиль SAP для подтверждения шлюза.
        </SapAlert>
      ) : null}
      {multiRowMeta ? <SapKeyValue className="mt-2.5" items={multiRowMeta} /> : null}
      {children ? <div className="mt-3 flex flex-col gap-2">{children}</div> : null}
      {footer ? <div className="mt-2.5">{footer}</div> : null}
      {actions ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-border/50 border-t pt-3">
          {actions}
        </div>
      ) : null}
    </div>
  );
}
