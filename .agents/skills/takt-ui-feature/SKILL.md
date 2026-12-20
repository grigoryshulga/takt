---
name: takt-ui-feature
description: Build or modify Takt (SAP ADE) UI in packages/sap-ade-ui or apps/web. Use when adding or updating SAP panels, cards, badges, STMS route indicators, loading states, Zero Human Proxying interactions, or Takt Classic theme styling.
---

# Takt UI Feature

Follow these visual, interaction, and verification invariants when implementing or updating Takt UI.

## UI Invariants (Takt Classic: Sichtbeton Light / Basalt Dark)

- **Flat native surface:** Render panels on a single flat T3Code surface (`--background` via `.sap-panel-surface`) with calm typography and thin `1px` dividers (`border-border/60`). Keep layouts single-layer (`SapCard`) without nested boxes inside boxes.
- **Uniform `1px` perimeter borders:** Every card, batch, step row, banner, and `SapAlert` uses a uniform `1px` border. Thick left accent borders (`border-left-width > 1px` or colored vertical strips on the left edge) are disallowed.
- **Clean environment labels (`DEV`, `TEST`, `PRD`):** Show only canonical `DEV`, `TEST`, `PRD` labels via `SapTargetBadge`, `normalizeSapEnvironment`, and `normalizeStmsDisplayEnv`. Normalize any legacy test-tier synonyms to `TEST`, and show SAP client numbers only inside profile settings (`EnvironmentEditorForm`), never on cards, headers, or pills.
- **Color-only STMS badges:** Render STMS route stages (`DEV`, `TEST`, `PRD`) strictly by semantic tone (`TransportStmsBadge.tsx`: green `RC=0`, yellow `RC=4`, red `RC>=8`, gray not imported yet). Keep raw return-code digits out of the badge label; show return codes, timestamps, and notes in the tooltip/popover (`formatCanonicalStmsStageTooltip`).
- **Compact publication & history cards:** Keep ABAP object lists out of publication cards (`BatchApprovalCard`, `SapPrChatAnchorCard`) and audit/operations history rows (`OperationsHistoryTab`)—object details live in the Diff view. Render the publication or update timestamp in the top-right header (`formatProposalHeaderTimestamp`).
- **Predictable loading states everywhere:**
  - Async buttons: use `useAsyncAction` for double-click locking and a `pending` spinner paired with an active verb.
  - Initial and refetch views: use proportional `SapSkeleton` presets gated by `useDelayedLoading` to avoid flicker and layout shift.
  - Long operations and batch merges: render a `2px` progress bar (`.sap-progress-track` / `SapPhasedProgressBar`) or `SapCardProgressOverlay` with step counts.
- **Zero Human Proxying:** User actions in the UI (approvals, dismissals, ATC fixes, reconciliation, transport actions) notify the agent directly via `sapAgentBridge` / `chatBridge` without manual copy-pasting or forwarding.

## Steps

1. **Implement inside SAP ADE packages:** Place UI code in `packages/sap-ade-ui` and styling/tokens in `packages/sap-ade-ui/src/styles/sap-ade.css`, leaving upstream `apps/web` files untouched unless a minimal approved seam is required.
   _Done when:_ UI behavior and unit/component tests are implemented in `packages/sap-ade-ui`, and `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json` (read `SAP_ADE_BASE_TAG` from `.gitlab-ci.yml`) reports `ok: true` with `0` `RED_ZONE` violations.
2. **Verify narrow width and overflow:** Check every new or changed surface at narrow panel and sidebar widths (`min-w-0`, `truncate`, responsive wrapping) so badges, timestamps, toolbars, and action buttons never clip or trigger horizontal overflow.
   _Done when:_ narrow-width layout renders cleanly with zero clipped controls or horizontal scroll.
3. **Inspect Light + Dark Chromium screenshots:** Render the affected view in real Chromium (via [`test-t3-app`](../test-t3-app/SKILL.md) or Playwright against isolated dev state) in **Takt Classic** under both **Sichtbeton Light** and **Basalt Dark**.
   _Done when:_ both Light and Dark screenshots are visually inspected and show legible contrast, aligned hierarchy, uniform `1px` borders, and settled loading states.
4. **Run UI verification suite:** Run `node scripts/sap-ade/verify.mjs --changed --ui` for the full changed verification pass plus `@sap-ade/ui` unit tests and Chromium browser tests (or `node scripts/sap-ade/verify.mjs --ui` for a fast standalone `@sap-ade/ui` + `apps/web` browser suite pass). When iterating on formatting outside `verify.mjs` package targets, use `pnpm exec vp fmt --check <paths>`.
   _Done when:_ `node scripts/sap-ade/verify.mjs --changed --ui` (including `@sap-ade/ui`, Chromium browser tests, lint, format, typecheck, diff hygiene, and seam budget) passes after the final edit.
5. **Complete MR handoff:** Follow [`takt-mr-ready`](../takt-mr-ready/SKILL.md) for the autonomous loop to clean `APPROVED` (never auto-merge), safe `origin/main` rebasing (`--force-with-lease`), stalled-command diagnosis, and review scope guard (escalate findings that change UX or contracts).
