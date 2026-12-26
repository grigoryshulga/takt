---
name: takt-release
description: Run and verify Takt (SAP ADE) releases across the takt monorepo and takt-docs including SemVer rules, stack-merges, pre-tag Layer A/B staging QA, Release Notes parser contract, GPR sync, and rollback. Use when preparing, auditing, tagging, syncing, or rolling back a Takt release.
---

# Takt Release & Staging QA

Follow a deterministic, fail-closed release pipeline with zero silent regressions and reversible publishing.

## 1. SemVer & Release Order

- **Single monorepo release order (never parallel):** `takt` (`sap-ade-vX.Y.Z-t3.*`) -> `takt-docs`.
  - The Go sidecar (`packages/sap-ade-core/sidecar/`), TS contracts, and skills bundle live directly inside `takt` (`takt-core` was archived read-only after `v2.0.0`). There is no separate `takt-core` tag, `sync-core.mjs`, or `sidecar.lock.json`.
- **SemVer (`vMAJOR.MINOR.PATCH`):**
  - `PATCH`: bugfixes, UI polish, CI, patch upstream sync — no empty tags.
  - `MINOR`: new features or backward-compatible contract additions — requires explicit user approval before tagging.
  - `MAJOR`: explicit user decision only.
  - `takt-docs`: continuous deploy, no SemVer tags.
- **Version parity:** `vX.Y.Z` must match across `packages/sap-ade-core/package.json`, `skills-manifest.json`, and `sap-ade-sidecar --version` (injected via `ensure-sidecar.mjs --version <X.Y.Z>` during release builds).

## 2. Stack-Merge & Build Gates

- **Avoid wasted CI runs:** Fold Go sidecar, TS contract regeneration (`contracts:generate`), and `skills:sync` into the same monorepo MR branch. GitLab MR pipelines are opt-in (`ci::mr` label or `RUN_MR_CI=1`); trunk-based `main` runs full CI once without duplicate MR pipelines. For 2+ dependent MRs, merge via an integration branch or pass `[ci skip]` on intermediate merges and run full CI on the final wave commit.
- **Never put `[ci skip]` on the tagged commit:** GitHub Actions skips `on.push.tags` (`sap-ade-release.yml`) whenever the tagged commit message contains `[ci skip]`. Ensure the release-notes / version-bump commit (or final wave commit) to be tagged has **no** `[ci skip]`.
- **Pre-tag monorepo gates (`takt`):** Run `node scripts/sap-ade/verify.mjs --full --ui` and `pnpm --filter @sap-ade/core run test:contracts`, confirm green `main` CI (including `sidecar:build`, `sidecar:go-test` with `-race`, `sap-ade:gates`, `sap-ade:test`, `sap-ade:web-test`, and `sap-ade:e2e`, with zero `masked_red` `allow_failure` failures), and confirm `check-seam-budget.mjs` + `verify-desktop-packaging.mjs`.
- **Release tracks:**
  - `Fast-Track PATCH`: green `main` CI + E2E gate + optional targeted smoke on the fixed case against read-only `DEV`.
  - `MINOR` / `MAJOR`: full green `main` CI + full Dark & Light **pre-tag** Layer B staging QA + explicit user sign-off (`ask("approve-ship")`) before tagging.

## 3. Two-Layer QA (Run Layer B Before Tagging)

