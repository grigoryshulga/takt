// oxlint-disable effecttsgo/global-timers -- The "Скопировано" auto-reset timer lives in the browser renderer.

export type DiagnosticsCopyStatus = "idle" | "pending" | "copied" | "error";

export interface DiagnosticsCopyState {
  readonly status: DiagnosticsCopyStatus;
  readonly expanded: boolean;
  /** Exactly the text last copied or previewed; the preview never shows anything else. */
  readonly markdown: string | null;
  readonly errorMessage: string | null;
}

export const DIAGNOSTICS_COPIED_RESET_MS = 3_000;
export const DIAGNOSTICS_COPY_ERROR = "Не удалось скопировать диагностику";
export const DIAGNOSTICS_COLLECT_ERROR = "Не удалось собрать диагностику";

export const INITIAL_DIAGNOSTICS_COPY_STATE: DiagnosticsCopyState = {
  status: "idle",
  expanded: false,
  markdown: null,
  errorMessage: null,
};

export interface DiagnosticsCopyControllerDeps {
  readonly collect: () => Promise<{ readonly markdown: string }>;
  readonly writeClipboard: (text: string) => Promise<void>;
  readonly onChange: (state: DiagnosticsCopyState) => void;
  readonly resetDelayMs?: number | undefined;
}

export interface DiagnosticsCopyController {
  readonly getState: () => DiagnosticsCopyState;
  readonly copy: () => Promise<void>;
  readonly toggleExpanded: () => Promise<void>;
  readonly retry: () => Promise<void>;
  readonly dismissError: () => void;
  readonly dispose: () => void;
}

/**
 * Idle -> Pending -> Copied (auto-reset) | Error, plus an Expanded preview. One in-flight lock
 * guards both actions, so double clicks never race two collections or clipboard writes.
 */
export function createDiagnosticsCopyController(
  deps: DiagnosticsCopyControllerDeps,
): DiagnosticsCopyController {
  const resetDelayMs = deps.resetDelayMs ?? DIAGNOSTICS_COPIED_RESET_MS;
  let state = INITIAL_DIAGNOSTICS_COPY_STATE;
  let inFlight = false;
  let disposed = false;
  let resetTimer: ReturnType<typeof setTimeout> | null = null;
  let lastAction: "copy" | "expand" = "copy";

  const clearResetTimer = () => {
    if (resetTimer !== null) {
      clearTimeout(resetTimer);
      resetTimer = null;
    }
  };

  const update = (patch: Partial<DiagnosticsCopyState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    deps.onChange(state);
  };

  const collectMarkdown = async (): Promise<string> => {
    const result = await deps.collect();
    if (typeof result?.markdown !== "string" || result.markdown.length === 0) {
      throw new Error("empty diagnostics");
    }
    return result.markdown;
  };

  const copy = async () => {
    if (inFlight || disposed) return;
    inFlight = true;
    lastAction = "copy";
    clearResetTimer();
    update({ status: "pending", errorMessage: null });
    try {
      let markdown: string;
      try {
        markdown = await collectMarkdown();
      } catch {
        update({ status: "error", errorMessage: DIAGNOSTICS_COLLECT_ERROR });
        return;
      }
      try {
        await deps.writeClipboard(markdown);
      } catch {
        update({ status: "error", errorMessage: DIAGNOSTICS_COPY_ERROR, markdown });
        return;
      }
      update({ status: "copied", markdown });
      if (!disposed) {
        resetTimer = setTimeout(() => {
          resetTimer = null;
          if (state.status === "copied") update({ status: "idle" });
        }, resetDelayMs);
      }
    } finally {
      inFlight = false;
    }
  };

  const toggleExpanded = async () => {
    if (inFlight || disposed) return;
    if (state.expanded) {
      update({ expanded: false });
      return;
    }
    if (state.markdown !== null) {
      update({ expanded: true });
      return;
    }
    inFlight = true;
    lastAction = "expand";
    clearResetTimer();
    update({ status: "pending", errorMessage: null });
    try {
      const markdown = await collectMarkdown();
      update({ status: "idle", expanded: true, markdown });
    } catch {
      update({ status: "error", errorMessage: DIAGNOSTICS_COLLECT_ERROR });
    } finally {
      inFlight = false;
    }
  };

  return {
    getState: () => state,
    copy,
    toggleExpanded,
    retry: () => (lastAction === "expand" ? toggleExpanded() : copy()),
    dismissError: () => {
      if (state.status === "error") update({ status: "idle", errorMessage: null });
    },
    dispose: () => {
      disposed = true;
      clearResetTimer();
    },
  };
}
