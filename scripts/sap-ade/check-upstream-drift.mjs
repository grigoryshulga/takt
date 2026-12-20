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
const UPSTREAM_MERGE_SUBJECT_RE =
  /^(?:Merge branch ['"]?sync\/upstream-[^\s'"]+['"]?|chore\(upstream\):\s*merge\b)/i;
const JUSTIFICATION_LABELS = new Set(["upstream-change", "upstream-approved", "seam-change"]);
const JUSTIFICATION_PATTERNS = [
  { label: "Upstream-Change", pattern: /\bupstream-change\s*:\s*\S+/i },
  { label: "Upstream-Touch", pattern: /\bupstream-touch\s*:\s*\S+/i },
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

export const ISOLATED_FILES = new Set([".gitlab-ci.yml", "CHANGELOG.md", "t3.json"]);

// Additional drift-guard-only allowlist (path -> reason). Keep empty unless a file
// intentionally differs from seam-budget exemptions.
export const UPSTREAM_DRIFT_ALLOWLIST = new Map();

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
    } else if (arg === "--staged" || arg === "--cached") {
      staged = true;
    } else if (arg === "--base") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--base requires a value that does not start with -.");
      }
      base = next;
      i += 1;
    } else if (arg.startsWith("--base=")) {
      const value = arg.slice("--base=".length).trim();
      if (!value) throw new Error("--base requires a non-empty value.");
      base = value;
    } else if (arg === "--head") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--head requires a value that does not start with -.");
      }
      head = next;
      i += 1;
    } else if (arg.startsWith("--head=")) {
      const value = arg.slice("--head=".length).trim();
      if (!value) throw new Error("--head requires a non-empty value.");
      head = value;
    } else if (arg === "--upstream-base") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--upstream-base requires a value that does not start with -.");
      }
      upstreamBase = next;
      i += 1;
    } else if (arg.startsWith("--upstream-base=")) {
      const value = arg.slice("--upstream-base=".length).trim();
      if (!value) throw new Error("--upstream-base requires a non-empty value.");
      upstreamBase = value;
    } else if (arg === "--branch") {
      const next = argv[i + 1];
      if (!next || next.startsWith("-")) {
        throw new Error("--branch requires a value that does not start with -.");
      }
      branch = next;
      i += 1;
    } else if (arg.startsWith("--branch=")) {
      const value = arg.slice("--branch=".length).trim();
      if (!value) throw new Error("--branch requires a non-empty value.");
      branch = value;
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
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
  const driftAllow = UPSTREAM_DRIFT_ALLOWLIST.get(filePath);
  if (driftAllow !== undefined) return driftAllow;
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
  const isMerge = Array.isArray(commit.parents) && commit.parents.length >= 2;
  if (isMerge && UPSTREAM_MERGE_SUBJECT_RE.test(commit.subject.trim())) {
    return true;
  }
  return /^chore\(upstream\):\s*merge\b/i.test(commit.subject.trim());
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

function resolveBaseRef(explicitBase, env, cwd) {
  if (explicitBase) {
    if (!commitExists(explicitBase, cwd)) {
      throw new Error(`Base ref does not resolve to a commit: ${explicitBase}`);
    }
    return { ref: explicitBase, source: "cli" };
  }
  const candidates = [
    { ref: env.CI_MERGE_REQUEST_DIFF_BASE_SHA, source: "CI_MERGE_REQUEST_DIFF_BASE_SHA" },
    { ref: env.CI_COMMIT_BEFORE_SHA, source: "CI_COMMIT_BEFORE_SHA" },
    { ref: "origin/main", source: "origin/main" },
    { ref: "HEAD~1", source: "HEAD~1" },
  ];
  for (const candidate of candidates) {
    if (isUsableSha(candidate.ref) && commitExists(candidate.ref, cwd)) {
      return { ref: candidate.ref.trim(), source: candidate.source };
    }
  }
  return null;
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
    return {
      ok: true,
      skipped: true,
      reason: `upstream-sync-branch:${branch}`,
      branch,
      base: null,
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

  const resolvedBase = resolveBaseRef(explicitBase, env, cwd);
  if (!resolvedBase) {
    return {
      ok: true,
      skipped: true,
      reason: "no-resolvable-base",
      branch,
      base: null,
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

  const base = resolvedBase.ref;
  if (!commitExists(upstreamBase, cwd)) {
    throw new Error(`Upstream base ref does not resolve to a commit: ${upstreamBase}`);
  }

  const commits = staged
    ? []
    : parseCommitLog(
        runGit(["log", "--format=%H%x1f%P%x1f%s%x1f%b%x1e", `${base}..${head}`], {
          cwd,
        }).stdout,
      );

  const syncMerge = commits.find((commit) => isUpstreamMergeCommit(commit));
  if (syncMerge) {
    return {
      ok: true,
      skipped: true,
      reason: `upstream-merge:${syncMerge.sha.slice(0, 10)}`,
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
