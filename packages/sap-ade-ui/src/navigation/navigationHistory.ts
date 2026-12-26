// oxlint-disable effecttsgo/global-date -- SAP ADE UI records navigation history timestamps in the browser renderer, outside the Effect runtime.
import type { SapEnvironment } from "../core/models";

export type SapNavigationEntryKind = "surface" | "view" | "file" | "source" | "diff" | "ddic";

export interface SapNavigationSurfaceSnapshot {
  readonly surface: "worktree" | "repository" | "operations";
  readonly worktreeTab?: "objects" | "transports" | "pending" | "confirmed" | "summary" | undefined;
  readonly worktreeObjectFilter?: string | undefined;
  readonly worktreeOnlyChanged?: boolean | undefined;
  readonly operationsInitialTab?:
    | "catalog"
    | "plans"
    | "history"
    | "recovery"
    | "bridge"
    | undefined;
}

export interface SapNavigationEntry {
  readonly id: string;
  readonly kind: SapNavigationEntryKind;
  readonly surface?: SapNavigationSurfaceSnapshot | undefined;
  readonly diffKey?: string | undefined;
  readonly viewKey?: string | undefined;
  readonly file?: string | undefined;
  readonly objectType?: string | undefined;
  readonly objectName?: string | undefined;
  readonly method?: string | undefined;
  readonly line?: number | undefined;
  readonly scrollTop?: number | undefined;
  readonly targetEnv?: SapEnvironment | undefined;
  readonly label: string;
  readonly timestamp: number;
}

export type SapNavigationEntryInput = Omit<SapNavigationEntry, "id" | "timestamp"> & {
  readonly id?: string | undefined;
  readonly timestamp?: number | undefined;
};

export interface SapNavigationHistoryState {
  readonly entries: readonly SapNavigationEntry[];
  readonly index: number;
}

export const MAX_NAVIGATION_HISTORY = 64;
let nextEntrySeq = 1;

const upper = (v?: string) => (v ?? "").trim().toUpperCase();
const normPath = (v?: string) => (v ?? "").trim().replaceAll("\\", "/");
const posLine = (v?: number) =>
  typeof v === "number" && Number.isFinite(v) && Math.trunc(v) > 0 ? Math.trunc(v) : undefined;
const normScroll = (v?: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined;

function normSurface(s?: SapNavigationSurfaceSnapshot): SapNavigationSurfaceSnapshot | undefined {
  if (!s) return undefined;
  const filter = s.worktreeObjectFilter?.trim();
  return {
    surface: s.surface,
    ...(s.worktreeTab ? { worktreeTab: s.worktreeTab } : {}),
    ...(filter ? { worktreeObjectFilter: filter } : {}),
    ...(s.worktreeOnlyChanged !== undefined
      ? { worktreeOnlyChanged: Boolean(s.worktreeOnlyChanged) }
      : {}),
    ...(s.operationsInitialTab ? { operationsInitialTab: s.operationsInitialTab } : {}),
  };
}

export const createEmptyNavigationHistory = (): SapNavigationHistoryState => ({
  entries: [],
  index: -1,
});
export const canNavigateBack = (s?: SapNavigationHistoryState | null) =>
  Boolean(s && s.index > 0 && s.entries.length > 1);
export const canNavigateForward = (s?: SapNavigationHistoryState | null) =>
  Boolean(s && s.index >= 0 && s.index < s.entries.length - 1);
export const currentNavigationEntry = (s?: SapNavigationHistoryState | null) =>
  s && s.index >= 0 && s.index < s.entries.length ? (s.entries[s.index] ?? null) : null;
export const previousNavigationEntry = (s?: SapNavigationHistoryState | null) =>
  canNavigateBack(s) && s ? (s.entries[s.index - 1] ?? null) : null;
export const nextNavigationEntry = (s?: SapNavigationHistoryState | null) =>
  canNavigateForward(s) && s ? (s.entries[s.index + 1] ?? null) : null;

type PositionFields = Pick<
  SapNavigationEntry,
  | "kind"
  | "surface"
  | "diffKey"
  | "viewKey"
  | "file"
  | "objectType"
  | "objectName"
  | "method"
  | "line"
  | "targetEnv"
>;

export function isSameNavigationPosition(a: PositionFields, b: PositionFields): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "surface") {
    if (!a.surface || !b.surface) return a.surface === b.surface;
    return (
      a.surface.surface === b.surface.surface &&
      (a.surface.worktreeTab ?? "") === (b.surface.worktreeTab ?? "") &&
      (a.surface.worktreeObjectFilter ?? "").trim() ===
        (b.surface.worktreeObjectFilter ?? "").trim() &&
      Boolean(a.surface.worktreeOnlyChanged) === Boolean(b.surface.worktreeOnlyChanged) &&
      (a.surface.operationsInitialTab ?? "") === (b.surface.operationsInitialTab ?? "")
    );
  }
  if (a.kind === "diff" || a.kind === "ddic") {
    const ak = (a.kind === "diff" ? a.diffKey : a.viewKey)?.trim() ?? "";
    const bk = (b.kind === "diff" ? b.diffKey : b.viewKey)?.trim() ?? "";
    if (ak && bk) return ak === bk;
    return (
      upper(a.objectType) === upper(b.objectType) &&
      upper(a.objectName) === upper(b.objectName) &&
      (a.targetEnv ?? "DEV") === (b.targetEnv ?? "DEV")
    );
  }
  return (
    (a.viewKey ?? "") === (b.viewKey ?? "") &&
    normPath(a.file) === normPath(b.file) &&
    upper(a.objectType) === upper(b.objectType) &&
    upper(a.objectName) === upper(b.objectName) &&
    upper(a.method) === upper(b.method) &&
    posLine(a.line) === posLine(b.line) &&
    (a.targetEnv ?? "DEV") === (b.targetEnv ?? "DEV")
  );
}

