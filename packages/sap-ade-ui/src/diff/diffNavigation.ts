import type { FileDiffMetadata, Hunk } from "@pierre/diffs";

export interface DiffCodeFile {
  readonly path: string;
  readonly fileDiff: FileDiffMetadata;
}

export interface DiffHunkTarget {
  readonly fileIndex: number;
  readonly hunkIndex: number;
  readonly path: string;
  readonly additionLine: number;
  readonly deletionLine: number;
}

export interface DiffSearchMatch {
  readonly index: number;
  readonly fileIndex: number;
  readonly path: string;
  readonly lineNumber: number;
  readonly side: "additions" | "deletions" | "context";
  readonly startOffset: number;
  readonly endOffset: number;
}

const MAX_DIFF_SEARCH_MATCHES = 5_000;
const HIGHLIGHT_MATCH_NAME = "sap-diff-find";
const HIGHLIGHT_CURRENT_NAME = "sap-diff-find-current";

function hunkFirstChangeLines(hunk: Hunk): {
  readonly additionLine: number;
  readonly deletionLine: number;
} {
  let addLine = hunk.additionStart;
  let delLine = hunk.deletionStart;
  for (const content of hunk.hunkContent) {
    if (content.type === "context") {
      addLine += content.lines;
      delLine += content.lines;
      continue;
    }
    return { additionLine: addLine, deletionLine: delLine };
  }
  return { additionLine: hunk.additionStart, deletionLine: hunk.deletionStart };
}

export function buildDiffHunkTargets(
  files: readonly DiffCodeFile[],
  hiddenPaths: ReadonlySet<string>,
): DiffHunkTarget[] {
  const targets: DiffHunkTarget[] = [];
  files.forEach((file, fileIndex) => {
    if (hiddenPaths.has(file.path)) return;
    file.fileDiff.hunks.forEach((hunk, hunkIndex) => {
      const { additionLine, deletionLine } = hunkFirstChangeLines(hunk);
      targets.push({
        fileIndex,
        hunkIndex,
        path: file.path,
        additionLine,
        deletionLine,
      });
    });
  });
  return targets;
}

function scanLineMatches(
  text: string,
  needle: string,
  out: DiffSearchMatch[],
  meta: Omit<DiffSearchMatch, "index" | "startOffset" | "endOffset">,
): void {
  if (!text || out.length >= MAX_DIFF_SEARCH_MATCHES) return;
  const lowered = text.toLocaleLowerCase();
  let cursor = 0;
  while (cursor <= lowered.length - needle.length && out.length < MAX_DIFF_SEARCH_MATCHES) {
    const found = lowered.indexOf(needle, cursor);
    if (found < 0) break;
    out.push({
      ...meta,
      index: out.length,
      startOffset: found,
      endOffset: found + needle.length,
    });
    cursor = found + Math.max(1, needle.length);
  }
}

export function collectDiffSearchMatches(
  files: readonly DiffCodeFile[],
  hiddenPaths: ReadonlySet<string>,
  query: string,
): DiffSearchMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const matches: DiffSearchMatch[] = [];

  files.forEach((file, fileIndex) => {
    if (hiddenPaths.has(file.path) || matches.length >= MAX_DIFF_SEARCH_MATCHES) return;
    const { hunks, additionLines, deletionLines } = file.fileDiff;
    for (const hunk of hunks) {
      let addLine = hunk.additionStart;
      let delLine = hunk.deletionStart;
      for (const content of hunk.hunkContent) {
        if (content.type === "context") {
          for (let i = 0; i < content.lines; i += 1) {
            const text =
              additionLines[content.additionLineIndex + i] ??
              deletionLines[content.deletionLineIndex + i] ??
              "";
            scanLineMatches(text, needle, matches, {
              fileIndex,
              path: file.path,
              lineNumber: addLine + i,
              side: "context",
            });
          }
          addLine += content.lines;
          delLine += content.lines;
          continue;
        }
        for (let i = 0; i < content.deletions; i += 1) {
          const text = deletionLines[content.deletionLineIndex + i] ?? "";
          scanLineMatches(text, needle, matches, {
            fileIndex,
            path: file.path,
            lineNumber: delLine + i,
            side: "deletions",
          });
        }
        for (let i = 0; i < content.additions; i += 1) {
          const text = additionLines[content.additionLineIndex + i] ?? "";
          scanLineMatches(text, needle, matches, {
            fileIndex,
            path: file.path,
            lineNumber: addLine + i,
            side: "additions",
          });
        }
        delLine += content.deletions;
        addLine += content.additions;
      }
    }
  });

  return matches;
}

