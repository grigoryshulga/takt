import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleIcon,
  PackageIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { BatchPlan, RecoveryReview, TargetProfile, Workspace } from "../core/models";
import { formatProposalHeaderTimestamp, targetLabel } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import type { SapPublicationHistoryEntry } from "../core/sapRpcTypes";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import {
  buildRecoveryDiffPayload,
  resolvePartialWriteStepRows,
  resolveReconcileRemainingCount,
  resolveReconcileSummaryText,
  resolveReconcileVerdict,
  type PartialWriteStepTone,
} from "./partialWriteModel";
import { errorText } from "./worktreeHelpers";

type ReconcilePhase = "idle" | "loading" | "matched" | "diverged" | "error";

export interface PartialWriteResumedEvent {
  readonly sourceEntry: SapPublicationHistoryEntry;
  readonly review: RecoveryReview;
  readonly nextPlan: BatchPlan;
}

export interface PartialWriteHistoryCardProps {
  readonly entry: SapPublicationHistoryEntry;
  readonly workspaceId: string;
  readonly workspace?: Workspace | null | undefined;
  readonly envBadgeProfile?: TargetProfile | null | undefined;
  readonly client?: SapApiClient | undefined;
  readonly nav: SapLaneNavigation;
  readonly onOpenDiff?: ((diffPlanId: string) => void) | undefined;
  readonly onResumed?: ((event: PartialWriteResumedEvent) => void | Promise<void>) | undefined;
  readonly initialExpanded?: boolean | undefined;
  readonly busyDiffPlanId?: string | undefined;
}

function isTrackableTransport(transport: string | null | undefined): transport is string {
  if (!transport) return false;
  const trimmed = transport.trim();
  return trimmed.length > 0 && trimmed.toUpperCase() !== "$TMP";
}

function StepToneIcon({ tone }: { readonly tone: PartialWriteStepTone }) {
  switch (tone) {
    case "success":
      return <CheckIcon aria-hidden className="size-3 shrink-0 text-success-foreground" />;
    case "warning":
      return <AlertTriangleIcon aria-hidden className="size-3 shrink-0 text-warning-foreground" />;
    case "error":
      return <XCircleIcon aria-hidden className="size-3 shrink-0 text-error-foreground" />;
    case "muted":
    default:
      return <CircleIcon aria-hidden className="size-3 shrink-0 text-muted-foreground" />;
  }
}

const STEP_STATUS_CLASS: Readonly<Record<PartialWriteStepTone, string>> = {
  success: "font-medium text-success-foreground",
  warning: "font-medium text-warning-foreground",
  error: "font-medium text-error-foreground",
  muted: "text-muted-foreground",
};

