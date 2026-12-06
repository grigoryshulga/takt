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
        <AlertDialog.Popup
          className={cn(
            "dialog-glass fixed top-1/2 left-1/2 z-50 flex w-[min(92vw,30rem)] -translate-x-1/2 -translate-y-1/2 flex-col rounded-2xl border p-5 text-card-foreground outline-none transition-[scale,opacity] duration-150 data-ending-style:scale-98 data-starting-style:scale-98 data-ending-style:opacity-0 data-starting-style:opacity-0 [-webkit-app-region:no-drag]",
            className,
          )}
          data-slot="sap-confirm-dialog"
        >
          <AlertDialog.Title className="font-semibold text-base">{title}</AlertDialog.Title>
          <AlertDialog.Description className="mt-1 text-muted-foreground text-sm">
            {description}
          </AlertDialog.Description>
          <div className="mt-4 flex items-center justify-end gap-2">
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
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
