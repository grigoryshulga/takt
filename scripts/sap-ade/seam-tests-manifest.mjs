#!/usr/bin/env node
// Single source of truth for SAP ADE seam test files grouped by subsystem.
// Used both as an ES module (by scripts/sap-ade/verify.mjs) and as a CLI
// (by .gitlab-ci.yml and .github/workflows/sap-ade-ci.yml).
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

export const SEAM_TEST_SUBSYSTEMS = Object.freeze({
  "core-seam": Object.freeze([
    "apps/server/src/sapAde.seam.test.ts",
    "packages/shared/src/FeatureFlags.test.ts",
    "packages/shared/src/git.test.ts",
    "apps/server/src/sapAde/antigravityForkArtifacts.test.ts",
    "apps/server/src/sapAde/antigravityMaintenance.test.ts",
    "apps/server/src/sapAde/codexThreadLifecycle.test.ts",
    "apps/server/src/sapAde/previewTypingGuard.test.ts",
    "apps/server/src/sapAde/sapBranchNameFallback.test.ts",
    "apps/server/src/sapAde/sapEventPipeline.invariant.test.ts",
    "apps/server/src/sapAde/sapTodoListSettle.test.ts",
    "apps/server/src/feedback/FeedbackReport.test.ts",
    "apps/server/src/provider/acp/AntigravitySessionFiles.test.ts",
  ]),
  mcp: Object.freeze([
    "apps/server/src/orchestration-v2/Adapters/sapMcpAppSuppression.test.ts",
    "apps/server/src/orchestration-v2/Adapters/CodexAdapter.mcpResume.test.ts",
    "apps/server/src/orchestration-v2/Adapters/openCode2McpApps.test.ts",
    "apps/server/src/sapAde/sapProviderMcpCapabilities.test.ts",
    "apps/server/src/mcp/McpHttpServer.test.ts",
    "apps/server/src/mcp/providerMcpCapabilities.test.ts",
    "apps/server/src/mcp/opencodeMcpThreadId.test.ts",
    "packages/provider-opencode/src/server/binaryDiscovery.test.ts",
    "packages/provider-opencode/src/server/v2/mcpApps.test.ts",
    "packages/provider-opencode/src/server/v2/mcpAppsFlags.test.ts",
  ]),
  "pull-request": Object.freeze([
    "packages/source-control-sap/src/server/SapPullRequestProvider.test.ts",
    "apps/server/src/pullRequest/PullRequestService.sapCoexistence.test.ts",
    "apps/server/src/sourceControl/sapSourceControlRegistration.test.ts",
    "apps/server/src/sapAde/SapPrAgentWakeReactor.test.ts",
    "apps/server/src/mcp/linkedPullRequest.test.ts",
    "packages/client-runtime/src/state/pullRequestActionPending.test.ts",
  ]),
  "issue-tracker": Object.freeze([
    "packages/issue-tracker-sap-transport/src/server/SapTransportIssueTracker.test.ts",
    "apps/server/src/issue/IssueService.sapCoexistence.test.ts",
  ]),
  jira: Object.freeze([
    "packages/issue-tracker-jira/src/server/JiraIssueTracker.test.ts",
    "packages/issue-tracker-jira/src/server/JiraDataCenter.test.ts",
    "packages/issue-tracker-jira/src/server/jiraAttachments.test.ts",
    "apps/server/src/issue/IssueService.sapCoexistence.test.ts",
  ]),
  checkpoint: Object.freeze(["apps/server/src/sapAde/sapCheckpointBaseline.test.ts"]),
  desktop: Object.freeze(["apps/desktop/src/updates/DesktopUpdates.sapAde.test.ts"]),
});

export const SUBSYSTEM_NAMES = Object.freeze(Object.keys(SEAM_TEST_SUBSYSTEMS));

export const SERVER_SEAM_SUBSYSTEMS = Object.freeze([
  "core-seam",
  "mcp",
  "pull-request",
  "issue-tracker",
  "checkpoint",
]);

export const ALL_SEAM_TESTS = Object.freeze([
  ...new Set(SUBSYSTEM_NAMES.flatMap((name) => SEAM_TEST_SUBSYSTEMS[name])),
]);

