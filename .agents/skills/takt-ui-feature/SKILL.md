---
name: takt-ui-feature
description: Build or modify Takt (SAP ADE) UI in packages/sap-ade-ui or apps/web/src/sapAde following the D2 strategy (Upstream UI + SAP Workbench). Use when adding or updating SAP panels, host adapter bindings, SAP PR views, cards, badges, STMS route indicators, loading states, Zero Human Proxying interactions, or Takt Classic theme tokens.
---

# Takt UI Feature

Follow these D2 architectural, visual, interaction, and verification invariants when implementing or updating Takt UI. Full contract: [`packages/sap-ade-ui/DESIGN.md`](../../../packages/sap-ade-ui/DESIGN.md).

## Architectural Contract (D2: Upstream UI + SAP Workbench)

- **Single frontend (`ADR-D2-01`):** Work inside `apps/web` (React root, TanStack Router, Effect Atom Registry, connection runtime, host Zustand stores, Electron preload). Never create `apps/takt-web`, a second WebSocket client, or separate auth.
- **Takt Classic is a theme only (`ADR-D2-02`):** Takt Classic (_Sichtbeton Light_ / _Basalt Dark_) defines palettes, semantic SAP colors, terminal/syntax colors, and branding — not a UI-kit. Universal control geometry, hover/focus/pressed states, and accessibility belong to upstream. Every SAP surface must stay readable in **any** T3 Code theme, not only Takt Classic.
- **Upstream owns universal controls (`ADR-D2-03`):** Do not add new custom universal controls or copy upstream Tailwind control recipes into `SapButton`, `SapBadge`, `SapTooltip`, `SapSelect`, `SapInput`, `SapTabs`, `SapModal`, `SapConfirmDialog`, or `SapCheckbox`. Reuse upstream primitives through the Host Adapter while keeping adapter APIs backwards-compatible, and keep domain-specific SAP components inside `packages/sap-ade-ui`.
- **Thin typed Host Adapter (`ADR-D2-04`):** Pass upstream primitives, navigation, environment access, and agent bridge from `apps/web/src/sapAde/host/T3SapHostProvider.tsx` into `packages/sap-ade-ui/src/host/` (target D2 paths) on top of `SapPrActionDeps` (`apps/web/src/sapAde/sapPrActions.ts`). Never import `apps/web` from `packages/sap-ade-ui`, never mirror all upstream props, and provide a test host for standalone `@sap-ade/ui` unit tests.
- **Dedicated SAP PR view (`ADR-D2-05`):** Render `SapPrWorkspace` through the single boundary `apps/web/src/components/pullRequest/PullRequestDetailPanel.tsx` (covering `RightPanelSurfaceContent`, `PullRequestsPage`, `IssuesPage`, and `WorkflowReferences`). Keep shared PR list, `sap://` refs, thread links, and right-panel tabs owned by T3 Code.
- **Single source of truth (`ADR-D2-06`):** Do not add parallel stores or caches — connections live in T3 `client-runtime`, threads in T3 projection, tabs/right panel in `rightPanelStore`, SAP PR state and in-flight maps in `useSapStore` / `sapPrActions.ts`, and themes in the upstream theme system.

## UI & Safety Invariants

- **Flat native surface:** Render panels on a single flat T3Code surface (`--background` via `.sap-panel-surface`) with calm typography and thin `1px` dividers (`border-border/60`). Avoid nested boxes inside boxes.
- **Uniform `1px` perimeter borders:** Every card, batch, step row, banner, and `SapAlert` uses a uniform `1px` border. Thick left accent borders (`border-left-width > 1px` or colored vertical strips on the left edge) are disallowed.
- **Clean environment labels (`DEV`, `TEST`, `PRD`):** Show only canonical `DEV`, `TEST`, `PRD` labels via `SapTargetBadge`, `normalizeSapEnvironment`, and `normalizeStmsDisplayEnv`. Normalize any legacy test-tier synonyms to `TEST`, and show SAP client numbers only inside profile settings (`EnvironmentEditorForm`), never on cards, headers, or pills.
- **Color-only STMS badges:** Render STMS route stages (`DEV`, `TEST`, `PRD`) strictly by semantic tone (`TransportStmsBadge.tsx`: green `RC=0`, yellow `RC=4`, red `RC>=8`, gray not imported yet). Keep raw return-code digits out of the badge label; show return codes, timestamps, and notes in the tooltip/popover (`formatCanonicalStmsStageTooltip`).
- **Compact publication & history cards:** Keep ABAP object lists out of publication cards (`PrPendingCard`, `MrApprovalCard`, `AgentReviewCard`, `SapPrChatAnchorCard`) and audit/history rows — object details live in the Diff view. Render the publication or update timestamp in the top-right header (`formatProposalHeaderTimestamp`).
- **Predictable loading states & transient banners:**
  - Async buttons: use `useAsyncAction` for double-click locking and a `pending` spinner paired with an active verb.
  - Initial and refetch views: use proportional `SapSkeleton` presets gated by `useDelayedLoading` to avoid flicker and layout shift.
  - Long operations and batch merges: render a `2px` progress bar (`.sap-progress-track` / `SapPhasedProgressBar`) or `SapCardProgressOverlay` with step counts.
  - Short success/action banners auto-dismiss after 4–5 s (or use native toast), have `×`, and clear on next action/tab switch; error banners persist with `×` until dismissed or retried.
