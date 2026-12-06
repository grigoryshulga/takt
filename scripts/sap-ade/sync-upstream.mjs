#!/usr/bin/env node
// Merges a stable upstream T3 Code release tag into this SAP ADE fork, then
// proves the seam budget and packaging still hold. It never pushes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import { GENERATED_FILES, RED_ZONE } from "./seam-budget-config.mjs";

const DEFAULT_REMOTE = "upstream";
const DEFAULT_GATES = ["seam-budget", "desktop-packaging", "typecheck", "tests"];
const BACKUP_PREFIX = "refs/sap-ade-backups/pre-sync-";
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

const argv = NodeProcess.argv.slice(2);
const hasFlag = (name) => argv.includes(name);
const argumentValue = (name) => {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new UsageError(`${name} requires a value.`);
  }
  return value;
};

class UsageError extends Error {}

class SyncFailure extends Error {
  constructor(message, details = {}) {
    super(message);
    this.details = details;
  }
}

const JSON_OUTPUT = hasFlag("--json");
const HELP = hasFlag("--help") || hasFlag("-h");
const LIST = hasFlag("--list");
const DRY_RUN = hasFlag("--dry-run");
const NO_FETCH = hasFlag("--no-fetch");
const SKIP_GATES = hasFlag("--skip-gates");
const ALLOW_NIGHTLY = hasFlag("--allow-nightly");

const HELP_TEXT = `Merge an upstream T3 Code release tag into the SAP ADE fork.

Usage:
  node scripts/sap-ade/sync-upstream.mjs --tag <vX.Y.Z> [options]
  node scripts/sap-ade/sync-upstream.mjs --list [options]

Options:
  --tag <vX.Y.Z>       Release tag to merge. Nightly tags need --allow-nightly.
  --list               List release tags available for syncing, then exit.
  --remote <name>      Git remote to fetch tags from (default: ${DEFAULT_REMOTE}).
  --repo <dir>         Repository to operate on (default: current directory).
  --no-fetch           Skip "git fetch <remote> --tags"; use local refs.
  --dry-run            Preview the merge with git merge-tree; changes nothing.
  --skip-gates         Skip verification gates (debugging only).
  --gate <name>        Run only the named gate (repeatable): ${DEFAULT_GATES.join(", ")}.
  --allow-nightly      Permit a nightly pre-release tag.
  --regen-cmd <cmd>    Command that regenerates generated files (testing hook).
  --json               Print one machine-readable JSON report.
  --help               Show this help.

Safety:
  Refuses a dirty working tree unless --dry-run. Creates the backup ref
  ${BACKUP_PREFIX}<timestamp> at HEAD before merging. Never pushes.

Exit codes:
  0 success, 1 failed merge or gate, 2 usage or pre-flight error.`;

const progress = (message) => {
  const stream = JSON_OUTPUT ? NodeProcess.stderr : NodeProcess.stdout;
  stream.write(`${message}\n`);
};

const validateTag = (tag, allowNightly) => {
  if (!RELEASE_TAG.test(tag)) {
    throw new UsageError(
      `Invalid tag "${tag}". Expected a semver-like release tag such as v0.1.15.`,
    );
  }
  const prerelease = tag.includes("-") ? tag.slice(tag.indexOf("-") + 1) : "";
  if (prerelease.length > 0 && /nightly/i.test(prerelease) && !allowNightly) {
    throw new UsageError(
      `Refusing nightly tag "${tag}" without --allow-nightly. Sync stable releases only.`,
    );
  }
  return tag;
};

const spawn = (command, args, options = {}) => {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    env: { ...NodeProcess.env, ...options.env },
    maxBuffer: 64 * 1024 * 1024,
    shell: options.shell ?? false,
  });
  return {
    status: result.status ?? (result.error ? 1 : 0),
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
};

const git = (args, options = {}) => spawn("git", args, { cwd: options.cwd, env: options.env });

const asLines = (text) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

const resolveRepoRoot = (startDir) => {
  const result = git(["rev-parse", "--show-toplevel"], { cwd: startDir });
  if (result.status !== 0 || result.stdout.trim().length === 0) {
    throw new SyncFailure(`Not a git repository: ${startDir}`);
  }
  return result.stdout.trim();
};

