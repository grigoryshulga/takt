import { useCallback, useEffect, useRef, useState } from "react";
import type { SapUiNotification } from "../core/laneContracts";
import { useScopedBanner } from "../core/ui/useScopedBanner";
import { errorText, formatUncertainFailureMessage, isUncertainFailure } from "./worktreeHelpers";

export interface WorktreeGuard {
  readonly signal: AbortSignal;
  readonly isCurrent: () => boolean;
}
export interface WorktreeActionOptions {
  readonly onUncertain?: (() => void) | undefined;
}
export interface WorktreeAction {
  readonly busy: boolean;
  readonly error: string;
  readonly notice: string;
  readonly noticeSeq: number;
  readonly uncertain: string;
  run(
    task: (guard: WorktreeGuard) => Promise<string | undefined | void>,
    options?: WorktreeActionOptions | undefined,
  ): Promise<void>;
  setError(value: string): void;
  setNotice(value: string): void;
  setUncertain(value: string): void;
  clearError(): void;
  clearNotice(): void;
  clearUncertain(): void;
  clear(): void;
}

export function useWorktreeAction(
  workspaceId = "",
  notify?: ((notification: SapUiNotification) => void) | undefined,
): WorktreeAction {
  const [busy, setBusy] = useState(false);
  const err = useScopedBanner(workspaceId);
  const note = useScopedBanner(workspaceId);
  const unc = useScopedBanner(workspaceId);
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);
  const notifyRef = useRef(notify);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest toast notifier ref without recreating action callbacks
  useEffect(() => {
    notifyRef.current = notify;
  }, [notify]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the unmount guard and in-flight abort in step with this component
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      controller.current = null;
    };
  }, []);

  const setError = useCallback(
    (value: string) =>
      value && notifyRef.current
        ? notifyRef.current({ title: "Действие не выполнено", body: value, tone: "error" })
        : err.set(value),
    [err],
  );
  const setNotice = useCallback(
    (value: string) =>
      value && notifyRef.current
        ? notifyRef.current({ title: "SAP", body: value, tone: "success" })
        : note.set(value),
    [note],
  );
  const clear = useCallback(() => {
    err.clear();
    note.clear();
    unc.clear();
  }, [err, note, unc]);

  const run = useCallback(
    async (
      task: (guard: WorktreeGuard) => Promise<string | undefined | void>,
      options?: WorktreeActionOptions | undefined,
    ) => {
      controller.current?.abort();
      const active = new AbortController();
      controller.current = active;
      const isCurrent = () =>
        mounted.current && !active.signal.aborted && controller.current === active;
      setBusy(true);
      clear();
      try {
        const result = await task({ isCurrent, signal: active.signal });
        if (isCurrent() && typeof result === "string" && result) setNotice(result);
      } catch (cause) {
        if (!isCurrent()) return;
        if (isUncertainFailure(cause)) {
          options?.onUncertain?.();
          unc.set(formatUncertainFailureMessage(cause));
        } else setError(errorText(cause));
      } finally {
        if (isCurrent()) setBusy(false);
        if (controller.current === active) controller.current = null;
      }
    },
    [clear, setError, setNotice, unc],
  );

  return {
    busy,
    error: err.value,
    notice: note.value,
    noticeSeq: note.seq,
    uncertain: unc.value,
    run,
    setError,
    setNotice,
    setUncertain: unc.set,
    clearError: err.clear,
    clearNotice: note.clear,
    clearUncertain: unc.clear,
    clear,
  };
}
