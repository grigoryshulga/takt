// oxlint-disable effecttsgo/global-timers -- The "Скопировано" auto-reset timer lives in the browser renderer.
import { AlertCircleIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapDiagnosticsCollectResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import { SapSettingsRow } from "./SettingsLayout";

export type DiagnosticsCopyStatus = "idle" | "pending" | "copied" | "error";
export interface DiagnosticsCopyState {
  readonly status: DiagnosticsCopyStatus;
  readonly expanded: boolean;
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

export interface DiagnosticsCopyController {
  readonly getState: () => DiagnosticsCopyState;
  readonly copy: () => Promise<void>;
  readonly toggleExpanded: () => Promise<void>;
  readonly retry: () => Promise<void>;
  readonly dismissError: () => void;
  readonly dispose: () => void;
}

export function createDiagnosticsCopyController(deps: {
  readonly collect: () => Promise<{ readonly markdown: string }>;
  readonly writeClipboard: (text: string) => Promise<void>;
  readonly onChange: (state: DiagnosticsCopyState) => void;
  readonly resetDelayMs?: number | undefined;
}): DiagnosticsCopyController {
  const resetDelayMs = deps.resetDelayMs ?? DIAGNOSTICS_COPIED_RESET_MS;
  let state = INITIAL_DIAGNOSTICS_COPY_STATE;
  let inFlight = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let lastAction: "copy" | "expand" = "copy";

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  const update = (patch: Partial<DiagnosticsCopyState>) => {
    if (disposed) return;
    state = { ...state, ...patch };
    deps.onChange(state);
  };
  const collectMd = async () => {
    const res = await deps.collect();
    if (typeof res?.markdown !== "string" || !res.markdown) throw new Error("empty diagnostics");
    return res.markdown;
  };

  const copy = async () => {
    if (inFlight || disposed) return;
    inFlight = true;
    lastAction = "copy";
    clearTimer();
    update({ status: "pending", errorMessage: null });
    try {
      let markdown: string;
      try {
        markdown = await collectMd();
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
        timer = setTimeout(() => {
          timer = null;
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
    clearTimer();
    update({ status: "pending", errorMessage: null });
    try {
      update({ status: "idle", expanded: true, markdown: await collectMd() });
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
      clearTimer();
    },
  };
}

export function DiagnosticsSettingsRowView({
  state,
  disabled = false,
  onCopy,
  onToggleExpanded,
  onRetry,
  onDismissError,
}: {
  readonly state: DiagnosticsCopyState;
  readonly disabled?: boolean | undefined;
  readonly onCopy: () => void;
  readonly onToggleExpanded: () => void;
  readonly onRetry: () => void;
  readonly onDismissError: () => void;
}) {
  const pending = state.status === "pending";
  return (
    <div data-slot="sap-diagnostics-row" data-state={state.status}>
      <SapSettingsRow
        control={
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <SapButton
              aria-expanded={state.expanded}
              disabled={disabled || pending}
              onClick={onToggleExpanded}
              size="sm"
              variant="ghost-muted"
            >
              {state.expanded ? "Скрыть состав" : "Показать состав"}
            </SapButton>
            <SapButton
              actionStatus={pending ? "pending" : state.status === "copied" ? "success" : "idle"}
              data-slot="sap-diagnostics-copy"
              disabled={disabled}
              onClick={onCopy}
              pendingLabel="Собираем…"
              size="sm"
              successLabel="Скопировано"
              variant="outline"
            >
              <CopyIcon aria-hidden />
              Скопировать диагностику
            </SapButton>
          </div>
        }
        description="Версия Takt, ОС, версия ядра и последние ошибки без секретов, токенов, доменов и мандантов."
        title="Диагностика для баг-репорта"
      >
        {state.status === "error" || (state.expanded && state.markdown !== null) ? (
          <div className="flex flex-col gap-2.5">
            {state.status === "error" ? (
              <SapAlert
                action={
                  <SapButton onClick={onRetry} size="xs" variant="destructive-outline">
                    Повторить
                  </SapButton>
                }
                className="items-center"
                onDismiss={onDismissError}
                size="compact"
                tone="danger"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <AlertCircleIcon aria-hidden className="size-3.5 shrink-0" />
                  <span className="min-w-0">{state.errorMessage}</span>
                </span>
              </SapAlert>
            ) : null}
            {state.expanded && state.markdown !== null ? (
              <pre
                aria-label="Состав диагностики"
                className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border/60 bg-code px-3 py-2.5 font-mono text-foreground text-xs leading-5"
                data-slot="sap-diagnostics-preview"
              >
                {state.markdown}
              </pre>
            ) : null}
          </div>
        ) : null}
      </SapSettingsRow>
    </div>
  );
}

export interface DiagnosticsSettingsRowProps {
  readonly collect: (() => Promise<Pick<SapDiagnosticsCollectResult, "markdown">>) | null;
  readonly writeClipboard?: ((text: string) => Promise<void>) | undefined;
}

export function DiagnosticsSettingsRow({ collect, writeClipboard }: DiagnosticsSettingsRowProps) {
  const [state, setState] = useState<DiagnosticsCopyState>(INITIAL_DIAGNOSTICS_COPY_STATE);
  const ctrlRef = useRef<DiagnosticsCopyController | null>(null);
  const depsRef = useRef({ collect, writeClipboard });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest callbacks without recreating controller
  useEffect(() => {
    depsRef.current = { collect, writeClipboard };
  }, [collect, writeClipboard]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns copy controller timer lifecycle
  useEffect(() => {
    const ctrl = createDiagnosticsCopyController({
      collect: () =>
        depsRef.current.collect?.() ?? Promise.reject(new Error("SAP client is unavailable.")),
      writeClipboard: async (text) => {
        if (depsRef.current.writeClipboard) return depsRef.current.writeClipboard(text);
        if (typeof navigator === "undefined" || !navigator.clipboard?.writeText)
          throw new Error("Clipboard API is unavailable.");
        await navigator.clipboard.writeText(text);
      },
      onChange: setState,
    });
    ctrlRef.current = ctrl;
    return () => {
      ctrl.dispose();
      if (ctrlRef.current === ctrl) ctrlRef.current = null;
    };
  }, []);
  return (
    <DiagnosticsSettingsRowView
      disabled={collect === null}
      onCopy={() => void ctrlRef.current?.copy()}
      onDismissError={() => ctrlRef.current?.dismissError()}
      onRetry={() => void ctrlRef.current?.retry()}
      onToggleExpanded={() => void ctrlRef.current?.toggleExpanded()}
      state={state}
    />
  );
}
