---
name: takt-atc-fix
description: "ABAP Test Cockpit (ATC) triage and remediation in DEV via sap-ade MCP for code already published in SAP: automatic post-publish ATC and manual sap_atc (action: variants|check), triaging P1/P2/P3 findings, separating true defects from false positives, applying minimal ABAP 7.02 fixes via a follow-up commit in the same SAP PR, republishing, re-running ATC with the same variant, and verifying with ABAP Unit."
---

# ABAP ATC Fix

Use this skill to triage and remediate ABAP Test Cockpit (ATC) findings in `DEV` through `sap-ade` MCP.

## Scope & Environment Boundary

- **Strictly `DEV`:** All ATC runs (`sap_atc`), checkouts (`sap_checkout`), local edits, formatting (`sap_format`), syntax/architecture checks (`sap_check`), native SAP Pull Request commits (`sap_pr_commit`), and `ABAP Unit` runs (`sap_run_unit_tests`) happen **strictly in `DEV`**. Never attempt ATC remediation or writes against `TEST` or `PRD`. **ATC runs only on code already published/activated in SAP** (object, package, transport, or published PR); before publication use only `sap_format` + `sap_check` (+ optional local abaplint where configured).
- **Confirm context first:** Verify `sap_task_context` (`bound == true`), `binding`, `profiles`, `openPrs`, `prWritingStyle`, and linked CTS transport before modifying transportable objects. Follow `takt-workflow` for binding/switching via `sap_bind_system`, native SAP PR commits, `prWritingStyle` compliance, strict ADR-0003 (human-only merge in the native PR UI; never call merge via `sap_*` or `pull_request_merge`, and never commit while a PR is in `merging`/`reconciling`), and `takt-investigation` if deeper read-only impact or history analysis is needed.
- **Deep links:** Cite SAP PRs, affected objects, diffs, and unit tests with interactive `sap://` deep links: `[PR#1](sap://pr/1)`, `[ZCL_ORDER](sap://object/CLAS/ZCL_ORDER?view=source)`, `[Review in Diff SAP](sap://diff/<id>)`, and `[ABAP Unit](sap://unit/CLAS/ZCL_ORDER)`.

## 1. Run ATC Check in `DEV` (published code only)

1. After publication in `DEV`, read the automatic post-publish ATC result on the SAP PR or publication history entry (`postAtc`). It is triggered in the background after successful activation; when policy threshold is `off` automatic runs are skipped, while manual runs remain available.
2. Call `sap_atc(action: "variants")` to discover available ATC check variants when the developer has not named one, and confirm the target variant. For a manual rerun use `sap_atc(action: "check", ...)` with the target published object(s), package, or transport.
3. Inspect the returned findings and record the baseline counts by priority (`P1`, `P2`, `P3`) and exact check variant so post-fix verification uses the same variant.

## 2. Triage Strictly by Priority

Process findings in strict priority order:

1. **`P1` (Priority 1 — Critical / Errors):** Critical bugs, security/injection risks, data-integrity hazards, and runtime crash/dump risks. Resolve all real `P1` defects first before touching lower-priority items.
2. **`P2` (Priority 2 — Warnings):** Performance defects, maintainability/readability issues, and reliability risks (such as missing return-code checks or fragile SQL).
3. **`P3` (Priority 3 — Information / Advisories):** Style and minor advisories. Fix only when directly in scope and safe to change without unnecessary diff churn in legacy code.

## 3. Separate True Defects from False Positives

Always inspect the actual source (`sap_read_source` or the checked-out file) and surrounding call context before deciding. Never apply blind edits from a single-line ATC summary.

- **True defects (fix in code):**
  - Functional bugs, unhandled initial/null references, or runtime crash risks
  - SQL injection, dynamic SQL, or dynamic call vulnerabilities without strict allowlist validation
  - `SELECT *` instead of an explicit column list
  - `FOR ALL ENTRIES` without a preceding `IF lt_tab IS NOT INITIAL` guard
  - Missing `SY-SUBRC` checks or missing `AUTHORITY-CHECK` where required by the business flow
  - Obsolete ABAP constructs with clean classic ABAP 7.02 replacements
