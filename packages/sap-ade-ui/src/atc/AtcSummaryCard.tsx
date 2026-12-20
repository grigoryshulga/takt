import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  LoaderCircleIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SparklesIcon,
} from "lucide-react";
import { useState } from "react";
import type { TargetProfile } from "../core/models";
import type {
  SapAtcCheckResult,
  SapAtcFinding,
  SapAtcPriority,
  SapPostAtcResult,
} from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapLiveStatus } from "../core/ui/SapLiveStatus";
import { cn } from "../core/ui/cn";
import {
  formatAtcDisplayEnv,
  formatAtcFindingLocation,
  formatAtcTargetLabel,
  formatPostAtcBelowThresholdHint,
  formatPostAtcErrorMessage,
  isPostAtcSkippedWithoutTargets,
  normalizePostAtcSummary,
  postAtcToCheckResult,
  resolvePostAtcTargetLabel,
  selectPostAtcActionableFindings,
  sortAtcFindings,
  summarizeAtcFindings,
} from "./atcModel";

export interface AtcSummaryCardProps {
  readonly result?: SapAtcCheckResult | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly targetLabel?: string | undefined;
  readonly maxFindings?: number | undefined;
  readonly className?: string | undefined;
  readonly onOpenAll?: (() => void) | undefined;
  readonly onOpenFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly postAtc?: SapPostAtcResult | undefined;
  readonly retrying?: boolean | undefined;
  readonly onRetry?: (() => void) | undefined;
  readonly onFixWithAgent?: ((findings: readonly SapAtcFinding[]) => void) | undefined;
  readonly fixBusy?: boolean | undefined;
  readonly showEmpty?: boolean | undefined;
}

const EMPTY_RESULT: SapAtcCheckResult = {
  summary: { p1: 0, p2: 0, p3: 0, total: 0 },
  variant: "DEFAULT",
  scope: { kind: "object" },
  env: "DEV",
  findings: [],
};

function priorityBadgeVariant(priority: SapAtcPriority): "error" | "warning" | "secondary" {
  if (priority === "P1") return "error";
  if (priority === "P2") return "warning";
  return "secondary";
}

function envTextClass(env: "DEV" | "TEST" | "PRD"): string {
  if (env === "PRD") return "text-error-foreground";
  if (env === "TEST") return "text-warning-foreground";
  return "text-success-foreground";
}

function formatCountLabel(count: number, priority: SapAtcPriority): string {
  return `${count} ${priority}`;
}

