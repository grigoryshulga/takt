import type { DiffLineAnnotation, FileDiffMetadata, SelectedLineRange } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions, type FileDiffProps } from "@pierre/diffs/react";
import { CheckIcon, PencilIcon, Trash2Icon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AbaplintClient } from "../abaplint/abaplintClient";
import type { AbaplintVirtualFile } from "../abaplint/abaplintTypes";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
import { SapButton, SapIconButton } from "../core/ui/SapButton";
import { cn } from "../core/ui/cn";
import { AbapOutlineHeader } from "../navigation/AbapBreadcrumbsBar";
import { isOutlineObjectType } from "../navigation/useAbapOutline";
import { SapCodeNavigationTooltip } from "../navigation/SapCodeNavigationTooltip";
import {
  PIERRE_CODE_NAV_UNSAFE_CSS,
  highlightLineInPierreContainer,
  usePierreCodeNavigation,
  type PierreNavigableFileContext,
} from "../navigation/usePierreCodeNavigation";
import {
  buildDiffCommentAnchor,
  formatDiffCommentLineLabel,
  type SapDiffCommentAnchor,
  type SapDiffCommentDraft,
} from "./diffComments";
import {
  applyDiffSearchHighlights,
  clearDiffSearchHighlights,
  scrollToDiffHunk,
  type DiffHunkTarget,
  type DiffSearchMatch,
} from "./diffNavigation";

const diffUnsafeCss = `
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
::highlight(sap-diff-find) {
  background-color: var(--app-theme-search-match-background, color-mix(in srgb, #facc15 45%, transparent));
  color: var(--app-theme-search-match-foreground, inherit);
}
::highlight(sap-diff-find-current) {
  background-color: var(--app-theme-search-match-active-background, #f59e0b);
  color: var(--app-theme-search-match-active-foreground, #111827);
}
[data-sap-find-match] {
  box-shadow: inset 2px 0 0 var(--app-theme-search-match-active-background, #eab308);
}
[data-sap-find-current] {
  box-shadow: inset 3px 0 0 var(--app-theme-search-match-active-background, #f59e0b);
  background-color: color-mix(in srgb, var(--app-theme-search-match-active-background, #f59e0b) 18%, transparent);
}
[data-sap-active-hunk] {
  box-shadow: inset 3px 0 0 var(--ring, #69b1ff);
}
${PIERRE_CODE_NAV_UNSAFE_CSS}
`;

export interface SapDiffAnnotationMetadata {
  readonly comments: readonly SapDiffCommentDraft[];
  readonly hasDraft: boolean;
}

type BaseDiffOptions = Omit<
  FileDiffOptions<SapDiffAnnotationMetadata, undefined>,
  | "expandUnchanged"
  | "hunkSeparators"
  | "onPostRender"
  | "enableLineSelection"
  | "enableGutterUtility"
  | "onGutterUtilityClick"
  | "onLineSelectionEnd"
>;

export function canExpandDiffFile(fileDiff: FileDiffMetadata): boolean {
  return !fileDiff.isPartial;
}

