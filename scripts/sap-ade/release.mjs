#!/usr/bin/env node
// Release orchestration CLI for the SAP ADE fork (used both from T3 Code project
// actions in t3.json and non-interactively by agents / scripts).
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeReadlinePromises from "node:readline/promises";
import * as NodeURL from "node:url";

import {
  DEFAULT_FEED_CHANNEL,
  DEFAULT_GITHUB_REPO,
  DEFAULT_GITLAB_API_URL,
  DEFAULT_GITLAB_PROJECT_ID,
  DEFAULT_PACKAGE_NAME,
  resolveBuildVersionFromRef,
} from "./publish-gitlab-updates.mjs";
import {
  SIDECAR_GITHUB_REPO,
  SIDECAR_LOCK_RELATIVE_PATH,
  SIDECAR_TARGETS,
  SidecarLockError,
  readSidecarLock,
} from "./sidecar-lock.mjs";

const REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const PUBLISH_SCRIPT = NodePath.join(REPO_ROOT, "scripts", "sap-ade", "publish-gitlab-updates.mjs");
const DEFAULT_FIRST_VERSION = "0.5.0";
const DEFAULT_UPSTREAM_TAG = "v0.1.16";
const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/;
const CONVENTIONAL_COMMIT = /^([a-z]+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/i;

export class UsageError extends Error {}

const HELP_TEXT = `SAP ADE fork release workflow helper.

Usage:
  node scripts/sap-ade/release.mjs status
  node scripts/sap-ade/release.mjs prepare [--version <X.Y.Z>] [--upstream <X.Y.Z>] [--no-branch] [--dry-run]
  node scripts/sap-ade/release.mjs tag [--version <X.Y.Z>] [--upstream <X.Y.Z>] [--yes] [--dry-run]
  node scripts/sap-ade/release.mjs sync [--tag <sap-ade-v...>] [--wait] [--dry-run]

Commands:
  status    Show git tags, unreleased commits, and live GitLab GPR feed manifests.
  prepare   Create release branch, draft docs/sap-ade/releases/<X.Y.Z>.md and update CHANGELOG.md.
  tag       Verify release notes on main, create annotated tag, push to origin + github.
  sync      Pull GitHub Release (Windows + Linux) and publish into GitLab GPR + latest feed + Release.

Options:
  --version <X.Y.Z>    Clean SemVer release version (e.g. 0.5.0). Prompted if interactive.
  --upstream <X.Y.Z>   Upstream T3 Code base version (default: from .gitlab-ci.yml SAP_ADE_BASE_TAG).
  --tag <name>         Explicit release tag for sync (default: latest sap-ade-v* tag).
  --no-branch          For prepare: write files on the current branch without creating a release branch.
  --wait               For sync: wait for GitHub Release assets to appear before downloading.
  --yes, -y            Skip interactive confirmations.
  --dry-run            Preview changes without modifying git or remote services.
  --help, -h           Show this help.`;

export function formatReleaseTag(version, upstreamVersion) {
  const cleanVersion = String(version ?? "")
    .trim()
    .replace(/^v/, "");
  const cleanUpstream = String(upstreamVersion ?? "")
    .trim()
    .replace(/^v/, "");
  if (!SEMVER_PATTERN.test(cleanVersion)) {
    throw new UsageError(
      `Invalid release version "${version}". Expected clean SemVer X.Y.Z (e.g. 0.5.0).`,
    );
  }
  if (!SEMVER_PATTERN.test(cleanUpstream)) {
    throw new UsageError(
      `Invalid upstream version "${upstreamVersion}". Expected X.Y.Z (e.g. 0.1.14).`,
    );
  }
  return `sap-ade-v${cleanVersion}-t3.${cleanUpstream}`;
}

export function bumpPatchVersion(version) {
  if (!version || !SEMVER_PATTERN.test(version)) return DEFAULT_FIRST_VERSION;
  const [major, minor, patch] = version.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

export function parseUpstreamBaseVersion(repoRoot = REPO_ROOT) {
  const ciPath = NodePath.join(repoRoot, ".gitlab-ci.yml");
  try {
    const content = NodeFS.readFileSync(ciPath, "utf8");
    const match = /SAP_ADE_BASE_TAG:\s*["']?v?(\d+\.\d+\.\d+)["']?/.exec(content);
    if (match?.[1]) return match[1];
  } catch {
    // Fall back to default upstream version when .gitlab-ci.yml is absent.
  }
  return DEFAULT_UPSTREAM_TAG.replace(/^v/, "");
}

function capitalizeSentence(text) {
  const trimmed = text.trim().replace(/\.$/, "");
  if (!trimmed) return "";
  return `${trimmed[0].toUpperCase()}${trimmed.slice(1)}.`;
}

function highlightLabelFromCommit(commit) {
  const scope = commit.scope?.trim();
  if (scope) return scope;
  const words = commit.description.trim().split(/\s+/).slice(0, 3).join(" ");
  return words ? `${words[0].toUpperCase()}${words.slice(1)}` : "Update";
}

export function parseConventionalCommits(lines) {
  const parsed = [];
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    const sep = line.indexOf("\t");
    const hash = sep >= 0 ? line.slice(0, sep) : "";
    const subject = sep >= 0 ? line.slice(sep + 1) : line;
    if (/^Merge\b/i.test(subject)) continue;
    const match = CONVENTIONAL_COMMIT.exec(subject);
    if (match) {
      parsed.push({
        hash,
        subject,
        type: match[1].toLowerCase(),
        scope: match[2]?.trim() || "",
        breaking: Boolean(match[3]),
        description: match[4].trim(),
      });
    } else {
      parsed.push({
        hash,
        subject,
        type: "other",
        scope: "",
        breaking: false,
        description: subject,
      });
    }
  }
  return parsed;
}

function pluralizeRuChanges(count) {
  const mod100 = count % 100;
  const mod10 = count % 10;
  if (mod100 >= 11 && mod100 <= 14) return "изменений";
  if (mod10 === 1) return "изменение";
  if (mod10 >= 2 && mod10 <= 4) return "изменения";
  return "изменений";
}

// Emits the exact Markdown structure that apps/desktop/src/updates/releaseNotes.ts parses into
// update popover stats, highlight bullets, footer count, and folded full changelog.
export function renderDesktopReleaseNotes({ version, upstreamVersion, commits }) {
  const features = commits.filter((c) => c.type === "feat");
  const fixes = commits.filter((c) => c.type === "fix" || c.type === "perf");
  const visibleCount = commits.length;

  const highlightPool = [...features, ...fixes].slice(0, 7);
  const covered = new Set(highlightPool);
  const remainingFixes = fixes.filter((c) => !covered.has(c));

  const lines = [
    `**v${version}** · ${visibleCount} ${pluralizeRuChanges(visibleCount)} (T3 Code ${upstreamVersion})`,
    "",
  ];

  if (highlightPool.length > 0) {
    for (const commit of highlightPool) {
      const label = highlightLabelFromCommit(commit);
      lines.push(`- **${label}.** ${capitalizeSentence(commit.description)}`);
    }
  } else {
    lines.push(`- **Обслуживание.** Технический релиз и обновления сборки для v${version}.`);
  }

  if (remainingFixes.length > 0) {
    const count = remainingFixes.length;
    const noun = count === 1 ? "bug fix" : "bug fixes";
    lines.push("", `### Plus ${count} more ${noun}.`);
  }

  lines.push("", "<details>", "<summary>Full changelog</summary>", "");
  if (commits.length === 0) {
    lines.push("- No commits recorded in range.");
  } else {
    for (const commit of commits) {
      const prefix = commit.hash ? `\`${commit.hash}\` ` : "";
      lines.push(`- ${prefix}${commit.subject}`);
    }
  }
  lines.push("", "</details>", "");
  return lines.join("\n");
}

export function renderChangelogEntry({ version, upstreamVersion, date, commits }) {
  const grouped = {
    Added: commits.filter((c) => c.type === "feat"),
    Fixed: commits.filter((c) => c.type === "fix"),
    Changed: commits.filter(
      (c) =>
        c.type === "perf" ||
        c.type === "refactor" ||
        c.type === "chore" ||
        c.type === "ci" ||
        c.type === "build" ||
        c.type === "docs" ||
        c.type === "other",
    ),
  };

  const lines = [`## [${version}] - ${date} (T3 Code ${upstreamVersion})`, ""];
  let hasAny = false;
  for (const [heading, items] of Object.entries(grouped)) {
    if (items.length === 0) continue;
    hasAny = true;
    lines.push(`### ${heading}`, "");
    for (const item of items) {
      lines.push(`- ${item.subject}`);
    }
    lines.push("");
  }
  if (!hasAny) {
    lines.push("### Changed", "", "- Maintenance release.", "");
  }
  return lines.join("\n").trimEnd();
}

export function insertChangelogEntry(existingChangelog, entryText, version) {
  const versionHeader = `## [${version}]`;
  if (existingChangelog.includes(versionHeader)) {
    throw new UsageError(
      `CHANGELOG.md already contains a section for ${versionHeader}. Edit it directly or choose a newer version.`,
    );
  }
  const unreleasedMarker = "## [Unreleased]";
  const markerIndex = existingChangelog.indexOf(unreleasedMarker);
  if (markerIndex === -1) {
    return `${existingChangelog.trimEnd()}\n\n${entryText}\n`;
  }
  const afterMarker = markerIndex + unreleasedMarker.length;
  const nextSectionOffset = existingChangelog.slice(afterMarker).search(/\n## \[/);
  if (nextSectionOffset === -1) {
    return `${existingChangelog.trimEnd()}\n\n${entryText}\n`;
  }
  const insertAt = afterMarker + nextSectionOffset;
  return `${existingChangelog.slice(0, insertAt).trimEnd()}\n\n${entryText}\n\n${existingChangelog.slice(insertAt).trimStart()}`;
}

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const config = {
    command: command && !command.startsWith("-") ? command : undefined,
    help: !command || command === "--help" || command === "-h",
    version: undefined,
    upstream: undefined,
    tag: undefined,
    noBranch: false,
    wait: false,
    yes: false,
    dryRun: false,
  };
  if (config.help) return config;

  const valueOptions = new Set(["--version", "--upstream", "--tag"]);
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];
    if (token === "--help" || token === "-h") {
      config.help = true;
      continue;
    }
    if (token === "--no-branch") {
      config.noBranch = true;
      continue;
    }
    if (token === "--wait") {
      config.wait = true;
      continue;
    }
    if (token === "--yes" || token === "-y") {
      config.yes = true;
      continue;
    }
    if (token === "--dry-run") {
      config.dryRun = true;
      continue;
    }
    if (!valueOptions.has(token)) {
      throw new UsageError(`Unknown option "${token}".`);
    }
    const value = rest[index + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new UsageError(`${token} requires a value.`);
    }
    index += 1;
    if (token === "--version") config.version = value;
    else if (token === "--upstream") config.upstream = value;
    else if (token === "--tag") config.tag = value;
  }
  return config;
}

