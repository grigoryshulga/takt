import {
  targetLabel,
  targetTitle,
  targetTone,
  type TargetProfile,
  type TargetTone,
} from "../models";
import { cn } from "./cn";
import { SapBadge } from "./SapBadge";
import { SapTooltip } from "./SapTooltip";

const toneVariant = {
  danger: "error",
  neutral: "outline",
  success: "success",
  warning: "warning",
} as const;

export interface SapTargetBadgeProps {
  readonly profile: TargetProfile;
  readonly fullRoute?: boolean | undefined;
  readonly emphasizePrd?: boolean | undefined;
  readonly className?: string | undefined;
}

export function SapTargetBadge({
  profile,
  fullRoute = false,
  emphasizePrd = false,
  className,
}: SapTargetBadgeProps) {
  const tone: TargetTone = targetTone(`${profile.system} ${profile.label ?? ""}`);
  const variant = toneVariant[tone];
  const prd = tone === "danger";
  return (
    <SapTooltip label={targetTitle(profile)}>
      <span className={cn("inline-flex max-w-full min-w-0", className)}>
        <SapBadge
          className={cn("font-mono tabular-nums", prd && emphasizePrd && "border-error/40")}
          variant={variant}
        >
          {prd && emphasizePrd ? (
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-error" />
          ) : null}
          <span className="truncate">
            {fullRoute ? targetTitle(profile) : targetLabel(profile)}
          </span>
        </SapBadge>
      </span>
    </SapTooltip>
  );
}
