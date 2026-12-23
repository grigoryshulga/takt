import { cn } from "../core/ui/cn";
import { SapBadge } from "../core/ui/SapBadge";
import { useSapStore, selectPendingApprovalCount } from "../core/sapStore";
import { useOptionalSapHost } from "../host/SapHostContext";

export type SapBadgeTone = "neutral" | "warning" | "danger" | "success";

const badgeVariant = {
  danger: "error",
  neutral: "outline",
  success: "success",
  warning: "warning",
} as const;

const dotClass = {
  danger: "bg-error",
  neutral: "bg-muted-foreground",
  success: "bg-success",
  warning: "bg-warning",
} as const;

export interface SapBadgeIndicatorProps {
  readonly environmentId?: string | null | undefined;
  readonly workspaceId?: string | null | undefined;
  readonly size?: "dot" | "sm" | undefined;
  readonly count?: number | undefined;
  readonly tone?: SapBadgeTone | undefined;
  readonly className?: string | undefined;
}

export function SapBadgeIndicator({
  environmentId,
  workspaceId,
  size = "sm",
  count,
  tone = "warning",
  className,
}: SapBadgeIndicatorProps) {
  const host = useOptionalSapHost();
  const resolvedEnvironmentId = environmentId ?? host?.environment.environmentId ?? undefined;
  const pending = useSapStore((state) =>
    count === undefined
      ? selectPendingApprovalCount(
          state,
          workspaceId ?? null,
          resolvedEnvironmentId ? { environmentId: resolvedEnvironmentId } : undefined,
        )
      : count,
  );
  if (pending <= 0) return null;
  const label = `Ожидают публикации: ${pending}`;
  if (size === "dot") {
    return (
      <span
        aria-label={label}
        className={cn("size-1.5 shrink-0 rounded-full", dotClass[tone], className)}
        role="status"
      />
    );
  }
  return (
    <span aria-label={label} className={className} role="status">
      <SapBadge size="sm" variant={badgeVariant[tone]}>
        {pending > 99 ? "99+" : pending}
      </SapBadge>
    </span>
  );
}
