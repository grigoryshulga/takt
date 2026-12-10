import { ClockIcon } from "lucide-react";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";

export function formatDeferredSyntaxTooltip(
  dependsOn?: readonly string[] | undefined,
  afterLabel?: string | undefined,
): string {
  const deps = (dependsOn ?? []).map((item) => item.trim()).filter(Boolean);
  if (deps.length > 0) {
    return `Проверка синтаксиса выполнится после активации: ${deps.join(", ")}`;
  }
  const cleanAfter = afterLabel?.trim();
  if (cleanAfter) {
    return `Проверка синтаксиса выполнится после активации (${cleanAfter})`;
  }
  return "Проверка синтаксиса выполнится после активации предшествующих шагов";
}

export function formatDeferredDiffBanner(
  deferredCount: number,
  dependsOn?: readonly string[] | undefined,
): string {
  const deps = (dependsOn ?? []).map((item) => item.trim()).filter(Boolean);
  const depSuffix = deps.length > 0 ? ` (${deps.join(", ")})` : "";
  if (deferredCount <= 1) {
    return `Зависимый шаг пройдёт проверку синтаксиса и активацию последовательно сразу после предшествующих шагов${depSuffix}.`;
  }
  return `Зависимые шаги (${deferredCount}) пройдут проверку синтаксиса и активацию последовательно сразу после предшествующих шагов.`;
}

export interface DeferredSyntaxBadgeProps {
  readonly dependsOn?: readonly string[] | undefined;
  readonly afterLabel?: string | undefined;
  readonly className?: string | undefined;
}

export function DeferredSyntaxBadge({
  dependsOn,
  afterLabel,
  className,
}: DeferredSyntaxBadgeProps) {
  const deps = (dependsOn ?? []).map((item) => item.trim()).filter(Boolean);
  const tooltip = formatDeferredSyntaxTooltip(deps, afterLabel);
  return (
    <SapTooltip label={tooltip}>
      <span
        aria-label={`Отложенная проверка. ${tooltip}`}
        className={cn(
          "relative inline-flex h-4 min-w-4 shrink-0 cursor-default items-center justify-center gap-1 whitespace-nowrap rounded-[.25rem] border border-warning/30 bg-warning/8 px-1 font-medium text-3xs text-warning-foreground leading-none tabular-nums dark:bg-warning/16",
          className,
        )}
        data-depends-on={deps.length > 0 ? deps.join(",") : undefined}
        data-slot="sap-deferred-syntax-badge"
      >
        <ClockIcon aria-hidden className="size-2.5 shrink-0 opacity-85" />
        Отложенная проверка
      </span>
    </SapTooltip>
  );
}
