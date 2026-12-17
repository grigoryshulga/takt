// Shared zero-dependency helpers for the SAP ADE sidecar lockfile and binary metadata.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const SIDECAR_TARGETS = ["darwin-arm64", "linux-x64", "win32-x64"];
export const SIDECAR_PACKAGE_NAME = "takt-core-sidecar";
export const SIDECAR_GITLAB_PROJECT_PATH = "sap-agent-tools/takt-core";
export const SIDECAR_GITHUB_REPO = "grigoryshulga/takt";
export const SIDECAR_LOCK_RELATIVE_PATH = "packages/sap-ade-core/sidecar.lock.json";
export const DEFAULT_GITLAB_API_URL = "https://gl.sdvor.com/api/v4";
export const DEFAULT_GITHUB_API_URL = "https://api.github.com";

export const resolveGithubRepo = ({ githubRepo, env = {} } = {}) =>
  githubRepo?.trim() ||
  env.TAKT_GITHUB_REPO?.trim() ||
  env.GITHUB_REPOSITORY?.trim() ||
  SIDECAR_GITHUB_REPO;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z0-9.-]+)?$/;

export class SidecarLockError extends Error {}

export const isSha256Hex = (value) => typeof value === "string" && SHA256_HEX_RE.test(value);

export const sidecarBinaryName = (target) =>
  target.startsWith("win32-") ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";

export const packageFileNameForTarget = (target) =>
  `sap-ade-sidecar-${target}${target.startsWith("win32-") ? ".exe" : ""}`;

export const targetFileForTarget = (target) => `${target}/${sidecarBinaryName(target)}`;

export const githubReleaseTagForVersion = (version) => `takt-core-sidecar-v${version}`;

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

export function validateSidecarLock(data, label = "sidecar.lock.json") {
  const errors = [];
  if (!isRecord(data)) {
    throw new SidecarLockError(`${label}: expected a JSON object.`);
  }
  if (data.schemaVersion !== 1) {
    errors.push(`schemaVersion must be 1 (got ${JSON.stringify(data.schemaVersion)})`);
  }
  if (typeof data.version !== "string" || !SEMVER_RE.test(data.version)) {
    errors.push("version must be a SemVer string");
  }
  if (!isSha256Hex(data.sourceHash)) {
    errors.push("sourceHash must be a 64-char lowercase hex SHA-256");
  }
  if (data.packageName !== SIDECAR_PACKAGE_NAME) {
    errors.push(`packageName must be "${SIDECAR_PACKAGE_NAME}"`);
  }
  if (data.gitlabProjectPath !== SIDECAR_GITLAB_PROJECT_PATH) {
    errors.push(`gitlabProjectPath must be "${SIDECAR_GITLAB_PROJECT_PATH}"`);
  }
  if (
    typeof data.githubReleaseTag !== "string" ||
    (typeof data.version === "string" &&
      data.githubReleaseTag !== githubReleaseTagForVersion(data.version))
  ) {
    errors.push("githubReleaseTag must equal `takt-core-sidecar-v<version>`");
  }
  if (!isRecord(data.targets)) {
    errors.push("targets must be an object");
  } else {
    const keys = Object.keys(data.targets).sort();
    const expected = [...SIDECAR_TARGETS].sort();
    if (keys.length !== expected.length || keys.some((key, index) => key !== expected[index])) {
      errors.push(`targets must contain exactly: ${expected.join(", ")}`);
    }
    for (const target of SIDECAR_TARGETS) {
      const entry = data.targets[target];
      if (!isRecord(entry)) {
        errors.push(`targets.${target} must be an object`);
        continue;
      }
      if (entry.file !== targetFileForTarget(target)) {
        errors.push(`targets.${target}.file must be "${targetFileForTarget(target)}"`);
      }
      if (entry.packageFileName !== packageFileNameForTarget(target)) {
        errors.push(
          `targets.${target}.packageFileName must be "${packageFileNameForTarget(target)}"`,
        );
      }
      if (!isSha256Hex(entry.sha256)) {
        errors.push(`targets.${target}.sha256 must be a 64-char lowercase hex SHA-256`);
      }
      if (!Number.isSafeInteger(entry.size) || entry.size <= 0) {
        errors.push(`targets.${target}.size must be a positive integer`);
      }
    }
  }
  if (errors.length > 0) {
    throw new SidecarLockError(`${label}: ${errors.join("; ")}`);
  }
  return data;
}

