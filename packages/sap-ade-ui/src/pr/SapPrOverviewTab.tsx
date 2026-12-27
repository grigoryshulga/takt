import {
  AlertTriangleIcon,
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  LoaderCircleIcon,
  MessageSquareTextIcon,
  RefreshCwIcon,
  XCircleIcon,
  XIcon,
} from "lucide-react";
import type { ReactElement } from "react";
import type { SapPrComment, SapPullRequest } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapMarkdown } from "../core/ui/SapMarkdown";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import type { NormalizedAbapUnitResult } from "../inspector/abapUnitModel";
import type { deriveRecoveryPresentation } from "./deriveRecoveryPresentation";
import { formatRecoveryStepLabel, PrActionBtn, PrCheckStatusIcon } from "./prUiPrimitives";
import { SapPrActivityComments } from "./SapPrActivityComments";
import type { SapPrAtcSnapshot } from "./sapPrDataModel";
import {
  cleanProfileLabel,
  formatCheckDisplayName,
  formatCheckStatusLabel,
  formatSapPrAtcCountRu,
  formatSapPrFailuresCountRu,
  formatSapPrFilesCountRu,
  formatSapPrStepsCountRu,
  makeCanonicalEnvProfile,
  normalizePrCheckStatus,
  visiblePrChecks,
} from "./sapPrFormatting";
import { SapPrRecoveryCard, type SapPrRecoveryStepItem } from "./SapPrRecoveryCard";
import {
  SapPrVersionCompareCard,
  type SapPrVersionCompareCardProps,
} from "./SapPrVersionCompareCard";
import type { SapPrWorkspaceTab } from "./SapPrWorkspace";

export interface SapPrOverviewTabProps {
  readonly pr: SapPullRequest | null;
  readonly baseEnv: "DEV" | "TEST" | "PRD";
  readonly canOperate: boolean;
  readonly changedFiles: number;
  readonly additions: number;
  readonly deletions: number;
  readonly planStepCount: number;
  readonly effectiveAtc: SapPrAtcSnapshot;
  readonly normalizedUnit: NormalizedAbapUnitResult | null;
  readonly unitLoading: boolean;
  readonly unitFailed: boolean;
  readonly failedTestCount: number;
  readonly comments: readonly SapPrComment[];
  readonly activityError: string | null;
  readonly recovery: ReturnType<typeof deriveRecoveryPresentation> | null;
  readonly showRecoveryCard: boolean;
  readonly versionCompare: SapPrVersionCompareCardProps | null;
  readonly showVersionCompareClose: boolean;
  readonly onCloseVersionCompare: () => void;
  readonly pendingDraftCount: number;
  readonly renderReviewPopover: (
    trigger: ReactElement,
    controlled?: boolean,
  ) => ReactElement | null;
  readonly onSelectTab: (tab: SapPrWorkspaceTab) => void;
  readonly onOpenParentPr?: ((parentPrNumber: number) => void) | undefined;
  readonly onRecheck?: (() => Promise<void>) | undefined;
  readonly onReconcile?: (() => Promise<void>) | undefined;
  readonly onResumeMerge?: (() => Promise<void>) | undefined;
  readonly onAcceptSapState?: (() => Promise<void>) | undefined;
  readonly onFixWithAgent?: (() => Promise<void>) | undefined;
  readonly onAddComment?: ((body: string) => Promise<void>) | undefined;
}

function buildRecoverySteps(
  r: ReturnType<typeof deriveRecoveryPresentation>,
): readonly SapPrRecoveryStepItem[] {
  const items: SapPrRecoveryStepItem[] = [
    ...r.recordedItems.map((s, i) => ({
      id: typeof s.id === "string" ? s.id : `rec-${i}`,
      label: formatRecoveryStepLabel(s, i, true),
      status: "recorded" as const,
    })),
    ...r.remainingItems.map((s, i) => ({
      id: typeof s.id === "string" ? s.id : `rem-${i}`,
      label: formatRecoveryStepLabel(s, r.recordedItems.length + i, true),
      status: r.kind === "conflict" ? ("conflict" as const) : ("remaining" as const),
    })),
  ];
  if (r.unknownCount > 0 && !items.some((i) => i.status === "unknown")) {
    items.push({
      id: "unknown-outcome",
      label: `Неподтверждённые шаги (${r.unknownCount})`,
      status: "unknown",
    });
  }
  return items;
}

