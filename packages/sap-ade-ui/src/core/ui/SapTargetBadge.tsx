import {
  targetLabel,
  targetTitle,
  targetTone,
  type TargetProfile,
  type TargetTone,
} from "../models";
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
      <span className={className}>
        <SapBadge className={prd && emphasizePrd ? "border-error/40" : undefined} variant={variant}>
          {prd && emphasizePrd ? (
            <span aria-hidden className="size-1.5 rounded-full bg-error" />
          ) : null}
          <span className="truncate">
            {fullRoute ? targetTitle(profile) : targetLabel(profile)}
          </span>
        </SapBadge>
      </span>
    </SapTooltip>
  );
}
