#!/usr/bin/env node
// Syncs TypeScript contract declarations (src/contracts/*.d.{ts,mts}), the takt-abap-coding
// SSOT skills bundle, and sidecar.lock.json from takt-core into packages/sap-ade-core.
// Sidecar binaries are never copied into Git; use ensure-sidecar.mjs to materialize them.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { resolveGitlabAuth } from "./ensure-sidecar.mjs";
import {
  DEFAULT_GITLAB_API_URL,
  SIDECAR_GITLAB_PROJECT_PATH,
  SIDECAR_PACKAGE_NAME,
  SIDECAR_TARGETS,
  SidecarLockError,
  buildSidecarLockFromManifest,
  hashBufferSha256,
  parseSidecarLock,
  readSidecarLock,
  resolveGithubRepo,
  serializeSidecarLock,
} from "./sidecar-lock.mjs";
import {
  readTaktAbapCodingBundleFromSkillsBundleDir,
  serializeTaktAbapCodingBundle,
} from "./skillsBundle.mjs";

const repoRoot = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const defaultDestinationRoot = NodePath.join(repoRoot, "packages", "sap-ade-core");
const defaultSyncSkillsScriptPath = NodePath.join(
  repoRoot,
  "packages",
  "sap-ade-t3-adapter",
  "scripts",
  "sync-skills.mjs",
);
const defaultGeneratedSkillPaths = [
  NodePath.join(
    repoRoot,
    "packages",
    "sap-ade-t3-adapter",
    "src",
    "taktWorktreeSkill.generated.ts",
  ),
  NodePath.join(
    repoRoot,
    "packages",
    "sap-ade-t3-adapter",
    "src",
    "taktAbapCodingSkill.generated.ts",
  ),
];
const DOWNLOAD_TIMEOUT_MS = 120_000;

export class UsageError extends Error {}
class SyncCoreError extends Error {}

const HELP_TEXT = `Sync SAP ADE contracts, skills bundle, and sidecar.lock.json from takt-core.

Usage:
  node scripts/sap-ade/sync-core.mjs [options]

Options:
  --source <dir>                  Local takt-core checkout (or SAP_ADE_CORE_SOURCE).
  --dest <dir>                    Destination package directory (default: packages/sap-ade-core).
  --check                         Report drift without writing files.
  --skills-only                   Sync only skills/takt-abap-coding.bundle.json.
  --core-version <X.Y.Z>          Fetch sidecar manifest.json from GitLab GPR for this version.
  --publish-github-sidecar        Download 3 binaries + manifest + SHA256SUMS from GPR, verify
                                  against sidecar.lock.json, and upload to the GitHub prerelease
                                  takt-core-sidecar-v<version> (idempotent --clobber).
  --github-repo <owner/repo>      GitHub repository for --publish-github-sidecar.
  --gitlab-api-url <url>          GitLab API base URL.
  --help, -h                      Show this help.`;

const parseArgs = (argv) => {
  const config = {
    help: false,
    checkOnly: false,
    skillsOnly: false,
    publishGithubSidecar: false,
    explicitSource: undefined,
    coreVersion: undefined,
    destinationRoot: undefined,
    githubRepo: undefined,
    gitlabApiUrl: undefined,
  };
  const valueFlags = new Map([
    ["--source", "explicitSource"],
    ["--dest", "destinationRoot"],
    ["--core-version", "coreVersion"],
    ["--github-repo", "githubRepo"],
    ["--gitlab-api-url", "gitlabApiUrl"],
  ]);
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      config.help = true;
      continue;
    }
    if (token === "--check") {
      config.checkOnly = true;
      continue;
    }
    if (token === "--skills-only") {
      config.skillsOnly = true;
      continue;
    }
    if (token === "--publish-github-sidecar") {
      config.publishGithubSidecar = true;
      continue;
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
    config[key] = value;
  }
  if (config.checkOnly && config.publishGithubSidecar) {
    throw new UsageError("--publish-github-sidecar cannot be combined with --check.");
  }
  if (config.destinationRoot !== undefined) {
    config.destinationRoot = NodePath.resolve(config.destinationRoot);
  }
  return config;
};