export function parseSidecarLock(text, label = "sidecar.lock.json") {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new SidecarLockError(
      `${label}: cannot parse JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return validateSidecarLock(parsed, label);
}

export function readSidecarLock(lockPath) {
  let text;
  try {
    text = NodeFS.readFileSync(lockPath, "utf8");
  } catch (error) {
    throw new SidecarLockError(
      `Cannot read ${lockPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return parseSidecarLock(text, lockPath);
}

export function buildSidecarLockFromManifest(manifest, { label = "manifest.json" } = {}) {
  if (!isRecord(manifest)) {
    throw new SidecarLockError(`${label}: expected a JSON object.`);
  }
  if (manifest.schemaVersion !== 1) {
    throw new SidecarLockError(`${label}: schemaVersion must be 1.`);
  }
  if (typeof manifest.version !== "string" || !SEMVER_RE.test(manifest.version)) {
    throw new SidecarLockError(`${label}: version must be a SemVer string.`);
  }
  if (!isSha256Hex(manifest.sourceHash)) {
    throw new SidecarLockError(`${label}: sourceHash must be a 64-char lowercase hex SHA-256.`);
  }
  if (!isRecord(manifest.targets)) {
    throw new SidecarLockError(`${label}: targets must be an object.`);
  }
  const targets = {};
  for (const target of SIDECAR_TARGETS) {
    const sourceTarget = manifest.targets[target];
    if (!isRecord(sourceTarget)) {
      throw new SidecarLockError(`${label}: missing target "${target}".`);
    }
    if (!isSha256Hex(sourceTarget.sha256)) {
      throw new SidecarLockError(
        `${label}: targets.${target}.sha256 must be a 64-char hex SHA-256.`,
      );
    }
    if (!Number.isSafeInteger(sourceTarget.size) || sourceTarget.size <= 0) {
      throw new SidecarLockError(`${label}: targets.${target}.size must be a positive integer.`);
    }
    targets[target] = {
      file: targetFileForTarget(target),
      packageFileName: packageFileNameForTarget(target),
      sha256: sourceTarget.sha256,
      size: sourceTarget.size,
    };
  }
  const lock = {
    schemaVersion: 1,
    version: manifest.version,
    sourceHash: manifest.sourceHash,
    packageName: SIDECAR_PACKAGE_NAME,
    gitlabProjectPath: SIDECAR_GITLAB_PROJECT_PATH,
    githubReleaseTag: githubReleaseTagForVersion(manifest.version),
    targets,
  };
  return validateSidecarLock(lock, label);
}

export function serializeSidecarLock(lock) {
  validateSidecarLock(lock);
  return `${JSON.stringify(lock, null, 2)}\n`;
}

export function hashFileSha256(filePath) {
  const hash = NodeCrypto.createHash("sha256");
  hash.update(NodeFS.readFileSync(filePath));
  return hash.digest("hex");
}

export function hashBufferSha256(bytes) {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

export function inspectSidecarBinary(filePath, targetLock) {
  let stats;
  try {
    stats = NodeFS.statSync(filePath);
  } catch {
    return { exists: false, isFile: false, size: 0, sha256: undefined, ok: false };
  }
  if (!stats.isFile()) {
    return { exists: true, isFile: false, size: stats.size, sha256: undefined, ok: false };
  }
  const sha256 = hashFileSha256(filePath);
  const sizeOk = stats.size === targetLock.size;
  const shaOk = sha256 === targetLock.sha256;
  return {
    exists: true,
    isFile: true,
    size: stats.size,
    sha256,
    ok: sizeOk && shaOk,
    sizeOk,
    shaOk,
  };
}

export const resolveSidecarDestination = (binDir, targetLock) =>
  NodePath.join(binDir, ...targetLock.file.split("/"));
