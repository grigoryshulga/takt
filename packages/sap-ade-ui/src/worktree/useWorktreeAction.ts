import { useCallback, useState } from "react";
import { errorText } from "./worktreeHelpers";

export interface WorktreeAction {
  readonly busy: boolean;
  readonly error: string;
  readonly notice: string;
  run(task: () => Promise<string | undefined | void>): Promise<void>;
  setError(value: string): void;
  setNotice(value: string): void;
  clear(): void;
}

export function useWorktreeAction(initialNotice = ""): WorktreeAction {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState(initialNotice);

  const run = useCallback(async (task: () => Promise<string | undefined | void>) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await task();
      if (typeof result === "string") setNotice(result);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }, []);

  return {
    busy,
    error,
    notice,
    run,
    setError,
    setNotice,
    clear: useCallback(() => {
      setError("");
      setNotice("");
    }, []),
  };
}