const requireGit = (repoRoot, args, message) => {
  const result = git(args, { cwd: repoRoot });
  if (result.status !== 0) {
    throw new SyncFailure(message, {
      command: `git ${args.join(" ")}`,
      stderr: result.stderr.trim(),
    });
  }
  return result.stdout;
};

const timestamp = () =>
  new Date()
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d+Z$/, "Z");

const parseMergeTree = (stdout) => {
  const lines = stdout.split("\n");
  const tree = (lines[0] ?? "").trim();
  const blankIndex = lines.indexOf("");
  const conflictLines = blankIndex === -1 ? lines.slice(1) : lines.slice(1, blankIndex);
  return {
    tree,
    conflicts: conflictLines.map((line) => line.trim()).filter((line) => line.length > 0),
  };
};

const classifyConflicts = (conflicts) => ({
  generated: conflicts.filter((file) => GENERATED_FILES.has(file)),
  nonGenerated: conflicts.filter((file) => !GENERATED_FILES.has(file)),
});

const runDryRun = ({ repoRoot, tag, remote, noFetch, report }) => {
  const ref = tag;
  if (!noFetch) {
    progress(`Fetching tags from ${remote}...`);
    const fetch = git(["fetch", remote, "--tags"], { cwd: repoRoot });
    if (fetch.status !== 0) {
      throw new SyncFailure(`git fetch ${remote} --tags failed.`, {
        stderr: fetch.stderr.trim(),
      });
    }
    report.steps.push({ name: "fetch-tags", ok: true, remote });
  } else {
    report.steps.push({ name: "fetch-tags", ok: true, skipped: true });
  }

  const resolved = git(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], { cwd: repoRoot });
  if (resolved.status !== 0) {
    throw new SyncFailure(`Tag "${tag}" does not exist locally. Fetch tags or check the name.`);
  }
  const baseCommit = resolved.stdout.trim();
  report.baseCommit = baseCommit;
  report.steps.push({ name: "resolve-tag", ok: true, commit: baseCommit });

  const affected = asLines(
    requireGit(repoRoot, ["diff", "--name-only", "HEAD", baseCommit], "git diff failed."),
  );
  const mergeTree = git(["merge-tree", "--write-tree", "--name-only", "HEAD", baseCommit], {
    cwd: repoRoot,
  });
  if (mergeTree.status !== 0) {
    throw new SyncFailure("git merge-tree failed; the preview is not trustworthy.", {
      stderr: mergeTree.stderr.trim(),
    });
  }
  const parsed = parseMergeTree(mergeTree.stdout);
  const conflicts = classifyConflicts(parsed.conflicts);
  const redZoneTouched = affected.filter((file) => RED_ZONE.has(file));
  const feasible = conflicts.nonGenerated.length === 0 && redZoneTouched.length === 0;

  report.dryRun = true;
  report.feasible = feasible;
  report.affectedFiles = affected;
  report.conflicts = conflicts;
  report.redZoneTouched = redZoneTouched;
  report.generatedFiles = affected.filter((file) => GENERATED_FILES.has(file));
  report.plannedSteps = [
    `Create backup ref ${BACKUP_PREFIX}<timestamp> at HEAD`,
    `Merge ${tag} with --no-commit --no-ff`,
    "Auto-resolve generated-only conflicts, then regenerate and stage them",
    `Run gates: ${selectGates().join(", ") || "none"}`,
    "Commit the merge only after every gate passes",
  ];
  report.ok = feasible;
  report.steps.push({
    name: "merge-preview",
    ok: feasible,
    conflicts: conflicts.generated.length + conflicts.nonGenerated.length,
  });
  return feasible ? 0 : 1;
};

const selectGates = () => {
  if (SKIP_GATES) return [];
  const requested = [];
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === "--gate") {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new UsageError("--gate requires a value.");
      }
      requested.push(value);
    }
  }
  const unique = [...new Set(requested)];
  const unknown = unique.filter((gate) => !DEFAULT_GATES.includes(gate));
  if (unknown.length > 0) {
    throw new UsageError(
      `Unknown gate(s): ${unknown.join(", ")}. Known: ${DEFAULT_GATES.join(", ")}.`,
    );
  }
  return unique.length > 0 ? unique : DEFAULT_GATES;
};