export function buildDiffFileOptions(input: {
  readonly baseOptions: BaseDiffOptions;
  readonly canExpandFile: boolean;
  readonly expandContext: boolean;
  readonly path: string;
  readonly onRenderedPath: (path: string, node?: HTMLElement | null) => void;
  readonly enableComments?: boolean | undefined;
  readonly onSelectRange?: ((range: SelectedLineRange | null) => void) | undefined;
}): FileDiffOptions<SapDiffAnnotationMetadata, undefined> {
  const onSelectRange = input.enableComments ? input.onSelectRange : undefined;
  return {
    ...input.baseOptions,
    expandUnchanged: input.canExpandFile && input.expandContext,
    hunkSeparators: input.canExpandFile ? "line-info-basic" : "simple",
    ...(onSelectRange
      ? {
          enableLineSelection: true,
          enableGutterUtility: true,
          onGutterUtilityClick: onSelectRange,
          onLineSelectionEnd: onSelectRange,
        }
      : {}),
    onPostRender: (node, _instance, phase) => {
      if (phase !== "unmount") input.onRenderedPath(input.path, node as HTMLElement | null);
    },
  };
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

export interface DiffRenderTracker {
  readonly complete: boolean;
  readonly renderedPaths: ReadonlySet<string>;
  add(path: string): boolean;
}

export function createDiffRenderTracker(requiredPaths: readonly string[]): DiffRenderTracker {
  const required = new Set(requiredPaths);
  const rendered = new Set<string>();
  let complete = required.size === 0;
  return {
    add(path: string): boolean {
      if (complete) return false;
      rendered.add(path);
      if ([...required].every((item) => rendered.has(item))) {
        complete = true;
        return true;
      }
      return false;
    },
    get complete() {
      return complete;
    },
    get renderedPaths() {
      return rendered;
    },
  };
}

export interface SapDiffCodeFileEntry {
  readonly path: string;
  readonly fileDiff: FileDiffMetadata;
  readonly object?: { readonly type: string; readonly name: string } | undefined;
  readonly block?: string | undefined;
}

export interface SapDiffCodeViewProps {
  readonly files: readonly SapDiffCodeFileEntry[];
  readonly requiredPaths: readonly string[];
  readonly hiddenPaths: ReadonlySet<string>;
  readonly reviewDetails?: string | undefined;
  readonly layout: "split" | "unified";
  readonly wrap: boolean;
  readonly lineNumbers: boolean;
  readonly expandContext: boolean;
  readonly query?: string | undefined;
  readonly searchMatches?: readonly DiffSearchMatch[] | undefined;
  readonly activeMatchIndex?: number | undefined;
  readonly activeHunkTarget?: DiffHunkTarget | null | undefined;
  readonly hunkNavNonce?: number | undefined;
  readonly enableComments?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly comments?: readonly SapDiffCommentDraft[] | undefined;
  readonly activeDraftAnchor?: SapDiffCommentAnchor | null | undefined;
  readonly onStartComment?: ((anchor: SapDiffCommentAnchor) => void) | undefined;
  readonly onCancelDraft?: (() => void) | undefined;
  readonly onSaveComment?: ((anchor: SapDiffCommentAnchor, text: string) => void) | undefined;
  readonly onUpdateComment?: ((id: string, text: string) => void) | undefined;
  readonly onDeleteComment?: ((id: string) => void) | undefined;
  readonly onRendered: () => void;
  readonly workspaceId?: string | undefined;
  readonly client?: SapApiClient | undefined;
  readonly nav?: SapLaneNavigation | undefined;
  readonly abaplintClient?: AbaplintClient | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly originTitle?: string | undefined;
  readonly className?: string | undefined;
  readonly FileDiffComponent?: typeof FileDiff | undefined;
}

function InlineDiffCommentCard(props: {
  readonly comment: SapDiffCommentDraft;
  readonly onUpdate?: ((id: string, text: string) => void) | undefined;
  readonly onDelete?: ((id: string) => void) | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [draftText, setDraftText] = useState(props.comment.text);

  const commitEdit = () => {
    const trimmed = draftText.trim();
    if (!trimmed) return;
    props.onUpdate?.(props.comment.id, trimmed);
    setEditing(false);
  };

  return (
    <div
      className="my-1 flex flex-col gap-1.5 rounded-md border border-border/70 bg-card px-2.5 py-2 font-sans text-xs text-foreground shadow-xs"
      data-comment-id={props.comment.id}
      data-slot="sap-diff-comment-card"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-mono text-3xs text-muted-foreground">
          {`${props.comment.path}:${formatDiffCommentLineLabel(props.comment)}`}
        </span>
        {!editing ? (
          <div className="flex shrink-0 items-center gap-0.5">
            {props.onUpdate ? (
              <SapIconButton
                icon={PencilIcon}
                label="Редактировать комментарий"
                onClick={() => {
                  setDraftText(props.comment.text);
                  setEditing(true);
                }}
                size="icon-sm"
              />
            ) : null}
            {props.onDelete ? (
              <SapIconButton
                icon={Trash2Icon}
                label="Удалить комментарий"
                onClick={() => props.onDelete?.(props.comment.id)}
                size="icon-sm"
              />
            ) : null}
          </div>
        ) : null}
      </div>

      {editing ? (
        <div className="flex flex-col gap-1.5">
          <textarea
            aria-label="Редактировать текст комментария"
            className="min-h-14 w-full resize-y rounded-md border border-input bg-background px-2 py-1.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onChange={(event) => setDraftText(event.currentTarget.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                event.preventDefault();
                commitEdit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                setEditing(false);
              }
            }}
            value={draftText}
          />
          <div className="flex items-center justify-end gap-1.5">
            <SapButton onClick={() => setEditing(false)} size="xs" variant="ghost">
              Отмена
            </SapButton>
            <SapButton
              disabled={draftText.trim().length === 0}
              onClick={commitEdit}
              size="xs"
              variant="default"
            >
              <CheckIcon aria-hidden className="size-3" />
              Сохранить
            </SapButton>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap break-words text-xs leading-relaxed">
          {props.comment.text}
        </p>
      )}
    </div>
  );
}

