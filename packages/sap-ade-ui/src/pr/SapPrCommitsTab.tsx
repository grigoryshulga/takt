import {
  ArrowRightIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GitCommitHorizontalIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import type { SapPrCommit, SapPrStepsView } from "../core/sapRpcTypes";
import { cn } from "../core/ui/cn";
import { SapButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapPrCommitsSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import {
  formatSapPrFilesCountRu,
  formatSapPrStepsCountRu,
  formatSapPrTime,
  formatVisiblePrAuthor,
  resolveCommitBody,
  resolveCommitTitle,
} from "./sapPrFormatting";
import { SapPrStepList } from "./SapPrStepList";

export interface SapPrCommitsTabProps {
  readonly commits: readonly SapPrCommit[];
  readonly loading?: boolean | undefined;
  readonly selectedCommitOid?: string | null | undefined;
  readonly steps?: SapPrStepsView | null | undefined;
  readonly stepsLoading?: boolean | undefined;
  readonly onEnsureSteps?: (() => Promise<unknown> | void) | undefined;
  readonly onSelectCommitDiff?: ((commit: SapPrCommit) => void) | undefined;
  readonly onOpenCommitSteps?: ((commit: SapPrCommit) => void) | undefined;
  readonly className?: string | undefined;
}

const MAX_INLINE_COMMIT_STEPS = 5;

export function SapPrCommitsTab({
  commits,
  loading = false,
  selectedCommitOid,
  steps,
  stepsLoading = false,
  onEnsureSteps,
  onSelectCommitDiff,
  onOpenCommitSteps,
  className,
}: SapPrCommitsTabProps) {
  const showSkeleton = useDelayedLoading(loading, { delayMs: 150, minVisibleMs: 300 });
  const [expanded, setExpanded] = useState<Readonly<Record<string, boolean>>>({});

  const stepsByCommit = useMemo(() => {
    const map = new Map<string, SapPrStepsView["history"][number]["steps"]>();
    for (const entry of steps?.history ?? []) map.set(entry.commitOid, entry.steps);
    return map;
  }, [steps?.history]);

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

  const handleToggleCommit = (oid: string) => {
    const willExpand = !expanded[oid];
    setExpanded((prev) => ({ ...prev, [oid]: willExpand }));
    if (willExpand && !steps && !stepsLoading) {
      void onEnsureSteps?.();
    }
  };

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
        const visibleAuthor = formatVisiblePrAuthor(c.author);
        const objects = c.touchedObjects ?? [];
        const commitSteps = stepsByCommit.get(c.oid) ?? [];
        const stepCount = commitSteps.length || (Array.isArray(c.steps) ? c.steps.length : 0);
        const filesCount = c.changedFiles > 0 ? c.changedFiles : objects.length;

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
            <button
              aria-expanded={isExpanded}
              className="flex w-full min-w-0 cursor-pointer items-start gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              data-slot="sap-pr-commit-toggle"
              onClick={() => handleToggleCommit(c.oid)}
              type="button"
            >
              {isExpanded ? (
                <ChevronDownIcon
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                />
              ) : (
                <ChevronRightIcon
                  aria-hidden
                  className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
                />
              )}
              <span className="min-w-0 flex-1 break-words font-medium text-foreground text-xs leading-snug">
                {resolveCommitTitle(c)}
              </span>
            </button>

            <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 pl-5 text-2xs text-muted-foreground">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
                <SapTooltip label={c.oid}>
                  <span className="font-mono">{c.oid.slice(0, 7)}</span>
                </SapTooltip>
                {time && (
                  <time className="font-mono" dateTime={c.timestamp || c.createdAt}>
                    {time}
                  </time>
                )}
                {visibleAuthor && <span className="truncate">{visibleAuthor}</span>}
                {(c.additions > 0 || c.deletions > 0) && (
                  <span className="inline-flex items-center gap-1 font-mono">
                    {c.additions > 0 && (
                      <span className="text-[var(--color-diff-addition-foreground)]">{`+${c.additions}`}</span>
                    )}
                    {c.deletions > 0 && (
                      <span className="text-[var(--color-diff-deletion-foreground)]">{`−${c.deletions}`}</span>
                    )}
                  </span>
                )}
                {stepCount > 0 && <span>{formatSapPrStepsCountRu(stepCount)}</span>}
                {filesCount > 0 && <span>{formatSapPrFilesCountRu(filesCount)}</span>}
              </div>

              {onSelectCommitDiff && (
                <SapButton
                  className="shrink-0"
                  data-slot="sap-pr-commit-diff-button"
                  onClick={() => onSelectCommitDiff(c)}
                  size="micro"
                  variant="ghost"
                >
                  <span>Diff</span>
                  <ArrowRightIcon aria-hidden className="size-3" />
                </SapButton>
              )}
            </div>

            {isExpanded && (
              <div
                className="mt-1 flex min-w-0 flex-col gap-2 border-border/40 border-t pt-2 pl-5"
                data-slot="sap-pr-commit-steps"
              >
                {body && (
                  <p
                    className="whitespace-pre-wrap break-words text-xs text-muted-foreground leading-relaxed"
                    data-slot="sap-pr-commit-body"
                  >
                    {body}
                  </p>
                )}

                {stepsLoading && commitSteps.length === 0 ? (
                  <p className="text-2xs text-muted-foreground">Загрузка операций…</p>
                ) : commitSteps.length > 0 ? (
                  <div className="flex flex-col gap-1">
                    <span className="font-medium text-2xs text-muted-foreground">Операции</span>
                    <SapPrStepList compact steps={commitSteps.slice(0, MAX_INLINE_COMMIT_STEPS)} />
                  </div>
                ) : objects.length > 0 ? (
                  <div className="flex flex-col gap-1" data-slot="sap-pr-commit-objects">
                    <span className="font-medium text-2xs text-muted-foreground">Объекты</span>
                    <ul className="flex flex-col gap-0.5 font-mono text-2xs" role="list">
                      {objects.map((o) => (
                        <li
                          className="flex min-w-0 items-center gap-2"
                          key={`${o.objectType}:${o.objectName}`}
                        >
                          <span className="w-10 shrink-0 text-muted-foreground">
                            {o.objectType}
                          </span>
                          <span className="min-w-0 truncate text-foreground">{o.objectName}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-3 pt-0.5 text-2xs">
                  {onOpenCommitSteps && (
                    <button
                      className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
                      data-slot="sap-pr-commit-all-steps"
                      onClick={() => onOpenCommitSteps(c)}
                      type="button"
                    >
                      <span>Все операции</span>
                      <ArrowRightIcon aria-hidden className="size-3" />
                    </button>
                  )}
                  {onSelectCommitDiff && (
                    <button
                      className="inline-flex cursor-pointer items-center gap-1 font-medium text-muted-foreground hover:text-foreground hover:underline"
                      onClick={() => onSelectCommitDiff(c)}
                      type="button"
                    >
                      <span>Diff коммита</span>
                      <ArrowRightIcon aria-hidden className="size-3" />
                    </button>
                  )}
                </div>
              </div>
            )}
          </article>
        );
      })}
    </div>
  );
}
