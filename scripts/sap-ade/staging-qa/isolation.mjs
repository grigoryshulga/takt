// Isolation helpers: sidecar lock verification, git/vp checks, SQLite backup & DEV-only pruning,
// selective secret copying (never logging secrets), and temp staging home preparation.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeSqlite from "node:sqlite";

import {
  SIDECAR_LOCK_RELATIVE_PATH,
  inspectSidecarBinary,
  readSidecarLock,
  resolveSidecarDestination,
} from "../sidecar-lock.mjs";
import { assertIsolatedBaseDir } from "./config.mjs";

const SEMVER_EXTRACT_RE = /\b(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z0-9.-]+)?)\b/;
const NON_DEV_KEY_RE = /:(?:TEST|PRD|QAS):/i;
const REAL_PROVIDERS = ["codex", "claudeAgent", "cursor", "muse", "pi", "opencode", "antigravity"];

export class StagingQaIsolationError extends Error {
  constructor(message, code = "ISOLATION_ERROR") {
    super(message);
    this.name = "StagingQaIsolationError";
    this.code = code;
  }
}

function isPlainRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveWorkspaceVpBinary(repoRoot, platform = NodeProcess.platform) {
  const names = platform === "win32" ? ["vp.cmd", "vp.exe", "vp"] : ["vp"];
  const binDir = NodePath.join(repoRoot, "node_modules", ".bin");
  for (const name of names) {
    const candidate = NodePath.join(binDir, name);
    try {
      const stat = NodeFS.statSync(candidate);
      if (stat.isFile()) {
        if (platform !== "win32") {
          NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
        }
        return candidate;
      }
    } catch {
      // Try next candidate.
    }
  }
  throw new StagingQaIsolationError(
    `Fail-closed: workspace vp binary not found in ${binDir}. Run pnpm install --frozen-lockfile before staging QA (this runner never mutates node_modules or pnpm-lock.yaml).`,
    "MISSING_VP_BINARY",
  );
}

export function getGitStatusPorcelain(repoRoot) {
  const result = NodeChildProcess.spawnSync("git", ["status", "--porcelain"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw new StagingQaIsolationError(
      `Failed to run git status --porcelain in ${repoRoot}: ${result.error?.message ?? result.stderr ?? ""}`,
      "GIT_STATUS_FAILED",
    );
  }
  return (result.stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.length > 0);
}

export function assertGitWorkingTreeClean(repoRoot, phase = "pre-run") {
  const dirty = getGitStatusPorcelain(repoRoot);
  if (dirty.length > 0) {
    throw new StagingQaIsolationError(
      `Fail-closed (${phase}): git working tree is dirty (${dirty.length} path(s)): ${dirty.slice(0, 5).join(", ")}`,
      "GIT_DIRTY",
    );
  }
  return { clean: true, dirtyCount: 0 };
}

export function getGitHeadCommit(repoRoot) {
  const result = NodeChildProcess.spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.error || result.status !== 0) return "unknown";
  return (result.stdout ?? "").trim() || "unknown";
}

export function readRepoPackageVersion(repoRoot) {
  try {
    const raw = NodeFS.readFileSync(NodePath.join(repoRoot, "package.json"), "utf8");
    const parsed = JSON.parse(raw);
    if (typeof parsed?.version === "string" && parsed.version.trim().length > 0) {
      return parsed.version.trim();
    }
  } catch {
    // Fall back to sidecar lock version when package.json has no version field.
  }
  try {
    const lock = readSidecarLock(NodePath.join(repoRoot, SIDECAR_LOCK_RELATIVE_PATH));
    return lock.version;
  } catch {
    return "0.0.0";
  }
}

export function parseSidecarVersionOutput(output) {
  if (typeof output !== "string") return null;
  const trimmed = output.trim();
  if (trimmed.length === 0) return null;
  const match = trimmed.match(SEMVER_EXTRACT_RE);
  return match ? match[1] : null;
}

