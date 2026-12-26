#!/usr/bin/env node
// Single source of truth for SAP ADE seam test files grouped by subsystem (module + CLI).
import * as NodePath from "node:path";
import * as NodeProcess from "node:process";
import * as NodeURL from "node:url";

const [Path, Proc] = [NodePath, NodeProcess];
const split = (s) => Object.freeze(s.trim().split(/\s+/));
const pref = (p, s) => split(s).map((f) => `${p}${f}`);
const srv = "apps/server/src/";
const sapSrv = `${srv}sapAde/`;
const adp = `${srv}orchestration-v2/Adapters/`;
const oc = "packages/provider-opencode/src/server/";
const jira = "packages/issue-tracker-jira/src/server/";

export const SEAM_TEST_SUBSYSTEMS = Object.freeze({
  "core-seam": Object.freeze([
    `${srv}sapAde.seam.test.ts`,
    "packages/shared/src/FeatureFlags.test.ts",
    "packages/shared/src/git.test.ts",
    ...pref(
      sapSrv,
      "antigravityForkArtifacts.test.ts antigravityMaintenance.test.ts codexThreadLifecycle.test.ts previewTypingGuard.test.ts sapBranchNameFallback.test.ts sapEventPipeline.invariant.test.ts sapTodoListSettle.test.ts",
    ),
    `${srv}feedback/FeedbackReport.test.ts`,
    `${srv}provider/acp/AntigravitySessionFiles.test.ts`,
  ]),
  mcp: Object.freeze([
    ...pref(
      adp,
      "sapMcpAppSuppression.test.ts CodexAdapter.mcpResume.test.ts openCode2McpApps.test.ts",
    ),
    `${sapSrv}sapProviderMcpCapabilities.test.ts`,
    ...pref(
      `${srv}mcp/`,
      "McpHttpServer.test.ts providerMcpCapabilities.test.ts opencodeMcpThreadId.test.ts",
    ),
    ...pref(oc, "binaryDiscovery.test.ts v2/mcpApps.test.ts v2/mcpAppsFlags.test.ts"),
  ]),
  "pull-request": Object.freeze([
    "packages/source-control-sap/src/server/SapPullRequestProvider.test.ts",
    `${srv}pullRequest/PullRequestService.sapCoexistence.test.ts`,
    `${srv}sourceControl/sapSourceControlRegistration.test.ts`,
    `${sapSrv}SapPrAgentWakeReactor.test.ts`,
    `${srv}mcp/linkedPullRequest.test.ts`,
    "packages/client-runtime/src/state/pullRequestActionPending.test.ts",
  ]),
  "issue-tracker": Object.freeze([
    "packages/issue-tracker-sap-transport/src/server/SapTransportIssueTracker.test.ts",
    `${srv}issue/IssueService.sapCoexistence.test.ts`,
  ]),
  jira: Object.freeze([
    ...pref(jira, "JiraIssueTracker.test.ts JiraDataCenter.test.ts jiraAttachments.test.ts"),
    `${srv}issue/IssueService.sapCoexistence.test.ts`,
  ]),
  checkpoint: Object.freeze([`${sapSrv}sapCheckpointBaseline.test.ts`]),
  desktop: Object.freeze(["apps/desktop/src/updates/DesktopUpdates.sapAde.test.ts"]),
});

export const SUBSYSTEM_NAMES = Object.freeze(Object.keys(SEAM_TEST_SUBSYSTEMS));
export const SERVER_SEAM_SUBSYSTEMS = split("core-seam mcp pull-request issue-tracker checkpoint");
export const ALL_SEAM_TESTS = Object.freeze([
  ...new Set(SUBSYSTEM_NAMES.flatMap((n) => SEAM_TEST_SUBSYSTEMS[n])),
]);

export function getSeamTestsForSubsystems(subsystems = []) {
  const sel = new Set();
  for (const raw of subsystems.length ? subsystems : SUBSYSTEM_NAMES) {
    const n = String(raw).trim();
    if (!n) continue;
    const fs =
      n === "all"
        ? ALL_SEAM_TESTS
        : n === "server"
          ? SERVER_SEAM_SUBSYSTEMS.flatMap((s) => SEAM_TEST_SUBSYSTEMS[s])
          : SEAM_TEST_SUBSYSTEMS[n];
    if (!fs)
      throw new Error(
        `Unknown seam test subsystem "${n}". Valid: all, server, ${SUBSYSTEM_NAMES.join(", ")}.`,
      );
    fs.forEach((f) => sel.add(f));
  }
  return ALL_SEAM_TESTS.filter((f) => sel.has(f));
}

const RULES = [
  ["packages/issue-tracker-sap-transport/", ["issue-tracker"]],
  ["packages/issue-tracker-jira/", ["jira"]],
  ["packages/source-control-sap/", ["pull-request"]],
  ["apps/desktop/", ["desktop"]],
  ["packages/provider-opencode/", ["mcp"]],
  ["packages/client-runtime/", ["pull-request"]],
  ["apps/server/src/issue/", ["issue-tracker", "jira"]],
  ["apps/server/src/pullRequest/", ["pull-request"]],
  ["apps/server/src/sourceControl/", ["pull-request"]],
  ["apps/server/src/mcp/", ["mcp"]],
  ["apps/server/src/orchestration-v2/Adapters/", ["mcp"]],
  ["apps/server/src/sapAde/sapCheckpointBaseline", ["checkpoint"]],
  ...split("apps/server/ packages/shared/ packages/sap-ade-core/ packages/sap-ade-t3-adapter/").map(
    (p) => [p, SERVER_SEAM_SUBSYSTEMS],
  ),
];

export function selectSeamTestsForChangedPaths(rawPaths = []) {
  const subs = new Set();
  for (const raw of rawPaths) {
    const p = raw.replaceAll("\\", "/").replace(/^\.\//, "");
    const hit = p && RULES.find(([pre]) => p.startsWith(pre));
    if (hit) hit[1].forEach((s) => subs.add(s));
  }
  return subs.size ? getSeamTestsForSubsystems([...subs]) : [];
}

if (
  Proc.argv[1] !== undefined &&
  import.meta.url === NodeURL.pathToFileURL(Path.resolve(Proc.argv[1])).href
) {
  try {
    let [scopesArg, json] = ["", false];
    const argv = Proc.argv.slice(2);
    for (let i = 0; i < argv.length; i += 1) {
      const a = argv[i];
      if (a === "--all") scopesArg = "all";
      else if (a === "--json") json = true;
      else if (a === "--scopes") scopesArg = argv[++i] ?? "";
      else if (a.startsWith("--scopes=")) scopesArg = a.slice(9);
      else throw new Error(`Unknown option: ${a}`);
    }
    const scopes = scopesArg
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const files = scopes.length ? getSeamTestsForSubsystems(scopes) : ALL_SEAM_TESTS;
    Proc.stdout.write(json ? `${JSON.stringify(files, null, 2)}\n` : `${files.join(" ")}\n`);
  } catch (e) {
    Proc.stderr.write(`${e instanceof Error ? e.message : String(e)}\n`);
    Proc.default.exitCode = 2;
  }
}
