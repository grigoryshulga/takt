# Takt (SAP ADE) Product Roadmap & Prioritization

**Vision:** A unified workbench for ABAP developers and AI agents where code reading, editing, ATC/ABAP Unit checks, and SAP publication are fast, predictable, and clutter-free.

## Core User Workflows

1. **Fast code & data navigation:** Open classes, programs, DDIC tables, or where-used directly from chat with zero chrome noise.
2. **Safe iterative editing:** Bind a thread to a SAP landscape (`DEV`/`TEST`/`PRD`), review clean diffs, run ATC/ABAP Unit, and publish to CTS without human proxying.
3. **Parallel & team velocity:** Work across parallel threads and methods without lock conflicts, see check results inline, and keep CI fast.

## Horizon

- **v1.4.x (Shipped):** Native SAP PRs (`sap_pr_commit` / `sap_pr_status`), thread-bound SAP profiles, post-publish ATC, decluttered single-row UI & MCP Apps, hot-path speedups, deterministic SAP mocks.
- **v1.5.0 (Shipped):**
  - Tree-sitter ABAP outline and method-level context slices for agents.
  - Method-level publication and locking so parallel threads edit different methods of one class.
  - Inline ATC gutter markers in Diff and per-method ABAP Unit markers.
  - Default `SapPrWorkspace`, Takt Classic theme cleanup, fail-closed Layer B staging QA runner (`scripts/sap-ade/run-staging-qa.mjs`).
- **v1.6.x (Shipped):** Transactional SQLite SAP PR publication state, optimistic worker locking (`state_get`/`state_cas`/`state_history`), `sap_pr_update` lifecycle, CCAU unit-test preservation, readback verification, D2 seam ceiling lock, and blocking CI E2E smoke gate.
- **v1.7.0 (Shipped):** Native Data Explorer v2 (`SapDataExplorer`), Where Used v2 all-snippets feed, optional 4th read-only `DEV_DATA` contour, open-first MCP App side panels with card hydration (`sap_ui_context_read`), DEV-only `sap_code_execute` (Phase 1A), and 100-step SAP PR batches.
- **v1.7.1 (Shipped):** Atomic publication of ABAP classes with local CCAU unit tests, stacked dependent PR syntax/version checks, `replaceSteps` updates without duplicate steps, and suppressed agent self-wake on agent-closed PRs.
- **v1.7.2 (Shipped):** Core Go simplification (`-45%` non-test LOC), `sappr/fsm` + `sappr/plan`, SSOT `mcp-tools-contract.json`, reversible `needs_attention` recovery with partial `replaceSteps` and ETag propagation, two-phase cycle publication, and automated UI Geometry Gate.
- **v2.0.0 (Active — Radical Simplification & Clean Architecture, Level B):**
  - **Codebase & test targets:** `<= 50K` Go non-test LOC, `<= 50K` TS non-test LOC, `<= 57K` test LOC, and `0` HTML iframes.
  - **100% SAP PR-only mutations & `#268`:** Every SAP write flows through SAP PR; complete `#268` FSM + Plan + Outbox and remove `OperationsJournal` and direct UI mutation paths.
  - **100% Native React MCP Apps & `#136`:** T3-only native React rendering over a single typed `SapAppResult` contract, including native React HITL confirmation for `sap_code_execute` (`#136`).
  - **Go→TS SSOT & Go-only ABAP:** Codegen contracts via `cmd/gen-ts-rpc`, Go-only ABAP parsing via `gotreesitter` (drop browser `@abaplint/core` and built-in `domain/architecture`), and 1 canonical Go `fakesaptest` simulator.
  - **Thin host & tracker boundary:** Shrink `t3-adapter` to `~3K` LOC (auth/keychain/supervision/PR & Transport Tracker bridges only) while preserving thin `issue-tracker-sap-transport`; Go owns SAP domain, settings, sync, and profile pool.
- **v2.1+ / v3.0 Vision (Collaborative SAP ADE — on top of the clean v2.0.0 base):**
  - **v2.1:** Lightweight `Takt Hub` (corporate SSO, teams, shared project configs without sharing personal SAP credentials, cross-user SAP PR review with `Approve`/`Request changes` + inline comments, thread Share/Handoff).
  - **v2.2:** Multiplayer live threads with explicit turn driver / handoff control.
  - **v3.0:** ABAP `CODEOWNERS` by `DEVCLASS`, team review policies, unified review inbox.

## Standing Engineering Priority: CI Speed & Flow

- **Kill MR rebase + CI churn:** merge locally verified ready MRs straight into `main` (skip duplicate branch/MR pipelines with `-o ci.skip` when merging immediately) and fix forward on `main` if post-merge CI catches an issue.
- **Continuous CI optimization (`takt-ci-audit`):** track P50/P90 pipeline times, slowest jobs, cache hit rates, and runner flakes weekly across GitLab CI (`takt`, `takt-core`) and GitHub Actions (`sap-ade-release.yml`), prioritizing concrete changes that cut wall-clock CI minutes.

## Triage Prioritization Rules

1. **Now:** Only P0/P1 bugs, regressions, or blockers of the active release.
2. **Next:** Directly strengthens one of the 3 core workflows, obeys all vetoes (Zero Human Proxying, minimalism, thin seam budget), and has measurable impact.
3. **Reject / Defer:** Features duplicating existing flows or adding heavy UI chrome onto upstream files.
