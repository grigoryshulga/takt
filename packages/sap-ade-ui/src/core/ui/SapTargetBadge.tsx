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

const envAttrByTone: Readonly<Record<TargetTone, "dev" | "test" | "prd" | undefined>> = {
  danger: "prd",
  neutral: undefined,
  success: "dev",
  warning: "test",
};

const envBadgeClasses: Readonly<Record<TargetTone, string>> = {
  danger:
    "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)] border-[var(--sap-env-prd)]/70",
  neutral: "border-input bg-popover text-foreground dark:bg-input/32",
  success: "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)] border-transparent",
  warning: "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)] border-transparent",
};

const envDotClasses: Readonly<Record<TargetTone, string>> = {
  danger: "bg-[var(--sap-env-prd)]",
  neutral: "bg-muted-foreground/60",
  success: "bg-[var(--sap-env-dev)]",
  warning: "bg-[var(--sap-env-test)]",
};

export interface SapTargetBadgeProps {
  readonly profile: TargetProfile;
  readonly fullRoute?: boolean | undefined;
  readonly emphasizePrd?: boolean | undefined;
  readonly statusDotClassName?: string | undefined;
  readonly hideDot?: boolean | undefined;
  readonly className?: string | undefined;
}

export function SapTargetBadge({
  profile,
  fullRoute = false,
  emphasizePrd = false,
  statusDotClassName,
  hideDot = false,
  className,
}: SapTargetBadgeProps) {
  const tone: TargetTone = targetTone(`${profile.system} ${profile.label ?? ""}`);
  const envAttr = envAttrByTone[tone];
  const prd = tone === "danger";
  const showDot = !hideDot && (statusDotClassName !== undefined || envAttr !== undefined);
  const dotClass = statusDotClassName ?? envDotClasses[tone];
  return (
    <SapTooltip label={targetTitle(profile)}>
      <span
        className={cn("inline-flex max-w-full min-w-0 shrink-0", className)}
        data-sap-env={envAttr}
        data-slot="sap-target-badge"
      >
        <SapBadge
          className={cn(
            "h-4.5 gap-1.5 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tabular-nums tracking-tight",
            envBadgeClasses[tone],
            prd && emphasizePrd && "border-[var(--sap-env-prd)]",
          )}
          variant="outline"
        >
          {showDot ? (
            <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClass)} />
          ) : null}
          <span className="leading-none">
            {fullRoute ? targetTitle(profile) : targetLabel(profile)}
          </span>
        </SapBadge>
      </span>
    </SapTooltip>
  );
}
