import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../core/ui/cn";

export const settingsErrorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message ? error.message : fallback;

export function useOutsideDismiss<T extends HTMLElement = HTMLDivElement>(
  open: boolean,
  onClose: () => void,
) {
  const ref = useRef<T | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- dismisses popover/menu on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);
  return ref;
}

export interface SapSettingsGroupProps {
  readonly divided?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapSettingsGroup({ divided = true, className, children }: SapSettingsGroupProps) {
  return (
    <div
      className={cn(
        "relative overflow-visible rounded-xl border border-border/60 bg-card/40 text-foreground shadow-xs/5",
        divided && "divide-y divide-border/50",
        className,
      )}
      data-slot="sap-settings-group"
    >
      {children}
    </div>
  );
}

export interface SapSettingsSectionProps {
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  readonly titleAction?: ReactNode | undefined;
  readonly headerAction?: ReactNode | undefined;
  readonly variant?: "grouped" | "plain" | undefined;
  readonly divided?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapSettingsSection({
  title,
  description,
  titleAction,
  headerAction,
  variant = "grouped",
  divided = true,
  className,
  children,
}: SapSettingsSectionProps) {
  return (
    <section className={cn("space-y-2.5", className)} data-slot="sap-settings-section">
      <div className="flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <h2 className="flex min-h-7 items-center gap-2 font-semibold text-base text-foreground">
            {title}
          </h2>
          {titleAction}
        </div>
        {headerAction ? (
          <div className="flex min-h-7 min-w-7 items-center justify-end gap-1.5">
            {headerAction}
          </div>
        ) : null}
        {description ? <p className="w-full text-muted-foreground text-xs">{description}</p> : null}
      </div>
      {variant === "grouped" ? (
        <SapSettingsGroup divided={divided}>{children}</SapSettingsGroup>
      ) : (
        <div className="space-y-2">{children}</div>
      )}
    </section>
  );
}

export interface SapSettingsRowProps {
  readonly title: ReactNode;
  readonly titleAction?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly control?: ReactNode | undefined;
  readonly children?: ReactNode | undefined;
  readonly className?: string | undefined;
}

export function SapSettingsRow({
  title,
  titleAction,
  description,
  control,
  children,
  className,
}: SapSettingsRowProps) {
  return (
    <div
      className={cn("@container/sap-settings-row px-3 py-3 sm:px-4", className)}
      data-slot="sap-settings-row"
    >
      <div className="flex flex-col gap-3 @min-[32rem]/sap-settings-row:grid @min-[32rem]/sap-settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/sap-settings-row:items-center @min-[32rem]/sap-settings-row:gap-8">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex min-h-5 flex-wrap items-center gap-1.5 font-medium text-foreground text-sm">
            <span>{title}</span>
            {titleAction}
          </div>
          {description ? (
            <div className="max-w-2xl text-pretty text-muted-foreground text-xs leading-normal">
              {description}
            </div>
          ) : null}
        </div>
        {control ? (
          <div className="flex w-full min-w-0 shrink-0 flex-wrap items-center gap-2 @min-[32rem]/sap-settings-row:w-auto @min-[32rem]/sap-settings-row:justify-end">
            {control}
          </div>
        ) : null}
      </div>
      {children ? <div className="mt-3">{children}</div> : null}
    </div>
  );
}

export interface SapFoldedSettingsSectionProps {
  readonly title: ReactNode;
  readonly summary?: ReactNode | undefined;
  readonly control?: ReactNode | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children: ReactNode;
}

export function SapFoldedSettingsSection({
  title,
  summary,
  control,
  defaultOpen = false,
  className,
  children,
}: SapFoldedSettingsSectionProps) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <section className={cn("outline-none", className)} data-slot="sap-folded-settings-section">
      <SapSettingsGroup divided={false}>
        <div className="flex flex-wrap items-center gap-x-4 px-3 sm:px-4">
          <button
            aria-expanded={open}
            className="flex min-h-11 min-w-0 flex-1 basis-40 cursor-pointer items-center gap-2 rounded-md py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            data-slot="sap-folded-settings-trigger"
            onClick={() => setOpen((c) => !c)}
            type="button"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-150 motion-reduce:transition-none",
                open && "rotate-90",
              )}
            />
            <span className="shrink-0 font-medium text-foreground text-sm">{title}</span>
            {summary ? (
              <span className="min-w-0 truncate text-muted-foreground text-xs">{summary}</span>
            ) : null}
          </button>
          {control ? (
            <div className="ms-auto flex max-w-full items-center py-1.5">{control}</div>
          ) : null}
        </div>
        {open ? (
          <div
            className="border-t border-border/50 px-3 py-4 sm:px-4"
            data-slot="sap-folded-settings-body"
          >
            {children}
          </div>
        ) : null}
      </SapSettingsGroup>
    </section>
  );
}
