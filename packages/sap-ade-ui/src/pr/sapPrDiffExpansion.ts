import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import type { SapPrDiffFileContentsResult } from "../core/sapRpcTypes";
import { stripGitDiffPrefix } from "./sapDiffObjectLabel";

const EXPAND_FAILED_ATTR = "data-expand-failed";
const EXPAND_FAILURE_NOTE_ATTR = "data-expand-failure-note";

const VISIBLE_SEPARATOR = `:is([data-unified], [data-deletions]) [data-gutter] :is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]`;

/**
 * Shadow-DOM rules for `@pierre/diffs` when loading full file contents fails.
 * Scoped strictly to visible gutter separators so duplicate split/content separators stay hidden.
 */
export const SAP_DIFF_EXPAND_FAILED_CSS = `
:host([${EXPAND_FAILED_ATTR}]) :is([data-expand-button], [data-expand-all-button]) {
  display: none;
}
:host([${EXPAND_FAILED_ATTR}]) ${VISIBLE_SEPARATOR} :is([data-separator-wrapper], [data-separator-wrapper][data-separator-multi-button]) {
  display: flex;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto;
}
:host([${EXPAND_FAILED_ATTR}]) [data-overflow="scroll"] [data-deletions] [data-gutter] :is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index] :is([data-separator-wrapper], [data-separator-wrapper][data-separator-multi-button]) {
  width: 100cqi;
}
:host([${EXPAND_FAILED_ATTR}]) [data-overflow="wrap"] [data-deletions] [data-gutter] :is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index] :is([data-separator-wrapper], [data-separator-wrapper][data-separator-multi-button]) {
  display: grid;
  grid-template-columns: auto;
  grid-template-rows: auto;
}
:host([${EXPAND_FAILED_ATTR}]) ${VISIBLE_SEPARATOR} [data-separator-content] {
  grid-area: auto;
  flex: 1 1 auto;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  min-width: 0;
  width: 100%;
  border-top-left-radius: 6px;
  border-bottom-left-radius: 6px;
  cursor: default;
  pointer-events: none;
}
:host([${EXPAND_FAILED_ATTR}]) [data-overflow="wrap"] [data-deletions] [data-gutter] :is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index] [data-separator-content] {
  min-width: min-content;
  width: auto;
}
:host([${EXPAND_FAILED_ATTR}]) ${VISIBLE_SEPARATOR} [data-unmodified-lines] {
  flex-shrink: 0;
  pointer-events: none;
}
:host([${EXPAND_FAILED_ATTR}]) ${VISIBLE_SEPARATOR} [data-separator-content]:hover {
  background-color: var(--diffs-bg-separator) !important;
  color: var(--diffs-fg-number) !important;
  text-decoration: none !important;
  cursor: default !important;
}
[${EXPAND_FAILURE_NOTE_ATTR}] {
  color: var(--color-warning-foreground, var(--diffs-fg-number));
  font-size: 0.92em;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  pointer-events: auto;
  cursor: default;
}`;

function splitLines(contents: string): readonly string[] {
  const lines: string[] = [];
  let start = 0;
  for (let end = contents.indexOf("\n"); end !== -1; end = contents.indexOf("\n", start)) {
    lines.push(contents.slice(start, end + 1));
    start = end + 1;
  }
  if (start < contents.length) lines.push(contents.slice(start));
  return lines;
}

function sameLine(patchLine: string | undefined, fileLine: string | undefined): boolean {
  return (
    patchLine !== undefined &&
    fileLine !== undefined &&
    (patchLine === fileLine || patchLine.replace(/\s/g, "") === fileLine.replace(/\s/g, ""))
  );
}

function hunkSideEnd(start: number, count: number): number {
  return start - (count === 0 ? 0 : 1) + count;
}

