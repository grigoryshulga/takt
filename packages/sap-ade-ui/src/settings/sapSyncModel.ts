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

const ENVS: readonly SapEnvironment[] = ["DEV", "DEV_DATA", "SAND", "TEST", "PRD"];
const LBL = {
  unit: { off: "Выкл", warn: "Предупр.", block: "Блок" },
  group: { jira_cts: "Jira + CTS", jira: "Jira", cts: "CTS", off: "Выкл" },
  trig: { off: "Выкл", after_test: "После TEST", after_prod: "После PRD" },
  act: { settle: "Завершить", settle_archive: "В архив" },
  conc: { pause_warn: "Пауза и предупр.", warn_only: "Только предупр.", off: "Выкл" },
  diff: { unified: "Единый", split: "Рядом" },
} as const;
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

export const isInternalProjectSettingId = (id: string) => {
  const t = id.trim();
  return !t || t.startsWith("_") || t.startsWith("$") || INTERNAL_KEYS.has(t.toLowerCase());
};
const stripInternal = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(stripInternal)
    : typeof v === "object" && v !== null
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([k]) => !k.startsWith("_") && !k.startsWith("$"))
            .map(([k, x]) => [k, stripInternal(x)]),
        )
      : v;

export const stripSha256Prefix = (d: string | null | undefined) =>
  d ? d.trim().replace(/^(?:sha256:)+/iu, "") : "";
export const normalizeDigestForExport = (d: string | null | undefined) => {
  const t = d?.trim() ?? "";
  if (!t || !/^sha256:/iu.test(t)) return t;
  const h = stripSha256Prefix(t);
  return h ? `sha256:${h}` : "";
};
export const formatSyncDigest = (d: string | null | undefined, n = 12) => {
  const h = stripSha256Prefix(d);
  return h ? `sha256:${h.slice(0, n)}` : "";
};
export const sanitizeSyncSnapshotForExport = (snapshot: SapSyncSnapshot): SapSyncSnapshot => {
  const c = stripInternal(snapshot) as SapSyncSnapshot;
  return {
    ...c,
    digest: typeof c.digest === "string" ? normalizeDigestForExport(c.digest) : "",
    projectSettings: (Array.isArray(c.projectSettings) ? c.projectSettings : []).filter(
      (i) => typeof i?.projectId === "string" && !isInternalProjectSettingId(i.projectId),
    ),
  };
};

function landscapeSummary(profiles: readonly SettingsProfile[]): [string, string] {
  if (!profiles.length) return ["Не настроено", "empty"];
  const sorted = [...profiles].toSorted((a, b) => a.id.localeCompare(b.id));
  const envsOf = (p: SettingsProfile) =>
    ENVS.filter((e) => {
      const x = resolveProfileEnvironment(p, e);
      return x !== null && x.enabled !== false;
    });
  const key = JSON.stringify(sorted.map((p) => ({ id: p.id, label: p.label, envs: envsOf(p) })));
  if (sorted.length === 1) {
    const envs = envsOf(sorted[0]!).map(formatEnvLabel);
    return [envs.length ? `${sorted[0]!.label} (${envs.join(" · ")})` : sorted[0]!.label, key];
  }
  const all = [...new Set(sorted.flatMap((p) => envsOf(p).map(formatEnvLabel)))];
  return [`${sorted.length} проф.${all.length ? ` · ${all.join("/")}` : ""}`, key];
}