function runGit(args, { allowFailure = false, inherit = false } = {}) {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd: REPO_ROOT,
    encoding: "utf8",
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (result.error) {
    throw new Error(`Failed to execute git: ${result.error.message}`, { cause: result.error });
  }
  if (!allowFailure && result.status !== 0) {
    throw new Error(
      `git ${args.join(" ")} failed (${result.status}): ${result.stderr || result.stdout}`,
    );
  }
  return result;
}

function latestSapAdeTag() {
  const res = runGit(["tag", "--list", "sap-ade-v*", "--sort=-creatordate"]);
  return res.stdout
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

function listCommitsSince(baseRef) {
  const range = baseRef ? `${baseRef}..HEAD` : "HEAD";
  const res = runGit(["log", "--no-merges", "--format=%h%x09%s", range]);
  return parseConventionalCommits(res.stdout.split("\n"));
}

async function promptLine(question, fallback) {
  if (!NodeProcess.stdin.isTTY) {
    if (fallback !== undefined) return fallback;
    throw new UsageError(`Interactive input required for "${question}". Pass flags explicitly.`);
  }
  const rl = NodeReadlinePromises.createInterface({
    input: NodeProcess.stdin,
    output: NodeProcess.stdout,
  });
  try {
    const suffix = fallback ? ` [${fallback}]` : "";
    const answer = (await rl.question(`${question}${suffix}: `)).trim();
    return answer || fallback || "";
  } finally {
    rl.close();
  }
}

async function confirm(question, autoYes) {
  if (autoYes) return true;
  const answer = await promptLine(`${question} (y/N)`, "n");
  return /^y(?:es)?$/i.test(answer);
}

function parseManifestSummary(yamlText) {
  const version = /^version:\s*["']?([^"'\s\r\n]+)["']?/m.exec(yamlText)?.[1] ?? "unknown";
  const releaseDate = /^releaseDate:\s*["']?([^"'\r\n]+)["']?/m.exec(yamlText)?.[1] ?? "unknown";
  const hasNotes = /^releaseNotes:/m.test(yamlText);
  return { version, releaseDate, hasNotes };
}

async function runStatus() {
  const branch = runGit(["branch", "--show-current"]).stdout.trim() || "(detached)";
  const lastTag = latestSapAdeTag();
  const upstream = parseUpstreamBaseVersion();
  const baseRef = lastTag ?? `v${upstream}`;
  const commits = listCommitsSince(baseRef);
  const feedBase = `${DEFAULT_GITLAB_API_URL}/projects/${DEFAULT_GITLAB_PROJECT_ID}/packages/generic/${DEFAULT_PACKAGE_NAME}/${DEFAULT_FEED_CHANNEL}`;

  NodeProcess.stdout.write(`Branch:         ${branch}\n`);
  NodeProcess.stdout.write(`Upstream base:  v${upstream}\n`);
  NodeProcess.stdout.write(`Latest tag:     ${lastTag ?? "(none yet)"}\n`);
  NodeProcess.stdout.write(`Commits ahead:  ${commits.length} since ${baseRef}\n`);
  NodeProcess.stdout.write(`Feed base URL:  ${feedBase}\n\n`);

  for (const manifest of ["latest-linux.yml", "latest.yml"]) {
    try {
      const response = await fetch(`${feedBase}/${manifest}`);
      if (!response.ok) {
        NodeProcess.stdout.write(`  ${manifest.padEnd(18)} HTTP ${response.status}\n`);
        continue;
      }
      const summary = parseManifestSummary(await response.text());
      NodeProcess.stdout.write(
        `  ${manifest.padEnd(18)} v${summary.version} | date=${summary.releaseDate} | releaseNotes=${summary.hasNotes ? "yes" : "no"}\n`,
      );
    } catch (error) {
      NodeProcess.stdout.write(
        `  ${manifest.padEnd(18)} unreachable (${error instanceof Error ? error.message : String(error)})\n`,
      );
    }
  }
}

async function runPrepare(config) {
  const dirty = runGit(["status", "--porcelain"]).stdout.trim();
  if (dirty && !config.dryRun) {
    throw new UsageError("Working tree is not clean. Commit or stash changes before prepare.");
  }

  const lastTag = latestSapAdeTag();
  const suggestedVersion = bumpPatchVersion(
    lastTag ? resolveBuildVersionFromRef(lastTag) : undefined,
  );
  const upstream = config.upstream ?? parseUpstreamBaseVersion();
  const version = config.version ?? (await promptLine("Release SemVer (X.Y.Z)", suggestedVersion));
  const tag = formatReleaseTag(version, upstream);
  const baseRef = lastTag ?? `v${upstream}`;
  const commits = listCommitsSince(baseRef);
  const date = new Date().toISOString().slice(0, 10);

  const notesPath = NodePath.join(REPO_ROOT, "docs", "sap-ade", "releases", `${version}.md`);
  const changelogPath = NodePath.join(REPO_ROOT, "CHANGELOG.md");
  const releaseNotes = renderDesktopReleaseNotes({ version, upstreamVersion: upstream, commits });
  const changelogEntry = renderChangelogEntry({
    version,
    upstreamVersion: upstream,
    date,
    commits,
  });
  const branchName = `release/${tag}`;

  if (config.dryRun) {
    NodeProcess.stdout.write(`[dry-run] Release tag: ${tag}\n`);
    NodeProcess.stdout.write(`[dry-run] Branch: ${branchName}\n`);
    NodeProcess.stdout.write(`[dry-run] Notes file: ${notesPath}\n\n${releaseNotes}`);
    return;
  }

  if (!config.noBranch) {
    const currentBranch = runGit(["branch", "--show-current"]).stdout.trim();
    if (currentBranch !== branchName) {
      runGit(["checkout", "-b", branchName], { inherit: true });
    }
  }

  await NodeFS.promises.mkdir(NodePath.dirname(notesPath), { recursive: true });
  await NodeFS.promises.writeFile(notesPath, releaseNotes, "utf8");

  const existingChangelog = NodeFS.existsSync(changelogPath)
    ? await NodeFS.promises.readFile(changelogPath, "utf8")
    : "# Changelog\n\n## [Unreleased]\n";
  const nextChangelog = insertChangelogEntry(existingChangelog, changelogEntry, version);
  await NodeFS.promises.writeFile(changelogPath, nextChangelog, "utf8");

  NodeProcess.stdout.write(`\nPrepared release ${tag}:\n`);
  NodeProcess.stdout.write(`  - ${NodePath.relative(REPO_ROOT, notesPath)}\n`);
  NodeProcess.stdout.write(`  - CHANGELOG.md\n\n`);
  NodeProcess.stdout.write(`Next steps:\n`);
  NodeProcess.stdout.write(
    `  1. Polish highlights in docs/sap-ade/releases/${version}.md and CHANGELOG.md\n`,
  );
  NodeProcess.stdout.write(
    `  2. git add CHANGELOG.md docs/sap-ade/releases/${version}.md && git commit -m "chore(release): ${tag}"\n`,
  );
  NodeProcess.stdout.write(
    `  3. Push branch and open a Release MR in GitLab (following the pr template)\n`,
  );
  NodeProcess.stdout.write(
    `  4. After merge into main, run: node scripts/sap-ade/release.mjs tag --version ${version}\n`,
  );
}

export function buildTagPushCommands(tag, notesPath) {
  return [
    ["tag", "-a", tag, "-F", notesPath],
    ["push", "origin", tag],
    ["push", "github", tag],
  ];
}

export function validateReleaseSidecarLock(repoRoot = REPO_ROOT) {
  const lockPath = NodePath.join(repoRoot, SIDECAR_LOCK_RELATIVE_PATH);
  try {
    return readSidecarLock(lockPath);
  } catch (error) {
    if (error instanceof SidecarLockError) {
      throw new UsageError(`Invalid or missing sidecar lock (${lockPath}): ${error.message}`);
    }
    throw error;
  }
}

export function verifySidecarGithubAssets(
  lock,
  {
    githubRepo,
    env = NodeProcess.env,
    spawnGh = (args) =>
      NodeChildProcess.spawnSync("gh", args, {
        cwd: REPO_ROOT,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      }),
  } = {},
) {
  if (!lock || typeof lock !== "object" || typeof lock.targets !== "object") {
    throw new UsageError("Invalid sidecar lock passed to GitHub sidecar asset verification.");
  }
  const repo =
    githubRepo?.trim() ||
    env.TAKT_GITHUB_REPO?.trim() ||
    env.GITHUB_REPOSITORY?.trim() ||
    SIDECAR_GITHUB_REPO;
  const tag = lock.githubReleaseTag;
  const result = spawnGh(["release", "view", tag, "--repo", repo, "--json", "assets"]);
  if (result.error) {
    throw new Error(`Failed to execute gh: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    throw new Error(
      `Could not verify GitHub release ${tag} in ${repo} (gh exited ${result.status}): ${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  let parsed;
  try {
    parsed = JSON.parse(result.stdout || "{}");
  } catch (error) {
    throw new Error(
      `Invalid JSON from gh release view ${tag}: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
  const problems = [];
  for (const target of SIDECAR_TARGETS) {
    const targetLock = lock.targets[target];
    if (!targetLock) {
      problems.push(`lock target ${target} is missing`);
      continue;
    }
    const asset = assets.find((entry) => entry && entry.name === targetLock.packageFileName);
    if (!asset) {
      problems.push(`missing asset ${targetLock.packageFileName}`);
      continue;
    }
    if (typeof asset.size === "number" && asset.size !== targetLock.size) {
      problems.push(
        `asset ${asset.name} size mismatch (expected ${targetLock.size}, got ${asset.size})`,
      );
    }
    if (typeof asset.digest === "string" && asset.digest.length > 0) {
      const normalizedDigest = asset.digest.toLowerCase().replace(/^sha256:/, "");
      if (normalizedDigest !== targetLock.sha256) {
        problems.push(`asset ${asset.name} digest mismatch`);
      }
    }
  }
  if (problems.length > 0) {
    throw new Error(
      `GitHub release ${tag} in ${repo} does not have the required sidecar assets: ${problems.join("; ")}`,
    );
  }
  return {
    ok: true,
    repo,
    tag,
    assets: SIDECAR_TARGETS.map((target) => ({
      name: lock.targets[target].packageFileName,
      size: lock.targets[target].size,
    })),
  };
}

async function runTag(config) {
  const dirty = runGit(["status", "--porcelain"]).stdout.trim();
  if (dirty) {
    throw new UsageError("Working tree is not clean. Commit or stash changes before tagging.");
  }

  const branch = runGit(["branch", "--show-current"]).stdout.trim();
  if (branch !== "main" && !config.dryRun) {
    throw new UsageError(`Releases must be tagged from main (currently on "${branch}").`);
  }

  const upstream = config.upstream ?? parseUpstreamBaseVersion();
  const releasesDir = NodePath.join(REPO_ROOT, "docs", "sap-ade", "releases");
  const availableNotes = NodeFS.existsSync(releasesDir)
    ? (await NodeFS.promises.readdir(releasesDir))
        .filter((name) => /^\d+\.\d+\.\d+\.md$/.test(name))
        .map((name) => name.replace(/\.md$/, ""))
        .toSorted()
    : [];
  const suggested = availableNotes.at(-1) ?? DEFAULT_FIRST_VERSION;
  const version = config.version ?? (await promptLine("Version to tag (X.Y.Z)", suggested));
  const tag = formatReleaseTag(version, upstream);
  const notesPath = NodePath.join(releasesDir, `${version}.md`);

  if (!NodeFS.existsSync(notesPath)) {
    throw new UsageError(
      `Missing release notes at ${NodePath.relative(REPO_ROOT, notesPath)}. Run "release.mjs prepare --version ${version}" and merge the Release MR first.`,
    );
  }

  const existingTag = runGit(["tag", "--list", tag]).stdout.trim();
  if (existingTag) {
    throw new UsageError(`Tag "${tag}" already exists locally.`);
  }

  const sidecarLock = validateReleaseSidecarLock();
  if (config.dryRun) {
    NodeProcess.stdout.write(
      `[dry-run] Sidecar lock valid: v${sidecarLock.version} (${SIDECAR_TARGETS.join(", ")}).\n`,
    );
    NodeProcess.stdout.write(
      `[dry-run] Would verify 3 sidecar assets in GitHub prerelease ${sidecarLock.githubReleaseTag}.\n`,
    );
  } else {
    const sidecarCheck = verifySidecarGithubAssets(sidecarLock);
    NodeProcess.stdout.write(
      `Sidecar GitHub prerelease ${sidecarCheck.tag} verified (${sidecarCheck.assets.length} assets).\n`,
    );
  }

  if (!config.dryRun) {
    runGit(["fetch", "origin", "main"], { inherit: true });
    const localSha = runGit(["rev-parse", "HEAD"]).stdout.trim();
    const remoteSha = runGit(["rev-parse", "origin/main"]).stdout.trim();
    if (localSha !== remoteSha) {
      throw new UsageError(
        `Local main (${localSha.slice(0, 8)}) differs from origin/main (${remoteSha.slice(0, 8)}). Pull/merge first.`,
      );
    }
  }

  const ok = await confirm(
    `Create annotated tag ${tag} and push ${tag} to origin & github?`,
    config.yes || config.dryRun,
  );
  if (!ok) {
    NodeProcess.stdout.write("Aborted.\n");
    return;
  }

  const commands = buildTagPushCommands(tag, notesPath);

  if (config.dryRun) {
    for (const args of commands) {
      NodeProcess.stdout.write(`[dry-run] git ${args.join(" ")}\n`);
    }
    return;
  }

  for (const args of commands) {
    runGit(args, { inherit: true });
  }

  NodeProcess.stdout.write(`\nTag ${tag} pushed to origin (GitLab CI) and github (Windows CI).\n`);
  NodeProcess.stdout.write(
    `Once GitHub Release finishes, sync Windows + Linux artifacts to GitLab:\n  node scripts/sap-ade/release.mjs sync --tag ${tag} --wait\n`,
  );
}

async function waitForGitHubRelease(tag, repo) {
  const maxAttempts = 60;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const check = NodeChildProcess.spawnSync(
      "gh",
      ["release", "view", tag, "--repo", repo, "--json", "assets"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    if (check.status === 0) {
      const parsed = JSON.parse(check.stdout);
      const assets = Array.isArray(parsed.assets) ? parsed.assets : [];
      if (assets.some((asset) => asset.name === "latest.yml")) {
        NodeProcess.stdout.write(
          `GitHub Release ${tag} is ready (${assets.length} asset(s), including Windows latest.yml).\n`,
        );
        return;
      }
    }
    NodeProcess.stdout.write(
      `Waiting for GitHub Release ${tag} (${attempt}/${maxAttempts}, checking again in 30s)...\n`,
    );
    await new Promise((resolve) => setTimeout(resolve, 30_000));
  }
  throw new Error(`Timed out waiting for GitHub Release ${tag} on ${repo}.`);
}

async function runSync(config) {
  const defaultTag = latestSapAdeTag();
  const tag = config.tag ?? (await promptLine("Release tag to sync from GitHub", defaultTag));
  if (!tag) {
    throw new UsageError("No release tag specified and no local sap-ade-v* tag found.");
  }

  if (config.wait && !config.dryRun) {
    await waitForGitHubRelease(tag, DEFAULT_GITHUB_REPO);
  }

  const args = [
    PUBLISH_SCRIPT,
    "--from-github-release",
    tag,
    "--release-tag",
    tag,
    "--archive-version",
    tag,
  ];
  if (config.dryRun) args.push("--dry-run");

  const result = NodeChildProcess.spawnSync(NodeProcess.execPath, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`publish-gitlab-updates.mjs exited with code ${result.status}.`);
  }
}

async function main() {
  const config = parseArgs(NodeProcess.argv.slice(2));
  if (config.help) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return;
  }

  if (config.command === "status") return runStatus();
  if (config.command === "prepare") return runPrepare(config);
  if (config.command === "tag") return runTag(config);
  if (config.command === "sync") return runSync(config);

  throw new UsageError(`Unknown command "${config.command}". Run with --help for usage.`);
}

const isEntrypoint =
  NodeProcess.argv[1] &&
  NodePath.resolve(NodeProcess.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isEntrypoint) {
  main().catch((error) => {
    const exitCode = error instanceof UsageError ? 2 : 1;
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(exitCode);
  });
}
