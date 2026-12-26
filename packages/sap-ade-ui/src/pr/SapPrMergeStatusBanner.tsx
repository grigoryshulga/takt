import {
  AlertTriangleIcon,
  ArrowRightIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  CircleIcon,
  LayersIcon,
  LoaderCircleIcon,
  XCircleIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import {
  formatBlockedByPostAtcMessage,
  isPostAtcRenderable,
  PostAtcSummaryCard,
} from "../atc/index";
import type {
  SapAtcFinding,
  SapBackgroundJob,
  SapPostAtcResult,
  SapPullRequest,
} from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton, type SapButtonSize, type SapButtonVariant } from "../core/ui/SapButton";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  deriveRecoveryPresentation,
  type RecoveryActionId,
  type RecoveryBadge,
} from "./deriveRecoveryPresentation";
import {
  formatSapPrForeignLockSummary,
  resolveSapPrForeignLockDetails,
  resolveSapPrStaleBannerState,
  type SapPrForeignLockSummary,
} from "./sapPrDataModel";
import {
  EMPTY_DRAFT_TRANSPORT_HINT,
  formatCheckDisplayName,
  formatSapPrEnv,
  humanizeLimuMethodText,
  isPreflightEtagCheck,
  isPreflightEtagForeignLockFailure,
  resolvePrTransportCode,
  shouldShowPendingTransportHint,
  summarizePrChecks,
  visiblePrChecks,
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
  onOpenTransport: (trkorr: string) => void;
  onOpenParentPr: (parentPrNumber: number) => void;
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

const BADGE_CLS: Record<RecoveryBadge["tone"], string> = {
  warning: "border-warning/35 bg-warning/10 text-warning-foreground dark:bg-warning/18",
  error: "border-error/35 bg-error/10 text-error-foreground dark:bg-error/18",
  info: "border-info/30 bg-info/8 text-info-foreground dark:bg-info/16",
  muted: "border-border/60 bg-background/70 text-muted-foreground",
};
const POST_ATC_CLS: Record<string, string> = {
  warning: "bg-warning/8 dark:bg-warning/16",
  error: "bg-warning/8 dark:bg-warning/16",
  action_required: "bg-error/8 dark:bg-error/16",
  pending: "bg-muted/25",
  running: "bg-muted/25",
};

const lockHeading = (s: SapPrForeignLockSummary) =>
  s.details.every((d) => Boolean(d.method))
    ? s.details.length === 1
      ? "Заблокированный метод"
      : "Заблокированные методы"
    : "Заблокированный объект";

function stepLabel(step: Readonly<Record<string, unknown>>, idx: number): string {
  for (const k of ["label", "title", "summary", "operation"])
    if (typeof step[k] === "string" && step[k].trim())
      return humanizeLimuMethodText(step[k].trim());
  const parts = [step.kind, step.target ?? step.objectName]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map((v) => v.trim());
  return humanizeLimuMethodText(parts.join(" ")) || `Шаг ${idx + 1}`;
}

function ActionBtn({
  onRun,
  label,
  pendingLabel,
  size = "compact",
  variant = "outline",
}: {
  readonly onRun: () => Promise<void> | void;
  readonly label: string;
  readonly pendingLabel: string;
  readonly size?: SapButtonSize;
  readonly variant?: SapButtonVariant;
}) {
  const act = useAsyncAction(async () => void (await onRun()));
  return (
    <SapButton
      actionStatus={act.status}
      onClick={() => void act.run()}
      pending={act.pending}
      pendingLabel={pendingLabel}
      size={size}
      variant={variant}
    >
      {label}
    </SapButton>
  );
}

function ForeignLockList({ summary }: { readonly summary: SapPrForeignLockSummary }) {
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs leading-relaxed"
      data-slot="sap-pr-foreign-lock-details"
    >
      {summary.details.map((d, i) => (
        <span
          className="inline-flex max-w-full min-w-0 flex-wrap items-baseline"
          key={`${d.objectName ?? ""}:${d.method ?? ""}:${d.transport ?? ""}`}
        >
          <span className="min-w-0 break-words font-mono font-medium">{d.label}</span>
          {d.transport && (
            <span className="ml-1 shrink-0 font-mono text-muted-foreground tabular-nums">{`(запрос ${d.transport})`}</span>
          )}
          {i < summary.details.length - 1 && (
            <span aria-hidden className="text-muted-foreground">
              ,
            </span>
          )}
        </span>
      ))}
    </div>
  );
}

