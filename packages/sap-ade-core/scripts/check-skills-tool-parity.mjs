#!/usr/bin/env node
// Deterministic parity checker between registered Go MCP tools (sidecar/internal/agentmcp/)
// and embedded skill documentation (sidecar/internal/agentmcp/skillsbundle/skills/*/SKILL.md).
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

const { readdirSync, readFileSync, existsSync } = NodeFS;
const { join, resolve } = NodePath;
const { fileURLToPath } = NodeURL;
const { parseArgs } = NodeUtil;

const defaultRoot = fileURLToPath(new URL("..", import.meta.url));

// Allowlisted sap_* names in SKILL.md that are catalog ops or explicitly documented as forbidden (not direct MCP tools).
export const ALLOWED_NON_MCP_SAP_NAMES = Object.freeze({
  // Upstream catalog read operations (invoked via sap_operation_read)
  sap_connection_info: "upstream catalog operation (sap_operation_read)",
  sap_get_transport: "upstream catalog operation (sap_operation_read)",
  sap_list_object_history: "upstream catalog operation (sap_operation_read)",
  sap_list_transports: "upstream catalog operation (sap_operation_read)",
  sap_object_status: "upstream catalog operation (sap_operation_read)",
  sap_preview_ddic: "upstream catalog operation (sap_operation_read)",
  sap_read_ddic: "upstream catalog operation (sap_operation_read)",
  sap_read_history_source: "upstream catalog operation (sap_operation_read)",
  sap_read_package: "upstream catalog operation (sap_operation_read)",
  sap_workbench_tasks: "upstream catalog operation (sap_operation_read)",

  // Upstream catalog write/mutation operations (invoked via sap_pr_commit.steps[].tool)
  sap_create_class_component: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_create_interface_component: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_create_transport: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_create_transport_task: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_delete_ddic: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_write_class_part: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_write_ddic: "upstream catalog mutation (sap_pr_commit.steps[].tool)",
  sap_write_source: "upstream catalog mutation (sap_pr_commit.steps[].tool)",

  // Explicitly documented as non-existent ("there is no `sap_pr_merge` tool in MCP")
  sap_pr_merge: "explicitly documented non-existent/forbidden agent tool",
});

// Collect registered sap_* MCP tool names from non-test Go files in agentmcpDir.
export function collectRegisteredMcpTools(agentmcpDir) {
  const tools = new Set();
  const files = readdirSync(agentmcpDir)
    .filter((f) => f.endsWith(".go") && !f.endsWith("_test.go"))
    .sort();

  const patterns = [
    /\bmakeTool\(\s*"(sap_[a-z0-9_]+)"/g,
    /\bTool[A-Za-z0-9_]*\s*=\s*"(sap_[a-z0-9_]+)"/g,
    /\bname:\s*"(sap_[a-z0-9_]+)"/g,
  ];

  for (const file of files) {
    const src = readFileSync(join(agentmcpDir, file), "utf8");
    for (const re of patterns) {
      re.lastIndex = 0;
      for (const match of src.matchAll(re)) {
        tools.add(match[1]);
      }
    }
  }

  return tools;
}

/**
 * Check all backtick-quoted `sap_<name>` mentions in a SKILL.md file against
 * registered MCP tools and the explicit allowlist.
 */
export function checkSkillToolMentions({
  skillSlug,
  content,
  registeredTools,
  allowlist = ALLOWED_NON_MCP_SAP_NAMES,
}) {
  const errors = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const match of line.matchAll(/`(sap_[a-z0-9_]+)`/g)) {
      const toolName = match[1];
      if (!registeredTools.has(toolName) && !Object.hasOwn(allowlist, toolName)) {
        errors.push({
          kind: "unknown-tool",
          skill: skillSlug,
          line: i + 1,
          tool: toolName,
          message: `${skillSlug}/SKILL.md:${i + 1}: unknown tool \`${toolName}\` (not registered in sidecar/internal/agentmcp/ and not in allowlist)`,
        });
      }
    }
  }

  return errors;
}

