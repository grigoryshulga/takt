import {
  formatEnvLabel,
  resolveProfileEnvironment,
  type SapEnvironment,
  type SettingsProfile,
} from "../core/models";
import type { SapConnectionConfig } from "../core/sapApiClient";
import type {
  SapSettingsSnapshot,
  SapSyncSnapshot,
  SapUiPreferences,
  SapWorkflowSettings,
} from "../core/sapRpcTypes";
import {
  atcGateCanonicalKey,
  formatAtcGatePolicyLabel,
  resolveAtcGatePolicy,
  resolveEffectiveArchitecturePath,
} from "./atcGatePolicy";

export const SAP_SCOPE_ALL_PROJECTS = "all" as const;
export const SAP_SCOPE_ALL_ENVIRONMENTS = "all" as const;

export type SapMachineKind = "local" | "remote" | "ssh" | "wsl" | "cloud";

export interface SapScopeProjectOption {
  readonly id: string;
  readonly label: string;
  readonly secondary?: string | undefined;
  readonly byEnvironmentId?:
    | Readonly<
        Record<string, { readonly projectId: string; readonly workspaceRoot?: string | undefined }>
      >
    | undefined;
}

export interface SapScopeEnvironmentOption {
  readonly environmentId: string;
  readonly label: string;
  readonly secondary?: string | undefined;
  readonly isLocal?: boolean | undefined;
  readonly online?: boolean | undefined;
  readonly kind?: SapMachineKind | undefined;
  readonly connection?: SapConnectionConfig | undefined;
}

export interface SapEnvironmentSettingsState {
  readonly environmentId: string;
  readonly label: string;
  readonly isLocal?: boolean | undefined;
  readonly online?: boolean | undefined;
  readonly kind?: SapMachineKind | undefined;
  readonly snapshot: SapSettingsSnapshot;
  readonly workflow: SapWorkflowSettings;
  readonly ui: SapUiPreferences;
  readonly selectedProfileId?: string | null | undefined;
}

export type SapSettingFieldKey =
  | "landscape"
  | "atcCheck"
  | "architectureRules"
  | "abapUnitGateMode"
  | "autoGroup"
  | "autoSettle"
  | "agentSyncEnabled"
  | "concurrentEditMode"
  | "diffAndSe16"
  | "collapsePublicationSteps"
  | "prWritingStyle"
  | "agentMcp"
  | "timeoutSeconds";

export interface SapMixedEnvironmentValue {
  readonly environmentId: string;
  readonly environmentLabel: string;
  readonly isLocal?: boolean | undefined;
  readonly online?: boolean | undefined;
  readonly kind?: SapMachineKind | undefined;
  readonly displayValue: string;
  readonly canonicalKey: string;
}

export interface SapMixedFieldState {
  readonly fieldKey: SapSettingFieldKey;
  readonly title: string;
  readonly isMixed: boolean;
  readonly entries: readonly SapMixedEnvironmentValue[];
}

export type SapMixedFieldsMap = Readonly<Partial<Record<SapSettingFieldKey, SapMixedFieldState>>>;

const ENV_DISPLAY_ORDER: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "TEST", "PRD"];

const ABAP_UNIT_LABELS: Readonly<Record<SapWorkflowSettings["abapUnitGateMode"], string>> = {
  off: "Выкл",
  warn: "Предупр.",
  block: "Блок",
};

const AUTO_GROUP_MODE_LABELS: Readonly<Record<SapWorkflowSettings["autoGroupMode"], string>> = {
  jira_cts: "Jira + CTS",
  jira: "Jira",
  cts: "CTS",
  off: "Выкл",
};

const AUTO_SETTLE_TRIGGER_LABELS: Readonly<
  Record<SapWorkflowSettings["autoSettleTrigger"], string>
> = {
  off: "Выкл",
  after_test: "После TEST",
  after_prod: "После PRD",
};

const AUTO_SETTLE_ACTION_LABELS: Readonly<Record<SapWorkflowSettings["autoSettleAction"], string>> =
  {
    settle: "Завершить",
    settle_archive: "В архив",
  };

const CONCURRENT_EDIT_LABELS: Readonly<Record<SapWorkflowSettings["concurrentEditMode"], string>> =
  {
    pause_warn: "Пауза и предупр.",
    warn_only: "Только предупр.",
    off: "Выкл",
  };

const DIFF_LAYOUT_LABELS: Readonly<Record<SapUiPreferences["diffLayout"], string>> = {
  unified: "Единый",
  split: "Рядом",
};

const INTERNAL_PROJECT_SETTING_KEYS: ReadonlySet<string> = new Set([
  "projectsbyid",
  "projectsbyroot",
  "detachedworkspaces",
  "schemaversion",
  "version",
  "metadata",
  "__proto__",
  "__global__",
  "__default__",
  "__internal__",
  "__meta__",
  "__sync__",
]);

