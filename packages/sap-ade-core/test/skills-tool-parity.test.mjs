import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import {
  checkDeprecatedPrCommitSteps,
  checkSkillToolMentions,
  collectRegisteredMcpTools,
  runSkillsToolParityCheck,
} from "../scripts/check-skills-tool-parity.mjs";

const assert = NodeAssert.default;
const { execFileSync } = NodeChildProcess;
const { test } = NodeTest;
const { fileURLToPath } = NodeURL;

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const scriptPath = fileURLToPath(
  new URL("../scripts/check-skills-tool-parity.mjs", import.meta.url),
);

test("skills-tool parity: current repo passes with zero errors", () => {
  const report = runSkillsToolParityCheck({ rootDir: repoRoot });
  assert.equal(
    report.ok,
    true,
    `Expected parity check to pass, got: ${JSON.stringify(report.errors)}`,
  );
  assert.ok(
    report.registeredToolCount >= 38 && report.registeredToolCount <= 45,
    `Expected 38..45 registered MCP tools, got ${report.registeredToolCount}`,
  );
  assert.deepEqual(report.checkedSkills, [
    "takt-abap-coding",
    "takt-atc-fix",
    "takt-data-explorer",
    "takt-investigation",
    "takt-workflow",
  ]);
  assert.equal(report.errors.length, 0);
});

test("skills-tool parity: CLI --json exits 0 and reports ok", () => {
  const stdout = execFileSync(process.execPath, [scriptPath, "--json"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  const report = JSON.parse(stdout);
  assert.equal(report.ok, true);
  assert.equal(report.checkedSkills.length, 5);
  assert.equal(report.errors.length, 0);
});

test("skills-tool parity (negative): catches invented or removed sap_nonexistent_tool", () => {
  const registeredTools = collectRegisteredMcpTools(
    fileURLToPath(new URL("../sidecar/internal/agentmcp", import.meta.url)),
  );
  const errors = checkSkillToolMentions({
    skillSlug: "takt-workflow",
    content: "Use `sap_read_source` and then call `sap_nonexistent_tool` to finish.",
    registeredTools,
  });

  assert.equal(errors.length, 1);
  assert.equal(errors[0].kind, "unknown-tool");
  assert.equal(errors[0].tool, "sap_nonexistent_tool");
  assert.equal(errors[0].line, 1);
});

test("skills-tool parity (negative): catches deprecated sap_pr_commit.steps { name, argsFile, localSource }", () => {
  const cases = [
    "Each step in `steps[]` uses `{ name, argsFile, localSource }`.",
    'Example: `{"name": "sap_write_source", "argsFile": "a.json", "localSource": "src.abap"}`',
    "Pass `localSource` to load ABAP from disk.",
    "Use `{ name, args }` for each step.",
  ];

  for (const sample of cases) {
    const errors = checkDeprecatedPrCommitSteps({
      skillSlug: "takt-workflow",
      content: sample,
    });
    assert.ok(
      errors.length >= 1 && errors[0].kind === "deprecated-pr-commit-steps",
      `Expected deprecated-pr-commit-steps error for sample: ${sample}`,
    );
  }
});

test("skills-tool parity: allows current typed { tool, args, sourceFile? } steps shape", () => {
  const content = [
    "Each step in `steps[]` uses the typed shape `{ tool, args, sourceFile? }`.",
    "Never place secrets in `sourceFile` / `argsFile` payloads.",
  ].join("\n");

  const errors = checkDeprecatedPrCommitSteps({
    skillSlug: "takt-workflow",
    content,
  });
  assert.equal(errors.length, 0);
});
