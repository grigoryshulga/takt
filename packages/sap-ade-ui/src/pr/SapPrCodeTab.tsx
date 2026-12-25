import {
  parsePatchFiles,
  type DiffLineAnnotation,
  type FileDiffMetadata,
  type SelectedLineRange,
} from "@pierre/diffs";
import { FileDiff, type FileDiffOptions, type FileDiffProps } from "@pierre/diffs/react";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns2Icon,
  FlaskConicalOffIcon,
  LoaderCircleIcon,
  MessageSquarePlusIcon,
  PanelLeftIcon,
  PencilIcon,
  RefreshCwIcon,
  Rows3Icon,
  Trash2Icon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
import type {
  SapAtcCheckResult,
  SapPrComment,
  SapPrCommit,
  SapPrThread,
  SapUnitRunResult,
} from "../core/sapRpcTypes";
import { useSapHost } from "../host/SapHostContext";
import { DEFAULT_SAP_STATUS_AUTO_DISMISS_MS, SapAlert } from "../core/ui/SapAlert";
import { SapBadge } from "../core/ui/SapBadge";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { SapEmptyState } from "../core/ui/SapEmptyState";
import { SapMarkdown } from "../core/ui/SapMarkdown";
import { SapDiffSkeleton } from "../core/ui/SapSkeleton";
import { SapTooltip } from "../core/ui/SapTooltip";
import { cn } from "../core/ui/cn";
import { useAsyncAction } from "../core/ui/useAsyncAction";
import { useDelayedLoading } from "../core/ui/useDelayedLoading";
import {
  extractAbapMethodAnchors,
  matchUnitTestsToMethods,
  type AbapMethodOutlineNode,
  type MethodUnitBadgeSummary,
} from "../diff/abapMethodAnchors";
import {
  findDiffFileIndexForUnitTarget,
  formatAtcSummaryChipDesktop,
  formatAtcSummaryChipNarrow,
  mapAtcFindingsToDiffFiles,
  resolveNextAtcIndex,
  type LineAtcMarker,
  type MappedDiffAtcFinding,
} from "../diff/diffAtcMarkers";
import {
  DIFF_DIAGNOSTICS_UNSAFE_CSS,
  applyDiffDiagnosticsOverlay,
} from "../diff/diffDiagnosticsOverlay";
import { SapAtcDockedPanel } from "../diff/SapAtcDockedPanel";
import { formatCleanRunBannerText, normalizeAbapUnitResult } from "../inspector/abapUnitModel";
import {
  isSapTestClassPath,
  normalizeSapUnifiedDiffHunks,
  parseSapDiffObjectLabel,
} from "./sapDiffObjectLabel";
import {
  SAP_DIFF_EXPAND_FAILED_CSS,
  createSapDiffExpandFailureTracker,
  createSapDiffFileContentsLoader,
  type SapPrLoadDiffFileContents,
} from "./sapPrDiffExpansion";
import { formatSapPrTime, resolveCommitTitle } from "./sapPrFormatting";
import { EMPTY_SAP_PR_REVIEW_DRAFTS, type SapPrReviewDraftComment } from "./sapPrReviewDrafts";

export interface SapPrCodeJumpTarget {
  readonly path?: string | undefined;
  readonly objectName?: string | undefined;
  readonly line: number;
  readonly nonce: number;
}

export interface SapPrCodeTabProps {
  readonly patch: string;
  readonly loading?: boolean | undefined;
  readonly error?: string | null | undefined;
  readonly commitOid?: string | null | undefined;
  readonly commits?: readonly SapPrCommit[] | undefined;
  readonly onSelectCommitOid?: ((oid: string | null) => void) | undefined;
  readonly onClearCommitFilter?: (() => void) | undefined;
  readonly onRetryDiff?: (() => Promise<void> | void) | undefined;
  readonly diffScopeKey?: string | undefined;
  readonly onLoadDiffFileContents?: SapPrLoadDiffFileContents | undefined;
  readonly reviewThreads: readonly SapPrThread[];
  readonly pendingReviewComments?: readonly SapPrReviewDraftComment[] | undefined;
  readonly onAddReviewDraft?:
    | ((input: {
        readonly path: string;
        readonly line: number;
        readonly side: "LEFT" | "RIGHT";
        readonly body: string;
      }) => void)
    | undefined;
  readonly onUpdateReviewDraft?:
    | ((input: { readonly id: string; readonly body: string }) => void)
    | undefined;
  readonly onRemoveReviewDraft?: ((id: string) => void) | undefined;
  readonly atcResult: SapAtcCheckResult | null;
  readonly atcLoading?: boolean | undefined;
  readonly atcError?: string | null | undefined;
  readonly onRetryAtc?: (() => Promise<void> | void) | undefined;
  readonly onDismissAtcError?: (() => void) | undefined;
  readonly unitResult: SapUnitRunResult | null;
  readonly showCleanRunBanner?: boolean | undefined;
  readonly onDismissCleanRunBanner?: (() => void) | undefined;
  /** Optional `#129` tree-sitter outline nodes keyed by file path. */
  readonly outlineNodesByPath?:
    | Readonly<Record<string, readonly AbapMethodOutlineNode[]>>
    | undefined;
  readonly jumpTarget?: SapPrCodeJumpTarget | null | undefined;
  readonly onSelectUnitMethod?: ((badge: MethodUnitBadgeSummary) => void) | undefined;
  readonly onFixAtcWithAgent?:
    | ((finding: MappedDiffAtcFinding) => Promise<void> | void)
    | undefined;
  readonly onReplyThread?:
    | ((input: { readonly threadId: string; readonly body: string }) => Promise<void> | void)
    | undefined;
  readonly onResolveThread?:
    | ((input: { readonly threadId: string; readonly resolved: boolean }) => Promise<void> | void)
    | undefined;
  readonly onCreateInlineComment?:
    | ((input: {
        readonly path: string;
        readonly line: number;
        readonly side: "LEFT" | "RIGHT";
        readonly body: string;
      }) => Promise<void> | void)
    | undefined;
  readonly onUpdateInlineComment?:
    | ((input: {
        readonly threadId: string;
        readonly commentId: string;
        readonly body: string;
      }) => Promise<void> | void)
    | undefined;
  readonly onDeleteInlineComment?:
    | ((input: { readonly threadId: string; readonly commentId: string }) => Promise<void> | void)
    | undefined;
  readonly FileDiffComponent?: typeof FileDiff | undefined;
  readonly hideTestFiles?: boolean | undefined;
  readonly onHideTestFilesChange?: ((hidden: boolean) => void) | undefined;
  readonly className?: string | undefined;
}

