// oxlint-disable effecttsgo/global-date -- SAP ADE UI records navigation history timestamps in the browser renderer, outside the Effect runtime.
import { useEffect } from "react";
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

function nextNavigationEntryId(timestamp: number): string {
  const seq = nextEntrySeq;
  nextEntrySeq += 1;
  return `sap-nav-${timestamp}-${seq}`;
}

function normalizeUpper(value: string | undefined): string {
  return (value ?? "").trim().toUpperCase();
}

function normalizePath(value: string | undefined): string {
  return (value ?? "").trim().replaceAll("\\", "/");
}

function normalizePositiveLine(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  const rounded = Math.trunc(value);
  return rounded > 0 ? rounded : undefined;
}

function normalizeScrollTop(value: number | undefined): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.round(value));
}

function normalizeSurfaceSnapshot(
  snapshot: SapNavigationSurfaceSnapshot | undefined,
): SapNavigationSurfaceSnapshot | undefined {
  if (!snapshot) return undefined;
  const trimmedFilter = snapshot.worktreeObjectFilter?.trim();
  return {
    surface: snapshot.surface,
    ...(snapshot.worktreeTab ? { worktreeTab: snapshot.worktreeTab } : {}),
    ...(trimmedFilter ? { worktreeObjectFilter: trimmedFilter } : {}),
    ...(snapshot.worktreeOnlyChanged !== undefined
      ? { worktreeOnlyChanged: Boolean(snapshot.worktreeOnlyChanged) }
      : {}),
    ...(snapshot.operationsInitialTab
      ? { operationsInitialTab: snapshot.operationsInitialTab }
      : {}),
  };
}

export function createEmptyNavigationHistory(): SapNavigationHistoryState {
  return { entries: [], index: -1 };
}

export function canNavigateBack(state: SapNavigationHistoryState | null | undefined): boolean {
  return Boolean(state && state.index > 0 && state.entries.length > 1);
}

export function canNavigateForward(state: SapNavigationHistoryState | null | undefined): boolean {
  return Boolean(state && state.index >= 0 && state.index < state.entries.length - 1);
}

export function currentNavigationEntry(
  state: SapNavigationHistoryState | null | undefined,
): SapNavigationEntry | null {
  if (!state || state.index < 0 || state.index >= state.entries.length) return null;
  return state.entries[state.index] ?? null;
}

export function previousNavigationEntry(
  state: SapNavigationHistoryState | null | undefined,
): SapNavigationEntry | null {
  if (!canNavigateBack(state) || !state) return null;
  return state.entries[state.index - 1] ?? null;
}

export function nextNavigationEntry(
  state: SapNavigationHistoryState | null | undefined,
): SapNavigationEntry | null {
  if (!canNavigateForward(state) || !state) return null;
  return state.entries[state.index + 1] ?? null;
}

export function isSameNavigationPosition(
  left: Pick<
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
  >,
  right: Pick<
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
  >,
): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "surface") {
    if (!left.surface || !right.surface) return left.surface === right.surface;
    return (
      left.surface.surface === right.surface.surface &&
      (left.surface.worktreeTab ?? "") === (right.surface.worktreeTab ?? "") &&
      (left.surface.worktreeObjectFilter ?? "").trim() ===
        (right.surface.worktreeObjectFilter ?? "").trim() &&
      Boolean(left.surface.worktreeOnlyChanged) === Boolean(right.surface.worktreeOnlyChanged) &&
      (left.surface.operationsInitialTab ?? "") === (right.surface.operationsInitialTab ?? "")
    );
  }
  if (left.kind === "diff") {
    const leftDiffKey = left.diffKey?.trim() ?? "";
    const rightDiffKey = right.diffKey?.trim() ?? "";
    if (leftDiffKey && rightDiffKey) {
      return leftDiffKey === rightDiffKey;
    }
    return (
      normalizeUpper(left.objectType) === normalizeUpper(right.objectType) &&
      normalizeUpper(left.objectName) === normalizeUpper(right.objectName) &&
      (left.targetEnv ?? "DEV") === (right.targetEnv ?? "DEV")
    );
  }
  if (left.kind === "ddic") {
    const leftViewKey = left.viewKey?.trim() ?? "";
    const rightViewKey = right.viewKey?.trim() ?? "";
    if (leftViewKey && rightViewKey) {
      return leftViewKey === rightViewKey;
    }
    return (
      normalizeUpper(left.objectType) === normalizeUpper(right.objectType) &&
      normalizeUpper(left.objectName) === normalizeUpper(right.objectName) &&
      (left.targetEnv ?? "DEV") === (right.targetEnv ?? "DEV")
    );
  }
  return (
    (left.viewKey ?? "") === (right.viewKey ?? "") &&
    normalizePath(left.file) === normalizePath(right.file) &&
    normalizeUpper(left.objectType) === normalizeUpper(right.objectType) &&
    normalizeUpper(left.objectName) === normalizeUpper(right.objectName) &&
    normalizeUpper(left.method) === normalizeUpper(right.method) &&
    normalizePositiveLine(left.line) === normalizePositiveLine(right.line) &&
    (left.targetEnv ?? "DEV") === (right.targetEnv ?? "DEV")
  );
}

