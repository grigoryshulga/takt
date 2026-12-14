import type { SapAtcGateAction, SapAtcGateMode, SapAtcGateThreshold } from "../core/models";

export interface AtcGatePolicyPair {
  readonly threshold: SapAtcGateThreshold;
  readonly action: SapAtcGateAction;
}

export interface AtcGatePolicyTriple {
  readonly atcGateMode: SapAtcGateMode;
  readonly atcGateThreshold: SapAtcGateThreshold;
  readonly atcGateAction: SapAtcGateAction;
}

export interface AtcGatePolicyInput {
  readonly atcGateMode?: unknown;
  readonly atcGateThreshold?: unknown;
  readonly atcGateAction?: unknown;
}

export const DEFAULT_ATC_GATE_POLICY: AtcGatePolicyTriple = {
  atcGateMode: "block",
  atcGateThreshold: "p1",
  atcGateAction: "block",
};

export const ATC_THRESHOLD_OPTIONS = [
  { value: "off", label: "Выкл" },
  { value: "p1", label: "P1" },
  { value: "p2", label: "P2" },
  { value: "p3", label: "P3" },
] as const;

export const ATC_ACTION_ITEMS = [
  { id: "warn", label: "Предупреждение" },
  { id: "block", label: "Блок" },
] as const;

const THRESHOLD_LABELS: Readonly<Record<SapAtcGateThreshold, string>> = {
  off: "Выкл",
  p1: "P1",
  p2: "P2",
  p3: "P3",
};

const ACTION_LABELS: Readonly<Record<SapAtcGateAction, string>> = {
  warn: "Предупреждение",
  block: "Блок",
};

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function parseAtcGateMode(value: unknown): SapAtcGateMode | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "off" || normalized === "warn" || normalized === "block"
    ? normalized
    : undefined;
}

export function parseAtcGateThreshold(value: unknown): SapAtcGateThreshold | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "off" || normalized === "p1" || normalized === "p2" || normalized === "p3"
    ? normalized
    : undefined;
}

export function parseAtcGateAction(value: unknown): SapAtcGateAction | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return normalized === "warn" || normalized === "block" ? normalized : undefined;
}

export function hasAtcGatePolicyFields(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    parseAtcGateThreshold(value.atcGateThreshold) !== undefined ||
    parseAtcGateAction(value.atcGateAction) !== undefined ||
    parseAtcGateMode(value.atcGateMode) !== undefined
  );
}

export function legacyAtcGateModeToPolicy(mode: unknown): AtcGatePolicyPair {
  const parsed = parseAtcGateMode(mode);
  if (parsed === "warn") return { threshold: "p3", action: "warn" };
  if (parsed === "block") return { threshold: "p1", action: "block" };
  return { threshold: "off", action: "warn" };
}

export function atcGatePolicyToLegacyMode(
  threshold: SapAtcGateThreshold,
  action: SapAtcGateAction,
): SapAtcGateMode {
  if (threshold === "off") return "off";
  return action === "block" ? "block" : "warn";
}

function resolveFallbackPair(fallback?: AtcGatePolicyInput | null | undefined): AtcGatePolicyPair {
  if (!isRecord(fallback)) {
    return {
      threshold: DEFAULT_ATC_GATE_POLICY.atcGateThreshold,
      action: DEFAULT_ATC_GATE_POLICY.atcGateAction,
    };
  }
  const explicitThreshold = parseAtcGateThreshold(fallback.atcGateThreshold);
  const explicitAction = parseAtcGateAction(fallback.atcGateAction);
  if (explicitThreshold !== undefined || explicitAction !== undefined) {
    return {
      threshold: explicitThreshold ?? DEFAULT_ATC_GATE_POLICY.atcGateThreshold,
      action: explicitAction ?? DEFAULT_ATC_GATE_POLICY.atcGateAction,
    };
  }
  const legacyMode = parseAtcGateMode(fallback.atcGateMode);
  if (legacyMode !== undefined) {
    return legacyAtcGateModeToPolicy(legacyMode);
  }
  return {
    threshold: DEFAULT_ATC_GATE_POLICY.atcGateThreshold,
    action: DEFAULT_ATC_GATE_POLICY.atcGateAction,
  };
}

export function resolveAtcGatePolicy(
  input: unknown,
  fallback: AtcGatePolicyInput = DEFAULT_ATC_GATE_POLICY,
): AtcGatePolicyTriple {
  const base = resolveFallbackPair(fallback);
  if (!isRecord(input)) {
    return {
      atcGateThreshold: base.threshold,
      atcGateAction: base.action,
      atcGateMode: atcGatePolicyToLegacyMode(base.threshold, base.action),
    };
  }

  const explicitThreshold = parseAtcGateThreshold(input.atcGateThreshold);
  const explicitAction = parseAtcGateAction(input.atcGateAction);
  if (explicitThreshold !== undefined || explicitAction !== undefined) {
    const threshold = explicitThreshold ?? base.threshold;
    const action = explicitAction ?? base.action;
    return {
      atcGateThreshold: threshold,
      atcGateAction: action,
      atcGateMode: atcGatePolicyToLegacyMode(threshold, action),
    };
  }

  const legacyMode = parseAtcGateMode(input.atcGateMode);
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
}

export function applyAtcThresholdChange(
  current: AtcGatePolicyInput,
  nextThreshold: SapAtcGateThreshold,
): AtcGatePolicyTriple {
  const resolved = resolveAtcGatePolicy(current);
  return {
    atcGateThreshold: nextThreshold,
    atcGateAction: resolved.atcGateAction,
    atcGateMode: atcGatePolicyToLegacyMode(nextThreshold, resolved.atcGateAction),
  };
}

export function applyAtcActionChange(
  current: AtcGatePolicyInput,
  nextAction: SapAtcGateAction,
): AtcGatePolicyTriple {
  const resolved = resolveAtcGatePolicy(current);
  return {
    atcGateThreshold: resolved.atcGateThreshold,
    atcGateAction: nextAction,
    atcGateMode: atcGatePolicyToLegacyMode(resolved.atcGateThreshold, nextAction),
  };
}

export function formatAtcGatePolicyLabel(policy: AtcGatePolicyInput): string {
  const resolved = resolveAtcGatePolicy(policy);
  if (resolved.atcGateThreshold === "off") {
    return THRESHOLD_LABELS.off;
  }
  return `${THRESHOLD_LABELS[resolved.atcGateThreshold]} · ${ACTION_LABELS[resolved.atcGateAction]}`;
}

export function atcGateCanonicalKey(
  workflow: AtcGatePolicyInput & { readonly atcCheckVariant?: string | undefined },
): string {
  const resolved = resolveAtcGatePolicy(workflow);
  const variant =
    typeof workflow.atcCheckVariant === "string" ? workflow.atcCheckVariant.trim() : "";
  if (resolved.atcGateThreshold === "off") {
    return `off\0${variant}`;
  }
  return `${resolved.atcGateThreshold}\0${resolved.atcGateAction}\0${variant}`;
}