export function verifySidecarBinary({
  repoRoot,
  platform = NodeProcess.platform,
  arch = NodeProcess.arch,
  materialize = true,
  env = NodeProcess.env,
} = {}) {
  const target = `${platform}-${arch}`;
  const lockPath = NodePath.join(repoRoot, SIDECAR_LOCK_RELATIVE_PATH);
  const lock = readSidecarLock(lockPath);
  const targetLock = lock.targets[target];
  if (!targetLock) {
    throw new StagingQaIsolationError(
      `Target "${target}" is not present in ${SIDECAR_LOCK_RELATIVE_PATH}.`,
      "SIDECAR_UNSUPPORTED_TARGET",
    );
  }

  const binDir = NodePath.join(repoRoot, "packages", "sap-ade-core", "bin");
  const binaryPath = resolveSidecarDestination(binDir, targetLock);
  let inspection = inspectSidecarBinary(binaryPath, targetLock);

  if (!inspection.ok && materialize) {
    const ensureScript = NodePath.join(repoRoot, "scripts", "sap-ade", "ensure-sidecar.mjs");
    const result = NodeChildProcess.spawnSync(
      NodeProcess.execPath,
      [ensureScript, "--target", target, "--source", "auto", "--json"],
      {
        cwd: repoRoot,
        env,
        encoding: "utf8",
        timeout: 180_000,
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    if (result.error || result.status !== 0) {
      const detail = (result.stderr || result.stdout || result.error?.message || "").trim();
      throw new StagingQaIsolationError(
        `ensure-sidecar.mjs failed for ${target}: ${detail.slice(-1000)}`,
        "SIDECAR_ENSURE_FAILED",
      );
    }
    inspection = inspectSidecarBinary(binaryPath, targetLock);
  }

  if (!inspection.ok) {
    throw new StagingQaIsolationError(
      `Sidecar binary at ${binaryPath} does not match ${SIDECAR_LOCK_RELATIVE_PATH} (exists=${inspection.exists}, sizeOk=${Boolean(inspection.sizeOk)}, shaOk=${Boolean(inspection.shaOk)}).`,
      "SIDECAR_LOCK_MISMATCH",
    );
  }

  const versionRun = NodeChildProcess.spawnSync(binaryPath, ["--version"], {
    cwd: repoRoot,
    encoding: "utf8",
    timeout: 15_000,
  });
  if (versionRun.error || versionRun.status !== 0) {
    throw new StagingQaIsolationError(
      `Failed to execute "${binaryPath} --version": ${versionRun.error?.message ?? versionRun.stderr ?? ""}`,
      "SIDECAR_VERSION_FAILED",
    );
  }

  const rawVersionOutput = `${versionRun.stdout ?? ""}\n${versionRun.stderr ?? ""}`.trim();
  const actualVersion = parseSidecarVersionOutput(rawVersionOutput);
  if (actualVersion !== lock.version) {
    throw new StagingQaIsolationError(
      `Fail-closed: sidecar --version reported "${actualVersion ?? rawVersionOutput}" but sidecar.lock.json requires "${lock.version}".`,
      "SIDECAR_VERSION_MISMATCH",
    );
  }

  return {
    target,
    binaryPath,
    lockVersion: lock.version,
    actualVersion,
    sha256: inspection.sha256,
    size: inspection.size,
  };
}

function escapeSqliteString(value) {
  return value.replaceAll("'", "''");
}

export function backupSqliteDatabase(sourceDbPath, targetDbPath) {
  if (!NodeFS.existsSync(sourceDbPath)) {
    throw new StagingQaIsolationError(
      `Fail-closed: source SAP SQLite database not found at ${sourceDbPath}.`,
      "SOURCE_SQLITE_MISSING",
    );
  }
  NodeFS.mkdirSync(NodePath.dirname(targetDbPath), { recursive: true, mode: 0o700 });
  NodeFS.rmSync(targetDbPath, { force: true });
  NodeFS.rmSync(`${targetDbPath}-wal`, { force: true });
  NodeFS.rmSync(`${targetDbPath}-shm`, { force: true });

  // Prefer sqlite3 CLI .backup API when present (safe against live WAL-locked databases).
  const cliBackup = NodeChildProcess.spawnSync(
    "sqlite3",
    ["-cmd", ".timeout 5000", sourceDbPath, `.backup '${escapeSqliteString(targetDbPath)}'`],
    {
      encoding: "utf8",
      timeout: 30_000,
    },
  );
  if (!cliBackup.error && cliBackup.status === 0 && NodeFS.existsSync(targetDbPath)) {
    try {
      NodeFS.chmodSync(targetDbPath, 0o600);
    } catch {
      // Best-effort permission tightening.
    }
    return { method: "sqlite3-backup", targetDbPath };
  }

  // Clean up any partial file left by a failed sqlite3 CLI backup before VACUUM INTO fallback.
  NodeFS.rmSync(targetDbPath, { force: true });
  NodeFS.rmSync(`${targetDbPath}-wal`, { force: true });
  NodeFS.rmSync(`${targetDbPath}-shm`, { force: true });

  // Fallback to Node built-in node:sqlite VACUUM INTO (works without external sqlite3 binary).
  let srcDb;
  try {
    srcDb = new NodeSqlite.DatabaseSync(sourceDbPath, { readOnly: true });
    srcDb.exec("PRAGMA busy_timeout = 5000;");
    srcDb.exec(`VACUUM INTO '${escapeSqliteString(targetDbPath)}'`);
  } catch (error) {
    throw new StagingQaIsolationError(
      `Failed to safely back up SQLite database ${sourceDbPath}: ${error instanceof Error ? error.message : String(error)}`,
      "SQLITE_BACKUP_FAILED",
    );
  } finally {
    try {
      srcDb?.close();
    } catch {
      // Ignore close error.
    }
  }

  try {
    NodeFS.chmodSync(targetDbPath, 0o600);
  } catch {
    // Best-effort permission tightening.
  }
  return { method: "node-sqlite-vacuum-into", targetDbPath };
}

function extractHostname(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.trim().length === 0) return null;
  try {
    const parsed = new URL(rawUrl.trim());
    return parsed.hostname ? parsed.hostname.toLowerCase() : null;
  } catch {
    return null;
  }
}

function normalizeClientValue(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function sanitizeProfileForDevOnly(profile, targetClient) {
  if (!isPlainRecord(profile)) return null;

  const envs = isPlainRecord(profile.environments) ? profile.environments : null;
  const devEnv = envs && isPlainRecord(envs.DEV) ? envs.DEV : null;

  const removedEnvs = [];
  if (envs) {
    for (const key of Object.keys(envs)) {
      if (key.toUpperCase() !== "DEV") {
        removedEnvs.push(key);
      }
    }
  }

  const effectiveClient = devEnv
    ? normalizeClientValue(devEnv.client ?? profile.client)
    : normalizeClientValue(profile.client);

  if (effectiveClient !== targetClient) {
    return null;
  }
  if (devEnv && devEnv.enabled === false) {
    return null;
  }

  // Reject standalone profiles explicitly tagged as non-DEV when no DEV contour exists.
  const explicitDefaultEnv =
    typeof profile.defaultEnv === "string" ? profile.defaultEnv.trim().toUpperCase() : "";
  if (!devEnv && explicitDefaultEnv && explicitDefaultEnv !== "DEV") {
    return null;
  }

  const sanitizedDevEnv = devEnv
    ? {
        ...devEnv,
        env: "DEV",
        client: targetClient,
        enabled: true,
      }
    : undefined;

  const sanitizedProfile = {
    ...profile,
    client: targetClient,
    defaultEnv: "DEV",
    ...(sanitizedDevEnv
      ? {
          ...(typeof sanitizedDevEnv.baseUrl === "string" && sanitizedDevEnv.baseUrl.trim()
            ? { baseUrl: sanitizedDevEnv.baseUrl }
            : {}),
          ...(typeof sanitizedDevEnv.system === "string" && sanitizedDevEnv.system.trim()
            ? { system: sanitizedDevEnv.system }
            : {}),
          environments: { DEV: sanitizedDevEnv },
        }
      : {}),
  };

  const credentialKeys = [];
  if (typeof sanitizedProfile.credentialKey === "string" && sanitizedProfile.credentialKey.trim()) {
    credentialKeys.push(sanitizedProfile.credentialKey.trim());
  }
  if (
    sanitizedDevEnv &&
    typeof sanitizedDevEnv.credentialKey === "string" &&
    sanitizedDevEnv.credentialKey.trim()
  ) {
    credentialKeys.push(sanitizedDevEnv.credentialKey.trim());
  }

  const hostnames = [
    extractHostname(sanitizedProfile.baseUrl),
    extractHostname(sanitizedDevEnv?.baseUrl),
  ].filter(Boolean);

  return {
    profile: sanitizedProfile,
    removedEnvs,
    credentialKeys: [...new Set(credentialKeys)],
    hostnames: [...new Set(hostnames)],
  };
}

function sanitizeProfileCollection(rawCollection, targetClient, profileSelector) {
  const isArray = Array.isArray(rawCollection);
  const entries = isArray
    ? rawCollection
    : isPlainRecord(rawCollection)
      ? Object.entries(rawCollection).map(([id, value]) =>
          isPlainRecord(value) ? { ...value, id: value.id ?? id } : value,
        )
      : [];

  const kept = [];
  const removedProfileIds = [];
  const removedEnvNames = [];
  const credentialKeys = new Set();
  const hostnames = new Set();

  for (const entry of entries) {
    const originalId = isPlainRecord(entry) && typeof entry.id === "string" ? entry.id : null;
    const sanitized = sanitizeProfileForDevOnly(entry, targetClient);
    if (sanitized === null) {
      if (originalId) removedProfileIds.push(originalId);
      continue;
    }

    if (profileSelector) {
      const selectorLower = profileSelector.trim().toLowerCase();
      const idMatch =
        typeof sanitized.profile.id === "string" &&
        sanitized.profile.id.toLowerCase() === selectorLower;
      const labelMatch =
        typeof sanitized.profile.label === "string" &&
        sanitized.profile.label.toLowerCase() === selectorLower;
      if (!idMatch && !labelMatch) {
        if (originalId) removedProfileIds.push(originalId);
        continue;
      }
    }

    kept.push(sanitized.profile);
    for (const envName of sanitized.removedEnvs) removedEnvNames.push(envName);
    for (const key of sanitized.credentialKeys) credentialKeys.add(key);
    for (const host of sanitized.hostnames) hostnames.add(host);
  }

  kept.sort((left, right) => {
    const score = (p) => {
      let total = 0;
      if (p.verification === "verified" || p.environments?.DEV?.verification === "verified") {
        total += 2;
      }
      if (
        (typeof p.credentialKey === "string" && p.credentialKey.trim().length > 0) ||
        (typeof p.environments?.DEV?.credentialKey === "string" &&
          p.environments.DEV.credentialKey.trim().length > 0)
      ) {
        total += 1;
      }
      return total;
    };
    return score(right) - score(left);
  });

  const output = isArray
    ? kept
    : Object.fromEntries(kept.map((item, idx) => [item.id ?? `profile-${idx}`, item]));

  return {
    output,
    keptProfiles: kept,
    removedProfileIds,
    removedEnvNames,
    credentialKeys: [...credentialKeys],
    hostnames: [...hostnames],
  };
}

export function sanitizeSapStateSqlite(
  dbPath,
  { targetClient = "100", profileSelector = null } = {},
) {
  let db;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath);
    db.exec("PRAGMA busy_timeout = 5000;");

    const tableExists = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sap_ade_kv'")
      .get();
    if (!tableExists) {
      throw new StagingQaIsolationError(
        `Fail-closed: SQLite database at ${dbPath} does not contain table "sap_ade_kv".`,
        "SQLITE_SCHEMA_INVALID",
      );
    }

    const selectRow = db.prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?");
    const updateRow = db.prepare(
      "UPDATE sap_ade_kv SET value_json = ?, updated_at = ? WHERE key = ?",
    );
    const deleteRow = db.prepare("DELETE FROM sap_ade_kv WHERE key = ?");
    const listKeys = db.prepare("SELECT key FROM sap_ade_kv ORDER BY key ASC");

    const keptProfiles = [];
    const keptProfileIds = new Set();
    const removedProfileIds = new Set();
    const removedEnvNames = [];
    const credentialKeys = new Set();
    const hostnames = new Set();

    const sapSettingsRow = selectRow.get("sap-settings");
    if (sapSettingsRow && typeof sapSettingsRow.value_json === "string") {
      const parsed = JSON.parse(sapSettingsRow.value_json);
      if (isPlainRecord(parsed) && parsed.profiles !== undefined) {
        const sanitized = sanitizeProfileCollection(parsed.profiles, targetClient, profileSelector);
        for (const p of sanitized.keptProfiles) {
          keptProfiles.push({ id: p.id, label: p.label ?? p.id, client: p.client });
          if (typeof p.id === "string") keptProfileIds.add(p.id);
        }
        for (const id of sanitized.removedProfileIds) removedProfileIds.add(id);
        removedEnvNames.push(...sanitized.removedEnvNames);
        for (const key of sanitized.credentialKeys) credentialKeys.add(key);
        for (const host of sanitized.hostnames) hostnames.add(host);

        const nextSettings = {
          ...parsed,
          profiles: sanitized.output,
          ...(typeof parsed.defaultProfileId === "string" &&
          removedProfileIds.has(parsed.defaultProfileId)
            ? { defaultProfileId: sanitized.keptProfiles[0]?.id ?? null }
            : {}),
        };
        updateRow.run(JSON.stringify(nextSettings), Date.now(), "sap-settings");
      }
    }

    const legacyProfilesRow = selectRow.get("sap-profiles-v1");
    if (legacyProfilesRow && typeof legacyProfilesRow.value_json === "string") {
      const parsed = JSON.parse(legacyProfilesRow.value_json);
      const sanitized = sanitizeProfileCollection(parsed, targetClient, profileSelector);
      for (const p of sanitized.keptProfiles) {
        if (!keptProfileIds.has(p.id)) {
          keptProfiles.push({ id: p.id, label: p.label ?? p.id, client: p.client });
          if (typeof p.id === "string") keptProfileIds.add(p.id);
        }
      }
      for (const id of sanitized.removedProfileIds) removedProfileIds.add(id);
      removedEnvNames.push(...sanitized.removedEnvNames);
      for (const key of sanitized.credentialKeys) credentialKeys.add(key);
      for (const host of sanitized.hostnames) hostnames.add(host);
      updateRow.run(JSON.stringify(sanitized.output), Date.now(), "sap-profiles-v1");
    }

    // Remove non-DEV cache rows and PR caches belonging to removed profiles.
    const allKeys = listKeys.all().map((row) => String(row.key));
    let removedCacheKeys = 0;
    for (const key of allKeys) {
      if (NON_DEV_KEY_RE.test(key)) {
        deleteRow.run(key);
        removedCacheKeys += 1;
        continue;
      }
      if (key.startsWith("sap-pr-profile-v1-")) {
        const profileId = key.slice("sap-pr-profile-v1-".length);
        if (
          removedProfileIds.has(profileId) ||
          (keptProfileIds.size > 0 && !keptProfileIds.has(profileId))
        ) {
          deleteRow.run(key);
          removedCacheKeys += 1;
        }
      }
    }

    if (keptProfiles.length === 0) {
      throw new StagingQaIsolationError(
        `Fail-closed: no eligible DEV (client ${targetClient}) SAP profile found in ${dbPath}${profileSelector ? ` matching "${profileSelector}"` : ""}.`,
        "NO_DEV_PROFILE",
      );
    }

    return {
      keptProfiles,
      removedProfileIds: [...removedProfileIds],
      removedEnvCount: removedEnvNames.length,
      removedEnvNames: [...new Set(removedEnvNames)],
      removedCacheKeys,
      credentialKeys: [...credentialKeys],
      hostnames: [...hostnames],
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function verifyDevOnlySqlite(dbPath, targetClient = "100") {
  let db;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    const selectRow = db.prepare("SELECT value_json FROM sap_ade_kv WHERE key = ?");
    const listKeys = db.prepare("SELECT key FROM sap_ade_kv");

    const violations = [];
    let devProfileCount = 0;

    const checkProfiles = (collection, sourceKey) => {
      const items = Array.isArray(collection)
        ? collection
        : isPlainRecord(collection)
          ? Object.values(collection)
          : [];
      for (const item of items) {
        if (!isPlainRecord(item)) continue;
        const client = normalizeClientValue(item.client);
        if (client !== targetClient) {
          violations.push(
            `${sourceKey}: profile "${item.id ?? "unknown"}" has client "${client}" != "${targetClient}"`,
          );
        }
        if (typeof item.defaultEnv === "string" && item.defaultEnv.toUpperCase() !== "DEV") {
          violations.push(
            `${sourceKey}: profile "${item.id ?? "unknown"}" has defaultEnv "${item.defaultEnv}"`,
          );
        }
        if (isPlainRecord(item.environments)) {
          for (const [envKey, envVal] of Object.entries(item.environments)) {
            if (envKey.toUpperCase() !== "DEV") {
              violations.push(
                `${sourceKey}: profile "${item.id ?? "unknown"}" still contains environment "${envKey}"`,
              );
            } else if (isPlainRecord(envVal)) {
              const envClient = normalizeClientValue(envVal.client);
              if (envClient !== targetClient) {
                violations.push(
                  `${sourceKey}: profile "${item.id ?? "unknown"}" DEV client "${envClient}" != "${targetClient}"`,
                );
              }
            }
          }
        }
        devProfileCount += 1;
      }
    };

    const settingsRow = selectRow.get("sap-settings");
    if (settingsRow && typeof settingsRow.value_json === "string") {
      const parsed = JSON.parse(settingsRow.value_json);
      if (isPlainRecord(parsed) && parsed.profiles !== undefined) {
        checkProfiles(parsed.profiles, "sap-settings");
      }
    }
    const legacyRow = selectRow.get("sap-profiles-v1");
    if (legacyRow && typeof legacyRow.value_json === "string") {
      checkProfiles(JSON.parse(legacyRow.value_json), "sap-profiles-v1");
    }

    for (const row of listKeys.all()) {
      const key = String(row.key);
      if (NON_DEV_KEY_RE.test(key)) {
        violations.push(`sap_ade_kv still contains non-DEV cache key "${key}"`);
      }
    }

    if (devProfileCount === 0) {
      violations.push("No DEV profiles remain in sanitized SQLite database.");
    }

    return {
      ok: violations.length === 0,
      devProfileCount,
      violations,
    };
  } finally {
    try {
      db?.close();
    } catch {
      // Ignore close error.
    }
  }
}

export function sapAdeSecretFilename(credentialKey) {
  const hash = NodeCrypto.createHash("sha256").update(credentialKey).digest("hex");
  return `sap-ade.${hash}.bin`;
}

function isSafeSecretRefName(name) {
  return name.length > 0 && !/[/\\\0]/.test(name) && name !== "." && name !== "..";
}

function extractT3SecretRefsFromBuffer(buffer) {
  const refs = new Set();
  const text = buffer.toString("utf8").trim();
  const inspectString = (value) => {
    if (typeof value !== "string") return;
    if (value.startsWith("t3-secret:")) {
      const name = value.slice("t3-secret:".length).trim();
      if (isSafeSecretRefName(name)) refs.add(`${name}.bin`);
    }
  };
  inspectString(text);
  if (text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text);
      if (isPlainRecord(parsed)) {
        inspectString(parsed.password);
        inspectString(parsed.secret);
        inspectString(parsed.user);
      }
    } catch {
      // Non-JSON secret payload; ignore.
    }
  }
  return [...refs];
}

