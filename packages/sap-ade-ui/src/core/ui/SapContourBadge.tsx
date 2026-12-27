import { DatabaseIcon } from "lucide-react";
import { DEV_DATA_TOOLTIP, formatEnvLabel, SAND_TOOLTIP, type SapEnvironment } from "../models";
import { cn } from "./cn";
import { SapTooltip } from "./SapTooltip";

export const CONTOUR_BADGE_CLASSES: Readonly<Record<SapEnvironment, string>> = {
  DEV: "border-transparent bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]",
  DEV_DATA:
    "border-[var(--sap-env-dev)]/50 bg-[var(--sap-env-dev-surface)]/60 text-[var(--sap-env-dev-fg)]",
  SAND: "border-transparent bg-[var(--sap-env-sand-surface)] text-[var(--sap-env-sand-fg)]",
  TEST: "border-transparent bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)]",
  PRD: "border-transparent bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)]",
};

export interface SapContourBadgeProps {
  readonly env: SapEnvironment;
  readonly size?: "sm" | "md" | undefined;
  readonly tooltip?: string | false | undefined;
  readonly className?: string | undefined;
}

export function SapContourBadge({ env, size = "md", tooltip, className }: SapContourBadgeProps) {
  const isDevData = env === "DEV_DATA";
  const isSand = env === "SAND";
  const label = formatEnvLabel(env);
  const resolvedTooltip =
    tooltip === false
      ? undefined
      : (tooltip ?? (isDevData ? DEV_DATA_TOOLTIP : isSand ? SAND_TOOLTIP : undefined));

  const pill = (
    <span
      aria-label={isDevData ? DEV_DATA_TOOLTIP : isSand ? SAND_TOOLTIP : label}
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-sm border font-mono font-medium leading-none tracking-tight select-none",
        size === "sm" ? "h-4.5 gap-1 px-1.5 text-3xs" : "h-5 gap-1 px-1.5 text-2xs",
        CONTOUR_BADGE_CLASSES[env],
        className,
      )}
      data-readonly={isDevData ? "true" : undefined}
      data-sap-env={env.toLowerCase()}
      data-slot="sap-contour-badge"
    >
      {isDevData ? (
        <DatabaseIcon
          aria-hidden
          className={size === "sm" ? "size-2.5 shrink-0" : "size-3 shrink-0"}
        />
      ) : null}
      <span className="sap-cap-trim leading-none">{label}</span>
    </span>
  );

  return resolvedTooltip ? <SapTooltip label={resolvedTooltip}>{pill}</SapTooltip> : pill;
}
