#!/usr/bin/env node
// Fails when an MR or push modifies existing upstream T3Code files outside
// isolated SAP ADE paths and seam-budget exemptions without an explicit
// justification marker, while skipping planned upstream sync branches and merges.
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import {
  EXEMPT_UPSTREAM_FILES,
  EXEMPT_UPSTREAM_PREFIXES,
  GENERATED_FILES,
} from "./seam-budget-config.mjs";

const ZERO_SHA = "0000000000000000000000000000000000000000";
const DEFAULT_UPSTREAM_BASE = "v0.1.17";
const SYNC_BRANCH_RE = /^sync\/upstream-/i;
const UPSTREAM_MERGE_SUBJECT_RE = /^Merge branch ['"]?sync\/upstream-[^\s'"]+['"]?/i;
const UPSTREAM_SYNC_COMMIT_RE =
  /^(?:chore\(upstream\):\s*merge|chore\(sap-ade\):\s*sync upstream)\b/i;
const JUSTIFICATION_LABELS = new Set(["upstream-change", "upstream-approved", "seam-change"]);
const JUSTIFICATION_PATTERNS = [
  { label: "Upstream-Change", pattern: /^[ \t]*upstream-change[ \t]*:[ \t]*\S+/im },
  { label: "Upstream-Touch", pattern: /^[ \t]*upstream-touch[ \t]*:[ \t]*\S+/im },
  { label: "[upstream-change]", pattern: /\[upstream-change\]/i },
  { label: "[seam-change]", pattern: /\[seam-change\]/i },
];

export const ISOLATED_PREFIXES = [
  "packages/sap-ade-",
  "packages/source-control-sap/",
  "packages/issue-tracker-sap-transport/",
  "apps/web/src/sapAde",
  "apps/server/src/sapAde",
  "scripts/sap-ade/",
  "scripts/scenarios/sap-ade-",
  "docs/sap-ade/",
  ".agents/",
  ".gitlab/",
  ".github/workflows/sap-ade-",
];

export const ISOLATED_FILES = new Set([".gitlab-ci.yml", "CHANGELOG.md"]);

function readFlagValue(argv, index, flag) {
  const arg = argv[index];
  if (arg === flag) {
    const next = argv[index + 1];
    if (!next || next.startsWith("-")) {
      throw new Error(`${flag} requires a value that does not start with -.`);
    }
    return { value: next, nextIndex: index + 1 };
  }
  const prefix = `${flag}=`;
  if (arg.startsWith(prefix)) {
    const value = arg.slice(prefix.length).trim();
    if (!value) throw new Error(`${flag} requires a non-empty value.`);
    return { value, nextIndex: index };
  }
  return null;
}

export function parseDriftGuardArgs(argv = []) {
  let base;
  let head = "HEAD";
  let upstreamBase;
  let branch;
  let json = false;
  let staged = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") {
      json = true;
      continue;
    }
    if (arg === "--staged" || arg === "--cached") {
      staged = true;
      continue;
    }
    const baseFlag = readFlagValue(argv, i, "--base");
    if (baseFlag) {
      base = baseFlag.value;
      i = baseFlag.nextIndex;
      continue;
    }
    const headFlag = readFlagValue(argv, i, "--head");
    if (headFlag) {
      head = headFlag.value;
      i = headFlag.nextIndex;
      continue;
    }
    const upstreamBaseFlag = readFlagValue(argv, i, "--upstream-base");
    if (upstreamBaseFlag) {
      upstreamBase = upstreamBaseFlag.value;
      i = upstreamBaseFlag.nextIndex;
      continue;
    }
    const branchFlag = readFlagValue(argv, i, "--branch");
    if (branchFlag) {
      branch = branchFlag.value;
      i = branchFlag.nextIndex;
      continue;
    }
    throw new Error(`Unknown option: ${arg}`);
  }

  return { base, head, upstreamBase, branch, json, staged };
}

export function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function isIsolatedPath(rawPath) {
  const filePath = normalizePath(rawPath);
  if (ISOLATED_FILES.has(filePath)) return true;
  return ISOLATED_PREFIXES.some((prefix) => filePath.startsWith(prefix));
}

