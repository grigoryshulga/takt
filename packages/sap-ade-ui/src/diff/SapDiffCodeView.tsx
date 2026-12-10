import type { FileDiffMetadata, ThemesType } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { cn } from "../core/ui/cn";
import {
  applyDiffSearchHighlights,
  clearDiffSearchHighlights,
  scrollToDiffHunk,
  type DiffHunkTarget,
  type DiffSearchMatch,
} from "./diffNavigation";

const diffThemes: ThemesType = {
  dark: "pierre-dark",
  light: "pierre-light",
};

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
  background-color: color-mix(in srgb, #facc15 45%, transparent);
  color: inherit;
}
::highlight(sap-diff-find-current) {
  background-color: #f59e0b;
  color: #111827;
}
[data-sap-find-match] {
  box-shadow: inset 2px 0 0 #eab308;
}
[data-sap-find-current] {
  box-shadow: inset 3px 0 0 #f59e0b;
  background-color: color-mix(in srgb, #f59e0b 18%, transparent);
}
[data-sap-active-hunk] {
  box-shadow: inset 3px 0 0 var(--ring, #69b1ff);
}
`;

type BaseDiffOptions = Omit<
  FileDiffOptions<undefined, undefined>,
  "expandUnchanged" | "hunkSeparators" | "onPostRender"
>;

export function canExpandDiffFile(fileDiff: FileDiffMetadata): boolean {
  return !fileDiff.isPartial;
}

export function buildDiffFileOptions(input: {
  readonly baseOptions: BaseDiffOptions;
  readonly canExpandFile: boolean;
  readonly expandContext: boolean;
  readonly path: string;
  readonly onRenderedPath: (path: string) => void;
}): FileDiffOptions<undefined, undefined> {
  return {
    ...input.baseOptions,
    expandUnchanged: input.canExpandFile && input.expandContext,
    hunkSeparators: input.canExpandFile ? "line-info" : "metadata",
    onPostRender: (_node, _instance, phase) => {
      if (phase !== "unmount") input.onRenderedPath(input.path);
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

export interface SapDiffCodeViewProps {
  readonly files: readonly {
    readonly path: string;
    readonly fileDiff: FileDiffMetadata;
  }[];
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
  readonly onRendered: () => void;
  readonly className?: string | undefined;
  readonly FileDiffComponent?: typeof FileDiff | undefined;
}

interface DiffRowProps {
  readonly baseOptions: BaseDiffOptions;
  readonly expandContext: boolean;
  readonly file: { readonly path: string; readonly fileDiff: FileDiffMetadata };
  readonly hidden: boolean;
  readonly index: number;
  readonly onRenderedPath: (path: string) => void;
  readonly FileDiffComponent: typeof FileDiff;
}

function DiffRow({
  baseOptions,
  expandContext,
  file,
  hidden,
  index,
  onRenderedPath,
  FileDiffComponent,
}: DiffRowProps) {
  const canExpandFile = canExpandDiffFile(file.fileDiff);
  const options = useMemo<FileDiffOptions<undefined, undefined>>(
    () =>
      buildDiffFileOptions({
        baseOptions,
        canExpandFile,
        expandContext,
        onRenderedPath,
        path: file.path,
      }),
    [baseOptions, canExpandFile, expandContext, file.path, onRenderedPath],
  );
  return (
    <section
      className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-code"
      hidden={hidden}
      id={`sap-diff-file-${index}`}
    >
      <FileDiffComponent fileDiff={file.fileDiff} options={options} />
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
  onRendered,
  className,
  FileDiffComponent = FileDiff,
}: SapDiffCodeViewProps) {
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

  const handleRenderedPath = useCallback(
    (path: string) => {
      const container = containerRef.current;
      if (container) {
        const nav = navStateRef.current;
        if (nav.query.trim() && nav.searchMatches.length > 0) {
          applyDiffSearchHighlights(container, nav.searchMatches, nav.activeMatchIndex);
        }
        if (nav.hunkNavNonce > 0 && nav.activeHunkTarget) {
          scrollToDiffHunk(container, nav.activeHunkTarget);
        }
      }
      if (notifiedRef.current) return;
      if (trackerRef.current.add(path)) {
        notifiedRef.current = true;
        onRendered();
      }
    },
    [onRendered],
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
    [layout, lineNumbers, themeType, wrap],
  );

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2", className)}
      data-slot="sap-diff-code-view"
      ref={containerRef}
    >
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
            baseOptions={baseOptions}
            expandContext={expandContext}
            file={file}
            hidden={hiddenPaths.has(file.path)}
            index={index}
            key={file.path}
            onRenderedPath={handleRenderedPath}
          />
        ))
      )}
    </div>
  );
}
