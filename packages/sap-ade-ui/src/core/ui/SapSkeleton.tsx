import { cn } from "./cn";

export interface SapSkeletonProps {
  readonly className?: string | undefined;
  readonly shape?: "block" | "card" | "pill" | undefined;
  readonly label?: string | undefined;
}

const shapeClasses = {
  block: "rounded-sm",
  card: "rounded-lg",
  pill: "rounded-full",
} as const;

export function SapSkeleton({ className, shape = "block", label }: SapSkeletonProps) {
  return (
    <div
      aria-label={label}
      aria-live={label ? "polite" : undefined}
      className={cn(
        "bg-muted-foreground/15 motion-safe:animate-pulse",
        shapeClasses[shape],
        className,
      )}
      data-slot="sap-skeleton"
      role={label ? "status" : undefined}
    />
  );
}
