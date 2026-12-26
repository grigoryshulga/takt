// oxlint-disable effecttsgo/node-builtin-import -- Host sync bridge reads/writes local project settings and computes SHA-256 digests.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";

import type {
  SapSyncChangeItem,
  SapSyncConflictItem,
  SapSyncExportParams,
  SapSyncGlobalSettings,
  SapSyncImportParams,
  SapSyncImportResult,
  SapSyncLandscapeEnvironment,
  SapSyncMergeStrategy,
  SapSyncProfile,
  SapSyncProjectSetting,
  SapSyncScope,
  SapSyncSecretRef,
  SapSyncSkippedItem,
  SapSyncSnapshot,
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
import {
  DEFAULT_SAP_PR_WRITING_STYLE,
  containsEmbeddedSapSecret,
  sanitizeSapPrWritingStyleForSync,
} from "./prWritingStyle.ts";
import { isRec, str } from "./utils.ts";

export type {
  SapSyncChangeItem,
  SapSyncConflictItem,
  SapSyncExportParams,
  SapSyncGlobalSettings,
  SapSyncImportParams,
  SapSyncImportResult,
  SapSyncLandscapeEnvironment,
  SapSyncMergeStrategy,
  SapSyncProfile,
  SapSyncProjectSetting,
  SapSyncScope,
  SapSyncSecretRef,
  SapSyncSkippedItem,
  SapSyncSnapshot,
};

const FORBIDDEN_SECRET_KEYS = new Set(
  "password,passwd,secret,token,apikey,api_key,accesstoken,access_token,refreshtoken,refresh_token,authorization,cookie,cookies,userfile,passwordfile,credentials,privatekey,private_key,clientsecret,client_secret,sessiontoken,session_token".split(
    ",",
  ),
);
export const INTERNAL_PROJECT_SETTING_KEYS: ReadonlySet<string> = new Set([
  "projectsbyid",
  "projectsbyroot",
  "detachedworkspaces",
  "schemaversion",
  "version",
  "metadata",
  "__proto__",
]);

export const isInternalProjectSettingId = (id: string): boolean => {
  const t = id.trim();
  return (
    !t ||
    t.startsWith("_") ||
    t.startsWith("$") ||
    INTERNAL_PROJECT_SETTING_KEYS.has(t.toLowerCase())
  );
};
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
      )
        found.push(next);
      else visit(c, next);
    }
  };
  visit(value, prefix);
  return found;
}

export function assertNoPlaintextSecrets(value: unknown): void {
  const paths = containsPlaintextSecretKeys(value);
  if (paths.length > 0)
    throw new Error(
      `Plaintext secret fields are forbidden in SAP sync snapshots: ${paths.join(", ")}`,
    );
}

export const canonicalizeSapSyncValue = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(canonicalizeSapSyncValue);
  if (!isRec(value)) return value;
  return Object.fromEntries(
    Object.keys(value)
      .toSorted((a, b) => a.localeCompare(b))
      .filter((k) => value[k] !== undefined)
      .map((k) => [k, canonicalizeSapSyncValue(value[k])]),
  );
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
      } as SapSyncProjectSetting);
    }
    return out.toSorted((a, b) => a.projectId.localeCompare(b.projectId));
  } catch {
    return [];
  }
}

const finalizeSnapshot = (base: Omit<SapSyncSnapshot, "digest">): SapSyncSnapshot => {
  const snapshot: SapSyncSnapshot = { ...base, digest: computeSapSyncDigest(base) };
  assertNoPlaintextSecrets(snapshot);
  return snapshot;
};

export function mergeHostIntoSyncExport(
  coreSnapshot: SapSyncSnapshot,
  settings: SapAdeSettingsPort,
  projectSettings: SapAdeProjectSettingsStore,
  params: SapSyncExportParams = {},
): SapSyncSnapshot {
  const hostVals = settings.reload();
  const hostProjects =
    params.includeProjectSettings === false ? [] : readHostProjectSettings(projectSettings);
  return finalizeSnapshot({
    schemaVersion: 1,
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
  });
}

export async function mergeCoreAndHostSyncImport(
  coreResult: SapSyncImportResult,
  hostDeps: {
    readonly settings: SapAdeSettingsPort;
    readonly projectSettings: SapAdeProjectSettingsStore;
  },
  params: SapSyncImportParams,
): Promise<SapSyncImportResult> {
  if (!params.snapshot) {
    throw new Error("Отсутствует snapshot для импорта настроек SAP.");
  }
  const incomingSnapshot = params.snapshot;
  assertNoPlaintextSecrets(incomingSnapshot);
  const strategy = params.strategy ?? "merge";
  const dryRun = params.dryRun === true;
  const hostVals = hostDeps.settings.reload();
  const inc = incomingSnapshot.settings;
  let hostChanged = false;

  const nextAgentMcp =
    strategy === "prefer-local"
      ? hostVals.agentMcp
      : typeof inc?.agentMcp === "boolean"
        ? inc.agentMcp
        : hostVals.agentMcp;
  const nextProfile =
    strategy === "prefer-local"
      ? hostVals.mcpRoleProfile
      : (parseSapAdeMcpRoleProfile(inc?.mcpRoleProfile) ?? hostVals.mcpRoleProfile);
  const nextSpill =
    strategy === "prefer-local"
      ? hostVals.mcpSpillThresholdBytes
      : typeof inc?.mcpSpillThresholdBytes === "number" && inc.mcpSpillThresholdBytes >= 0
        ? Math.floor(inc.mcpSpillThresholdBytes)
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
    Array.isArray(incomingSnapshot.projectSettings) ? incomingSnapshot.projectSettings : [],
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
          },
          ...(style
            ? { prWritingStyle: style }
            : ex.prWritingStyle
              ? { prWritingStyle: DEFAULT_SAP_PR_WRITING_STYLE }
              : {}),
        });
      }
      hostChanged = true;
      if (!applied.some((a) => a.scope === "projectSetting" && a.id === proj.projectId))
        applied.push({
          scope: "projectSetting",
          id: proj.projectId,
          action: ex.updatedAt ? "updated" : "created",
        });
    }
  }

  const mergedProjects = dryRun
    ? incomingProjects
    : readHostProjectSettings(hostDeps.projectSettings);
  const snapshot = finalizeSnapshot({
    schemaVersion: 1,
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
  });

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