- **Confirmed false positives:**
  - Only when source inspection proves the finding is non-applicable or already guaranteed safe by verified invariants (for example, a framework-mandated signature or a closed compile-time constant).

## 4. Apply Minimal, Safe Remediation in `DEV`

1. **Check out:** Run `sap_checkout` in `DEV` for each object that requires changes.
2. **Edit minimally:** Apply targeted fixes following classic ABAP 7.02 rules (or the confirmed target SAP release) in [takt-abap-coding](../takt-abap-coding/SKILL.md) and active `sap-architecture.json` boundaries. Avoid unrelated refactors that obscure the remediation diff or risk behavioral regressions.
3. **Format:** Run `sap_format` before checking:
   - Existing/legacy files: `sap_format(paths: [...], write: true, changedOnly: true)` so untouched code remains byte-for-byte intact.
   - New files: `sap_format(paths: [...], write: true)`.
4. **Validate:** Run `sap_check` to verify ABAP syntax and `sap-architecture.json` policy compliance. Resolve all syntax errors and blocking architecture `error` violations before proposing.
5. **Commit remediation as a follow-up commit in the same SAP PR (`sap_pr_commit`):** Submit ATC remediation in `DEV` via `sap_pr_commit`. After fixing ATC findings, append a **new commit** (`sap_pr_commit`) to the **same** SAP PR — including a merged PR whose post-ATC status is `action_required`: the follow-up commit reopens it while preserving the old `action_required` until the new post-ATC result arrives. Do not open a new PR and never close/recreate a PR just to fix ATC findings. Pass `prNumber` explicitly whenever `>= 2` PRs exist, and wait if the PR is currently `merging` or `reconciling`. Pre-publish checks remain `sap_format` + `sap_check` (+ optional abaplint). Provide a clear `commitTitle` and `commitBody` (plus `prTitle`/`prBody` when opening a PR) following `prWritingStyle` from `sap_task_context`/`sap_pr_status`, documenting the resolved ATC findings, any justified pragmas/pseudo-comments, and `sap_check` / `sap_run_unit_tests` results. Link `[PR#<number>](sap://pr/<number>)` and wait for the human developer to merge in `DEV` — **never** run merge autonomously (neither via `sap_*` nor `pull_request_merge`).
   - **Abandoning work:** Use `sap_pr_update(state: "closed", reason: ...)` only when genuinely cancelling an open PR (not while `merging`, `reconciling`, or `merged`), never as part of a normal fix iteration.

## 5. Strict Rules for Pragmas & Pseudo-Comments (`##...` / `"#EC ...`)

- **Confirmed false positives only:** Pragmas (`##...`) or legacy pseudo-comments (`"#EC ...`) are permitted **only** for confirmed false positives verified against source and runtime semantics.
- **Mandatory technical justification:** Every pragma or pseudo-comment must include a brief inline technical comment explaining _why_ the flagged code is safe or non-applicable.
- **Zero suppression of real `P1` defects:** **NEVER** suppress real `P1` defects or unresolved security, data-integrity, or correctness issues with pragmas or pseudo-comments. Fix the underlying code instead.

## 6. Mandatory Post-Fix Verification in `DEV`

After the developer republishes the same SAP PR/transport and the object is active in `DEV`, always verify:

1. **Re-run ATC with the same variant:** Wait for the automatic post-ATC result on the same SAP PR/publication, or manually rerun `sap_atc(action: "check", ...)` with the **exact same check variant** used in Step 1. If new publication replaces the old `action_required` result, confirm the new status is `passed`/`warning`; dependent stack PRs and new publications on the same objects/transport unblock automatically.
2. **Run ABAP Unit:** Call `sap_run_unit_tests` on the modified object(s) (cite `[ABAP Unit](sap://unit/<TYPE>/<NAME>)`) to verify zero regressions.

## 7. Reporting Summary

Summarize the remediation concisely with:

- Check variant and before/after finding counts by priority (`P1`, `P2`, `P3`)
- Fixed true defects with SAP PR link (`sap://pr/<number>`), object links (`sap://object/...`), and diff link (`sap://diff/...`) when applicable
- Any justified pragmas/pseudo-comments added for confirmed false positives (with rationale)
- Post-fix `sap_atc` and `sap_run_unit_tests` results
