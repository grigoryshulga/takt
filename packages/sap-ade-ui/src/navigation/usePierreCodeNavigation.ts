// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns status auto-clear timers in the browser renderer, outside the Effect runtime.
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapEnvironment } from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import {
  buildOptimisticNavigationPreview,
  executeCodeNavigationAction,
  extractAbapTokenAtColumn,
  resolveHybridCodeNavigation,
  type ExtractedAbapToken,
} from "./codeNavigation";
import type {
  SapCodeNavigationAnchorRect,
  SapCodeNavigationTooltipPreview,
  SapRichHoverCard,
} from "./SapCodeNavigationTooltip";
import type { SapNavigationEntryInput } from "./navigationHistory";

export const CODE_NAV_HIGHLIGHT_NAME = "sap-code-nav-token";

export const PIERRE_CODE_NAV_UNSAFE_CSS = `
::highlight(${CODE_NAV_HIGHLIGHT_NAME}) {
  background-color: color-mix(in srgb, var(--sap-obj-clas, var(--primary)) 16%, transparent);
  text-decoration: underline;
  text-decoration-color: var(--sap-obj-clas, var(--primary));
  text-underline-offset: 2px;
}
[data-sap-nav-mod-active="true"] [data-line] { cursor: pointer; }
[data-sap-nav-line-highlight="true"] {
  background-color: color-mix(in srgb, var(--sap-obj-clas, var(--primary)) 14%, transparent);
}
`;

export interface PierreNavigableFileContext {
  readonly filename: string;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly method?: string | undefined;
  readonly relativePath?: string | undefined;
  readonly lines?: readonly string[] | undefined;
  readonly deletionLines?: readonly string[] | undefined;
}

export interface PierreCodeHoverTarget {
  readonly file: PierreNavigableFileContext;
  readonly line: number;
  readonly side: "additions" | "deletions" | "context";
  readonly lineText: string;
  readonly token: ExtractedAbapToken;
  readonly preview: SapCodeNavigationTooltipPreview;
  readonly richCard?: SapRichHoverCard | undefined;
  readonly anchorRect: SapCodeNavigationAnchorRect;
}

export interface UsePierreCodeNavigationOptions {
  readonly enabled: boolean;
  readonly workspaceId?: string | undefined;
  readonly apiClient?: SapApiClient | null | undefined;
  readonly nav?: SapLaneNavigation | null | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly profileId?: string | undefined;
  readonly inDiff?: boolean | undefined;
  readonly originEntry?: SapNavigationEntryInput | undefined;
  readonly highlightLine?: number | undefined;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly resolveFileForNode: (node: Node | null) => PierreNavigableFileContext | null;
  readonly onJumpToLine?: ((line: number, col?: number | undefined) => void) | undefined;
}

export interface UsePierreCodeNavigationResult {
  readonly hoverTarget: PierreCodeHoverTarget | null;
  readonly statusMessage: string | null;
  readonly resolving: boolean;
  readonly attachShadowRoot: (hostElement: HTMLElement | null) => void;
  readonly clearHover: () => void;
  readonly navigateActiveToken: () => Promise<boolean>;
  readonly scrollToLine: (line: number) => boolean;
}