function sectionCodeRoot(section: Element): ParentNode {
  const host = section.querySelector("diffs-container");
  return host?.shadowRoot ?? section;
}

function allCodeRoots(container: ParentNode): ParentNode[] {
  const roots: ParentNode[] = [];
  for (const section of container.querySelectorAll("section[id^='sap-diff-file-']")) {
    roots.push(sectionCodeRoot(section));
  }
  return roots;
}

function clearCssHighlights(): void {
  const css = (globalThis as { readonly CSS?: { readonly highlights?: Map<string, unknown> } }).CSS;
  if (!css?.highlights) return;
  css.highlights.delete(HIGHLIGHT_MATCH_NAME);
  css.highlights.delete(HIGHLIGHT_CURRENT_NAME);
}

function paintTextRanges(
  row: Element,
  matches: readonly DiffSearchMatch[],
  activeMatchIndex: number,
  matchRanges: Range[],
  currentRanges: Range[],
): void {
  const doc = row.ownerDocument;
  if (typeof doc?.createTreeWalker !== "function" || typeof doc?.createRange !== "function") {
    return;
  }
  const walker = doc.createTreeWalker(row, 4 /* NodeFilter.SHOW_TEXT */);
  let offset = 0;
  let matchCursor = 0;
  let pendingRange: Range | null = null;
  let node: Node | null = walker.nextNode();

  while (node !== null && matchCursor < matches.length) {
    const length = node.textContent?.length ?? 0;
    const end = offset + length;
    while (matchCursor < matches.length) {
      const match = matches[matchCursor]!;
      if (match.startOffset >= end) break;
      if (pendingRange === null) {
        pendingRange = doc.createRange();
        pendingRange.setStart(node, Math.max(0, match.startOffset - offset));
      }
      if (match.endOffset > end) break;
      pendingRange.setEnd(node, Math.min(length, match.endOffset - offset));
      if (match.index === activeMatchIndex) {
        currentRanges.push(pendingRange);
      } else {
        matchRanges.push(pendingRange);
      }
      pendingRange = null;
      matchCursor += 1;
    }
    offset = end;
    node = walker.nextNode();
  }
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

export function applyDiffSearchHighlights(
  container: ParentNode,
  matches: readonly DiffSearchMatch[],
  activeMatchIndex: number,
  options?: { readonly scrollIntoView?: boolean | undefined },
): Element | null {
  for (const root of allCodeRoots(container)) {
    for (const el of root.querySelectorAll("[data-sap-find-match], [data-sap-find-current]")) {
      el.removeAttribute("data-sap-find-match");
      el.removeAttribute("data-sap-find-current");
    }
  }
  clearCssHighlights();
  if (matches.length === 0) return null;

  const byFile = new Map<number, DiffSearchMatch[]>();
  for (const match of matches) {
    const bucket = byFile.get(match.fileIndex);
    if (bucket) bucket.push(match);
    else byFile.set(match.fileIndex, [match]);
  }

  const matchRanges: Range[] = [];
  const currentRanges: Range[] = [];
  let activeElement: Element | null = null;

  for (const [fileIndex, fileMatches] of byFile) {
    const section = container.querySelector(`#sap-diff-file-${fileIndex}`);
    if (!section) continue;
    const root = sectionCodeRoot(section);
    const byKey = new Map<string, DiffSearchMatch[]>();
    for (const match of fileMatches) {
      const key = `${match.side}:${match.lineNumber}`;
      const list = byKey.get(key);
      if (list) list.push(match);
      else byKey.set(key, [match]);
    }
    for (const row of root.querySelectorAll("[data-line][data-line-type]")) {
      const lineNumber = Number(row.getAttribute("data-line"));
      if (!Number.isFinite(lineNumber)) continue;
      const side = rowSideOf(row);
      const lineType = row.getAttribute("data-line-type");
      const exact = byKey.get(`${side}:${lineNumber}`);
      const contextFallback =
        !exact && lineType === "context" ? byKey.get(`context:${lineNumber}`) : undefined;
      const rowMatches = exact ?? contextFallback;
      if (!rowMatches || rowMatches.length === 0) continue;
      row.setAttribute("data-sap-find-match", "true");
      const hasCurrent = rowMatches.some((item) => item.index === activeMatchIndex);
      if (hasCurrent) {
        row.setAttribute("data-sap-find-current", "true");
        if (activeElement === null) activeElement = row;
      }
      paintTextRanges(row, rowMatches, activeMatchIndex, matchRanges, currentRanges);
    }
  }

  const win = globalThis as {
    readonly CSS?: { readonly highlights?: Map<string, unknown> };
    readonly Highlight?: new (...ranges: Range[]) => { priority?: number };
  };
  if (win.CSS?.highlights && typeof win.Highlight === "function") {
    if (matchRanges.length > 0) {
      win.CSS.highlights.set(HIGHLIGHT_MATCH_NAME, new win.Highlight(...matchRanges));
    }
    if (currentRanges.length > 0) {
      const currentHighlight = new win.Highlight(...currentRanges);
      currentHighlight.priority = 1;
      win.CSS.highlights.set(HIGHLIGHT_CURRENT_NAME, currentHighlight);
    }
  }

  if (
    options?.scrollIntoView !== false &&
    activeElement &&
    typeof activeElement.scrollIntoView === "function"
  ) {
    activeElement.scrollIntoView({ block: "center" });
  }
  return activeElement;
}

export function clearDiffSearchHighlights(container?: ParentNode | null): void {
  if (container) {
    for (const root of allCodeRoots(container)) {
      for (const el of root.querySelectorAll("[data-sap-find-match], [data-sap-find-current]")) {
        el.removeAttribute("data-sap-find-match");
        el.removeAttribute("data-sap-find-current");
      }
    }
  }
  clearCssHighlights();
}

export function scrollToDiffHunk(container: ParentNode, target: DiffHunkTarget): Element | null {
  for (const root of allCodeRoots(container)) {
    for (const el of root.querySelectorAll("[data-sap-active-hunk]")) {
      el.removeAttribute("data-sap-active-hunk");
    }
  }
  const section = container.querySelector(`#sap-diff-file-${target.fileIndex}`);
  if (!section) return null;
  const root = sectionCodeRoot(section);

  const candidates: Array<Element | null> = [
    root.querySelector(`[data-line="${target.additionLine}"][data-line-type="change-addition"]`),
    root.querySelector(`[data-line="${target.deletionLine}"][data-line-type="change-deletion"]`),
    root.querySelector(`[data-line="${target.additionLine}"][data-line-type]`),
    root.querySelector(`[data-line="${target.deletionLine}"][data-line-type]`),
  ];

  let chosen = candidates.find((candidate): candidate is Element => candidate !== null) ?? null;
  if (!chosen) {
    const separators = root.querySelectorAll("[data-separator]");
    chosen =
      separators[target.hunkIndex] ??
      (target.hunkIndex > 0 ? separators[target.hunkIndex - 1] : null) ??
      section;
  }

  chosen.setAttribute("data-sap-active-hunk", "true");
  if (typeof chosen.scrollIntoView === "function") {
    chosen.scrollIntoView({ block: chosen === section ? "start" : "center" });
  }
  return chosen;
}
