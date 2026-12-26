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

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "TEST", "PRD"];
const ABAP_UNIT_LBL = { off: "Выкл", warn: "Предупр.", block: "Блок" } as const;
const AUTO_GROUP_LBL = { jira_cts: "Jira + CTS", jira: "Jira", cts: "CTS", off: "Выкл" } as const;
const SETTLE_TRIG_LBL = { off: "Выкл", after_test: "После TEST", after_prod: "После PRD" } as const;
const SETTLE_ACT_LBL = { settle: "Завершить", settle_archive: "В архив" } as const;
const CONCURRENT_LBL = {
  pause_warn: "Пауза и предупр.",
  warn_only: "Только предупр.",
  off: "Выкл",
} as const;
const DIFF_LBL = { unified: "Единый", split: "Рядом" } as const;
const INTERNAL_KEYS = new Set([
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
  const t = projectId.trim();
  return !t || t.startsWith("_") || t.startsWith("$") || INTERNAL_KEYS.has(t.toLowerCase());
}

function stripInternalKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripInternalKeys);
  if (typeof value !== "object" || value === null) return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!k.startsWith("_") && !k.startsWith("$")) out[k] = stripInternalKeys(v);
  }
  return out;
}

export const stripSha256Prefix = (digest: string | null | undefined): string =>
  digest ? digest.trim().replace(/^(?:sha256:)+/iu, "") : "";

export function normalizeDigestForExport(digest: string | null | undefined): string {
  const t = digest?.trim() ?? "";
  if (!t || !/^sha256:/iu.test(t)) return t;
  const hex = stripSha256Prefix(t);
  return hex ? `sha256:${hex}` : "";
}

export function formatSyncDigest(digest: string | null | undefined, maxHexLength = 12): string {
  const hex = stripSha256Prefix(digest);
  return hex ? `sha256:${hex.slice(0, maxHexLength)}` : "";
}

export function sanitizeSyncSnapshotForExport(snapshot: SapSyncSnapshot): SapSyncSnapshot {
  const cleaned = stripInternalKeys(snapshot) as SapSyncSnapshot;
  const raw = Array.isArray(cleaned.projectSettings) ? cleaned.projectSettings : [];
  return {
    ...cleaned,
    digest: typeof cleaned.digest === "string" ? normalizeDigestForExport(cleaned.digest) : "",
    projectSettings: raw.filter(
      (i) => typeof i?.projectId === "string" && !isInternalProjectSettingId(i.projectId),
    ),
  };
}

function landscapeSummary(profiles: readonly SettingsProfile[]) {
  if (profiles.length === 0) return { displayValue: "Не настроено", canonicalKey: "empty" };
  const sorted = [...profiles].toSorted((a, b) => a.id.localeCompare(b.id));
  const envsOf = (p: SettingsProfile) =>
    ENV_ORDER.filter((e) => {
      const x = resolveProfileEnvironment(p, e);
      return x !== null && x.enabled !== false;
    });
  const canonicalKey = JSON.stringify(
    sorted.map((p) => ({ id: p.id, label: p.label, envs: envsOf(p) })),
  );
  if (sorted.length === 1) {
    const envs = envsOf(sorted[0]!).map(formatEnvLabel);
    return {
      displayValue: envs.length ? `${sorted[0]!.label} (${envs.join(" · ")})` : sorted[0]!.label,
      canonicalKey,
    };
  }
  const all = [...new Set(sorted.flatMap((p) => envsOf(p).map(formatEnvLabel)))];
  return {
    displayValue: `${sorted.length} проф.${all.length ? ` · ${all.join("/")}` : ""}`,
    canonicalKey,
  };
}

