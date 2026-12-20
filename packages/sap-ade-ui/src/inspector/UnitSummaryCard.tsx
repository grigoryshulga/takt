import { ArrowUpRightIcon, FlaskConicalIcon, SparklesIcon, XIcon } from "lucide-react";
import type { SapEnvironment, TargetProfile } from "../core/models";
import { normalizeSapLandscapeEnv } from "../core/sapAgentBridge";
import type { SapUnitRunResult } from "../core/sapRpcTypes";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import {
  formatUnitDurationMs,
  normalizeAbapUnitResult,
  type AbapUnitOpenSourceTarget,
  type NormalizedAbapUnitMethod,
} from "./AbapUnitPane";

export interface UnitSummaryCardProps {
  readonly result: SapUnitRunResult;
  readonly objectName?: string | undefined;
  readonly env?: SapEnvironment | undefined;
  readonly profile?: TargetProfile | undefined;
  readonly label?: string | undefined;
  readonly compact?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onOpenReport?: (() => void) | undefined;
  readonly onFixFailed?: ((failedMethods: readonly NormalizedAbapUnitMethod[]) => void) | undefined;
  readonly onOpenMethod?: ((target: AbapUnitOpenSourceTarget) => void) | undefined;
}

function envTextClass(env: "DEV" | "TEST" | "PRD" | "PROD"): string {
  if (env === "PRD" || env === "PROD") return "text-error-foreground";
  if (env === "TEST") return "text-warning-foreground";
  return "text-success-foreground";
}

