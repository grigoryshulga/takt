---
name: takt-bugfix
description: Diagnose and fix a bug or regression in Takt (SAP ADE). Use when fixing broken behavior, reproducing a defect with a failing test first, or scoping a minimal zero-seam bugfix.
---

# Takt Bugfix

Follow a strict test-first, minimal-diff path so defects stay fixed without adding upstream merge debt.

## Steps

1. **Reproduce with a real failing test (red):** Locate the root cause in the owning package (`packages/sap-ade-ui`, `packages/sap-ade-t3-adapter`, `packages/sap-ade-core`, or `scripts/sap-ade`) and write a deterministic test that fails on the current bug before changing production code. Avoid sleep-based polling or mock-only tautologies.
   _Done when:_ the new reproduction test fails for the exact reported symptom (`red`).
2. **Apply the minimal local fix (green):** Change only the lines needed to fix the root cause. Keep unrelated files, comments, formatting, and existing interfaces intact without speculative refactoring. Keep bugfixes inside SAP ADE packages and scripts rather than modifying upstream T3Code files.
   _Done when:_ the reproduction test passes (`green`) and `git diff` contains only the targeted fix and its test.
3. **Verify zero new upstream lines and zero `RED_ZONE`:** Read `SAP_ADE_BASE_TAG` in `.gitlab-ci.yml` and run `node scripts/sap-ade/check-seam-budget.mjs --base <SAP_ADE_BASE_TAG> --json`.
   _Done when:_ `check-seam-budget.mjs` exits `0` with `0` `RED_ZONE` violations and `0` new upstream lines added over `main`.
4. **Run targeted, package, and regression checks:**
   - Run the new test file and the full owning package test suite (`@sap-ade/ui`, `@sap-ade/t3-adapter`, `@sap-ade/core`, or `node --test scripts/sap-ade/*.test.mjs`).
   - Run `apps/server/src/sapAde.seam.test.ts`, `vp run check <paths>` (or `vp exec effect-tsgo vp lint`), and `vp fmt --check`.
   - If the fix changes rendered UI, also complete the visual and narrow-width checks in [`takt-ui-feature`](../takt-ui-feature/SKILL.md).

   _Done when:_ every targeted test, owning package suite, and regression check passes after the final edit.