const reviewBadgeOf = (
  decision?: string,
): { label: string; variant: "success" | "warning" | "secondary" } => {
  const d = (decision ?? "").trim().toLowerCase();
  if (d === "approve" || d === "approved") return { label: "Одобрено", variant: "success" };
  if (d === "request-changes" || d === "changes_requested")
    return { label: "Требует правок", variant: "warning" };
  return { label: "Ожидает ревью", variant: "secondary" };
};

export function SapPrOverviewTab(p: SapPrOverviewTabProps) {
  const { pr, baseEnv, effectiveAtc, normalizedUnit } = p;
  const prChecks = visiblePrChecks(pr?.checks);
  const planStepCount = p.planStepCount;
  const humanProfile = cleanProfileLabel(pr?.profileId, baseEnv);
  const parentPrNumber = pr?.stack?.membership?.parentPrNumber ?? pr?.dependsOnNumber;
  const reviewDecision = reviewBadgeOf(pr?.reviewDecision);

  const atcRowStatus = (() => {
    if (effectiveAtc.status === "running") {
      return {
        label: "Проверяем…",
        tone: "text-info-foreground",
        icon: (
          <LoaderCircleIcon
            aria-hidden
            className="size-3.5 shrink-0 sap-spinner text-info-foreground"
          />
        ),
      };
    }
    if (effectiveAtc.status === "error") {
      return {
        label: "Ошибка",
        tone: "text-error-foreground",
        icon: <XCircleIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />,
      };
    }
    if (effectiveAtc.source !== "none" && effectiveAtc.summary.total > 0) {
      return {
        label: formatSapPrAtcCountRu(effectiveAtc.summary.total),
        tone:
          effectiveAtc.status === "action_required" || effectiveAtc.summary.p1 > 0
            ? "text-error-foreground"
            : "text-warning-foreground",
        icon: (
          <AlertTriangleIcon
            aria-hidden
            className={cn(
              "size-3.5 shrink-0",
              effectiveAtc.status === "action_required" || effectiveAtc.summary.p1 > 0
                ? "text-error-foreground"
                : "text-warning-foreground",
            )}
          />
        ),
      };
    }
    if (effectiveAtc.source !== "none" && effectiveAtc.status === "passed") {
      return {
        label: "Без замечаний",
        tone: "text-success-foreground",
        icon: <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />,
      };
    }
    return {
      label: "Не запускалась",
      tone: "text-muted-foreground",
      icon: <CircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
    };
  })();

  const unitRowStatus = (() => {
    if (p.unitLoading) {
      return {
        label: "Проверяем…",
        tone: "text-info-foreground",
        icon: (
          <LoaderCircleIcon
            aria-hidden
            className="size-3.5 shrink-0 sap-spinner text-info-foreground"
          />
        ),
      };
    }
    if (p.failedTestCount > 0 || p.unitFailed) {
      return {
        label: p.failedTestCount > 0 ? formatSapPrFailuresCountRu(p.failedTestCount) : "Ошибка",
        tone: "text-error-foreground",
        icon: <XCircleIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />,
      };
    }
    if (normalizedUnit) {
      if (normalizedUnit.testsFound && normalizedUnit.summary.passed > 0) {
        return {
          label: "Пройдены",
          tone: "text-success-foreground",
          icon: <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />,
        };
      }
      return {
        label: "Нет тестов",
        tone: "text-muted-foreground",
        icon: <CircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
      };
    }
    return {
      label: "Не запускались",
      tone: "text-muted-foreground",
      icon: <CircleIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />,
    };
  })();

  const checksSection = (
    <section className="flex min-w-0 flex-col gap-1.5" data-slot="sap-pr-overview-checks">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-muted-foreground text-xs">Проверки</h3>
        {pr && p.canOperate && p.onRecheck && (
          <PrActionBtn
            dataSlot="sap-pr-overview-recheck"
            icon={<RefreshCwIcon aria-hidden className="size-3" />}
            label="Проверить"
            onRun={p.onRecheck}
            pendingLabel="Проверяем…"
            size="micro"
            variant="ghost"
          />
        )}
      </div>
      <div className="flex flex-col divide-y divide-border/50 text-xs">
        {prChecks.map((c, i) => {
          const st = normalizePrCheckStatus(c.status ?? c.state);
          return (
            <div
              className="flex min-w-0 items-center justify-between gap-2 py-1.5"
              key={c.id ?? c.kind ?? c.name ?? i}
            >
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <PrCheckStatusIcon colored status={st} />
                <span className="truncate text-foreground">{formatCheckDisplayName(c)}</span>
              </span>
              <span
                className={cn(
                  "shrink-0 text-2xs",
                  st === "success"
                    ? "text-success-foreground"
                    : st === "failure"
                      ? "text-error-foreground"
                      : st === "running"
                        ? "text-info-foreground"
                        : "text-muted-foreground",
                )}
              >
                {formatCheckStatusLabel(c.status ?? c.state)}
              </span>
            </div>
          );
        })}

        <button
          className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-pr-overview-atc-row"
          onClick={() => p.onSelectTab("atc")}
          type="button"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {atcRowStatus.icon}
            <span className="text-foreground">ATC</span>
          </span>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 text-2xs tabular-nums",
              atcRowStatus.tone,
            )}
          >
            <span>{atcRowStatus.label}</span>
            <ChevronRightIcon aria-hidden className="size-3 opacity-70" />
          </span>
        </button>

        <button
          className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-pr-overview-unit-row"
          onClick={() => p.onSelectTab("tests")}
          type="button"
        >
          <span className="inline-flex min-w-0 items-center gap-1.5">
            {unitRowStatus.icon}
            <span className="text-foreground">ABAP Unit</span>
          </span>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-0.5 text-2xs tabular-nums",
              unitRowStatus.tone,
            )}
          >
            <span>{unitRowStatus.label}</span>
            <ChevronRightIcon aria-hidden className="size-3 opacity-70" />
          </span>
        </button>
      </div>
    </section>
  );

  const changesSection = (
    <section className="flex min-w-0 flex-col gap-1.5" data-slot="sap-pr-overview-changes">
      <h3 className="font-medium text-muted-foreground text-xs">Изменения</h3>
      <div className="flex flex-col divide-y divide-border/50 text-xs">
        <button
          className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          data-slot="sap-pr-overview-code-link"
          onClick={() => p.onSelectTab("code")}
          type="button"
        >
          <span className="inline-flex min-w-0 items-center gap-2 font-mono text-2xs tabular-nums">
            <span className="font-sans text-xs text-foreground">
              {formatSapPrFilesCountRu(p.changedFiles)}
            </span>
            {(p.additions > 0 || p.deletions > 0) && (
              <span className="inline-flex items-center gap-1.5">
                {p.additions > 0 && (
                  <span className="text-[var(--color-diff-addition-foreground)]">{`+${p.additions}`}</span>
                )}
                {p.deletions > 0 && (
                  <span className="text-[var(--color-diff-deletion-foreground)]">{`−${p.deletions}`}</span>
                )}
              </span>
            )}
          </span>
          <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-primary">
            <span>К коду</span>
            <ChevronRightIcon aria-hidden className="size-3" />
          </span>
        </button>

        {planStepCount > 0 && (
          <button
            className="flex w-full cursor-pointer items-center justify-between gap-2 py-1.5 text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-slot="sap-pr-overview-steps-link"
            onClick={() => p.onSelectTab("steps")}
            type="button"
          >
            <span className="text-foreground tabular-nums">
              {formatSapPrStepsCountRu(planStepCount)}
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 text-2xs text-primary">
              <span>Все операции</span>
              <ChevronRightIcon aria-hidden className="size-3" />
            </span>
          </button>
        )}
      </div>
    </section>
  );

  return (
    <div
      className="min-h-0 min-w-0 flex-1 overflow-y-auto"
      data-slot="sap-pr-summary-tab"
      role="tabpanel"
    >
      <div className="flex min-w-0 flex-col gap-4 p-3 @[760px]/pr-workspace:grid @[760px]/pr-workspace:grid-cols-[minmax(0,1fr)_320px] @[760px]/pr-workspace:gap-0 @[760px]/pr-workspace:p-0">
        <div className="flex min-w-0 flex-col gap-4 @[760px]/pr-workspace:p-4">
          <section className="flex min-w-0 flex-col gap-1" data-slot="sap-pr-description">
            <h3 className="font-medium text-muted-foreground text-xs">Описание</h3>
            {pr?.body?.trim() ? (
              <SapMarkdown
                className="text-xs text-foreground leading-relaxed"
                data-slot="sap-pr-description-body"
                text={pr.body}
              />
            ) : (
              <p className="text-muted-foreground text-xs">Описание не указано.</p>
            )}
          </section>

          <div className="flex flex-col gap-4 @[760px]/pr-workspace:hidden">
            <div className="h-px bg-border/60" />
            {checksSection}
            <div className="h-px bg-border/60" />
            {changesSection}
          </div>

          {p.showRecoveryCard && pr && p.recovery && (
            <SapPrRecoveryCard
              conflictReason={
                (pr.reconcileReport ?? pr.lastReconcile)?.conflictReason ??
                (pr.mergeJob ?? pr.lastMergeJob)?.errorCode ??
                undefined
              }
              environment={baseEnv}
              fatalUnsupported={p.recovery.kind === "fatal_unsupported"}
              onAcceptSapState={p.onAcceptSapState}
              onFixWithAgent={p.onFixWithAgent}
              onReconcile={p.onReconcile}
              onResume={p.recovery.canResume ? p.onResumeMerge : undefined}
              outcome={(pr.reconcileReport ?? pr.lastReconcile)?.outcome}
              pendingTransportCreate={pr.pendingTransportCreate}
              recordedCount={p.recovery.recordedCount}
              recoveryBlock={p.recovery.activeRecoveryBlock}
              remainingCount={p.recovery.remainingCount}
              sourceSystem={humanProfile ?? baseEnv}
              steps={buildRecoverySteps(p.recovery)}
              transportHint={p.recovery.hint}
              unknownCount={p.recovery.unknownCount}
            />
          )}

          {p.versionCompare && (
            <div className="relative min-w-0" data-slot="sap-pr-version-compare-wrapper">
              <SapPrVersionCompareCard {...p.versionCompare} />
              {p.showVersionCompareClose && (
                <SapIconButton
                  aria-label="Скрыть сравнение версий"
                  className="absolute right-2 top-2"
                  icon={XIcon}
                  label="Скрыть сравнение версий"
                  onClick={p.onCloseVersionCompare}
                  size="icon-xs"
                />
              )}
            </div>
          )}

          {p.activityError && (
            <SapAlert size="compact" title="Не удалось загрузить активность" tone="danger">
              {p.activityError}
            </SapAlert>
          )}

          <div className="h-px bg-border/60" />
          <SapPrActivityComments
            comments={p.comments}
            onSubmitComment={
              pr && p.onAddComment
                ? async ({ body }) => void (await p.onAddComment!(body))
                : undefined
            }
          />
        </div>

        <aside
          aria-label="Метаданные SAP PR"
          className="hidden min-w-0 flex-col gap-4 border-border/60 border-l p-4 @[760px]/pr-workspace:sticky @[760px]/pr-workspace:top-0 @[760px]/pr-workspace:flex @[760px]/pr-workspace:self-start"
          data-slot="sap-pr-overview-meta-column"
        >
          {checksSection}
          <div className="h-px bg-border/60" />
          {changesSection}
          <div className="h-px bg-border/60" />
          <section className="flex flex-col gap-2" data-slot="sap-pr-overview-links">
            <h3 className="font-medium text-muted-foreground text-xs">Связи</h3>
            <div className="flex flex-col gap-1.5 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="text-muted-foreground">Система</span>
                <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
              </div>
              {humanProfile && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Профиль</span>
                  <span className="truncate font-mono text-2xs text-foreground">
                    {humanProfile}
                  </span>
                </div>
              )}
              {parentPrNumber !== undefined && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-muted-foreground">Базовый PR</span>
                  {p.onOpenParentPr ? (
                    <button
                      className="cursor-pointer font-mono text-2xs text-primary tabular-nums hover:underline"
                      onClick={() => p.onOpenParentPr!(parentPrNumber)}
                      type="button"
                    >
                      {`#${parentPrNumber}`}
                    </button>
                  ) : (
                    <span className="font-mono text-2xs text-foreground tabular-nums">
                      {`#${parentPrNumber}`}
                    </span>
                  )}
                </div>
              )}
              <div
                className="flex items-center justify-between gap-2"
                data-slot="sap-pr-overview-review"
              >
                <span className="text-muted-foreground">Ревью</span>
                <SapBadge size="sm" variant={reviewDecision.variant}>
                  {reviewDecision.label}
                </SapBadge>
              </div>
            </div>
            {p.renderReviewPopover(
              <SapButton disabled={!p.canOperate} size="xs" variant="outline">
                <MessageSquareTextIcon aria-hidden className="size-3.5" />
                <span>
                  {p.pendingDraftCount
                    ? `Оставить ревью (${p.pendingDraftCount})`
                    : "Оставить ревью"}
                </span>
              </SapButton>,
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
