import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { DEFAULT_UPSTREAM_BASE_TAG } from "./seam-budget-config.mjs";
import {
  classifyChangedPaths,
  formatVerifySummary,
  parseVerifyArgs,
  readSeamBaseTag,
  scanAddedDiffHygiene,
} from "./verify.mjs";

NodeTest.describe("parseVerifyArgs", () => {
  NodeTest.it("defaults to changed mode against origin/main", () => {
    NodeAssert.deepEqual(parseVerifyArgs([]), {
      mode: "changed",
      runUi: false,
      json: false,
      base: "origin/main",
    });
  });

  NodeTest.it("parses --full, --ui, --json, and --base", () => {
    NodeAssert.deepEqual(parseVerifyArgs(["--full", "--ui", "--json", "--base", "main"]), {
      mode: "full",
      runUi: true,
      json: true,
      base: "main",
    });
    NodeAssert.deepEqual(parseVerifyArgs(["--ui", "--base=v0.1.16"]), {
      mode: "ui",
      runUi: true,
      json: false,
      base: "v0.1.16",
    });
  });

  NodeTest.it("rejects unknown flags including the removed --allow-bin-sync", () => {
    NodeAssert.throws(() => parseVerifyArgs(["--bogus"]), /Unknown option/);
    NodeAssert.throws(() => parseVerifyArgs(["--allow-bin-sync"]), /Unknown option/);
    NodeAssert.throws(() => parseVerifyArgs(["--base"]), /--base requires/);
    NodeAssert.throws(() => parseVerifyArgs(["--base", "--json"]), /--base requires/);
  });
});

NodeTest.describe("classifyChangedPaths", () => {
  NodeTest.it("selects only script tests, fmt, and lint when only scripts/sap-ade changed", () => {
    const plan = classifyChangedPaths(["scripts/sap-ade/verify.mjs", "t3.json"]);
    NodeAssert.equal(plan.runScriptTests, true);
    NodeAssert.deepEqual(plan.fmtTargets, ["scripts/sap-ade/verify.mjs", "t3.json"]);
    NodeAssert.deepEqual(plan.lintTargets, ["scripts/sap-ade/verify.mjs"]);
    NodeAssert.deepEqual(plan.typecheckPackages, []);
    NodeAssert.deepEqual(plan.unitTestPackages, []);
    NodeAssert.equal(plan.runSeamTests, false);
    NodeAssert.deepEqual(plan.seamTestFiles, []);
    NodeAssert.equal(plan.runWebUnitTests, false);
    NodeAssert.equal(plan.runBrowserTests, false);
    NodeAssert.deepEqual(plan.knipWorkspaces, []);
  });

  NodeTest.it("selects affected SAP ADE packages, seam tests, and knip workspaces", () => {
    const plan = classifyChangedPaths([
      "packages/sap-ade-t3-adapter/src/index.ts",
      "packages/sap-ade-ui/AGENTS.md",
    ]);
    NodeAssert.equal(plan.runScriptTests, false);
    NodeAssert.deepEqual(plan.lintTargets, ["packages/sap-ade-t3-adapter/src/index.ts"]);
    NodeAssert.deepEqual(plan.typecheckPackages, ["@sap-ade/t3-adapter", "@sap-ade/ui"]);
    NodeAssert.deepEqual(plan.unitTestPackages, ["@sap-ade/t3-adapter", "@sap-ade/ui"]);
    NodeAssert.equal(plan.runSeamTests, true);
    NodeAssert.equal(plan.runWebUnitTests, true);
    NodeAssert.deepEqual(plan.knipWorkspaces, ["packages/sap-ade-t3-adapter"]);
  });

  NodeTest.it(
    "maps issue tracker, source control, desktop, and web changes to their SAP tests",
    () => {
      const issuePlan = classifyChangedPaths([
        "packages/issue-tracker-sap-transport/src/server/driver.ts",
      ]);
      NodeAssert.equal(issuePlan.runSeamTests, true);
      NodeAssert.deepEqual(issuePlan.seamTestFiles, [
        "apps/server/src/issue/IssueService.sapCoexistence.test.ts",
        "packages/issue-tracker-sap-transport/src/server/SapTransportIssueTracker.test.ts",
      ]);
      NodeAssert.equal(issuePlan.runWebUnitTests, false);

      const scPlan = classifyChangedPaths(["packages/source-control-sap/src/server/driver.ts"]);
      NodeAssert.equal(scPlan.runSeamTests, true);
      NodeAssert.deepEqual(scPlan.seamTestFiles, [
        "apps/server/src/pullRequest/PullRequestService.sapCoexistence.test.ts",
        "apps/server/src/sourceControl/sapSourceControlRegistration.test.ts",
        "packages/source-control-sap/src/server/SapPullRequestProvider.test.ts",
      ]);

      const desktopPlan = classifyChangedPaths(["apps/desktop/src/updates/DesktopUpdates.ts"]);
      NodeAssert.equal(desktopPlan.runSeamTests, true);
      NodeAssert.deepEqual(desktopPlan.seamTestFiles, [
        "apps/desktop/src/updates/DesktopUpdates.sapAde.test.ts",
      ]);

      const webPlan = classifyChangedPaths([
        "apps/web/src/components/issue/sapTransportIssueUrl.ts",
      ]);
      NodeAssert.equal(webPlan.runSeamTests, false);
      NodeAssert.equal(webPlan.runWebUnitTests, true);
    },
  );

  NodeTest.it("selects @sap-ade/ui unit tests and apps/web browser tests in --ui mode", () => {
    const plan = classifyChangedPaths([], { mode: "ui", runUi: true });
    NodeAssert.deepEqual(plan.unitTestPackages, ["@sap-ade/ui"]);
    NodeAssert.equal(plan.runWebUnitTests, false);
    NodeAssert.equal(plan.runBrowserTests, true);
    NodeAssert.equal(plan.runScriptTests, false);
    NodeAssert.deepEqual(plan.knipWorkspaces, []);
  });

  NodeTest.it("selects everything in --full mode", () => {
    const plan = classifyChangedPaths([], { mode: "full", runUi: false });
    NodeAssert.equal(plan.runScriptTests, true);
    NodeAssert.equal(plan.runSeamTests, true);
    NodeAssert.equal(plan.seamTestFiles.length, 23);
    NodeAssert.equal(plan.runWebUnitTests, true);
    NodeAssert.equal(plan.runBrowserTests, false);
    NodeAssert.equal(plan.typecheckPackages.length, 3);
    NodeAssert.equal(plan.unitTestPackages.length, 3);
    NodeAssert.equal(plan.knipWorkspaces.length, 3);
  });
});

