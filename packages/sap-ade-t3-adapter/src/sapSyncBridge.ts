// oxlint-disable effecttsgo/node-builtin-import -- Host sync bridge reads/writes local project settings and computes SHA-256 digests.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import type {
  BugReportingConfig,
  EnvPolicyConfig,
  SapAdeMcpRoleProfile,
  SapAtcGateMode,
  SapEnvCapabilities,
  SapEnvironment,
  SapPrWritingStyleConfig,
} from "@sap-ade/core/ports";

import { normalizeSyncAtcGatePolicy, resolveSapAtcGatePolicy } from "./atcGatePolicy.ts";
import { parseSapAdeMcpRoleProfile } from "./mcpToolCatalog.ts";
import { redactSapSecrets } from "./ports/eventBus.ts";
import {
  SAP_ADE_DEFAULT_MCP_SPILL_THRESHOLD_BYTES,
  SAP_ADE_SETTINGS_DEFAULTS,
  type SapAdeSettingsPort,
} from "./ports/settingsJson.ts";
import type { SapAdeProjectSettingsStore } from "./projectSettings.ts";
import type { SapAtcGateAction, SapAtcGateThreshold } from "./protocol.ts";
import {
  DEFAULT_SAP_PR_WRITING_STYLE,
  containsEmbeddedSapSecret,
  sanitizeSapPrWritingStyleForSync,
} from "./prWritingStyle.ts";

export interface SapSyncSecretRef {
  readonly mode: "stored" | "files" | "none";
  readonly refId?: string | undefined;
}
export interface SapSyncLandscapeEnvironment {
  readonly env: SapEnvironment;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly enabled: boolean;
  readonly capabilities?: SapEnvCapabilities | undefined;
  readonly secretRef?: SapSyncSecretRef | undefined;
}
export interface SapSyncProfile {
  readonly id: string;
  readonly label: string;
  readonly system: string;
  readonly client: string;
  readonly baseUrl: string;
  readonly defaultEnv: SapEnvironment;
  readonly allowedNamespaces?: readonly string[] | undefined;
  readonly git: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly readOnly?: boolean | undefined;
  readonly allowWrites?: boolean | undefined;
  readonly architecturePath?: string | undefined;
  readonly atcGateMode?: SapAtcGateMode | undefined;
  readonly atcGateThreshold?: SapAtcGateThreshold | undefined;
  readonly atcGateAction?: SapAtcGateAction | undefined;
  readonly defaultCheckVariant?: string | undefined;
  readonly updatedAt?: string | undefined;
  readonly secretRef?: SapSyncSecretRef | undefined;
  readonly environments: Readonly<Partial<Record<SapEnvironment, SapSyncLandscapeEnvironment>>>;
}
export interface SapSyncGlobalSettings {
  readonly agentMcp: boolean;
  readonly timeoutSeconds: number;
  readonly mcpRoleProfile: SapAdeMcpRoleProfile;
  readonly mcpSpillThresholdBytes?: number | undefined;
  readonly defaultGit: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly bugReporting?: BugReportingConfig | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
}
export interface SapSyncProjectSetting {
  readonly projectId: string;
  readonly profileId?: string | undefined;
  readonly defaultEnv?: SapEnvironment | undefined;
  readonly transports?: readonly string[] | undefined;
  readonly atcGateMode?: SapAtcGateMode | undefined;
  readonly atcGateThreshold?: SapAtcGateThreshold | undefined;
  readonly atcGateAction?: SapAtcGateAction | undefined;
  readonly defaultCheckVariant?: string | undefined;
  readonly architecturePath?: string | undefined;
  readonly allowedNamespaces?: readonly string[] | undefined;
  readonly policy?: EnvPolicyConfig | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly updatedAt?: string | undefined;
}
export interface SapSyncSnapshot {
  readonly schemaVersion: 1;
  readonly revision: number;
  readonly updatedAt: string;
  readonly digest: string;
  readonly settings: SapSyncGlobalSettings;
  readonly profiles: readonly SapSyncProfile[];
  readonly projectSettings: readonly SapSyncProjectSetting[];
  readonly policies?: EnvPolicyConfig | undefined;
}
export interface SapSyncExportParams {
  readonly includeProjectSettings?: boolean | undefined;
  readonly includePolicies?: boolean | undefined;
}
export type SapSyncMergeStrategy = "merge" | "prefer-incoming" | "prefer-local";
export type SapSyncScope = "settings" | "profile" | "environment" | "projectSetting" | "policy";
export interface SapSyncChangeItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly action: "created" | "updated";
}
export interface SapSyncSkippedItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly reason: "unchanged" | "kept_local";
}
export interface SapSyncConflictItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly field?: string | undefined;
  readonly resolution: "kept_local" | "applied_incoming";
  readonly reason?: string | undefined;
}
export interface SapSyncImportParams {
  readonly snapshot: SapSyncSnapshot;
  readonly strategy?: SapSyncMergeStrategy | undefined;
  readonly dryRun?: boolean | undefined;
  readonly expectedRevision?: number | undefined;
}
export interface SapSyncImportResult {
  readonly schemaVersion: 1;
  readonly dryRun: boolean;
  readonly strategy: SapSyncMergeStrategy;
  readonly changed: boolean;
  readonly revisionBefore: number;
  readonly revisionAfter: number;
  readonly digestBefore: string;
  readonly digestAfter: string;
  readonly applied: readonly SapSyncChangeItem[];
  readonly skipped: readonly SapSyncSkippedItem[];
  readonly conflicts: readonly SapSyncConflictItem[];
  readonly summary: {
    readonly appliedCount: number;
    readonly skippedCount: number;
    readonly conflictCount: number;
  };
  readonly snapshot: SapSyncSnapshot;
}

