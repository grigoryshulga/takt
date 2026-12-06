import { SapBadge } from "../core/ui/SapBadge";
import { useSapStore, selectPendingApprovalCount } from "../core/sapStore";

export interface SapBadgeIndicatorProps {
  readonly workspaceId: string | null;
  readonly size?: "dot" | "sm" | undefined;
  readonly count?: number | undefined;
}

export function SapBadgeIndicator({ workspaceId, size = "sm", count }: SapBadgeIndicatorProps) {
  const pending = useSapStore((state) =>
    count === undefined ? selectPendingApprovalCount(state, workspaceId) : count,
  );
  if (pending <= 0) return null;
  const label = `Ожидают подтверждения: ${pending}`;
  if (size === "dot") {
    return (
      <span
        aria-label={label}
        className="size-1.5 shrink-0 rounded-full bg-warning"
        role="status"
      />
    );
  }
  return (
    <span aria-label={label} role="status">
      <SapBadge size="sm" variant="warning">
        {pending > 99 ? "99+" : pending}
      </SapBadge>
    </span>
  );
}
