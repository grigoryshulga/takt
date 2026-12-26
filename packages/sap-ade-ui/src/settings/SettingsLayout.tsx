import { ChevronRightIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../core/ui/cn";

type Opt<T> = T | undefined;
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

const S = {
  grp: "relative overflow-visible rounded-xl border border-border/60 bg-card/40 text-foreground shadow-xs/5",
  secHdr: "flex min-h-7 flex-wrap items-start justify-between gap-x-4 gap-y-1 px-3 sm:px-4",
  row: "@container/sap-settings-row px-3 py-3 sm:px-4",
  rowGrid:
    "flex flex-col gap-3 @min-[32rem]/sap-settings-row:grid @min-[32rem]/sap-settings-row:grid-cols-[minmax(0,1fr)_auto] @min-[32rem]/sap-settings-row:items-center @min-[32rem]/sap-settings-row:gap-8",
  rowCtrl:
    "flex w-full min-w-0 shrink-0 flex-wrap items-center gap-2 @min-[32rem]/sap-settings-row:w-auto @min-[32rem]/sap-settings-row:justify-end",
  foldBtn:
    "flex min-h-11 min-w-0 flex-1 basis-40 cursor-pointer items-center gap-2 rounded-md py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
};

export interface SapSettingsGroupProps {
  readonly divided?: Opt<boolean>;
  readonly className?: Opt<string>;
  readonly children: ReactNode;
}
export const SapSettingsGroup = ({
  divided = true,
  className,
  children,
}: SapSettingsGroupProps) => (
  <div
    className={cn(S.grp, divided && "divide-y divide-border/50", className)}
    data-slot="sap-settings-group"
  >
    {children}
  </div>
);

export interface SapSettingsSectionProps {
  readonly title: ReactNode;
  readonly description?: Opt<ReactNode>;
  readonly titleAction?: Opt<ReactNode>;
  readonly headerAction?: Opt<ReactNode>;
  readonly variant?: Opt<"grouped" | "plain">;
  readonly divided?: Opt<boolean>;
  readonly className?: Opt<string>;
  readonly children: ReactNode;
}
export const SapSettingsSection = ({
  title,
  description,
  titleAction,
  headerAction,
  variant = "grouped",
  divided = true,
  className,
  children,
}: SapSettingsSectionProps) => (
  <section className={cn("space-y-2.5", className)} data-slot="sap-settings-section">
    <div className={S.secHdr}>
      <div className="flex min-w-0 items-center gap-2">
        <h2 className="flex min-h-7 items-center gap-2 font-semibold text-base text-foreground">
          {title}
        </h2>
        {titleAction}
      </div>
      {headerAction && (
        <div className="flex min-h-7 min-w-7 items-center justify-end gap-1.5">{headerAction}</div>
      )}
      {description && <p className="w-full text-muted-foreground text-xs">{description}</p>}
    </div>
    {variant === "grouped" ? (
      <SapSettingsGroup divided={divided}>{children}</SapSettingsGroup>
    ) : (
      <div className="space-y-2">{children}</div>
    )}
  </section>
);

export interface SapSettingsRowProps {
  readonly title: ReactNode;
  readonly titleAction?: Opt<ReactNode>;
  readonly description?: Opt<ReactNode>;
  readonly control?: Opt<ReactNode>;
  readonly children?: Opt<ReactNode>;
  readonly className?: Opt<string>;
}
export const SapSettingsRow = ({
  title,
  titleAction,
  description,
  control,
  children,
  className,
}: SapSettingsRowProps) => (
  <div className={cn(S.row, className)} data-slot="sap-settings-row">
    <div className={S.rowGrid}>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex min-h-5 flex-wrap items-center gap-1.5 font-medium text-foreground text-sm">
          <span>{title}</span>
          {titleAction}
        </div>
        {description && (
          <div className="max-w-2xl text-pretty text-muted-foreground text-xs leading-normal">
            {description}
          </div>
        )}
      </div>
      {control && <div className={S.rowCtrl}>{control}</div>}
    </div>
    {children && <div className="mt-3">{children}</div>}
  </div>
);

export interface SapFoldedSettingsSectionProps {
  readonly title: ReactNode;
  readonly summary?: Opt<ReactNode>;
  readonly control?: Opt<ReactNode>;
  readonly defaultOpen?: Opt<boolean>;
  readonly className?: Opt<string>;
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
            className={S.foldBtn}
            data-slot="sap-folded-settings-trigger"
            onClick={() => setOpen((c) => !c)}
            type="button"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground transition-transform duration-150",
                open && "rotate-90",
              )}
            />
            <span className="shrink-0 font-medium text-foreground text-sm">{title}</span>
            {summary && (
              <span className="min-w-0 truncate text-muted-foreground text-xs">{summary}</span>
            )}
          </button>
          {control && <div className="ms-auto flex max-w-full items-center py-1.5">{control}</div>}
        </div>
        {open && (
          <div
            className="border-t border-border/50 px-3 py-4 sm:px-4"
            data-slot="sap-folded-settings-body"
          >
            {children}
          </div>
        )}
      </SapSettingsGroup>
    </section>
  );
}
