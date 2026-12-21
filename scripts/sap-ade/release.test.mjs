import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  buildShipCommands,
  buildTagPushCommands,
  bumpPatchVersion,
  checkReleaseNotesHygiene,
  formatReleaseTag,
  formatShipCommitMessage,
  insertChangelogEntry,
  listCommitsIfBaseExists,
  parseArgs,
  parseConventionalCommits,
  renderChangelogEntry,
  renderDesktopReleaseNotes,
} from "./release.mjs";

const RELEASE_SCRIPT = NodeURL.fileURLToPath(new URL("./release.mjs", import.meta.url));

NodeTest.test("formatReleaseTag validates SemVer and produces URL-safe SAP ADE tags", () => {
  NodeAssert.equal(formatReleaseTag("0.5.0", "0.1.14"), "sap-ade-v0.5.0-t3.0.1.14");
  NodeAssert.equal(formatReleaseTag("v0.5.1", "v0.1.15"), "sap-ade-v0.5.1-t3.0.1.15");
  NodeAssert.throws(() => formatReleaseTag("0.5.0-beta.1", "0.1.14"));
  NodeAssert.throws(() => formatReleaseTag("bad", "0.1.14"));
});

NodeTest.test("bumpPatchVersion increments patch or defaults to 0.5.0", () => {
  NodeAssert.equal(bumpPatchVersion(undefined), "0.5.0");
  NodeAssert.equal(bumpPatchVersion("0.5.0"), "0.5.1");
  NodeAssert.equal(bumpPatchVersion("1.2.9"), "1.2.10");
});

