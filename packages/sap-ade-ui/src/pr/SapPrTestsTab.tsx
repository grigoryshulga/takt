import {
  ArrowUpRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FlaskConicalIcon,
  LoaderCircleIcon,
  PlayIcon,
  RefreshCwIcon,
  SparklesIcon,
} from "lucide-react";
import { useState } from "react";
import type { SapUnitRunResult } from "../core/sapRpcTypes";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { SapTargetBadge } from "../core/ui/SapTargetBadge";
import { cn } from "../core/ui/cn";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import {
  filterUnitClasses,
  formatCleanRunBannerText,
  formatUnitDurationRu,
  normalizeAbapUnitResult,
  summarizeUnitClass,
  type AbapUnitFilterMode,
  type NormalizedAbapUnitMethod,
} from "../inspector/abapUnitModel";
import { makeCanonicalEnvProfile } from "./sapPrFormatting";

export interface SapPrUnitRunProgress {
  readonly completed: number;
  readonly total: number;
  readonly activeMethodKey?: string | undefined;
  readonly phaseLabel?: string | undefined;
}

export interface SapPrTestsTabProps {
  readonly objectType: string;
  readonly objectName: string;
  readonly baseEnv: string;
  readonly unitResult: SapUnitRunResult | null;
  readonly loading: boolean;
  readonly unitSupported?: boolean | undefined;
  readonly progress?: SapPrUnitRunProgress | null | undefined;
  readonly error?: string | null | undefined;
  readonly onDismissError?: (() => void) | undefined;
  readonly showCleanRunBanner?: boolean | undefined;
  readonly onDismissCleanRunBanner?: (() => void) | undefined;
  readonly targetMethodByTestKey?: ReadonlyMap<string, string> | undefined;
  readonly focusedMethodName?: string | null | undefined;
  readonly onRunAll: () => Promise<void> | void;
  readonly onRerunTest?: ((method: NormalizedAbapUnitMethod) => Promise<void> | void) | undefined;
  readonly onFixWithAgent?:
    | ((method: NormalizedAbapUnitMethod) => Promise<void> | void)
    | undefined;
  readonly onFixRunWithAgent?: (() => Promise<void> | void) | undefined;
  readonly onCreateTestsWithAgent?: (() => Promise<void> | void) | undefined;
  readonly onOpenSourceLine?:
    | ((target: {
        readonly objectName?: string | undefined;
        readonly method: string;
        readonly line: number;
      }) => void)
    | undefined;
  readonly className?: string | undefined;
}

function normalizeMatchKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, "");
}

function matchesFocusedMethod(
  method: NormalizedAbapUnitMethod,
  focusedMethodName: string | null | undefined,
  targetMethodByTestKey?: ReadonlyMap<string, string>,
): boolean {
  if (!focusedMethodName?.trim()) return false;
  const focus = normalizeMatchKey(focusedMethodName);
  const mappedTarget = targetMethodByTestKey?.get(method.key);
  if (mappedTarget && normalizeMatchKey(mappedTarget) === focus) return true;
  const methodNorm = normalizeMatchKey(method.name);
  return methodNorm === focus || methodNorm.includes(focus);
}

/**
 * Full ABAP Unit results tab inside `SapPrWorkspace` (`#133`).
 * Renders flat 1px hairline dividers, semantic tokens, responsive 380px summaries,
 * and Zero Human Proxying actions without middot separators or thick left borders.
 */
