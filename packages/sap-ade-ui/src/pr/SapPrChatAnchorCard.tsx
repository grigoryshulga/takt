import { AlertTriangleIcon, ArrowRightIcon, LayersIcon, LoaderCircleIcon } from "lucide-react";
import { formatPostAtcSummaryCounts } from "../atc/atcModel";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapLiveStatus } from "../core/ui/SapLiveStatus";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { deriveRecoveryPresentation } from "./deriveRecoveryPresentation";
import {
  formatCommitCountRu,
  formatSapPrEnv,
  formatSapPrTime,
  formatStackLayerBadge,
  resolvePrDiffTotals,
  resolvePrTransportCode,
  summarizePrChecks,
} from "./sapPrFormatting";
import { isPostAtcRenderable } from "../atc/atcModel";

export interface SapPrChatAnchorCardProps {
  readonly pr: SapPullRequest;
  readonly activeJob?: SapBackgroundJob | null | undefined;
  readonly unlockedChildNumbers?: readonly number[] | undefined;
  readonly onOpenPr?: ((pr: SapPullRequest) => void) | undefined;
  readonly className?: string | undefined;
}

function SapPrGlyph({
  kind,
  className,
}: {
  readonly kind: "open" | "merged" | "closed";
  readonly className?: string | undefined;
}) {
  if (kind === "merged") {
    return (
      <svg
        aria-hidden="true"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.75"
        viewBox="0 0 16 16"
      >
        <circle cx="4.5" cy="3.5" r="1.75" />
        <circle cx="4.5" cy="12.5" r="1.75" />
        <circle cx="11.5" cy="11.5" r="1.75" />
        <path d="M4.5 5.25v5.5M4.5 6.5c1.5 2 3.5 3.5 5.25 4.25" />
      </svg>
    );
  }
  if (kind === "closed") {
    return (
      <svg
        aria-hidden="true"
        className={className}
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.75"
        viewBox="0 0 16 16"
      >
        <circle cx="4.5" cy="3.5" r="1.75" />
        <circle cx="4.5" cy="12.5" r="1.75" />
        <circle cx="11.5" cy="12.5" r="1.75" />
        <path d="M4.5 5.25v5.5M9.75 2.75l3.5 3.5M13.25 2.75l-3.5 3.5M11.5 8v2.75" />
      </svg>
    );
  }
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.75"
      viewBox="0 0 16 16"
    >
      <circle cx="4.5" cy="3.5" r="1.75" />
      <circle cx="4.5" cy="12.5" r="1.75" />
      <circle cx="11.5" cy="12.5" r="1.75" />
      <path d="M4.5 5.25v5.5M8.5 3.5h1.25A1.75 1.75 0 0 1 11.5 5.25v5.5" />
    </svg>
  );
}

/**
 * Compact flat chat anchor card for SAP Pull Requests (`ui://sap-ade/sap-pr-card`).
 * Invariants: uniform 1px outer border, zero inner borders/boxes, zero ABAP object names,
 * zero client numbers, clean DEV/TEST/PRD badge and timestamp in the top-right header.
 */
