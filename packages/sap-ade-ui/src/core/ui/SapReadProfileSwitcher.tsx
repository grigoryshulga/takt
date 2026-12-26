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
export const formatReadProfileLabel = (p: Pick<Profile, "label" | "system" | "client">): string =>
  targetTitle(p);

export function useAvailableReadProfiles(
  client: SapApiClient,
  workspaceId: string,
): readonly AvailableProfile[] {
  const [profiles, setProfiles] = useState<readonly AvailableProfile[]>([]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads verified SAP profiles for read-only cross-system inspection
  useEffect(() => {
    const c = new AbortController();
    void loadVerifiedProfiles(client, workspaceId, c.signal).then((l) => {
      if (!c.signal.aborted) setProfiles(l);
    });
    return () => c.abort();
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

const TONE_VARIANT = {
  danger: "error",
  warning: "warning",
  success: "success",
  neutral: "outline",
} as const;

export function SapReadProfileSwitcher({
  profiles,
  boundProfile,
  readProfileId,
  disabled = false,
  onChange,
}: SapReadProfileSwitcherProps) {
  const list: AvailableProfile[] =
    boundProfile && !profiles.some((p) => p.id === boundProfile.id)
      ? [boundProfile, ...profiles]
      : [...profiles];
  const active =
    readProfileId && readProfileId !== boundProfile?.id
      ? (list.find((p) => p.id === readProfileId) ?? null)
      : null;
  if (list.length < 2 && !active) return null;

  const value =
    active?.id ??
    (readProfileId && list.some((p) => p.id === readProfileId)
      ? readProfileId
      : DEFAULT_WORKTREE_PROFILE_VALUE);
  const options = [
    ...(boundProfile
      ? [
          {
            value: DEFAULT_WORKTREE_PROFILE_VALUE,
            label: `${targetTitle(boundProfile)} · Worktree`,
          },
        ]
      : []),
    ...list
      .filter((p) => p.id !== boundProfile?.id)
      .map((p) => ({ value: p.id, label: `${targetTitle(p)} (RO)` })),
  ];

  return (
    <div
      className="flex shrink-0 items-center gap-1.5"
      data-readonly-override={active ? "true" : "false"}
      data-slot="sap-read-profile-switcher"
    >
      {active && (
        <SapTooltip
          label={`Только чтение из ${targetTitle(active)}. Основная привязка треда не изменена.`}
        >
          <span className="inline-flex shrink-0">
            <SapBadge
              className="gap-1 font-mono"
              size="sm"
              variant={TONE_VARIANT[targetTone(`${active.system} ${active.label}`)]}
            >
              <EyeIcon aria-hidden className="size-3 shrink-0" />
              <span className="sap-cap-trim">{`RO · ${targetLabel(active)}`}</span>
            </SapBadge>
          </span>
        </SapTooltip>
      )}
      <SapSelect
        ariaLabel="Система чтения SAP (только чтение)"
        className="w-40"
        disabled={disabled}
        onValueChange={(v) => {
          if (v === DEFAULT_WORKTREE_PROFILE_VALUE || v === boundProfile?.id)
            return onChange(null, null);
          const picked = list.find((p) => p.id === v) ?? null;
          onChange(picked ? picked.id : null, picked);
        }}
        options={options}
        size="compact"
        value={value}
      />
    </div>
  );
}