function ExpandableSteps({
  recorded,
  remaining,
  expanded,
  onToggle,
  prefixText,
}: {
  readonly recorded: readonly Readonly<Record<string, unknown>>[];
  readonly remaining: readonly Readonly<Record<string, unknown>>[];
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly prefixText?: string | undefined;
}) {
  const hasSteps = recorded.length > 0 || remaining.length > 0;
  if (!hasSteps && !prefixText) return null;
  const rows = [
    ...recorded.map((s, i) => ({ s, i, rec: true })),
    ...remaining.map((s, i) => ({ s, i: recorded.length + i, rec: false })),
  ];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
        {prefixText && <span>{prefixText}</span>}
        {hasSteps && (
          <button
            aria-expanded={expanded}
            className="inline-flex cursor-pointer items-center gap-0.5 font-medium text-foreground text-xs hover:underline"
            data-slot="sap-pr-toggle-steps"
            onClick={onToggle}
            type="button"
          >
            <span>Показать шаги</span>
            {expanded ? (
              <ChevronUpIcon aria-hidden className="size-3.5" />
            ) : (
              <ChevronDownIcon aria-hidden className="size-3.5" />
            )}
          </button>
        )}
      </div>
      {expanded && hasSteps && (
        <div
          className="divide-y divide-border/50 rounded-md border border-border/60 bg-background/70 text-xs"
          data-slot="sap-pr-steps-list"
        >
          {rows.map(({ s, i, rec }) => (
            <div
              className={cn(
                "flex items-center gap-2 px-2.5 py-1.5",
                rec ? "text-success-foreground" : "text-muted-foreground",
              )}
              key={`${rec ? "rec" : "rem"}:${typeof s.id === "string" ? s.id : stepLabel(s, i)}`}
            >
              {rec ? (
                <CheckIcon aria-hidden className="size-3.5 shrink-0" />
              ) : (
                <CircleIcon aria-hidden className="size-3.5 shrink-0" />
              )}
              <span className="truncate">{stepLabel(s, i)}</span>
            </div>
          ))}
        </div>
      )}
    </>
  );
}