function hunkSideMatches(
  patchLines: readonly string[],
  patchIndex: number,
  fileLines: readonly string[],
  start: number,
  count: number,
): boolean {
  const fileIndex = hunkSideEnd(start, count) - count;
  for (let offset = 0; offset < count; offset += 1) {
    if (!sameLine(patchLines[patchIndex + offset], fileLines[fileIndex + offset])) return false;
  }
  return true;
}

export function reproducesSapPatch(
  fileDiff: FileDiffMetadata,
  beforeContent: string,
  afterContent: string,
): boolean {
  const lastHunk = fileDiff.hunks.at(-1);
  if (lastHunk === undefined) return true;
  const oldLines = splitLines(beforeContent);
  const newLines = splitLines(afterContent);
  const hunksMatch = fileDiff.hunks.every(
    (hunk) =>
      hunkSideMatches(
        fileDiff.deletionLines,
        hunk.deletionLineIndex,
        oldLines,
        hunk.deletionStart,
        hunk.deletionCount,
      ) &&
      hunkSideMatches(
        fileDiff.additionLines,
        hunk.additionLineIndex,
        newLines,
        hunk.additionStart,
        hunk.additionCount,
      ),
  );
  return (
    hunksMatch &&
    oldLines.length - hunkSideEnd(lastHunk.deletionStart, lastHunk.deletionCount) ===
      newLines.length - hunkSideEnd(lastHunk.additionStart, lastHunk.additionCount)
  );
}

export type SapPrLoadDiffFileContents = (input: {
  readonly path: string;
  readonly commitOid?: string | undefined;
}) => Promise<SapPrDiffFileContentsResult>;

export function createSapDiffFileContentsLoader(
  loadFileContents: SapPrLoadDiffFileContents,
  options: {
    readonly commitOid?: string | null | undefined;
    readonly cacheKey: string;
  },
): FileDiffContentsLoader {
  return async (fileDiff) => {
    const newPath = stripGitDiffPrefix(fileDiff.name || fileDiff.prevName || "");
    const oldPath = fileDiff.prevName ? stripGitDiffPrefix(fileDiff.prevName) : newPath;
    const result = await loadFileContents({
      path: newPath,
      ...(options.commitOid ? { commitOid: options.commitOid } : {}),
    });
    if (result.binary) {
      throw new Error("Неизменённые строки недоступны для бинарного файла.");
    }
    const newFile = {
      name: newPath,
      contents: result.afterContent,
      cacheKey: `${options.cacheKey}:new:${newPath}`,
    };
    if (fileDiff.type === "rename-pure") {
      return { oldFile: null, newFile };
    }
    if (!reproducesSapPatch(fileDiff, result.beforeContent, result.afterContent)) {
      throw new Error(
        result.truncated
          ? "Файл слишком большой для полного раскрытия контекста."
          : "Файл изменился с момента загрузки диффа. Обновите дифф, чтобы раскрыть контекст.",
      );
    }
    return {
      oldFile: {
        name: oldPath,
        contents: result.beforeContent,
        cacheKey: `${options.cacheKey}:old:${oldPath}`,
      },
      newFile,
    };
  };
}

function failureKey(scopeKey: string, fileDiff: FileDiffMetadata): string {
  return `${scopeKey}\0${fileDiff.cacheKey ?? fileDiff.name}`;
}

function errorMessage(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "detail" in error) {
    const detail = (error as { readonly detail?: unknown }).detail;
    if (typeof detail === "string" && detail.trim().length > 0) {
      return detail.trim();
    }
  }
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : fallback;
}