function InlineDiffCommentComposer(props: {
  readonly anchor: SapDiffCommentAnchor;
  readonly onSave: (anchor: SapDiffCommentAnchor, text: string) => void;
  readonly onCancel: () => void;
}) {
  const [text, setText] = useState("");

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    props.onSave(props.anchor, trimmed);
    setText("");
  };

  const linePlaceholder =
    props.anchor.endLineNumber !== undefined && props.anchor.endLineNumber > props.anchor.lineNumber
      ? `Комментарий к строкам ${props.anchor.lineNumber}–${props.anchor.endLineNumber}…`
      : `Комментарий к строке ${props.anchor.lineNumber}…`;

  return (
    <div
      className="my-1 flex flex-col gap-1.5 rounded-md border border-primary/35 bg-background px-2.5 py-2 font-sans text-xs text-foreground shadow-sm"
      data-slot="sap-diff-comment-form"
    >
      <textarea
        aria-label="Текст замечания по строке"
        autoFocus
        className="min-h-14 w-full resize-y rounded-md border border-input bg-card px-2 py-1.5 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
        onChange={(event) => setText(event.currentTarget.value)}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
            event.preventDefault();
            submit();
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            props.onCancel();
          }
        }}
        placeholder={linePlaceholder}
        value={text}
      />
      <div className="flex items-center justify-end gap-1.5">
        <SapButton onClick={props.onCancel} size="xs" variant="ghost">
          Отмена
        </SapButton>
        <SapButton disabled={text.trim().length === 0} onClick={submit} size="xs" variant="default">
          Добавить
        </SapButton>
      </div>
    </div>
  );
}

interface DiffRowProps {
  readonly baseOptions: BaseDiffOptions;
  readonly expandContext: boolean;
  readonly file: SapDiffCodeFileEntry;
  readonly hidden: boolean;
  readonly index: number;
  readonly enableComments: boolean;
  readonly comments: readonly SapDiffCommentDraft[];
  readonly activeDraftAnchor: SapDiffCommentAnchor | null;
  readonly onStartComment?: ((anchor: SapDiffCommentAnchor) => void) | undefined;
  readonly onCancelDraft?: (() => void) | undefined;
  readonly onSaveComment?: ((anchor: SapDiffCommentAnchor, text: string) => void) | undefined;
  readonly onUpdateComment?: ((id: string, text: string) => void) | undefined;
  readonly onDeleteComment?: ((id: string) => void) | undefined;
  readonly onRenderedPath: (path: string, node?: HTMLElement | null) => void;
  readonly FileDiffComponent: typeof FileDiff;
}

