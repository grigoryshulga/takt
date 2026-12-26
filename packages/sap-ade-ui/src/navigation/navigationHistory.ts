// oxlint-disable effecttsgo/global-date -- SAP ADE UI records navigation history timestamps in the browser renderer, outside the Effect runtime.
import type { SapEnvironment } from "../core/models";

type Opt<T> = T | undefined;
export type SapNavigationEntryKind = "surface" | "view" | "file" | "source" | "diff" | "ddic";
export interface SapNavigationSurfaceSnapshot {
  readonly surface: "worktree" | "repository" | "operations";
  readonly worktreeTab?: Opt<"objects" | "transports" | "pending" | "confirmed" | "summary">;
  readonly worktreeObjectFilter?: Opt<string>;
  readonly worktreeOnlyChanged?: Opt<boolean>;
  readonly operationsInitialTab?: Opt<"catalog" | "plans" | "history" | "recovery" | "bridge">;
}
export interface SapNavigationEntry {
  readonly id: string;
  readonly kind: SapNavigationEntryKind;
  readonly surface?: Opt<SapNavigationSurfaceSnapshot>;
  readonly diffKey?: Opt<string>;
  readonly viewKey?: Opt<string>;
  readonly file?: Opt<string>;
  readonly objectType?: Opt<string>;
  readonly objectName?: Opt<string>;
  readonly method?: Opt<string>;
  readonly line?: Opt<number>;
  readonly scrollTop?: Opt<number>;
  readonly targetEnv?: Opt<SapEnvironment>;
  readonly label: string;
  readonly timestamp: number;
}
export type SapNavigationEntryInput = Omit<SapNavigationEntry, "id" | "timestamp"> & {
  readonly id?: Opt<string>;
  readonly timestamp?: Opt<number>;
};
export interface SapNavigationHistoryState {
  readonly entries: readonly SapNavigationEntry[];
  readonly index: number;
}
export const MAX_NAVIGATION_HISTORY = 64;
let seq = 1;

const up = (v?: string) => (v ?? "").trim().toUpperCase();
const normPath = (v?: string) => (v ?? "").trim().replaceAll("\\", "/");
const posLine = (v?: number) =>
  typeof v === "number" && Number.isFinite(v) && Math.trunc(v) > 0 ? Math.trunc(v) : undefined;
const normScroll = (v?: number) =>
  typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.round(v)) : undefined;
const normSurface = (s?: SapNavigationSurfaceSnapshot): Opt<SapNavigationSurfaceSnapshot> =>
  !s
    ? undefined
    : {
        surface: s.surface,
        ...(s.worktreeTab ? { worktreeTab: s.worktreeTab } : {}),
        ...(s.worktreeObjectFilter?.trim()
          ? { worktreeObjectFilter: s.worktreeObjectFilter.trim() }
          : {}),
        ...(s.worktreeOnlyChanged !== undefined
          ? { worktreeOnlyChanged: Boolean(s.worktreeOnlyChanged) }
          : {}),
        ...(s.operationsInitialTab ? { operationsInitialTab: s.operationsInitialTab } : {}),
      };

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

type Pos = Pick<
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
export function isSameNavigationPosition(a: Pos, b: Pos): boolean {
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
    const ak = (a.kind === "diff" ? a.diffKey : a.viewKey)?.trim() ?? "",
      bk = (b.kind === "diff" ? b.diffKey : b.viewKey)?.trim() ?? "";
    if (ak && bk) return ak === bk;
    return (
      up(a.objectType) === up(b.objectType) &&
      up(a.objectName) === up(b.objectName) &&
      (a.targetEnv ?? "DEV") === (b.targetEnv ?? "DEV")
    );
  }
  return (
    (a.viewKey ?? "") === (b.viewKey ?? "") &&
    normPath(a.file) === normPath(b.file) &&
    up(a.objectType) === up(b.objectType) &&
    up(a.objectName) === up(b.objectName) &&
    up(a.method) === up(b.method) &&
    posLine(a.line) === posLine(b.line) &&
    (a.targetEnv ?? "DEV") === (b.targetEnv ?? "DEV")
  );
}

