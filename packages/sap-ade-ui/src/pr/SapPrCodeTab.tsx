import type { DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions, type FileDiffProps } from "@pierre/diffs/react";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
  Columns2Icon,
  FlaskConicalOffIcon,
  ListTreeIcon,
  MessageSquarePlusIcon,
  MoreHorizontalIcon,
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
import { SapAlert } from "../core/ui/SapAlert";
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
import { normalizeAbapUnitResult } from "../inspector/abapUnitModel";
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

type Opt<T> = { readonly [K in keyof T]?: T[K] | undefined };
type InlineInput = {
  readonly path: string;
  readonly line: number;
  readonly side: "LEFT" | "RIGHT";
  readonly body: string;
};
export interface SapPrCodeJumpTarget {
  readonly path?: string | undefined;
  readonly objectName?: string | undefined;
  readonly line: number;
  readonly nonce: number;
}
export interface SapPrCodeTabProps extends Opt<{
  loading: boolean;
  error: string | null;
  commitOid: string | null;
  commits: readonly SapPrCommit[];
  onSelectCommitOid: (oid: string | null) => void;
  onClearCommitFilter: () => void;
  onRetryDiff: () => Promise<void> | void;
  diffScopeKey: string;
  onLoadDiffFileContents: SapPrLoadDiffFileContents;
  pendingReviewComments: readonly SapPrReviewDraftComment[];
  onAddReviewDraft: (input: InlineInput) => void;
  onUpdateReviewDraft: (input: { readonly id: string; readonly body: string }) => void;
  onRemoveReviewDraft: (id: string) => void;
  atcLoading: boolean;
  atcError: string | null;
  onRetryAtc: () => Promise<void> | void;
  onDismissAtcError: () => void;
  showCleanRunBanner: boolean;
  onDismissCleanRunBanner: () => void;
  outlineNodesByPath: Readonly<Record<string, readonly AbapMethodOutlineNode[]>>;
  jumpTarget: SapPrCodeJumpTarget | null;
  onSelectUnitMethod: (badge: MethodUnitBadgeSummary) => void;
  onFixAtcWithAgent: (finding: MappedDiffAtcFinding) => Promise<void> | void;
  onReplyThread: (input: {
    readonly threadId: string;
    readonly body: string;
  }) => Promise<void> | void;
  onResolveThread: (input: {
    readonly threadId: string;
    readonly resolved: boolean;
  }) => Promise<void> | void;
  onCreateInlineComment: (input: InlineInput) => Promise<void> | void;
  onUpdateInlineComment: (input: {
    readonly threadId: string;
    readonly commentId: string;
    readonly body: string;
  }) => Promise<void> | void;
  onDeleteInlineComment: (input: {
    readonly threadId: string;
    readonly commentId: string;
  }) => Promise<void> | void;
  FileDiffComponent: typeof FileDiff;
  hideTestFiles: boolean;
  onHideTestFilesChange: (hidden: boolean) => void;
  collapsedPaths: Readonly<Record<string, boolean>>;
  onCollapsedPathsChange: (next: Readonly<Record<string, boolean>>) => void;
  className: string;
}> {
  readonly patch: string;
  readonly reviewThreads: readonly SapPrThread[];
  readonly atcResult: SapAtcCheckResult | null;
  readonly unitResult: SapUnitRunResult | null;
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
export const normalizeSapDiffFileKey = (path: string) =>
  path.trim().replaceAll("\\", "/").toLowerCase();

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
  let [additions, deletions] = [0, 0];
  for (const h of f.hunks)
    for (const p of h.hunkContent)
      if (p.type === "change") {
        additions += p.additions;
        deletions += p.deletions;
      }
  return { additions, deletions };
};

