import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_SAP_ATC_GATE_POLICY,
  atcGatePolicyToLegacyMode,
  legacyAtcGateModeToPolicy,
  normalizeSyncAtcGatePolicy,
  resolveSapAtcGatePolicy,
} from "./atcGatePolicy.ts";

describe("atcGatePolicy (adapter)", () => {
  it("maps legacy atcGateMode values to canonical threshold and action", () => {
    expect(legacyAtcGateModeToPolicy("off")).toEqual({ threshold: "off", action: "warn" });
    expect(legacyAtcGateModeToPolicy("")).toEqual({ threshold: "off", action: "warn" });
    expect(legacyAtcGateModeToPolicy(undefined)).toEqual({ threshold: "off", action: "warn" });
    expect(legacyAtcGateModeToPolicy("warn")).toEqual({ threshold: "p3", action: "warn" });
    expect(legacyAtcGateModeToPolicy("block")).toEqual({ threshold: "p1", action: "block" });
  });

  it("maps every threshold x action combination back to legacy atcGateMode", () => {
    expect(atcGatePolicyToLegacyMode("off", "warn")).toBe("off");
    expect(atcGatePolicyToLegacyMode("off", "block")).toBe("off");
    expect(atcGatePolicyToLegacyMode("p1", "warn")).toBe("warn");
    expect(atcGatePolicyToLegacyMode("p2", "warn")).toBe("warn");
    expect(atcGatePolicyToLegacyMode("p3", "warn")).toBe("warn");
    expect(atcGatePolicyToLegacyMode("p1", "block")).toBe("block");
    expect(atcGatePolicyToLegacyMode("p2", "block")).toBe("block");
    expect(atcGatePolicyToLegacyMode("p3", "block")).toBe("block");
  });

  it("resolves legacy-only payloads into consistent policy triples", () => {
    expect(resolveSapAtcGatePolicy({ atcGateMode: "off" })).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "warn",
      atcGateMode: "off",
    });
    expect(resolveSapAtcGatePolicy({ atcGateMode: "warn" })).toEqual({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
    expect(resolveSapAtcGatePolicy({ atcGateMode: "block" })).toEqual({
      atcGateThreshold: "p1",
      atcGateAction: "block",
      atcGateMode: "block",
    });
  });

  it("preserves fallback action on partial threshold patches including off and restore", () => {
    const blockedP1 = {
      atcGateThreshold: "p1" as const,
      atcGateAction: "block" as const,
      atcGateMode: "block" as const,
    };

    const switchedToP2 = resolveSapAtcGatePolicy({ atcGateThreshold: "p2" }, blockedP1);
    expect(switchedToP2).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
    });

    const turnedOff = resolveSapAtcGatePolicy({ atcGateThreshold: "off" }, switchedToP2);
    expect(turnedOff).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "block",
      atcGateMode: "off",
    });

    const restoredP3 = resolveSapAtcGatePolicy({ atcGateThreshold: "p3" }, turnedOff);
    expect(restoredP3).toEqual({
      atcGateThreshold: "p3",
      atcGateAction: "block",
      atcGateMode: "block",
    });

    const changedAction = resolveSapAtcGatePolicy({ atcGateAction: "warn" }, restoredP3);
    expect(changedAction).toEqual({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
  });

  it("lets explicit threshold/action override conflicting legacy atcGateMode", () => {
    expect(
      resolveSapAtcGatePolicy({
        atcGateMode: "off",
        atcGateThreshold: "p2",
        atcGateAction: "block",
      }),
    ).toEqual({
      atcGateThreshold: "p2",
      atcGateAction: "block",
      atcGateMode: "block",
    });

    expect(
      resolveSapAtcGatePolicy(
        {
          atcGateMode: "block",
          atcGateThreshold: "p3",
          atcGateAction: "warn",
        },
        DEFAULT_SAP_ATC_GATE_POLICY,
      ),
    ).toEqual({
      atcGateThreshold: "p3",
      atcGateAction: "warn",
      atcGateMode: "warn",
    });
  });

  it("falls back cleanly on invalid or non-object inputs", () => {
    const fallback = {
      atcGateThreshold: "p2" as const,
      atcGateAction: "warn" as const,
      atcGateMode: "warn" as const,
    };
    expect(resolveSapAtcGatePolicy(null, fallback)).toEqual(fallback);
    expect(resolveSapAtcGatePolicy(undefined, fallback)).toEqual(fallback);
    expect(
      resolveSapAtcGatePolicy(
        {
          atcGateMode: "invalid",
          atcGateThreshold: "p9",
          atcGateAction: "explode",
        },
        fallback,
      ),
    ).toEqual(fallback);
  });

  it("normalizes sync ATC policy identically to takt-core rpc_sync.go", () => {
    expect(normalizeSyncAtcGatePolicy(undefined, undefined, undefined)).toEqual({});
    expect(normalizeSyncAtcGatePolicy("off", undefined, undefined)).toEqual({});
    expect(normalizeSyncAtcGatePolicy("off", "off", "warn")).toEqual({});

    expect(normalizeSyncAtcGatePolicy("off", "off", "block")).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "block",
    });
    expect(normalizeSyncAtcGatePolicy(undefined, "off", "block")).toEqual({
      atcGateThreshold: "off",
      atcGateAction: "block",
    });

    expect(normalizeSyncAtcGatePolicy("warn", undefined, undefined)).toEqual({
      atcGateMode: "warn",
      atcGateThreshold: "p3",
      atcGateAction: "warn",
    });
    expect(normalizeSyncAtcGatePolicy("block", undefined, undefined)).toEqual({
      atcGateMode: "block",
      atcGateThreshold: "p1",
      atcGateAction: "block",
    });
    expect(normalizeSyncAtcGatePolicy("warn", "p2", "block")).toEqual({
      atcGateMode: "block",
      atcGateThreshold: "p2",
      atcGateAction: "block",
    });
    expect(normalizeSyncAtcGatePolicy("warn", undefined, "block")).toEqual({
      atcGateMode: "block",
      atcGateThreshold: "p3",
      atcGateAction: "block",
    });
    expect(normalizeSyncAtcGatePolicy("block", "p2", undefined)).toEqual({
      atcGateMode: "block",
      atcGateThreshold: "p2",
      atcGateAction: "block",
    });
  });
});