function getCaretFromPoint(root: Document | ShadowRoot, x: number, y: number) {
  const doc = document as unknown as {
    caretPositionFromPoint?: (
      x: number,
      y: number,
      opts?: { readonly shadowRoots?: readonly ShadowRoot[] },
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof doc.caretPositionFromPoint === "function") {
    const pos =
      root instanceof ShadowRoot
        ? doc.caretPositionFromPoint(x, y, { shadowRoots: [root] })
        : doc.caretPositionFromPoint(x, y);
    if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
  }
  const rootCaret = root as unknown as {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  if (root !== document && typeof rootCaret.caretPositionFromPoint === "function") {
    const pos = rootCaret.caretPositionFromPoint(x, y);
    if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
  }
  const range = doc.caretRangeFromPoint?.(x, y);
  return range?.startContainer ? { node: range.startContainer, offset: range.startOffset } : null;
}

function collectTextNodes(
  container: Element,
): { doc: Document; nodes: Node[]; text: string } | null {
  const doc = container.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function") return null;
  const walker = doc.createTreeWalker(container, 4);
  const nodes: Node[] = [];
  const chunks: string[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push(n);
    chunks.push(n.textContent ?? "");
  }
  return { doc, nodes, text: chunks.join("") };
}

function findColumnInRow(
  codeContainer: Element,
  caret: { node: Node; offset: number } | null,
  clientX: number,
  clientY: number,
): { text: string; col1Based: number } | null {
  const collected = collectTextNodes(codeContainer);
  if (!collected || !collected.text) return null;
  const { doc, nodes, text } = collected;

  if (caret && codeContainer.contains(caret.node)) {
    let total = 0;
    for (const n of nodes) {
      const len = n.textContent?.length ?? 0;
      if (n === caret.node) return { text, col1Based: total + Math.min(caret.offset, len) + 1 };
      total += len;
    }
  }
  if (typeof doc.createRange !== "function") return null;
  let offset = 0;
  for (const n of nodes) {
    const content = n.textContent ?? "";
    if (content.length > 0) {
      const r = doc.createRange();
      r.selectNodeContents(n);
      const rect = r.getBoundingClientRect();
      if (
        rect.width > 0 &&
        clientY >= rect.top - 4 &&
        clientY <= rect.bottom + 4 &&
        clientX >= rect.left - 2 &&
        clientX <= rect.right + 2
      ) {
        let lo = 0;
        let hi = content.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1;
          const cr = doc.createRange();
          cr.setStart(n, mid);
          cr.setEnd(n, mid + 1);
          const crect = cr.getBoundingClientRect();
          if (clientX < crect.left) hi = mid - 1;
          else if (clientX > crect.right) lo = mid + 1;
          else return { text, col1Based: offset + mid + 1 };
        }
        return { text, col1Based: offset + Math.min(content.length, Math.max(1, lo + 1)) };
      }
    }
    offset += content.length;
  }
  return null;
}

function createRangeForColumns(
  codeContainer: Element,
  startCol: number,
  endCol: number,
): Range | null {
  const collected = collectTextNodes(codeContainer);
  if (!collected || typeof collected.doc.createRange !== "function") return null;
  const startOff = Math.max(0, startCol - 1);
  const endOff = Math.max(startOff + 1, endCol - 1);
  let off = 0;
  let range: Range | null = null;
  for (const n of collected.nodes) {
    const len = n.textContent?.length ?? 0;
    const end = off + len;
    if (!range && startOff < end) {
      range = collected.doc.createRange();
      range.setStart(n, Math.max(0, startOff - off));
    }
    if (range && endOff <= end) {
      range.setEnd(n, Math.min(len, endOff - off));
      return range;
    }
    off = end;
  }
  return range;
}

function setTokenCssHighlight(range: Range | null): void {
  const win = globalThis as {
    readonly CSS?: { readonly highlights?: Map<string, unknown> };
    readonly Highlight?: new (...ranges: Range[]) => { priority?: number };
  };
  if (!win.CSS?.highlights) return;
  if (!range || typeof win.Highlight !== "function") {
    win.CSS.highlights.delete(CODE_NAV_HIGHLIGHT_NAME);
    return;
  }
  const hl = new win.Highlight(range);
  hl.priority = 2;
  win.CSS.highlights.set(CODE_NAV_HIGHLIGHT_NAME, hl);
}

export function highlightLineInPierreContainer(
  container: HTMLElement | null,
  line?: number,
): boolean {
  if (!container) return false;
  const roots: ParentNode[] = [container];
  for (const host of container.querySelectorAll("diffs-container")) {
    if (host.shadowRoot) roots.push(host.shadowRoot);
  }
  for (const root of roots) {
    for (const el of root.querySelectorAll("[data-sap-nav-line-highlight]")) {
      el.removeAttribute("data-sap-nav-line-highlight");
    }
  }
  if (!line || line < 1) return false;
  for (const root of roots) {
    const row = root.querySelector(`[data-line="${line}"]`);
    if (row) {
      row.setAttribute("data-sap-nav-line-highlight", "true");
      row.scrollIntoView?.({ block: "center" });
      return true;
    }
  }
  return false;
}

export function usePierreCodeNavigation(
  options: UsePierreCodeNavigationOptions,
): UsePierreCodeNavigationResult {
  const { enabled, highlightLine, containerRef } = options;
  const [hoverTarget, setHoverTarget] = useState<PierreCodeHoverTarget | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  const rootsRef = useRef<Set<ParentNode>>(new Set());
  const cleanupsRef = useRef<Map<ParentNode, () => void>>(new Map());
  const lastTargetRef = useRef<PierreCodeHoverTarget | null>(null);
  const hoverKeyRef = useRef("");
  const navAbortRef = useRef<AbortController | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modActiveRef = useRef(false);
  const propsRef = useRef(options);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps imperative shadow-root DOM listeners reading latest callbacks
  useEffect(() => {
    propsRef.current = options;
  }, [options]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- highlights requested line inside @pierre/diffs shadow roots
  useEffect(() => {
    if (highlightLine && highlightLine > 0)
      highlightLineInPierreContainer(containerRef.current, highlightLine);
  }, [containerRef, highlightLine]);

  const showStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      statusTimerRef.current = null;
      setStatusMessage((cur) => (cur === msg ? null : cur));
    }, 3_500);
  }, []);

  const setModVisual = useCallback((active: boolean) => {
    if (modActiveRef.current === active) return;
    modActiveRef.current = active;
    for (const root of rootsRef.current) {
      const targets =
        root instanceof ShadowRoot ? [root.host, root.firstElementChild] : [root as HTMLElement];
      for (const el of targets) {
        if (!el || typeof el.setAttribute !== "function") continue;
        if (active) el.setAttribute("data-sap-nav-mod-active", "true");
        else el.removeAttribute("data-sap-nav-mod-active");
      }
    }
  }, []);

  const clearHover = useCallback(() => {
    hoverKeyRef.current = "";
    setTokenCssHighlight(null);
    setHoverTarget(null);
  }, []);

  const scrollToLine = useCallback(
    (line: number) => highlightLineInPierreContainer(containerRef.current, line),
    [containerRef],
  );

  const performNavigation = useCallback(
    async (target: PierreCodeHoverTarget): Promise<boolean> => {
      const cur = propsRef.current;
      if (!cur.enabled || !cur.nav || !cur.apiClient || !cur.workspaceId) return false;
      navAbortRef.current?.abort();
      const ctrl = new AbortController();
      navAbortRef.current = ctrl;
      setResolving(true);
      try {
        const action = await resolveHybridCodeNavigation({
          filename: target.file.filename,
          line: target.line,
          lineText: target.lineText,
          token: target.token,
          apiClient: cur.apiClient,
          workspaceId: cur.workspaceId,
          profileId: cur.profileId,
          targetEnv: cur.targetEnv,
          objectType: target.file.objectType,
          objectName: target.file.objectName,
          inDiff: cur.inDiff,
          signal: ctrl.signal,
        });
        if (ctrl.signal.aborted) return false;
        const origin: SapNavigationEntryInput = cur.originEntry
          ? { ...cur.originEntry, line: target.line, scrollTop: containerRef.current?.scrollTop }
          : {
              kind: cur.inDiff ? "diff" : "source",
              file: target.file.relativePath ?? target.file.filename,
              objectType: target.file.objectType,
              objectName: target.file.objectName,
              method: target.file.method,
              line: target.line,
              scrollTop: containerRef.current?.scrollTop,
              targetEnv: cur.targetEnv,
              label: target.file.objectName ?? target.file.filename,
            };
        return await executeCodeNavigationAction(action, {
          workspaceId: cur.workspaceId,
          apiClient: cur.apiClient,
          nav: cur.nav,
          originEntry: origin,
          targetEnv: cur.targetEnv,
          profileId: cur.profileId,
          inDiff: cur.inDiff,
          onJumpToLine: (line, col) =>
            cur.onJumpToLine
              ? cur.onJumpToLine(line, col)
              : highlightLineInPierreContainer(containerRef.current, line),
          onStatusMessage: showStatus,
        });
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return false;
        return false;
      } finally {
        if (navAbortRef.current === ctrl) {
          navAbortRef.current = null;
          setResolving(false);
        }
      }
    },
    [containerRef, showStatus],
  );

  const navigateActiveToken = useCallback(async () => {
    const active = lastTargetRef.current;
    return active ? performNavigation(active) : false;
  }, [performNavigation]);

  const inspectPointer = useCallback(
    (root: ParentNode, event: MouseEvent, updateHover: boolean) => {
      const cur = propsRef.current;
      if (!cur.enabled) return null;
      const raw = (event.composedPath?.()[0] ?? event.target) as Node | null;
      const targetEl = raw instanceof Element ? raw : (raw?.parentElement ?? null);
      const row = targetEl?.closest?.("[data-line]") ?? null;
      const lineNumber = Number(row?.getAttribute("data-line"));
      if (!row || !Number.isFinite(lineNumber) || lineNumber < 1) return null;
      const file = cur.resolveFileForNode(root instanceof ShadowRoot ? root.host : row);
      if (!file) return null;

      const lineType = row.getAttribute("data-line-type");
      const side: "additions" | "deletions" | "context" =
        lineType === "change-deletion" ||
        (row.closest("[data-deletions]") && !row.closest("[data-additions]"))
          ? "deletions"
          : lineType === "change-addition"
            ? "additions"
            : "context";
      const codeEl =
        row.querySelector("[data-column-content]") ??
        row.querySelector("[data-line-content]") ??
        row;
      const caret = getCaretFromPoint(
        root instanceof ShadowRoot ? root : document,
        event.clientX,
        event.clientY,
      );
      const located = findColumnInRow(codeEl, caret, event.clientX, event.clientY);
      const fallbackLines = side === "deletions" ? file.deletionLines : file.lines;
      const lineText = located?.text || fallbackLines?.[lineNumber - 1] || codeEl.textContent || "";
      if (!lineText) return null;

      const token = extractAbapTokenAtColumn(lineText, located?.col1Based ?? 1);
      if (!token) return null;
      const range = createRangeForColumns(codeEl, token.startCol, token.endCol);
      const rect = range?.getBoundingClientRect() ?? targetEl?.getBoundingClientRect();
      if (!rect) return null;

      const candidate: PierreCodeHoverTarget = {
        file,
        line: lineNumber,
        side,
        lineText,
        token,
        preview: buildOptimisticNavigationPreview(token, {
          inDiff: cur.inDiff,
          targetEnv: cur.targetEnv,
        }),
        anchorRect: {
          left: rect.left,
          top: rect.top,
          width: rect.width || Math.max(24, token.rawToken.length * 7.5),
          height: rect.height || 18,
        },
      };
      lastTargetRef.current = candidate;
      if (updateHover) {
        setTokenCssHighlight(range);
        const key = `${file.filename}:${side}:${lineNumber}:${token.startCol}:${token.endCol}`;
        if (hoverKeyRef.current !== key) {
          hoverKeyRef.current = key;
          setHoverTarget(candidate);
        }
      }
      return candidate;
    },
    [],
  );

  const attachRoot = useCallback(
    (root: ParentNode | null) => {
      if (!root || rootsRef.current.has(root)) return;
      const onMove = (e: Event) => {
        const m = e as MouseEvent;
        const mod = m.metaKey || m.ctrlKey;
        setModVisual(mod);
        if (!mod) {
          inspectPointer(root, m, false);
          if (hoverKeyRef.current) clearHover();
          return;
        }
        if (!inspectPointer(root, m, true)) clearHover();
      };
      const onClick = (e: Event) => {
        const m = e as MouseEvent;
        if (!(m.metaKey || m.ctrlKey)) return;
        const target = inspectPointer(root, m, false);
        if (!target) return;
        m.preventDefault();
        m.stopPropagation();
        clearHover();
        void performNavigation(target);
      };
      root.addEventListener("mousemove", onMove);
      root.addEventListener("mouseleave", clearHover);
      root.addEventListener("scroll", clearHover, true);
      root.addEventListener("click", onClick, true);
      rootsRef.current.add(root);
      cleanupsRef.current.set(root, () => {
        root.removeEventListener("mousemove", onMove);
        root.removeEventListener("mouseleave", clearHover);
        root.removeEventListener("scroll", clearHover, true);
        root.removeEventListener("click", onClick, true);
      });
    },
    [clearHover, inspectPointer, performNavigation, setModVisual],
  );

  const attachShadowRoot = useCallback(
    (host: HTMLElement | null) => {
      if (!host) return;
      attachRoot(host.shadowRoot ?? host);
      if (highlightLine && highlightLine > 0)
        highlightLineInPierreContainer(containerRef.current, highlightLine);
    },
    [attachRoot, containerRef, highlightLine],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches container fallback listeners and global Cmd/Ctrl/F12 keyboard listeners
  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    if (container) {
      attachRoot(container);
      for (const host of container.querySelectorAll("diffs-container")) {
        if (host instanceof HTMLElement) attachShadowRoot(host);
      }
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") return setModVisual(true);
      if (e.key === "F12" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const active = lastTargetRef.current;
        const el = containerRef.current;
        const focused = document.activeElement;
        if (
          !active ||
          (el && !el.contains(focused) && focused !== document.body && !hoverKeyRef.current)
        )
          return;
        e.preventDefault();
        clearHover();
        void performNavigation(active);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") {
        setModVisual(false);
        clearHover();
      }
    };
    const onBlur = () => {
      setModVisual(false);
      clearHover();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      clearHover();
      setModVisual(false);
      if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
      statusTimerRef.current = null;
      for (const fn of cleanupsRef.current.values()) fn();
      cleanupsRef.current.clear();
      rootsRef.current.clear();
      navAbortRef.current?.abort();
      navAbortRef.current = null;
    };
  }, [
    attachRoot,
    attachShadowRoot,
    clearHover,
    containerRef,
    enabled,
    performNavigation,
    setModVisual,
  ]);

  return {
    hoverTarget,
    statusMessage,
    resolving,
    attachShadowRoot,
    clearHover,
    navigateActiveToken,
    scrollToLine,
  };
}
