#!/usr/bin/env node
// Ensures one SAP ADE sidecar target binary is available from the workspace, local cache,
// GitLab GPR, GitHub Release, or a local takt-core checkout, verified against sidecar.lock.json.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import {
  DEFAULT_GITHUB_API_URL,
  DEFAULT_GITLAB_API_URL,
  SIDECAR_TARGETS,
  SidecarLockError,
  hashBufferSha256,
  hashFileSha256,
  inspectSidecarBinary,
  readSidecarLock,
  resolveGithubRepo,
  resolveSidecarDestination,
} from "./sidecar-lock.mjs";

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const DOWNLOAD_TIMEOUT_MS = 120_000;
const BUILD_TIMEOUT_MS = 15 * 60_000;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const SENSITIVE_HEADERS = new Set(["authorization", "private-token", "job-token"]);

const SOURCES = new Set(["auto", "cache", "gpr", "github-release", "local-build"]);

const HELP_TEXT = `Ensure one SAP ADE sidecar binary (verified against sidecar.lock.json).

Usage:
  node scripts/sap-ade/ensure-sidecar.mjs [options]

Options:
  --target <p>-<a>              Target triple (default: host ${NodeProcess.platform}-${NodeProcess.arch}).
  --source <name>               auto (default) | cache | gpr | github-release | local-build.
  --core-dir <dir>              Local takt-core checkout for --source local-build.
  --cache-dir <dir>             Override the sidecar cache base directory.
  --out-dir <dir>               Override packages/sap-ade-core/bin.
  --lock <path>                 Override packages/sap-ade-core/sidecar.lock.json.
  --gitlab-api-url <url>        GitLab API base URL.
  --github-repo <owner/repo>    GitHub repository for --source github-release.
  --github-api-url <url>        GitHub API base URL.
  --verify-hash                 Force full SHA-256 verification, bypassing the stat cache.
  --json                        Print a machine-readable JSON report.
  --help, -h                    Show this help.

Sources:
  auto            Existing valid binary, then cache, then GitLab GPR.
  cache           Existing valid binary or local cache only (no network/build).
  gpr             Download the target binary from GitLab GPR with SHA-256 verification.
  github-release  Download the target asset from GitHub Release with SHA-256 verification.
  local-build     Build the host target via takt-core/scripts/build-sidecar.mjs, or use
                  SAP_ADE_SIDECAR_PATH; verifies --version but not the CI SHA-256.`;

export class UsageError extends Error {}

export class EnsureSidecarError extends Error {}

export function parseEnsureArgs(argv = []) {
  const options = {
    help: false,
    json: false,
    verifyHash: false,
    target: undefined,
    source: "auto",
    coreDir: undefined,
    cacheDir: undefined,
    outDir: undefined,
    lockPath: undefined,
    gitlabApiUrl: undefined,
    githubRepo: undefined,
    githubApiUrl: undefined,
  };
  const valueFlags = new Map([
    ["--target", "target"],
    ["--source", "source"],
    ["--core-dir", "coreDir"],
    ["--cache-dir", "cacheDir"],
    ["--out-dir", "outDir"],
    ["--lock", "lockPath"],
    ["--gitlab-api-url", "gitlabApiUrl"],
    ["--github-repo", "githubRepo"],
    ["--github-api-url", "githubApiUrl"],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      options.help = true;
      continue;
    }
    if (token === "--json") {
      options.json = true;
      continue;
    }
    if (token === "--verify-hash") {
      options.verifyHash = true;
      continue;
    }
    if (!token.startsWith("-")) {
      throw new UsageError(`Unexpected positional argument "${token}".`);
    }
    const equalsIndex = token.indexOf("=");
    const flag = equalsIndex === -1 ? token : token.slice(0, equalsIndex);
    const key = valueFlags.get(flag);
    if (key === undefined) {
      throw new UsageError(`Unknown option "${token}".`);
    }
    let value;
    if (equalsIndex === -1) {
      value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new UsageError(`${flag} requires a value.`);
      }
      index += 1;
    } else {
      value = token.slice(equalsIndex + 1);
      if (value.length === 0) {
        throw new UsageError(`${flag} requires a non-empty value.`);
      }
    }
    options[key] = value;
  }

  if (options.target !== undefined && !/^[a-z0-9]+-[a-z0-9]+$/i.test(options.target)) {
    throw new UsageError(`Invalid --target "${options.target}". Expected <platform>-<arch>.`);
  }
  if (!SOURCES.has(options.source)) {
    throw new UsageError(
      `Invalid --source "${options.source}". Expected auto, cache, gpr, github-release, or local-build.`,
    );
  }
  return options;
}

