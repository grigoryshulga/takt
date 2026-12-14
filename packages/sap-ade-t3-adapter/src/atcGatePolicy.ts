export type SapAtcGateModeSetting = "off" | "warn" | "block";
export type SapAtcGateThresholdSetting = "off" | "p1" | "p2" | "p3";
export type SapAtcGateActionSetting = "warn" | "block";

export type SapAtcGateThreshold = SapAtcGateThresholdSetting;
export type SapAtcGateAction = SapAtcGateActionSetting;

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

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const parseSapAtcGateMode = (value: unknown): SapAtcGateModeSetting | undefined => {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "off" || normalized === "warn" || normalized === "block"
    ? normalized
    : undefined;
};

export const parseSapAtcGateThreshold = (
  value: unknown,
): SapAtcGateThresholdSetting | undefined => {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "off" || normalized === "p1" || normalized === "p2" || normalized === "p3"
    ? normalized
    : undefined;
};

export const parseSapAtcGateAction = (value: unknown): SapAtcGateActionSetting | undefined => {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "warn" || normalized === "block" ? normalized : undefined;
};

export const legacyAtcGateModeToPolicy = (mode: unknown): SapAtcGatePolicyPair => {
  const parsed = parseSapAtcGateMode(mode);
  if (parsed === "warn") return { threshold: "p3", action: "warn" };
  if (parsed === "block") return { threshold: "p1", action: "block" };
  return { threshold: "off", action: "warn" };
};

export const atcGatePolicyToLegacyMode = (
  threshold: SapAtcGateThresholdSetting,
  action: SapAtcGateActionSetting,
): SapAtcGateModeSetting => {
  if (threshold === "off") return "off";
  return action === "block" ? "block" : "warn";
};

const resolveFallbackPair = (
  fallback?: SapAtcGatePolicyInput | null | undefined,
): SapAtcGatePolicyPair => {
  if (!isPlainRecord(fallback)) {
    return {
      threshold: DEFAULT_SAP_ATC_GATE_POLICY.atcGateThreshold,
      action: DEFAULT_SAP_ATC_GATE_POLICY.atcGateAction,
    };
  }
  const explicitThreshold = parseSapAtcGateThreshold(fallback.atcGateThreshold);
  const explicitAction = parseSapAtcGateAction(fallback.atcGateAction);
  if (explicitThreshold !== undefined || explicitAction !== undefined) {
    return {
      threshold: explicitThreshold ?? DEFAULT_SAP_ATC_GATE_POLICY.atcGateThreshold,
      action: explicitAction ?? DEFAULT_SAP_ATC_GATE_POLICY.atcGateAction,
    };
  }
  const legacyMode = parseSapAtcGateMode(fallback.atcGateMode);
  if (legacyMode !== undefined) {
    return legacyAtcGateModeToPolicy(legacyMode);
  }
  return {
    threshold: DEFAULT_SAP_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_SAP_ATC_GATE_POLICY.atcGateAction,
  };
};

export const resolveSapAtcGatePolicy = (
  input: unknown,
  fallback: SapAtcGatePolicyInput = DEFAULT_SAP_ATC_GATE_POLICY,
): SapAtcGatePolicyTriple => {
  const base = resolveFallbackPair(fallback);
  if (!isPlainRecord(input)) {
    return {
      atcGateThreshold: base.threshold,
      atcGateAction: base.action,
      atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
    };
  }

  const explicitThreshold = parseSapAtcGateThreshold(input.atcGateThreshold);
  const explicitAction = parseSapAtcGateAction(input.atcGateAction);
  if (explicitThreshold !== undefined || explicitAction !== undefined) {
    const threshold = explicitThreshold ?? base.threshold;
    const action = explicitAction ?? base.action;
    return {
      atcGateThreshold: threshold,
      atcGateAction: action,
      atcGateMode: atcGatePolicyToLegacyMode(threshold, action),
    };
  }

  const legacyMode = parseSapAtcGateMode(input.atcGateMode);
  if (legacyMode !== undefined) {
    const pair = legacyAtcGateModeToPolicy(legacyMode);
    return {
      atcGateThreshold: pair.threshold,
      atcGateAction: pair.action,
      atcGateMode: atcGatePolicyToLegacyMode(pair.threshold, pair.action),
    };
  }

  return {
    atcGateThreshold: base.threshold,
    atcGateAction: base.action,
    atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
  };
};

/**
 * Mirrors takt-core `rpc_sync.go:normalizeSyncATCPolicy`:
 * - active threshold (`p1`/`p2`/`p3`) -> full consistent triple
 * - `off` with explicit `block` action -> `{ atcGateThreshold: "off", atcGateAction: "block" }`
 * - otherwise -> `{}`
 */
export const normalizeSyncAtcGatePolicy = (
  rawMode: unknown,
  rawThreshold: unknown,
  rawAction: unknown,
): SapSyncAtcGatePolicyFields => {
  const mode = parseSapAtcGateMode(rawMode);
  const threshold = parseSapAtcGateThreshold(rawThreshold);
  const action = parseSapAtcGateAction(rawAction);
  if (mode === undefined && threshold === undefined && action === undefined) {
    return {};
  }

  const resolved = resolveSapAtcGatePolicy(
    { atcGateMode: mode, atcGateThreshold: threshold, atcGateAction: action },
    { atcGateThreshold: "off", atcGateAction: "warn", atcGateMode: "off" },
  );

  if (resolved.atcGateThreshold !== "off") {
    return {
      atcGateMode: resolved.atcGateMode,
      atcGateThreshold: resolved.atcGateThreshold,
      atcGateAction: resolved.atcGateAction,
    };
  }
  if (action === "block") {
    return {
      atcGateThreshold: "off",
      atcGateAction: "block",
    };
  }
  return {};
};
