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
      className={cn("sap-shimmer", shapeClasses[shape], className)}
      data-slot="sap-skeleton"
      role={label ? "status" : undefined}
    />
  );
}

export interface SapSkeletonPresetProps {
  readonly count?: number | undefined;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

/** Proportional skeleton for Pull Request rows / chat anchor cards (CLS = 0, 1px borders, no object names). */
export function SapPrListSkeleton({
  count = 3,
  className,
  label = "Загрузка списка SAP PR",
}: SapSkeletonPresetProps) {
  const rows = Array.from({ length: Math.max(1, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn("divide-y divide-border/50 border-y border-border/60", className)}
      data-slot="sap-pr-list-skeleton"
      role="status"
    >
      {rows.map((index) => (
        <div className="flex flex-col gap-2 px-3 py-2.5" key={index}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SapSkeleton className="h-4 w-12" />
              <SapSkeleton className="h-4 w-28" />
            </div>
            <div className="flex items-center gap-1.5">
              <SapSkeleton className="h-4 w-9" />
              <SapSkeleton className="h-3.5 w-10" />
            </div>
          </div>
          <SapSkeleton className="h-4 w-4/5" />
          <div className="flex items-center justify-between gap-2">
            <SapSkeleton className="h-3 w-36" />
            <SapSkeleton className="h-5 w-20" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Proportional skeleton for `SapPrCommitsTab` commit feed (CLS = 0, 1px hairline dividers). */
export function SapPrCommitsSkeleton({
  count = 3,
  className,
  label = "Загрузка коммитов SAP PR",
}: SapSkeletonPresetProps) {
  const rows = Array.from({ length: Math.max(1, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn("divide-y divide-border/50", className)}
      data-slot="sap-pr-commits-skeleton"
      role="status"
    >
      {rows.map((index) => (
        <div className="flex flex-col gap-2 px-3 py-2.5" key={index}>
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <SapSkeleton className="h-4 w-14 shrink-0" />
              <SapSkeleton className="h-4 w-3/5" />
            </div>
            <SapSkeleton className="h-3.5 w-10 shrink-0" />
          </div>
          <div className="flex items-center justify-between gap-2 pl-16">
            <div className="flex items-center gap-2">
              <SapSkeleton className="h-3.5 w-14" />
              <SapSkeleton className="h-3.5 w-12" />
              <SapSkeleton className="h-4 w-32" />
            </div>
            <SapSkeleton className="h-4 w-24" />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Proportional skeleton for code diff panels (header toolbar + numbered code lines). */
export function SapDiffSkeleton({
  count = 6,
  className,
  label = "Загрузка сравнения кода",
}: SapSkeletonPresetProps) {
  const widths = ["w-3/4", "w-5/6", "w-2/3", "w-4/5", "w-1/2", "w-11/12"] as const;
  const rows = Array.from({ length: Math.max(2, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn(
        "overflow-hidden rounded-[var(--control-radius)] border border-border/60",
        className,
      )}
      data-slot="sap-diff-skeleton"
      role="status"
    >
      <div className="flex h-9 items-center justify-between border-b border-border/60 px-3">
        <div className="flex items-center gap-2">
          <SapSkeleton className="h-4 w-12" />
          <SapSkeleton className="h-4 w-40" />
        </div>
        <div className="flex items-center gap-1.5">
          <SapSkeleton className="h-5 w-10" />
          <SapSkeleton className="h-5 w-14" />
        </div>
      </div>
      <div className="space-y-2 p-3">
        {rows.map((index) => (
          <div className="flex items-center gap-3" key={index}>
            <SapSkeleton className="h-3.5 w-7 shrink-0" />
            <SapSkeleton className={cn("h-3.5", widths[index % widths.length])} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Proportional skeleton for SAP Inspector tabs (Overview / Where Used / Table). */
export function SapInspectorTabSkeleton({
  count = 5,
  className,
  label = "Загрузка вкладки инспектора",
}: SapSkeletonPresetProps) {
  const widths = ["w-4/5", "w-2/3", "w-11/12", "w-3/5", "w-3/4"] as const;
  const rows = Array.from({ length: Math.max(2, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn("flex flex-col gap-3 p-3", className)}
      data-slot="sap-inspector-tab-skeleton"
      role="status"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2.5">
        <div className="flex items-center gap-2">
          <SapSkeleton className="h-4.5 w-12" />
          <SapSkeleton className="h-4.5 w-44" />
        </div>
        <SapSkeleton className="h-4.5 w-12" />
      </div>
      <div className="space-y-2.5">
        {rows.map((index) => (
          <div className="flex items-center gap-2.5" key={index}>
            <SapSkeleton className="size-3.5 shrink-0" />
            <SapSkeleton className={cn("h-3.5", widths[index % widths.length])} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Proportional skeleton for SE16 table data and structure grids. */
export function SapTableGridSkeleton({
  count = 5,
  className,
  label = "Загрузка таблицы",
}: SapSkeletonPresetProps) {
  const rows = Array.from({ length: Math.max(2, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn(
        "overflow-hidden rounded-[var(--control-radius)] border border-border/60",
        className,
      )}
      data-slot="sap-table-grid-skeleton"
      role="status"
    >
      <div className="grid grid-cols-4 gap-3 border-b border-border/60 bg-muted/30 px-3 py-2">
        <SapSkeleton className="h-3.5 w-16" />
        <SapSkeleton className="h-3.5 w-24" />
        <SapSkeleton className="h-3.5 w-20" />
        <SapSkeleton className="h-3.5 w-16" />
      </div>
      <div className="divide-y divide-border/50">
        {rows.map((index) => (
          <div className="grid grid-cols-4 gap-3 px-3 py-2" key={index}>
            <SapSkeleton className="h-3.5 w-4/5" />
            <SapSkeleton className="h-3.5 w-3/4" />
            <SapSkeleton className="h-3.5 w-2/3" />
            <SapSkeleton className="h-3.5 w-1/2" />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Proportional skeleton for package trees and repository lists. */
export function SapTreeListSkeleton({
  count = 6,
  className,
  label = "Загрузка дерева объектов",
}: SapSkeletonPresetProps) {
  const indents = ["pl-0", "pl-4", "pl-4", "pl-8", "pl-4", "pl-0"] as const;
  const widths = ["w-36", "w-44", "w-32", "w-48", "w-40", "w-28"] as const;
  const rows = Array.from({ length: Math.max(2, count) }, (_, index) => index);
  return (
    <div
      aria-busy="true"
      aria-label={label}
      className={cn("flex flex-col gap-2 p-2.5", className)}
      data-slot="sap-tree-list-skeleton"
      role="status"
    >
      {rows.map((index) => (
        <div className={cn("flex items-center gap-2", indents[index % indents.length])} key={index}>
          <SapSkeleton className="size-3.5 shrink-0" />
          <SapSkeleton className={cn("h-3.5", widths[index % widths.length])} />
        </div>
      ))}
    </div>
  );
}