export function pushNavigationEntry(
  state: SapNavigationHistoryState,
  input: SapNavigationEntryInput,
  maxEntries: number = MAX_NAVIGATION_HISTORY,
): SapNavigationHistoryState {
  const timestamp = input.timestamp ?? Date.now();
  const line = posLine(input.line);
  const scrollTop = normScroll(input.scrollTop);
  const surface = normSurface(input.surface);
  const diffKey = input.diffKey?.trim() || undefined;
  const entry: SapNavigationEntry = {
    id: input.id ?? `sap-nav-${timestamp}-${nextEntrySeq++}`,
    kind: input.kind,
    ...(surface ? { surface } : {}),
    ...(diffKey ? { diffKey } : {}),
    ...(input.viewKey?.trim() ? { viewKey: input.viewKey.trim() } : {}),
    ...(input.file?.trim() ? { file: normPath(input.file) } : {}),
    ...(input.objectType?.trim() ? { objectType: upper(input.objectType) } : {}),
    ...(input.objectName?.trim() ? { objectName: upper(input.objectName) } : {}),
    ...(input.method?.trim() ? { method: upper(input.method) } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(scrollTop !== undefined ? { scrollTop } : {}),
    ...(input.targetEnv ? { targetEnv: input.targetEnv } : {}),
    label: input.label.trim() || input.objectName?.trim() || input.file?.trim() || "SAP",
    timestamp,
  };
  const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const current = prefix.at(-1);
  if (current && isSameNavigationPosition(current, entry)) {
    const merged: SapNavigationEntry = {
      ...current,
      ...((entry.surface ?? current.surface) ? { surface: entry.surface ?? current.surface } : {}),
      ...((entry.diffKey ?? current.diffKey) ? { diffKey: entry.diffKey ?? current.diffKey } : {}),
      ...((entry.viewKey ?? current.viewKey) ? { viewKey: entry.viewKey ?? current.viewKey } : {}),
      label: entry.label,
      timestamp: entry.timestamp,
      ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
    };
    const nextEntries = [...prefix.slice(0, -1), merged];
    return { entries: nextEntries, index: nextEntries.length - 1 };
  }
  const limit = Math.max(1, Math.trunc(maxEntries));
  const combined = [...prefix, entry];
  const entries = combined.length > limit ? combined.slice(combined.length - limit) : combined;
  return { entries, index: entries.length - 1 };
}

function stepHistory(state: SapNavigationHistoryState, delta: -1 | 1) {
  const allowed = delta === -1 ? canNavigateBack(state) : canNavigateForward(state);
  if (!allowed) return { state, entry: null };
  const index = state.index + delta;
  return { state: { entries: state.entries, index }, entry: state.entries[index] ?? null };
}

export const navigateHistoryBack = (state: SapNavigationHistoryState) => stepHistory(state, -1);
export const navigateHistoryForward = (state: SapNavigationHistoryState) => stepHistory(state, 1);

export function updateCurrentNavigationScroll(
  state: SapNavigationHistoryState,
  scrollTop: number,
): SapNavigationHistoryState {
  const current = currentNavigationEntry(state);
  const normalized = normScroll(scrollTop);
  if (!current || normalized === undefined || current.scrollTop === normalized) return state;
  return {
    entries: state.entries.map((e, i) => (i === state.index ? { ...e, scrollTop: normalized } : e)),
    index: state.index,
  };
}

export function isEditableShortcutTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    readonly tagName?: string;
    readonly isContentEditable?: boolean;
    readonly getAttribute?: (name: string) => string | null;
    readonly closest?: (selector: string) => unknown;
  };
  const tag = String(el.tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select" || el.isContentEditable)
    return true;
  const ce = el.getAttribute?.("contenteditable");
  if (ce === "" || ce === "true" || ce === "plaintext-only") return true;
  try {
    return Boolean(
      el.closest?.("input, textarea, select, [contenteditable='true'], [contenteditable='']"),
    );
  } catch {
    return false;
  }
}