export function SapPrMergeStatusBanner({
  pr,
  activeJob,
  childPrNumbers,
  onResumeMerge,
  onAcceptSapState,
  onReconcile,
  onFixWithAgent,
  onRecheck,
  onOpenTransport,
  onOpenParentPr,
  onDetachDependency,
  onRebindDependency,
  onPostAtcRerun,
  onFixPostAtcWithAgent,
  onOpenAtcFinding,
  className,
}: SapPrMergeStatusBannerProps) {
  const [stepsExpanded, setStepsExpanded] = useState(false);

  const env = formatSapPrEnv(pr.baseEnv);
  const transport = resolvePrTransportCode(pr, activeJob);
  const mj = pr.mergeJob ?? pr.lastMergeJob;
  const completedSteps = activeJob?.completedSteps ?? mj?.completedSteps ?? 0;
  const totalSteps = activeJob?.totalSteps ?? mj?.totalSteps ?? 0;
  const resumeAttempt = activeJob?.resumeAttempt ?? mj?.resumeAttempt;
  const maxResumeAttempts = activeJob?.maxResumeAttempts ?? mj?.maxResumeAttempts;
  const isResuming =
    pr.state === "merging" &&
    (activeJob?.phase === "resuming" || mj?.phase === "resuming" || (resumeAttempt ?? 0) > 0);

  const recovery = deriveRecoveryPresentation(pr, activeJob);
  const staleState = recovery.hasSafetyBlock ? "none" : resolveSapPrStaleBannerState(pr, activeJob);
  const foreignLock =
    staleState === "foreign-lock"
      ? formatSapPrForeignLockSummary(resolveSapPrForeignLockDetails(pr, activeJob))
      : null;

  const mem = pr.stack?.membership;
  const postAtcBlocker = pr.blockedByPostAtc;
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

  const childIds = mem?.childPrIds;
  const resolvedChildren = childPrNumbers?.length
    ? childPrNumbers
    : pr.stack?.layers && childIds?.length
      ? pr.stack.layers.filter((l) => childIds.includes(l.prId)).map((l) => l.prNumber)
      : [];

  const checkSummary = summarizePrChecks(pr.checks);
  const checksJobActive =
    activeJob?.kind === "pr_checks" &&
    (activeJob.state === "queued" || activeJob.state === "running");

  const actionMeta: Record<
    RecoveryActionId,
    { cb: PrCb | undefined; label: string; pending: string; variant: "outline" | "ghost" }
  > = {
    resume: {
      cb: recovery.canResume ? onResumeMerge : undefined,
      label: `Долить оставшиеся (${recovery.remainingCount})`,
      pending: "Доливаем…",
      variant: "outline",
    },
    fix_with_agent: {
      cb: onFixWithAgent,
      label: "Исправить с агентом",
      pending: "Передаём агенту…",
      variant: "outline",
    },
    accept_sap_state: {
      cb: onAcceptSapState,
      label: "Принять состояние SAP",
      pending: "Принимаем…",
      variant: "outline",
    },
    reconcile: {
      cb: onReconcile,
      label: recovery.reconcileLabel,
      pending: "Сверяем…",
      variant: "ghost",
    },
  };
  const recoveryButtons = recovery.allowedActions.flatMap((id) => {
    const m = actionMeta[id];
    return m.cb
      ? [
          <ActionBtn
            key={id}
            label={m.label}
            onRun={() => m.cb!(pr)}
            pendingLabel={m.pending}
            variant={id === recovery.primaryAction ? "default" : m.variant}
          />,
        ]
      : [];
  });

  const blocks: ReactNode[] = [];
  const pushStrip = (kind: string, cls: string, body: ReactNode, extra?: Record<string, string>) =>
    blocks.push(
      <div
        className={cn("border-b border-border/60 px-3", cls)}
        data-banner-kind={kind}
        key={kind}
        {...extra}
      >
        {body}
      </div>,
    );

  if (shouldShowPendingTransportHint(pr)) {
    pushStrip(
      "empty-draft",
      "flex flex-wrap items-center justify-between gap-2 bg-muted/35 py-2 text-xs text-muted-foreground",
      <span data-slot="sap-pr-empty-draft-hint">{EMPTY_DRAFT_TRANSPORT_HINT}</span>,
    );
  }

  // 1. Primary lifecycle strip
  if (pr.state === "merging" && isResuming) {
    const parts = [
      totalSteps > 0 ? `${completedSteps}/${totalSteps}` : "",
      resumeAttempt && maxResumeAttempts ? `попытка ${resumeAttempt}/${maxResumeAttempts}` : "",
    ].filter(Boolean);
    const heading =
      parts.length > 0 ? `Продолжаем публикацию (${parts.join(" · ")})` : "Продолжаем публикацию…";
    const pctVal = activeJob?.pct ?? mj?.pct;
    const pct = Math.min(
      100,
      Math.max(
        6,
        typeof pctVal === "number"
          ? Math.round(pctVal)
          : totalSteps > 0
            ? Math.round((completedSteps / totalSteps) * 100)
            : 10,
      ),
    );
    pushStrip(
      "resuming",
      "flex flex-col gap-2 bg-info/8 py-2.5 dark:bg-info/16",
      <>
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <LoaderCircleIcon
              aria-hidden
              className="size-4 shrink-0 sap-spinner text-info-foreground"
            />
            <span className="truncate">{heading}</span>
          </div>
          {transport && (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          )}
        </div>
        <div
          aria-label={heading}
          aria-valuemax={100}
          aria-valuemin={0}
          aria-valuenow={pct}
          className="h-1 w-full overflow-hidden rounded-full bg-border/60"
          role="progressbar"
        >
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200 ease-out"
            style={{ width: `${pct}%` }}
          />
        </div>
      </>,
    );
  } else if (pr.state === "merging") {
    pushStrip(
      "merging",
      "bg-info/8 py-2.5 dark:bg-info/16",
      <SapPhasedProgressBar
        completedSteps={completedSteps}
        job={activeJob}
        label={
          activeJob?.label ||
          mj?.label ||
          (totalSteps > 0
            ? `Публикация в SAP (${completedSteps} из ${totalSteps})`
            : "Публикация в SAP…")
        }
        pct={activeJob?.pct ?? mj?.pct}
        phase={activeJob?.phase ?? mj?.phase ?? "executing"}
        state="running"
        totalSteps={totalSteps}
        variant="detail"
      />,
    );
  } else if (pr.state === "reconciling") {
    pushStrip(
      "reconciling",
      "flex flex-col gap-1 bg-info/8 py-2.5 dark:bg-info/16",
      <>
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-info-foreground">
            <LoaderCircleIcon aria-hidden className="size-4 shrink-0 sap-spinner" />
            <span>Сверка с SAP и CTS…</span>
          </div>
          <span className="shrink-0 text-2xs text-muted-foreground">после обрыва связи</span>
        </div>
        <div className="text-xs text-muted-foreground">
          Проверяем фактическое состояние объектов в системе
        </div>
      </>,
    );
  } else if (pr.state === "checkpoint_pending") {
    const err = pr.pendingCheckpoint?.lastError?.trim();
    pushStrip(
      "checkpoint-pending",
      "flex flex-col gap-2 bg-info/8 py-2.5 dark:bg-info/16",
      <>
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-info-foreground">
            <LoaderCircleIcon aria-hidden className="size-4 shrink-0 sap-spinner" />
            <span>Публикация в SAP подтверждена · ожидание чекпоинта</span>
          </div>
          {transport && (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          )}
        </div>
        <div className="text-xs text-muted-foreground">
          {err
            ? `Повторная публикация в SAP не требуется. Не удалось завершить локальный чекпоинт: ${err}`
            : "Объекты уже опубликованы в SAP; ожидается завершение локального чекпоинта."}
        </div>
        {onReconcile && (
          <div className="flex flex-wrap items-center gap-2">
            <ActionBtn
              label="Завершить чекпоинт"
              onRun={() => onReconcile(pr)}
              pendingLabel="Сверяем…"
            />
          </div>
        )}
      </>,
    );
  } else if (pr.state === "open" && recovery.kind === "zero_mutation_retry") {
    pushStrip(
      "open-retry",
      "flex flex-wrap items-center justify-between gap-3 bg-muted/40 py-2.5",
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="font-medium text-foreground text-xs">
          {humanizeLimuMethodText(recovery.heading)}
        </div>
        {recovery.description && (
          <div className="text-xs text-muted-foreground">
            {humanizeLimuMethodText(recovery.description)}
          </div>
        )}
      </div>,
    );
  } else if (pr.state === "open" && foreignLock) {
    pushStrip(
      "foreign-lock",
      "flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 bg-muted/30 py-2 text-xs text-foreground",
      <>
        <span className="shrink-0 font-medium text-muted-foreground">{`${lockHeading(foreignLock)}:`}</span>
        <ForeignLockList summary={foreignLock} />
      </>,
    );
  } else if (recovery.hasSafetyBlock || pr.state === "needs_attention") {
    const isSafety = recovery.hasSafetyBlock;
    pushStrip(
      isSafety ? "recovery-blocked" : "needs-attention",
      "flex flex-col gap-2 bg-warning/8 py-2.5 dark:bg-warning/16",
      <>
        <div className="flex items-start justify-between gap-2 text-xs">
          <div
            className={cn(
              "flex min-w-0 gap-1.5 font-medium text-warning-foreground",
              isSafety ? "items-start" : "items-center",
            )}
          >
            <AlertTriangleIcon
              aria-hidden
              className={cn("size-4 shrink-0", isSafety && "mt-0.5")}
            />
            <span className={isSafety ? "min-w-0 break-words" : "truncate"}>
              {humanizeLimuMethodText(recovery.heading)}
            </span>
          </div>
          {transport && (
            <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
              {transport}
            </span>
          )}
        </div>
        {isSafety && recovery.badges.length > 0 && (
          <div
            className="flex flex-wrap items-center gap-1.5 text-2xs tabular-nums"
            data-slot="sap-pr-recovery-badges"
          >
            {recovery.badges.map((b) => (
              <span
                className={cn("rounded-sm border px-2 py-0.5 font-medium", BADGE_CLS[b.tone])}
                data-badge-id={b.id}
                key={b.id}
              >
                {b.label}
              </span>
            ))}
          </div>
        )}
        {isSafety && (
          <div className="min-w-0 break-words text-xs text-muted-foreground leading-relaxed">
            {humanizeLimuMethodText(recovery.description)}
          </div>
        )}
        {isSafety && recovery.hint && (
          <div
            className="min-w-0 break-words text-xs text-foreground/90 leading-relaxed"
            data-slot="sap-pr-recovery-hint"
          >
            {recovery.hint}
          </div>
        )}
        {!isSafety && foreignLock && (
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5 text-2xs text-foreground/90 leading-relaxed">
            <span className="font-medium text-warning-foreground">{`${lockHeading(foreignLock)}:`}</span>
            <ForeignLockList summary={foreignLock} />
          </div>
        )}
        <ExpandableSteps
          expanded={stepsExpanded}
          onToggle={() => setStepsExpanded((p) => !p)}
          prefixText={
            isSafety
              ? undefined
              : `Записано: ${recovery.recordedCount} · Осталось: ${recovery.remainingCount}`
          }
          recorded={recovery.recordedItems}
          remaining={recovery.remainingItems}
        />
        {(isSafety ? recoveryButtons.length > 0 : true) && (
          <div className="flex flex-wrap items-center gap-2" data-slot="sap-pr-recovery-actions">
            {recoveryButtons}
          </div>
        )}
      </>,
      { "data-recovery-kind": recovery.kind },
    );
  } else if (pr.state === "merged") {
    pushStrip(
      "merged",
      "flex flex-col gap-1 bg-success/8 py-2.5 dark:bg-success/16",
      <>
        <div className="flex items-center justify-between gap-2 text-xs">
          <div className="flex min-w-0 items-center gap-1.5 font-medium text-success-foreground">
            <CheckIcon aria-hidden className="size-4 shrink-0" />
            <span>{`Опубликовано в ${env}`}</span>
          </div>
          {transport &&
            (onOpenTransport ? (
              <button
                className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 font-mono text-xs text-success-foreground tabular-nums hover:underline"
                data-slot="sap-pr-transport-link"
                onClick={() => onOpenTransport(transport)}
                type="button"
              >
                <span>{transport}</span>
                <ArrowUpRightIcon aria-hidden className="size-3.5" />
              </button>
            ) : (
              <span className="shrink-0 font-mono text-xs text-success-foreground tabular-nums">
                {transport}
              </span>
            ))}
        </div>
        {resolvedChildren.length > 0 && (
          <div className="text-xs text-muted-foreground">{`Разблокирован дочерний ${resolvedChildren.map((n) => `PR #${n}`).join(", ")}`}</div>
        )}
      </>,
    );
  }

  // Post-ATC strip
  const postAtc = pr.postAtc;
  if (
    env === "DEV" &&
    (pr.state === "merged"
      ? !postAtc || isPostAtcRenderable(postAtc)
      : (pr.state === "open" || pr.state === "merging") &&
        Boolean(postAtc) &&
        isPostAtcRenderable(postAtc))
  ) {
    pushStrip(
      "post-atc",
      cn("py-2.5", POST_ATC_CLS[postAtc?.status ?? "skipped"] ?? "bg-muted/20"),
      <PostAtcSummaryCard
        onFixWithAgent={
          onFixPostAtcWithAgent
            ? async (f, cur) => void (await onFixPostAtcWithAgent(pr, f, cur))
            : undefined
        }
        onOpenFinding={onOpenAtcFinding}
        onRetryExternal={onPostAtcRerun ? (v) => onPostAtcRerun(pr, v) : undefined}
        postAtc={postAtc}
        pr={pr}
        profile={{ system: env, client: "" }}
        showEmptyRow
        source="pr"
        workspaceId={pr.workspaceId}
      />,
    );
  }

  // 2. Stack dependency banners
  if (postAtcBlocker) {
    pushStrip(
      "stack-blocked",
      "flex flex-wrap items-center justify-between gap-2 bg-error/8 py-2 text-xs dark:bg-error/16",
      <>
        <div className="flex min-w-0 items-center gap-1.5 text-error-foreground">
          <LayersIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="min-w-0 break-words" id={`sap-post-atc-blocked-pr-${pr.number}`}>
            {formatBlockedByPostAtcMessage(postAtcBlocker, "child")}
          </span>
        </div>
        {onOpenParentPr && (
          <SapButton
            onClick={() => onOpenParentPr(postAtcBlocker.prNumber)}
            size="xs"
            variant="outline"
          >
            {`Открыть PR #${postAtcBlocker.prNumber}`}
          </SapButton>
        )}
      </>,
    );
  } else if (isParentClosed && parentPrNumber !== undefined) {
    pushStrip(
      "stack-parent-closed",
      "flex flex-wrap items-center justify-between gap-2 bg-warning/8 py-2 text-xs dark:bg-warning/16",
      <>
        <div className="flex min-w-0 items-center gap-1.5 text-warning-foreground">
          <AlertTriangleIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{`Родительский PR #${parentPrNumber} закрыт без публикации`}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {onDetachDependency && (
            <ActionBtn
              label="Отвязать зависимость"
              onRun={() => onDetachDependency(pr)}
              pendingLabel="Отвязываем…"
              size="xs"
            />
          )}
          {onRebindDependency && (
            <ActionBtn
              label="Перепривязать"
              onRun={() => onRebindDependency(pr)}
              pendingLabel="Перепривязываем…"
              size="xs"
              variant="ghost"
            />
          )}
        </div>
      </>,
    );
  } else if (isBlockedByParent && parentPrNumber !== undefined) {
    const layer = mem && mem.totalInChain > 1 ? ` (слой ${mem.depth} из ${mem.totalInChain})` : "";
    pushStrip(
      "stack-blocked",
      "flex flex-wrap items-center justify-between gap-2 bg-muted/35 py-2 text-xs",
      <>
        <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
          <LayersIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{`Ожидает публикации родительского PR #${parentPrNumber}${layer}`}</span>
        </div>
        {onOpenParentPr && (
          <SapButton onClick={() => onOpenParentPr(parentPrNumber)} size="xs" variant="ghost">
            <span>{`PR #${parentPrNumber}`}</span>
            <ArrowRightIcon aria-hidden className="size-3.5" />
          </SapButton>
        )}
      </>,
    );
  } else if (pr.state === "open" && resolvedChildren.length > 0 && parentPrNumber === undefined) {
    pushStrip(
      "stack-root-hint",
      "flex items-center gap-1.5 bg-muted/25 py-1.5 text-xs text-muted-foreground",
      <>
        <LayersIcon aria-hidden className="size-3.5 shrink-0" />
        <span>{`После публикации разблокируются: ${resolvedChildren.map((n) => `PR #${n}`).join(", ")}`}</span>
      </>,
    );
  }

  // 3. Background pr_checks banner (when open)
  if (pr.state === "open" && (checkSummary.hasActive || checksJobActive)) {
    const checks = visiblePrChecks(pr.checks);
    pushStrip(
      "checks-running",
      "flex flex-col gap-1.5 bg-muted/30 py-2 text-xs",
      <>
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-medium text-foreground tabular-nums">
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 sap-spinner text-info-foreground"
            />
            <span>
              {checkSummary.total > 0
                ? `Проверки выполняются (${checkSummary.completed}/${checkSummary.total})`
                : "Проверки выполняются…"}
            </span>
          </div>
          <span className="text-2xs text-muted-foreground">фоновый прогон</span>
        </div>
        {checks.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs">
            {checks.map((c, idx) => {
              const [done, run, fail] = [
                c.status === "success",
                c.status === "running",
                c.status === "failure" || c.status === "action-required",
              ];
              return (
                <span
                  className={cn(
                    "inline-flex items-center gap-1",
                    done
                      ? "text-success-foreground"
                      : fail
                        ? "text-error-foreground"
                        : run
                          ? "text-foreground"
                          : "text-muted-foreground",
                  )}
                  key={c.id ?? c.kind ?? c.name ?? idx}
                >
                  {done ? (
                    <CheckIcon aria-hidden className="size-3 shrink-0" />
                  ) : run ? (
                    <LoaderCircleIcon aria-hidden className="size-3 shrink-0 sap-spinner" />
                  ) : fail ? (
                    <XCircleIcon aria-hidden className="size-3 shrink-0" />
                  ) : (
                    <CircleIcon aria-hidden className="size-2.5 shrink-0 opacity-60" />
                  )}
                  <span>{formatCheckDisplayName(c)}</span>
                </span>
              );
            })}
          </div>
        )}
      </>,
    );
  } else if (pr.state === "open" && checkSummary.failed.length > 0) {
    const failed = foreignLock
      ? checkSummary.failed.filter(
          (c) => !(isPreflightEtagCheck(c) && isPreflightEtagForeignLockFailure(c)),
        )
      : checkSummary.failed;
    if (failed.length > 0) {
      const names = failed
        .map((c) =>
          c.summary
            ? `${formatCheckDisplayName(c)} (${humanizeLimuMethodText(c.summary)})`
            : formatCheckDisplayName(c),
        )
        .join(", ");
      pushStrip(
        "checks-failed",
        "flex flex-wrap items-center justify-between gap-2 bg-error/8 py-2 text-xs dark:bg-error/16",
        <>
          <div className="flex min-w-0 flex-1 items-center gap-1.5 text-error-foreground">
            <XCircleIcon aria-hidden className="size-3.5 shrink-0" />
            <span className="truncate">{`${failed.length === 1 ? "Не пройдена" : "Не пройдено"} ${failed.length} из ${checkSummary.total}: ${names}`}</span>
          </div>
          {onRecheck && (
            <ActionBtn
              label="Перепроверить"
              onRun={() => onRecheck(pr)}
              pendingLabel="Проверяем…"
              size="xs"
            />
          )}
        </>,
      );
    }
  }

  return blocks.length === 0 ? null : (
    <section
      aria-label="Статус публикации SAP PR"
      className={cn("flex min-w-0 flex-col", className)}
      data-pr-number={pr.number}
      data-pr-state={pr.state}
      data-slot="sap-pr-merge-status-banner"
    >
      {blocks}
    </section>
  );
}
