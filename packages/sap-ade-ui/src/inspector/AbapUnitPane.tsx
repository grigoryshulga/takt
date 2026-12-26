import { CheckCircle2Icon, PlayIcon, SparklesIcon, XCircleIcon } from "lucide-react";
import { useMemo, useState } from "react";
import type { AbapUnitResult } from "../core/models";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { cn } from "../core/ui/cn";
import {
  filterUnitClasses,
  formatCleanRunBannerText,
  formatUnitDurationMs,
  normalizeAbapUnitResult,
  pluralizeUnitTests,
  type AbapUnitFilterMode,
  type NormalizedAbapUnitMethod,
  type NormalizedAbapUnitResult,
} from "./abapUnitModel";

export {
  normalizeAbapUnitResult,
  type NormalizedAbapUnitClass,
  type NormalizedAbapUnitMethod,
  type NormalizedAbapUnitResult,
} from "./abapUnitModel";

export interface AbapUnitOpenSourceTarget {
  readonly className: string;
  readonly methodName: string;
  readonly line?: number | undefined;
}

export interface AbapUnitPaneProps {
  readonly unit: AbapUnitResult | NormalizedAbapUnitResult;
  readonly objectName?: string | undefined;
  readonly running?: boolean | undefined;
  readonly onRerun?: (() => void) | undefined;
  readonly onFixWithAgent?: ((method: NormalizedAbapUnitMethod) => void) | undefined;
  readonly onOpenSource?: ((target: AbapUnitOpenSourceTarget) => void) | undefined;
  readonly className?: string | undefined;
}

export function AbapUnitPane({
  unit,
  running = false,
  onRerun,
  onFixWithAgent,
  onOpenSource,
  className,
}: AbapUnitPaneProps) {
  const normalized = useMemo(
    () => ("allMethods" in unit ? unit : normalizeAbapUnitResult(unit)),
    [unit],
  );
  const { summary } = normalized;
  const [filter, setFilter] = useState<AbapUnitFilterMode>(summary.failed > 0 ? "failed" : "all");
  const classes = useMemo(
    () => filterUnitClasses(normalized.testClasses, filter),
    [filter, normalized.testClasses],
  );

  return (
    <div
      className={cn("flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-3", className)}
      data-slot="sap-abap-unit-pane"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-card/40 px-2.5 py-2">
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <SapBadge size="sm" variant={summary.failed > 0 ? "error" : "success"}>
            {summary.failed > 0
              ? `Ошибок: ${summary.failed}`
              : formatCleanRunBannerText(summary.passed)}
          </SapBadge>
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
            {`${pluralizeUnitTests(summary.total)} · ${formatUnitDurationMs(summary.durationMs)}`}
          </span>
        </div>
        <div className="flex items-center gap-1">
          {(["all", "failed"] as const).map((m) => (
            <SapButton
              key={m}
              onClick={() => setFilter(m)}
              size="xs"
              variant={filter === m ? "secondary" : "ghost"}
            >
              {m === "all" ? "Все" : `Ошибки (${summary.failed})`}
            </SapButton>
          ))}
          {onRerun ? (
            <SapButton
              disabled={running}
              onClick={onRerun}
              pending={running}
              size="xs"
              variant="outline"
            >
              <PlayIcon aria-hidden className="size-3" />
              Повторить
            </SapButton>
          ) : null}
        </div>
      </div>

      {classes.length === 0 ? (
        <SapEmptyState compact title="Нет тестов по выбранному фильтру" />
      ) : (
        classes.map((cls) => (
          <div className="rounded-md border border-border/60 bg-card/30" key={cls.name}>
            <div className="border-b border-border/50 px-2.5 py-1.5 font-mono font-medium text-xs">
              {cls.name}
            </div>
            <div className="divide-y divide-border/40">
              {cls.methods.map((m) => (
                <div className="flex flex-col gap-1 px-2.5 py-1.5 text-xs" key={m.key}>
                  <div className="flex items-center justify-between gap-2">
                    <button
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left font-mono text-2xs hover:underline"
                      onClick={() =>
                        onOpenSource?.({ className: cls.name, methodName: m.name, line: m.line })
                      }
                      type="button"
                    >
                      {m.status === "failed" ? (
                        <XCircleIcon
                          aria-hidden
                          className="size-3.5 shrink-0 text-error-foreground"
                        />
                      ) : (
                        <CheckCircle2Icon
                          aria-hidden
                          className="size-3.5 shrink-0 text-success-foreground"
                        />
                      )}
                      <span className="truncate">{m.name}</span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      <span className="font-mono text-3xs text-muted-foreground tabular-nums">
                        {formatUnitDurationMs(m.durationMs)}
                      </span>
                      {m.status === "failed" && onFixWithAgent ? (
                        <SapButton onClick={() => onFixWithAgent(m)} size="xs" variant="outline">
                          <SparklesIcon aria-hidden className="size-3" />
                          Исправить
                        </SapButton>
                      ) : null}
                    </div>
                  </div>
                  {m.message ? (
                    <div className="pl-5 text-2xs text-error-foreground">{m.message}</div>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ))
      )}
    </div>
  );
}