NodeTest.describe("scanAddedDiffHygiene", () => {
  NodeTest.it(
    "blocks added, modified, or untracked packages/sap-ade-core/bin/* files but allows deletions and .gitkeep/.gitignore",
    () => {
      const blocked = scanAddedDiffHygiene({
        changedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
      });
      NodeAssert.equal(blocked.ok, false);
      NodeAssert.equal(blocked.violations[0].rule, "bin-sync");

      const untracked = scanAddedDiffHygiene({
        untrackedFiles: [
          { path: "packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar", content: "" },
        ],
      });
      NodeAssert.equal(untracked.ok, false);

      const addedBinaryDiff = [
        "diff --git a/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar b/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
        "new file mode 100755",
        "--- /dev/null",
        "+++ b/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
      ].join("\n");
      NodeAssert.equal(scanAddedDiffHygiene({ diffText: addedBinaryDiff }).ok, false);

      const deletedBinaryDiff = [
        "diff --git a/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar b/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
        "deleted file mode 100755",
        "--- a/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
        "+++ /dev/null",
      ].join("\n");
      const deletion = scanAddedDiffHygiene({
        diffText: deletedBinaryDiff,
        changedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
      });
      NodeAssert.equal(deletion.ok, true, JSON.stringify(deletion.violations));

      const binaryDeletion = scanAddedDiffHygiene({
        diffText: [
          "diff --git a/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar b/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar",
          "deleted file mode 100755",
          "Binary files a/packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar and /dev/null differ",
        ].join("\n"),
        changedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
      });
      NodeAssert.equal(binaryDeletion.ok, true, JSON.stringify(binaryDeletion.violations));

      const deletionFromGitStatus = scanAddedDiffHygiene({
        changedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
        deletedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
      });
      NodeAssert.equal(deletionFromGitStatus.ok, true);

      const allowedGitignoreDiff = [
        "diff --git a/packages/sap-ade-core/bin/.gitignore b/packages/sap-ade-core/bin/.gitignore",
        "new file mode 100644",
        "--- /dev/null",
        "+++ b/packages/sap-ade-core/bin/.gitignore",
        "@@ -0,0 +1,3 @@",
        "+*",
        "+!.gitignore",
        "+!.gitkeep",
      ].join("\n");
      const allowed = scanAddedDiffHygiene({
        diffText: allowedGitignoreDiff,
        changedPaths: ["packages/sap-ade-core/bin/.gitignore"],
      });
      NodeAssert.equal(allowed.ok, true, JSON.stringify(allowed.violations));
    },
  );

  NodeTest.it("flags border-l-[234] in UI paths and ignores +++ headers", () => {
    const diffText = [
      "diff --git a/packages/sap-ade-ui/src/Card.tsx b/packages/sap-ade-ui/src/Card.tsx",
      "+++ b/packages/sap-ade-ui/src/Card.tsx",
      "@@ -1,0 +1,2 @@",
      '+export const cls = "border-l-2 px-2";',
      '+export const ok = "border-l px-2";',
      "diff --git a/packages/sap-ade-ui/AGENTS.md b/packages/sap-ade-ui/AGENTS.md",
      "+++ b/packages/sap-ade-ui/AGENTS.md",
      "@@ -1,0 +1,1 @@",
      "+Never use border-l-2 in UI components.",
    ].join("\n");

    const result = scanAddedDiffHygiene({ diffText });
    NodeAssert.equal(result.ok, false);
    NodeAssert.equal(result.violations.length, 1);
    NodeAssert.equal(result.violations[0].rule, "flat-ui-border");
    NodeAssert.equal(result.violations[0].line, 1);
  });

  NodeTest.it(
    "flags corporate domains and QAS aliases in src/ and apps/ but allows docs/ and package.json",
    () => {
      const badDiff = [
        "diff --git a/packages/sap-ade-core/src/client.ts b/packages/sap-ade-core/src/client.ts",
        "+++ b/packages/sap-ade-core/src/client.ts",
        "@@ -1,0 +1,3 @@",
        '+const host = "gl.sdvor.com";',
        '+const reg = "harbor.itlabs.io";',
        '+const sys = "QAS";',
      ].join("\n");
      const badResult = scanAddedDiffHygiene({ diffText: badDiff });
      NodeAssert.equal(badResult.ok, false);
      NodeAssert.deepEqual(
        badResult.violations.map((v) => v.rule),
        ["corp-domain", "corp-domain", "qas-alias"],
      );

      const allowedDiff = [
        "diff --git a/packages/sap-ade-core/package.json b/packages/sap-ade-core/package.json",
        "+++ b/packages/sap-ade-core/package.json",
        "@@ -1,0 +1,1 @@",
        '+"url": "https://gl.sdvor.com/agents/sap-ade/takt"',
        "diff --git a/docs/sap-ade/guide.md b/docs/sap-ade/guide.md",
        "+++ b/docs/sap-ade/guide.md",
        "@@ -1,0 +1,1 @@",
        "+Mentions QAS and gl.sdvor.com in docs",
      ].join("\n");
      const allowedResult = scanAddedDiffHygiene({ diffText: allowedDiff });
      NodeAssert.equal(allowedResult.ok, true);
    },
  );
});