export function UnitSummaryCard({
  result,
  objectName,
  env,
  profile,
  label = "Pre-publish",
  compact = false,
  busy = false,
  className,
  onOpenReport,
  onFixFailed,
  onOpenMethod,
}: UnitSummaryCardProps) {
  const resolvedObjectName = (objectName ?? result.name ?? "").trim().toUpperCase();
  const normalized = normalizeAbapUnitResult(result, {
    objectType: result.type,
    objectName: resolvedObjectName || undefined,
  });
  const { summary, failedMethods } = normalized;
  const rawDisplayEnv = normalizeSapLandscapeEnv(env ?? result.env ?? undefined, profile);
  const displayEnv = rawDisplayEnv === "PROD" ? "PRD" : rawDisplayEnv;
  const durationText = formatUnitDurationMs(summary.durationMs);
  const hasFailures = summary.failed > 0;
  const statusDotClass = hasFailures
    ? "bg-error"
    : summary.total > 0 && summary.passed === summary.total
      ? "bg-success"
      : "bg-muted-foreground";

  if (compact) {
    return (
      <div
        className={cn(
          "flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-[var(--control-radius)] border border-border/70 bg-card px-3 py-2 text-card-foreground",
          className,
        )}
        data-compact="true"
        data-slot="sap-unit-summary-card"
      >
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-2xs tabular-nums">
          <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", statusDotClass)} />
          <span className="font-medium text-foreground">{label}</span>
          <span aria-hidden className="text-muted-foreground/60">
            ·
          </span>
          <span className="font-semibold text-foreground">ABAP Unit</span>
          <span aria-hidden className="text-muted-foreground/60">
            ·
          </span>
          {summary.total > 0 ? (
            <>
              <span className="font-mono text-foreground">
                {`${summary.passed}/${summary.total} passed`}
              </span>
              {summary.failed > 0 ? (
                <>
                  <span aria-hidden className="text-muted-foreground/60">
                    ·
                  </span>
                  <span className="font-mono font-medium text-error-foreground">
                    {`${summary.failed} failed`}
                  </span>
                </>
              ) : null}
              {summary.skipped > 0 ? (
                <>
                  <span aria-hidden className="text-muted-foreground/60">
                    ·
                  </span>
                  <span className="font-mono text-muted-foreground">
                    {`${summary.skipped} skipped`}
                  </span>
                </>
              ) : null}
            </>
          ) : (
            <span className="text-muted-foreground">Тесты не найдены</span>
          )}
          {displayEnv ? (
            <span
              className={cn(
                "shrink-0 font-sans font-medium text-3xs tracking-tight",
                envTextClass(displayEnv),
              )}
              data-slot="sap-unit-summary-env"
            >
              {displayEnv}
            </span>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {onFixFailed && failedMethods.length > 0 ? (
            <SapButton
              data-slot="sap-unit-summary-fix"
              disabled={busy}
              onClick={() => onFixFailed(failedMethods)}
              pending={busy}
              pendingLabel="Отправка…"
              size="xs"
              variant="default"
            >
              <SparklesIcon aria-hidden className="size-3" />
              {`Исправить (${failedMethods.length})`}
            </SapButton>
          ) : null}
          {onOpenReport ? (
            <SapButton
              data-slot="sap-unit-summary-open-report"
              disabled={busy}
              onClick={onOpenReport}
              size="xs"
              variant="outline"
            >
              Открыть отчёт
            </SapButton>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      className={cn(
        "flex min-w-0 flex-col overflow-hidden rounded-[var(--control-radius)] border border-border/70 bg-card text-card-foreground",
        className,
      )}
      data-compact="false"
      data-slot="sap-unit-summary-card"
    >
      <div className="flex min-w-0 items-center justify-between gap-2 border-border/50 border-b px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5 text-xs">
          <FlaskConicalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-semibold text-foreground">{label}</span>
          <span aria-hidden className="shrink-0 text-muted-foreground/60">
            ·
          </span>
          <span className="shrink-0 font-medium text-foreground">ABAP Unit</span>
          {resolvedObjectName ? (
            <>
              <span aria-hidden className="shrink-0 text-muted-foreground/60">
                ·
              </span>
              <span className="min-w-0 truncate font-mono font-semibold text-foreground">
                {resolvedObjectName}
              </span>
            </>
          ) : null}
          {displayEnv ? (
            <span
              className={cn(
                "shrink-0 font-sans font-medium text-3xs tracking-tight",
                envTextClass(displayEnv),
              )}
              data-slot="sap-unit-summary-env"
            >
              {displayEnv}
            </span>
          ) : null}
        </div>

        <div
          className="flex shrink-0 items-center gap-2 font-mono text-2xs tabular-nums"
          data-slot="sap-unit-summary-counts"
        >
          <span className="font-semibold text-success-foreground">
            {`${summary.passed}/${summary.total} passed`}
          </span>
          {summary.failed > 0 ? (
            <span className="font-semibold text-error-foreground">
              {`${summary.failed} failed`}
            </span>
          ) : null}
          {summary.skipped > 0 ? (
            <span className="text-muted-foreground">{`${summary.skipped} skipped`}</span>
          ) : null}
          {durationText ? <span className="text-muted-foreground">{durationText}</span> : null}
        </div>
      </div>

      {failedMethods.length > 0 ? (
        <ul
          className="flex flex-col divide-y divide-border/40 px-3 py-1"
          data-slot="sap-unit-summary-failed-list"
        >
          {failedMethods.slice(0, 4).map((method) => {
            const locObj = method.objectName || resolvedObjectName;
            const locLabel =
              locObj && method.line !== undefined
                ? `${locObj} · L${method.line}`
                : method.line !== undefined
                  ? `L${method.line}`
                  : method.className;
            return (
              <li
                className="flex min-w-0 items-center justify-between gap-2 py-1.5 text-2xs"
                data-slot="sap-unit-summary-failed-row"
                key={method.key}
              >
                <div className="flex min-w-0 flex-1 items-center gap-1.5">
                  <XIcon aria-hidden className="size-3 shrink-0 text-error-foreground" />
                  <span className="min-w-0 truncate font-mono font-medium text-error-foreground">
                    {method.name}
                  </span>
                  {method.message ? (
                    <span className="min-w-0 truncate text-muted-foreground">{method.message}</span>
                  ) : null}
                </div>
                {onOpenMethod ? (
                  <button
                    className="inline-flex shrink-0 cursor-pointer items-center gap-1 font-mono text-2xs text-foreground tabular-nums outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() =>
                      onOpenMethod({
                        method: method.name,
                        ...(method.line !== undefined ? { line: method.line } : {}),
                        ...(method.objectType ? { objectType: method.objectType } : {}),
                        ...(locObj ? { objectName: locObj } : {}),
                      })
                    }
                    type="button"
                  >
                    <span>{locLabel}</span>
                    <ArrowUpRightIcon aria-hidden className="size-3 shrink-0" />
                  </button>
                ) : (
                  <span className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums">
                    {locLabel}
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="px-3 py-2 text-2xs text-success-foreground">
          {summary.total > 0
            ? `Все модульные тесты пройдены (${summary.passed}/${summary.total}).`
            : "Модульные тесты не найдены."}
        </div>
      )}

      {onOpenReport || (onFixFailed && failedMethods.length > 0) ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-border/50 border-t px-3 py-2">
          {onOpenReport ? (
            <SapButton
              data-slot="sap-unit-summary-open-report"
              disabled={busy}
              onClick={onOpenReport}
              size="xs"
              variant="outline"
            >
              Открыть отчёт
            </SapButton>
          ) : (
            <span />
          )}

          {onFixFailed && failedMethods.length > 0 ? (
            <SapButton
              data-slot="sap-unit-summary-fix"
              disabled={busy}
              onClick={() => onFixFailed(failedMethods)}
              pending={busy}
              pendingLabel="Отправка…"
              size="xs"
              variant="default"
            >
              <SparklesIcon aria-hidden className="size-3" />
              {`Исправить (${failedMethods.length})`}
            </SapButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function UnitPrePublishSummary(props: UnitSummaryCardProps) {
  return <UnitSummaryCard compact {...props} />;
}
