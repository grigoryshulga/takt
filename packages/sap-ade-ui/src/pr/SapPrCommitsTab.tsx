import {
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitCommitHorizontalIcon,
} from "lucide-react";
import { useState } from "react";
import type { SapPrCommit } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPrCommitsSkeleton } from "../core/ui/SapSkeleton";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import {
  formatSapPrTime,
  resolveActorDisplayName,
  resolveCommitBody,
  resolveCommitTitle,
} from "./sapPrFormatting";

export interface SapPrCommitsTabProps {
  readonly commits: readonly SapPrCommit[];
  readonly loading?: boolean | undefined;
  readonly selectedCommitOid?: string | null | undefined;
  readonly onSelectCommitDiff?: ((commit: SapPrCommit) => void) | undefined;
  readonly className?: string | undefined;
}

export function SapPrCommitsTab({
  commits,
  loading = false,
  selectedCommitOid,
  onSelectCommitDiff,
  className,
}: SapPrCommitsTabProps) {
  const showSkeleton = useDelayedLoading(loading, { delayMs: 150, minVisibleMs: 300 });
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({});

  if (showSkeleton && commits.length === 0) return <SapPrCommitsSkeleton className={className} />;
  if (!loading && commits.length === 0) {
    return (
      <SapEmptyState
        className={className}
        description="Коммиты появятся здесь после первой итерации агента."
        icon={GitCommitHorizontalIcon}
        title="Коммитов пока нет"
      />
    );
  }

  const ordered = [...commits].sort((a, b) => {
    if ((a.seq ?? 0) !== (b.seq ?? 0)) return (b.seq ?? 0) - (a.seq ?? 0);
    const aMs = Date.parse(a.timestamp || a.createdAt || "");
    const bMs = Date.parse(b.timestamp || b.createdAt || "");
    return Number.isFinite(aMs) && Number.isFinite(bMs) ? bMs - aMs : 0;
  });

  return (
    <div
      className={cn("divide-y divide-border/50", className)}
      data-slot="sap-pr-commits-tab"
      role="list"
    >
      {ordered.map((c) => {
        const body = resolveCommitBody(c);
        const isExpanded = Boolean(expanded[c.oid]);
        const time = formatSapPrTime(c.timestamp || c.createdAt);
        const objects = c.touchedObjects ?? [];
        return (
          <article
            className={cn(
              "flex min-w-0 flex-col gap-1.5 px-3 py-2.5 transition-colors",
              selectedCommitOid === c.oid && "bg-muted/40",
            )}
            data-commit-oid={c.oid}
            data-slot="sap-pr-commit-row"
            key={c.oid}
            role="listitem"
          >
            <div className="flex min-w-0 items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {c.oid.slice(0, 7)}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
                  {resolveCommitTitle(c)}
                </span>
                {body && (
                  <button
                    aria-expanded={isExpanded}
                    aria-label={
                      isExpanded ? "Свернуть описание коммита" : "Показать описание коммита"
                    }
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm px-1 text-2xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    data-slot="sap-pr-commit-toggle-body"
                    onClick={() => setExpanded((p) => ({ ...p, [c.oid]: !p[c.oid] }))}
                    type="button"
                  >
                    {isExpanded ? (
                      <ChevronDownIcon aria-hidden className="size-3" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3" />
                    )}
                    <span>Подробности</span>
                  </button>
                )}
              </div>
              {time && (
                <time
                  className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
                  dateTime={c.timestamp || c.createdAt}
                >
                  {time}
                </time>
              )}
            </div>

            {body && isExpanded && (
              <p
                className="whitespace-pre-wrap pl-[4.25rem] text-xs text-muted-foreground leading-relaxed"
                data-slot="sap-pr-commit-body"
              >
                {body}
              </p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pl-[4.25rem] text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{resolveActorDisplayName(c.author)}</span>
                <span className="inline-flex items-center gap-1 font-mono text-2xs tabular-nums">
                  <span className="text-[var(--color-diff-addition-foreground)]">{`+${c.additions}`}</span>
                  <span className="text-[var(--color-diff-deletion-foreground)]">{`-${c.deletions}`}</span>
                </span>
                {objects.length > 0 && (
                  <div
                    className="flex flex-wrap items-center gap-1"
                    data-slot="sap-pr-commit-objects"
                  >
                    {objects.map((o) => (
                      <span
                        className="inline-flex items-center gap-1 rounded-sm bg-muted/70 px-1.5 py-0.5 font-mono text-3xs text-foreground"
                        key={`${o.objectType}:${o.objectName}`}
                      >
                        <span className="font-semibold text-muted-foreground">{o.objectType}</span>
                        <span>{o.objectName}</span>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {onSelectCommitDiff && (
                <SapButton
                  className="shrink-0"
                  data-slot="sap-pr-commit-diff-button"
                  onClick={() => onSelectCommitDiff(c)}
                  size="xs"
                  variant="ghost"
                >
                  <span>Diff коммита</span>
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </SapButton>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}
