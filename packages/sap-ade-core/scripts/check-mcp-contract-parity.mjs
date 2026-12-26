#!/usr/bin/env node
// Deterministic parity checker between Go MCP tool registry/limit constants
// and the exported SSOT contract manifest (src/contracts/mcp-tools-contract.json).
// Pure Node.js so it runs cleanly in node:22-alpine CI without requiring Go.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";
import { collectRegisteredMcpTools } from "./check-skills-tool-parity.mjs";

const { existsSync, readFileSync } = NodeFS;
const { join, resolve } = NodePath;
const { fileURLToPath } = NodeURL;
const { parseArgs } = NodeUtil;

const defaultRoot = fileURLToPath(new URL("..", import.meta.url));

// Legacy constant kept in sidecar/internal/agentmcp/mcp_apps.go for explicit removal checks,
// intentionally NOT registered in the live MCP tool catalog.
const REMOVED_LEGACY_TOOL_CONSTANTS = new Set(["sap_ui_confirm_publish_batch"]);

function parseGoIntConst(source, constName, fileLabel) {
  const re = new RegExp(`\\b${constName}\\s*=\\s*(\\d+)\\b`);
  const m = source.match(re);
  if (!m) {
    throw new Error(`Could not find integer constant ${constName} in ${fileLabel}`);
  }
  return Number.parseInt(m[1], 10);
}

/**
 * Run deterministic parity verification between Go sources and src/contracts/mcp-tools-contract.json.
 */
