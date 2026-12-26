import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import type { SapPrDiffFileContentsResult } from "../core/sapRpcTypes";
import { stripGitDiffPrefix } from "./sapDiffObjectLabel";

const FAILED_ATTR = "data-expand-failed";
const NOTE_ATTR = "data-expand-failure-note";
const SEP = `:is([data-separator="line-info"],[data-separator="line-info-basic"])[data-expand-index]`;
const VIS_SEP = `:is([data-unified],[data-deletions]) [data-gutter] ${SEP}`;

export const SAP_DIFF_EXPAND_FAILED_CSS = `
:host([${FAILED_ATTR}]) :is([data-expand-button],[data-expand-all-button]){display:none}
:host([${FAILED_ATTR}]) ${VIS_SEP} :is([data-separator-wrapper],[data-separator-wrapper][data-separator-multi-button]){display:flex;grid-template-columns:minmax(0,1fr);grid-template-rows:auto}
:host([${FAILED_ATTR}]) [data-overflow="scroll"] [data-deletions] [data-gutter] ${SEP} :is([data-separator-wrapper],[data-separator-wrapper][data-separator-multi-button]){width:100cqi}
:host([${FAILED_ATTR}]) [data-overflow="wrap"] [data-deletions] [data-gutter] ${SEP} :is([data-separator-wrapper],[data-separator-wrapper][data-separator-multi-button]){display:grid;grid-template-columns:auto;grid-template-rows:auto}
:host([${FAILED_ATTR}]) ${VIS_SEP} [data-separator-content]{grid-area:auto;flex:1 1 auto;display:flex;align-items:center;gap:.5rem;min-width:0;width:100%;border-top-left-radius:6px;border-bottom-left-radius:6px;cursor:default;pointer-events:none}
:host([${FAILED_ATTR}]) [data-overflow="wrap"] [data-deletions] [data-gutter] ${SEP} [data-separator-content]{min-width:min-content;width:auto}
:host([${FAILED_ATTR}]) ${VIS_SEP} [data-unmodified-lines]{flex-shrink:0;pointer-events:none}
:host([${FAILED_ATTR}]) ${VIS_SEP} [data-separator-content]:hover{background-color:var(--diffs-bg-separator)!important;color:var(--diffs-fg-number)!important;text-decoration:none!important;cursor:default!important}
[${NOTE_ATTR}]{color:var(--color-warning-foreground,var(--diffs-fg-number));font-size:.92em;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;pointer-events:auto;cursor:default}`;

const splitLines = (s: string): readonly string[] => {
  const out: string[] = [];
  let start = 0;
  for (let end = s.indexOf("\n"); end !== -1; end = s.indexOf("\n", start)) {
    out.push(s.slice(start, end + 1));
    start = end + 1;
  }
  if (start < s.length) out.push(s.slice(start));
  return out;
};

const sideEnd = (start: number, count: number) => start - (count === 0 ? 0 : 1) + count;
const sideMatches = (
  pLines: readonly string[],
  pIdx: number,
  fLines: readonly string[],
  start: number,
  count: number,
) => {
  const fIdx = sideEnd(start, count) - count;
  for (let i = 0; i < count; i += 1) {
    const a = pLines[pIdx + i];
    const b = fLines[fIdx + i];
    if (
      a === undefined ||
      b === undefined ||
      (a !== b && a.replace(/\s/g, "") !== b.replace(/\s/g, ""))
    )
      return false;
  }
  return true;
};

export function reproducesSapPatch(
  fileDiff: FileDiffMetadata,
  before: string,
  after: string,
): boolean {
  const last = fileDiff.hunks.at(-1);
  if (!last) return true;
  const oldLines = splitLines(before);
  const newLines = splitLines(after);
  return (
    fileDiff.hunks.every(
      (h) =>
        sideMatches(
          fileDiff.deletionLines,
          h.deletionLineIndex,
          oldLines,
          h.deletionStart,
          h.deletionCount,
        ) &&
        sideMatches(
          fileDiff.additionLines,
          h.additionLineIndex,
          newLines,
          h.additionStart,
          h.additionCount,
        ),
    ) &&
    oldLines.length - sideEnd(last.deletionStart, last.deletionCount) ===
      newLines.length - sideEnd(last.additionStart, last.additionCount)
  );
}

export type SapPrLoadDiffFileContents = (input: {
  readonly path: string;
  readonly commitOid?: string | undefined;
}) => Promise<SapPrDiffFileContentsResult>;