export function computeSapMixedFields(
  envs: readonly SapEnvironmentSettingsState[],
): SapMixedFieldsMap {
  if (envs.length < 2) return {};
  const bool = (b: boolean): [string, string] => [b ? "Вкл" : "Выкл", b ? "1" : "0"];
  const specs: ReadonlyArray<
    [SapSettingFieldKey, string, (e: SapEnvironmentSettingsState) => [string, string]]
  > = [
    ["landscape", "Профили ландшафта", (e) => landscapeSummary(e.snapshot.profiles ?? [])],
    [
      "atcCheck",
      "ATC после публикации",
      (e) => [
        `${e.workflow.atcCheckVariant.trim() || "DEFAULT"} · ${formatAtcGatePolicyLabel(resolveAtcGatePolicy(e.workflow))}`,
        atcGateCanonicalKey(e.workflow),
      ],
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
        return [
          e.workflow.architectureRulesEnabled ? `Вкл (${path})` : "Выкл",
          `${e.workflow.architectureRulesEnabled ? 1 : 0}\0${path}`,
        ];
      },
    ],
    [
      "abapUnitGateMode",
      "ABAP Unit",
      (e) => [LBL.unit[e.workflow.abapUnitGateMode], e.workflow.abapUnitGateMode],
    ],
    [
      "autoGroup",
      "Автогруппировка чатов",
      (e) => [
        e.workflow.autoGroupEnabled ? LBL.group[e.workflow.autoGroupMode] : "Выкл",
        `${e.workflow.autoGroupEnabled ? 1 : 0}\0${e.workflow.autoGroupMode}`,
      ],
    ],
    [
      "autoSettle",
      "Автозавершение ветки",
      (e) => [
        e.workflow.autoSettleTrigger === "off"
          ? LBL.trig.off
          : `${LBL.trig[e.workflow.autoSettleTrigger]} · ${LBL.act[e.workflow.autoSettleAction]}`,
        `${e.workflow.autoSettleTrigger}\0${e.workflow.autoSettleAction}`,
      ],
    ],
    ["agentSyncEnabled", "Синхронизация с агентом", (e) => bool(e.workflow.agentSyncEnabled)],
    [
      "concurrentEditMode",
      "Параллельная правка объекта",
      (e) => [LBL.conc[e.workflow.concurrentEditMode], e.workflow.concurrentEditMode],
    ],
    [
      "diffAndSe16",
      "Сравнение кода и SE16",
      (e) => [
        `${LBL.diff[e.ui.diffLayout]} · SE16: ${e.ui.se16RowLimit}`,
        `${e.ui.diffLayout}\0${e.ui.se16RowLimit}`,
      ],
    ],
    [
      "collapsePublicationSteps",
      "Сворачивать шаги публикации",
      (e) => bool(e.ui.collapsePublicationSteps),
    ],
    ["agentMcp", "MCP для агентов", (e) => bool(e.snapshot.agentMcp === true)],
    [
      "timeoutSeconds",
      "Таймаут запросов SAP",
      (e) => [`${e.snapshot.timeoutSeconds} с`, String(e.snapshot.timeoutSeconds)],
    ],
    [
      "prWritingStyle",
      "Инструкции для текстов SAP PR",
      (e) => {
        const m = e.snapshot.prWritingStyle?.mode === "custom" ? "custom" : "inherit";
        const t = (e.snapshot.prWritingStyle?.customInstructions ?? "").trim();
        return [
          m === "custom" ? `Свои (${Array.from(t).length} симв.)` : "Наследовать общие",
          `${m}:${t}`,
        ];
      },
    ],
  ];
  return Object.fromEntries(
    specs.map(([fieldKey, title, fn]) => {
      const entries = envs.map((e) => {
        const [displayValue, canonicalKey] = fn(e);
        return {
          environmentId: e.environmentId,
          environmentLabel: e.label,
          ...(e.isLocal !== undefined ? { isLocal: e.isLocal } : {}),
          ...(e.online !== undefined ? { online: e.online } : {}),
          ...(e.kind !== undefined ? { kind: e.kind } : {}),
          displayValue,
          canonicalKey,
        };
      });
      return [
        fieldKey,
        { fieldKey, title, isMixed: new Set(entries.map((i) => i.canonicalKey)).size > 1, entries },
      ];
    }),
  );
}

export const countMixedFields = (m: SapMixedFieldsMap) =>
  Object.values(m).filter((e) => e?.isMixed).length;
