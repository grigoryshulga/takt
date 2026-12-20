import { ArrowUpRightIcon, ShieldCheckIcon, SparklesIcon } from "lucide-react";
import type { TargetProfile } from "../core/models";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcGateThreshold,
  SapAtcPriority,
} from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import {
  formatAtcDisplayEnv,
  formatAtcFindingLocation,
  formatAtcTargetLabel,
  sortAtcFindings,
  summarizeAtcFindings,
} from "./atcModel";

export interface AtcSummaryCardProps {
  readonly result: SapAtcCheckResult;
  readonly profile?: TargetProfile | undefined;
  readonly targetLabel?: string | undefined;
  readonly maxFindings?: number | undefined;
  readonly threshold?: SapAtcGateThreshold | undefined;
  readonly violatingFindings?: readonly SapAtcFinding[] | undefined;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onOpenAll?: (() => void) | undefined;
  readonly onOpenFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly onFixP1?: ((findings: readonly SapAtcFinding[]) => void) | undefined;
}

function priorityBadgeVariant(priority: SapAtcPriority): "error" | "warning" | "secondary" {
  if (priority === "P1") return "error";
  if (priority === "P2") return "warning";
  return "secondary";
}

function envTextClass(env: "DEV" | "TEST" | "PRD" | "PROD"): string {
  if (env === "PRD" || env === "PROD") return "text-error-foreground";
  if (env === "TEST") return "text-warning-foreground";
  return "text-success-foreground";
}

export function AtcSummaryCard({
  result,
  profile,
  targetLabel,
  maxFindings = 3,
  threshold,
  violatingFindings,
  busy = false,
  className,
  onOpenAll,
  onOpenFinding,
  onFixP1,
}: AtcSummaryCardProps) {
  const sorted = sortAtcFindings(result.findings);
  const summary = summarizeAtcFindings(sorted, result.summary);
  const resolvedTarget = targetLabel?.trim() || formatAtcTargetLabel(result.scope);
  const displayEnv = formatAtcDisplayEnv(result.env, profile);
  const topFindings = sorted.slice(0, maxFindings);
  const p1Findings = sorted.filter((item) => item.priority === "P1");
  const normalizedViolating =
    violatingFindings && violatingFindings.length > 0 ? sortAtcFindings(violatingFindings) : [];
  const thresholdFindings =
    threshold === "p2"
      ? sorted.filter((item) => item.priority === "P1" || item.priority === "P2")
      : threshold === "p3"
        ? sorted
        : [];
  const actionableFindings =
    normalizedViolating.length > 0
      ? normalizedViolating
      : thresholdFindings.length > 0
        ? thresholdFindings
        : p1Findings.length > 0
          ? p1Findings
          : sorted;
  const hasThresholdScope = normalizedViolating.length > 0 || thresholdFindings.length > 0;
  const fixButtonLabel =
    hasThresholdScope && threshold === "p2"
      ? `Исправить P1–P2 (${actionableFindings.length})`
      : hasThresholdScope && threshold === "p3"
        ? `Исправить P1–P3 (${actionableFindings.length})`
        : summary.p1 > 0
          ? `Исправить P1 (${summary.p1})`
          : `Исправить (${actionableFindings.length})`;

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-[var(--control-radius)] border border-border/70 bg-card text-card-foreground",
        className,
      )}
      data-slot="sap-atc-summary-card"
    >
      <div className="flex min-w-0 items-center justify-between gap-2 border-border/50 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-semibold text-foreground">ATC</span>
          <span aria-hidden className="shrink-0 text-muted-foreground/60">
            ·
          </span>
          <span className="min-w-0 truncate font-mono font-semibold text-foreground">
            {resolvedTarget}
          </span>
          <span
            className={cn(
              "shrink-0 font-sans font-medium text-3xs tracking-tight",
              envTextClass(displayEnv),
            )}
            data-slot="sap-atc-summary-env"
          >
            {displayEnv}
          </span>
        </div>

        <div
          className="flex shrink-0 items-center gap-2 font-mono text-2xs tabular-nums"
          data-slot="sap-atc-summary-counts"
        >
          <span
            className={cn(
              "font-semibold",
              summary.p1 > 0 ? "text-error-foreground" : "text-muted-foreground",
            )}
          >
            {summary.p1} <span className="font-normal opacity-85">P1</span>
          </span>
          <span
            className={cn(
              "font-semibold",
              summary.p2 > 0 ? "text-warning-foreground" : "text-muted-foreground",
            )}
          >
            {summary.p2} <span className="font-normal opacity-85">P2</span>
          </span>
          <span className="text-muted-foreground">
            {summary.p3} <span className="opacity-85">P3</span>
          </span>
        </div>
      </div>

      {topFindings.length > 0 ? (
        <ul
          className="flex flex-col divide-y divide-border/40 px-3 py-1"
          data-slot="sap-atc-summary-list"
        >
          {topFindings.map((finding) => {
            const location = formatAtcFindingLocation(finding);
            return (
              <li
                className="flex min-w-0 items-center gap-2 py-1.5 text-2xs"
                data-atc-priority={finding.priority}
                data-slot="sap-atc-summary-row"
                key={`${finding.priority}:${finding.objectType}:${finding.objectName}:${finding.line}:${finding.column}:${finding.checkTitle}:${finding.message}`}
              >
                <SapBadge
                  className="shrink-0 font-mono"
                  size="sm"
                  variant={priorityBadgeVariant(finding.priority)}
                >
                  {finding.priority}
                </SapBadge>
                {onOpenFinding ? (
                  <button
                    className="shrink-0 cursor-pointer font-mono font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => onOpenFinding(finding)}
                    type="button"
                  >
                    {location}
                  </button>
                ) : (
                  <span className="shrink-0 font-mono font-medium text-foreground">{location}</span>
                )}
                <span className="min-w-0 flex-1 truncate text-right text-muted-foreground">
                  {finding.message}
                </span>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="px-3 py-2.5 text-2xs text-success-foreground">
          Замечаний ATC не найдено.
        </div>
      )}

      {onOpenAll || (onFixP1 && actionableFindings.length > 0) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-border/50 border-t px-3 py-2">
          {onOpenAll ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-2xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-atc-summary-open-all"
              onClick={onOpenAll}
              type="button"
            >
              <span>{`Открыть все ${summary.total}`}</span>
              <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
            </button>
          ) : (
            <span />
          )}

          {onFixP1 && actionableFindings.length > 0 ? (
            <SapButton
              data-slot="sap-atc-summary-fix-p1"
              disabled={busy}
              onClick={() => onFixP1(actionableFindings)}
              pending={busy}
              pendingLabel="Отправка…"
              size="xs"
              variant="default"
            >
              <SparklesIcon aria-hidden className="size-3" />
              <span>{fixButtonLabel}</span>
            </SapButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
