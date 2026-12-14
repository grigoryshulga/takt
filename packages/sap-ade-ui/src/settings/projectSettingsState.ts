import type { SettingsProfile } from "../core/models";
import type {
  SapProjectSettings,
  SapProjectSettingsSetRequest,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import { DEFAULT_SAP_UI_PREFERENCES, DEFAULT_SAP_WORKFLOW_SETTINGS } from "../core/sapStore";
import { resolveAtcGatePolicy } from "./atcGatePolicy";

export const SAP_PROJECT_PROFILE_NONE = "__none__" as const;
export const SAP_GLOBAL_SETTINGS_PROJECT_ID = "__global__" as const;

export interface SapProjectSettingsDraft {
  readonly isSapRepository: boolean;
  readonly defaultProfileId: string | null;
  readonly autoAttachWorktrees: boolean;
}

export function resolveSapWorkflowSettings(
  settings: SapProjectSettings | null | undefined,
): SapWorkflowSettings {
  const merged = {
    ...DEFAULT_SAP_WORKFLOW_SETTINGS,
    ...settings?.workflow,
  };
  const atcPolicy = resolveAtcGatePolicy(settings?.workflow, DEFAULT_SAP_WORKFLOW_SETTINGS);
  return {
    ...merged,
    ...atcPolicy,
  };
}

export function resolveSapUiPreferences(
  settings: SapProjectSettings | null | undefined,
): SapUiPreferences {
  return {
    ...DEFAULT_SAP_UI_PREFERENCES,
    ...settings?.ui,
  };
}

export function sapProjectSettingsDraftFrom(
  settings: SapProjectSettings | null,
): SapProjectSettingsDraft {
  return {
    isSapRepository: settings?.isSapRepository === true,
    defaultProfileId: settings?.defaultProfileId ?? null,
    autoAttachWorktrees: settings?.autoAttachWorktrees === true,
  };
}

export function nextSettingsForRepositoryToggle(
  current: SapProjectSettingsDraft,
  isSapRepository: boolean,
): SapProjectSettingsDraft {
  return {
    ...current,
    isSapRepository,
  };
}

/**
 * Selecting a profile when none was selected enables `autoAttachWorktrees` by default
 * (matching Issue #13 UX); clearing the profile turns auto-attach off.
 */
export function nextSettingsForProfileChange(
  current: SapProjectSettingsDraft,
  profileValue: string | null,
): SapProjectSettingsDraft {
  const normalized =
    profileValue === null ||
    profileValue === SAP_PROJECT_PROFILE_NONE ||
    profileValue.trim().length === 0
      ? null
      : profileValue.trim();
  if (normalized === null) {
    return {
      ...current,
      defaultProfileId: null,
      autoAttachWorktrees: false,
    };
  }
  const hadProfile = current.defaultProfileId !== null && current.defaultProfileId.length > 0;
  return {
    ...current,
    defaultProfileId: normalized,
    autoAttachWorktrees: hadProfile ? current.autoAttachWorktrees : true,
  };
}

export function nextSettingsForAutoAttachToggle(
  current: SapProjectSettingsDraft,
  autoAttachWorktrees: boolean,
): SapProjectSettingsDraft {
  return {
    ...current,
    autoAttachWorktrees: current.defaultProfileId !== null ? autoAttachWorktrees : false,
  };
}

export function buildSapProjectSettingsPayload(
  identity: { readonly projectId: string; readonly workspaceRoot: string },
  draft: SapProjectSettingsDraft,
): SapProjectSettingsSetRequest {
  return {
    projectId: identity.projectId,
    workspaceRoot: identity.workspaceRoot,
    isSapRepository: draft.isSapRepository,
    defaultProfileId: draft.defaultProfileId,
    autoAttachWorktrees: draft.autoAttachWorktrees,
  };
}

export function findSelectedSapProfile(
  profiles: readonly SettingsProfile[],
  defaultProfileId: string | null,
): SettingsProfile | null {
  if (!defaultProfileId) return null;
  return profiles.find((profile) => profile.id === defaultProfileId) ?? null;
}

export function isMissingDefaultSapProfile(
  profiles: readonly SettingsProfile[],
  defaultProfileId: string | null,
): boolean {
  return defaultProfileId !== null && findSelectedSapProfile(profiles, defaultProfileId) === null;
}

export function formatSapProfileOptionLabel(profile: SettingsProfile): string {
  const route = [profile.system, profile.client].filter(Boolean).join("/");
  const base = route ? `${profile.label} (${route})` : profile.label;
  return profile.verification === "unverified" ? `${base} · не проверен` : base;
}