export function SapPrCodeTab(p: SapPrCodeTabProps) {
  const {
    patch,
    loading = false,
    pendingReviewComments = EMPTY_SAP_PR_REVIEW_DRAFTS,
    FileDiffComponent = FileDiff,
  } = p;
  const host = useSapHost();
  const diffThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );
  const showSkeleton = useDelayedLoading(loading, { delayMs: 120, minVisibleMs: 250 });

  const [internalHideTests, setInternalHideTests] = useState(false);
  const hideTestFiles = p.hideTestFiles ?? internalHideTests;
  const setHideTestFiles = (next: boolean | ((v: boolean) => boolean)) => {
    const val = typeof next === "function" ? next(hideTestFiles) : next;
    if (p.hideTestFiles === undefined) setInternalHideTests(val);
    p.onHideTestFilesChange?.(val);
  };

  const [internalCollapsed, setInternalCollapsed] = useState<Readonly<Record<string, boolean>>>({});
  const collapsedPaths = p.collapsedPaths ?? internalCollapsed;
  const setCollapsedPaths = useCallback(
    (
      updater:
        | Readonly<Record<string, boolean>>
        | ((prev: Readonly<Record<string, boolean>>) => Readonly<Record<string, boolean>>),
    ) => {
      const next = typeof updater === "function" ? updater(collapsedPaths) : updater;
      if (p.collapsedPaths === undefined) setInternalCollapsed(next);
      p.onCollapsedPathsChange?.(next);
    },
    [collapsedPaths, p],
  );

  const [layout, setLayout] = useState<"unified" | "split">("unified");
  const [objectListOpen, setObjectListOpen] = useState(true);
  const [narrowNavOpen, setNarrowNavOpen] = useState(false);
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
  const expandScopeKey = `${p.diffScopeKey ?? "sap-pr"}:${p.commitOid ?? "all"}:${patch.length}`;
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
    if (!p.jumpTarget || !files.length) return -1;
    const entries = files.map((f) => ({ path: filePath(f) }));
    if (p.jumpTarget.path) {
      const idx = entries.findIndex(
        (e) => e.path.toLowerCase() === p.jumpTarget!.path!.toLowerCase(),
      );
      if (idx >= 0) return idx;
    }
    return findDiffFileIndexForUnitTarget(entries, p.jumpTarget.objectName);
  }, [files, p.jumpTarget]);

  const jumpFileKey =
    jumpFileIndex >= 0 && files[jumpFileIndex]
      ? normalizeSapDiffFileKey(filePath(files[jumpFileIndex]!))
      : null;

  const isFileCollapsed = useCallback(
    (fileKey: string) =>
      Boolean(collapsedPaths[fileKey]) && !(p.jumpTarget && jumpFileKey === fileKey),
    [collapsedPaths, jumpFileKey, p.jumpTarget],
  );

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
        .map((file, fileIndex) => ({
          file,
          fileIndex,
          path: filePath(file),
          fileKey: normalizeSapDiffFileKey(filePath(file)),
        }))
        .filter((e) => !effectiveHideTests || !isSapTestClassPath(e.path)),
    [effectiveHideTests, files],
  );

  const anyExpanded = visibleFiles.some((e) => !isFileCollapsed(e.fileKey));
  const toggleAllCollapsed = () => {
    const nextCollapsed = anyExpanded;
    setCollapsedPaths((prev) => {
      const next = { ...prev };
      for (const e of visibleFiles) next[e.fileKey] = nextCollapsed;
      return next;
    });
  };
  const toggleFileCollapsed = (fileKey: string) =>
    setCollapsedPaths((prev) => ({ ...prev, [fileKey]: !prev[fileKey] }));

  const atcMap = useMemo(
    () =>
      mapAtcFindingsToDiffFiles({
        files: files.map((f) => ({ path: filePath(f) })),
        findings: p.atcResult?.findings ?? [],
        declaredSummary: p.atcResult?.summary ?? null,
      }),
    [p.atcResult, files],
  );
  const normalizedUnit = useMemo(
    () => (p.unitResult ? normalizeAbapUnitResult(p.unitResult) : null),
    [p.unitResult],
  );
  const methodBadgesByFile = useMemo(() => {
    const out = new Map<number, ReadonlyMap<number, MethodUnitBadgeSummary>>();
    if (!normalizedUnit?.allMethods.length) return out;
    files.forEach((file, idx) => {
      const path = filePath(file);
      if (isSapTestClassPath(path)) return;
      void hydratedPaths.has(path);
      const matched = matchUnitTestsToMethods({
        anchors: extractAbapMethodAnchors({
          fileDiff: file,
          outlineNodes: p.outlineNodesByPath?.[path],
        }),
        unitResult: normalizedUnit,
      });
      if (matched.badgesByLine.size > 0) out.set(idx, matched.badgesByLine);
    });
    return out;
  }, [files, hydratedPaths, normalizedUnit, p.outlineNodesByPath]);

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
    (f: MappedDiffAtcFinding) => {
      const idx = atcMap.orderedFindings.findIndex((i) => i.key === f.key);
      if (idx >= 0) setActiveAtcIndex(idx);
    },
    [atcMap.orderedFindings],
  );

  const applyOverlay = useCallback(
    (section: Element, fileIndex: number) => {
      const isJump = Boolean(p.jumpTarget && jumpFileIndex === fileIndex);
      const didScroll = applyDiffDiagnosticsOverlay({
        section,
        atcMarkers: atcMap.markersByFileIndex.get(fileIndex),
        activeAtcFindingKey: activeAtc?.key ?? null,
        methodBadges: methodBadgesByFile.get(fileIndex),
        highlightLine: isJump ? p.jumpTarget?.line : null,
        scrollToHighlight:
          isJump && p.jumpTarget != null && lastJumpNonceRef.current !== p.jumpTarget.nonce,
        onSelectAtcFinding: handleSelectAtc,
        onSelectUnitMethod: p.onSelectUnitMethod,
      });
      if (didScroll && p.jumpTarget) lastJumpNonceRef.current = p.jumpTarget.nonce;
    },
    [
      activeAtc?.key,
      atcMap.markersByFileIndex,
      handleSelectAtc,
      jumpFileIndex,
      methodBadgesByFile,
      p.jumpTarget,
      p.onSelectUnitMethod,
    ],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies ATC markers and ABAP Unit badges inside @pierre/diffs shadow DOM
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    for (const e of visibleFiles) {
      if (isFileCollapsed(e.fileKey)) continue;
      const sec = el.querySelector(`#sap-pr-diff-file-${e.fileIndex}`);
      if (sec) applyOverlay(sec, e.fileIndex);
    }
  }, [applyOverlay, isFileCollapsed, visibleFiles]);

  const canCommentInline = Boolean(p.onAddReviewDraft || p.onCreateInlineComment);
  const loadDiffFiles = useMemo(() => {
    if (!p.onLoadDiffFileContents) return undefined;
    const base = createSapDiffFileContentsLoader(p.onLoadDiffFileContents, {
      commitOid: p.commitOid,
      cacheKey: expandScopeKey,
    });
    return expandFailures.wrapLoader(expandScopeKey, base, {
      fallbackMessage: "Не удалось загрузить содержимое файла.",
      onFailure: (description) =>
        host.toast.add({ type: "error", title: "Не удалось раскрыть контекст файла", description }),
    });
  }, [expandFailures, expandScopeKey, host.toast, p.commitOid, p.onLoadDiffFileContents]);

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
      p.commits?.length
        ? [
            { value: "__all__", label: "Весь PR" },
            ...p.commits.map((c) => ({
              value: c.oid,
              label: `${c.oid.slice(0, 7)} ${resolveCommitTitle(c)}`,
            })),
          ]
        : [],
    [p.commits],
  );

  const jumpToFile = (fileIndex: number, fileKey: string) => {
    setActiveFileIndex(fileIndex);
    setNarrowNavOpen(false);
    if (collapsedPaths[fileKey]) {
      setCollapsedPaths((prev) => ({ ...prev, [fileKey]: false }));
    }
    containerRef.current
      ?.querySelector(`#sap-pr-diff-file-${fileIndex}`)
      ?.scrollIntoView?.({ behavior: "smooth", block: "start" });
  };

  const renderObjectListItems = () => (
    <ul className="flex min-w-0 flex-col divide-y divide-border/50" role="list">
      {visibleFiles.map(({ file, fileIndex, path, fileKey }) => {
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
              onClick={() => jumpToFile(fileIndex, fileKey)}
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
  );

  const HostPopover = host.controls.Popover;
  const overflowItems = [
    ...(testFileCount > 0
      ? [
          {
            id: "toggle-tests",
            label: formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount),
            icon: <FlaskConicalOffIcon aria-hidden className="size-3.5" />,
            onSelect: () => setHideTestFiles((v) => !v),
          },
        ]
      : []),
    {
      id: "toggle-layout",
      label: layout === "unified" ? "Показать рядом" : "Показать единым потоком",
      icon:
        layout === "unified" ? (
          <Columns2Icon aria-hidden className="size-3.5" />
        ) : (
          <Rows3Icon aria-hidden className="size-3.5" />
        ),
      onSelect: () => setLayout((v) => (v === "unified" ? "split" : "unified")),
    },
  ];

  return (
    <div
      className={cn(
        "flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground",
        p.className,
      )}
      data-slot="sap-pr-code-tab"
    >
      <div
        className="flex h-8 min-w-0 shrink-0 flex-nowrap items-center justify-between gap-1.5 overflow-hidden border-b border-border/60 px-2.5"
        data-slot="sap-pr-code-toolbar"
      >
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-1.5 overflow-hidden">
          {visibleFiles.length > 0 && (
            <>
              <SapIconButton
                aria-label={objectListOpen ? "Скрыть список объектов" : "Показать список объектов"}
                aria-pressed={objectListOpen}
                className="hidden shrink-0 @[760px]/pr-workspace:inline-flex"
                data-slot="sap-pr-object-list-toggle"
                icon={ListTreeIcon}
                label={objectListOpen ? "Скрыть список объектов" : "Показать список объектов"}
                onClick={() => setObjectListOpen((v) => !v)}
                size="icon-xs"
                variant={objectListOpen ? "secondary" : "ghost"}
              />
              {HostPopover && (
                <div className="inline-flex shrink-0 @[760px]/pr-workspace:hidden">
                  <HostPopover
                    align="start"
                    data-slot="sap-pr-object-list-popover"
                    onOpenChange={setNarrowNavOpen}
                    open={narrowNavOpen}
                    side="bottom"
                    trigger={
                      <SapIconButton
                        aria-label="Список объектов"
                        data-slot="sap-pr-object-list-popover-trigger"
                        icon={ListTreeIcon}
                        label="Список объектов"
                        size="icon-xs"
                        variant={narrowNavOpen ? "secondary" : "ghost"}
                      />
                    }
                    width="md"
                  >
                    <div className="max-h-72 overflow-y-auto">{renderObjectListItems()}</div>
                  </HostPopover>
                </div>
              )}
            </>
          )}

          {commitOptions.length > 0 && p.onSelectCommitOid ? (
            <div className="min-w-0 max-w-[140px] shrink @[520px]/pr-workspace:max-w-[220px]">
              <host.controls.Select
                aria-label="Фильтр по коммиту"
                className="w-full"
                data-slot="sap-pr-commit-select"
                onValueChange={(v) => {
                  if (v === "__all__") {
                    p.onClearCommitFilter?.();
                    p.onSelectCommitOid!(null);
                  } else p.onSelectCommitOid!(v);
                }}
                options={commitOptions}
                size="compact"
                value={p.commitOid ?? "__all__"}
              />
            </div>
          ) : p.commitOid ? (
            <div className="inline-flex min-w-0 shrink items-center gap-1 overflow-hidden rounded-md border border-border/60 bg-muted/40 px-2 py-0.5 font-mono text-2xs text-muted-foreground">
              <span className="truncate">{p.commitOid.slice(0, 7)}</span>
              {p.onClearCommitFilter && (
                <button
                  aria-label="Показать весь дифф PR"
                  className="shrink-0 cursor-pointer whitespace-nowrap text-foreground hover:underline"
                  onClick={p.onClearCommitFilter}
                  type="button"
                >
                  Весь PR
                </button>
              )}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 flex-nowrap items-center gap-1">
          {visibleFiles.length > 0 && (
            <SapButton
              data-slot="sap-pr-diff-toggle-all"
              onClick={toggleAllCollapsed}
              size="micro"
              variant="ghost"
            >
              {anyExpanded ? (
                <ChevronsDownUpIcon aria-hidden className="size-3 shrink-0" />
              ) : (
                <ChevronsUpDownIcon aria-hidden className="size-3 shrink-0" />
              )}
              <span>{anyExpanded ? "Свернуть все" : "Развернуть все"}</span>
            </SapButton>
          )}
          {testFileCount > 0 && (
            <SapTooltip
              label={formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount)}
            >
              <SapButton
                aria-label={formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount)}
                aria-pressed={effectiveHideTests}
                className="hidden @[560px]/pr-workspace:inline-flex"
                data-slot="sap-pr-test-classes-toggle"
                onClick={() => setHideTestFiles((v) => !v)}
                size="micro"
                variant={effectiveHideTests ? "secondary" : "ghost"}
              >
                <FlaskConicalOffIcon aria-hidden className="size-3 shrink-0" />
                <span>{formatSapPrTestClassesToggleLabel(effectiveHideTests, testFileCount)}</span>
              </SapButton>
            </SapTooltip>
          )}
          <SapIconButton
            aria-label={layout === "unified" ? "Показать рядом" : "Показать единым потоком"}
            className="hidden shrink-0 @[560px]/pr-workspace:inline-flex"
            icon={layout === "unified" ? Columns2Icon : Rows3Icon}
            label={layout === "unified" ? "Показать рядом" : "Показать единым потоком"}
            onClick={() => setLayout((v) => (v === "unified" ? "split" : "unified"))}
            size="icon-xs"
          />
          {overflowItems.length > 0 && (
            <div className="inline-flex @[560px]/pr-workspace:hidden">
              <host.controls.DropdownMenu
                align="end"
                data-slot="sap-pr-code-overflow"
                items={overflowItems}
                side="bottom"
                trigger={
                  <SapIconButton
                    aria-label="Настройки просмотра кода"
                    icon={MoreHorizontalIcon}
                    label="Настройки просмотра кода"
                    size="icon-xs"
                  />
                }
              />
            </div>
          )}
        </div>
      </div>

      {p.atcError && (
        <div className="px-3 pt-2" data-slot="sap-pr-atc-error">
          <SapAlert
            action={
              p.onRetryAtc ? (
                <SapButton
                  data-slot="sap-pr-atc-retry"
                  onClick={() => void p.onRetryAtc!()}
                  size="xs"
                  variant="outline"
                >
                  <RefreshCwIcon aria-hidden className="size-3" />
                  <span>Повторить ATC</span>
                </SapButton>
              ) : undefined
            }
            onDismiss={p.onDismissAtcError}
            size="compact"
            title="Не удалось выполнить проверку ATC"
            tone="danger"
          >
            <span className="break-words">{p.atcError}</span>
          </SapAlert>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1">
        {objectListOpen && visibleFiles.length > 0 && (
          <aside
            aria-label="Список ABAP-объектов"
            className="hidden w-[260px] shrink-0 flex-col overflow-y-auto border-border/60 border-r bg-background @[760px]/pr-workspace:flex"
            data-slot="sap-pr-object-list-panel"
          >
            <div className="flex h-7 shrink-0 items-center justify-between border-border/60 border-b px-2.5 text-2xs font-medium text-muted-foreground">
              <span>Объекты</span>
              <span className="font-mono tabular-nums">{visibleFiles.length}</span>
            </div>
            {renderObjectListItems()}
          </aside>
        )}

        <div
          className="flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2"
          data-slot="sap-pr-code-scroll"
          ref={containerRef}
        >
          {showSkeleton && files.length === 0 && <SapDiffSkeleton />}
          {p.error && (
            <SapAlert
              action={
                p.onRetryDiff ? (
                  <SapButton onClick={() => void p.onRetryDiff!()} size="xs" variant="outline">
                    <RefreshCwIcon aria-hidden className="size-3" />
                    <span>Повторить</span>
                  </SapButton>
                ) : undefined
              }
              size="compact"
              title="Не удалось загрузить дифф"
              tone="danger"
            >
              <span className="break-words">{p.error}</span>
            </SapAlert>
          )}
          {!loading && !p.error && files.length === 0 && (
            <SapEmptyState
              description="Изменения кода появятся здесь после первого коммита."
              title="Изменений пока нет"
            />
          )}
          {!loading &&
            !p.error &&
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

          {visibleFiles.map(({ file, fileIndex, path, fileKey }) => {
            const parsed = parseSapDiffObjectLabel(path, file.prevName);
            const counts = fileCounts(file);
            const pathLower = path.toLowerCase();
            const isCollapsed = isFileCollapsed(fileKey);
            const fileThreads = p.reviewThreads.filter((t) => t.path.toLowerCase() === pathLower);
            const fileDrafts = pendingReviewComments.filter(
              (d) => d.path.toLowerCase() === pathLower,
            );
            const fileDraft =
              draftAnchor && draftAnchor.path.toLowerCase() === pathLower ? draftAnchor : null;
            const annotations = buildAnnotations(fileThreads, fileDrafts, fileDraft);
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
                  setHydratedPaths((prev) => (prev.has(path) ? prev : new Set(prev).add(path)));
                }
                const sec = hostNode?.closest?.(`#sap-pr-diff-file-${fileIndex}`);
                if (sec) applyOverlay(sec, fileIndex);
              },
            };

            return (
              <section
                className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-code"
                data-collapsed={isCollapsed ? "true" : "false"}
                data-file-path={path}
                data-slot="sap-pr-diff-file"
                id={`sap-pr-diff-file-${fileIndex}`}
                key={`${fileKey}:${fileIndex}`}
              >
                <div
                  className={cn(
                    "flex min-w-0 items-center justify-between gap-2 bg-card/60 px-2.5 py-1.5",
                    !isCollapsed && "border-b border-border/60",
                  )}
                >
                  <button
                    aria-expanded={!isCollapsed}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    data-slot="sap-pr-diff-object-toggle"
                    onClick={() => toggleFileCollapsed(fileKey)}
                    type="button"
                  >
                    {isCollapsed ? (
                      <ChevronRightIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    ) : (
                      <ChevronDownIcon
                        aria-hidden
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    )}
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
                    {isCollapsed && fileDrafts.length + fileThreads.length > 0 && (
                      <span className="shrink-0 rounded-sm bg-warning-surface px-1 font-mono text-3xs text-warning-foreground tabular-nums">
                        {fileDrafts.length + fileThreads.length}
                      </span>
                    )}
                  </button>
                  <div className="flex shrink-0 items-center gap-2">
                    {(counts.additions > 0 || counts.deletions > 0) && (
                      <span className="inline-flex shrink-0 items-center gap-1 font-mono text-2xs tabular-nums">
                        {counts.additions > 0 && (
                          <span className="text-[var(--color-diff-addition-foreground)]">{`+${counts.additions}`}</span>
                        )}
                        {counts.deletions > 0 && (
                          <span className="text-[var(--color-diff-deletion-foreground)]">{`−${counts.deletions}`}</span>
                        )}
                      </span>
                    )}
                    {canCommentInline && (
                      <SapIconButton
                        aria-label={`Добавить комментарий к ${path}`}
                        data-slot="sap-pr-add-file-comment"
                        icon={MessageSquarePlusIcon}
                        label="Добавить комментарий к строке"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (isCollapsed) toggleFileCollapsed(fileKey);
                          setDraftAnchor({
                            path,
                            line: file.hunks[0]?.additionStart ?? 1,
                            side: "RIGHT",
                          });
                        }}
                        size="icon-xs"
                      />
                    )}
                  </div>
                </div>
                {!isCollapsed && (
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
                            onDeleteComment={p.onDeleteInlineComment}
                            onReply={p.onReplyThread}
                            onResolve={p.onResolveThread}
                            onUpdateComment={p.onUpdateInlineComment}
                            thread={t}
                          />
                        ))}
                        {ann.metadata.pendingDrafts.map((d) => (
                          <PrPendingDraftCard
                            draft={d}
                            key={d.id}
                            onRemove={p.onRemoveReviewDraft}
                            onUpdate={p.onUpdateReviewDraft}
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
                                if (p.onAddReviewDraft) p.onAddReviewDraft({ ...fileDraft, body });
                                else if (p.onCreateInlineComment)
                                  await p.onCreateInlineComment({ ...fileDraft, body });
                                setDraftAnchor(null);
                              }}
                              placeholder={`Комментарий к строке ${fileDraft.line}...`}
                              submitLabel={p.onAddReviewDraft ? "Добавить в ревью" : "Добавить"}
                              submitSlot="sap-pr-inline-composer-submit"
                            />
                          </div>
                        )}
                      </div>
                    )}
                  />
                )}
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
          onFixWithAgent={p.onFixAtcWithAgent}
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
  for (const t of threads)
    upsert(
      t.side?.toUpperCase() === "LEFT" ? "deletions" : "additions",
      typeof t.line === "number" && t.line > 0 ? t.line : 1,
      (m) => ({ ...m, threads: [...m.threads, t] }),
    );
  for (const d of pendingDrafts)
    upsert(d.side === "LEFT" ? "deletions" : "additions", d.line > 0 ? d.line : 1, (m) => ({
      ...m,
      pendingDrafts: [...m.pendingDrafts, d],
    }));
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
    if (body) await onSave(body);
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
