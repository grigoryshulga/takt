import { describe, expect, it } from "vite-plus/test";

import {
  containsEmbeddedSapSecret,
  DEFAULT_SAP_PR_WRITING_STYLE,
  MAX_SAP_PR_WRITING_STYLE_RUNES,
  normalizeSapPrWritingStyle,
  redactEmbeddedSapSecrets,
  resolveEffectiveSapPrWritingStyle,
  sanitizeSapPrWritingStyle,
  sanitizeSapPrWritingStyleForSync,
} from "./prWritingStyle.ts";

describe("SAP PR writing style unit contract (migrated from E2E)", () => {
  it("normalizes and resolves custom instructions overriding inherited style", () => {
    const customText =
      "Пиши заголовок SAP PR в повелительном наклонении на русском и указывай статус проверок.";
    const normalized = normalizeSapPrWritingStyle({
      mode: "custom",
      customInstructions: `  ${customText}\r\n`,
    });
    expect(normalized).toEqual({
      mode: "custom",
      customInstructions: customText,
    });

    const effective = resolveEffectiveSapPrWritingStyle(normalized, {
      mode: "custom",
      customInstructions: "Inherited English style.",
    });
    expect(effective).toEqual({
      mode: "custom",
      source: "custom",
      instructions: customText,
      customInstructions: customText,
    });
  });

  it("inherits host writing style in inherit mode and falls back to none when empty", () => {
    expect(
      resolveEffectiveSapPrWritingStyle(DEFAULT_SAP_PR_WRITING_STYLE, {
        mode: "custom",
        customInstructions: "Summarize changed ABAP classes briefly.",
      }),
    ).toEqual({
      mode: "inherit",
      source: "inherited",
      instructions: "Summarize changed ABAP classes briefly.",
      customInstructions: "",
      inheritedMode: "custom",
    });

    expect(resolveEffectiveSapPrWritingStyle(undefined, undefined)).toEqual({
      mode: "inherit",
      source: "none",
      instructions: "",
      customInstructions: "",
    });
  });

  it("rejects invalid modes, control characters, oversized text, and embedded secrets", () => {
    expect(() => normalizeSapPrWritingStyle(null)).toThrow(/expected an object/);
    expect(() => normalizeSapPrWritingStyle({ mode: "auto" })).toThrow(/Invalid prWritingStyle/);
    expect(() =>
      normalizeSapPrWritingStyle({ mode: "custom", customInstructions: "bad\u0000text" }),
    ).toThrow(/NUL or ESC/);
    expect(() =>
      normalizeSapPrWritingStyle({
        mode: "custom",
        customInstructions: "a".repeat(MAX_SAP_PR_WRITING_STYLE_RUNES + 1),
      }),
    ).toThrow(/maximum length/);
    expect(containsEmbeddedSapSecret("Authorization: Bearer super-secret-token-value")).toBe(true);
    expect(containsEmbeddedSapSecret("Authorization: verify AUTHORITY-CHECK in ABAP code")).toBe(
      false,
    );
    expect(() =>
      normalizeSapPrWritingStyle({
        mode: "custom",
        customInstructions: "Use glpat-1234567890abcdef for auth",
      }),
    ).toThrow(/secrets/);

    expect(sanitizeSapPrWritingStyle({ mode: "broken" })).toEqual(DEFAULT_SAP_PR_WRITING_STYLE);
  });

  it("redacts secrets and bounds length for settings sync export", () => {
    const raw = `Follow style. password=TopSecret999\u001b${"x".repeat(MAX_SAP_PR_WRITING_STYLE_RUNES + 50)}`;
    const synced = sanitizeSapPrWritingStyleForSync({
      mode: "custom",
      customInstructions: raw,
    });
    expect(synced?.mode).toBe("custom");
    expect(synced?.customInstructions).toContain("[redacted]");
    expect(synced?.customInstructions).not.toContain("TopSecret999");
    expect(synced?.customInstructions).not.toContain("\u001b");
    expect(Array.from(synced?.customInstructions ?? "").length).toBeLessThanOrEqual(
      MAX_SAP_PR_WRITING_STYLE_RUNES,
    );
    expect(redactEmbeddedSapSecrets("https://user:pass123@sap.internal/path")).toBe(
      "https://[redacted]@sap.internal/path",
    );
    expect(sanitizeSapPrWritingStyleForSync({ mode: "invalid" })).toBeUndefined();
  });
});
