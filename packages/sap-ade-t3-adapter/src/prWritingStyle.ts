import type {
  SapEffectivePrWritingStyle,
  SapInheritedWritingStyle,
  SapPrWritingStyleConfig,
} from "@sap-ade/core/ports";
import { redactSapSecrets } from "./ports/eventBus.ts";

export const MAX_SAP_PR_WRITING_STYLE_RUNES = 4000 as const;
export const DEFAULT_SAP_PR_WRITING_STYLE: SapPrWritingStyleConfig = Object.freeze({
  mode: "inherit",
  customInstructions: "",
});

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const truncateRunes = (text: string, max: number): string => {
  const chars = Array.from(text);
  return chars.length <= max ? text : chars.slice(0, max).join("");
};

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

export const containsEmbeddedSapSecret = (text: string): boolean =>
  EMBEDDED_SECRET_RULES.some(([re]) => {
    re.lastIndex = 0;
    return re.test(text);
  });

export const redactEmbeddedSapSecrets = (text: string): string =>
  redactSapSecrets(
    EMBEDDED_SECRET_RULES.reduce((cur, [re, rep]) => {
      re.lastIndex = 0;
      return cur.replace(re, rep);
    }, text),
  );

export function normalizeSapPrWritingStyle(input: unknown): SapPrWritingStyleConfig {
  if (!isRec(input)) throw new Error("Invalid prWritingStyle: expected an object.");
  if (input.mode !== "inherit" && input.mode !== "custom") {
    throw new Error(
      `Invalid prWritingStyle.mode: "${String(input.mode)}". Expected "inherit" or "custom".`,
    );
  }
  if (input.customInstructions !== undefined && typeof input.customInstructions !== "string") {
    throw new Error("Invalid prWritingStyle.customInstructions: expected a string.");
  }
  const normalized = (input.customInstructions ?? "").replace(/\r\n?/g, "\n").trim();
  if (normalized.includes("\u0000") || normalized.includes("\u001b")) {
    throw new Error("prWritingStyle.customInstructions must not contain NUL or ESC characters.");
  }
  if (Array.from(normalized).length > MAX_SAP_PR_WRITING_STYLE_RUNES) {
    throw new Error(
      `prWritingStyle.customInstructions exceeds maximum length of ${MAX_SAP_PR_WRITING_STYLE_RUNES} characters.`,
    );
  }
  if (containsEmbeddedSapSecret(normalized)) {
    throw new Error(
      "prWritingStyle.customInstructions must not contain embedded secrets, tokens, or credentials.",
    );
  }
  return { mode: input.mode, customInstructions: normalized };
}

export function sanitizeSapPrWritingStyle(input: unknown): SapPrWritingStyleConfig {
  if (!isRec(input)) return DEFAULT_SAP_PR_WRITING_STYLE;
  try {
    return normalizeSapPrWritingStyle(input);
  } catch {
    return DEFAULT_SAP_PR_WRITING_STYLE;
  }
}

export function sanitizeSapPrWritingStyleForSync(
  raw: unknown,
): SapPrWritingStyleConfig | undefined {
  if (!isRec(raw) || (raw.mode !== "inherit" && raw.mode !== "custom")) return undefined;
  const cleaned = truncateRunes(
    redactEmbeddedSapSecrets(
      typeof raw.customInstructions === "string" ? raw.customInstructions : "",
    )
      .replace(/[\u0000\u001b]/g, "")
      .replace(/\r\n?/g, "\n")
      .trim(),
    MAX_SAP_PR_WRITING_STYLE_RUNES,
  );
  if (containsEmbeddedSapSecret(cleaned)) return { mode: raw.mode, customInstructions: "" };
  try {
    return normalizeSapPrWritingStyle({ mode: raw.mode, customInstructions: cleaned });
  } catch {
    return { mode: raw.mode, customInstructions: "" };
  }
}

export function resolveEffectiveSapPrWritingStyle(
  sapConfig: SapPrWritingStyleConfig | null | undefined,
  inherited: SapInheritedWritingStyle | null | undefined,
): SapEffectivePrWritingStyle {
  const safe = sanitizeSapPrWritingStyle(sapConfig ?? DEFAULT_SAP_PR_WRITING_STYLE);
  if (safe.mode === "custom") {
    return {
      mode: "custom",
      source: "custom",
      instructions: safe.customInstructions,
      customInstructions: safe.customInstructions,
    };
  }
  const rawInh =
    typeof inherited?.customInstructions === "string"
      ? inherited.customInstructions.replace(/\r\n?/g, "\n").trim()
      : "";
  if (rawInh && !rawInh.includes("\u0000") && !rawInh.includes("\u001b")) {
    const bounded = truncateRunes(
      containsEmbeddedSapSecret(rawInh) ? redactEmbeddedSapSecrets(rawInh) : rawInh,
      MAX_SAP_PR_WRITING_STYLE_RUNES,
    ).trim();
    if (bounded && !containsEmbeddedSapSecret(bounded)) {
      return {
        mode: "inherit",
        source: "inherited",
        instructions: bounded,
        customInstructions: "",
        ...(inherited?.mode ? { inheritedMode: inherited.mode } : {}),
      };
    }
  }
  return {
    mode: "inherit",
    source: "none",
    instructions: "",
    customInstructions: "",
    ...(inherited?.mode ? { inheritedMode: inherited.mode } : {}),
  };
}