export function isInternalProjectSettingId(projectId: string): boolean {
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("_") || trimmed.startsWith("$")) return true;
  return INTERNAL_PROJECT_SETTING_KEYS.has(trimmed.toLowerCase());
}

function stripInternalKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripInternalKeys(item));
  }
  if (typeof value !== "object" || value === null) {
    return value;
  }
  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith("_") || key.startsWith("$")) continue;
    cleaned[key] = stripInternalKeys(entry);
  }
  return cleaned;
}

export function stripSha256Prefix(digest: string | null | undefined): string {
  if (!digest) return "";
  return digest.trim().replace(/^(?:sha256:)+/iu, "");
}

export function normalizeDigestForExport(digest: string | null | undefined): string {
  if (!digest) return "";
  const trimmed = digest.trim();
  if (trimmed.length === 0) return "";
  if (!/^sha256:/iu.test(trimmed)) return trimmed;
  const stripped = stripSha256Prefix(trimmed);
  return stripped.length > 0 ? `sha256:${stripped}` : "";
}

export function formatSyncDigest(digest: string | null | undefined, maxHexLength = 12): string {
  const hex = stripSha256Prefix(digest);
  if (!hex) return "";
  return `sha256:${hex.slice(0, maxHexLength)}`;
}

export function sanitizeSyncSnapshotForExport(snapshot: SapSyncSnapshot): SapSyncSnapshot {
  const cleaned = stripInternalKeys(snapshot) as SapSyncSnapshot;
  const rawProjectSettings = Array.isArray(cleaned.projectSettings) ? cleaned.projectSettings : [];
  return {
    ...cleaned,
    digest: typeof cleaned.digest === "string" ? normalizeDigestForExport(cleaned.digest) : "",
    projectSettings: rawProjectSettings.filter(
      (item) => typeof item?.projectId === "string" && !isInternalProjectSettingId(item.projectId),
    ),
  };
}

function configuredLandscapeSummary(profiles: readonly SettingsProfile[]): {
  readonly display: string;
  readonly canonical: string;
} {
  if (profiles.length === 0) {
    return { display: "Не настроено", canonical: "empty" };
  }
  const sorted = [...profiles].toSorted((a, b) => a.id.localeCompare(b.id));
  const canonical = JSON.stringify(
    sorted.map((profile) => ({
      id: profile.id,
      label: profile.label,
      envs: ENV_DISPLAY_ORDER.filter((env) => {
        const entry = resolveProfileEnvironment(profile, env);
        return entry !== null && entry.enabled !== false;
      }),
    })),
  );
  if (sorted.length === 1) {
    const first = sorted[0]!;
    const envs = ENV_DISPLAY_ORDER.filter((env) => {
      const entry = resolveProfileEnvironment(first, env);
      return entry !== null && entry.enabled !== false;
    }).map((env) => formatEnvLabel(env));
    return {
      display: envs.length > 0 ? `${first.label} (${envs.join(" · ")})` : first.label,
      canonical,
    };
  }
  const envSet = new Set<string>();
  for (const profile of sorted) {
    for (const env of ENV_DISPLAY_ORDER) {
      const entry = resolveProfileEnvironment(profile, env);
      if (entry !== null && entry.enabled !== false) {
        envSet.add(formatEnvLabel(env));
      }
    }
  }
  const envPart = envSet.size > 0 ? ` · ${[...envSet].join("/")}` : "";
  return {
    display: `${sorted.length} проф.${envPart}`,
    canonical,
  };
}

function buildFieldState(
  fieldKey: SapSettingFieldKey,
  title: string,
  environments: readonly SapEnvironmentSettingsState[],
  extract: (env: SapEnvironmentSettingsState) => {
    readonly displayValue: string;
    readonly canonicalKey: string;
  },
): SapMixedFieldState {
  const entries: SapMixedEnvironmentValue[] = environments.map((env) => {
    const { displayValue, canonicalKey } = extract(env);
    return {
      environmentId: env.environmentId,
      environmentLabel: env.label,
      ...(env.isLocal !== undefined ? { isLocal: env.isLocal } : {}),
      ...(env.online !== undefined ? { online: env.online } : {}),
      ...(env.kind !== undefined ? { kind: env.kind } : {}),
      displayValue,
      canonicalKey,
    };
  });
  const distinctKeys = new Set(entries.map((entry) => entry.canonicalKey));
  return {
    fieldKey,
    title,
    isMixed: distinctKeys.size > 1,
    entries,
  };
}

