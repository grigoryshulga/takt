// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns hover debounce and status auto-clear timers in the browser renderer, outside the Effect runtime.
import { useCallback, useEffect, useRef, useState } from "react";
import type { SapEnvironment } from "../core/models";
import type { SapLaneNavigation } from "../core/laneContracts";
import type { SapApiClient } from "../core/sapApiClient";
import { useAbaplintClient, type AbaplintClient } from "../abaplint/abaplintClient";
import type { AbaplintVirtualFile } from "../abaplint/abaplintTypes";
import {
  buildOptimisticNavigationPreview,
  executeCodeNavigationAction,
  extractAbapTokenAtColumn,
  resolveHybridCodeNavigation,
  type ExtractedAbapToken,
} from "./codeNavigation";
import {
  buildRichHoverCard,
  decodeAbapHoverTarget,
  detectHoverDecodeTarget,
  findLocalDeclarationFallback,
  type HoverDecodeCache,
  type SapRichHoverCard,
} from "./hoverDecode";
import type {
  SapCodeNavigationAnchorRect,
  SapCodeNavigationTooltipPreview,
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
[data-sap-nav-mod-active="true"] [data-line] {
  cursor: pointer;
}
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
  readonly abaplintClient?: AbaplintClient | null | undefined;
  readonly files: readonly AbaplintVirtualFile[];
  readonly targetEnv?: SapEnvironment | undefined;
  readonly profileId?: string | undefined;
  readonly inDiff?: boolean | undefined;
  readonly originEntry?: SapNavigationEntryInput | undefined;
  readonly highlightLine?: number | undefined;
  readonly hoverDecodeCache?: HoverDecodeCache | undefined;
  readonly hoverDebounceMs?: number | undefined;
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

interface CaretResult {
  readonly node: Node;
  readonly offset: number;
}

function getCaretFromPoint(
  root: Document | ShadowRoot,
  clientX: number,
  clientY: number,
): CaretResult | null {
  const docWithCaret = document as unknown as {
    caretPositionFromPoint?: (
      x: number,
      y: number,
      options?: { readonly shadowRoots?: readonly ShadowRoot[] },
    ) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (typeof docWithCaret.caretPositionFromPoint === "function") {
    const pos =
      root instanceof ShadowRoot
        ? docWithCaret.caretPositionFromPoint(clientX, clientY, { shadowRoots: [root] })
        : docWithCaret.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
  }
  const rootWithCaret = root as unknown as {
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
  };
  if (root !== document && typeof rootWithCaret.caretPositionFromPoint === "function") {
    const pos = rootWithCaret.caretPositionFromPoint(clientX, clientY);
    if (pos?.offsetNode) {
      return { node: pos.offsetNode, offset: pos.offset };
    }
  }
  if (typeof docWithCaret.caretRangeFromPoint === "function") {
    const range = docWithCaret.caretRangeFromPoint(clientX, clientY);
    if (range?.startContainer) {
      return { node: range.startContainer, offset: range.startOffset };
    }
  }
  return null;
}

function findColumnByGeometry(
  codeContainer: Element,
  clientX: number,
  clientY: number,
): { readonly text: string; readonly col1Based: number } | null {
  const doc = codeContainer.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function" || typeof doc.createRange !== "function") {
    return null;
  }
  const walker = doc.createTreeWalker(codeContainer, 4 /* NodeFilter.SHOW_TEXT */);
  const chunks: string[] = [];
  let offset = 0;
  let matchedCol = -1;
  let node: Node | null = walker.nextNode();
  while (node !== null) {
    const content = node.textContent ?? "";
    if (content.length > 0 && matchedCol < 0) {
      const nodeRange = doc.createRange();
      nodeRange.selectNodeContents(node);
      const rect = nodeRange.getBoundingClientRect();
      if (
        rect.width > 0 &&
        clientY >= rect.top - 4 &&
        clientY <= rect.bottom + 4 &&
        clientX >= rect.left - 2 &&
        clientX <= rect.right + 2
      ) {
        let low = 0;
        let high = content.length - 1;
        while (low <= high) {
          const mid = (low + high) >> 1;
          const charRange = doc.createRange();
          charRange.setStart(node, mid);
          charRange.setEnd(node, mid + 1);
          const charRect = charRange.getBoundingClientRect();
          if (clientX < charRect.left) {
            high = mid - 1;
          } else if (clientX > charRect.right) {
            low = mid + 1;
          } else {
            matchedCol = offset + mid + 1;
            break;
          }
        }
        if (matchedCol < 0) {
          matchedCol = offset + Math.min(content.length, Math.max(1, low + 1));
        }
      }
    }
    chunks.push(content);
    offset += content.length;
    node = walker.nextNode();
  }
  const text = chunks.join("");
  if (!text || matchedCol < 1) return null;
  return { text, col1Based: matchedCol };
}

function rowSideOf(row: Element): "additions" | "deletions" | "context" {
  const lineType = row.getAttribute("data-line-type");
  if (lineType === "change-deletion") return "deletions";
  if (lineType === "change-addition") return "additions";
  if (row.closest("[data-deletions]") !== null && row.closest("[data-additions]") === null) {
    return "deletions";
  }
  return "context";
}

function findRowCodeContainer(row: Element): Element {
  return (
    row.querySelector("[data-column-content]") ?? row.querySelector("[data-line-content]") ?? row
  );
}

function computeOffsetInRow(
  codeContainer: Element,
  caretNode: Node,
  caretOffset: number,
): { readonly text: string; readonly col1Based: number } | null {
  const doc = codeContainer.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function") {
    const fallbackText = codeContainer.textContent ?? "";
    return fallbackText ? { text: fallbackText, col1Based: Math.max(1, caretOffset + 1) } : null;
  }
  const walker = doc.createTreeWalker(codeContainer, 4 /* NodeFilter.SHOW_TEXT */);
  let total = 0;
  let foundCol = -1;
  const chunks: string[] = [];
  let current: Node | null = walker.nextNode();
  while (current !== null) {
    const content = current.textContent ?? "";
    if (current === caretNode) {
      foundCol = total + Math.min(caretOffset, content.length) + 1;
    }
    chunks.push(content);
    total += content.length;
    current = walker.nextNode();
  }
  const text = chunks.join("");
  if (!text || foundCol < 1) return null;
  return { text, col1Based: foundCol };
}

