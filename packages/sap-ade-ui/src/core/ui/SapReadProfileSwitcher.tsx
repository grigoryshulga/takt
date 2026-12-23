import { EyeIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { AvailableProfile, Profile } from "../models";
import { targetLabel, targetTitle, targetTone } from "../models";
import { loadVerifiedProfiles, matchSapProfileQuery } from "../readProfileModel";
import type { SapApiClient } from "../sapApiClient";
import { SapBadge } from "./SapBadge";
import { SapSelect } from "./SapSelect";
import { SapTooltip } from "./SapTooltip";

export { loadVerifiedProfiles, matchSapProfileQuery };

export const DEFAULT_WORKTREE_PROFILE_VALUE = "__worktree__";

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
          label={`Только чтение из ${formatReadProfileLabel(activeOverride)}. Основная привязка треда не изменена.`}
        >
          <span className="inline-flex shrink-0">
            <SapBadge className="gap-1 font-mono" size="sm" variant={badgeVariant}>
              <EyeIcon aria-hidden className="size-3 shrink-0" />
              <span className="sap-cap-trim">{`RO · ${targetLabel(activeOverride)}`}</span>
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
