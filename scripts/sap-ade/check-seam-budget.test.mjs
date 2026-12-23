import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

import {
  classifyExemptCategory,
  classifySubsystem,
  formatGitFailure,
  formatTextReport,
  measureSeamBudget,
  parseHunkCountsByFile,
  parseNumstatZ,
  parseSeamBudgetArgs,
} from "./check-seam-budget.mjs";
import { DEFAULT_UPSTREAM_BASE_TAG } from "./seam-budget-config.mjs";

const SCRIPT_PATH = NodePath.resolve(
  NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
  "check-seam-budget.mjs",
);
const TEMP_DIRS = [];

function makeTempDir(prefix = "takt-seam-budget-") {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  TEMP_DIRS.push(dir);
  return dir;
}

function runGit(cwd, args, options = {}) {
  const result = NodeChildProcess.spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  if (result.status !== 0 || result.error) {
    throw new Error(
      `git ${args.join(" ")} failed (${result.status}): ${result.error?.message ?? ""} ${result.stderr ?? ""}`,
    );
  }
  return result.stdout ?? "";
}

function write(root, relPath, content) {
  const fullPath = NodePath.join(root, relPath);
  NodeFS.mkdirSync(NodePath.dirname(fullPath), { recursive: true });
  NodeFS.writeFileSync(fullPath, content);
}

function commitAll(root, message) {
  runGit(root, ["add", "-A"]);
  runGit(root, ["commit", "-m", message]);
}

function initRepo() {
  const root = makeTempDir();
  runGit(root, ["init", "-b", "main"]);
  runGit(root, ["config", "user.name", "Seam Budget Tests"]);
  runGit(root, ["config", "user.email", "seam-budget@example.invalid"]);
  runGit(root, ["config", "commit.gpgsign", "false"]);
  runGit(root, ["config", "tag.gpgsign", "false"]);
  return root;
}

