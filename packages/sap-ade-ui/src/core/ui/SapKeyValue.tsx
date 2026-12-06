import type { ReactNode } from "react";
import { cn } from "./cn";

export interface SapKeyValueItem {
  readonly label: string;
  readonly value: ReactNode;
  readonly mono?: boolean | undefined;
  readonly tone?: "default" | "danger" | "success" | "warning" | undefined;
}

export interface SapKeyValueProps {
  readonly items: readonly SapKeyValueItem[];
  readonly className?: string | undefined;
  readonly dense?: boolean | undefined;
}

const toneClasses = {
  default: "text-foreground",
  danger: "text-error-foreground",
  success: "text-success-foreground",
  warning: "text-warning-foreground",
} as const;

export function SapKeyValue({ items, className, dense = false }: SapKeyValueProps) {
  return (
    <dl
      className={cn("grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline", className)}
      data-slot="sap-key-value"
    >
      {items.map((item) => (
        <div className="contents" key={item.label}>
          <dt
            className={cn(
              "min-w-0 pr-3 text-muted-foreground",
              dense ? "py-0.5 text-2xs" : "py-1 text-xs",
            )}
          >
            {item.label}
          </dt>
          <dd
            className={cn(
              "min-w-0 break-words tabular-nums",
              dense ? "py-0.5 text-2xs" : "py-1 text-xs",
              item.mono && "font-mono",
              toneClasses[item.tone ?? "default"],
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
