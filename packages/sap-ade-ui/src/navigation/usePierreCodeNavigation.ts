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

type Opt<T> = T | undefined;
export const CODE_NAV_HIGHLIGHT_NAME = "sap-code-nav-token";
export const PIERRE_CODE_NAV_UNSAFE_CSS = `
::highlight(${CODE_NAV_HIGHLIGHT_NAME}) { background-color: color-mix(in srgb, var(--sap-obj-clas, var(--primary)) 16%, transparent); text-decoration: underline; text-decoration-color: var(--sap-obj-clas, var(--primary)); text-underline-offset: 2px; }
[data-sap-nav-mod-active="true"] [data-line] { cursor: pointer; }
[data-sap-nav-line-highlight="true"] { background-color: color-mix(in srgb, var(--sap-obj-clas, var(--primary)) 14%, transparent); }
`;

export interface PierreNavigableFileContext {
  readonly filename: string;
  readonly objectType?: Opt<string>;
  readonly objectName?: Opt<string>;
  readonly method?: Opt<string>;
  readonly relativePath?: Opt<string>;
  readonly lines?: Opt<readonly string[]>;
  readonly deletionLines?: Opt<readonly string[]>;
}
export interface PierreCodeHoverTarget {
  readonly file: PierreNavigableFileContext;
  readonly line: number;
  readonly side: "additions" | "deletions" | "context";
  readonly lineText: string;
  readonly token: ExtractedAbapToken;
  readonly preview: SapCodeNavigationTooltipPreview;
  readonly richCard?: Opt<SapRichHoverCard>;
  readonly anchorRect: SapCodeNavigationAnchorRect;
}
export interface UsePierreCodeNavigationOptions {
  readonly enabled: boolean;
  readonly workspaceId?: Opt<string>;
  readonly apiClient?: Opt<SapApiClient | null>;
  readonly nav?: Opt<SapLaneNavigation | null>;
  readonly targetEnv?: Opt<SapEnvironment>;
  readonly profileId?: Opt<string>;
  readonly inDiff?: Opt<boolean>;
  readonly originEntry?: Opt<SapNavigationEntryInput>;
  readonly highlightLine?: Opt<number>;
  readonly containerRef: { readonly current: HTMLElement | null };
  readonly resolveFileForNode: (node: Node | null) => PierreNavigableFileContext | null;
  readonly onJumpToLine?: Opt<(line: number, col?: Opt<number>) => void>;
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

function getCaret(root: Document | ShadowRoot, x: number, y: number) {
  const doc = document as unknown as {
    caretPositionFromPoint?: (
      x: number,
      y: number,
      o?: { shadowRoots?: readonly ShadowRoot[] },
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  const pos =
    doc.caretPositionFromPoint?.(
      x,
      y,
      root instanceof ShadowRoot ? { shadowRoots: [root] } : undefined,
    ) ??
    (root !== document
      ? (
          root as unknown as {
            caretPositionFromPoint?: (
              x: number,
              y: number,
            ) => { offsetNode: Node; offset: number } | null;
          }
        ).caretPositionFromPoint?.(x, y)
      : null);
  if (pos?.offsetNode) return { node: pos.offsetNode, offset: pos.offset };
  const r = doc.caretRangeFromPoint?.(x, y);
  return r?.startContainer ? { node: r.startContainer, offset: r.startOffset } : null;
}

function collectTexts(el: Element) {
  const doc = el.ownerDocument;
  if (!doc?.createTreeWalker) return null;
  const w = doc.createTreeWalker(el, 4),
    nodes: Node[] = [],
    parts: string[] = [];
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    nodes.push(n);
    parts.push(n.textContent ?? "");
  }
  return { doc, nodes, text: parts.join("") };
}

function findColumn(
  el: Element,
  caret: { node: Node; offset: number } | null,
  x: number,
  y: number,
) {
  const c = collectTexts(el);
  if (!c?.text) return null;
  if (caret && el.contains(caret.node)) {
    let off = 0;
    for (const n of c.nodes) {
      const len = n.textContent?.length ?? 0;
      if (n === caret.node)
        return { text: c.text, col1Based: off + Math.min(caret.offset, len) + 1 };
      off += len;
    }
  }
  if (!c.doc.createRange) return null;
  let off = 0;
  for (const n of c.nodes) {
    const s = n.textContent ?? "";
    if (s.length) {
      const r = c.doc.createRange();
      r.selectNodeContents(n);
      const rc = r.getBoundingClientRect();
      if (
        rc.width > 0 &&
        y >= rc.top - 4 &&
        y <= rc.bottom + 4 &&
        x >= rc.left - 2 &&
        x <= rc.right + 2
      ) {
        let lo = 0,
          hi = s.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >> 1,
            cr = c.doc.createRange();
          cr.setStart(n, mid);
          cr.setEnd(n, mid + 1);
          const crRc = cr.getBoundingClientRect();
          if (x < crRc.left) hi = mid - 1;
          else if (x > crRc.right) lo = mid + 1;
          else return { text: c.text, col1Based: off + mid + 1 };
        }
        return { text: c.text, col1Based: off + Math.min(s.length, Math.max(1, lo + 1)) };
      }
    }
    off += s.length;
  }
  return null;
}

function rangeForCols(el: Element, startCol: number, endCol: number): Range | null {
  const c = collectTexts(el);
  if (!c?.doc.createRange) return null;
  const sOff = Math.max(0, startCol - 1),
    eOff = Math.max(sOff + 1, endCol - 1);
  let off = 0,
    range: Range | null = null;
  for (const n of c.nodes) {
    const len = n.textContent?.length ?? 0,
      end = off + len;
    if (!range && sOff < end) {
      range = c.doc.createRange();
      range.setStart(n, Math.max(0, sOff - off));
    }
    if (range && eOff <= end) {
      range.setEnd(n, Math.min(len, eOff - off));
      return range;
    }
    off = end;
  }
  return range;
}

function setTokenHighlight(range: Range | null): void {
  const w = globalThis as {
    CSS?: { highlights?: Map<string, unknown> };
    Highlight?: new (...r: Range[]) => { priority?: number };
  };
  if (!w.CSS?.highlights) return;
  if (!range || typeof w.Highlight !== "function") {
    w.CSS.highlights.delete(CODE_NAV_HIGHLIGHT_NAME);
    return;
  }
  const hl = new w.Highlight(range);
  hl.priority = 2;
  w.CSS.highlights.set(CODE_NAV_HIGHLIGHT_NAME, hl);
}

export function highlightLineInPierreContainer(
  container: HTMLElement | null,
  line?: number,
): boolean {
  if (!container) return false;
  const roots: ParentNode[] = [
    container,
    ...Array.from(container.querySelectorAll("diffs-container"))
      .map((h) => h.shadowRoot)
      .filter((s): s is ShadowRoot => Boolean(s)),
  ];
  for (const r of roots)
    for (const el of r.querySelectorAll("[data-sap-nav-line-highlight]"))
      el.removeAttribute("data-sap-nav-line-highlight");
  if (!line || line < 1) return false;
  for (const r of roots) {
    const row = r.querySelector(`[data-line="${line}"]`);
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

  const stRef = useRef({
    roots: new Set<ParentNode>(),
    cleanups: new Map<ParentNode, () => void>(),
    lastTarget: null as PierreCodeHoverTarget | null,
    hoverKey: "",
    abort: null as AbortController | null,
    timer: null as ReturnType<typeof setTimeout> | null,
    mod: false,
    opts: options,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps imperative shadow-root DOM listeners reading latest callbacks
  useEffect(() => {
    stRef.current.opts = options;
  }, [options]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- highlights requested line inside @pierre/diffs shadow roots
  useEffect(() => {
    if (highlightLine && highlightLine > 0)
      highlightLineInPierreContainer(containerRef.current, highlightLine);
  }, [containerRef, highlightLine]);

  const showStatus = useCallback((msg: string) => {
    setStatusMessage(msg);
    if (stRef.current.timer) clearTimeout(stRef.current.timer);
    stRef.current.timer = setTimeout(() => {
      stRef.current.timer = null;
      setStatusMessage((c) => (c === msg ? null : c));
    }, 3_500);
  }, []);

  const setMod = useCallback((active: boolean) => {
    if (stRef.current.mod === active) return;
    stRef.current.mod = active;
    for (const r of stRef.current.roots) {
      for (const el of r instanceof ShadowRoot
        ? [r.host, r.firstElementChild]
        : [r as HTMLElement]) {
        if (el?.setAttribute) {
          if (active) el.setAttribute("data-sap-nav-mod-active", "true");
          else el.removeAttribute("data-sap-nav-mod-active");
        }
      }
    }
  }, []);

  const clearHover = useCallback(() => {
    stRef.current.hoverKey = "";
    setTokenHighlight(null);
    setHoverTarget(null);
  }, []);
  const scrollToLine = useCallback(
    (line: number) => highlightLineInPierreContainer(containerRef.current, line),
    [containerRef],
  );

  const performNav = useCallback(
    async (target: PierreCodeHoverTarget): Promise<boolean> => {
      const cur = stRef.current.opts;
      if (!cur.enabled || !cur.nav || !cur.apiClient || !cur.workspaceId) return false;
      stRef.current.abort?.abort();
      const ctrl = (stRef.current.abort = new AbortController());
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
        const scrollTop = containerRef.current?.scrollTop;
        const origin: SapNavigationEntryInput = cur.originEntry
          ? { ...cur.originEntry, line: target.line, scrollTop }
          : {
              kind: cur.inDiff ? "diff" : "source",
              file: target.file.relativePath ?? target.file.filename,
              objectType: target.file.objectType,
              objectName: target.file.objectName,
              method: target.file.method,
              line: target.line,
              scrollTop,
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
        if (stRef.current.abort === ctrl) {
          stRef.current.abort = null;
          setResolving(false);
        }
      }
    },
    [containerRef, showStatus],
  );

  const navigateActiveToken = useCallback(
    async () => (stRef.current.lastTarget ? performNav(stRef.current.lastTarget) : false),
    [performNav],
  );

  const inspectPointer = useCallback(
    (root: ParentNode, event: MouseEvent, updateHover: boolean) => {
      const cur = stRef.current.opts;
      if (!cur.enabled) return null;
      const raw = (event.composedPath?.()[0] ?? event.target) as Node | null;
      const targetEl = raw instanceof Element ? raw : (raw?.parentElement ?? null);
      const row = targetEl?.closest?.("[data-line]") ?? null;
      const line = Number(row?.getAttribute("data-line"));
      if (!row || !Number.isFinite(line) || line < 1) return null;
      const file = cur.resolveFileForNode(root instanceof ShadowRoot ? root.host : row);
      if (!file) return null;
      const lt = row.getAttribute("data-line-type");
      const side: "additions" | "deletions" | "context" =
        lt === "change-deletion" ||
        (row.closest("[data-deletions]") && !row.closest("[data-additions]"))
          ? "deletions"
          : lt === "change-addition"
            ? "additions"
            : "context";
      const codeEl =
        row.querySelector("[data-column-content]") ??
        row.querySelector("[data-line-content]") ??
        row;
      const located = findColumn(
        codeEl,
        getCaret(root instanceof ShadowRoot ? root : document, event.clientX, event.clientY),
        event.clientX,
        event.clientY,
      );
      const lineText =
        located?.text ||
        (side === "deletions" ? file.deletionLines : file.lines)?.[line - 1] ||
        codeEl.textContent ||
        "";
      const token = lineText ? extractAbapTokenAtColumn(lineText, located?.col1Based ?? 1) : null;
      if (!token) return null;
      const range = rangeForCols(codeEl, token.startCol, token.endCol);
      const rect = range?.getBoundingClientRect() ?? targetEl?.getBoundingClientRect();
      if (!rect) return null;
      const candidate: PierreCodeHoverTarget = {
        file,
        line,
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
      stRef.current.lastTarget = candidate;
      if (updateHover) {
        setTokenHighlight(range);
        const key = `${file.filename}:${side}:${line}:${token.startCol}:${token.endCol}`;
        if (stRef.current.hoverKey !== key) {
          stRef.current.hoverKey = key;
          setHoverTarget(candidate);
        }
      }
      return candidate;
    },
    [],
  );

  const attachRoot = useCallback(
    (root: ParentNode | null) => {
      if (!root || stRef.current.roots.has(root)) return;
      const onMove = (e: Event) => {
        const m = e as MouseEvent,
          mod = m.metaKey || m.ctrlKey;
        setMod(mod);
        if (!mod) {
          inspectPointer(root, m, false);
          if (stRef.current.hoverKey) clearHover();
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
        void performNav(target);
      };
      root.addEventListener("mousemove", onMove);
      root.addEventListener("mouseleave", clearHover);
      root.addEventListener("scroll", clearHover, true);
      root.addEventListener("click", onClick, true);
      stRef.current.roots.add(root);
      stRef.current.cleanups.set(root, () => {
        root.removeEventListener("mousemove", onMove);
        root.removeEventListener("mouseleave", clearHover);
        root.removeEventListener("scroll", clearHover, true);
        root.removeEventListener("click", onClick, true);
      });
    },
    [clearHover, inspectPointer, performNav, setMod],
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
      for (const h of container.querySelectorAll("diffs-container"))
        if (h instanceof HTMLElement) attachShadowRoot(h);
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") return setMod(true);
      if (e.key === "F12" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        const active = stRef.current.lastTarget,
          el = containerRef.current,
          focused = document.activeElement;
        if (
          !active ||
          (el && !el.contains(focused) && focused !== document.body && !stRef.current.hoverKey)
        )
          return;
        e.preventDefault();
        clearHover();
        void performNav(active);
      }
    };
    const reset = () => {
      setMod(false);
      clearHover();
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === "Meta" || e.key === "Control") reset();
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", reset);
      reset();
      if (stRef.current.timer) clearTimeout(stRef.current.timer);
      stRef.current.timer = null;
      for (const fn of stRef.current.cleanups.values()) fn();
      stRef.current.cleanups.clear();
      stRef.current.roots.clear();
      stRef.current.abort?.abort();
      stRef.current.abort = null;
    };
  }, [attachRoot, attachShadowRoot, clearHover, containerRef, enabled, performNav, setMod]);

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