function createRangeForColumns(
  codeContainer: Element,
  startCol1Based: number,
  endCol1Based: number,
): Range | null {
  const doc = codeContainer.ownerDocument;
  if (!doc || typeof doc.createTreeWalker !== "function" || typeof doc.createRange !== "function") {
    return null;
  }
  const startOffset = Math.max(0, startCol1Based - 1);
  const endOffset = Math.max(startOffset + 1, endCol1Based - 1);
  const walker = doc.createTreeWalker(codeContainer, 4 /* NodeFilter.SHOW_TEXT */);
  let offset = 0;
  let range: Range | null = null;
  let node: Node | null = walker.nextNode();
  while (node !== null) {
    const length = node.textContent?.length ?? 0;
    const nodeEnd = offset + length;
    if (range === null && startOffset < nodeEnd) {
      range = doc.createRange();
      range.setStart(node, Math.max(0, startOffset - offset));
    }
    if (range !== null && endOffset <= nodeEnd) {
      range.setEnd(node, Math.min(length, endOffset - offset));
      return range;
    }
    offset = nodeEnd;
    node = walker.nextNode();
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

function allSearchableRoots(container: HTMLElement | null): ParentNode[] {
  if (!container) return [];
  const roots: ParentNode[] = [container];
  for (const host of container.querySelectorAll("diffs-container")) {
    if (host.shadowRoot) roots.push(host.shadowRoot);
  }
  return roots;
}

export function highlightLineInPierreContainer(
  container: HTMLElement | null,
  line: number | undefined,
): boolean {
  if (!container) return false;
  const roots = allSearchableRoots(container);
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
      if (typeof row.scrollIntoView === "function") {
        row.scrollIntoView({ block: "center" });
      }
      return true;
    }
  }
  return false;
}

