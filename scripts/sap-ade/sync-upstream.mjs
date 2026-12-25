#!/usr/bin/env node
// Merges a stable upstream T3 Code release tag into this SAP ADE fork, then
// proves the seam budget and packaging still hold. It never pushes.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import { GENERATED_FILES, RED_ZONE } from "./seam-budget-config.mjs";

const DEFAULT_REMOTE = "upstream";
const DEFAULT_GATES = ["seam-budget", "desktop-packaging", "typecheck", "tests"];
const BACKUP_PREFIX = "refs/sap-ade-backups/pre-sync-";
const RELEASE_TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const REMOTE_NAME = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/;
const COMMIT_OID = /^[0-9a-f]{40,64}$/;

class UsageError extends Error {}

class SyncFailure extends Error {
  constructor(message, details = {}) {
    super(message);
    this.details = details;
  }
}

const HELP_TEXT = `Merge an upstream T3 Code release tag into the SAP ADE fork.

Usage:
  node scripts/sap-ade/sync-upstream.mjs --tag <vX.Y.Z> [options]
  node scripts/sap-ade/sync-upstream.mjs --list [options]

Options:
  --tag <vX.Y.Z>       Release tag to merge. Nightly tags need --allow-nightly.
  --list               List release tags available for syncing, then exit.
  --remote <name>      Configured git remote to fetch tags from (default: ${DEFAULT_REMOTE}).
  --repo <dir>         Repository to operate on (default: current directory).
  --no-fetch           Skip "git fetch --tags -- <remote>"; use local refs.
  --dry-run            Preview the merge with git merge-tree; changes nothing.
                       Unless --no-fetch is passed it still fetches tags from the
                       remote (refs/tags/*), but never changes HEAD, the index,
                       the working tree, or refs/sap-ade-backups/*.
  --skip-gates         Skip verification gates (debugging only).
  --gate <name>        Run only the named gate (repeatable): ${DEFAULT_GATES.join(", ")}.
  --allow-nightly      Permit a nightly pre-release tag.
  --regen-script <p>   Node script that regenerates generated files (testing hook).
  --json               Print one machine-readable JSON report.
  --help               Show this help.

Safety:
  Refuses a dirty working tree unless --dry-run. Creates the backup ref
  ${BACKUP_PREFIX}<timestamp> at HEAD before merging. Never pushes.

Exit codes:
  0 success, 1 failed merge or gate, 2 usage or pre-flight error.`;

const parseArgs = (argv) => {
  const config = {
    help: false,
    json: false,
    list: false,
    dryRun: false,
    noFetch: false,
    skipGates: false,
    allowNightly: false,
    tag: undefined,
    remote: DEFAULT_REMOTE,
    repo: undefined,
    gates: [],
    regenScript: undefined,
  };
  const flags = new Map([
    ["--help", "help"],
    ["-h", "help"],
    ["--json", "json"],
    ["--list", "list"],
    ["--dry-run", "dryRun"],
    ["--no-fetch", "noFetch"],
    ["--skip-gates", "skipGates"],
    ["--allow-nightly", "allowNightly"],
  ]);
  const valueOptions = new Set(["--tag", "--remote", "--repo", "--gate", "--regen-script"]);

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const flagName = flags.get(token);
    if (flagName !== undefined) {
      config[flagName] = true;
      continue;
    }
    if (!valueOptions.has(token)) {
      throw new UsageError(
        token.startsWith("-")
          ? `Unknown option "${token}".`
          : `Unexpected positional argument "${token}".`,
      );
    }
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("-")) {
      throw new UsageError(`${token} requires a value that does not start with "-".`);
    }
    index += 1;
    if (token === "--tag") config.tag = value;
    else if (token === "--remote") config.remote = value;
    else if (token === "--repo") config.repo = value;
    else if (token === "--gate") config.gates.push(value);
    else if (token === "--regen-script") config.regenScript = value;
  }
  return config;
};