function normalizePath(filePath) {
  return filePath.replaceAll("\\", "/").replace(/^\.\//, "");
}

export function getSeamTestsForSubsystems(subsystems = []) {
  const names = subsystems.length === 0 ? SUBSYSTEM_NAMES : subsystems;
  const selected = new Set();
  for (const rawName of names) {
    const name = String(rawName).trim();
    if (!name) continue;
    if (name === "all") {
      for (const file of ALL_SEAM_TESTS) selected.add(file);
      continue;
    }
    if (name === "server") {
      for (const sub of SERVER_SEAM_SUBSYSTEMS) {
        for (const file of SEAM_TEST_SUBSYSTEMS[sub]) selected.add(file);
      }
      continue;
    }
    const list = SEAM_TEST_SUBSYSTEMS[name];
    if (!list) {
      throw new Error(
        `Unknown seam test subsystem "${name}". Valid values: all, server, ${SUBSYSTEM_NAMES.join(", ")}.`,
      );
    }
    for (const file of list) selected.add(file);
  }
  return ALL_SEAM_TESTS.filter((file) => selected.has(file));
}

export function selectSeamTestsForChangedPaths(rawPaths = []) {
  const paths = rawPaths.map(normalizePath).filter((p) => p.length > 0);
  const subsystems = new Set();

  for (const p of paths) {
    if (p.startsWith("packages/issue-tracker-sap-transport/")) {
      subsystems.add("issue-tracker");
      continue;
    }
    if (p.startsWith("packages/issue-tracker-jira/")) {
      subsystems.add("jira");
      continue;
    }
    if (p.startsWith("packages/source-control-sap/")) {
      subsystems.add("pull-request");
      continue;
    }
    if (p.startsWith("apps/desktop/")) {
      subsystems.add("desktop");
      continue;
    }
    if (p.startsWith("packages/provider-opencode/")) {
      subsystems.add("mcp");
      continue;
    }
    if (p.startsWith("packages/client-runtime/")) {
      subsystems.add("pull-request");
      continue;
    }
    if (p.startsWith("apps/server/src/issue/")) {
      subsystems.add("issue-tracker");
      subsystems.add("jira");
      continue;
    }
    if (
      p.startsWith("apps/server/src/pullRequest/") ||
      p.startsWith("apps/server/src/sourceControl/")
    ) {
      subsystems.add("pull-request");
      continue;
    }
    if (
      p.startsWith("apps/server/src/mcp/") ||
      p.startsWith("apps/server/src/orchestration-v2/Adapters/")
    ) {
      subsystems.add("mcp");
      continue;
    }
    if (p.startsWith("apps/server/src/sapAde/sapCheckpointBaseline")) {
      subsystems.add("checkpoint");
      continue;
    }
    if (
      p.startsWith("apps/server/") ||
      p.startsWith("packages/shared/") ||
      p.startsWith("packages/sap-ade-core/") ||
      p.startsWith("packages/sap-ade-t3-adapter/")
    ) {
      for (const sub of SERVER_SEAM_SUBSYSTEMS) subsystems.add(sub);
    }
  }

  if (subsystems.size === 0) {
    return [];
  }
  return getSeamTestsForSubsystems([...subsystems]);
}

function runCli(argv) {
  let scopesArg = "";
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--all") {
      scopesArg = "all";
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--scopes") {
      scopesArg = argv[i + 1] ?? "";
      i += 1;
    } else if (arg.startsWith("--scopes=")) {
      scopesArg = arg.slice("--scopes=".length);
    } else {
      throw new Error(`Unknown option: ${arg}`);
    }
  }

  const scopes = scopesArg
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const files = scopes.length === 0 ? ALL_SEAM_TESTS : getSeamTestsForSubsystems(scopes);
  if (json) {
    NodeProcess.stdout.write(`${JSON.stringify(files, null, 2)}\n`);
  } else {
    NodeProcess.stdout.write(`${files.join(" ")}\n`);
  }
}

const isEntrypoint =
  NodeProcess.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(NodePath.resolve(NodeProcess.argv[1])).href;

if (isEntrypoint) {
  try {
    runCli(NodeProcess.argv.slice(2));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    NodeProcess.stderr.write(`${message}\n`);
    NodeProcess.default.exitCode = 2;
  }
}
