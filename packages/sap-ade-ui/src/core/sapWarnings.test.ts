import { describe, expect, it } from "vite-plus/test";
import { formatSapWarning, normalizeSapWarnings } from "./models";

describe("formatSapWarning", () => {
  it("trims string warnings and drops blank strings", () => {
    expect(formatSapWarning("  Объект доступен только для чтения  ")).toBe(
      "Объект доступен только для чтения",
    );
    expect(formatSapWarning("   ")).toBe("");
    expect(formatSapWarning("")).toBe("");
  });

  it("formats structured warning objects with message and lock metadata", () => {
    expect(
      formatSapWarning({
        code: "CTS_LOCKED",
        message: "Объект заблокирован в запросе",
        lock: { trkorr: "S4DK900123", owner: "DEV01" },
      }),
    ).toBe("Объект заблокирован в запросе (S4DK900123, DEV01)");

    expect(
      formatSapWarning({
        code: "CTS_LOCKED",
        message: "Объект заблокирован в S4DK900123",
        lock: { trkorr: "S4DK900123", owner: "DEV01" },
      }),
    ).toBe("Объект заблокирован в S4DK900123");
  });

  it("formats structured warning objects without message from code and lock", () => {
    expect(
      formatSapWarning({
        code: "CTS_LOCKED",
        lock: { trkorr: "S4DK900123", owner: "DEV01" },
      }),
    ).toBe("CTS_LOCKED (S4DK900123, DEV01)");

    expect(
      formatSapWarning({
        lock: { trkorr: "S4DK900123", owner: "DEV01" },
      }),
    ).toBe("S4DK900123, DEV01");

    expect(formatSapWarning({ code: "WARN_CODE" })).toBe("WARN_CODE");
  });

  it("never returns [object Object] for empty or invalid values", () => {
    expect(formatSapWarning({})).toBe("");
    expect(formatSapWarning({ lock: {} })).toBe("");
    expect(formatSapWarning(null)).toBe("");
    expect(formatSapWarning(undefined)).toBe("");
    expect(formatSapWarning(42)).toBe("");
    expect(formatSapWarning(true)).toBe("");
    expect(formatSapWarning(["nested"])).toBe("");
  });
});

describe("normalizeSapWarnings", () => {
  it("normalizes mixed warning arrays and drops invalid entries", () => {
    const result = normalizeSapWarnings([
      "  Первое предупреждение  ",
      "",
      null,
      undefined,
      {},
      {
        code: "CTS_LOCKED",
        message: "Объект заблокирован",
        lock: { trkorr: "S4DK900123", owner: "DEV01" },
      },
      {
        code: "READ_ONLY",
        lock: { trkorr: "S4DK900999" },
      },
      123,
    ]);

    expect(result).toEqual([
      "Первое предупреждение",
      "Объект заблокирован (S4DK900123, DEV01)",
      "READ_ONLY (S4DK900999)",
    ]);
    expect(result.some((entry) => entry.includes("[object Object]"))).toBe(false);
  });

  it("returns an empty array for non-array inputs", () => {
    expect(normalizeSapWarnings(undefined)).toEqual([]);
    expect(normalizeSapWarnings(null)).toEqual([]);
    expect(normalizeSapWarnings("warning")).toEqual([]);
    expect(normalizeSapWarnings({ message: "warning" })).toEqual([]);
  });
});