export function copyRequiredSecrets({ sourceSecretsDir, targetSecretsDir, credentialKeys }) {
  NodeFS.mkdirSync(targetSecretsDir, { recursive: true, mode: 0o700 });
  try {
    NodeFS.chmodSync(targetSecretsDir, 0o700);
  } catch {
    // Best-effort permission tightening.
  }

  const copiedCount = { primary: 0, referenced: 0 };
  if (!NodeFS.existsSync(sourceSecretsDir)) {
    return copiedCount;
  }

  const referencedFiles = new Set();
  for (const key of credentialKeys) {
    const fileName = sapAdeSecretFilename(key);
    const src = NodePath.join(sourceSecretsDir, fileName);
    if (!NodeFS.existsSync(src)) continue;
    const bytes = NodeFS.readFileSync(src);
    const dst = NodePath.join(targetSecretsDir, fileName);
    NodeFS.writeFileSync(dst, bytes, { mode: 0o600 });
    copiedCount.primary += 1;
    for (const refFile of extractT3SecretRefsFromBuffer(bytes)) {
      referencedFiles.add(refFile);
    }
  }

  for (const refFile of referencedFiles) {
    const src = NodePath.join(sourceSecretsDir, refFile);
    if (!NodeFS.existsSync(src)) continue;
    const dst = NodePath.join(targetSecretsDir, refFile);
    NodeFS.copyFileSync(src, dst);
    try {
      NodeFS.chmodSync(dst, 0o600);
    } catch {
      // Best-effort permission tightening.
    }
    copiedCount.referenced += 1;
  }

  return copiedCount;
}

