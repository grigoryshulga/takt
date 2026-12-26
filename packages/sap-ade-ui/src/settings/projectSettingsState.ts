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

export const resolveSapWorkflowSettings = (
  s: SapProjectSettings | null | undefined,
): SapWorkflowSettings => ({
  ...DEFAULT_SAP_WORKFLOW_SETTINGS,
  ...s?.workflow,
  ...resolveAtcGatePolicy(s?.workflow, DEFAULT_SAP_WORKFLOW_SETTINGS),
});

export const resolveSapUiPreferences = (
  s: SapProjectSettings | null | undefined,
): SapUiPreferences => ({
  ...DEFAULT_SAP_UI_PREFERENCES,
  ...s?.ui,
});

export const sapProjectSettingsDraftFrom = (
  s: SapProjectSettings | null,
): SapProjectSettingsDraft => ({
  isSapRepository: s?.isSapRepository === true,
  defaultProfileId: s?.defaultProfileId ?? null,
  autoAttachWorktrees: s?.autoAttachWorktrees === true,
});

export const nextSettingsForRepositoryToggle = (
  cur: SapProjectSettingsDraft,
  isSapRepository: boolean,
): SapProjectSettingsDraft => ({ ...cur, isSapRepository });

export function nextSettingsForProfileChange(
  cur: SapProjectSettingsDraft,
  value: string | null,
): SapProjectSettingsDraft {
  const norm = !value || value === SAP_PROJECT_PROFILE_NONE || !value.trim() ? null : value.trim();
  if (norm === null) return { ...cur, defaultProfileId: null, autoAttachWorktrees: false };
  return {
    ...cur,
    defaultProfileId: norm,
    autoAttachWorktrees: cur.defaultProfileId ? cur.autoAttachWorktrees : true,
  };
}

export const nextSettingsForAutoAttachToggle = (
  cur: SapProjectSettingsDraft,
  autoAttachWorktrees: boolean,
): SapProjectSettingsDraft => ({
  ...cur,
  autoAttachWorktrees: cur.defaultProfileId !== null ? autoAttachWorktrees : false,
});

export const buildSapProjectSettingsPayload = (
  identity: { readonly projectId: string; readonly workspaceRoot: string },
  draft: SapProjectSettingsDraft,
): SapProjectSettingsSetRequest => ({ ...identity, ...draft });

export const findSelectedSapProfile = (
  profiles: readonly SettingsProfile[],
  defaultProfileId: string | null,
): SettingsProfile | null =>
  defaultProfileId ? (profiles.find((p) => p.id === defaultProfileId) ?? null) : null;

export const isMissingDefaultSapProfile = (
  profiles: readonly SettingsProfile[],
  defaultProfileId: string | null,
): boolean =>
  defaultProfileId !== null && findSelectedSapProfile(profiles, defaultProfileId) === null;

export function formatSapProfileOptionLabel(p: SettingsProfile): string {
  const route = [p.system, p.client].filter(Boolean).join("/");
  const base = route ? `${p.label} (${route})` : p.label;
  return p.verification === "unverified" ? `${base} · не проверен` : base;
}
