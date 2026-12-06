import { TriangleAlertIcon } from "lucide-react";
import type { Collision } from "../core/models";
import { collisionEntries } from "./worktreeHelpers";

export interface CollisionRadarBannerProps {
  readonly collisions: readonly Collision[];
}

export function CollisionRadarBanner({ collisions }: CollisionRadarBannerProps) {
  const entries = collisionEntries(collisions);
  if (entries.length === 0) return null;
  return (
    <div
      className="flex shrink-0 flex-col gap-1 border-warning/25 border-b bg-warning-surface px-3 py-1.5 text-2xs text-warning-foreground"
      role="alert"
    >
      <div className="flex min-w-0 items-center gap-1.5 font-medium">
        <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="truncate">Пересечение с другим worktree</span>
      </div>
      <ul className="flex flex-col gap-0.5 pl-5">
        {entries.map((entry) => (
          <li className="break-words font-mono text-2xs opacity-90" key={entry.key}>
            {entry.text}
          </li>
        ))}
      </ul>
    </div>
  );
}