export function pushNavigationEntry(
  state: SapNavigationHistoryState,
  input: SapNavigationEntryInput,
  maxEntries: number = MAX_NAVIGATION_HISTORY,
): SapNavigationHistoryState {
  const timestamp = input.timestamp ?? Date.now();
  const normalizedLine = normalizePositiveLine(input.line);
  const normalizedScroll = normalizeScrollTop(input.scrollTop);
  const normalizedSurface = normalizeSurfaceSnapshot(input.surface);
  const normalizedDiffKey = input.diffKey?.trim() || undefined;
  const entry: SapNavigationEntry = {
    id: input.id ?? nextNavigationEntryId(timestamp),
    kind: input.kind,
    ...(normalizedSurface ? { surface: normalizedSurface } : {}),
    ...(normalizedDiffKey ? { diffKey: normalizedDiffKey } : {}),
    ...(input.viewKey?.trim() ? { viewKey: input.viewKey.trim() } : {}),
    ...(input.file?.trim() ? { file: normalizePath(input.file) } : {}),
    ...(input.objectType?.trim() ? { objectType: normalizeUpper(input.objectType) } : {}),
    ...(input.objectName?.trim() ? { objectName: normalizeUpper(input.objectName) } : {}),
    ...(input.method?.trim() ? { method: normalizeUpper(input.method) } : {}),
    ...(normalizedLine !== undefined ? { line: normalizedLine } : {}),
    ...(normalizedScroll !== undefined ? { scrollTop: normalizedScroll } : {}),
    ...(input.targetEnv ? { targetEnv: input.targetEnv } : {}),
    label: input.label.trim() || input.objectName?.trim() || input.file?.trim() || "SAP",
    timestamp,
  };

  const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const current = prefix[prefix.length - 1];
  if (current && isSameNavigationPosition(current, entry)) {
    const mergedDiffKey = entry.diffKey ?? current.diffKey;
    const mergedViewKey = entry.viewKey ?? current.viewKey;
    const mergedSurface = entry.surface ?? current.surface;
    const merged: SapNavigationEntry = {
      ...current,
      ...(mergedSurface ? { surface: mergedSurface } : {}),
      ...(mergedDiffKey ? { diffKey: mergedDiffKey } : {}),
      ...(mergedViewKey ? { viewKey: mergedViewKey } : {}),
      label: entry.label,
      timestamp: entry.timestamp,
      ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
    };
    const nextEntries = [...prefix.slice(0, -1), merged];
    return { entries: nextEntries, index: nextEntries.length - 1 };
  }

  const limit = Math.max(1, Math.trunc(maxEntries));
  const combined = [...prefix, entry];
  const trimmed = combined.length > limit ? combined.slice(combined.length - limit) : combined;
  return { entries: trimmed, index: trimmed.length - 1 };
}

export function navigateHistoryBack(state: SapNavigationHistoryState): {
  readonly state: SapNavigationHistoryState;
  readonly entry: SapNavigationEntry | null;
} {
  if (!canNavigateBack(state)) {
    return { state, entry: null };
  }
  const nextIndex = state.index - 1;
  return {
    state: { entries: state.entries, index: nextIndex },
    entry: state.entries[nextIndex] ?? null,
  };
}

export function navigateHistoryForward(state: SapNavigationHistoryState): {
  readonly state: SapNavigationHistoryState;
  readonly entry: SapNavigationEntry | null;
} {
  if (!canNavigateForward(state)) {
    return { state, entry: null };
  }
  const nextIndex = state.index + 1;
  return {
    state: { entries: state.entries, index: nextIndex },
    entry: state.entries[nextIndex] ?? null,
  };
}

export function updateCurrentNavigationScroll(
  state: SapNavigationHistoryState,
  scrollTop: number,
): SapNavigationHistoryState {
  const current = currentNavigationEntry(state);
  if (!current) return state;
  const normalized = normalizeScrollTop(scrollTop);
  if (normalized === undefined || current.scrollTop === normalized) return state;
  const nextEntries = state.entries.map((entry, idx) =>
    idx === state.index ? { ...entry, scrollTop: normalized } : entry,
  );
  return { entries: nextEntries, index: state.index };
}