function runCli(cwd, args) {
  return NodeChildProcess.spawnSync(NodeProcess.execPath, [SCRIPT_PATH, ...args], {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

function runCliPiped(cwd, args) {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(NodeProcess.execPath, [SCRIPT_PATH, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdoutChunks = [];
    const stderrChunks = [];
    child.stdout.on("data", (chunk) => stdoutChunks.push(chunk));
    child.stderr.on("data", (chunk) => stderrChunks.push(chunk));
    child.on("error", reject);
    child.on("close", (status) => {
      resolve({
        status,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
  });
}

NodeTest.after(() => {
  for (const dir of TEMP_DIRS) {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

NodeTest.describe("parseSeamBudgetArgs", () => {
  NodeTest.it("uses DEFAULT_UPSTREAM_BASE_TAG and HEAD by default", () => {
    NodeAssert.deepEqual(parseSeamBudgetArgs([]), {
      base: DEFAULT_UPSTREAM_BASE_TAG,
      head: "HEAD",
      json: false,
      staged: false,
    });
  });

  NodeTest.it("supports --base, --head, --base=, --head=, --json, and --staged/--cached", () => {
    NodeAssert.deepEqual(
      parseSeamBudgetArgs(["--base", "v0.1.17", "--head", "origin/main", "--json"]),
      {
        base: "v0.1.17",
        head: "origin/main",
        json: true,
        staged: false,
      },
    );
    NodeAssert.deepEqual(parseSeamBudgetArgs(["--base=v0.1.16", "--head=abc1234"]), {
      base: "v0.1.16",
      head: "abc1234",
      json: false,
      staged: false,
    });
    NodeAssert.deepEqual(parseSeamBudgetArgs(["--cached", "--json"]), {
      base: DEFAULT_UPSTREAM_BASE_TAG,
      head: null,
      json: true,
      staged: true,
    });
  });

  NodeTest.it("rejects --staged/--cached combined with --head and invalid flags", () => {
    NodeAssert.throws(
      () => parseSeamBudgetArgs(["--staged", "--head", "HEAD"]),
      /cannot be combined/,
    );
    NodeAssert.throws(() => parseSeamBudgetArgs(["--cached", "--head=main"]), /cannot be combined/);
    NodeAssert.throws(() => parseSeamBudgetArgs(["--base"]), /--base requires/);
    NodeAssert.throws(() => parseSeamBudgetArgs(["--base="]), /--base requires/);
    NodeAssert.throws(() => parseSeamBudgetArgs(["--head", "-bad"]), /--head requires/);
    NodeAssert.throws(() => parseSeamBudgetArgs(["--head=-bad"]), /--head requires/);
    NodeAssert.throws(() => parseSeamBudgetArgs(["--unknown"]), /Unknown option/);
  });
});

NodeTest.describe("formatGitFailure", () => {
  NodeTest.it("includes error code, signal, status, and stderr when present", () => {
    const error = Object.assign(new Error("spawnSync git ENOBUFS"), { code: "ENOBUFS" });
    const message = formatGitFailure(["diff", "--numstat"], {
      error,
      signal: "SIGTERM",
      status: null,
      stderr: "fatal: boom\n",
    });
    NodeAssert.match(message, /git diff --numstat failed/);
    NodeAssert.match(message, /ENOBUFS/);
    NodeAssert.match(message, /SIGTERM/);
    NodeAssert.match(message, /fatal: boom/);
  });
});

NodeTest.describe("parseNumstatZ and parseHunkCountsByFile", () => {
  NodeTest.it("parses NUL-delimited paths with spaces, tabs, unicode, and binary entries", () => {
    const raw = [
      "3\t1\tapps/web/src/file with spaces.ts",
      "-\t-\tassets/prod/иконка\tтест.png",
      "0\t2\tpackages/shared/trailing space ",
    ]
      .join("\0")
      .concat("\0");
    NodeAssert.deepEqual(parseNumstatZ(raw), [
      { path: "apps/web/src/file with spaces.ts", added: 3, deleted: 1, isBinary: false },
      { path: "assets/prod/иконка\tтест.png", added: 0, deleted: 0, isBinary: true },
      { path: "packages/shared/trailing space ", added: 0, deleted: 2, isBinary: false },
    ]);
  });

  NodeTest.it("counts hunks without mistaking hunk body lines for diff headers", () => {
    const diffText = [
      "diff --git a/apps/web/src/a.ts b/apps/web/src/a.ts",
      "--- a/apps/web/src/a.ts",
      "+++ b/apps/web/src/a.ts",
      "@@ -1 +1,4 @@",
      "-old",
      "++++ fake header",
      "+@@ fake hunk @@",
      "+--- fake old",
      "+diff --git a/fake b/fake",
      "@@ -10,0 +14 @@",
      "+second hunk",
      "diff --git a/apps/server/src/deleted.ts b/apps/server/src/deleted.ts",
      "deleted file mode 100644",
      "--- a/apps/server/src/deleted.ts",
      "+++ /dev/null",
      "@@ -1,2 +0,0 @@",
      "-line 1",
      "-line 2",
      'diff --git "a/apps/web/src/tab\\tname🚀.ts" "b/apps/web/src/tab\\tname🚀.ts"',
      '--- "a/apps/web/src/tab\\tname🚀.ts"\t',
      '+++ "b/apps/web/src/tab\\tname🚀.ts"\t',
      "@@ -1 +1 @@",
      "-a",
      "+b",
      "diff --git a/apps/web/src/has space.ts b/apps/web/src/has space.ts",
      "--- a/apps/web/src/has space.ts\t",
      "+++ b/apps/web/src/has space.ts\t",
      "@@ -1 +1 @@",
      "-x",
      "+y",
    ].join("\n");
    const counts = parseHunkCountsByFile(diffText);
    NodeAssert.equal(counts.get("apps/web/src/a.ts"), 2);
    NodeAssert.equal(counts.get("apps/server/src/deleted.ts"), 1);
    NodeAssert.equal(counts.get("apps/web/src/tab\tname🚀.ts"), 1);
    NodeAssert.equal(counts.get("apps/web/src/has space.ts"), 1);
    NodeAssert.equal(counts.has("fake"), false);
  });
});

NodeTest.describe("classification helpers", () => {
  NodeTest.it("classifies all expected subsystems and exempt categories", () => {
    NodeAssert.equal(classifySubsystem("apps/web/src/App.tsx"), "web");
    NodeAssert.equal(classifySubsystem("apps/server/src/main.ts"), "server");
    NodeAssert.equal(classifySubsystem("packages/provider-opencode/src/adapter.ts"), "provider");
    NodeAssert.equal(classifySubsystem("packages/contracts/src/foo.ts"), "contracts");
    NodeAssert.equal(classifySubsystem("packages/shared/src/git.ts"), "shared");
    NodeAssert.equal(classifySubsystem("apps/desktop/src/main.ts"), "desktop");
    NodeAssert.equal(classifySubsystem("scripts/foo.mjs"), "other");

    NodeAssert.equal(
      classifyExemptCategory({ path: "apps/web/src/i18n/translations/ru.ts", isBinary: false }),
      "localization",
    );
    NodeAssert.equal(
      classifyExemptCategory({ path: "assets/prod/logo.svg", isBinary: false }),
      "assets",
    );
    NodeAssert.equal(
      classifyExemptCategory({ path: "apps/web/src/some-image.png", isBinary: true }),
      "assets",
    );
    NodeAssert.equal(
      classifyExemptCategory({
        path: "apps/server/src/issue/IssueTrackerConnections.ts",
        isBinary: false,
      }),
      "runtime",
    );
  });
});

NodeTest.describe("check-seam-budget integration", () => {
  NodeTest.it(
    "reports hunks, subsystems, binary files, special paths, and exemptRuntime accurately",
    () => {
      const root = initRepo();
      write(root, "apps/web/src/view with spaces.ts", "a\nb\nc\nd\ne\n");
      write(root, "apps/server/src/service.ts", "s1\ns2\n");
      write(root, "packages/provider-opencode/src/adapter.ts", "p1\n");
      write(root, "packages/contracts/src/model.ts", "c1\n");
      write(root, "apps/web/src/i18n/translations/en.ts", "export const en = {};\n");
      write(root, "assets/prod/logo.svg", "<svg/>\n");
      write(root, "assets/prod/icon.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
      write(root, "apps/web/src/branding.ts", 'export const brand = "T3";\n');
      write(root, "apps/web/vite.config.ts", 'const name = "T3";\n');
      write(root, "docs/кириллица файл.md", "hello\n");
      commitAll(root, "base");
      runGit(root, ["tag", "v0.1.17"]);

      runGit(root, ["checkout", "-b", "feat/measure"]);
      write(root, "apps/web/src/view with spaces.ts", "a1\nb\nc\nd\ne1\n");
      write(root, "apps/server/src/service.ts", "s1\ns2\ns3\n");
      write(root, "packages/provider-opencode/src/adapter.ts", "p1\np2\n");
      write(root, "packages/contracts/src/model.ts", "c1\nc2\nc3\n");
      write(root, "apps/web/src/i18n/translations/en.ts", "export const en = { a: 1 };\n");
      write(root, "assets/prod/logo.svg", "<svg><g/></svg>\n");
      write(root, "assets/prod/icon.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x02]));
      write(root, "apps/web/src/branding.ts", 'export const brand = "Takt";\n');
      write(root, "apps/web/vite.config.ts", 'const name = "Takt";\n');
      write(root, "docs/кириллица файл.md", "hello\nworld\n");
      write(root, "packages/sap-ade-ui/src/new.ts", "export const x = 1;\n");
      write(root, "packages/sap-ade-ui/src/blob.bin", Buffer.from([0x00, 0x01, 0x02, 0x03]));
      commitAll(root, "feature changes");

      const report = measureSeamBudget({ cwd: root, base: "v0.1.17", head: "HEAD" });
      NodeAssert.equal(report.ok, true);
      NodeAssert.equal(report.base, "v0.1.17");
      NodeAssert.equal(report.head, "HEAD");
      NodeAssert.equal(report.mergeBase, runGit(root, ["rev-parse", "v0.1.17"]).trim());
      NodeAssert.equal(report.upstreamFileCount, 5);
      NodeAssert.equal(report.upstreamFiles.length, 5);
      NodeAssert.equal(report.upstreamLines, 9);
      NodeAssert.equal(report.upstreamHunks, 6);
      NodeAssert.deepEqual(report.subsystems.web, {
        files: 1,
        added: 2,
        deleted: 2,
        lines: 4,
        hunks: 2,
      });
      NodeAssert.deepEqual(report.subsystems.server, {
        files: 1,
        added: 1,
        deleted: 0,
        lines: 1,
        hunks: 1,
      });
      NodeAssert.deepEqual(report.subsystems.provider, {
        files: 1,
        added: 1,
        deleted: 0,
        lines: 1,
        hunks: 1,
      });
      NodeAssert.deepEqual(report.subsystems.contracts, {
        files: 1,
        added: 2,
        deleted: 0,
        lines: 2,
        hunks: 1,
      });
      NodeAssert.deepEqual(report.subsystems.other, {
        files: 1,
        added: 1,
        deleted: 0,
        lines: 1,
        hunks: 1,
      });
      NodeAssert.equal(report.binaryFiles.length, 2);
      const binByPath = new Map(report.binaryFiles.map((entry) => [entry.path, entry]));
      NodeAssert.equal(binByPath.get("assets/prod/icon.png")?.classification, "exempt");
      NodeAssert.equal(binByPath.get("assets/prod/icon.png")?.isBinary, true);
      NodeAssert.equal(binByPath.get("assets/prod/icon.png")?.added, 0);
      NodeAssert.equal(binByPath.get("packages/sap-ade-ui/src/blob.bin")?.classification, "new");

      NodeAssert.deepEqual(report.exemptSummary.localization, {
        files: 1,
        added: 1,
        deleted: 1,
        lines: 2,
      });
      NodeAssert.deepEqual(report.exemptSummary.assets, {
        files: 2,
        added: 1,
        deleted: 1,
        lines: 2,
      });
      NodeAssert.deepEqual(report.exemptSummary.runtime, {
        files: 2,
        added: 2,
        deleted: 2,
        lines: 4,
      });
      NodeAssert.deepEqual(report.exemptRuntime.map((entry) => entry.path).sort(), [
        "apps/web/src/branding.ts",
        "apps/web/vite.config.ts",
      ]);

      const text = formatTextReport(report);
      NodeAssert.match(text, /6 hunks/);
      NodeAssert.match(text, /Binary files: 2/);
      NodeAssert.match(text, /runtime: 2 files, \+2 -2/);
      NodeAssert.match(text, /web: 1 files, \+2 -2/);
    },
  );

  NodeTest.it(
    "uses merge-base across diverged branches and supports commit/branch/tag refs",
    () => {
      const root = initRepo();
      write(root, "apps/web/src/shared.ts", "v1\n");
      commitAll(root, "common ancestor");
      const commonSha = runGit(root, ["rev-parse", "HEAD"]).trim();
      runGit(root, ["tag", "v0.1.17"]);

      runGit(root, ["checkout", "-b", "upstream-next"]);
      write(root, "apps/server/src/upstream-only.ts", "u1\n");
      commitAll(root, "upstream advances");
      runGit(root, ["tag", "v0.1.18"]);

      runGit(root, ["checkout", "-b", "feat/branch", commonSha]);
      write(root, "apps/web/src/shared.ts", "v2\n");
      commitAll(root, "feature edits shared");
      const featSha = runGit(root, ["rev-parse", "HEAD"]).trim();

      // upstream-only.ts exists on v0.1.18, NOT on merge-base (commonSha), so it must not appear
      const byBranch = measureSeamBudget({ cwd: root, base: "v0.1.18", head: "feat/branch" });
      NodeAssert.equal(byBranch.mergeBase, commonSha);
      NodeAssert.equal(byBranch.head, "feat/branch");
      NodeAssert.equal(byBranch.upstreamFileCount, 1);
      NodeAssert.equal(byBranch.upstreamFiles[0].path, "apps/web/src/shared.ts");

      const bySha = runCli(root, ["--base=v0.1.18", `--head=${featSha}`, "--json"]);
      NodeAssert.equal(bySha.status, 0, bySha.stderr);
      const parsed = JSON.parse(bySha.stdout);
      NodeAssert.equal(parsed.mergeBase, commonSha);
      NodeAssert.equal(parsed.head, featSha);
      NodeAssert.equal(parsed.upstreamLines, 2);

      const invalidRef = runCli(root, ["--base", "does-not-exist", "--json"]);
      NodeAssert.equal(invalidRef.status, 2);
      NodeAssert.match(invalidRef.stderr, /failed/);

      const invalidHead = runCli(root, ["--base", "v0.1.17", "--head", "missing-head", "--json"]);
      NodeAssert.equal(invalidHead.status, 2);
      NodeAssert.match(invalidHead.stderr, /failed/);
    },
  );

  NodeTest.it("supports --staged/--cached and rejects --staged combined with --head", () => {
    const root = initRepo();
    write(root, "apps/web/src/staged.ts", "line1\n");
    commitAll(root, "base");
    runGit(root, ["tag", "v0.1.17"]);

    write(root, "apps/web/src/staged.ts", "line1\nline2\n");
    runGit(root, ["add", "apps/web/src/staged.ts"]);

    const staged = runCli(root, ["--base", "v0.1.17", "--staged", "--json"]);
    NodeAssert.equal(staged.status, 0, staged.stderr);
    const parsed = JSON.parse(staged.stdout);
    NodeAssert.equal(parsed.staged, true);
    NodeAssert.equal(parsed.head, null);
    NodeAssert.equal(parsed.mergeBase, null);
    NodeAssert.equal(parsed.upstreamFileCount, 1);
    NodeAssert.equal(parsed.upstreamLines, 1);
    NodeAssert.equal(parsed.upstreamHunks, 1);

    const stagedDirect = measureSeamBudget({ cwd: root, base: "v0.1.17", staged: true });
    NodeAssert.equal(stagedDirect.staged, true);
    NodeAssert.equal(stagedDirect.head, null);
    NodeAssert.equal(stagedDirect.mergeBase, null);
    NodeAssert.equal(stagedDirect.upstreamHunks, 1);

    const conflict = runCli(root, ["--staged", "--head", "HEAD", "--json"]);
    NodeAssert.equal(conflict.status, 2);
    NodeAssert.match(conflict.stderr, /cannot be combined/);
  });

  NodeTest.it(
    "handles > 2 MB numstat and > 100 KB piped JSON without ENOBUFS or truncation",
    async () => {
      const root = initRepo();
      const segment = "nested-segment-name-".repeat(5);
      const longPrefix = `packages/sap-ade-generated/${segment}/${segment}/${segment}/${segment}`;
      const fileCount = 5200;

      const lines = [
        "commit refs/heads/main",
        "committer Test <test@example.invalid> 1700000000 +0000",
        "data 4",
        "base",
        "M 100644 inline README.md",
        "data 2",
        "a\n",
      ];
      lines.push(
        "commit refs/heads/main",
        "committer Test <test@example.invalid> 1700000001 +0000",
        "data 4",
        "many",
      );
      for (let i = 0; i < fileCount; i += 1) {
        lines.push(`M 100644 inline ${longPrefix}/file-${String(i).padStart(5, "0")}.txt`);
        lines.push("data 2");
        lines.push("x\n");
      }
      const importRes = NodeChildProcess.spawnSync("git", ["fast-import", "--quiet"], {
        cwd: root,
        input: `${lines.join("\n")}\n`,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
      });
      NodeAssert.equal(importRes.status, 0, importRes.stderr);
      const baseSha = runGit(root, ["rev-list", "--max-parents=0", "main"]).trim();
      runGit(root, ["tag", "v0.1.17", baseSha]);
      runGit(root, ["checkout", "-q", "-f", "main"]);

      const numstatSize = runGit(root, [
        "diff",
        "--numstat",
        "--no-renames",
        "-z",
        "v0.1.17",
        "main",
      ]).length;
      NodeAssert.ok(numstatSize > 2 * 1024 * 1024, `expected > 2 MB numstat, got ${numstatSize}`);

      const piped = await runCliPiped(root, ["--base", "v0.1.17", "--head", "main", "--json"]);
      NodeAssert.equal(piped.status, 0, piped.stderr);
      NodeAssert.ok(
        piped.stdout.length > 100 * 1024,
        `expected > 100 KB JSON, got ${piped.stdout.length}`,
      );
      const parsed = JSON.parse(piped.stdout);
      NodeAssert.equal(parsed.ok, true);
      NodeAssert.equal(parsed.newFiles.length, fileCount);
      NodeAssert.equal(parsed.upstreamFileCount, 0);
      NodeAssert.equal(parsed.upstreamHunks, 0);

      // Confirm ENOBUFS produces non-empty diagnostic instead of blank stderr.
      NodeAssert.throws(
        () => measureSeamBudget({ cwd: root, base: "v0.1.17", head: "main", maxBuffer: 1024 }),
        /ENOBUFS/,
      );
    },
  );
});
