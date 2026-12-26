// Shared zero-dependency helpers for the SAP ADE sidecar lockfile and binary metadata.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as RC from "./lib/releaseCommon.mjs";

const [FS, Path] = [NodeFS, NodePath];
export const { DEFAULT_GITHUB_API_URL, DEFAULT_GITLAB_API_URL } = RC;
export const { hashBufferSha256, hashFileSha256, isSha256Hex } = RC;
export const SIDECAR_TARGETS = ["darwin-arm64", "linux-x64", "win32-x64"];
export const SIDECAR_PACKAGE_NAME = "takt-core-sidecar";
export const SIDECAR_GITLAB_PROJECT_PATH = "agents/sap-ade/takt-core";
export const SIDECAR_GITHUB_REPO = RC.DEFAULT_GITHUB_REPO;
export const SIDECAR_LOCK_RELATIVE_PATH = "packages/sap-ade-core/sidecar.lock.json";
export class SidecarLockError extends Error {}

const must = (c, m) => RC.failIf(c, m, SidecarLockError);
export const resolveGithubRepo = ({ githubRepo, env = {} } = {}) =>
  githubRepo?.trim() ||
  env.TAKT_GITHUB_REPO?.trim() ||
  env.GITHUB_REPOSITORY?.trim() ||
  SIDECAR_GITHUB_REPO;
export const sidecarBinaryName = (t) =>
  t.startsWith("win32-") ? "sap-ade-sidecar.exe" : "sap-ade-sidecar";
export const packageFileNameForTarget = (t) =>
  `sap-ade-sidecar-${t}${t.startsWith("win32-") ? ".exe" : ""}`;
export const targetFileForTarget = (t) => `${t}/${sidecarBinaryName(t)}`;
export const githubReleaseTagForVersion = (v) => `takt-core-sidecar-v${v}`;
export const resolveSidecarDestination = (binDir, tl) => Path.join(binDir, ...tl.file.split("/"));

export function validateSidecarLock(d, label = "sidecar.lock.json") {
  must(!RC.isRecord(d), `${label}: expected a JSON object.`);
  const errs = [];
  const chk = (bad, msg) => bad && errs.push(msg);
  const badVer = typeof d.version !== "string" || !RC.FULL_SEMVER_RE.test(d.version);
  chk(d.schemaVersion !== 1, `schemaVersion must be 1 (got ${JSON.stringify(d.schemaVersion)})`);
  chk(badVer, "version must be SemVer");
  chk(!RC.isSha256Hex(d.sourceHash), "sourceHash must be 64-char hex SHA-256");
  chk(d.packageName !== SIDECAR_PACKAGE_NAME, `packageName must be "${SIDECAR_PACKAGE_NAME}"`);
  chk(d.gitlabProjectPath !== SIDECAR_GITLAB_PROJECT_PATH, "gitlabProjectPath mismatch");
  const badTag =
    typeof d.githubReleaseTag !== "string" ||
    (!badVer && d.githubReleaseTag !== githubReleaseTagForVersion(d.version));
  chk(badTag, "githubReleaseTag must equal takt-core-sidecar-v<version>");
  if (!RC.isRecord(d.targets)) errs.push("targets must be an object");
  else {
    chk(
      Object.keys(d.targets).sort().join(",") !== [...SIDECAR_TARGETS].sort().join(","),
      `targets must be ${SIDECAR_TARGETS.join(", ")}`,
    );
    for (const t of SIDECAR_TARGETS) {
      const e = d.targets[t];
      if (!RC.isRecord(e)) {
        errs.push(`targets.${t} must be an object`);
        continue;
      }
      chk(e.file !== targetFileForTarget(t), `targets.${t}.file mismatch`);
      chk(
        e.packageFileName !== packageFileNameForTarget(t),
        `targets.${t}.packageFileName mismatch`,
      );
      chk(!RC.isSha256Hex(e.sha256), `targets.${t}.sha256 must be SHA-256`);
      chk(
        !Number.isSafeInteger(e.size) || e.size <= 0,
        `targets.${t}.size must be positive integer`,
      );
    }
  }
  must(errs.length > 0, `${label}: ${errs.join("; ")}`);
  return d;
}

export function parseSidecarLock(text, label = "sidecar.lock.json") {
  try {
    return validateSidecarLock(JSON.parse(text), label);
  } catch (e) {
    if (e instanceof SidecarLockError) throw e;
    throw new SidecarLockError(`${label}: cannot parse JSON: ${RC.errMsg(e)}`);
  }
}

export function readSidecarLock(lockPath) {
  try {
    return parseSidecarLock(FS.readFileSync(lockPath, "utf8"), lockPath);
  } catch (e) {
    if (e instanceof SidecarLockError) throw e;
    throw new SidecarLockError(`Cannot read ${lockPath}: ${RC.errMsg(e)}`);
  }
}

export function buildSidecarLockFromManifest(m, { label = "manifest.json" } = {}) {
  must(
    !RC.isRecord(m) || m.schemaVersion !== 1 || !RC.isRecord(m.targets),
    `${label}: invalid manifest.`,
  );
  must(
    typeof m.version !== "string" || !RC.FULL_SEMVER_RE.test(m.version),
    `${label}: version invalid.`,
  );
  must(!RC.isSha256Hex(m.sourceHash), `${label}: sourceHash must be SHA-256.`);
  const targets = {};
  for (const t of SIDECAR_TARGETS) {
    const s = m.targets[t];
    must(!RC.isRecord(s), `${label}: missing target "${t}".`);
    must(
      !RC.isSha256Hex(s.sha256) || !Number.isSafeInteger(s.size) || s.size <= 0,
      `${label}: targets.${t} invalid.`,
    );
    targets[t] = {
      file: targetFileForTarget(t),
      packageFileName: packageFileNameForTarget(t),
      sha256: s.sha256,
      size: s.size,
    };
  }
  const head = {
    schemaVersion: 1,
    version: m.version,
    sourceHash: m.sourceHash,
    packageName: SIDECAR_PACKAGE_NAME,
  };
  const lock = {
    ...head,
    gitlabProjectPath: SIDECAR_GITLAB_PROJECT_PATH,
    githubReleaseTag: githubReleaseTagForVersion(m.version),
    targets,
  };
  return validateSidecarLock(lock, label);
}

export const serializeSidecarLock = (lock) =>
  `${JSON.stringify(validateSidecarLock(lock), null, 2)}\n`;

export function inspectSidecarBinary(filePath, tl) {
  let st;
  try {
    st = FS.statSync(filePath);
  } catch {
    return { exists: false, isFile: false, size: 0, sha256: undefined, ok: false };
  }
  if (!st.isFile())
    return { exists: true, isFile: false, size: st.size, sha256: undefined, ok: false };
  const sha256 = RC.hashFileSha256(filePath);
  const [sizeOk, shaOk] = [st.size === tl.size, sha256 === tl.sha256];
  return { exists: true, isFile: true, size: st.size, sha256, ok: sizeOk && shaOk, sizeOk, shaOk };
}
