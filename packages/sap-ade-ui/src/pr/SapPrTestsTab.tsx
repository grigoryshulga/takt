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
  XIcon,
} from "lucide-react";
import { useState } from "react";
import type { SapUnitRunResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPhasedProgressBar } from "../core/ui/SapPhasedProgressBar";
import { SapSelect } from "../core/ui/SapSelect";
import { SapSkeleton } from "../core/ui/SapSkeleton";
import { cn } from "../core/ui/cn";
import {
  filterUnitClasses,
  formatUnitDurationRu,
  normalizeAbapUnitResult,
  type AbapUnitFilterMode,
  type NormalizedAbapUnitMethod,
} from "../inspector/abapUnitModel";
import { PrActionBtn } from "./prUiPrimitives";
import { formatSapPrEnv } from "./sapPrFormatting";
import type { SapPrTargetObject } from "./useSapPrChecks";

type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined };
export interface SapPrUnitRunProgress {
  readonly completed: number;
  readonly total: number;
  readonly activeMethodKey?: string | undefined;
  readonly phaseLabel?: string | undefined;
}
export interface SapPrTestsTabProps extends Opt<{
  unitSupported: boolean;
  targetObjects: readonly SapPrTargetObject[];
  onSelectTargetKey: (key: string) => void;
  progress: SapPrUnitRunProgress | null;
  error: string | null;
  onDismissError: () => void;
  showCleanRunBanner: boolean;
  onDismissCleanRunBanner: () => void;
  targetMethodByTestKey: ReadonlyMap<string, string>;
  focusedMethodName: string | null;
  onRerunTest: (method: NormalizedAbapUnitMethod) => Promise<void> | void;
  onFixWithAgent: (method: NormalizedAbapUnitMethod) => Promise<void> | void;
  onFixRunWithAgent: () => Promise<void> | void;
  onCreateTestsWithAgent: () => Promise<void> | void;
  onOpenSourceLine: (target: {
    readonly objectName?: string | undefined;
    readonly method: string;
    readonly line: number;
  }) => void;
  className: string;
}> {
  readonly objectType: string;
  readonly objectName: string;
  readonly baseEnv: string;
  readonly unitResult: SapUnitRunResult | null;
  readonly loading: boolean;
  readonly onRunAll: () => Promise<void> | void;
}

const normKey = (s: string) => s.trim().toLowerCase().replace(/\s+/g, "");
function matchesFocus(
  m: NormalizedAbapUnitMethod,
  focused?: string | null,
  map?: ReadonlyMap<string, string>,
) {
  if (!focused?.trim()) return false;
  const [f, mapped] = [normKey(focused), map?.get(m.key)];
  if (mapped && normKey(mapped) === f) return true;
  const n = normKey(m.name);
  return n === f || n.includes(f);
}

const positiveDurationRu = (ms: number | undefined): string =>
  ms !== undefined && Number.isFinite(ms) && ms > 0 ? formatUnitDurationRu(ms) : "";

const UNIT_SUMMARY_DETAIL_RE =
  /^\s*\d+\s+(?:метод\S*|methods?(?:\(s\))?)\s*,\s*\d+\s+(?:падени\S*|ошиб\S*|failures?(?:\(s\))?|errors?(?:\(s\))?)\s*$/i;

function formatUnitDiagnosticCopy(
  unitResult: SapUnitRunResult | null,
  warning: string | null,
  message: string | null,
): readonly string[] {
  const rawStatus =
    unitResult && "testClassesStatus" in unitResult
      ? String((unitResult as { readonly testClassesStatus?: unknown }).testClassesStatus ?? "")
          .trim()
          .toUpperCase()
      : "";
  const combined = `${warning ?? ""} ${message ?? ""}`;
  if (
    rawStatus === "INACTIVE" ||
    /ccau\s*\(testclasses\)\s*include\s+is\s+inactive|testclasses\s+include\s*\(ccau\)\s+appears\s+inactive/i.test(
      combined,
    )
  ) {
    return [
      "Инклюд тест-классов (CCAU) не активен. Активируйте класс вместе с CCAU и повторите запуск.",
    ];
  }
  if (
    rawStatus === "INACTIVE_OR_UNEXECUTABLE" ||
    /0\s+test\s+methods\s+(?:were\s+)?executed/i.test(combined)
  ) {
    return [
      "Тестовые классы найдены, но ни один метод не выполнился. Проверьте, что класс и его CCAU активны и содержат методы FOR TESTING.",
    ];
  }
  const lines: string[] = [];
  if (warning) lines.push(warning);
  if (message && message !== warning) lines.push(message);
  return lines;
}

