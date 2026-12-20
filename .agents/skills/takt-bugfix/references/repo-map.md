# Takt Subsystem Repo Map

Paths verified against `origin/main`; `scripts/sap-ade/{verify.mjs,setup-worktree.mjs}` ship in the `v1.3.2` tooling package (MR `!156`).

- **PR bridge & coexistence:** `packages/sap-ade-t3-adapter/src/{prBridge.ts,prWritingStyle.ts,server.ts}`, `apps/server/src/pullRequest/{sapPullRequestBridgeAdapter.ts,sapPullRequestCoexistence.ts}`, `apps/server/src/issue/sapIssueCoexistence.ts`, `apps/web/src/sapAde/{sapPrActions.ts,sapPrSlots.tsx}`, `packages/sap-ade-ui/src/pr/SapPrChatAnchorCard.tsx`
- **MCP Apps & suppression:** `apps/server/src/orchestration-v2/Adapters/{sapMcpAppSuppression.ts,antigravityMcpApps.ts,antigravityMcpClient.ts}`, `apps/web/src/sapAde/{sapMcpApps.ts,SapMcpAppFrame.tsx,SapMcpAppHeader.tsx,sapMcpAppCollapseStore.ts}`, `packages/sap-ade-t3-adapter/src/mcpSeam.ts`
- **SE16 / data explorer:** `packages/sap-ade-ui/src/table/{SapTablePane.tsx,TableDataGrid.tsx,TableStructureGrid.tsx,TableRowDrawer.tsx,ColumnsPopover.tsx}`
- **STMS / transport tracker:** `packages/sap-ade-t3-adapter/src/{transportTrackerBridge.ts,profileTransports.ts}`, `packages/sap-ade-ui/src/worktree/{TransportStmsBadge.tsx,WorktreeTransportsTab.tsx,TransportDetailPane.tsx,TransportInspectorCard.tsx}`, `apps/web/src/sapAde/sapTransportIssueLink.ts`
- **E2E helpers & scenarios:** `scripts/scenarios/{sap-ade-e2e-helpers.ts,sap-ade-mock-server.ts,sap-ade-pr-e2e-helpers.ts,sap-ade-pr-lifecycle.e2e.ts,sap-ade-pr-stack-recovery.e2e.ts,sap-ade-pr-writing-style.e2e.ts,sap-ade-repository-diff.e2e.ts,sap-ade-views-hydration.e2e.ts,sap-ade-workbench.e2e.ts}`, `scripts/sap-ade/run-e2e.mjs`
- **Seam budget & tooling:** `scripts/sap-ade/{check-seam-budget.mjs,seam-budget-config.mjs,verify-desktop-packaging.mjs}`, `packages/sap-ade-t3-adapter/scripts/sync-skills.mjs`, `apps/server/src/{sapAde.ts,sapAde.seam.test.ts}`; `v1.3.2` tooling (`!156`): `scripts/sap-ade/{verify.mjs,setup-worktree.mjs}`
