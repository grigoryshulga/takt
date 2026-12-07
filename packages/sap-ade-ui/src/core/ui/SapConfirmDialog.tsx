import { AlertDialog } from "@base-ui/react/alert-dialog";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { SapButton } from "./SapButton";

export interface SapConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel?: string | undefined;
  readonly tone?: "danger" | "primary" | undefined;
  readonly busy?: boolean | undefined;
  readonly onConfirm: () => void;
  readonly className?: string | undefined;
}

export function SapConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel = "Отмена",
  tone = "primary",
  busy = false,
  onConfirm,
  className,
}: SapConfirmDialogProps) {
  return (
    <AlertDialog.Root onOpenChange={onOpenChange} open={open}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="dialog-backdrop fixed inset-0 z-50 transition-opacity duration-200 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <AlertDialog.Viewport className="fixed inset-0 z-50 grid grid-rows-[1fr_auto_1fr] justify-items-center p-4 [-webkit-app-region:no-drag]">
          <AlertDialog.Popup
            className={cn(
              "dialog-glass row-start-2 flex w-[min(92vw,28rem)] max-h-[85dvh] flex-col overflow-hidden rounded-2xl border bg-popover/95 text-popover-foreground shadow-2xl outline-none transition-[scale,opacity] duration-150 data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag]",
              className,
            )}
            data-slot="sap-confirm-dialog"
          >
            <div className="px-6 pt-5 pb-4">
              <AlertDialog.Title className="font-semibold text-base">{title}</AlertDialog.Title>
              <AlertDialog.Description className="mt-1.5 text-muted-foreground text-sm">
                {description}
              </AlertDialog.Description>
            </div>
            <div className="flex items-center justify-end gap-2 border-t border-border/60 bg-muted/45 px-6 py-3.5">
              <SapButton onClick={() => onOpenChange(false)} variant="outline">
                {cancelLabel}
              </SapButton>
              <SapButton
                loading={busy}
                onClick={onConfirm}
                variant={tone === "danger" ? "destructive" : "default"}
              >
                {confirmLabel}
              </SapButton>
            </div>
          </AlertDialog.Popup>
        </AlertDialog.Viewport>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
