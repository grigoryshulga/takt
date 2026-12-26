import type { DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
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
  type MappedDiffAtcFinding,
} from "../diff/diffAtcMarkers";
import {
  DIFF_DIAGNOSTICS_UNSAFE_CSS,
  applyDiffDiagnosticsOverlay,
} from "../diff/diffDiagnosticsOverlay";
import { SapAtcDockedPanel } from "../diff/SapAtcDockedPanel";
import { useSapHost } from "../host/SapHostContext";
import { formatCleanRunBannerText, normalizeAbapUnitResult } from "../inspector/abapUnitModel";
import {
  isSapTestClassPath,
  parseSapDiffObjectLabel,
  parseSapPatchFiles,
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
:host{--diffs-bg:var(--code-background,var(--background));--diffs-fg:var(--code-foreground,var(--foreground));--diffs-font-family:var(--font-mono);--diffs-header-font-family:var(--font-sans);--diffs-font-size:12.5px;--diffs-line-height:20px}
[data-code]:focus-visible{outline:2px solid var(--ring);outline-offset:-2px}
${DIFF_DIAGNOSTICS_UNSAFE_CSS}
${SAP_DIFF_EXPAND_FAILED_CSS}`;

export const formatSapPrTestClassesToggleLabel = (hideTestFiles: boolean, count: number) =>
  hideTestFiles ? `Показать тест-классы (${count})` : `Скрыть тест-классы (${count})`;

export const resolvePrReviewerLabel = (c: SapPrComment) =>
  c.author?.name?.trim() || c.author?.login?.trim() || "Ревьюер";

const subscribeTheme = (cb: () => void) => {
  if (typeof document === "undefined") return () => {};
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => obs.disconnect();
};
const getThemeSnapshot = (): "dark" | "light" =>
  typeof document === "undefined" || document.documentElement.classList.contains("dark")
    ? "dark"
    : "light";

const filePath = (f: FileDiffMetadata) => f.name || f.prevName || "";
const fileCounts = (f: FileDiffMetadata) => {
  let additions = 0;
  let deletions = 0;
  for (const h of f.hunks) {
    for (const p of h.hunkContent) {
      if (p.type === "change") {
        additions += p.additions;
        deletions += p.deletions;
      }
    }
  }
  return { additions, deletions };
};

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
  hideTestFiles: controlledHideTests,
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

  const [internalHideTests, setInternalHideTests] = useState(false);
  const hideTestFiles = controlledHideTests ?? internalHideTests;
  const setHideTestFiles = (next: boolean | ((p: boolean) => boolean)) => {
    const val = typeof next === "function" ? next(hideTestFiles) : next;
    if (controlledHideTests === undefined) setInternalHideTests(val);
    onHideTestFilesChange?.(val);
  };

  const [layout, setLayout] = useState<"unified" | "split">("unified");
  const [objectListOpen, setObjectListOpen] = useState(true);
  const [activeFileIndex, setActiveFileIndex] = useState<number | null>(null);
  const [activeAtcIndex, setActiveAtcIndex] = useState<number | null>(null);
  const [draftAnchor, setDraftAnchor] = useState<{
    path: string;
    line: number;
    side: "LEFT" | "RIGHT";
  } | null>(null);
  const [hydratedPaths, setHydratedPaths] = useState<ReadonlySet<string>>(() => new Set());
  const [expandFailures] = useState(createSapDiffExpandFailureTracker);
  const hydratedFilesRef = useRef<WeakSet<FileDiffMetadata>>(new WeakSet());
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastJumpNonceRef = useRef<number | null>(null);

  const files = useMemo(() => parseSapPatchFiles(patch), [patch]);
  const expandScopeKey = `${diffScopeKey ?? "sap-pr"}:${commitOid ?? "all"}:${patch.length}`;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears diff expand failure state when scope/patch changes or unmounts
  useEffect(() => {
    expandFailures.clear(expandScopeKey);
    return () => expandFailures.clear(expandScopeKey);
  }, [expandFailures, expandScopeKey]);

  const testFileCount = useMemo(
    () => files.filter((f) => isSapTestClassPath(filePath(f))).length,
    [files],
  );
  const jumpFileIndex = useMemo(() => {
    if (!jumpTarget || files.length === 0) return -1;
    const entries = files.map((f) => ({ path: filePath(f) }));
    if (jumpTarget.path) {
      const idx = entries.findIndex((e) => e.path.toLowerCase() === jumpTarget.path!.toLowerCase());
      if (idx >= 0) return idx;
    }
    return findDiffFileIndexForUnitTarget(entries, jumpTarget.objectName);
  }, [files, jumpTarget]);

  const effectiveHideTests =
    hideTestFiles &&
    !(
      jumpFileIndex >= 0 &&
      files[jumpFileIndex] &&
      isSapTestClassPath(filePath(files[jumpFileIndex]!))
    );
  const visibleFiles = useMemo(
    () =>
      files
        .map((file, fileIndex) => ({ file, fileIndex, path: filePath(file) }))
        .filter((e) => !effectiveHideTests || !isSapTestClassPath(e.path)),
    [effectiveHideTests, files],
  );

  const atcMap = useMemo(
    () =>
      mapAtcFindingsToDiffFiles({
        files: files.map((f) => ({ path: filePath(f) })),
        findings: atcResult?.findings ?? [],
        declaredSummary: atcResult?.summary ?? null,
      }),
    [atcResult, files],
  );
  const normalizedUnit = useMemo(
    () => (unitResult ? normalizeAbapUnitResult(unitResult) : null),
    [unitResult],
  );

  const methodBadgesByFile = useMemo(() => {
    const out = new Map<number, ReadonlyMap<number, MethodUnitBadgeSummary>>();
    if (!normalizedUnit?.allMethods.length) return out;
    files.forEach((file, idx) => {
      const p = filePath(file);
      if (isSapTestClassPath(p)) return;
      void hydratedPaths.has(p);
      const anchors = extractAbapMethodAnchors({
        fileDiff: file,
        outlineNodes: outlineNodesByPath?.[p],
      });
      const matched = matchUnitTestsToMethods({ anchors, unitResult: normalizedUnit });
      if (matched.badgesByLine.size > 0) out.set(idx, matched.badgesByLine);
    });
    return out;
  }, [files, hydratedPaths, normalizedUnit, outlineNodesByPath]);

  const totalAtc = atcMap.orderedFindings.length;
  const clampedAtcIdx = totalAtc > 0 ? Math.min(totalAtc - 1, Math.max(0, activeAtcIndex ?? 0)) : 0;
  const activeAtc =
    activeAtcIndex !== null && totalAtc > 0
      ? (atcMap.orderedFindings[clampedAtcIdx] ?? null)
      : null;

  const openAtcIndex = (index: number) => {
    if (totalAtc <= 0) return;
    const bounded = ((index % totalAtc) + totalAtc) % totalAtc;
    setActiveAtcIndex(bounded);
    const target = atcMap.orderedFindings[bounded];
    if (!target || !containerRef.current) return;
    const sec = containerRef.current.querySelector(`#sap-pr-diff-file-${target.fileIndex}`);
    const row = (sec?.querySelector("diffs-container")?.shadowRoot ?? sec)?.querySelector(
      `[data-line="${target.line}"][data-line-type]`,
    );
    if (row && typeof row.scrollIntoView === "function") {
      const scroller = row.closest("[data-code]");
      const prevLeft = scroller instanceof HTMLElement ? scroller.scrollLeft : 0;
      row.scrollIntoView({ block: "center", inline: "start" });
      if (scroller instanceof HTMLElement) scroller.scrollLeft = prevLeft;
    }
  };

  const handleSelectAtc = useCallback(
    (finding: MappedDiffAtcFinding) => {
      const idx = atcMap.orderedFindings.findIndex((i) => i.key === finding.key);
      if (idx >= 0) setActiveAtcIndex(idx);
    },
    [atcMap.orderedFindings],
  );

  const applyOverlay = useCallback(
    (section: Element, fileIndex: number) => {
      const isJump = Boolean(jumpTarget && jumpFileIndex === fileIndex);
      const didScroll = applyDiffDiagnosticsOverlay({
        section,
        atcMarkers: atcMap.markersByFileIndex.get(fileIndex),
        activeAtcFindingKey: activeAtc?.key ?? null,
        methodBadges: methodBadgesByFile.get(fileIndex),
        highlightLine: isJump ? jumpTarget?.line : null,
        scrollToHighlight:
          isJump && jumpTarget != null && lastJumpNonceRef.current !== jumpTarget.nonce,
        onSelectAtcFinding: handleSelectAtc,
        onSelectUnitMethod,
      });
      if (didScroll && jumpTarget) lastJumpNonceRef.current = jumpTarget.nonce;
    },
    [
      activeAtc?.key,
      atcMap.markersByFileIndex,
      handleSelectAtc,
      jumpFileIndex,
      jumpTarget,
      methodBadgesByFile,
      onSelectUnitMethod,
    ],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies ATC markers and ABAP Unit badges inside @pierre/diffs shadow DOM
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    for (const e of visibleFiles) {
      const sec = el.querySelector(`#sap-pr-diff-file-${e.fileIndex}`);
      if (sec) applyOverlay(sec, e.fileIndex);
    }
  }, [applyOverlay, visibleFiles]);

  const cleanPassed = normalizedUnit?.summary.passed ?? 0;
  const isCleanRun =
    !atcLoading &&
    !atcError &&
    atcResult !== null &&
    atcMap.summary.total === 0 &&
    Boolean(normalizedUnit?.testsFound) &&
    unitResult?.passed !== false &&
    (unitResult?.failureCount ?? 0) === 0 &&
    !normalizedUnit?.warning &&
    (normalizedUnit?.summary.failed ?? 0) === 0 &&
    cleanPassed > 0;

  const canCommentInline = Boolean(onAddReviewDraft || onCreateInlineComment);
  const loadDiffFiles = useMemo(() => {
    if (!onLoadDiffFileContents) return undefined;
    const base = createSapDiffFileContentsLoader(onLoadDiffFileContents, {
      commitOid,
      cacheKey: expandScopeKey,
    });
    return expandFailures.wrapLoader(expandScopeKey, base, {
      fallbackMessage: "Не удалось загрузить содержимое файла.",
      onFailure: (description) =>
        host.toast.add({ type: "error", title: "Не удалось раскрыть контекст файла", description }),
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
      ...(canCommentInline ? { enableLineSelection: true, enableGutterUtility: true } : {}),
    }),
    [canCommentInline, diffThemes, layout, loadDiffFiles, themeType],
  );

  const TypedFileDiff = FileDiffComponent as (
    props: FileDiffProps<PrInlineCommentAnnotation, undefined>,
  ) => ReturnType<typeof FileDiff>;
  const commitOptions = useMemo(
    () =>
      commits?.length
        ? [
            { value: "__all__", label: "Весь PR" },
            ...commits.map((c) => ({
              value: c.oid,
              label: `${c.oid.slice(0, 7)} ${resolveCommitTitle(c)}`,
            })),
          ]
        : [],
    [commits],
  );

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
          {visibleFiles.length > 0 && (
            <SapIconButton
              aria-label={objectListOpen ? "Скрыть список объектов" : "Показать список объектов"}
              aria-pressed={objectListOpen}
              className="hidden shrink-0 @[64rem]:inline-flex"
              data-slot="sap-pr-object-list-toggle"
              icon={PanelLeftIcon}
              label={objectListOpen ? "Скрыть список объектов" : "Показать список объектов"}
              onClick={() => setObjectListOpen((p) => !p)}
              size="icon-sm"
              variant={objectListOpen ? "secondary" : "ghost"}
            />
          )}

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
              {totalAtc > 0 && (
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
                  >{`${clampedAtcIdx + 1}/${totalAtc}`}</span>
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
              )}
            </div>
          )}

          {commitOptions.length > 0 && onSelectCommitOid ? (
            <div className="min-w-0 max-w-[100px] shrink @[440px]:max-w-[180px]">
              <host.controls.Select
                aria-label="Фильтр по коммиту"
                className="w-full"
                data-slot="sap-pr-commit-select"
                onValueChange={(v) => {
                  if (v === "__all__") {
                    onClearCommitFilter?.();
                    onSelectCommitOid(null);
                  } else onSelectCommitOid(v);
                }}
                options={commitOptions}
                size="compact"
                value={commitOid ?? "__all__"}
              />
            </div>
          ) : commitOid ? (
            <div className="inline-flex min-w-0 shrink items-center gap-1 overflow-hidden rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
              <span className="truncate">{commitOid.slice(0, 7)}</span>
              {onClearCommitFilter && (
                <button
                  aria-label="Показать весь дифф PR"
                  className="shrink-0 cursor-pointer whitespace-nowrap text-foreground hover:underline"
                  onClick={onClearCommitFilter}
                  type="button"
                >
                  Весь PR
                </button>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1">
          {testFileCount > 0 && (
            <SapTooltip
              label={formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount)}
            >
              <SapButton
                aria-label={formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount)}
                aria-pressed={effectiveHideTests}
                data-slot="sap-pr-test-classes-toggle"
                onClick={() => setHideTestFiles((p) => !p)}
                size="xs"
                variant={effectiveHideTests ? "secondary" : "ghost"}
              >
                <FlaskConicalOffIcon aria-hidden className="size-3 shrink-0" />
                <span className="hidden @[440px]:inline">
                  {formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount)}
                </span>
                <span className="tabular-nums @[440px]:hidden">{testFileCount}</span>
              </SapButton>
            </SapTooltip>
          )}
          <SapIconButton
            aria-label={layout === "unified" ? "Показать рядом" : "Показать единым потоком"}
            className="hidden shrink-0 @[560px]:inline-flex"
            icon={layout === "unified" ? Columns2Icon : Rows3Icon}
            label={layout === "unified" ? "Показать рядом" : "Показать единым потоком"}
            onClick={() => setLayout((p) => (p === "unified" ? "split" : "unified"))}
            size="icon-sm"
          />
        </div>
      </div>

      {atcError && (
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
      )}

      {showCleanRunBanner && isCleanRun && (
        <div className="px-3 pt-2" data-slot="sap-pr-clean-run-banner">
          <SapAlert
            autoDismissMs={DEFAULT_SAP_STATUS_AUTO_DISMISS_MS}
            dismissKey={`clean-run-code:${cleanPassed}`}
            onDismiss={onDismissCleanRunBanner}
            size="compact"
            tone="success"
          >
            {formatCleanRunBannerText(cleanPassed)}
          </SapAlert>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1">
        {objectListOpen && visibleFiles.length > 0 && (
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
                const counts = fileCounts(file);
                const findings = atcMap.orderedFindings.filter((f) => f.fileIndex === fileIndex);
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
                      onClick={() => {
                        setActiveFileIndex(fileIndex);
                        containerRef.current
                          ?.querySelector(`#sap-pr-diff-file-${fileIndex}`)
                          ?.scrollIntoView?.({ behavior: "smooth", block: "start" });
                      }}
                      type="button"
                    >
                      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <div className="flex min-w-0 items-center gap-1">
                          {parsed.kind === "sap-object" && (
                            <span className="inline-flex h-4 shrink-0 items-center rounded-sm bg-muted px-1 font-mono text-3xs font-medium text-muted-foreground">
                              {parsed.objectType}
                            </span>
                          )}
                          <span className="min-w-0 truncate font-mono text-2xs font-medium text-foreground">
                            {parsed.kind === "sap-object" ? parsed.name : path}
                          </span>
                        </div>
                        {parsed.kind === "sap-object" && parsed.part && (
                          <span className="truncate font-mono text-3xs text-muted-foreground">
                            {parsed.part}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1 font-mono text-3xs tabular-nums">
                        {findings.length > 0 && (
                          <span
                            className={cn(
                              "inline-flex h-4 min-w-4 items-center justify-center rounded-sm px-1 font-semibold leading-none",
                              findings.some((f) => f.finding.priority === "P1")
                                ? "bg-error-surface text-error-foreground"
                                : "bg-warning-surface text-warning-foreground",
                            )}
                          >
                            {findings.length}
                          </span>
                        )}
                        {counts.additions > 0 && (
                          <span className="text-[var(--color-diff-addition-foreground)]">{`+${counts.additions}`}</span>
                        )}
                        {counts.deletions > 0 && (
                          <span className="text-[var(--color-diff-deletion-foreground)]">{`-${counts.deletions}`}</span>
                        )}
                      </div>
                    </button>
                  </li>
                );
              })}
            </ul>
          </aside>
        )}

        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2"
          data-slot="sap-pr-code-scroll"
          ref={containerRef}
        >
          {showSkeleton && files.length === 0 && <SapDiffSkeleton />}
          {error && (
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
          )}
          {!loading && !error && files.length === 0 && (
            <SapEmptyState
              description="Изменения кода появятся здесь после первого коммита."
              title="Изменений пока нет"
            />
          )}
          {!loading &&
            !error &&
            files.length > 0 &&
            visibleFiles.length === 0 &&
            testFileCount > 0 && (
              <div
                className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-card px-4 py-3 text-xs text-muted-foreground"
                data-slot="sap-pr-hidden-tests-empty"
              >
                <span className="tabular-nums">{`Скрыто тест-классов: ${testFileCount}`}</span>
                <SapButton onClick={() => setHideTestFiles(false)} size="xs" variant="ghost">
                  Показать
                </SapButton>
              </div>
            )}

          {visibleFiles.map(({ file, fileIndex, path }) => {
            const parsed = parseSapDiffObjectLabel(path, file.prevName);
            const counts = fileCounts(file);
            const pathLower = path.toLowerCase();
            const fileDraft =
              draftAnchor && draftAnchor.path.toLowerCase() === pathLower ? draftAnchor : null;
            const annotations = buildAnnotations(
              reviewThreads.filter((t) => t.path.toLowerCase() === pathLower),
              pendingReviewComments.filter((d) => d.path.toLowerCase() === pathLower),
              fileDraft,
            );
            const fileOptions: FileDiffOptions<PrInlineCommentAnnotation, undefined> = {
              ...baseOptions,
              ...(canCommentInline
                ? {
                    onGutterUtilityClick: (r: SelectedLineRange | null) =>
                      r &&
                      setDraftAnchor({
                        path,
                        line: r.end || r.start,
                        side: r.side === "deletions" ? "LEFT" : "RIGHT",
                      }),
                  }
                : {}),
              onPostRender: (node, instance, phase) => {
                const hostNode = node as HTMLElement | null;
                if (hostNode)
                  expandFailures.apply(hostNode, instance?.fileDiff ?? file, expandScopeKey, phase);
                if (phase === "unmount") return;
                if (!file.isPartial && !hydratedFilesRef.current.has(file)) {
                  hydratedFilesRef.current.add(file);
                  setHydratedPaths((p) => (p.has(path) ? p : new Set(p).add(path)));
                }
                const sec = hostNode?.closest?.(`#sap-pr-diff-file-${fileIndex}`);
                if (sec) applyOverlay(sec, fileIndex);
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
                        {parsed.part && (
                          <span className="inline-flex h-4.5 shrink-0 items-center rounded-sm border border-border/60 bg-background/60 px-1 font-mono text-3xs text-muted-foreground">
                            {parsed.part}
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="min-w-0 truncate font-mono text-xs font-medium text-foreground">
                        {path}
                      </span>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {(counts.additions > 0 || counts.deletions > 0) && (
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
                        {counts.deletions > 0 && (
                          <span className="text-[var(--color-diff-deletion-foreground)]">{`-${counts.deletions}`}</span>
                        )}
                        {counts.additions > 0 && (
                          <span className="text-[var(--color-diff-addition-foreground)]">{`+${counts.additions}`}</span>
                        )}
                      </span>
                    )}
                    {canCommentInline && (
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
                    )}
                  </div>
                </div>

                <TypedFileDiff
                  fileDiff={file}
                  lineAnnotations={annotations}
                  options={fileOptions}
                  renderAnnotation={(ann) => (
                    <div
                      className="flex min-w-0 flex-col gap-1.5 px-2 py-1.5 font-sans"
                      data-slot="sap-pr-inline-annotation"
                      onClick={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onPointerDown={(e) => e.stopPropagation()}
                    >
                      {ann.metadata.threads.map((t) => (
                        <PrInlineThreadCard
                          key={t.id}
                          lineNumber={t.line ?? ann.metadata.lineNumber}
                          onDeleteComment={onDeleteInlineComment}
                          onReply={onReplyThread}
                          onResolve={onResolveThread}
                          onUpdateComment={onUpdateInlineComment}
                          thread={t}
                        />
                      ))}
                      {ann.metadata.pendingDrafts.map((d) => (
                        <PrPendingDraftCard
                          draft={d}
                          key={d.id}
                          onRemove={onRemoveReviewDraft}
                          onUpdate={onUpdateReviewDraft}
                        />
                      ))}
                      {ann.metadata.hasDraft && fileDraft && canCommentInline && (
                        <div
                          className="flex min-w-0 flex-col gap-1.5 rounded-md border border-primary/40 bg-background px-2.5 py-2 text-xs text-foreground"
                          data-slot="sap-pr-inline-composer"
                        >
                          <InlineEditor
                            ariaLabel={`Комментарий к строке ${fileDraft.line}`}
                            autoFocus
                            inputSlot="sap-pr-inline-composer-input"
                            onCancel={() => setDraftAnchor(null)}
                            onSave={async (body) => {
                              if (onAddReviewDraft) onAddReviewDraft({ ...fileDraft, body });
                              else if (onCreateInlineComment)
                                await onCreateInlineComment({ ...fileDraft, body });
                              setDraftAnchor(null);
                            }}
                            placeholder={`Комментарий к строке ${fileDraft.line}...`}
                            submitLabel={onAddReviewDraft ? "Добавить в ревью" : "Добавить"}
                            submitSlot="sap-pr-inline-composer-submit"
                          />
                        </div>
                      )}
                    </div>
                  )}
                />
              </section>
            );
          })}
        </div>
      </div>

      {activeAtc && (
        <SapAtcDockedPanel
          finding={activeAtc}
          index={clampedAtcIdx}
          onClose={() => setActiveAtcIndex(null)}
          onFixWithAgent={onFixAtcWithAgent}
          onNext={() => openAtcIndex(resolveNextAtcIndex(clampedAtcIdx, totalAtc, 1))}
          onPrev={() => openAtcIndex(resolveNextAtcIndex(clampedAtcIdx, totalAtc, -1))}
          total={totalAtc}
        />
      )}
    </div>
  );
}

function buildAnnotations(
  threads: readonly SapPrThread[],
  pendingDrafts: readonly SapPrReviewDraftComment[],
  draft: { path: string; line: number; side: "LEFT" | "RIGHT" } | null,
): DiffLineAnnotation<PrInlineCommentAnnotation>[] {
  const map = new Map<string, DiffLineAnnotation<PrInlineCommentAnnotation>>();
  const upsert = (
    side: "additions" | "deletions",
    lineNumber: number,
    fn: (m: PrInlineCommentAnnotation) => PrInlineCommentAnnotation,
  ) => {
    const k = `${side}:${lineNumber}`;
    const cur = map.get(k) ?? {
      side,
      lineNumber,
      metadata: { threads: [], pendingDrafts: [], hasDraft: false, lineNumber },
    };
    map.set(k, { ...cur, metadata: fn(cur.metadata) });
  };
  for (const t of threads) {
    upsert(
      t.side?.toUpperCase() === "LEFT" ? "deletions" : "additions",
      typeof t.line === "number" && t.line > 0 ? t.line : 1,
      (m) => ({ ...m, threads: [...m.threads, t] }),
    );
  }
  for (const d of pendingDrafts) {
    upsert(d.side === "LEFT" ? "deletions" : "additions", d.line > 0 ? d.line : 1, (m) => ({
      ...m,
      pendingDrafts: [...m.pendingDrafts, d],
    }));
  }
  if (draft)
    upsert(draft.side === "LEFT" ? "deletions" : "additions", draft.line, (m) => ({
      ...m,
      hasDraft: true,
    }));
  return [...map.values()];
}

function InlineEditor({
  initialValue = "",
  ariaLabel,
  placeholder,
  submitLabel,
  autoFocus,
  inputSlot,
  submitSlot,
  showCheckIcon,
  onSave,
  onCancel,
}: {
  readonly initialValue?: string;
  readonly ariaLabel: string;
  readonly placeholder?: string;
  readonly submitLabel: string;
  readonly autoFocus?: boolean;
  readonly inputSlot?: string;
  readonly submitSlot?: string;
  readonly showCheckIcon?: boolean;
  readonly onSave: (body: string) => Promise<void> | void;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState(initialValue);
  const saveAction = useAsyncAction(async () => {
    const body = text.trim();
    if (!body) return;
    await onSave(body);
  });

  return (
    <div className="flex flex-col gap-1.5">
      <textarea
        aria-label={ariaLabel}
        autoFocus={autoFocus}
        className="min-h-12 w-full rounded-md border border-input bg-background px-2 py-1 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        data-slot={inputSlot}
        onChange={(e) => setText(e.currentTarget.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            void saveAction.run();
          } else if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          }
        }}
        placeholder={placeholder}
        value={text}
      />
      <div className="flex justify-end gap-1.5">
        <SapButton onClick={onCancel} size="xs" variant="ghost">
          Отмена
        </SapButton>
        <SapButton
          data-slot={submitSlot}
          disabled={!text.trim()}
          onClick={() => void saveAction.run()}
          pending={saveAction.pending}
          pendingLabel="Сохранение…"
          size="xs"
          variant="default"
        >
          {showCheckIcon && <CheckIcon aria-hidden className="size-3" />}
          <span>{submitLabel}</span>
        </SapButton>
      </div>
    </div>
  );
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
          <span className="font-mono text-2xs text-muted-foreground tabular-nums">{`Строка ${draft.line}`}</span>
          <span className="text-2xs text-muted-foreground">Будет отправлен при отправке ревью</span>
        </div>
        {!editing && (
          <div className="flex shrink-0 items-center gap-0.5">
            {onUpdate && (
              <SapIconButton
                aria-label="Редактировать черновик комментария"
                data-slot="sap-pr-draft-edit"
                icon={PencilIcon}
                label="Редактировать черновик"
                onClick={() => setEditing(true)}
                size="icon-sm"
              />
            )}
            {onRemove && (
              <SapIconButton
                aria-label="Удалить черновик комментария"
                data-slot="sap-pr-draft-delete"
                icon={Trash2Icon}
                label="Удалить черновик"
                onClick={() => onRemove(draft.id)}
                size="icon-sm"
              />
            )}
          </div>
        )}
      </div>
      {editing ? (
        <InlineEditor
          ariaLabel="Редактировать черновик комментария"
          initialValue={draft.body}
          inputSlot="sap-pr-draft-edit-input"
          onCancel={() => setEditing(false)}
          onSave={(body) => {
            onUpdate?.({ id: draft.id, body });
            setEditing(false);
          }}
          showCheckIcon
          submitLabel="Сохранить"
          submitSlot="sap-pr-draft-edit-save"
        />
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
      {thread.comments.map((c) => {
        const time = formatSapPrTime(c.createdAt);
        const isEditing = editingId === c.id;
        return (
          <div className="flex min-w-0 flex-col gap-1" key={c.id}>
            <div className="flex min-w-0 items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                <span className="font-semibold text-2xs text-foreground">
                  {resolvePrReviewerLabel(c)}
                </span>
                {time && (
                  <span className="font-mono text-2xs text-muted-foreground tabular-nums">
                    {time}
                  </span>
                )}
                <span className="font-mono text-2xs text-muted-foreground tabular-nums">{`Строка ${lineNumber}`}</span>
              </div>
              {!isEditing && (
                <div className="flex shrink-0 items-center gap-0.5">
                  {onUpdateComment && (
                    <SapIconButton
                      aria-label="Редактировать комментарий"
                      icon={PencilIcon}
                      label="Редактировать комментарий"
                      onClick={() => setEditingId(c.id)}
                      size="icon-sm"
                    />
                  )}
                  {onDeleteComment && (
                    <SapIconButton
                      aria-label="Удалить комментарий"
                      icon={Trash2Icon}
                      label="Удалить комментарий"
                      onClick={() => void onDeleteComment({ threadId: thread.id, commentId: c.id })}
                      size="icon-sm"
                    />
                  )}
                </div>
              )}
            </div>
            {isEditing ? (
              <InlineEditor
                ariaLabel="Редактировать комментарий PR"
                initialValue={c.body}
                onCancel={() => setEditingId(null)}
                onSave={(body) => {
                  void onUpdateComment?.({ threadId: thread.id, commentId: c.id, body });
                  setEditingId(null);
                }}
                showCheckIcon
                submitLabel="Сохранить"
              />
            ) : (
              <SapMarkdown
                className="min-w-0 text-xs leading-relaxed"
                data-slot="sap-pr-inline-comment-body"
                text={c.body}
              />
            )}
          </div>
        );
      })}
      {onReply && (
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 border-t border-border/50 pt-1.5">
          <input
            aria-label="Ответить в PR"
            className="h-7 min-w-[140px] flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            data-slot="sap-pr-inline-reply-input"
            onChange={(e) => setReplyText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                void replyAction.run();
              }
            }}
            placeholder="Ответить в PR..."
            type="text"
            value={replyText}
          />
          <SapButton
            data-slot="sap-pr-inline-reply-submit"
            disabled={!replyText.trim()}
            onClick={() => void replyAction.run()}
            pending={replyAction.pending}
            pendingLabel="Отправка…"
            size="xs"
            variant="outline"
          >
            Ответить
          </SapButton>
          {onResolve && (
            <SapButton
              onClick={() => void onResolve({ threadId: thread.id, resolved: !resolved })}
              size="xs"
              variant="ghost"
            >
              {resolved ? "Открыть снова" : "Закрыть"}
            </SapButton>
          )}
        </div>
      )}
    </div>
  );
}
