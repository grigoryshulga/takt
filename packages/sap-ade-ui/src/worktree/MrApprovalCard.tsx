import type { ReactNode } from "react";
import type { DiffStats, PlanState, TargetProfile } from "../core/models";
import { planOutcomes } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapCard } from "../core/ui/SapCard";
import { SapKeyValue } from "../core/ui/SapKeyValue";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { operationName } from "../core/models";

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

export interface MrApprovalCardProps {
  readonly title: string;
  readonly description?: string | undefined;
  readonly planName?: string | undefined;
  readonly state?: PlanState | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly showTarget?: boolean | undefined;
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
    <span className="flex shrink-0 items-center gap-1 text-xs">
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
  orphaned = false,
  routeProven = false,
  orphanedWorkspaceId,
  meta,
  stats,
  footer,
  actions,
  children,
}: MrApprovalCardProps) {
  const variant: BadgeVariant | undefined = state
    ? stateVariant[planOutcomes[state].tone]
    : undefined;
  return (
    <SapCard padding="sm" tone={state ? toneOf(state) : "default"}>
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex min-w-0 flex-wrap items-center gap-1">
            <span className="truncate font-semibold text-sm">{title}</span>
            {state ? (
              <SapBadge size="sm" variant={variant}>
                {planOutcomes[state].label}
              </SapBadge>
            ) : null}
          </div>
          {planName ? (
            <p className="mt-0.5 truncate text-2xs text-muted-foreground">
              {operationName(planName)}
            </p>
          ) : null}
          {description ? <p className="mt-1 text-muted-foreground text-xs">{description}</p> : null}
        </div>
        <DiffStatsInline stats={stats} />
      </div>
      {showTarget && profile ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-1">
          <SapTargetBadge emphasizePrd profile={profile} />
        </div>
      ) : null}
      {orphaned ? (
        <p className="mt-1 text-2xs text-warning-foreground">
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
        <div className="mt-2 flex flex-wrap items-center justify-end gap-1">{actions}</div>
      ) : null}
    </SapCard>
  );
}
