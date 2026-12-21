import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  UsageError,
  buildShipPlan,
  formatPlan,
  inspectCoreSidecarArtifacts,
  parseArgs,
  runTaktShip,
} from "./takt-ship.mjs";

const makeExists = (existingPaths) => {
  const set = new Set(existingPaths.map((p) => NodePath.resolve(p)));
  return (p) => set.has(NodePath.resolve(p));
};

NodeTest.test("parseArgs validates required version, semver flags, and unknown options", () => {
  NodeAssert.throws(() => parseArgs([]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version", "bad"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version", "1.4.2", "--core-version", "1.4"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version", "1.4.2", "--unknown"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version="]), UsageError);

  const parsed = parseArgs(
    [
      "--version",
      "v1.4.2",
      "--core-version=v1.4.4",
      "--upstream",
      "0.1.17",
      "--core-dir",
      "/tmp/takt-core",
      "--takt-dir",
      "/tmp/takt",
      "--notes-file",
      "/tmp/notes.md",
      "--dry-run",
      "--skip-wait",
    ],
    {},
  );
  NodeAssert.equal(parsed.version, "1.4.2");
  NodeAssert.equal(parsed.coreVersion, "1.4.4");
  NodeAssert.equal(parsed.upstream, "0.1.17");
  NodeAssert.equal(parsed.coreDir, "/tmp/takt-core");
  NodeAssert.equal(parsed.taktDir, "/tmp/takt");
  NodeAssert.equal(parsed.notesFile, "/tmp/notes.md");
  NodeAssert.equal(parsed.dryRun, true);
  NodeAssert.equal(parsed.skipWait, true);
  NodeAssert.equal(parsed.skipCore, false);
  NodeAssert.equal(parsed.yes, false);
});

NodeTest.test("buildShipPlan emits deterministic 4-stage plan with release-sidecar.mjs", () => {
  const config = parseArgs(
    [
      "--version",
      "1.4.2",
      "--core-version",
      "1.4.4",
      "--upstream",
      "0.1.17",
      "--core-dir",
      "/repo/takt-core",
      "--takt-dir",
      "/repo/takt",
      "--notes-file",
      "/repo/notes.md",
      "--dry-run",
    ],
    {},
  );
  const existsSync = makeExists(["/repo/takt-core", "/repo/takt-core/scripts/release-sidecar.mjs"]);
  const plan = buildShipPlan(config, { existsSync });

  NodeAssert.equal(plan.tag, "sap-ade-v1.4.2-t3.0.1.17");
  NodeAssert.deepEqual(
    plan.steps.map((s) => s.id),
    [
      "core-release",
      "sync-core",
      "sync-skills",
      "release-ship",
      "wait-github-release",
      "sync-gitlab-updates",
    ],
  );
  NodeAssert.equal(plan.steps[0].action, "exec");
  NodeAssert.deepEqual(plan.steps[0].args, [
    NodePath.join("scripts", "release-sidecar.mjs"),
    "--version",
    "1.4.4",
    "--dry-run",
  ]);
  NodeAssert.ok(plan.steps[1].args.includes("--check"));
  NodeAssert.ok(plan.steps[2].args.includes("--check"));
  NodeAssert.deepEqual(plan.steps[3].args, [
    "scripts/sap-ade/release.mjs",
    "ship",
    "--version",
    "1.4.2",
    "--upstream",
    "0.1.17",
    "--notes",
    "/repo/notes.md",
    "--dry-run",
  ]);
  NodeAssert.equal(plan.steps[4].workflow, "sap-ade-release.yml");
  NodeAssert.ok(plan.steps[5].args.includes("--dry-run"));

  const text = formatPlan(plan, { dryRun: true });
  NodeAssert.match(text, /\[dry-run\] Takt ship plan for sap-ade-v1\.4\.2-t3\.0\.1\.17:/);
  NodeAssert.match(text, /release-sidecar\.mjs --version 1\.4\.4 --dry-run/);
  NodeAssert.match(text, /sync-core\.mjs/);
  NodeAssert.match(text, /sync-skills\.mjs/);
  NodeAssert.match(text, /release\.mjs ship --version 1\.4\.2/);
  NodeAssert.match(text, /publish-gitlab-updates\.mjs --from-github-release/);
});

