import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  buildTagPushCommands,
  bumpPatchVersion,
  formatReleaseTag,
  insertChangelogEntry,
  parseConventionalCommits,
  renderChangelogEntry,
  renderDesktopReleaseNotes,
} from "./release.mjs";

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