const FORBIDDEN_SECRET_KEYS = new Set([
  "password",
  "passwd",
  "secret",
  "token",
  "apikey",
  "api_key",
  "accesstoken",
  "access_token",
  "refreshtoken",
  "refresh_token",
  "authorization",
  "cookie",
  "cookies",
  "userfile",
  "passwordfile",
  "credentials",
  "privatekey",
  "private_key",
  "clientsecret",
  "client_secret",
  "sessiontoken",
  "session_token",
]);
export const INTERNAL_PROJECT_SETTING_KEYS: ReadonlySet<string> = new Set([
  "projectsbyid",
  "projectsbyroot",
  "detachedworkspaces",
  "schemaversion",
  "version",
  "metadata",
  "__proto__",
]);

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

export const isInternalProjectSettingId = (id: string): boolean =>
  !id.trim() ||
  id.trim().startsWith("_") ||
  id.trim().startsWith("$") ||
  INTERNAL_PROJECT_SETTING_KEYS.has(id.trim().toLowerCase());
export const normalizeSapSyncDigest = (raw: string): string =>
  raw.trim().replace(/^(?:sha256:)+/iu, "");
export const filterInternalProjectSettings = (items: readonly SapSyncProjectSetting[]) =>
  items.filter((i) => typeof i?.projectId === "string" && !isInternalProjectSettingId(i.projectId));

export function containsPlaintextSecretKeys(value: unknown, prefix = ""): readonly string[] {
  const found: string[] = [];
  const visit = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((c, i) => visit(c, `${path}[${i}]`));
      return;
    }
    if (!isRec(node)) return;
    for (const [k, c] of Object.entries(node)) {
      const next = path ? `${path}.${k}` : k;
      if (
        FORBIDDEN_SECRET_KEYS.has(k.toLowerCase()) ||
        (k === "customInstructions" && typeof c === "string" && containsEmbeddedSapSecret(c))
      ) {
        found.push(next);
      } else visit(c, next);
    }
  };
  visit(value, prefix);
  return found;
}

export function assertNoPlaintextSecrets(value: unknown): void {
  const paths = containsPlaintextSecretKeys(value);
  if (paths.length > 0) {
    throw new Error(
      `Plaintext secret fields are forbidden in SAP sync snapshots: ${paths.join(", ")}`,
    );
  }
}

export const canonicalizeSapSyncValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeSapSyncValue);
  if (!isRec(value)) return value;
  const sorted: Record<string, unknown> = {};
  for (const k of Object.keys(value).toSorted((a, b) => a.localeCompare(b))) {
    if (value[k] !== undefined) sorted[k] = canonicalizeSapSyncValue(value[k]);
  }
  return sorted;
};

export const computeSapSyncDigest = (
  s: Pick<
    SapSyncSnapshot,
    "schemaVersion" | "settings" | "profiles" | "projectSettings" | "policies"
  >,
): string =>
  NodeCrypto.createHash("sha256")
    .update(
      JSON.stringify(
        canonicalizeSapSyncValue({
          schemaVersion: s.schemaVersion,
          settings: s.settings,
          profiles: s.profiles,
          projectSettings: s.projectSettings,
          ...(s.policies !== undefined ? { policies: s.policies } : {}),
        }),
      ),
    )
    .digest("hex");