export function SapPrTestsTab({
  objectType,
  objectName,
  baseEnv,
  unitResult,
  loading,
  unitSupported = true,
  progress,
  error,
  onDismissError,
  showCleanRunBanner = false,
  onDismissCleanRunBanner,
  targetMethodByTestKey,
  focusedMethodName,
  onRunAll,
  onRerunTest,
  onFixWithAgent,
  onFixRunWithAgent,
  onCreateTestsWithAgent,
  onOpenSourceLine,
  className,
}: SapPrTestsTabProps) {
  const [filter, setFilter] = useState<AbapUnitFilterMode>("all");
  const [expandedOverrides, setExpandedOverrides] = useState<Readonly<Record<string, boolean>>>({});

  const createTestsAction = useAsyncAction(
    async () => {
      if (!onCreateTestsWithAgent) return;
      await onCreateTestsWithAgent();
    },
    { resetDelayMs: 1800 },
  );

  const fixRunAction = useAsyncAction(
    async () => {
      if (!onFixRunWithAgent) return;
      await onFixRunWithAgent();
    },
    { resetDelayMs: 1800 },
  );

  const normalized = normalizeAbapUnitResult(unitResult, { objectType, objectName });
  const visibleClasses = filterUnitClasses(normalized.testClasses, filter);
  const totalCount = normalized.summary.total;
  const failedCount = normalized.summary.failed;
  const passedCount = normalized.summary.passed;
  const explicitFailure = unitResult?.passed === false || (unitResult?.failureCount ?? 0) > 0;
  const diagnosticMessage =
    normalized.message && normalized.message !== normalized.warning ? normalized.message : null;
  const hasDiagnosticInfo = Boolean(
    normalized.warning || diagnosticMessage || normalized.details.length > 0,
  );
  const showDiagnosticBlock =
    unitSupported &&
    !loading &&
    !error &&
    unitResult !== null &&
    (hasDiagnosticInfo ||
      (explicitFailure &&
        (normalized.testClasses.length === 0 || normalized.failedMethods.length === 0)));
  const canonicalTypeLabel = objectType.trim().toUpperCase() || "OBJECT";

  const progressTotal = progress && progress.total > 0 ? progress.total : Math.max(totalCount, 1);
  const progressCompleted = progress ? Math.min(progressTotal, Math.max(0, progress.completed)) : 0;
  const runningLabel =
    progress && progress.total > 0
      ? `Выполняется ${progressCompleted}/${progress.total}...`
      : "Выполняется...";
  const phaseLabel =
    progress?.phaseLabel ||
    (progress && progress.total > 0
      ? `Выполнение ABAP Unit ${progressCompleted}/${progress.total}`
      : "Запуск тестов ABAP Unit");
  const remainingSkeletonCount =
    loading && progress && progress.total > normalized.allMethods.length
      ? Math.min(4, Math.max(1, progress.total - normalized.allMethods.length))
      : loading && normalized.allMethods.length === 0
        ? 3
        : 0;

  const isExpanded = (method: NormalizedAbapUnitMethod): boolean => {
    const override = expandedOverrides[method.key];
    if (override !== undefined) return override;
    if (method.status === "failed") {
      if (focusedMethodName) {
        return matchesFocusedMethod(method, focusedMethodName, targetMethodByTestKey);
      }
      return true;
    }
    return false;
  };

  const toggleMethod = (method: NormalizedAbapUnitMethod) => {
    setExpandedOverrides((prev) => ({ ...prev, [method.key]: !isExpanded(method) }));
  };

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        className,
      )}
      data-slot="sap-pr-tests-tab"
    >
      <div
        className="flex min-w-0 flex-wrap items-center justify-between gap-2 border-b border-border/60 px-3 py-2"
        data-slot="sap-pr-tests-toolbar"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-semibold text-xs text-foreground">ABAP Unit</span>
          <span className="min-w-0 truncate font-mono text-xs text-muted-foreground">
            {objectName}
          </span>
          <SapTargetBadge hideDot profile={makeCanonicalEnvProfile(baseEnv)} />
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <div
            aria-label="Фильтр тестов ABAP Unit"
            className="inline-flex items-center rounded-[var(--control-radius)] border border-border/60 bg-muted/40 p-0.5"
            data-slot="sap-pr-tests-filters"
            role="group"
          >
            {(
              [
                { id: "all", label: `Все ${totalCount}` },
                { id: "failed", label: `Сбой ${failedCount}` },
                { id: "passed", label: `Пройдены ${passedCount}` },
              ] as const
            ).map((item) => {
              const active = filter === item.id;
              return (
                <button
                  aria-pressed={active}
                  className={cn(
                    "cursor-pointer rounded-[calc(var(--control-radius)-2px)] px-2 py-0.5 font-medium text-2xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? item.id === "failed"
                        ? "bg-error-surface text-error-foreground"
                        : "bg-background text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  data-filter={item.id}
                  data-slot={`sap-pr-tests-filter-${item.id}`}
                  key={item.id}
                  onClick={() => setFilter(item.id)}
                  type="button"
                >
                  {item.label}
                </button>
              );
            })}
          </div>

          <SapButton
            data-slot="sap-pr-tests-run-all"
            disabled={loading || !unitSupported}
            onClick={() => void onRunAll()}
            pending={loading}
            pendingLabel={runningLabel}
            size="xs"
            variant="outline"
          >
            <PlayIcon aria-hidden className="size-3" />
            <span>Запустить все</span>
          </SapButton>
        </div>
      </div>

      {loading ? (
        <div className="border-b border-border/60 px-3 py-2" data-slot="sap-pr-tests-progress">
          <SapPhasedProgressBar
            completedSteps={progressCompleted}
            label={phaseLabel}
            state="running"
            totalSteps={progressTotal}
            variant="card"
          />
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {error ? (
          <div className="px-3 pt-2.5">
            <SapAlert
              action={
                <SapButton
                  data-slot="sap-pr-tests-retry"
                  onClick={() => void onRunAll()}
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить запуск</span>
                </SapButton>
              }
              onDismiss={onDismissError}
              size="compact"
              title="Не удалось запустить ABAP Unit"
              tone="danger"
            >
              <span className="break-words">{error}</span>
            </SapAlert>
          </div>
        ) : null}

        {showCleanRunBanner &&
        unitSupported &&
        !loading &&
        !error &&
        !explicitFailure &&
        !normalized.warning &&
        failedCount === 0 &&
        passedCount > 0 ? (
          <div className="px-3 pt-2.5">
            <SapAlert
              autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
              dismissKey={`clean-run-tests:${passedCount}`}
              onDismiss={onDismissCleanRunBanner}
              size="compact"
              tone="success"
            >
              {formatCleanRunBannerText(passedCount)}
            </SapAlert>
          </div>
        ) : null}

        {showDiagnosticBlock ? (
          <div className="px-3 pt-2.5" data-slot="sap-pr-tests-diagnostic">
            <SapAlert
              action={
                <div className="flex flex-wrap items-center gap-1.5">
                  <SapButton
                    data-slot="sap-pr-tests-diagnostic-retry"
                    onClick={() => void onRunAll()}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden className="size-3" />
                    <span>Повторить запуск</span>
                  </SapButton>
                  {explicitFailure && onFixRunWithAgent ? (
                    <SapButton
                      actionStatus={fixRunAction.status}
                      data-slot="sap-pr-tests-diagnostic-fix"
                      onClick={() => void fixRunAction.run()}
                      pending={fixRunAction.pending}
                      pendingLabel="Отправка…"
                      size="xs"
                      successLabel="Отправлено"
                      variant="outline"
                    >
                      <SparklesIcon aria-hidden className="size-3" />
                      <span>Исправить с агентом</span>
                    </SapButton>
                  ) : null}
                </div>
              }
              size="compact"
              title={
                explicitFailure
                  ? "Прогон ABAP Unit завершился с ошибкой"
                  : "Предупреждение ABAP Unit"
              }
              tone={explicitFailure ? "danger" : "warning"}
            >
              <div className="flex min-w-0 flex-col gap-1">
                {normalized.warning ? (
                  <p className="min-w-0 break-words">{normalized.warning}</p>
                ) : null}
                {diagnosticMessage ? (
                  <p className="min-w-0 break-words">{diagnosticMessage}</p>
                ) : null}
                {!normalized.warning && !diagnosticMessage && normalized.details.length === 0 ? (
                  <p className="min-w-0 break-words">
                    SAP вернул неуспешный статус прогона без списка выполненных тест-методов.
                  </p>
                ) : null}
                {normalized.details.length > 0 ? (
                  <ul
                    className="mt-1 flex min-w-0 flex-col gap-0.5 font-mono text-2xs"
                    data-slot="sap-pr-tests-diagnostic-details"
                  >
                    {(() => {
                      const seen = new Map<string, number>();
                      return normalized.details.map((line) => {
                        const occurrence = (seen.get(line) ?? 0) + 1;
                        seen.set(line, occurrence);
                        return (
                          <li className="min-w-0 break-words" key={`${line}::${occurrence}`}>
                            {line}
                          </li>
                        );
                      });
                    })()}
                  </ul>
                ) : null}
              </div>
            </SapAlert>
          </div>
        ) : null}

        {!unitSupported && !loading && !error && !unitResult ? (
          <SapEmptyState
            description="Выберите класс, программу или группу функций для запуска тестов."
            icon={FlaskConicalIcon}
            title={`ABAP Unit не поддерживается для ${canonicalTypeLabel}`}
          />
        ) : null}

        {unitSupported && !loading && !error && unitResult && !normalized.testsFound ? (
          <SapEmptyState
            action={
              onCreateTestsWithAgent ? (
                <SapButton
                  actionStatus={createTestsAction.status}
                  data-slot="sap-pr-create-tests-with-agent"
                  onClick={() => void createTestsAction.run()}
                  pending={createTestsAction.pending}
                  pendingLabel="Отправка…"
                  size="xs"
                  successLabel="Отправлено"
                  variant="outline"
                >
                  <SparklesIcon aria-hidden className="size-3" />
                  <span>Создать тесты с агентом</span>
                </SapButton>
              ) : undefined
            }
            description="Для этого класса не найдено локальных тест-классов."
            icon={FlaskConicalIcon}
            title="Тесты ABAP Unit не найдены"
          />
        ) : null}

        {unitSupported && !loading && !error && !unitResult ? (
          <SapEmptyState
            action={
              <SapButton onClick={() => void onRunAll()} size="xs" variant="outline">
                <PlayIcon aria-hidden className="size-3" />
                <span>Запустить все</span>
              </SapButton>
            }
            description="Запустите прогон ABAP Unit, чтобы увидеть результаты по методам."
            icon={FlaskConicalIcon}
            title="Тесты ещё не запускались"
          />
        ) : null}

        {visibleClasses.length > 0 ? (
          <div className="divide-y divide-border/50" data-slot="sap-pr-tests-list">
            {visibleClasses.map((cls) => {
              const clsSummary = summarizeUnitClass(cls);
              const duration = formatUnitDurationRu(clsSummary.durationMs);
              const desktopSummary =
                clsSummary.failed > 0
                  ? `${clsSummary.passed} пройдено, ${clsSummary.failed} сбой${duration ? ` ${duration}` : ""}`
                  : `${clsSummary.passed} пройдено${duration ? ` ${duration}` : ""}`;
              const narrowSummary = `${clsSummary.passed}/${clsSummary.total}${duration ? ` ${duration}` : ""}`;

              return (
                <section
                  className="min-w-0"
                  data-slot="sap-pr-unit-class"
                  data-test-class={cls.name}
                  key={cls.name}
                >
                  <header className="flex min-w-0 items-center justify-between gap-2 bg-muted/30 px-3 py-1.5">
                    <span className="min-w-0 break-words font-mono font-medium text-2xs text-foreground">
                      {cls.name}
                    </span>
                    <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                      <span className="hidden @[440px]:inline">{desktopSummary}</span>
                      <span className="@[440px]:hidden">{narrowSummary}</span>
                    </span>
                  </header>

                  <div className="divide-y divide-border/40">
                    {cls.methods.map((method) => {
                      const isActiveRunning = progress?.activeMethodKey === method.key;
                      const isFocused = matchesFocusedMethod(
                        method,
                        focusedMethodName,
                        targetMethodByTestKey,
                      );
                      const mappedTarget = targetMethodByTestKey?.get(method.key);
                      const expanded = isExpanded(method);
                      const methodDuration = formatUnitDurationRu(method.durationMs);
                      const isFailed = method.status === "failed";

                      return (
                        <UnitMethodRow
                          clsName={cls.name}
                          duration={methodDuration}
                          expanded={expanded}
                          isActiveRunning={isActiveRunning}
                          isFailed={isFailed}
                          isFocused={isFocused}
                          key={method.key}
                          method={method}
                          objectName={method.objectName ?? objectName}
                          onFixWithAgent={onFixWithAgent}
                          onOpenSourceLine={onOpenSourceLine}
                          onRerunTest={onRerunTest}
                          onToggle={() => toggleMethod(method)}
                          targetMethod={mappedTarget}
                        />
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        ) : null}

        {remainingSkeletonCount > 0 ? (
          <div className="divide-y divide-border/40 px-3 py-1" data-slot="sap-pr-tests-skeleton">
            {Array.from({ length: remainingSkeletonCount }, (_, idx) => (
              <div className="flex items-center justify-between gap-3 py-2" key={idx}>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <SapSkeleton className="size-3.5 shrink-0" />
                  <SapSkeleton className={idx % 2 === 0 ? "h-3.5 w-3/5" : "h-3.5 w-2/5"} />
                </div>
                <SapSkeleton className="h-3.5 w-12 shrink-0" />
              </div>
            ))}
          </div>
        ) : null}

        {!loading &&
        !error &&
        unitResult &&
        normalized.testsFound &&
        visibleClasses.length === 0 &&
        normalized.allMethods.length > 0 ? (
          <div
            className="px-3 py-6 text-center text-xs text-muted-foreground"
            data-slot="sap-pr-tests-filter-empty"
          >
            По выбранному фильтру тесты не найдены.
          </div>
        ) : null}
      </div>
    </div>
  );
}

function UnitMethodRow({
  clsName,
  method,
  objectName,
  targetMethod,
  duration,
  isFailed,
  isFocused,
  isActiveRunning,
  expanded,
  onToggle,
  onOpenSourceLine,
  onRerunTest,
  onFixWithAgent,
}: {
  readonly clsName: string;
  readonly method: NormalizedAbapUnitMethod;
  readonly objectName: string;
  readonly targetMethod?: string | undefined;
  readonly duration: string;
  readonly isFailed: boolean;
  readonly isFocused: boolean;
  readonly isActiveRunning: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenSourceLine?: SapPrTestsTabProps["onOpenSourceLine"];
  readonly onRerunTest?: SapPrTestsTabProps["onRerunTest"];
  readonly onFixWithAgent?: SapPrTestsTabProps["onFixWithAgent"];
}) {
  const rerunAction = useAsyncAction(async () => {
    if (!onRerunTest) return;
    await onRerunTest(method);
  });
  const fixAction = useAsyncAction(
    async () => {
      if (!onFixWithAgent) return;
      await onFixWithAgent(method);
    },
    { resetDelayMs: 1800 },
  );

  const locationMethod = targetMethod ?? method.name;
  const sourceLinkLabel =
    method.line !== undefined ? `${objectName}⇒${locationMethod}:${method.line} ↗` : null;

  return (
    <div
      className={cn(
        "min-w-0 px-3 py-2 transition-colors",
        isFocused && "bg-accent/50",
        isFailed && expanded && "bg-error-surface/40",
      )}
      data-focused={isFocused ? "true" : undefined}
      data-method-key={method.key}
      data-slot="sap-pr-unit-method-row"
      data-status={method.status}
    >
      <button
        aria-expanded={isFailed ? expanded : undefined}
        className={cn(
          "flex w-full min-w-0 items-start justify-between gap-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          isFailed ? "cursor-pointer" : "cursor-default",
        )}
        onClick={isFailed ? onToggle : undefined}
        type="button"
      >
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {isActiveRunning ? (
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 text-info-foreground sap-spinner"
            />
          ) : isFailed ? (
            <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-error-foreground">
              {expanded ? (
                <ChevronDownIcon aria-hidden className="size-3" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3" />
              )}
              <span>× Сбой</span>
            </span>
          ) : (
            <span className="inline-flex shrink-0 items-center gap-1 font-medium text-success-foreground">
              <CheckIcon aria-hidden className="size-3.5" />
              <span>Пройден</span>
            </span>
          )}

          <span className="min-w-0 break-words font-mono text-foreground">
            {isFailed ? `${clsName}⇒${method.name}` : method.name}
          </span>

          {!isFailed && targetMethod ? (
            <span className="min-w-0 break-words font-mono text-2xs text-muted-foreground">
              {targetMethod}
            </span>
          ) : null}
        </div>

        {duration ? (
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            {duration}
          </span>
        ) : null}
      </button>

      {isFailed && expanded ? (
        <div
          className="mt-2 flex min-w-0 flex-col gap-2 pl-4"
          data-slot="sap-pr-unit-failure-detail"
        >
          {method.message ? (
            <p className="min-w-0 break-words text-xs text-foreground leading-relaxed">
              {method.message}
            </p>
          ) : null}

          {method.expected !== undefined || method.actual !== undefined ? (
            <div
              className="grid min-w-0 grid-cols-1 gap-1.5 rounded-md border border-border/60 bg-background/80 p-2 font-mono text-2xs @[440px]:grid-cols-2"
              data-slot="sap-pr-unit-expected-actual"
            >
              <div className="min-w-0">
                <div className="font-sans font-medium text-muted-foreground">Ожидалось</div>
                <div className="mt-0.5 break-words text-success-foreground">
                  {method.expected ?? "-"}
                </div>
              </div>
              <div className="min-w-0">
                <div className="font-sans font-medium text-muted-foreground">Получено</div>
                <div className="mt-0.5 break-words text-error-foreground">
                  {method.actual ?? "-"}
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            {sourceLinkLabel && method.line !== undefined && onOpenSourceLine ? (
              <button
                className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 break-all font-mono text-2xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                data-slot="sap-pr-unit-source-link"
                onClick={() =>
                  onOpenSourceLine({
                    objectName,
                    method: locationMethod,
                    line: method.line!,
                  })
                }
                type="button"
              >
                <span>{`${objectName}⇒${locationMethod}:${method.line}`}</span>
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
              </button>
            ) : (
              <span />
            )}

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {onRerunTest ? (
                <SapButton
                  data-slot="sap-pr-unit-rerun-test"
                  onClick={() => void rerunAction.run()}
                  pending={rerunAction.pending}
                  pendingLabel="Запуск…"
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить тест</span>
                </SapButton>
              ) : null}
              {onFixWithAgent ? (
                <SapButton
                  actionStatus={fixAction.status}
                  data-slot="sap-pr-unit-fix-with-agent"
                  onClick={() => void fixAction.run()}
                  pending={fixAction.pending}
                  pendingLabel="Отправка…"
                  size="xs"
                  successLabel="Отправлено"
                  variant="outline"
                >
                  <SparklesIcon aria-hidden className="size-3" />
                  <span>Исправить с агентом</span>
                </SapButton>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
