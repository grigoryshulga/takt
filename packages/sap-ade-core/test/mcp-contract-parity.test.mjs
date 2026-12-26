import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";
import { runMcpContractParityCheck } from "../scripts/check-mcp-contract-parity.mjs";

const assert = NodeAssert.default;
const { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = NodeFS;
const { tmpdir } = NodeOS;
const { join } = NodePath;
const { test } = NodeTest;
const { fileURLToPath } = NodeURL;

const repoRoot = fileURLToPath(new URL("..", import.meta.url));

function createTempRepoCopy() {
  const dir = mkdtempSync(join(tmpdir(), "takt-core-mcp-parity-"));
  cpSync(
    join(repoRoot, "src", "contracts", "mcp-tools-contract.json"),
    join(dir, "src", "contracts", "mcp-tools-contract.json"),
  );
  cpSync(
    join(repoRoot, "sidecar", "internal", "domain", "publishorder", "publish_order.go"),
    join(dir, "sidecar", "internal", "domain", "publishorder", "publish_order.go"),
  );
  cpSync(
    join(repoRoot, "sidecar", "internal", "codeexec", "types.go"),
    join(dir, "sidecar", "internal", "codeexec", "types.go"),
  );
  cpSync(
    join(repoRoot, "sidecar", "internal", "agentmcp"),
    join(dir, "sidecar", "internal", "agentmcp"),
    {
      recursive: true,
      filter: (src) =>
        !src.endsWith("_test.go") && !src.includes("skillsbundle") && !src.includes("uiassets"),
    },
  );
  return dir;
}

test("runMcpContractParityCheck passes on live repository", () => {
  const report = runMcpContractParityCheck({ rootDir: repoRoot });
  assert.equal(report.ok, true, `unexpected parity errors: ${JSON.stringify(report.errors)}`);
  assert.ok(
    report.toolCount >= 38 && report.toolCount <= 45,
    `expected 38..45 tools, got ${report.toolCount}`,
  );
});

test("runMcpContractParityCheck fails when prCommitMaxSteps drifts from publishorder.MaxSteps", () => {
  const dir = createTempRepoCopy();
  try {
    const manifestPath = join(dir, "src", "contracts", "mcp-tools-contract.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.limits.prCommitMaxSteps = 25;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const report = runMcpContractParityCheck({ rootDir: dir });
    assert.equal(report.ok, false);
    assert.ok(
      report.errors.some((e) => e.kind === "limit-drift" && e.message.includes("prCommitMaxSteps")),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runMcpContractParityCheck fails when sap_pr_merge is exposed in tools (ADR-0003)", () => {
  const dir = createTempRepoCopy();
  try {
    const manifestPath = join(dir, "src", "contracts", "mcp-tools-contract.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.tools.push({
      name: "sap_pr_merge",
      description: "Forbidden merge tool",
      source: "built-in",
      audience: "agent",
      readOnly: false,
      supportsDryRun: false,
      eager: false,
      roleProfiles: ["full"],
      inputSchema: { type: "object", properties: {} },
      requiredFields: [],
      properties: {},
    });
    manifest.tools.sort((a, b) => a.name.localeCompare(b.name));
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const report = runMcpContractParityCheck({ rootDir: dir });
    assert.equal(report.ok, false);
    assert.ok(
      report.errors.some(
        (e) => e.kind === "forbidden-exposed" && e.message.includes("sap_pr_merge"),
      ),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("runMcpContractParityCheck fails when a tool misses description or inputSchema", () => {
  const dir = createTempRepoCopy();
  try {
    const manifestPath = join(dir, "src", "contracts", "mcp-tools-contract.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const prCommit = manifest.tools.find((t) => t.name === "sap_pr_commit");
    assert.ok(prCommit, "expected sap_pr_commit in manifest");
    delete prCommit.description;
    delete prCommit.inputSchema;
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n");

    const report = runMcpContractParityCheck({ rootDir: dir });
    assert.equal(report.ok, false);
    assert.ok(report.errors.some((e) => e.kind === "missing-description"));
    assert.ok(report.errors.some((e) => e.kind === "missing-input-schema"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
