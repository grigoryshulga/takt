import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  classifyChanges,
  findJustification,
  formatTextReport,
  isIsolatedPath,
  isSyncBranch,
  isUpstreamMergeCommit,
  parseCommitLog,
  parseDriftGuardArgs,
  parseNameStatus,
  runDriftGuard,
} from "./check-upstream-drift.mjs";

function git(cwd, args) {
  const result = NodeChildProcess.spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout.trim();
}

function makeTempRepo() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-drift-guard-"));
  git(dir, ["init", "-b", "main"]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.invalid"]);

  NodeFS.mkdirSync(NodePath.join(dir, "apps/web/src/components"), { recursive: true });
  NodeFS.mkdirSync(NodePath.join(dir, "packages/sap-ade-ui/src"), { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(dir, "apps/web/src/components/UpstreamWidget.tsx"),
    "export const v = 1;\n",
  );
  NodeFS.writeFileSync(NodePath.join(dir, "packages/sap-ade-ui/src/index.ts"), "export {};\n");
  git(dir, ["add", "."]);
  git(dir, ["commit", "-m", "chore: initial upstream"]);
  git(dir, ["tag", "v0.1.17"]);
  return dir;
}

NodeTest.describe("parseDriftGuardArgs", () => {
  NodeTest.it("parses flags and defaults", () => {
    NodeAssert.deepEqual(parseDriftGuardArgs([]), {
      base: undefined,
      head: "HEAD",
      upstreamBase: undefined,
      branch: undefined,
      json: false,
      staged: false,
    });
    NodeAssert.deepEqual(
      parseDriftGuardArgs([
        "--base",
        "origin/main",
        "--upstream-base=v0.1.17",
        "--branch",
        "feat/test",
        "--json",
        "--staged",
      ]),
      {
        base: "origin/main",
        head: "HEAD",
        upstreamBase: "v0.1.17",
        branch: "feat/test",
        json: true,
        staged: true,
      },
    );
  });

  NodeTest.it("rejects unknown or incomplete flags", () => {
    NodeAssert.throws(() => parseDriftGuardArgs(["--nope"]), /Unknown option/);
    NodeAssert.throws(() => parseDriftGuardArgs(["--base"]), /--base requires/);
    NodeAssert.throws(() => parseDriftGuardArgs(["--upstream-base", "--json"]), /--upstream-base/);
  });
});

NodeTest.describe("isIsolatedPath", () => {
  NodeTest.it("recognizes isolated SAP ADE and fork paths", () => {
    NodeAssert.equal(isIsolatedPath("packages/sap-ade-ui/src/App.tsx"), true);
    NodeAssert.equal(isIsolatedPath("packages/sap-ade-core/sidecar.lock.json"), true);
    NodeAssert.equal(isIsolatedPath("packages/source-control-sap/src/index.ts"), true);
    NodeAssert.equal(isIsolatedPath("packages/issue-tracker-sap-transport/src/index.ts"), true);
    NodeAssert.equal(isIsolatedPath("apps/web/src/sapAde.tsx"), true);
    NodeAssert.equal(isIsolatedPath("apps/web/src/sapAde/helper.ts"), true);
    NodeAssert.equal(isIsolatedPath("scripts/sap-ade/check-upstream-drift.mjs"), true);
    NodeAssert.equal(isIsolatedPath("docs/sap-ade/README.md"), true);
    NodeAssert.equal(isIsolatedPath(".gitlab-ci.yml"), true);
  });

  NodeTest.it("does not mark base upstream paths as isolated", () => {
    NodeAssert.equal(isIsolatedPath("apps/web/src/components/ChatView.tsx"), false);
    NodeAssert.equal(isIsolatedPath("apps/server/src/server.ts"), false);
    NodeAssert.equal(isIsolatedPath("packages/contracts/src/rpc.ts"), false);
  });
});

NodeTest.describe("isSyncBranch and isUpstreamMergeCommit", () => {
  NodeTest.it("detects planned upstream sync branches", () => {
    NodeAssert.equal(isSyncBranch("sync/upstream-v0.1.18"), true);
    NodeAssert.equal(isSyncBranch("feat/sap-profile"), false);
  });

  NodeTest.it("detects upstream merge commits", () => {
    NodeAssert.equal(
      isUpstreamMergeCommit({
        parents: ["aaa", "bbb"],
        subject: "Merge branch 'sync/upstream-v0.1.17' into 'main'",
      }),
      true,
    );
    NodeAssert.equal(
      isUpstreamMergeCommit({
        parents: ["aaa"],
        subject: "chore(upstream): merge T3Code v0.1.17 into sync/upstream-v0.1.17",
      }),
      true,
    );
    NodeAssert.equal(
      isUpstreamMergeCommit({
        parents: ["aaa", "bbb"],
        subject: "chore(sap-ade): sync upstream v0.1.18",
      }),
      true,
    );
    NodeAssert.equal(
      isUpstreamMergeCommit({
        parents: ["aaa", "bbb"],
        subject: "Merge branch 'feat/my-feature' into 'main'",
      }),
      false,
    );
  });
});

NodeTest.describe("findJustification", () => {
  NodeTest.it("matches approved labels and text markers", () => {
    NodeAssert.equal(
      findJustification({ labels: "bug, upstream-change" }),
      "label:upstream-change",
    );
    NodeAssert.equal(
      findJustification({ texts: ["feat(web): slot\n\nUpstream-Change: #90 profile slot"] }),
      "Upstream-Change",
    );
    NodeAssert.equal(
      findJustification({ texts: ["fix: tiny seam [seam-change]"] }),
      "[seam-change]",
    );
    NodeAssert.equal(findJustification({ texts: ["Upstream-Change:   "] }), null);
    NodeAssert.equal(
      findJustification({ texts: ["Upstream-Change:\nSigned-off-by: Test User"] }),
      null,
    );
    NodeAssert.equal(
      findJustification({ texts: ["Added docs mentioning Upstream-Change: <reason>."] }),
      null,
    );
    NodeAssert.equal(findJustification({ labels: "enhancement", texts: ["normal commit"] }), null);
  });
});

NodeTest.describe("parsers and classification", () => {
  NodeTest.it("parses name-status and commit log output", () => {
    NodeAssert.deepEqual(parseNameStatus("M\tapps/web/src/a.ts\nA\tapps/web/src/sapAde/b.ts\n"), [
      { status: "M", path: "apps/web/src/a.ts" },
      { status: "A", path: "apps/web/src/sapAde/b.ts" },
    ]);
    NodeAssert.deepEqual(parseCommitLog("abc\x1fp1 p2\x1fsubj\x1fbody text\x1e"), [
      { sha: "abc", parents: ["p1", "p2"], subject: "subj", body: "body text" },
    ]);
  });

  NodeTest.it(
    "classifies generated, isolated, exempt, upstream, and new non-isolated files",
    () => {
      const entries = [
        { status: "M", path: "pnpm-lock.yaml" },
        { status: "M", path: "packages/sap-ade-ui/src/a.tsx" },
        { status: "M", path: "apps/web/src/components/desktopUpdate.logic.ts" },
        { status: "M", path: "apps/web/src/components/ChatView.tsx" },
        { status: "A", path: "apps/web/src/components/NewHelper.tsx" },
      ];
      const result = classifyChanges(
        entries,
        (filePath) => filePath === "apps/web/src/components/ChatView.tsx",
      );
      NodeAssert.equal(result.generated.length, 1);
      NodeAssert.equal(result.isolated.length, 1);
      NodeAssert.equal(result.exempt.length, 1);
      NodeAssert.deepEqual(
        result.upstreamTouched.map((file) => file.path),
        ["apps/web/src/components/ChatView.tsx"],
      );
      NodeAssert.deepEqual(
        result.newNonIsolated.map((file) => file.path),
        ["apps/web/src/components/NewHelper.tsx"],
      );
    },
  );
});

NodeTest.describe("runDriftGuard integration", () => {
  NodeTest.it(
    "blocks unapproved edits to existing upstream files and passes with justification",
    () => {
      const repo = makeTempRepo();
      try {
        const base = git(repo, ["rev-parse", "HEAD"]);
        git(repo, ["checkout", "-b", "feat/drift-test"]);
        NodeFS.writeFileSync(
          NodePath.join(repo, "apps/web/src/components/UpstreamWidget.tsx"),
          "export const v = 2;\n",
        );
        git(repo, ["add", "."]);
        git(repo, ["commit", "-m", "feat: change upstream widget"]);

        const failed = runDriftGuard({
          cwd: repo,
          base,
          upstreamBase: "v0.1.17",
          env: {},
        });
        NodeAssert.equal(failed.ok, false);
        NodeAssert.equal(failed.upstreamTouched.length, 1);
        NodeAssert.match(formatTextReport(failed), /FAILED/);

        const justifiedByLabel = runDriftGuard({
          cwd: repo,
          base,
          upstreamBase: "v0.1.17",
          env: { CI_MERGE_REQUEST_LABELS: "upstream-change" },
        });
        NodeAssert.equal(justifiedByLabel.ok, true);
        NodeAssert.equal(justifiedByLabel.justification, "label:upstream-change");
        NodeAssert.match(formatTextReport(justifiedByLabel), /justified/);

        git(repo, [
          "commit",
          "--amend",
          "-m",
          "feat: change upstream widget\n\nUpstream-Change: #107 verified minimal seam",
        ]);
        const justifiedByTrailer = runDriftGuard({
          cwd: repo,
          base,
          upstreamBase: "v0.1.17",
          env: {},
        });
        NodeAssert.equal(justifiedByTrailer.ok, true);
        NodeAssert.equal(justifiedByTrailer.justification, "Upstream-Change");
      } finally {
        NodeFS.rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  NodeTest.it("skips sync/upstream-* branches and upstream merge commits", () => {
    const repo = makeTempRepo();
    try {
      const base = git(repo, ["rev-parse", "HEAD"]);
      git(repo, ["checkout", "-b", "sync/upstream-v0.1.18"]);
      NodeFS.writeFileSync(
        NodePath.join(repo, "apps/web/src/components/UpstreamWidget.tsx"),
        "export const v = 3;\n",
      );
      git(repo, ["add", "."]);
      git(repo, ["commit", "-m", "chore(upstream): merge T3Code v0.1.18"]);

      const skippedBranch = runDriftGuard({
        cwd: repo,
        base,
        upstreamBase: "v0.1.17",
        env: {},
      });
      NodeAssert.equal(skippedBranch.ok, true);
      NodeAssert.equal(skippedBranch.skipped, true);

      git(repo, ["checkout", "main"]);
      git(repo, [
        "merge",
        "--no-ff",
        "sync/upstream-v0.1.18",
        "-m",
        "Merge branch 'sync/upstream-v0.1.18' into 'main'",
      ]);

      const skippedMerge = runDriftGuard({
        cwd: repo,
        base,
        upstreamBase: "v0.1.17",
        branch: "main",
        env: {},
      });
      NodeAssert.equal(skippedMerge.ok, true);
      NodeAssert.equal(skippedMerge.skipped, true);
      NodeAssert.match(skippedMerge.reason, /^upstream-merge:/);
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });

  NodeTest.it("allows isolated edits and advisory new non-isolated files", () => {
    const repo = makeTempRepo();
    try {
      const base = git(repo, ["rev-parse", "HEAD"]);
      git(repo, ["checkout", "-b", "feat/isolated"]);
      NodeFS.writeFileSync(
        NodePath.join(repo, "packages/sap-ade-ui/src/index.ts"),
        "export const x = 1;\n",
      );
      NodeFS.writeFileSync(
        NodePath.join(repo, "apps/web/src/components/BrandNewFile.ts"),
        "export const y = 2;\n",
      );
      git(repo, ["add", "."]);
      git(repo, ["commit", "-m", "feat: add isolated code"]);

      const report = runDriftGuard({
        cwd: repo,
        base,
        upstreamBase: "v0.1.17",
        env: {},
      });
      NodeAssert.equal(report.ok, true);
      NodeAssert.equal(report.upstreamTouched.length, 0);
      NodeAssert.equal(report.isolated.length, 1);
      NodeAssert.equal(report.newNonIsolated.length, 1);
      NodeAssert.match(formatTextReport(report), /advisory/);
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });

  NodeTest.it(
    "skips post-merge default-branch CI pipelines and fails fast on missing MR diff base",
    () => {
      const repo = makeTempRepo();
      try {
        NodeFS.writeFileSync(
          NodePath.join(repo, "apps/web/src/components/UpstreamWidget.tsx"),
          "export const v = 4;\n",
        );
        git(repo, ["add", "."]);
        git(repo, ["commit", "-m", "feat: merged via MR label without commit trailer"]);

        const postMergeMain = runDriftGuard({
          cwd: repo,
          upstreamBase: "v0.1.17",
          env: {
            CI: "true",
            CI_COMMIT_BRANCH: "main",
            CI_DEFAULT_BRANCH: "main",
          },
        });
        NodeAssert.equal(postMergeMain.ok, true);
        NodeAssert.equal(postMergeMain.skipped, true);
        NodeAssert.equal(postMergeMain.reason, "default-branch-post-merge:main");

        NodeAssert.throws(
          () =>
            runDriftGuard({
              cwd: repo,
              upstreamBase: "v0.1.17",
              env: {
                CI: "true",
                CI_MERGE_REQUEST_IID: "185",
                CI_MERGE_REQUEST_SOURCE_BRANCH_NAME: "feat/test",
                CI_MERGE_REQUEST_DIFF_BASE_SHA: "deadbeefdeadbeefdeadbeefdeadbeefdeadbeef",
              },
            }),
          /CI_MERGE_REQUEST_DIFF_BASE_SHA does not resolve/,
        );
      } finally {
        NodeFS.rmSync(repo, { recursive: true, force: true });
      }
    },
  );

  NodeTest.it("defaults --staged to HEAD and respects commit trailers with explicit --base", () => {
    const repo = makeTempRepo();
    try {
      const base = git(repo, ["rev-parse", "HEAD"]);
      git(repo, ["checkout", "-b", "feat/staged-check"]);
      NodeFS.writeFileSync(
        NodePath.join(repo, "apps/web/src/components/UpstreamWidget.tsx"),
        "export const v = 5;\n",
      );
      git(repo, ["add", "."]);
      git(repo, ["commit", "-m", "feat: seam\n\nUpstream-Change: #107 justified"]);

      const stagedClean = runDriftGuard({
        cwd: repo,
        upstreamBase: "v0.1.17",
        staged: true,
        env: {},
      });
      NodeAssert.equal(stagedClean.ok, true);
      NodeAssert.equal(stagedClean.base, "HEAD");
      NodeAssert.equal(stagedClean.upstreamTouched.length, 0);

      const stagedFromBase = runDriftGuard({
        cwd: repo,
        base,
        upstreamBase: "v0.1.17",
        staged: true,
        env: {},
      });
      NodeAssert.equal(stagedFromBase.ok, true);
      NodeAssert.equal(stagedFromBase.justification, "Upstream-Change");
    } finally {
      NodeFS.rmSync(repo, { recursive: true, force: true });
    }
  });
});