function createCleanStagingWorkspace(baseDir) {
  const workspaceDir = NodePath.join(baseDir, "workspaces", "takt-staging-qa-project");
  NodeFS.mkdirSync(workspaceDir, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(workspaceDir, "README.md"),
    "# Takt Layer B Staging QA Read-Only Workspace\n",
    "utf8",
  );
  const runGit = (args) => {
    const res = NodeChildProcess.spawnSync("git", args, {
      cwd: workspaceDir,
      encoding: "utf8",
    });
    if (res.error || res.status !== 0) {
      throw new StagingQaIsolationError(
        `Failed to initialize staging git workspace: ${res.error?.message ?? res.stderr ?? ""}`,
        "STAGING_WORKSPACE_INIT_FAILED",
      );
    }
  };
  runGit(["init", "--quiet", "--initial-branch=main"]);
  runGit(["add", "README.md"]);
  runGit([
    "-c",
    "user.name=Takt Staging QA",
    "-c",
    "user.email=staging-qa@example.invalid",
    "commit",
    "--quiet",
    "--message",
    "Initial staging QA workspace",
  ]);
  return workspaceDir;
}

export function prepareIsolatedStagingHome({
  sourceHome,
  explicitBaseDir = null,
  targetClient = "100",
  profileSelector = null,
}) {
  if (!NodeFS.existsSync(sourceHome)) {
    throw new StagingQaIsolationError(
      `Fail-closed: --source-home directory does not exist: ${sourceHome}`,
      "SOURCE_HOME_MISSING",
    );
  }

  const baseDir =
    explicitBaseDir !== null
      ? NodePath.resolve(explicitBaseDir)
      : NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-staging-qa-"));

  assertIsolatedBaseDir(baseDir, sourceHome);

  try {
    const targetUserdata = NodePath.join(baseDir, "userdata");
    const targetSapDir = NodePath.join(targetUserdata, "sap-ade");
    const targetSecretsDir = NodePath.join(targetUserdata, "secrets");
    NodeFS.mkdirSync(targetSapDir, { recursive: true, mode: 0o700 });
    NodeFS.mkdirSync(targetSecretsDir, { recursive: true, mode: 0o700 });

    const sourceSapDir = NodePath.join(sourceHome, "userdata", "sap-ade");
    const sourceDbPath = NodePath.join(sourceSapDir, "state.sqlite");
    const targetDbPath = NodePath.join(targetSapDir, "state.sqlite");

    const backupInfo = backupSqliteDatabase(sourceDbPath, targetDbPath);

    // Copy SAP ADE settings.json and project-settings.json (read-only from sourceHome).
    const copiedConfigFiles = [];
    for (const fileName of ["settings.json", "project-settings.json"]) {
      const src = NodePath.join(sourceSapDir, fileName);
      if (NodeFS.existsSync(src)) {
        const dst = NodePath.join(targetSapDir, fileName);
        if (fileName === "settings.json") {
          try {
            const parsedSettings = JSON.parse(NodeFS.readFileSync(src, "utf8"));
            if (isPlainRecord(parsedSettings)) {
              const sanitizedSettings = { ...parsedSettings, executable: "" };
              NodeFS.writeFileSync(dst, `${JSON.stringify(sanitizedSettings, null, 2)}\n`, {
                mode: 0o600,
              });
            } else {
              NodeFS.copyFileSync(src, dst);
            }
          } catch {
            NodeFS.copyFileSync(src, dst);
          }
        } else {
          NodeFS.copyFileSync(src, dst);
        }
        try {
          NodeFS.chmodSync(dst, 0o600);
        } catch {
          // Best-effort permission tightening.
        }
        copiedConfigFiles.push(fileName);
      }
    }

    const sanitized = sanitizeSapStateSqlite(targetDbPath, {
      targetClient,
      profileSelector,
    });
    const verification = verifyDevOnlySqlite(targetDbPath, targetClient);
    if (!verification.ok) {
      throw new StagingQaIsolationError(
        `Fail-closed: sanitized SQLite verification failed: ${verification.violations.join("; ")}`,
        "SQLITE_VERIFICATION_FAILED",
      );
    }

    const secretsCopied = copyRequiredSecrets({
      sourceSecretsDir: NodePath.join(sourceHome, "userdata", "secrets"),
      targetSecretsDir,
      credentialKeys: sanitized.credentialKeys,
    });

    // Write clean T3 server settings (devReplay only, paid providers disabled) & pre-completed onboarding.
    const serverSettings = {
      defaultModelSelection: { instanceId: "devReplay", model: "showcase" },
      providerInstances: Object.fromEntries(
        REAL_PROVIDERS.map((driver) => [driver, { driver, enabled: false }]),
      ),
    };
    NodeFS.writeFileSync(
      NodePath.join(targetUserdata, "settings.json"),
      `${JSON.stringify(serverSettings, null, 2)}\n`,
      { mode: 0o600 },
    );

    const clientSettings = {
      onboardingCompletedAt: new Date().toISOString(),
    };
    NodeFS.writeFileSync(
      NodePath.join(targetUserdata, "client-settings.json"),
      `${JSON.stringify(clientSettings, null, 2)}\n`,
      { mode: 0o600 },
    );

    const authToken = NodeCrypto.randomBytes(32).toString("hex");
    NodeFS.writeFileSync(NodePath.join(baseDir, "browser-dev-token"), authToken, { mode: 0o600 });

    const stagingWorkspaceDir = createCleanStagingWorkspace(baseDir);

    return {
      baseDir,
      targetUserdata,
      targetDbPath,
      stagingWorkspaceDir,
      authToken,
      backupMethod: backupInfo.method,
      copiedConfigFiles,
      secretsCopied,
      sanitized,
      verification,
    };
  } catch (error) {
    // Always remove copied DB/secrets/staging artifacts on setup failure regardless of how baseDir was chosen.
    if (explicitBaseDir === null) {
      NodeFS.rmSync(baseDir, { recursive: true, force: true });
    } else {
      NodeFS.rmSync(NodePath.join(baseDir, "userdata"), { recursive: true, force: true });
      NodeFS.rmSync(NodePath.join(baseDir, "workspaces"), { recursive: true, force: true });
      NodeFS.rmSync(NodePath.join(baseDir, "browser-dev-token"), { force: true });
    }
    throw error;
  }
}
