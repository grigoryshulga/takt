// Shared seam-budget rules for the Takt (SAP ADE) fork. Kept in one module so the
// budget gate, verification orchestrator, drift guard, and upstream sync script cannot drift apart.

export const DEFAULT_UPSTREAM_BASE_TAG = "v0.1.17";

// Upstream line budget for the Takt (SAP ADE) seam: core/UI/PR/provider/MCP seams,
// diff headers & testclasses toggle, PR header gap, checkpoint/todo/PR/feedback/preview fixes,
// orchestrator MCP capabilities, failover retry CTA, PR renderer boundary,
// and PR merge/action pending-state fix (exact measured count, zero RED_ZONE).
export const UPSTREAM_LINE_BUDGET = 1028;

export const GENERATED_FILES = new Set(["pnpm-lock.yaml", "apps/web/src/routeTree.gen.ts"]);

// Explicitly approved upstream directory prefixes outside the SAP ADE runtime seam.
export const EXEMPT_UPSTREAM_PREFIXES = new Map([
  ["assets/", "Takt brand icons (#6 Takt Miter)"],
  ["apps/web/public/", "Takt web icons and manifest"],
  ["apps/desktop/resources/dmg/", "Takt desktop DMG artwork"],
  ["apps/desktop/src/i18n/translations/", "Takt desktop i18n rebrand"],
  ["apps/web/src/i18n/translations/", "Takt web i18n rebrand"],
]);

