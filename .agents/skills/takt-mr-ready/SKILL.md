---
name: takt-mr-ready
description: Prepare, review, and open a GitLab Merge Request in Takt. Use before committing, pushing, running 2x code-review, checking seam-budget and diff hygiene, or creating a Russian MR with glab mr create.
---

# Takt MR Ready

Run all quality gates, diff hygiene checks, dual review, and Russian MR creation before handing off a Takt branch.

## Steps

1. **Run formatting, lint, typecheck, and tests:** Check `package.json` and `.gitlab-ci.yml` for current scripts, then run every check covering touched areas:
   - Format: `vp fmt` / `vp fmt --check` on modified paths.
   - Lint & typecheck: `vp run check <paths>` / `vp run check:changed` (or `vp exec effect-tsgo vp lint --report-unused-disable-directives ...` and `vp run --parallel --filter @sap-ade/core --filter @sap-ade/t3-adapter --filter @sap-ade/ui typecheck`).
   - Pure-Node gates: `node scripts/sap-ade/verify-desktop-packaging.mjs --json`, `node packages/sap-ade-t3-adapter/scripts/sync-skills.mjs --check`, and `mkdir -p /var/tmp/sap-testtmp && TMPDIR=/var/tmp/sap-testtmp node --test scripts/sap-ade/*.test.mjs`.
   - Package & seam tests: owning `@sap-ade/*` suites, `apps/server/src/sapAde.seam.test.ts`, `packages/shared/src/FeatureFlags.test.ts`, and `vp run knip:check` (or `vp exec knip --config scripts/sap-ade/knip.json`) when TypeScript files changed.

   _Done when:_ all applicable checks pass after the last edit with zero errors or warnings.

2. **Verify seam budget:** Read `SAP_ADE_BASE_TAG` in `.gitlab-ci.yml` and run `node scripts/sap-ade/check-seam-budget.mjs --base <tag> --json`.
   _Done when:_ `ok: true`, `redZoneViolations` is empty, and upstream line count stays within budget (`0` added upstream lines for pure SAP ADE work).
3. **Audit diff hygiene:** Inspect `git status` and `git diff --stat` / `git diff origin/main...HEAD` to confirm:
   - `0` unintended files in `packages/sap-ade-core/bin/*` (allowed only in core-sync MRs).
   - `0` corporate domains, SAP SIDs, user logins, tokens, or Jira keys.
   - `0` thick left borders (`border-left-width > 1px`), legacy test-tier synonyms, or client numbers outside settings.
   - `0` committed plans, scratch notes, or PR-only screenshots/videos.

   _Done when:_ `rg` and diff inspection confirm zero leaks, forbidden patterns, or stray artifacts.

4. **Run mandatory `2× /code-review`:** Dispatch 2 independent review subagents on `antigravity/gemini-4-neon` (`thought_level: "medium"` for focused changes, `"high"` for large/cross-cutting changes):
   - Reviewer 1: repo standards, coding quality, diff hygiene, and skill/UI invariants.
   - Reviewer 2: full compliance with the originating issue/spec and regression edge cases.

   Address all valid findings and re-run affected checks.

   _Done when:_ both review passes complete and every valid finding is resolved and re-verified.

5. **Commit, push, and create MR in Russian:**
   - Commit using Conventional Commits (`<type>(<scope>): <summary>`).
   - Push the branch: `git push -u origin HEAD`.
   - Open the MR targeting `main` with `glab mr create --target-branch main --remove-source-branch ...` (add `--draft` when requested or waiting on a release tag; never merge automatically).
   - Write the MR body in **Russian** using strictly the 3 sections from the `pr` skill:
     - `## Суть` — shallow file tree, diff sketch, or Mermaid diagram + concise bullet summary.
     - `## Подтверждение` — **До** / **После** with exact observed command outputs (and Light+Dark screenshots for UI changes).
     - `## Риск мержа` — **Дверь** (`двухсторонняя` / `односторонняя`) and **Blast Radius** (`локальный` / `средний` / `высокий` with affected scope).

   _Done when:_ `glab mr view` shows the MR open against `main` with all 3 blocks and CI pipeline running/green.
