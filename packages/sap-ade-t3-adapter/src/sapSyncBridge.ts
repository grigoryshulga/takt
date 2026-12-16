// oxlint-disable effecttsgo/node-builtin-import -- Host sync bridge operates on local files and ports outside Effect services.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type {
  BugReportingConfig,
  BugReportingMode,
  EnvPolicyConfig,
  SapAdeMcpRoleProfile,
  SapAtcGateMode,
  SapEnvCapabilities,
  SapEnvironment,
  SapPrWritingStyleConfig,
  SecretStorePort,
} from "@sap-ade/core/ports";

import { normalizeSyncAtcGatePolicy, resolveSapAtcGatePolicy } from "./atcGatePolicy.ts";
import type { SapAtcGateAction, SapAtcGateThreshold } from "./protocol.ts";
import { parseSapAdeMcpRoleProfile } from "./mcpToolCatalog.ts";
import { redactSapSecrets } from "./ports/eventBus.ts";
import {
  DEFAULT_SAP_PR_WRITING_STYLE,
  containsEmbeddedSapSecret,
  sanitizeSapPrWritingStyleForSync,
} from "./prWritingStyle.ts";
import {
  SAP_ADE_DEFAULT_MCP_SPILL_THRESHOLD_BYTES,
  SAP_ADE_SETTINGS_DEFAULTS,
  type SapAdeSettingsPort,
} from "./ports/settingsJson.ts";
import type { SapAdeProjectSettingsStore } from "./projectSettings.ts";

export type SapSyncSecretRefMode = "stored" | "files" | "none";

export interface SapSyncSecretRef {
  readonly mode: SapSyncSecretRefMode;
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

export interface SapSyncExportResult {
  readonly snapshot: SapSyncSnapshot;
}

export type SapSyncMergeStrategy = "merge" | "prefer-incoming" | "prefer-local";

export type SapSyncScope = "settings" | "profile" | "environment" | "projectSetting" | "policy";

export interface SapSyncChangeItem {
  readonly scope: SapSyncScope;
  readonly id: string;
  readonly action: "created" | "updated";
  readonly detail?: string | undefined;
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

export interface SapSyncImportSummary {
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly conflictCount: number;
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
  readonly summary: SapSyncImportSummary;
  readonly snapshot: SapSyncSnapshot;
}

export interface SapSyncProfileStore {
  readonly loadState: () => Promise<{
    readonly revision: number;
    readonly timeoutSeconds: number;
    readonly defaultGit: { readonly projectId: string; readonly baseBranch: string } | null;
    readonly bugReporting?: BugReportingConfig | undefined;
    readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
    readonly profiles: readonly SapSyncProfile[];
    readonly policies?: EnvPolicyConfig | undefined;
    readonly updatedAt?: string | undefined;
  }>;
  readonly saveProfile?: (
    profile: SapSyncProfile,
    revision: number,
  ) => Promise<{ readonly revision?: number | undefined } | void>;
  readonly saveEnvironment?: (
    profileId: string,
    env: Exclude<SapEnvironment, "DEV">,
    environment: SapSyncLandscapeEnvironment,
    revision: number,
  ) => Promise<{ readonly revision?: number | undefined } | void>;
  readonly saveGlobalAdapter?: (input: {
    readonly agentMcp?: boolean | undefined;
    readonly timeoutSeconds?: number | undefined;
    readonly defaultGit?: { readonly projectId: string; readonly baseBranch: string } | null;
    readonly bugReporting?: BugReportingConfig | undefined;
    readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
    readonly revision: number;
  }) => Promise<{ readonly revision?: number | undefined } | void>;
}

export interface SapSyncBridgeDeps {
  readonly settings: SapAdeSettingsPort;
  readonly projectSettings: SapAdeProjectSettingsStore;
  readonly profiles: SapSyncProfileStore;
  readonly secrets?: SecretStorePort | undefined;
  readonly syncStatePath?: string | undefined;
  readonly now?: (() => string) | undefined;
  readonly onLog?: ((message: string, meta?: Record<string, unknown>) => void) | undefined;
}

export interface SapSyncBridge {
  exportSnapshot(params?: SapSyncExportParams): Promise<SapSyncExportResult>;
  importSnapshot(params: SapSyncImportParams): Promise<SapSyncImportResult>;
}

const ENV_ORDER: readonly SapEnvironment[] = ["DEV", "TEST", "PRD"];
const DEFAULT_TIMEOUT_SECONDS = 45;

const FORBIDDEN_SECRET_KEYS: ReadonlySet<string> = new Set([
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

const SERVICE_SYNC_KEYS: ReadonlySet<string> = new Set([
  "__global__",
  "__default__",
  "__internal__",
  "__meta__",
  "__proto__",
  "__sync__",
  "executable",
  "allowunprotectedfilesecrets",
  "statedir",
  "syncstatepath",
  "settingspath",
  "filepath",
  "hostname",
]);

export function isServiceSyncKey(key: string): boolean {
  const trimmed = key.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("__")) return true;
  return SERVICE_SYNC_KEYS.has(trimmed.toLowerCase());
}

export function normalizeSapSyncDigest(raw: string): string {
  return raw.trim().replace(/^(?:sha256:)+/iu, "");
}

const stripServiceKeysRecursive = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map((item) => stripServiceKeysRecursive(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (
      entry === undefined ||
      isServiceSyncKey(key) ||
      FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())
    ) {
      continue;
    }
    cleaned[key] = stripServiceKeysRecursive(entry);
  }
  return cleaned;
};

export function sanitizeSapSyncPolicies(raw: unknown): EnvPolicyConfig | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const cleaned = stripServiceKeysRecursive(raw);
  if (!isPlainRecord(cleaned) || Object.keys(cleaned).length === 0) return undefined;
  return cleaned as unknown as EnvPolicyConfig;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const nowIso = (clock?: () => string): string => {
  if (clock !== undefined) return clock();
  // oxlint-disable-next-line effecttsgo/global-date -- Sync snapshots carry ISO wall-clock timestamps by contract.
  return new Date().toISOString();
};

const normalizeEnvKey = (raw: unknown): SapEnvironment | null => {
  if (typeof raw !== "string") return null;
  const upper = raw.trim().toUpperCase();
  if (upper === "DEV") return "DEV";
  if (upper === "TEST" || upper === "QAS") return "TEST";
  if (upper === "PRD" || upper === "PROD") return "PRD";
  return null;
};

const normalizeGitChoice = (
  raw: unknown,
): { readonly projectId: string; readonly baseBranch: string } | null => {
  if (!isPlainRecord(raw)) return null;
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  const baseBranch = typeof raw.baseBranch === "string" ? raw.baseBranch.trim() : "";
  if (projectId.length === 0) return null;
  return { projectId, baseBranch };
};

const normalizeStringList = (raw: unknown): readonly string[] | undefined => {
  if (!Array.isArray(raw)) return undefined;
  const items = raw
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (items.length === 0) return undefined;
  return [...new Set(items)].toSorted((a, b) => a.localeCompare(b));
};

const normalizeSecretRef = (raw: unknown, fallbackRefId?: string): SapSyncSecretRef | undefined => {
  if (isPlainRecord(raw)) {
    const mode = raw.mode;
    if (mode === "stored" || mode === "files" || mode === "none") {
      const refId =
        typeof raw.refId === "string" && raw.refId.trim().length > 0
          ? raw.refId.trim()
          : mode === "stored"
            ? fallbackRefId
            : undefined;
      return refId !== undefined ? { mode, refId } : { mode };
    }
  }
  return undefined;
};

export const secretRefFromCredentialMode = (
  credentialMode: unknown,
  refId: string,
): SapSyncSecretRef => {
  if (credentialMode === "stored") return { mode: "stored", refId };
  if (credentialMode === "files") return { mode: "files" };
  return { mode: "none" };
};

const normalizeCapabilities = (raw: unknown): SapEnvCapabilities | undefined => {
  if (!isPlainRecord(raw)) return undefined;
  const result: Record<string, boolean> = {};
  for (const key of [
    "readSource",
    "writeSource",
    "activate",
    "ctsWrite",
    "se16Read",
    "st22Dumps",
    "stmsStatus",
    "atcCheck",
    "abapUnit",
  ] as const) {
    if (typeof raw[key] === "boolean") {
      result[key] = raw[key];
    }
  }
  return Object.keys(result).length > 0 ? (result as unknown as SapEnvCapabilities) : undefined;
};

/**
 * Recursively collects paths of any forbidden secret field keys inside `value`.
 */
export function containsPlaintextSecretKeys(value: unknown, prefix = ""): readonly string[] {
  const found: string[] = [];
  const visit = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      for (let idx = 0; idx < node.length; idx += 1) {
        visit(node[idx], `${path}[${idx}]`);
      }
      return;
    }
    if (!isPlainRecord(node)) return;
    for (const [key, child] of Object.entries(node)) {
      const nextPath = path.length > 0 ? `${path}.${key}` : key;
      if (FORBIDDEN_SECRET_KEYS.has(key.toLowerCase())) {
        found.push(nextPath);
        continue;
      }
      if (
        key === "customInstructions" &&
        typeof child === "string" &&
        containsEmbeddedSapSecret(child)
      ) {
        found.push(nextPath);
        continue;
      }
      visit(child, nextPath);
    }
  };
  visit(value, prefix);
  return found;
}