/**
 * Check `takt-workflow/SKILL.md` for deprecated `sap_pr_commit.steps` keys:
 * `{ name, argsFile, localSource }` (replaced by `{ tool, args, sourceFile? }`).
 */
export function checkDeprecatedPrCommitSteps({ skillSlug, content }) {
  const errors = [];
  if (skillSlug !== "takt-workflow") {
    return errors;
  }

  const lines = content.split(/\r?\n/);
  const deprecatedPatterns = [
    {
      // Object literal or shape snippet mentioning deprecated step keys
      re: /\{[^}]*\b(argsFile|localSource)\b[^}]*\}/,
      label: "deprecated steps[] shape containing argsFile/localSource",
    },
    {
      // JSON or JS property key syntax for argsFile / localSource
      re: /["']?(argsFile|localSource)["']?\s*:/,
      label: "deprecated steps[] property key (argsFile/localSource)",
    },
    {
      // Deprecated `{ name, args... }` step shape (current shape is `{ tool, args, sourceFile? }`)
      re: /\{\s*["']?name["']?\s*(?:,|\s*:[^}]*\b(?:args|argsFile|localSource)\b)/,
      label: "deprecated steps[] shape using `name` instead of `tool`",
    },
    {
      // Direct backtick mention of `localSource` (never valid in current contract)
      re: /`localSource`/,
      label: "deprecated `localSource` key (use `sourceFile`)",
    },
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    for (const { re, label } of deprecatedPatterns) {
      if (re.test(line)) {
        errors.push({
          kind: "deprecated-pr-commit-steps",
          skill: skillSlug,
          line: i + 1,
          message: `${skillSlug}/SKILL.md:${i + 1}: ${label} — use typed \`{ tool, args, sourceFile? }\` shape`,
        });
        break;
      }
    }
  }

  return errors;
}

/**
 * Run the full skillsbundle <-> Go MCP tools parity check.
 */
export function runSkillsToolParityCheck({
  rootDir = defaultRoot,
  allowlist = ALLOWED_NON_MCP_SAP_NAMES,
} = {}) {
  const agentmcpDir = join(rootDir, "sidecar", "internal", "agentmcp");
  const skillsDir = join(agentmcpDir, "skillsbundle", "skills");

  const registeredTools = collectRegisteredMcpTools(agentmcpDir);
  const checkedSkills = [];
  const errors = [];

  if (registeredTools.size === 0) {
    errors.push({
      kind: "no-tools-found",
      message: `No registered sap_* MCP tools found in ${agentmcpDir}`,
    });
  }

  const slugs = readdirSync(skillsDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();

  for (const slug of slugs) {
    const skillPath = join(skillsDir, slug, "SKILL.md");
    if (!existsSync(skillPath)) {
      continue;
    }
    checkedSkills.push(slug);
    const content = readFileSync(skillPath, "utf8");
    errors.push(
      ...checkSkillToolMentions({
        skillSlug: slug,
        content,
        registeredTools,
        allowlist,
      }),
    );
    errors.push(
      ...checkDeprecatedPrCommitSteps({
        skillSlug: slug,
        content,
      }),
    );
  }

  if (checkedSkills.length === 0) {
    errors.push({
      kind: "no-skills-found",
      message: `No SKILL.md files found under ${skillsDir}`,
    });
  }

  return {
    ok: errors.length === 0,
    registeredToolCount: registeredTools.size,
    checkedSkills,
    errors,
  };
}

const usage = `Usage: node scripts/check-skills-tool-parity.mjs [options]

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
  const report = runSkillsToolParityCheck({ rootDir });

  if (values.json) {
    console.log(JSON.stringify(report, null, 2));
  } else if (report.ok) {
    console.log(
      `OK: skills-tool parity verified (${report.checkedSkills.length} skills checked against ${report.registeredToolCount} registered MCP tools).`,
    );
  } else {
    console.error(
      `FAIL: skills-tool parity drift detected (${report.errors.length} issue(s) across ${report.checkedSkills.length} skills):`,
    );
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
