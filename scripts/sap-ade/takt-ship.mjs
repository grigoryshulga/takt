#!/usr/bin/env node
// Orchestrates end-to-end Takt releases across the private takt-core repo (GitLab)
// and the takt app repo (GitLab + public GitHub mirror) without exposing Go sources.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

import { DEFAULT_GITHUB_REPO } from "./publish-gitlab-updates.mjs";
import {
  checkReleaseNotesHygiene,
  formatReleaseTag,
  parseUpstreamBaseVersion,
} from "./release.mjs";
import { SIDECAR_TARGETS } from "./sidecar-lock.mjs";

const DEFAULT_TAKT_DIR = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const RELEASE_WORKFLOW_FILE = "sap-ade-release.yml";
const CORE_RELEASE_SCRIPT = NodePath.join("scripts", "release-sidecar.mjs");
const SYNC_SKILLS_SCRIPT = NodePath.join(
  "packages",
  "sap-ade-t3-adapter",
  "scripts",
  "sync-skills.mjs",
);
const SIDECAR_MANIFEST_CANDIDATES = [
  NodePath.join("dist", "sidecar", "manifest.json"),
  NodePath.join("build", "sidecar", "manifest.json"),
  NodePath.join("bin", "manifest.json"),
];

export class UsageError extends Error {}

const HELP_TEXT = `End-to-end Takt release orchestrator across takt-core (private) and takt.

Usage:
  node scripts/sap-ade/takt-ship.mjs --version <X.Y.Z> [options]

Options:
  --version <X.Y.Z>       Clean SemVer version for takt release (required).
  --core-version <X.Y.Z>  Clean SemVer version for takt-core sidecar release (optional).
  --upstream <X.Y.Z>      Upstream T3 Code base version (default: from .gitlab-ci.yml).
  --core-dir <dir>        Local takt-core checkout (default: $TAKT_CORE_DIR / $SAP_ADE_CORE_SOURCE / ../takt-core).
  --takt-dir <dir>        Local takt checkout (default: current repository root).
  --notes-file <path>     Path to release notes Markdown file (checked for hygiene/leaks).
  --skip-core             Skip takt-core sidecar release step.
  --skip-wait             Skip waiting for GitHub Actions (${RELEASE_WORKFLOW_FILE}).
  --dry-run               Print deterministic step plan without mutating repos or remotes.
  --yes, -y               Confirm mutating steps (required unless --dry-run).
  --help, -h              Show this help.`;

function normalizeSemver(value, flagName) {
  const cleaned = String(value ?? "")
    .trim()
    .replace(/^v/, "");
  if (!SEMVER_PATTERN.test(cleaned)) {
    throw new UsageError(
      `Invalid ${flagName} "${value}". Expected clean SemVer X.Y.Z (e.g. 1.4.2).`,
    );
  }
  return cleaned;
}

export function resolveDefaultCoreDir(taktDir, env = NodeProcess.env) {
  const fromEnv = env.TAKT_CORE_DIR?.trim() || env.SAP_ADE_CORE_SOURCE?.trim();
  if (fromEnv) return NodePath.resolve(fromEnv);
  return NodePath.resolve(taktDir, "..", "takt-core");
}

