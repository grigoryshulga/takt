import type { FileDiffMetadata } from "@pierre/diffs";
import { FileDiff, type FileDiffOptions } from "@pierre/diffs/react";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapEnvironment } from "../core/models";
import type { SapApiClient } from "../core/sapApiClient";
import { useSapStore } from "../core/sapStore";
import { useSapCodeThemes } from "../core/SapCodeThemeContext";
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
  applyDiffSearchHighlights,
  clearDiffSearchHighlights,
  scrollToDiffHunk,
  type DiffHunkTarget,
  type DiffSearchMatch,
} from "./diffNavigation";

const diffUnsafeCss = `:host{--diffs-bg:var(--code-background,var(--background));--diffs-fg:var(--code-foreground,var(--foreground));--diffs-font-family:var(--font-mono);--diffs-header-font-family:var(--font-sans);--diffs-font-size:12.5px;--diffs-line-height:20px;}[data-sap-find-match]{box-shadow:inset 2px 0 0 var(--app-theme-search-match-active-background,var(--warning));}[data-sap-find-current]{box-shadow:inset 3px 0 0 var(--app-theme-search-match-active-background,var(--warning));background-color:color-mix(in srgb,var(--app-theme-search-match-active-background,var(--warning)) 18%,transparent);}[data-sap-active-hunk]{box-shadow:inset 3px 0 0 var(--ring);}${PIERRE_CODE_NAV_UNSAFE_CSS}`;

type BaseDiffOptions = Omit<
  FileDiffOptions<undefined, undefined>,
  "expandUnchanged" | "hunkSeparators" | "onPostRender"
>;
export const canExpandDiffFile = (fileDiff: FileDiffMetadata): boolean => !fileDiff.isPartial;
export const buildDiffFileOptions = (i: {
  readonly baseOptions: BaseDiffOptions;
  readonly canExpandFile: boolean;
  readonly expandContext: boolean;
  readonly path: string;
  readonly onRenderedPath: (path: string, node?: HTMLElement | null) => void;
}): FileDiffOptions<undefined, undefined> => ({
  ...i.baseOptions,
  expandUnchanged: i.canExpandFile && i.expandContext,
  hunkSeparators: i.canExpandFile ? "line-info-basic" : "simple",
  onPostRender: (node, _inst, phase) =>
    phase !== "unmount" && i.onRenderedPath(i.path, node as HTMLElement | null),
});

function subscribeTheme(cb: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  const obs = new MutationObserver(cb);
  obs.observe(document.documentElement, { attributeFilter: ["class"], attributes: true });
  return () => obs.disconnect();
}

