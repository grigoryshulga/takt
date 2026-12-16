import type {
  SapEffectivePrWritingStyle,
  SapInheritedWritingStyle,
  SapPrWritingStyleConfig,
  SapPrWritingStyleMode,
} from "@sap-ade/core/ports";
import { redactSapSecrets } from "./ports/eventBus.ts";

export const MAX_SAP_PR_WRITING_STYLE_RUNES = 4000 as const;

export const DEFAULT_SAP_PR_WRITING_STYLE: SapPrWritingStyleConfig = Object.freeze({
  mode: "inherit",
  customInstructions: "",
});

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const countCodePoints = (text: string): number => Array.from(text).length;

const truncateCodePoints = (text: string, maxRunes: number): string => {
  const chars = Array.from(text);
  if (chars.length <= maxRunes) return text;
  return chars.slice(0, maxRunes).join("");
};

/**
 * High-precision secret detectors matching `takt-core!84` so normal prose mentioning
 * "Authorization: verify AUTHORITY-CHECK" or "password: never include raw values"
 * is never falsely rejected.
 */
const EMBEDDED_SECRET_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/\b(authorization\s*:\s*bearer\s+)[A-Za-z0-9._~+/=-]{6,}/giu, "$1[redacted]"],
  [/\b(authorization\s*:\s*basic\s+)[A-Za-z0-9+/=]{8,}/giu, "$1[redacted]"],
  [/\b(private-token\s*:\s*)[A-Za-z0-9._~+/=-]{6,}/giu, "$1[redacted]"],
  [/\bglpat-[A-Za-z0-9_-]{8,}\b/gu, "[redacted]"],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@(?=[^\s/]+)/giu, "$1[redacted]@"],
  [
    /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END\s+[A-Z0-9 ]*PRIVATE KEY-----|$)/gu,
    "[redacted]",
  ],
  [
    /\b((?:sap[-_]?password|password|passwd|api[-_]?key|access[-_]?token|client[-_]?secret)\s*=\s*)(?!["']?(?:never|do\s+not|redacted|placeholder|<|\{\{|\$))["']?[A-Za-z0-9._~+/!@#$%^&*()-]{6,}["']?/giu,
    "$1[redacted]",
  ],
];

export function containsEmbeddedSapSecret(text: string): boolean {
  return EMBEDDED_SECRET_RULES.some(([pattern]) => {
    pattern.lastIndex = 0;
    return pattern.test(text);
  });
}

export function redactEmbeddedSapSecrets(text: string): string {
  const afterRules = EMBEDDED_SECRET_RULES.reduce((current, [pattern, replacement]) => {
    pattern.lastIndex = 0;
    return current.replace(pattern, replacement);
  }, text);
  return redactSapSecrets(afterRules);
}

const normalizeLineEndingsAndTrim = (raw: string): string => raw.replace(/\r\n?/g, "\n").trim();

const hasForbiddenControlChars = (text: string): boolean =>
  text.includes("\u0000") || text.includes("\u001b");

/**
 * Strictly validates and normalizes `SapPrWritingStyleConfig` for RPC/storage writes.
 * Rejects unsupported modes, NUL/ESC control characters, >4000 UTF-8 code points,
 * and embedded credentials/tokens.
 */
export function normalizeSapPrWritingStyle(input: unknown): SapPrWritingStyleConfig {
  if (!isPlainRecord(input)) {
    throw new Error("Invalid prWritingStyle: expected an object.");
  }
  const mode = input.mode;
  if (mode !== "inherit" && mode !== "custom") {
    throw new Error(
      `Invalid prWritingStyle.mode: "${String(mode)}". Expected "inherit" or "custom".`,
    );
  }
  const rawInstructions = input.customInstructions;
  if (rawInstructions !== undefined && typeof rawInstructions !== "string") {
    throw new Error("Invalid prWritingStyle.customInstructions: expected a string.");
  }
  const normalized = normalizeLineEndingsAndTrim(rawInstructions ?? "");
  if (hasForbiddenControlChars(normalized)) {
    throw new Error("prWritingStyle.customInstructions must not contain NUL or ESC characters.");
  }
  if (countCodePoints(normalized) > MAX_SAP_PR_WRITING_STYLE_RUNES) {
    throw new Error(
      `prWritingStyle.customInstructions exceeds maximum length of ${MAX_SAP_PR_WRITING_STYLE_RUNES} characters.`,
    );
  }
  if (containsEmbeddedSapSecret(normalized)) {
    throw new Error(
      "prWritingStyle.customInstructions must not contain embedded secrets, tokens, or credentials.",
    );
  }
  return {
    mode: mode as SapPrWritingStyleMode,
    customInstructions: normalized,
  };
}