interface PrInlineCommentAnnotation {
  readonly threads: readonly SapPrThread[];
  readonly pendingDrafts: readonly SapPrReviewDraftComment[];
  readonly hasDraft: boolean;
  readonly lineNumber: number;
}

const PR_CODE_UNSAFE_CSS = `
:host {
  --diffs-bg: var(--code-background, var(--background));
  --diffs-fg: var(--code-foreground, var(--foreground));
  --diffs-font-family: var(--font-mono);
  --diffs-header-font-family: var(--font-sans);
  --diffs-font-size: 12.5px;
  --diffs-line-height: 20px;
}
[data-code]:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
${DIFF_DIAGNOSTICS_UNSAFE_CSS}
${SAP_DIFF_EXPAND_FAILED_CSS}
`;

export function formatSapPrTestClassesToggleLabel(
  hideTestFiles: boolean,
  testFileCount: number,
): string {
  return hideTestFiles
    ? `Показать тест-классы (${testFileCount})`
    : `Скрыть тест-классы (${testFileCount})`;
}

export function resolvePrReviewerLabel(comment: SapPrComment): string {
  const name = comment.author?.name?.trim();
  if (name) return name;
  const login = comment.author?.login?.trim();
  if (login) return login;
  return "Ревьюер";
}

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => observer.disconnect();
}

function getThemeSnapshot(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("dark") ? "dark" : "light";
}

function parseFiles(patch: string): readonly FileDiffMetadata[] {
  const trimmed = patch.trim();
  if (!trimmed) return [];
  try {
    const parsed = parsePatchFiles(normalizeSapUnifiedDiffHunks(trimmed));
    return parsed.flatMap((group) => group.files);
  } catch {
    return [];
  }
}

function fileDisplayPath(file: FileDiffMetadata): string {
  return file.name || file.prevName || "";
}

function fileLineCounts(file: FileDiffMetadata): {
  readonly additions: number;
  readonly deletions: number;
} {
  let additions = 0;
  let deletions = 0;
  for (const hunk of file.hunks) {
    for (const part of hunk.hunkContent) {
      if (part.type === "change") {
        additions += part.additions;
        deletions += part.deletions;
      }
    }
  }
  return { additions, deletions };
}

function resolveJumpFileIndex(
  files: readonly FileDiffMetadata[],
  target: SapPrCodeJumpTarget | null | undefined,
): number {
  if (!target || files.length === 0) return -1;
  const entries = files.map((file) => ({ path: fileDisplayPath(file) }));
  if (target.path) {
    const byPath = entries.findIndex(
      (entry) => entry.path.toLowerCase() === target.path!.toLowerCase(),
    );
    if (byPath >= 0) return byPath;
  }
  return findDiffFileIndexForUnitTarget(entries, target.objectName);
}

/**
 * Interactive SAP PR Code tab (`#130` + `#133` anchors).
 * Code lines are never split by ATC or ABAP Unit cards: only PR comments render inline,
 * ATC uses gutter markers + docked bottom panel, and ABAP Unit uses clickable `METHOD` badges.
 */
