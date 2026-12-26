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

const MAX_MATCHES = 5_000;
const sectionRoot = (s: Element): ParentNode => s.querySelector("diffs-container")?.shadowRoot ?? s;
const codeRoots = (c: ParentNode): ParentNode[] =>
  [...c.querySelectorAll("section[id^='sap-diff-file-']")].map(sectionRoot);

function hunkFirstChangeLines(hunk: Hunk) {
  let additionLine = hunk.additionStart;
  let deletionLine = hunk.deletionStart;
  for (const c of hunk.hunkContent) {
    if (c.type !== "context") return { additionLine, deletionLine };
    additionLine += c.lines;
    deletionLine += c.lines;
  }
  return { additionLine: hunk.additionStart, deletionLine: hunk.deletionStart };
}

export const buildDiffHunkTargets = (
  files: readonly DiffCodeFile[],
  hiddenPaths: ReadonlySet<string>,
): DiffHunkTarget[] =>
  files.flatMap((f, fileIndex) =>
    hiddenPaths.has(f.path)
      ? []
      : f.fileDiff.hunks.map((h, hunkIndex) => ({
          fileIndex,
          hunkIndex,
          path: f.path,
          ...hunkFirstChangeLines(h),
        })),
  );

function scanLine(
  text: string,
  needle: string,
  out: DiffSearchMatch[],
  meta: Omit<DiffSearchMatch, "index" | "startOffset" | "endOffset">,
) {
  if (!text || out.length >= MAX_MATCHES) return;
  const lowered = text.toLocaleLowerCase();
  for (let cur = 0; cur <= lowered.length - needle.length && out.length < MAX_MATCHES;) {
    const found = lowered.indexOf(needle, cur);
    if (found < 0) break;
    out.push({ ...meta, index: out.length, startOffset: found, endOffset: found + needle.length });
    cur = found + Math.max(1, needle.length);
  }
}

export function collectDiffSearchMatches(
  files: readonly DiffCodeFile[],
  hiddenPaths: ReadonlySet<string>,
  query: string,
): DiffSearchMatch[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [];
  const out: DiffSearchMatch[] = [];
  files.forEach((file, fileIndex) => {
    if (hiddenPaths.has(file.path) || out.length >= MAX_MATCHES) return;
    const { hunks, additionLines, deletionLines } = file.fileDiff;
    for (const h of hunks) {
      let add = h.additionStart;
      let del = h.deletionStart;
      for (const c of h.hunkContent) {
        if (c.type === "context") {
          for (let i = 0; i < c.lines; i += 1)
            scanLine(
              additionLines[c.additionLineIndex + i] ??
                deletionLines[c.deletionLineIndex + i] ??
                "",
              needle,
              out,
              { fileIndex, path: file.path, lineNumber: add + i, side: "context" },
            );
          add += c.lines;
          del += c.lines;
        } else {
          for (let i = 0; i < c.deletions; i += 1)
            scanLine(deletionLines[c.deletionLineIndex + i] ?? "", needle, out, {
              fileIndex,
              path: file.path,
              lineNumber: del + i,
              side: "deletions",
            });
          for (let i = 0; i < c.additions; i += 1)
            scanLine(additionLines[c.additionLineIndex + i] ?? "", needle, out, {
              fileIndex,
              path: file.path,
              lineNumber: add + i,
              side: "additions",
            });
          del += c.deletions;
          add += c.additions;
        }
      }
    }
  });
  return out;
}

export function clearDiffSearchHighlights(container?: ParentNode | null): void {
  if (!container) return;
  for (const root of codeRoots(container)) {
    for (const el of root.querySelectorAll("[data-sap-find-match], [data-sap-find-current]")) {
      el.removeAttribute("data-sap-find-match");
      el.removeAttribute("data-sap-find-current");
    }
  }
}

export function applyDiffSearchHighlights(
  container: ParentNode,
  matches: readonly DiffSearchMatch[],
  activeMatchIndex: number,
  options?: { readonly scrollIntoView?: boolean | undefined },
): Element | null {
  clearDiffSearchHighlights(container);
  if (!matches.length) return null;
  let activeEl: Element | null = null;
  const byKey = new Map<string, DiffSearchMatch[]>();
  const fileIndexes = new Set<number>();
  for (const m of matches) {
    fileIndexes.add(m.fileIndex);
    const k = `${m.fileIndex}:${m.side}:${m.lineNumber}`;
    byKey.set(k, [...(byKey.get(k) ?? []), m]);
  }
  for (const fileIndex of fileIndexes) {
    const section = container.querySelector(`#sap-diff-file-${fileIndex}`);
    if (!section) continue;
    for (const row of sectionRoot(section).querySelectorAll("[data-line][data-line-type]")) {
      const line = Number(row.getAttribute("data-line"));
      if (!Number.isFinite(line)) continue;
      const lt = row.getAttribute("data-line-type");
      const side =
        lt === "change-deletion" ? "deletions" : lt === "change-addition" ? "additions" : "context";
      const rowMatches =
        byKey.get(`${fileIndex}:${side}:${line}`) ??
        (lt === "context" ? byKey.get(`${fileIndex}:context:${line}`) : undefined);
      if (!rowMatches?.length) continue;
      row.setAttribute("data-sap-find-match", "true");
      if (rowMatches.some((i) => i.index === activeMatchIndex)) {
        row.setAttribute("data-sap-find-current", "true");
        activeEl ??= row;
      }
    }
  }
  if (options?.scrollIntoView !== false) activeEl?.scrollIntoView?.({ block: "center" });
  return activeEl;
}

export function scrollToDiffHunk(container: ParentNode, target: DiffHunkTarget): Element | null {
  for (const root of codeRoots(container))
    for (const el of root.querySelectorAll("[data-sap-active-hunk]"))
      el.removeAttribute("data-sap-active-hunk");
  const section = container.querySelector(`#sap-diff-file-${target.fileIndex}`);
  if (!section) return null;
  const root = sectionRoot(section);
  const chosen =
    root.querySelector(`[data-line="${target.additionLine}"][data-line-type="change-addition"]`) ??
    root.querySelector(`[data-line="${target.deletionLine}"][data-line-type="change-deletion"]`) ??
    root.querySelector(`[data-line="${target.additionLine}"][data-line-type]`) ??
    root.querySelector(`[data-line="${target.deletionLine}"][data-line-type]`) ??
    root.querySelectorAll("[data-separator]")[target.hunkIndex] ??
    section;
  chosen.setAttribute("data-sap-active-hunk", "true");
  chosen.scrollIntoView?.({ block: chosen === section ? "start" : "center" });
  return chosen;
}