export function pushNavigationEntry(
  state: SapNavigationHistoryState,
  input: SapNavigationEntryInput,
  maxEntries = MAX_NAVIGATION_HISTORY,
): SapNavigationHistoryState {
  const ts = input.timestamp ?? Date.now(),
    line = posLine(input.line),
    scrollTop = normScroll(input.scrollTop),
    surface = normSurface(input.surface),
    diffKey = input.diffKey?.trim() || undefined;
  const entry: SapNavigationEntry = {
    id: input.id ?? `sap-nav-${ts}-${seq++}`,
    kind: input.kind,
    ...(surface ? { surface } : {}),
    ...(diffKey ? { diffKey } : {}),
    ...(input.viewKey?.trim() ? { viewKey: input.viewKey.trim() } : {}),
    ...(input.file?.trim() ? { file: normPath(input.file) } : {}),
    ...(input.objectType?.trim() ? { objectType: up(input.objectType) } : {}),
    ...(input.objectName?.trim() ? { objectName: up(input.objectName) } : {}),
    ...(input.method?.trim() ? { method: up(input.method) } : {}),
    ...(line !== undefined ? { line } : {}),
    ...(scrollTop !== undefined ? { scrollTop } : {}),
    ...(input.targetEnv ? { targetEnv: input.targetEnv } : {}),
    label: input.label.trim() || input.objectName?.trim() || input.file?.trim() || "SAP",
    timestamp: ts,
  };
  const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const cur = prefix.at(-1);
  if (cur && isSameNavigationPosition(cur, entry)) {
    const merged: SapNavigationEntry = {
      ...cur,
      ...((entry.surface ?? cur.surface) ? { surface: entry.surface ?? cur.surface } : {}),
      ...((entry.diffKey ?? cur.diffKey) ? { diffKey: entry.diffKey ?? cur.diffKey } : {}),
      ...((entry.viewKey ?? cur.viewKey) ? { viewKey: entry.viewKey ?? cur.viewKey } : {}),
      label: entry.label,
      timestamp: entry.timestamp,
      ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
    };
    return { entries: [...prefix.slice(0, -1), merged], index: prefix.length - 1 };
  }
  const lim = Math.max(1, Math.trunc(maxEntries)),
    comb = [...prefix, entry];
  const entries = comb.length > lim ? comb.slice(comb.length - lim) : comb;
  return { entries, index: entries.length - 1 };
}

const step = (s: SapNavigationHistoryState, d: -1 | 1) =>
  (d === -1 ? canNavigateBack(s) : canNavigateForward(s))
    ? { state: { entries: s.entries, index: s.index + d }, entry: s.entries[s.index + d] ?? null }
    : { state: s, entry: null };
export const navigateHistoryBack = (s: SapNavigationHistoryState) => step(s, -1);
export const navigateHistoryForward = (s: SapNavigationHistoryState) => step(s, 1);

export function updateCurrentNavigationScroll(
  state: SapNavigationHistoryState,
  scrollTop: number,
): SapNavigationHistoryState {
  const cur = currentNavigationEntry(state),
    n = normScroll(scrollTop);
  return !cur || n === undefined || cur.scrollTop === n
    ? state
    : {
        entries: state.entries.map((e, i) => (i === state.index ? { ...e, scrollTop: n } : e)),
        index: state.index,
      };
}

export function isEditableShortcutTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    getAttribute?: (n: string) => string | null;
    closest?: (s: string) => unknown;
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
  readonly target?: Opt<EventTarget | null>;
  readonly defaultPrevented?: Opt<boolean>;
}
export const resolveNavigationHistoryKeyEvent = (
  e: NavigationHistoryKeyEventLike,
): "back" | "forward" | null =>
  e.defaultPrevented ||
  !e.altKey ||
  e.ctrlKey ||
  e.metaKey ||
  e.shiftKey ||
  isEditableShortcutTarget(e.target)
    ? null
    : e.key === "ArrowLeft"
      ? "back"
      : e.key === "ArrowRight"
        ? "forward"
        : null;

export interface SapNavigationRestoreHandlers {
  readonly openSurface?: Opt<(surface: SapNavigationSurfaceSnapshot) => void>;
  readonly openLocalFile: (relativePath: string, line?: Opt<number>) => void;
  readonly openDiffSurface: (opts?: { readonly diffKey?: Opt<string> }) => void;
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
  h: SapNavigationRestoreHandlers,
): void {
  const opts = {
    ...(entry.method ? { method: entry.method } : {}),
    ...(entry.line !== undefined ? { line: entry.line } : {}),
    ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
  };
  if (entry.kind === "surface" && entry.surface) return h.openSurface?.(entry.surface);
  if (entry.kind === "file" && entry.file) return h.openLocalFile(entry.file, entry.line);
  if (entry.kind === "diff")
    return h.openDiffSurface(entry.diffKey ? { diffKey: entry.diffKey } : undefined);
  if (entry.viewKey) return h.openViewByKey(entry.viewKey, opts);
  if (entry.kind === "ddic" && entry.objectType && entry.objectName)
    return h.openObjectDefinition({ type: entry.objectType, name: entry.objectName });
  if (entry.file) return h.openLocalFile(entry.file, entry.line);
  if (entry.objectType && entry.objectName)
    h.openObjectDefinition({ type: entry.objectType, name: entry.objectName, ...opts });
}
