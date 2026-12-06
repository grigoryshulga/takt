import type { EventBusPort } from "@sap-ade/core/ports";

const REDACTED = "[redacted]";

const SENSITIVE_KEY =
  /^(?:password|passwd|secret|token|authorization|cookie|dpop|api[-_]?key|apikey|credentials)$/i;

const SECRET_KEY_VALUE = String.raw`(\b(?:authorization|password|passwd|secret|token|api[-_]?key|cookie|dpop|apikey|credentials)\b["']?\s*[:=]\s*)`;

const SECRET_PATTERNS: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(Bearer)\s+[A-Za-z0-9._~+/=-]+/gi, `$1 ${REDACTED}`],
  [/\b(Basic)\s+[A-Za-z0-9+/=]+/gi, `$1 ${REDACTED}`],
  [new RegExp(`${SECRET_KEY_VALUE}"(?:\\\\.|[^"\\\\])*"`, "gi"), `$1"${REDACTED}"`],
  [new RegExp(`${SECRET_KEY_VALUE}'[^']*'`, "gi"), `$1'${REDACTED}'`],
  [new RegExp(`${SECRET_KEY_VALUE}(?!(?:Bearer|Basic)\\b)[^\\s"',;}]+`, "gi"), `$1${REDACTED}`],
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

/** Walks metadata so a sensitive key's whole value is replaced, however deeply nested. */
const redactValue = (value: unknown, key?: string): unknown => {
  if (key !== undefined && SENSITIVE_KEY.test(key)) return REDACTED;
  if (typeof value === "string") return redactSapSecrets(value);
  if (Array.isArray(value)) return value.map((entry) => redactValue(entry));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        redactValue(entryValue, entryKey),
      ]),
    );
  }
  return value;
};

/** Redacts sensitive keys and credential patterns inside push-event payloads. */
export function redactSapPayload(payload: Record<string, unknown>): Record<string, unknown> {
  try {
    return redactValue(payload) as Record<string, unknown>;
  } catch {
    const workspaceId =
      typeof payload.workspaceId === "string" && payload.workspaceId.length > 0
        ? payload.workspaceId
        : undefined;
    return workspaceId === undefined ? { redacted: REDACTED } : { workspaceId, redacted: REDACTED };
  }
}

const redactMeta = (
  meta: Record<string, unknown> | undefined,
): Record<string, unknown> | undefined => {
  if (meta === undefined) return undefined;
  try {
    return redactValue(meta) as Record<string, unknown>;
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
