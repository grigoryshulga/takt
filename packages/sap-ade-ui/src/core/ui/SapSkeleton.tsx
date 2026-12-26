import type { ReactNode } from "react";
import { cn } from "./cn";

export interface SapSkeletonProps {
  readonly className?: string | undefined;
  readonly shape?: "block" | "card" | "pill" | undefined;
  readonly label?: string | undefined;
}
export interface SapSkeletonPresetProps {
  readonly count?: number | undefined;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

const SHAPES = { block: "rounded-sm", card: "rounded-lg", pill: "rounded-full" } as const;

export function SapSkeleton({ className, shape = "block", label }: SapSkeletonProps) {
  return (
    <div
      aria-label={label}
      aria-live={label ? "polite" : undefined}
      className={cn("sap-shimmer", SHAPES[shape], className)}
      data-slot="sap-skeleton"
      role={label ? "status" : undefined}
    />
  );
}

const Shell = ({
  label,
  slot,
  className,
  children,
}: {
  label: string;
  slot: string;
  className?: string;
  children: ReactNode;
}) => (
  <div aria-busy="true" aria-label={label} className={className} data-slot={slot} role="status">
    {children}
  </div>
);
const times = (n: number, min: number) => Array.from({ length: Math.max(min, n) }, (_, i) => i);
const DIFF_W = ["w-3/4", "w-5/6", "w-2/3", "w-4/5", "w-1/2", "w-11/12"] as const;
const INSP_W = ["w-4/5", "w-2/3", "w-11/12", "w-3/5", "w-3/4"] as const;
const TREE_I = ["pl-0", "pl-4", "pl-4", "pl-8", "pl-4", "pl-0"] as const;
const TREE_W = ["w-36", "w-44", "w-32", "w-48", "w-40", "w-28"] as const;

export const SapPrListSkeleton = ({
  count = 3,
  className,
  label = "Загрузка списка SAP PR",
}: SapSkeletonPresetProps) => (
  <Shell
    className={cn("divide-y divide-border/50 border-y border-border/60", className)}
    label={label}
    slot="sap-pr-list-skeleton"
  >
    {times(count, 1).map((i) => (
      <div className="flex flex-col gap-2 px-3 py-2.5" key={i}>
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
  </Shell>
);

export const SapPrCommitsSkeleton = ({
  count = 3,
  className,
  label = "Загрузка коммитов SAP PR",
}: SapSkeletonPresetProps) => (
  <Shell
    className={cn("divide-y divide-border/50", className)}
    label={label}
    slot="sap-pr-commits-skeleton"
  >
    {times(count, 1).map((i) => (
      <div className="flex flex-col gap-2 px-3 py-2.5" key={i}>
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
  </Shell>
);

export const SapDiffSkeleton = ({
  count = 6,
  className,
  label = "Загрузка сравнения кода",
}: SapSkeletonPresetProps) => (
  <Shell
    className={cn(
      "overflow-hidden rounded-[var(--control-radius)] border border-border/60",
      className,
    )}
    label={label}
    slot="sap-diff-skeleton"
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
      {times(count, 2).map((i) => (
        <div className="flex items-center gap-3" key={i}>
          <SapSkeleton className="h-3.5 w-7 shrink-0" />
          <SapSkeleton className={cn("h-3.5", DIFF_W[i % DIFF_W.length])} />
        </div>
      ))}
    </div>
  </Shell>
);

export const SapInspectorTabSkeleton = ({
  count = 5,
  className,
  label = "Загрузка вкладки инспектора",
}: SapSkeletonPresetProps) => (
  <Shell
    className={cn("flex flex-col gap-3 p-3", className)}
    label={label}
    slot="sap-inspector-tab-skeleton"
  >
    <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2.5">
      <div className="flex items-center gap-2">
        <SapSkeleton className="h-4.5 w-12" />
        <SapSkeleton className="h-4.5 w-44" />
      </div>
      <SapSkeleton className="h-4.5 w-12" />
    </div>
    <div className="space-y-2.5">
      {times(count, 2).map((i) => (
        <div className="flex items-center gap-2.5" key={i}>
          <SapSkeleton className="size-3.5 shrink-0" />
          <SapSkeleton className={cn("h-3.5", INSP_W[i % INSP_W.length])} />
        </div>
      ))}
    </div>
  </Shell>
);

export const SapTableGridSkeleton = ({
  count = 5,
  className,
  label = "Загрузка таблицы",
}: SapSkeletonPresetProps) => (
  <Shell
    className={cn(
      "overflow-hidden rounded-[var(--control-radius)] border border-border/60",
      className,
    )}
    label={label}
    slot="sap-table-grid-skeleton"
  >
    <div className="grid grid-cols-4 gap-3 border-b border-border/60 bg-muted/30 px-3 py-2">
      <SapSkeleton className="h-3.5 w-16" />
      <SapSkeleton className="h-3.5 w-24" />
      <SapSkeleton className="h-3.5 w-20" />
      <SapSkeleton className="h-3.5 w-16" />
    </div>
    <div className="divide-y divide-border/50">
      {times(count, 2).map((i) => (
        <div className="grid grid-cols-4 gap-3 px-3 py-2" key={i}>
          <SapSkeleton className="h-3.5 w-4/5" />
          <SapSkeleton className="h-3.5 w-3/4" />
          <SapSkeleton className="h-3.5 w-2/3" />
          <SapSkeleton className="h-3.5 w-1/2" />
        </div>
      ))}
    </div>
  </Shell>
);

export const SapTreeListSkeleton = ({
  count = 6,
  className,
  label = "Загрузка дерева объектов",
}: SapSkeletonPresetProps) => (
  <Shell
    className={cn("flex flex-col gap-2 p-2.5", className)}
    label={label}
    slot="sap-tree-list-skeleton"
  >
    {times(count, 2).map((i) => (
      <div className={cn("flex items-center gap-2", TREE_I[i % TREE_I.length])} key={i}>
        <SapSkeleton className="size-3.5 shrink-0" />
        <SapSkeleton className={cn("h-3.5", TREE_W[i % TREE_W.length])} />
      </div>
    ))}
  </Shell>
);