export function isEditableShortcutTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== "object") return false;
  const element = target as {
    readonly tagName?: string | undefined;
    readonly isContentEditable?: boolean | undefined;
    readonly getAttribute?: ((name: string) => string | null) | undefined;
    readonly closest?: ((selector: string) => unknown) | undefined;
  };
  const tag = String(element.tagName ?? "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (element.isContentEditable === true) return true;
  const contentEditable = element.getAttribute?.("contenteditable");
  if (
    contentEditable === "" ||
    contentEditable === "true" ||
    contentEditable === "plaintext-only"
  ) {
    return true;
  }
  if (typeof element.closest === "function") {
    try {
      if (
        element.closest("input, textarea, select, [contenteditable='true'], [contenteditable='']")
      ) {
        return true;
      }
    } catch {
      // Ignore non-DOM mock objects.
    }
  }
  return false;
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
  if (event.defaultPrevented) return null;
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  if (isEditableShortcutTarget(event.target)) return null;
  if (event.key === "ArrowLeft") return "back";
  if (event.key === "ArrowRight") return "forward";
  return null;
}

export interface SapNavigationRestoreHandlers {
  readonly openSurface?: ((surface: SapNavigationSurfaceSnapshot) => void) | undefined;
  readonly openLocalFile: (relativePath: string, line?: number | undefined) => void;
  readonly openDiffSurface: (opts?: { readonly diffKey?: string | undefined }) => void;
  readonly openViewByKey: (
    viewKey: string,
    opts?: {
      readonly method?: string | undefined;
      readonly line?: number | undefined;
      readonly scrollTop?: number | undefined;
    },
  ) => void;
  readonly openObjectDefinition: (target: {
    readonly type: string;
    readonly name: string;
    readonly method?: string | undefined;
    readonly line?: number | undefined;
    readonly scrollTop?: number | undefined;
  }) => void;
}

export function restoreSapNavigationEntry(
  entry: SapNavigationEntry,
  handlers: SapNavigationRestoreHandlers,
): void {
  if (entry.kind === "surface" && entry.surface) {
    handlers.openSurface?.(entry.surface);
    return;
  }
  if (entry.kind === "file" && entry.file) {
    handlers.openLocalFile(entry.file, entry.line);
    return;
  }
  if (entry.kind === "diff") {
    handlers.openDiffSurface(entry.diffKey ? { diffKey: entry.diffKey } : undefined);
    return;
  }
  if (entry.viewKey) {
    handlers.openViewByKey(entry.viewKey, {
      ...(entry.method ? { method: entry.method } : {}),
      ...(entry.line !== undefined ? { line: entry.line } : {}),
      ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
    });
    return;
  }
  if (entry.kind === "ddic" && entry.objectType && entry.objectName) {
    handlers.openObjectDefinition({
      type: entry.objectType,
      name: entry.objectName,
    });
    return;
  }
  if (entry.file) {
    handlers.openLocalFile(entry.file, entry.line);
    return;
  }
  if (entry.objectType && entry.objectName) {
    handlers.openObjectDefinition({
      type: entry.objectType,
      name: entry.objectName,
      ...(entry.method ? { method: entry.method } : {}),
      ...(entry.line !== undefined ? { line: entry.line } : {}),
      ...(entry.scrollTop !== undefined ? { scrollTop: entry.scrollTop } : {}),
    });
  }
}

export interface UseNavigationHistoryShortcutsOptions {
  readonly enabled: boolean;
  readonly canBack: boolean;
  readonly canForward: boolean;
  readonly onBack: () => void;
  readonly onForward: () => void;
}

export function useNavigationHistoryShortcuts({
  enabled,
  canBack,
  canForward,
  onBack,
  onForward,
}: UseNavigationHistoryShortcutsOptions): void {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers global Alt+ArrowLeft/Alt+ArrowRight and Mouse4/Mouse5 navigation shortcuts while the SAP surface is active
  useEffect(() => {
    if (!enabled || typeof window === "undefined") return;

    const handleKeyDown = (event: KeyboardEvent) => {
      const direction = resolveNavigationHistoryKeyEvent(event);
      if (direction === "back" && canBack) {
        event.preventDefault();
        onBack();
      } else if (direction === "forward" && canForward) {
        event.preventDefault();
        onForward();
      }
    };

    const handleMouseUp = (event: MouseEvent) => {
      if (isEditableShortcutTarget(event.target)) return;
      if (event.button === 3 && canBack) {
        event.preventDefault();
        onBack();
      } else if (event.button === 4 && canForward) {
        event.preventDefault();
        onForward();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mouseup", handleMouseUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mouseup", handleMouseUp);
    };
  }, [canBack, canForward, enabled, onBack, onForward]);
}
