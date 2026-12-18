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
  SapAtcGateThreshold,
  SapAtcPriority,
  SapPostAtcResult,
} from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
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
  readonly threshold?: SapAtcGateThreshold | undefined;
  readonly violatingFindings?: readonly SapAtcFinding[] | undefined;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onOpenAll?: (() => void) | undefined;
  readonly onOpenFinding?: ((finding: SapAtcFinding) => void) | undefined;
  readonly onFixP1?: ((findings: readonly SapAtcFinding[]) => void) | undefined;
  readonly embedded?: boolean | undefined;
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

function envTextClass(env: "DEV" | "TEST" | "PRD" | "PROD"): string {
  if (env === "PRD" || env === "PROD") return "text-error-foreground";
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
  threshold,
  violatingFindings,
  busy = false,
  className,
  onOpenAll,
  onOpenFinding,
  onFixP1,
  embedded = false,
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

  if (embedded) {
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
    const visibleFindings = inlineExpanded
      ? displayFindings
      : displayFindings.slice(0, maxFindings);
    const totalForAll = postAtc
      ? Math.max(postAtc.summary?.total ?? 0, displayFindings.length)
      : summary.total;
    const actionFindings = postAtc ? selectPostAtcActionableFindings(postAtc) : actionableFindings;
    const fixCount = postAtc
      ? Math.max(0, Math.trunc(postAtc.violatingCount ?? 0)) || actionFindings.length
      : actionFindings.length;
    const fixLabel = fixCount === 1 ? "Исправить с агентом" : `Исправить с агентом (${fixCount})`;
    const canFix = postAtc
      ? Boolean(onFixWithAgent) && fixCount > 0 && (isWarning || isActionRequired)
      : Boolean(onFixP1) && actionFindings.length > 0;
    const canOpenAll = postAtc
      ? (isWarning || isActionRequired) && totalForAll > 0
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
              <AlertTriangleIcon
                aria-hidden
                className="size-3.5 shrink-0 text-warning-foreground"
              />
            ),
            text: "ATC: есть замечания",
            toneClass: "text-warning-foreground",
          };
        case "action_required":
          return {
            icon: (
              <ShieldAlertIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
            ),
            text: "Требует исправления ATC",
            toneClass: "font-medium text-error-foreground",
          };
        case "error":
          return {
            icon: (
              <AlertTriangleIcon
                aria-hidden
                className="size-3.5 shrink-0 text-warning-foreground"
              />
            ),
            text: "Не удалось выполнить ATC после публикации",
            toneClass: "text-warning-foreground",
          };
        case "skipped":
        default:
          return {
            icon: (
              <ShieldCheckIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
            ),
            text: "ATC не запускалась",
            toneClass: "text-muted-foreground",
          };
      }
    })();
    const errorInfo = isError && postAtc ? formatPostAtcErrorMessage(postAtc) : null;
    const belowThresholdHint =
      isPassed && postAtc ? formatPostAtcBelowThresholdHint(postAtc) : undefined;

    if (isQuietEmpty) {
      return (
        <div
          className={cn("flex min-w-0 flex-wrap items-center justify-between gap-2", className)}
          data-slot="sap-atc-summary-empty"
        >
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
        className={cn("flex min-w-0 flex-col gap-1.5", className)}
        data-atc-post-status={postAtc?.status}
        data-slot="sap-atc-summary-card"
      >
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
                disabled={retrying}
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
            {`Код уже в SAP. Исправьте замечания и опубликуйте снова в этот же PR ${String.fromCodePoint(0x2014)} до этого дочерние PR и новые публикации по этим объектам заблокированы.`}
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
                disabled={fixBusy || busy}
                onClick={() => {
                  if (postAtc) onFixWithAgent?.(actionFindings);
                  else onFixP1?.(actionFindings);
                }}
                pending={postAtc ? fixBusy : busy}
                pendingLabel={postAtc ? "Передаём агенту…" : "Отправка…"}
                size="xs"
                variant={isActionRequired || !postAtc ? "default" : "outline"}
              >
                <SparklesIcon aria-hidden className="size-3" />
                <span>{postAtc ? fixLabel : fixButtonLabel}</span>
              </SapButton>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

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