export function AtcSummaryCard({
  result,
  profile,
  targetLabel,
  maxFindings = 3,
  className,
  onOpenAll,
  onOpenFinding,
  postAtc,
  retrying = false,
  onRetry,
  onFixWithAgent,
  fixBusy = false,
  showEmpty = false,
}: AtcSummaryCardProps) {
  const [inlineExpanded, setInlineExpanded] = useState(false);
  const effectiveResult = result ?? (postAtc ? postAtcToCheckResult(postAtc) : EMPTY_RESULT);
  const sorted = sortAtcFindings(effectiveResult.findings);
  const summary = postAtc
    ? summarizeAtcFindings(sorted, postAtc.summary)
    : summarizeAtcFindings(sorted, effectiveResult.summary);
  const resolvedTarget = postAtc
    ? resolvePostAtcTargetLabel(postAtc)
    : targetLabel?.trim() || formatAtcTargetLabel(effectiveResult.scope);
  const displayEnv = formatAtcDisplayEnv(postAtc?.env ?? effectiveResult.env, profile);

  const status = postAtc?.status;
  if (postAtc && isPostAtcSkippedWithoutTargets(postAtc)) return null;
  const isQuietEmpty = postAtc ? status === "skipped" : showEmpty;
  const isPending = status === "pending" || status === "running";
  const isError = status === "error";
  const isActionRequired = status === "action_required";
  const isWarning = status === "warning";
  const isPassed = status === "passed";
  const showCounters = !isQuietEmpty && !isPending && !isError;
  const showRetry =
    isQuietEmpty ||
    (Boolean(onRetry) && (isPassed || isWarning || isActionRequired || isError || !postAtc));
  const retryLabel = isQuietEmpty || !postAtc ? "Проверить ATC" : "Повторить ATC";
  const retryVariant = isQuietEmpty || !postAtc ? "outline" : "ghost";
  const countersNeutral = !(isWarning || isActionRequired);
  const postAtcSummary = postAtc ? normalizePostAtcSummary(postAtc.summary) : summary;
  const displayFindings =
    isWarning || isActionRequired || (!postAtc && sorted.length > 0) ? sorted : [];
  const visibleFindings = inlineExpanded ? displayFindings : displayFindings.slice(0, maxFindings);
  const totalForAll = postAtc
    ? Math.max(postAtc.summary?.total ?? 0, displayFindings.length)
    : summary.total;
  const actionFindings = postAtc ? selectPostAtcActionableFindings(postAtc) : sorted;
  const fixCount = postAtc
    ? Math.max(0, Math.trunc(postAtc.violatingCount ?? 0)) || actionFindings.length
    : actionFindings.length;
  const fixLabel = fixCount === 1 ? "Исправить с агентом" : `Исправить с агентом (${fixCount})`;
  const canFix = Boolean(onFixWithAgent) && fixCount > 0 && (isWarning || isActionRequired);
  const hasInlineOverflow = displayFindings.length > maxFindings;
  const canOpenAll = postAtc
    ? (isWarning || isActionRequired) && (onOpenAll ? totalForAll > 0 : hasInlineOverflow)
    : Boolean(onOpenAll) && totalForAll > 0;

  const statusHeading = (() => {
    if (!postAtc) {
      return {
        icon: <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
        text: "ATC",
        toneClass: "text-foreground",
      };
    }
    switch (postAtc.status) {
      case "pending":
      case "running":
        return {
          icon: (
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 sap-spinner text-muted-foreground"
            />
          ),
          text: "Проверяем ATC после публикации…",
          toneClass: "font-medium text-muted-foreground",
        };
      case "passed":
        return {
          icon: (
            <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          ),
          text: "ATC пройдена",
          toneClass: "text-success-foreground",
        };
      case "warning":
        return {
          icon: (
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          ),
          text: "ATC: есть замечания",
          toneClass: "text-warning-foreground",
        };
      case "action_required":
        return {
          icon: <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />,
          text: "Требует исправления ATC",
          toneClass: "font-medium text-error-foreground",
        };
      case "error":
        return {
          icon: (
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          ),
          text: "Не удалось выполнить ATC после публикации",
          toneClass: "text-warning-foreground",
        };
      case "skipped":
      default:
        return {
          icon: <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
          text: "ATC не запускалась",
          toneClass: "text-muted-foreground",
        };
    }
  })();
  const errorInfo = isError && postAtc ? formatPostAtcErrorMessage(postAtc) : null;
  const belowThresholdHint =
    isPassed && postAtc ? formatPostAtcBelowThresholdHint(postAtc) : undefined;
  const liveMessage = isQuietEmpty
    ? "ATC не запускалась"
    : isPending
      ? "Проверяем ATC после публикации…"
      : isPassed
        ? "ATC пройдена"
        : isWarning
          ? "ATC: есть замечания"
          : isActionRequired
            ? "Требует исправления ATC"
            : isError
              ? `Не удалось выполнить ATC после публикации${errorInfo ? `: ${errorInfo.reason}` : ""}`
              : "";

  if (isQuietEmpty) {
    return (
      <div
        className={cn("flex min-w-0 flex-wrap items-center justify-between gap-2", className)}
        data-slot="sap-atc-summary-empty"
      >
        <SapLiveStatus message={liveMessage} />
        <span className="text-muted-foreground text-xs">ATC не запускалась</span>
        {showRetry ? (
          <SapButton
            data-slot="sap-atc-summary-retry"
            disabled={retrying || !onRetry}
            onClick={onRetry}
            pending={retrying}
            pendingLabel="Проверяем…"
            size="xs"
            variant="outline"
          >
            Проверить ATC
          </SapButton>
        ) : null}
      </div>
    );
  }

  return (
    <div
      aria-busy={retrying || isPending || undefined}
      className={cn("flex min-w-0 flex-col gap-1.5", className)}
      data-atc-post-status={postAtc?.status}
      data-slot="sap-atc-summary-card"
    >
      <SapLiveStatus message={liveMessage} />
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
          {statusHeading.icon}
          <span className={cn("font-semibold text-xs", statusHeading.toneClass)}>
            {statusHeading.text}
          </span>
          {!isPending && !isError ? (
            <>
              <span className="min-w-0 max-w-full truncate font-mono text-xs text-foreground">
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
            </>
          ) : null}
        </div>

        <div className="ml-auto flex shrink-0 flex-wrap items-center gap-1.5">
          {showCounters ? (
            <span
              className="inline-flex items-center gap-1 font-mono text-2xs tabular-nums"
              data-slot="sap-atc-summary-counts"
            >
              <span
                className={cn(
                  countersNeutral
                    ? "text-muted-foreground"
                    : postAtcSummary.p1 > 0
                      ? "text-error-foreground"
                      : "text-muted-foreground",
                )}
              >
                {formatCountLabel(postAtcSummary.p1, "P1")}
              </span>
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
              <span
                className={cn(
                  countersNeutral
                    ? "text-muted-foreground"
                    : postAtcSummary.p2 > 0
                      ? "text-warning-foreground"
                      : "text-muted-foreground",
                )}
              >
                {formatCountLabel(postAtcSummary.p2, "P2")}
              </span>
              <span aria-hidden className="text-muted-foreground/60">
                ·
              </span>
              <span className="text-muted-foreground">
                {formatCountLabel(postAtcSummary.p3, "P3")}
              </span>
            </span>
          ) : null}
          {showRetry ? (
            <SapButton
              data-slot="sap-atc-summary-retry"
              disabled={retrying || !onRetry}
              onClick={onRetry}
              pending={retrying}
              pendingLabel="Проверяем…"
              size="xs"
              variant={retryVariant}
            >
              {retryVariant === "ghost" ? <RefreshCwIcon aria-hidden className="size-3" /> : null}
              <span>{retryLabel}</span>
            </SapButton>
          ) : null}
        </div>
      </div>

      {isError && errorInfo ? (
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="line-clamp-2 break-words text-2xs text-warning-foreground">
            {errorInfo.reason}
          </span>
          <span className="text-2xs text-muted-foreground">
            Публикация завершена, проверку можно повторить.
          </span>
        </div>
      ) : null}

      {isPassed && belowThresholdHint ? (
        <div className="text-2xs text-muted-foreground">{belowThresholdHint}</div>
      ) : null}

      {visibleFindings.length > 0 ? (
        <ul
          className="flex min-w-0 flex-col divide-y divide-border/40"
          data-slot="sap-atc-summary-list"
        >
          {visibleFindings.map((finding) => {
            const location = formatAtcFindingLocation(finding);
            return (
              <li
                className="flex min-w-0 flex-col gap-0.5 py-1.5 text-2xs"
                data-atc-priority={finding.priority}
                data-slot="sap-atc-summary-row"
                key={`${finding.priority}:${finding.objectType}:${finding.objectName}:${finding.line}:${finding.column}:${finding.checkTitle}:${finding.message}`}
              >
                <div className="flex min-w-0 items-center gap-1.5">
                  <SapBadge
                    className="shrink-0 font-mono"
                    size="sm"
                    variant={priorityBadgeVariant(finding.priority)}
                  >
                    {finding.priority}
                  </SapBadge>
                  {onOpenFinding ? (
                    <button
                      className="min-w-0 cursor-pointer truncate font-mono font-medium text-2xs text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => onOpenFinding(finding)}
                      type="button"
                    >
                      {location}
                    </button>
                  ) : (
                    <span className="min-w-0 truncate font-mono font-medium text-2xs text-foreground">
                      {location}
                    </span>
                  )}
                </div>
                <p className="line-clamp-2 break-words text-2xs text-muted-foreground">
                  {finding.message}
                </p>
              </li>
            );
          })}
        </ul>
      ) : null}

      {isWarning ? (
        <div className="text-2xs text-muted-foreground">Не блокирует дальнейшую работу</div>
      ) : null}

      {isActionRequired ? (
        <div className="text-2xs text-muted-foreground">
          {
            // oxlint-disable-next-line t3code/no-em-dash-copy -- exact UX spec copy note_808379 requires an em dash
            "Код уже в SAP. Исправьте замечания и опубликуйте снова в этот же PR — до этого дочерние PR и новые публикации по этим объектам заблокированы."
          }
        </div>
      ) : null}

      {canOpenAll || canFix ? (
        <div className="flex flex-wrap items-center justify-between gap-1.5 border-border/50 border-t pt-2">
          {canOpenAll ? (
            <button
              className="inline-flex cursor-pointer items-center gap-1 font-medium text-2xs text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-atc-summary-open-all"
              onClick={() => {
                if (onOpenAll) {
                  onOpenAll();
                  return;
                }
                setInlineExpanded((current) => !current);
              }}
              type="button"
            >
              <span>
                {!onOpenAll && inlineExpanded ? "Свернуть" : `Открыть все ${totalForAll}`}
              </span>
              {!onOpenAll && inlineExpanded ? null : (
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
              )}
            </button>
          ) : (
            <span />
          )}

          {canFix ? (
            <SapButton
              className="max-w-full"
              data-slot="sap-atc-summary-fix"
              disabled={fixBusy}
              onClick={() => onFixWithAgent?.(actionFindings)}
              pending={fixBusy}
              pendingLabel="Передаём агенту…"
              size="xs"
              variant={isActionRequired ? "default" : "outline"}
            >
              <SparklesIcon aria-hidden className="size-3" />
              <span>{fixLabel}</span>
            </SapButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
