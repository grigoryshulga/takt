import { EyeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { AvailableProfile, Profile } from "../models";
import { targetLabel, targetTitle, targetTone } from "../models";
import type { SapApiClient } from "../sapApiClient";
import { SapBadge } from "./SapBadge";
import { SapSelect } from "./SapSelect";
import { SapTooltip } from "./SapTooltip";

export const DEFAULT_WORKTREE_PROFILE_VALUE = "__worktree__";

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
      }));
  } catch {
    return [];
  }
}

type CanonicalEnvAlias = "DEV" | "TEST" | "PRD";

const ENV_ALIAS_PATTERNS: Readonly<Record<CanonicalEnvAlias, RegExp>> = {
  DEV: /(^|[-_\s/])(dev|development)([-_\s/]|$)/i,
  TEST: /(^|[-_\s/])(test|testing)([-_\s/]|$)/i,
  PRD: /(^|[-_\s/])(prd|prod|production)([-_\s/]|$)/i,
};

function resolveCanonicalEnvAlias(needle: string): CanonicalEnvAlias | null {
  if (needle === "dev") return "DEV";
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

export function formatReadProfileLabel(
  profile: Pick<Profile, "label" | "system" | "client">,
): string {
  return targetTitle(profile);
}

export function useAvailableReadProfiles(
  client: SapApiClient,
  workspaceId: string,
): readonly AvailableProfile[] {
  const [profiles, setProfiles] = useState<readonly AvailableProfile[]>([]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads verified SAP profiles for read-only cross-system inspection
  useEffect(() => {
    const controller = new AbortController();
    void loadVerifiedProfiles(client, workspaceId, controller.signal).then((list) => {
      if (!controller.signal.aborted) setProfiles(list);
    });
    return () => controller.abort();
  }, [client, workspaceId]);

  return profiles;
}

export interface SapReadProfileSwitcherProps {
  readonly profiles: readonly AvailableProfile[];
  readonly boundProfile?: Profile | null | undefined;
  readonly readProfileId: string | null;
  readonly disabled?: boolean | undefined;
  readonly onChange: (nextProfileId: string | null, profile: AvailableProfile | null) => void;
}

export function SapReadProfileSwitcher({
  profiles,
  boundProfile,
  readProfileId,
  disabled = false,
  onChange,
}: SapReadProfileSwitcherProps) {
  const effectiveProfiles: AvailableProfile[] = [...profiles];
  if (boundProfile && !effectiveProfiles.some((p) => p.id === boundProfile.id)) {
    effectiveProfiles.unshift(boundProfile);
  }
  const activeOverride =
    readProfileId && readProfileId !== boundProfile?.id
      ? (effectiveProfiles.find((p) => p.id === readProfileId) ?? null)
      : null;

  if (effectiveProfiles.length < 2 && !activeOverride) {
    return null;
  }

  const selectValue =
    activeOverride?.id ??
    (readProfileId && effectiveProfiles.some((p) => p.id === readProfileId)
      ? readProfileId
      : DEFAULT_WORKTREE_PROFILE_VALUE);

  const options = [
    ...(boundProfile
      ? [
          {
            value: DEFAULT_WORKTREE_PROFILE_VALUE,
            label: `${formatReadProfileLabel(boundProfile)} · Worktree`,
          },
        ]
      : []),
    ...effectiveProfiles
      .filter((profile) => profile.id !== boundProfile?.id)
      .map((profile) => ({
        value: profile.id,
        label: `${formatReadProfileLabel(profile)} (RO)`,
      })),
  ];

  const overrideTone = activeOverride
    ? targetTone(`${activeOverride.system} ${activeOverride.label}`)
    : "neutral";
  const badgeVariant =
    overrideTone === "danger"
      ? "error"
      : overrideTone === "warning"
        ? "warning"
        : overrideTone === "success"
          ? "success"
          : "outline";

  return (
    <div
      className="flex shrink-0 items-center gap-1.5"
      data-readonly-override={activeOverride ? "true" : "false"}
      data-slot="sap-read-profile-switcher"
    >
      {activeOverride ? (
        <SapTooltip
          label={`Только чтение из ${formatReadProfileLabel(activeOverride)}. Основная привязка worktree не изменена.`}
        >
          <span className="inline-flex shrink-0">
            <SapBadge className="gap-1 font-mono" size="sm" variant={badgeVariant}>
              <EyeIcon aria-hidden className="size-3 shrink-0" />
              <span>{`RO · ${targetLabel(activeOverride)}`}</span>
            </SapBadge>
          </span>
        </SapTooltip>
      ) : null}
      <SapSelect
        ariaLabel="Система чтения SAP (только чтение)"
        className="w-40"
        disabled={disabled}
        onValueChange={(value) => {
          if (value === DEFAULT_WORKTREE_PROFILE_VALUE || value === boundProfile?.id) {
            onChange(null, null);
            return;
          }
          const picked = effectiveProfiles.find((p) => p.id === value) ?? null;
          onChange(picked ? picked.id : null, picked);
        }}
        options={options}
        size="compact"
        value={selectValue}
      />
    </div>
  );
}
