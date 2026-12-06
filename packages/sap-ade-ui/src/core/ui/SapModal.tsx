import { Dialog } from "@base-ui/react/dialog";
import { XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";

const maxWidthClasses = {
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
  children,
}: SapModalProps) {
  return (
    <Dialog.Root onOpenChange={onOpenChange} open={open}>
      <Dialog.Portal>
        <Dialog.Backdrop className="dialog-backdrop fixed inset-0 z-50 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Dialog.Popup
          className={cn(
            "dialog-glass fixed top-1/2 left-1/2 z-50 flex max-h-[85dvh] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border p-5 text-card-foreground outline-none transition-[scale,opacity] duration-150 data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag]",
            maxWidthClasses[maxWidth],
            className,
          )}
          data-slot="sap-modal"
        >
          <div className="mb-3 flex items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <Dialog.Title className="truncate font-semibold text-base">{title}</Dialog.Title>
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
              className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
            >
              <XIcon aria-hidden className="size-4" />
            </Dialog.Close>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto scrollbar-gutter-both pr-1">
            {children}
          </div>
          {footer ? <div className="mt-3 flex items-center justify-end gap-2">{footer}</div> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
