import { AlertTriangleIcon, LayersIcon, LoaderCircleIcon, PackageIcon } from "lucide-react";
import type { MouseEvent } from "react";
import { PostAtcBlockedNotice } from "../atc/index";
import { isNewTransportSentinel, relativeTimeRu } from "../core/models";
import type { SapBackgroundJob, SapPullRequest } from "../core/sapRpcTypes";
import { selectActiveJobForPr, useSapStore } from "../core/sapStore";
import { useOptionalSapHost } from "../host/SapHostContext";
import { cn } from "../core/ui/cn";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  formatSapPrEnv,
  resolvePrAttentionReason,
  resolvePrDiffTotals,
  resolvePrTransportCode,
  summarizePrChecks,
} from "../pr/sapPrFormatting";

export interface PrPendingCardProps {
  readonly pr: SapPullRequest;
  readonly environmentId?: string | null | undefined;
  readonly activeJob?: SapBackgroundJob | null | undefined;
  readonly onOpenPr: (pr: SapPullRequest) => Promise<void> | void;
  readonly onOpenDiff: (pr: SapPullRequest) => Promise<void> | void;
  readonly onOpenTransport?: ((trkorr: string) => void) | undefined;
  readonly onOpenBlockedPr?: ((prNumber: number) => void) | undefined;
  readonly className?: string | undefined;
}

function SapPrOpenGlyph({ className }: { readonly className?: string | undefined }) {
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

function summarizePrBody(body: string | undefined): string {
  if (!body) return "";
  const cleaned = body
    .split("\n")
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, "")
        .replace(/^[-*]\s+/, "")
        .trim(),
    )
    .filter((line) => line.length > 0)
    .join(" ");
  return cleaned;
}

function formatPrAge(pr: Pick<SapPullRequest, "updatedAt" | "createdAt">): string | undefined {
  const raw = pr.updatedAt || pr.createdAt;
  if (!raw) return undefined;
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) return undefined;
  return relativeTimeRu(parsed);
}

/**
 * Pending SAP PR card (Figma 69:6028): uniform 1px border, no nested `<button>` inside `<button>`.
 */
