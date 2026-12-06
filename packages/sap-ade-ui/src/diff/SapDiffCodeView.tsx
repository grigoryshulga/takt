import type { FileDiffMetadata, ThemesType } from "@pierre/diffs";
import { FileDiff } from "@pierre/diffs/react";
import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
import { cn } from "../core/ui/cn";

const diffThemes: ThemesType = {
  dark: "pierre-dark",
  light: "github-light-high-contrast",
};

const diffUnsafeCss = `
:host {
  --diffs-bg: var(--code-background, var(--background));
  --diffs-fg: var(--code-foreground, var(--foreground));
}
[data-code]:focus-visible {
  outline: 2px solid var(--ring);
  outline-offset: -2px;
}
`;

function subscribeTheme(onStoreChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const observer = new MutationObserver(onStoreChange);
  observer.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => observer.disconnect();
}

function getThemeSnapshot(): "dark" | "light" {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("light") ? "light" : "dark";
}

export interface SapDiffCodeViewProps {
  readonly files: readonly { readonly path: string; readonly fileDiff: FileDiffMetadata }[];
  readonly layout: "split" | "unified";
  readonly wrap: boolean;
  readonly lineNumbers: boolean;
  readonly expandContext: boolean;
  readonly onRendered: () => void;
  readonly className?: string | undefined;
}

export function SapDiffCodeView({
  files,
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
  const renderedRef = useRef(0);
  const notifiedRef = useRef(false);

  const handlePostRender = useCallback(() => {
    if (notifiedRef.current) return;
    renderedRef.current += 1;
    if (renderedRef.current >= files.length) {
      notifiedRef.current = true;
      onRendered();
    }
  }, [files.length, onRendered]);

  const options = useMemo(
    () => ({
      diffStyle: layout,
      theme: diffThemes,
      themeType,
      preferredHighlighter: "highlights" as const,
      overflow: wrap ? ("wrap" as const) : ("scroll" as const),
      disableLineNumbers: !lineNumbers,
      expandUnchanged: expandContext,
      expansionLineCount: 20,
      lineDiffType: "word" as const,
      diffIndicators: "classic" as const,
      onPostRender: (_node: HTMLElement, _instance: unknown, phase: string) => {
        if (phase !== "unmount") handlePostRender();
      },
      unsafeCSS: diffUnsafeCss,
    }),
    [expandContext, handlePostRender, layout, lineNumbers, themeType, wrap],
  );

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-2", className)}
    >
      {files.length === 0 ? (
        <p className="p-3 text-muted-foreground text-xs">
          В выбранных файлах нет текстовых изменений.
        </p>
      ) : (
        files.map((file, index) => (
          <section
            className="min-w-0 overflow-hidden rounded-lg border border-border bg-card"
            id={`sap-diff-file-${index}`}
            key={file.path}
          >
            <FileDiff fileDiff={file.fileDiff} options={options} />
          </section>
        ))
      )}
    </div>
  );
}