export function usePierreCodeNavigation({
  enabled,
  workspaceId,
  apiClient,
  nav,
  abaplintClient: externalAbaplintClient,
  files,
  targetEnv,
  profileId,
  inDiff = false,
  originEntry,
  highlightLine,
  hoverDecodeCache,
  hoverDebounceMs = 240,
  containerRef,
  resolveFileForNode,
  onJumpToLine,
}: UsePierreCodeNavigationOptions): UsePierreCodeNavigationResult {
  const ownedAbaplintClient = useAbaplintClient(
    externalAbaplintClient ? { useInlineEngine: true } : undefined,
  );
  const abaplintClient = externalAbaplintClient ?? ownedAbaplintClient;

  const [hoverTarget, setHoverTarget] = useState<PierreCodeHoverTarget | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [resolving, setResolving] = useState(false);

  const attachedRootsRef = useRef<Set<ParentNode>>(new Set());
  const cleanupsRef = useRef<Map<ParentNode, () => void>>(new Map());
  const lastTargetRef = useRef<PierreCodeHoverTarget | null>(null);
  const hoverKeyRef = useRef("");
  const previewAbortRef = useRef<AbortController | null>(null);
  const plainHoverTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const plainHoverAbortRef = useRef<AbortController | null>(null);
  const plainHoverSeqRef = useRef(0);
  const plainHoverKeyRef = useRef("");
  const navAbortRef = useRef<AbortController | null>(null);
  const statusTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const modActiveRef = useRef(false);
  const syncedFilesRef = useRef<readonly AbaplintVirtualFile[] | null>(null);
  const syncInFlightRef = useRef<{
    readonly files: readonly AbaplintVirtualFile[];
    readonly promise: Promise<void>;
  } | null>(null);

  const latestPropsRef = useRef({
    enabled,
    workspaceId,
    apiClient,
    nav,
    abaplintClient,
    files,
    targetEnv,
    profileId,
    inDiff,
    originEntry,
    hoverDecodeCache,
    hoverDebounceMs,
    resolveFileForNode,
    onJumpToLine,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps imperative shadow-root DOM listeners reading the latest React callbacks without tearing down listeners
  useEffect(() => {
    latestPropsRef.current = {
      enabled,
      workspaceId,
      apiClient,
      nav,
      abaplintClient,
      files,
      targetEnv,
      profileId,
      inDiff,
      originEntry,
      hoverDecodeCache,
      hoverDebounceMs,
      resolveFileForNode,
      onJumpToLine,
    };
  }, [
    abaplintClient,
    apiClient,
    enabled,
    files,
    hoverDebounceMs,
    hoverDecodeCache,
    inDiff,
    nav,
    onJumpToLine,
    originEntry,
    profileId,
    resolveFileForNode,
    targetEnv,
    workspaceId,
  ]);

  const ensureFilesSynced = useCallback(async (signal?: AbortSignal): Promise<void> => {
    if (signal?.aborted) return;
    const current = latestPropsRef.current;
    if (!current.enabled || current.files.length === 0) return;
    if (syncedFilesRef.current === current.files) return;
    if (syncInFlightRef.current && syncInFlightRef.current.files === current.files) {
      await syncInFlightRef.current.promise;
      return;
    }
    const targetFiles = current.files;
    // Do not bind the shared workspace sync to an ephemeral hover AbortSignal:
    // clicking clears hover and aborts previewAbortRef, which would otherwise
    // cancel the in-flight sync needed by performNavigation.
    const promise = current.abaplintClient
      .syncFiles(targetFiles, { replaceAll: false })
      .then(() => {
        syncedFilesRef.current = targetFiles;
      })
      .catch(() => {
        // Non-fatal: server-side sap.navigation.resolve remains available.
      })
      .finally(() => {
        if (syncInFlightRef.current?.promise === promise) {
          syncInFlightRef.current = null;
        }
      });
    syncInFlightRef.current = { files: targetFiles, promise };
    await promise;
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- highlights and scrolls to requested target line inside @pierre/diffs shadow roots
  useEffect(() => {
    if (!highlightLine || highlightLine < 1) return;
    highlightLineInPierreContainer(containerRef.current, highlightLine);
  }, [containerRef, highlightLine]);

  const showTransientStatus = useCallback((message: string) => {
    setStatusMessage(message);
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    statusTimerRef.current = setTimeout(() => {
      statusTimerRef.current = null;
      setStatusMessage((current) => (current === message ? null : current));
    }, 3_500);
  }, []);

  const setModifierVisualState = useCallback((active: boolean) => {
    if (modActiveRef.current === active) return;
    modActiveRef.current = active;
    for (const root of attachedRootsRef.current) {
      const host = root instanceof ShadowRoot ? root.host : (root as HTMLElement);
      if (host && typeof host.setAttribute === "function") {
        if (active) host.setAttribute("data-sap-nav-mod-active", "true");
        else host.removeAttribute("data-sap-nav-mod-active");
      }
      if (root instanceof ShadowRoot) {
        const wrapper = root.firstElementChild;
        if (wrapper) {
          if (active) wrapper.setAttribute("data-sap-nav-mod-active", "true");
          else wrapper.removeAttribute("data-sap-nav-mod-active");
        }
      }
    }
  }, []);

  const cancelPlainHover = useCallback(() => {
    if (plainHoverTimerRef.current) {
      clearTimeout(plainHoverTimerRef.current);
      plainHoverTimerRef.current = null;
    }
    plainHoverAbortRef.current?.abort();
    plainHoverAbortRef.current = null;
    plainHoverSeqRef.current += 1;
    plainHoverKeyRef.current = "";
  }, []);

  const clearHover = useCallback(() => {
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    cancelPlainHover();
    hoverKeyRef.current = "";
    setTokenCssHighlight(null);
    setHoverTarget(null);
  }, [cancelPlainHover]);

  const scrollToLine = useCallback(
    (line: number): boolean => highlightLineInPierreContainer(containerRef.current, line),
    [containerRef],
  );

  const performNavigation = useCallback(
    async (target: PierreCodeHoverTarget): Promise<boolean> => {
      const current = latestPropsRef.current;
      if (!current.enabled || !current.nav || !current.apiClient || !current.workspaceId) {
        return false;
      }
      navAbortRef.current?.abort();
      const controller = new AbortController();
      navAbortRef.current = controller;
      setResolving(true);
      try {
        await ensureFilesSynced(controller.signal);
        if (controller.signal.aborted) return false;
        const action = await resolveHybridCodeNavigation({
          filename: target.file.filename,
          line: target.line,
          lineText: target.lineText,
          token: target.token,
          abaplintClient: current.abaplintClient,
          apiClient: current.apiClient,
          workspaceId: current.workspaceId,
          profileId: current.profileId,
          targetEnv: current.targetEnv,
          objectType: target.file.objectType,
          objectName: target.file.objectName,
          inDiff: current.inDiff,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return false;
        const origin: SapNavigationEntryInput | undefined = current.originEntry
          ? {
              ...current.originEntry,
              line: target.line,
              scrollTop: containerRef.current?.scrollTop,
            }
          : {
              kind: current.inDiff ? "diff" : "source",
              file: target.file.relativePath ?? target.file.filename,
              objectType: target.file.objectType,
              objectName: target.file.objectName,
              method: target.file.method,
              line: target.line,
              scrollTop: containerRef.current?.scrollTop,
              targetEnv: current.targetEnv,
              label: target.file.objectName ?? target.file.filename,
            };
        return await executeCodeNavigationAction(action, {
          workspaceId: current.workspaceId,
          apiClient: current.apiClient,
          nav: current.nav,
          originEntry: origin,
          targetEnv: current.targetEnv,
          profileId: current.profileId,
          inDiff: current.inDiff,
          onJumpToLine: (line, col) => {
            if (current.onJumpToLine) {
              current.onJumpToLine(line, col);
            } else {
              highlightLineInPierreContainer(containerRef.current, line);
            }
          },
          onStatusMessage: showTransientStatus,
        });
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return false;
        return false;
      } finally {
        if (navAbortRef.current === controller) {
          navAbortRef.current = null;
          setResolving(false);
        }
      }
    },
    [containerRef, ensureFilesSynced, showTransientStatus],
  );

  const navigateActiveToken = useCallback(async (): Promise<boolean> => {
    const active = lastTargetRef.current;
    if (!active) return false;
    return performNavigation(active);
  }, [performNavigation]);

  const inspectPointerEvent = useCallback(
    (
      root: ParentNode,
      event: MouseEvent,
      opts?: { readonly updateHover?: boolean | undefined },
    ): PierreCodeHoverTarget | null => {
      const current = latestPropsRef.current;
      if (!current.enabled) return null;

      const composedTarget =
        (typeof event.composedPath === "function" ? event.composedPath()[0] : event.target) ??
        event.target;
      const targetEl =
        composedTarget instanceof Element
          ? composedTarget
          : composedTarget instanceof Node
            ? composedTarget.parentElement
            : null;
      const row = targetEl?.closest?.("[data-line]") ?? null;
      if (!row) return null;

      const lineNumber = Number(row.getAttribute("data-line"));
      if (!Number.isFinite(lineNumber) || lineNumber < 1) return null;

      const file = current.resolveFileForNode(root instanceof ShadowRoot ? root.host : row);
      if (!file) return null;

      const side = rowSideOf(row);
      const codeContainer = findRowCodeContainer(row);
      const caret = getCaretFromPoint(
        root instanceof ShadowRoot ? root : document,
        event.clientX,
        event.clientY,
      );

      let lineText = "";
      let col1Based = 1;
      if (caret && codeContainer.contains(caret.node)) {
        const computed = computeOffsetInRow(codeContainer, caret.node, caret.offset);
        if (computed) {
          lineText = computed.text;
          col1Based = computed.col1Based;
        }
      }
      if (!lineText) {
        const geometric = findColumnByGeometry(codeContainer, event.clientX, event.clientY);
        if (geometric) {
          lineText = geometric.text;
          col1Based = geometric.col1Based;
        }
      }
      if (!lineText) {
        const fallbackLines = side === "deletions" ? file.deletionLines : file.lines;
        lineText = fallbackLines?.[lineNumber - 1] ?? codeContainer.textContent ?? "";
        if (!lineText) return null;
      }

      const token = extractAbapTokenAtColumn(lineText, col1Based);
      if (!token) return null;

      const range = createRangeForColumns(codeContainer, token.startCol, token.endCol);
      const rect = range?.getBoundingClientRect() ?? targetEl?.getBoundingClientRect();
      if (!rect) return null;

      const anchorRect: SapCodeNavigationAnchorRect = {
        left: rect.left,
        top: rect.top,
        width: rect.width || Math.max(24, token.rawToken.length * 7.5),
        height: rect.height || 18,
      };
      const optimisticPreview = buildOptimisticNavigationPreview(token, {
        inDiff: current.inDiff,
        targetEnv: current.targetEnv,
      });
      const candidate: PierreCodeHoverTarget = {
        file,
        line: lineNumber,
        side,
        lineText,
        token,
        preview: optimisticPreview,
        anchorRect,
      };

      lastTargetRef.current = candidate;

      if (opts?.updateHover) {
        setTokenCssHighlight(range);
        const key = `${file.filename}:${side}:${lineNumber}:${token.startCol}:${token.endCol}`;
        if (hoverKeyRef.current !== key) {
          hoverKeyRef.current = key;
          setHoverTarget(candidate);
          previewAbortRef.current?.abort();
          const controller = new AbortController();
          previewAbortRef.current = controller;
          void ensureFilesSynced(controller.signal)
            .then(() => {
              if (controller.signal.aborted || hoverKeyRef.current !== key) {
                return null;
              }
              return resolveHybridCodeNavigation({
                filename: file.filename,
                line: lineNumber,
                lineText,
                token,
                abaplintClient: current.abaplintClient,
                apiClient: current.apiClient,
                workspaceId: current.workspaceId,
                profileId: current.profileId,
                targetEnv: current.targetEnv,
                objectType: file.objectType,
                objectName: file.objectName,
                inDiff: current.inDiff,
                signal: controller.signal,
                previewOnly: true,
              });
            })
            .then((resolved) => {
              if (!resolved || controller.signal.aborted || hoverKeyRef.current !== key) return;
              if (resolved.kind !== "notFound") {
                setHoverTarget((prev) =>
                  prev &&
                  prev.file.filename === file.filename &&
                  prev.line === lineNumber &&
                  prev.token.startCol === token.startCol
                    ? { ...prev, preview: resolved.preview }
                    : prev,
                );
              }
            })
            .catch(() => {
              // Keep optimistic preview when aborted or unavailable.
            });
        }
      }

      return candidate;
    },
    [ensureFilesSynced],
  );

  const schedulePlainHover = useCallback(
    (root: ParentNode, event: MouseEvent) => {
      const current = latestPropsRef.current;
      if (!current.enabled) return;

      const composedTarget =
        (typeof event.composedPath === "function" ? event.composedPath()[0] : event.target) ??
        event.target;
      const targetEl =
        composedTarget instanceof Element
          ? composedTarget
          : composedTarget instanceof Node
            ? composedTarget.parentElement
            : null;
      const row = targetEl?.closest?.("[data-line]") ?? null;
      if (!row) {
        if (plainHoverKeyRef.current || hoverKeyRef.current) clearHover();
        return;
      }

      const lineNumber = Number(row.getAttribute("data-line"));
      if (!Number.isFinite(lineNumber) || lineNumber < 1) {
        if (plainHoverKeyRef.current || hoverKeyRef.current) clearHover();
        return;
      }

      const file = current.resolveFileForNode(root instanceof ShadowRoot ? root.host : row);
      if (!file) {
        if (plainHoverKeyRef.current || hoverKeyRef.current) clearHover();
        return;
      }

      const side = rowSideOf(row);
      const codeContainer = findRowCodeContainer(row);
      const caret = getCaretFromPoint(
        root instanceof ShadowRoot ? root : document,
        event.clientX,
        event.clientY,
      );

      let lineText = "";
      let col1Based = 1;
      if (caret && codeContainer.contains(caret.node)) {
        const computed = computeOffsetInRow(codeContainer, caret.node, caret.offset);
        if (computed) {
          lineText = computed.text;
          col1Based = computed.col1Based;
        }
      }
      if (!lineText) {
        const geometric = findColumnByGeometry(codeContainer, event.clientX, event.clientY);
        if (geometric) {
          lineText = geometric.text;
          col1Based = geometric.col1Based;
        }
      }
      if (!lineText) {
        const fallbackLines = side === "deletions" ? file.deletionLines : file.lines;
        lineText = fallbackLines?.[lineNumber - 1] ?? codeContainer.textContent ?? "";
      }
      if (!lineText) {
        if (plainHoverKeyRef.current || hoverKeyRef.current) clearHover();
        return;
      }

      const decodeTarget = detectHoverDecodeTarget(lineText, col1Based, {
        objectType: file.objectType,
        objectName: file.objectName,
      });
      const token = decodeTarget ? null : extractAbapTokenAtColumn(lineText, col1Based);

      if (!decodeTarget && !token) {
        if (plainHoverKeyRef.current || hoverKeyRef.current) clearHover();
        return;
      }

      const startCol = decodeTarget ? decodeTarget.startCol : token!.startCol;
      const endCol = decodeTarget ? decodeTarget.endCol : token!.endCol;
      const rawToken = decodeTarget ? decodeTarget.rawToken : token!.rawToken;
      const hoverKey = `plain:${file.filename}:${side}:${lineNumber}:${startCol}:${endCol}`;
      if (plainHoverKeyRef.current === hoverKey) return;

      cancelPlainHover();
      plainHoverKeyRef.current = hoverKey;
      const seq = plainHoverSeqRef.current;

      const range = createRangeForColumns(codeContainer, startCol, endCol);
      const rect = range?.getBoundingClientRect() ?? targetEl?.getBoundingClientRect();
      if (!rect) return;

      const anchorRect: SapCodeNavigationAnchorRect = {
        left: rect.left,
        top: rect.top,
        width: rect.width || Math.max(24, rawToken.length * 7.5),
        height: rect.height || 18,
      };

      const syntheticToken: ExtractedAbapToken = token ?? {
        symbol: rawToken,
        rawToken,
        startCol,
        endCol,
        resolveCol: startCol,
        kindHint: "identifier",
        preferDdic: false,
      };

      plainHoverTimerRef.current = setTimeout(
        () => {
          plainHoverTimerRef.current = null;
          if (plainHoverSeqRef.current !== seq || modActiveRef.current) return;
          const latest = latestPropsRef.current;
          if (!latest.enabled) return;

          const controller = new AbortController();
          plainHoverAbortRef.current = controller;

          const resolveCard = async (): Promise<SapRichHoverCard | null> => {
            if (decodeTarget) {
              return decodeAbapHoverTarget({
                target: decodeTarget,
                apiClient: latest.apiClient,
                workspaceId: latest.workspaceId,
                profileId: latest.profileId,
                targetEnv: latest.targetEnv,
                cache: latest.hoverDecodeCache,
                signal: controller.signal,
              });
            }

            if (!token) return null;
            let hoverInfo = null;
            try {
              await ensureFilesSynced(controller.signal);
              if (controller.signal.aborted) return null;
              hoverInfo = await latest.abaplintClient.getHoverInfo(
                { filename: file.filename, line: lineNumber, col: token.resolveCol },
                { signal: controller.signal, cancelPreviousKey: "plain-hover" },
              );
            } catch {
              // Fall back to local line declaration lookup.
            }
            if (controller.signal.aborted) return null;
            const fallbackLines = side === "deletions" ? file.deletionLines : file.lines;
            const localFallback = hoverInfo?.found
              ? null
              : findLocalDeclarationFallback(fallbackLines, token.symbol);
            return buildRichHoverCard({
              hoverInfo,
              localFallback,
              canNavigate: Boolean(latest.nav && latest.apiClient && latest.workspaceId),
            });
          };

          void resolveCard()
            .then((card) => {
              if (
                !card ||
                controller.signal.aborted ||
                plainHoverSeqRef.current !== seq ||
                modActiveRef.current
              ) {
                return;
              }
              const basePreview = buildOptimisticNavigationPreview(syntheticToken, {
                inDiff: latest.inDiff,
                targetEnv: latest.targetEnv,
              });
              setHoverTarget({
                file,
                line: lineNumber,
                side,
                lineText,
                token: syntheticToken,
                preview: { ...basePreview, richCard: card },
                richCard: card,
                anchorRect,
              });
            })
            .catch(() => {
              // Ignore aborted or failed hover lookups.
            });
        },
        Math.max(0, current.hoverDebounceMs),
      );
    },
    [cancelPlainHover, clearHover, ensureFilesSynced],
  );

  const attachRoot = useCallback(
    (root: ParentNode | null) => {
      if (!root || attachedRootsRef.current.has(root)) return;

      const onMouseMove = (event: Event) => {
        const mouse = event as MouseEvent;
        const modHeld = mouse.metaKey || mouse.ctrlKey;
        setModifierVisualState(modHeld);
        if (!modHeld) {
          // Track hovered token silently so pressing F12 jumps even without holding Cmd/Ctrl.
          inspectPointerEvent(root, mouse, { updateHover: false });
          if (hoverKeyRef.current) {
            hoverKeyRef.current = "";
            setTokenCssHighlight(null);
            setHoverTarget(null);
          }
          schedulePlainHover(root, mouse);
          return;
        }
        cancelPlainHover();
        const matched = inspectPointerEvent(root, mouse, { updateHover: true });
        if (!matched) clearHover();
      };

      const onMouseLeave = () => {
        clearHover();
      };

      const onScroll = () => {
        clearHover();
      };

      const onClick = (event: Event) => {
        const mouse = event as MouseEvent;
        if (!(mouse.metaKey || mouse.ctrlKey)) return;
        const target = inspectPointerEvent(root, mouse, { updateHover: false });
        if (!target) return;
        mouse.preventDefault();
        mouse.stopPropagation();
        clearHover();
        void performNavigation(target);
      };

      root.addEventListener("mousemove", onMouseMove);
      root.addEventListener("mouseleave", onMouseLeave);
      root.addEventListener("scroll", onScroll, true);
      root.addEventListener("click", onClick, true);

      attachedRootsRef.current.add(root);
      cleanupsRef.current.set(root, () => {
        root.removeEventListener("mousemove", onMouseMove);
        root.removeEventListener("mouseleave", onMouseLeave);
        root.removeEventListener("scroll", onScroll, true);
        root.removeEventListener("click", onClick, true);
      });
    },
    [
      cancelPlainHover,
      clearHover,
      inspectPointerEvent,
      performNavigation,
      schedulePlainHover,
      setModifierVisualState,
    ],
  );

  const attachShadowRoot = useCallback(
    (hostElement: HTMLElement | null) => {
      if (!hostElement) return;
      const root: ParentNode = hostElement.shadowRoot ?? hostElement;
      attachRoot(root);
      if (highlightLine && highlightLine > 0) {
        highlightLineInPierreContainer(containerRef.current, highlightLine);
      }
    },
    [attachRoot, containerRef, highlightLine],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches container fallback listeners and global Cmd/Ctrl/F12 keyboard listeners for code navigation
  useEffect(() => {
    if (!enabled) return;
    const container = containerRef.current;
    if (container) {
      attachRoot(container);
      for (const host of container.querySelectorAll("diffs-container")) {
        if (host instanceof HTMLElement) {
          attachShadowRoot(host);
        }
      }
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "Control") {
        setModifierVisualState(true);
        return;
      }
      if (
        event.key === "F12" &&
        !event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey
      ) {
        const active = lastTargetRef.current;
        if (!active) return;
        const containerEl = containerRef.current;
        const activeEl = document.activeElement;
        const targetInContainer =
          !containerEl ||
          containerEl.contains(activeEl) ||
          activeEl === document.body ||
          hoverKeyRef.current.length > 0;
        if (!targetInContainer) return;
        event.preventDefault();
        clearHover();
        void performNavigation(active);
      }
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === "Meta" || event.key === "Control") {
        setModifierVisualState(false);
        clearHover();
      }
    };

    const onBlur = () => {
      setModifierVisualState(false);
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
      setModifierVisualState(false);
      if (statusTimerRef.current) {
        clearTimeout(statusTimerRef.current);
        statusTimerRef.current = null;
      }
      for (const cleanup of cleanupsRef.current.values()) {
        cleanup();
      }
      cleanupsRef.current.clear();
      attachedRootsRef.current.clear();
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
    setModifierVisualState,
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