export function PartialWriteHistoryCard({
  entry,
  workspaceId,
  workspace,
  envBadgeProfile,
  client,
  nav,
  onOpenDiff,
  onResumed,
  initialExpanded = false,
  busyDiffPlanId = "",
}: PartialWriteHistoryCardProps) {
  const [expanded, setExpanded] = useState(initialExpanded);
  const [phase, setPhase] = useState<ReconcilePhase>("idle");
  const [review, setReview] = useState<RecoveryReview | null>(null);
  const [reconcileError, setReconcileError] = useState("");
  const [resuming, setResuming] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const requestSeqRef = useRef(0);
  const inFlightRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- aborts in-flight recovery RPCs on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      inFlightRef.current = false;
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  const headerTime = formatProposalHeaderTimestamp({
    withdrawnAt: entry.withdrawnAt,
    updatedAt: entry.updatedAt,
    timestamp: entry.timestamp,
    supersedes: entry.supersedes,
  });

  const displayTransport = isTrackableTransport(review?.reconciledTransport)
    ? review.reconciledTransport.trim()
    : isTrackableTransport(entry.transport)
      ? entry.transport.trim()
      : "";

  const displaySystem = envBadgeProfile ? targetLabel(envBadgeProfile) || "DEV" : "DEV";
  const stepRows = resolvePartialWriteStepRows(entry, review);
  const remainingCount = resolveReconcileRemainingCount(entry, review);
  const canReconcile = entry.canReconcile !== false && Boolean(client && workspaceId);
  const canResume = Boolean(
    client &&
    workspaceId &&
    review?.token &&
    review.canResumeAfterReconcile === true &&
    remainingCount > 0,
  );
  const hasRecoveryDiff = Boolean(review?.diffs && review.diffs.length > 0);
  const canOpenFallbackDiff = Boolean(onOpenDiff && entry.diffAvailable && entry.diffPlanId);
  const diffBusy = Boolean(entry.diffPlanId && busyDiffPlanId === entry.diffPlanId);
  const collapsedHint =
    entry.errorMessage?.trim() || "Отменено на этапе записи. Нужна сверка с SAP и CTS.";

  const loadingProgressCounter =
    stepRows.length > 1
      ? `${Math.min(
          stepRows.length,
          Math.max(1, stepRows.filter((row) => row.tone !== "muted").length),
        )}/${stepRows.length}`
      : "1/1";

  const handleReconcile = async () => {
    if (!client || !workspaceId || inFlightRef.current || phase === "loading" || resuming) return;
    inFlightRef.current = true;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setPhase("loading");
    setReconcileError("");

    try {
      const result = await client.request(
        "sap.operations.recovery.inspect",
        { workspaceId, id: entry.id, ownPlan: true },
        { signal: controller.signal, timeoutMs: 120_000 },
      );
      if (controller.signal.aborted || !mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setReview(result);
      const verdict = resolveReconcileVerdict(result);
      if (verdict === "error") {
        setReconcileError(resolveReconcileSummaryText(entry, result));
        setPhase("error");
      } else {
        setPhase(verdict);
      }
    } catch (cause) {
      if (controller.signal.aborted || !mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setReconcileError(errorText(cause, "Не удалось сверить состояние с SAP и CTS."));
      setPhase("error");
    } finally {
      if (requestSeqRef.current === seq) {
        inFlightRef.current = false;
      }
    }
  };

  const handleOpenRecoveryDiff = () => {
    if (review && hasRecoveryDiff) {
      const payload = buildRecoveryDiffPayload(entry, review, workspace);
      if (payload) {
        nav.openDiff(payload);
        return;
      }
    }
    if (canOpenFallbackDiff && entry.diffPlanId) {
      onOpenDiff?.(entry.diffPlanId);
    }
  };

  const handlePrepareRemaining = async () => {
    if (!client || !workspaceId || !review?.token || inFlightRef.current || resuming) return;
    inFlightRef.current = true;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++requestSeqRef.current;

    setResuming(true);
    setReconcileError("");

    try {
      const nextPlan = await client.request(
        "sap.operations.prepareRemaining",
        { workspaceId, id: entry.id, recoveryToken: review.token },
        { signal: controller.signal, timeoutMs: 120_000 },
      );
      if (controller.signal.aborted || !mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      await onResumed?.({ sourceEntry: entry, review, nextPlan });
    } catch (cause) {
      if (controller.signal.aborted || !mountedRef.current || requestSeqRef.current !== seq) {
        return;
      }
      setReconcileError(
        errorText(cause, "Не удалось подготовить оставшиеся шаги. Повторите сверку."),
      );
      setPhase("error");
    } finally {
      if (requestSeqRef.current === seq) {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setResuming(false);
        }
      }
    }
  };

  const summaryText = review ? resolveReconcileSummaryText(entry, review) : "";

  return (
    <article
      className="flex min-w-0 flex-col gap-2.5 px-3 py-3"
      data-expanded={expanded ? "true" : "false"}
      data-reconcile-state={phase}
      data-slot="sap-publication-entry"
      data-status="partial_write_possible"
    >
      <div
        className="flex min-w-0 items-center justify-between gap-2"
        data-slot="sap-publication-header"
      >
        <button
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-slot="sap-partial-write-toggle"
          onClick={() => setExpanded((current) => !current)}
          type="button"
        >
          {expanded ? (
            <ChevronDownIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate font-semibold text-foreground text-xs leading-4">
            {entry.title}
          </span>
        </button>
        {headerTime ? (
          <SapTooltip label={headerTime.title}>
            <span
              className="shrink-0 text-2xs text-muted-foreground leading-none tabular-nums"
              data-slot="sap-publication-header-time"
            >
              {headerTime.label}
            </span>
          </SapTooltip>
        ) : null}
      </div>

      <div
        className="flex min-w-0 flex-wrap items-center gap-1.5"
        data-slot="sap-partial-write-meta"
      >
        <SapBadge
          className="shrink-0"
          data-slot="sap-publication-status-badge"
          size="sm"
          variant="warning"
        >
          Возможна частичная запись
        </SapBadge>
        {envBadgeProfile ? <SapTargetBadge profile={envBadgeProfile} /> : null}
        {displayTransport ? (
          <button
            aria-label={`Открыть CTS-запрос ${displayTransport}`}
            className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-sm border border-input bg-popover px-1.5 font-mono font-medium text-3xs text-foreground outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring dark:bg-input/32"
            data-slot="sap-partial-write-transport"
            onClick={() =>
              nav.openTransport
                ? nav.openTransport({ trkorr: displayTransport })
                : nav.openWorktreeTab("transports", displayTransport)
            }
            type="button"
          >
            <PackageIcon aria-hidden className="size-2.5 shrink-0 text-muted-foreground" />
            <span>{displayTransport}</span>
          </button>
        ) : null}
      </div>

      {!expanded ? (
        <p
          className="min-w-0 break-words text-[11.5px] text-muted-foreground leading-4"
          data-slot="sap-partial-write-hint"
        >
          {collapsedHint}
        </p>
      ) : (
        <div className="flex min-w-0 flex-col gap-2.5" data-slot="sap-partial-write-body">
          {phase === "idle" ? (
            <div
              className="flex min-w-0 items-start gap-2 rounded-md border border-warning/35 bg-warning-surface/60 px-2.5 py-2 text-warning-foreground text-xs leading-snug"
              data-slot="sap-partial-write-warning"
              role="alert"
            >
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                Публикация отменена во время записи. Повторный запуск с нуля может создать дубликат
                транспорта, сначала сверьте состояние с SAP и CTS.
              </span>
            </div>
          ) : null}

          <div
            className="flex min-w-0 flex-col divide-y divide-border/50 border-border/50 border-y"
            data-slot="sap-partial-write-steps"
          >
            {stepRows.map((row) => (
              <div
                className="flex min-w-0 items-center justify-between gap-2 py-1.5"
                data-slot="sap-partial-write-step"
                data-step-status={row.statusKey}
                key={`${entry.id}:pw-step:${row.index}`}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <StepToneIcon tone={row.tone} />
                  <span
                    className={cn(
                      "min-w-0 flex-1 truncate text-[11.5px] leading-4",
                      row.tone === "muted" ? "text-muted-foreground" : "text-foreground",
                    )}
                  >
                    {row.title}
                  </span>
                </div>
                <span className={cn("shrink-0 text-[11px] leading-4", STEP_STATUS_CLASS[row.tone])}>
                  {row.statusLabel}
                </span>
              </div>
            ))}
          </div>

          {phase === "loading" ? (
            <div
              className="flex min-w-0 flex-col gap-1.5 rounded-md border border-border/60 bg-card px-3 py-2"
              data-slot="sap-partial-write-progress"
            >
              <div className="flex min-w-0 items-center justify-between gap-2">
                <span className="min-w-0 truncate font-medium text-[11px] text-foreground leading-4">
                  {displayTransport
                    ? `Сверяем ${displayTransport} и исходники в ${displaySystem}…`
                    : "Сверяем состояние с SAP и CTS…"}
                </span>
                <span className="shrink-0 font-mono text-[11px] text-muted-foreground tabular-nums leading-4">
                  {loadingProgressCounter}
                </span>
              </div>
              <div
                aria-label="Ход сверки с SAP и CTS"
                className="relative h-[2px] w-full overflow-hidden rounded-full bg-muted"
                data-slot="sap-partial-write-progress-bar"
                role="progressbar"
              >
                <div className="sap-progress-fill sap-card-progress-indeterminate h-full" />
              </div>
            </div>
          ) : null}

          {phase === "matched" ? (
            <div
              className="flex min-w-0 items-start gap-2 rounded-md border border-success/35 bg-success/8 px-2.5 py-2 text-success-foreground text-xs leading-snug dark:bg-success/16"
              data-slot="sap-partial-write-matched"
              role="status"
            >
              <CheckIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{summaryText}</span>
            </div>
          ) : null}

          {phase === "diverged" ? (
            <div
              className="flex min-w-0 items-start gap-2 rounded-md border border-warning/35 bg-warning-surface/60 px-2.5 py-2 text-warning-foreground text-xs leading-snug"
              data-slot="sap-partial-write-diverged"
              role="alert"
            >
              <AlertTriangleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{summaryText}</span>
            </div>
          ) : null}

          {phase === "error" ? (
            <div
              className="flex min-w-0 items-start gap-2 rounded-md border border-error/35 bg-error/8 px-2.5 py-2 text-error-foreground text-xs leading-snug dark:bg-error/16"
              data-slot="sap-partial-write-error"
              role="alert"
            >
              <XCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">
                {reconcileError || "Не удалось сверить состояние с SAP и CTS."}
              </span>
            </div>
          ) : null}

          <div
            className={cn(
              "flex min-w-0 flex-wrap items-center gap-2",
              phase === "matched" || phase === "diverged" ? "justify-between" : "justify-end",
            )}
            data-slot="sap-partial-write-actions"
          >
            {phase === "idle" ? (
              canReconcile ? (
                <SapButton
                  data-slot="sap-partial-write-reconcile"
                  onClick={() => void handleReconcile()}
                  size="compact"
                  variant="default"
                >
                  Сверить с SAP и CTS
                </SapButton>
              ) : (
                <span className="text-2xs text-muted-foreground">
                  Сверка недоступна для этой записи.
                </span>
              )
            ) : null}

            {phase === "loading" ? (
              <SapButton
                data-slot="sap-partial-write-reconciling"
                pending
                pendingLabel="Сверяем…"
                size="compact"
                variant="secondary"
              >
                Сверяем…
              </SapButton>
            ) : null}

            {phase === "matched" ? (
              <>
                <SapButton
                  data-slot="sap-partial-write-reconcile-again"
                  disabled={resuming || !canReconcile}
                  onClick={() => void handleReconcile()}
                  size="compact"
                  variant="ghost"
                >
                  Сверить снова
                </SapButton>
                {canResume ? (
                  <SapButton
                    data-slot="sap-partial-write-resume"
                    onClick={() => void handlePrepareRemaining()}
                    pending={resuming}
                    pendingLabel="Готовим…"
                    size="compact"
                    variant="default"
                  >
                    {`Дозалить оставшиеся (${remainingCount})`}
                  </SapButton>
                ) : null}
              </>
            ) : null}

            {phase === "diverged" ? (
              <>
                {hasRecoveryDiff || canOpenFallbackDiff ? (
                  <SapButton
                    data-slot="sap-partial-write-open-diff"
                    disabled={resuming}
                    onClick={handleOpenRecoveryDiff}
                    pending={diffBusy}
                    pendingLabel="Diff…"
                    size="compact"
                    variant="outline"
                  >
                    Открыть Diff
                  </SapButton>
                ) : (
                  <SapButton
                    data-slot="sap-partial-write-reconcile-again"
                    disabled={resuming || !canReconcile}
                    onClick={() => void handleReconcile()}
                    size="compact"
                    variant="ghost"
                  >
                    Сверить снова
                  </SapButton>
                )}
                {canResume ? (
                  <SapButton
                    data-slot="sap-partial-write-resume"
                    onClick={() => void handlePrepareRemaining()}
                    pending={resuming}
                    pendingLabel="Готовим…"
                    size="compact"
                    variant="default"
                  >
                    {`Дозалить оставшиеся (${remainingCount})`}
                  </SapButton>
                ) : null}
              </>
            ) : null}

            {phase === "error" ? (
              <SapButton
                data-slot="sap-partial-write-retry"
                disabled={!canReconcile}
                onClick={() => void handleReconcile()}
                size="compact"
                variant="outline"
              >
                Повторить сверку
              </SapButton>
            ) : null}
          </div>
        </div>
      )}
    </article>
  );
}
