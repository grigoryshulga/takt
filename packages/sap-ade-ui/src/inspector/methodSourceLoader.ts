// oxlint-disable effecttsgo/global-timers -- UI debounce timer in browser renderer.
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
    opts?: { readonly immediate?: boolean; readonly force?: boolean },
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

export async function loadClassMethodSource(
  client: SapApiClient,
  workspaceId: string,
  objectName: string,
  methodName: string,
  signal: AbortSignal,
): Promise<MethodSourceData> {
  const res = await client.request(
    "sap.repository.source",
    { workspaceId, object: { type: "CLAS", name: objectName }, method: methodName },
    {
      signal,
      timeoutMs: 60_000,
      caller: { surface: "editor", contributionId: "sap-inspect", workspaceId },
    },
  );
  return {
    code: typeof res?.code === "string" ? res.code : "",
    truncated: res?.truncated === true,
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
  let activeCtrl: AbortController | null = null;
  let seq = 0;
  let currentKey = "";
  let disposed = false;

  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    activeCtrl?.abort();
    activeCtrl = null;
    seq += 1;
  };
  const emit = (s: MethodSourceState) => {
    if (!disposed) onStateChange(s);
  };
  const emitData = (methodName: string, data: MethodSourceData, isAbstract?: boolean) =>
    emit(
      data.code.trim()
        ? { status: "ready", methodName, code: data.code, truncated: data.truncated }
        : { status: "empty", methodName, reason: isAbstract ? "abstract" : "empty" },
    );

  const select: MethodSourceController["select"] = (target, opts) => {
    if (disposed) return;
    cancel();
    const methodName = target?.methodName.trim() ?? "";
    if (!target || !methodName || !objectName.trim()) {
      currentKey = "";
      emit({ status: "idle" });
      return;
    }
    const key = methodName.toUpperCase();
    currentKey = key;
    if (target.isInterface) return emit({ status: "empty", methodName, reason: "interface" });
    if (!opts?.force) {
      const hit = cache.get(key);
      if (hit) return emitData(methodName, hit, target.isAbstract);
    }
    const mySeq = seq;
    emit({ status: "loading", methodName });
    const start = () => {
      if (disposed || mySeq !== seq || currentKey !== key) return;
      const ctrl = new AbortController();
      activeCtrl = ctrl;
      void loadClassMethodSource(client, workspaceId, objectName, methodName, ctrl.signal)
        .then((data) => {
          if (disposed || ctrl.signal.aborted || mySeq !== seq || currentKey !== key) return;
          cache.set(key, data);
          emitData(methodName, data, target.isAbstract);
        })
        .catch((cause) => {
          if (disposed || ctrl.signal.aborted || mySeq !== seq || currentKey !== key) return;
          emit({
            status: "error",
            methodName,
            message:
              cause instanceof Error && cause.message
                ? cause.message
                : "Не удалось загрузить исходный код метода.",
          });
        })
        .finally(() => {
          if (activeCtrl === ctrl) activeCtrl = null;
        });
    };
    const delay = opts?.immediate ? 0 : Math.max(0, debounceMs);
    if (delay === 0) start();
    else
      timer = setTimeout(() => {
        timer = null;
        start();
      }, delay);
  };

  return {
    select,
    retry: (t) => select(t, { immediate: true, force: true }),
    clearCache: () => cache.clear(),
    hasCached: (m) => cache.has(m.trim().toUpperCase()),
    dispose: () => {
      disposed = true;
      cancel();
    },
  };
}