// Explicitly approved upstream backports, fork tooling, Takt Classic theme, and Takt UI rebrand files
// outside the SAP ADE runtime seam.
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
  ["README.md", "Takt fork README (unofficial T3 Code fork)"],
  ["scripts/build-desktop-artifact.ts", "fork GitLab GPR auto-updater and Takt branding"],
  ["scripts/build-desktop-artifact.test.ts", "fork GitLab GPR auto-updater tests"],
  ["t3.json", "fork SAP ADE workspace actions"],
  ["third-party-licenses.config.json", "fork third-party license overrides (@abaplint/core)"],

  // Built-in Takt Classic theme (Sichtbeton Light + Basalt Dark)
  ["apps/mobile/generated-uniwind-theme-names.json", "Takt Classic built-in theme"],
  ["apps/mobile/generated-uniwind-themes.css", "Takt Classic built-in theme"],
  ["apps/mobile/uniwind-types.d.ts", "Takt Classic built-in theme"],
  ["apps/web/index.html", "Takt Classic built-in theme and Takt web boot shell"],
  ["apps/web/src/components/ThreadTerminalDrawer.tsx", "Takt Classic built-in theme"],
  ["apps/web/src/components/settings/ThemeSettings.tsx", "Takt Classic built-in theme"],
  ["apps/web/src/index.css", "Takt Classic built-in theme and Takt brand accents"],
  ["apps/web/src/themeBoot.test.ts", "Takt Classic built-in theme"],
  ["apps/web/src/themePalette.test.ts", "Takt Classic built-in theme"],
  ["apps/web/src/themePalette.ts", "Takt Classic built-in theme"],
  ["packages/shared/src/themePalettes.ts", "Takt Classic built-in theme"],

  // Takt rebrand: desktop metadata, wordmark, icon, and user-facing copy
  ["apps/desktop/package.json", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/scripts/electron-launcher.mjs", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/app/DesktopApp.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/app/DesktopAppIdentity.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/app/DesktopEnvironment.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/app/DesktopPreReadyPlatform.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/app/DesktopStartupRecovery.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/backend/DesktopHomeOwner.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/permissions/MacPermissionHelper.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/ssh/DesktopSshEnvironment.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/ssh/DesktopSshPasswordPrompts.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/updates/DesktopUpdatePolicy.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/updates/DesktopUpdates.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/window/DesktopApplicationMenu.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/wsl/DesktopWslBackend.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/wsl/DesktopWslBackend.ts", "Takt rebrand UI/desktop copy"],
  ["apps/desktop/src/wsl/DesktopWslEnvironment.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/authBootstrap.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/branding.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/cloud/linkEnvironment.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/CommandPalette.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/EnvironmentContextChip.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/GitHubStarPrompt.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/GitHubStarPrompt.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/HostedEmptyState.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/ServerUpdateAction.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/T3AppIcon.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/T3Wordmark.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/auth/ConnectAgentSurface.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/McpAppFrame.browser.test.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/McpSignInCard.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/QueuedRunsControl.tsx", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/chat/ThreadActivityAnnouncer.browser.test.tsx",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/chat/TimelineAssistantRows.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/TimelineUserMessageRow.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/TriageDraftHero.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/turnDetailAnnouncement.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/chat/turnDetailAnnouncement.ts", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/clerk/MobileClientsUserProfilePage.logic.ts",
    "Takt rebrand UI/desktop copy",
  ],
  [
    "apps/web/src/components/clerk/MobileClientsUserProfilePage.tsx",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/cloud/HostRequests.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/cloud/RelayClientInstallDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/desktop/SshPasswordPromptDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/desktopUpdate.logic.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/issue/IssuesPage.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/mcp/UseInAnotherAppDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/onboarding/FirstRunGate.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/onboarding/WelcomePage.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/preview/PreviewPanel.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/preview/PreviewView.tsx", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/promptLinks/HostedPromptLinkLanding.tsx",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/promptLinks/NewThreadLinkView.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/promptLinks/linkedPrompt.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/pullRequest/PullRequestsPage.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/BrowserImportWizard.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/CaptureShortcutConfig.tsx", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/settings/ChatGptWelcomeCoordinator.tsx",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/settings/CliCommandSettingsRow.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/CodexSetupSection.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ConnectionsSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/DatabaseStorageNotice.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/IntegrationsSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/KeybindingsSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/LabsSettingsPanel.tsx", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/settings/LinkedEnvironmentsSettings.tsx",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/settings/LocalEnvironmentSetting.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/McpServerDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/MultipleAccountsNote.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/NotificationSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ProviderSettingsForm.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ProviderSettingsPanel.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ReadAloudSettingsSection.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/RenameEnvironmentDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/SavedEnvironmentRows.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ScheduledTasksSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/SecretsSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/SettingsPanels.logic.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/SettingsPanels.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/SnapShotSettings.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/SnapShotSetupDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ThemeImportDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ThemePreviewCircles.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/ToolsSettingsPanel.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/UpdateTrackSwitchDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/providerStatus.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/scopedSettings.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/settings/scopedSettings.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/sidebar/SidebarChrome.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/sidebar/SidebarFolderDrop.tsx", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/sidebar/SidebarHostPressureWarning.tsx",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/sidebar/UpdateEverythingDialog.tsx", "Takt rebrand UI/desktop copy"],
  [
    "apps/web/src/components/sidebar/updateEverything.logic.test.ts",
    "Takt rebrand UI/desktop copy",
  ],
  ["apps/web/src/components/sidebar/updateEverything.logic.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/sidebar/updateEverythingRun.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/ui/standalone-page.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/usage/UsageAccessDialog.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/components/usage/UsageAccessReads.tsx", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/connection/clientMetadata.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/connection/platform.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/desktopAppActivation.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/hooks/useOpenLocalWorkspace.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/hooks/useStartTriage.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/lib/bootError.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/shortcuts/chatRouteCommands.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/versionSkew.test.ts", "Takt rebrand UI/desktop copy"],
  ["apps/web/src/versionSkew.ts", "Takt rebrand UI/desktop copy"],

  // SAP transport issue header: open the CTS request inside Takt instead of the synthetic
  // sap-transport.local URL (#67).
  ["apps/web/src/components/issue/IssueDetailGhost.tsx", "SAP transport issue links (#67)"],
  [
    "apps/web/src/components/issue/IssueDetailPanel.browser.test.tsx",
    "SAP transport issue links (#67)",
  ],
  ["apps/web/src/components/issue/IssueDetailPanel.tsx", "SAP transport issue links (#67)"],
]);

// Strictly bounded single-line display-name brand replacements in RED_ZONE files.
// Any change exceeding maxLines (added + deleted) immediately fails the RED_ZONE gate.
export const RED_ZONE_LINE_ALLOWANCE = new Map([
  ["apps/web/vite.config.ts", { maxLines: 2, reason: "Takt rebrand web title baseName" }],
  ["apps/web/src/components/ChatView.tsx", { maxLines: 2, reason: "Takt rebrand side-chat copy" }],
  [
    "apps/web/src/components/settings/settingsSearch.ts",
    { maxLines: 2, reason: "Takt rebrand PR setting title" },
  ],
  [
    "apps/server/src/mcp/McpHttpServer.ts",
    { maxLines: 19, reason: "Strip undeclared agy Name field in tool_call" },
  ],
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
