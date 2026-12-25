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
  SIDECAR_LOCK_RELATIVE_PATH,
  SIDECAR_TARGETS,
  SidecarLockError,
  readSidecarLock,
  resolveGithubRepo,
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
  node scripts/sap-ade/release.mjs ship --version <X.Y.Z> [--upstream <X.Y.Z>] [--notes <path>] [--yes] [--dry-run]
  node scripts/sap-ade/release.mjs sync [--tag <sap-ade-v...>] [--wait] [--dry-run]
  node scripts/sap-ade/release.mjs render-docs --version <X.Y.Z> [--tag <sap-ade-v...>] --docs-dir <path> [--assets <csv>] [--dry-run]

Commands:
  status       Show git tags, unreleased commits, and live GitLab GPR feed manifests.
  prepare      Create release branch, draft docs/sap-ade/releases/<X.Y.Z>.md and update CHANGELOG.md.
  tag          Verify release notes on main (or detached HEAD == origin/main), create annotated tag, push to origin + github.
  ship         One-step release on main: validate/draft notes, commit [ci skip], tag, and push.
  sync         Pull GitHub Release (Windows + Linux) and publish into GitLab GPR + latest feed + Release.
  render-docs  Update takt-docs releaseMeta.ts, getting-started.md, and ChangelogFeed.vue for a release.

Options:
  --version <X.Y.Z>    Clean SemVer release version (e.g. 0.5.0). Prompted if interactive.
  --upstream <X.Y.Z>   Upstream T3 Code base version (default: from .gitlab-ci.yml SAP_ADE_BASE_TAG).
  --notes <path>       For ship: path to release notes Markdown file.
  --tag <name>         Explicit release tag for sync / render-docs (default: latest sap-ade-v* tag).
  --docs-dir <path>    For render-docs: path to local takt-docs repository checkout.
  --assets <csv>       For render-docs: comma-separated release asset filenames (skips gh release view).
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
    notesPath: undefined,
    tag: undefined,
    docsDir: undefined,
    assets: undefined,
    noBranch: false,
    wait: false,
    yes: false,
    dryRun: false,
  };
  if (config.help) return config;

  const valueOptions = new Set([
    "--version",
    "--upstream",
    "--notes",
    "--tag",
    "--docs-dir",
    "--assets",
  ]);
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
    else if (token === "--notes") config.notesPath = value;
    else if (token === "--tag") config.tag = value;
    else if (token === "--docs-dir") config.docsDir = value;
    else if (token === "--assets") config.assets = value;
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

function commitRefExists(ref, git = runGit) {
  if (!ref) return false;
  return (
    git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { allowFailure: true }).status ===
    0
  );
}

