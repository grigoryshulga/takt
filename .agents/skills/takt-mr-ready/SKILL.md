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

4. **Run optional `/code-review` on `antigravity` / `gemini-4-neon` (`thought_level: "high"`) only when warranted:**
   - **Honor `"без /code-review"` strictly:** if the orchestrator brief or user says **"без `/code-review`"** (or otherwise waives review), skip this step completely — do **not** spawn internal review subagents automatically on mechanical, simple, or medium tasks.
   - **Skip review** for docs, skills, CI/config edits, small atomic fixes, or whenever the user/brief waives review.
   - **Run review** for non-trivial logic, cross-module features, contracts, FSM changes, or seam-sensitive UI/server edits:
     - **Standard review:** `1×` review on `antigravity` / `gemini-4-neon` (`thought_level: "high"`) covering Standards + Spec.
     - **High-risk review** (contracts, publication FSM, multi-package changes): `2×` parallel reviews (Standards & Hygiene + Spec Compliance) on `antigravity` / `gemini-4-neon` (`thought_level: "high"`), with optional delta-review on modified hunks after fixes.

   Provide a **mandatory context packet** to every reviewer: 3–5 spec bullets, `git diff --stat origin/main...HEAD`, full `git diff` (when `<= 350` lines), an explicit instruction **not** to re-run already passed tests, and a `<= 300`-word response limit.

   - **Review scope guard:** during fix iterations, resolve only confirmed findings within the original spec—no drive-by refactors, extra files, or "just-in-case" improvements. Escalate before editing if a finding changes UX or a contract.
   - **Autonomous loop to `APPROVED` (when review is enabled):** finish the cycle internally (checks → self-review → `/code-review` → fixes → re-check) until a clean `APPROVED` before the single clean push and MR create/update.

   _Done when:_ review is either explicitly skipped as low-risk/waived, or returns a clean `APPROVED` with every valid finding resolved within spec and re-verified.

5. **Commit, push, and publish MR in Russian (no CI polling):**
   - Commit using Conventional Commits (`<type>(<scope>): <summary>`).
   - **Opt-in GitLab MR CI (`ci::mr`) & trunk-based `main`:** In the `takt` monorepo (`packages/sap-ade-core/sidecar/` + T3 fork; `takt-core` archived after `v2.0.0`), GitLab MR pipelines are opt-in via the `ci::mr` label or `RUN_MR_CI=1`. Trunk-based `main` runs the full pipeline once per merge without duplicate MR pipelines. Add `ci::mr` only when an explicit pre-merge GitLab run is needed.
   - **Rebase stale branches safely:** before the final push or on conflicts with `origin/main`, run `git fetch origin && git rebase origin/main`. Check `modify/delete` conflicts carefully (never resurrect files deleted on `main` or revert others' fixes), re-run verification, and push with `git push --force-with-lease origin HEAD:<branch>`. For a fresh fast-forward push ready for immediate merge to `main`, use `git push -o ci.skip -u origin HEAD`. Never bare force-push shared branches.
   - Create or update the MR targeting `main` with `glab mr create --target-branch main --remove-source-branch ...` or `glab mr update <iid> --ready ...`. Workers leave merging to the **Takt orchestrator** (which merges locally verified ready MRs straight into `main` to avoid rebase/CI backlog and fixes forward if `main` CI catches a regression).
   - Write the MR body in **Russian** strictly in the 3 sections from the `pr` skill:
     - `## Суть` — shallow file tree, diff sketch, or Mermaid diagram + concise bullet summary.
     - `## Подтверждение` — **До** / **После** with exact observed command outputs (and Light+Dark screenshots for UI changes).
     - `## Риск мержа` — **Дверь** (`двухсторонняя` / `односторонняя`) and **Blast Radius** (`локальный` / `средний` / `высокий` with affected scope).
   - Do **not** wait for or poll CI inside the T3Code thread; fetch the MR URL and latest Pipeline URL once (if created) and finish (`notify_t3_ci_webhook` in `.gitlab-ci.yml` and the `takt-ci-watch` T3 workflow report failures automatically).

   _Done when:_ `glab mr view` shows the MR updated against `main` with all 3 blocks, and the final report returns both the MR URL and Pipeline URL.
