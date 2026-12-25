import { DatabaseIcon } from "lucide-react";
import { SapBadge } from "../core/ui/SapBadge";
import { cn } from "../core/ui/cn";
import { normalizeCanonicalDatasetEnv } from "./utils";

export interface DataExplorerEnvBadgeProps {
  readonly env: string | null | undefined;
  readonly className?: string | undefined;
}

const TONE_CLASS = {
  dev: "bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)] border-transparent",
  test: "bg-[var(--sap-env-test-surface)] text-[var(--sap-env-test-fg)] border-transparent",
  prd: "bg-[var(--sap-env-prd-surface)] text-[var(--sap-env-prd-fg)] border-[var(--sap-env-prd)]/65",
  neutral: "bg-muted text-muted-foreground border-border/60",
} as const;

export function DataExplorerEnvBadge({ env, className }: DataExplorerEnvBadgeProps) {
  const normalized = normalizeCanonicalDatasetEnv(env);
  return (
    <SapBadge
      className={cn(
        "h-4.5 gap-1 whitespace-nowrap rounded-sm px-1.5 font-sans font-medium text-3xs leading-none tracking-tight",
        normalized.readOnlyData
          ? "border-[var(--sap-env-dev)]/55 bg-[var(--sap-env-dev-surface)] text-[var(--sap-env-dev-fg)]"
          : TONE_CLASS[normalized.tone],
        className,
      )}
      data-sap-env={normalized.tone === "neutral" ? undefined : normalized.tone}
      data-sap-env-readonly={normalized.readOnlyData ? "true" : undefined}
      data-slot="dataset-env-badge"
      variant="outline"
    >
      {normalized.readOnlyData ? <DatabaseIcon aria-hidden className="size-2.5 shrink-0" /> : null}
      <span className="sap-cap-trim leading-none">{normalized.label}</span>
    </SapBadge>
  );
}