export function computeSapMixedFields(
  environments: readonly SapEnvironmentSettingsState[],
): SapMixedFieldsMap {
  if (environments.length < 2) return {};

  const definitions: readonly SapMixedFieldState[] = [
    buildFieldState("landscape", "Профили ландшафта", environments, (env) => {
      const summary = configuredLandscapeSummary(env.snapshot.profiles ?? []);
      return { displayValue: summary.display, canonicalKey: summary.canonical };
    }),
    buildFieldState("atcCheck", "ATC после публикации", environments, (env) => {
      const policy = resolveAtcGatePolicy(env.workflow);
      const label = formatAtcGatePolicyLabel(policy);
      const variant = env.workflow.atcCheckVariant.trim() || "DEFAULT";
      return {
        displayValue: `${variant} · ${label}`,
        canonicalKey: atcGateCanonicalKey(env.workflow),
      };
    }),
    buildFieldState("architectureRules", "Архитектурные правила", environments, (env) => {
      const profiles = env.snapshot.profiles ?? [];
      const profile =
        profiles.find((item) => item.id === env.selectedProfileId) ?? profiles[0] ?? null;
      const path = resolveEffectiveArchitecturePath(
        profile?.architecturePath,
        env.workflow.architectureRulesPath,
      );
      return {
        displayValue: env.workflow.architectureRulesEnabled ? `Вкл (${path})` : "Выкл",
        canonicalKey: `${env.workflow.architectureRulesEnabled ? "1" : "0"}\0${path}`,
      };
    }),
    buildFieldState("abapUnitGateMode", "ABAP Unit", environments, (env) => ({
      displayValue: ABAP_UNIT_LABELS[env.workflow.abapUnitGateMode],
      canonicalKey: env.workflow.abapUnitGateMode,
    })),
    buildFieldState("autoGroup", "Автогруппировка чатов", environments, (env) => ({
      displayValue: env.workflow.autoGroupEnabled
        ? AUTO_GROUP_MODE_LABELS[env.workflow.autoGroupMode]
        : "Выкл",
      canonicalKey: `${env.workflow.autoGroupEnabled ? "1" : "0"}\0${env.workflow.autoGroupMode}`,
    })),
    buildFieldState("autoSettle", "Автозавершение ветки", environments, (env) => {
      const trigger = AUTO_SETTLE_TRIGGER_LABELS[env.workflow.autoSettleTrigger];
      const action = AUTO_SETTLE_ACTION_LABELS[env.workflow.autoSettleAction];
      return {
        displayValue: env.workflow.autoSettleTrigger === "off" ? trigger : `${trigger} · ${action}`,
        canonicalKey: `${env.workflow.autoSettleTrigger}\0${env.workflow.autoSettleAction}`,
      };
    }),
    buildFieldState("agentSyncEnabled", "Синхронизация с агентом", environments, (env) => ({
      displayValue: env.workflow.agentSyncEnabled ? "Вкл" : "Выкл",
      canonicalKey: env.workflow.agentSyncEnabled ? "1" : "0",
    })),
    buildFieldState("concurrentEditMode", "Параллельная правка объекта", environments, (env) => ({
      displayValue: CONCURRENT_EDIT_LABELS[env.workflow.concurrentEditMode],
      canonicalKey: env.workflow.concurrentEditMode,
    })),
    buildFieldState("diffAndSe16", "Сравнение кода и SE16", environments, (env) => ({
      displayValue: `${DIFF_LAYOUT_LABELS[env.ui.diffLayout]} · SE16: ${env.ui.se16RowLimit}`,
      canonicalKey: `${env.ui.diffLayout}\0${env.ui.se16RowLimit}`,
    })),
    buildFieldState(
      "collapsePublicationSteps",
      "Сворачивать шаги публикации",
      environments,
      (env) => ({
        displayValue: env.ui.collapsePublicationSteps ? "Вкл" : "Выкл",
        canonicalKey: env.ui.collapsePublicationSteps ? "1" : "0",
      }),
    ),
    buildFieldState("agentMcp", "MCP для агентов", environments, (env) => ({
      displayValue: env.snapshot.agentMcp === true ? "Вкл" : "Выкл",
      canonicalKey: env.snapshot.agentMcp === true ? "1" : "0",
    })),
    buildFieldState("timeoutSeconds", "Таймаут запросов SAP", environments, (env) => ({
      displayValue: `${env.snapshot.timeoutSeconds} с`,
      canonicalKey: String(env.snapshot.timeoutSeconds),
    })),
    buildFieldState("prWritingStyle", "Инструкции для текстов SAP PR", environments, (env) => {
      const style = env.snapshot.prWritingStyle;
      const mode = style?.mode === "custom" ? "custom" : "inherit";
      const text = (style?.customInstructions ?? "").trim();
      return {
        displayValue:
          mode === "custom" ? `Свои (${Array.from(text).length} симв.)` : "Наследовать общие",
        canonicalKey: `${mode}:${text}`,
      };
    }),
  ];

  const result: Partial<Record<SapSettingFieldKey, SapMixedFieldState>> = {};
  for (const field of definitions) {
    result[field.fieldKey] = field;
  }
  return result;
}

export function countMixedFields(mixedFields: SapMixedFieldsMap): number {
  let count = 0;
  for (const entry of Object.values(mixedFields)) {
    if (entry?.isMixed) count += 1;
  }
  return count;
}