export function resolveExemptReason(rawPath) {
  const filePath = normalizePath(rawPath);
  const exact = EXEMPT_UPSTREAM_FILES.get(filePath);
  if (exact !== undefined) return exact;
  for (const [prefix, reason] of EXEMPT_UPSTREAM_PREFIXES) {
    if (filePath.startsWith(prefix)) return reason;
  }
  return undefined;
}

export function isSyncBranch(branchName) {
  return typeof branchName === "string" && SYNC_BRANCH_RE.test(branchName.trim());
}

export function isUpstreamMergeCommit(commit) {
  if (!commit || typeof commit.subject !== "string") return false;
  const subject = commit.subject.trim();
  const isMerge = Array.isArray(commit.parents) && commit.parents.length >= 2;
  if (isMerge && UPSTREAM_MERGE_SUBJECT_RE.test(subject)) {
    return true;
  }
  return UPSTREAM_SYNC_COMMIT_RE.test(subject);
}

export function findJustification({ labels = "", texts = [] } = {}) {
  const parsedLabels = String(labels)
    .split(",")
    .map((label) => label.trim().toLowerCase())
    .filter((label) => label.length > 0);
  for (const label of parsedLabels) {
    if (JUSTIFICATION_LABELS.has(label)) {
      return `label:${label}`;
    }
  }
  for (const text of texts) {
    if (typeof text !== "string" || text.length === 0) continue;
    for (const { label, pattern } of JUSTIFICATION_PATTERNS) {
      if (pattern.test(text)) {
        return label;
      }
    }
  }
  return null;
}

export function parseNameStatus(output) {
  const entries = [];
  for (const line of String(output).split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split("\t");
    const status = parts[0] ?? "";
    const filePath = parts.slice(1).join("\t");
    if (!status || !filePath) continue;
    entries.push({ status, path: normalizePath(filePath) });
  }
  return entries;
}

export function parseCommitLog(output) {
  const commits = [];
  for (const record of String(output).split("\x1e")) {
    const cleaned = record.trim();
    if (!cleaned) continue;
    const [sha = "", parentLine = "", subject = "", body = ""] = cleaned.split("\x1f");
    const parents = parentLine
      .trim()
      .split(/\s+/)
      .filter((part) => part.length > 0);
    commits.push({ sha: sha.trim(), parents, subject: subject.trim(), body: body.trim() });
  }
  return commits;
}

export function classifyChanges(entries, existedAtUpstreamBase) {
  const isolated = [];
  const generated = [];
  const exempt = [];
  const upstreamTouched = [];
  const newNonIsolated = [];

  for (const entry of entries) {
    if (GENERATED_FILES.has(entry.path)) {
      generated.push(entry);
      continue;
    }
    if (isIsolatedPath(entry.path)) {
      isolated.push(entry);
      continue;
    }
    const exemptReason = resolveExemptReason(entry.path);
    if (exemptReason !== undefined) {
      exempt.push({ ...entry, reason: exemptReason });
      continue;
    }
    if (existedAtUpstreamBase(entry.path)) {
      upstreamTouched.push(entry);
    } else {
      newNonIsolated.push(entry);
    }
  }

  return { isolated, generated, exempt, upstreamTouched, newNonIsolated };
}

