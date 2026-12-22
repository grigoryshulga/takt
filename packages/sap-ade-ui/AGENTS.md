# `@sap-ade/ui`

SAP ADE workbench UI components, domain stores, and semantic SAP styles consumed by `apps/web/src/sapAde/`. See [`DESIGN.md`](./DESIGN.md) for the full durable contract.

## D2 Architectural Contract (`ADR-D2-01`..`ADR-D2-06`)

- **Single frontend (`ADR-D2-01`):** Stay inside `apps/web` (React root, TanStack Router, Effect Atom Registry, connection runtime, Electron preload). Never create `apps/takt-web`, a second WebSocket client, or separate auth.
- **Takt Classic is a theme only (`ADR-D2-02`):** Takt Classic defines Light/Dark palettes, semantic SAP colors, terminal/syntax palette, and branding — not a UI-kit. Every SAP surface must stay readable in **any** T3 Code theme (both Takt Classic and standard T3 Code Light/Dark).
- **Upstream owns universal controls (`ADR-D2-03`):** Do not build a custom UI-kit or copy upstream Tailwind control styles into `SapButton`, `SapBadge`, `SapTooltip`, `SapSelect`, `SapInput`, `SapTabs`, `SapModal`, `SapConfirmDialog`, or `SapCheckbox`. Back adapters with upstream primitives via the Host Adapter while preserving API compatibility; retain only domain-specific SAP components in `@sap-ade/ui`.
- **Thin typed Host Adapter (`ADR-D2-04`):** Pass upstream primitives, navigation, environment access, and agent bridge from `apps/web/src/sapAde/host/T3SapHostProvider.tsx` into `packages/sap-ade-ui/src/host/` (target D2 paths) on top of `SapPrActionDeps` (`apps/web/src/sapAde/sapPrActions.ts`). **Never** import `apps/web` from `packages/sap-ade-ui`, and never mirror all upstream component props. Keep a lightweight test host for standalone `@sap-ade/ui` unit tests.
- **Dedicated SAP PR workspace (`ADR-D2-05`):** Route SAP PR rendering at the single boundary `apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx` (covers `RightPanelSurfaceContent`, `PullRequestsPage`, `IssuesPage`, and `WorkflowReferences`). Keep shared PR list, `sap://` refs, thread links, and right-panel tabs owned by T3 Code.
- **Single source of truth (`ADR-D2-06`):** Do not create parallel stores or caches — connections live in T3 `client-runtime`, threads in T3 projection, tabs/right panel in `rightPanelStore`, SAP PR state and in-flight maps in `useSapStore` / `sapPrActions.ts`, and themes in the upstream theme system.

## Placement, Allowed Host Files & Boundaries

- **Place SAP logic in:** `packages/sap-ade-ui/src/**`, host contracts in `packages/sap-ade-ui/src/host/`, semantic SAP tokens/CSS in `packages/sap-ade-ui/src/styles/sap-ade.css`, and host wiring in `apps/web/src/sapAde/**` (plus Takt-owned `apps/web/src/sapAde.tsx` and `apps/web/src/sapAdePanels.tsx`).
- **Keep upstream files untouched:** Do not edit `apps/web/src/components/**`, `apps/web/src/routes/**`, `apps/server/**`, or `packages/contracts/**` unless a minimal approved seam is strictly required. Keep `0` `RED_ZONE` violations and never add `exemptions` in `scripts/sap-ade/seam-budget-config.mjs` to satisfy the budget.
- **Durable docs only:** Do not store migration backlogs, MR schedules, or release checklists in repository docs or code (track them in GitLab Issues).

## UI & Safety Invariants

- **Flat `1px` perimeter borders:** Never introduce thick left-accent borders (`border-l-2`, `border-l-3`, `border-l-4`, `border-l-[2px..4px]`) or box-in-box nesting; rely on hairline `border-border/60` / `border-border/50` dividers, spacing, and typography.
- **Clean copy & labels:** Canonical `DEV` / `TEST` / `PRD` labels only (no client numbers outside `EnvironmentEditorForm`, no legacy test-tier synonyms), color-only STMS badges, no middot (`·`/`•`) separators in UI copy, and zero corporate domains, logins, or SIDs in `src/`.
- **Safety ADRs:** Preserve ADR-0003 uncertain-write reconciliation, ADR-0004 `createDiffRenderTracker` + SHA-256 diff proof gating, and ADR-0005 password masking / fail-closed PRD `file-0600` block.
- **Test layout:** Browser tests live in `apps/web/src/sapAde/*.browser.test.tsx`; unit tests live in `packages/sap-ade-ui/`.

## Verification & Workflows

- Primary check: `node scripts/sap-ade/verify.mjs --changed --ui` (or `--ui` for standalone `@sap-ade/ui` unit tests + Chromium browser tests). For Markdown or files outside package targets, run `pnpm exec vp fmt --check <paths>`.
- Seam budget: `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json` (read `SAP_ADE_BASE_TAG` from `.gitlab-ci.yml`).
- Visual matrix for UI changes: **Takt Classic (Light + Dark)** and **standard T3 Code theme (Light + Dark)** at narrow (`360–420px`) and full-width (`1280–1440px` when expandable) viewports.
- Relevant Takt skills: `takt-ui-feature` and `takt-figma-*` for UI work, `takt-bugfix` for regressions, `takt-mr-ready` before opening an MR.
