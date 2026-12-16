import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import {
  classifyChangedPaths,
  formatVerifySummary,
  parseVerifyArgs,
  scanAddedDiffHygiene,
} from "./verify.mjs";

NodeTest.describe("parseVerifyArgs", () => {
  NodeTest.it("defaults to changed mode against origin/main", () => {
    NodeAssert.deepEqual(parseVerifyArgs([]), {
      mode: "changed",
      runUi: false,
      json: false,
      base: "origin/main",
      allowBinSync: false,
    });
  });

  NodeTest.it("parses --full, --ui, --json, --base, and --allow-bin-sync", () => {
    NodeAssert.deepEqual(
      parseVerifyArgs(["--full", "--ui", "--json", "--base", "main", "--allow-bin-sync"]),
      {
        mode: "full",
        runUi: true,
        json: true,
        base: "main",
        allowBinSync: true,
      },
    );
    NodeAssert.deepEqual(parseVerifyArgs(["--ui", "--base=v0.1.16"]), {
      mode: "ui",
      runUi: true,
      json: false,
      base: "v0.1.16",
      allowBinSync: false,
    });
  });

  NodeTest.it("rejects unknown flags and missing --base value", () => {
    NodeAssert.throws(() => parseVerifyArgs(["--bogus"]), /Unknown option/);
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
    NodeAssert.deepEqual(plan.knipWorkspaces, ["packages/sap-ade-t3-adapter"]);
  });

  NodeTest.it("selects @sap-ade/ui unit tests and apps/web browser tests in --ui mode", () => {
    const plan = classifyChangedPaths([], { mode: "ui", runUi: true });
    NodeAssert.deepEqual(plan.unitTestPackages, ["@sap-ade/ui"]);
    NodeAssert.equal(plan.runBrowserTests, true);
    NodeAssert.equal(plan.runScriptTests, false);
    NodeAssert.deepEqual(plan.knipWorkspaces, []);
  });

  NodeTest.it("selects everything in --full mode", () => {
    const plan = classifyChangedPaths([], { mode: "full", runUi: false });
    NodeAssert.equal(plan.runScriptTests, true);
    NodeAssert.equal(plan.runSeamTests, true);
    NodeAssert.equal(plan.runBrowserTests, false);
    NodeAssert.equal(plan.typecheckPackages.length, 3);
    NodeAssert.equal(plan.unitTestPackages.length, 3);
    NodeAssert.equal(plan.knipWorkspaces.length, 3);
  });
});

NodeTest.describe("scanAddedDiffHygiene", () => {
  NodeTest.it("blocks packages/sap-ade-core/bin/* unless --allow-bin-sync is set", () => {
    const blocked = scanAddedDiffHygiene({
      changedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
    });
    NodeAssert.equal(blocked.ok, false);
    NodeAssert.equal(blocked.violations[0].rule, "bin-sync");

    const allowed = scanAddedDiffHygiene({
      changedPaths: ["packages/sap-ade-core/bin/linux-x64/sap-ade-sidecar"],
      allowBinSync: true,
    });
    NodeAssert.equal(allowed.ok, true);
  });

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
        '+"url": "https://gl.sdvor.com/sap-agent-tools/takt"',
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