export function SapPrCodeTab({
  patch,
  loading = false,
  error,
  commitOid,
  commits,
  onSelectCommitOid,
  onClearCommitFilter,
  onRetryDiff,
  diffScopeKey,
  onLoadDiffFileContents,
  reviewThreads,
  pendingReviewComments = EMPTY_SAP_PR_REVIEW_DRAFTS,
  onAddReviewDraft,
  onUpdateReviewDraft,
  onRemoveReviewDraft,
  atcResult,
  atcLoading = false,
  atcError,
  onRetryAtc,
  onDismissAtcError,
  unitResult,
  showCleanRunBanner = false,
  onDismissCleanRunBanner,
  outlineNodesByPath,
  jumpTarget,
  onSelectUnitMethod,
  onFixAtcWithAgent,
  onReplyThread,
  onResolveThread,
  onCreateInlineComment,
  onUpdateInlineComment,
  onDeleteInlineComment,
  FileDiffComponent = FileDiff,
  hideTestFiles: controlledHideTestFiles,
  onHideTestFilesChange,
  className,
}: SapPrCodeTabProps) {
  const host = useSapHost();
  const diffThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );
  const showSkeleton = useDelayedLoading(loading, { delayMs: 120, minVisibleMs: 250 });
  const [internalHideTestFiles, setInternalHideTestFiles] = useState(false);
  const hideTestFiles = controlledHideTestFiles ?? internalHideTestFiles;
  const setHideTestFiles = (next: boolean | ((prev: boolean) => boolean)) => {
    const resolved = typeof next === "function" ? next(hideTestFiles) : next;
    if (controlledHideTestFiles === undefined) {
      setInternalHideTestFiles(resolved);
    }
    onHideTestFilesChange?.(resolved);
  };
  const [layout, setLayout] = useState<"unified" | "split">("unified");
  const [objectListOpen, setObjectListOpen] = useState(true);
  const [activeFileIndex, setActiveFileIndex] = useState<number | null>(null);
  const [activeAtcIndex, setActiveAtcIndex] = useState<number | null>(null);
  const [draftAnchor, setDraftAnchor] = useState<{
    readonly path: string;
    readonly line: number;
    readonly side: "LEFT" | "RIGHT";
  } | null>(null);
  const [hydratedPaths, setHydratedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [expandFailures] = useState(createSapDiffExpandFailureTracker);
  const hydratedFilesRef = useRef<WeakSet<FileDiffMetadata>>(new WeakSet());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastScrolledJumpNonceRef = useRef<number | null>(null);

  const files = useMemo(() => parseFiles(patch), [patch]);
  const expandScopeKey = `${diffScopeKey ?? "sap-pr"}:${commitOid ?? "all"}:${patch.length}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears diff expand failure state when diff scope/patch changes or unmounts
  useEffect(() => {
    expandFailures.clear(expandScopeKey);
    return () => {
      expandFailures.clear(expandScopeKey);
    };
  }, [expandFailures, expandScopeKey]);
  const testFileCount = useMemo(
    () => files.filter((file) => isSapTestClassPath(fileDisplayPath(file))).length,
    [files],
  );
  const jumpFileIndex = useMemo(() => resolveJumpFileIndex(files, jumpTarget), [files, jumpTarget]);
  const shouldUnhideForJump = useMemo(() => {
    if (!hideTestFiles || jumpFileIndex < 0) return false;
    const targetFile = files[jumpFileIndex];
    return Boolean(targetFile && isSapTestClassPath(fileDisplayPath(targetFile)));
  }, [files, hideTestFiles, jumpFileIndex]);
  const effectiveHideTestFiles = hideTestFiles && !shouldUnhideForJump;

  const visibleFiles = useMemo(
    () =>
      files
        .map((file, fileIndex) => ({ file, fileIndex, path: fileDisplayPath(file) }))
        .filter((entry) => !effectiveHideTestFiles || !isSapTestClassPath(entry.path)),
    [effectiveHideTestFiles, files],
  );

  const atcMap = useMemo(
    () =>
      mapAtcFindingsToDiffFiles({
        files: files.map((file) => ({ path: fileDisplayPath(file) })),
        findings: atcResult?.findings ?? [],
        declaredSummary: atcResult?.summary ?? null,
      }),
    [atcResult, files],
  );

  const normalizedUnit = useMemo(
    () => (unitResult ? normalizeAbapUnitResult(unitResult) : null),
    [unitResult],
  );

  const methodBadgesByFileIndex = useMemo(() => {
    const result = new Map<number, ReadonlyMap<number, MethodUnitBadgeSummary>>();
    if (!normalizedUnit || normalizedUnit.allMethods.length === 0) return result;
    files.forEach((file, fileIndex) => {
      const path = fileDisplayPath(file);
      if (isSapTestClassPath(path)) return;
      const isHydrated = hydratedPaths.has(path) || !file.isPartial;
      const anchors = extractAbapMethodAnchors({
        fileDiff: isHydrated ? file : file,
        outlineNodes: outlineNodesByPath?.[path],
      });
      const matched = matchUnitTestsToMethods({ anchors, unitResult: normalizedUnit });
      if (matched.badgesByLine.size > 0) {
        result.set(fileIndex, matched.badgesByLine);
      }
    });
    return result;
  }, [files, hydratedPaths, normalizedUnit, outlineNodesByPath]);

  const totalAtc = atcMap.orderedFindings.length;
  const clampedAtcIndex =
    totalAtc > 0 ? Math.min(totalAtc - 1, Math.max(0, activeAtcIndex ?? 0)) : 0;
  const activeAtcFinding =
    activeAtcIndex !== null && totalAtc > 0
      ? (atcMap.orderedFindings[clampedAtcIndex] ?? null)
      : null;

  const openAtcIndex = (index: number) => {
    if (totalAtc <= 0) return;
    const bounded = ((index % totalAtc) + totalAtc) % totalAtc;
    setActiveAtcIndex(bounded);
    const target = atcMap.orderedFindings[bounded];
    if (target && containerRef.current) {
      const section = containerRef.current.querySelector(`#sap-pr-diff-file-${target.fileIndex}`);
      const root = section?.querySelector("diffs-container")?.shadowRoot ?? section;
      const row = root?.querySelector(`[data-line="${target.line}"][data-line-type]`);
      if (row && typeof row.scrollIntoView === "function") {
        const codeScroller = row.closest("[data-code]");
        const prevScrollLeft = codeScroller instanceof HTMLElement ? codeScroller.scrollLeft : 0;
        row.scrollIntoView({ block: "center", inline: "start" });
        if (codeScroller instanceof HTMLElement) {
          codeScroller.scrollLeft = prevScrollLeft;
        }
      }
    }
  };

  const handleSelectAtcFinding = useCallback(
    (finding: MappedDiffAtcFinding) => {
      const foundIdx = atcMap.orderedFindings.findIndex((item) => item.key === finding.key);
      if (foundIdx >= 0) setActiveAtcIndex(foundIdx);
    },
    [atcMap.orderedFindings],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies ATC gutter markers and ABAP Unit METHOD badges inside @pierre/diffs shadow DOM when diagnostics or active selection change
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    for (const entry of visibleFiles) {
      const section = container.querySelector(`#sap-pr-diff-file-${entry.fileIndex}`);
      if (!section) continue;
      const isJumpFile = Boolean(jumpTarget && jumpFileIndex === entry.fileIndex);
      const shouldScroll =
        isJumpFile && jumpTarget != null && lastScrolledJumpNonceRef.current !== jumpTarget.nonce;
      const didScroll = applyDiffDiagnosticsOverlay({
        section,
        atcMarkers: atcMap.markersByFileIndex.get(entry.fileIndex),
        activeAtcFindingKey: activeAtcFinding?.key ?? null,
        methodBadges: methodBadgesByFileIndex.get(entry.fileIndex),
        highlightLine: isJumpFile ? jumpTarget?.line : null,
        scrollToHighlight: shouldScroll,
        onSelectAtcFinding: handleSelectAtcFinding,
        onSelectUnitMethod,
      });
      if (didScroll && jumpTarget) {
        lastScrolledJumpNonceRef.current = jumpTarget.nonce;
      }
    }
  }, [
    activeAtcFinding?.key,
    atcMap.markersByFileIndex,
    handleSelectAtcFinding,
    jumpFileIndex,
    jumpTarget,
    methodBadgesByFileIndex,
    onSelectUnitMethod,
    visibleFiles,
  ]);

  const cleanPassedTests = normalizedUnit?.summary.passed ?? 0;
  const isCleanRun =
    !atcLoading &&
    !atcError &&
    atcResult !== null &&
    atcMap.summary.total === 0 &&
    normalizedUnit !== null &&
    normalizedUnit.testsFound &&
    unitResult?.passed !== false &&
    (unitResult?.failureCount ?? 0) === 0 &&
    !normalizedUnit.warning &&
    normalizedUnit.summary.failed === 0 &&
    cleanPassedTests > 0;

  const canCommentInline = Boolean(onAddReviewDraft || onCreateInlineComment);

  const loadDiffFiles = useMemo(() => {
    if (!onLoadDiffFileContents) return undefined;
    const baseLoader = createSapDiffFileContentsLoader(onLoadDiffFileContents, {
      commitOid,
      cacheKey: expandScopeKey,
    });
    return expandFailures.wrapLoader(expandScopeKey, baseLoader, {
      fallbackMessage: "Не удалось загрузить содержимое файла.",
      onFailure: (message) => {
        host.toast.add({
          type: "error",
          title: "Не удалось раскрыть контекст файла",
          description: message,
        });
      },
    });
  }, [commitOid, expandFailures, expandScopeKey, host.toast, onLoadDiffFileContents]);

  const baseOptions = useMemo<
    Omit<FileDiffOptions<PrInlineCommentAnnotation, undefined>, "onPostRender">
  >(
    () => ({
      diffStyle: layout,
      theme: diffThemes,
      themeType,
      preferredHighlighter: "highlights",
      overflow: "scroll",
      disableLineNumbers: false,
      disableFileHeader: true,
      lineDiffType: "word",
      diffIndicators: "classic",
      hunkSeparators: "line-info",
      unsafeCSS: PR_CODE_UNSAFE_CSS,
      ...(loadDiffFiles ? { loadDiffFiles } : {}),
      ...(canCommentInline
        ? {
            enableLineSelection: true,
            enableGutterUtility: true,
          }
        : {}),
    }),
    [canCommentInline, diffThemes, layout, loadDiffFiles, themeType],
  );

  const TypedFileDiff = FileDiffComponent as (
    props: FileDiffProps<PrInlineCommentAnnotation, undefined>,
  ) => ReturnType<typeof FileDiff>;

  const commitSelectOptions = useMemo(
    () =>
      commits && commits.length > 0
        ? [
            { value: "__all__", label: "Весь PR" },
            ...commits.map((commit) => ({
              value: commit.oid,
              label: `${commit.oid.slice(0, 7)} ${resolveCommitTitle(commit)}`,
            })),
          ]
        : [],
    [commits],
  );

  const hasCommitSelect = commitSelectOptions.length > 0 && onSelectCommitOid !== undefined;

  const scrollToDiffFile = (fileIndex: number) => {
    setActiveFileIndex(fileIndex);
    const section = containerRef.current?.querySelector(`#sap-pr-diff-file-${fileIndex}`);
    if (section && typeof section.scrollIntoView === "function") {
      section.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  };

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        className,
      )}
      data-slot="sap-pr-code-tab"
    >
      <div
        className="flex h-9 min-w-0 flex-nowrap items-center justify-between gap-1.5 overflow-hidden border-b border-border/60 px-2.5"
        data-slot="sap-pr-code-toolbar"
      >
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden">
          {visibleFiles.length > 0 ? (
            <SapIconButton
              aria-label={objectListOpen ? "Скрыть список объектов" : "Показать список объектов"}
              aria-pressed={objectListOpen}
              className="hidden shrink-0 @[64rem]:inline-flex"
              data-slot="sap-pr-object-list-toggle"
              icon={PanelLeftIcon}
              label={objectListOpen ? "Скрыть список объектов" : "Показать список объектов"}
              onClick={() => setObjectListOpen((prev) => !prev)}
              size="icon-sm"
              variant={objectListOpen ? "secondary" : "ghost"}
            />
          ) : null}

          {atcLoading ? (
            <span
              className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 text-2xs text-muted-foreground"
              data-slot="sap-pr-atc-loading"
            >
              <LoaderCircleIcon aria-hidden className="size-3 sap-spinner" />
              <span>ATC…</span>
            </span>
          ) : (
            <div className="inline-flex shrink-0 items-center gap-1" data-slot="sap-pr-atc-summary">
              <button
                className={cn(
                  "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border px-2 font-mono text-2xs tabular-nums outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  atcMap.summary.p1 > 0
                    ? "border-error/32 bg-error-surface text-error-foreground"
                    : atcMap.summary.p2 > 0
                      ? "border-warning/32 bg-warning-surface text-warning-foreground"
                      : "border-border/60 bg-muted/40 text-muted-foreground",
                )}
                data-slot="sap-pr-atc-chip"
                disabled={totalAtc === 0}
                onClick={() => openAtcIndex(activeAtcIndex ?? 0)}
                type="button"
              >
                <span className="hidden @[440px]:inline">
                  {formatAtcSummaryChipDesktop(atcMap.summary)}
                </span>
                <span className="@[440px]:hidden">
                  {formatAtcSummaryChipNarrow(atcMap.summary)}
                </span>
              </button>

              {totalAtc > 0 ? (
                <div
                  className="inline-flex shrink-0 items-center gap-0.5 rounded-md border border-border/60 bg-background px-0.5"
                  data-slot="sap-pr-atc-stepper"
                >
                  <SapIconButton
                    aria-label="Предыдущее замечание ATC"
                    icon={ChevronLeftIcon}
                    label="Предыдущее замечание ATC"
                    onClick={() =>
                      openAtcIndex(resolveNextAtcIndex(activeAtcIndex ?? 0, totalAtc, -1))
                    }
                    size="icon-sm"
                  />
                  <span
                    className="min-w-6 text-center font-mono text-2xs text-muted-foreground tabular-nums"
                    data-slot="sap-pr-atc-counter"
                  >
                    {`${clampedAtcIndex + 1}/${totalAtc}`}
                  </span>
                  <SapIconButton
                    aria-label="Следующее замечание ATC"
                    icon={ChevronRightIcon}
                    label="Следующее замечание ATC"
                    onClick={() =>
                      openAtcIndex(resolveNextAtcIndex(activeAtcIndex ?? -1, totalAtc, 1))
                    }
                    size="icon-sm"
                  />
                </div>
              ) : null}
            </div>
          )}

          {hasCommitSelect ? (
            <div className="min-w-0 max-w-[100px] shrink @[440px]:max-w-[180px]">
              <host.controls.Select
                aria-label="Фильтр по коммиту"
                className="w-full"
                data-slot="sap-pr-commit-select"
                onValueChange={(next) => {
                  if (next === "__all__") {
                    onClearCommitFilter?.();
                    onSelectCommitOid(null);
                  } else {
                    onSelectCommitOid(next);
                  }
                }}
                options={commitSelectOptions}
                size="compact"
                value={commitOid ?? "__all__"}
              />
            </div>
          ) : commitOid ? (
            <div className="inline-flex min-w-0 shrink items-center gap-1 overflow-hidden rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
              <span className="truncate">{commitOid.slice(0, 7)}</span>
              {onClearCommitFilter ? (
                <button
                  aria-label="Показать весь дифф PR"
                  className="shrink-0 cursor-pointer whitespace-nowrap text-foreground hover:underline"
                  onClick={onClearCommitFilter}
                  type="button"
                >
                  Весь PR
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1">
          {testFileCount > 0 ? (
            <SapTooltip
              label={formatSapPrTestClassesToggleLabel(effectiveHideTestFiles, testFileCount)}
            >
              <SapButton
                aria-label={formatSapPrTestClassesToggleLabel(
                  effectiveHideTestFiles,
                  testFileCount,
                )}
                aria-pressed={effectiveHideTestFiles}
                data-slot="sap-pr-test-classes-toggle"
                onClick={() => setHideTestFiles((prev) => !prev)}
                size="xs"
                variant={effectiveHideTestFiles ? "secondary" : "ghost"}
              >
                <FlaskConicalOffIcon aria-hidden className="size-3 shrink-0" />
                <span className="hidden @[440px]:inline">
                  {formatSapPrTestClassesToggleLabel(effectiveHideTestFiles, testFileCount)}
                </span>
                <span className="tabular-nums @[440px]:hidden">{testFileCount}</span>
              </SapButton>
            </SapTooltip>
          ) : null}

          <SapIconButton
            aria-label={layout === "unified" ? "Показать рядом" : "Показать единым потоком"}
            className="hidden shrink-0 @[560px]:inline-flex"
            icon={layout === "unified" ? Columns2Icon : Rows3Icon}
            label={layout === "unified" ? "Показать рядом" : "Показать единым потоком"}
            onClick={() => setLayout((prev) => (prev === "unified" ? "split" : "unified"))}
            size="icon-sm"
          />
        </div>
      </div>

      {atcError ? (
        <div className="px-3 pt-2" data-slot="sap-pr-atc-error">
          <SapAlert
            action={
              onRetryAtc ? (
                <SapButton
                  data-slot="sap-pr-atc-retry"
                  onClick={() => void onRetryAtc()}
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить ATC</span>
                </SapButton>
              ) : undefined
            }
            onDismiss={onDismissAtcError}
            size="compact"
            title="Не удалось выполнить проверку ATC"
            tone="danger"
          >
            <span className="break-words">{atcError}</span>
          </SapAlert>
        </div>
      ) : null}

      {showCleanRunBanner && isCleanRun ? (
        <div className="px-3 pt-2" data-slot="sap-pr-clean-run-banner">
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={`clean-run-code:${cleanPassedTests}`}
            onDismiss={onDismissCleanRunBanner}
            size="compact"
            tone="success"
          >
            {formatCleanRunBannerText(cleanPassedTests)}
          </SapAlert>
        </div>
      ) : null}

      <div className="flex min-h-0 min-w-0 flex-1">
        {objectListOpen && visibleFiles.length > 0 ? (
          <aside
            aria-label="Список ABAP-объектов"
            className="hidden w-[240px] shrink-0 flex-col overflow-y-auto border-border/60 border-r bg-background @[64rem]:flex"
            data-slot="sap-pr-object-list-panel"
          >
            <div className="flex h-8 shrink-0 items-center justify-between border-border/60 border-b px-2.5 text-2xs font-medium text-muted-foreground">
              <span>Объекты</span>
              <span className="font-mono tabular-nums">{visibleFiles.length}</span>
            </div>
            <ul className="flex min-w-0 flex-col divide-y divide-border/50" role="list">
              {visibleFiles.map(({ file, fileIndex, path }) => {
                const parsed = parseSapDiffObjectLabel(path, file.prevName);
                const counts = fileLineCounts(file);
                const fileFindings = atcMap.orderedFindings.filter(
                  (finding) => finding.fileIndex === fileIndex,
                );
                const hasP1 = fileFindings.some((finding) => finding.finding.priority === "P1");
                const isActive = activeFileIndex === fileIndex;
                return (
                  <li key={`nav:${path}:${fileIndex}`}>
                    <button
                      aria-current={isActive ? "true" : undefined}
                      className={cn(
                        "flex w-full min-w-0 cursor-pointer items-center justify-between gap-1.5 px-2.5 py-2 text-left transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        isActive && "bg-accent text-accent-foreground",
                      )}
                      data-slot="sap-pr-object-list-item"
                      onClick={() => scrollToDiffFile(fileIndex)}
                      type="button"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex min-w-0 items-center gap-1">
                          {parsed.kind === "sap-object" ? (
                            <span className="inline-flex h-4 shrink-0 items-center rounded-sm bg-muted px-1 font-mono text-3xs font-medium text-muted-foreground">
                              {parsed.objectType}
                            </span>
                          ) : null}
                          <span className="min-w-0 truncate font-mono text-2xs font-medium text-foreground">
                            {parsed.kind === "sap-object" ? parsed.name : path}
                          </span>
                        </div>
                        {parsed.kind === "sap-object" && parsed.part ? (
                          <span className="truncate font-mono text-3xs text-muted-foreground">
                            {parsed.part}
                          </span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-1 font-mono text-3xs tabular-nums">
                        {fileFindings.length > 0 ? (
                          <span
                            className={cn(
                              "inline-flex h-4 min-w-4 items-center justify-center rounded-sm px-1 font-semibold leading-none",
                              hasP1
                                ? "bg-error-surface text-error-foreground"
                                : "bg-warning-surface text-warning-foreground",
                            )}
                          >
                            {fileFindings.length}
                          </span>
                        ) : null}
                        {counts.additions > 0 ? (
                          <span className="text-[var(--color-diff-addition-foreground)]">
                            {`+${counts.additions}`}
                          </span>
                        ) : null}
                        {counts.deletions > 0 ? (
                          <span className="text-[var(--color-diff-deletion-foreground)]">
                            {`-${counts.deletions}`}
                          </span>
                        ) : null}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        ) : null}

        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2"
          data-slot="sap-pr-code-scroll"
          ref={containerRef}
        >
          {showSkeleton && files.length === 0 ? <SapDiffSkeleton /> : null}

          {error ? (
            <SapAlert
              action={
                onRetryDiff ? (
                  <SapButton onClick={() => void onRetryDiff()} size="xs" variant="outline">
                    <RefreshCwIcon aria-hidden className="size-3" />
                    <span>Повторить</span>
                  </SapButton>
                ) : undefined
              }
              size="compact"
              title="Не удалось загрузить дифф"
              tone="danger"
            >
              <span className="break-words">{error}</span>
            </SapAlert>
          ) : null}

          {!loading && !error && files.length === 0 ? (
            <SapEmptyState
              description="Изменения кода появятся здесь после первого коммита."
              title="Изменений пока нет"
            />
          ) : null}

          {!loading &&
          !error &&
          files.length > 0 &&
          visibleFiles.length === 0 &&
          testFileCount > 0 ? (
            <div
              className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-card px-4 py-3 text-xs text-muted-foreground"
              data-slot="sap-pr-hidden-tests-empty"
            >
              <span className="tabular-nums">{`Скрыто тест-классов: ${testFileCount}`}</span>
              <SapButton onClick={() => setHideTestFiles(false)} size="xs" variant="ghost">
                Показать
              </SapButton>
            </div>
          ) : null}

          {visibleFiles.map(({ file, fileIndex, path }) => {
            const parsed = parseSapDiffObjectLabel(path, file.prevName);
            const counts = fileLineCounts(file);
            const fileThreads = reviewThreads.filter(
              (thread) => thread.path.toLowerCase() === path.toLowerCase(),
            );
            const filePendingDrafts = pendingReviewComments.filter(
              (draft) => draft.path.toLowerCase() === path.toLowerCase(),
            );
            const fileAtcMarkers: ReadonlyMap<number, LineAtcMarker> | undefined =
              atcMap.markersByFileIndex.get(fileIndex);
            const fileMethodBadges: ReadonlyMap<number, MethodUnitBadgeSummary> | undefined =
              methodBadgesByFileIndex.get(fileIndex);
            const fileDraft =
              draftAnchor && draftAnchor.path.toLowerCase() === path.toLowerCase()
                ? draftAnchor
                : null;

            const lineAnnotations = buildPrInlineAnnotations({
              threads: fileThreads,
              pendingDrafts: filePendingDrafts,
              draft: fileDraft,
            });

            const fileOptions: FileDiffOptions<PrInlineCommentAnnotation, undefined> = {
              ...baseOptions,
              ...(canCommentInline
                ? {
                    onGutterUtilityClick: (range: SelectedLineRange | null) => {
                      if (!range) return;
                      setDraftAnchor({
                        path,
                        line: range.end || range.start,
                        side: range.side === "deletions" ? "LEFT" : "RIGHT",
                      });
                    },
                  }
                : {}),
              onPostRender: (node, instance, phase) => {
                const hostNode = node as HTMLElement | null;
                if (hostNode) {
                  expandFailures.apply(hostNode, instance?.fileDiff ?? file, expandScopeKey, phase);
                }
                if (phase === "unmount") return;
                if (!file.isPartial && !hydratedFilesRef.current.has(file)) {
                  hydratedFilesRef.current.add(file);
                  setHydratedPaths((prev) => {
                    if (prev.has(path)) return prev;
                    const next = new Set(prev);
                    next.add(path);
                    return next;
                  });
                }
                const section = hostNode?.closest?.(`#sap-pr-diff-file-${fileIndex}`);
                if (!section) return;
                const isJumpFile = Boolean(jumpTarget && jumpFileIndex === fileIndex);
                const shouldScroll =
                  isJumpFile &&
                  jumpTarget != null &&
                  lastScrolledJumpNonceRef.current !== jumpTarget.nonce;
                const didScroll = applyDiffDiagnosticsOverlay({
                  section,
                  atcMarkers: fileAtcMarkers,
                  activeAtcFindingKey: activeAtcFinding?.key ?? null,
                  methodBadges: fileMethodBadges,
                  highlightLine: isJumpFile ? jumpTarget?.line : null,
                  scrollToHighlight: shouldScroll,
                  onSelectAtcFinding: handleSelectAtcFinding,
                  onSelectUnitMethod,
                });
                if (didScroll && jumpTarget) {
                  lastScrolledJumpNonceRef.current = jumpTarget.nonce;
                }
              },
            };

            return (
              <section
                className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-code"
                data-file-path={path}
                data-slot="sap-pr-diff-file"
                id={`sap-pr-diff-file-${fileIndex}`}
                key={`${path}:${fileIndex}`}
              >
                <div className="flex min-w-0 items-center justify-between gap-2 border-b border-border/60 bg-card/60 px-2.5 py-1.5">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {parsed.kind === "sap-object" ? (
                      <>
                        <span className="inline-flex h-4.5 shrink-0 items-center rounded-sm bg-muted px-1 font-mono text-3xs font-medium text-muted-foreground">
                          {parsed.objectType}
                        </span>
                        <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
                          {parsed.isRename &&
                          parsed.previousName &&
                          parsed.previousName !== parsed.name
                            ? `${parsed.previousName} → ${parsed.name}`
                            : parsed.name}
                        </span>
                        {parsed.part ? (
                          <span className="inline-flex h-4.5 shrink-0 items-center rounded-sm border border-border/60 bg-background/60 px-1 font-mono text-3xs text-muted-foreground">
                            {parsed.part}
                          </span>
                        ) : null}
                      </>
                    ) : (
                      <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
                        {path}
                      </span>
                    )}
                  </div>

                  <div className="flex shrink-0 items-center gap-2">
                    {counts.additions > 0 || counts.deletions > 0 ? (
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
                        {counts.deletions > 0 ? (
                          <span className="text-[var(--color-diff-deletion-foreground)]">
                            {`-${counts.deletions}`}
                          </span>
                        ) : null}
                        {counts.additions > 0 ? (
                          <span className="text-[var(--color-diff-addition-foreground)]">
                            {`+${counts.additions}`}
                          </span>
                        ) : null}
                      </span>
                    ) : null}
                    {canCommentInline ? (
                      <SapIconButton
                        aria-label={`Добавить комментарий к ${path}`}
                        data-slot="sap-pr-add-file-comment"
                        icon={MessageSquarePlusIcon}
                        label="Добавить комментарий к строке"
                        onClick={() =>
                          setDraftAnchor({
                            path,
                            line: file.hunks[0]?.additionStart ?? 1,
                            side: "RIGHT",
                          })
                        }
                        size="icon-sm"
                      />
                    ) : null}
                  </div>
                </div>

                <TypedFileDiff
                  fileDiff={file}
                  lineAnnotations={lineAnnotations}
                  options={fileOptions}
                  renderAnnotation={(annotation) => (
                    <div
                      className="flex min-w-0 flex-col gap-1.5 px-2 py-1.5 font-sans"
                      data-slot="sap-pr-inline-annotation"
                      onClick={(event) => event.stopPropagation()}
                      onMouseDown={(event) => event.stopPropagation()}
                      onPointerDown={(event) => event.stopPropagation()}
                    >
                      {annotation.metadata.threads.map((thread) => (
                        <PrInlineThreadCard
                          key={thread.id}
                          lineNumber={thread.line ?? annotation.metadata.lineNumber}
                          onDeleteComment={onDeleteInlineComment}
                          onReply={onReplyThread}
                          onResolve={onResolveThread}
                          onUpdateComment={onUpdateInlineComment}
                          thread={thread}
                        />
                      ))}
                      {annotation.metadata.pendingDrafts.map((draft) => (
                        <PrPendingDraftCard
                          draft={draft}
                          key={draft.id}
                          onRemove={onRemoveReviewDraft}
                          onUpdate={onUpdateReviewDraft}
                        />
                      ))}
                      {annotation.metadata.hasDraft && fileDraft && canCommentInline ? (
                        <PrInlineCommentComposer
                          lineNumber={fileDraft.line}
                          onCancel={() => setDraftAnchor(null)}
                          onSubmit={async (body) => {
                            if (onAddReviewDraft) {
                              onAddReviewDraft({
                                path: fileDraft.path,
                                line: fileDraft.line,
                                side: fileDraft.side,
                                body,
                              });
                            } else if (onCreateInlineComment) {
                              await onCreateInlineComment({
                                path: fileDraft.path,
                                line: fileDraft.line,
                                side: fileDraft.side,
                                body,
                              });
                            }
                            setDraftAnchor(null);
                          }}
                          submitLabel={onAddReviewDraft ? "Добавить в ревью" : "Добавить"}
                        />
                      ) : null}
                    </div>
                  )}
                />
              </section>
            );
          })}
        </div>
      </div>

      {activeAtcFinding ? (
        <SapAtcDockedPanel
          finding={activeAtcFinding}
          index={clampedAtcIndex}
          onClose={() => setActiveAtcIndex(null)}
          onFixWithAgent={onFixAtcWithAgent}
          onNext={() => openAtcIndex(resolveNextAtcIndex(clampedAtcIndex, totalAtc, 1))}
          onPrev={() => openAtcIndex(resolveNextAtcIndex(clampedAtcIndex, totalAtc, -1))}
          total={totalAtc}
        />
      ) : null}
    </div>
  );
}

function buildPrInlineAnnotations(input: {
  readonly threads: readonly SapPrThread[];
  readonly pendingDrafts: readonly SapPrReviewDraftComment[];
  readonly draft: {
    readonly path: string;
    readonly line: number;
    readonly side: "LEFT" | "RIGHT";
  } | null;
}): DiffLineAnnotation<PrInlineCommentAnnotation>[] {
  const groups = new Map<string, DiffLineAnnotation<PrInlineCommentAnnotation>>();
  const upsert = (
    side: "additions" | "deletions",
    lineNumber: number,
    update: (meta: PrInlineCommentAnnotation) => PrInlineCommentAnnotation,
  ) => {
    const key = `${side}:${lineNumber}`;
    const existing = groups.get(key) ?? {
      side,
      lineNumber,
      metadata: { threads: [], pendingDrafts: [], hasDraft: false, lineNumber },
    };
    groups.set(key, { ...existing, metadata: update(existing.metadata) });
  };

  for (const thread of input.threads) {
    const side = thread.side?.toUpperCase() === "LEFT" ? "deletions" : "additions";
    const lineNumber = typeof thread.line === "number" && thread.line > 0 ? thread.line : 1;
    upsert(side, lineNumber, (meta) => ({
      ...meta,
      threads: [...meta.threads, thread],
    }));
  }

  for (const pendingDraft of input.pendingDrafts) {
    const side = pendingDraft.side === "LEFT" ? "deletions" : "additions";
    const lineNumber = pendingDraft.line > 0 ? pendingDraft.line : 1;
    upsert(side, lineNumber, (meta) => ({
      ...meta,
      pendingDrafts: [...meta.pendingDrafts, pendingDraft],
    }));
  }

  if (input.draft) {
    const side = input.draft.side === "LEFT" ? "deletions" : "additions";
    upsert(side, input.draft.line, (meta) => ({ ...meta, hasDraft: true }));
  }

  return [...groups.values()];
}

function PrPendingDraftCard({
  draft,
  onUpdate,
  onRemove,
}: {
  readonly draft: SapPrReviewDraftComment;
  readonly onUpdate?: SapPrCodeTabProps["onUpdateReviewDraft"];
  readonly onRemove?: SapPrCodeTabProps["onRemoveReviewDraft"];
}) {
  const [editing, setEditing] = useState(false);
  const [editingBody, setEditingBody] = useState(draft.body);

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-md border border-dashed border-border/80 bg-card px-2.5 py-2 text-xs text-foreground"
      data-draft-id={draft.id}
      data-slot="sap-pr-draft-comment"
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <SapBadge data-slot="sap-pr-draft-badge" size="sm" variant="warning">
            Черновик
          </SapBadge>
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">
            {`Строка ${draft.line}`}
          </span>
          <span className="text-2xs text-muted-foreground">Будет отправлен при отправке ревью</span>
        </div>

        {!editing ? (
          <div className="flex shrink-0 items-center gap-0.5">
            {onUpdate ? (
              <SapIconButton
                aria-label="Редактировать черновик комментария"
                data-slot="sap-pr-draft-edit"
                icon={PencilIcon}
                label="Редактировать черновик"
                onClick={() => {
                  setEditingBody(draft.body);
                  setEditing(true);
                }}
                size="icon-sm"
              />
            ) : null}
            {onRemove ? (
              <SapIconButton
                aria-label="Удалить черновик комментария"
                data-slot="sap-pr-draft-delete"
                icon={Trash2Icon}
                label="Удалить черновик"
                onClick={() => onRemove(draft.id)}
                size="icon-sm"
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {editing ? (
        <div className="flex flex-col gap-1.5">
          <textarea
            aria-label="Редактировать черновик комментария"
            className="min-h-12 w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="sap-pr-draft-edit-input"
            onChange={(event) => setEditingBody(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                const body = editingBody.trim();
                if (!body || !onUpdate) return;
                event.preventDefault();
                onUpdate({ id: draft.id, body });
                setEditing(false);
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setEditing(false);
              }
            }}
            value={editingBody}
          />
          <div className="flex justify-end gap-1.5">
            <SapButton onClick={() => setEditing(false)} size="xs" variant="ghost">
              Отмена
            </SapButton>
            <SapButton
              data-slot="sap-pr-draft-edit-save"
              disabled={editingBody.trim().length === 0}
              onClick={() => {
                const body = editingBody.trim();
                if (!body || !onUpdate) return;
                onUpdate({ id: draft.id, body });
                setEditing(false);
              }}
              size="xs"
              variant="default"
            >
              <CheckIcon aria-hidden className="size-3" />
              <span>Сохранить</span>
            </SapButton>
          </div>
        </div>
      ) : (
        <SapMarkdown
          className="min-w-0 text-xs leading-relaxed"
          data-slot="sap-pr-draft-body"
          text={draft.body}
        />
      )}
    </div>
  );
}

function PrInlineThreadCard({
  thread,
  lineNumber,
  onReply,
  onResolve,
  onUpdateComment,
  onDeleteComment,
}: {
  readonly thread: SapPrThread;
  readonly lineNumber: number;
  readonly onReply?: SapPrCodeTabProps["onReplyThread"];
  readonly onResolve?: SapPrCodeTabProps["onResolveThread"];
  readonly onUpdateComment?: SapPrCodeTabProps["onUpdateInlineComment"];
  readonly onDeleteComment?: SapPrCodeTabProps["onDeleteInlineComment"];
}) {
  const [replyText, setReplyText] = useState("");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingBody, setEditingBody] = useState("");
  const resolved = Boolean(thread.resolved ?? thread.isResolved);

  const replyAction = useAsyncAction(async () => {
    const body = replyText.trim();
    if (!body || !onReply) return;
    await onReply({ threadId: thread.id, body });
    setReplyText("");
  });

  return (
    <div
      className="flex min-w-0 flex-col gap-2 rounded-md border border-border/70 bg-card px-2.5 py-2 text-xs text-foreground"
      data-slot="sap-pr-inline-thread"
      data-thread-id={thread.id}
    >
      {thread.comments.map((comment) => {
        const author = resolvePrReviewerLabel(comment);
        const time = formatSapPrTime(comment.createdAt);
        const isEditing = editingId === comment.id;

        return (
          <div className="flex min-w-0 flex-col gap-1" key={comment.id}>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-semibold text-2xs text-foreground">{author}</span>
                {time ? (
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {time}
                  </span>
                ) : null}
                <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                  {`Строка ${lineNumber}`}
                </span>
              </div>

              {!isEditing ? (
                <div className="flex shrink-0 items-center gap-0.5">
                  {onUpdateComment ? (
                    <SapIconButton
                      aria-label="Редактировать комментарий"
                      icon={PencilIcon}
                      label="Редактировать комментарий"
                      onClick={() => {
                        setEditingId(comment.id);
                        setEditingBody(comment.body);
                      }}
                      size="icon-sm"
                    />
                  ) : null}
                  {onDeleteComment ? (
                    <SapIconButton
                      aria-label="Удалить комментарий"
                      icon={Trash2Icon}
                      label="Удалить комментарий"
                      onClick={() =>
                        void onDeleteComment({ threadId: thread.id, commentId: comment.id })
                      }
                      size="icon-sm"
                    />
                  ) : null}
                </div>
              ) : null}
            </div>

            {isEditing ? (
              <div className="flex flex-col gap-1.5">
                <textarea
                  aria-label="Редактировать комментарий PR"
                  className="min-h-12 w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onChange={(event) => setEditingBody(event.currentTarget.value)}
                  value={editingBody}
                />
                <div className="flex justify-end gap-1.5">
                  <SapButton onClick={() => setEditingId(null)} size="xs" variant="ghost">
                    Отмена
                  </SapButton>
                  <SapButton
                    disabled={editingBody.trim().length === 0}
                    onClick={() => {
                      const body = editingBody.trim();
                      if (!body || !onUpdateComment) return;
                      void onUpdateComment({ threadId: thread.id, commentId: comment.id, body });
                      setEditingId(null);
                    }}
                    size="xs"
                    variant="default"
                  >
                    <CheckIcon aria-hidden className="size-3" />
                    <span>Сохранить</span>
                  </SapButton>
                </div>
              </div>
            ) : (
              <SapMarkdown
                className="min-w-0 text-xs leading-relaxed"
                data-slot="sap-pr-inline-comment-body"
                text={comment.body}
              />
            )}
          </div>
        );
      })}

      {onReply ? (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5">
          <input
            aria-label="Ответить в PR"
            className="h-7 min-w-[140px] flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="sap-pr-inline-reply-input"
            onChange={(event) => setReplyText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                void replyAction.run();
              }
            }}
            placeholder="Ответить в PR..."
            type="text"
            value={replyText}
          />
          <SapButton
            data-slot="sap-pr-inline-reply-submit"
            disabled={replyText.trim().length === 0}
            onClick={() => void replyAction.run()}
            pending={replyAction.pending}
            pendingLabel="Отправка…"
            size="xs"
            variant="outline"
          >
            Ответить
          </SapButton>
          {onResolve ? (
            <SapButton
              onClick={() => void onResolve({ threadId: thread.id, resolved: !resolved })}
              size="xs"
              variant="ghost"
            >
              {resolved ? "Открыть снова" : "Закрыть"}
            </SapButton>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function PrInlineCommentComposer({
  lineNumber,
  submitLabel = "Добавить в ревью",
  onSubmit,
  onCancel,
}: {
  readonly lineNumber: number;
  readonly submitLabel?: string | undefined;
  readonly onSubmit: (body: string) => Promise<void>;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const submitAction = useAsyncAction(async () => {
    const body = text.trim();
    if (!body) return;
    await onSubmit(body);
    setText("");
  });

  return (
    <div
      className="flex min-w-0 flex-col gap-1.5 rounded-md border border-primary/40 bg-background px-2.5 py-2 text-xs text-foreground"
      data-slot="sap-pr-inline-composer"
    >
      <textarea
        aria-label={`Комментарий к строке ${lineNumber}`}
        autoFocus
        className="min-h-14 w-full rounded-md border border-input bg-card px-2 py-1.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-slot="sap-pr-inline-composer-input"
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            void submitAction.run();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          }
        }}
        placeholder={`Комментарий к строке ${lineNumber}...`}
        value={text}
      />
      <div className="flex justify-end gap-1.5">
        <SapButton onClick={onCancel} size="xs" variant="ghost">
          Отмена
        </SapButton>
        <SapButton
          data-slot="sap-pr-inline-composer-submit"
          disabled={text.trim().length === 0}
          onClick={() => void submitAction.run()}
          pending={submitAction.pending}
          pendingLabel="Сохранение…"
          size="xs"
          variant="default"
        >
          {submitLabel}
        </SapButton>
      </div>
    </div>
  );
}
