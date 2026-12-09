import type { FileDiffMetadata, ThemesType } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { cn } from "../core/ui/cn";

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
  readonly onRendered: () => void;
  readonly className?: string | undefined;
}

interface DiffRowProps {
  readonly baseOptions: BaseDiffOptions;
  readonly expandContext: boolean;
  readonly file: { readonly path: string; readonly fileDiff: FileDiffMetadata };
  readonly hidden: boolean;
  readonly index: number;
  readonly onRenderedPath: (path: string) => void;
}

function DiffRow({
  baseOptions,
  expandContext,
  file,
  hidden,
  index,
  onRenderedPath,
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
      <FileDiff fileDiff={file.fileDiff} options={options} />
    </section>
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
  onRendered,
  className,
}: SapDiffCodeViewProps) {
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    getThemeSnapshot,
    () => "dark",
  );
  const tracker = useMemo(() => createDiffRenderTracker(requiredPaths), [requiredPaths]);
  const trackerRef = useRef(tracker);
  const notifiedRef = useRef(false);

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
      if (notifiedRef.current) return;
      if (trackerRef.current.add(path)) {
        notifiedRef.current = true;
        onRendered();
      }
    },
    [onRendered],
  );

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
    >
      {requiredPaths.length === 0 ? (
        <div className="min-w-0 shrink-0 rounded-lg border border-border/60 bg-code p-3">
          {reviewDetails ? (
            <pre className="overflow-auto whitespace-pre-wrap font-mono text-2xs leading-5">
              {reviewDetails}
            </pre>
          ) : (
            <p className="text-muted-foreground text-xs">Нет текстовых файлов.</p>
          )}
        </div>
      ) : (
        files.map((file, index) => (
          <DiffRow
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
