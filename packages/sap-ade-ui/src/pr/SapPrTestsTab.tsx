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
import {
  filterUnitClasses,
  formatCleanRunBannerText,
  formatUnitDurationRu,
  normalizeAbapUnitResult,
  summarizeUnitClass,
  type AbapUnitFilterMode,
  type NormalizedAbapUnitMethod,
} from "../inspector/abapUnitModel";
import { PrActionBtn } from "./prUiPrimitives";
import { makeCanonicalEnvProfile } from "./sapPrFormatting";

type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined };
export interface SapPrUnitRunProgress {
  readonly completed: number;
  readonly total: number;
  readonly activeMethodKey?: string | undefined;
  readonly phaseLabel?: string | undefined;
}
export interface SapPrTestsTabProps extends Opt<{
  unitSupported: boolean;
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

export function SapPrTestsTab(p: SapPrTestsTabProps) {
  const {
    objectType,
    objectName,
    baseEnv,
    unitResult,
    loading,
    unitSupported = true,
    showCleanRunBanner = false,
    onRunAll,
  } = p;
  const [filter, setFilter] = useState<AbapUnitFilterMode>("all");
  const [expandedMap, setExpandedMap] = useState<Readonly<Record<string, boolean>>>({});

  const norm = normalizeAbapUnitResult(unitResult, { objectType, objectName });
  const visibleClasses = filterUnitClasses(norm.testClasses, filter);
  const { total: totalCount, failed: failedCount, passed: passedCount } = norm.summary;
  const explicitFailure = unitResult?.passed === false || (unitResult?.failureCount ?? 0) > 0;
  const diagMsg = norm.message && norm.message !== norm.warning ? norm.message : null;
  const showDiag =
    unitSupported &&
    !loading &&
    !p.error &&
    unitResult !== null &&
    (Boolean(norm.warning || diagMsg || norm.details.length) ||
      (explicitFailure && (!norm.testClasses.length || !norm.failedMethods.length)));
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
              desc: "Для этого класса не найдено локальных тест-классов.",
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
                    <span>Запустить все</span>
                  </SapButton>
                ),
              }
            : null
      : null;

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        p.className,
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
              p.progress?.total
                ? `Выполняется ${progressDone}/${p.progress.total}...`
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

        {showCleanRunBanner &&
          unitSupported &&
          !loading &&
          !p.error &&
          !explicitFailure &&
          !norm.warning &&
          failedCount === 0 &&
          passedCount > 0 && (
            <div className="px-3 pt-2.5">
              <SapAlert
                autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
                dismissKey={`clean-run-tests:${passedCount}`}
                onDismiss={p.onDismissCleanRunBanner}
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
                {!norm.warning && !diagMsg && !norm.details.length && (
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
              const s = summarizeUnitClass(cls);
              const suffix = formatUnitDurationRu(s.durationMs)
                ? ` ${formatUnitDurationRu(s.durationMs)}`
                : "";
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
                <PrActionBtn
                  dataSlot="sap-pr-unit-rerun-test"
                  icon={<RefreshCwIcon aria-hidden className="size-3" />}
                  label="Повторить тест"
                  onRun={() => onRerunTest(method)}
                  pendingLabel="Запуск…"
                  size="xs"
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
                  size="xs"
                  successLabel="Отправлено"
                />
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