function runGit(args, { cwd, allowFailure = false } = {}) {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(" ")} failed: ${(result.stderr ?? "").trim()}`);
  }
  return result;
}

function isUsableSha(value) {
  return typeof value === "string" && value.trim().length > 0 && value.trim() !== ZERO_SHA;
}

function commitExists(ref, cwd) {
  if (!ref || ref === ZERO_SHA) return false;
  return (
    runGit(["rev-parse", "--verify", `${ref}^{commit}`], { cwd, allowFailure: true }).status === 0
  );
}

function resolveBranch(explicitBranch, env, cwd) {
  if (explicitBranch) return explicitBranch;
  if (env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME) return env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME;
  if (env.CI_COMMIT_BRANCH) return env.CI_COMMIT_BRANCH;
  const result = runGit(["rev-parse", "--abbrev-ref", "HEAD"], { cwd, allowFailure: true });
  return result.status === 0 ? result.stdout.trim() : "";
}

function resolveBaseRef(explicitBase, env, cwd, staged) {
  if (explicitBase) {
    if (!commitExists(explicitBase, cwd)) {
      throw new Error(`Base ref does not resolve to a commit: ${explicitBase}`);
    }
    return { ref: explicitBase, source: "cli" };
  }
  if (staged && commitExists("HEAD", cwd)) {
    return { ref: "HEAD", source: "HEAD" };
  }
  if (env.CI === "true" && isUsableSha(env.CI_MERGE_REQUEST_DIFF_BASE_SHA)) {
    const mrBase = env.CI_MERGE_REQUEST_DIFF_BASE_SHA.trim();
    if (!commitExists(mrBase, cwd)) {
      throw new Error(`CI_MERGE_REQUEST_DIFF_BASE_SHA does not resolve to a commit: ${mrBase}`);
    }
    return { ref: mrBase, source: "CI_MERGE_REQUEST_DIFF_BASE_SHA" };
  }
  const candidates = [
    { ref: env.CI_MERGE_REQUEST_DIFF_BASE_SHA, source: "CI_MERGE_REQUEST_DIFF_BASE_SHA" },
    { ref: env.CI_COMMIT_BEFORE_SHA, source: "CI_COMMIT_BEFORE_SHA" },
    { ref: "origin/main", source: "origin/main" },
    ...(env.CI === "true" ? [] : [{ ref: "HEAD~1", source: "HEAD~1" }]),
  ];
  for (const candidate of candidates) {
    if (isUsableSha(candidate.ref) && commitExists(candidate.ref, cwd)) {
      return { ref: candidate.ref.trim(), source: candidate.source };
    }
  }
  return null;
}

function makeSkippedReport({ reason, branch, base = null, upstreamBase, staged }) {
  return {
    ok: true,
    skipped: true,
    reason,
    branch,
    base,
    upstreamBase,
    staged,
    upstreamTouched: [],
    newNonIsolated: [],
    exempt: [],
    isolated: [],
    generated: [],
    justification: null,
  };
}

export function runDriftGuard({
  base: explicitBase,
  head = "HEAD",
  upstreamBase: explicitUpstreamBase,
  branch: explicitBranch,
  staged = false,
  cwd = NodeProcess.cwd(),
  env = NodeProcess.env,
} = {}) {
  const upstreamBase = explicitUpstreamBase || env.SAP_ADE_BASE_TAG || DEFAULT_UPSTREAM_BASE;
  const branch = resolveBranch(explicitBranch, env, cwd);

  if (isSyncBranch(branch)) {
    return makeSkippedReport({
      reason: `upstream-sync-branch:${branch}`,
      branch,
      upstreamBase,
      staged,
    });
  }

  // Post-merge pipelines on the default branch lack CI_MERGE_REQUEST_* labels and
  // descriptions; MR pipelines already enforced the drift guard before merge.
  const defaultBranch = env.CI_DEFAULT_BRANCH || "main";
  if (env.CI === "true" && !env.CI_MERGE_REQUEST_IID && branch === defaultBranch) {
    return makeSkippedReport({
      reason: `default-branch-post-merge:${branch}`,
      branch,
      upstreamBase,
      staged,
    });
  }

  const resolvedBase = resolveBaseRef(explicitBase, env, cwd, staged);
  if (!resolvedBase) {
    return makeSkippedReport({
      reason: "no-resolvable-base",
      branch,
      upstreamBase,
      staged,
    });
  }

  const base = resolvedBase.ref;
  if (!commitExists(upstreamBase, cwd)) {
    throw new Error(`Upstream base ref does not resolve to a commit: ${upstreamBase}`);
  }

  const commits =
    base === head
      ? []
      : parseCommitLog(
          runGit(["log", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", `${base}..${head}`], {
            cwd,
          }).stdout,
        );

  const syncMerge = commits.find((commit) => isUpstreamMergeCommit(commit));
  if (syncMerge) {
    return makeSkippedReport({
      reason: `upstream-merge:${syncMerge.sha.slice(0, 10)}`,
      branch,
      base,
      upstreamBase,
      staged,
    });
  }

  const diffArgs = staged
    ? ["diff", "--cached", "--name-status", "--no-renames", base]
    : ["diff", "--name-status", "--no-renames", `${base}...${head}`];
  const entries = parseNameStatus(runGit(diffArgs, { cwd }).stdout);

  const existedAtUpstreamBase = (filePath) =>
    runGit(["cat-file", "-e", `${upstreamBase}:${filePath}`], { cwd, allowFailure: true })
      .status === 0;

  const classified = classifyChanges(entries, existedAtUpstreamBase);

  const justification = findJustification({
    labels: env.CI_MERGE_REQUEST_LABELS,
    texts: [
      env.CI_MERGE_REQUEST_TITLE,
      env.CI_MERGE_REQUEST_DESCRIPTION,
      env.CI_COMMIT_MESSAGE,
      ...commits.flatMap((commit) => [commit.subject, commit.body]),
    ],
  });

  const ok = classified.upstreamTouched.length === 0 || justification !== null;

  return {
    ok,
    skipped: false,
    reason: ok
      ? classified.upstreamTouched.length > 0
        ? "justified-upstream-touch"
        : "clean"
      : "unapproved-upstream-drift",
    branch,
    base,
    baseSource: resolvedBase.source,
    upstreamBase,
    staged,
    justification,
    upstreamTouched: classified.upstreamTouched,
    newNonIsolated: classified.newNonIsolated,
    exempt: classified.exempt,
    isolated: classified.isolated,
    generated: classified.generated,
  };
}

export function formatTextReport(report) {
  const lines = [];
  if (report.skipped) {
    lines.push(`Upstream drift guard: skipped (${report.reason}).`);
    return lines.join("\n");
  }
  const scope = `${report.base}...${report.staged ? "INDEX" : "HEAD"} (upstream base ${report.upstreamBase})`;
  if (report.upstreamTouched.length === 0) {
    lines.push(
      `Upstream drift guard OK: 0 unisolated upstream edits in ${scope} (${report.isolated.length} isolated, ${report.exempt.length} exempt, ${report.generated.length} generated, ${report.newNonIsolated.length} new non-isolated).`,
    );
  } else if (report.ok) {
    lines.push(
      `Upstream drift guard OK (justified via ${report.justification}): ${report.upstreamTouched.length} upstream file(s) touched in ${scope}.`,
    );
    for (const file of report.upstreamTouched) {
      lines.push(`  [${file.status}] ${file.path}`);
    }
  } else {
    lines.push(
      `Upstream drift guard FAILED: ${report.upstreamTouched.length} unapproved upstream file(s) touched in ${scope}.`,
    );
    for (const file of report.upstreamTouched) {
      lines.push(`  [${file.status}] ${file.path}`);
    }
    lines.push(
      "Add 'Upstream-Change: <reason>' to the commit message / MR title, apply label 'upstream-change', or add a documented exemption in scripts/sap-ade/seam-budget-config.mjs.",
    );
  }
  if (report.newNonIsolated.length > 0) {
    lines.push(`New non-isolated files (advisory): ${report.newNonIsolated.length}`);
    for (const file of report.newNonIsolated) {
      lines.push(`  [new] ${file.path}`);
    }
  }
  return lines.join("\n");
}

function main() {
  let args;
  try {
    args = parseDriftGuardArgs(NodeProcess.argv.slice(2));
  } catch (error) {
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(2);
  }

  let report;
  try {
    report = runDriftGuard(args);
  } catch (error) {
    NodeProcess.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    NodeProcess.exit(2);
  }

  if (args.json) {
    NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    const stream = report.ok ? NodeProcess.stdout : NodeProcess.stderr;
    stream.write(`${formatTextReport(report)}\n`);
  }
  NodeProcess.exit(report.ok ? 0 : 1);
}

const isMainModule =
  NodeProcess.argv[1] !== undefined &&
  NodePath.resolve(NodeProcess.argv[1]) === NodeURL.fileURLToPath(import.meta.url);

if (isMainModule) {
  main();
}
