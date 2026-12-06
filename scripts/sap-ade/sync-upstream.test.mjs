#!/usr/bin/env node
// End-to-end tests for sync-upstream.mjs against throwaway git repositories and
// one read-only check of the real checkout's desktop packaging.
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";
import * as NodeTest from "node:test";

const REAL_REPO_ROOT = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));
const SCRIPT_NAMES = ["sync-upstream.mjs", "check-seam-budget.mjs", "seam-budget-config.mjs"];
const TEMP_DIRECTORIES = [];

const run = (cwd, command, args, options = {}) => {
  const result = NodeChildProcess.spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
  if (options.expectFailure !== true && result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${result.stderr ?? result.stdout}`,
    );
  }
  return result;
};

const git = (cwd, args, options = {}) => run(cwd, "git", args, options);

const write = (root, relativePath, contents) => {
  const filePath = NodePath.join(root, relativePath);
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true });
  NodeFS.writeFileSync(filePath, contents);
};

const temporaryDirectory = (parent) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "sap-ade-sync-"));
  TEMP_DIRECTORIES.push(directory);
  return parent === undefined ? directory : NodePath.join(parent, directory);
};

const commitAll = (root, message) => {
  git(root, ["add", "-A"]);
  git(root, ["commit", "-m", message]);
};

const initRepo = (root) => {
  git(root, ["init", "-b", "main"]);
  git(root, ["config", "user.name", "SAP ADE Sync Tests"]);
  git(root, ["config", "user.email", "sap-ade-sync@example.invalid"]);
  git(root, ["config", "commit.gpgsign", "false"]);
  git(root, ["config", "tag.gpgsign", "false"]);
  NodeFS.mkdirSync(NodePath.join(root, "scripts", "sap-ade"), { recursive: true });
  for (const name of SCRIPT_NAMES) {
    NodeFS.copyFileSync(
      NodePath.join(REAL_REPO_ROOT, "scripts", "sap-ade", name),
      NodePath.join(root, "scripts", "sap-ade", name),
    );
  }
  write(root, "package.json", '{ "name": "sync-fixture", "private": true }\n');
  write(root, "README.md", "# sync fixture\n");
  write(root, "apps/web/src/App.tsx", 'export const appName = "fixture";\n');
  write(root, "apps/web/src/routeTree.gen.ts", "// generated\nexport const routeTree = {};\n");
  write(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n");
  write(root, "docs/upstream.md", "# upstream v0.1.14\n");
  commitAll(root, "base v0.1.14");
  git(root, ["tag", "v0.1.14"]);
};

const withSeamCommit = (root) => {
  git(root, ["checkout", "-b", "feat/w4-sync"]);
  write(
    root,
    "apps/web/src/App.tsx",
    'export const appName = "fixture";\nexport const sapAde = true;\n',
  );
  write(root, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n# seam dependency\n");
  write(root, "packages/sap-ade-core/package.json", '{ "name": "@sap-ade/core" }\n');
  commitAll(root, "seam: wire SAP ADE");
};

const createUpstreamRelease = (root, mutate) => {
  git(root, ["checkout", "main"]);
  mutate(root);
  commitAll(root, "upstream v0.1.15");
  git(root, ["tag", "v0.1.15"]);
  git(root, ["checkout", "feat/w4-sync"]);
};

const syncScript = (root) => NodePath.join(root, "scripts", "sap-ade", "sync-upstream.mjs");

const runSync = (root, args, env = {}) =>
  run(root, NodeProcess.execPath, [syncScript(root), ...args], {
    env: { ...NodeProcess.env, ...env },
    expectFailure: true,
  });

const parseJson = (stdout) => JSON.parse(stdout);

const headOf = (root) => git(root, ["rev-parse", "HEAD"]).stdout.trim();

const backupRefs = (root) =>
  git(root, ["for-each-ref", "--format=%(refname)", "refs/sap-ade-backups/"]).stdout.trim();

NodeTest.after(() => {
  for (const directory of TEMP_DIRECTORIES) {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
});

NodeTest.test("rejects nightly tags unless --allow-nightly is passed", () => {
  const root = temporaryDirectory();
  initRepo(root);
  withSeamCommit(root);
  createUpstreamRelease(root, (repo) => {
    write(repo, "docs/upstream.md", "# upstream v0.1.16\n");
  });
  git(root, ["tag", "v0.1.16-nightly.20261206.1"]);

  const rejected = runSync(root, [
    "--tag",
    "v0.1.16-nightly.20261206.1",
    "--no-fetch",
    "--dry-run",
    "--json",
  ]);
  NodeAssert.equal(rejected.status, 2);
  NodeAssert.match(rejected.stderr, /nightly/i);

  const allowed = runSync(root, [
    "--tag",
    "v0.1.16-nightly.20261206.1",
    "--no-fetch",
    "--dry-run",
    "--json",
    "--allow-nightly",
  ]);
  NodeAssert.equal(allowed.status, 0, allowed.stderr);
  NodeAssert.equal(parseJson(allowed.stdout).ok, true);
});

NodeTest.test(
  "--dry-run --no-fetch previews a clean upstream tag without touching HEAD or the worktree",
  () => {
    const root = temporaryDirectory();
    initRepo(root);
    withSeamCommit(root);
    createUpstreamRelease(root, (repo) => {
      write(repo, "docs/upstream.md", "# upstream v0.1.15\n");
      write(repo, "docs/new-upstream-file.md", "new upstream file\n");
    });

    const before = headOf(root);
    const statusBefore = git(root, ["status", "--porcelain"]).stdout;
    const result = runSync(root, ["--tag", "v0.1.15", "--no-fetch", "--dry-run", "--json"]);

    NodeAssert.equal(result.status, 0, result.stderr);
    const report = parseJson(result.stdout);
    NodeAssert.equal(report.dryRun, true);
    NodeAssert.equal(report.ok, true);
    NodeAssert.equal(report.feasible, true);
    NodeAssert.ok(report.affectedFiles.includes("docs/upstream.md"));
    NodeAssert.ok(report.affectedFiles.includes("docs/new-upstream-file.md"));
    NodeAssert.deepEqual(report.conflicts, { generated: [], nonGenerated: [] });
    NodeAssert.deepEqual(report.redZoneTouched, []);
    NodeAssert.ok(report.plannedSteps.length > 0);

    NodeAssert.equal(headOf(root), before);
    NodeAssert.equal(git(root, ["status", "--porcelain"]).stdout, statusBefore);
    NodeAssert.equal(backupRefs(root), "");
  },
);

NodeTest.test("--no-fetch merges a simulated upstream release through the seam budget gate", () => {
  const root = temporaryDirectory();
  initRepo(root);
  withSeamCommit(root);
  createUpstreamRelease(root, (repo) => {
    write(repo, "docs/upstream.md", "# upstream v0.1.15\n");
  });

  const result = runSync(root, [
    "--tag",
    "v0.1.15",
    "--no-fetch",
    "--gate",
    "seam-budget",
    "--json",
  ]);

  NodeAssert.equal(result.status, 0, result.stderr);
  const report = parseJson(result.stdout);
  NodeAssert.equal(report.ok, true);
  NodeAssert.match(report.backupRef, /^refs\/sap-ade-backups\/pre-sync-/);
  NodeAssert.equal(backupRefs(root).split("\n").length, 1);

  const parents = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).stdout.trim().split(" ");
  NodeAssert.equal(parents.length, 3, "merge commit should have two parents");
  NodeAssert.equal(report.commit, headOf(root));
  NodeAssert.equal(
    NodeFS.readFileSync(NodePath.join(root, "docs/upstream.md"), "utf8"),
    "# upstream v0.1.15\n",
  );

  const seamGate = report.gates.find((gate) => gate.name === "seam-budget");
  NodeAssert.ok(seamGate);
  NodeAssert.equal(seamGate.ok, true);
  NodeAssert.match(seamGate.summary, /\/55 upstream lines/);
});

NodeTest.test("stops cleanly with a conflict list for non-generated files", () => {
  const root = temporaryDirectory();
  initRepo(root);
  withSeamCommit(root);
  createUpstreamRelease(root, (repo) => {
    write(repo, "apps/web/src/App.tsx", 'export const appName = "upstream";\n');
  });

  const before = headOf(root);
  const result = runSync(root, ["--tag", "v0.1.15", "--no-fetch", "--skip-gates", "--json"]);

  NodeAssert.equal(result.status, 1);
  const report = parseJson(result.stdout);
  NodeAssert.equal(report.ok, false);
  NodeAssert.deepEqual(report.conflicts.nonGenerated, ["apps/web/src/App.tsx"]);
  NodeAssert.deepEqual(report.conflicts.generated, []);
  NodeAssert.equal(report.mergeAborted, true);
  NodeAssert.equal(headOf(root), before);
  NodeAssert.equal(git(root, ["status", "--porcelain"]).stdout, "");
});

NodeTest.test("auto-resolves a generated-file-only conflict through the regen hook", () => {
  const base = temporaryDirectory();
  const root = NodePath.join(base, "repo");
  NodeFS.mkdirSync(root);
  initRepo(root);
  withSeamCommit(root);
  createUpstreamRelease(root, (repo) => {
    write(repo, "pnpm-lock.yaml", "lockfileVersion: '9.0'\n# upstream\n");
  });

  const regenPath = NodePath.join(base, "regen.mjs");
  NodeFS.writeFileSync(
    regenPath,
    'import * as NodeFS from "node:fs";\nNodeFS.writeFileSync("pnpm-lock.yaml", "lockfileVersion: \'9.0\'\\n# regenerated\\n");\n',
  );

  const result = runSync(root, [
    "--tag",
    "v0.1.15",
    "--no-fetch",
    "--skip-gates",
    "--regen-cmd",
    `node "${regenPath}"`,
    "--json",
  ]);

  NodeAssert.equal(result.status, 0, result.stderr);
  const report = parseJson(result.stdout);
  NodeAssert.equal(report.ok, true);
  NodeAssert.deepEqual(report.conflicts.generated, ["pnpm-lock.yaml"]);
  NodeAssert.ok(report.commit);
  NodeAssert.match(
    NodeFS.readFileSync(NodePath.join(root, "pnpm-lock.yaml"), "utf8"),
    /# regenerated/,
  );
  const parents = git(root, ["rev-list", "--parents", "-n", "1", "HEAD"]).stdout.trim().split(" ");
  NodeAssert.equal(parents.length, 3);
});

NodeTest.test("verify-desktop-packaging.mjs passes on the real checkout", () => {
  const result = run(REAL_REPO_ROOT, NodeProcess.execPath, [
    NodePath.join(REAL_REPO_ROOT, "scripts", "sap-ade", "verify-desktop-packaging.mjs"),
    "--json",
  ]);

  NodeAssert.equal(result.status, 0, result.stderr);
  const report = parseJson(result.stdout);
  NodeAssert.equal(report.ok, true);
  const names = report.checks.map((check) => check.name);
  for (const platform of ["darwin-arm64", "darwin-x64", "linux-x64", "win32-arm64", "win32-x64"]) {
    NodeAssert.ok(names.includes(`binary:${platform}`), `missing binary check for ${platform}`);
  }
  for (const packageName of ["sap-ade-core", "sap-ade-t3-adapter", "sap-ade-ui"]) {
    NodeAssert.ok(
      names.includes(`license:${packageName}`),
      `missing license check for ${packageName}`,
    );
  }
  NodeAssert.ok(names.includes("desktop-extra-resources"));
  NodeAssert.ok(names.includes("sidecar-path-parity"));
});
