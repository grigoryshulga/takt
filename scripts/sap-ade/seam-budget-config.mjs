// Shared seam-budget rules for the SAP ADE fork. Kept in one module so the
// budget gate and the upstream sync script cannot drift apart.

// Includes registration of @t3tools/issue-tracker-sap-transport (driver, IssueService hook, web label).
export const UPSTREAM_LINE_BUDGET = 62;

export const GENERATED_FILES = new Set(["pnpm-lock.yaml", "apps/web/src/routeTree.gen.ts"]);

// Explicitly approved upstream backports and fork tooling outside the SAP ADE runtime seam.
export const EXEMPT_UPSTREAM_FILES = new Map([
  [
    "apps/mobile-nitro/src/features/settings/SourceControlScreens.tsx",
    "upstream #43107 Jira DC backport",
  ],
  [
    "apps/mobile/src/features/settings/components/IssueTrackerSection.tsx",
    "upstream #43107 Jira DC backport",
  ],
  ["apps/server/src/issue/IssueTrackerConnections.test.ts", "upstream #43107 Jira DC backport"],
  ["apps/server/src/issue/IssueTrackerConnections.ts", "upstream #43107 Jira DC backport"],
  ["apps/web/src/components/settings/IssueTrackerSettings.tsx", "upstream #43107 Jira DC backport"],
  ["docs/user/source-control.md", "upstream #43107 Jira DC backport"],
  ["packages/contracts/src/issue.ts", "upstream #43107 Jira DC backport"],
  ["packages/issue-tracker-jira/src/server/JiraApi.ts", "upstream #43107 Jira DC backport"],
  [
    "packages/issue-tracker-jira/src/server/JiraIssueTracker.test.ts",
    "upstream #43107 Jira DC backport",
  ],
  [
    "packages/issue-tracker-jira/src/server/JiraIssueTracker.ts",
    "upstream #43107 Jira DC backport",
  ],
  ["scripts/build-desktop-artifact.ts", "fork GitLab GPR auto-updater"],
  ["scripts/build-desktop-artifact.test.ts", "fork GitLab GPR auto-updater tests"],
  ["t3.json", "fork SAP ADE workspace actions"],
]);

export const RED_ZONE = new Set([
  "apps/server/src/ws.ts",
  "packages/contracts/src/rpc.ts",
  "packages/contracts/src/settings.ts",
  "apps/web/src/components/Sidebar.tsx",
  "pnpm-workspace.yaml",
  "apps/web/src/components/settings/settingsSearch.ts",
  "apps/server/src/mcp/McpHttpServer.ts",
  "apps/server/src/serverSettings.ts",
  "apps/web/src/components/ChatView.tsx",
  "apps/server/src/httpCors.ts",
  "apps/web/vite.config.ts",
  "packages/shared/src/devProxy.ts",
  "apps/web/src/lib/syntaxHighlighting.ts",
  "apps/web/src/components/DiffWorkerPoolProvider.tsx",
  "packages/client-runtime/src/highlightingExtensions.ts",
]);
