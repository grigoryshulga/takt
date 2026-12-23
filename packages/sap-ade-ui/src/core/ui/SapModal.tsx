import type { ReactNode } from "react";
import { useSapHost } from "../../host/SapHostContext";
import { cn } from "./cn";

const maxWidthClasses = {
  "2xl": "h-[86dvh] max-h-full sm:max-h-[90dvh] sm:max-w-[74rem]",
  lg: "max-h-full sm:max-h-[85dvh] sm:max-w-[44rem]",
  md: "max-h-full sm:max-h-[85dvh] sm:max-w-[36rem]",
  sm: "max-h-full sm:max-h-[85dvh] sm:max-w-[28rem]",
  xl: "max-h-full sm:max-h-[85dvh] sm:max-w-[60rem]",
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
  const { controls } = useSapHost();
  return (
    <controls.Dialog
      bodyClassName={bodyClassName}
      className={cn(maxWidthClasses[maxWidth], className)}
      closeDisabled={closeDisabled}
      data-slot="sap-modal"
      description={subtitle || undefined}
      flushBody={flushBody}
      footer={footer || undefined}
      headerBadge={badge}
      onOpenChange={onOpenChange}
      open={open}
      title={title}
    >
      {children}
    </controls.Dialog>
  );
}