function DiffRow({
  baseOptions,
  expandContext,
  file,
  hidden,
  index,
  enableComments,
  comments,
  activeDraftAnchor,
  onStartComment,
  onCancelDraft,
  onSaveComment,
  onUpdateComment,
  onDeleteComment,
  onRenderedPath,
  FileDiffComponent,
}: DiffRowProps) {
  const canExpandFile = canExpandDiffFile(file.fileDiff);
  const fileDraft =
    enableComments && activeDraftAnchor?.path === file.path ? activeDraftAnchor : null;

  const handleSelectRange = useCallback(
    (range: SelectedLineRange | null) => {
      if (!enableComments || !range || !onStartComment) return;
      onStartComment(
        buildDiffCommentAnchor({
          path: file.path,
          fileDiff: file.fileDiff,
          range,
          objectType: file.object?.type,
          objectName: file.object?.name,
          methodOrPart: file.block,
        }),
      );
    },
    [
      enableComments,
      file.block,
      file.fileDiff,
      file.object?.name,
      file.object?.type,
      file.path,
      onStartComment,
    ],
  );

  const options = useMemo<FileDiffOptions<SapDiffAnnotationMetadata, undefined>>(
    () =>
      buildDiffFileOptions({
        baseOptions,
        canExpandFile,
        expandContext,
        onRenderedPath,
        path: file.path,
        enableComments,
        onSelectRange: enableComments ? handleSelectRange : undefined,
      }),
    [
      baseOptions,
      canExpandFile,
      enableComments,
      expandContext,
      file.path,
      handleSelectRange,
      onRenderedPath,
    ],
  );

  const lineAnnotations = useMemo<DiffLineAnnotation<SapDiffAnnotationMetadata>[]>(() => {
    const groups = new Map<string, DiffLineAnnotation<SapDiffAnnotationMetadata>>();
    const upsert = (
      side: "additions" | "deletions",
      lineNumber: number,
      update: (meta: SapDiffAnnotationMetadata) => SapDiffAnnotationMetadata,
    ) => {
      const key = `${side}:${lineNumber}`;
      const existing = groups.get(key) ?? {
        side,
        lineNumber,
        metadata: { comments: [], hasDraft: false },
      };
      groups.set(key, { ...existing, metadata: update(existing.metadata) });
    };

    for (const comment of comments) {
      if (comment.path !== file.path) continue;
      const side = comment.side === "old" ? "deletions" : "additions";
      const anchorLine = comment.endLineNumber ?? comment.lineNumber;
      upsert(side, anchorLine, (meta) => ({
        ...meta,
        comments: [...meta.comments, comment],
      }));
    }

    if (fileDraft) {
      const side = fileDraft.side === "old" ? "deletions" : "additions";
      const anchorLine = fileDraft.endLineNumber ?? fileDraft.lineNumber;
      upsert(side, anchorLine, (meta) => ({ ...meta, hasDraft: true }));
    }

    return [...groups.values()];
  }, [comments, file.path, fileDraft]);

  const selectedLines: SelectedLineRange | null = fileDraft
    ? {
        start: fileDraft.lineNumber,
        end: fileDraft.endLineNumber ?? fileDraft.lineNumber,
        side: fileDraft.side === "old" ? "deletions" : "additions",
        endSide: fileDraft.side === "old" ? "deletions" : "additions",
      }
    : null;

  const TypedFileDiff = FileDiffComponent as (
    props: FileDiffProps<SapDiffAnnotationMetadata, undefined>,
  ) => ReturnType<typeof FileDiff>;

  return (
    <section
      className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-code"
      hidden={hidden}
      id={`sap-diff-file-${index}`}
    >
      <TypedFileDiff
        fileDiff={file.fileDiff}
        options={options}
        selectedLines={selectedLines}
        lineAnnotations={lineAnnotations}
        renderAnnotation={(annotation) => {
          const hasDraft =
            enableComments &&
            annotation.metadata.hasDraft &&
            Boolean(fileDraft) &&
            Boolean(onSaveComment) &&
            Boolean(onCancelDraft);
          if (annotation.metadata.comments.length === 0 && !hasDraft) {
            return null;
          }
          return (
            <div
              className="px-2 py-1 font-sans"
              onClick={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {annotation.metadata.comments.map((comment) => (
                <InlineDiffCommentCard
                  comment={comment}
                  key={comment.id}
                  onDelete={enableComments ? onDeleteComment : undefined}
                  onUpdate={enableComments ? onUpdateComment : undefined}
                />
              ))}
              {hasDraft && fileDraft && onSaveComment && onCancelDraft ? (
                <InlineDiffCommentComposer
                  anchor={fileDraft}
                  onCancel={onCancelDraft}
                  onSave={onSaveComment}
                />
              ) : null}
            </div>
          );
        }}
      />
    </section>
  );
}

function renderHighlightedDetails(text: string, query: string) {
  const term = query.trim();
  if (!term) return text;
  const lowered = text.toLocaleLowerCase();
  const needle = term.toLocaleLowerCase();
  const parts: Array<string | { readonly match: string; readonly key: number }> = [];
  let cursor = 0;
  let matchIndex = 0;
  while (cursor < text.length) {
    const found = lowered.indexOf(needle, cursor);
    if (found < 0) {
      parts.push(text.slice(cursor));
      break;
    }
    if (found > cursor) parts.push(text.slice(cursor, found));
    parts.push({ match: text.slice(found, found + term.length), key: matchIndex });
    matchIndex += 1;
    cursor = found + Math.max(1, term.length);
  }
  return parts.map((part) =>
    typeof part === "string" ? (
      part
    ) : (
      <mark
        className="rounded-xs bg-warning/50 px-0.5 text-foreground"
        data-sap-find-match="true"
        key={part.key}
      >
        {part.match}
      </mark>
    ),
  );
}

export function SapDiffCodeView({
  files,
  requiredPaths,
  hiddenPaths,
  reviewDetails,
  layout,
  wrap,
  lineNumbers,
  expandContext,
  query = "",
  searchMatches = [],
  activeMatchIndex = 0,
  activeHunkTarget = null,
  hunkNavNonce = 0,
  enableComments = false,
  readOnly = false,
  comments = [],
  activeDraftAnchor = null,
  onStartComment,
  onCancelDraft,
  onSaveComment,
  onUpdateComment,
  onDeleteComment,
  onRendered,
  workspaceId,
  client,
  nav,
  abaplintClient,
  targetEnv = "DEV",
  originTitle,
  className,
  FileDiffComponent = FileDiff,
}: SapDiffCodeViewProps) {
  const diffThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );
  const tracker = useMemo(() => createDiffRenderTracker(requiredPaths), [requiredPaths]);
  const trackerRef = useRef(tracker);
  const notifiedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const navStateRef = useRef({
    query,
    searchMatches,
    activeMatchIndex,
    activeHunkTarget,
    hunkNavNonce,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps imperative @pierre/diffs post-render highlight/scroll callback reading the latest props
  useEffect(() => {
    navStateRef.current = {
      query,
      searchMatches,
      activeMatchIndex,
      activeHunkTarget,
      hunkNavNonce,
    };
  }, [activeHunkTarget, activeMatchIndex, hunkNavNonce, query, searchMatches]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- signals that a metadata-only or already-rendered StrictMode diff committed before asking the hook to hash it
  useEffect(() => {
    let cancelled = false;
    trackerRef.current = tracker;
    notifiedRef.current = false;
    if (requiredPaths.length === 0 || trackerRef.current.complete) {
      queueMicrotask(() => {
        if (!cancelled && !notifiedRef.current) {
          notifiedRef.current = true;
          onRendered();
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [onRendered, requiredPaths, tracker]);

  const virtualFiles = useMemo<readonly AbaplintVirtualFile[]>(() => {
    const out: AbaplintVirtualFile[] = [];
    for (const entry of files) {
      const lines =
        entry.fileDiff.additionLines.length > 0
          ? entry.fileDiff.additionLines
          : entry.fileDiff.deletionLines;
      if (lines.length === 0) continue;
      out.push({
        filename: entry.path,
        content: lines.join("\n"),
        objectType: entry.object?.type,
        objectName: entry.object?.name,
        relativePath: entry.path,
      });
    }
    return out;
  }, [files]);

  const resolveFileForNode = useCallback(
    (node: Node | null): PierreNavigableFileContext | null => {
      const element =
        node instanceof Element ? node : node instanceof Node ? node.parentElement : null;
      const section = element?.closest?.("section[id^='sap-diff-file-']") ?? null;
      const rawIndex = section ? Number(section.id.replace("sap-diff-file-", "")) : 0;
      const entry =
        (Number.isInteger(rawIndex) && rawIndex >= 0 ? files[rawIndex] : undefined) ?? files[0];
      if (!entry) return null;
      return {
        filename: entry.path,
        objectType: entry.object?.type,
        objectName: entry.object?.name,
        method: entry.block,
        relativePath: entry.path,
        lines: entry.fileDiff.additionLines,
        deletionLines: entry.fileDiff.deletionLines,
      };
    },
    [files],
  );

  const diffOriginEntry = useMemo(
    () => ({
      kind: "diff" as const,
      objectType: files[0]?.object?.type,
      objectName: files[0]?.object?.name,
      targetEnv,
      label: originTitle || files[0]?.object?.name || "Diff SAP",
    }),
    [files, originTitle, targetEnv],
  );

  const codeNav = usePierreCodeNavigation({
    enabled: Boolean(workspaceId && client && nav && files.length > 0),
    workspaceId,
    apiClient: client,
    nav,
    abaplintClient,
    files: virtualFiles,
    targetEnv,
    inDiff: true,
    originEntry: diffOriginEntry,
    containerRef,
    resolveFileForNode,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores saved scroll offset when stepping Back/Forward into the diff viewer
  useEffect(() => {
    if (!workspaceId || !containerRef.current || files.length === 0) return;
    const scrollTop = useSapStore.getState().consumePendingNavigationScroll(workspaceId);
    if (scrollTop !== null) {
      containerRef.current.scrollTop = scrollTop;
    }
  }, [files.length, workspaceId]);

  const handleRenderedPath = useCallback(
    (path: string, node?: HTMLElement | null) => {
      if (node) {
        codeNav.attachShadowRoot(node);
      }
      const container = containerRef.current;
      if (container) {
        const navState = navStateRef.current;
        if (navState.query.trim() && navState.searchMatches.length > 0) {
          applyDiffSearchHighlights(container, navState.searchMatches, navState.activeMatchIndex);
        }
        if (navState.hunkNavNonce > 0 && navState.activeHunkTarget) {
          scrollToDiffHunk(container, navState.activeHunkTarget);
        }
      }
      if (notifiedRef.current) return;
      if (trackerRef.current.add(path)) {
        notifiedRef.current = true;
        onRendered();
      }
    },
    [codeNav, onRendered],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronizes imperative CSS highlights and scroll position inside @pierre/diffs shadow roots
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    if (!query.trim() || searchMatches.length === 0) {
      clearDiffSearchHighlights(container);
      return;
    }
    applyDiffSearchHighlights(container, searchMatches, activeMatchIndex);
    return () => {
      clearDiffSearchHighlights(container);
    };
  }, [activeMatchIndex, query, searchMatches]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- scrolls to the requested hunk DOM node inside @pierre/diffs shadow roots when j/k navigation fires
  useEffect(() => {
    if (hunkNavNonce <= 0 || !activeHunkTarget || !containerRef.current) return;
    scrollToDiffHunk(containerRef.current, activeHunkTarget);
  }, [activeHunkTarget, hunkNavNonce]);

  const baseOptions = useMemo<BaseDiffOptions>(
    () => ({
      diffStyle: layout,
      theme: diffThemes,
      themeType,
      preferredHighlighter: "highlights",
      overflow: wrap ? "wrap" : "scroll",
      disableLineNumbers: !lineNumbers,
      expansionLineCount: 20,
      lineDiffType: "word",
      diffIndicators: "classic",
      unsafeCSS: diffUnsafeCss,
    }),
    [diffThemes, layout, lineNumbers, themeType, wrap],
  );

  const primaryOutlineEntry = useMemo(() => {
    const idx = files.findIndex(
      (entry) =>
        !hiddenPaths.has(entry.path) && isOutlineObjectType(entry.object?.type, entry.path),
    );
    if (idx < 0) return null;
    const entry = files[idx]!;
    const lines =
      entry.fileDiff.additionLines.length > 0
        ? entry.fileDiff.additionLines
        : entry.fileDiff.deletionLines;
    return { index: idx, file: entry, source: lines.join("\n") };
  }, [files, hiddenPaths]);

  const effectiveEnableComments = !readOnly && (enableComments || Boolean(onStartComment));

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2", className)}
      data-slot="sap-diff-code-view"
      onScroll={(event) => {
        nav?.updateNavigationScroll?.(event.currentTarget.scrollTop);
      }}
      ref={containerRef}
    >
      {client && primaryOutlineEntry ? (
        <AbapOutlineHeader
          className="sticky top-0 z-20"
          client={client}
          containerRef={containerRef}
          env={targetEnv}
          filename={primaryOutlineEntry.file.path}
          objectName={primaryOutlineEntry.file.object?.name}
          objectType={primaryOutlineEntry.file.object?.type}
          onJumpToLine={(line) => {
            const section =
              containerRef.current?.querySelector<HTMLElement>(
                `#sap-diff-file-${primaryOutlineEntry.index}`,
              ) ?? containerRef.current;
            highlightLineInPierreContainer(section, line);
          }}
          source={primaryOutlineEntry.source}
          workspaceId={workspaceId}
        />
      ) : null}
      {codeNav.statusMessage ? (
        <div
          className="shrink-0 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1 text-2xs text-muted-foreground"
          data-slot="sap-code-nav-status"
          role="status"
        >
          {codeNav.statusMessage}
        </div>
      ) : null}
      {requiredPaths.length === 0 ? (
        <div className="min-w-0 shrink-0 rounded-lg border border-border/60 bg-code p-3">
          {reviewDetails ? (
            <pre className="overflow-auto whitespace-pre-wrap font-mono text-2xs leading-5">
              {renderHighlightedDetails(reviewDetails, query)}
            </pre>
          ) : (
            <p className="text-muted-foreground text-xs">Нет текстовых файлов.</p>
          )}
        </div>
      ) : (
        files.map((file, index) => (
          <DiffRow
            FileDiffComponent={FileDiffComponent}
            activeDraftAnchor={effectiveEnableComments ? activeDraftAnchor : null}
            baseOptions={baseOptions}
            comments={comments}
            enableComments={effectiveEnableComments}
            expandContext={expandContext}
            file={file}
            hidden={hiddenPaths.has(file.path)}
            index={index}
            key={file.path}
            onCancelDraft={effectiveEnableComments ? onCancelDraft : undefined}
            onDeleteComment={effectiveEnableComments ? onDeleteComment : undefined}
            onRenderedPath={handleRenderedPath}
            onSaveComment={effectiveEnableComments ? onSaveComment : undefined}
            onStartComment={effectiveEnableComments ? onStartComment : undefined}
            onUpdateComment={effectiveEnableComments ? onUpdateComment : undefined}
          />
        ))
      )}
      <SapCodeNavigationTooltip
        anchorRect={codeNav.hoverTarget?.anchorRect ?? null}
        preview={codeNav.hoverTarget?.preview ?? null}
      />
    </div>
  );
}