export function parseArgs(argv, env = NodeProcess.env) {
  const config = {
    help: false,
    dryRun: false,
    yes: false,
    skipCore: false,
    skipWait: false,
    version: undefined,
    coreVersion: undefined,
    upstream: undefined,
    coreDir: undefined,
    taktDir: DEFAULT_TAKT_DIR,
    notesFile: undefined,
    githubRepo: env.SAP_ADE_GITHUB_REPO?.trim() || DEFAULT_GITHUB_REPO,
  };

  const valueFlags = new Map([
    ["--version", "version"],
    ["--core-version", "coreVersion"],
    ["--upstream", "upstream"],
    ["--core-dir", "coreDir"],
    ["--takt-dir", "taktDir"],
    ["--notes-file", "notesFile"],
    ["--github-repo", "githubRepo"],
  ]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === "--help" || token === "-h") {
      config.help = true;
      continue;
    }
    if (token === "--dry-run") {
      config.dryRun = true;
      continue;
    }
    if (token === "--yes" || token === "-y") {
      config.yes = true;
      continue;
    }
    if (token === "--skip-core") {
      config.skipCore = true;
      continue;
    }
    if (token === "--skip-wait") {
      config.skipWait = true;
      continue;
    }

    const equalsIndex = token.indexOf("=");
    const flag = equalsIndex === -1 ? token : token.slice(0, equalsIndex);
    const key = valueFlags.get(flag);
    if (key === undefined) {
      throw new UsageError(`Unknown option "${token}". Run with --help for usage.`);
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

  if (config.help) {
    return config;
  }

  if (config.version === undefined) {
    throw new UsageError("--version <X.Y.Z> is required. Run with --help for usage.");
  }
  config.version = normalizeSemver(config.version, "--version");
  if (config.coreVersion !== undefined) {
    config.coreVersion = normalizeSemver(config.coreVersion, "--core-version");
  }
  if (config.upstream !== undefined) {
    config.upstream = normalizeSemver(config.upstream, "--upstream");
  }
  config.taktDir = NodePath.resolve(config.taktDir);
  config.coreDir =
    config.coreDir !== undefined
      ? NodePath.resolve(config.coreDir)
      : resolveDefaultCoreDir(config.taktDir, env);
  if (config.notesFile !== undefined) {
    config.notesFile = NodePath.resolve(config.notesFile);
  }

  return config;
}

export function inspectCoreSidecarArtifacts(coreDir, { existsSync = NodeFS.existsSync } = {}) {
  const manifestRel = SIDECAR_MANIFEST_CANDIDATES.find((candidate) =>
    existsSync(NodePath.join(coreDir, candidate)),
  );
  if (!manifestRel) {
    return {
      found: false,
      manifestPath: undefined,
      missingFiles: [...SIDECAR_MANIFEST_CANDIDATES],
    };
  }
  const artifactDir = NodePath.dirname(NodePath.join(coreDir, manifestRel));
  const missingFiles = [];
  for (const target of SIDECAR_TARGETS) {
    const fileName =
      target === "win32-x64" ? `sap-ade-sidecar-${target}.exe` : `sap-ade-sidecar-${target}`;
    const nested = NodePath.join(
      artifactDir,
      target,
      target === "win32-x64" ? "sap-ade-sidecar.exe" : "sap-ade-sidecar",
    );
    const flat = NodePath.join(artifactDir, fileName);
    if (!existsSync(flat) && !existsSync(nested)) {
      missingFiles.push(fileName);
    }
  }
  return {
    found: missingFiles.length === 0,
    manifestPath: NodePath.join(coreDir, manifestRel),
    missingFiles,
  };
}

export function buildShipPlan(config, { existsSync = NodeFS.existsSync } = {}) {
  const upstream = config.upstream ?? parseUpstreamBaseVersion(config.taktDir);
  const tag = formatReleaseTag(config.version, upstream);
  const coreDirExists = existsSync(config.coreDir);
  const hasReleaseScript = existsSync(NodePath.join(config.coreDir, CORE_RELEASE_SCRIPT));
  const coreArtifacts =
    config.coreVersion && !config.skipCore && !hasReleaseScript
      ? inspectCoreSidecarArtifacts(config.coreDir, { existsSync })
      : undefined;

  const steps = [];

  if (config.skipCore) {
    steps.push({
      id: "core-release",
      label: "Release takt-core sidecar",
      action: "skip",
      cwd: config.coreDir,
      skipReason: "--skip-core",
    });
  } else if (!config.coreVersion) {
    steps.push({
      id: "core-release",
      label: "Release takt-core sidecar",
      action: "skip",
      cwd: config.coreDir,
      skipReason: "no --core-version",
    });
  } else if (hasReleaseScript) {
    const args = [CORE_RELEASE_SCRIPT, "--version", config.coreVersion];
    if (config.yes) args.push("--yes");
    if (config.dryRun) args.push("--dry-run");
    steps.push({
      id: "core-release",
      label: `Release takt-core sidecar v${config.coreVersion}`,
      action: "exec",
      cwd: config.coreDir,
      cmd: "node",
      args,
    });
  } else {
    steps.push({
      id: "core-release",
      label: `Verify takt-core sidecar binaries & manifest for v${config.coreVersion}`,
      action: "verify-core-artifacts",
      cwd: config.coreDir,
      artifacts: coreArtifacts,
    });
  }

  const syncCoreArgs = ["scripts/sap-ade/sync-core.mjs"];
  if (coreDirExists) syncCoreArgs.push("--source", config.coreDir);
  if (config.coreVersion) syncCoreArgs.push("--core-version", config.coreVersion);
  if (config.dryRun) syncCoreArgs.push("--check");
  steps.push({
    id: "sync-core",
    label: "Sync takt-core contracts, skills bundle, and sidecar.lock.json",
    action: "exec",
    cwd: config.taktDir,
    cmd: "node",
    args: syncCoreArgs,
  });

  const syncSkillsArgs = [SYNC_SKILLS_SCRIPT];
  if (config.dryRun) syncSkillsArgs.push("--check");
  steps.push({
    id: "sync-skills",
    label: "Sync managed skills in @sap-ade/t3-adapter",
    action: "exec",
    cwd: config.taktDir,
    cmd: "node",
    args: syncSkillsArgs,
  });

  const shipArgs = [
    "scripts/sap-ade/release.mjs",
    "ship",
    "--version",
    config.version,
    "--upstream",
    upstream,
  ];
  if (config.notesFile) shipArgs.push("--notes", config.notesFile);
  if (config.yes) shipArgs.push("--yes");
  if (config.dryRun) shipArgs.push("--dry-run");
  steps.push({
    id: "release-ship",
    label: `Prepare notes, commit [ci skip], tag & push ${tag}`,
    action: "exec",
    cwd: config.taktDir,
    cmd: "node",
    args: shipArgs,
  });

  if (config.skipWait) {
    steps.push({
      id: "wait-github-release",
      label: `Wait for GitHub Actions ${RELEASE_WORKFLOW_FILE}`,
      action: "skip",
      cwd: config.taktDir,
      skipReason: "--skip-wait",
    });
  } else {
    steps.push({
      id: "wait-github-release",
      label: `Wait for GitHub Actions ${RELEASE_WORKFLOW_FILE} (${tag})`,
      action: "wait-github-workflow",
      cwd: config.taktDir,
      workflow: RELEASE_WORKFLOW_FILE,
      tag,
      githubRepo: config.githubRepo,
    });
  }

  const publishArgs = [
    "scripts/sap-ade/publish-gitlab-updates.mjs",
    "--from-github-release",
    tag,
    "--release-tag",
    tag,
    "--archive-version",
    tag,
  ];
  if (config.dryRun) publishArgs.push("--dry-run");
  steps.push({
    id: "sync-gitlab-updates",
    label: `Sync ${tag} from GitHub Release to GitLab GPR (LAN)`,
    action: "exec",
    cwd: config.taktDir,
    cmd: "node",
    args: publishArgs,
  });

  return {
    version: config.version,
    coreVersion: config.coreVersion,
    upstream,
    tag,
    taktDir: config.taktDir,
    coreDir: config.coreDir,
    notesFile: config.notesFile,
    steps,
  };
}

export function formatPlan(plan, { dryRun = false } = {}) {
  const prefix = dryRun ? "[dry-run] " : "";
  const lines = [
    `${prefix}Takt ship plan for ${plan.tag}:`,
    `  takt-dir:     ${plan.taktDir}`,
    `  core-dir:     ${plan.coreDir}`,
    `  core-version: ${plan.coreVersion ?? "(unchanged)"}`,
    `  notes-file:   ${plan.notesFile ?? "(auto-detect / generate)"}`,
    "",
  ];
  for (let index = 0; index < plan.steps.length; index += 1) {
    const step = plan.steps[index];
    const header = `[${index + 1}/${plan.steps.length}] ${step.label}`;
    if (step.action === "skip") {
      lines.push(`${prefix}${header} — skipped (${step.skipReason})`);
    } else if (step.action === "exec") {
      lines.push(`${prefix}${header}`);
      lines.push(`      cwd: ${step.cwd}`);
      lines.push(`      cmd: ${step.cmd} ${step.args.join(" ")}`);
    } else if (step.action === "verify-core-artifacts") {
      const status = step.artifacts?.found
        ? `ready (${step.artifacts.manifestPath})`
        : `missing: ${(step.artifacts?.missingFiles ?? []).join(", ")}`;
      lines.push(`${prefix}${header}`);
      lines.push(`      cwd: ${step.cwd}`);
      lines.push(`      status: ${status}`);
    } else if (step.action === "wait-github-workflow") {
      lines.push(`${prefix}${header}`);
      lines.push(`      repo: ${step.githubRepo}, workflow: ${step.workflow}, tag: ${step.tag}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function defaultGetGitStatus(cwd) {
  const result = NodeChildProcess.spawnSync("git", ["status", "--porcelain"], {
    cwd,
    encoding: "utf8",
  });
  if (result.error) {
    throw new Error(`Failed to run git status in ${cwd}: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new UsageError(
      `Directory is not a readable git repository (${cwd}): ${(result.stderr || "").trim()}`,
    );
  }
  return result.stdout.trim();
}

function defaultRunCommand(cmd, args, { cwd }) {
  const result = NodeChildProcess.spawnSync(cmd, args, {
    cwd,
    stdio: "inherit",
  });
  if (result.error) {
    throw new Error(`Failed to execute ${cmd}: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    throw new Error(`${cmd} ${args.join(" ")} exited with code ${result.status}.`);
  }
}

async function defaultWaitForGithubWorkflow({ githubRepo, workflow, tag }) {
  const maxAttempts = 60;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const view = NodeChildProcess.spawnSync(
      "gh",
      [
        "run",
        "list",
        "--repo",
        githubRepo,
        "--workflow",
        workflow,
        "--branch",
        tag,
        "--limit",
        "1",
        "--json",
        "databaseId,status,conclusion,url",
      ],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (view.status === 0) {
      const runs = JSON.parse(view.stdout || "[]");
      const run = Array.isArray(runs) ? runs[0] : undefined;
      if (run?.status === "completed") {
        if (run.conclusion === "success") {
          NodeProcess.stdout.write(`GitHub Actions ${workflow} succeeded for ${tag}: ${run.url}\n`);
          return;
        }
        throw new Error(
          `GitHub Actions ${workflow} finished with conclusion "${run.conclusion}" for ${tag}: ${run.url}`,
        );
      }
      if (run) {
        NodeProcess.stdout.write(
          `Waiting for ${workflow} run #${run.databaseId} (${run.status}, attempt ${attempt}/${maxAttempts})...\n`,
        );
      } else {
        NodeProcess.stdout.write(
          `Waiting for ${workflow} run to start for ${tag} (attempt ${attempt}/${maxAttempts})...\n`,
        );
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
  throw new Error(`Timed out waiting for GitHub Actions ${workflow} on ${tag}.`);
}

export async function runTaktShip(
  config,
  {
    existsSync = NodeFS.existsSync,
    readFileSync = (path) => NodeFS.readFileSync(path, "utf8"),
    getGitStatus = defaultGetGitStatus,
    runCommand = defaultRunCommand,
    waitForGithubWorkflow = defaultWaitForGithubWorkflow,
    writeStdout = (text) => NodeProcess.stdout.write(text),
  } = {},
) {
  if (config.notesFile !== undefined) {
    if (!existsSync(config.notesFile)) {
      throw new UsageError(`Release notes file not found: ${config.notesFile}`);
    }
    const notesText = readFileSync(config.notesFile);
    const violations = checkReleaseNotesHygiene(notesText);
    if (violations.length > 0) {
      const summary = violations
        .map((item) => `  - [${item.rule}] line ${item.line}: ${item.match}`)
        .join("\n");
      throw new UsageError(`Release notes failed hygiene/anonymization check:\n${summary}`);
    }
  }

  const plan = buildShipPlan(config, { existsSync });
  writeStdout(formatPlan(plan, { dryRun: config.dryRun }));

  if (config.dryRun) {
    return { ok: true, dryRun: true, plan };
  }

  if (!config.yes) {
    throw new UsageError(
      `Refusing to execute mutating release pipeline for ${plan.tag} without --yes. Re-run with --yes or preview with --dry-run.`,
    );
  }

  if (getGitStatus(config.taktDir)) {
    throw new UsageError(
      `Working tree is not clean in takt repo (${config.taktDir}). Commit or stash changes before shipping.`,
    );
  }

  if (config.coreVersion && !config.skipCore) {
    if (!existsSync(config.coreDir)) {
      throw new UsageError(
        `takt-core directory not found (${config.coreDir}). Pass --core-dir <dir> or --skip-core.`,
      );
    }
    if (getGitStatus(config.coreDir)) {
      throw new UsageError(
        `Working tree is not clean in takt-core repo (${config.coreDir}). Commit or stash changes before shipping.`,
      );
    }
  }

  for (const step of plan.steps) {
    if (step.action === "skip") continue;

    if (step.action === "verify-core-artifacts") {
      if (!step.artifacts?.found) {
        throw new UsageError(
          `Missing ${CORE_RELEASE_SCRIPT} and incomplete sidecar artifacts in ${step.cwd}: ${(step.artifacts?.missingFiles ?? []).join(", ")}`,
        );
      }
      continue;
    }

    if (step.action === "wait-github-workflow") {
      await waitForGithubWorkflow(step);
      continue;
    }

    if (step.id === "release-ship" && getGitStatus(config.taktDir)) {
      throw new UsageError(
        `sync-core/sync-skills produced uncommitted changes in ${config.taktDir}. Commit them on main before running release.mjs ship.`,
      );
    }

    runCommand(step.cmd, step.args, { cwd: step.cwd });
  }

  return { ok: true, dryRun: false, plan };
}

async function main() {
  const config = parseArgs(NodeProcess.argv.slice(2));
  if (config.help) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return;
  }
  await runTaktShip(config);
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  NodePath.resolve(NodeProcess.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    const exitCode = error instanceof UsageError ? 2 : 1;
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(exitCode);
  });
}
