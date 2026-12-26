import * as NodeAssert from "node:assert/strict";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { UsageError, buildShipPlan, formatPlan, parseArgs, runTaktShip } from "./takt-ship.mjs";

const makeExists = (existingPaths) => {
  const set = new Set(existingPaths.map((p) => NodePath.resolve(p)));
  return (p) => set.has(NodePath.resolve(p));
};

NodeTest.test("parseArgs validates required version, semver flags, and unknown options", () => {
  NodeAssert.throws(() => parseArgs([]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version", "bad"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version", "1.4.2", "--unknown"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version"]), UsageError);
  NodeAssert.throws(() => parseArgs(["--version="]), UsageError);

  const parsed = parseArgs(
    [
      "--version",
      "v1.4.2",
      "--upstream",
      "0.1.17",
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
  NodeAssert.equal(parsed.upstream, "0.1.17");
  NodeAssert.equal(parsed.taktDir, "/tmp/takt");
  NodeAssert.equal(parsed.notesFile, "/tmp/notes.md");
  NodeAssert.equal(parsed.dryRun, true);
  NodeAssert.equal(parsed.skipWait, true);
  NodeAssert.equal(parsed.yes, false);
});

NodeTest.test("buildShipPlan emits deterministic monorepo release plan", () => {
  const config = parseArgs(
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
  const plan = buildShipPlan(config);

  NodeAssert.equal(plan.tag, "sap-ade-v1.4.2-t3.0.1.17");
  NodeAssert.deepEqual(
    plan.steps.map((s) => s.id),
    [
      "verify-core-skills",
      "sync-skills",
      "release-ship",
      "wait-github-release",
      "sync-gitlab-updates",
    ],
  );
  NodeAssert.ok(plan.steps[0].args.includes("--check"));
  NodeAssert.ok(plan.steps[1].args.includes("--check"));
  NodeAssert.deepEqual(plan.steps[2].args, [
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
  NodeAssert.equal(plan.steps[3].workflow, "sap-ade-release.yml");
  NodeAssert.ok(plan.steps[4].args.includes("--dry-run"));

  const text = formatPlan(plan, { dryRun: true });
  NodeAssert.match(text, /\[dry-run\] Takt ship plan for sap-ade-v1\.4\.2-t3\.0\.1\.17:/);
  NodeAssert.match(text, /build-skills-bundle\.mjs --check/);
  NodeAssert.match(text, /sync-skills\.mjs/);
  NodeAssert.match(text, /release\.mjs ship --version 1\.4\.2/);
  NodeAssert.match(text, /publish-gitlab-updates\.mjs --from-github-release/);
});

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
      "--skip-wait",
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
  NodeAssert.match(output.join(""), /skipped \(--skip-wait\)/);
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
});

NodeTest.test("runTaktShip executes ordered steps and waits when --yes is set", async () => {
  const executed = [];
  let waited = false;
  const config = parseArgs(
    ["--version", "1.4.2", "--upstream", "0.1.17", "--takt-dir", "/repo/takt", "--yes"],
    {},
  );
  const result = await runTaktShip(config, {
    existsSync: makeExists(["/repo/takt"]),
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
      NodePath.join("packages", "sap-ade-core", "scripts", "build-skills-bundle.mjs"),
      NodePath.join("packages", "sap-ade-t3-adapter", "scripts", "sync-skills.mjs"),
      "scripts/sap-ade/release.mjs",
      "scripts/sap-ade/publish-gitlab-updates.mjs",
    ],
  );
});

NodeTest.test(
  "runTaktShip stops before release.mjs ship if skills sync leaves uncommitted changes",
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
            return statusCalls === 1
              ? ""
              : " M packages/sap-ade-t3-adapter/src/taktAbapCodingSkill.generated.ts";
          },
          runCommand: (cmd, args) => executed.push(args[0]),
          writeStdout: () => {},
        }),
      /uncommitted changes/,
    );
    NodeAssert.deepEqual(executed, [
      NodePath.join("packages", "sap-ade-core", "scripts", "build-skills-bundle.mjs"),
      NodePath.join("packages", "sap-ade-t3-adapter", "scripts", "sync-skills.mjs"),
    ]);
  },
);