NodeTest.test(
  "buildShipPlan falls back to artifact verification when release-sidecar.mjs is absent",
  () => {
    const existsSync = makeExists([
      "/repo/takt-core",
      "/repo/takt-core/dist/sidecar/manifest.json",
      "/repo/takt-core/dist/sidecar/sap-ade-sidecar-darwin-arm64",
      "/repo/takt-core/dist/sidecar/sap-ade-sidecar-linux-x64",
      "/repo/takt-core/dist/sidecar/sap-ade-sidecar-win32-x64.exe",
    ]);

    const artifacts = inspectCoreSidecarArtifacts("/repo/takt-core", { existsSync });
    NodeAssert.equal(artifacts.found, true);

    const config = parseArgs(
      [
        "--version",
        "1.4.2",
        "--core-version",
        "1.4.4",
        "--upstream",
        "0.1.17",
        "--core-dir",
        "/repo/takt-core",
        "--takt-dir",
        "/repo/takt",
        "--skip-wait",
        "--dry-run",
      ],
      {},
    );
    const plan = buildShipPlan(config, { existsSync });
    NodeAssert.equal(plan.steps[0].action, "verify-core-artifacts");
    NodeAssert.equal(plan.steps[0].artifacts.found, true);
    NodeAssert.equal(plan.steps[4].action, "skip");
    NodeAssert.equal(plan.steps[4].skipReason, "--skip-wait");
  },
);

NodeTest.test("runTaktShip executes zero mutations in --dry-run", async () => {
  const calls = [];
  const output = [];
  const config = parseArgs(
    [
      "--version",
      "1.4.2",
      "--upstream",
      "0.1.17",
      "--takt-dir",
      "/repo/takt",
      "--skip-core",
      "--dry-run",
    ],
    {},
  );
  const result = await runTaktShip(config, {
    existsSync: makeExists(["/repo/takt"]),
    getGitStatus: () => {
      throw new Error("should not call git status in dry-run");
    },
    runCommand: (cmd, args) => calls.push([cmd, args]),
    waitForGithubWorkflow: () => {
      throw new Error("should not wait in dry-run");
    },
    writeStdout: (chunk) => output.push(chunk),
  });

  NodeAssert.equal(result.dryRun, true);
  NodeAssert.equal(calls.length, 0);
  NodeAssert.match(output.join(""), /skipped \(--skip-core\)/);
});

NodeTest.test("runTaktShip refuses mutating runs without --yes", async () => {
  const config = parseArgs(
    ["--version", "1.4.2", "--upstream", "0.1.17", "--takt-dir", "/repo/takt"],
    {},
  );
  await NodeAssert.rejects(
    () =>
      runTaktShip(config, {
        existsSync: makeExists(["/repo/takt"]),
        getGitStatus: () => "",
        runCommand: () => {
          throw new Error("should not execute commands");
        },
        writeStdout: () => {},
      }),
    /without --yes/,
  );
});