export function createDiffRenderTracker(requiredPaths: readonly string[]) {
  const req = new Set(requiredPaths);
  const done = new Set<string>();
  return {
    get complete() {
      return !req.size || [...req].every((p) => done.has(p));
    },
    add: (path: string) => {
      if (req.has(path)) done.add(path);
      return !req.size || done.size >= req.size;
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
  readonly requiredPaths?: readonly string[] | undefined;
  readonly hiddenPaths?: ReadonlySet<string> | undefined;
  readonly layout: "split" | "unified";
  readonly wrap?: boolean | undefined;
  readonly lineNumbers?: boolean | undefined;
  readonly expandContext?: boolean | undefined;
  readonly query?: string | undefined;
  readonly searchMatches?: readonly DiffSearchMatch[] | undefined;
  readonly activeMatchIndex?: number | undefined;
  readonly activeHunkTarget?: DiffHunkTarget | null | undefined;
  readonly hunkNavNonce?: number | undefined;
  readonly onRendered?: (() => void) | undefined;
  readonly workspaceId?: string | undefined;
  readonly client?: SapApiClient | undefined;
  readonly nav?: SapLaneNavigation | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly originTitle?: string | undefined;
  readonly className?: string | undefined;
  readonly FileDiffComponent?: typeof FileDiff | undefined;
}

const EMPTY_HIDDEN = new Set<string>();

export function SapDiffCodeView(p: SapDiffCodeViewProps) {
  const FileDiffComponent = p.FileDiffComponent ?? FileDiff;
  const targetEnv = p.targetEnv ?? "DEV";
  const hiddenPaths = p.hiddenPaths ?? EMPTY_HIDDEN;
  const requiredPaths = p.requiredPaths ?? p.files.map((f) => f.path);
  const diffThemes = useSapCodeThemes();
  const themeType = useSyncExternalStore<"dark" | "light">(
    subscribeTheme,
    () =>
      typeof document !== "undefined" && !document.documentElement.classList.contains("dark")
        ? "light"
        : "dark",
    () => "dark",
  );
  const tracker = useMemo(() => createDiffRenderTracker(requiredPaths), [requiredPaths]);
  const trackerRef = useRef(tracker);
  const notifiedRef = useRef(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const { onRendered } = p;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- signals empty or rendered diff committed
  useEffect(() => {
    let cancelled = false;
    trackerRef.current = tracker;
    notifiedRef.current = false;
    if (!requiredPaths.length || tracker.complete) {
      queueMicrotask(() => {
        if (!cancelled && !notifiedRef.current) {
          notifiedRef.current = true;
          onRendered?.();
        }
      });
    }
    return () => {
      cancelled = true;
    };
  }, [onRendered, requiredPaths, tracker]);

  const codeNav = usePierreCodeNavigation({
    enabled: Boolean(p.workspaceId && p.client && p.nav && p.files.length > 0),
    workspaceId: p.workspaceId,
    apiClient: p.client,
    nav: p.nav,
    targetEnv,
    inDiff: true,
    originEntry: {
      kind: "diff",
      objectType: p.files[0]?.object?.type,
      objectName: p.files[0]?.object?.name,
      targetEnv,
      label: p.originTitle || p.files[0]?.object?.name || "Diff SAP",
    },
    containerRef,
    resolveFileForNode: useCallback(
      (node: Node | null): PierreNavigableFileContext | null => {
        const el = node instanceof Element ? node : (node?.parentElement ?? null);
        const idx = Number(
          el?.closest?.("section[id^='sap-diff-file-']")?.id.replace("sap-diff-file-", "") ?? 0,
        );
        const e = (Number.isInteger(idx) && idx >= 0 ? p.files[idx] : undefined) ?? p.files[0];
        return e
          ? {
              filename: e.path,
              objectType: e.object?.type,
              objectName: e.object?.name,
              method: e.block,
              relativePath: e.path,
              lines: e.fileDiff.additionLines,
              deletionLines: e.fileDiff.deletionLines,
            }
          : null;
      },
      [p.files],
    ),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores scroll offset and syncs search/hunk highlights
  useEffect(() => {
    const c = containerRef.current;
    if (!c) return;
    if (p.workspaceId && p.files.length) {
      const top = useSapStore.getState().consumePendingNavigationScroll(p.workspaceId);
      if (top !== null) c.scrollTop = top;
    }
    if ((p.hunkNavNonce ?? 0) > 0 && p.activeHunkTarget) scrollToDiffHunk(c, p.activeHunkTarget);
    if (!p.query?.trim() || !p.searchMatches?.length) {
      clearDiffSearchHighlights(c);
      return;
    }
    applyDiffSearchHighlights(c, p.searchMatches, p.activeMatchIndex ?? 0);
    return () => clearDiffSearchHighlights(c);
  }, [
    p.activeHunkTarget,
    p.activeMatchIndex,
    p.files.length,
    p.hunkNavNonce,
    p.query,
    p.searchMatches,
    p.workspaceId,
  ]);

  const handleRenderedPath = useCallback(
    (path: string, node?: HTMLElement | null) => {
      if (node) codeNav.attachShadowRoot(node);
      if (!notifiedRef.current && trackerRef.current.add(path)) {
        notifiedRef.current = true;
        onRendered?.();
      }
    },
    [codeNav, onRendered],
  );

  const baseOptions: BaseDiffOptions = {
    diffStyle: p.layout,
    theme: diffThemes,
    themeType,
    preferredHighlighter: "highlights",
    overflow: p.wrap ? "wrap" : "scroll",
    disableLineNumbers: p.lineNumbers === false,
    expansionLineCount: 20,
    lineDiffType: "word",
    diffIndicators: "classic",
    unsafeCSS: diffUnsafeCss,
  };
  const outlineIdx = p.files.findIndex(
    (e) => !hiddenPaths.has(e.path) && isOutlineObjectType(e.object?.type, e.path),
  );
  const outlineFile = outlineIdx >= 0 ? p.files[outlineIdx] : undefined;

  return (
    <div
      className={cn("flex min-h-0 min-w-0 flex-1 flex-col gap-2 overflow-y-auto p-2", p.className)}
      data-slot="sap-diff-code-view"
      onScroll={(e) => p.nav?.updateNavigationScroll?.(e.currentTarget.scrollTop)}
      ref={containerRef}
    >
      {p.client && outlineFile ? (
        <AbapOutlineHeader
          className="sticky top-0 z-20"
          client={p.client}
          containerRef={containerRef}
          env={targetEnv}
          filename={outlineFile.path}
          objectName={outlineFile.object?.name}
          objectType={outlineFile.object?.type}
          onJumpToLine={(line) => {
            const root = containerRef.current;
            highlightLineInPierreContainer(
              root?.querySelector<HTMLElement>(`#sap-diff-file-${outlineIdx}`) ?? root,
              line,
            );
          }}
          source={(outlineFile.fileDiff.additionLines.length
            ? outlineFile.fileDiff.additionLines
            : outlineFile.fileDiff.deletionLines
          ).join("\n")}
          workspaceId={p.workspaceId}
        />
      ) : null}
      {requiredPaths.length === 0 ? (
        <div className="min-w-0 shrink-0 rounded-lg border border-border/60 bg-code p-3 text-muted-foreground text-xs">
          Нет текстовых файлов.
        </div>
      ) : (
        p.files.map((file, idx) => {
          const canExpand = canExpandDiffFile(file.fileDiff);
          return (
            <section
              className="min-w-0 shrink-0 overflow-hidden rounded-lg border border-border/60 bg-code"
              hidden={hiddenPaths.has(file.path)}
              id={`sap-diff-file-${idx}`}
              key={file.path}
            >
              <FileDiffComponent
                fileDiff={file.fileDiff}
                options={{
                  ...baseOptions,
                  expandUnchanged: canExpand && Boolean(p.expandContext),
                  hunkSeparators: canExpand ? "line-info-basic" : "simple",
                  onPostRender: (node, _inst, phase) => {
                    if (phase !== "unmount")
                      handleRenderedPath(file.path, node as HTMLElement | null);
                  },
                }}
              />
            </section>
          );
        })
      )}
      <SapCodeNavigationTooltip
        anchorRect={codeNav.hoverTarget?.anchorRect ?? null}
        preview={codeNav.hoverTarget?.preview ?? null}
      />
    </div>
  );
}