export function SapPrChatAnchorCard({
  pr,
  activeJob,
  unlockedChildNumbers,
  onOpenPr,
  className,
}: SapPrChatAnchorCardProps) {
  const env = formatSapPrEnv(pr.baseEnv);
  const stackBadge = formatStackLayerBadge(pr);
  const timestamp = formatSapPrTime(pr.updatedAt || pr.createdAt);
  const transport = resolvePrTransportCode(pr, activeJob);
  const totals = resolvePrDiffTotals(pr);
  const checkSummary = summarizePrChecks(pr.checks);
  const checksJobActive =
    activeJob?.kind === "pr_checks" &&
    (activeJob.state === "queued" || activeJob.state === "running");
  const commitCount = pr.commits.length;
  const parentPrNumber = pr.stack?.membership?.parentPrNumber ?? pr.dependsOnNumber;
  const resolvedUnlockedChildren = (() => {
    if (unlockedChildNumbers && unlockedChildNumbers.length > 0) return unlockedChildNumbers;
    const childIds = pr.stack?.membership?.childPrIds;
    if (!pr.stack?.layers || !childIds || childIds.length === 0) return [];
    const set = new Set(childIds);
    return pr.stack.layers.filter((layer) => set.has(layer.prId)).map((layer) => layer.prNumber);
  })();

  const isResuming =
    pr.state === "merging" &&
    (activeJob?.phase === "resuming" ||
      pr.mergeJob?.phase === "resuming" ||
      (activeJob?.resumeAttempt ?? pr.mergeJob?.resumeAttempt ?? 0) > 0);
  const completedSteps = activeJob?.completedSteps ?? pr.mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? pr.mergeJob?.totalSteps ?? 0;
  const pct = activeJob?.pct ?? pr.mergeJob?.pct;
  const resumeAttempt = activeJob?.resumeAttempt ?? pr.mergeJob?.resumeAttempt;
  const maxResumeAttempts = activeJob?.maxResumeAttempts ?? pr.mergeJob?.maxResumeAttempts;

  const showTransportInHeader =
    Boolean(transport) && (pr.state === "merging" || pr.state === "merged");

  const postAtcCompact = (() => {
    const postAtc = pr.postAtc;
    if (pr.state === "closed" || !postAtc || !isPostAtcRenderable(postAtc)) return null;
    switch (postAtc.status) {
      case "pending":
      case "running":
        return {
          text: "Проверяем ATC…",
          toneClass: "text-muted-foreground",
          icon: (
            <LoaderCircleIcon
              aria-hidden
              className="size-3 shrink-0 sap-spinner text-muted-foreground"
            />
          ),
        };
      case "passed":
        return {
          text: "ATC пройдена",
          toneClass: "text-success-foreground",
          icon: null,
        };
      case "warning": {
        const counts = formatPostAtcSummaryCounts(postAtc.summary, { onlyNonZero: true });
        return {
          text: counts ? `ATC: есть замечания · ${counts}` : "ATC: есть замечания",
          toneClass: "text-warning-foreground",
          icon: <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />,
        };
      }
      case "action_required": {
        const counts = formatPostAtcSummaryCounts(postAtc.summary, { onlyNonZero: true });
        return {
          text: counts ? `Требует исправления ATC · ${counts}` : "Требует исправления ATC",
          toneClass: "text-error-foreground",
          icon: <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />,
        };
      }
      case "error":
        return {
          text: "ATC: ошибка проверки",
          toneClass: "text-warning-foreground",
          icon: <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />,
        };
      default:
        return null;
    }
  })();

  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const showOpenSafetyBlock = pr.state === "open" && recovery.hasSafetyBlock;

  const statusHeader = (() => {
    if (showOpenSafetyBlock) {
      return {
        icon: (
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
        ),
        label: recovery.isTransportUnresolved ? "Транспорт не подтверждён" : "Требуется сверка",
        toneClass: "text-warning-foreground",
      };
    }
    switch (pr.state) {
      case "merging": {
        const suffix = totalSteps > 0 ? ` ${completedSteps}/${totalSteps}` : "";
        const resumeSuffix =
          isResuming && resumeAttempt && maxResumeAttempts
            ? ` · попытка ${resumeAttempt}/${maxResumeAttempts}`
            : "";
        return {
          icon: (
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 sap-spinner text-info-foreground"
            />
          ),
          label: isResuming ? `Продолжаем${suffix}${resumeSuffix}` : `Публикация${suffix}`,
          toneClass: "text-info-foreground",
        };
      }
      case "reconciling":
        return {
          icon: (
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 sap-spinner text-info-foreground"
            />
          ),
          label: "Сверка с SAP…",
          toneClass: "text-info-foreground",
        };
      case "checkpoint_pending":
        return {
          icon: (
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 sap-spinner text-info-foreground"
            />
          ),
          label: "Ожидание чекпоинта",
          toneClass: "text-info-foreground",
        };
      case "merged":
        return {
          icon: <SapPrGlyph className="size-3.5 shrink-0 text-success-foreground" kind="merged" />,
          label: "Опубликовано",
          toneClass: "text-success-foreground",
        };
      case "needs_attention":
        return {
          icon: (
            <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          ),
          label: "Требует внимания",
          toneClass: "text-warning-foreground",
        };
      case "closed":
        return {
          icon: <SapPrGlyph className="size-3.5 shrink-0 text-muted-foreground" kind="closed" />,
          label: "Закрыт",
          toneClass: "text-muted-foreground",
        };
      case "open":
      default:
        return {
          icon: <SapPrGlyph className="size-3.5 shrink-0 text-foreground" kind="open" />,
          label: pr.isDraft ? "Черновик" : "Открыт",
          toneClass: "text-foreground",
        };
    }
  })();

  const recordedCount = recovery.recordedCount;
  const remainingCount = recovery.remainingCount;
  const unknownCount = recovery.unknownCount;
  const totalForAttention =
    recordedCount + remainingCount + unknownCount > 0
      ? recordedCount + remainingCount + unknownCount
      : totalSteps;
  const attentionReason = recovery.hasSafetyBlock
    ? recovery.heading
    : recovery.description || "требуется проверка состояния в SAP";

  return (
    <article
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-[var(--control-radius)] border border-border/60 bg-card/40 px-3 py-2.5 text-foreground",
        className,
      )}
      data-pr-number={pr.number}
      data-pr-state={pr.state}
      data-slot="sap-pr-chat-anchor-card"
    >
      <SapLiveStatus message={postAtcCompact?.text ?? ""} />
      <header className="flex min-w-0 items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-1.5">
          {statusHeader.icon}
          <span className={cn("truncate font-medium", statusHeader.toneClass)}>
            {statusHeader.label}
          </span>
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            {`PR#${pr.number}`}
          </span>
          {stackBadge ? (
            <span
              className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-muted-foreground tabular-nums"
              data-slot="sap-pr-stack-layer"
            >
              <LayersIcon aria-hidden className="size-3 shrink-0" />
              <span>{stackBadge}</span>
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5" data-slot="sap-pr-card-meta">
          <SapTargetBadge hideDot profile={{ system: env, client: "" }} />
          {showTransportInHeader && transport ? (
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          ) : null}
          {timestamp ? (
            <time
              className="font-mono text-2xs text-muted-foreground tabular-nums"
              data-slot="sap-pr-card-timestamp"
              dateTime={pr.updatedAt || pr.createdAt}
            >
              {timestamp}
            </time>
          ) : null}
        </div>
      </header>

      {postAtcCompact ? (
        <div
          className={cn(
            "flex min-w-0 flex-wrap items-center gap-1 text-2xs leading-snug",
            postAtcCompact.toneClass,
          )}
          data-pr-post-atc-status={pr.postAtc?.status}
          data-slot="sap-pr-post-atc-status"
        >
          {postAtcCompact.icon}
          <span className="min-w-0 break-words">{postAtcCompact.text}</span>
        </div>
      ) : null}

      <div className="flex min-w-0 items-center justify-between gap-3">
        <h4 className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">{pr.title}</h4>
        {onOpenPr ? (
          <SapButton
            className="shrink-0"
            data-slot="sap-pr-open-button"
            onClick={() => onOpenPr(pr)}
            size="xs"
            variant="ghost"
          >
            <span>Открыть PR</span>
            <ArrowRightIcon aria-hidden className="size-3.5" />
          </SapButton>
        ) : null}
      </div>

      {pr.state === "merging" ? (
        <div className="flex flex-col gap-1.5">
          <SapPhasedProgressBar
            completedSteps={completedSteps}
            job={activeJob}
            label={
              activeJob?.label ||
              pr.mergeJob?.label ||
              (totalSteps > 0
                ? `Запись в SAP, шаг ${completedSteps} из ${totalSteps}`
                : "Выполняется публикация в SAP…")
            }
            maxResumeAttempts={maxResumeAttempts}
            pct={pct}
            phase={activeJob?.phase ?? pr.mergeJob?.phase ?? "executing"}
            resumeAttempt={resumeAttempt}
            state={activeJob?.state ?? "running"}
            totalSteps={totalSteps}
            variant="card"
          />
          <div className="text-2xs text-muted-foreground">Можно безопасно переключать треды</div>
        </div>
      ) : pr.state === "reconciling" ? (
        <div className="text-xs text-muted-foreground">
          Проверяем фактическое состояние объектов и CTS
        </div>
      ) : pr.state === "checkpoint_pending" ? (
        <div className="text-xs text-muted-foreground">
          Публикация в SAP подтверждена; завершаем синхронизацию чекпоинта
        </div>
      ) : pr.state === "merged" ? (
        <div className="text-xs text-muted-foreground">
          {resolvedUnlockedChildren.length > 0
            ? `${formatCommitCountRu(commitCount)}, разблокирован ${resolvedUnlockedChildren.map((num) => `PR#${num}`).join(", ")}`
            : formatCommitCountRu(commitCount)}
        </div>
      ) : showOpenSafetyBlock ? (
        <div className="min-w-0 break-words text-xs text-warning-foreground">
          {recovery.description}
        </div>
      ) : pr.state === "needs_attention" ? (
        <div className="min-w-0 break-words text-xs text-warning-foreground tabular-nums">
          {unknownCount > 0
            ? `Записано ${recordedCount} из ${totalForAttention}, неизвестно ${unknownCount}, ${attentionReason}`
            : totalForAttention > 0
              ? `Записано ${recordedCount} из ${totalForAttention}, ${attentionReason}`
              : attentionReason}
        </div>
      ) : pr.state === "closed" ? (
        <div className="text-xs text-muted-foreground">Закрыт без публикации</div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <div className="flex flex-wrap items-center gap-2 tabular-nums">
            <span>{formatCommitCountRu(commitCount)}</span>
            {totals.additions > 0 || totals.deletions > 0 ? (
              <span className="inline-flex items-center gap-1 font-mono text-2xs">
                <span className="text-[var(--color-diff-addition-foreground)]">
                  {`+${totals.additions}`}
                </span>
                <span className="text-[var(--color-diff-deletion-foreground)]">
                  {`-${totals.deletions}`}
                </span>
              </span>
            ) : null}
            {parentPrNumber !== undefined ? <span>{`зависит от PR#${parentPrNumber}`}</span> : null}
          </div>

          {checkSummary.hasActive || checksJobActive ? (
            <span className="inline-flex items-center gap-1 text-2xs text-info-foreground tabular-nums">
              <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
              <span>
                {checkSummary.total > 0
                  ? `Проверки ${checkSummary.completed}/${checkSummary.total}`
                  : "Проверки…"}
              </span>
            </span>
          ) : checkSummary.failed.length > 0 ? (
            <span className="inline-flex items-center gap-1 text-2xs text-error-foreground tabular-nums">
              <AlertTriangleIcon aria-hidden className="size-3 shrink-0" />
              <span>{`Не пройдено проверок: ${checkSummary.failed.length}`}</span>
            </span>
          ) : null}
        </div>
      )}
    </article>
  );
}