const runCommandGate = (repoRoot, name, command, args) => {
  progress(`Gate ${name}: ${command} ${args.join(" ")}`);
  const result = spawn(command, args, { cwd: repoRoot });
  const summary = (
    result.stdout.trim().split("\n").at(-1) ??
    result.stderr.trim().split("\n").at(-1) ??
    ""
  ).slice(0, 400);
  return {
    name,
    ok: result.status === 0,
    exitCode: result.status,
    summary,
    stderr: result.status === 0 ? "" : result.stderr.trim().slice(-4000),
  };
};

const runJsonGate = (repoRoot, name, scriptRelativePath, scriptArgs) => {
  const scriptPath = NodePath.join(repoRoot, scriptRelativePath);
  if (!NodeFS.existsSync(scriptPath)) {
    return {
      name,
      ok: false,
      exitCode: null,
      summary: `missing ${scriptRelativePath}`,
      stderr: `Gate script not found: ${scriptRelativePath}`,
    };
  }
  progress(`Gate ${name}: node ${scriptRelativePath} ${scriptArgs.join(" ")}`);
  const result = spawn(NodeProcess.execPath, [scriptPath, ...scriptArgs], { cwd: repoRoot });
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return {
      name,
      ok: false,
      exitCode: result.status,
      summary: "gate did not print JSON",
      stderr: result.stderr.trim().slice(-4000),
    };
  }
  const summary =
    name === "seam-budget"
      ? `${parsed.upstreamLines}/${parsed.upstreamLineBudget} upstream lines, ${(parsed.redZoneViolations ?? []).length} red-zone files`
      : `${(parsed.checks ?? []).filter((entry) => entry.ok).length}/${(parsed.checks ?? []).length} checks passed`;
  return {
    name,
    ok: result.status === 0 && parsed.ok === true,
    exitCode: result.status,
    summary,
    stderr: result.status === 0 ? "" : result.stderr.trim().slice(-4000),
  };
};

const runGates = (repoRoot, tag) => {
  const results = [];
  for (const gate of selectGates()) {
    if (gate === "seam-budget") {
      results.push(
        runJsonGate(repoRoot, gate, "scripts/sap-ade/check-seam-budget.mjs", [
          "--base",
          tag,
          "--json",
        ]),
      );
    } else if (gate === "desktop-packaging") {
      results.push(
        runJsonGate(repoRoot, gate, "scripts/sap-ade/verify-desktop-packaging.mjs", ["--json"]),
      );
    } else if (gate === "typecheck") {
      const packages = ["@sap-ade/core", "@sap-ade/t3-adapter", "@sap-ade/ui"];
      for (const packageName of packages) {
        results.push(
          runCommandGate(repoRoot, `typecheck:${packageName}`, "pnpm", [
            "--filter",
            packageName,
            "typecheck",
          ]),
        );
      }
    } else if (gate === "tests") {
      const packages = ["@sap-ade/core", "@sap-ade/t3-adapter", "@sap-ade/ui"];
      for (const packageName of packages) {
        results.push(
          runCommandGate(repoRoot, `tests:${packageName}`, "pnpm", [
            "--filter",
            packageName,
            "test",
          ]),
        );
      }
      results.push(
        runCommandGate(repoRoot, "tests:seam", "pnpm", [
          "exec",
          "vp",
          "test",
          "run",
          "apps/server/src/sapAde.seam.test.ts",
          "packages/shared/src/FeatureFlags.test.ts",
        ]),
      );
    }
  }
  return results;
};

const abortMerge = (repoRoot) => {
  const result = git(["merge", "--abort"], { cwd: repoRoot });
  return result.status === 0;
};

const mergeHeadPath = (repoRoot) => {
  const result = git(["rev-parse", "--git-path", "MERGE_HEAD"], { cwd: repoRoot });
  if (result.status !== 0) return undefined;
  const value = result.stdout.trim();
  return NodePath.isAbsolute(value) ? value : NodePath.join(repoRoot, value);
};