NodeTest.test("runTaktShip rejects unsafe release notes and dirty worktrees", async () => {
  const unsafeConfig = parseArgs(
    [
      "--version",
      "1.4.2",
      "--upstream",
      "0.1.17",
      "--takt-dir",
      "/repo/takt",
      "--notes-file",
      "/repo/notes.md",
      "--dry-run",
    ],
    {},
  );
  await NodeAssert.rejects(
    () =>
      runTaktShip(unsafeConfig, {
        existsSync: makeExists(["/repo/takt", "/repo/notes.md"]),
        readFileSync: () => "Fixed dump on SAP_SID=EQ1 environment.",
        writeStdout: () => {},
      }),
    /hygiene\/anonymization/,
  );

  const dirtyConfig = parseArgs(
    ["--version", "1.4.2", "--upstream", "0.1.17", "--takt-dir", "/repo/takt", "--yes"],
    {},
  );
  await NodeAssert.rejects(
    () =>
      runTaktShip(dirtyConfig, {
        existsSync: makeExists(["/repo/takt"]),
        getGitStatus: () => " M apps/web/src/index.css",
        runCommand: () => {
          throw new Error("should not execute commands");
        },
        writeStdout: () => {},
      }),
    /not clean in takt repo/,
  );

  const dirtyCoreConfig = parseArgs(
    [
      "--version",
      "1.4.2",
      "--core-version",
      "1.4.4",
      "--upstream",
      "0.1.17",
      "--core-dir",
      "/repo/takt-core",
      "--takt-dir",
      "/repo/takt",
      "--yes",
    ],
    {},
  );
  await NodeAssert.rejects(
    () =>
      runTaktShip(dirtyCoreConfig, {
        existsSync: makeExists(["/repo/takt", "/repo/takt-core"]),
        getGitStatus: (cwd) => (cwd === "/repo/takt-core" ? " M main.go" : ""),
        runCommand: () => {
          throw new Error("should not execute commands");
        },
        writeStdout: () => {},
      }),
    /not clean in takt-core repo/,
  );
});

NodeTest.test("runTaktShip executes ordered steps and waits when --yes is set", async () => {
  const executed = [];
  let waited = false;
  const config = parseArgs(
    [
      "--version",
      "1.4.2",
      "--core-version",
      "1.4.4",
      "--upstream",
      "0.1.17",
      "--core-dir",
      "/repo/takt-core",
      "--takt-dir",
      "/repo/takt",
      "--yes",
    ],
    {},
  );
  const result = await runTaktShip(config, {
    existsSync: makeExists([
      "/repo/takt",
      "/repo/takt-core",
      "/repo/takt-core/scripts/release-sidecar.mjs",
    ]),
    getGitStatus: () => "",
    runCommand: (cmd, args, opts) => executed.push({ cmd, args, cwd: opts.cwd }),
    waitForGithubWorkflow: async (step) => {
      NodeAssert.equal(step.tag, "sap-ade-v1.4.2-t3.0.1.17");
      waited = true;
    },
    writeStdout: () => {},
  });

  NodeAssert.equal(result.ok, true);
  NodeAssert.equal(waited, true);
  NodeAssert.deepEqual(
    executed.map((entry) => entry.args[0]),
    [
      NodePath.join("scripts", "release-sidecar.mjs"),
      "scripts/sap-ade/sync-core.mjs",
      NodePath.join("packages", "sap-ade-t3-adapter", "scripts", "sync-skills.mjs"),
      "scripts/sap-ade/release.mjs",
      "scripts/sap-ade/publish-gitlab-updates.mjs",
    ],
  );
});

NodeTest.test(
  "runTaktShip stops before release.mjs ship if sync leaves uncommitted changes",
  async () => {
    const executed = [];
    let statusCalls = 0;
    const config = parseArgs(
      [
        "--version",
        "1.4.2",
        "--upstream",
        "0.1.17",
        "--takt-dir",
        "/repo/takt",
        "--skip-core",
        "--skip-wait",
        "--yes",
      ],
      {},
    );
    await NodeAssert.rejects(
      () =>
        runTaktShip(config, {
          existsSync: makeExists(["/repo/takt"]),
          getGitStatus: () => {
            statusCalls += 1;
            return statusCalls === 1 ? "" : " M packages/sap-ade-core/sidecar.lock.json";
          },
          runCommand: (cmd, args) => executed.push(args[0]),
          writeStdout: () => {},
        }),
      /uncommitted changes/,
    );
    NodeAssert.deepEqual(executed, [
      "scripts/sap-ade/sync-core.mjs",
      NodePath.join("packages", "sap-ade-t3-adapter", "scripts", "sync-skills.mjs"),
    ]);
  },
);
