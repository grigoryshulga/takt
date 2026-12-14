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

const resolveAgainstPair = (input: unknown, base: SapAtcGatePolicyPair): SapAtcGatePolicyTriple => {
  if (!isPlainRecord(input)) {
    return {
      atcGateThreshold: base.threshold,
      atcGateAction: base.action,
      atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
    };
  }

  const explicitThreshold = parseSapAtcGateThreshold(input.atcGateThreshold);
  const explicitAction = parseSapAtcGateAction(input.atcGateAction);
  const legacyMode = parseSapAtcGateMode(input.atcGateMode);
  const legacyPair = legacyMode !== undefined ? legacyAtcGateModeToPolicy(legacyMode) : undefined;

  if (explicitThreshold !== undefined || explicitAction !== undefined) {
    const threshold = explicitThreshold ?? legacyPair?.threshold ?? base.threshold;
    const action = explicitAction ?? legacyPair?.action ?? base.action;
    return {
      atcGateThreshold: threshold,
      atcGateAction: action,
      atcGateMode: atcGatePolicyToLegacyMode(threshold, action),
    };
  }

  if (legacyPair !== undefined) {
    return {
      atcGateThreshold: legacyPair.threshold,
      atcGateAction: legacyPair.action,
      atcGateMode: atcGatePolicyToLegacyMode(legacyPair.threshold, legacyPair.action),
    };
  }

  return {
    atcGateThreshold: base.threshold,
    atcGateAction: base.action,
    atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
  };
};

export const resolveSapAtcGatePolicy = (
  input: unknown,
  fallback: SapAtcGatePolicyInput = DEFAULT_SAP_ATC_GATE_POLICY,
): SapAtcGatePolicyTriple => {
  const resolvedFallback = resolveAgainstPair(fallback, {
    threshold: DEFAULT_SAP_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_SAP_ATC_GATE_POLICY.atcGateAction,
  });
  return resolveAgainstPair(input, {
    threshold: resolvedFallback.atcGateThreshold,
    action: resolvedFallback.atcGateAction,
  });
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
