import { LaptopIcon, LayersIcon, RotateCcwIcon, ServerIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { SapButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import type { SapMachineKind, SapMixedFieldState, SapSettingFieldKey } from "./sapSyncModel";

export interface SapMixedIndicatorProps {
  readonly mixed?: SapMixedFieldState | undefined;
  readonly busy?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly onApplyToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetDifferences?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectEnvironment?: ((environmentId: string) => void) | undefined;
}

function EnvironmentRowIcon({
  kind,
  isLocal,
}: {
  readonly kind?: SapMachineKind | undefined;
  readonly isLocal?: boolean | undefined;
}) {
  if (kind === "local" || (kind === undefined && isLocal === true)) {
    return <LaptopIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return <ServerIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function SapMixedValuesPopoverContent({
  mixed,
  busy = false,
  onApplyToAll,
  onResetDifferences,
  onSelectEnvironment,
  onClose,
}: {
  readonly mixed: SapMixedFieldState;
  readonly busy?: boolean | undefined;
  readonly onApplyToAll?:
    | ((fieldKey: SapSettingFieldKey, sourceEnvironmentId: string) => void)
    | undefined;
  readonly onResetDifferences?: ((fieldKey: SapSettingFieldKey) => void) | undefined;
  readonly onSelectEnvironment?: ((environmentId: string) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
}) {
  return (
    <div
      aria-label={`Различающиеся значения (Mixed): ${mixed.title}`}
      className="dropdown-glass fixed inset-x-4 bottom-4 z-[130] max-h-[70dvh] overflow-y-auto rounded-lg border border-border/60 text-foreground shadow-[0_16px_40px_-18px_rgb(0_0_0/55%)] dark:shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] sm:absolute sm:inset-x-auto sm:bottom-auto sm:top-full sm:left-0 sm:mt-1.5 sm:w-84 sm:max-w-[calc(100vw-2rem)] sm:overflow-hidden"
      data-sap-mixed-popover={mixed.fieldKey}
      data-slot="sap-mixed-popover"
      role="dialog"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/50 px-3 py-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <LayersIcon aria-hidden className="size-3.5 shrink-0 text-warning-foreground" />
          <span className="truncate font-medium text-foreground text-xs">{mixed.title}</span>
        </div>
        <span className="shrink-0 font-mono text-3xs text-muted-foreground tabular-nums">
          {`${mixed.entries.length} окр.`}
        </span>
      </div>

      <ul className="divide-y divide-border/50" role="list">
        {mixed.entries.map((entry) => (
          <li
            className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
            data-sap-mixed-env={entry.environmentId}
            key={entry.environmentId}
          >
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex min-w-0 items-center gap-1.5">
                <EnvironmentRowIcon isLocal={entry.isLocal} kind={entry.kind} />
                {onSelectEnvironment ? (
                  <button
                    className="min-w-0 cursor-pointer truncate font-medium text-foreground text-xs transition-colors hover:text-primary hover:underline"
                    onClick={() => {
                      onSelectEnvironment(entry.environmentId);
                      onClose?.();
                    }}
                    type="button"
                  >
                    {entry.environmentLabel}
                  </button>
                ) : (
                  <span className="min-w-0 truncate font-medium text-foreground text-xs">
                    {entry.environmentLabel}
                  </span>
                )}
                {entry.isLocal ? (
                  <span className="shrink-0 text-3xs text-muted-foreground">(текущее)</span>
                ) : null}
              </div>
              <div className="truncate pl-5 font-mono text-2xs text-muted-foreground tabular-nums">
                {entry.displayValue}
              </div>
            </div>

            {onApplyToAll ? (
              <SapButton
                className="shrink-0"
                data-sap-mixed-apply={entry.environmentId}
                disabled={busy}
                onClick={() => {
                  onApplyToAll(mixed.fieldKey, entry.environmentId);
                  onClose?.();
                }}
                size="xs"
                variant="outline"
              >
                Ко всем
              </SapButton>
            ) : null}
          </li>
        ))}
      </ul>

      {onResetDifferences ? (
        <div className="flex items-center justify-between gap-2 border-t border-border/50 bg-muted/25 px-3 py-2">
          <span className="text-3xs text-muted-foreground">Уравнять значения на окружениях</span>
          <SapButton
            data-sap-mixed-reset={mixed.fieldKey}
            disabled={busy}
            onClick={() => {
              onResetDifferences(mixed.fieldKey);
              onClose?.();
            }}
            size="xs"
            variant="ghost"
          >
            <RotateCcwIcon aria-hidden className="size-3" />
            Сбросить различия
          </SapButton>
        </div>
      ) : null}
    </div>
  );
}

export function SapMixedIndicator({
  mixed,
  busy = false,
  defaultOpen = false,
  onApplyToAll,
  onResetDifferences,
  onSelectEnvironment,
}: SapMixedIndicatorProps) {
  const [open, setOpen] = useState(defaultOpen);
  const rootRef = useRef<HTMLSpanElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses mixed-values popover on outside click or Escape key while open
  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [open]);

  if (!mixed || !mixed.isMixed || mixed.entries.length < 2) {
    return null;
  }

  return (
    <span className="relative inline-flex items-center" ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`${mixed.title}: значения различаются на окружениях (Mixed)`}
        className={cn(
          "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md p-1 text-warning outline-none transition-colors hover:text-warning-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed",
          busy && "opacity-64",
        )}
        data-sap-mixed-trigger={mixed.fieldKey}
        data-slot="sap-mixed-indicator"
        disabled={busy}
        onClick={() => setOpen((current) => !current)}
        type="button"
      >
        <LayersIcon aria-hidden className="size-4 shrink-0" />
      </button>

      {open ? (
        <SapMixedValuesPopoverContent
          busy={busy}
          mixed={mixed}
          onApplyToAll={onApplyToAll}
          onClose={() => setOpen(false)}
          onResetDifferences={onResetDifferences}
          onSelectEnvironment={onSelectEnvironment}
        />
      ) : null}
    </span>
  );
}