export function applySapExpandFailure(fileContainer: HTMLElement, message: string | null): void {
  fileContainer.toggleAttribute(EXPAND_FAILED_ATTR, message !== null);
  const root = fileContainer.shadowRoot;
  if (root === null) return;
  const existing = root.querySelectorAll(`[${EXPAND_FAILURE_NOTE_ATTR}]`);
  if (message === null) {
    for (const node of existing) node.remove();
    return;
  }
  const contents = Array.from(
    root.querySelectorAll(
      `:is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index] [data-separator-content]`,
    ),
  ).filter((content) => content.closest("[data-additions], [data-content]") === null);
  for (const node of existing) {
    if (!node.parentElement || !contents.includes(node.parentElement)) {
      node.remove();
    }
  }
  for (const content of contents) {
    let note = content.querySelector<HTMLElement>(`[${EXPAND_FAILURE_NOTE_ATTR}]`);
    if (note === null) {
      note = fileContainer.ownerDocument.createElement("span");
      note.setAttribute(EXPAND_FAILURE_NOTE_ATTR, "");
      note.setAttribute("role", "status");
      content.append(note);
    }
    if (note.textContent !== message) {
      note.textContent = message;
    }
    if (note.getAttribute("title") !== message) {
      note.setAttribute("title", message);
    }
  }
}

export interface SapDiffExpandFailureTracker {
  getFailure(scopeKey: string, fileDiff: FileDiffMetadata): string | null;
  apply(fileContainer: HTMLElement, fileDiff: unknown, scopeKey: string, phase?: string): void;
  clear(scopeKey?: string): void;
  wrapLoader(
    scopeKey: string,
    load: FileDiffContentsLoader,
    options: {
      readonly fallbackMessage: string;
      readonly onFailure: (message: string) => void;
    },
  ): FileDiffContentsLoader;
}

function isFileDiffMetadata(value: unknown): value is FileDiffMetadata {
  return typeof value === "object" && value !== null && "name" in value;
}

export function createSapDiffExpandFailureTracker(): SapDiffExpandFailureTracker {
  const failures = new Map<string, string>();
  const containers = new Map<string, Set<HTMLElement>>();
  const containerKeys = new WeakMap<HTMLElement, string>();
  let epoch = 0;

  const detachContainer = (fileContainer: HTMLElement): void => {
    const previousKey = containerKeys.get(fileContainer);
    if (previousKey === undefined) return;
    const set = containers.get(previousKey);
    if (set !== undefined) {
      set.delete(fileContainer);
      if (set.size === 0) containers.delete(previousKey);
    }
    containerKeys.delete(fileContainer);
  };

  return {
    getFailure(scopeKey, fileDiff) {
      return failures.get(failureKey(scopeKey, fileDiff)) ?? null;
    },

    apply(fileContainer, fileDiff, scopeKey, phase) {
      detachContainer(fileContainer);
      if (phase === "unmount" || !isFileDiffMetadata(fileDiff)) {
        applySapExpandFailure(fileContainer, null);
        return;
      }
      const key = failureKey(scopeKey, fileDiff);
      let set = containers.get(key);
      if (set === undefined) {
        set = new Set();
        containers.set(key, set);
      }
      set.add(fileContainer);
      containerKeys.set(fileContainer, key);
      applySapExpandFailure(fileContainer, failures.get(key) ?? null);
    },

    clear(_scopeKey) {
      epoch += 1;
      failures.clear();
      for (const [key, set] of containers) {
        for (const container of set) {
          applySapExpandFailure(container, null);
          if (!container.isConnected) {
            set.delete(container);
            containerKeys.delete(container);
          }
        }
        if (set.size === 0) containers.delete(key);
      }
    },

    wrapLoader(scopeKey, load, options) {
      return async (fileDiff) => {
        const key = failureKey(scopeKey, fileDiff);
        const existing = failures.get(key);
        if (existing !== undefined) {
          throw new Error(existing);
        }
        const callEpoch = epoch;
        try {
          return await load(fileDiff);
        } catch (error) {
          const message = errorMessage(error, options.fallbackMessage);
          if (callEpoch !== epoch) {
            throw error instanceof Error ? error : new Error(message);
          }
          failures.set(key, message);
          const set = containers.get(key);
          if (set !== undefined) {
            for (const container of set) {
              applySapExpandFailure(container, message);
            }
          }
          options.onFailure(message);
          throw error instanceof Error ? error : new Error(message);
        }
      };
    },
  };
}
