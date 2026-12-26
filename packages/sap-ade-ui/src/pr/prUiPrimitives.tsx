import { CheckIcon, CircleIcon, LoaderCircleIcon, XCircleIcon } from "lucide-react";
import type { ReactNode } from "react";
import { SapButton, type SapButtonSize, type SapButtonVariant } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import type { SapPrForeignLockDetail } from "./sapPrDataModel";
import { humanizeLimuMethodText } from "./sapPrFormatting";

export function PrActionBtn({
  onRun,
  label,
  pendingLabel,
  size = "compact",
  variant = "outline",
  dataSlot,
  successLabel,
  resetDelayMs,
  icon,
}: {
  readonly onRun: () => Promise<void> | void;
  readonly label: string;
  readonly pendingLabel: string;
  readonly size?: SapButtonSize;
  readonly variant?: SapButtonVariant;
  readonly dataSlot?: string;
  readonly successLabel?: string;
  readonly resetDelayMs?: number;
  readonly icon?: ReactNode;
}) {
  const act = useAsyncAction(
    async () => void (await onRun()),
    resetDelayMs ? { resetDelayMs } : undefined,
  );
  return (
    <SapButton
      actionStatus={act.status}
      data-slot={dataSlot}
      onClick={() => void act.run()}
      pending={act.pending}
      pendingLabel={pendingLabel}
      size={size}
      successLabel={successLabel}
      variant={variant}
    >
      {icon}
      <span>{label}</span>
    </SapButton>
  );
}

export function PrForeignLockList({
  details,
  stripMiddot = false,
}: {
  readonly details: readonly SapPrForeignLockDetail[];
  readonly stripMiddot?: boolean;
}) {
  if (!details.length) return null;
  return (
    <div
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-2xs leading-relaxed"
      data-slot="sap-pr-foreign-lock-details"
    >
      {details.map((d, i) => {
        const text = stripMiddot
          ? d.objectName && d.method
            ? `${d.objectName} ${d.method}`
            : d.label.replace(/\s*[·•]\s*/g, " ").trim()
          : d.label;
        return (
          <span
            className="inline-flex max-w-full min-w-0 flex-wrap items-baseline"
            key={`${d.objectName ?? ""}:${d.method ?? ""}:${d.transport ?? ""}:${d.label}`}
          >
            <span
              className={cn(
                "min-w-0 break-words font-mono font-medium",
                stripMiddot && "text-foreground",
              )}
            >
              {text}
            </span>
            {d.transport && (
              <span className="ml-1 shrink-0 font-mono text-muted-foreground tabular-nums">{`(запрос ${d.transport})`}</span>
            )}
            {i < details.length - 1 && (
              <span aria-hidden className="text-muted-foreground">
                ,
              </span>
            )}
          </span>
        );
      })}
    </div>
  );
}

export function PrCheckStatusIcon({
  status,
  sizeCls = "size-3.5",
  colored = false,
}: {
  readonly status: string | undefined;
  readonly sizeCls?: string;
  readonly colored?: boolean;
}) {
  if (status === "success")
    return (
      <CheckIcon
        aria-hidden
        className={cn(sizeCls, "shrink-0", colored && "text-success-foreground")}
      />
    );
  if (status === "running" || status === "pending")
    return (
      <LoaderCircleIcon
        aria-hidden
        className={cn(sizeCls, "shrink-0 sap-spinner", colored && "text-info-foreground")}
      />
    );
  if (status === "failure" || status === "action-required")
    return (
      <XCircleIcon
        aria-hidden
        className={cn(sizeCls, "shrink-0", colored && "text-error-foreground")}
      />
    );
  return (
    <CircleIcon
      aria-hidden
      className={cn(sizeCls, "shrink-0", colored ? "text-muted-foreground" : "opacity-60")}
    />
  );
}

export function formatRecoveryStepLabel(
  step: Readonly<Record<string, unknown>>,
  idx: number,
  stripMiddot = false,
): string {
  let raw = "";
  for (const k of ["label", "title", "summary", "operation"]) {
    if (typeof step[k] === "string" && step[k].trim()) {
      raw = step[k].trim();
      break;
    }
  }
  if (!raw) {
    raw = [step.kind, step.target ?? step.objectName]
      .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      .map((v) => v.trim())
      .join(" ");
  }
  const text = humanizeLimuMethodText(raw);
  return (stripMiddot ? text.replace(/\s*[·•]\s*/g, " ") : text) || `Шаг ${idx + 1}`;
}