export function listCommitsIfBaseExists(baseRef, git = runGit) {
  if (!commitRefExists(baseRef, git)) {
    return { baseRefAvailable: false, commits: [] };
  }
  const res = git(["log", "--no-merges", "--format=%h%x09%s", `${baseRef}..HEAD`]);
  return { baseRefAvailable: true, commits: parseConventionalCommits(res.stdout.split("\n")) };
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

const RELEASE_NOTES_CORP_DOMAIN_RE = /\b(?:[a-z0-9-]+\.)?(?:sdvor\.com|itlabs\.io)\b/gi;
const RELEASE_NOTES_SAP_SID_RE =
  /\b(?:QAS|qas)\b|\b(?:SAP_SID|sap-sid)\s*[:=]\s*[A-Z][A-Z0-9]{2}\b/g;
const RELEASE_NOTES_SECRET_RE =
  /\b(?:glpat-[A-Za-z0-9_-]{16,}|(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b|\b(?:PRIVATE-TOKEN|JOB-TOKEN|Authorization)\s*:\s*(?:Bearer\s+)?[A-Za-z0-9._~+/-]{8,}|\b(?:API_KEY|SECRET|TOKEN|PASSWORD)\s*[:=]\s*["']?[A-Za-z0-9/+_-]{12,}/gi;
const RELEASE_NOTES_JIRA_KEY_RE = /\b([A-Z]{2,10})-\d+\b/g;
const TECHNICAL_HYPHEN_PREFIXES = new Set([
  "SHA",
  "UTF",
  "RFC",
  "CVE",
  "ISO",
  "HTTP",
  "HTTPS",
  "AES",
  "RSA",
  "TLS",
  "SSL",
  "HTML",
  "CSS",
  "ECMA",
  "NODE",
  "WIN",
  "ARM",
  "AMD",
  "X86",
  "X64",
  "JDK",
  "JRE",
  "GTK",
  "QT",
  "GL",
  "OS",
  "ES",
  "EC",
]);

export function checkReleaseNotesHygiene(text) {
  const violations = [];
  const lines = String(text ?? "").split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const lineNumber = index + 1;

    for (const match of line.matchAll(RELEASE_NOTES_CORP_DOMAIN_RE)) {
      violations.push({ rule: "corp-domain", line: lineNumber, match: match[0] });
    }
    for (const match of line.matchAll(RELEASE_NOTES_SAP_SID_RE)) {
      violations.push({ rule: "sap-sid", line: lineNumber, match: match[0] });
    }
    for (const match of line.matchAll(RELEASE_NOTES_SECRET_RE)) {
      violations.push({ rule: "secret-token", line: lineNumber, match: match[0] });
    }
    for (const match of line.matchAll(RELEASE_NOTES_JIRA_KEY_RE)) {
      if (TECHNICAL_HYPHEN_PREFIXES.has(match[1])) continue;
      violations.push({ rule: "jira-key", line: lineNumber, match: match[0] });
    }
  }

  return violations;
}

export function formatShipCommitMessage(tag) {
  return `chore(release): ${tag} [ci skip]`;
}

export function buildShipCommands({ tag, notesPath, commitMessage, filesToStage = [] }) {
  const tagCommands = buildTagPushCommands(tag, notesPath);
  if (filesToStage.length === 0) {
    return tagCommands;
  }
  return [
    ["add", "--", ...filesToStage],
    ["commit", "-m", commitMessage],
    tagCommands[0],
    ["push", "origin", "main"],
    ...tagCommands.slice(1),
  ];
}

function assertCleanWorktree(message) {
  const dirty = runGit(["status", "--porcelain"]).stdout.trim();
  if (dirty) {
    throw new UsageError(message);
  }
}

export function assertTagRefPolicy({ branch, headSha, originMainSha }) {
  const normalizedBranch = String(branch ?? "").trim();
  if (normalizedBranch !== "main" && normalizedBranch !== "") {
    throw new UsageError(
      `Releases must be tagged from main or a detached HEAD equal to origin/main (currently on "${normalizedBranch}").`,
    );
  }
  const local = String(headSha ?? "").trim();
  const remote = String(originMainSha ?? "").trim();
  if (!local || !remote) {
    throw new UsageError("Cannot verify HEAD against origin/main (missing commit SHA).");
  }
  if (local !== remote) {
    if (normalizedBranch === "") {
      throw new UsageError(
        `Detached HEAD (${local.slice(0, 8)}) differs from origin/main (${remote.slice(0, 8)}). Checkout main or origin/main before tagging.`,
      );
    }
    throw new UsageError(
      `Local main (${local.slice(0, 8)}) differs from origin/main (${remote.slice(0, 8)}). Pull/merge first.`,
    );
  }
}

function assertMainSyncedWithOrigin(branch = "main") {
  runGit(["fetch", "origin", "main"], { inherit: true });
  const localSha = runGit(["rev-parse", "HEAD"]).stdout.trim();
  const remoteSha = runGit(["rev-parse", "origin/main"]).stdout.trim();
  assertTagRefPolicy({ branch, headSha: localSha, originMainSha: remoteSha });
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
  const repo = resolveGithubRepo({ githubRepo, env });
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
  assertCleanWorktree("Working tree is not clean. Commit or stash changes before tagging.");

  const branch = runGit(["branch", "--show-current"]).stdout.trim();
  if (branch !== "main" && branch !== "" && !config.dryRun) {
    throw new UsageError(
      `Releases must be tagged from main or a detached HEAD equal to origin/main (currently on "${branch}").`,
    );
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
    assertMainSyncedWithOrigin(branch);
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

async function runShip(config) {
  const isDirty = Boolean(runGit(["status", "--porcelain"]).stdout.trim());
  if (isDirty && !config.dryRun) {
    throw new UsageError("Working tree is not clean. Commit or stash changes before shipping.");
  }

  const branch = runGit(["branch", "--show-current"]).stdout.trim();
  if (branch !== "main" && !config.dryRun) {
    throw new UsageError(`Releases must be shipped from main (currently on "${branch}").`);
  }

  const lastTag = latestSapAdeTag();
  const suggestedVersion = bumpPatchVersion(
    lastTag ? resolveBuildVersionFromRef(lastTag) : undefined,
  );
  const upstream = config.upstream ?? parseUpstreamBaseVersion();
  const version = config.version ?? (await promptLine("Release SemVer (X.Y.Z)", suggestedVersion));
  const tag = formatReleaseTag(version, upstream);

  const existingTag = runGit(["tag", "--list", tag]).stdout.trim();
  if (existingTag) {
    throw new UsageError(`Tag "${tag}" already exists locally.`);
  }

  const targetNotesPath = NodePath.join(REPO_ROOT, "docs", "sap-ade", "releases", `${version}.md`);
  const targetNotesRel = NodePath.relative(REPO_ROOT, targetNotesPath);
  const changelogPath = NodePath.join(REPO_ROOT, "CHANGELOG.md");
  const hasExistingTargetNotes = NodeFS.existsSync(targetNotesPath);
  const existingTargetNotes = hasExistingTargetNotes
    ? await NodeFS.promises.readFile(targetNotesPath, "utf8")
    : undefined;

  const baseRef = lastTag ?? `v${upstream}`;
  let cachedCommitRange;
  const loadCommitRange = () => {
    if (cachedCommitRange === undefined) {
      cachedCommitRange = listCommitsIfBaseExists(baseRef);
    }
    return cachedCommitRange;
  };

  let releaseNotes;
  let notesSource;
  let notesNeedWrite = false;
  if (config.notesPath) {
    const resolvedNotesPath = NodePath.resolve(config.notesPath);
    if (!NodeFS.existsSync(resolvedNotesPath)) {
      throw new UsageError(`Release notes file not found: ${config.notesPath}`);
    }
    releaseNotes = await NodeFS.promises.readFile(resolvedNotesPath, "utf8");
    notesSource = `file (${config.notesPath})`;
    notesNeedWrite = !hasExistingTargetNotes || existingTargetNotes !== releaseNotes;
  } else if (hasExistingTargetNotes) {
    releaseNotes = existingTargetNotes;
    notesSource = `existing (${targetNotesRel})`;
  } else {
    const { baseRefAvailable, commits } = loadCommitRange();
    if (!baseRefAvailable && !config.dryRun && config.yes) {
      throw new UsageError(
        `Cannot resolve base ref "${baseRef}" (shallow clone?). Fetch tags or pass --notes <path>.`,
      );
    }
    releaseNotes = renderDesktopReleaseNotes({ version, upstreamVersion: upstream, commits });
    notesSource = baseRefAvailable
      ? `generated from ${commits.length} commit(s) since ${baseRef}`
      : `generated draft (base ref ${baseRef} unavailable)`;
    notesNeedWrite = true;
  }

  const hygieneViolations = checkReleaseNotesHygiene(releaseNotes);
  if (hygieneViolations.length > 0) {
    const summary = hygieneViolations
      .map((item) => `  - [${item.rule}] line ${item.line}: ${item.match}`)
      .join("\n");
    throw new UsageError(`Release notes failed hygiene/anonymization check:\n${summary}`);
  }

  const existingChangelog = NodeFS.existsSync(changelogPath)
    ? await NodeFS.promises.readFile(changelogPath, "utf8")
    : "# Changelog\n\n## [Unreleased]\n";
  const changelogHasVersion = existingChangelog.includes(`## [${version}]`);
  const changelogNeedsUpdate = !changelogHasVersion;
  const date = new Date().toISOString().slice(0, 10);
  const nextChangelog = changelogNeedsUpdate
    ? insertChangelogEntry(
        existingChangelog,
        renderChangelogEntry({
          version,
          upstreamVersion: upstream,
          date,
          commits: loadCommitRange().commits,
        }),
        version,
      )
    : existingChangelog;

  const sidecarLock = validateReleaseSidecarLock();

  const filesToStage = [];
  if (notesNeedWrite) filesToStage.push(targetNotesRel);
  if (changelogNeedsUpdate) filesToStage.push("CHANGELOG.md");

  const commitMessage = formatShipCommitMessage(tag);
  const commands = buildShipCommands({
    tag,
    notesPath: targetNotesPath,
    commitMessage,
    filesToStage,
  });

  const prefix = config.dryRun ? "[dry-run] " : "";
  NodeProcess.stdout.write(`${prefix}Release plan for ${tag}:\n`);
  NodeProcess.stdout.write(`  Branch:       ${branch} (upstream base v${upstream})\n`);
  NodeProcess.stdout.write(`  Notes:        ${notesSource} -> ${targetNotesRel} (hygiene OK)\n`);
  NodeProcess.stdout.write(
    `  CHANGELOG:    ${changelogNeedsUpdate ? `update with ## [${version}]` : "already present"}\n`,
  );
  NodeProcess.stdout.write(
    `  Sidecar lock: v${sidecarLock.version} (${SIDECAR_TARGETS.join(", ")})\n`,
  );
  NodeProcess.stdout.write(
    `  Commit:       ${filesToStage.length > 0 ? `${commitMessage} [${filesToStage.join(", ")}]` : "(none)"}\n`,
  );
  NodeProcess.stdout.write(
    `  Push refs:    ${filesToStage.length > 0 ? `origin main, origin ${tag}, github ${tag}` : `origin ${tag}, github ${tag}`}\n`,
  );
  for (const args of commands) {
    NodeProcess.stdout.write(`  ${prefix}git ${args.join(" ")}\n`);
  }

  if (config.dryRun) {
    return;
  }

  if (!config.yes) {
    throw new UsageError(
      `Refusing to ship ${tag} without --yes. Re-run with --yes to commit/tag/push, or --dry-run to preview.`,
    );
  }

  assertMainSyncedWithOrigin();
  const sidecarCheck = verifySidecarGithubAssets(sidecarLock);
  NodeProcess.stdout.write(
    `Sidecar GitHub prerelease ${sidecarCheck.tag} verified (${sidecarCheck.assets.length} assets).\n`,
  );

  if (notesNeedWrite) {
    await NodeFS.promises.mkdir(NodePath.dirname(targetNotesPath), { recursive: true });
    await NodeFS.promises.writeFile(targetNotesPath, releaseNotes, "utf8");
  }
  if (changelogNeedsUpdate) {
    await NodeFS.promises.writeFile(changelogPath, nextChangelog, "utf8");
  }

  for (const args of commands) {
    runGit(args, { inherit: true });
  }

  NodeProcess.stdout.write(`\nShipped ${tag}: committed [ci skip], tagged, and pushed.\n`);
  NodeProcess.stdout.write(
    `Once GitHub Release finishes, sync Windows + Linux artifacts to GitLab:\n  node scripts/sap-ade/release.mjs sync --tag ${tag} --wait\n`,
  );
}

function escapeTsSingleQuoted(value) {
  return String(value ?? "")
    .replaceAll("\\", "\\\\")
    .replaceAll("'", "\\'")
    .replace(/\r?\n/g, " ");
}

export function parseUserFacingReleaseNotes(markdownText) {
  const userFacing = String(markdownText ?? "").split(/<details\b/i)[0] ?? "";
  const lines = userFacing
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => line.trim());

  let summary = "";
  const bullets = [];

  for (const line of lines) {
    if (!line) continue;
    if (!summary) {
      const headlineMatch = /^\*\*v?\d+\.\d+\.\d+\*\*\s*[·—–-]\s*(.+)$/.exec(line);
      if (headlineMatch?.[1]) {
        summary = headlineMatch[1].trim();
        continue;
      }
    }
    if (line.startsWith("- ")) {
      const raw = line.slice(2).trim();
      const boldLead = /^\*\*([^*]+?)\*\*\.?\s*(.*)$/.exec(raw);
      if (boldLead) {
        const title = boldLead[1].replace(/\.$/, "").trim();
        const body = boldLead[2].trim();
        const combined = body ? `${title}: ${body}` : title;
        bullets.push(combined.replaceAll("**", "").replaceAll("`", ""));
      } else {
        bullets.push(raw.replaceAll("**", "").replaceAll("`", ""));
      }
    }
  }

  return { summary, bullets };
}

export function renderReleaseMetaTs(existingContent, { version }) {
  const cleanVersion = String(version ?? "")
    .trim()
    .replace(/^v/, "");
  if (!SEMVER_PATTERN.test(cleanVersion)) {
    throw new UsageError(`Invalid release version "${version}" for releaseMeta.ts.`);
  }
  const updated = String(existingContent).replace(
    /(export\s+const\s+TAKT_VERSION\s*=\s*['"])v?\d+\.\d+\.\d+(['"])/,
    `$1v${cleanVersion}$2`,
  );
  if (
    updated === existingContent &&
    !existingContent.includes(`'v${cleanVersion}'`) &&
    !existingContent.includes(`"v${cleanVersion}"`)
  ) {
    throw new UsageError("Could not locate TAKT_VERSION constant in releaseMeta.ts.");
  }
  return updated;
}

export function renderGettingStartedMd(
  existingContent,
  { version, tag, upstreamVersion, sidecarVersion, assets = [], githubRepo = DEFAULT_GITHUB_REPO },
) {
  const cleanVersion = String(version).trim().replace(/^v/, "");
  const downloadBase = `https://github.com/${githubRepo}/releases/download/${tag}`;
  const releaseUrl = `https://github.com/${githubRepo}/releases/tag/${tag}`;

  const winExe = assets.find((name) => /\.exe$/i.test(name)) ?? `T3-Code-${cleanVersion}-x64.exe`;
  const linuxAppImage = assets.find((name) => /\.AppImage$/i.test(name));
  const linuxDeb = assets.find((name) => /\.deb$/i.test(name));
  const linuxParts = [];
  if (linuxAppImage) {
    linuxParts.push(`[\`${linuxAppImage}\`](${downloadBase}/${linuxAppImage})`);
  }
  if (linuxDeb) {
    linuxParts.push(`[\`${linuxDeb}\`](${downloadBase}/${linuxDeb})`);
  }
  if (linuxParts.length === 0) {
    linuxParts.push(
      `[\`T3-Code-x86_64.AppImage\`](${downloadBase}/T3-Code-x86_64.AppImage)`,
      `[\`T3-Code-${cleanVersion}-amd64.deb\`](${downloadBase}/T3-Code-${cleanVersion}-amd64.deb)`,
    );
  }

  const macDmg = assets.find((name) => /\.dmg$/i.test(name));
  const macRow = macDmg
    ? `| **macOS arm64** | [\`${macDmg}\`](${downloadBase}/${macDmg}) | Apple Silicon DMG-образ со встроенным \`sap-ade-core\`, автообновление по \`latest-mac.yml\`. |`
    : "| **macOS arm64** | Опциональная сборка (не выпускается для patch-релизов) | См. последний доступный `.dmg` на странице релизов. |";

  const checksumAssets = assets
    .filter((name) => /^SHA256SUMS.*\.txt$/i.test(name))
    .toSorted((a, b) => a.localeCompare(b));
  const checksumList =
    checksumAssets.length > 0
      ? checksumAssets
      : macDmg
        ? ["SHA256SUMS-win-x64.txt", "SHA256SUMS-linux-x64.txt", "SHA256SUMS-mac-arm64.txt"]
        : ["SHA256SUMS-win-x64.txt", "SHA256SUMS-linux-x64.txt"];
  const checksumText = checksumList.map((name) => `\`${name}\``).join(", ");

  const sidecarSuffix = sidecarVersion
    ? `, со встроенным Go sidecar \`sap-ade-core v${String(sidecarVersion).replace(/^v/, "")}\``
    : "";

  const newSection = [
    `## Установка клиента (\`v${cleanVersion}\`)`,
    "",
    `Скачайте актуальный релиз **[Takt \`v${cleanVersion}\` на GitHub Releases](${releaseUrl})** (база T3 Code \`${upstreamVersion}\`${sidecarSuffix}):`,
    "",
    `| Платформа | Установочный пакет (\`v${cleanVersion}\`) | Особенности установки и автообновления |`,
    "| --- | --- | --- |",
    `| **Windows x64** | [\`${winExe}\`](${downloadBase}/${winExe}) | NSIS-установщик без прав администратора, встроенный \`sap-ade-core.exe\`, автообновление по \`latest.yml\`. |`,
    `| **Linux x64** | ${linuxParts.join(" · ")} | Для \`.AppImage\` выполните \`chmod +x\` (автообновление через \`latest-linux.yml\`). Пакет \`.deb\` добавляет ярлык в меню приложений. |`,
    macRow,
    "",
    `Контрольные суммы лежат рядом с пакетами (${checksumText}). Отдельно запускать \`sap-ade-core\` не нужно — клиент поднимает его на \`127.0.0.1\` и автоматически передаёт в MCP-конфигурацию агентов и субагентов.`,
  ].join("\n");

  const sectionPattern = /## Установка клиента[^\n]*\n[\s\S]*?(?=\n## |\s*$)/;
  if (!sectionPattern.test(existingContent)) {
    throw new UsageError('Could not locate "## Установка клиента" section in getting-started.md.');
  }
  return existingContent.replace(sectionPattern, `${newSection}\n`);
}

export function renderChangelogFeedVue(
  existingContent,
  {
    version,
    tag,
    previousVersion,
    sidecarVersion,
    summary,
    bullets,
    githubRepo = DEFAULT_GITHUB_REPO,
  },
) {
  const cleanVersion = String(version).trim().replace(/^v/, "");
  const releaseUrl = `https://github.com/${githubRepo}/releases/tag/${tag}`;
  if (
    existingContent.includes(releaseUrl) ||
    existingContent.includes(`title: 'Takt ${cleanVersion}:`)
  ) {
    throw new UsageError(
      `ChangelogFeed.vue already contains an entry for Takt ${cleanVersion} (${tag}).`,
    );
  }

  const arrayMarker = "const releases: ReleaseItem[] = [\n";
  const markerIndex = existingContent.indexOf(arrayMarker);
  if (markerIndex === -1) {
    throw new UsageError("Could not locate releases array in ChangelogFeed.vue.");
  }

  const head = existingContent.slice(0, markerIndex + arrayMarker.length);
  let tail = existingContent.slice(markerIndex + arrayMarker.length);

  const normalizedPrev = previousVersion
    ? `v${String(previousVersion).trim().replace(/^v/, "")}`
    : null;
  if (normalizedPrev) {
    tail = tail.replace(/version:\s*TAKT_VERSION,/, `version: '${normalizedPrev}',`);
  }
  tail = tail.replace(/subtitle:\s*'Актуальная версия',/, "subtitle: 'Предыдущая версия',");
  tail = tail.replace(/isCurrent:\s*true,/, "isCurrent: false,");

  const cleanSidecar = sidecarVersion ? String(sidecarVersion).trim().replace(/^v/, "") : "";
  const metaText = cleanSidecar
    ? `Takt ${cleanVersion}  ·  Sidecar v${cleanSidecar}`
    : `Takt ${cleanVersion}`;
  const titleText = summary
    ? `Takt ${cleanVersion}: ${summary}`
    : `Takt ${cleanVersion}: обновления и исправления`;
  const effectiveBullets =
    bullets && bullets.length > 0
      ? bullets
      : [`Технический релиз и обновления сборки для Takt ${cleanVersion}.`];

  const entryLines = [
    "  {",
    "    version: TAKT_VERSION,",
    "    subtitle: 'Актуальная версия',",
    `    meta: '${escapeTsSingleQuoted(metaText)}',`,
    `    title: '${escapeTsSingleQuoted(titleText)}',`,
    `    releaseUrl: '${escapeTsSingleQuoted(releaseUrl)}',`,
    "    isCurrent: true,",
    "    bullets: [",
    ...effectiveBullets.map((item) => `      '${escapeTsSingleQuoted(item)}',`),
    "    ],",
    "  },",
    "",
  ].join("\n");

  return `${head}${entryLines}${tail}`;
}

export async function renderDocsFiles({
  version,
  tag,
  upstreamVersion,
  docsDir,
  assets,
  repoRoot = REPO_ROOT,
  githubRepo = DEFAULT_GITHUB_REPO,
  dryRun = false,
}) {
  const cleanVersion = String(version ?? "")
    .trim()
    .replace(/^v/, "");
  if (!SEMVER_PATTERN.test(cleanVersion)) {
    throw new UsageError(`Invalid release version "${version}". Expected clean SemVer X.Y.Z.`);
  }
  if (!docsDir) {
    throw new UsageError("render-docs requires --docs-dir <path>.");
  }
  const resolvedDocsDir = NodePath.resolve(docsDir);
  const resolvedUpstream = upstreamVersion ?? parseUpstreamBaseVersion(repoRoot);
  const resolvedTag = tag ?? formatReleaseTag(cleanVersion, resolvedUpstream);

  const notesPath = NodePath.join(repoRoot, "docs", "sap-ade", "releases", `${cleanVersion}.md`);
  if (!NodeFS.existsSync(notesPath)) {
    throw new UsageError(
      `Missing release notes at ${NodePath.relative(repoRoot, notesPath)} for version ${cleanVersion}.`,
    );
  }
  const notesMarkdown = await NodeFS.promises.readFile(notesPath, "utf8");
  const { summary, bullets } = parseUserFacingReleaseNotes(notesMarkdown);

  let sidecarVersion;
  try {
    sidecarVersion = validateReleaseSidecarLock(repoRoot).version;
  } catch {
    sidecarVersion = undefined;
  }

  const releaseMetaPath = NodePath.join(
    resolvedDocsDir,
    "docs",
    ".vitepress",
    "theme",
    "releaseMeta.ts",
  );
  const gettingStartedPath = NodePath.join(resolvedDocsDir, "docs", "guide", "getting-started.md");
  const changelogFeedPath = NodePath.join(
    resolvedDocsDir,
    "docs",
    ".vitepress",
    "theme",
    "components",
    "ChangelogFeed.vue",
  );

  for (const filePath of [releaseMetaPath, gettingStartedPath, changelogFeedPath]) {
    if (!NodeFS.existsSync(filePath)) {
      throw new UsageError(`Expected docs file not found: ${filePath}`);
    }
  }

  const [existingMeta, existingGettingStarted, existingChangelogFeed] = await Promise.all([
    NodeFS.promises.readFile(releaseMetaPath, "utf8"),
    NodeFS.promises.readFile(gettingStartedPath, "utf8"),
    NodeFS.promises.readFile(changelogFeedPath, "utf8"),
  ]);

  const prevVersionMatch = /TAKT_VERSION\s*=\s*['"](v?\d+\.\d+\.\d+)['"]/.exec(existingMeta);
  const previousVersion = prevVersionMatch?.[1];

  const nextMeta = renderReleaseMetaTs(existingMeta, { version: cleanVersion });
  const nextGettingStarted = renderGettingStartedMd(existingGettingStarted, {
    version: cleanVersion,
    tag: resolvedTag,
    upstreamVersion: resolvedUpstream,
    sidecarVersion,
    assets,
    githubRepo,
  });
  const nextChangelogFeed = renderChangelogFeedVue(existingChangelogFeed, {
    version: cleanVersion,
    tag: resolvedTag,
    previousVersion,
    sidecarVersion,
    summary,
    bullets,
    githubRepo,
  });

  if (!dryRun) {
    await Promise.all([
      NodeFS.promises.writeFile(releaseMetaPath, nextMeta, "utf8"),
      NodeFS.promises.writeFile(gettingStartedPath, nextGettingStarted, "utf8"),
      NodeFS.promises.writeFile(changelogFeedPath, nextChangelogFeed, "utf8"),
    ]);
  }

  return {
    version: cleanVersion,
    tag: resolvedTag,
    previousVersion,
    dryRun,
    files: [releaseMetaPath, gettingStartedPath, changelogFeedPath],
  };
}

function resolveReleaseAssetsForDocs({ tag, assetsCsv, githubRepo = DEFAULT_GITHUB_REPO }) {
  if (assetsCsv !== undefined) {
    return String(assetsCsv)
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  const result = NodeChildProcess.spawnSync(
    "gh",
    ["release", "view", tag, "--repo", githubRepo, "--json", "assets"],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  if (result.error) {
    throw new Error(`Failed to execute gh: ${result.error.message}`, { cause: result.error });
  }
  if (result.status !== 0) {
    throw new Error(
      `Could not fetch assets for ${tag} from ${githubRepo} via gh (pass --assets <csv> to run offline): ${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  const parsed = JSON.parse(result.stdout || "{}");
  return Array.isArray(parsed.assets)
    ? parsed.assets.map((entry) => entry?.name).filter((name) => typeof name === "string")
    : [];
}

async function runRenderDocs(config) {
  if (!config.version) {
    throw new UsageError("render-docs requires --version <X.Y.Z>.");
  }
  if (!config.docsDir) {
    throw new UsageError("render-docs requires --docs-dir <path>.");
  }
  const upstream = config.upstream ?? parseUpstreamBaseVersion();
  const tag = config.tag ?? formatReleaseTag(config.version, upstream);
  const assets = resolveReleaseAssetsForDocs({
    tag,
    assetsCsv: config.assets,
    githubRepo: DEFAULT_GITHUB_REPO,
  });
  const outcome = await renderDocsFiles({
    version: config.version,
    tag,
    upstreamVersion: upstream,
    docsDir: config.docsDir,
    assets,
    dryRun: config.dryRun,
  });
  const prefix = config.dryRun ? "[dry-run] " : "";
  NodeProcess.stdout.write(
    `${prefix}Updated takt-docs for v${outcome.version} (${outcome.tag}):\n` +
      outcome.files.map((filePath) => `  - ${filePath}\n`).join(""),
  );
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
  if (config.command === "ship") return runShip(config);
  if (config.command === "sync") return runSync(config);
  if (config.command === "render-docs") return runRenderDocs(config);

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
