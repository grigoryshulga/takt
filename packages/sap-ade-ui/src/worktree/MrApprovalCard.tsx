import { LoaderCircleIcon, PackageIcon } from "lucide-react";
import type { ReactNode } from "react";
import type { DiffStats, PlanState, TargetProfile } from "../core/models";
import { operationName, planOutcomes } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapCard } from "../core/ui/SapCard";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";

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
    <span className="inline-flex shrink-0 items-center gap-1.5 font-mono text-2xs tabular-nums">
      <span className="text-success-foreground">+{stats.added}</span>
      <span className="text-error-foreground">-{stats.deleted}</span>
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
  const showPlanNameHint = Boolean(description && planName);

  return (
    <SapCard
      className={`relative overflow-hidden bg-card/60 dark:bg-card ${
        cardTone === "default" ? "border-border/60" : ""
      } ${submitting ? "border-primary/40" : ""}`}
      padding="sm"
      tone={cardTone}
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

      <div className="flex min-w-0 items-start justify-between gap-2">
        <span className="min-w-0 truncate font-semibold text-foreground text-xs leading-5">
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
        <p className="mt-0.5 break-words text-muted-foreground text-xs leading-4.5">
          {subtitleText}
        </p>
      ) : null}
      {showPlanNameHint && planName ? (
        <p className="mt-0.5 truncate text-2xs text-muted-foreground/80">
          {operationName(planName)}
        </p>
      ) : null}

      {hasStats || hasTransport ? (
        <div className="mt-1.5 flex min-w-0 flex-wrap items-center justify-between gap-1.5">
          <div className="flex min-w-0 items-center gap-1.5">
            <DiffStatsInline stats={stats} />
          </div>
          {transportChip?.number ? (
            clickableTransport ? (
              <SapTooltip label={`Открыть запрос ${transportChip.number}`}>
                <button
                  className="inline-flex h-5 shrink-0 cursor-pointer items-center gap-1 rounded border border-border/60 bg-muted/50 px-1.5 font-mono text-2xs text-foreground transition-colors outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={transportChip.onOpen}
                  type="button"
                >
                  <PackageIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />
                  <span>{transportChip.number}</span>
                </button>
              </SapTooltip>
            ) : (
              <SapBadge className="font-mono" size="sm" variant="outline">
                {transportChip.number}
              </SapBadge>
            )
          ) : null}
        </div>
      ) : null}

      {submitting ? (
        <div className="mt-2 flex items-center gap-1.5 rounded-md border border-border/50 bg-muted/30 px-2 py-1.5 text-2xs">
          <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 animate-spin text-primary" />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium text-foreground">{submitting.label}</div>
            {submitting.detail ? (
              <div className="truncate text-muted-foreground">{submitting.detail}</div>
            ) : null}
          </div>
          {submitting.pct !== undefined ? (
            <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
              {Math.round(submitting.pct)}%
            </span>
          ) : null}
        </div>
      ) : null}

      {orphaned ? (
        <p className="mt-1.5 text-2xs text-warning-foreground">
          Исходное worktree удалено
          {orphanedWorkspaceId ? `: ${orphanedWorkspaceId}` : ""}
        </p>
      ) : null}
      {orphaned && !routeProven ? (
        <SapAlert className="mt-1.5" tone="warning">
          Выберите исходный профиль SAP для подтверждения шлюза.
        </SapAlert>
      ) : null}
      {meta?.length ? <SapKeyValue className="mt-1.5" dense items={meta} /> : null}
      {children ? <div className="mt-2 flex flex-col gap-1.5">{children}</div> : null}
      {footer ? <div className="mt-1.5">{footer}</div> : null}
      {actions ? (
        <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-border/50 border-t pt-2">
          {actions}
        </div>
      ) : null}
    </SapCard>
  );
}
