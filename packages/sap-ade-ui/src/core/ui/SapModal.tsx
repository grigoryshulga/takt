import { Dialog } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";

const maxWidthClasses = {
  "2xl": "w-[min(96vw,74rem)] h-[86dvh]",
  lg: "w-[min(92vw,44rem)]",
  md: "w-[min(92vw,36rem)]",
  sm: "w-[min(92vw,28rem)]",
  xl: "w-[min(94vw,60rem)]",
} as const;

export interface SapModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly subtitle?: ReactNode | undefined;
  readonly badge?: ReactNode | undefined;
  readonly maxWidth?: keyof typeof maxWidthClasses | undefined;
  readonly footer?: ReactNode | undefined;
  readonly className?: string | undefined;
  readonly bodyClassName?: string | undefined;
  readonly flushBody?: boolean | undefined;
  readonly closeDisabled?: boolean | undefined;
  readonly children: ReactNode;
}

export function SapModal({
  open,
  onOpenChange,
  title,
  subtitle,
  badge,
  maxWidth = "md",
  footer,
  className,
  bodyClassName,
  flushBody = false,
  closeDisabled = false,
  children,
}: SapModalProps) {
  return (
    <Dialog.Root onOpenChange={onOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop fixed inset-0 z-50 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Viewport className="fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4 [-webkit-app-region:no-drag]">
          <Dialog.Popup
            className={cn(
              "dialog-glass row-start-2 flex flex-col overflow-hidden rounded-2xl border bg-popover/95 text-popover-foreground shadow-2xl outline-none transition-[scale,opacity] duration-150 data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag]",
              maxWidth === "2xl" ? "max-h-[90dvh]" : "max-h-[85dvh]",
              maxWidthClasses[maxWidth],
              className,
            )}
            data-slot="sap-modal"
          >
            <div
              className={cn(
                "flex shrink-0 items-start justify-between gap-3 border-border/60 border-b",
                flushBody ? "px-5 py-3.5" : "px-6 pt-5 pb-3.5",
              )}
            >
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <Dialog.Title className="truncate font-semibold text-base leading-snug">
                    {title}
                  </Dialog.Title>
                  {badge}
                </div>
                {subtitle ? (
                  <Dialog.Description className="mt-0.5 text-muted-foreground text-xs">
                    {subtitle}
                  </Dialog.Description>
                ) : null}
              </div>
              <Dialog.Close
                aria-label="Закрыть"
                className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                disabled={closeDisabled}
              >
                <XIcon aria-hidden className="size-4" />
              </Dialog.Close>
            </div>
            <div
              className={cn(
                flushBody
                  ? "flex min-h-0 flex-1 flex-col overflow-hidden"
                  : "min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both px-6 py-4",
                bodyClassName,
              )}
            >
              {children}
            </div>
            {footer ? (
              <div
                className={cn(
                  "flex shrink-0 items-center justify-end gap-2 border-border/60 border-t bg-muted/45",
                  flushBody ? "px-5 py-3" : "px-6 py-3.5",
                )}
              >
                {footer}
              </div>
            ) : null}
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
