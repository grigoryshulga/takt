---
name: takt-mr-ready
description: Prepare, review, and open a GitLab Merge Request in Takt using verify.mjs, seam-budget and diff hygiene checks, risk-tiered /code-review, and Russian MR formatting with glab.
---

# Takt MR Ready

Run quality gates, diff hygiene checks, risk-tiered review, and Russian MR publication without CI polling before handing off a Takt branch.

## Steps

1. **Run unified verification:** Run `node scripts/sap-ade/verify.mjs --changed` (add `--ui` when UI or `apps/web` changed). Supported flags:
   - `--changed` (default): gates (`verify-desktop-packaging.mjs`, `sync-skills.mjs`, `check-seam-budget.mjs`), diff hygiene, and touched formatting, lint, typecheck, tests, and `knip`.
   - `--ui`: adds `@sap-ade/ui` unit tests and Chromium browser tests (`--changed --ui` or `--full --ui`; standalone `--ui` runs only `@sap-ade/ui` + `apps/web` browser tests).
   - `--full`: full pass across all SAP ADE packages (`@sap-ade/core`, `@sap-ade/t3-adapter`, `@sap-ade/ui`), seam tests, and `scripts/sap-ade` tests.
   - `--json`: machine-readable JSON output.
   - `--base <ref>`: override the default `origin/main` base ref.

   For Markdown or files outside `verify.mjs` package targets (for example `.agents/skills/`), also run `pnpm exec vp fmt --check <paths>`. Use `pnpm exec vp ...` whenever invoking Vite+ directly.

   - **Stalled commands:** if a build, test, or command stops making progress, stop waiting blindly and never retry without a diagnosis—capture the exact cause (stack trace, job, or conflict), fix the root cause, or hand back a concise blocker with repro steps and artifacts.

   _Done when:_ `verify.mjs` (and `pnpm exec vp fmt --check` for non-package files) passes after the last edit with zero errors or warnings.

2. **Confirm seam budget and packaging gates:** `verify.mjs --changed` already runs `check-seam-budget.mjs`, `verify-desktop-packaging.mjs`, and `sync-skills.mjs --check`. When verifying against `SAP_ADE_BASE_TAG` from `.gitlab-ci.yml` explicitly, run `node scripts/sap-ade/check-seam-budget.mjs --base <tag> --json`.
   _Done when:_ `ok: true`, `redZoneViolations` is empty, and upstream line count stays within budget (`0` added upstream lines for pure SAP ADE work).

3. **Audit diff hygiene:** Supplement `verify.mjs --changed` hygiene checks by inspecting `git status` and `git diff --stat` / `git diff origin/main...HEAD` to confirm:
   - `0` added, modified, or untracked files under `packages/sap-ade-core/bin/*` other than `.gitkeep`/`.gitignore` (deleting previously tracked binaries is allowed; use `scripts/sap-ade/ensure-sidecar.mjs` locally).
   - `0` corporate domains, SAP SIDs, user logins, tokens, or Jira keys.
   - `0` thick left borders (`border-left-width > 1px`), legacy test-tier synonyms, or client numbers outside settings.
   - `0` committed plans, scratch notes, or PR-only screenshots/videos.

   _Done when:_ diff inspection confirms zero leaks, forbidden patterns, or stray artifacts.

4. **Run risk-tiered `/code-review` on `opencode` / `opencode-go/deepseek-v4.1-flash` (`variant: "high"`):** Choose the tier matching the diff:
   - **Tier 1** (`full-send PATCH`, up to ~50 lines in 1–2 files: config, CI, docs, skills, minor UI/tests): `1×` combined review (`thought_level: "medium"`) returning `## Standards` + `## Spec`.
   - **Tier 2** (atomic fix `<= 3` files in 1 package): `2×` parallel reviews (`thought_level: "medium"` — Standards + Spec).
   - **Tier 3** (cross-module features, contracts, FSM, `> 3` files, UI + browser tests): `2×` parallel reviews (Standards & Hygiene + Spec Compliance) on `opencode` / `opencode-go/deepseek-v4.1-flash` (`variant: "high"`), with optional delta-review on modified hunks after fixes using the same model.

   Provide a **mandatory context packet** to every reviewer: 3–5 spec bullets, `git diff --stat origin/main...HEAD`, full `git diff` (when `<= 350` lines), an explicit instruction **not** to search for `docs/agents/issue-tracker.md` or re-run already passed tests, and a `<= 300`-word response limit.

   - **Review scope guard:** during fix iterations, resolve only confirmed findings within the original spec—no drive-by refactors, extra files, or "just-in-case" improvements. Escalate before editing if a finding changes UX or a contract.
   - **Autonomous loop to `APPROVED`:** finish the cycle internally (checks → self-review → `/code-review` → fixes → re-check) until a clean `APPROVED` before the single clean push and MR create/update.

   _Done when:_ the tier's review returns a clean `APPROVED` and every valid finding is resolved within spec and re-verified.

5. **Commit, push, and publish MR in Russian (no CI polling):**
   - Commit using Conventional Commits (`<type>(<scope>): <summary>`).
   - **Rebase stale branches safely:** before the final push or on conflicts with `origin/main`, run `git fetch origin && git rebase origin/main`. Check `modify/delete` conflicts carefully (never resurrect files deleted on `main` or revert others' fixes), re-run verification, and push with `git push --force-with-lease origin HEAD:<branch>`. For a fresh fast-forward push, use `git push origin HEAD:<branch>` (or `git push -u origin HEAD` for a new branch); never bare force-push shared branches.
   - Create or update the MR targeting `main` with `glab mr create --target-branch main --remove-source-branch ...` or `glab mr update <iid> --ready ...`. **Never merge the MR automatically**—merging is performed by the release manager after green CI and acceptance.
   - Write the MR body in **Russian** strictly in the 3 sections from the `pr` skill:
     - `## Суть` — shallow file tree, diff sketch, or Mermaid diagram + concise bullet summary.
     - `## Подтверждение` — **До** / **После** with exact observed command outputs (and Light+Dark screenshots for UI changes).
     - `## Риск мержа` — **Дверь** (`двухсторонняя` / `односторонняя`) and **Blast Radius** (`локальный` / `средний` / `высокий` with affected scope).
   - Do **not** wait for or poll CI inside the T3Code thread; fetch the MR URL and latest Pipeline URL once (if created) and finish (`notify_openbot_ci_failure` in `.gitlab-ci.yml` reports failures automatically).

   _Done when:_ `glab mr view` shows the MR updated against `main` with all 3 blocks, and the final report returns both the MR URL and Pipeline URL.
