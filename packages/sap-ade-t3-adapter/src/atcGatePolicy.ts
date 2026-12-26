import type {
  SapAtcGateActionSetting,
  SapAtcGateModeSetting,
  SapAtcGateThresholdSetting,
} from "./protocol.ts";

export interface SapAtcGatePolicyPair {
  readonly threshold: SapAtcGateThresholdSetting;
  readonly action: SapAtcGateActionSetting;
}
export interface SapAtcGatePolicyTriple {
  readonly atcGateMode: SapAtcGateModeSetting;
  readonly atcGateThreshold: SapAtcGateThresholdSetting;
  readonly atcGateAction: SapAtcGateActionSetting;
}
export interface SapAtcGatePolicyInput {
  readonly atcGateMode?: unknown;
  readonly atcGateThreshold?: unknown;
  readonly atcGateAction?: unknown;
}
export interface SapSyncAtcGatePolicyFields {
  readonly atcGateMode?: SapAtcGateModeSetting | undefined;
  readonly atcGateThreshold?: SapAtcGateThresholdSetting | undefined;
  readonly atcGateAction?: SapAtcGateActionSetting | undefined;
}

export const DEFAULT_SAP_ATC_GATE_POLICY: SapAtcGatePolicyTriple = {
  atcGateMode: "block",
  atcGateThreshold: "p1",
  atcGateAction: "block",
};

const pick = <T extends string>(v: unknown, vals: readonly T[]): T | undefined =>
  typeof v === "string" && vals.includes(v.trim().toLowerCase() as T)
    ? (v.trim().toLowerCase() as T)
    : undefined;

export const parseSapAtcGateMode = (v: unknown) => pick(v, ["off", "warn", "block"] as const);
export const parseSapAtcGateThreshold = (v: unknown) => pick(v, ["off", "p1", "p2", "p3"] as const);
export const parseSapAtcGateAction = (v: unknown) => pick(v, ["warn", "block"] as const);

export const legacyAtcGateModeToPolicy = (mode: unknown): SapAtcGatePolicyPair => {
  const m = parseSapAtcGateMode(mode);
  return m === "warn"
    ? { threshold: "p3", action: "warn" }
    : m === "block"
      ? { threshold: "p1", action: "block" }
      : { threshold: "off", action: "warn" };
};

export const atcGatePolicyToLegacyMode = (
  threshold: SapAtcGateThresholdSetting,
  action: SapAtcGateActionSetting,
): SapAtcGateModeSetting => (threshold === "off" ? "off" : action === "block" ? "block" : "warn");

const resolvePair = (input: unknown, base: SapAtcGatePolicyPair): SapAtcGatePolicyTriple => {
  const rec =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : null;
  const t = rec ? parseSapAtcGateThreshold(rec.atcGateThreshold) : undefined;
  const a = rec ? parseSapAtcGateAction(rec.atcGateAction) : undefined;
  const leg =
    rec && parseSapAtcGateMode(rec.atcGateMode) !== undefined
      ? legacyAtcGateModeToPolicy(rec.atcGateMode)
      : undefined;
  const threshold = t ?? leg?.threshold ?? base.threshold;
  const action = a ?? leg?.action ?? base.action;
  return {
    atcGateThreshold: threshold,
    atcGateAction: action,
    atcGateMode: atcGatePolicyToLegacyMode(threshold, action),
  };
};

export const resolveSapAtcGatePolicy = (
  input: unknown,
  fallback: SapAtcGatePolicyInput = DEFAULT_SAP_ATC_GATE_POLICY,
): SapAtcGatePolicyTriple => {
  const fb = resolvePair(fallback, {
    threshold: DEFAULT_SAP_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_SAP_ATC_GATE_POLICY.atcGateAction,
  });
  return resolvePair(input, { threshold: fb.atcGateThreshold, action: fb.atcGateAction });
};

export const normalizeSyncAtcGatePolicy = (
  rawMode: unknown,
  rawThreshold: unknown,
  rawAction: unknown,
): SapSyncAtcGatePolicyFields => {
  const mode = parseSapAtcGateMode(rawMode);
  const threshold = parseSapAtcGateThreshold(rawThreshold);
  const action = parseSapAtcGateAction(rawAction);
  if (mode === undefined && threshold === undefined && action === undefined) return {};
  const res = resolveSapAtcGatePolicy(
    { atcGateMode: mode, atcGateThreshold: threshold, atcGateAction: action },
    { atcGateThreshold: "off", atcGateAction: "warn", atcGateMode: "off" },
  );
  if (res.atcGateThreshold !== "off") return res;
  return action === "block" ? { atcGateThreshold: "off", atcGateAction: "block" } : {};
};
