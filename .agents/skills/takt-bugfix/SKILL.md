---
name: takt-bugfix
description: Diagnose and fix a bug or regression in Takt (SAP ADE). Use when fixing broken behavior, reproducing a defect with a failing test first, or scoping a minimal zero-seam bugfix.
---

# Takt Bugfix

Follow a strict test-first, minimal-diff path so defects stay fixed without adding upstream merge debt.

## Steps

1. **Reproduce with a real failing test (red):** Locate the root cause in the owning package (`packages/sap-ade-ui`, `packages/sap-ade-t3-adapter`, `packages/sap-ade-core`, or `scripts/sap-ade`) using [`references/repo-map.md`](references/repo-map.md) for subsystem hot files, and write a deterministic test that fails on the current bug before changing production code. Avoid sleep-based polling or mock-only tautologies.
   _Done when:_ the new reproduction test fails for the exact reported symptom (`red`).
2. **Apply the minimal local fix (green):** Change only the lines needed to fix the root cause. Keep unrelated files, comments, formatting, and existing interfaces intact without speculative refactoring. Keep bugfixes inside SAP ADE packages and scripts rather than modifying upstream T3Code files.
   _Done when:_ the reproduction test passes (`green`) and `git diff` contains only the targeted fix and its test.
3. **Run unified changed verification:** Run `node scripts/sap-ade/verify.mjs --changed` (or `node scripts/sap-ade/verify.mjs --changed --ui` when the fix touches rendered UI). It already runs `check-seam-budget.mjs`, packaging/skill gates, diff hygiene, formatting/lint/typecheck, touched package tests, and seam tests. To check seam budget explicitly against `SAP_ADE_BASE_TAG` in `.gitlab-ci.yml`, run `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json`.
   _Done when:_ `verify.mjs` exits `0` with `0` `RED_ZONE` violations and `0` new upstream lines added over `main`.
4. **Run any extra targeted or UI checks after the final edit:**
   - Run the new reproduction test file via `pnpm exec vp test run <test-file>` (or `TMPDIR=/var/tmp/sap-testtmp node --test <script-test>` for `scripts/sap-ade`) when iterating before the full `--changed` pass.
   - If you also edited Markdown/files outside package targets (such as `.agents/skills/`), run `pnpm exec vp fmt --check <paths>`.
   - If the fix changes rendered UI, also complete the visual and narrow-width checks in [`takt-ui-feature`](../takt-ui-feature/SKILL.md).

   _Done when:_ the reproduction test, `node scripts/sap-ade/verify.mjs --changed` (plus `--ui` when UI changed), and any extra targeted checks pass after the final edit.

5. **Complete MR handoff:** Follow [`takt-mr-ready`](../takt-mr-ready/SKILL.md) for the autonomous loop to clean `APPROVED` (never auto-merge), safe `origin/main` rebasing (`--force-with-lease`), stalled-command diagnosis, and keeping `/code-review` fixes strictly inside the bug's spec (no drive-by refactors).