NodeTest.describe("formatVerifySummary", () => {
  NodeTest.it("formats compact summary within 10 lines", () => {
    const text = formatVerifySummary(
      [
        { name: "gates", status: "PASS", durationMs: 120, detail: "" },
        { name: "script-tests", status: "PASS", durationMs: 340, detail: "" },
        { name: "fmt", status: "SKIP", durationMs: 0, detail: "" },
        { name: "lint", status: "FAIL", durationMs: 1500, detail: "unused disable" },
        { name: "typecheck", status: "SKIP", durationMs: 0, detail: "" },
        { name: "tests", status: "SKIP", durationMs: 0, detail: "" },
        { name: "knip", status: "SKIP", durationMs: 0, detail: "" },
      ],
      { ok: false, totalMs: 1960, mode: "changed" },
    );
    const lines = text.trimEnd().split("\n");
    NodeAssert.equal(lines.length <= 10, true);
    NodeAssert.match(lines[0], /FAIL/);
    NodeAssert.match(text, /\[FAIL\] lint \(1\.50s\) — unused disable/);
  });
});

NodeTest.describe("readSeamBaseTag", () => {
  NodeTest.it("reads SAP_ADE_BASE_TAG from .gitlab-ci.yml and falls back to config default", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "takt-verify-base-"));
    try {
      NodeAssert.equal(readSeamBaseTag(dir), DEFAULT_UPSTREAM_BASE_TAG);
      NodeFS.writeFileSync(
        NodePath.join(dir, ".gitlab-ci.yml"),
        'variables:\n  SAP_ADE_BASE_TAG: "v0.1.99"\n',
      );
      NodeAssert.equal(readSeamBaseTag(dir), "v0.1.99");
    } finally {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    }
  });
});
