import { describe, expect, it } from "vite-plus/test";

import {
  ATC_ACTION_ITEMS,
  ATC_THRESHOLD_OPTIONS,
  applyAtcActionChange,
  applyAtcThresholdChange,
  atcGateCanonicalKey,
  atcGatePolicyToLegacyMode,
  formatAtcGatePolicyLabel,
  legacyAtcGateModeToPolicy,
  resolveAtcGatePolicy,
} from "./atcGatePolicy";

describe("atcGatePolicy (UI)", () => {
  it("exposes the approved Figma options in exact order", () => {
    expect(ATC_THRESHOLD_OPTIONS).toEqual([
      { value: "off", label: "Выкл" },
      { value: "p1", label: "P1" },
      { value: "p2", label: "P2" },
      { value: "p3", label: "P3" },
    ]);
    expect(ATC_ACTION_ITEMS).toEqual([
      { id: "warn", label: "Предупреждение" },
      { id: "block", label: "Блок" },
    ]);
  });

  it("maps legacy modes and resolves mixed inputs consistently", () => {
    expect(legacyAtcGateModeToPolicy("off")).toEqual({ threshold: "off", action: "warn" });
    expect(legacyAtcGateModeToPolicy("warn")).toEqual({ threshold: "p3", action: "warn" });
    expect(legacyAtcGateModeToPolicy("block")).toEqual({ threshold: "p1", action: "block" });

    expect(atcGatePolicyToLegacyMode("off", "block")).toBe("off");
    expect(atcGatePolicyToLegacyMode("p2", "warn")).toBe("warn");
    expect(atcGatePolicyToLegacyMode("p2", "block")).toBe("block");

    expect(resolveAtcGatePolicy({ atcGateMode: "warn" })).toEqual({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
  });

  it("preserves remembered action when toggling threshold Off -> P2 -> Warn", () => {
    const start = {
      atcGateThreshold: "p1" as const,
      atcGateAction: "block" as const,
      atcGateMode: "block" as const,
    };

    const turnedOff = applyAtcThresholdChange(start, "off");
    expect(turnedOff).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
    });

    const restored = applyAtcThresholdChange(turnedOff, "p2");
    expect(restored).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
    });

    const switchedToWarn = applyAtcActionChange(restored, "warn");
    expect(switchedToWarn).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
  });

  it("formats policy labels cleanly for Mixed indicator and summaries", () => {
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "off", atcGateAction: "block" })).toBe(
      "Выкл",
    );
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p1", atcGateAction: "block" })).toBe(
      "P1 · Блок",
    );
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p2", atcGateAction: "warn" })).toBe(
      "P2 · Предупреждение",
    );
    expect(formatAtcGatePolicyLabel({ atcGateThreshold: "p3", atcGateAction: "block" })).toBe(
      "P3 · Блок",
    );
  });

  it("computes canonical keys that ignore hidden action when off and distinguish P1 vs P2 when active", () => {
    const offWarn = atcGateCanonicalKey({
      atcGateThreshold: "off",
      atcGateAction: "warn",
      atcGateMode: "off",
      atcCheckVariant: "DEFAULT",
    });
    const offBlock = atcGateCanonicalKey({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
      atcCheckVariant: "DEFAULT",
    });
    expect(offWarn).toBe("off\0DEFAULT");
    expect(offBlock).toBe(offWarn);

    const p1Block = atcGateCanonicalKey({
      atcGateThreshold: "p1",
      atcGateAction: "block",
      atcGateMode: "block",
      atcCheckVariant: "DEFAULT",
    });
    const p2Block = atcGateCanonicalKey({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
      atcCheckVariant: "DEFAULT",
    });
    expect(p1Block).toBe("p1\0block\0DEFAULT");
    expect(p2Block).toBe("p2\0block\0DEFAULT");
    expect(p1Block).not.toBe(p2Block);
  });
});