export function PrPendingCard({
  pr,
  environmentId,
  activeJob: activeJobProp,
  onOpenPr,
  onOpenDiff,
  onOpenTransport,
  onOpenBlockedPr,
  className,
}: PrPendingCardProps) {
  const host = useOptionalSapHost();
  const resolvedEnvironmentId = environmentId ?? host?.environment.environmentId ?? undefined;
  const storeActiveJob = useSapStore((state) =>
    selectActiveJobForPr(state, {
      prId: pr.id,
      ...(resolvedEnvironmentId ? { environmentId: resolvedEnvironmentId } : {}),
    }),
  );
  const activeJob = activeJobProp !== undefined ? activeJobProp : storeActiveJob;

  const openPrAction = useAsyncAction(async () => {
    await onOpenPr(pr);
  });

  const env = formatSapPrEnv(pr.baseEnv);
  const age = formatPrAge(pr);
  const transportCode = resolvePrTransportCode(pr, activeJob);
  const isNewTransport =
    !transportCode &&
    (isNewTransportSentinel(pr.transport) || isNewTransportSentinel(pr.requestedTransport));
  const totals = resolvePrDiffTotals(pr);
  const checkSummary = summarizePrChecks(pr.checks);
  const parentPrNumber = pr.stack?.membership?.parentPrNumber ?? pr.dependsOnNumber;
  const blockedByPostAtc = pr.blockedByPostAtc;
  const summary = summarizePrBody(pr.body);

  const completedSteps = activeJob?.completedSteps ?? pr.mergeJob?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? pr.mergeJob?.totalSteps ?? 0;
  const pct = activeJob?.pct ?? pr.mergeJob?.pct;
  const attentionReason =
    pr.state === "needs_attention"
      ? resolvePrAttentionReason(pr, activeJob, "требуется проверка состояния в SAP")
      : "";

  const statusBadge = (() => {
    if (pr.state === "merging") {
      return { label: "Публикация", variant: "info" as const };
    }
    if (pr.state === "reconciling") {
      return { label: "Сверка", variant: "info" as const };
    }
    if (pr.state === "checkpoint_pending") {
      return { label: "Чекпоинт", variant: "info" as const };
    }
    if (pr.state === "needs_attention") {
      return { label: "Требует внимания", variant: "warning" as const };
    }
    if (pr.isDraft) {
      return { label: "Черновик", variant: "secondary" as const };
    }
    return { label: "SAP PR", variant: "secondary" as const };
  })();

  const statusIcon = (() => {
    if (pr.state === "merging" || pr.state === "reconciling" || pr.state === "checkpoint_pending") {
      return (
        <LoaderCircleIcon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 sap-spinner text-info-foreground"
        />
      );
    }
    if (pr.state === "needs_attention") {
      return (
        <AlertTriangleIcon
          aria-hidden
          className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
        />
      );
    }
    return (
      <SapPrOpenGlyph
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          pr.isDraft ? "text-muted-foreground" : "text-success",
        )}
      />
    );
  })();

  const handleCardClick = () => {
    if (openPrAction.pending) return;
    void openPrAction.run();
  };

  const handleDiffClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (openPrAction.pending) return;
    void onOpenDiff(pr);
  };

  const handleOpenButtonClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (openPrAction.pending) return;
    void openPrAction.run();
  };

  return (
    <article
      aria-label={`SAP PR #${pr.number}: ${pr.title}`}
      className={cn(
        "flex min-w-0 cursor-pointer flex-col gap-2.5 rounded-xl border border-border/60 bg-card p-3 text-left text-foreground transition-colors hover:border-border",
        className,
      )}
      data-pr-number={pr.number}
      data-pr-state={pr.state}
      data-slot="sap-pr-pending-card"
      onClick={handleCardClick}
      role="group"
    >
      <div className="flex min-w-0 items-start justify-between gap-2">
        <div className="flex min-w-0 flex-1 items-start gap-1.5">
          {statusIcon}
          <span className="shrink-0 font-mono text-xs font-medium leading-4 text-muted-foreground tabular-nums">
            {`#${pr.number}`}
          </span>
          <span className="min-w-0 flex-1 line-clamp-2 font-semibold text-xs leading-4 text-foreground">
            {pr.title}
          </span>
        </div>
        {age ? (
          <time
            className="shrink-0 text-[11px] leading-4 text-muted-foreground tabular-nums"
            data-slot="sap-pr-pending-age"
            dateTime={pr.updatedAt || pr.createdAt}
          >
            {age}
          </time>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-slot="sap-pr-pending-meta">
        <SapBadge size="sm" variant={statusBadge.variant}>
          {statusBadge.label}
        </SapBadge>
        <SapTargetBadge profile={{ system: env, client: "" }} />
        {transportCode ? (
          onOpenTransport ? (
            <button
              aria-label={`Открыть транспорт ${transportCode}`}
              className="inline-flex h-[22px] max-w-full cursor-pointer items-center gap-1 rounded-sm border border-input bg-popover px-1.5 font-mono text-[10px] font-medium leading-[14px] text-foreground transition-colors hover:border-border hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-slot="sap-pr-pending-transport"
              onClick={(event) => {
                event.stopPropagation();
                onOpenTransport(transportCode);
              }}
              type="button"
            >
              <PackageIcon aria-hidden className="size-[11px] shrink-0 text-muted-foreground" />
              <span className="truncate">{transportCode}</span>
              <span className="shrink-0 text-[9px] text-muted-foreground">D</span>
            </button>
          ) : (
            <span
              className="inline-flex h-[22px] max-w-full items-center gap-1 rounded-sm border border-input bg-popover px-1.5 font-mono text-[10px] font-medium leading-[14px] text-foreground"
              data-slot="sap-pr-pending-transport"
            >
              <PackageIcon aria-hidden className="size-[11px] shrink-0 text-muted-foreground" />
              <span className="truncate">{transportCode}</span>
              <span className="shrink-0 text-[9px] text-muted-foreground">D</span>
            </span>
          )
        ) : isNewTransport ? (
          <SapBadge data-slot="sap-pr-pending-new-transport" size="sm" variant="secondary">
            Новый транспорт
          </SapBadge>
        ) : null}
        {blockedByPostAtc ? (
          <SapBadge data-slot="sap-pr-pending-stack" size="sm" variant="error">
            <LayersIcon aria-hidden className="size-3 shrink-0" />
            <span>{`Ждёт исправления ATC в #${blockedByPostAtc.prNumber}`}</span>
          </SapBadge>
        ) : parentPrNumber !== undefined ? (
          <SapBadge data-slot="sap-pr-pending-stack" size="sm" variant="secondary">
            <LayersIcon aria-hidden className="size-3 shrink-0" />
            <span>{`После #${parentPrNumber}`}</span>
          </SapBadge>
        ) : null}
        {totals.additions > 0 || totals.deletions > 0 ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-medium leading-[14px] tabular-nums"
            data-slot="sap-pr-pending-stats"
          >
            <span className="text-[var(--color-diff-addition-foreground)]">
              {`+${totals.additions}`}
            </span>
            <span className="text-[var(--color-diff-deletion-foreground)]">
              {`-${totals.deletions}`}
            </span>
          </span>
        ) : null}
        {checkSummary.hasActive ? (
          <SapBadge size="sm" variant="info">
            {checkSummary.total > 0
              ? `Проверки ${checkSummary.completed}/${checkSummary.total}`
              : "Проверки…"}
          </SapBadge>
        ) : checkSummary.failed.length > 0 ? (
          <SapBadge size="sm" variant="error">
            {`Ошибки проверок: ${checkSummary.failed.length}`}
          </SapBadge>
        ) : checkSummary.total > 0 ? (
          <SapBadge size="sm" variant="success">
            {`Проверки ${checkSummary.completed}/${checkSummary.total}`}
          </SapBadge>
        ) : null}
      </div>

      {pr.state === "merging" ? (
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
          pct={pct}
          phase={activeJob?.phase ?? pr.mergeJob?.phase ?? "executing"}
          state={activeJob?.state ?? "running"}
          totalSteps={totalSteps}
          variant="card"
        />
      ) : pr.state === "reconciling" ? (
        <p className="text-xs leading-[17px] text-muted-foreground">
          Проверяем фактическое состояние объектов и CTS
        </p>
      ) : pr.state === "checkpoint_pending" ? (
        <p className="text-xs leading-[17px] text-muted-foreground">
          Публикация в SAP подтверждена; завершаем синхронизацию чекпоинта
        </p>
      ) : pr.state === "needs_attention" ? (
        <p className="line-clamp-2 text-xs leading-[17px] text-warning-foreground">
          {attentionReason}
        </p>
      ) : summary ? (
        <p className="line-clamp-2 text-xs leading-[17px] text-muted-foreground">{summary}</p>
      ) : null}

      {blockedByPostAtc ? (
        <PostAtcBlockedNotice
          blocker={blockedByPostAtc}
          id={`sap-post-atc-pending-pr-${pr.number}`}
          onOpenPr={onOpenBlockedPr}
        />
      ) : null}

      <div className="flex items-center justify-between gap-2 pt-1">
        <SapButton
          data-slot="sap-pr-pending-diff-button"
          disabled={openPrAction.pending}
          onClick={handleDiffClick}
          size="compact"
          variant="ghost-muted"
        >
          Diff
        </SapButton>
        <SapButton
          data-slot="sap-pr-pending-open-button"
          onClick={handleOpenButtonClick}
          pending={openPrAction.pending}
          pendingLabel="Открываем…"
          size="compact"
          variant="default"
        >
          Открыть PR
        </SapButton>
      </div>
    </article>
  );
}
