// oxlint-disable effecttsgo/global-timers -- UI action status auto-reset timer lives in the browser renderer.
import { useCallback, useEffect, useRef, useState } from "react";

export type SapAsyncActionStatus = "idle" | "pending" | "success" | "error";

export interface UseAsyncActionOptions<TResult = unknown> {
  /** Auto-reset from `"success"` or `"error"` back to `"idle"` after this delay (ms). Set `0` to disable. */
  readonly resetDelayMs?: number | undefined;
  readonly onSuccess?: ((result: TResult) => void) | undefined;
  readonly onError?: ((error: unknown) => void) | undefined;
}

export interface UseAsyncActionReturn<TArgs extends readonly unknown[], TResult> {
  readonly status: SapAsyncActionStatus;
  readonly pending: boolean;
  readonly error: unknown;
  readonly result: TResult | undefined;
  readonly run: (...args: TArgs) => Promise<TResult | undefined>;
  readonly reset: () => void;
}

/**
 * Deep lifecycle hook for async button actions (`idle -> pending -> success | error -> idle`).
 * Prevents duplicate in-flight invocations (double-click lock), guarantees `pending` cleanup in
 * `finally`, and avoids `setState` after unmount.
 */
export function useAsyncAction<TArgs extends readonly unknown[], TResult>(
  action: (...args: TArgs) => Promise<TResult>,
  options: UseAsyncActionOptions<TResult> = {},
): UseAsyncActionReturn<TArgs, TResult> {
  const { resetDelayMs = 2_400, onSuccess, onError } = options;
  const [status, setStatus] = useState<SapAsyncActionStatus>("idle");
  const [error, setError] = useState<unknown>(undefined);
  const [result, setResult] = useState<TResult | undefined>(undefined);

  const actionRef = useRef(action);
  const onSuccessRef = useRef(onSuccess);
  const onErrorRef = useRef(onError);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest callback references without recreating stable run()
  useEffect(() => {
    actionRef.current = action;
    onSuccessRef.current = onSuccess;
    onErrorRef.current = onError;
  }, [action, onSuccess, onError]);

  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearResetTimer = useCallback(() => {
    if (resetTimerRef.current !== null) {
      clearTimeout(resetTimerRef.current);
      resetTimerRef.current = null;
    }
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime and clears pending reset timer on unmount
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearResetTimer();
    };
  }, [clearResetTimer]);

  const scheduleReset = useCallback(() => {
    clearResetTimer();
    if (resetDelayMs <= 0) return;
    resetTimerRef.current = setTimeout(() => {
      resetTimerRef.current = null;
      if (mountedRef.current) {
        setStatus("idle");
      }
    }, resetDelayMs);
  }, [clearResetTimer, resetDelayMs]);

  const reset = useCallback(() => {
    clearResetTimer();
    if (!mountedRef.current) return;
    setStatus("idle");
    setError(undefined);
    setResult(undefined);
  }, [clearResetTimer]);

  const run = useCallback(
    async (...args: TArgs): Promise<TResult | undefined> => {
      if (inFlightRef.current) return undefined;
      inFlightRef.current = true;
      clearResetTimer();
      if (mountedRef.current) {
        setStatus("pending");
        setError(undefined);
      }
      try {
        const value = await actionRef.current(...args);
        if (mountedRef.current) {
          setResult(value);
          setStatus("success");
          scheduleReset();
        }
        onSuccessRef.current?.(value);
        return value;
      } catch (caught) {
        if (mountedRef.current) {
          setError(caught);
          setStatus("error");
          scheduleReset();
        }
        onErrorRef.current?.(caught);
        return undefined;
      } finally {
        inFlightRef.current = false;
      }
    },
    [clearResetTimer, scheduleReset],
  );

  return {
    status,
    pending: status === "pending",
    error,
    result,
    run,
    reset,
  };
}
