import type { AvailableProfile } from "./models";
import type { SapApiClient } from "./sapApiClient";

export async function loadVerifiedProfiles(
  client: SapApiClient,
  workspaceId: string,
  signal?: AbortSignal,
): Promise<readonly AvailableProfile[]> {
  try {
    const result = (await client.request(
      "sap.attachmentOptions",
      { workspaceId },
      signal ? { signal } : undefined,
    )) as unknown;
    const raw = Array.isArray(result)
      ? (result as readonly AvailableProfile[])
      : result &&
          typeof result === "object" &&
          Array.isArray((result as { readonly profiles?: unknown }).profiles)
        ? (result as { readonly profiles: readonly AvailableProfile[] }).profiles
        : [];
    const verified = raw.filter((profile) => profile.verification !== "unverified");
    if (verified.length > 0) return verified;
  } catch {
    // Fall back to sap.settings when attachmentOptions is unavailable for a bound workspace.
  }
  try {
    const settings = await client.request("sap.settings", {}, signal ? { signal } : undefined);
    const profiles = Array.isArray(settings?.profiles) ? settings.profiles : [];
    return profiles
      .filter((profile) => profile.verification !== "unverified")
      .map((profile) => ({
        id: profile.id,
        label: profile.label,
        system: profile.system,
        client: profile.client,
        baseUrl: profile.baseUrl,
        verification: profile.verification,
        ...(profile.defaultEnv !== undefined ? { defaultEnv: profile.defaultEnv } : {}),
        ...(profile.availableEnvs !== undefined ? { availableEnvs: profile.availableEnvs } : {}),
        ...(profile.environments !== undefined ? { environments: profile.environments } : {}),
      }));
  } catch {
    return [];
  }
}

type CanonicalEnvAlias = "DEV" | "DEV_DATA" | "TEST" | "PRD";

const ENV_ALIAS_PATTERNS: Readonly<Record<CanonicalEnvAlias, RegExp>> = {
  DEV: /(^|[-_\s/])(dev|development)([-_\s/]|$)/i,
  DEV_DATA: /(^|[-_\s/])(dev[-_\s]?data|dev[-_\s]d)([-_\s/]|$)/i,
  TEST: /(^|[-_\s/])(test|testing)([-_\s/]|$)/i,
  PRD: /(^|[-_\s/])(prd|prod|production)([-_\s/]|$)/i,
};

function resolveCanonicalEnvAlias(needle: string): CanonicalEnvAlias | null {
  if (needle === "dev") return "DEV";
  if (
    needle === "dev-d" ||
    needle === "dev_data" ||
    needle === "dev-data" ||
    needle === "dev data" ||
    needle === "dev_d"
  ) {
    return "DEV_DATA";
  }
  if (needle === "test") return "TEST";
  if (needle === "prd" || needle === "prod") return "PRD";
  return null;
}

export function matchSapProfileQuery(
  profiles: readonly AvailableProfile[],
  rawQuery: string,
): AvailableProfile | null {
  const needle = rawQuery.trim().toLocaleLowerCase();
  if (!needle) return null;
  const normalizedSpace = needle.replace(/[\s/_-]+/g, "/");

  const exactId = profiles.find((p) => p.id.trim().toLocaleLowerCase() === needle);
  if (exactId) return exactId;

  const exactLabel = profiles.find((p) => p.label.trim().toLocaleLowerCase() === needle);
  if (exactLabel) return exactLabel;

  const exactRoute = profiles.find(
    (p) =>
      `${p.system.trim()}/${p.client.trim()}`.toLocaleLowerCase() === needle ||
      `${p.system.trim()}/${p.client.trim()}`.toLocaleLowerCase() === normalizedSpace,
  );
  if (exactRoute) return exactRoute;

  const bySystem = profiles.filter((p) => p.system.trim().toLocaleLowerCase() === needle);
  if (bySystem.length === 1) return bySystem[0] ?? null;

  const envAlias = resolveCanonicalEnvAlias(needle);
  if (envAlias) {
    const pattern = ENV_ALIAS_PATTERNS[envAlias];
    const byEnvSystem = profiles.filter((p) => pattern.test(p.system.trim()));
    if (byEnvSystem.length === 1) return byEnvSystem[0] ?? null;

    const byDefaultEnv = profiles.filter((p) => p.defaultEnv === envAlias);
    if (byDefaultEnv.length === 1) return byDefaultEnv[0] ?? null;

    const byEnvLabel = profiles.filter((p) => pattern.test(p.label.trim()));
    if (byEnvLabel.length === 1) return byEnvLabel[0] ?? null;

    const byEnvId = profiles.filter((p) => pattern.test(p.id.trim()));
    if (byEnvId.length === 1) return byEnvId[0] ?? null;
  }

  const byLabelPrefix = profiles.filter((p) => p.label.trim().toLocaleLowerCase().includes(needle));
  if (byLabelPrefix.length === 1) return byLabelPrefix[0] ?? null;

  return null;
}
