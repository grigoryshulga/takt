import { SapBadge } from "../core/ui/SapBadge";
import { useSapStore, selectPendingApprovalCount } from "../core/sapStore";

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
  readonly workspaceId?: string | null | undefined;
  readonly size?: "dot" | "sm" | undefined;
  readonly count?: number | undefined;
  readonly tone?: SapBadgeTone | undefined;
}

export function SapBadgeIndicator({
  workspaceId,
  size = "sm",
  count,
  tone = "warning",
}: SapBadgeIndicatorProps) {
  const pending = useSapStore((state) =>
    count === undefined ? selectPendingApprovalCount(state, workspaceId ?? null) : count,
  );
  if (pending <= 0) return null;
  const label = `Ожидают подтверждения: ${pending}`;
  if (size === "dot") {
    return (
      <span
        aria-label={label}
        className={`size-1.5 shrink-0 rounded-full ${dotClass[tone]}`}
        role="status"
      />
    );
  }
  return (
    <span aria-label={label} role="status">
      <SapBadge size="sm" variant={badgeVariant[tone]}>
        {pending > 99 ? "99+" : pending}
      </SapBadge>
    </span>
  );
}