const spawn = (command, args, options = {}) =>
  NodeChildProcess.spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });

export function resolveDefaultCacheDir(env = NodeProcess.env, homeDir = NodeOS.homedir()) {
  const ciProjectDir = env.CI_PROJECT_DIR?.trim();
  if (ciProjectDir) {
    return NodePath.join(ciProjectDir, ".ci-cache", "sidecar");
  }
  return NodePath.join(homeDir, ".cache", "takt", "sidecar");
}

export function resolveCoreDirCandidates({
  repoRoot = REPO_ROOT,
  explicitCoreDir,
  env = NodeProcess.env,
} = {}) {
  const raw = [
    explicitCoreDir,
    env.SAP_ADE_CORE_SOURCE,
    NodePath.join(repoRoot, "..", "sap-ade-core"),
    NodePath.join(repoRoot, "..", "takt-core"),
    NodePath.join(repoRoot, "..", "..", "sap-ade-core"),
    NodePath.join(repoRoot, "..", "..", "takt-core"),
    NodePath.join(repoRoot, "..", "..", "..", "sap-ade-core"),
    NodePath.join(repoRoot, "..", "..", "..", "takt-core"),
  ];
  const seen = new Set();
  const candidates = [];
  for (const candidate of raw) {
    if (typeof candidate !== "string" || candidate.trim().length === 0) continue;
    const resolved = NodePath.resolve(candidate.trim());
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    candidates.push(resolved);
  }
  return candidates;
}

export function resolveCoreDir(options = {}) {
  for (const candidate of resolveCoreDirCandidates(options)) {
    if (NodeFS.existsSync(NodePath.join(candidate, "scripts", "build-sidecar.mjs"))) {
      return candidate;
    }
  }
  return undefined;
}

const tail = (text, limit = 3000) => {
  const value = text ?? "";
  return value.length > limit ? value.slice(-limit) : value;
};

const renameAtomic = (tmpPath, destinationPath) => {
  try {
    NodeFS.renameSync(tmpPath, destinationPath);
  } catch (error) {
    if (NodeProcess.platform === "win32" && NodeFS.existsSync(destinationPath)) {
      NodeFS.rmSync(destinationPath, { force: true });
      NodeFS.renameSync(tmpPath, destinationPath);
      return;
    }
    throw error;
  }
};

const tempSiblingPath = (destinationPath) =>
  NodePath.join(
    NodePath.dirname(destinationPath),
    `.${NodePath.basename(destinationPath)}.${NodeProcess.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`,
  );

const writeBytesAtomic = (destinationPath, bytes, mode = 0o755) => {
  NodeFS.mkdirSync(NodePath.dirname(destinationPath), { recursive: true });
  const tmpPath = tempSiblingPath(destinationPath);
  let renamed = false;
  try {
    NodeFS.writeFileSync(tmpPath, bytes, { mode });
    if (NodeProcess.platform !== "win32") NodeFS.chmodSync(tmpPath, mode);
    renameAtomic(tmpPath, destinationPath);
    renamed = true;
  } finally {
    if (!renamed) NodeFS.rmSync(tmpPath, { force: true });
  }
};

const copyFileAtomic = (sourcePath, destinationPath, mode = 0o755) => {
  NodeFS.mkdirSync(NodePath.dirname(destinationPath), { recursive: true });
  const tmpPath = tempSiblingPath(destinationPath);
  let renamed = false;
  try {
    NodeFS.copyFileSync(sourcePath, tmpPath);
    if (NodeProcess.platform !== "win32") NodeFS.chmodSync(tmpPath, mode);
    renameAtomic(tmpPath, destinationPath);
    renamed = true;
  } finally {
    if (!renamed) NodeFS.rmSync(tmpPath, { force: true });
  }
};