export function runMcpContractParityCheck({ rootDir = defaultRoot } = {}) {
  const errors = [];
  const manifestPath = join(rootDir, "src", "contracts", "mcp-tools-contract.json");
  const agentmcpDir = join(rootDir, "sidecar", "internal", "agentmcp");
  const publishOrderPath = join(
    rootDir,
    "sidecar",
    "internal",
    "domain",
    "publishorder",
    "publish_order.go",
  );
  const toolsGoPath = join(agentmcpDir, "tools.go");
  const codeExecTypesPath = join(rootDir, "sidecar", "internal", "codeexec", "types.go");

  if (!existsSync(manifestPath)) {
    return {
      ok: false,
      toolCount: 0,
      errors: [
        {
          kind: "missing-manifest",
          message: `Missing ${manifestPath}. Run \`npm run contracts:generate\`.`,
        },
      ],
    };
  }

  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch (err) {
    return {
      ok: false,
      toolCount: 0,
      errors: [
        {
          kind: "invalid-json",
          message: `Failed to parse ${manifestPath}: ${err.message}`,
        },
      ],
    };
  }

  if (manifest.schemaVersion !== 1) {
    errors.push({
      kind: "schema-version",
      message: `manifest.schemaVersion = ${manifest.schemaVersion}, want 1`,
    });
  }

  // 1. Verify Go limit constants match manifest.limits.
  const publishOrderSrc = readFileSync(publishOrderPath, "utf8");
  const toolsGoSrc = readFileSync(toolsGoPath, "utf8");
  const codeExecSrc = readFileSync(codeExecTypesPath, "utf8");

  const expectedLimits = {
    prCommitMaxSteps: parseGoIntConst(publishOrderSrc, "MaxSteps", "publish_order.go"),
    prCommitMaxPaths: parseGoIntConst(toolsGoSrc, "PRCommitMaxPaths", "tools.go"),
    prCommitMaxTitleChars: parseGoIntConst(toolsGoSrc, "PRCommitMaxTitleChars", "tools.go"),
    prCommitMaxCommitBodyChars: parseGoIntConst(
      toolsGoSrc,
      "PRCommitMaxCommitBodyChars",
      "tools.go",
    ),
    prCommitMaxPrBodyChars: parseGoIntConst(toolsGoSrc, "PRCommitMaxPrBodyChars", "tools.go"),
    prCommitMaxMessageChars: parseGoIntConst(toolsGoSrc, "PRCommitMaxMessageChars", "tools.go"),
    prCommitMaxPathChars: parseGoIntConst(toolsGoSrc, "PRCommitMaxPathChars", "tools.go"),
    prCommitMaxTransportDescChars: parseGoIntConst(
      toolsGoSrc,
      "PRCommitMaxTransportDescChars",
      "tools.go",
    ),
    codeExecMaxCallSteps: parseGoIntConst(codeExecSrc, "MaxCallSteps", "codeexec/types.go"),
    codeExecMinPurposeRunes: parseGoIntConst(codeExecSrc, "MinPurposeRunes", "codeexec/types.go"),
    codeExecMaxPurposeRunes: parseGoIntConst(codeExecSrc, "MaxPurposeRunes", "codeexec/types.go"),
    codeExecMinTimeoutMs: parseGoIntConst(codeExecSrc, "MinTimeoutMs", "codeexec/types.go"),
    codeExecMaxTimeoutMs: parseGoIntConst(codeExecSrc, "MaxTimeoutMs", "codeexec/types.go"),
    codeExecDefaultTimeoutMs: parseGoIntConst(codeExecSrc, "DefaultTimeoutMs", "codeexec/types.go"),
  };

  for (const [key, expectedValue] of Object.entries(expectedLimits)) {
    const actual = manifest.limits?.[key];
    if (actual !== expectedValue) {
      errors.push({
        kind: "limit-drift",
        message: `manifest.limits.${key} = ${actual}, want Go constant value ${expectedValue} (run \`npm run contracts:generate\`)`,
      });
    }
  }

  // Also ensure tools.go binds PRCommitMaxSteps to publishorder.MaxSteps.
  if (!/\bPRCommitMaxSteps\s*=\s*publishorder\.MaxSteps\b/.test(toolsGoSrc)) {
    errors.push({
      kind: "go-ssot-drift",
      message:
        "sidecar/internal/agentmcp/tools.go must bind PRCommitMaxSteps = publishorder.MaxSteps",
    });
  }

  // 2. Verify ADR-0003 / Zero Human Proxying forbiddenForAgent invariant.
  const forbidden = Array.isArray(manifest.forbiddenForAgent) ? manifest.forbiddenForAgent : [];
  if (!forbidden.includes("sap_pr_merge")) {
    errors.push({
      kind: "forbidden-missing",
      message:
        'manifest.forbiddenForAgent must include "sap_pr_merge" (ADR-0003 / Zero Human Proxying)',
    });
  }
  const forbiddenSet = new Set(forbidden);

  // 3. Verify tools array ordering, uniqueness, audience invariants, and parity with Go registry.
  const tools = Array.isArray(manifest.tools) ? manifest.tools : [];
  const toolMap = new Map();

  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i];
    if (!tool || typeof tool.name !== "string" || tool.name.length === 0) {
      errors.push({ kind: "invalid-tool", message: `tools[${i}] missing valid name` });
      continue;
    }
    if (i > 0 && tools[i - 1].name >= tool.name) {
      errors.push({
        kind: "unsorted-tools",
        message: `manifest.tools is not strictly sorted by name: "${tools[i - 1].name}" >= "${tool.name}"`,
      });
    }
    if (toolMap.has(tool.name)) {
      errors.push({
        kind: "duplicate-tool",
        message: `Duplicate tool "${tool.name}" in manifest.tools`,
      });
    }
    toolMap.set(tool.name, tool);

    if (forbiddenSet.has(tool.name)) {
      errors.push({
        kind: "forbidden-exposed",
        message: `ADR-0003 violation: forbidden tool "${tool.name}" must NOT appear in manifest.tools`,
      });
    }
    if (tool.audience !== "agent" && tool.audience !== "app-only") {
      errors.push({
        kind: "invalid-audience",
        message: `tool "${tool.name}" has invalid audience "${tool.audience}" (want "agent" or "app-only")`,
      });
    }
    if (tool.name.startsWith("sap_ui_") && tool.audience !== "app-only") {
      errors.push({
        kind: "ui-tool-audience",
        message: `UI tool "${tool.name}" must have audience "app-only", got "${tool.audience}"`,
      });
    }
    if (typeof tool.description !== "string" || tool.description.trim().length === 0) {
      errors.push({
        kind: "missing-description",
        message: `tool "${tool.name}" must include a non-empty description`,
      });
    }
    if (
      !tool.inputSchema ||
      typeof tool.inputSchema !== "object" ||
      tool.inputSchema.type !== "object"
    ) {
      errors.push({
        kind: "missing-input-schema",
        message: `tool "${tool.name}" must include an object inputSchema`,
      });
    }
    if (!Array.isArray(tool.roleProfiles) || tool.roleProfiles.length === 0) {
      errors.push({
        kind: "missing-role-profiles",
        message: `tool "${tool.name}" must include a non-empty roleProfiles array`,
      });
    }
    if (tool.annotations && typeof tool.annotations === "object") {
      if (
        typeof tool.annotations.readOnlyHint === "boolean" &&
        tool.annotations.readOnlyHint !== tool.readOnly
      ) {
        errors.push({
          kind: "annotations-readonly-drift",
          message: `tool "${tool.name}" annotations.readOnlyHint (${tool.annotations.readOnlyHint}) !== readOnly (${tool.readOnly})`,
        });
      }
    }
  }

  // Compare against statically scanned registered sap_* tools in sidecar/internal/agentmcp/*.go.
  const registeredSapTools = collectRegisteredMcpTools(agentmcpDir);
  for (const forbiddenName of forbidden) {
    if (registeredSapTools.has(forbiddenName)) {
      errors.push({
        kind: "forbidden-registered-in-go",
        message: `ADR-0003 violation: forbidden tool "${forbiddenName}" appears registered in sidecar/internal/agentmcp/`,
      });
    }
  }
  for (const sapTool of registeredSapTools) {
    if (REMOVED_LEGACY_TOOL_CONSTANTS.has(sapTool)) {
      continue;
    }
    if (!toolMap.has(sapTool)) {
      errors.push({
        kind: "missing-tool-in-manifest",
        message: `Go MCP tool "${sapTool}" is missing from src/contracts/mcp-tools-contract.json (run \`pnpm --filter @sap-ade/core run contracts:generate\`)`,
      });
    }
  }
  for (const [name] of toolMap) {
    if (name.startsWith("sap_") && !registeredSapTools.has(name)) {
      errors.push({
        kind: "stale-tool-in-manifest",
        message: `Manifest tool "${name}" is not found in sidecar/internal/agentmcp/ (run \`npm run contracts:generate\`)`,
      });
    }
  }

  // 4. Verify sap_pr_commit critical properties & limits inside manifest.tools.
  const prCommit = toolMap.get("sap_pr_commit");
  if (!prCommit) {
    errors.push({
      kind: "missing-pr-commit",
      message: "sap_pr_commit missing from manifest.tools",
    });
  } else {
    const props = prCommit.properties || {};
    if (props.steps?.minItems !== 1) {
      errors.push({
        kind: "pr-commit-steps-min",
        message: `sap_pr_commit.properties.steps.minItems = ${props.steps?.minItems}, want 1`,
      });
    }
    if (props.steps?.maxItems !== expectedLimits.prCommitMaxSteps) {
      errors.push({
        kind: "pr-commit-steps-limit",
        message: `sap_pr_commit.properties.steps.maxItems = ${props.steps?.maxItems}, want ${expectedLimits.prCommitMaxSteps}`,
      });
    }
    const stepItemProps = prCommit.inputSchema?.properties?.steps?.items?.properties || {};
    if (
      stepItemProps.tool?.type !== "string" ||
      stepItemProps.args?.type !== "object" ||
      stepItemProps.sourceFile?.type !== "string"
    ) {
      errors.push({
        kind: "pr-commit-steps-items",
        message:
          "sap_pr_commit.inputSchema.properties.steps.items must type tool, args, and sourceFile",
      });
    }
    if (
      !Array.isArray(props.dependsOn?.anyOfTypes) ||
      !props.dependsOn.anyOfTypes.includes("integer")
    ) {
      errors.push({
        kind: "pr-commit-dependsOn-numeric",
        message:
          "sap_pr_commit.properties.dependsOn must allow numeric PR numbers (integer in anyOf)",
      });
    }
    if (props.paths?.maxItems !== expectedLimits.prCommitMaxPaths) {
      errors.push({
        kind: "pr-commit-paths-limit",
        message: `sap_pr_commit.properties.paths.maxItems = ${props.paths?.maxItems}, want ${expectedLimits.prCommitMaxPaths}`,
      });
    }
    if (props.commitBody?.maxLength !== expectedLimits.prCommitMaxCommitBodyChars) {
      errors.push({
        kind: "pr-commit-commitBody-limit",
        message: `sap_pr_commit.properties.commitBody.maxLength = ${props.commitBody?.maxLength}, want ${expectedLimits.prCommitMaxCommitBodyChars}`,
      });
    }
    if (props.prBody?.maxLength !== expectedLimits.prCommitMaxPrBodyChars) {
      errors.push({
        kind: "pr-commit-prBody-limit",
        message: `sap_pr_commit.properties.prBody.maxLength = ${props.prBody?.maxLength}, want ${expectedLimits.prCommitMaxPrBodyChars}`,
      });
    }
    if (props.replaceSteps?.type !== "boolean") {
      errors.push({
        kind: "pr-commit-replaceSteps",
        message: `sap_pr_commit.properties.replaceSteps.type = ${props.replaceSteps?.type}, want "boolean"`,
      });
    }
  }

  return {
    ok: errors.length === 0,
    toolCount: tools.length,
    errors,
  };
}

const usage = `Usage: node scripts/check-mcp-contract-parity.mjs [options]

Options:
  --root <dir>   Repository root (default: repo root)
  --json         Emit machine-readable JSON report
  --help         Show this help`;

function main() {
  const { values } = parseArgs({
    options: {
      root: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    strict: true,
    allowPositionals: false,
  });

  if (values.help) {
    console.log(usage);
    return;
  }

  const rootDir = resolve(values.root || defaultRoot);
  const report = runMcpContractParityCheck({ rootDir });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `OK: MCP contract parity verified (${report.toolCount} tools, limits and ADR-0003 invariants match Go SSOT).`,
    );
  } else {
    console.error(`FAIL: MCP contract parity drift detected (${report.errors.length} issue(s)):`);
    for (const err of report.errors) {
      console.error(`  - [${err.kind}] ${err.message}`);
    }
  }

  if (!report.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