const mergeInProgress = (repoRoot) => {
  const filePath = mergeHeadPath(repoRoot);
  return filePath !== undefined && NodeFS.existsSync(filePath);
};

const runList = ({ repoRoot, remote, noFetch, report }) => {
  if (!noFetch) {
    progress(`Fetching tags from ${remote}...`);
    requireGit(repoRoot, ["fetch", remote, "--tags"], `git fetch ${remote} --tags failed.`);
  }
  const output = requireGit(
    repoRoot,
    ["tag", "--list", "v*", "--sort=-v:refname"],
    "git tag failed.",
  );
  const tags = asLines(output)
    .filter((tag) => RELEASE_TAG.test(tag))
    .map((tag) => {
      const commit = git(["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], {
        cwd: repoRoot,
      });
      return {
        tag,
        commit: commit.stdout.trim(),
        nightly: /nightly/i.test(tag),
      };
    });
  report.list = true;
  report.tags = tags;
  report.ok = true;
  if (!JSON_OUTPUT) {
    for (const entry of tags) {
      NodeProcess.stdout.write(
        `${entry.tag} ${entry.commit.slice(0, 12)}${entry.nightly ? " (nightly)" : ""}\n`,
      );
    }
    if (tags.length === 0) NodeProcess.stdout.write("No release tags found.\n");
  }
  return 0;
};

const regenGeneratedFiles = (repoRoot, tag, conflictedGenerated, report) => {
  const injected = argumentValue("--regen-cmd") ?? NodeProcess.env.SAP_ADE_SYNC_REGEN_CMD;
  const steps = [];
  const runRegen = (label, command, args, options = {}) => {
    progress(`Regenerating: ${label}`);
    const result = spawn(command, args, { cwd: repoRoot, ...options });
    steps.push({ name: label, ok: result.status === 0, stderr: result.stderr.trim().slice(-2000) });
    if (result.status !== 0) {
      throw new SyncFailure(`Regeneration step "${label}" failed.`, {
        stderr: result.stderr.trim(),
      });
    }
  };

  if (injected !== undefined) {
    runRegen(injected, injected, [], { shell: true });
  } else {
    if (conflictedGenerated.includes("pnpm-lock.yaml")) {
      runRegen("pnpm-lock.yaml", "pnpm", ["install", "--no-frozen-lockfile"]);
    }
    if (conflictedGenerated.includes("apps/web/src/routeTree.gen.ts")) {
      runRegen("routeTree.gen.ts", "pnpm", ["--filter", "@t3tools/web", "build"]);
    }
  }

  const add = git(["add", "--", ...conflictedGenerated], { cwd: repoRoot });
  if (add.status !== 0) {
    throw new SyncFailure("Could not stage regenerated files.", { stderr: add.stderr.trim() });
  }
  report.steps.push({
    name: "regenerate-generated-files",
    ok: true,
    tag,
    files: conflictedGenerated,
    steps,
  });
};

