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
- **v2.0.0 (Shipped — Radical Simplification & Clean Architecture, Level B):**
  - **Codebase & test targets:** `<= 50K` Go non-test LOC, `<= 50K` TS non-test LOC, `<= 57K` test LOC, and `0` HTML iframes.
  - **100% SAP PR-only mutations & `#268`:** Every SAP write flows through SAP PR; completed `#268` FSM + Plan + Outbox and removed `OperationsJournal` and direct UI mutation paths.
  - **100% Native React MCP Apps & `#136`:** T3-only native React rendering over a single typed `SapAppResult` contract, including native React HITL confirmation for `sap_code_execute` (`#136`).
  - **Go→TS SSOT & Go-only ABAP:** Codegen contracts via `cmd/gen-ts-rpc`, Go-only ABAP parsing via `gotreesitter` (dropped browser `@abaplint/core` and built-in `domain/architecture`), and 1 canonical Go `fakesaptest` simulator.
  - **Thin host & tracker boundary:** Shrank `t3-adapter` to `~3K` LOC (auth/keychain/supervision/PR & Transport Tracker bridges only) while preserving thin `issue-tracker-sap-transport`; Go owns SAP domain, settings, sync, and profile pool.
- **v2.0.x / Monorepo Consolidation (Active — `#309`):**
  - Unified `takt` monorepo (`packages/sap-ade-core/sidecar/` imported; `takt-core` archived read-only after `v2.0.0`), local `ensure-sidecar.mjs` build + `sourceHash` cache, single GitLab CI + GitHub Actions Go build, and opt-in `ci::mr` MR pipelines.
- **v2.1+ / v3.0 Vision (Collaborative SAP ADE — on top of the clean v2.0.0 base):**
  - **v2.1:** Lightweight `Takt Hub` (corporate SSO, teams, shared project configs without sharing personal SAP credentials, cross-user SAP PR review with `Approve`/`Request changes` + inline comments, thread Share/Handoff).
  - **v2.2:** Multiplayer live threads with explicit turn driver / handoff control.
  - **v3.0:** ABAP `CODEOWNERS` by `DEVCLASS`, team review policies, unified review inbox.

## Standing Engineering Priority: CI Speed & Flow

- **Kill MR rebase + CI churn:** GitLab MR pipelines are opt-in (`ci::mr` label or `RUN_MR_CI=1`); merge locally verified ready MRs straight into `main` (skip duplicate branch pipelines with `-o ci.skip`) and fix forward on `main` if post-merge CI catches an issue.
- **Continuous CI optimization (`takt-ci-audit`):** track P50/P90 pipeline times, slowest jobs, cache hit rates, and runner flakes weekly across unified `takt` GitLab CI and GitHub Actions (`sap-ade-release.yml`), prioritizing concrete changes that cut wall-clock CI minutes.

## Triage Prioritization Rules (3-Tier Hierarchy)

All backlog and release work follows a strict 3-tier priority hierarchy (upper tiers always win over lower tiers):

1. **Tier 1 — Testability, Performance & Reliability (Highest):** Deterministic tests/simulators, P0/P1 bugs and regressions, runtime/UI/CI latency, publication and concurrency reliability.
2. **Tier 2 — UI Polish, Deep Modules, Code Cleanup & Release/CI Speed:** Decluttered UI ergonomics, deeper cleaner modules, dead-code removal, monorepo hygiene, and faster CI/release flow.
3. **Tier 3 — New Features:** Net-new capabilities that directly strengthen the 3 core workflows, obey all vetoes (Zero Human Proxying, minimalism, thin seam budget), and have measurable user value. Reject or defer chrome-heavy additions or duplicate flows.