export function createSapDiffFileContentsLoader(
  load: SapPrLoadDiffFileContents,
  options: { readonly commitOid?: string | null | undefined; readonly cacheKey: string },
): FileDiffContentsLoader {
  return async (fileDiff) => {
    const newPath = stripGitDiffPrefix(fileDiff.name || fileDiff.prevName || "");
    const oldPath = fileDiff.prevName ? stripGitDiffPrefix(fileDiff.prevName) : newPath;
    const res = await load({
      path: newPath,
      ...(options.commitOid ? { commitOid: options.commitOid } : {}),
    });
    if (res.binary) throw new Error("Неизменённые строки недоступны для бинарного файла.");
    const newFile = {
      name: newPath,
      contents: res.afterContent,
      cacheKey: `${options.cacheKey}:new:${newPath}`,
    };
    if (fileDiff.type === "rename-pure") return { oldFile: null, newFile };
    if (!reproducesSapPatch(fileDiff, res.beforeContent, res.afterContent)) {
      throw new Error(
        res.truncated
          ? "Файл слишком большой для полного раскрытия контекста."
          : "Файл изменился с момента загрузки диффа. Обновите дифф, чтобы раскрыть контекст.",
      );
    }
    return {
      oldFile: {
        name: oldPath,
        contents: res.beforeContent,
        cacheKey: `${options.cacheKey}:old:${oldPath}`,
      },
      newFile,
    };
  };
}

export function applySapExpandFailure(container: HTMLElement, message: string | null): void {
  container.toggleAttribute(FAILED_ATTR, message !== null);
  const root = container.shadowRoot;
  if (!root) return;
  const existing = root.querySelectorAll(`[${NOTE_ATTR}]`);
  if (message === null) {
    existing.forEach((n) => n.remove());
    return;
  }
  const contents = Array.from(root.querySelectorAll(`${SEP} [data-separator-content]`)).filter(
    (el) => el.closest("[data-additions], [data-content]") === null,
  );
  existing.forEach((n) => {
    if (!n.parentElement || !contents.includes(n.parentElement)) n.remove();
  });
  for (const el of contents) {
    let note = el.querySelector<HTMLElement>(`[${NOTE_ATTR}]`);
    if (!note) {
      note = container.ownerDocument.createElement("span");
      note.setAttribute(NOTE_ATTR, "");
      note.setAttribute("role", "status");
      el.append(note);
    }
    if (note.textContent !== message) note.textContent = message;
    if (note.getAttribute("title") !== message) note.setAttribute("title", message);
  }
}

export interface SapDiffExpandFailureTracker {
  getFailure(scopeKey: string, fileDiff: FileDiffMetadata): string | null;
  apply(fileContainer: HTMLElement, fileDiff: unknown, scopeKey: string, phase?: string): void;
  clear(scopeKey?: string): void;
  wrapLoader(
    scopeKey: string,
    load: FileDiffContentsLoader,
    options: { readonly fallbackMessage: string; readonly onFailure: (message: string) => void },
  ): FileDiffContentsLoader;
}

const fKey = (scope: string, fd: FileDiffMetadata) => `${scope}\0${fd.cacheKey ?? fd.name}`;

export function createSapDiffExpandFailureTracker(): SapDiffExpandFailureTracker {
  const failures = new Map<string, string>();
  const containers = new Map<string, Set<HTMLElement>>();
  const containerKeys = new WeakMap<HTMLElement, string>();
  let epoch = 0;

  const detach = (el: HTMLElement) => {
    const prev = containerKeys.get(el);
    if (!prev) return;
    const set = containers.get(prev);
    set?.delete(el);
    if (set?.size === 0) containers.delete(prev);
    containerKeys.delete(el);
  };

  return {
    getFailure: (scope, fd) => failures.get(fKey(scope, fd)) ?? null,
    apply(el, fd, scope, phase) {
      detach(el);
      if (phase === "unmount" || typeof fd !== "object" || fd === null || !("name" in fd)) {
        applySapExpandFailure(el, null);
        return;
      }
      const key = fKey(scope, fd as FileDiffMetadata);
      const set = containers.get(key) ?? new Set<HTMLElement>();
      set.add(el);
      containers.set(key, set);
      containerKeys.set(el, key);
      applySapExpandFailure(el, failures.get(key) ?? null);
    },
    clear() {
      epoch += 1;
      failures.clear();
      for (const [k, set] of containers) {
        for (const el of set) {
          applySapExpandFailure(el, null);
          if (!el.isConnected) {
            set.delete(el);
            containerKeys.delete(el);
          }
        }
        if (set.size === 0) containers.delete(k);
      }
    },
    wrapLoader(scope, load, opts) {
      return async (fd) => {
        const key = fKey(scope, fd);
        const prev = failures.get(key);
        if (prev !== undefined) throw new Error(prev);
        const callEpoch = epoch;
        try {
          return await load(fd);
        } catch (e) {
          const detail =
            typeof e === "object" &&
            e &&
            "detail" in e &&
            typeof (e as { detail?: unknown }).detail === "string"
              ? (e as { detail: string }).detail.trim()
              : "";
          const raw =
            detail || (e instanceof Error ? e.message : typeof e === "string" ? e : "").trim();
          const msg = raw || opts.fallbackMessage;
          if (callEpoch === epoch) {
            failures.set(key, msg);
            containers.get(key)?.forEach((el) => applySapExpandFailure(el, msg));
            opts.onFailure(msg);
          }
          throw e instanceof Error ? e : new Error(msg);
        }
      };
    },
  };
}