const sourceCandidates = [
  NodePath.join(repoRoot, "..", "takt-core"),
  NodePath.join(repoRoot, "..", "..", "takt-core"),
  NodePath.join(repoRoot, "..", "..", "..", "takt-core"),
  NodePath.join(repoRoot, "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "..", "..", "sap-ade-core"),
  NodePath.join(repoRoot, "..", "takt-orca-plugin"),
  NodePath.join(repoRoot, "..", "..", "takt-orca-plugin"),
  NodePath.join(repoRoot, "..", "..", "..", "takt-orca-plugin"),
  NodePath.join(repoRoot, "..", "orca-sap-ade"),
  NodePath.join(repoRoot, "..", "..", "orca-sap-ade"),
  NodePath.join(repoRoot, "..", "..", "..", "orca-sap-ade"),
];

const candidateList = (config, env = NodeProcess.env) => {
  const raw = config.explicitSource
    ? [config.explicitSource]
    : [env.SAP_ADE_CORE_SOURCE, ...sourceCandidates];
  const seen = new Set();
  const out = [];
  for (const candidate of raw) {
    if (typeof candidate !== "string" || candidate.trim().length === 0) continue;
    const resolved = NodePath.resolve(candidate.trim());
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
  }
  return out;
};

const hasContractTypes = (dir) =>
  NodeFS.existsSync(NodePath.join(dir, "src", "ports.d.ts")) ||
  NodeFS.existsSync(NodePath.join(dir, "src", "index.d.mts"));

const pathExistsOrSymlink = (targetPath) => {
  try {
    NodeFS.lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
};

const findSkillsBundleInCandidate = (candidate) => {
  const resolved = NodePath.resolve(candidate);
  const probes = [
    NodePath.join(resolved, "sidecar", "internal", "agentmcp", "skillsbundle"),
    ...(hasContractTypes(resolved) || NodePath.basename(resolved) === "sap-ade-core"
      ? [NodePath.join(resolved, "..", "..", "sidecar", "internal", "agentmcp", "skillsbundle")]
      : []),
    resolved,
  ];
  for (const probe of probes) {
    if (probe === resolved) {
      if (pathExistsOrSymlink(NodePath.join(probe, "skills-manifest.json"))) {
        return probe;
      }
    } else if (pathExistsOrSymlink(probe)) {
      return probe;
    }
  }
  return undefined;
};

const resolveSkillsBundleForSkillsOnly = (config, env) => {
  for (const candidate of candidateList(config, env)) {
    const found = findSkillsBundleInCandidate(candidate);
    if (found !== undefined) {
      return found;
    }
  }
  throw new SyncCoreError(
    "Could not find sidecar/internal/agentmcp/skillsbundle (or skills-manifest.json). Pass --source <takt-core|skillsbundle> or set SAP_ADE_CORE_SOURCE.",
  );
};

const resolveSourcePackage = (config, env) => {
  for (const candidate of candidateList(config, env)) {
    const resolved = NodePath.resolve(candidate);
    if (hasContractTypes(resolved)) {
      return resolved;
    }
    const nested = NodePath.join(resolved, "packages", "sap-ade-core");
    if (hasContractTypes(nested)) {
      return nested;
    }
  }
  throw new SyncCoreError(
    "Could not find sap-ade-core/src/ports.d.ts. Pass --source <sap-ade-core> or set SAP_ADE_CORE_SOURCE.",
  );
};

const listFiles = (directory) => {
  if (!NodeFS.existsSync(directory)) return [];
  const files = [];
  const walk = (current) => {
    for (const entry of NodeFS.readdirSync(current, { withFileTypes: true })) {
      const fullPath = NodePath.join(current, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        files.push(NodePath.relative(directory, fullPath));
      }
    }
  };
  walk(directory);
  return files.sort();
};

const isDeclarationFile = (fileName) => fileName.endsWith(".d.ts") || fileName.endsWith(".d.mts");

const listTopLevelDeclarations = (directory) => {
  if (!NodeFS.existsSync(directory)) return [];
  return NodeFS.readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && isDeclarationFile(entry.name))
    .map((entry) => entry.name)
    .sort();
};

const normalizeDeclarationForCompare = (text) =>
  text
    .replace(/'/g, '"')
    .replace(/;/g, "")
    .replace(/,(\s*[})])/g, "$1")
    .replace(/\s*([(){},:=|&<>])\s*/g, "$1")
    .replace(/([:=])\|/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

const changedFiles = [];
const removedFiles = [];

const syncContracts = ({ sourceSrcDirectory, contractsDirectory, checkOnly }) => {
  const files = listTopLevelDeclarations(sourceSrcDirectory);
  if (!checkOnly) {
    NodeFS.mkdirSync(contractsDirectory, { recursive: true });
  }
  let wroteContracts = false;
  for (const fileName of files) {
    const sourceFile = NodePath.join(sourceSrcDirectory, fileName);
    const destinationFile = NodePath.join(contractsDirectory, fileName);
    const sourceText = NodeFS.readFileSync(sourceFile, "utf8");
    let currentText;
    try {
      currentText = NodeFS.readFileSync(destinationFile, "utf8");
    } catch {
      currentText = undefined;
    }
    const equal =
      currentText !== undefined &&
      normalizeDeclarationForCompare(currentText) === normalizeDeclarationForCompare(sourceText);
    if (!equal) {
      changedFiles.push(`src/contracts/${fileName}`);
      if (!checkOnly) {
        NodeFS.writeFileSync(destinationFile, sourceText, "utf8");
        wroteContracts = true;
      }
    }
  }
  for (const relative of listFiles(contractsDirectory)) {
    if (files.includes(relative)) continue;
    removedFiles.push(`src/contracts/${relative}`);
    if (!checkOnly) NodeFS.rmSync(NodePath.join(contractsDirectory, relative), { force: true });
  }
  if (wroteContracts) {
    const vpBinary = NodePath.join(
      repoRoot,
      "node_modules",
      ".bin",
      NodeProcess.platform === "win32" ? "vp.cmd" : "vp",
    );
    if (NodeFS.existsSync(vpBinary)) {
      NodeChildProcess.spawnSync(vpBinary, ["fmt", contractsDirectory], { stdio: "ignore" });
    }
  }
};

const cleanLegacyVendor = ({ legacyVendorDirectory, checkOnly }) => {
  if (!NodeFS.existsSync(legacyVendorDirectory)) return;
  const staleFiles = listFiles(legacyVendorDirectory);
  if (staleFiles.length === 0) {
    removedFiles.push("vendor/");
  } else {
    for (const relative of staleFiles) {
      removedFiles.push(`vendor/${relative}`);
    }
  }
  if (!checkOnly) {
    NodeFS.rmSync(legacyVendorDirectory, { recursive: true, force: true });
  }
};

const syncSkillsBundle = ({
  skillsBundleDir,
  skillsBundleDestination,
  legacySkillsBundlePath,
  checkOnly,
}) => {
  let bundle;
  try {
    bundle = readTaktAbapCodingBundleFromSkillsBundleDir(skillsBundleDir);
  } catch (error) {
    throw new SyncCoreError(
      `Invalid SAP ADE skills bundle at ${skillsBundleDir}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }

  const expectedText = serializeTaktAbapCodingBundle(bundle);
  let currentText;
  try {
    currentText = NodeFS.readFileSync(skillsBundleDestination, "utf8");
  } catch {
    currentText = undefined;
  }

  if (currentText !== expectedText) {
    changedFiles.push("skills/takt-abap-coding.bundle.json");
    if (!checkOnly) {
      NodeFS.mkdirSync(NodePath.dirname(skillsBundleDestination), { recursive: true });
      NodeFS.writeFileSync(skillsBundleDestination, expectedText, "utf8");
    }
  }

  if (pathExistsOrSymlink(legacySkillsBundlePath)) {
    removedFiles.push("skills/abap-coding.bundle.json");
    if (!checkOnly) {
      NodeFS.rmSync(legacySkillsBundlePath, { force: true });
    }
  }
};

const readTextOrUndefined = (filePath) => {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return undefined;
  }
};

export const syncGeneratedSkills = ({
  checkOnly = false,
  scriptPath = defaultSyncSkillsScriptPath,
  cwd = repoRoot,
  generatedPaths = defaultGeneratedSkillPaths,
} = {}) => {
  if (!NodeFS.existsSync(scriptPath)) {
    return { ran: false, ok: true, status: 0, changed: [], stdout: "", stderr: "" };
  }
  const before = new Map(
    generatedPaths.map((filePath) => [filePath, readTextOrUndefined(filePath)]),
  );
  const args = [scriptPath, ...(checkOnly ? ["--check"] : [])];
  const result = NodeChildProcess.spawnSync(NodeProcess.execPath, args, {
    cwd,
    encoding: "utf8",
  });
  if (result.error) {
    return {
      ran: true,
      ok: false,
      status: 1,
      changed: [],
      stdout: "",
      stderr: result.error.message,
    };
  }
  const stdout = (result.stdout ?? "").trim();
  const stderr = (result.stderr ?? "").trim();
  const ok = result.status === 0;
  const changed = [];
  if (checkOnly && !ok) {
    for (const filePath of generatedPaths) {
      const baseName = NodePath.basename(filePath);
      if (stderr.includes(baseName) || stdout.includes(baseName)) {
        changed.push(NodePath.relative(cwd, filePath).split(NodePath.sep).join("/"));
      }
    }
    if (changed.length === 0) {
      changed.push("packages/sap-ade-t3-adapter/src/taktAbapCodingSkill.generated.ts");
    }
  } else if (!checkOnly && ok) {
    for (const filePath of generatedPaths) {
      if (readTextOrUndefined(filePath) !== before.get(filePath)) {
        changed.push(NodePath.relative(cwd, filePath).split(NodePath.sep).join("/"));
      }
    }
  }
  return {
    ran: true,
    ok,
    status: result.status ?? 1,
    changed,
    stdout,
    stderr,
  };
};

const findManifestInSource = (sourcePackage, sourceRepo, config) => {
  const candidates = [
    NodePath.join(sourcePackage, "bin", "manifest.json"),
    NodePath.join(sourceRepo, "bin", "manifest.json"),
    NodePath.join(NodePath.dirname(sourcePackage), "bin", "manifest.json"),
    ...(config.explicitSource
      ? [NodePath.join(NodePath.resolve(config.explicitSource), "bin", "manifest.json")]
      : []),
  ];
  const seen = new Set();
  for (const candidate of candidates) {
    const resolved = NodePath.resolve(candidate);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (NodeFS.existsSync(resolved)) return resolved;
  }
  return undefined;
};

const fetchGprFileBytes = async ({ version, fileName, gitlabApiUrl, env }) => {
  const auth = resolveGitlabAuth(env, gitlabApiUrl);
  const baseUrl = gitlabApiUrl.replace(/\/+$/, "");
  const url = `${baseUrl}/projects/${encodeURIComponent(SIDECAR_GITLAB_PROJECT_PATH)}/packages/generic/${encodeURIComponent(SIDECAR_PACKAGE_NAME)}/${encodeURIComponent(version)}/${encodeURIComponent(fileName)}`;
  let response;
  try {
    response = await fetch(url, {
      headers: { [auth.headerName]: auth.token },
      redirect: "follow",
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(
      `Network request failed for GitLab GPR ${SIDECAR_PACKAGE_NAME}/${version}/${fileName}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  if (!response.ok) {
    throw new Error(
      `Download failed for GitLab GPR ${SIDECAR_PACKAGE_NAME}/${version}/${fileName}: HTTP ${response.status}`,
    );
  }
  return Buffer.from(await response.arrayBuffer());
};

const loadSidecarManifest = async ({ config, sourcePackage, sourceRepo, env, gitlabApiUrl }) => {
  if (config.coreVersion !== undefined) {
    const bytes = await fetchGprFileBytes({
      version: config.coreVersion,
      fileName: "manifest.json",
      gitlabApiUrl,
      env,
    });
    try {
      return JSON.parse(bytes.toString("utf8"));
    } catch (error) {
      throw new SidecarLockError(
        `Invalid manifest.json from GitLab GPR ${SIDECAR_PACKAGE_NAME}/${config.coreVersion}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  const manifestPath = findManifestInSource(sourcePackage, sourceRepo, config);
  if (manifestPath === undefined) {
    throw new SidecarLockError(
      "Could not find takt-core/bin/manifest.json for sidecar.lock.json. Pass --core-version <X.Y.Z> to fetch it from GitLab GPR or provide a takt-core checkout with bin/manifest.json.",
    );
  }
  try {
    return JSON.parse(NodeFS.readFileSync(manifestPath, "utf8"));
  } catch (error) {
    throw new SidecarLockError(
      `Cannot parse ${manifestPath}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
};

const syncSidecarLock = ({ manifest, lockDestination, checkOnly }) => {
  const expectedLock = buildSidecarLockFromManifest(manifest);
  const expectedText = serializeSidecarLock(expectedLock);
  let currentText;
  try {
    currentText = NodeFS.readFileSync(lockDestination, "utf8");
  } catch {
    currentText = undefined;
  }
  if (currentText !== undefined) {
    try {
      parseSidecarLock(currentText, lockDestination);
    } catch (error) {
      if (error instanceof SidecarLockError) {
        NodeProcess.stderr.write(`Existing sidecar lock issue: ${error.message}\n`);
      }
    }
  }
  if (currentText !== expectedText) {
    changedFiles.push("sidecar.lock.json");
    if (!checkOnly) {
      NodeFS.mkdirSync(NodePath.dirname(lockDestination), { recursive: true });
      NodeFS.writeFileSync(lockDestination, expectedText, "utf8");
    }
  }
  return expectedLock;
};

export function buildGithubSidecarReleaseCommands({ tag, repo, releaseExists, files }) {
  const commands = [];
  if (!releaseExists) {
    commands.push([
      "release",
      "create",
      tag,
      "--repo",
      repo,
      "--prerelease",
      "--title",
      tag,
      "--notes",
      `takt-core sidecar binaries (${tag}).`,
    ]);
  }
  commands.push(["release", "upload", tag, ...files, "--repo", repo, "--clobber"]);
  return commands;
}

const runGh = (args, env) => {
  const result = NodeChildProcess.spawnSync("gh", args, {
    cwd: repoRoot,
    encoding: "utf8",
    env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) {
    throw new Error(`Failed to execute gh: ${result.error.message}`, { cause: result.error });
  }
  return result;
};

export const publishGithubSidecar = async ({
  lock,
  env = NodeProcess.env,
  gitlabApiUrl = DEFAULT_GITLAB_API_URL,
  githubRepo,
  log = (line) => NodeProcess.stdout.write(`${line}\n`),
}) => {
  const repo = resolveGithubRepo({ githubRepo, env });
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sidecar-publish-"));
  try {
    const uploadedFiles = [];
    for (const target of SIDECAR_TARGETS) {
      const targetLock = lock.targets[target];
      if (!targetLock) {
        throw new Error(`sidecar.lock.json is missing target "${target}".`);
      }
      const bytes = await fetchGprFileBytes({
        version: lock.version,
        fileName: targetLock.packageFileName,
        gitlabApiUrl,
        env,
      });
      if (bytes.length !== targetLock.size) {
        throw new Error(
          `GPR size mismatch for ${targetLock.packageFileName}: expected ${targetLock.size}, got ${bytes.length}`,
        );
      }
      const sha256 = hashBufferSha256(bytes);
      if (sha256 !== targetLock.sha256) {
        throw new Error(
          `GPR SHA-256 mismatch for ${targetLock.packageFileName}: expected ${targetLock.sha256}, got ${sha256}`,
        );
      }
      const filePath = NodePath.join(tempDir, targetLock.packageFileName);
      NodeFS.writeFileSync(filePath, bytes, { mode: 0o755 });
      uploadedFiles.push(filePath);
      log(
        `Verified GPR asset ${targetLock.packageFileName} (${bytes.length} bytes, sha256 ${sha256.slice(0, 12)}...).`,
      );
    }
    for (const extraName of ["manifest.json", "SHA256SUMS.txt"]) {
      const bytes = await fetchGprFileBytes({
        version: lock.version,
        fileName: extraName,
        gitlabApiUrl,
        env,
      });
      const filePath = NodePath.join(tempDir, extraName);
      NodeFS.writeFileSync(filePath, bytes, "utf8");
      uploadedFiles.push(filePath);
    }

    const tag = lock.githubReleaseTag;
    const view = runGh(["release", "view", tag, "--repo", repo, "--json", "assets"], env);
    const releaseExists = view.status === 0;
    const commands = buildGithubSidecarReleaseCommands({
      tag,
      repo,
      releaseExists,
      files: uploadedFiles,
    });
    for (const args of commands) {
      const result = runGh(args, env);
      if (result.status !== 0) {
        throw new Error(
          `gh ${args.slice(0, 3).join(" ")} failed (${result.status}): ${(result.stderr || result.stdout || "").trim()}`,
        );
      }
    }
    log(
      `Published ${uploadedFiles.length} asset(s) to GitHub prerelease ${repo}@${tag}${releaseExists ? " (reused existing release)" : " (created release)"}.`,
    );
    return {
      ok: true,
      repo,
      tag,
      releaseExists,
      assets: uploadedFiles.map((filePath) => NodePath.basename(filePath)),
    };
  } finally {
    NodeFS.rmSync(tempDir, { recursive: true, force: true });
  }
};

async function main(
  argv = NodeProcess.argv.slice(2),
  env = NodeProcess.env,
  io = { stdout: NodeProcess.stdout, stderr: NodeProcess.stderr },
) {
  changedFiles.length = 0;
  removedFiles.length = 0;
  let config;
  try {
    config = parseArgs(argv);
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 2;
  }
  if (config.help) {
    io.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  const destinationRoot = config.destinationRoot ?? defaultDestinationRoot;
  const contractsDirectory = NodePath.join(destinationRoot, "src", "contracts");
  const skillsBundleDestination = NodePath.join(
    destinationRoot,
    "skills",
    "takt-abap-coding.bundle.json",
  );
  const legacySkillsBundlePath = NodePath.join(
    destinationRoot,
    "skills",
    "abap-coding.bundle.json",
  );
  const lockDestination = NodePath.join(destinationRoot, "sidecar.lock.json");
  const legacyVendorDirectory = NodePath.join(destinationRoot, "vendor");
  const gitlabApiUrl =
    config.gitlabApiUrl?.trim() || env.SAP_ADE_GITLAB_API_URL?.trim() || DEFAULT_GITLAB_API_URL;

  let syncSourceLabel = "";
  let expectedLock;
  let syncedSkillsBundle = false;

  try {
    if (config.skillsOnly) {
      const skillsBundleDir = resolveSkillsBundleForSkillsOnly(config, env);
      syncSourceLabel = skillsBundleDir;
      syncSkillsBundle({
        skillsBundleDir,
        skillsBundleDestination,
        legacySkillsBundlePath,
        checkOnly: config.checkOnly,
      });
      syncedSkillsBundle = true;
    } else {
      const sourcePackage = resolveSourcePackage(config, env);
      const sourceRepo = NodePath.resolve(sourcePackage, "..", "..");
      const sourceSrcDirectory = NodePath.join(sourcePackage, "src");
      syncSourceLabel = sourcePackage;

      syncContracts({
        sourceSrcDirectory,
        contractsDirectory,
        checkOnly: config.checkOnly,
      });
      cleanLegacyVendor({
        legacyVendorDirectory,
        checkOnly: config.checkOnly,
      });

      const skillsSearchBases = [
        sourcePackage,
        sourceRepo,
        ...(config.explicitSource ? [config.explicitSource] : []),
      ];
      let skillsBundleDir;
      for (const base of skillsSearchBases) {
        const found = findSkillsBundleInCandidate(base);
        if (found !== undefined) {
          skillsBundleDir = found;
          break;
        }
      }
      if (skillsBundleDir !== undefined) {
        syncSkillsBundle({
          skillsBundleDir,
          skillsBundleDestination,
          legacySkillsBundlePath,
          checkOnly: config.checkOnly,
        });
        syncedSkillsBundle = true;
      }

      const manifest = await loadSidecarManifest({
        config,
        sourcePackage,
        sourceRepo,
        env,
        gitlabApiUrl,
      });
      expectedLock = syncSidecarLock({
        manifest,
        lockDestination,
        checkOnly: config.checkOnly,
      });
    }
  } catch (error) {
    io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }

  const isDefaultDestination =
    NodePath.resolve(destinationRoot) === NodePath.resolve(defaultDestinationRoot);
  if (syncedSkillsBundle && isDefaultDestination) {
    const skillsResult = syncGeneratedSkills({ checkOnly: config.checkOnly });
    if (skillsResult.ran) {
      if (!skillsResult.ok && (!config.checkOnly || skillsResult.changed.length === 0)) {
        io.stderr.write(
          `${skillsResult.stderr || skillsResult.stdout || "sync-skills.mjs failed."}\n`,
        );
        return 1;
      }
      for (const file of skillsResult.changed) {
        changedFiles.push(file);
      }
    }
  }

  const drift = changedFiles.length > 0 || removedFiles.length > 0;

  if (config.checkOnly) {
    if (drift) {
      io.stderr.write(
        `SAP ADE core is out of sync: ${changedFiles.length} changed, ${removedFiles.length} removed.\n`,
      );
      for (const file of [...changedFiles, ...removedFiles]) {
        io.stderr.write(`  ${file}\n`);
      }
      return 1;
    }
    io.stdout.write(
      config.skillsOnly
        ? "SAP ADE skills bundle (takt-abap-coding.bundle.json) is in sync.\n"
        : "SAP ADE core (TS contracts, skills bundle, and sidecar lock) is in sync.\n",
    );
    return 0;
  }

  io.stdout.write(
    `Synced ${changedFiles.length} changed and ${removedFiles.length} removed files from ${syncSourceLabel}.\n`,
  );

  if (config.publishGithubSidecar) {
    try {
      const lock = expectedLock ?? readSidecarLock(lockDestination);
      await publishGithubSidecar({
        lock,
        env,
        gitlabApiUrl,
        githubRepo: config.githubRepo,
        log: (line) => io.stdout.write(`${line}\n`),
      });
    } catch (error) {
      io.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      return 1;
    }
  }
  return 0;
}

export async function runSyncCore(argv, { env = {} } = {}) {
  let stdout = "";
  let stderr = "";
  const status = await main(
    argv,
    { ...NodeProcess.env, ...env },
    {
      stdout: {
        write(chunk) {
          stdout += String(chunk);
          return true;
        },
      },
      stderr: {
        write(chunk) {
          stderr += String(chunk);
          return true;
        },
      },
    },
  );
  return { status, stdout, stderr };
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  NodeProcess.exit(await main());
}