const progress = (config, message) => {
  const stream = config.json ? NodeProcess.stderr : NodeProcess.stdout;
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
  });
  return {
    status: result.status ?? (result.error ? 1 : 0),
    signal: result.signal,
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

const validateRemote = (repoRoot, config) => {
  if (!REMOTE_NAME.test(config.remote)) {
    throw new UsageError(
      `Invalid remote name "${config.remote}". Use letters, digits, dots, underscores, or hyphens.`,
    );
  }
  if (config.noFetch) return;
  const result = git(["remote", "get-url", "--", config.remote], { cwd: repoRoot });
  if (result.status !== 0) {
    throw new SyncFailure(`Remote "${config.remote}" is not configured in this repository.`, {
      stderr: result.stderr.trim(),
    });
  }
};

const fetchTags = (repoRoot, remote) => {
  requireGit(repoRoot, ["fetch", "--tags", "--", remote], `git fetch --tags -- ${remote} failed.`);
};

const timestamp = () => new Date().toISOString().replace(/[-:.]/g, "");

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

const selectGates = (config) => {
  if (config.skipGates) return [];
  const unique = [...new Set(config.gates)];
  const unknown = unique.filter((gate) => !DEFAULT_GATES.includes(gate));
  if (unknown.length > 0) {
    throw new UsageError(
      `Unknown gate(s): ${unknown.join(", ")}. Known: ${DEFAULT_GATES.join(", ")}.`,
    );
  }
  return unique.length > 0 ? unique : DEFAULT_GATES;
};

const runDryRun = ({ repoRoot, config, report }) => {
  if (!config.noFetch) {
    progress(config, `Fetching tags from ${config.remote}...`);
    fetchTags(repoRoot, config.remote);
    report.steps.push({ name: "fetch-tags", ok: true, remote: config.remote });
  } else {
    report.steps.push({ name: "fetch-tags", ok: true, skipped: true });
  }

  const resolved = git(["rev-parse", "--verify", "--quiet", `${config.tag}^{commit}`], {
    cwd: repoRoot,
  });
  if (resolved.status !== 0) {
    throw new SyncFailure(
      `Tag "${config.tag}" does not exist locally. Fetch tags or check the name.`,
    );
  }
  const baseCommit = resolved.stdout.trim();
  report.baseCommit = baseCommit;
  report.steps.push({ name: "resolve-tag", ok: true, commit: baseCommit });

  const affected = asLines(
    requireGit(
      repoRoot,
      ["diff", "--name-only", `HEAD...${baseCommit}`],
      "git diff HEAD...<tag> failed.",
    ),
  );
  const forkChanges = asLines(
    requireGit(
      repoRoot,
      ["diff", "--name-only", `${baseCommit}...HEAD`],
      "git diff <tag>...HEAD failed.",
    ),
  );

  const mergeTree = git(["merge-tree", "--write-tree", "--name-only", "HEAD", baseCommit], {
    cwd: repoRoot,
  });
  if (mergeTree.error !== undefined || mergeTree.status > 1) {
    throw new SyncFailure("git merge-tree failed; the preview is not trustworthy.", {
      stderr: mergeTree.stderr.trim(),
    });
  }
  const parsed = parseMergeTree(mergeTree.stdout);
  if (!COMMIT_OID.test(parsed.tree)) {
    throw new SyncFailure("git merge-tree did not return a tree OID.", {
      stdout: mergeTree.stdout.trim().slice(0, 400),
    });
  }
  const conflicts = classifyConflicts(parsed.conflicts);
  const redZoneTouched = [
    ...new Set([
      ...forkChanges.filter((file) => RED_ZONE.has(file)),
      ...parsed.conflicts.filter((file) => RED_ZONE.has(file)),
    ]),
  ];
  const feasible = conflicts.nonGenerated.length === 0 && redZoneTouched.length === 0;

  report.dryRun = true;
  report.feasible = feasible;
  report.affectedFiles = affected;
  report.forkChangedFiles = forkChanges;
  report.conflicts = conflicts;
  report.redZoneTouched = redZoneTouched;
  report.generatedFiles = affected.filter((file) => GENERATED_FILES.has(file));
  report.plannedSteps = [
    `Create backup ref ${BACKUP_PREFIX}<timestamp> at HEAD`,
    `Merge ${config.tag} with --no-commit --no-ff`,
    "Auto-resolve generated-only conflicts, then regenerate and stage them",
    `Run gates: ${selectGates(config).join(", ") || "none"}`,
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

const runCommandGate = (repoRoot, config, name, command, args) => {
  progress(config, `Gate ${name}: ${command} ${args.join(" ")}`);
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

const runJsonGate = (repoRoot, config, name, scriptRelativePath, scriptArgs) => {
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
  progress(config, `Gate ${name}: node ${scriptRelativePath} ${scriptArgs.join(" ")}`);
  const result = spawn(NodeProcess.execPath, [scriptPath, ...scriptArgs], { cwd: repoRoot });
  let parsed;
  const errorDetail = [
    result.error
      ? `${result.error.message}${result.error.code ? ` (${result.error.code})` : ""}`
      : "",
    result.signal ? `signal ${result.signal}` : "",
    result.stderr.trim(),
  ]
    .filter(Boolean)
    .join(": ")
    .slice(-4000);
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return {
      name,
      ok: false,
      exitCode: result.status,
      summary: "gate did not print JSON",
      stderr: errorDetail,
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
    stderr: result.status === 0 ? "" : errorDetail,
  };
};

const runGates = (repoRoot, config, tag, staged) => {
  const results = [];
  for (const gate of selectGates(config)) {
    if (gate === "seam-budget") {
      results.push(
        runJsonGate(repoRoot, config, gate, "scripts/sap-ade/check-seam-budget.mjs", [
          "--base",
          tag,
          "--json",
          ...(staged ? ["--staged"] : []),
        ]),
      );
    } else if (gate === "desktop-packaging") {
      results.push(
        runJsonGate(repoRoot, config, gate, "scripts/sap-ade/verify-desktop-packaging.mjs", [
          "--json",
        ]),
      );
    } else if (gate === "typecheck") {
      const packages = ["@sap-ade/core", "@sap-ade/t3-adapter", "@sap-ade/ui"];
      for (const packageName of packages) {
        results.push(
          runCommandGate(repoRoot, config, `typecheck:${packageName}`, "pnpm", [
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
          runCommandGate(repoRoot, config, `tests:${packageName}`, "pnpm", [
            "--filter",
            packageName,
            "test",
          ]),
        );
      }
      results.push(
        runCommandGate(repoRoot, config, "tests:seam", "pnpm", [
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

const createBackupRef = (repoRoot) => {
  const base = `${BACKUP_PREFIX}${timestamp()}`;
  let candidate = base;
  let counter = 0;
  while (git(["show-ref", "--verify", "--quiet", candidate], { cwd: repoRoot }).status === 0) {
    counter += 1;
    candidate = `${base}-${counter}`;
  }
  requireGit(repoRoot, ["update-ref", candidate, "HEAD"], "Could not create the backup ref.");
  return candidate;
};

const runList = ({ repoRoot, config, report }) => {
  if (!config.noFetch) {
    progress(config, `Fetching tags from ${config.remote}...`);
    fetchTags(repoRoot, config.remote);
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
  if (!config.json) {
    for (const entry of tags) {
      NodeProcess.stdout.write(
        `${entry.tag} ${entry.commit.slice(0, 12)}${entry.nightly ? " (nightly)" : ""}\n`,
      );
    }
    if (tags.length === 0) NodeProcess.stdout.write("No release tags found.\n");
  }
  return 0;
};

const resolveRegenScript = (repoRoot, config) => {
  const raw = config.regenScript ?? NodeProcess.env.SAP_ADE_SYNC_REGEN_SCRIPT;
  if (raw === undefined) return undefined;
  const scriptPath = NodePath.resolve(repoRoot, raw);
  let stats;
  try {
    stats = NodeFS.statSync(scriptPath);
  } catch {
    throw new UsageError(`--regen-script not found: ${raw}`);
  }
  if (!stats.isFile()) {
    throw new UsageError(`--regen-script is not a file: ${raw}`);
  }
  return scriptPath;
};

const regenGeneratedFiles = (repoRoot, config, tag, conflictedGenerated, report) => {
  const steps = [];
  const runRegen = (label, command, args) => {
    progress(config, `Regenerating: ${label}`);
    const result = spawn(command, args, { cwd: repoRoot });
    steps.push({ name: label, ok: result.status === 0, stderr: result.stderr.trim().slice(-2000) });
    if (result.status !== 0) {
      throw new SyncFailure(`Regeneration step "${label}" failed.`, {
        stderr: result.stderr.trim(),
      });
    }
  };

  if (config.regenScriptPath !== undefined) {
    runRegen(NodePath.basename(config.regenScriptPath), NodeProcess.execPath, [
      config.regenScriptPath,
    ]);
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

const runRealSync = ({ repoRoot, config, report }) => {
  const status = requireGit(repoRoot, ["status", "--porcelain"], "git status failed.");
  if (status.trim().length > 0) {
    throw new SyncFailure(
      "Working tree is dirty. Commit or stash your changes first (or use --dry-run).",
      { status: status.trim().split("\n").slice(0, 40) },
    );
  }
  report.steps.push({ name: "dirty-check", ok: true });

  if (!config.noFetch) {
    progress(config, `Fetching tags from ${config.remote}...`);
    fetchTags(repoRoot, config.remote);
    report.steps.push({ name: "fetch-tags", ok: true, remote: config.remote });
  } else {
    report.steps.push({ name: "fetch-tags", ok: true, skipped: true });
  }

  const resolved = git(["rev-parse", "--verify", "--quiet", `${config.tag}^{commit}`], {
    cwd: repoRoot,
  });
  if (resolved.status !== 0) {
    throw new SyncFailure(
      `Tag "${config.tag}" does not exist locally. Fetch tags or check the name.`,
    );
  }
  const baseCommit = resolved.stdout.trim();
  report.baseCommit = baseCommit;
  report.steps.push({ name: "resolve-tag", ok: true, commit: baseCommit });

  const backupRef = createBackupRef(repoRoot);
  report.backupRef = backupRef;
  report.rollbackCommand = `git reset --hard ${backupRef}`;
  progress(config, `Backup ref: ${backupRef}`);
  report.steps.push({ name: "backup-ref", ok: true, ref: backupRef });

  const merge = git(["merge", "--no-commit", "--no-ff", baseCommit], { cwd: repoRoot });
  if (mergeInProgress(repoRoot)) {
    report.steps.push({ name: "merge", ok: true, inProgress: true });
  } else if (merge.status === 0) {
    report.alreadyUpToDate = true;
    report.steps.push({ name: "merge", ok: true, alreadyUpToDate: true });
    progress(config, `Already up to date with ${config.tag}.`);
    const gates = runGates(repoRoot, config, config.tag, false);
    report.gates = gates;
    report.ok = gates.every((gate) => gate.ok);
    return report.ok ? 0 : 1;
  } else {
    throw new SyncFailure(`git merge ${config.tag} failed.`, { stderr: merge.stderr.trim() });
  }

  const conflictOutput = requireGit(
    repoRoot,
    ["diff", "--name-only", "--diff-filter=U"],
    "git diff --name-only --diff-filter=U failed.",
  );
  const conflicts = asLines(conflictOutput);
  const classified = classifyConflicts(conflicts);
  report.conflicts = classified;

  if (conflicts.length > 0) {
    if (classified.nonGenerated.length > 0) {
      report.mergeAborted = abortMerge(repoRoot);
      throw new SyncFailure(
        `Merge conflicts in non-generated files: ${classified.nonGenerated.join(", ")}`,
        {
          conflictFiles: classified.nonGenerated,
          recovery: [
            "Nothing was committed and the merge was aborted.",
            `Resolve manually: git merge ${config.tag}`,
            `Then rerun: node scripts/sap-ade/sync-upstream.mjs --tag ${config.tag} --no-fetch`,
            `Rollback if needed: git reset --hard ${backupRef}`,
          ],
        },
      );
    }

    progress(config, `Auto-resolving generated-file conflicts: ${classified.generated.join(", ")}`);
    for (const file of classified.generated) {
      const checkout = git(["checkout", "--ours", "--", file], { cwd: repoRoot });
      if (checkout.status !== 0) {
        report.mergeAborted = abortMerge(repoRoot);
        throw new SyncFailure(`Could not take --ours for generated file ${file}.`, {
          stderr: checkout.stderr.trim(),
        });
      }
    }
    try {
      regenGeneratedFiles(repoRoot, config, config.tag, classified.generated, report);
    } catch (error) {
      report.mergeAborted = abortMerge(repoRoot);
      throw error;
    }
    const remaining = asLines(
      requireGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"], "git diff failed."),
    );
    if (remaining.length > 0) {
      report.mergeAborted = abortMerge(repoRoot);
      throw new SyncFailure("Generated files are still conflicted after regeneration.", {
        conflictFiles: remaining,
      });
    }
  }

  const gates = runGates(repoRoot, config, config.tag, mergeInProgress(repoRoot));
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

  const commit = git(["commit", "--no-edit", "-m", `chore(sap-ade): sync upstream ${config.tag}`], {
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

const printReport = (report, config) => {
  if (config.json) {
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
  if (report.dryRun && Array.isArray(report.affectedFiles)) {
    NodeProcess.stdout.write(`\nAffected files (${report.affectedFiles.length}):\n`);
    for (const file of report.affectedFiles) NodeProcess.stdout.write(`  ${file}\n`);
    const generated = Array.isArray(report.generatedFiles) ? report.generatedFiles : [];
    const redZone = Array.isArray(report.redZoneTouched) ? report.redZoneTouched : [];
    const conflicts = [
      ...(report.conflicts?.generated ?? []),
      ...(report.conflicts?.nonGenerated ?? []),
    ];
    NodeProcess.stdout.write(
      `Generated files: ${generated.length > 0 ? generated.join(", ") : "none"}\n`,
    );
    NodeProcess.stdout.write(
      `Red-zone files: ${redZone.length > 0 ? redZone.join(", ") : "none"}\n`,
    );
    NodeProcess.stdout.write(
      `Conflicts: ${conflicts.length > 0 ? conflicts.join(", ") : "none"}\n`,
    );
    const planned = Array.isArray(report.plannedSteps) ? report.plannedSteps : [];
    NodeProcess.stdout.write("Planned steps:\n");
    for (const step of planned) NodeProcess.stdout.write(`  - ${step}\n`);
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

const main = (rawArgs = NodeProcess.argv.slice(2), defaultCwd = NodeProcess.cwd()) => {
  let config;
  try {
    config = parseArgs(rawArgs);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    if (rawArgs.includes("--json")) {
      NodeProcess.stdout.write(
        `${JSON.stringify({ ok: false, usageError: error.message }, null, 2)}\n`,
      );
    }
    NodeProcess.stderr.write(`${error.message}\n\n${HELP_TEXT}\n`);
    return 2;
  }

  if (config.help) {
    NodeProcess.stdout.write(`${HELP_TEXT}\n`);
    return 0;
  }

  const report = {
    ok: false,
    dryRun: config.dryRun,
    noFetch: config.noFetch,
    skipGates: config.skipGates,
    gates: [],
    steps: [],
  };

  let repoRoot;
  try {
    repoRoot = resolveRepoRoot(config.repo ?? defaultCwd);
    report.remote = config.remote;
    report.repoRoot = repoRoot;
    validateRemote(repoRoot, config);

    if (config.list) {
      const code = runList({ repoRoot, config, report });
      printReport(report, config);
      return code;
    }

    if (config.tag === undefined) {
      throw new UsageError("--tag is required unless --list or --help is used.");
    }
    config.tag = validateTag(config.tag, config.allowNightly);
    report.tag = config.tag;
    config.regenScriptPath = resolveRegenScript(repoRoot, config);

    if (config.dryRun) {
      const code = runDryRun({ repoRoot, config, report });
      report.ok = report.feasible === true;
      printReport(report, config);
      return code;
    }

    const code = runRealSync({ repoRoot, config, report });
    printReport(report, config);
    return code;
  } catch (error) {
    if (error instanceof UsageError) {
      report.ok = false;
      report.usageError = error.message;
      if (config.json) {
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
    printReport(report, config);
    return 1;
  }
};

export function runSyncUpstream(args, { cwd = NodeProcess.cwd() } = {}) {
  let stdout = "";
  let stderr = "";
  const origStdoutWrite = NodeProcess.stdout.write.bind(NodeProcess.stdout);
  const origStderrWrite = NodeProcess.stderr.write.bind(NodeProcess.stderr);
  NodeProcess.stdout.write = (chunk) => {
    stdout += String(chunk);
    return true;
  };
  NodeProcess.stderr.write = (chunk) => {
    stderr += String(chunk);
    return true;
  };
  try {
    const status = main(args, cwd);
    return { status, stdout, stderr };
  } finally {
    NodeProcess.stdout.write = origStdoutWrite;
    NodeProcess.stderr.write = origStderrWrite;
  }
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  NodeProcess.default.exitCode = main();
}