const runRealSync = ({ repoRoot, tag, remote, noFetch, report }) => {
  const status = requireGit(repoRoot, ["status", "--porcelain"], "git status failed.");
  if (status.trim().length > 0) {
    throw new SyncFailure(
      "Working tree is dirty. Commit or stash your changes first (or use --dry-run).",
      { status: status.trim().split("\n").slice(0, 40) },
    );
  }
  report.steps.push({ name: "dirty-check", ok: true });

  if (!noFetch) {
    progress(`Fetching tags from ${remote}...`);
    requireGit(repoRoot, ["fetch", remote, "--tags"], `git fetch ${remote} --tags failed.`);
    report.steps.push({ name: "fetch-tags", ok: true, remote });
  } else {
    report.steps.push({ name: "fetch-tags", ok: true, skipped: true });
  }

  const resolved = git(["rev-parse", "--verify", "--quiet", `${tag}^{commit}`], { cwd: repoRoot });
  if (resolved.status !== 0) {
    throw new SyncFailure(`Tag "${tag}" does not exist locally. Fetch tags or check the name.`);
  }
  const baseCommit = resolved.stdout.trim();
  report.baseCommit = baseCommit;
  report.steps.push({ name: "resolve-tag", ok: true, commit: baseCommit });

  const backupRef = `${BACKUP_PREFIX}${timestamp()}`;
  requireGit(repoRoot, ["update-ref", backupRef, "HEAD"], "Could not create the backup ref.");
  report.backupRef = backupRef;
  report.rollbackCommand = `git reset --hard ${backupRef}`;
  progress(`Backup ref: ${backupRef}`);
  report.steps.push({ name: "backup-ref", ok: true, ref: backupRef });

  const merge = git(["merge", "--no-commit", "--no-ff", baseCommit], { cwd: repoRoot });
  if (mergeInProgress(repoRoot)) {
    report.steps.push({ name: "merge", ok: true, inProgress: true });
  } else if (merge.status === 0) {
    report.alreadyUpToDate = true;
    report.steps.push({ name: "merge", ok: true, alreadyUpToDate: true });
    progress(`Already up to date with ${tag}.`);
    const gates = runGates(repoRoot, tag);
    report.gates = gates;
    report.ok = gates.every((gate) => gate.ok);
    return report.ok ? 0 : 1;
  } else {
    throw new SyncFailure(`git merge ${tag} failed.`, { stderr: merge.stderr.trim() });
  }

  const conflictOutput = git(["diff", "--name-only", "--diff-filter=U"], { cwd: repoRoot });
  const conflicts = asLines(conflictOutput.stdout);
  const classified = classifyConflicts(conflicts);
  report.conflicts = classified;

  if (conflicts.length > 0) {
    if (classified.nonGenerated.length > 0) {
      const aborted = abortMerge(repoRoot);
      report.mergeAborted = aborted;
      throw new SyncFailure(
        `Merge conflicts in non-generated files: ${classified.nonGenerated.join(", ")}`,
        {
          conflictFiles: classified.nonGenerated,
          recovery: [
            "Nothing was committed and the merge was aborted.",
            `Resolve manually: git merge ${tag}`,
            "Then rerun: node scripts/sap-ade/sync-upstream.mjs --tag " + tag + " --no-fetch",
            `Rollback if needed: git reset --hard ${backupRef}`,
          ],
        },
      );
    }

    progress(`Auto-resolving generated-file conflicts: ${classified.generated.join(", ")}`);
    for (const file of classified.generated) {
      const checkout = git(["checkout", "--ours", "--", file], { cwd: repoRoot });
      if (checkout.status !== 0) {
        abortMerge(repoRoot);
        throw new SyncFailure(`Could not take --ours for generated file ${file}.`, {
          stderr: checkout.stderr.trim(),
        });
      }
    }
    try {
      regenGeneratedFiles(repoRoot, tag, classified.generated, report);
    } catch (error) {
      const aborted = abortMerge(repoRoot);
      report.mergeAborted = aborted;
      throw error;
    }
    const remaining = asLines(
      requireGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"], "git diff failed."),
    );
    if (remaining.length > 0) {
      const aborted = abortMerge(repoRoot);
      report.mergeAborted = aborted;
      throw new SyncFailure("Generated files are still conflicted after regeneration.", {
        conflictFiles: remaining,
      });
    }
  }

  const gates = runGates(repoRoot, tag);
  report.gates = gates;
  if (!gates.every((gate) => gate.ok)) {
    report.skippedCommit = true;
    report.ok = false;
    report.recovery = [
      "Merge is staged but not committed because a gate failed.",
      `Inspect: git status`,
      `Retry gates after fixing, then commit: git commit --no-edit`,
      `Rollback: git reset --hard ${backupRef}`,
    ];
    return 1;
  }

  const commit = git(["commit", "--no-edit", "-m", `chore(sap-ade): sync upstream ${tag}`], {
    cwd: repoRoot,
  });
  if (commit.status !== 0) {
    throw new SyncFailure("Gates passed but committing the merge failed.", {
      stderr: commit.stderr.trim(),
    });
  }
  const sha = requireGit(
    repoRoot,
    ["rev-parse", "HEAD"],
    "Could not read the merge commit.",
  ).trim();
  report.commit = sha;
  report.steps.push({ name: "commit", ok: true, commit: sha });
  report.ok = true;
  return 0;
};