/**
 * Lenient parser for reading persisted or legacy storage without throwing.
 * Falls back to `DEFAULT_SAP_PR_WRITING_STYLE` if the payload is malformed or unsafe.
 */
export function sanitizeSapPrWritingStyle(input: unknown): SapPrWritingStyleConfig {
  if (!isPlainRecord(input)) return DEFAULT_SAP_PR_WRITING_STYLE;
  try {
    return normalizeSapPrWritingStyle(input);
  } catch {
    return DEFAULT_SAP_PR_WRITING_STYLE;
  }
}

/**
 * Sanitizes raw `prWritingStyle` payloads read from disk/settings for Settings Sync export:
 * redacts any embedded secrets, strips NUL/ESC control characters, and bounds to 4000 runes.
 */
export function sanitizeSapPrWritingStyleForSync(
  raw: unknown,
): SapPrWritingStyleConfig | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const mode = raw.mode === "inherit" || raw.mode === "custom" ? raw.mode : null;
  if (mode === null) return undefined;
  const rawInstructions = typeof raw.customInstructions === "string" ? raw.customInstructions : "";
  const cleaned = truncateCodePoints(
    normalizeLineEndingsAndTrim(
      redactEmbeddedSapSecrets(rawInstructions).replace(/[\u0000\u001b]/g, ""),
    ),
    MAX_SAP_PR_WRITING_STYLE_RUNES,
  );
  if (containsEmbeddedSapSecret(cleaned)) {
    return { mode, customInstructions: "" };
  }
  try {
    return normalizeSapPrWritingStyle({ mode, customInstructions: cleaned });
  } catch {
    return { mode, customInstructions: "" };
  }
}

/**
 * Resolves effective SAP PR writing instructions by combining SAP-specific config
 * with T3 Code's inherited `ServerSettings.sourceControlWritingStyle`.
 */
export function resolveEffectiveSapPrWritingStyle(
  sapConfig: SapPrWritingStyleConfig | null | undefined,
  inherited: SapInheritedWritingStyle | null | undefined,
): SapEffectivePrWritingStyle {
  const safeConfig = sanitizeSapPrWritingStyle(sapConfig ?? DEFAULT_SAP_PR_WRITING_STYLE);
  if (safeConfig.mode === "custom") {
    return {
      mode: "custom",
      source: "custom",
      instructions: safeConfig.customInstructions,
      customInstructions: safeConfig.customInstructions,
    };
  }

  const inheritedMode = inherited?.mode;
  const rawInherited =
    typeof inherited?.customInstructions === "string"
      ? normalizeLineEndingsAndTrim(inherited.customInstructions)
      : "";

  if (rawInherited.length > 0 && !hasForbiddenControlChars(rawInherited)) {
    const safeInherited = containsEmbeddedSapSecret(rawInherited)
      ? redactEmbeddedSapSecrets(rawInherited)
      : rawInherited;
    const bounded = truncateCodePoints(safeInherited, MAX_SAP_PR_WRITING_STYLE_RUNES).trim();
    if (bounded.length > 0 && !containsEmbeddedSapSecret(bounded)) {
      return {
        mode: "inherit",
        source: "inherited",
        instructions: bounded,
        customInstructions: "",
        ...(inheritedMode === undefined ? {} : { inheritedMode }),
      };
    }
  }

  return {
    mode: "inherit",
    source: "none",
    instructions: "",
    customInstructions: "",
    ...(inheritedMode === undefined ? {} : { inheritedMode }),
  };
}