- **Typographic cleanliness & safety ADRs:** Avoid middot (`·`/`•`) separators in UI copy, tags, and lists; keep `font-mono` for code, HTTP headers, and technical SAP identifiers (`tabular-nums` for counters/stats); keep `Host Grotesk` exclusively for the `Takt` wordmark; keep zero corporate domains/logins/SIDs in code or docs; preserve ADR-0003 reconciliation, ADR-0004 rendered diff proof gating, and ADR-0005 password masking / fail-closed PRD `file-0600`.
- **Zero Human Proxying:** User actions in the UI (approvals, dismissals, ATC fixes, reconciliation, transport actions) notify the agent directly via `sapAgentBridge` / `chatBridge` without manual copy-pasting or forwarding.

## Steps

1. **Implement inside D2 boundaries:** Place SAP domain UI and logic in `packages/sap-ade-ui`, host contracts in `packages/sap-ade-ui/src/host/`, semantic SAP tokens in `packages/sap-ade-ui/src/styles/sap-ade.css`, and host wiring in `apps/web/src/sapAde/**` (plus Takt-owned `apps/web/src/sapAde.tsx` and `apps/web/src/sapAdePanels.tsx`). Mount `T3SapHostProvider` at SAP entry points (including `SapMcpAppFrame`). Leave upstream `apps/web` files untouched unless a minimal approved seam is required (PR switching only at `PullRequestDetailPanel`). Keep migration backlogs out of repo docs.
   _Done when:_ UI behavior and unit/component tests (using the standalone test host where applicable) live in `packages/sap-ade-ui` with zero `packages/sap-ade-ui -> apps/web` imports, and `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json` (read `SAP_ADE_BASE_TAG` from `.gitlab-ci.yml`) reports `ok: true`, `0` `RED_ZONE` violations, and no new exemptions.
2. **Verify narrow and full-width layouts:** Check every new or changed surface at narrow panel widths (`360–420px`) with `min-w-0`, `truncate`, and responsive wrapping, and at full-width (`1280–1440px`) when the surface can expand.
   _Done when:_ both narrow and full-width layouts render cleanly with zero clipped controls, stretched narrow columns, or horizontal overflow.
3. **Inspect Light + Dark Chromium screenshots across themes:** Render the affected view in real Chromium (via [`test-t3-app`](../test-t3-app/SKILL.md) or Playwright against isolated dev state) in **Takt Classic** (_Sichtbeton Light_ and _Basalt Dark_) **and** the **standard T3 Code theme** (Light and Dark).
   _Done when:_ all four theme/mode renders show legible contrast, aligned hierarchy, uniform `1px` borders, native upstream control behavior, and settled loading states.
4. **Run UI verification suite:** Run `node scripts/sap-ade/verify.mjs --changed --ui` for the full changed verification pass plus `@sap-ade/ui` unit tests and Chromium browser tests (or `node scripts/sap-ade/verify.mjs --ui` for a fast standalone `@sap-ade/ui` + `apps/web` browser suite pass). When editing Markdown or files outside `verify.mjs` package targets, also run `pnpm exec vp fmt --check <paths>`.
   _Done when:_ `node scripts/sap-ade/verify.mjs --changed --ui` (and `pnpm exec vp fmt --check` for non-package files) passes after the final edit.
5. **Complete MR handoff:** Follow [`takt-mr-ready`](../takt-mr-ready/SKILL.md) for the autonomous loop to clean `APPROVED` (never auto-merge), safe `origin/main` rebasing (`--force-with-lease`), stalled-command diagnosis, and review scope guard (escalate findings that change UX or contracts).
