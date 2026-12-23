import type { ReactNode } from "react";
import { useSapHost } from "../../host/SapHostContext";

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
  const { controls } = useSapHost();
  return (
    <controls.ConfirmDialog
      busy={busy}
      cancelLabel={cancelLabel}
      className={className}
      confirmLabel={confirmLabel}
      data-slot="sap-confirm-dialog"
      description={description}
      onConfirm={onConfirm}
      onOpenChange={onOpenChange}
      open={open}
      title={title}
      tone={tone}
    />
  );
}
