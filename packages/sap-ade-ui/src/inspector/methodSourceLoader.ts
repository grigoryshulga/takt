// oxlint-disable effecttsgo/global-timers -- SAP ADE UI owns debounce and polling timers in the browser renderer, outside the Effect runtime.
import type { SapApiClient } from "../core/sapApiClient";

export const METHOD_SOURCE_DEBOUNCE_MS = 130;

export interface MethodSourceData {
  readonly code: string;
  readonly truncated: boolean;
}

export type MethodSourceState =
  | { readonly status: "idle" }
  | { readonly status: "loading"; readonly methodName: string }
  | {
      readonly status: "ready";
      readonly methodName: string;
      readonly code: string;
      readonly truncated: boolean;
    }
  | {
      readonly status: "empty";
      readonly methodName: string;
      readonly reason: "interface" | "abstract" | "empty";
    }
  | { readonly status: "error"; readonly methodName: string; readonly message: string };

export interface MethodSourceTarget {
  readonly methodName: string;
  readonly isInterface?: boolean | undefined;
  readonly isAbstract?: boolean | undefined;
}

export interface MethodSourceController {
  select(
    target: MethodSourceTarget | null,
    opts?: {
      readonly immediate?: boolean | undefined;
      readonly force?: boolean | undefined;
    },
  ): void;
  retry(target: MethodSourceTarget): void;
  clearCache(): void;
  hasCached(methodName: string): boolean;
  dispose(): void;
}

export interface MethodSourceControllerOptions {
  readonly client: SapApiClient;
  readonly workspaceId: string;
  readonly objectName: string;
  readonly debounceMs?: number | undefined;
  readonly onStateChange: (state: MethodSourceState) => void;
}

function methodSourceErrorText(cause: unknown): string {
  return cause instanceof Error && cause.message
    ? cause.message
    : "Не удалось загрузить исходный код метода.";
}

export async function loadClassMethodSource(
  client: SapApiClient,
  workspaceId: string,
  objectName: string,
  methodName: string,
  signal: AbortSignal,
): Promise<MethodSourceData> {
  const result = await client.request(
    "sap.repository.source",
    {
      workspaceId,
      object: { type: "CLAS", name: objectName },
      method: methodName,
    },
    {
      signal,
      timeoutMs: 60_000,
      caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
    },
  );
  return {
    code: typeof result?.code === "string" ? result.code : "",
    truncated: result?.truncated === true,
  };
}

export function createMethodSourceController({
  client,
  workspaceId,
  objectName,
  debounceMs = METHOD_SOURCE_DEBOUNCE_MS,
  onStateChange,
}: MethodSourceControllerOptions): MethodSourceController {
  const cache = new Map<string, MethodSourceData>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;
  let requestSeq = 0;
  let currentKey = "";
  let disposed = false;

  const cancelPending = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (activeController) {
      activeController.abort();
      activeController = null;
    }
    requestSeq += 1;
  };

  const emit = (state: MethodSourceState) => {
    if (disposed) return;
    onStateChange(state);
  };

  const emitLoaded = (
    methodName: string,
    data: MethodSourceData,
    isAbstract: boolean | undefined,
  ) => {
    if (data.code.trim().length === 0) {
      emit({
        status: "empty",
        methodName,
        reason: isAbstract ? "abstract" : "empty",
      });
      return;
    }
    emit({
      status: "ready",
      methodName,
      code: data.code,
      truncated: data.truncated,
    });
  };

  const select: MethodSourceController["select"] = (target, opts) => {
    if (disposed) return;
    cancelPending();
    const methodName = target?.methodName.trim() ?? "";
    if (!target || !methodName || !objectName.trim()) {
      currentKey = "";
      emit({ status: "idle" });
      return;
    }

    const key = methodName.toUpperCase();
    currentKey = key;

    if (target.isInterface) {
      emit({ status: "empty", methodName, reason: "interface" });
      return;
    }

    if (!opts?.force) {
      const cached = cache.get(key);
      if (cached) {
        emitLoaded(methodName, cached, target.isAbstract);
        return;
      }
    }

    const seq = requestSeq;
    emit({ status: "loading", methodName });

    const startFetch = () => {
      if (disposed || seq !== requestSeq || currentKey !== key) return;
      const controller = new AbortController();
      activeController = controller;
      void loadClassMethodSource(client, workspaceId, objectName, methodName, controller.signal)
        .then((data) => {
          if (disposed || controller.signal.aborted || seq !== requestSeq || currentKey !== key) {
            return;
          }
          cache.set(key, data);
          emitLoaded(methodName, data, target.isAbstract);
        })
        .catch((cause: unknown) => {
          if (disposed || controller.signal.aborted || seq !== requestSeq || currentKey !== key) {
            return;
          }
          emit({
            status: "error",
            methodName,
            message: methodSourceErrorText(cause),
          });
        })
        .finally(() => {
          if (activeController === controller) {
            activeController = null;
          }
        });
    };

    const delay = opts?.immediate ? 0 : Math.max(0, debounceMs);
    if (delay === 0) {
      startFetch();
      return;
    }
    timer = setTimeout(() => {
      timer = null;
      startFetch();
    }, delay);
  };

  return {
    select,
    retry(target) {
      select(target, { immediate: true, force: true });
    },
    clearCache() {
      cache.clear();
    },
    hasCached(methodName) {
      return cache.has(methodName.trim().toUpperCase());
    },
    dispose() {
      disposed = true;
      cancelPending();
    },
  };
}
