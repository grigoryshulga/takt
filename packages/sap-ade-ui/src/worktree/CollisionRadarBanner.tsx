import { TriangleAlertIcon } from "lucide-react";
import type { Collision } from "../core/models";
import { SapAlert } from "../core/ui/SapAlert";
import { collisionEntries } from "./worktreeHelpers";

export interface CollisionRadarBannerProps {
  readonly collisions: readonly Collision[];
}

export function CollisionRadarBanner({ collisions }: CollisionRadarBannerProps) {
  const entries = collisionEntries(collisions);
  if (entries.length === 0) return null;
  return (
    <SapAlert
      className="mx-2 mt-2"
      title={
        <span className="flex items-center gap-1.5">
          <TriangleAlertIcon aria-hidden className="size-3.5" />
          Пересечение с другим worktree
        </span>
      }
      tone="warning"
    >
      <ul className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <li className="break-words font-mono text-2xs" key={entry.key}>
            {entry.text}
          </li>
        ))}
      </ul>
    </SapAlert>
  );
}
