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

const normKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");

function matchesFocus(
  method: NormalizedAbapUnitMethod,
  focused: string | null | undefined,
  map?: ReadonlyMap<string, string>,
): boolean {
  if (!focused?.trim()) return false;
  const f = normKey(focused);
  const mapped = map?.get(method.key);
  if (mapped && normKey(mapped) === f) return true;
  const m = normKey(method.name);
  return m === f || m.includes(f);
}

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
  const [expandedMap, setExpandedMap] = useState<Readonly<Record<string, boolean>>>({});
  const createAction = useAsyncAction(async () => void (await onCreateTestsWithAgent?.()), {
    resetDelayMs: 1800,
  });
  const fixRunAction = useAsyncAction(async () => void (await onFixRunWithAgent?.()), {
    resetDelayMs: 1800,
  });

  const norm = normalizeAbapUnitResult(unitResult, { objectType, objectName });
  const visibleClasses = filterUnitClasses(norm.testClasses, filter);
  const { total: totalCount, failed: failedCount, passed: passedCount } = norm.summary;
  const explicitFailure = unitResult?.passed === false || (unitResult?.failureCount ?? 0) > 0;
  const diagMsg = norm.message && norm.message !== norm.warning ? norm.message : null;
  const showDiag =
    unitSupported &&
    !loading &&
    !error &&
    unitResult !== null &&
    (Boolean(norm.warning || diagMsg || norm.details.length > 0) ||
      (explicitFailure && (norm.testClasses.length === 0 || norm.failedMethods.length === 0)));

  const progressTotal =
    progress?.total && progress.total > 0 ? progress.total : Math.max(totalCount, 1);
  const progressDone = progress ? Math.min(progressTotal, Math.max(0, progress.completed)) : 0;
  const skeletonCount =
    loading && progress && progress.total > norm.allMethods.length
      ? Math.min(4, Math.max(1, progress.total - norm.allMethods.length))
      : loading && norm.allMethods.length === 0
        ? 3
        : 0;

  const isExpanded = (m: NormalizedAbapUnitMethod) =>
    expandedMap[m.key] ??
    (m.status === "failed"
      ? focusedMethodName
        ? matchesFocus(m, focusedMethodName, targetMethodByTestKey)
        : true
      : false);

  const diagCounts = new Map<string, number>();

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
                ["all", `Все ${totalCount}`],
                ["failed", `Сбой ${failedCount}`],
                ["passed", `Пройдены ${passedCount}`],
              ] as const
            ).map(([id, label]) => (
              <button
                aria-pressed={filter === id}
                className={cn(
                  "cursor-pointer rounded-[calc(var(--control-radius)-2px)] px-2 py-0.5 font-medium text-2xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  filter === id
                    ? id === "failed"
                      ? "bg-error-surface text-error-foreground"
                      : "bg-background text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
                data-filter={id}
                data-slot={`sap-pr-tests-filter-${id}`}
                key={id}
                onClick={() => setFilter(id)}
                type="button"
              >
                {label}
              </button>
            ))}
          </div>

          <SapButton
            data-slot="sap-pr-tests-run-all"
            disabled={loading || !unitSupported}
            onClick={() => void onRunAll()}
            pending={loading}
            pendingLabel={
              progress?.total
                ? `Выполняется ${progressDone}/${progress.total}...`
                : "Выполняется..."
            }
            size="xs"
            variant="outline"
          >
            <PlayIcon aria-hidden className="size-3" />
            <span>Запустить все</span>
          </SapButton>
        </div>
      </div>

      {loading && (
        <div className="border-b border-border/60 px-3 py-2" data-slot="sap-pr-tests-progress">
          <SapPhasedProgressBar
            completedSteps={progressDone}
            label={
              progress?.phaseLabel ||
              (progress?.total
                ? `Выполнение ABAP Unit ${progressDone}/${progress.total}`
                : "Запуск тестов ABAP Unit")
            }
            state="running"
            totalSteps={progressTotal}
            variant="card"
          />
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {error && (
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
        )}

        {showCleanRunBanner &&
          unitSupported &&
          !loading &&
          !error &&
          !explicitFailure &&
          !norm.warning &&
          failedCount === 0 &&
          passedCount > 0 && (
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
          )}

        {showDiag && (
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
                  {explicitFailure && onFixRunWithAgent && (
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
                  )}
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
                {norm.warning && <p className="min-w-0 break-words">{norm.warning}</p>}
                {diagMsg && <p className="min-w-0 break-words">{diagMsg}</p>}
                {!norm.warning && !diagMsg && norm.details.length === 0 && (
                  <p className="min-w-0 break-words">
                    SAP вернул неуспешный статус прогона без списка выполненных тест-методов.
                  </p>
                )}
                {norm.details.length > 0 && (
                  <ul
                    className="mt-1 flex min-w-0 flex-col gap-0.5 font-mono text-2xs"
                    data-slot="sap-pr-tests-diagnostic-details"
                  >
                    {norm.details.map((line) => {
                      const n = (diagCounts.get(line) ?? 0) + 1;
                      diagCounts.set(line, n);
                      return (
                        <li className="min-w-0 break-words" key={`${line}::${n}`}>
                          {line}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </SapAlert>
          </div>
        )}

        {!unitSupported && !loading && !error && !unitResult && (
          <SapEmptyState
            description="Выберите класс, программу или группу функций для запуска тестов."
            icon={FlaskConicalIcon}
            title={`ABAP Unit не поддерживается для ${objectType.trim().toUpperCase() || "OBJECT"}`}
          />
        )}

        {unitSupported && !loading && !error && unitResult && !norm.testsFound && (
          <SapEmptyState
            action={
              onCreateTestsWithAgent ? (
                <SapButton
                  actionStatus={createAction.status}
                  data-slot="sap-pr-create-tests-with-agent"
                  onClick={() => void createAction.run()}
                  pending={createAction.pending}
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
        )}

        {unitSupported && !loading && !error && !unitResult && (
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
        )}

        {visibleClasses.length > 0 && (
          <div className="divide-y divide-border/50" data-slot="sap-pr-tests-list">
            {visibleClasses.map((cls) => {
              const s = summarizeUnitClass(cls);
              const dur = formatUnitDurationRu(s.durationMs);
              const suffix = dur ? ` ${dur}` : "";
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
                      <span className="hidden @[440px]:inline">
                        {s.failed > 0
                          ? `${s.passed} пройдено, ${s.failed} сбой${suffix}`
                          : `${s.passed} пройдено${suffix}`}
                      </span>
                      <span className="@[440px]:hidden">{`${s.passed}/${s.total}${suffix}`}</span>
                    </span>
                  </header>
                  <div className="divide-y divide-border/40">
                    {cls.methods.map((m) => (
                      <UnitMethodRow
                        clsName={cls.name}
                        expanded={isExpanded(m)}
                        isActiveRunning={progress?.activeMethodKey === m.key}
                        isFocused={matchesFocus(m, focusedMethodName, targetMethodByTestKey)}
                        key={m.key}
                        method={m}
                        objectName={m.objectName ?? objectName}
                        onFixWithAgent={onFixWithAgent}
                        onOpenSourceLine={onOpenSourceLine}
                        onRerunTest={onRerunTest}
                        onToggle={() => setExpandedMap((p) => ({ ...p, [m.key]: !isExpanded(m) }))}
                        targetMethod={targetMethodByTestKey?.get(m.key)}
                      />
                    ))}
                  </div>
                </section>
              );
            })}
          </div>
        )}

        {skeletonCount > 0 && (
          <div className="divide-y divide-border/40 px-3 py-1" data-slot="sap-pr-tests-skeleton">
            {Array.from({ length: skeletonCount }, (_, i) => (
              <div className="flex items-center justify-between gap-3 py-2" key={i}>
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <SapSkeleton className="size-3.5 shrink-0" />
                  <SapSkeleton className={i % 2 === 0 ? "h-3.5 w-3/5" : "h-3.5 w-2/5"} />
                </div>
                <SapSkeleton className="h-3.5 w-12 shrink-0" />
              </div>
            ))}
          </div>
        )}

        {!loading &&
          !error &&
          unitResult &&
          norm.testsFound &&
          visibleClasses.length === 0 &&
          norm.allMethods.length > 0 && (
            <div
              className="px-3 py-6 text-center text-xs text-muted-foreground"
              data-slot="sap-pr-tests-filter-empty"
            >
              По выбранному фильтру тесты не найдены.
            </div>
          )}
      </div>
    </div>
  );
}

function UnitMethodRow({
  clsName,
  method,
  objectName,
  targetMethod,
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
  readonly isFocused: boolean;
  readonly isActiveRunning: boolean;
  readonly expanded: boolean;
  readonly onToggle: () => void;
  readonly onOpenSourceLine?: SapPrTestsTabProps["onOpenSourceLine"];
  readonly onRerunTest?: SapPrTestsTabProps["onRerunTest"];
  readonly onFixWithAgent?: SapPrTestsTabProps["onFixWithAgent"];
}) {
  const rerunAction = useAsyncAction(async () => void (await onRerunTest?.(method)));
  const fixAction = useAsyncAction(async () => void (await onFixWithAgent?.(method)), {
    resetDelayMs: 1800,
  });
  const isFailed = method.status === "failed";
  const duration = formatUnitDurationRu(method.durationMs);
  const locMethod = targetMethod ?? method.name;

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
          {!isFailed && targetMethod && (
            <span className="min-w-0 break-words font-mono text-2xs text-muted-foreground">
              {targetMethod}
            </span>
          )}
        </div>
        {duration && (
          <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
            {duration}
          </span>
        )}
      </button>

      {isFailed && expanded && (
        <div
          className="mt-2 flex min-w-0 flex-col gap-2 pl-4"
          data-slot="sap-pr-unit-failure-detail"
        >
          {method.message && (
            <p className="min-w-0 break-words text-xs text-foreground leading-relaxed">
              {method.message}
            </p>
          )}
          {(method.expected !== undefined || method.actual !== undefined) && (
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
          )}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            {method.line !== undefined && onOpenSourceLine ? (
              <button
                className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 break-all font-mono text-2xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                data-slot="sap-pr-unit-source-link"
                onClick={() =>
                  onOpenSourceLine({ objectName, method: locMethod, line: method.line! })
                }
                type="button"
              >
                <span>{`${objectName}⇒${locMethod}:${method.line}`}</span>
                <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
              </button>
            ) : (
              <span />
            )}
            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
              {onRerunTest && (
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
              )}
              {onFixWithAgent && (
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
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