- **Layer A (UI without SAP — mandatory for UI changes):** Use [`test-t3-app`](../test-t3-app/SKILL.md) with isolated dev state and `Replay (dev)`.
- **Layer B (live read-only SAP RC acceptance — BEFORE creating the git tag):** Build the sidecar locally from the exact candidate commit with `node scripts/sap-ade/ensure-sidecar.mjs --target linux-x64` (cached by `sourceHash` in `packages/sap-ade-core/bin/<target>/.build-meta.json`), then run `node scripts/sap-ade/run-staging-qa.mjs` (preview first with `--dry-run`) in an isolated temporary home on a dedicated staging port against a read-only `DEV` profile — never mutate SAP and never touch the working T3 Code database. Always stop and clean up the staging stack afterward. Only create and push the `sap-ade-vX.Y.Z-t3.*` tag once Layer B passes on that exact commit.
  - Verify both **Basalt Dark** and **Sichtbeton Light** themes across:
    1. `DEV` connect + worktree binding + clean `git status --porcelain`.
    2. Right SAP panel: Pending, Approved, Summary, Search (all filters, no overlap).
    3. Code inspector: Open code, Class overview (method source fully loaded, zero skeletons), Where-Used, ST22 dumps.
    4. SE16 table explorer (`VTTK`/`T000`): toolbar never overlaps headers or first rows.
    5. True SAP Diff (not Version History) + Native SAP PR (`SapPrWorkspace`: Summary / Timeline / Code).
    6. Chat MCP App: read-only `sap_table_data` (`T000`, `maxRows: 5`, `showWidget: true`), verify collapse/expand (`36px`, `1px` border, no iframe reload).
- **Visual & DOM gate:** Never capture screenshots while `Working...`, error banners, or skeletons are visible. Inspect every screenshot visually (plus 2nd-echelon cross-model visual review for `MINOR` releases) and verify zero `console.error`/`unhandledrejection`, zero `border-left-width > 1px`, and zero corporate or client-number leaks.

## 4. Release Notes Contract (`apps/desktop/src/updates/releaseNotes.ts`)

Write `docs/sap-ade/releases/<X.Y.Z>.md` in **Russian** for end users (ABAP developers):

1. Line 1 (exact parser prefix): `**vX.Y.Z** · <one-phrase user-facing summary>`
2. 2–6 short bullets (`<= 200` chars each): `- **<Clear title>.** <1 plain sentence of user value or fix>.`
   - **Exclude above `<details>`:** internal refactors, CI/tests, repo moves, `sidecar.lock.json`, internal symbol/RPC/component names, issue/MR numbers, `Дата:`, `Sidecar:`, logins, domains, SIDs, or client numbers.
   - Internal-only release: 1 honest stability bullet.
3. Optional counter line: `### Plus N more bug fixes.`
4. Technical changelog strictly inside the exact collapsed block required by `releaseNotes.ts`:
   ```markdown
   <details>
   <summary>Full changelog</summary>
   ...
   </details>
   ```

## 5. Publish & Rollback

- **Ship & sync:** Use `node scripts/sap-ade/release.mjs` (or `node scripts/sap-ade/takt-ship.mjs` / the `takt-release` T3 Workflow): prepare notes -> pre-tag Layer B QA on the candidate commit -> human approval gate (`approve-ship`) -> tag & push (`origin` + `github`, never `[ci skip]` on the tagged commit) -> wait for GitHub Actions (`sap-ade-release.yml`) to build Go sidecar + desktop artifacts for Linux and Windows (required) and macOS (best-effort) -> **preferred Zero-Laptop GPR sync:** trigger GitLab CI job `sap-ade:sync-github-release` (via API/Web with `SAP_ADE_SYNC_RELEASE_TAG=<tag>` or manual on the `sap-ade-v*` tag pipeline; local fallback: `node scripts/sap-ade/release.mjs sync --tag <tag>`) -> confirm `HTTP 200` on `latest.yml` and `latest-linux.yml` with `releaseNotes=yes` -> update `takt-docs` with `node scripts/sap-ade/release.mjs render-docs --version <X.Y.Z> --docs-dir <path>` -> close issues and Group Milestone.
- **Rollback (`< 5 min` if broken):**
  1. Republish the last stable tag `vX.Y.(Z-1)` into the rolling `latest` channel via `node scripts/sap-ade/publish-gitlab-updates.mjs --from-github-release <prev-tag> --release-tag <prev-tag>`; mark the broken release recalled/prerelease.
  2. Never delete or rewrite published Git tags or force-push `main`; fix forward via revert/hotfix MR -> `vX.Y.(Z+1)`.
  3. Revert `takt-docs` if docs or screenshots changed.