const ensureExecutable = (filePath) => {
  if (NodeProcess.platform !== "win32") {
    NodeFS.chmodSync(filePath, 0o755);
  }
};

const sameOrigin = (left, right) => {
  try {
    return new URL(left).origin === new URL(right).origin;
  } catch {
    return false;
  }
};

async function fetchWithSafeRedirects(
  url,
  { headers = {}, label, timeoutMs = DOWNLOAD_TIMEOUT_MS, maxRedirects = 5 },
) {
  let currentUrl = url;
  let currentHeaders = { ...headers };
  for (let redirectCount = 0; ; redirectCount += 1) {
    let response;
    try {
      response = await fetch(currentUrl, {
        headers: currentHeaders,
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      throw new EnsureSidecarError(
        `Network request failed for ${label}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (!REDIRECT_STATUSES.has(response.status)) {
      if (!response.ok) {
        throw new EnsureSidecarError(
          `Download failed for ${label}: HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""}`,
        );
      }
      return response;
    }
    const location = response.headers.get("location");
    if (!location) {
      throw new EnsureSidecarError(
        `Download failed for ${label}: HTTP ${response.status} redirect without Location header.`,
      );
    }
    if (redirectCount >= maxRedirects) {
      throw new EnsureSidecarError(`Download failed for ${label}: too many redirects.`);
    }
    const nextUrl = new URL(location, currentUrl).href;
    if (!sameOrigin(currentUrl, nextUrl)) {
      currentHeaders = Object.fromEntries(
        Object.entries(currentHeaders).filter(([key]) => !SENSITIVE_HEADERS.has(key.toLowerCase())),
      );
    }
    try {
      await response.body?.cancel();
    } catch {
      // Redirect response body is irrelevant.
    }
    currentUrl = nextUrl;
  }
}

async function fetchBytes(url, headers, label) {
  const response = await fetchWithSafeRedirects(url, { headers, label });
  try {
    return Buffer.from(await response.arrayBuffer());
  } catch (error) {
    throw new EnsureSidecarError(
      `Could not read download body for ${label}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
}

const verifyBytesAgainstLock = (bytes, targetLock, sourceLabel) => {
  if (bytes.length !== targetLock.size) {
    throw new EnsureSidecarError(
      `${sourceLabel}: size mismatch for ${targetLock.packageFileName}: expected ${targetLock.size}, got ${bytes.length}`,
    );
  }
  const sha256 = hashBufferSha256(bytes);
  if (sha256 !== targetLock.sha256) {
    throw new EnsureSidecarError(
      `${sourceLabel}: SHA-256 mismatch for ${targetLock.packageFileName}: expected ${targetLock.sha256}, got ${sha256}`,
    );
  }
  return sha256;
};

const publishVerifiedBytes = (bytes, destinationPath, targetLock, sourceLabel) => {
  verifyBytesAgainstLock(bytes, targetLock, sourceLabel);
  writeBytesAtomic(destinationPath, bytes);
  return { sha256: targetLock.sha256, size: targetLock.size };
};

const publishVerifiedCacheFile = (cachePath, destinationPath, targetLock) => {
  let stats;
  try {
    stats = NodeFS.statSync(cachePath);
  } catch {
    throw new EnsureSidecarError(`Cached sidecar is missing: ${cachePath}`);
  }
  if (!stats.isFile()) {
    throw new EnsureSidecarError(`Cached sidecar is not a regular file: ${cachePath}`);
  }
  if (stats.size !== targetLock.size) {
    throw new EnsureSidecarError(
      `Cached sidecar size mismatch at ${cachePath}: expected ${targetLock.size}, got ${stats.size}`,
    );
  }
  const sha256 = hashFileSha256(cachePath);
  if (sha256 !== targetLock.sha256) {
    throw new EnsureSidecarError(
      `Cached sidecar SHA-256 mismatch at ${cachePath}: expected ${targetLock.sha256}, got ${sha256}`,
    );
  }
  copyFileAtomic(cachePath, destinationPath);
  ensureExecutable(destinationPath);
  return { sha256, size: stats.size };
};

const writeCacheFile = (cachePath, bytes) => {
  try {
    writeBytesAtomic(cachePath, bytes, 0o755);
  } catch {
    // Cache population is best-effort; the verified workspace binary is already in place.
  }
};

export function resolveVerificationStampPath(cacheDir, target, destinationPath) {
  const binPathHash = hashBufferSha256(
    Buffer.from(NodePath.resolve(destinationPath), "utf8"),
  ).slice(0, 16);
  return NodePath.join(cacheDir, "stamps", `${target}-${binPathHash}.json`);
}

export function readVerificationStamp(stampPath) {
  try {
    const raw = NodeFS.readFileSync(stampPath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    return parsed;
  } catch {
    return undefined;
  }
}

export function isVerificationStampValid(stamp, expected) {
  if (!stamp || typeof stamp !== "object") return false;
  return (
    typeof stamp.binPath === "string" &&
    typeof stamp.size === "number" &&
    typeof stamp.mtimeMs === "number" &&
    typeof stamp.expectedSha256 === "string" &&
    typeof stamp.lockVersion === "string" &&
    stamp.binPath === expected.binPath &&
    stamp.size === expected.size &&
    stamp.mtimeMs === expected.mtimeMs &&
    stamp.expectedSha256 === expected.expectedSha256 &&
    stamp.lockVersion === expected.lockVersion
  );
}

export function writeVerificationStamp(stampPath, destinationPath, targetLock, lockVersion) {
  try {
    const stats = NodeFS.statSync(destinationPath);
    if (!stats.isFile()) return;
    const payload = {
      binPath: NodePath.resolve(destinationPath),
      size: stats.size,
      mtimeMs: stats.mtimeMs,
      expectedSha256: targetLock.sha256,
      lockVersion,
    };
    writeBytesAtomic(stampPath, Buffer.from(`${JSON.stringify(payload)}\n`, "utf8"), 0o644);
  } catch {
    // Stamp population is best-effort; next run falls back to full SHA-256 verification.
  }
}

function inspectExistingWithStatCache(
  destinationPath,
  targetLock,
  { stampPath, lockVersion, verifyHash },
) {
  let stats;
  try {
    stats = NodeFS.statSync(destinationPath);
  } catch {
    return { exists: false, isFile: false, ok: false, statCacheHit: false };
  }
  if (!stats.isFile()) {
    return { exists: true, isFile: false, ok: false, statCacheHit: false, stats };
  }
  if (!verifyHash && stats.size === targetLock.size) {
    const stamp = readVerificationStamp(stampPath);
    if (
      isVerificationStampValid(stamp, {
        binPath: NodePath.resolve(destinationPath),
        size: stats.size,
        mtimeMs: stats.mtimeMs,
        expectedSha256: targetLock.sha256,
        lockVersion,
      })
    ) {
      return { exists: true, isFile: true, ok: true, statCacheHit: true, stats };
    }
  }
  const inspected = inspectSidecarBinary(destinationPath, targetLock);
  if (inspected.exists && inspected.ok) {
    writeVerificationStamp(stampPath, destinationPath, targetLock, lockVersion);
  }
  return { ...inspected, statCacheHit: false, stats };
}

export function resolveGitlabAuth(env = NodeProcess.env, gitlabApiUrl = DEFAULT_GITLAB_API_URL) {
  if (env.CI === "true" && env.CI_JOB_TOKEN?.trim()) {
    return { headerName: "JOB-TOKEN", token: env.CI_JOB_TOKEN.trim() };
  }
  if (env.GITLAB_TOKEN?.trim()) {
    return { headerName: "PRIVATE-TOKEN", token: env.GITLAB_TOKEN.trim() };
  }
  let host = "gl.sdvor.com";
  try {
    host = new URL(gitlabApiUrl).hostname;
  } catch {
    // Keep the default host when the API URL is malformed; fetch will report the invalid URL.
  }
  const result = spawn("glab", ["config", "get", "token", "--host", host]);
  if (!result.error && result.status === 0 && result.stdout?.trim()) {
    return { headerName: "PRIVATE-TOKEN", token: result.stdout.trim() };
  }
  throw new EnsureSidecarError(
    `GitLab token is required to download from GitLab GPR. Set GITLAB_TOKEN, use CI_JOB_TOKEN in CI, or log in with "glab auth login --host ${host}".`,
  );
}

export function resolveGithubToken(env = NodeProcess.env) {
  if (env.GH_TOKEN?.trim()) return env.GH_TOKEN.trim();
  if (env.GITHUB_TOKEN?.trim()) return env.GITHUB_TOKEN.trim();
  const result = spawn("gh", ["auth", "token"]);
  if (!result.error && result.status === 0 && result.stdout?.trim()) {
    return result.stdout.trim();
  }
  return undefined;
}

async function downloadFromGpr({ lock, targetLock, gitlabApiUrl, env }) {
  const auth = resolveGitlabAuth(env, gitlabApiUrl);
  const baseUrl = gitlabApiUrl.replace(/\/+$/, "");
  const url = `${baseUrl}/projects/${encodeURIComponent(lock.gitlabProjectPath)}/packages/generic/${encodeURIComponent(lock.packageName)}/${encodeURIComponent(lock.version)}/${encodeURIComponent(targetLock.packageFileName)}`;
  const bytes = await fetchBytes(
    url,
    { [auth.headerName]: auth.token, Accept: "application/octet-stream" },
    `GitLab GPR ${lock.packageName}/${lock.version}/${targetLock.packageFileName}`,
  );
  return { bytes, url };
}

async function downloadFromGithubRelease({ lock, targetLock, githubRepo, githubApiUrl, env }) {
  const token = resolveGithubToken(env);
  const apiBase = githubApiUrl.replace(/\/+$/, "");
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "takt-sap-ade-ensure-sidecar",
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
  const tag = lock.githubReleaseTag;
  const releaseUrl = `${apiBase}/repos/${githubRepo}/releases/tags/${encodeURIComponent(tag)}`;
  const response = await fetchWithSafeRedirects(releaseUrl, {
    headers,
    label: `GitHub release ${tag} (${githubRepo})`,
  });
  let release;
  try {
    release = await response.json();
  } catch (error) {
    throw new EnsureSidecarError(
      `Invalid GitHub release response for ${tag}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const assets = Array.isArray(release?.assets) ? release.assets : [];
  const asset = assets.find((entry) => entry && entry.name === targetLock.packageFileName);
  if (!asset) {
    const available = assets
      .map((entry) => entry?.name)
      .filter((name) => typeof name === "string")
      .join(", ");
    throw new EnsureSidecarError(
      `GitHub release ${tag} has no asset "${targetLock.packageFileName}"${available ? ` (available: ${available})` : ""}.`,
    );
  }
  const assetUrl =
    typeof asset.url === "string" && asset.url.length > 0
      ? asset.url
      : `${apiBase}/repos/${githubRepo}/releases/assets/${asset.id}`;
  const bytes = await fetchBytes(
    assetUrl,
    { ...headers, Accept: "application/octet-stream" },
    `GitHub release ${tag}/${targetLock.packageFileName}`,
  );
  return { bytes, assetUrl, tag, repo: githubRepo };
}

const runVersionCheck = (binaryPath, env) => {
  const result = NodeChildProcess.spawnSync(binaryPath, ["--version"], {
    encoding: "utf8",
    timeout: 30_000,
    env,
  });
  if (result.error) {
    throw new EnsureSidecarError(
      `Local sidecar failed to execute (${binaryPath}): ${result.error.message}`,
      { cause: result.error },
    );
  }
  if (result.status !== 0) {
    const detail = tail(`${result.stderr ?? ""}\n${result.stdout ?? ""}`.trim());
    throw new EnsureSidecarError(
      `Local sidecar --version exited with code ${result.status}: ${detail || "no output"}`,
    );
  }
  const output = (result.stdout ?? "").trim();
  if (output.length === 0) {
    throw new EnsureSidecarError(`Local sidecar --version produced no output: ${binaryPath}`);
  }
  return { version: output.split(/\r?\n/)[0], output };
};

async function runLocalBuild({ target, outDir, destinationPath, coreDirOption, env, json, io }) {
  const hostTarget = `${NodeProcess.platform}-${NodeProcess.arch}`;
  if (target !== hostTarget) {
    throw new EnsureSidecarError(
      `--source local-build can only build the host target "${hostTarget}" (requested "${target}").`,
    );
  }

  const overridePath = env.SAP_ADE_SIDECAR_PATH?.trim();
  if (overridePath) {
    const resolvedOverride = NodePath.resolve(overridePath);
    const overrideStats = (() => {
      try {
        return NodeFS.statSync(resolvedOverride);
      } catch {
        throw new EnsureSidecarError(`SAP_ADE_SIDECAR_PATH does not exist: ${resolvedOverride}`);
      }
    })();
    if (!overrideStats.isFile() || overrideStats.size === 0) {
      throw new EnsureSidecarError(
        `SAP_ADE_SIDECAR_PATH must point to a non-empty regular file: ${resolvedOverride}`,
      );
    }
    if (resolvedOverride === NodePath.resolve(destinationPath)) {
      ensureExecutable(destinationPath);
    } else {
      copyFileAtomic(resolvedOverride, destinationPath);
    }
    const versionCheck = runVersionCheck(destinationPath, env);
    const stats = NodeFS.statSync(destinationPath);
    return {
      source: "local-build",
      verifiedLock: false,
      override: "SAP_ADE_SIDECAR_PATH",
      path: destinationPath,
      sha256: hashFileSha256(destinationPath),
      size: stats.size,
      version: versionCheck.version,
      versionOutput: versionCheck.output,
    };
  }

  const coreDir = resolveCoreDir({ explicitCoreDir: coreDirOption, env });
  if (coreDir === undefined) {
    const searched = resolveCoreDirCandidates({ explicitCoreDir: coreDirOption, env });
    throw new EnsureSidecarError(
      `Could not find takt-core scripts/build-sidecar.mjs for --source local-build. Pass --core-dir <takt-core> or set SAP_ADE_CORE_SOURCE. Searched: ${searched.join(", ")}`,
    );
  }
  const buildScript = NodePath.join(coreDir, "scripts", "build-sidecar.mjs");
  NodeFS.mkdirSync(outDir, { recursive: true });
  if (!json) {
    io.stderr.write(`Building SAP ADE sidecar ${target} locally with ${buildScript}...\n`);
  }
  const result = spawn(
    NodeProcess.execPath,
    [buildScript, "--target", target, "--out-dir", outDir],
    {
      cwd: coreDir,
      env,
      timeout: BUILD_TIMEOUT_MS,
    },
  );
  if (result.error) {
    throw new EnsureSidecarError(`Local sidecar build failed to start: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new EnsureSidecarError(
      `Local sidecar build exited with code ${result.status}: ${tail(`${result.stderr ?? ""}\n${result.stdout ?? ""}`.trim()) || "no output"}`,
    );
  }
  if (!NodeFS.existsSync(destinationPath)) {
    throw new EnsureSidecarError(
      `Local sidecar build succeeded but did not create ${destinationPath}.`,
    );
  }
  ensureExecutable(destinationPath);
  const versionCheck = runVersionCheck(destinationPath, env);
  const stats = NodeFS.statSync(destinationPath);
  if (!stats.isFile() || stats.size === 0) {
    throw new EnsureSidecarError(
      `Local sidecar build produced an invalid binary at ${destinationPath}.`,
    );
  }
  return {
    source: "local-build",
    verifiedLock: false,
    coreDir,
    path: destinationPath,
    sha256: hashFileSha256(destinationPath),
    size: stats.size,
    version: versionCheck.version,
    versionOutput: versionCheck.output,
  };
}

const buildLockMismatchHints = ({ target, lock, env, coreDirOption }) => {
  const hints = [];
  const coreDir = resolveCoreDir({ explicitCoreDir: coreDirOption, env });
  if (coreDir !== undefined) {
    hints.push(
      `Local core checkout found at ${coreDir}; build the host sidecar with: node scripts/sap-ade/ensure-sidecar.mjs --target ${target} --source local-build --core-dir ${coreDir}`,
    );
  }
  hints.push(
    `If the asset is not published yet, try --source local-build (host target) or --source github-release (takt-core-sidecar-v${lock.version}).`,
  );
  return hints;
};

async function executeEnsure(context) {
  const {
    options,
    lock,
    lockPath,
    target,
    targetLock,
    destinationPath,
    cachePath,
    stampPath,
    env,
    outDir,
  } = context;
  const { source } = options;

  const existing = inspectExistingWithStatCache(destinationPath, targetLock, {
    stampPath,
    lockVersion: lock.version,
    verifyHash: options.verifyHash,
  });
  if (existing.exists && !existing.isFile) {
    throw new EnsureSidecarError(
      `Destination exists but is not a regular file: ${destinationPath}`,
    );
  }
  const existingValid = existing.exists && existing.ok;
  if (existingValid && (!existing.stats || (existing.stats.mode & 0o111) === 0)) {
    ensureExecutable(destinationPath);
  }

  const makeReport = ({ source: usedSource, verifiedLock, sha256, size, ...extra }) => ({
    ok: true,
    target,
    version: lock.version,
    source: usedSource,
    path: destinationPath,
    sha256,
    size,
    verifiedLock,
    lock: lockPath,
    cachePath,
    ...extra,
  });

  if (source === "auto" || source === "cache") {
    if (existingValid) {
      return makeReport({
        source: "existing",
        verifiedLock: true,
        statCacheHit: existing.statCacheHit,
        sha256: targetLock.sha256,
        size: targetLock.size,
      });
    }
    let cacheError;
    if (NodeFS.existsSync(cachePath)) {
      try {
        const published = publishVerifiedCacheFile(cachePath, destinationPath, targetLock);
        writeVerificationStamp(stampPath, destinationPath, targetLock, lock.version);
        return makeReport({
          source: "cache",
          verifiedLock: true,
          sha256: published.sha256,
          size: published.size,
        });
      } catch (error) {
        cacheError = error;
        if (source === "cache") throw error;
      }
    }
    if (source === "cache") {
      throw new EnsureSidecarError(
        `No cached sidecar for ${target} v${lock.version}. Expected a verified file at ${cachePath}${cacheError ? ` (${cacheError.message})` : ""}. Run with --source gpr or --source local-build.`,
      );
    }
  }

  if (source === "auto" || source === "gpr") {
    try {
      const gitlabApiUrl =
        options.gitlabApiUrl?.trim() ||
        env.SAP_ADE_GITLAB_API_URL?.trim() ||
        DEFAULT_GITLAB_API_URL;
      const { bytes } = await downloadFromGpr({ lock, targetLock, gitlabApiUrl, env });
      const published = publishVerifiedBytes(bytes, destinationPath, targetLock, "GitLab GPR");
      writeCacheFile(cachePath, bytes);
      writeVerificationStamp(stampPath, destinationPath, targetLock, lock.version);
      return makeReport({
        source: "gpr",
        verifiedLock: true,
        sha256: published.sha256,
        size: published.size,
        downloadedFrom: "gitlab-gpr",
      });
    } catch (error) {
      if (source === "gpr") throw error;
      const message = error instanceof Error ? error.message : String(error);
      const hints = buildLockMismatchHints({
        target,
        lock,
        env,
        coreDirOption: options.coreDir,
      });
      throw new EnsureSidecarError(
        `Could not obtain SAP ADE sidecar ${target} v${lock.version}: ${message}\n${hints.join("\n")}`,
        { cause: error },
      );
    }
  }

  if (source === "github-release") {
    const githubApiUrl =
      options.githubApiUrl?.trim() || env.GITHUB_API_URL?.trim() || DEFAULT_GITHUB_API_URL;
    const githubRepo = resolveGithubRepo({ githubRepo: options.githubRepo, env });
    const { bytes } = await downloadFromGithubRelease({
      lock,
      targetLock,
      githubRepo,
      githubApiUrl,
      env,
    });
    const published = publishVerifiedBytes(bytes, destinationPath, targetLock, "GitHub Release");
    writeCacheFile(cachePath, bytes);
    writeVerificationStamp(stampPath, destinationPath, targetLock, lock.version);
    return makeReport({
      source: "github-release",
      verifiedLock: true,
      sha256: published.sha256,
      size: published.size,
      downloadedFrom: `${githubRepo}/${lock.githubReleaseTag}`,
    });
  }

  if (source === "local-build") {
    const localResult = await runLocalBuild({
      target,
      outDir,
      destinationPath,
      coreDirOption: options.coreDir,
      env,
      json: options.json,
      io: context.io,
    });
    return makeReport({ ...localResult, cachePath: undefined });
  }

  throw new UsageError(`Unsupported --source "${source}".`);
}

export async function main(
  argv = NodeProcess.argv.slice(2),
  env = NodeProcess.env,
  io = { stdout: NodeProcess.stdout, stderr: NodeProcess.stderr },
) {
  const startedAt = Date.now();
  const wantsJson = argv.includes("--json");
  let options;
  try {
    options = parseEnsureArgs(argv);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`${message}\n`);
    if (wantsJson) {
      io.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    }
    return error instanceof UsageError ? 2 : 1;
  }
  if (options.help) {
    io.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  try {
    const lockPath = options.lockPath
      ? NodePath.resolve(options.lockPath)
      : NodePath.join(REPO_ROOT, "packages", "sap-ade-core", "sidecar.lock.json");
    let lock;
    try {
      lock = readSidecarLock(lockPath);
    } catch (error) {
      if (error instanceof SidecarLockError) {
        throw new EnsureSidecarError(error.message, { cause: error });
      }
      throw error;
    }
    const target = options.target ?? `${NodeProcess.platform}-${NodeProcess.arch}`;
    const targetLock = lock.targets[target];
    if (!targetLock) {
      throw new EnsureSidecarError(
        `Unsupported sidecar target "${target}". sidecar.lock.json v${lock.version} supports: ${SIDECAR_TARGETS.join(", ")}.`,
      );
    }
    const outDir = options.outDir
      ? NodePath.resolve(options.outDir)
      : NodePath.join(REPO_ROOT, "packages", "sap-ade-core", "bin");
    const cacheDir = options.cacheDir
      ? NodePath.resolve(options.cacheDir)
      : resolveDefaultCacheDir(env);
    const destinationPath = resolveSidecarDestination(outDir, targetLock);
    const cachePath = NodePath.join(
      cacheDir,
      lock.version,
      `${targetLock.sha256.slice(0, 12)}-${NodePath.basename(targetLock.file)}`,
    );
    const stampPath = resolveVerificationStampPath(cacheDir, target, destinationPath);
    const report = await executeEnsure({
      options,
      lock,
      lockPath,
      target,
      targetLock,
      outDir,
      destinationPath,
      cachePath,
      stampPath,
      env,
      io,
    });
    const finalReport = { ...report, elapsedMs: Date.now() - startedAt };
    if (options.json) {
      io.stdout.write(`${JSON.stringify(finalReport, null, 2)}\n`);
    } else {
      const verification = finalReport.verifiedLock
        ? "lock verified"
        : "local build (lock SHA skipped)";
      io.stdout.write(
        `SAP ADE sidecar ${target} v${lock.version}: ${finalReport.source} (${verification}) -> ${finalReport.path} [${finalReport.size} bytes, ${finalReport.elapsedMs}ms]\n`,
      );
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr.write(`${message}\n`);
    if (options.json) {
      io.stdout.write(`${JSON.stringify({ ok: false, error: message }, null, 2)}\n`);
    }
    return error instanceof UsageError ? 2 : 1;
  }
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  NodeProcess.exit(await main());
}
