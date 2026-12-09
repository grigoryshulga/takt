export type * from "./contracts/index.d.mts";

export const DEFAULT_SAP_ADE_SPILL_THRESHOLD_BYTES = 8 * 1024;

const isDisableToken = (value: string): boolean =>
  value === "0" || value === "off" || value === "false" || value === "disabled";

const parseSpillThresholdString = (raw: string): number | undefined => {
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0) return undefined;
  if (isDisableToken(trimmed)) return Number.POSITIVE_INFINITY;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
};

export const resolveSapAdeSpillThresholdBytes = (
  value?: unknown,
  env?: Readonly<Record<string, string | undefined>>,
  fallback: number = DEFAULT_SAP_ADE_SPILL_THRESHOLD_BYTES,
): number => {
  if (value === false || value === null || value === Number.POSITIVE_INFINITY || value === 0) {
    return Number.POSITIVE_INFINITY;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return Math.floor(value);
  }
  if (typeof value === "string") {
    const parsed = parseSpillThresholdString(value);
    if (parsed !== undefined) return parsed;
  }
  const rawEnv = env?.SAP_ADE_MCP_SPILL_THRESHOLD_BYTES;
  if (typeof rawEnv === "string") {
    const parsed = parseSpillThresholdString(rawEnv);
    if (parsed !== undefined) return parsed;
  }
  return fallback;
};
