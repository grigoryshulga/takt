import { useCallback, useEffect, useRef, useState } from "react";
import type { SapUiNotification } from "../core/laneContracts";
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
  readonly uncertain: string;
  run(
    task: (guard: WorktreeGuard) => Promise<string | undefined | void>,
    options?: WorktreeActionOptions | undefined,
  ): Promise<void>;
  setError(value: string): void;
  setNotice(value: string): void;
  setUncertain(value: string): void;
  clear(): void;
}

export function useWorktreeAction(
  _workspaceId = "",
  notify?: ((notification: SapUiNotification) => void) | undefined,
): WorktreeAction {
  const [busy, setBusy] = useState(false);
  const [error, setErrorState] = useState("");
  const [notice, setNoticeState] = useState("");
  const [uncertain, setUncertain] = useState("");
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

  const setError = useCallback((value: string) => {
    if (value && notifyRef.current) {
      notifyRef.current({ title: "Действие не выполнено", body: value, tone: "error" });
      return;
    }
    setErrorState(value);
  }, []);

  const setNotice = useCallback((value: string) => {
    if (value && notifyRef.current) {
      notifyRef.current({ title: "SAP", body: value, tone: "success" });
      return;
    }
    setNoticeState(value);
  }, []);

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
      setErrorState("");
      setNoticeState("");
      setUncertain("");
      try {
        const result = await task({ isCurrent, signal: active.signal });
        if (!isCurrent()) return;
        if (typeof result === "string" && result) setNotice(result);
      } catch (cause) {
        if (!isCurrent()) return;
        if (isUncertainFailure(cause)) {
          options?.onUncertain?.();
          setUncertain(formatUncertainFailureMessage(cause));
        } else {
          setError(errorText(cause));
        }
      } finally {
        if (isCurrent()) setBusy(false);
        if (controller.current === active) controller.current = null;
      }
    },
    [setError, setNotice],
  );

  return {
    busy,
    error,
    notice,
    uncertain,
    run,
    setError,
    setNotice,
    setUncertain,
    clear: useCallback(() => {
      setErrorState("");
      setNoticeState("");
      setUncertain("");
    }, []),
  };
}