export const INTERNAL_PROJECT_SETTING_KEYS: ReadonlySet<string> = new Set([
  "projectsbyid",
  "projectsbyroot",
  "detachedworkspaces",
  "schemaversion",
  "version",
  "metadata",
  "__proto__",
]);

export function isInternalProjectSettingId(projectId: string): boolean {
  const trimmed = projectId.trim();
  if (trimmed.length === 0) return true;
  if (trimmed.startsWith("_") || trimmed.startsWith("$")) return true;
  return INTERNAL_PROJECT_SETTING_KEYS.has(trimmed.toLowerCase());
}

export function filterInternalProjectSettings(
  items: readonly SapSyncProjectSetting[],
): readonly SapSyncProjectSetting[] {
  return items.filter(
    (item) => typeof item?.projectId === "string" && !isInternalProjectSettingId(item.projectId),
  );
}

export function normalizeSyncDigest(digest: string): string {
  const trimmed = digest.trim();
  if (trimmed.length === 0) return "";
  if (!/^sha256:/i.test(trimmed)) return trimmed;
  const stripped = trimmed.replace(/^(?:sha256:)+/i, "");
  return stripped.length > 0 ? `sha256:${stripped}` : "";
}

function stripInternalObjectKeys(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => stripInternalObjectKeys(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const cleaned: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (key.startsWith("_") || key.startsWith("$")) continue;
    cleaned[key] = stripInternalObjectKeys(entry);
  }
  return cleaned;
}

export function sanitizeSapSyncSnapshot(snapshot: SapSyncSnapshot): SapSyncSnapshot {
  const cleaned = stripInternalObjectKeys(snapshot) as SapSyncSnapshot;
  const sanitized: SapSyncSnapshot = {
    ...cleaned,
    digest: typeof cleaned.digest === "string" ? normalizeSyncDigest(cleaned.digest) : "",
    projectSettings: filterInternalProjectSettings(
      Array.isArray(cleaned.projectSettings) ? cleaned.projectSettings : [],
    ),
  };
  assertNoPlaintextSecrets(sanitized);
  return sanitized;
}

export function assertNoPlaintextSecrets(value: unknown): void {
  const secretPaths = containsPlaintextSecretKeys(value);
  if (secretPaths.length > 0) {
    throw new Error(
      `Plaintext secret fields are forbidden in SAP sync snapshots: ${secretPaths.join(", ")}`,
    );
  }
}

export function canonicalizeSapSyncValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeSapSyncValue(item));
  }
  if (!isPlainRecord(value)) {
    return value;
  }
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(value).toSorted((a, b) => a.localeCompare(b))) {
    const entry = value[key];
    if (entry === undefined) continue;
    sorted[key] = canonicalizeSapSyncValue(entry);
  }
  return sorted;
}

const canonicalEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(canonicalizeSapSyncValue(left)) ===
  JSON.stringify(canonicalizeSapSyncValue(right));

