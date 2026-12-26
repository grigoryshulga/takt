import {
  AlertTriangleIcon,
  ArrowRightIcon,
  LayersIcon,
  LoaderCircleIcon,
  XCircleIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { formatBlockedByPostAtcMessage } from "../atc/atcModel";
import type {
  SapAtcFinding,
  SapBackgroundJob,
  SapPostAtcResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { deriveRecoveryPresentation } from "./deriveRecoveryPresentation";
import { PrActionBtn } from "./prUiPrimitives";
import {
  formatSapPrForeignLockSummary,
  resolveSapPrForeignLockDetails,
  resolveSapPrStaleBannerState,
} from "./sapPrDataModel";
import {
  EMPTY_DRAFT_TRANSPORT_HINT,
  formatCheckDisplayName,
  humanizeLimuMethodText,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  shouldShowPendingTransportHint,
  summarizePrChecks,
} from "./sapPrFormatting";

type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined };
type PrCb = (pr: SapPullRequest) => Promise<void> | void;

export interface SapPrMergeStatusBannerProps extends Opt<{
  activeJob: SapBackgroundJob | null;
  childPrNumbers: readonly number[];
  onResumeMerge: PrCb;
  onAcceptSapState: PrCb;
  onReconcile: PrCb;
  onFixWithAgent: PrCb;
  onRecheck: PrCb;
  onSyncBaseline: PrCb;
  onOpenTransport: (trkorr: string) => void;
  onOpenParentPr: (parentPrNumber: number) => void;
  onOpenAtcTab: () => void;
  onOpenStepsTab: () => void;
  onDetachDependency: PrCb;
  onRebindDependency: PrCb;
  onPostAtcRerun: (
    pr: SapPullRequest,
    variant?: string,
  ) =>
    | Promise<{ readonly pr?: SapPullRequest; readonly postAtc?: SapPostAtcResult } | void>
    | { readonly pr?: SapPullRequest; readonly postAtc?: SapPostAtcResult }
    | void;
  onFixPostAtcWithAgent: (
    pr: SapPullRequest,
    findings: readonly SapAtcFinding[],
    postAtc: SapPostAtcResult,
  ) => Promise<void> | void;
  onOpenAtcFinding: (finding: SapAtcFinding) => void;
  className: string;
}> {
  readonly pr: SapPullRequest;
}

export function SapPrMergeStatusBanner({
  pr,
  activeJob,
  onResumeMerge,
  onAcceptSapState,
  onReconcile,
  onFixWithAgent,
  onRecheck,
  onSyncBaseline,
  onOpenParentPr,
  onOpenAtcTab,
  onOpenStepsTab,
  onDetachDependency,
  onRebindDependency,
  className,
}: SapPrMergeStatusBannerProps) {
  const mj = pr.mergeJob ?? pr.lastMergeJob;
  const completedSteps = activeJob?.completedSteps ?? mj?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? mj?.totalSteps ?? 0;
  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const staleState = recovery.hasSafetyBlock ? "none" : resolveSapPrStaleBannerState(pr, activeJob);
  const foreignLock =
    staleState === "foreign-lock"
      ? formatSapPrForeignLockSummary(resolveSapPrForeignLockDetails(pr, activeJob))
      : null;

  const mem = pr.stack?.membership;
  const postAtcBlocker = pr.blockedByPostAtc;
  const selfPostAtcBlocked =
    pr.postAtc?.status === "action_required" && pr.postAtc?.action === "block";
  const stackCheck = pr.checks?.find((c) => (c.kind ?? c.name) === "stack_dependency");
  const parentPrNumber = mem?.parentPrNumber ?? pr.dependsOnNumber;
  const isParentClosed =
    pr.state === "open" &&
    parentPrNumber !== undefined &&
    (mem?.parentState === "closed" || stackCheck?.reason === "parent_closed");
  const isBlockedByParent =
    pr.state === "open" &&
    parentPrNumber !== undefined &&
    !isParentClosed &&
    Boolean(mem?.blockedByParent);
  const checkSummary = summarizePrChecks(pr.checks);

  const renderStrip = (opts: {
    readonly kind: string;
    readonly toneCls: string;
    readonly icon: ReactNode;
    readonly text: ReactNode;
    readonly action?: ReactNode;
    readonly progressPct?: number | undefined;
    readonly recoveryKind?: string | undefined;
  }) => (
    <section
      aria-label="Статус публикации SAP PR"
      className={cn(
        "relative flex min-w-0 flex-col border-border/60 border-b",
        opts.toneCls,
        className,
      )}
      data-banner-kind={opts.kind}
      data-pr-number={pr.number}
      data-pr-state={pr.state}
      data-recovery-kind={opts.recoveryKind}
      data-slot="sap-pr-merge-status-banner"
    >
      <div className="flex h-7 min-w-0 flex-nowrap items-center justify-between gap-2 px-3 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {opts.icon}
          <span className="min-w-0 truncate">{opts.text}</span>
        </div>
        {opts.action && <div className="flex shrink-0 items-center gap-1">{opts.action}</div>}
      </div>
      {opts.progressPct !== undefined && (
        <div
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={opts.progressPct}
          className="h-0.5 w-full overflow-hidden bg-border/40"
          role="progressbar"
        >
          <div
            className="h-full bg-primary transition-[width] duration-200 ease-out"
            style={{ width: `${opts.progressPct}%` }}
          />
        </div>
      )}
    </section>
  );

  // 1. Recovery / unknown SAP state (highest safety priority — never show Resume when unknown!)
  if (recovery.hasSafetyBlock || pr.state === "needs_attention") {
    const label =
      recovery.unknownCount > 0
        ? `Неизвестно: ${recovery.unknownCount}`
        : recovery.recordedCount > 0 || recovery.remainingCount > 0
          ? `Записано ${recovery.recordedCount} из ${recovery.recordedCount + recovery.remainingCount}`
          : humanizeLimuMethodText(recovery.heading);

    const actions = (
      <>
        {recovery.canResume && onResumeMerge && (
          <PrActionBtn
            label={`Долить оставшиеся (${recovery.remainingCount})`}
            onRun={() => onResumeMerge(pr)}
            pendingLabel="Доливаем…"
            size="micro"
            variant="default"
          />
        )}
        {recovery.allowedActions.includes("reconcile") && onReconcile && (
          <PrActionBtn
            label="Сверить с SAP"
            onRun={() => onReconcile(pr)}
            pendingLabel="Сверяем…"
            size="micro"
            variant={recovery.primaryAction === "reconcile" ? "default" : "outline"}
          />
        )}
        {!recovery.canResume &&
          !recovery.allowedActions.includes("reconcile") &&
          recovery.allowedActions.includes("fix_with_agent") &&
          onFixWithAgent && (
            <PrActionBtn
              label="Исправить с агентом"
              onRun={() => onFixWithAgent(pr)}
              pendingLabel="Отправка…"
              size="micro"
              variant="outline"
            />
          )}
        {recovery.allowedActions.includes("accept_sap_state") &&
          !recovery.canResume &&
          !recovery.allowedActions.includes("reconcile") &&
          onAcceptSapState && (
            <PrActionBtn
              label="Принять состояние SAP"
              onRun={() => onAcceptSapState(pr)}
              pendingLabel="Принимаем…"
              size="micro"
              variant="ghost"
            />
          )}
      </>
    );

    return renderStrip({
      kind: recovery.hasSafetyBlock ? "recovery-blocked" : "needs-attention",
      toneCls: "bg-warning/10 text-warning-foreground dark:bg-warning/16",
      icon: <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />,
      text: <span className="font-medium tabular-nums">{label}</span>,
      action: actions,
      recoveryKind: recovery.kind,
    });
  }

  // 2. Active publication / reconciliation / checkpoint
  if (pr.state === "merging" || pr.state === "reconciling" || pr.state === "checkpoint_pending") {
    const pctVal = activeJob?.pct ?? mj?.pct;
    const pct =
      pr.state === "merging"
        ? Math.min(
            100,
            Math.max(
              6,
              typeof pctVal === "number"
                ? Math.round(pctVal)
                : totalSteps > 0
                  ? Math.round((completedSteps / totalSteps) * 100)
                  : 15,
            ),
          )
        : undefined;
    const label =
      pr.state === "reconciling"
        ? "Сверка с SAP…"
        : pr.state === "checkpoint_pending"
          ? "Ожидание локального чекпоинта"
          : totalSteps > 0
            ? `Запись в SAP  ${completedSteps} из ${totalSteps}`
            : "Запись в SAP…";
    return renderStrip({
      kind:
        pr.state === "reconciling"
          ? "reconciling"
          : pr.state === "checkpoint_pending"
            ? "checkpoint-pending"
            : "merging",
      toneCls: "bg-info/10 text-info-foreground dark:bg-info/16",
      icon: <LoaderCircleIcon aria-hidden className="size-3.5 shrink-0 sap-spinner" />,
      text: <span className="font-medium tabular-nums">{label}</span>,
      action:
        pr.state === "checkpoint_pending" && onReconcile ? (
          <PrActionBtn
            label="Завершить чекпоинт"
            onRun={() => onReconcile(pr)}
            pendingLabel="Сверяем…"
            size="micro"
            variant="outline"
          />
        ) : onOpenStepsTab ? (
          <SapButton onClick={onOpenStepsTab} size="micro" variant="ghost">
            Подробнее
          </SapButton>
        ) : undefined,
      progressPct: pct,
    });
  }

  // 3. Blocking parent PR or ATC policy blocker
  if (postAtcBlocker) {
    return renderStrip({
      kind: "stack-blocked",
      toneCls: "bg-error/10 text-error-foreground dark:bg-error/16",
      icon: <LayersIcon aria-hidden className="size-3.5 shrink-0" />,
      text: (
        <span id={`sap-post-atc-blocked-pr-${pr.number}`}>
          {formatBlockedByPostAtcMessage(postAtcBlocker, "child").replace(/\s*·\s*/g, " ")}
        </span>
      ),
      action: onOpenParentPr ? (
        <SapButton
          onClick={() => onOpenParentPr(postAtcBlocker.prNumber)}
          size="micro"
          variant="outline"
        >
          {`Открыть PR #${postAtcBlocker.prNumber}`}
        </SapButton>
      ) : undefined,
    });
  }

  if (selfPostAtcBlocked) {
    return renderStrip({
      kind: "post-atc-blocked",
      toneCls: "bg-error/10 text-error-foreground dark:bg-error/16",
      icon: <XCircleIcon aria-hidden className="size-3.5 shrink-0" />,
      text: <span className="font-medium">ATC блокирует публикацию</span>,
      action: onOpenAtcTab ? (
        <SapButton onClick={onOpenAtcTab} size="micro" variant="outline">
          <span>К ATC</span>
          <ArrowRightIcon aria-hidden className="size-3" />
        </SapButton>
      ) : undefined,
    });
  }

  if (isParentClosed && parentPrNumber !== undefined) {
    return renderStrip({
      kind: "stack-parent-closed",
      toneCls: "bg-warning/10 text-warning-foreground dark:bg-warning/16",
      icon: <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />,
      text: `Родительский PR #${parentPrNumber} закрыт`,
      action: (
        <>
          {onDetachDependency && (
            <PrActionBtn
              label="Отвязать"
              onRun={() => onDetachDependency(pr)}
              pendingLabel="Отвязываем…"
              size="micro"
              variant="outline"
            />
          )}
          {onRebindDependency && (
            <PrActionBtn
              label="Перепривязать"
              onRun={() => onRebindDependency(pr)}
              pendingLabel="Перепривязываем…"
              size="micro"
              variant="ghost"
            />
          )}
        </>
      ),
    });
  }

  if (isBlockedByParent && parentPrNumber !== undefined) {
    return renderStrip({
      kind: "stack-blocked",
      toneCls: "bg-muted/35 text-muted-foreground",
      icon: <LayersIcon aria-hidden className="size-3.5 shrink-0" />,
      text: `Ожидает публикации родительского PR #${parentPrNumber}`,
      action: onOpenParentPr ? (
        <SapButton onClick={() => onOpenParentPr(parentPrNumber)} size="micro" variant="ghost">
          <span>Открыть</span>
          <ArrowRightIcon aria-hidden className="size-3" />
        </SapButton>
      ) : undefined,
    });
  }

  // 4. Stale / foreign lock on open PR
  if (pr.state === "open" && staleState !== "none") {
    const isLock = staleState === "foreign-lock";
    const firstLock = foreignLock?.details[0];
    const lockText = firstLock
      ? `Блокировка ${firstLock.objectName ?? firstLock.label}${firstLock.transport ? ` (${firstLock.transport})` : ""}`
      : "Объект заблокирован другим запросом";
    return renderStrip({
      kind: isLock ? "foreign-lock" : "sync-conflict",
      toneCls: "bg-warning/10 text-warning-foreground dark:bg-warning/16",
      icon: <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />,
      text: isLock ? lockText : "Объект изменён в SAP",
      action:
        !isLock && onSyncBaseline ? (
          <PrActionBtn
            label="Синхронизировать"
            onRun={() => onSyncBaseline(pr)}
            pendingLabel="Синхронизация…"
            size="micro"
            variant="outline"
          />
        ) : onFixWithAgent ? (
          <PrActionBtn
            label="Решить в треде"
            onRun={() => onFixWithAgent(pr)}
            pendingLabel="Отправка…"
            size="micro"
            variant="outline"
          />
        ) : undefined,
    });
  }

  // 5. Operation failure or failed checks on open PR
  if (pr.state === "open" && recovery.kind === "zero_mutation_retry") {
    return renderStrip({
      kind: "open-retry",
      toneCls: "bg-error/10 text-error-foreground dark:bg-error/16",
      icon: <XCircleIcon aria-hidden className="size-3.5 shrink-0" />,
      text: humanizeLimuMethodText(recovery.description || recovery.heading),
    });
  }

  if (pr.state === "open" && checkSummary.failed.length > 0) {
    const failed = foreignLock
      ? checkSummary.failed.filter(
          (c) => !(isPreflightEtagCheck(c) && isPreflightEtagForeignLockFailure(c)),
        )
      : checkSummary.failed;
    if (failed.length > 0) {
      const names = failed.map((c) => formatCheckDisplayName(c)).join(", ");
      return renderStrip({
        kind: "checks-failed",
        toneCls: "bg-error/10 text-error-foreground dark:bg-error/16",
        icon: <XCircleIcon aria-hidden className="size-3.5 shrink-0" />,
        text: `Ошибка проверок: ${names}`,
        action: onRecheck ? (
          <PrActionBtn
            label="Проверить"
            onRun={() => onRecheck(pr)}
            pendingLabel="Проверяем…"
            size="micro"
            variant="outline"
          />
        ) : undefined,
      });
    }
  }

  if (shouldShowPendingTransportHint(pr)) {
    return renderStrip({
      kind: "empty-draft",
      toneCls: "bg-muted/30 text-muted-foreground",
      icon: <LayersIcon aria-hidden className="size-3.5 shrink-0" />,
      text: <span data-slot="sap-pr-empty-draft-hint">{EMPTY_DRAFT_TRANSPORT_HINT}</span>,
    });
  }

  // Merged (including warning-only post-ATC) and clean open PRs render 0px!
  return null;
}