NodeTest.test("renderDesktopReleaseNotes generates T3 Code update-popover markdown", () => {
  const commits = parseConventionalCommits([
    "abc1234\tfeat(sap-ade): enable GitLab GPR auto-updater",
    "def5678\tfix(sap-ade-ui): restore vertical scrolling in diff viewer",
    "1112223\tfix(sap-ade): fix 2",
    "2223334\tfix(sap-ade): fix 3",
    "3334445\tfix(sap-ade): fix 4",
    "4445556\tfix(sap-ade): fix 5",
    "5556667\tfix(sap-ade): fix 6",
    "6667778\tfix(sap-ade): fix 7",
    "7778889\tMerge branch 'foo' into 'sap-ade/main'",
  ]);

  NodeAssert.equal(commits.length, 8);
  const notes = renderDesktopReleaseNotes({
    version: "0.5.0",
    upstreamVersion: "0.1.14",
    commits,
  });

  NodeAssert.match(notes, /^\*\*v0\.5\.0\*\* · 8 изменений \(T3 Code 0\.1\.14\)/);
  NodeAssert.match(notes, /- \*\*sap-ade\.\*\* Enable GitLab GPR auto-updater\./);
  NodeAssert.match(notes, /### Plus 1 more bug fix\./);
  NodeAssert.match(notes, /<details>\n<summary>Full changelog<\/summary>/);
  NodeAssert.match(notes, /- `abc1234` feat\(sap-ade\): enable GitLab GPR auto-updater/);
});

NodeTest.test("insertChangelogEntry inserts right below Unreleased and rejects duplicates", () => {
  const initial = `# Changelog

## [Unreleased]

## [0.5.0] - 2026-12-01 (T3 Code 0.1.14)

### Added

- feat: initial
`;
  const entry = renderChangelogEntry({
    version: "0.5.1",
    upstreamVersion: "0.1.14",
    date: "2026-12-07",
    commits: parseConventionalCommits(["abc1234\tfix(sap-ade): fix crash"]),
  });

  const updated = insertChangelogEntry(initial, entry, "0.5.1");
  NodeAssert.ok(
    updated.indexOf("## [Unreleased]") < updated.indexOf("## [0.5.1]"),
    "new release should appear after Unreleased",
  );
  NodeAssert.ok(
    updated.indexOf("## [0.5.1]") < updated.indexOf("## [0.5.0]"),
    "new release should appear before older releases",
  );
  NodeAssert.throws(() => insertChangelogEntry(updated, entry, "0.5.1"));
});

NodeTest.test("buildTagPushCommands pushes only the release tag without main", () => {
  const tag = "sap-ade-v1.3.2-t3.0.1.16";
  const notesPath = "/tmp/docs/sap-ade/releases/1.3.2.md";
  const commands = buildTagPushCommands(tag, notesPath);

  NodeAssert.deepEqual(commands, [
    ["tag", "-a", tag, "-F", notesPath],
    ["push", "origin", tag],
    ["push", "github", tag],
  ]);

  const githubPush = commands.find((args) => args[0] === "push" && args[1] === "github");
  NodeAssert.ok(githubPush);
  NodeAssert.equal(githubPush.includes("main"), false);
});

const makeSidecarLock = () => ({
  schemaVersion: 1,
  version: "1.3.4",
  sourceHash: "d".repeat(64),
  packageName: "takt-core-sidecar",
  gitlabProjectPath: "sap-agent-tools/takt-core",
  githubReleaseTag: "takt-core-sidecar-v1.3.4",
  targets: {
    "darwin-arm64": {
      file: "darwin-arm64/sap-ade-sidecar",
      packageFileName: "sap-ade-sidecar-darwin-arm64",
      sha256: "1".repeat(64),
      size: 10,
    },
    "linux-x64": {
      file: "linux-x64/sap-ade-sidecar",
      packageFileName: "sap-ade-sidecar-linux-x64",
      sha256: "2".repeat(64),
      size: 20,
    },
    "win32-x64": {
      file: "win32-x64/sap-ade-sidecar.exe",
      packageFileName: "sap-ade-sidecar-win32-x64.exe",
      sha256: "3".repeat(64),
      size: 30,
    },
  },
});

NodeTest.test(
  "verifySidecarGithubAssets requires all 3 target assets with matching sizes and digests",
  async () => {
    const { verifySidecarGithubAssets } = await import("./release.mjs");
    const lock = makeSidecarLock();
    const calls = [];
    const spawnGh = (args) => {
      calls.push(args);
      return {
        status: 0,
        stdout: JSON.stringify({
          assets: [
            {
              name: "sap-ade-sidecar-darwin-arm64",
              size: 10,
              digest: `sha256:${"1".repeat(64)}`,
            },
            {
              name: "sap-ade-sidecar-linux-x64",
              size: 20,
              digest: `sha256:${"2".repeat(64)}`,
            },
            {
              name: "sap-ade-sidecar-win32-x64.exe",
              size: 30,
              digest: `sha256:${"3".repeat(64)}`,
            },
          ],
        }),
        stderr: "",
      };
    };
    const result = verifySidecarGithubAssets(lock, {
      githubRepo: "owner/repo",
      env: {},
      spawnGh,
    });
    NodeAssert.equal(result.ok, true);
    NodeAssert.equal(result.tag, "takt-core-sidecar-v1.3.4");
    NodeAssert.equal(result.assets.length, 3);
    NodeAssert.deepEqual(calls[0], [
      "release",
      "view",
      "takt-core-sidecar-v1.3.4",
      "--repo",
      "owner/repo",
      "--json",
      "assets",
    ]);

    const missing = verifySidecarGithubAssets.bind(null, lock, {
      githubRepo: "owner/repo",
      env: {},
      spawnGh: () => ({
        status: 0,
        stdout: JSON.stringify({ assets: [{ name: "sap-ade-sidecar-linux-x64", size: 20 }] }),
        stderr: "",
      }),
    });
    NodeAssert.throws(missing, /missing asset/);

    const mismatch = verifySidecarGithubAssets.bind(null, lock, {
      githubRepo: "owner/repo",
      env: {},
      spawnGh: () => ({
        status: 0,
        stdout: JSON.stringify({
          assets: [
            { name: "sap-ade-sidecar-darwin-arm64", size: 11 },
            { name: "sap-ade-sidecar-linux-x64", size: 20 },
            { name: "sap-ade-sidecar-win32-x64.exe", size: 30 },
          ],
        }),
        stderr: "",
      }),
    });
    NodeAssert.throws(mismatch, /size mismatch/);

    const failed = verifySidecarGithubAssets.bind(null, lock, {
      githubRepo: "owner/repo",
      env: {},
      spawnGh: () => ({ status: 1, stdout: "", stderr: "release not found" }),
    });
    NodeAssert.throws(failed, /Could not verify GitHub release/);
  },
);

NodeTest.test("parseArgs supports ship command with --notes, --yes, and --dry-run", () => {
  const parsed = parseArgs([
    "ship",
    "--version",
    "1.5.0",
    "--upstream",
    "0.1.16",
    "--notes",
    "/tmp/1.5.0.md",
    "--yes",
    "--dry-run",
  ]);
  NodeAssert.equal(parsed.command, "ship");
  NodeAssert.equal(parsed.version, "1.5.0");
  NodeAssert.equal(parsed.upstream, "0.1.16");
  NodeAssert.equal(parsed.notesPath, "/tmp/1.5.0.md");
  NodeAssert.equal(parsed.yes, true);
  NodeAssert.equal(parsed.dryRun, true);
});

NodeTest.test("checkReleaseNotesHygiene allows clean notes and catches sensitive patterns", () => {
  const clean = `**v1.5.0** · 2 изменений (T3 Code 0.1.16)

- **SHA-256 / UTF-8.** Проверена кодировка и суммы на DEV / TEST / PRD (#157).
`;
  NodeAssert.deepEqual(checkReleaseNotesHygiene(clean), []);

  const dirty = [
    "https://gl.example.sdvor.com/sap-agent-tools/takt",
    "Check on QAS system or SAP_SID=EQ1",
    "glpat-1234567890abcdefghij",
    "ghp_1234567890abcdefghijklmnop",
    "Fixed issue PROJ-123 and SAP-42",
  ].join("\n");

  const rules = new Set(checkReleaseNotesHygiene(dirty).map((item) => item.rule));
  NodeAssert.deepEqual([...rules].toSorted(), [
    "corp-domain",
    "jira-key",
    "sap-sid",
    "secret-token",
  ]);
});

NodeTest.test("buildShipCommands commits with [ci skip] and never pushes main to github", () => {
  const tag = "sap-ade-v1.5.0-t3.0.1.16";
  const commitMessage = formatShipCommitMessage(tag);
  NodeAssert.equal(commitMessage, "chore(release): sap-ade-v1.5.0-t3.0.1.16 [ci skip]");

  const commands = buildShipCommands({
    tag,
    notesPath: "/tmp/docs/sap-ade/releases/1.5.0.md",
    commitMessage,
    filesToStage: ["docs/sap-ade/releases/1.5.0.md", "CHANGELOG.md"],
  });

  NodeAssert.deepEqual(commands, [
    ["add", "--", "docs/sap-ade/releases/1.5.0.md", "CHANGELOG.md"],
    ["commit", "-m", "chore(release): sap-ade-v1.5.0-t3.0.1.16 [ci skip]"],
    ["tag", "-a", tag, "-F", "/tmp/docs/sap-ade/releases/1.5.0.md"],
    ["push", "origin", "main"],
    ["push", "origin", tag],
    ["push", "github", tag],
  ]);

  const githubPush = commands.find((args) => args[0] === "push" && args[1] === "github");
  NodeAssert.ok(githubPush);
  NodeAssert.equal(githubPush.includes("main"), false);

  const tagOnly = buildShipCommands({
    tag,
    notesPath: "/tmp/docs/sap-ade/releases/1.5.0.md",
    commitMessage,
    filesToStage: [],
  });
  NodeAssert.deepEqual(tagOnly, [
    ["tag", "-a", tag, "-F", "/tmp/docs/sap-ade/releases/1.5.0.md"],
    ["push", "origin", tag],
    ["push", "github", tag],
  ]);
});

NodeTest.test(
  "release ship CLI --dry-run prints plan and rejects unsafe notes or missing --yes",
  async () => {
    const tempDir = await NodeFS.promises.mkdtemp(NodePath.join(NodeOS.tmpdir(), "sap-ade-ship-"));
    try {
      const cleanNotes = NodePath.join(tempDir, "clean.md");
      await NodeFS.promises.writeFile(
        cleanNotes,
        "**v9.9.9** · 1 изменение (T3 Code 0.1.16)\n\n- **Release.** Test ship plan.\n",
        "utf8",
      );

      const dryRun = NodeChildProcess.spawnSync(
        NodeProcess.execPath,
        [
          RELEASE_SCRIPT,
          "ship",
          "--version",
          "9.9.9",
          "--upstream",
          "0.1.16",
          "--notes",
          cleanNotes,
          "--dry-run",
        ],
        { encoding: "utf8" },
      );
      NodeAssert.equal(dryRun.status, 0, dryRun.stderr);
      NodeAssert.match(
        dryRun.stdout,
        /\[dry-run\] Release plan for sap-ade-v9\.9\.9-t3\.0\.1\.16:/,
      );
      NodeAssert.match(dryRun.stdout, /\[ci skip\]/);
      NodeAssert.match(
        dryRun.stdout,
        /origin main, origin sap-ade-v9\.9\.9-t3\.0\.1\.16, github sap-ade-v9\.9\.9-t3\.0\.1\.16/,
      );

      const dirtyNotes = NodePath.join(tempDir, "dirty.md");
      await NodeFS.promises.writeFile(
        dirtyNotes,
        "**v9.9.9** · Leak https://gl.corp.sdvor.com/foo\n",
        "utf8",
      );
      const rejected = NodeChildProcess.spawnSync(
        NodeProcess.execPath,
        [
          RELEASE_SCRIPT,
          "ship",
          "--version",
          "9.9.9",
          "--upstream",
          "0.1.16",
          "--notes",
          dirtyNotes,
          "--dry-run",
        ],
        { encoding: "utf8" },
      );
      NodeAssert.equal(rejected.status, 2);
      NodeAssert.match(rejected.stderr, /corp-domain/);

      const withoutYes = NodeChildProcess.spawnSync(
        NodeProcess.execPath,
        [
          RELEASE_SCRIPT,
          "ship",
          "--version",
          "9.9.9",
          "--upstream",
          "0.1.16",
          "--notes",
          cleanNotes,
        ],
        { encoding: "utf8" },
      );
      NodeAssert.equal(withoutYes.status, 2);
    } finally {
      await NodeFS.promises.rm(tempDir, { recursive: true, force: true });
    }
  },
);

NodeTest.test(
  "listCommitsIfBaseExists handles missing baseRef in shallow clones without failing",
  () => {
    const calls = [];
    const missing = listCommitsIfBaseExists("v0.1.16", (args) => {
      calls.push(args);
      return { status: 1, stdout: "", stderr: "" };
    });
    NodeAssert.deepEqual(missing, { baseRefAvailable: false, commits: [] });
    NodeAssert.deepEqual(calls, [["rev-parse", "--verify", "--quiet", "v0.1.16^{commit}"]]);

    const presentCalls = [];
    const present = listCommitsIfBaseExists("v0.1.16", (args) => {
      presentCalls.push(args);
      if (args[0] === "rev-parse") return { status: 0, stdout: "abc123\n", stderr: "" };
      return { status: 0, stdout: "abc1234\tfeat(sap-ade): fast ship\n", stderr: "" };
    });
    NodeAssert.equal(present.baseRefAvailable, true);
    NodeAssert.equal(present.commits.length, 1);
    NodeAssert.equal(present.commits[0].type, "feat");
    NodeAssert.deepEqual(presentCalls[1], [
      "log",
      "--no-merges",
      "--format=%h%x09%s",
      "v0.1.16..HEAD",
    ]);
  },
);