export function readHostProjectSettings(
  store: SapAdeProjectSettingsStore,
): readonly SapSyncProjectSetting[] {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(store.filePath, "utf8"));
    if (!isRec(parsed) || !isRec(parsed.projectsById)) return [];
    const out: SapSyncProjectSetting[] = [];
    for (const [k, e] of Object.entries(parsed.projectsById)) {
      if (!isRec(e) || isInternalProjectSettingId(k)) continue;
      const projectId = str(e.projectId) || k.trim();
      if (isInternalProjectSettingId(projectId)) continue;
      const wf = isRec(e.workflow) ? e.workflow : null;
      const prWritingStyle = sanitizeSapPrWritingStyleForSync(e.prWritingStyle);
      out.push({
        projectId,
        ...(str(e.defaultProfileId) ? { profileId: str(e.defaultProfileId) } : {}),
        ...normalizeSyncAtcGatePolicy(wf?.atcGateMode, wf?.atcGateThreshold, wf?.atcGateAction),
        ...(str(wf?.atcCheckVariant) ? { defaultCheckVariant: str(wf?.atcCheckVariant) } : {}),
        ...(str(wf?.architectureRulesPath)
          ? { architecturePath: str(wf?.architectureRulesPath) }
          : {}),
        ...(prWritingStyle ? { prWritingStyle } : {}),
        ...(str(e.updatedAt) ? { updatedAt: str(e.updatedAt) } : {}),
      });
    }
    return out.toSorted((a, b) => a.projectId.localeCompare(b.projectId));
  } catch {
    return [];
  }
}

/** Overlays host-owned `settings.json` and `project-settings.json` onto a Go core export snapshot. */
export function mergeHostIntoSyncExport(
  coreSnapshot: SapSyncSnapshot,
  settings: SapAdeSettingsPort,
  projectSettings: SapAdeProjectSettingsStore,
  params: SapSyncExportParams = {},
): SapSyncSnapshot {
  const hostVals = settings.reload();
  const hostProjects =
    params.includeProjectSettings === false ? [] : readHostProjectSettings(projectSettings);
  const base = {
    schemaVersion: 1 as const,
    revision: coreSnapshot.revision,
    updatedAt: coreSnapshot.updatedAt,
    settings: {
      ...coreSnapshot.settings,
      agentMcp: hostVals.agentMcp,
      mcpRoleProfile: hostVals.mcpRoleProfile,
      mcpSpillThresholdBytes: hostVals.mcpSpillThresholdBytes,
    },
    profiles: coreSnapshot.profiles,
    projectSettings: filterInternalProjectSettings(
      hostProjects.length > 0 ? hostProjects : (coreSnapshot.projectSettings ?? []),
    ),
    ...(params.includePolicies !== false && coreSnapshot.policies !== undefined
      ? { policies: coreSnapshot.policies }
      : {}),
  };
  const snapshot: SapSyncSnapshot = { ...base, digest: computeSapSyncDigest(base) };
  assertNoPlaintextSecrets(snapshot);
  return snapshot;
}

