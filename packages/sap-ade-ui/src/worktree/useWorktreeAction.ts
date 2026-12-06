import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, isUncertainFailure, uncertainOutcomeMessage } from "./worktreeHelpers";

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

export function useWorktreeAction(_workspaceId = ""): WorktreeAction {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [uncertain, setUncertain] = useState("");
  const mounted = useRef(true);
  const controller = useRef<AbortController | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the unmount guard and in-flight abort in step with this component
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      controller.current = null;
    };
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
      setError("");
      setNotice("");
      setUncertain("");
      try {
        const result = await task({ isCurrent, signal: active.signal });
        if (!isCurrent()) return;
        if (typeof result === "string") setNotice(result);
      } catch (cause) {
        if (!isCurrent()) return;
        if (isUncertainFailure(cause)) {
          options?.onUncertain?.();
          setUncertain(uncertainOutcomeMessage);
        } else {
          setError(errorText(cause));
        }
      } finally {
        if (isCurrent()) setBusy(false);
        if (controller.current === active) controller.current = null;
      }
    },
    [],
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
      setError("");
      setNotice("");
      setUncertain("");
    }, []),
  };
}
