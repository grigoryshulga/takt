import type { EventBusPort } from "@sap-ade/core/ports";

const REDACTED = "[redacted]";

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
  [
    /(\b(?:authorization|password|passwd|secret|token|api[-_]?key)\b["']?\s*[:=]\s*["']?)[^\s"',;}]+/gi,
    `$1${REDACTED}`,
  ],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi, `$1${REDACTED}@`],
  [/(?:\.sap-ade-credentials|\.orca-sap-worktrees-credentials)[^\s"']*/g, REDACTED],
];

/** Strips credentials from anything that can reach a log or an RPC error body. */
export function redactSapSecrets(text: string): string {
  return SECRET_PATTERNS.reduce(
    (current, [pattern, replacement]) => current.replace(pattern, replacement),
    text,
  );
}

const redactMeta = (
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  if (meta === undefined) return undefined;
  try {
    const serialized = redactSapSecrets(JSON.stringify(meta));
    const parsed: unknown = JSON.parse(serialized);
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : { value: serialized };
  } catch {
    return { redacted: REDACTED };
  }
};

export interface SapAdeEventBusOptions {
  readonly log?: ((message: string, meta: Record<string, unknown> | undefined) => void) | undefined;
}

export interface SapAdeEventBus extends EventBusPort {
  readonly listenerCount: (event: string) => number;
}

/** In-memory domain events plus redacted logging; the host decides where log lines land. */
export function createSapAdeEventBus(options: SapAdeEventBusOptions = {}): SapAdeEventBus {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();

  return {
    emit(event, payload) {
      for (const listener of listeners.get(event) ?? []) listener(payload);
    },
    on(event, listener) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(event);
      };
    },
    log(message, meta) {
      options.log?.(redactSapSecrets(message), redactMeta(meta));
    },
    listenerCount(event) {
      return listeners.get(event)?.size ?? 0;
    },
  };
}
