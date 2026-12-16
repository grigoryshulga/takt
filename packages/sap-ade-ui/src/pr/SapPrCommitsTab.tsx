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

/**
 * Chronological flat commit feed for SAP Pull Requests (1px hairline dividers, zero nested cards).
 * Displays 7-char OID, title, expandable body, author, timestamp, diff token stats, and touched ABAP objects.
 */
export function SapPrCommitsTab({
  commits,
  loading = false,
  selectedCommitOid,
  onSelectCommitDiff,
  className,
}: SapPrCommitsTabProps) {
  const showSkeleton = useDelayedLoading(loading, { delayMs: 150, minVisibleMs: 300 });
  const [expandedOids, setExpandedOids] = useState<Readonly<Record<string, boolean>>>({});

  if (showSkeleton && commits.length === 0) {
    return <SapPrCommitsSkeleton className={className} />;
  }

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

  // Chronological newest-first for review scanability (preserving seq order when timestamps match).
  const ordered = [...commits].sort((left, right) => {
    const leftSeq = left.seq ?? 0;
    const rightSeq = right.seq ?? 0;
    if (leftSeq !== rightSeq) return rightSeq - leftSeq;
    const leftMs = Date.parse(left.timestamp || left.createdAt || "");
    const rightMs = Date.parse(right.timestamp || right.createdAt || "");
    if (Number.isFinite(leftMs) && Number.isFinite(rightMs) && leftMs !== rightMs) {
      return rightMs - leftMs;
    }
    return 0;
  });

  const toggleBody = (oid: string) => {
    setExpandedOids((prev) => ({ ...prev, [oid]: !prev[oid] }));
  };

  return (
    <div
      className={cn("divide-y divide-border/50", className)}
      data-slot="sap-pr-commits-tab"
      role="list"
    >
      {ordered.map((commit) => {
        const shortOid = commit.oid.slice(0, 7);
        const title = resolveCommitTitle(commit);
        const body = resolveCommitBody(commit);
        const isExpanded = Boolean(expandedOids[commit.oid]);
        const author = resolveActorDisplayName(commit.author);
        const time = formatSapPrTime(commit.timestamp || commit.createdAt);
        const isSelected = Boolean(selectedCommitOid && selectedCommitOid === commit.oid);
        const objects = commit.touchedObjects ?? [];

        return (
          <article
            className={cn(
              "flex min-w-0 flex-col gap-1.5 px-3 py-2.5 transition-colors",
              isSelected && "bg-muted/40",
            )}
            data-commit-oid={commit.oid}
            data-slot="sap-pr-commit-row"
            key={commit.oid}
            role="listitem"
          >
            <div className="flex min-w-0 items-start justify-between gap-2">
              <div className="flex min-w-0 flex-1 items-baseline gap-2">
                <span className="shrink-0 font-mono text-xs text-muted-foreground tabular-nums">
                  {shortOid}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground text-sm">
                  {title}
                </span>
                {body ? (
                  <button
                    aria-expanded={isExpanded}
                    aria-label={
                      isExpanded ? "Свернуть описание коммита" : "Показать описание коммита"
                    }
                    className="inline-flex shrink-0 cursor-pointer items-center gap-0.5 rounded-sm px-1 text-2xs text-muted-foreground hover:bg-muted hover:text-foreground"
                    data-slot="sap-pr-commit-toggle-body"
                    onClick={() => toggleBody(commit.oid)}
                    type="button"
                  >
                    {isExpanded ? (
                      <ChevronDownIcon aria-hidden className="size-3" />
                    ) : (
                      <ChevronRightIcon aria-hidden className="size-3" />
                    )}
                    <span>Подробности</span>
                  </button>
                ) : null}
              </div>

              {time ? (
                <time
                  className="shrink-0 font-mono text-2xs text-muted-foreground tabular-nums"
                  dateTime={commit.timestamp || commit.createdAt}
                >
                  {time}
                </time>
              ) : null}
            </div>

            {body && isExpanded ? (
              <p
                className="whitespace-pre-wrap pl-[4.25rem] text-xs text-muted-foreground leading-relaxed"
                data-slot="sap-pr-commit-body"
              >
                {body}
              </p>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2 pl-[4.25rem] text-xs">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <span className="text-muted-foreground">{author}</span>
                <span className="inline-flex items-center gap-1 font-mono text-2xs tabular-nums">
                  <span className="text-[var(--color-diff-addition-foreground)]">
                    {`+${commit.additions}`}
                  </span>
                  <span className="text-[var(--color-diff-deletion-foreground)]">
                    {`-${commit.deletions}`}
                  </span>
                </span>
                {objects.length > 0 ? (
                  <div
                    className="flex flex-wrap items-center gap-1"
                    data-slot="sap-pr-commit-objects"
                  >
                    {objects.map((obj) => (
                      <span
                        className="inline-flex items-center gap-1 rounded-sm bg-muted/70 px-1.5 py-0.5 font-mono text-3xs text-foreground"
                        key={`${obj.objectType}:${obj.objectName}`}
                      >
                        <span className="font-semibold text-muted-foreground">
                          {obj.objectType}
                        </span>
                        <span>{obj.objectName}</span>
                      </span>
                    ))}
                  </div>
                ) : null}
              </div>

              {onSelectCommitDiff ? (
                <SapButton
                  className="shrink-0"
                  data-slot="sap-pr-commit-diff-button"
                  onClick={() => onSelectCommitDiff(commit)}
                  size="xs"
                  variant="ghost"
                >
                  <span>Diff коммита</span>
                  <ArrowRightIcon aria-hidden className="size-3.5" />
                </SapButton>
              ) : null}
            </div>
          </article>
        );
      })}
    </div>
  );
}