export function computeSapMixedFields(
  environments: readonly SapEnvironmentSettingsState[],
): SapMixedFieldsMap {
  if (environments.length < 2) return {};
  const specs: ReadonlyArray<
    [
      SapSettingFieldKey,
      string,
      (e: SapEnvironmentSettingsState) => { displayValue: string; canonicalKey: string },
    ]
  > = [
    ["landscape", "Профили ландшафта", (e) => landscapeSummary(e.snapshot.profiles ?? [])],
    [
      "atcCheck",
      "ATC после публикации",
      (e) => ({
        displayValue: `${e.workflow.atcCheckVariant.trim() || "DEFAULT"} · ${formatAtcGatePolicyLabel(resolveAtcGatePolicy(e.workflow))}`,
        canonicalKey: atcGateCanonicalKey(e.workflow),
      }),
    ],
    [
      "architectureRules",
      "Архитектурные правила",
      (e) => {
        const p =
          e.snapshot.profiles?.find((i) => i.id === e.selectedProfileId) ??
          e.snapshot.profiles?.[0];
        const path = resolveEffectiveArchitecturePath(
          p?.architecturePath,
          e.workflow.architectureRulesPath,
        );
        return {
          displayValue: e.workflow.architectureRulesEnabled ? `Вкл (${path})` : "Выкл",
          canonicalKey: `${e.workflow.architectureRulesEnabled ? 1 : 0}\0${path}`,
        };
      },
    ],
    [
      "abapUnitGateMode",
      "ABAP Unit",
      (e) => ({
        displayValue: ABAP_UNIT_LBL[e.workflow.abapUnitGateMode],
        canonicalKey: e.workflow.abapUnitGateMode,
      }),
    ],
    [
      "autoGroup",
      "Автогруппировка чатов",
      (e) => ({
        displayValue: e.workflow.autoGroupEnabled
          ? AUTO_GROUP_LBL[e.workflow.autoGroupMode]
          : "Выкл",
        canonicalKey: `${e.workflow.autoGroupEnabled ? 1 : 0}\0${e.workflow.autoGroupMode}`,
      }),
    ],
    [
      "autoSettle",
      "Автозавершение ветки",
      (e) => ({
        displayValue:
          e.workflow.autoSettleTrigger === "off"
            ? SETTLE_TRIG_LBL.off
            : `${SETTLE_TRIG_LBL[e.workflow.autoSettleTrigger]} · ${SETTLE_ACT_LBL[e.workflow.autoSettleAction]}`,
        canonicalKey: `${e.workflow.autoSettleTrigger}\0${e.workflow.autoSettleAction}`,
      }),
    ],
    [
      "agentSyncEnabled",
      "Синхронизация с агентом",
      (e) => ({
        displayValue: e.workflow.agentSyncEnabled ? "Вкл" : "Выкл",
        canonicalKey: e.workflow.agentSyncEnabled ? "1" : "0",
      }),
    ],
    [
      "concurrentEditMode",
      "Параллельная правка объекта",
      (e) => ({
        displayValue: CONCURRENT_LBL[e.workflow.concurrentEditMode],
        canonicalKey: e.workflow.concurrentEditMode,
      }),
    ],
    [
      "diffAndSe16",
      "Сравнение кода и SE16",
      (e) => ({
        displayValue: `${DIFF_LBL[e.ui.diffLayout]} · SE16: ${e.ui.se16RowLimit}`,
        canonicalKey: `${e.ui.diffLayout}\0${e.ui.se16RowLimit}`,
      }),
    ],
    [
      "collapsePublicationSteps",
      "Сворачивать шаги публикации",
      (e) => ({
        displayValue: e.ui.collapsePublicationSteps ? "Вкл" : "Выкл",
        canonicalKey: e.ui.collapsePublicationSteps ? "1" : "0",
      }),
    ],
    [
      "agentMcp",
      "MCP для агентов",
      (e) => ({
        displayValue: e.snapshot.agentMcp === true ? "Вкл" : "Выкл",
        canonicalKey: e.snapshot.agentMcp === true ? "1" : "0",
      }),
    ],
    [
      "timeoutSeconds",
      "Таймаут запросов SAP",
      (e) => ({
        displayValue: `${e.snapshot.timeoutSeconds} с`,
        canonicalKey: String(e.snapshot.timeoutSeconds),
      }),
    ],
    [
      "prWritingStyle",
      "Инструкции для текстов SAP PR",
      (e) => {
        const mode = e.snapshot.prWritingStyle?.mode === "custom" ? "custom" : "inherit";
        const text = (e.snapshot.prWritingStyle?.customInstructions ?? "").trim();
        return {
          displayValue:
            mode === "custom" ? `Свои (${Array.from(text).length} симв.)` : "Наследовать общие",
          canonicalKey: `${mode}:${text}`,
        };
      },
    ],
  ];
  const out: Partial<Record<SapSettingFieldKey, SapMixedFieldState>> = {};
  for (const [fieldKey, title, extract] of specs) {
    const entries = environments.map((env) => ({
      environmentId: env.environmentId,
      environmentLabel: env.label,
      ...(env.isLocal !== undefined ? { isLocal: env.isLocal } : {}),
      ...(env.online !== undefined ? { online: env.online } : {}),
      ...(env.kind !== undefined ? { kind: env.kind } : {}),
      ...extract(env),
    }));
    out[fieldKey] = {
      fieldKey,
      title,
      isMixed: new Set(entries.map((i) => i.canonicalKey)).size > 1,
      entries,
    };
  }
  return out;
}

export const countMixedFields = (m: SapMixedFieldsMap): number =>
  Object.values(m).filter((e) => e?.isMixed).length;