/** Applies host-owned `settings.json` and `project-settings.json` fields from an incoming sync snapshot. */
export async function mergeCoreAndHostSyncImport(
  coreResult: SapSyncImportResult,
  hostDeps: {
    readonly settings: SapAdeSettingsPort;
    readonly projectSettings: SapAdeProjectSettingsStore;
  },
  params: SapSyncImportParams,
): Promise<SapSyncImportResult> {
  assertNoPlaintextSecrets(params.snapshot);
  const strategy = params.strategy ?? "merge";
  const dryRun = params.dryRun === true;
  const hostVals = hostDeps.settings.reload();
  const incomingSettings = params.snapshot.settings;
  let hostChanged = false;

  const nextAgentMcp =
    strategy === "prefer-local"
      ? hostVals.agentMcp
      : typeof incomingSettings?.agentMcp === "boolean"
        ? incomingSettings.agentMcp
        : hostVals.agentMcp;
  const nextProfile =
    strategy === "prefer-local"
      ? hostVals.mcpRoleProfile
      : (parseSapAdeMcpRoleProfile(incomingSettings?.mcpRoleProfile) ?? hostVals.mcpRoleProfile);
  const nextSpill =
    strategy === "prefer-local"
      ? hostVals.mcpSpillThresholdBytes
      : typeof incomingSettings?.mcpSpillThresholdBytes === "number" &&
          incomingSettings.mcpSpillThresholdBytes >= 0
        ? Math.floor(incomingSettings.mcpSpillThresholdBytes)
        : (hostVals.mcpSpillThresholdBytes ?? SAP_ADE_DEFAULT_MCP_SPILL_THRESHOLD_BYTES);

  if (
    nextAgentMcp !== hostVals.agentMcp ||
    nextProfile !== hostVals.mcpRoleProfile ||
    nextSpill !== hostVals.mcpSpillThresholdBytes
  ) {
    hostChanged = true;
    if (!dryRun) {
      await hostDeps.settings.set("agentMcp", nextAgentMcp);
      await hostDeps.settings.set("mcpRoleProfile", nextProfile);
      await hostDeps.settings.set("mcpSpillThresholdBytes", nextSpill);
    }
  }

  const incomingProjects = filterInternalProjectSettings(
    Array.isArray(params.snapshot.projectSettings) ? params.snapshot.projectSettings : [],
  );
  const applied = [...coreResult.applied];
  if (strategy !== "prefer-local") {
    for (const proj of incomingProjects) {
      const ex = hostDeps.projectSettings.get({ projectId: proj.projectId });
      const style = sanitizeSapPrWritingStyleForSync(proj.prWritingStyle);
      if (!dryRun) {
        hostDeps.projectSettings.set({
          projectId: proj.projectId,
          ...(ex.workspaceRoot !== null ? { workspaceRoot: ex.workspaceRoot } : {}),
          isSapRepository: ex.isSapRepository || proj.profileId !== undefined,
          defaultProfileId: proj.profileId ?? ex.defaultProfileId,
          autoAttachWorktrees: ex.autoAttachWorktrees,
          workflow: {
            ...resolveSapAtcGatePolicy(proj, {
              atcGateThreshold: "off",
              atcGateAction: "warn",
              atcGateMode: "off",
            }),
            ...(proj.defaultCheckVariant ? { atcCheckVariant: proj.defaultCheckVariant } : {}),
            ...(proj.architecturePath ? { architectureRulesPath: proj.architecturePath } : {}),
          },
          ...(style
            ? { prWritingStyle: style }
            : ex.prWritingStyle
              ? { prWritingStyle: DEFAULT_SAP_PR_WRITING_STYLE }
              : {}),
        });
      }
      hostChanged = true;
      if (!applied.some((a) => a.scope === "projectSetting" && a.id === proj.projectId)) {
        applied.push({
          scope: "projectSetting",
          id: proj.projectId,
          action: ex.updatedAt ? "updated" : "created",
        });
      }
    }
  }

  const mergedProjects = dryRun
    ? incomingProjects
    : readHostProjectSettings(hostDeps.projectSettings);
  const base = {
    schemaVersion: 1 as const,
    revision: coreResult.snapshot.revision,
    updatedAt: coreResult.snapshot.updatedAt,
    settings: {
      ...coreResult.snapshot.settings,
      agentMcp: nextAgentMcp ?? SAP_ADE_SETTINGS_DEFAULTS.agentMcp,
      mcpRoleProfile: nextProfile,
      mcpSpillThresholdBytes: nextSpill,
    },
    profiles: coreResult.snapshot.profiles,
    projectSettings: filterInternalProjectSettings(
      mergedProjects.length > 0 ? mergedProjects : (coreResult.snapshot.projectSettings ?? []),
    ),
    ...(coreResult.snapshot.policies !== undefined
      ? { policies: coreResult.snapshot.policies }
      : {}),
  };
  const snapshot: SapSyncSnapshot = { ...base, digest: computeSapSyncDigest(base) };
  assertNoPlaintextSecrets(snapshot);

  return {
    ...coreResult,
    changed: coreResult.changed || hostChanged,
    digestBefore: normalizeSapSyncDigest(coreResult.digestBefore),
    digestAfter: snapshot.digest,
    applied,
    summary: {
      appliedCount: applied.length,
      skippedCount: coreResult.skipped.length,
      conflictCount: coreResult.conflicts.length,
    },
    snapshot,
  };
}

export const formatSyncError = (error: unknown, fallback: string): string =>
  redactSapSecrets(error instanceof Error && error.message ? error.message : fallback);
