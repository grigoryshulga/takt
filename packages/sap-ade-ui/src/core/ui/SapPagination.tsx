import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "./cn";
import { SapButton } from "./SapButton";

export interface SapPaginationProps {
  readonly page: number;
  readonly pageCount: number;
  readonly onPageChange: (page: number) => void;
  readonly total?: number | undefined;
  readonly pageSize?: number | undefined;
  readonly className?: string | undefined;
}

export function SapPagination({
  page,
  pageCount,
  onPageChange,
  total,
  pageSize,
  className,
}: SapPaginationProps) {
  const safePageCount = Math.max(1, Math.trunc(pageCount));
  const safePage = Math.min(Math.max(0, Math.trunc(page)), safePageCount - 1);
  return (
    <div
      className={cn(
        "flex min-w-0 items-center justify-end gap-2 text-muted-foreground text-xs",
        className,
      )}
      data-slot="sap-pagination"
    >
      {total !== undefined ? (
        <span className="tabular-nums">
          {total} {pageSize ? `· по ${pageSize}` : ""}
        </span>
      ) : null}
      <SapButton
        aria-label="Предыдущая страница"
        disabled={safePage <= 0}
        onClick={() => onPageChange(safePage - 1)}
        size="icon-sm"
        variant="ghost"
      >
        <ChevronLeftIcon aria-hidden />
      </SapButton>
      <span className="tabular-nums">
        {safePage + 1} / {safePageCount}
      </span>
      <SapButton
        aria-label="Следующая страница"
        disabled={safePage >= safePageCount - 1}
        onClick={() => onPageChange(safePage + 1)}
        size="icon-sm"
        variant="ghost"
      >
        <ChevronRightIcon aria-hidden />
      </SapButton>
    </div>
  );
}