export function SapPrTestsTab(p: SapPrTestsTabProps) {
  const { objectType, objectName, unitResult, loading, unitSupported = true, onRunAll } = p;
  const [filter, setFilter] = useState<AbapUnitFilterMode>("all");
  const [expandedMap, setExpandedMap] = useState<Readonly<Record<string, boolean>>>({});
  const [collapsedClasses, setCollapsedClasses] = useState<Readonly<Record<string, boolean>>>({});
  const [logExpanded, setLogExpanded] = useState(false);

  const canonicalEnv = formatSapPrEnv(p.baseEnv);
  const norm = normalizeAbapUnitResult(unitResult, { objectType, objectName });
  const { total: totalCount, failed: failedCount, passed: passedCount } = norm.summary;
  const effectiveFilter: AbapUnitFilterMode = failedCount > 0 ? filter : "all";
  const visibleClasses = filterUnitClasses(norm.testClasses, effectiveFilter);
  const explicitFailure = unitResult?.passed === false || (unitResult?.failureCount ?? 0) > 0;
  const hasParsedFailures = norm.failedMethods.length > 0;
  const diagLines = formatUnitDiagnosticCopy(unitResult, norm.warning, norm.message);
  const diagDetails = norm.details.filter((line) => !UNIT_SUMMARY_DETAIL_RE.test(line));
  // Passing-run details lines never trigger an amber warning banner; parsed failures render in the list below.
  const showDiag =
    unitSupported &&
    !loading &&
    !p.error &&
    unitResult !== null &&
    !hasParsedFailures &&
    (Boolean(norm.warning) ||
      (explicitFailure && !norm.testClasses.length) ||
      (diagLines.length > 0 && explicitFailure));
  const showQuietLog =
    unitSupported &&
    !loading &&
    !p.error &&
    unitResult !== null &&
    !showDiag &&
    norm.details.length > 0;

  const progressTotal =
    p.progress?.total && p.progress.total > 0 ? p.progress.total : Math.max(totalCount, 1);
  const progressDone = p.progress ? Math.min(progressTotal, Math.max(0, p.progress.completed)) : 0;
  const skeletonCount =
    loading && p.progress && p.progress.total > norm.allMethods.length
      ? Math.min(4, Math.max(1, p.progress.total - norm.allMethods.length))
      : loading && !norm.allMethods.length
        ? 3
        : 0;
  const isExpanded = (m: NormalizedAbapUnitMethod) =>
    expandedMap[m.key] ??
    (m.status === "failed"
      ? p.focusedMethodName
        ? matchesFocus(m, p.focusedMethodName, p.targetMethodByTestKey)
        : true
      : false);
  const diagCounts = new Map<string, number>();

  const targetObjects = p.targetObjects ?? [];
  const showTargetSelector = targetObjects.length > 1 && Boolean(p.onSelectTargetKey);

  const emptyState =
    !loading && !p.error
      ? !unitSupported && !unitResult
        ? {
            title: `ABAP Unit не поддерживается для ${objectType.trim().toUpperCase() || "OBJECT"}`,
            desc: "Выберите класс, программу или группу функций для запуска тестов.",
          }
        : unitSupported && unitResult && !norm.testsFound
          ? {
              title: "Тесты ABAP Unit не найдены",
              desc: "Для этого объекта не найдено локальных тест-классов.",
              action: p.onCreateTestsWithAgent ? (
                <PrActionBtn
                  dataSlot="sap-pr-create-tests-with-agent"
                  icon={<SparklesIcon aria-hidden className="size-3" />}
                  label="Создать тесты с агентом"
                  onRun={p.onCreateTestsWithAgent}
                  pendingLabel="Отправка…"
                  resetDelayMs={1800}
                  size="xs"
                  successLabel="Отправлено"
                />
              ) : undefined,
            }
          : unitSupported && !unitResult
            ? {
                title: "Тесты ещё не запускались",
                desc: "Запустите прогон ABAP Unit, чтобы увидеть результаты по методам.",
                action: (
                  <SapButton onClick={() => void onRunAll()} size="xs" variant="outline">
                    <PlayIcon aria-hidden className="size-3" />
                    <span>Запустить</span>
                  </SapButton>
                ),
              }
            : null
      : null;

  return (
    <div
      aria-label={`ABAP Unit ${canonicalEnv}`}
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        p.className,
      )}
      data-sap-env={canonicalEnv}
      data-slot="sap-pr-tests-tab"
    >
      <div
        className="flex h-8 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-2 border-b border-border/60 px-2.5"
        data-slot="sap-pr-tests-toolbar"
      >
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {showTargetSelector ? (
            <div className="min-w-0 max-w-[200px] shrink" data-slot="sap-pr-tests-target-select">
              <SapSelect
                ariaLabel="Тестируемый ABAP-объект"
                className="w-full font-mono"
                disabled={loading}
                onValueChange={(v) => p.onSelectTargetKey?.(v)}
                options={targetObjects.map((o) => ({
                  value: `${o.objectType}:${o.objectName}`,
                  label: o.objectName,
                }))}
                size="compact"
                value={`${objectType}:${objectName}`}
              />
            </div>
          ) : (
            <span className="min-w-0 truncate font-mono font-medium text-xs text-foreground">
              {objectName}
            </span>
          )}
        </div>
        <div className="flex shrink-0 flex-nowrap items-center gap-1.5">
          {failedCount > 0 && (
            <div
              aria-label="Фильтр тестов ABAP Unit"
              className="inline-flex items-center rounded-md border border-border/60 bg-muted/40 p-0.5"
              data-slot="sap-pr-tests-filters"
              role="group"
            >
              {(
                [
                  ["all", `Все ${totalCount}`],
                  ["failed", `Сбой ${failedCount}`],
                  ...(passedCount > 0 ? ([["passed", `Пройдены ${passedCount}`]] as const) : []),
                ] as const
              ).map(([id, label]) => (
                <button
                  aria-pressed={effectiveFilter === id}
                  className={cn(
                    "cursor-pointer rounded-sm px-1.5 py-0.5 font-medium text-2xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    effectiveFilter === id
                      ? id === "failed"
                        ? "bg-error-surface text-error-foreground"
                        : "bg-background text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  data-filter={id}
                  data-slot={
                    id === "failed" ? "sap-pr-tests-only-failed" : `sap-pr-tests-filter-${id}`
                  }
                  key={id}
                  onClick={() => setFilter(id)}
                  type="button"
                >
                  {label}
                </button>
              ))}
            </div>
          )}
          <SapButton
            data-slot="sap-pr-tests-run-all"
            disabled={loading || !unitSupported}
            onClick={() => void onRunAll()}
            pending={loading}
            pendingLabel={
              p.progress?.total ? `${progressDone}/${p.progress.total}…` : "Выполняется…"
            }
            size="micro"
            variant="outline"
          >
            <PlayIcon aria-hidden className="size-3" />
            <span>Запустить</span>
          </SapButton>
        </div>
      </div>

      {loading && (
        <div className="border-b border-border/60 px-3 py-2" data-slot="sap-pr-tests-progress">
          <SapPhasedProgressBar
            completedSteps={progressDone}
            label={
              p.progress?.phaseLabel ||
              (p.progress?.total
                ? `Выполнение ABAP Unit ${progressDone}/${p.progress.total}`
                : "Запуск тестов ABAP Unit")
            }
            state="running"
            totalSteps={progressTotal}
            variant="card"
          />
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
        {p.error && (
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
              onDismiss={p.onDismissError}
              size="compact"
              title="Не удалось запустить ABAP Unit"
              tone="danger"
            >
              <span className="break-words">{p.error}</span>
            </SapAlert>
          </div>
        )}

        {showDiag && (
          <div className="px-3 pt-2.5" data-slot="sap-pr-tests-diagnostic">
            <SapAlert
              size="compact"
              title={
                explicitFailure
                  ? "Прогон ABAP Unit завершился с ошибкой"
                  : "Предупреждение ABAP Unit"
              }
              tone={explicitFailure ? "danger" : "warning"}
            >
              <div className="flex min-w-0 flex-col gap-1.5">
                {diagLines.length > 0 ? (
                  diagLines.map((line) => (
                    <p className="min-w-0 break-words leading-snug" key={line}>
                      {line}
                    </p>
                  ))
                ) : !diagDetails.length ? (
                  <p className="min-w-0 break-words leading-snug">
                    SAP вернул неуспешный статус прогона без списка выполненных тест-методов.
                  </p>
                ) : null}
                {diagDetails.length > 0 && (
                  <details className="min-w-0" data-slot="sap-pr-tests-diagnostic-details">
                    <summary className="cursor-pointer select-none text-2xs opacity-80 hover:opacity-100">
                      Подробности ({diagDetails.length})
                    </summary>
                    <ul className="mt-1 flex min-w-0 flex-col gap-0.5 font-mono text-2xs">
                      {diagDetails.map((line) => {
                        const n = (diagCounts.get(line) ?? 0) + 1;
                        diagCounts.set(line, n);
                        return (
                          <li className="min-w-0 break-words" key={`${line}::${n}`}>
                            {line}
                          </li>
                        );
                      })}
                    </ul>
                  </details>
                )}
                <div
                  className="flex min-w-0 flex-wrap items-center gap-1.5 pt-0.5"
                  data-slot="sap-pr-tests-diagnostic-actions"
                >
                  <SapButton
                    data-slot="sap-pr-tests-diagnostic-retry"
                    onClick={() => void onRunAll()}
                    size="xs"
                    variant="outline"
                  >
                    <RefreshCwIcon aria-hidden className="size-3" />
                    <span>Повторить запуск</span>
                  </SapButton>
                  {explicitFailure && p.onFixRunWithAgent && (
                    <PrActionBtn
                      dataSlot="sap-pr-tests-diagnostic-fix"
                      icon={<SparklesIcon aria-hidden className="size-3" />}
                      label="Исправить с агентом"
                      onRun={p.onFixRunWithAgent}
                      pendingLabel="Отправка…"
                      resetDelayMs={1800}
                      size="xs"
                      successLabel="Отправлено"
                    />
                  )}
                </div>
              </div>
            </SapAlert>
          </div>
        )}

        {emptyState && (
          <SapEmptyState
            action={emptyState.action}
            description={emptyState.desc}
            icon={FlaskConicalIcon}
            title={emptyState.title}
          />
        )}

        {visibleClasses.length > 0 && (
          <div className="divide-y divide-border/50" data-slot="sap-pr-tests-list">
            {visibleClasses.map((cls) => {
              const isClsCollapsed = Boolean(collapsedClasses[cls.name]);
              const clsHasFail = cls.methods.some((m) => m.status === "failed");
              return (
                <section
                  className="min-w-0"
                  data-slot="sap-pr-unit-class"
                  data-test-class={cls.name}
                  key={cls.name}
                >
                  <button
                    aria-expanded={!isClsCollapsed}
                    className="flex h-7 w-full min-w-0 cursor-pointer items-center justify-between gap-2 bg-muted/25 px-3 text-left transition-colors hover:bg-accent/40"
                    onClick={() =>
                      setCollapsedClasses((prev) => ({
                        ...prev,
                        [cls.name]: !prev[cls.name],
                      }))
                    }
                    type="button"
                  >
                    <span className="inline-flex min-w-0 items-center gap-1.5">
                      {isClsCollapsed ? (
                        <ChevronRightIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      ) : (
                        <ChevronDownIcon
                          aria-hidden
                          className="size-3 shrink-0 text-muted-foreground"
                        />
                      )}
                      <span className="min-w-0 truncate font-mono font-medium text-2xs text-foreground">
                        {cls.name}
                      </span>
                    </span>
                    {!clsHasFail && (
                      <CheckIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-success-foreground"
                      />
                    )}
                  </button>
                  {!isClsCollapsed && (
                    <div className="divide-y divide-border/40">
                      {cls.methods.map((m) => (
                        <UnitMethodRow
                          expanded={isExpanded(m)}
                          isActiveRunning={p.progress?.activeMethodKey === m.key}
                          isFocused={matchesFocus(m, p.focusedMethodName, p.targetMethodByTestKey)}
                          key={m.key}
                          method={m}
                          objectName={m.objectName ?? objectName}
                          onFixWithAgent={p.onFixWithAgent}
                          onOpenSourceLine={p.onOpenSourceLine}
                          onRerunTest={p.onRerunTest}
                          onToggle={() =>
                            setExpandedMap((prev) => ({ ...prev, [m.key]: !isExpanded(m) }))
                          }
                          targetMethod={p.targetMethodByTestKey?.get(m.key)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {showQuietLog && (
          <div className="border-border/50 border-t px-3 py-2" data-slot="sap-pr-tests-run-log">
            <button
              aria-expanded={logExpanded}
              className="inline-flex cursor-pointer items-center gap-1 text-2xs text-muted-foreground hover:text-foreground"
              data-slot="sap-pr-tests-run-log-toggle"
              onClick={() => setLogExpanded((v) => !v)}
              type="button"
            >
              {logExpanded ? (
                <ChevronDownIcon aria-hidden className="size-3" />
              ) : (
                <ChevronRightIcon aria-hidden className="size-3" />
              )}
              <span>Журнал запуска</span>
            </button>
            {logExpanded && (
              <ul className="mt-1.5 flex flex-col gap-0.5 pl-4 font-mono text-2xs text-muted-foreground">
                {(() => {
                  const counts = new Map<string, number>();
                  return norm.details.map((line) => {
                    const n = (counts.get(line) ?? 0) + 1;
                    counts.set(line, n);
                    return (
                      <li className="break-words" key={`${line}::${n}`}>
                        {line}
                      </li>
                    );
                  });
                })()}
              </ul>
            )}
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
          !p.error &&
          unitResult &&
          norm.testsFound &&
          !visibleClasses.length &&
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
  const isFailed = method.status === "failed";
  const duration = positiveDurationRu(method.durationMs);
  const locMethod = targetMethod ?? method.name;

  return (
    <div
      className={cn(
        "min-w-0 px-3 py-1.5 transition-colors",
        isFocused && "bg-accent/50",
        isFailed && expanded && "bg-error-surface/40",
      )}
      data-focused={isFocused ? "true" : undefined}
      data-method-key={method.key}
      data-slot="sap-pr-unit-method-row"
      data-status={method.status}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <button
          aria-expanded={isFailed ? expanded : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2 text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
            isFailed ? "cursor-pointer" : "cursor-default",
          )}
          onClick={isFailed ? onToggle : undefined}
          type="button"
        >
          {isActiveRunning ? (
            <LoaderCircleIcon
              aria-hidden
              className="size-3.5 shrink-0 text-info-foreground sap-spinner"
            />
          ) : isFailed ? (
            <XIcon aria-hidden className="size-3.5 shrink-0 text-error-foreground" />
          ) : (
            <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success-foreground" />
          )}
          <span
            className={cn(
              "min-w-0 truncate font-mono",
              isFailed ? "font-medium text-error-foreground" : "text-foreground",
            )}
          >
            {method.name}
          </span>
          {!isFailed && targetMethod && (
            <span className="hidden min-w-0 truncate font-mono text-2xs text-muted-foreground @[440px]/pr-workspace:inline">
              {targetMethod}
            </span>
          )}
        </button>
        <div className="flex shrink-0 items-center gap-1.5">
          {duration && (
            <span className="font-mono text-2xs text-muted-foreground tabular-nums">
              {duration}
            </span>
          )}
          {!isFailed && method.line !== undefined && onOpenSourceLine && (
            <button
              aria-label={`Открыть исходник ${method.name}`}
              className="inline-flex size-5 cursor-pointer items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              data-slot="sap-pr-unit-source-link"
              onClick={() =>
                onOpenSourceLine({ objectName, method: locMethod, line: method.line! })
              }
              type="button"
            >
              <ArrowUpRightIcon aria-hidden className="size-3" />
            </button>
          )}
        </div>
      </div>

      {isFailed && expanded && (
        <div
          className="mt-2 flex min-w-0 flex-col gap-2 pl-5"
          data-slot="sap-pr-unit-failure-detail"
        >
          {method.message && (
            <p className="min-w-0 break-words text-xs text-foreground leading-relaxed">
              {method.message}
            </p>
          )}
          {(method.expected !== undefined || method.actual !== undefined) && (
            <div
              className="flex min-w-0 flex-col gap-1 font-mono text-2xs"
              data-slot="sap-pr-unit-expected-actual"
            >
              {method.expected !== undefined && (
                <div className="min-w-0 break-words text-muted-foreground">
                  <span className="font-sans">Ожидалось: </span>
                  <span className="text-foreground">{method.expected}</span>
                </div>
              )}
              {method.actual !== undefined && (
                <div className="min-w-0 break-words text-muted-foreground">
                  <span className="font-sans">Получено: </span>
                  <span className="text-error-foreground">{method.actual}</span>
                </div>
              )}
            </div>
          )}
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {method.line !== undefined && onOpenSourceLine && (
              <SapButton
                data-slot="sap-pr-unit-source-link"
                onClick={() =>
                  onOpenSourceLine({ objectName, method: locMethod, line: method.line! })
                }
                size="micro"
                variant="outline"
              >
                <span>К исходнику</span>
              </SapButton>
            )}
            {onRerunTest && (
              <PrActionBtn
                dataSlot="sap-pr-unit-rerun-test"
                icon={<RefreshCwIcon aria-hidden className="size-3" />}
                label="Повторить тест"
                onRun={() => onRerunTest(method)}
                pendingLabel="Запуск…"
                size="micro"
              />
            )}
            {onFixWithAgent && (
              <PrActionBtn
                dataSlot="sap-pr-unit-fix-with-agent"
                icon={<SparklesIcon aria-hidden className="size-3" />}
                label="Исправить с агентом"
                onRun={() => onFixWithAgent(method)}
                pendingLabel="Отправка…"
                resetDelayMs={1800}
                size="micro"
                successLabel="Отправлено"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
