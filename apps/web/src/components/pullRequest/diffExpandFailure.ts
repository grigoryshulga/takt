import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";

const EXPAND_FAILED_ATTR = "data-expand-failed";
const EXPAND_FAILURE_NOTE_ATTR = "data-expand-failure-note";

const VISIBLE_SEPARATOR = `:is([data-unified], [data-deletions]) [data-gutter] :is([data-separator="line-info"], [data-separator="line-info-basic"])[data-expand-index]`;

/**
 * Goes in the diff's shadow root (`@layer unsafe`). Scope overrides strictly to the
 * visible gutter separator so Pierre's duplicate `[data-content]` and `[data-additions]`
 * separators stay hidden in unified and split modes.
 */
export const DIFF_EXPAND_FAILED_CSS = `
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

export function applyExpandFailure(fileContainer: HTMLElement, message: string | null): void {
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

export interface DiffExpandFailureTracker {
  getFailure(scopeKey: string, fileDiff: FileDiffMetadata): string | null;
  apply(fileContainer: HTMLElement, fileDiff: unknown, scopeKey: string, phase?: string): void;
  clear(): void;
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

export function createDiffExpandFailureTracker(): DiffExpandFailureTracker {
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
        applyExpandFailure(fileContainer, null);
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
      applyExpandFailure(fileContainer, failures.get(key) ?? null);
    },

    clear() {
      epoch += 1;
      failures.clear();
      for (const [key, set] of containers) {
        for (const container of set) {
          applyExpandFailure(container, null);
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
              applyExpandFailure(container, message);
            }
          }
          options.onFailure(message);
          throw error instanceof Error ? error : new Error(message);
        }
      };
    },
  };
}