const main = () => {
  const report = {
    ok: false,
    dryRun: DRY_RUN,
    noFetch: NO_FETCH,
    skipGates: SKIP_GATES,
    gates: [],
    steps: [],
  };

  if (HELP) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  let repoRoot;
  try {
    repoRoot = resolveRepoRoot(argumentValue("--repo") ?? NodeProcess.cwd());
    const remote = argumentValue("--remote") ?? DEFAULT_REMOTE;
    report.remote = remote;
    report.repoRoot = repoRoot;

    if (LIST) {
      const code = runList({ repoRoot, remote, noFetch: NO_FETCH, report });
      printReport(report);
      return code;
    }

    const tagValue = argumentValue("--tag");
    if (tagValue === undefined) {
      throw new UsageError("--tag is required unless --list or --help is used.");
    }
    const tag = validateTag(tagValue, ALLOW_NIGHTLY);
    report.tag = tag;

    if (DRY_RUN) {
      const code = runDryRun({ repoRoot, tag, remote, noFetch: NO_FETCH, report });
      report.ok = report.feasible === true;
      printReport(report);
      return code;
    }

    const code = runRealSync({ repoRoot, tag, remote, noFetch: NO_FETCH, report });
    printReport(report);
    return code;
  } catch (error) {
    if (error instanceof UsageError) {
      report.ok = false;
      report.usageError = error.message;
      if (JSON_OUTPUT) {
        NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
      }
      NodeProcess.stderr.write(`${error.message}\n\n${HELP_TEXT}\n`);
      return 2;
    }
    const failure = error instanceof SyncFailure ? error : new SyncFailure(String(error));
    report.ok = false;
    report.error = failure.message;
    Object.assign(report, failure.details);
    if (repoRoot !== undefined && !report.skippedCommit && mergeInProgress(repoRoot)) {
      report.mergeAborted = abortMerge(repoRoot);
    }
    printReport(report);
    return 1;
  }
};

const printReport = (report) => {
  if (JSON_OUTPUT) {
    NodeProcess.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    return;
  }
  if (report.list) return;
  for (const step of report.steps) {
    NodeProcess.stdout.write(
      `${step.ok ? "ok  " : "FAIL"} ${step.name}${step.detail ? ` (${step.detail})` : ""}\n`,
    );
  }
  for (const gate of report.gates) {
    NodeProcess.stdout.write(`${gate.ok ? "ok  " : "FAIL"} gate ${gate.name}: ${gate.summary}\n`);
    if (!gate.ok && gate.stderr) NodeProcess.stderr.write(`${gate.stderr}\n`);
  }
  if (report.dryRun) {
    NodeProcess.stdout.write(`\nAffected files (${report.affectedFiles.length}):\n`);
    for (const file of report.affectedFiles) NodeProcess.stdout.write(`  ${file}\n`);
    NodeProcess.stdout.write(
      `Generated files: ${report.generatedFiles.length > 0 ? report.generatedFiles.join(", ") : "none"}\n`,
    );
    NodeProcess.stdout.write(
      `Red-zone files: ${report.redZoneTouched.length > 0 ? report.redZoneTouched.join(", ") : "none"}\n`,
    );
    const conflicts = [...report.conflicts.generated, ...report.conflicts.nonGenerated];
    NodeProcess.stdout.write(
      `Conflicts: ${conflicts.length > 0 ? conflicts.join(", ") : "none"}\n`,
    );
    NodeProcess.stdout.write("Planned steps:\n");
    for (const step of report.plannedSteps) NodeProcess.stdout.write(`  - ${step}\n`);
  }
  if (report.ok) {
    NodeProcess.stdout.write(
      `\nSynced ${report.tag}${report.commit ? ` as ${report.commit}` : ""}.\n`,
    );
  } else {
    NodeProcess.stderr.write(`\nFailed: ${report.error ?? "merge was not feasible"}\n`);
    if (report.rollbackCommand) NodeProcess.stderr.write(`Rollback: ${report.rollbackCommand}\n`);
    for (const hint of report.recovery ?? []) NodeProcess.stderr.write(`${hint}\n`);
  }
};

NodeProcess.exit(main());