export function computeSapSyncDigest(
  snapshot: Pick<
    SapSyncSnapshot,
    "schemaVersion" | "settings" | "profiles" | "projectSettings" | "policies"
  >,
): string {
  const payload = canonicalizeSapSyncValue({
    schemaVersion: snapshot.schemaVersion,
    settings: snapshot.settings,
    profiles: snapshot.profiles,
    projectSettings: snapshot.projectSettings,
    ...(snapshot.policies !== undefined ? { policies: snapshot.policies } : {}),
  });
  return NodeCrypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

const normalizeEnvironment = (
  raw: unknown,
  fallbackEnv: SapEnvironment,
  profileId: string,
): SapSyncLandscapeEnvironment | null => {
  if (!isPlainRecord(raw)) return null;
  const env = normalizeEnvKey(raw.env) ?? fallbackEnv;
  const system = typeof raw.system === "string" ? raw.system.trim() : "";
  const client = typeof raw.client === "string" ? raw.client.trim() : "";
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const enabled = typeof raw.enabled === "boolean" ? raw.enabled : true;
  const capabilities = normalizeCapabilities(raw.capabilities);
  const secretRef =
    normalizeSecretRef(raw.secretRef, `profile:${profileId}:${env}`) ??
    (typeof raw.credentialMode === "string"
      ? secretRefFromCredentialMode(raw.credentialMode, `profile:${profileId}:${env}`)
      : undefined);

  return {
    env,
    system,
    client,
    baseUrl,
    enabled,
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(secretRef !== undefined ? { secretRef } : {}),
  };
};

export const normalizeSapSyncProfile = (raw: unknown): SapSyncProfile | null => {
  if (!isPlainRecord(raw)) return null;
  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  if (id.length === 0) return null;
  const label =
    typeof raw.label === "string" && raw.label.trim().length > 0 ? raw.label.trim() : id;
  const system = typeof raw.system === "string" ? raw.system.trim() : "";
  const client = typeof raw.client === "string" ? raw.client.trim() : "";
  const baseUrl = typeof raw.baseUrl === "string" ? raw.baseUrl.trim() : "";
  const defaultEnv = normalizeEnvKey(raw.defaultEnv) ?? "DEV";
  const allowedNamespaces = normalizeStringList(raw.allowedNamespaces);
  const git = normalizeGitChoice(raw.git);
  const readOnly = typeof raw.readOnly === "boolean" ? raw.readOnly : undefined;
  const allowWrites = typeof raw.allowWrites === "boolean" ? raw.allowWrites : undefined;
  const architecturePath =
    typeof raw.architecturePath === "string" && raw.architecturePath.trim().length > 0
      ? raw.architecturePath.trim()
      : undefined;
  const atcPolicy = normalizeSyncAtcGatePolicy(
    raw.atcGateMode,
    raw.atcGateThreshold,
    raw.atcGateAction,
  );
  const defaultCheckVariant =
    typeof raw.defaultCheckVariant === "string" && raw.defaultCheckVariant.trim().length > 0
      ? raw.defaultCheckVariant.trim()
      : undefined;
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
      ? raw.updatedAt.trim()
      : undefined;
  const secretRef =
    normalizeSecretRef(raw.secretRef, `profile:${id}`) ??
    (typeof raw.credentialMode === "string"
      ? secretRefFromCredentialMode(raw.credentialMode, `profile:${id}`)
      : undefined);

  const rawEnvs = isPlainRecord(raw.environments) ? raw.environments : {};
  const envMap = new Map<SapEnvironment, SapSyncLandscapeEnvironment>();
  for (const [rawKey, rawValue] of Object.entries(rawEnvs)) {
    const canonicalEnv = normalizeEnvKey(rawKey);
    if (canonicalEnv === null) continue;
    const normalized = normalizeEnvironment(rawValue, canonicalEnv, id);
    if (normalized !== null) {
      // Explicit TEST takes precedence over legacy QAS if both were present.
      if (rawKey.toUpperCase() === "QAS" && envMap.has("TEST")) continue;
      envMap.set(canonicalEnv, normalized);
    }
  }

  const orderedEnvs: Partial<Record<SapEnvironment, SapSyncLandscapeEnvironment>> = {};
  for (const envKey of ENV_ORDER) {
    const entry = envMap.get(envKey);
    if (entry !== undefined) {
      orderedEnvs[envKey] = entry;
    }
  }

  return {
    id,
    label,
    system,
    client,
    baseUrl,
    defaultEnv,
    ...(allowedNamespaces !== undefined ? { allowedNamespaces } : {}),
    git,
    ...(readOnly !== undefined ? { readOnly } : {}),
    ...(allowWrites !== undefined ? { allowWrites } : {}),
    ...(architecturePath !== undefined ? { architecturePath } : {}),
    ...atcPolicy,
    ...(defaultCheckVariant !== undefined ? { defaultCheckVariant } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
    ...(secretRef !== undefined ? { secretRef } : {}),
    environments: orderedEnvs,
  };
};

const sanitizeGitlabHost = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
    );
    const host = parsed.host.trim();
    return host.length > 0 ? host : undefined;
  } catch {
    const withoutScheme = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "");
    const withoutAuth = withoutScheme.includes("@")
      ? withoutScheme.slice(withoutScheme.lastIndexOf("@") + 1)
      : withoutScheme;
    const hostOnly = (withoutAuth.split(/[/?#]/)[0] ?? "").trim();
    return hostOnly.length > 0 ? hostOnly : undefined;
  }
};

const sanitizeGitlabProject = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) || trimmed.includes("@")) {
    try {
      const parsed = new URL(
        /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`,
      );
      const cleanedPath = parsed.pathname.replace(/^\/+|\/+$/g, "").trim();
      return cleanedPath.length > 0 ? cleanedPath : undefined;
    } catch {
      const afterAt = trimmed.includes("@") ? trimmed.slice(trimmed.lastIndexOf("@") + 1) : trimmed;
      const slashIdx = afterAt.indexOf("/");
      const pathPart = slashIdx >= 0 ? afterAt.slice(slashIdx + 1) : afterAt;
      const cleaned = pathPart
        .split(/[?#]/)[0]
        ?.replace(/^\/+|\/+$/g, "")
        .trim();
      return cleaned && cleaned.length > 0 ? cleaned : undefined;
    }
  }
  const cleaned = trimmed
    .split(/[?#]/)[0]
    ?.replace(/^\/+|\/+$/g, "")
    .trim();
  return cleaned && cleaned.length > 0 ? cleaned : undefined;
};

const sanitizeLegacyEndpointUrl = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return undefined;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return parsed.toString();
  } catch {
    return undefined;
  }
};

const normalizeBugReportingMode = (raw: unknown): BugReportingMode => {
  if (raw === "consent" || raw === "auto" || raw === "off") return raw;
  return "off";
};

export const normalizeBugReportingConfig = (raw: unknown): BugReportingConfig | undefined => {
  if (!isPlainRecord(raw)) return undefined;
  const mode = normalizeBugReportingMode(raw.mode);
  const gitlabHost = sanitizeGitlabHost(raw.gitlabHost);
  const gitlabProject = sanitizeGitlabProject(raw.gitlabProject);
  const endpointUrl = sanitizeLegacyEndpointUrl(raw.endpointUrl);
  return {
    mode,
    ...(gitlabHost !== undefined ? { gitlabHost } : {}),
    ...(gitlabProject !== undefined ? { gitlabProject } : {}),
    ...(endpointUrl !== undefined ? { endpointUrl } : {}),
  };
};

export const normalizeSapSyncGlobalSettings = (raw: unknown): SapSyncGlobalSettings => {
  const rec = isPlainRecord(raw) ? raw : {};
  const agentMcp =
    typeof rec.agentMcp === "boolean" ? rec.agentMcp : SAP_ADE_SETTINGS_DEFAULTS.agentMcp;
  const rawTimeout = rec.timeoutSeconds;
  const timeoutSeconds =
    typeof rawTimeout === "number" && Number.isFinite(rawTimeout) && rawTimeout > 0
      ? Math.floor(rawTimeout)
      : DEFAULT_TIMEOUT_SECONDS;
  const mcpRoleProfile =
    parseSapAdeMcpRoleProfile(rec.mcpRoleProfile) ?? SAP_ADE_SETTINGS_DEFAULTS.mcpRoleProfile;
  const rawSpill = rec.mcpSpillThresholdBytes;
  const mcpSpillThresholdBytes =
    typeof rawSpill === "number" && Number.isFinite(rawSpill) && rawSpill >= 0
      ? Math.floor(rawSpill)
      : SAP_ADE_DEFAULT_MCP_SPILL_THRESHOLD_BYTES;
  const defaultGit = normalizeGitChoice(rec.defaultGit);
  const bugReporting = normalizeBugReportingConfig(rec.bugReporting);
  const prWritingStyle = sanitizeSapPrWritingStyleForSync(rec.prWritingStyle);

  return {
    agentMcp,
    timeoutSeconds,
    mcpRoleProfile,
    mcpSpillThresholdBytes,
    defaultGit,
    ...(bugReporting !== undefined ? { bugReporting } : {}),
    ...(prWritingStyle !== undefined ? { prWritingStyle } : {}),
  };
};

export const normalizeSapSyncProjectSetting = (raw: unknown): SapSyncProjectSetting | null => {
  if (!isPlainRecord(raw)) return null;
  const projectId = typeof raw.projectId === "string" ? raw.projectId.trim() : "";
  if (isInternalProjectSettingId(projectId) || isServiceSyncKey(projectId)) return null;
  const profileId =
    typeof raw.profileId === "string" && raw.profileId.trim().length > 0
      ? raw.profileId.trim()
      : undefined;
  const defaultEnv = normalizeEnvKey(raw.defaultEnv) ?? undefined;
  const transports = normalizeStringList(raw.transports);
  const atcPolicy = normalizeSyncAtcGatePolicy(
    raw.atcGateMode,
    raw.atcGateThreshold,
    raw.atcGateAction,
  );
  const defaultCheckVariant =
    typeof raw.defaultCheckVariant === "string" && raw.defaultCheckVariant.trim().length > 0
      ? raw.defaultCheckVariant.trim()
      : undefined;
  const architecturePath =
    typeof raw.architecturePath === "string" && raw.architecturePath.trim().length > 0
      ? raw.architecturePath.trim()
      : undefined;
  const allowedNamespaces = normalizeStringList(raw.allowedNamespaces);
  const policy = sanitizeSapSyncPolicies(raw.policy);
  const prWritingStyle = sanitizeSapPrWritingStyleForSync(raw.prWritingStyle);
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
      ? raw.updatedAt.trim()
      : undefined;

  return {
    projectId,
    ...(profileId !== undefined ? { profileId } : {}),
    ...(defaultEnv !== undefined ? { defaultEnv } : {}),
    ...(transports !== undefined ? { transports } : {}),
    ...atcPolicy,
    ...(defaultCheckVariant !== undefined ? { defaultCheckVariant } : {}),
    ...(architecturePath !== undefined ? { architecturePath } : {}),
    ...(allowedNamespaces !== undefined ? { allowedNamespaces } : {}),
    ...(policy !== undefined ? { policy } : {}),
    ...(prWritingStyle !== undefined ? { prWritingStyle } : {}),
    ...(updatedAt !== undefined ? { updatedAt } : {}),
  };
};

const normalizeSnapshot = (raw: unknown): SapSyncSnapshot => {
  if (!isPlainRecord(raw)) {
    throw new Error("Invalid sync snapshot: expected an object.");
  }
  if (raw.schemaVersion !== 1) {
    throw new Error(`Unsupported sync snapshot schemaVersion: ${String(raw.schemaVersion)}`);
  }
  assertNoPlaintextSecrets(raw);

  const settings = normalizeSapSyncGlobalSettings(raw.settings);
  const rawProfiles = Array.isArray(raw.profiles) ? raw.profiles : [];
  const profiles = rawProfiles
    .map((entry) => normalizeSapSyncProfile(entry))
    .filter((entry): entry is SapSyncProfile => entry !== null)
    .toSorted((a, b) => a.id.localeCompare(b.id));

  const rawProjects = Array.isArray(raw.projectSettings) ? raw.projectSettings : [];
  const projectSettings = rawProjects
    .map((entry) => normalizeSapSyncProjectSetting(entry))
    .filter((entry): entry is SapSyncProjectSetting => entry !== null)
    .toSorted((a, b) => a.projectId.localeCompare(b.projectId));

  const policies = sanitizeSapSyncPolicies(raw.policies);

  const revision =
    typeof raw.revision === "number" && Number.isFinite(raw.revision) && raw.revision >= 0
      ? Math.floor(raw.revision)
      : 1;
  const updatedAt =
    typeof raw.updatedAt === "string" && raw.updatedAt.trim().length > 0
      ? raw.updatedAt.trim()
      : "";

  const base = {
    schemaVersion: 1 as const,
    revision,
    updatedAt,
    settings,
    profiles,
    projectSettings,
    ...(policies !== undefined ? { policies } : {}),
  };
  return {
    ...base,
    digest: computeSapSyncDigest(base),
  };
};

const readSyncStateMeta = (
  filePath: string | undefined,
): { readonly revision: number; readonly updatedAt: string } => {
  if (filePath === undefined) return { revision: 0, updatedAt: "" };
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(filePath, "utf8"));
    if (!isPlainRecord(parsed)) return { revision: 0, updatedAt: "" };
    const revision =
      typeof parsed.revision === "number" && Number.isFinite(parsed.revision) && parsed.revision > 0
        ? Math.floor(parsed.revision)
        : 0;
    const updatedAt = typeof parsed.updatedAt === "string" ? parsed.updatedAt : "";
    return { revision, updatedAt };
  } catch {
    return { revision: 0, updatedAt: "" };
  }
};

const writeSyncStateMeta = (
  filePath: string | undefined,
  meta: { readonly revision: number; readonly updatedAt: string },
): void => {
  if (filePath === undefined) return;
  const dir = NodePath.dirname(filePath);
  NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const temp = `${filePath}.${NodeCrypto.randomUUID()}.tmp`;
  NodeFS.writeFileSync(temp, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
  NodeFS.renameSync(temp, filePath);
};

const readProjectSettingsList = (
  store: SapAdeProjectSettingsStore,
): readonly SapSyncProjectSetting[] => {
  try {
    const parsed: unknown = JSON.parse(NodeFS.readFileSync(store.filePath, "utf8"));
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed.projectsById)) return [];
    const results: SapSyncProjectSetting[] = [];
    for (const [key, entry] of Object.entries(parsed.projectsById)) {
      if (!isPlainRecord(entry)) continue;
      if (isInternalProjectSettingId(key) || isServiceSyncKey(key)) continue;
      const projectId =
        typeof entry.projectId === "string" && entry.projectId.trim().length > 0
          ? entry.projectId.trim()
          : key.trim();
      if (isInternalProjectSettingId(projectId) || isServiceSyncKey(projectId)) continue;
      const workflow = isPlainRecord(entry.workflow) ? entry.workflow : null;
      const profileId =
        typeof entry.defaultProfileId === "string" && entry.defaultProfileId.trim().length > 0
          ? entry.defaultProfileId.trim()
          : undefined;
      const atcPolicy = normalizeSyncAtcGatePolicy(
        workflow?.atcGateMode,
        workflow?.atcGateThreshold,
        workflow?.atcGateAction,
      );
      const defaultCheckVariant =
        typeof workflow?.atcCheckVariant === "string" && workflow.atcCheckVariant.trim().length > 0
          ? workflow.atcCheckVariant.trim()
          : undefined;
      const architecturePath =
        typeof workflow?.architectureRulesPath === "string" &&
        workflow.architectureRulesPath.trim().length > 0
          ? workflow.architectureRulesPath.trim()
          : undefined;
      const prWritingStyle = sanitizeSapPrWritingStyleForSync(entry.prWritingStyle);
      const updatedAt =
        typeof entry.updatedAt === "string" && entry.updatedAt.trim().length > 0
          ? entry.updatedAt.trim()
          : undefined;

      results.push({
        projectId,
        ...(profileId !== undefined ? { profileId } : {}),
        ...atcPolicy,
        ...(defaultCheckVariant !== undefined ? { defaultCheckVariant } : {}),
        ...(architecturePath !== undefined ? { architecturePath } : {}),
        ...(prWritingStyle !== undefined ? { prWritingStyle } : {}),
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      });
    }
    return results.toSorted((a, b) => a.projectId.localeCompare(b.projectId));
  } catch {
    return [];
  }
};

const parseIsoTimestamp = (value: string | undefined): number => {
  if (value === undefined || value.length === 0) return 0;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : 0;
};

const resolveFieldConflict = (
  strategy: SapSyncMergeStrategy,
  localUpdatedAt: string | undefined,
  incomingUpdatedAt: string | undefined,
): { readonly resolution: "kept_local" | "applied_incoming"; readonly reason: string } => {
  if (strategy === "prefer-incoming") {
    return { resolution: "applied_incoming", reason: "strategy_prefer_incoming" };
  }
  if (strategy === "prefer-local") {
    return { resolution: "kept_local", reason: "strategy_prefer_local" };
  }
  const localTs = parseIsoTimestamp(localUpdatedAt);
  const incomingTs = parseIsoTimestamp(incomingUpdatedAt);
  if (incomingTs > localTs) {
    return { resolution: "applied_incoming", reason: "incoming_newer" };
  }
  if (localTs > incomingTs) {
    return { resolution: "kept_local", reason: "local_newer" };
  }
  return { resolution: "applied_incoming", reason: "tie_prefer_incoming" };
};

export async function exportSapSyncSnapshot(
  deps: SapSyncBridgeDeps,
  params: SapSyncExportParams = {},
): Promise<SapSyncExportResult> {
  const includeProjectSettings = params.includeProjectSettings !== false;
  const includePolicies = params.includePolicies !== false;

  const [profileState, settingsValues] = await Promise.all([
    deps.profiles.loadState(),
    Promise.resolve(deps.settings.reload()),
  ]);

  const meta = readSyncStateMeta(deps.syncStatePath);
  const revision = Math.max(1, profileState.revision, meta.revision);
  const updatedAt = meta.updatedAt || profileState.updatedAt || nowIso(deps.now);

  const normalizedBugReporting = normalizeBugReportingConfig(profileState.bugReporting);
  const normalizedPrWritingStyle = sanitizeSapPrWritingStyleForSync(profileState.prWritingStyle);
  const settings: SapSyncGlobalSettings = {
    agentMcp: settingsValues.agentMcp,
    timeoutSeconds: profileState.timeoutSeconds || DEFAULT_TIMEOUT_SECONDS,
    mcpRoleProfile: settingsValues.mcpRoleProfile,
    mcpSpillThresholdBytes: settingsValues.mcpSpillThresholdBytes,
    defaultGit: profileState.defaultGit,
    ...(normalizedBugReporting !== undefined ? { bugReporting: normalizedBugReporting } : {}),
    ...(normalizedPrWritingStyle !== undefined ? { prWritingStyle: normalizedPrWritingStyle } : {}),
  };

  const profiles = profileState.profiles
    .map((entry) => normalizeSapSyncProfile(entry))
    .filter((entry): entry is SapSyncProfile => entry !== null)
    .toSorted((a, b) => a.id.localeCompare(b.id));

  const projectSettings = includeProjectSettings
    ? readProjectSettingsList(deps.projectSettings)
    : [];

  const policies = includePolicies ? sanitizeSapSyncPolicies(profileState.policies) : undefined;

  const base = {
    schemaVersion: 1 as const,
    revision,
    updatedAt,
    settings,
    profiles,
    projectSettings,
    ...(policies !== undefined ? { policies } : {}),
  };

  const snapshot: SapSyncSnapshot = {
    ...base,
    digest: computeSapSyncDigest(base),
  };

  assertNoPlaintextSecrets(snapshot);

  deps.onLog?.("sap.sync.exportSnapshot completed", {
    revision: snapshot.revision,
    digest: snapshot.digest,
    profileCount: snapshot.profiles.length,
    projectSettingCount: snapshot.projectSettings.length,
  });

  return { snapshot };
}

export async function importSapSyncSnapshot(
  deps: SapSyncBridgeDeps,
  params: SapSyncImportParams,
): Promise<SapSyncImportResult> {
  const strategy: SapSyncMergeStrategy = params.strategy ?? "merge";
  if (strategy !== "merge" && strategy !== "prefer-incoming" && strategy !== "prefer-local") {
    throw new Error(`Unsupported sync merge strategy: ${String(strategy)}`);
  }
  const dryRun = params.dryRun === true;
  const incoming = normalizeSnapshot(params.snapshot);

  const { snapshot: current } = await exportSapSyncSnapshot(deps, {
    includeProjectSettings: true,
    includePolicies: true,
  });

  if (params.expectedRevision !== undefined && params.expectedRevision !== current.revision) {
    throw new Error(
      `Revision conflict: expected revision ${params.expectedRevision}, actual revision ${current.revision}.`,
    );
  }

  const applied: SapSyncChangeItem[] = [];
  const skipped: SapSyncSkippedItem[] = [];
  const conflicts: SapSyncConflictItem[] = [];

  // 1. Merge global settings
  const nextSettings: Record<string, unknown> = { ...current.settings };
  let settingsChanged = false;
  let settingsKeptLocal = false;

  for (const field of [
    "agentMcp",
    "timeoutSeconds",
    "mcpRoleProfile",
    "mcpSpillThresholdBytes",
    "defaultGit",
    "bugReporting",
    "prWritingStyle",
  ] as const) {
    const localVal = current.settings[field];
    const incomingVal = incoming.settings[field];
    if (canonicalEqual(localVal, incomingVal)) continue;

    const decision = resolveFieldConflict(strategy, current.updatedAt, incoming.updatedAt);
    conflicts.push({
      scope: "settings",
      id: "global",
      field,
      resolution: decision.resolution,
      reason: decision.reason,
    });
    if (decision.resolution === "applied_incoming") {
      nextSettings[field] = incomingVal;
      settingsChanged = true;
    } else {
      settingsKeptLocal = true;
    }
  }

  if (settingsChanged) {
    applied.push({ scope: "settings", id: "global", action: "updated" });
  } else {
    skipped.push({
      scope: "settings",
      id: "global",
      reason: settingsKeptLocal ? "kept_local" : "unchanged",
    });
  }

  // 2. Merge profiles & environments
  const localProfileMap = new Map(current.profiles.map((item) => [item.id, item]));
  const mergedProfileMap = new Map(current.profiles.map((item) => [item.id, item]));
  const profilesToSave: SapSyncProfile[] = [];
  const envsToSave: Array<{
    readonly profileId: string;
    readonly env: Exclude<SapEnvironment, "DEV">;
    readonly environment: SapSyncLandscapeEnvironment;
  }> = [];

  const profileFields = [
    "label",
    "system",
    "client",
    "baseUrl",
    "defaultEnv",
    "allowedNamespaces",
    "git",
    "readOnly",
    "allowWrites",
    "architecturePath",
    "atcGateMode",
    "atcGateThreshold",
    "atcGateAction",
    "defaultCheckVariant",
    "secretRef",
  ] as const;

  const envFields = [
    "system",
    "client",
    "baseUrl",
    "enabled",
    "capabilities",
    "secretRef",
  ] as const;

  for (const incomingProfile of incoming.profiles) {
    const localProfile = localProfileMap.get(incomingProfile.id);
    if (localProfile === undefined) {
      mergedProfileMap.set(incomingProfile.id, incomingProfile);
      profilesToSave.push(incomingProfile);
      applied.push({ scope: "profile", id: incomingProfile.id, action: "created" });
      for (const envKey of ENV_ORDER) {
        const incomingEnv = incomingProfile.environments[envKey];
        if (incomingEnv !== undefined) {
          applied.push({
            scope: "environment",
            id: `${incomingProfile.id}:${envKey}`,
            action: "created",
          });
          if (envKey !== "DEV") {
            envsToSave.push({
              profileId: incomingProfile.id,
              env: envKey,
              environment: incomingEnv,
            });
          }
        }
      }
      continue;
    }

    const nextProfile: Record<string, unknown> = { ...localProfile };
    let profileChanged = false;
    let profileKeptLocal = false;

    for (const field of profileFields) {
      const localVal = localProfile[field];
      const incomingVal = incomingProfile[field];
      if (canonicalEqual(localVal, incomingVal)) continue;

      const decision = resolveFieldConflict(
        strategy,
        localProfile.updatedAt ?? current.updatedAt,
        incomingProfile.updatedAt ?? incoming.updatedAt,
      );
      conflicts.push({
        scope: "profile",
        id: incomingProfile.id,
        field,
        resolution: decision.resolution,
        reason: decision.reason,
      });
      if (decision.resolution === "applied_incoming") {
        nextProfile[field] = incomingVal;
        profileChanged = true;
      } else {
        profileKeptLocal = true;
      }
    }

    if (profileChanged) {
      applied.push({ scope: "profile", id: incomingProfile.id, action: "updated" });
    } else {
      skipped.push({
        scope: "profile",
        id: incomingProfile.id,
        reason: profileKeptLocal ? "kept_local" : "unchanged",
      });
    }

    const mergedEnvs: Partial<Record<SapEnvironment, SapSyncLandscapeEnvironment>> = {
      ...localProfile.environments,
    };

    for (const envKey of ENV_ORDER) {
      const incomingEnv = incomingProfile.environments[envKey];
      if (incomingEnv === undefined) continue;
      const localEnv = localProfile.environments[envKey];
      const envId = `${incomingProfile.id}:${envKey}`;

      if (localEnv === undefined) {
        mergedEnvs[envKey] = incomingEnv;
        applied.push({ scope: "environment", id: envId, action: "created" });
        if (envKey !== "DEV") {
          envsToSave.push({
            profileId: incomingProfile.id,
            env: envKey,
            environment: incomingEnv,
          });
        } else {
          profileChanged = true;
        }
        continue;
      }

      const nextEnv: Record<string, unknown> = { ...localEnv };
      let envChanged = false;
      let envKeptLocal = false;

      for (const field of envFields) {
        const localVal = localEnv[field];
        const incomingVal = incomingEnv[field];
        if (canonicalEqual(localVal, incomingVal)) continue;

        const decision = resolveFieldConflict(
          strategy,
          localProfile.updatedAt ?? current.updatedAt,
          incomingProfile.updatedAt ?? incoming.updatedAt,
        );
        conflicts.push({
          scope: "environment",
          id: envId,
          field,
          resolution: decision.resolution,
          reason: decision.reason,
        });
        if (decision.resolution === "applied_incoming") {
          nextEnv[field] = incomingVal;
          envChanged = true;
        } else {
          envKeptLocal = true;
        }
      }

      if (envChanged) {
        const normalizedEnv = nextEnv as unknown as SapSyncLandscapeEnvironment;
        mergedEnvs[envKey] = normalizedEnv;
        applied.push({ scope: "environment", id: envId, action: "updated" });
        if (envKey !== "DEV") {
          envsToSave.push({
            profileId: incomingProfile.id,
            env: envKey,
            environment: normalizedEnv,
          });
        } else {
          profileChanged = true;
        }
      } else {
        skipped.push({
          scope: "environment",
          id: envId,
          reason: envKeptLocal ? "kept_local" : "unchanged",
        });
      }
    }

    const finalProfile = normalizeSapSyncProfile({
      ...nextProfile,
      environments: mergedEnvs,
      ...(profileChanged && incomingProfile.updatedAt !== undefined
        ? { updatedAt: incomingProfile.updatedAt }
        : {}),
    });
    if (finalProfile !== null) {
      mergedProfileMap.set(finalProfile.id, finalProfile);
      if (profileChanged) {
        profilesToSave.push(finalProfile);
      }
    }
  }

  // 3. Merge project settings
  const localProjectMap = new Map(current.projectSettings.map((item) => [item.projectId, item]));
  const mergedProjectMap = new Map(current.projectSettings.map((item) => [item.projectId, item]));
  const projectsToSave: SapSyncProjectSetting[] = [];

  const projectFields = [
    "profileId",
    "defaultEnv",
    "transports",
    "atcGateMode",
    "atcGateThreshold",
    "atcGateAction",
    "defaultCheckVariant",
    "architecturePath",
    "allowedNamespaces",
    "policy",
    "prWritingStyle",
  ] as const;

  for (const incomingProject of incoming.projectSettings) {
    const localProject = localProjectMap.get(incomingProject.projectId);
    if (localProject === undefined) {
      mergedProjectMap.set(incomingProject.projectId, incomingProject);
      projectsToSave.push(incomingProject);
      applied.push({ scope: "projectSetting", id: incomingProject.projectId, action: "created" });
      continue;
    }

    const nextProject: Record<string, unknown> = { ...localProject };
    let projectChanged = false;
    let projectKeptLocal = false;

    for (const field of projectFields) {
      const localVal = localProject[field];
      const incomingVal = incomingProject[field];
      if (canonicalEqual(localVal, incomingVal)) continue;

      const decision = resolveFieldConflict(
        strategy,
        localProject.updatedAt ?? current.updatedAt,
        incomingProject.updatedAt ?? incoming.updatedAt,
      );
      conflicts.push({
        scope: "projectSetting",
        id: incomingProject.projectId,
        field,
        resolution: decision.resolution,
        reason: decision.reason,
      });
      if (decision.resolution === "applied_incoming") {
        nextProject[field] = incomingVal;
        projectChanged = true;
      } else {
        projectKeptLocal = true;
      }
    }

    if (projectChanged) {
      const merged = nextProject as unknown as SapSyncProjectSetting;
      mergedProjectMap.set(merged.projectId, merged);
      projectsToSave.push(merged);
      applied.push({ scope: "projectSetting", id: incomingProject.projectId, action: "updated" });
    } else {
      skipped.push({
        scope: "projectSetting",
        id: incomingProject.projectId,
        reason: projectKeptLocal ? "kept_local" : "unchanged",
      });
    }
  }

  // 4. Merge policies
  let mergedPolicies = current.policies;
  if (incoming.policies !== undefined) {
    if (canonicalEqual(current.policies, incoming.policies)) {
      skipped.push({ scope: "policy", id: "global", reason: "unchanged" });
    } else if (current.policies === undefined) {
      mergedPolicies = incoming.policies;
      applied.push({ scope: "policy", id: "global", action: "created" });
    } else {
      const decision = resolveFieldConflict(strategy, current.updatedAt, incoming.updatedAt);
      conflicts.push({
        scope: "policy",
        id: "global",
        field: "policies",
        resolution: decision.resolution,
        reason: decision.reason,
      });
      if (decision.resolution === "applied_incoming") {
        mergedPolicies = incoming.policies;
        applied.push({ scope: "policy", id: "global", action: "updated" });
      } else {
        skipped.push({ scope: "policy", id: "global", reason: "kept_local" });
      }
    }
  }

  const finalSettings = normalizeSapSyncGlobalSettings(nextSettings);
  const finalProfiles = [...mergedProfileMap.values()].toSorted((a, b) => a.id.localeCompare(b.id));
  const finalProjects = [...mergedProjectMap.values()].toSorted((a, b) =>
    a.projectId.localeCompare(b.projectId),
  );

  const digestBefore = current.digest;
  const candidateBase = {
    schemaVersion: 1 as const,
    revision: current.revision,
    updatedAt: current.updatedAt,
    settings: finalSettings,
    profiles: finalProfiles,
    projectSettings: finalProjects,
    ...(mergedPolicies !== undefined ? { policies: mergedPolicies } : {}),
  };
  const digestAfter = computeSapSyncDigest(candidateBase);
  const changed = applied.length > 0 && digestAfter !== digestBefore;
  const revisionBefore = current.revision;
  let revisionAfter = changed ? revisionBefore + 1 : revisionBefore;
  const updatedAtAfter = changed ? nowIso(deps.now) : current.updatedAt;

  if (!dryRun && changed) {
    if (settingsChanged) {
      await deps.settings.set("agentMcp", finalSettings.agentMcp);
      await deps.settings.set("mcpRoleProfile", finalSettings.mcpRoleProfile);
      if (finalSettings.mcpSpillThresholdBytes !== undefined) {
        await deps.settings.set("mcpSpillThresholdBytes", finalSettings.mcpSpillThresholdBytes);
      }
      if (deps.profiles.saveGlobalAdapter !== undefined) {
        const res = await deps.profiles.saveGlobalAdapter({
          agentMcp: finalSettings.agentMcp,
          timeoutSeconds: finalSettings.timeoutSeconds,
          defaultGit: finalSettings.defaultGit,
          ...(finalSettings.bugReporting !== undefined
            ? { bugReporting: finalSettings.bugReporting }
            : {}),
          ...(finalSettings.prWritingStyle !== undefined
            ? { prWritingStyle: finalSettings.prWritingStyle }
            : current.settings.prWritingStyle !== undefined
              ? { prWritingStyle: DEFAULT_SAP_PR_WRITING_STYLE }
              : {}),
          revision: revisionBefore,
        });
        if (res && typeof res.revision === "number" && res.revision > revisionAfter) {
          revisionAfter = res.revision;
        }
      }
    }

    let workingRevision = revisionBefore;
    for (const profile of profilesToSave) {
      if (deps.profiles.saveProfile !== undefined) {
        const res = await deps.profiles.saveProfile(profile, workingRevision);
        if (res && typeof res.revision === "number") {
          workingRevision = res.revision;
          if (res.revision > revisionAfter) revisionAfter = res.revision;
        }
      }
    }

    for (const envEntry of envsToSave) {
      if (deps.profiles.saveEnvironment !== undefined) {
        const res = await deps.profiles.saveEnvironment(
          envEntry.profileId,
          envEntry.env,
          envEntry.environment,
          workingRevision,
        );
        if (res && typeof res.revision === "number") {
          workingRevision = res.revision;
          if (res.revision > revisionAfter) revisionAfter = res.revision;
        }
      }
    }

    for (const project of projectsToSave) {
      const existing = deps.projectSettings.get({ projectId: project.projectId });
      const resolvedAtc = resolveSapAtcGatePolicy(project, {
        atcGateThreshold: "off",
        atcGateAction: "warn",
        atcGateMode: "off",
      });
      deps.projectSettings.set({
        projectId: project.projectId,
        ...(existing.workspaceRoot !== null ? { workspaceRoot: existing.workspaceRoot } : {}),
        isSapRepository: existing.isSapRepository || project.profileId !== undefined,
        defaultProfileId: project.profileId ?? existing.defaultProfileId,
        autoAttachWorktrees: existing.autoAttachWorktrees,
        workflow: {
          ...resolvedAtc,
          ...(project.defaultCheckVariant !== undefined
            ? { atcCheckVariant: project.defaultCheckVariant }
            : {}),
          ...(project.architecturePath !== undefined
            ? { architectureRulesPath: project.architecturePath }
            : {}),
        },
        ...(project.prWritingStyle !== undefined
          ? { prWritingStyle: project.prWritingStyle }
          : existing.prWritingStyle !== undefined
            ? { prWritingStyle: DEFAULT_SAP_PR_WRITING_STYLE }
            : {}),
      });
    }

    writeSyncStateMeta(deps.syncStatePath, {
      revision: revisionAfter,
      updatedAt: updatedAtAfter,
    });
  }

  const finalSnapshot: SapSyncSnapshot = {
    ...candidateBase,
    revision: revisionAfter,
    updatedAt: updatedAtAfter,
    digest: digestAfter,
  };

  assertNoPlaintextSecrets(finalSnapshot);

  const result: SapSyncImportResult = {
    schemaVersion: 1,
    dryRun,
    strategy,
    changed,
    revisionBefore,
    revisionAfter,
    digestBefore,
    digestAfter,
    applied,
    skipped,
    conflicts,
    summary: {
      appliedCount: applied.length,
      skippedCount: skipped.length,
      conflictCount: conflicts.length,
    },
    snapshot: finalSnapshot,
  };

  deps.onLog?.("sap.sync.importSnapshot completed", {
    dryRun,
    strategy,
    changed,
    revisionBefore,
    revisionAfter,
    appliedCount: result.summary.appliedCount,
    skippedCount: result.summary.skippedCount,
    conflictCount: result.summary.conflictCount,
  });

  return result;
}

export function createSapSyncBridge(deps: SapSyncBridgeDeps): SapSyncBridge {
  return {
    exportSnapshot: (params) => exportSapSyncSnapshot(deps, params),
    importSnapshot: (params) => importSapSyncSnapshot(deps, params),
  };
}

/**
 * Merges host-owned `settings.json` and `project-settings.json` on top of a core
 * `sap.sync.importSnapshot` result without writing profiles or adapter settings back to Go core,
 * recomputes the combined snapshot digest, and merges applied/skipped/conflicts/summary.
 */
export async function mergeCoreAndHostSyncImport(
  coreResult: SapSyncImportResult,
  hostDeps: Omit<SapSyncBridgeDeps, "profiles">,
  params: SapSyncImportParams,
): Promise<SapSyncImportResult> {
  const hostOnlyBridge = createSapSyncBridge({
    ...hostDeps,
    profiles: {
      loadState: async () => ({
        revision: coreResult.revisionBefore,
        timeoutSeconds: coreResult.snapshot.settings.timeoutSeconds,
        defaultGit: coreResult.snapshot.settings.defaultGit,
        profiles: [],
      }),
    },
  });

  const hostMerge = await hostOnlyBridge.importSnapshot({
    ...params,
    expectedRevision: undefined,
    snapshot: {
      ...params.snapshot,
      profiles: [],
    },
  });

  const mergedSettings = normalizeSapSyncGlobalSettings({
    ...coreResult.snapshot.settings,
    agentMcp: hostMerge.snapshot.settings.agentMcp,
    mcpRoleProfile: hostMerge.snapshot.settings.mcpRoleProfile,
    mcpSpillThresholdBytes: hostMerge.snapshot.settings.mcpSpillThresholdBytes,
  });
  const mergedProfiles = (
    Array.isArray(coreResult.snapshot.profiles) ? coreResult.snapshot.profiles : []
  )
    .map((entry) => normalizeSapSyncProfile(entry))
    .filter((entry): entry is SapSyncProfile => entry !== null)
    .toSorted((a, b) => a.id.localeCompare(b.id));
  const rawMergedProjects =
    hostMerge.snapshot.projectSettings.length > 0
      ? hostMerge.snapshot.projectSettings
      : Array.isArray(coreResult.snapshot.projectSettings)
        ? coreResult.snapshot.projectSettings
        : [];
  const mergedProjects = rawMergedProjects
    .map((entry) => normalizeSapSyncProjectSetting(entry))
    .filter((entry): entry is SapSyncProjectSetting => entry !== null)
    .toSorted((a, b) => a.projectId.localeCompare(b.projectId));
  const mergedPolicies = sanitizeSapSyncPolicies(coreResult.snapshot.policies);

  const mergedBase = {
    schemaVersion: 1 as const,
    revision: Math.max(coreResult.snapshot.revision, hostMerge.snapshot.revision),
    updatedAt: coreResult.snapshot.updatedAt || hostMerge.snapshot.updatedAt,
    settings: mergedSettings,
    profiles: mergedProfiles,
    projectSettings: filterInternalProjectSettings(mergedProjects),
    ...(mergedPolicies !== undefined ? { policies: mergedPolicies } : {}),
  };

  const sanitizedBase = sanitizeSapSyncSnapshot({
    ...mergedBase,
    digest: "",
  });
  const mergedSnapshot: SapSyncSnapshot = {
    ...sanitizedBase,
    digest: computeSapSyncDigest(sanitizedBase),
  };
  assertNoPlaintextSecrets(mergedSnapshot);

  const isHostScope = (scope: SapSyncScope): boolean =>
    scope === "settings" || scope === "projectSetting";

  const appliedMap = new Map<string, SapSyncChangeItem>();
  for (const item of coreResult.applied) {
    appliedMap.set(`${item.scope}:${item.id}`, item);
  }
  for (const item of hostMerge.applied) {
    if (!isHostScope(item.scope)) continue;
    const key = `${item.scope}:${item.id}`;
    if (!appliedMap.has(key)) {
      appliedMap.set(key, item);
    }
  }

  const skippedMap = new Map<string, SapSyncSkippedItem>();
  for (const item of coreResult.skipped) {
    const key = `${item.scope}:${item.id}`;
    if (!appliedMap.has(key)) {
      skippedMap.set(key, item);
    }
  }
  for (const item of hostMerge.skipped) {
    if (!isHostScope(item.scope)) continue;
    const key = `${item.scope}:${item.id}`;
    if (!appliedMap.has(key) && !skippedMap.has(key)) {
      skippedMap.set(key, item);
    }
  }

  const conflictMap = new Map<string, SapSyncConflictItem>();
  for (const item of coreResult.conflicts) {
    conflictMap.set(`${item.scope}:${item.id}:${item.field ?? ""}`, item);
  }
  for (const item of hostMerge.conflicts) {
    if (!isHostScope(item.scope)) continue;
    const key = `${item.scope}:${item.id}:${item.field ?? ""}`;
    if (!conflictMap.has(key)) {
      conflictMap.set(key, item);
    }
  }

  const applied = [...appliedMap.values()];
  const skipped = [...skippedMap.values()];
  const conflicts = [...conflictMap.values()];

  return {
    ...coreResult,
    changed: coreResult.changed || hostMerge.changed,
    revisionAfter: mergedSnapshot.revision,
    digestBefore: normalizeSapSyncDigest(coreResult.digestBefore),
    digestAfter: mergedSnapshot.digest,
    applied,
    skipped,
    conflicts,
    summary: {
      appliedCount: applied.length,
      skippedCount: skipped.length,
      conflictCount: conflicts.length,
    },
    snapshot: mergedSnapshot,
  };
}

/**
 * Synchronizes SAP settings and profiles between two independent T3Code environment bridges.
 * Secrets stay isolated inside each environment's own `ServerSecretStore`.
 */
export async function syncSapEnvironments(
  source: SapSyncBridge,
  target: SapSyncBridge,
  options: {
    readonly strategy?: SapSyncMergeStrategy | undefined;
    readonly dryRun?: boolean | undefined;
    readonly bidirectional?: boolean | undefined;
    readonly includeProjectSettings?: boolean | undefined;
    readonly includePolicies?: boolean | undefined;
  } = {},
): Promise<{
  readonly forward: SapSyncImportResult;
  readonly reverse?: SapSyncImportResult | undefined;
}> {
  const exported = await source.exportSnapshot({
    includeProjectSettings: options.includeProjectSettings,
    includePolicies: options.includePolicies,
  });
  const forward = await target.importSnapshot({
    snapshot: exported.snapshot,
    strategy: options.strategy,
    dryRun: options.dryRun,
  });
  if (options.bidirectional !== true) {
    return { forward };
  }
  const targetExported = await target.exportSnapshot({
    includeProjectSettings: options.includeProjectSettings,
    includePolicies: options.includePolicies,
  });
  const reverse = await source.importSnapshot({
    snapshot: targetExported.snapshot,
    strategy: options.strategy,
    dryRun: options.dryRun,
  });
  return { forward, reverse };
}

export function isCoreSyncUnsupportedError(errorMessage: string | undefined): boolean {
  if (errorMessage === undefined || errorMessage.length === 0) return false;
  const lower = errorMessage.toLowerCase();
  return (
    lower.includes("unknown method") ||
    lower.includes("method not found") ||
    lower.includes("not implemented") ||
    lower.includes("unsupported") ||
    lower.includes("-32601")
  );
}

/**
 * Converts a raw `sap.settings` RPC payload from Go sidecar v1.2.0 into sanitized `SapSyncProfile[]`.
 * Never extracts passwords, tokens, or credential file paths.
 */
export function extractSanitizedProfilesFromSettingsPayload(data: unknown): {
  readonly revision: number;
  readonly timeoutSeconds: number;
  readonly defaultGit: { readonly projectId: string; readonly baseBranch: string } | null;
  readonly bugReporting?: BugReportingConfig | undefined;
  readonly prWritingStyle?: SapPrWritingStyleConfig | undefined;
  readonly profiles: readonly SapSyncProfile[];
} {
  if (!isPlainRecord(data)) {
    return {
      revision: 1,
      timeoutSeconds: DEFAULT_TIMEOUT_SECONDS,
      defaultGit: null,
      profiles: [],
    };
  }
  const revision =
    typeof data.revision === "number" && Number.isFinite(data.revision) && data.revision > 0
      ? Math.floor(data.revision)
      : 1;
  const timeoutSeconds =
    typeof data.timeoutSeconds === "number" &&
    Number.isFinite(data.timeoutSeconds) &&
    data.timeoutSeconds > 0
      ? Math.floor(data.timeoutSeconds)
      : DEFAULT_TIMEOUT_SECONDS;
  const defaultGit = normalizeGitChoice(data.defaultGit);
  const bugReporting = normalizeBugReportingConfig(data.bugReporting);
  const prWritingStyle = sanitizeSapPrWritingStyleForSync(data.prWritingStyle);
  const rawProfiles = Array.isArray(data.profiles) ? data.profiles : [];
  const profiles = rawProfiles
    .map((entry) => normalizeSapSyncProfile(entry))
    .filter((entry): entry is SapSyncProfile => entry !== null)
    .toSorted((a, b) => a.id.localeCompare(b.id));

  return {
    revision,
    timeoutSeconds,
    defaultGit,
    ...(bugReporting !== undefined ? { bugReporting } : {}),
    ...(prWritingStyle !== undefined ? { prWritingStyle } : {}),
    profiles,
  };
}

export function formatSyncError(error: unknown, fallback: string): string {
  return redactSapSecrets(error instanceof Error && error.message ? error.message : fallback);
}
