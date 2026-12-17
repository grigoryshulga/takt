import { AlertCircleIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { SapDiagnosticsCollectResult } from "../core/sapRpcTypes";
import { SapAlert } from "../core/ui/SapAlert";
import { SapButton } from "../core/ui/SapButton";
import {
  createDiagnosticsCopyController,
  INITIAL_DIAGNOSTICS_COPY_STATE,
  type DiagnosticsCopyController,
  type DiagnosticsCopyState,
} from "./diagnosticsCopyController";
import { SapSettingsRow } from "./SettingsLayout";

export const DIAGNOSTICS_ROW_TITLE = "Диагностика для баг-репорта";
export const DIAGNOSTICS_ROW_DESCRIPTION =
  "Версия Takt, ОС, версия ядра и последние ошибки без секретов, токенов, доменов и мандантов.";

export interface DiagnosticsSettingsRowViewProps {
  readonly state: DiagnosticsCopyState;
  readonly disabled?: boolean | undefined;
  readonly onCopy: () => void;
  readonly onToggleExpanded: () => void;
  readonly onRetry: () => void;
  readonly onDismissError: () => void;
}

export function DiagnosticsSettingsRowView({
  state,
  disabled = false,
  onCopy,
  onToggleExpanded,
  onRetry,
  onDismissError,
}: DiagnosticsSettingsRowViewProps) {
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
        description={DIAGNOSTICS_ROW_DESCRIPTION}
        title={DIAGNOSTICS_ROW_TITLE}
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

const writeToSystemClipboard = async (text: string): Promise<void> => {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    throw new Error("Clipboard API is unavailable.");
  }
  await navigator.clipboard.writeText(text);
};

export function DiagnosticsSettingsRow({ collect, writeClipboard }: DiagnosticsSettingsRowProps) {
  const [state, setState] = useState<DiagnosticsCopyState>(INITIAL_DIAGNOSTICS_COPY_STATE);
  const controllerRef = useRef<DiagnosticsCopyController | null>(null);
  const depsRef = useRef({ collect, writeClipboard });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the latest collect/clipboard callbacks without recreating the controller
  useEffect(() => {
    depsRef.current = { collect, writeClipboard };
  }, [collect, writeClipboard]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- owns the copy controller's auto-reset timer and disposes it on unmount
  useEffect(() => {
    const controller = createDiagnosticsCopyController({
      collect: () => {
        const current = depsRef.current.collect;
        return current ? current() : Promise.reject(new Error("SAP client is unavailable."));
      },
      writeClipboard: (text) => (depsRef.current.writeClipboard ?? writeToSystemClipboard)(text),
      onChange: setState,
    });
    controllerRef.current = controller;
    return () => {
      controller.dispose();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, []);

  return (
    <DiagnosticsSettingsRowView
      disabled={collect === null}
      onCopy={() => void controllerRef.current?.copy()}
      onDismissError={() => controllerRef.current?.dismissError()}
      onRetry={() => void controllerRef.current?.retry()}
      onToggleExpanded={() => void controllerRef.current?.toggleExpanded()}
      state={state}
    />
  );
}
