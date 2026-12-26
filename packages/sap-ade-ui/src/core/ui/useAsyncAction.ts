// oxlint-disable effecttsgo/global-timers -- UI action status auto-reset timer lives in the browser renderer.
import { useCallback, useEffect, useRef, useState } from "react";

export type SapAsyncActionStatus = "idle" | "pending" | "success" | "error";
export interface UseAsyncActionOptions<TResult = unknown> {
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

export function useAsyncAction<TArgs extends readonly unknown[], TResult>(
  action: (...args: TArgs) => Promise<TResult>,
  options: UseAsyncActionOptions<TResult> = {},
): UseAsyncActionReturn<TArgs, TResult> {
  const { resetDelayMs = 2_400, onSuccess, onError } = options;
  const [status, setStatus] = useState<SapAsyncActionStatus>("idle");
  const [error, setError] = useState<unknown>(undefined);
  const [result, setResult] = useState<TResult | undefined>(undefined);
  const cbs = useRef({ action, onSuccess, onError });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps latest callback references without recreating stable run()
  useEffect(() => {
    cbs.current = { action, onSuccess, onError };
  }, [action, onSuccess, onError]);

  const inFlight = useRef(false);
  const mounted = useRef(true);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearTimer = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
      timer.current = null;
    }
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks mount lifetime and clears pending reset timer on unmount
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  const scheduleReset = useCallback(() => {
    clearTimer();
    if (resetDelayMs <= 0) return;
    timer.current = setTimeout(() => {
      timer.current = null;
      if (mounted.current) setStatus("idle");
    }, resetDelayMs);
  }, [clearTimer, resetDelayMs]);

  const reset = useCallback(() => {
    clearTimer();
    if (!mounted.current) return;
    setStatus("idle");
    setError(undefined);
    setResult(undefined);
  }, [clearTimer]);

  const run = useCallback(
    async (...args: TArgs): Promise<TResult | undefined> => {
      if (inFlight.current) return undefined;
      inFlight.current = true;
      clearTimer();
      if (mounted.current) {
        setStatus("pending");
        setError(undefined);
      }
      try {
        const value = await cbs.current.action(...args);
        if (mounted.current) {
          setResult(value);
          setStatus("success");
          scheduleReset();
        }
        cbs.current.onSuccess?.(value);
        return value;
      } catch (caught) {
        if (mounted.current) {
          setError(caught);
          setStatus("error");
          scheduleReset();
        }
        cbs.current.onError?.(caught);
        return undefined;
      } finally {
        inFlight.current = false;
      }
    },
    [clearTimer, scheduleReset],
  );

  return { status, pending: status === "pending", error, result, run, reset };
}