export interface NavigationHistoryKeyEventLike {
  readonly key: string;
  readonly altKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly target?: EventTarget | null | undefined;
  readonly defaultPrevented?: boolean | undefined;
}

export function resolveNavigationHistoryKeyEvent(
  event: NavigationHistoryKeyEventLike,
): "back" | "forward" | null {
  if (event.defaultPrevented || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  if (isEditableShortcutTarget(event.target)) return null;
  return event.key === "ArrowLeft" ? "back" : event.key === "ArrowRight" ? "forward" : null;
}

export interface SapNavigationRestoreHandlers {
  readonly openSurface?: ((surface: SapNavigationSurfaceSnapshot) => void) | undefined;
  readonly openLocalFile: (relativePath: string, line?: number | undefined) => void;
  readonly openDiffSurface: (opts?: { readonly diffKey?: string | undefined }) => void;
  readonly openViewByKey: (
    viewKey: string,
    opts?: { readonly method?: string; readonly line?: number; readonly scrollTop?: number },
  ) => void;
  readonly openObjectDefinition: (target: {
    readonly type: string;
    readonly name: string;
    readonly method?: string;
    readonly line?: number;
    readonly scrollTop?: number;
  }) => void;
}

export function restoreSapNavigationEntry(
  entry: SapNavigationEntry,
  handlers: SapNavigationRestoreHandlers,
): void {
  const opts = {
    ...(entry.method ? { method: entry.method } : {}),
    ...(entry.line !== undefined ? { line: entry.line } : {}),
    ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
  };
  if (entry.kind === "surface" && entry.surface) return handlers.openSurface?.(entry.surface);
  if (entry.kind === "file" && entry.file) return handlers.openLocalFile(entry.file, entry.line);
  if (entry.kind === "diff") {
    return handlers.openDiffSurface(entry.diffKey ? { diffKey: entry.diffKey } : undefined);
  }
  if (entry.viewKey) return handlers.openViewByKey(entry.viewKey, opts);
  if (entry.kind === "ddic" && entry.objectType && entry.objectName) {
    return handlers.openObjectDefinition({ type: entry.objectType, name: entry.objectName });
  }
  if (entry.file) return handlers.openLocalFile(entry.file, entry.line);
  if (entry.objectType && entry.objectName) {
    handlers.openObjectDefinition({ type: entry.objectType, name: entry.objectName, ...opts });
  }
}
